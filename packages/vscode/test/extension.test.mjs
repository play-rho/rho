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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** The workspace the `file:///workspace/…` URIs live in on disk. The
 * server resolves a document's dependencies through the manifest walk and
 * the node_modules install above the file's real directory, so the suite's
 * workspace is a real directory carrying the declared `std` route — the
 * rho.toml entry plus the install symlink, exactly the layout a consumer's
 * project spells. */
const WORKSPACE = mkdtempSync(join(tmpdir(), "rho-vscode-ws-"));
{
  const stdPkg = join(HERE, "..", "std");
  writeFileSync(
    join(WORKSPACE, "rho.toml"),
    [
      "[package]",
      'name = "vscode-suite"',
      'version = "0.1.0"',
      "",
      "[dependencies]",
      'std = { package = "@play-rho/std", version = "^0.1.0" }',
      "",
    ].join("\n"),
  );
  mkdirSync(join(WORKSPACE, "node_modules", "@play-rho"), { recursive: true });
  symlinkSync(stdPkg, join(WORKSPACE, "node_modules", "@play-rho", "std"), "dir");
}
/** The fake workspace URIs' real spellings, for the round trip back. */
const workspaceRealUris = new Map();
/** The URI the server sees for a fake workspace URI: the real directory. */
function toRealUri(uri) {
  const prefix = "file:///workspace/";
  if (!uri.startsWith(prefix)) return uri;
  const real = `file://${join(WORKSPACE, uri.slice(prefix.length))}`;
  workspaceRealUris.set(real, uri);
  return real;
}

/** The fake workspace URI a server answer names: the mapping's inverse —
 * a definition's, an implementation's or an edit's target spells the real
 * directory the server resolved through, and the pins compare it against
 * the spelling the document was opened under. */
function fromRealUri(uri) {
  const text = typeof uri === "string" ? uri : uri.toString();
  return workspaceRealUris.get(text) ?? text;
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
    get fsPath() {
      return this.value.startsWith("file://") ? this.value.slice("file://".length) : this.value;
    }
    static parse(value) {
      return new Uri(value);
    }
    static file(path) {
      return new Uri(`file://${path}`);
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
  class DocumentSymbol {
    constructor(name, detail, kind, range, selectionRange) {
      Object.assign(this, { name, detail, kind, range, selectionRange, children: [] });
    }
  }
  class SemanticTokensLegend {
    constructor(tokenTypes, tokenModifiers) {
      Object.assign(this, { tokenTypes, tokenModifiers });
    }
  }
  class SemanticTokens {
    constructor(data) {
      this.data = data;
    }
  }
  class CodeAction {
    constructor(title, kind) {
      this.title = title;
      this.kind = kind;
    }
  }
  // The code action kinds the extension composes: instances carry the LSP
  // spelling as `value`, append extends the dotted hierarchy, and the
  // statics mirror the API's base kinds.
  class CodeActionKind {
    constructor(value) {
      this.value = value;
    }
    append(more) {
      return new CodeActionKind(`${this.value}.${more}`);
    }
  }
  CodeActionKind.Empty = new CodeActionKind("");
  CodeActionKind.QuickFix = new CodeActionKind("quickfix");
  CodeActionKind.Refactor = new CodeActionKind("refactor");
  CodeActionKind.RefactorExtract = new CodeActionKind("refactor.extract");
  CodeActionKind.RefactorInline = new CodeActionKind("refactor.inline");
  CodeActionKind.Source = new CodeActionKind("source");
  CodeActionKind.SourceOrganizeImports = new CodeActionKind("source.organizeImports");
  class CallHierarchyItem {
    constructor(kind, name, detail, uri, range, selectionRange) {
      Object.assign(this, { kind, name, detail, uri, range, selectionRange });
    }
  }
  // VS Code's constructor order differs here: kind first, detail third.
  class TypeHierarchyItem {
    constructor(kind, name, detail, uri, range, selectionRange) {
      Object.assign(this, { kind, name, detail, uri, range, selectionRange });
    }
  }
  class CallHierarchyIncomingCall {
    constructor(item, fromRanges) {
      Object.assign(this, { item, fromRanges });
    }
  }
  class CallHierarchyOutgoingCall {
    constructor(item, fromRanges) {
      Object.assign(this, { item, fromRanges });
    }
  }
  class SelectionRange {
    constructor(range, parent) {
      Object.assign(this, { range, parent });
    }
  }
  class SymbolInformation {
    constructor(name, kind, containerName, location) {
      Object.assign(this, { name, kind, containerName, location });
    }
  }
  class SignatureHelp {
    constructor() {
      this.signatures = [];
      this.activeSignature = 0;
    }
  }
  class SignatureInformation {
    constructor(label) {
      this.label = label;
    }
  }
  class ParameterInformation {
    constructor(label) {
      this.label = label;
    }
  }
  class DocumentLink {
    constructor(range, target) {
      Object.assign(this, target === undefined ? { range } : { range, target });
    }
  }
  class FoldingRange {
    constructor(start, end) {
      this.start = start;
      this.end = end;
    }
  }
  class WorkspaceEdit {
    constructor() {
      // Every arrived edit flattens here, arrival order: `replace` (the
      // documentChanges shape) pushes one row, `set` (the changes-by-URI
      // shape) pushes each of its TextEdits. The tests read this recording;
      // the real API's per-document entry shape is a VS Code detail the
      // server's answers never depend on.
      this.replacements = [];
    }
    replace(uri, range, newText) {
      this.replacements.push({ uri, range, newText });
    }
    set(uri, edits) {
      for (const edit of edits ?? []) {
        this.replacements.push({ uri, range: edit.range, newText: edit.newText });
      }
    }
  }
  class TextEdit {
    // The instance constructor is what the languageclient library builds for
    // every INCOMING edit; the statics are the extension-side shape.
    constructor(range, newText) {
      this.range = range;
      this.newText = newText;
    }
    static replace(range, newText) {
      return { range, newText };
    }
  }
  class TestMessage {
    constructor(message) {
      this.message = message;
    }
  }
  // The Testing panel's run verdicts, recorded for the tests to pin: the
  // output accumulates verbatim, the item id lists keep the order.
  class FakeTestRun {
    constructor(request) {
      this.request = request;
      this.output = "";
      // The verdict lists are *Ids suffixed: the method names are the real
      // API's and must not shadow the recordings.
      this.enqueuedIds = [];
      this.startedIds = [];
      this.passedIds = [];
      this.failedIds = [];
      this.skippedIds = [];
      this.ended = false;
    }
    appendOutput(text) {
      this.output += text;
    }
    enqueued(item) {
      this.enqueuedIds.push(item.id);
    }
    started(item) {
      this.startedIds.push(item.id);
    }
    passed(item, duration) {
      this.passedIds.push({ id: item.id, duration });
    }
    failed(item, messages) {
      this.failedIds.push({ id: item.id, messages });
    }
    skipped(item) {
      this.skippedIds.push(item.id);
    }
    end() {
      this.ended = true;
    }
  }
  class TestItemCollection extends Map {
    add(item) {
      this.set(item.id, item);
      return item;
    }
  }
  const disposable = () => ({ dispose() {} });
  // A registration the editor can take back: disposing removes the entry
  // from its list again, exactly like VS Code's register* calls. The client
  // library disposes every provider it registered when the server stops, so
  // a restart must leave only the live client's providers in these lists.
  const registration = (list, entry) => {
    list.push(entry);
    return {
      dispose() {
        const at = list.indexOf(entry);
        if (at >= 0) list.splice(at, 1);
      },
    };
  };
  // The protocol adapter classes vscode-languageclient EXTENDS at import
  // time — every one of these must exist for the module to load at all.
  class CodeLens {
    constructor(range, data) {
      this.range = range;
      if (data !== undefined) this.data = data;
    }
  }
  class CancellationError extends Error {}
  // The pieces vscode-languageclient builds on, beyond the extension's own
  // usage: its features and adapters construct these directly.
  class Disposable {
    constructor(callOnDispose) {
      this.callOnDispose = callOnDispose;
    }
    dispose() {
      if (typeof this.callOnDispose === "function") this.callOnDispose();
    }
    static from(...disposables) {
      return {
        dispose() {
          for (const d of disposables) d?.dispose?.();
        },
      };
    }
  }
  class EventEmitter {
    constructor() {
      this.listeners = [];
    }
    get event() {
      return (listener) => {
        this.listeners.push(listener);
        return disposable();
      };
    }
    fire(event) {
      for (const listener of [...this.listeners]) listener(event);
    }
    dispose() {
      this.listeners.length = 0;
    }
  }
  class CancellationTokenSource {
    constructor() {
      this.isCancellationRequested = false;
      const listeners = [];
      this.token = {
        isCancellationRequested: false,
        onCancellationRequested: (listener) => {
          listeners.push(listener);
          return disposable();
        },
      };
      this._listeners = listeners;
    }
    cancel() {
      this.isCancellationRequested = true;
      this.token.isCancellationRequested = true;
      for (const listener of [...this._listeners]) listener(undefined);
    }
    dispose() {
      this._listeners.length = 0;
    }
  }
  class InlayHintLabelPart {
    constructor(value) {
      this.value = value;
    }
  }
  // More protocol adapters the library's converters construct when a server
  // answer carries the corresponding shape: a CompletionList wrapper, the
  // note beside a diagnostic, and the delta token forms.
  class CompletionList {
    constructor(items, isIncomplete) {
      this.items = items ?? [];
      this.isIncomplete = isIncomplete ?? false;
    }
  }
  class DiagnosticRelatedInformation {
    constructor(location, message) {
      this.location = location;
      this.message = message;
    }
  }
  class SemanticTokensEdit {
    constructor(start, deleteCount, data) {
      this.start = start;
      this.deleteCount = deleteCount;
      this.data = data;
    }
  }
  class SemanticTokensEdits {
    constructor(edits) {
      this.edits = edits ?? [];
    }
  }
  const emitter = () => {
    const listeners = [];
    return {
      // The VS Code event API takes an optional thisArg as the second
      // argument (vscode-languageclient registers its didChange handler as
      // `onDidChangeTextDocument(this.callback, this)`); the stand-in binds
      // it, or a bare method reference fires with `this` undefined.
      on: (listener, thisArg) => {
        listeners.push(thisArg !== undefined ? listener.bind(thisArg) : listener);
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
    signatureHelp: [],
    documentLinks: [],
    foldingRanges: [],
    definition: [],
    declaration: [],
    typeDefinition: [],
    typeHierarchy: [],
    documentHighlight: [],
    rename: [],
    references: [],
    implementation: [],
    callHierarchy: [],
    documentSymbols: [],
    formatting: [],
    rangeFormatting: [],
    semanticTokens: [],
    codeActions: [],
    inlayHints: [],
    selectionRanges: [],
    workspaceSymbols: [],
    completionTriggers: [],
  };
  const semanticLegends = [];
  const commands = new Map();
  const taskProviders = [];
  const statusBarItems = [];
  const statusChoices = [];
  const progressCalls = [];
  const watchers = [];
  const testControllers = [];
  const debugStarts = [];
  const events = {
    open: emitter(),
    change: emitter(),
    save: emitter(),
    close: emitter(),
    willsave: emitter(),
    configChange: emitter(),
    watcherChange: emitter(),
    watcherCreate: emitter(),
    watcherDelete: emitter(),
  };
  const config = {
    "lsp.enabled": true,
    "lsp.path": "rho-lsp",
    "lsp.args": [],
    "cli.path": "rho-missing-on-purpose",
    "format.onSave": true,
    "statusBar.enabled": true,
    // The rho section's flat keys (the fake getConfiguration is nameless).
    "typeHints": true,
    "parameterHints": true,
    "disabled": [],
    "enabled": true,
    // A debounce long enough to observe (didChange coalescing) but short
    // enough not to slow the other tests down.
    "changeDebounceMs": 150,
  };

  const vscode = {
    Position,
    Range,
    Uri,
    Location,
    Diagnostic,
    MarkdownString,
    Hover,
    CompletionItem,
    /** The snippet carrier the extension wraps template insert texts in. */
    SnippetString: class SnippetString {
      constructor(value) {
        this.value = value;
      }
    },
    WorkspaceEdit,
    TextEdit,
    DocumentHighlight,
    DocumentSymbol,
    SemanticTokensLegend,
    SemanticTokens,
    CodeAction,
    CodeActionKind,
    CallHierarchyItem,
    TypeHierarchyItem,
    CallHierarchyIncomingCall,
    CallHierarchyOutgoingCall,
    InlayHint: class InlayHint {
      constructor(position, label, kind) {
        this.position = position;
        this.label = label;
        this.kind = kind;
        this.paddingLeft = false;
        this.paddingRight = false;
      }
    },
    InlayHintLabelPart,
    InlayHintKind: { Type: 1, Parameter: 2 },
    CompletionList,
    DiagnosticRelatedInformation,
    SemanticTokensEdit,
    SemanticTokensEdits,
    // The trigger-kind enums the library's converters read to spell the
    // wire request.
    CompletionTriggerKind: { Invoked: 1, TriggerCharacter: 2, TriggerForIncompleteCompletions: 3 },
    SignatureHelpTriggerKind: { Invoke: 1, TriggerCharacter: 2, TriggerForIncompleteCompletions: 3 },
    SelectionRange,
    SymbolInformation,
    SignatureHelp,
    SignatureInformation,
    ParameterInformation,
    DocumentLink,
    FoldingRange,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    DocumentHighlightKind: { Text: 0, Read: 1, Write: 2 },
    SymbolKind: Object.fromEntries(
      "File Module Namespace Package Class Method Property Field Constructor Enum Interface Function Variable Constant String Number Boolean Array Object Key Null EnumMember Struct Event Operator TypeParameter".split(" ").map((name, index) => [name, index]),
    ),
    CompletionItemKind: Object.fromEntries(
      "Text Method Function Constructor Field Variable Class Interface Module Property Unit Value Enum Keyword Snippet Color File Reference Folder EnumMember Constant Struct Event Operator TypeParameter".split(" ").map((name, index) => [name, index]),
    ),
    StatusBarAlignment: { Left: 1, Right: 2 },
    // The library's node entry gates on the host's version string.
    version: "1.85.0",
    Disposable,
    EventEmitter,
    CancellationTokenSource,
    CancellationError,
    CodeLens,
    // The static members the library reads when adapting server answers.
    CodeActionTriggerKind: { Automatic: 1, Invoke: 2 },
    CompletionItemTag: { Deprecated: 1 },
    DiagnosticTag: { Unnecessary: 1, Deprecated: 2 },
    FoldingRangeKind: { Comment: new Object(), Imports: new Object(), Region: new Object() },
    SymbolTag: { Deprecated: 1 },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    TextDocumentSaveReason: { Manual: 1, AfterDelay: 2, FocusOut: 3 },
    window: {
      createOutputChannel: () => ({
        appendLine: (line) => output.lines.push(line),
        append: () => undefined,
        dispose() {},
      }),
      createStatusBarItem: (_alignment, _priority) => {
        const item = {
          text: undefined,
          tooltip: undefined,
          command: undefined,
          name: undefined,
          shown: false,
          show() {
            this.shown = true;
          },
          hide() {},
          dispose() {},
        };
        statusBarItems.push(item);
        return item;
      },
      showErrorMessage: async (...args) => {
        output.lines.push(`[error] ${args.join(" | ")}`);
        return statusChoices.shift();
      },
      showInformationMessage: async (message) => {
        output.lines.push(`[info] ${message}`);
        return undefined;
      },
      // The restart command wraps the stop/start in a progress notification;
      // the stand-in runs the task body and records that it did.
      withProgress: async (options, task) => {
        progressCalls.push(options);
        return task({ report: () => undefined });
      },
      activeTextEditor: undefined,
    },
    ProgressLocation: { Notification: 15 },
    env: {
      clipboard: {
        written: [],
        writeText: (text) => {
          vscode.env.clipboard.written.push(text);
          return Promise.resolve();
        },
      },
    },
    workspace: {
      textDocuments: [],
      workspaceFolders: undefined,
      asRelativePath: (uri) => uri.fsPath,
      getConfiguration: () => ({
        get: (key, fallback) => (key in config ? config[key] : fallback),
      }),
      onDidOpenTextDocument: (listener) => events.open.on(listener),
      // The library filters didChange on contentChanges; the stand-in's
      // emitters carry the document only, so the full-text shape the
      // library's Full-sync path expects is attached here.
      onDidChangeTextDocument: (listener, thisArg) =>
        events.change.on((event) =>
          (thisArg !== undefined ? listener.bind(thisArg) : listener)({
            ...event,
            contentChanges: event.contentChanges ?? [{ text: event.document.getText() }],
          }),
        ),
      onDidSaveTextDocument: (listener) => events.save.on(listener),
      onDidCloseTextDocument: (listener) => events.close.on(listener),
      onDidChangeWorkspaceFolders: () => disposable(),
      onWillSaveTextDocument: (listener) => events.willsave.on(listener),
      onDidChangeConfiguration: (listener) => events.configChange.on(listener),
      createFileSystemWatcher: (glob) => {
        const watcher = {
          // The glob is recorded: what the extension watches is part of its
          // promise (disk changes to rho sources reach the server and the
          // Testing panel).
          glob,
          onDidChange: events.watcherChange.on,
          onDidCreate: events.watcherCreate.on,
          onDidDelete: events.watcherDelete.on,
          disposed: false,
        };
        // The dispose also detaches the emitters: the library disposes the
        // watcher it was handed when the server stops, and a disposed
        // watcher must not keep forwarding disk events to a dead client.
        registration(watchers, watcher);
        watcher.dispose = () => {
          watcher.disposed = true;
        };
        return watcher;
      },
    },
    languages: {
      // The library matches each registered feature's selector against the
      // document before its provider answers; the stand-in's documents are
      // plain objects, so the selector is judged by languageId and (where
      // the filter carries one) the file scheme read off the uri string.
      match: (selector, doc) => {
        const filters = Array.isArray(selector) ? selector : [selector];
        for (const filter of filters) {
          if (typeof filter === "string") {
            if (filter === doc.languageId) return 1;
            continue;
          }
          if (filter.language !== undefined && filter.language !== doc.languageId) continue;
          if (filter.scheme !== undefined) {
            const uriText = typeof doc.uri.toString === "function" ? doc.uri.toString() : String(doc.uri);
            const scheme = uriText.includes("://") ? uriText.slice(0, uriText.indexOf("://")) : "file";
            if (scheme !== filter.scheme) continue;
          }
          return 1;
        }
        return 0;
      },
      createDiagnosticCollection: () => ({
        set: (uri, list) => diagnostics.set(workspaceRealUris.get(uri.toString()) ?? uri.toString(), list),
        delete: (uri) => diagnostics.delete(workspaceRealUris.get(uri.toString()) ?? uri.toString()),
        clear: () => diagnostics.clear(),
        dispose() {},
      }),
      registerHoverProvider: (_selector, provider) => registration(providers.hover, provider),
      registerCompletionItemProvider: (_selector, provider, ...triggers) => {
        providers.completionTriggers = triggers;
        return registration(providers.completion, provider);
      },
      registerSignatureHelpProvider: (_selector, provider, ...triggers) => {
        providers.signatureHelpTriggers = triggers;
        return registration(providers.signatureHelp, provider);
      },
      registerDocumentLinkProvider: (_selector, provider) => registration(providers.documentLinks, provider),
      registerFoldingRangeProvider: (_selector, provider) => registration(providers.foldingRanges, provider),
      registerDefinitionProvider: (_selector, provider) => registration(providers.definition, provider),
      registerDeclarationProvider: (_selector, provider) => registration(providers.declaration, provider),
      registerTypeDefinitionProvider: (_selector, provider) => registration(providers.typeDefinition, provider),
      registerTypeHierarchyProvider: (_selector, provider) => registration(providers.typeHierarchy, provider),
      registerDocumentHighlightProvider: (_selector, provider) => registration(providers.documentHighlight, provider),
      registerRenameProvider: (_selector, provider) => registration(providers.rename, provider),
      registerReferenceProvider: (_selector, provider) => registration(providers.references, provider),
      registerImplementationProvider: (_selector, provider) => registration(providers.implementation, provider),
      registerCallHierarchyProvider: (_selector, provider) => registration(providers.callHierarchy, provider),
      registerDocumentSymbolProvider: (_selector, provider) => registration(providers.documentSymbols, provider),
      registerDocumentFormattingEditProvider: (_selector, provider) => registration(providers.formatting, provider),
      registerDocumentRangeFormattingEditProvider: (_selector, provider) => registration(providers.rangeFormatting, provider),
      registerDocumentSemanticTokensProvider: (_selector, provider, legend) => {
        semanticLegends.push(legend);
        return registration(providers.semanticTokens, provider);
      },
      // The server advertises range tokens too, so the library registers a
      // second provider for the visible-window requests.
      registerDocumentRangeSemanticTokensProvider: (_selector, provider, legend) => {
        semanticLegends.push(legend);
        return registration(providers.semanticTokens, provider);
      },
      registerCodeActionsProvider: (_selector, provider, metadata) => {
        providers.codeActionMetadata = metadata;
        return registration(providers.codeActions, provider);
      },
      registerInlayHintsProvider: (_selector, provider) => registration(providers.inlayHints, provider),
      registerSelectionRangeProvider: (_selector, provider) => registration(providers.selectionRanges, provider),
      registerWorkspaceSymbolProvider: (provider) => registration(providers.workspaceSymbols, provider),
    },
    tasks: {
      registerTaskProvider: (_type, provider) => {
        taskProviders.push(provider);
        return disposable();
      },
      fetchTasks: async () => [],
      executeTask: async () => undefined,
    },
    commands: {
      registerCommand: (id, callback) => {
        commands.set(id, callback);
        return disposable();
      },
      executeCommand: async (id, ...args) => {
        const callback = commands.get(id);
        return callback !== undefined ? callback(...args) : undefined;
      },
    },
    TestRunProfileKind: { Run: 1, Debug: 2, Coverage: 3 },
    TestMessage,
    // The Testing panel's controller: items, profiles and runs recorded for
    // the tests to drive (the panel's handlers run through the fake's
    // profile.runHandler exactly as the editor would call them).
    tests: {
      createTestController: (id, label) => {
        const items = new TestItemCollection();
        const profiles = [];
        const runs = [];
        const controller = {
          id,
          label,
          items,
          profiles,
          runs,
          refreshHandler: undefined,
          createTestItem: (itemId, itemLabel, uri) => ({ id: itemId, label: itemLabel, uri }),
          createRunProfile: (profileLabel, kind, runHandler, isDefault) => {
            const profile = { label: profileLabel, kind, runHandler, isDefault };
            profiles.push(profile);
            return { dispose() {} };
          },
          createTestRun: (request) => {
            const run = new FakeTestRun(request);
            runs.push(run);
            return run;
          },
          dispose() {},
        };
        testControllers.push(controller);
        return controller;
      },
    },
    debug: {
      startDebugging: async (folder, config) => {
        debugStarts.push({ folder, config });
        return true;
      },
    },
  };
  return { vscode, diagnostics, output, providers, semanticLegends, commands, events, config, statusBarItems, taskProviders, statusChoices, progressCalls, watchers, testControllers, debugStarts };
}

/** A text document the way the editor hands them to the extension. */
function document(uri, text, languageId = "rho", version = 1) {
  const real = toRealUri(uri);
  return { uri: { toString: () => real, fsPath: real }, languageId, version, getText: () => text };
}

describe("VS Code extension against the real language server", () => {
  const source = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
  const uri = "file:///workspace/examples/main.rho";
  let fake;
  let extension;
  let context;
  /** The activation API, captured by the handshake test for the later
   * configuration pins (the restart test reads the debounce window off it). */
  let extensionApi;
  const clientWindowMs = () => extensionApi.debounceWindowMs();

  const initialized = () => fake.output.lines.filter((line) => line === "rho-lsp initialized.").length;
  /** The cancellation token the editor hands every provider call; the
   * client library's providers read it unconditionally. */
  const cancelToken = () => new fake.vscode.CancellationTokenSource().token;
  /** The invocation context the editor hands completion and signature-help
   * calls (the library reads triggerKind off it before the request leaves). */
  const invokeCtx = () => ({
    triggerKind: fake.vscode.CodeActionTriggerKind.Invoke,
    isRetrigger: false,
  });
  /**
   * The diagnostic's code as a plain string: the client library wraps it
   * into `{ value, target }` when the server sends a codeDescription, so
   * the editor renders the code as a link into the errors manual.
   */
  const codeOf = (d) =>
    d.code !== null && typeof d.code === "object" ? d.code.value : d.code;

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
      // The editor host disposes the activation's subscriptions at shutdown;
      // the headless host does the same so every handle closes.
      for (const subscription of context.subscriptions) {
        subscription.dispose?.();
      }
    }
    assert.ok(fake.output.lines.some((line) => line.startsWith("rho-lsp exited")), "the server should be stopped");
    rmSync(WORKSPACE, { recursive: true, force: true });
  });

  it("starts the built language server from the checkout and completes the handshake", async () => {
    extensionApi = extension.activate(context);
    await waitFor(() => initialized() === 1, "the initialize handshake");
    // The library flips its state to Running a moment before it registers
    // the editors' providers from the server's capabilities; the handshake
    // alone does not mean the surface is up.
    await waitFor(() => fake.providers.hover.length === 1, "the provider registrations");
    assert.equal(fake.providers.hover.length, 1);
    assert.equal(fake.providers.signatureHelp.length, 1, "signature help is registered");
    assert.deepEqual(fake.providers.signatureHelpTriggers, ["(", ","]);
    assert.equal(fake.providers.documentLinks.length, 1, "document links are registered");
    assert.equal(fake.providers.foldingRanges.length, 1, "folding ranges are registered");
    assert.equal(fake.providers.definition.length, 1);
    assert.equal(fake.providers.declaration.length, 1, "Go to Declaration is registered");
    assert.equal(fake.providers.typeDefinition.length, 1, "Go to Type Definition is registered");
    assert.equal(fake.providers.typeHierarchy.length, 1, "the Type Hierarchy provider is registered");
    assert.equal(fake.providers.completion.length, 1);
    assert.equal(fake.providers.documentHighlight.length, 1);
    assert.equal(fake.providers.rename.length, 1);
    assert.equal(fake.providers.references.length, 1);
    assert.equal(fake.providers.implementation.length, 1, "Go to Implementation is registered");
    assert.equal(fake.providers.callHierarchy.length, 1, "the Call Hierarchy provider is registered");
    assert.equal(fake.providers.documentSymbols.length, 1);
    assert.equal(fake.providers.formatting.length, 1);
    assert.equal(fake.providers.rangeFormatting.length, 1);
    assert.equal(fake.providers.semanticTokens.length, 2, "full and range semantic tokens (the server advertises both)");
    assert.equal(fake.providers.codeActions.length, 1);
    assert.deepEqual(
      fake.providers.codeActionMetadata.providedCodeActionKinds.map((kind) => kind.value),
      ["quickfix", "refactor.inline", "refactor.extract", "source.organizeImports"],
      "the metadata mirrors the server's declared action kinds, so the editor routes each to its own menu",
    );
    assert.equal(fake.providers.inlayHints.length, 1, "inlay hints are registered");
    assert.equal(fake.providers.selectionRanges.length, 1);
    assert.equal(fake.providers.workspaceSymbols.length, 1);
    // Four watchers: the server's synchronize pair and the Testing panel's
    // discovery pair, each .rho sources and the rho.toml manifest tree the
    // manifest-refresh work added (a manifest change re-resolves the open
    // documents and re-lists the panel).
    assert.equal(
      fake.watchers.length,
      4,
      "the server's watched files and the Testing panel's discovery each carry the .rho and the rho.toml watcher",
    );
    assert.ok(
      fake.watchers.some((watcher) => /\*\.rho/.test(watcher.glob)),
      `a registered watcher follows .rho sources on disk (got: ${fake.watchers.map((watcher) => watcher.glob).join(", ")})`,
    );
    assert.ok(
      fake.watchers.some((watcher) => /rho\.toml/.test(watcher.glob)),
      `a registered watcher follows rho.toml manifests on disk (got: ${fake.watchers.map((watcher) => watcher.glob).join(", ")})`,
    );
    assert.deepEqual(fake.providers.completionTriggers, [".", ":"]);
    assert.ok(fake.commands.has("rho.restartServer"));
    assert.ok(fake.commands.has("rho.build"));
    assert.ok(fake.commands.has("rho.check"), "the check command is registered");
    assert.ok(fake.commands.has("rho.test"));
    assert.ok(fake.commands.has("rho.run"), "the run command is registered");
    assert.ok(fake.commands.has("rho.fmt"), "the fmt command is registered");
    assert.ok(fake.commands.has("rho.showToolchainMenu"), "the status bar's menu command is registered");
    assert.ok(fake.commands.has("rho.showInstallHelp"), "the status bar's help command is registered");
    // Every command the manifest contributes is registered here, and every
    // registered command is contributed: a palette entry that errors
    // "command not found", or a command the palette cannot see, is a bug.
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const contributed = manifest.contributes.commands.map((entry) => entry.command);
    for (const id of contributed) {
      assert.ok(fake.commands.has(id), `contributed command '${id}' must be registered on activation`);
    }
    for (const id of fake.commands.keys()) {
      assert.ok(contributed.includes(id), `registered command '${id}' must be contributed in package.json`);
    }
    assert.equal(fake.taskProviders.length, 1, "the rho task provider is registered");
    assert.equal(fake.statusBarItems.length, 2, "the toolchain item and the degraded-latch item are created");
    // The probe runs against a command that cannot exist in this fake: the
    // failure state is the deterministic outcome here.
    await extensionApi.refreshToolchain();
    assert.equal(fake.statusBarItems[0].text, "$(warning) rho not found");
    assert.ok(
      fake.output.lines.some((line) => line.startsWith("rho CLI probe failed:")),
      "the failed CLI probe is logged for the user",
    );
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

  it("publishes the style lints as warnings: discarded results and float equality", async () => {
    const lintUri = "file:///workspace/examples/lints.rho";
    const lintSource = [
      "fn main() -> i32 {",
      "  let a = 1.5;",
      "  let b = 2.5;",
      "  let n = a + b;",
      "  n + n;",
      "  if a == b { return 1; }",
      "  0",
      "}",
    ].join("\n");
    fake.events.open.emit(document(lintUri, lintSource));
    await waitFor(
      () =>
        (fake.diagnostics.get(lintUri) ?? []).some(
          (d) => codeOf(d) === "W0015" || codeOf(d) === "W0016",
        ),
      "the lint warnings",
    );
    const published = fake.diagnostics.get(lintUri);
    const discarded = published.find((d) => codeOf(d) === "W0015");
    const floatEq = published.find((d) => codeOf(d) === "W0016");
    assert.ok(discarded !== undefined, "the discarded statement warns");
    assert.equal(discarded.severity, fake.vscode.DiagnosticSeverity.Warning, "warnings, never errors");
    assert.deepEqual([discarded.range.start.line, discarded.range.start.character], [4, 2]);
    assert.match(discarded.message, /'f64' is discarded/);
    assert.ok(floatEq !== undefined, "the float comparison warns");
    assert.equal(floatEq.severity, fake.vscode.DiagnosticSeverity.Warning);
    assert.deepEqual(
      [floatEq.range.start.line, floatEq.range.start.character, floatEq.range.end.character],
      [5, 7, 9],
      "the float warning points at the `==` operator itself",
    );
  });

  it("carries the echoed diagnostic's code into the code-action request, so the E0231 rewrite answers", async () => {
    // VS Code echoes the diagnostics it holds into every code-action
    // request's context. The server takes the echo first (its dedupe key —
    // line, character, message — matches the document's own finding), and
    // the E0231 qualified-call rewrite keys on the diagnostic's CODE: the
    // echo must carry it, or the rewrite dies in exactly the real-editor
    // path while surviving a request whose context carries no diagnostics.
    const qualifiedUri = "file:///workspace/examples/qualified.rho";
    const qualifiedSource = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      "  let b: Bytes = Bytes.new();",
      "  let t = b.split(44);",
      "  return 0;",
      "}",
    ].join("\n");
    fake.events.open.emit(document(qualifiedUri, qualifiedSource));
    await waitFor(
      () =>
        (fake.diagnostics.get(qualifiedUri) ?? []).some(
          (d) => codeOf(d) === "E0231" && /is a free function of an imported unit/.test(d.message),
        ),
      "the E0231 no-method refusal with the singular hint",
    );
    const published = fake.diagnostics.get(qualifiedUri);
    const doc = document(qualifiedUri, qualifiedSource);
    const actions = await fake.providers.codeActions[0].provideCodeActions(
      doc,
      new fake.vscode.Range(new fake.vscode.Position(0, 0), new fake.vscode.Position(99, 0)),
      { diagnostics: published },
      cancelToken(),
    );
    const rewrite = (actions ?? []).find((a) => a.title.startsWith("Rewrite as the qualified call"));
    assert.ok(
      rewrite,
      `the rewrite is offered through the echoed diagnostics (got: ${(actions ?? []).map((a) => a.title).join(" | ") || "nothing"})`,
    );
    assert.match(rewrite.title, /'text.split\(b, \.\.\.\)'/);
    // The fake WorkspaceEdit records the replaces the server's edit carried.
    const replacements = rewrite.edit.replacements;
    assert.equal(replacements.length, 1, `one replace: ${JSON.stringify(replacements)}`);
    assert.equal(replacements[0].newText, "text.split(b, 44)");
    assert.deepEqual(
      [replacements[0].range.start.line, replacements[0].range.start.character],
      [4, 10],
      "the rewrite spans the receiver through the call",
    );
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
    assert.equal(fromRealUri(locations[0].uri), uri);
    assert.deepEqual(
      [locations[0].range.start.line, locations[0].range.start.character],
      [1, 6],
      "the range should start at `x` in `let x`",
    );
  });

  it("answers type definition and the type hierarchy through the real server", async () => {
    const tUri = "file:///workspace/examples/typedir.rho";
    const tSource = [
      "trait Render {",
      "  fn draw(self) -> i32;",
      "}",
      "",
      "struct Sprite {",
      "  id: i32,",
      "}",
      "",
      "impl Render for Sprite {",
      "  fn draw(self) -> i32 {",
      "    self.id",
      "  }",
      "}",
      "",
      "fn paint(s: Sprite) -> i32 {",
      "  s.id",
      "}",
      "",
      "fn main() -> i32 {",
      "  let sp = Sprite { id: 1 };",
      "  paint(sp)",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(tUri, tSource));
    await waitFor(() => fake.diagnostics.has(tUri), "the type-surface document's diagnostics");

    // Go to Type Definition from the binding's use: the Sprite declaration.
    const typeDef = await fake.providers.typeDefinition[0].provideTypeDefinition(
      document(tUri, tSource),
      new fake.vscode.Position(20, 8), // the `sp` inside paint(sp)
      {},
    );
    assert.ok(typeDef !== undefined, "the type definition answers");
    assert.deepEqual(
      [typeDef.range.start.line, typeDef.range.start.character],
      [4, 7],
      "the Sprite struct's name",
    );

    // The Type Hierarchy: Sprite prepares, its supertypes answer Render,
    // and Render's subtypes answer Sprite back.
    // The hierarchy roots on types, not variables: prepare from the struct
    // literal's type name, not from the `sp` use.
    const prepared = await fake.providers.typeHierarchy[0].prepareTypeHierarchy(
      document(tUri, tSource),
      new fake.vscode.Position(19, 11), // the `Sprite` of the literal
      {},
    );
    assert.ok(Array.isArray(prepared) && prepared.length === 1, "the sprite prepares as the entry");
    assert.equal(prepared[0].name, "Sprite");
    const supers = await fake.providers.typeHierarchy[0].provideTypeHierarchySupertypes(prepared[0], {});
    assert.ok(supers !== undefined && supers.length === 1, "one trait satisfies the struct");
    assert.equal(supers[0].name, "Render");
    const subs = await fake.providers.typeHierarchy[0].provideTypeHierarchySubtypes(supers[0], {});
    assert.ok(subs !== undefined && subs.some((entry) => entry.name === "Sprite"), "the trait answers its implementor back");
    fake.diagnostics.delete(tUri);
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

    // A keyword is not a symbol: an empty answer keeps the editor quiet.
    const none = await provider.provideDocumentHighlights(
      document(hlUri, program),
      new fake.vscode.Position(0, 1), // the `fn` keyword
      cancelToken(),
    );
    assert.deepEqual(none, []);
  });

  it("the handshake carries the rho section, the rho selector and the push sections", () => {
    // The wire capabilities themselves are vscode-languageclient's own
    // assembly (rename preparation, snippet support, semantic tokens, ...);
    // the extension's own handshake inputs are these three, plus the
    // middleware the server's contract rides on.
    const handshake = extensionApi.handshake();
    assert.deepEqual(handshake.documentSelector, [{ language: "rho", scheme: "file" }]);
    assert.deepEqual(handshake.initializationOptions, {
      inlay: { typeHints: true, parameterHints: true },
      lint: { disabled: [] },
      format: { enabled: true },
      analysis: {
        analysisTimeoutMs: 30000,
        requestTimeoutMs: 10000,
        maxDocumentBytes: 1048576,
      },
    });
    assert.deepEqual(handshake.configurationSections, [
      "rho.inlay",
      "rho.lint",
      "rho.format",
      "rho.analysis",
    ]);
  });

  it("registers the semantic tokens legend the server numbers its data by", async () => {
    await waitFor(() => fake.semanticLegends.length >= 1, "the semantic tokens provider");
    const legend = fake.semanticLegends[0];
    assert.deepEqual(legend.tokenTypes, [
      "namespace", "type", "struct", "enum", "interface", "enumMember",
      "function", "method", "property", "variable", "parameter",
      "typeParameter", "keyword", "comment", "string", "number", "operator",
    ]);
    assert.deepEqual(legend.tokenModifiers, ["declaration", "modification"]);
    // The server's initialize legend must agree exactly, or every color would
    // land on the wrong token type.
    const lsp = await import(
      fileURLToPath(new URL("../../lsp/dist/src/handlers.js", import.meta.url))
    );
    const server = new lsp.LspServer({ sendNotification: () => undefined });
    const init = server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { capabilities: {} },
    });
    const serverLegend = init.result.capabilities.semanticTokensProvider.legend;
    assert.deepEqual(
      [...legend.tokenTypes],
      [...serverLegend.tokenTypes],
      "client and server token types must be identical",
    );
    assert.deepEqual(
      [...legend.tokenModifiers],
      [...serverLegend.tokenModifiers],
      "client and server token modifiers must be identical",
    );
  });

  it("answers references with the declaration and every use", async () => {
    const fixed = source.replace('"text"', "4");
    const refs = await fake.providers.references[0].provideReferences(
      document(uri, fixed),
      new fake.vscode.Position(2, 2),
      { includeDeclaration: true },
      cancelToken(),
    );
    assert.ok(Array.isArray(refs), "references answer as an array of locations");
    assert.equal(refs.length, 2, "the declaration and the tail use");
    assert.deepEqual(
      [refs[0].range.start.line, refs[0].range.start.character],
      [1, 6],
      "the first reference is the let binding",
    );

    // A keyword resolves to nothing: an empty answer keeps Find References
    // quiet (the library passes the server's empty array through).
    const none = await fake.providers.references[0].provideReferences(
      document(uri, fixed),
      new fake.vscode.Position(0, 1),
      { includeDeclaration: true },
      cancelToken(),
    );
    assert.deepEqual(none, []);
  });

  it("answers document symbols with the outline and nested members", async () => {
    const outlineUri = "file:///workspace/examples/outline.rho";
    const outline = [
      "struct Order {",
      "  id: i32,",
      "  cents: i32,",
      "}",
      "",
      "fn total(order: Order) -> i32 {",
      "  order.cents",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(outlineUri, outline));
    await waitFor(() => fake.diagnostics.has(outlineUri), "the outline document's diagnostics");

    const symbols = await fake.providers.documentSymbols[0].provideDocumentSymbols(
      document(outlineUri, outline),
      {},
    );
    assert.ok(Array.isArray(symbols));
    const names = symbols.map((symbol) => symbol.name);
    assert.deepEqual(names, ["Order", "total"], "the struct and the function, in source order");
    assert.equal(symbols[0].kind, fake.vscode.SymbolKind.Struct);
    assert.equal(symbols[1].kind, fake.vscode.SymbolKind.Function);
    assert.equal(symbols[1].detail, "(order: Order) -> i32");
    assert.equal(symbols[0].children.length, 2, "struct fields nest under the struct");
    assert.deepEqual(
      symbols[0].children.map((child) => child.name),
      ["id", "cents"],
    );

    // A document the server has not seen: an empty outline (the library
    // passes the server's empty answer through), never phantom entries.
    const unseen = await fake.providers.documentSymbols[0].provideDocumentSymbols(
      document("file:///workspace/unseen.rho", outline),
      cancelToken(),
    );
    assert.deepEqual(unseen, []);
  });

  it("formats a rho document on save through the save hook", async () => {
    const messySaveUri = "file:///workspace/examples/save-messy.rho";
    const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
    fake.events.open.emit(document(messySaveUri, messy));
    await waitFor(() => fake.diagnostics.has(messySaveUri), "the save document's diagnostics");

    let editsPromise;
    fake.events.willsave.emit({
      document: document(messySaveUri, messy),
      reason: 1,
      waitUntil: (promise) => {
        editsPromise = promise;
      },
    });
    assert.ok(editsPromise !== undefined, "the save hook must register its edits");
    const edits = await editsPromise;
    assert.ok(Array.isArray(edits));
    assert.equal(edits.length, 1);
    assert.match(edits[0].newText, /let total = 1;/);
    assert.match(edits[0].newText, /total \+ 0/);
  });

  it("leaves saves untouched when format-on-save is off or would move a comment", async () => {
    fake.config["format.onSave"] = false;
    let hookRan = false;
    fake.events.willsave.emit({
      document: document(uri, source),
      reason: 1,
      waitUntil: () => {
        hookRan = true;
      },
    });
    assert.equal(hookRan, false, "a disabled hook must not register edits");
    fake.config["format.onSave"] = true;

    // A comment the formatter cannot place: the hook registers nothing, so
    // the save proceeds without a format (and the comment survives).
    const unplaceableUri = "file:///workspace/examples/save-comment.rho";
    const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
    fake.events.open.emit(document(unplaceableUri, unplaceable));
    await waitFor(() => (fake.diagnostics.get(unplaceableUri) ?? []).length === 0, "the comment document's diagnostics");

    let refusedPromise = "unset";
    fake.events.willsave.emit({
      document: document(unplaceableUri, unplaceable),
      reason: 1,
      waitUntil: (promise) => {
        refusedPromise = promise;
      },
    });
    assert.ok(refusedPromise !== "unset");
    const refused = await refusedPromise;
    assert.deepEqual(
      refused,
      [],
      "a comment that would have to move must not be formatted away",
    );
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
    // The string literal is not a symbol: the client library raises so the
    // editor's rename UI refuses to open, instead of answering a silent
    // undefined (a prepared rename that renames nothing would be worse).
    await assert.rejects(
      fake.providers.rename[0].prepareRename(
        doc,
        new fake.vscode.Position(1, 15),
        {},
        cancelToken(),
      ),
      /can't be renamed/,
    );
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

    // An unusable new name: the server refuses the request, and the client
    // library re-raises so the editor's rename UX shows the refusal instead
    // of a silently empty edit.
    await assert.rejects(
      fake.providers.rename[0].provideRenameEdits(
        doc,
        new fake.vscode.Position(2, 2),
        "fn",
        {},
        cancelToken(),
      ),
      /reserved keyword/,
    );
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
      cancelToken(),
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
      cancelToken(),
    );
    assert.equal(refused, undefined, "a comment must never be dropped by a format");
  });

  it("completes keywords, built-in types and the document's own symbols", async () => {
    const items = await fake.providers.completion[0].provideCompletionItems(
      document(uri, source),
      new fake.vscode.Position(2, 0),
      invokeCtx(),
      cancelToken(),
    );
    const labels = items.map((item) => item.label);
    for (const expected of ["fn", "let", "as", "i32", "i64", "Result", "readLine", "main"]) {
      assert.ok(labels.includes(expected), `completion should offer '${expected}'`);
    }
    const keyword = items.find((item) => item.label === "fn");
    assert.equal(keyword.kind, fake.vscode.CompletionItemKind.Keyword);
    const builtin = items.find((item) => item.label === "readLine");
    assert.equal(builtin.kind, fake.vscode.CompletionItemKind.Function);
    // The brace-bearing keywords arrive as snippets: picking `fn` leaves a
    // whole form, not a bare keyword.
    assert.ok(keyword.insertText instanceof fake.vscode.SnippetString, "fn completes as a snippet");
    assert.equal(keyword.insertText.value, "fn $1() {\n  $0\n}");
    // And the server's relevance ranks ride along as sortText: a builtin
    // function sorts before a builtin type, the type last.
    assert.ok(
      items.find((item) => item.label === "readLine").sortText < items.find((item) => item.label === "i32").sortText,
      "std functions rank above builtin types",
    );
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
      invokeCtx(),
      cancelToken(),
    );
    const labels = items.map((item) => item.label);
    const item = items.find((entry) => entry.label === "dyn Payable");
    assert.ok(item !== undefined, `the trait should be offered as dyn Payable: ${labels.join(", ")}`);
    assert.equal(item.kind, fake.vscode.CompletionItemKind.Interface);
    assert.equal(item.insertText, "dyn Payable");
    assert.equal(item.filterText, "Payable");

    // Only types belong there, and the typed prefix filters the list: no
    // bare trait name, no function, no keyword — nothing that fails to match
    // `Pay` comes back at all.
    assert.equal(labels.includes("Payable"), false);
    assert.equal(labels.includes("charge"), false);
    assert.deepEqual(labels.filter((label) => ["fn", "let", "dyn"].includes(label)), []);
    assert.deepEqual(labels, ["dyn Payable"]);
  });

  it("offers the imported unit's fns after a dot as the method-sugar spelling", async () => {
    const sugarUri = "file:///workspace/examples/sugar.rho";
    const sugarSource = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "a,b";',
      '  let parts = s.split(",");',
      "  parts.len() as i32",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(sugarUri, sugarSource));
    await waitFor(() => fake.diagnostics.has(sugarUri), "the sugar document's diagnostics");

    // The caret right after `s.`: the receiver's own vocabulary (len, chars,
    // …) and, below it, the imported unit's fns whose first parameter accepts
    // the receiver — the method-sugar spelling with the call pre-filled.
    const items = await fake.providers.completion[0].provideCompletionItems(
      document(sugarUri, sugarSource),
      new fake.vscode.Position(4, 16),
      invokeCtx(),
      cancelToken(),
    );
    const split = items.find((item) => item.label === "text.split");
    assert.ok(split !== undefined, `the sugar item should be offered (got: ${items.map((i) => i.label).join(", ")})`);
    assert.match(
      typeof split.detail === "string" ? split.detail : "",
      /fn text.split\(s: string, sep: string\) -> Array\[string\]/,
      `the qualified signature rides in detail (got: ${JSON.stringify(split.detail)})`,
    );
    // The insert is a full call with the receiver already in place: a snippet,
    // so the remaining parameters walk with Tab.
    assert.ok(split.insertText instanceof fake.vscode.SnippetString, "the pre-filled call is a snippet");
    assert.equal(split.insertText.value, "text.split(s, ${1:sep})$0");
    // The receiver's own members still answer first.
    assert.ok(items.some((item) => item.label === "len"), "the builtin members stay in the list");
  });

  it("carries a std unit's doc comment in the hover of a method-sugar call", async () => {
    const sugarUri = "file:///workspace/examples/sugar.rho";
    const sugarSource = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "a,b";',
      '  let parts = s.split(",");',
      "  parts.len() as i32",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(sugarUri, sugarSource));
    await waitFor(() => fake.diagnostics.has(sugarUri), "the sugar document's diagnostics");
    const hover = await fake.providers.hover[0].provideHover(
      document(sugarUri, sugarSource),
      new fake.vscode.Position(4, 18), // the `split` of the sugar call
      {},
    );
    assert.ok(hover !== undefined, "hover answers on the sugar call");
    const text = Array.isArray(hover.contents)
      ? hover.contents.map((entry) => entry.value ?? String(entry)).join("\n")
      : hover.contents.value;
    assert.match(text, /\(function\) fn text.split\(s: string, sep: string\) -> Array\[string\]/);
    assert.match(text, /Split `s` on every occurrence/, "the unit's doc comment rides along");
  });

  it("merges an imported file's diagnostics under their own URI beside the root's import line", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const dir = mkdtempSync(join(tmpdir(), "rho-vscode-peruri-"));
    try {
      // A broken sibling the editor never opens: the root's project walk
      // publishes its findings twice — remapped onto the import line for the
      // root, and at the sibling's own coordinates under its own URI.
      const vecPath = join(dir, "vec.rho");
      writeFileSync(vecPath, "pub fn broken() -> i32 {\n  return ghost;\n}\n");
      const mainPath = join(dir, "main.rho");
      const mainSource = 'import "vec";\n\nfn main() -> i32 {\n  vec.broken()\n}\n';
      writeFileSync(mainPath, mainSource);
      const uri = pathToFileURL(mainPath).href;
      const vecUri = pathToFileURL(vecPath).href;

      fake.events.open.emit(document(uri, mainSource));
      await waitFor(
        () => (fake.diagnostics.get(uri) ?? []).some((d) => d.message.includes("vec.rho:")),
        "the import-line remap on the root",
      );
      await waitFor(() => fake.diagnostics.has(vecUri), "the sibling's own publish");

      // The sibling's entry is the merge the client must not drop: it lives
      // under its own URI at the sibling's own coordinates, with the raw
      // message (the file prefix belongs to the import-line remap only).
      const own = fake.diagnostics.get(vecUri);
      assert.ok(own.length >= 1, `the sibling publishes its own diagnostics: ${JSON.stringify(own)}`);
      const ghost = own.find((d) => /ghost/.test(d.message));
      assert.ok(ghost !== undefined, `the undefined-variable error is among them: ${JSON.stringify(own.map((d) => d.message))}`);
      assert.deepEqual(
        [ghost.range.start.line, ghost.range.start.character],
        [1, 9],
        "the position is the sibling's own `ghost` token, not the import line",
      );
      assert.ok(!ghost.message.startsWith("vec.rho:"), "the raw message carries no file prefix");

      // The root's entry holds the remap on the import line, beside the
      // sibling's publish — one collection, two URIs, both kept.
      const remapped = (fake.diagnostics.get(uri) ?? []).find((d) => d.message.includes("vec.rho:"));
      assert.ok(remapped !== undefined);
      assert.equal(remapped.range.start.line, 0, "the remap lands on the import line");
      assert.ok(/ghost/.test(remapped.message), "the remap carries the finding");

      // The sibling heals on disk: the watcher tells the server, and both
      // URIs clear.
      writeFileSync(vecPath, "pub fn broken() -> i32 {\n  return 1;\n}\n");
      fake.events.watcherChange.emit({ toString: () => vecUri });
      await waitFor(() => (fake.diagnostics.get(uri) ?? []).length === 0, "the root clears");
      await waitFor(() => (fake.diagnostics.get(vecUri) ?? []).length === 0, "the sibling clears");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores documents in other languages", async () => {
    fake.events.open.emit(document("file:///workspace/readme.md", "# rho\n", "markdown"));
    await delay(150);
    assert.equal(fake.diagnostics.has("file:///workspace/readme.md"), false);
  });

  it("restarts the server on command, under a progress notification", async () => {
    const before = initialized();
    await fake.commands.get("rho.restartServer")();
    await waitFor(() => initialized() === before + 1, "the server to start again");
    assert.equal(fake.progressCalls.length, 1, "the restart runs under withProgress");
    assert.match(fake.progressCalls[0].title, /rho language server/);
  });

  it("answers the debug adapter command with the checkout's built rho-dap", async () => {
    // The `rho` debug launch resolves its adapter through this command (the
    // debuggers contribution's adapterExecutableCommand): the answer is the
    // executable shape VS Code spawns, and with untouched settings in a
    // workspace checkout it is the sibling build under the host's Node.
    const handler = fake.commands.get("rho.rhoDapCommand");
    assert.ok(handler, "the adapter command is registered on activation");
    const launch = handler();
    assert.deepEqual(Object.keys(launch).sort(), ["args", "command"], "the DebugAdapterExecutable shape");
    assert.equal(launch.command, process.execPath, "the sibling build runs under the host's Node");
    assert.match(launch.args[0], /lsp[/\\]dist[/\\]src[/\\]debug[/\\]main\.js$/, "the sibling adapter build");
    assert.ok(existsSync(launch.args[0]), "the adapter exists: run `pnpm build` first");
  });

  it("applies a changed rho.lsp.changeDebounceMs on restart, without a reload", async () => {
    const debounceUri = "file:///workspace/examples/debounce-restart.rho";
    const healthy = "fn main() -> i32 { 0 }\n";
    fake.events.open.emit(document(debounceUri, source));
    await waitFor(
      () => fake.diagnostics.has(debounceUri),
      "the first analysis (the baseline the debounce test needs)",
    );
    fake.diagnostics.delete(debounceUri);

    // A restart is the documented way to apply rho.lsp.* changes; the
    // debounce window must be re-read with the rest, or the promise breaks.
    // The restarted server re-opens the editor's open documents (the real
    // host's textDocuments), so the later edit lands on a live document.
    // The applied window is read off the rebuilt scheduler — a wall-clock
    // bound here would measure the analysis worker's round trip on a shared
    // machine, not the configuration law this test exists for.
    assert.equal(clientWindowMs(), 150, "the window before the restart is the configured one");
    fake.config["changeDebounceMs"] = 5;
    fake.vscode.workspace.textDocuments = [document(debounceUri, source)];
    await fake.commands.get("rho.restartServer")();
    await waitFor(() => initialized() === 3, "the restarted handshake");
    await waitFor(() => fake.diagnostics.has(debounceUri), "the re-opened document's diagnostics");
    assert.equal(clientWindowMs(), 5, "the restart re-read the debounce window");
    fake.diagnostics.delete(debounceUri);
    fake.events.change.emit({ document: document(debounceUri, healthy, "rho", 2) });
    await waitFor(() => fake.diagnostics.has(debounceUri), "the quick didChange flush");

    // Put the shared configuration back the way the other tests expect it.
    fake.config["changeDebounceMs"] = 150;
    fake.vscode.workspace.textDocuments = [];
    await fake.commands.get("rho.restartServer")();
    await waitFor(() => initialized() === 4, "the final handshake");
    fake.diagnostics.delete(debounceUri);
  });

  it("forwards the rho section: initializationOptions at the handshake, a settings push on change", async () => {
    // The section the extension builds from the workspace configuration:
    // the shape the server merges its rho.inlay/lint/format knobs and its
    // rho.analysis degrade budgets from.
    const section = extension.rhoSection();
    assert.deepEqual(section, {
      inlay: { typeHints: true, parameterHints: true },
      lint: { disabled: [] },
      format: { enabled: true },
      analysis: {
        analysisTimeoutMs: 30000,
        requestTimeoutMs: 10000,
        maxDocumentBytes: 1048576,
      },
    });

    // One document carrying both a lint warning and a multi-argument call:
    // the lint knob is publish-shaped (a change republishes), the inlay
    // knob pull-shaped (the next request answers under it).
    const cfgUri = "file:///workspace/examples/configured.rho";
    const cfgSource = [
      "fn connect(host: string, port: i32) -> i32 {",
      "  port",
      "}",
      "",
      "fn main() -> i32 {",
      "  let a = 1.5;",
      "  let b = 2.5;",
      "  let n = a + b;",
      "  n + n;",
      '  let code = connect("rho.dev", 7070);',
      "  if a == b { return 1; }",
      "  code",
      "}",
    ].join("\n");
    fake.events.open.emit(document(cfgUri, cfgSource));
    await waitFor(
      () => (fake.diagnostics.get(cfgUri) ?? []).some((d) => codeOf(d) === "W0015"),
      "the discarded-result warning",
    );
    const inlayProvider = fake.providers.inlayHints[0];
    const hints = await inlayProvider.provideInlayHints(
      document(cfgUri, cfgSource),
      new fake.vscode.Range(0, 0, 99, 0),
      cancelToken(),
    );
    assert.ok(
      hints.some((hint) => hint.kind === fake.vscode.InlayHintKind.Parameter && hint.label === "host:"),
      "the parameter hints answer while the knob is on",
    );

    // rho.lint.disabled = ["W0015"]: the push goes out, and the server
    // re-publishes every open document under the new filter — no buffer
    // edit touched (the collection holds the newest publish's list).
    fake.config["disabled"] = ["W0015"];
    fake.events.configChange.emit({
      affectsConfiguration: (section) => section === "rho.lint" || section === "rho",
    });
    await waitFor(
      () => (fake.diagnostics.get(cfgUri) ?? []).every((d) => d.code !== "W0015"),
      "the republish under the narrowed lint filter",
    );
    assert.ok(
      (fake.diagnostics.get(cfgUri) ?? []).some((d) => codeOf(d) === "W0016"),
      "the untouched lint survives the filter",
    );

    // rho.inlay.parameterHints = false: the pull-shaped knob — the next
    // inlay request answers without the call-site labels, the type hints
    // untouched.
    fake.config["parameterHints"] = false;
    fake.events.configChange.emit({
      affectsConfiguration: (section) => section === "rho.inlay",
    });
    const after = await inlayProvider.provideInlayHints(
      document(cfgUri, cfgSource),
      new fake.vscode.Range(0, 0, 99, 0),
      cancelToken(),
    );
    assert.ok(
      after.every((hint) => hint.kind !== fake.vscode.InlayHintKind.Parameter),
      `the parameter hints are gone: ${JSON.stringify(after)}`,
    );
    assert.ok(after.some((hint) => hint.kind === fake.vscode.InlayHintKind.Type), "the type hints stay");

    // The merge is key-wise: a format-knob change must not resurrect the
    // parameter hints.
    fake.config["enabled"] = false;
    fake.events.configChange.emit({
      affectsConfiguration: (section) => section === "rho.format",
    });
    const stillOff = await inlayProvider.provideInlayHints(
      document(cfgUri, cfgSource),
      new fake.vscode.Range(0, 0, 99, 0),
      cancelToken(),
    );
    assert.ok(stillOff.every((hint) => hint.kind !== fake.vscode.InlayHintKind.Parameter));
    const refused = await fake.providers.formatting[0].provideDocumentFormattingEdits(
      document(cfgUri, cfgSource),
      {},
      cancelToken(),
    );
    assert.equal(refused, undefined, "rho.format.enabled = false stops the formatting service");

    // Put the shared configuration back the way the other tests expect it.
    fake.config["disabled"] = [];
    fake.config["parameterHints"] = true;
    fake.config["enabled"] = true;
    fake.events.configChange.emit({
      affectsConfiguration: () => true,
    });
    await waitFor(
      () => (fake.diagnostics.get(cfgUri) ?? []).some((d) => codeOf(d) === "W0015"),
      "the warning restored after the filter empties",
    );
    fake.diagnostics.delete(cfgUri);
  });

  it("troubleshoots the toolchain from the command: the missing-CLI dialog with the fixes", async () => {
    fake.statusChoices.push("Copy install command");
    await fake.commands.get("rho.showInstallHelp")();
    assert.ok(
      fake.output.lines.some((line) => line.includes("The rho CLI was not found")),
      "the dialog explains the failure",
    );
    assert.deepEqual(fake.vscode.env.clipboard.written, ["npm install -g @play-rho/cli"]);
  });

  it("troubleshoots the toolchain from the command: a healthy CLI answers instead of the dialog", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "rho-vscode-healthy-cli-"));
    try {
      const cli = join(scratch, "rho-stub");
      writeFileSync(cli, '#!/bin/sh\necho "rho 9.8.7 — stub build"\n', { mode: 0o755 });
      fake.config["cli.path"] = cli;
      const dialogLinesBefore = fake.output.lines.filter((line) => line.includes("The rho CLI was not found")).length;
      await fake.commands.get("rho.showInstallHelp")();
      assert.ok(
        fake.output.lines.some((line) => line.includes("[info] The rho CLI is healthy") && line.includes("9.8.7")),
        "a healthy CLI is reported, no install dialog",
      );
      const dialogLinesAfter = fake.output.lines.filter((line) => line.includes("The rho CLI was not found")).length;
      assert.equal(dialogLinesAfter, dialogLinesBefore, "the healthy run shows no install dialog");
    } finally {
      fake.config["cli.path"] = "rho-missing-on-purpose";
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // The editing capabilities: semantic tokens, quick fixes, range formatting,
  // selection ranges, workspace symbols, watched-file republishing.
  // -------------------------------------------------------------------------

  /** One semantic token decoded from the delta-encoded wire data. */
  function decodeSemanticTokens(data) {
    const tokens = [];
    let line = 0;
    let character = 0;
    for (let i = 0; i + 4 < data.length; i += 5) {
      if (data[i] !== 0) character = 0;
      line += data[i];
      character += data[i + 1];
      tokens.push({
        line,
        character,
        length: data[i + 2],
        type: fake.semanticLegends[0].tokenTypes[data[i + 3]],
        modifiers: fake.semanticLegends[0].tokenModifiers.filter(
          (_, bit) => (data[i + 4] & (1 << bit)) !== 0,
        ),
      });
    }
    return tokens;
  }

  const semanticUri = "file:///workspace/examples/semantics.rho";
  const semanticSource = "fn main() -> i32 {\n  let mut n = 0;\n  n += 1;\n  n\n}\n";

  it("paints the real token stream: keywords, numbers, operators, mutable variables", async () => {
    fake.events.open.emit(document(semanticUri, semanticSource));
    await waitFor(() => fake.diagnostics.has(semanticUri), "the semantic document's diagnostics");

    const result = await fake.providers.semanticTokens[0].provideDocumentSemanticTokens(
      document(semanticUri, semanticSource),
      {},
    );
    assert.ok(result instanceof fake.vscode.SemanticTokens, "the data lands in a SemanticTokens");
    const tokens = decodeSemanticTokens([...result.data]);
    assert.ok(tokens.length > 0, "the document yields tokens");

    const at = (line, character) =>
      tokens.find((t) => t.line === line && t.character === character);
    assert.equal(at(0, 0)?.type, "keyword", "`fn` is a keyword");
    assert.equal(at(0, 0)?.length, 2);
    assert.equal(at(0, 3)?.type, "function", "the declared `main` is a function");
    assert.deepEqual(at(0, 3)?.modifiers, ["declaration"]);
    assert.equal(at(1, 2)?.type, "keyword", "`let` is a keyword");
    assert.equal(at(1, 6)?.type, "keyword", "`mut` is a keyword");
    assert.equal(at(1, 10)?.type, "variable", "the `n` binding is a variable");
    assert.deepEqual(
      at(1, 10)?.modifiers.sort(),
      ["declaration", "modification"],
      "a `let mut` binding declares and is mutable",
    );
    assert.equal(at(1, 14)?.type, "number");
    assert.equal(at(2, 2)?.type, "variable", "the use of `n` is a variable");
    assert.deepEqual(
      at(2, 2)?.modifiers,
      ["modification"],
      "every occurrence of a `let mut` binding reads as mutable",
    );
    assert.equal(at(2, 4)?.type, "operator", "`+=` is an operator");
    assert.equal(at(2, 7)?.type, "number");

    // Tokens arrive in order and never overlap.
    for (let i = 1; i < tokens.length; i++) {
      const prev = tokens[i - 1];
      const current = tokens[i];
      const before = prev.line < current.line || prev.character + prev.length <= current.character;
      assert.ok(before, `token ${i} overlaps its predecessor`);
    }
  });

  it("prints the inferred type after an unannotated let as an inlay hint", async () => {
    const hintUri = "file:///workspace/examples/hints.rho";
    const hintSource = [
      "fn main() -> i32 {",
      "  let n = 3;",
      "  let annotated: f64 = 1.0;",
      "  n",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(hintUri, hintSource));
    await waitFor(() => fake.diagnostics.has(hintUri), "the hint document's diagnostics");

    const provider = fake.providers.inlayHints[0];
    const hints = await provider.provideInlayHints(
      document(hintUri, hintSource),
      new fake.vscode.Range(0, 0, 5, 0),
      cancelToken(),
    );
    assert.ok(Array.isArray(hints), "the provider answers with hints");
    assert.equal(hints.length, 1, `only the unannotated binding hints: ${JSON.stringify(hints)}`);
    assert.equal(hints[0].label, ": i32");
    assert.deepEqual([hints[0].position.line, hints[0].position.character], [1, 7]);
    assert.equal(hints[0].kind, fake.vscode.InlayHintKind.Type);
    assert.deepEqual(
      [hints[0].paddingLeft, hints[0].paddingRight],
      [false, false],
      "the label carries its own leading ': '",
    );

    // A narrow range that misses the binding hints nothing.
    const elsewhere = await provider.provideInlayHints(
      document(hintUri, hintSource),
      new fake.vscode.Range(3, 0, 4, 0),
      cancelToken(),
    );
    assert.deepEqual(elsewhere, [], "the range filter keeps hints out of unrelated lines");
  });

  const fixUri = "file:///workspace/examples/fix.rho";
  const fixSource = [
    "fn fib(n: i32) -> i32 {",
    "  n",
    "}",
    "",
    "fn main() -> i32 {",
    "  fib[i32](5)",
    "}",
    "",
  ].join("\n");
  /** The code actions the editor would see for `needle`'s line. */
  async function actionsFor(uri, source, needle, publishedOnly = true) {
    const line = source.split("\n").findIndex((text) => text.includes(needle));
    assert.ok(line >= 0, `fixture must contain '${needle}'`);
    const contextDiagnostics = publishedOnly
      ? (fake.diagnostics.get(uri) ?? []).filter((d) => d.range.start.line === line)
      : [];
    return fake.providers.codeActions[0].provideCodeActions(
      document(uri, source),
      new fake.vscode.Range(line, 0, line, source.split("\n")[line].length),
      { diagnostics: contextDiagnostics },
      {},
    );
  }

  /** One TextEdit applied over the source: the edits are non-overlapping
   * (the server's law), so applying right-to-left keeps every later
   * offset valid exactly the way an editor applies them. */
  function applyEdits(source, edits) {
    const at = (position) => {
      let offset = 0;
      for (let l = 0; l < position.line; l++) offset = source.indexOf("\n", offset) + 1;
      return offset + position.character;
    };
    let result = source;
    const ordered = [...edits].sort(
      (a, b) => at(b.range.start) - at(a.range.start) || at(b.range.end) - at(a.range.end),
    );
    for (const edit of ordered) {
      const start = at(edit.range.start);
      const end = at(edit.range.end);
      result = result.slice(0, start) + edit.newText + result.slice(end);
    }
    return result;
  }

  it("offers the turbofish quick fix and its edit deletes the bracket group", async () => {
    fake.events.open.emit(document(fixUri, fixSource));
    await waitFor(() => (fake.diagnostics.get(fixUri) ?? []).length > 0, "the turbofish diagnostics");

    const actions = await actionsFor(fixUri, fixSource, "fib[i32]");
    const fix = actions.find((action) => action.title.includes("Remove explicit type arguments"));
    assert.ok(fix !== undefined, `expected the turbofish fix, got ${actions.map((a) => a.title)}`);
    assert.equal(fix.kind, fake.vscode.CodeActionKind.QuickFix);
    const edits = [];
    for (const [uri, list] of collectChanges(fix.edit)) {
      assert.equal(fromRealUri(uri), fixUri, "the edit targets the same document");
      edits.push(...list);
    }
    const fixed = applyEdits(fixSource, edits);
    assert.ok(fixed.includes("fib(5)"), `the bracket group must go: ${JSON.stringify(fixed)}`);
    assert.ok(!fixed.includes("[i32]"), `the whole group must go: ${JSON.stringify(fixed)}`);
  });

  it("offers to implement a trait impl's missing methods and the edit compiles", async () => {
    const implUri = "file:///workspace/examples/impl-missing.rho";
    const implSource = [
      "trait Draw {",
      "  fn area(self) -> i32;",
      "  fn name(self) -> string;",
      "  fn draw(self) -> i32;",
      "}",
      "",
      "struct Point {",
      "  x: i32,",
      "}",
      "",
      "impl Draw for Point {",
      "  fn draw(self) -> i32 {",
      "    self.x",
      "  }",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(implUri, implSource));
    await waitFor(() => fake.diagnostics.has(implUri), "the impl document's diagnostics");

    // The caret on the impl's line: the action answers with no diagnostic
    // attached, the way the lightbulb asks for it.
    const actions = await fake.providers.codeActions[0].provideCodeActions(
      document(implUri, implSource),
      new fake.vscode.Range(10, 0, 10, 18),
      { diagnostics: [] },
      {},
    );
    const implement = actions.find((action) => action.title.includes("Implement the 2 missing Draw methods"));
    assert.ok(implement !== undefined, `expected the impl action, got ${actions.map((a) => a.title)}`);
    const edits = [];
    for (const list of collectChanges(implement.edit).values()) edits.push(...list);
    const fixed = applyEdits(implSource, edits);
    assert.ok(fixed.includes("fn area(self) -> i32 {"), "the area stub");
    assert.ok(fixed.indexOf("fn area") < fixed.indexOf("fn name"), "trait order");
    assert.ok(fixed.indexOf("fn name") < fixed.indexOf("fn draw"), "ahead of the existing method");
  });

  /** Every edits list of a WorkspaceEdit, paired with its target uri. */
  function collectChanges(edit) {
    const byUri = new Map();
    for (const replacement of edit.replacements) {
      const list = byUri.get(replacement.uri) ?? [];
      list.push({ range: replacement.range, newText: replacement.newText });
      byUri.set(replacement.uri, list);
    }
    return byUri;
  }

  it("renames an unknown name to its single close candidate and refuses ties", async () => {
    const typoUri = "file:///workspace/examples/typo.rho";
    const typoSource = [
      "fn main() -> i32 {",
      "  let valu = 1;",
      "  value",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(typoUri, typoSource));
    await waitFor(() => (fake.diagnostics.get(typoUri) ?? []).length > 0, "the typo diagnostics");

    const actions = await actionsFor(typoUri, typoSource, "value");
    const fix = actions.find((action) => action.title === "Did you mean 'valu'?");
    assert.ok(fix !== undefined, `expected the rename fix, got ${actions.map((a) => a.title)}`);
    const edits = [];
    for (const list of collectChanges(fix.edit).values()) edits.push(...list);
    const fixed = applyEdits(typoSource, edits);
    assert.ok(fixed.includes("  valu\n}"), `the use must be renamed: ${JSON.stringify(fixed)}`);

    // Two equally close candidates: no rename action at all.
    const tieUri = "file:///workspace/examples/tie.rho";
    const tieSource = ["fn abcd() -> i32 { 1 }", "fn abce() -> i32 { 2 }", "fn main() -> i32 {", "  abcf", "}", ""].join("\n");
    fake.events.open.emit(document(tieUri, tieSource));
    await waitFor(() => (fake.diagnostics.get(tieUri) ?? []).length > 0, "the tie diagnostics");
    const tieActions = await actionsFor(tieUri, tieSource, "abcf");
    assert.deepEqual(
      tieActions.filter((action) => action.title.startsWith("Did you mean")),
      [],
      "two equally close candidates must produce no rename fix",
    );
  });

  it("offers an import for a name exactly one sibling file pub-exports", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const dir = mkdtempSync(join(tmpdir(), "rho-vscode-import-"));
    try {
      const vecPath = join(dir, "vec.rho");
      writeFileSync(vecPath, "pub fn make(x: i32, y: i32) -> i32 {\n  x + y\n}\n");
      const otherPath = join(dir, "other.rho");
      writeFileSync(otherPath, "pub fn make() -> i32 { 0 }\n");
      const mainPath = join(dir, "main.rho");
      const mainSource = "fn main() -> i32 {\n  make(1, 2)\n}\n";
      writeFileSync(mainPath, mainSource);
      const uri = pathToFileURL(mainPath).href;

      fake.events.open.emit(document(uri, mainSource));
      await waitFor(() => (fake.diagnostics.get(uri) ?? []).length > 0, "the undefined diagnostics");

      // Two unimported siblings export `make`: the offer would be a guess,
      // so there is none.
      const ambiguous = await actionsFor(uri, mainSource, "make");
      assert.deepEqual(
        ambiguous.filter((action) => action.title.startsWith("Import")),
        [],
        "an ambiguous import must not be offered",
      );

      // One exporter left: the insertion appears, after any existing imports
      // once one exists.
      rmSync(otherPath);
      const withImport = 'import "side";\n\nfn main() -> i32 {\n  make(1, 2)\n}\n';
      writeFileSync(join(dir, "side.rho"), "fn side() -> i32 { 0 }\n");
      fake.events.change.emit({ document: document(uri, withImport, "rho", 2) });
      await waitFor(() => (fake.diagnostics.get(uri) ?? []).length > 0, "the diagnostics after the change");
      const actions = await actionsFor(uri, withImport, "make");
      // The offer names the module, not the file: an import names a module.
      const fix = actions.find((action) => action.title === 'Import "vec"');
      assert.ok(fix !== undefined, `expected the import fix, got ${actions.map((a) => a.title)}`);
      const edits = [];
      for (const list of collectChanges(fix.edit).values()) edits.push(...list);
      const fixed = applyEdits(withImport, edits);
      assert.match(
        fixed,
        /^import "side\";\nimport "vec\";/,
        "the new import lands after the existing ones",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("formats only the enclosing declaration and proves the splice exact", async () => {
    const rangeUri = "file:///workspace/examples/range-format.rho";
    const source = [
      "fn ok() -> i32 {",
      "  1",
      "}",
      "",
      "fn messy() -> i32 {",
      "  let total=1;",
      "    total+0",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(rangeUri, source));
    await waitFor(() => fake.diagnostics.has(rangeUri), "the range-format document's diagnostics");

    const messyLine = source.split("\n").findIndex((text) => text.includes("total=1"));
    const edits = await fake.providers.rangeFormatting[0].provideDocumentRangeFormattingEdits(
      document(rangeUri, source),
      new fake.vscode.Range(messyLine, 0, messyLine, source.split("\n")[messyLine].length),
      { tabSize: 2, insertSpaces: true },
      cancelToken(),
    );
    assert.ok(Array.isArray(edits));
    assert.equal(edits.length, 1);
    const start = edits[0].range.start;
    assert.equal(start.line, 4, "the edit starts at the messy declaration");
    const spliced = applyEdits(source, [
      { range: edits[0].range, newText: edits[0].newText },
    ]);
    assert.ok(spliced.includes("fn ok() -> i32 {\n  1\n}"), "the formatted neighbor stays byte-identical");
    assert.ok(spliced.includes("let total = 1;"), "the messy declaration is formatted");
    assert.ok(spliced.includes("total + 0"), "the messy expression is formatted");

    // A range over top-level whitespace (between the declarations) refuses.
    const between = await fake.providers.rangeFormatting[0].provideDocumentRangeFormattingEdits(
      document(rangeUri, source),
      new fake.vscode.Range(3, 0, 3, 1),
      { tabSize: 2, insertSpaces: true },
      cancelToken(),
    );
    assert.equal(between, undefined, "no declaration, no range format");
  });

  it("grows a selection from the token outward along the AST", async () => {
    const selectionUri = "file:///workspace/examples/selection.rho";
    const source = "fn main() -> i32 {\n  let a = 1 + 2;\n  a\n}\n";
    fake.events.open.emit(document(selectionUri, source));
    await waitFor(() => fake.diagnostics.has(selectionUri), "the selection document's diagnostics");

    const ranges = await fake.providers.selectionRanges[0].provideSelectionRanges(
      document(selectionUri, source),
      [new fake.vscode.Position(1, 11)], // the `1`
      {},
    );
    assert.equal(ranges.length, 1);
    let chainLength = 0;
    let entry = ranges[0];
    let previous = undefined;
    while (entry !== undefined) {
      assert.ok(entry.range.start !== undefined && entry.range.end !== undefined, "a VS Code range");
      if (previous !== undefined) {
        assert.ok(
          entry.range.start.line < previous.range.start.line ||
            (entry.range.start.line === previous.range.start.line &&
              entry.range.start.character <= previous.range.start.character),
          "each parent starts at or before its child",
        );
        assert.ok(
          entry.range.end.line > previous.range.end.line ||
            (entry.range.end.line === previous.range.end.line &&
              entry.range.end.character >= previous.range.end.character),
          "each parent ends at or after its child",
        );
      }
      previous = entry;
      entry = entry.parent;
      chainLength++;
    }
    assert.ok(chainLength >= 3, `the chain reaches the whole document: ${chainLength} links`);
    assert.equal(previous.range.start.line, 0, "the outermost range starts at the file");
  });

  it("finds workspace symbols across the open project's files", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const dir = mkdtempSync(join(tmpdir(), "rho-vscode-symbols-"));
    try {
      const vecPath = join(dir, "vec.rho");
      writeFileSync(vecPath, "pub fn make(x: i32, y: i32) -> i32 {\n  x + y\n}\n");
      const mainPath = join(dir, "main.rho");
      const mainSource = [
        'import "vec";',
        "",
        "struct Order {",
        "  id: i32,",
        "}",
        "",
        "fn main() -> i32 {",
        "  let n = vec.make(1, 2);",
        "  n",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, mainSource);
      const uri = pathToFileURL(mainPath).href;
      const vecUri = pathToFileURL(vecPath).href;

      fake.events.open.emit(document(uri, mainSource));
      await waitFor(() => fake.diagnostics.has(uri), "the symbols document's diagnostics");

      const symbols = await fake.providers.workspaceSymbols[0].provideWorkspaceSymbols("", {});
      assert.ok(Array.isArray(symbols));
      const byName = new Map(symbols.map((symbol) => [`${symbol.containerName ?? ""}.${symbol.name}`, symbol]));
      assert.equal(byName.get(".main").location.uri.toString(), uri);
      assert.equal(byName.get(".main").kind, fake.vscode.SymbolKind.Function);
      assert.equal(byName.get("Order.id").kind, fake.vscode.SymbolKind.Field);
      // The imported module's declaration lands in its own file.
      const make = byName.get("vec.make");
      assert.ok(make !== undefined, `expected vec.make in ${[...byName.keys()]}`);
      assert.equal(make.location.uri.toString(), vecUri);

      // Fuzzy subsequence query: the prelude's merge carries the intrinsic
      // module's pub surface into every composite ahead of the file's own
      // imports (core/raw rides core.builtins), so the lead is the
      // compiler-owned vocabulary's own match; the project's own match
      // answers beside it under its unit's container, and the dependency
      // units' std pub surface joins the answer — every name still answers
      // the query by fuzzy subsequence.
      const fuzzy = await fake.providers.workspaceSymbols[0].provideWorkspaceSymbols("mk", {});
      assert.equal(fuzzy[0].name, "mapKeys");
      assert.equal(fuzzy[0].containerName, "raw");
      const projectMatch = fuzzy.find((symbol) => symbol.name === "make");
      assert.ok(
        projectMatch !== undefined && projectMatch.containerName === "vec",
        `the project's own match must answer under its unit: ${JSON.stringify(fuzzy.map((s) => `${s.containerName ?? ""}.${s.name}`))}`,
      );
      for (const symbol of fuzzy) {
        const lower = symbol.name.toLowerCase();
        const m = lower.indexOf("m");
        assert.ok(m !== -1 && lower.indexOf("k", m + 1) !== -1, symbol.name);
      }
      const none = await fake.providers.workspaceSymbols[0].provideWorkspaceSymbols("zzzz", {});
      assert.deepEqual(none, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("republishes an importer's diagnostics when its dependency changes on disk", async () => {
    const { mkdtempSync, writeFileSync, rmSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const dir = mkdtempSync(join(tmpdir(), "rho-vscode-watch-"));
    try {
      const vecPath = join(dir, "vec.rho");
      const healthyVec = "pub fn make(x: i32, y: i32) -> i32 {\n  x + y\n}\n";
      writeFileSync(vecPath, healthyVec);
      const mainPath = join(dir, "main.rho");
      const mainSource = 'import "vec";\n\nfn main() -> i32 {\n  vec.make(1, 2)\n}\n';
      writeFileSync(mainPath, mainSource);
      const uri = pathToFileURL(mainPath).href;

      fake.events.open.emit(document(uri, mainSource));
      await waitFor(() => fake.diagnostics.has(uri), "the watcher project's diagnostics");
      assert.equal((fake.diagnostics.get(uri) ?? []).length, 0, "the healthy project is clean");

      // The dependency breaks on disk (closed in the editor): the importer
      // must republish with the error on its import line.
      writeFileSync(vecPath, "fn broken() -> i32 {\n  return ghost;\n}\n");
      fake.events.watcherChange.emit({ toString: () => pathToFileURL(vecPath).href });
      await waitFor(
        () => (fake.diagnostics.get(uri) ?? []).some((d) => d.message.includes("ghost")),
        "the republished import diagnostics",
      );

      // The dependency heals on disk: the importer clears again.
      writeFileSync(vecPath, healthyVec);
      fake.events.watcherChange.emit({ toString: () => pathToFileURL(vecPath).href });
      await waitFor(() => (fake.diagnostics.get(uri) ?? []).length === 0, "the cleared diagnostics");

      // An unrelated .rho file changing does not touch the importer.
      const unrelatedPath = join(dir, "unrelated.rho");
      writeFileSync(unrelatedPath, "fn stray() -> i32 { return nope; }\n");
      fake.events.watcherChange.emit({ toString: () => pathToFileURL(unrelatedPath).href });
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(
        (fake.diagnostics.get(uri) ?? []).length,
        0,
        "an unrelated change must not republish",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers signature help with every overload and the active parameter", async () => {
    const sigUri = "file:///workspace/examples/sig.rho";
    const sigSource = [
      "fn mix(a: i32) -> i32 {",
      "  a",
      "}",
      "",
      "fn mix(a: i32, b: i32, c: i32) -> i32 {",
      "  a + b + c",
      "}",
      "",
      "fn main() -> i32 {",
      "  mix(1, 2, 3)",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(sigUri, sigSource));
    await waitFor(() => fake.diagnostics.has(sigUri), "the signature document's diagnostics");

    const provider = fake.providers.signatureHelp[0];
    const caret = sigSource.indexOf("mix(1, 2, 3") + "mix(1, 2, 3".length;
    const line = sigSource.slice(0, caret).split("\n").length - 1;
    const character = caret - (sigSource.lastIndexOf("\n", caret - 1) + 1);
    const help = await provider.provideSignatureHelp(
      document(sigUri, sigSource),
      new fake.vscode.Position(line, character),
      invokeCtx(),
      cancelToken(),
    );
    assert.ok(help !== undefined);
    assert.deepEqual(
      help.signatures.map((s) => s.label),
      ["fn mix(a: i32) -> i32", "fn mix(a: i32, b: i32, c: i32) -> i32"],
    );
    assert.equal(help.activeSignature, 1, "the arity the argument count fits");
    assert.equal(help.activeParameter, 2, "the caret sits in the third argument");
    const slot = help.signatures[1].parameters[2].label;
    assert.ok(Array.isArray(slot), "parameter labels ride as label-string offsets");
    assert.equal(help.signatures[1].label.slice(slot[0], slot[1]), "c: i32");

    // Off a call: undefined keeps the editor quiet.
    const nothing = await provider.provideSignatureHelp(
      document(sigUri, sigSource),
      new fake.vscode.Position(0, 1),
      invokeCtx(),
      cancelToken(),
    );
    assert.equal(nothing, undefined);
  });

  it("links the import paths that resolve on disk", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const dir = mkdtempSync(join(tmpdir(), "rho-vscode-links-"));
    try {
      const vecPath = join(dir, "vec.rho");
      writeFileSync(vecPath, "pub fn make(x: i32) -> i32 {\n  x\n}\n");
      const mainPath = join(dir, "main.rho");
      const mainSource = 'import "vec";\nimport "ghost";\n\nfn main() -> i32 {\n  vec.make(1)\n}\n';
      writeFileSync(mainPath, mainSource);
      const uri = pathToFileURL(mainPath).href;
      fake.events.open.emit(document(uri, mainSource));
      await waitFor(() => fake.diagnostics.has(uri), "the links document's diagnostics");

      const links = await fake.providers.documentLinks[0].provideDocumentLinks(
        document(uri, mainSource),
        {},
      );
      assert.ok(Array.isArray(links));
      assert.equal(links.length, 1, "the unresolved import gets no link");
      assert.equal(links[0].target.toString(), pathToFileURL(vecPath).href);
      assert.deepEqual(
        [
          links[0].range.start.line,
          links[0].range.start.character,
          links[0].range.end.character,
        ],
        [0, 7, 12],
        "the link covers the path string",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("folds every multi-line declaration body", async () => {
    const foldUri = "file:///workspace/examples/fold.rho";
    const foldSource = [
      "struct Order {",
      "  id: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let o = Order { id: 1 };",
      "  o.id",
      "}",
      "",
      "fn tiny() -> i32 { 0 }",
      "",
    ].join("\n");
    fake.events.open.emit(document(foldUri, foldSource));
    await waitFor(() => fake.diagnostics.has(foldUri), "the folding document's diagnostics");

    const ranges = await fake.providers.foldingRanges[0].provideFoldingRanges(
      document(foldUri, foldSource),
      {},
      cancelToken(),
    );
    assert.ok(Array.isArray(ranges));
    const spans = ranges.map((range) => [range.start, range.end]);
    assert.ok(spans.some(([a, b]) => a === 0 && b === 2), `the struct folds: ${JSON.stringify(spans)}`);
    assert.ok(spans.some(([a, b]) => a === 4 && b === 7), "the function body folds");
    assert.ok(
      spans.every(([a, b]) => a !== b),
      "a one-line declaration has nothing to fold",
    );
  });

  it("debounces didChange: a keystroke burst publishes once, after the window", async () => {
    const burstUri = "file:///workspace/examples/burst.rho";
    const healthy = "fn main() -> i32 {\n  1\n}\n";
    const broken = 'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n';
    fake.events.open.emit(document(burstUri, healthy, "rho", 1));
    await waitFor(() => fake.diagnostics.has(burstUri), "the burst document's diagnostics");
    assert.equal((fake.diagnostics.get(burstUri) ?? []).length, 0);

    // The broken text lands at t=0; the fix lands 20ms later, inside the
    // 150ms window: the coalescer sends only the fix, so the broken state's
    // diagnostics never appear.
    fake.events.change.emit({ document: document(burstUri, broken, "rho", 2) });
    await delay(20);
    fake.events.change.emit({ document: document(burstUri, healthy, "rho", 3) });
    await delay(60);
    assert.equal(
      (fake.diagnostics.get(burstUri) ?? []).length,
      0,
      "no publish inside the window",
    );
    await waitFor(() => fake.diagnostics.has(burstUri), "the post-window publish");
    assert.equal(
      (fake.diagnostics.get(burstUri) ?? []).length,
      0,
      "the coalesced publish is the fix, not the broken snapshot",
    );

    // A request flushes what is pending: the answer cannot be stale.
    fake.events.change.emit({ document: document(burstUri, broken, "rho", 4) });
    await delay(10);
    const hover = await fake.providers.hover[0].provideHover(
      document(burstUri, broken),
      new fake.vscode.Position(0, 4),
      {},
    );
    assert.ok(hover !== undefined, "the flushed state answers the request");
    await waitFor(
      () => (fake.diagnostics.get(burstUri) ?? []).length > 0,
      "the flushed change publishes",
    );
  });
  it("coalesces didChange per key: the last payload scheduled in the window wins", async () => {
    const { ChangeScheduler } = extension;
    const sent = [];
    const scheduler = new ChangeScheduler(40, (entries) => sent.push(...entries));
    scheduler.schedule("a.rho", { v: 1 });
    await delay(10);
    scheduler.schedule("a.rho", { v: 2 });
    scheduler.schedule("b.rho", { v: 1 });
    assert.equal(scheduler.size, 2, "one pending payload per key");
    await delay(80);
    assert.deepEqual(sent, [
      { key: "a.rho", value: { v: 2 } },
      { key: "b.rho", value: { v: 1 } },
    ]);
    scheduler.dispose();
  });

  it("flushNow sends everything pending immediately; cancel drops quietly", async () => {
    const { ChangeScheduler } = extension;
    const sent = [];
    const scheduler = new ChangeScheduler(5000, (entries) => sent.push(...entries));
    scheduler.schedule("a.rho", { v: 1 });
    scheduler.schedule("b.rho", { v: 2 });
    scheduler.flushNow();
    assert.deepEqual(
      sent.map((entry) => entry.key),
      ["a.rho", "b.rho"],
    );
    assert.equal(scheduler.size, 0);
    scheduler.schedule("c.rho", { v: 3 });
    scheduler.cancel("c.rho");
    scheduler.flushNow();
    assert.equal(sent.length, 2, "a cancelled payload never sends");
    scheduler.dispose();
  });

  // -------------------------------------------------------------------------
  // The production floor: the Refactor and Source menus, Go to
  // Implementation, and Call Hierarchy, each through the real server.
  // -------------------------------------------------------------------------

  it("declares the editor context menus and keybindings for Refactor and Source Action", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const menu = manifest.contributes.menus?.["editor/context"] ?? [];
    assert.ok(
      menu.some((entry) => entry.command === "editor.action.refactor" && entry.when?.includes("editorLangId == rho")),
      "the Refactor entry sits in the editor context menu for rho",
    );
    assert.ok(
      menu.some((entry) => entry.command === "editor.action.sourceAction" && entry.when?.includes("editorLangId == rho")),
      "the Source Action entry sits in the editor context menu for rho",
    );
    const keybindings = manifest.contributes.keybindings ?? [];
    assert.ok(keybindings.some((entry) => entry.command === "editor.action.refactor"), "the Refactor keybinding");
    assert.ok(keybindings.some((entry) => entry.command === "editor.action.sourceAction"), "the Source Action keybinding");
  });

  const refactorUri = "file:///workspace/examples/refactor.rho";
  const refactorSource = ["fn main() -> i32 {", "  let n = 5;", "  n + 1", "}", ""].join("\n");

  it("answers the Refactor menu with Inline variable and only refactors", async () => {
    fake.events.open.emit(document(refactorUri, refactorSource));
    await waitFor(() => fake.diagnostics.has(refactorUri), "the refactor document's diagnostics");
    // The Refactor menu asks for refactor kinds only: the request carries
    // context.only, the server filters, and the answers carry refactor
    // kinds — not a single quick fix masquerading.
    const actions = await fake.providers.codeActions[0].provideCodeActions(
      document(refactorUri, refactorSource),
      // The selection sits on the binding (the caret the Refactor menu
      // carries), not on the line's leading whitespace.
      new fake.vscode.Range(1, 2, 1, 11),
      { diagnostics: [], only: [fake.vscode.CodeActionKind.Refactor] },
      {},
    );
    const inline = actions.find((action) => action.title.includes("Inline variable 'n'"));
    assert.ok(inline !== undefined, `expected the inline action, got ${actions.map((a) => a.title)}`);
    assert.equal(inline.kind.value, "refactor.inline");
    for (const action of actions) {
      assert.ok(action.kind.value.startsWith("refactor"), "context.only keeps other families out");
    }
    const edits = [];
    for (const list of collectChanges(inline.edit).values()) edits.push(...list);
    const applied = applyEdits(refactorSource, edits);
    assert.ok(applied.includes("5 + 1"), `the use is rewritten to the initializer: ${JSON.stringify(applied)}`);
    assert.ok(!applied.includes("let n"), "the binding declaration is gone");
  });

  const importsUri = "file:///workspace/examples/organize.rho";
  const importsSource = [
    'import "zeta";',
    'import "alpha";',
    "",
    "fn main() -> i32 {",
    "  alpha.zero() + zeta.zero()",
    "}",
    "",
  ].join("\n");

  it("answers the Source menu with Organize imports and sorts the block", async () => {
    fake.events.open.emit(document(importsUri, importsSource));
    await waitFor(() => fake.diagnostics.has(importsUri), "the imports document's diagnostics");
    const actions = await fake.providers.codeActions[0].provideCodeActions(
      document(importsUri, importsSource),
      new fake.vscode.Range(0, 0, 0, 14),
      { diagnostics: [], only: [fake.vscode.CodeActionKind.Source] },
      {},
    );
    const organize = actions.find((action) => action.title === "Organize imports");
    assert.ok(organize !== undefined, `expected organize imports, got ${actions.map((a) => a.title)}`);
    assert.equal(organize.kind.value, "source.organizeImports");
    for (const action of actions) {
      assert.ok(action.kind.value.startsWith("source"), "the Source menu gets source actions only");
    }
    const edits = [];
    for (const list of collectChanges(organize.edit).values()) edits.push(...list);
    const applied = applyEdits(importsSource, edits);
    const alpha = applied.indexOf('import "alpha";');
    const zeta = applied.indexOf('import "zeta";');
    assert.ok(
      alpha !== -1 && zeta !== -1 && alpha < zeta,
      `the imports sort by path: ${JSON.stringify(applied)}`,
    );
  });

  const implUri = "file:///workspace/examples/implementations.rho";
  const implSource = [
    "trait Draw {",
    "  fn area(self) -> i32;",
    "}",
    "",
    "struct Point {",
    "  x: i32,",
    "}",
    "",
    "impl Draw for Point {",
    "  fn area(self) -> i32 {",
    "    self.x",
    "  }",
    "}",
    "",
  ].join("\n");

  it("Go to Implementation resolves a trait use to its impls", async () => {
    fake.events.open.emit(document(implUri, implSource));
    await waitFor(() => fake.diagnostics.has(implUri), "the impl document's diagnostics");
    const caretLine = implSource.split("\n").findIndex((text) => text.startsWith("impl Draw"));
    assert.ok(caretLine >= 0);
    const locations = await fake.providers.implementation[0].provideImplementation(
      document(implUri, implSource),
      // Inside `Draw` on the `impl Draw for Point` line.
      new fake.vscode.Position(caretLine, 7),
      {},
    );
    assert.ok(Array.isArray(locations) && locations.length >= 1, "the impl answers");
    assert.equal(fromRealUri(locations[0].uri), implUri, "the impl lives in this file");
  });

  const callsUri = "file:///workspace/examples/calls.rho";
  const callsSource = [
    "fn helper(x: i32) -> i32 {",
    "  x + 1",
    "}",
    "",
    "fn main() -> i32 {",
    "  helper(1)",
    "}",
    "",
  ].join("\n");

  it("Call Hierarchy prepares a fn and walks its incoming calls", async () => {
    fake.events.open.emit(document(callsUri, callsSource));
    await waitFor(() => fake.diagnostics.has(callsUri), "the calls document's diagnostics");
    const items = await fake.providers.callHierarchy[0].prepareCallHierarchy(
      document(callsUri, callsSource),
      // Inside `helper` on its declaration line.
      new fake.vscode.Position(0, 6),
      cancelToken(),
    );
    assert.ok(Array.isArray(items) && items.length === 1, `the helper prepares: ${JSON.stringify(items)}`);
    assert.equal(items[0].name, "helper");
    const incoming = await fake.providers.callHierarchy[0].provideCallHierarchyIncomingCalls(items[0], cancelToken());
    assert.ok(Array.isArray(incoming) && incoming.length === 1, "main calls helper");
    assert.equal(incoming[0].item.name, "main");
    assert.equal(incoming[0].fromRanges.length, 1, "one call site");
  });

  // -------------------------------------------------------------------------
  // The Testing panel: discovery over `rho test --list`, runs by exit
  // status, debug through the rho launch (rho-dap). The CLI is a stub
  // script the tests point rho.cli.path at.
  // -------------------------------------------------------------------------

  const panelScratch = mkdtempSync(join(tmpdir(), "rho-testpanel-"));
  const panelFolder = { name: "panel", index: 0, uri: { fsPath: panelScratch, toString: () => `file://${panelScratch}` } };
  /** The stub CLI: `test --list` names the files in $RHO_FAKE_LIST, `test
   * <file>` passes except for the name in $RHO_FAKE_FAIL (whose output is
   * the suite's ✘ verdict shape). */
  const stubCli = join(panelScratch, "rho-stub");
  writeFileSync(
    stubCli,
    [
      "#!/usr/bin/env node",
      "const args = process.argv.slice(2);",
      'if (args[0] === "test" && args[1] === "--list") {',
      '  const list = (process.env.RHO_FAKE_LIST ?? "a.test.rho b.test.rho").split(" ").filter((name) => name.length > 0);',
      "  for (const name of list) console.log(name);",
      "  process.exit(0);",
      "}",
      'if (args[0] === "test" && args.length === 2) {',
      '  if (args[1] === process.env.RHO_FAKE_FAIL) {',
      '    console.log(`✘ ${args[1]} — main() returned 1`);',
      '    console.log("  the panel refusal: want true, got false");',
      '    console.log("0 passed, 1 failed");',
      "    process.exit(1);",
      "  }",
      "  console.log(`${args[1]}: ok`);",
      "  process.exit(0);",
      "}",
      'console.error("unexpected arguments: " + args.join(" "));',
      "process.exit(2);",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const panelController = () => fake.testControllers[0];
  const runToken = () => ({ isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });
  /** Point the CLI at the stub for one test body, restoring afterwards. */
  async function withPanelCli(body) {
    fake.config["cli.path"] = stubCli;
    fake.vscode.workspace.workspaceFolders = [panelFolder];
    try {
      await body();
    } finally {
      delete process.env.RHO_FAKE_LIST;
      delete process.env.RHO_FAKE_FAIL;
      fake.config["cli.path"] = "rho-missing-on-purpose";
      fake.vscode.workspace.workspaceFolders = undefined;
    }
  }

  it("the Testing panel lists the CLI's test files and tracks the folder", async () => {
    await withPanelCli(async () => {
      assert.ok(panelController(), "activation registered one test controller");
      await extensionApi.refreshTests();
      const items = [...panelController().items.values()];
      assert.deepEqual(
        items.map((item) => item.label).sort(),
        ["a.test.rho", "b.test.rho"],
        "one item per file the CLI names",
      );
      for (const item of items) {
        assert.ok(item.uri.toString().startsWith(`file://${panelScratch}/`), `the item's uri is in the folder: ${item.uri.toString()}`);
        assert.equal(item.uri.fsPath, join(panelScratch, item.label));
      }
      // A file the next listing drops leaves the panel.
      process.env.RHO_FAKE_LIST = "a.test.rho";
      await extensionApi.refreshTests();
      assert.deepEqual(
        [...panelController().items.values()].map((item) => item.label),
        ["a.test.rho"],
        "the vanished file is gone",
      );
      // And back.
      process.env.RHO_FAKE_LIST = "a.test.rho b.test.rho";
      await extensionApi.refreshTests();
      assert.equal(panelController().items.size, 2);
    });
  });

  it("the Testing panel runs the named files and reports the verdict by exit status", async () => {
    await withPanelCli(async () => {
      await extensionApi.refreshTests();
      const a = panelController().items.get(`file://${panelScratch}/a.test.rho`);
      const b = panelController().items.get(`file://${panelScratch}/b.test.rho`);
      assert.ok(a && b, "both files listed");
      process.env.RHO_FAKE_FAIL = "b.test.rho";
      const runProfile = panelController().profiles.find((profile) => profile.kind === fake.vscode.TestRunProfileKind.Run);
      assert.ok(runProfile, "a Run profile exists");
      await runProfile.runHandler({ include: [a, b], exclude: undefined }, runToken());
      assert.equal(panelController().runs.length, 1);
      const run = panelController().runs[0];
      assert.deepEqual(run.passedIds.map((entry) => entry.id), [a.id], "a passes");
      assert.deepEqual(run.failedIds.map((entry) => entry.id), [b.id], "b fails");
      assert.equal(run.failedIds[0].messages[0].message.includes("✘ b.test.rho — main() returned 1"), true, `the digest carries the verdict: ${run.failedIds[0].messages[0].message}`);
      assert.equal(run.failedIds[0].messages[0].message.includes("exit 1"), true, "the exit status is named");
      assert.equal(run.output.includes("b.test.rho: the panel refusal") || run.output.includes("the panel refusal"), true, "the output streams verbatim");
      assert.deepEqual(run.enqueuedIds, [a.id, b.id]);
      assert.deepEqual(run.startedIds, [a.id, b.id]);
      assert.equal(run.ended, true, "the run ends when every file is done");
    });
  });

  it("the Testing panel's Run All runs every listed file, and a cancelled request skips", async () => {
    await withPanelCli(async () => {
      await extensionApi.refreshTests();
      const runProfile = panelController().profiles.find((profile) => profile.kind === fake.vscode.TestRunProfileKind.Run);
      await runProfile.runHandler({ include: undefined, exclude: undefined }, runToken());
      const run = panelController().runs.at(-1);
      assert.deepEqual(
        run.passedIds.map((entry) => entry.id).sort(),
        [`file://${panelScratch}/a.test.rho`, `file://${panelScratch}/b.test.rho`],
        "Run All plays both files",
      );
      assert.equal(run.ended, true);

      const cancelled = { isCancellationRequested: true, onCancellationRequested: () => ({ dispose() {} }) };
      await runProfile.runHandler({ include: undefined, exclude: undefined }, cancelled);
      const skippedRun = panelController().runs.at(-1);
      assert.equal(skippedRun.skippedIds.length, 2, "a cancelled request skips every file");
      assert.equal(skippedRun.ended, true);
    });
  });

  it("the Testing panel's Debug profile launches one test file through the rho launch", async () => {
    await withPanelCli(async () => {
      await extensionApi.refreshTests();
      const a = panelController().items.get(`file://${panelScratch}/a.test.rho`);
      const debugProfile = panelController().profiles.find((profile) => profile.kind === fake.vscode.TestRunProfileKind.Debug);
      assert.ok(debugProfile, "a Debug profile exists");
      const startsBefore = fake.debugStarts.length;
      await debugProfile.runHandler({ include: [a], exclude: undefined }, runToken());
      assert.equal(fake.debugStarts.length, startsBefore + 1, "one debug session starts");
      const { config } = fake.debugStarts.at(-1);
      assert.equal(config.type, "rho", "the launch is the extension's rho debugger (rho-dap)");
      assert.equal(config.request, "launch");
      assert.equal(config.program, join(panelScratch, "a.test.rho"), "the debugged program is the test file");
      assert.equal(config.stopOnEntry, false);
      // A request naming several files refuses instead of guessing.
      const b = panelController().items.get(`file://${panelScratch}/b.test.rho`);
      await debugProfile.runHandler({ include: [a, b], exclude: undefined }, runToken());
      assert.equal(fake.debugStarts.length, startsBefore + 1, "no session for a multi-file request");
      assert.ok(
        fake.output.lines.some((line) => line.includes("debugging runs one test file at a time")),
        "the refusal is explained",
      );
    });
  });

  it("the Testing panel names a discovery failure in its channel instead of throwing", async () => {
    assert.ok(panelController(), "the controller exists");
    // A folder whose `rho test --list` cannot run (the CLI is not probed):
    // the refresh empties the panel and names the reason in the channel.
    fake.vscode.workspace.workspaceFolders = [panelFolder];
    fake.config["cli.path"] = "rho-missing-on-purpose";
    try {
      await extensionApi.refreshTests();
      assert.equal(panelController().items.size, 0, "no items without a working CLI");
      assert.ok(
        fake.output.lines.some((line) => line.includes("rho test --list failed")),
        "the discovery failure is named in the panel's channel",
      );
    } finally {
      fake.vscode.workspace.workspaceFolders = undefined;
    }
  });

  // These two legs sit last on purpose: each one leaves the language server
  // stopped, so nothing after them may need the live client. They pin the
  // client's configuration refusals — the negative rows of the start path.

  it("rho.lsp.enabled = false: the restart leaves the server down, the surface deregistered", async () => {
    const initializedBefore = initialized();
    // The fake's configuration is nameless: the flat key the client start
    // reads for rho.lsp.enabled is "enabled" (rho.format.enabled's own key
    // in the same map — the client start is the only reader left running).
    fake.config["enabled"] = false;
    try {
      await fake.commands.get("rho.restartServer")();
      assert.ok(
        fake.output.lines.some((line) => line.includes("rho-lsp is disabled by configuration")),
        "the start names the knob that stopped it",
      );
      assert.equal(initialized(), initializedBefore, "a disabled server starts no second handshake");
      await waitFor(
        () => fake.providers.hover.length === 0,
        "the stopped client's providers to be disposed",
      );
      assert.equal(
        fake.providers.hover.length,
        0,
        "the stopped client's providers stay gone — the refused start registers none",
      );
      const doc = document(uri, source);
      assert.equal(await extensionApi.semanticTokensFor(doc), undefined, "no client, no tokens");
      assert.equal(
        await extensionApi.inlayHintsFor(doc, new fake.vscode.Range(0, 0, 9, 0)),
        undefined,
        "no client, no hints",
      );
    } finally {
      fake.config["enabled"] = true;
    }
  });

  it("a server command that cannot start: the failure is logged, the api declines, nothing throws", async () => {
    // The flat "path" key the client start reads for rho.lsp.path; a
    // non-default name is never sibling-eligible, so the launch is exactly
    // this command.
    fake.config["path"] = "rho-lsp-not-a-real-binary";
    try {
      // The restart resolves: the spawn failure is caught inside start() and
      // logged, never thrown into the command's caller.
      await fake.commands.get("rho.restartServer")();
      await waitFor(
        () => fake.output.lines.some((line) => line.startsWith("rho-lsp initialization failed:")),
        "the initialization failure line",
      );
      const doc = document(uri, source);
      assert.equal(await extensionApi.semanticTokensFor(doc), undefined, "a failed server answers no tokens");
      assert.equal(
        await extensionApi.inlayHintsFor(doc, new fake.vscode.Range(0, 0, 9, 0)),
        undefined,
        "a failed server answers no hints",
      );
      assert.equal(fake.providers.hover.length, 0, "a failed start registers no providers");
      // The scheduler the start built still answers its pin: the restart
      // re-read the configured window before the launch failed.
      assert.equal(extensionApi.debounceWindowMs(), 150);
    } finally {
      fake.config["path"] = "rho-lsp";
    }
  });
});
