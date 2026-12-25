import * as vscode from "vscode";
import {
  DidChangeConfigurationNotification,
  DidChangeTextDocumentNotification,
  DidSaveTextDocumentNotification,
  DocumentFormattingRequest,
  InlayHintRequest,
  LanguageClient,
  SemanticTokensRequest,
  State,
  type LanguageClientOptions,
  type Middleware,
  type ServerOptions,
} from "vscode-languageclient/node";
import { resolveServerCommand, resolveDapCommand } from "./serverCommand.js";
import { RhoTaskProvider, cliPathOf, runRhoTask } from "./taskProvider.js";
import { degradedPresentation, showToolchainMenu, startStatusBar } from "./statusBar.js";
import { showInstallHelp } from "./cliHelp.js";
import { probeVersionCached } from "./toolchain.js";
import { RhoTestPanel } from "./testing.js";

export { resolveServerCommand, resolveDapCommand } from "./serverCommand.js";
export type { ResolvedServerCommand } from "./serverCommand.js";
export { asRhoDefinition, taskArgs, taskName, discoverTasksIn, manifestExistsAbove, TASK_TYPE, PROBLEM_MATCHER } from "./tasks.js";
export { statusBarPresentation, degradedPresentation, showToolchainMenu } from "./statusBar.js";
export { showInstallHelp } from "./cliHelp.js";
export { parseVersionOutput, probeVersion, probeVersionCached, versionSpawn } from "./toolchain.js";
export { RhoTaskProvider, makeTask, runRhoTask, cliPathOf } from "./taskProvider.js";
export { RhoTestPanel, parseTestFileList, failureSummary } from "./testing.js";

/**
 * How long after the last edit a debounced `textDocument/didChange` waits
 * before the changed document is sent to the language server. The pending
 * payload always travels by itself too: a request flushes it first, so an
 * answer is never computed from stale text.
 */
export const CHANGE_DEBOUNCE_MS_DEFAULT = 200;

/**
 * The server's degraded-latch notification (`rho/degradedState`, the
 * language server's own method): `{ degraded: boolean, failures: number }`,
 * announced once after `initialized` and on every latch and recovery
 * transition. The status bar's second item renders it; the string here is
 * the wire method the server sends (pinned end-to-end by the integration
 * tests, which hear the real server's announcement).
 */
export const DEGRADED_NOTIFICATION = "rho/degradedState";

/**
 * The semantic token legend the extension understands, in the order the
 * server numbers them. The types and modifiers mirror the server's exactly —
 * the wire data is bare indices into this legend, and the editor's legend is
 * built from the server's initialize answer (pinned equal to this one).
 */
export const SEMANTIC_TOKEN_TYPES = [
  "namespace",
  "type",
  "struct",
  "enum",
  "interface",
  "enumMember",
  "function",
  "method",
  "property",
  "variable",
  "parameter",
  "typeParameter",
  "keyword",
  "comment",
  "string",
  "number",
  "operator",
];

export const SEMANTIC_TOKEN_MODIFIERS = ["declaration", "modification"];

/**
 * The `rho` section the extension forwards to the server: the four
 * namespaces the server serves with (`rho.inlay.*`, `rho.lint.*`,
 * `rho.format.*` and the degrade budgets `rho.analysis.*`), read off the
 * workspace configuration at whatever moment the caller needs them —
 * `initializationOptions` at the handshake, the `settings` of
 * `workspace/didChangeConfiguration` when one of them changes. Exported so
 * a test pins the shape the server merges from.
 */
export function rhoSection(): Record<string, unknown> {
  const inlay = vscode.workspace.getConfiguration("rho.inlay");
  const lint = vscode.workspace.getConfiguration("rho.lint");
  const format = vscode.workspace.getConfiguration("rho.format");
  const analysis = vscode.workspace.getConfiguration("rho.analysis");
  return {
    inlay: {
      typeHints: inlay.get<boolean>("typeHints", true),
      parameterHints: inlay.get<boolean>("parameterHints", true),
    },
    lint: {
      disabled: lint.get<string[]>("disabled", []),
    },
    format: {
      enabled: format.get<boolean>("enabled", true),
    },
    analysis: {
      analysisTimeoutMs: analysis.get<number>("analysisTimeoutMs", 30000),
      requestTimeoutMs: analysis.get<number>("requestTimeoutMs", 10000),
      maxDocumentBytes: analysis.get<number>("maxDocumentBytes", 1048576),
    },
  };
}

/**
 * The didChange coalescer: one pending payload per key (a document URI),
 * sent by a timer after the quiet window — or immediately by `flushAll`
 * (requests, save, close) — later payloads for the same key replacing the
 * scheduled one. Exported for the tests, which drive it without an editor.
 */
export class ChangeScheduler<T> {
  private readonly pending = new Map<string, { value: T; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly delayMs: number,
    private readonly flush: (entries: Array<{ key: string; value: T }>) => void | Promise<void>,
  ) {}

  /** The window the scheduler was built with (the restart promise's pin:
   * `start` re-reads rho.lsp.changeDebounceMs, and this is how a test sees
   * it without racing a clock). */
  get windowMs(): number {
    return this.delayMs;
  }

  /** Schedule (or replace) the pending payload for `key`. */
  schedule(key: string, value: T): void {
    this.cancel(key);
    const timer = setTimeout(() => {
      this.pending.delete(key);
      this.flush([{ key, value }]);
    }, this.delayMs);
    this.pending.set(key, { value, timer });
  }

  /** Send everything pending now and clear the schedule. */
  flushNow(): void {
    if (this.pending.size === 0) return;
    const entries = this.take();
    void this.flush(entries);
  }

  /** Send everything pending now, awaited — the shape a request's flush
   * takes, so the didChange is on the wire before the request leaves. */
  async flushAll(): Promise<void> {
    if (this.pending.size === 0) return;
    const entries = this.take();
    await this.flush(entries);
  }

  /** Drop the pending payload for `key` without sending it. */
  cancel(key: string): void {
    const existing = this.pending.get(key);
    if (existing === undefined) return;
    clearTimeout(existing.timer);
    this.pending.delete(key);
  }

  /** How many payloads are waiting. */
  get size(): number {
    return this.pending.size;
  }

  private take(): Array<{ key: string; value: T }> {
    const entries: Array<{ key: string; value: T }> = [];
    for (const [key, entry] of this.pending) {
      clearTimeout(entry.timer);
      entries.push({ key, value: entry.value });
    }
    this.pending.clear();
    return entries;
  }

  dispose(): void {
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
  }
}

/**
 * The client over `@play-rho/lsp` (`rho-lsp`), built on
 * `vscode-languageclient`'s `LanguageClient`: the library owns the wire
 * (framing, request ids, cancellation, progress, dynamic registration) and
 * registers the editor providers from the server's own capabilities. This
 * class owns the rho-specific shape — the launch (the checkout's sibling
 * build or `rho.lsp.path`), the rho section (`initializationOptions` and
 * the `didChangeConfiguration` push, kept in the nested shape the server's
 * `rhoSectionOf` merges from), the debounced didChange coalescer, and the
 * save participant's formatting request.
 */
class RhoLspClient implements vscode.Disposable {
  private client: LanguageClient | undefined;
  /** The debounced didChange scheduler; created in `start` with the configured delay. */
  private changeScheduler: ChangeScheduler<vscode.TextDocumentChangeEvent> | undefined;
  private windowMs = CHANGE_DEBOUNCE_MS_DEFAULT;

  /** The debounce window the current scheduler runs with (a test's pin on
   * the restart promise — see `ChangeScheduler.windowMs`). */
  debounceWindowMs(): number {
    return this.windowMs;
  }

  /**
   * The handshake's rho-specific shape, exportable for a test's pin: the
   * rho section riding `initializationOptions`, the rho document selector,
   * and the configuration sections whose change re-pushes the settings.
   * (The wire capabilities themselves are `vscode-languageclient`'s own
   * assembly, not this extension's.)
   */
  handshakeShape(): {
    initializationOptions: Record<string, unknown>;
    documentSelector: Array<{ language: string; scheme: string }>;
    configurationSections: string[];
  } {
    return {
      initializationOptions: rhoSection(),
      documentSelector: [{ language: "rho", scheme: "file" }],
      configurationSections: ["rho.inlay", "rho.lint", "rho.format", "rho.analysis"],
    };
  }

  private readonly output: vscode.OutputChannel;
  private readonly extensionPath: string;
  /**
   * The degraded-latch listener: the client re-attaches it to every server
   * instance it starts (the registration must outlive a restart, whose
   * fresh server re-announces its state at `initialized`). The extension's
   * activation wires it to the status bar's second item.
   */
  onDegradedState: ((state: { degraded: boolean; failures: number }) => void) | undefined;

  constructor(extensionPath: string, output: vscode.OutputChannel) {
    this.extensionPath = extensionPath;
    this.output = output;
  }

  async start(): Promise<void> {
    if (this.client !== undefined && this.client.state === State.Running) {
      return;
    }

    const config = vscode.workspace.getConfiguration("rho.lsp");
    if (!config.get<boolean>("enabled", true)) {
      this.output.appendLine("rho-lsp is disabled by configuration (rho.lsp.enabled = false).");
      return;
    }

    this.changeScheduler?.dispose();
    this.windowMs = config.get<number>("changeDebounceMs", CHANGE_DEBOUNCE_MS_DEFAULT);
    this.changeScheduler = new ChangeScheduler<vscode.TextDocumentChangeEvent>(this.windowMs, (entries) => {
      for (const entry of entries) {
        void this.sendDidChange(entry.value.document);
      }
    });

    const launch = resolveServerCommand(
      this.extensionPath,
      config.get<string>("path", "rho-lsp"),
      config.get<string[]>("args", []),
    );
    this.output.appendLine(`Starting rho-lsp: ${launch.command} ${launch.args.join(" ")}`.trim());

    const serverOptions: ServerOptions = {
      command: launch.command,
      args: launch.args,
      options: {
        ...(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath !== undefined
          ? { cwd: vscode.workspace.workspaceFolders[0]!.uri.fsPath }
          : {}),
        // Inside VS Code `process.execPath` is Electron: without this
        // variable it would open another editor window instead of running
        // the script as Node.
        ...(launch.runWithNode ? { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } } : {}),
      },
    };

    const watcher = vscode.workspace.createFileSystemWatcher("**/*.rho");
    // The manifest class rides the same pipe: a rho.toml at any depth — the
    // authoring manifest and, under node_modules, the installed package
    // metadata an install materializes. rho keeps no lockfile (installing is
    // npm's job) and its tools read no package.json for rho identity, routes
    // or dependencies, so the manifest tree is the whole metadata the
    // server's resolver reads; on its change the server re-resolves every
    // open document (dependencies added or removed, a source root moved, a
    // package installed) and republishes the diagnostics.
    const manifestWatcher = vscode.workspace.createFileSystemWatcher("**/rho.toml");
    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ language: "rho", scheme: "file" }],
      // The rho section rides the handshake: the server seeds its
      // rho.inlay/lint/format knobs from it before the first request.
      initializationOptions: rhoSection(),
      outputChannelName: "rho Language Server",
      diagnosticCollectionName: "rho",
      synchronize: {
        // The sections whose change re-fires the section push (the
        // middleware rewrites the wire shape into the server's nested form).
        configurationSection: ["rho.inlay", "rho.lint", "rho.format", "rho.analysis"],
        // A file changed on disk behind the editor's back (an
        // imported-but-closed module): the library forwards the watcher as
        // workspace/didChangeWatchedFiles and the server republishes every
        // open importer's diagnostics. The manifest watcher rides beside it:
        // a rho.toml change re-routes the project, and the server's
        // watched-files handler answers it with a full re-resolve.
        fileEvents: [watcher, manifestWatcher],
      },
      middleware: this.buildMiddleware(),
    };

    const client = new LanguageClient("rho", "rho Language Server", serverOptions, clientOptions);
    client.onDidChangeState((event) => {
      if (event.newState === State.Running) {
        this.output.appendLine("rho-lsp initialized.");
      }
      if (event.newState === State.Stopped) {
        this.output.appendLine("rho-lsp exited.");
      }
    });
    // The degrade laws' client half: the server announces its latch's state
    // (once after initialized, then on every transition) and the listener
    // renders it. The wire method is the server's `rho/degradedState`.
    client.onNotification(DEGRADED_NOTIFICATION, (params: { degraded?: boolean; failures?: number }) => {
      const degraded = params?.degraded === true;
      const failures = typeof params?.failures === "number" ? params.failures : 0;
      this.output.appendLine(`rho-lsp analysis ${degraded ? `degraded after ${failures} failures` : "recovered"}.`);
      this.onDegradedState?.({ degraded, failures });
    });
    this.client = client;
    try {
      await client.start();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`rho-lsp initialization failed: ${message}`);
    }
  }

  /**
   * The middleware: the didChange coalescing (bursts of edits wait on the
   * configured window, a request flushes what is pending first so no answer
   * is computed from stale text), the rho section's push in the server's
   * own nested shape, and a flush before every textDocument request so the
   * answers ride the newest text.
   */
  private buildMiddleware(): Middleware {
    const flush = (): Promise<void> => this.changeScheduler?.flushAll() ?? Promise.resolve();

    return {
      didOpen: async (doc, next) => {
        this.changeScheduler?.cancel(doc.uri.toString());
        await flush();
        return next(doc);
      },
      didChange: (event, _next) => {
        this.changeScheduler?.schedule(event.document.uri.toString(), event);
        return Promise.resolve();
      },
      didSave: async (doc, next) => {
        await flush();
        return next(doc);
      },
      didClose: (doc, next) => {
        this.changeScheduler?.cancel(doc.uri.toString());
        return next(doc);
      },
      workspace: {
        // The library's own push reads the workspace snapshot section by
        // section (a flat shape that does not match the server's nested
        // section); the section the extension builds is the one the server's
        // `rhoSectionOf` merges from, so it replaces the default send.
        didChangeConfiguration: async (_sections, _next) => {
          const client = this.client;
          if (client === undefined || client.state !== State.Running) return;
          await client.sendNotification(DidChangeConfigurationNotification.type, {
            settings: { rho: rhoSection() },
          });
        },
      },
      provideHover: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideDeclaration: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideDefinition: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideTypeDefinition: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideImplementation: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideReferences: async (doc, position, options, token, next) => {
        await flush();
        return next(doc, position, options, token);
      },
      provideDocumentHighlights: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideDocumentSymbols: async (doc, token, next) => {
        await flush();
        return next(doc, token);
      },
      provideCodeActions: async (doc, range, context, token, next) => {
        await flush();
        return next(doc, range, context, token);
      },
      provideDocumentFormattingEdits: async (doc, options, token, next) => {
        await flush();
        return next(doc, options, token);
      },
      provideDocumentRangeFormattingEdits: async (doc, range, options, token, next) => {
        await flush();
        return next(doc, range, options, token);
      },
      prepareRename: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideRenameEdits: async (doc, position, newName, token, next) => {
        await flush();
        return next(doc, position, newName, token);
      },
      provideFoldingRanges: async (doc, context, token, next) => {
        await flush();
        return next(doc, context, token);
      },
      provideSelectionRanges: async (doc, positions, token, next) => {
        await flush();
        return next(doc, positions, token);
      },
      provideSignatureHelp: async (doc, position, context, token, next) => {
        await flush();
        return next(doc, position, context, token);
      },
      provideDocumentSemanticTokens: async (doc, token, next) => {
        await flush();
        return next(doc, token);
      },
      provideDocumentSemanticTokensEdits: async (doc, previousResultId, token, next) => {
        await flush();
        return next(doc, previousResultId, token);
      },
      provideInlayHints: async (doc, range, token, next) => {
        await flush();
        return next(doc, range, token);
      },
      prepareCallHierarchy: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideCallHierarchyIncomingCalls: async (item, token, next) => {
        await flush();
        return next(item, token);
      },
      provideCallHierarchyOutgoingCalls: async (item, token, next) => {
        await flush();
        return next(item, token);
      },
      prepareTypeHierarchy: async (doc, position, token, next) => {
        await flush();
        return next(doc, position, token);
      },
      provideTypeHierarchySupertypes: async (item, token, next) => {
        await flush();
        return next(item, token);
      },
      provideTypeHierarchySubtypes: async (item, token, next) => {
        await flush();
        return next(item, token);
      },
      provideDocumentLinks: async (doc, token, next) => {
        await flush();
        return next(doc, token);
      },
      resolveDocumentLink: async (link, token, next) => {
        await flush();
        return next(link, token);
      },
      provideWorkspaceSymbols: async (query, token, next) => {
        await flush();
        return next(query, token);
      },
      provideCompletionItem: async (doc, position, context, token, next) => {
        await flush();
        return next(doc, position, context, token);
      },
      resolveCompletionItem: async (item, token, next) => {
        await flush();
        return next(item, token);
      },
    };
  }

  /** The debounced didChange, sent as the full-text notification the
   * server's sync kind expects. The library itself would buffer a Full-sync
   * change until the next request; the window here is what keeps the
   * diagnostics moving when the user edits and does nothing else. */
  private async sendDidChange(doc: vscode.TextDocument): Promise<void> {
    const client = this.client;
    if (client === undefined || client.state !== State.Running) return;
    try {
      await client.sendNotification(DidChangeTextDocumentNotification.type, {
        textDocument: { uri: doc.uri.toString(), version: doc.version },
        contentChanges: [{ text: doc.getText() }],
      });
    } catch {
      // The client is stopping; the next edit retries.
    }
  }

  /** The save's didSave: the server re-analyzes on it (the same-text memo
   * elides the duplicate publish). The library only sends this notification
   * when the server declares save support, which `textDocumentSync: 1`
   * (plain) does not — so the extension sends it itself. */
  private async sendDidSave(doc: vscode.TextDocument): Promise<void> {
    const client = this.client;
    if (client === undefined || client.state !== State.Running) return;
    try {
      await client.sendNotification(DidSaveTextDocumentNotification.type, {
        textDocument: { uri: doc.uri.toString() },
      });
    } catch {
      // The client is stopping.
    }
  }

  /** The editor-level registrations that are not provider features: the
   * save pair (didSave on the wire, format-on-save through the server's
   * formatter). */
  registerSaveHandlers(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.languageId === "rho") {
          void this.sendDidSave(doc);
        }
      }),
      // Format-on-save: the save participant runs the same server formatter
      // the Format Document command uses and feeds its edits back to the
      // save. The formatter refuses (returns nothing) when a comment would
      // have to move, so a format can never lose one; when the extension
      // setting is off, saves are untouched.
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (event.document.languageId !== "rho") {
          return;
        }
        const enabled = vscode.workspace
          .getConfiguration("rho")
          .get<boolean>("format.onSave", true);
        if (!enabled) {
          return;
        }
        event.waitUntil(this.formatDocumentOnSave(event.document));
      }),
    );
  }

  /** The whole-document replacement the server proposes for a save, or
   * undefined when formatting is refused (parse errors, or a comment that
   * would have to move — the formatter never drops one). */
  private async formatDocumentOnSave(doc: vscode.TextDocument): Promise<vscode.TextEdit[]> {
    const client = this.client;
    if (client === undefined || client.state !== State.Running) return [];
    await this.changeScheduler?.flushAll();
    try {
      const result = await client.sendRequest(DocumentFormattingRequest.type, {
        textDocument: { uri: doc.uri.toString() },
        options: { tabSize: 2, insertSpaces: true },
      });
      if (result === null || result === undefined) return [];
      return result.map((edit) =>
        vscode.TextEdit.replace(
          new vscode.Range(
            new vscode.Position(edit.range.start.line, edit.range.start.character),
            new vscode.Position(edit.range.end.line, edit.range.end.character),
          ),
          edit.newText,
        ),
      );
    } catch {
      return [];
    }
  }

  /**
   * The document's semantic tokens through the real client-server round
   * trip — the exact call the editor's renderer drives when it colors a
   * rho file (VS Code exposes no public command form of it). Data is the
   * delta-encoded wire bytes; the legend rides the registration. Undefined
   * before the handshake.
   */
  async provideDocumentSemanticTokens(doc: vscode.TextDocument): Promise<vscode.SemanticTokens | undefined> {
    const client = this.client;
    if (client === undefined || client.state !== State.Running) return undefined;
    try {
      const result = await client.sendRequest(SemanticTokensRequest.type, {
        textDocument: { uri: doc.uri.toString() },
      });
      if (result === null || result === undefined || result.data === undefined) {
        return undefined;
      }
      return new vscode.SemanticTokens(new Uint32Array(result.data));
    } catch {
      return undefined;
    }
  }

  /**
   * The inferred-type hints for the range (`: T` after an unannotated
   * `let`): the server's answer mapped onto VS Code hints, positions and
   * labels unchanged. An unseen document or a broken file hints nothing.
   */
  async provideInlayHints(doc: vscode.TextDocument, range: vscode.Range): Promise<vscode.InlayHint[] | undefined> {
    const client = this.client;
    if (client === undefined || client.state !== State.Running) return undefined;
    try {
      const result = await client.sendRequest(InlayHintRequest.type, {
        textDocument: { uri: doc.uri.toString() },
        range: {
          start: { line: range.start.line, character: range.start.character },
          end: { line: range.end.line, character: range.end.character },
        },
      });
      if (result === null || result === undefined) return undefined;
      return result.map((hint) => {
        const inlay = new vscode.InlayHint(
          new vscode.Position(hint.position.line, hint.position.character),
          hint.label as string,
          hint.kind === 2 ? vscode.InlayHintKind.Parameter : vscode.InlayHintKind.Type,
        );
        inlay.paddingLeft = hint.paddingLeft ?? false;
        inlay.paddingRight = hint.paddingRight ?? false;
        return inlay;
      });
    } catch {
      return undefined;
    }
  }

  async stop(): Promise<void> {
    // Claim the client: a second stop (dispose racing deactivate, or a
    // restart command racing teardown) must not stop a replacement started
    // meanwhile.
    const client = this.client;
    this.client = undefined;
    this.changeScheduler?.dispose();
    this.changeScheduler = undefined;
    if (client === undefined) return;
    try {
      await client.stop();
    } catch {
      // Ignore stop errors during teardown.
    }
  }

  dispose(): void {
    void this.stop();
  }
}

let activeClient: RhoLspClient | undefined;

/** What the extension answers to `vscode.extensions.getExtension(...).exports`. */
export interface RhoExtensionApi {
  /** Re-probe the rho CLI for the status bar. */
  refreshToolchain: () => Promise<void>;
  /** The current status bar presentation, for tests and curious callers. */
  statusBarState: () => { text: string | undefined; tooltip: string | undefined; command: string | undefined };
  /**
   * The document's semantic tokens through the real client-server round
   * trip — the exact call the editor's renderer drives when it colors a
   * rho file (VS Code exposes no public command form of it). Data is the
   * delta-encoded wire bytes; the legend rides the registration. Undefined
   * before the handshake.
   */
  semanticTokensFor: (doc: vscode.TextDocument) => Promise<vscode.SemanticTokens | undefined>;
  /**
   * The document's inlay hints over a range through the same round trip.
   * Undefined before the handshake.
   */
  inlayHintsFor: (doc: vscode.TextDocument, range: vscode.Range) => Promise<vscode.InlayHint[] | undefined>;
  /** The didChange debounce window the live scheduler runs with (ms). */
  debounceWindowMs: () => number;
  /** The handshake's rho-specific shape (the section, the selector, the
   * push sections) for the tests' pin. */
  handshake: () => ReturnType<RhoLspClient["handshakeShape"]>;
  /** The Testing panel's discovery, for tests and the refresh pin: syncs
   * the items with `rho test --list` and resolves when the sync lands. */
  refreshTests: () => Promise<void>;
}

export function activate(context: vscode.ExtensionContext): RhoExtensionApi {
  const output = vscode.window.createOutputChannel("rho Language Server");
  const client = new RhoLspClient(context.extensionPath, output);
  activeClient = client;

  client.registerSaveHandlers(context);

  // The restart runs under a progress notification: the handshake usually
  // takes a moment, and the user picking the command deserves to see that
  // something is happening (and when it is done).
  const restartCommand = vscode.commands.registerCommand("rho.restartServer", () =>
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Starting the rho language server…" },
      async () => {
        output.appendLine("Restarting rho-lsp...");
        await client.stop();
        await client.start();
      },
    ),
  );
  const buildCommand = vscode.commands.registerCommand("rho.build", () => runRhoTask("build"));
  const checkCommand = vscode.commands.registerCommand("rho.check", () => runRhoTask("check"));
  const testCommand = vscode.commands.registerCommand("rho.test", () => runRhoTask("test"));
  const runCommand = vscode.commands.registerCommand("rho.run", () => runRhoTask("run"));
  const fmtCommand = vscode.commands.registerCommand("rho.fmt", () => runRhoTask("fmt"));
  // The two status-bar click commands are registered here, unconditionally:
  // the menu and the troubleshooting dialog answer whether or not the status
  // bar setting is on (a contributed command that is not registered errors
  // "command not found" from the palette).
  const toolchainMenuCommand = vscode.commands.registerCommand("rho.showToolchainMenu", () =>
    showToolchainMenu(vscode),
  );
  const installHelpCommand = vscode.commands.registerCommand("rho.showInstallHelp", async () => {
    const probe = await probeVersionCached(cliPathOf());
    if (probe.version !== null) {
      void vscode.window.showInformationMessage(
        `The rho CLI is healthy (${probe.detail ?? `rho ${probe.version}`}).`,
      );
      return;
    }
    await showInstallHelp(vscode, probe.error ?? "the rho CLI could not be probed");
  });

  const taskProvider = vscode.tasks.registerTaskProvider("rho", new RhoTaskProvider());
  // The Testing panel: every `*.test.rho` the CLI names, runnable and
  // debuggable (through the `rho` launch, rho-dap) from the editor's test
  // browser. Discovery runs once now and again on file create/delete.
  const testPanel = new RhoTestPanel();
  const statusBar = startStatusBar(vscode, context, {
    appendLine: (line) => output.appendLine(line),
  });

  // The degraded-latch status bar: hidden while the analysis is healthy,
  // shown while the server's failure streak latched the degraded mode,
  // hidden again on the recovery notification (and by every fresh server's
  // initialized announcement, which carries the healthy state). The click
  // is the restart command.
  const degradedItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 89);
  degradedItem.name = "rho analysis health";
  client.onDegradedState = (state) => {
    if (!state.degraded) {
      degradedItem.hide();
      return;
    }
    const presentation = degradedPresentation(state.failures);
    degradedItem.text = presentation.text;
    degradedItem.tooltip = new vscode.MarkdownString(presentation.tooltip);
    degradedItem.command = presentation.command;
    degradedItem.show();
  };

  // The debug adapter's executable, answered when VS Code resolves a
  // `rho`-type launch (the `debuggers` contribution's
  // adapterExecutableCommand): the same two layouts as rho-lsp — the
  // sibling lsp build in the workspace checkout, else `rho.dap.path` on
  // PATH. Returning the plain {command, args} shape is the
  // DebugAdapterExecutable law.
  const dapCommand = vscode.commands.registerCommand("rho.rhoDapCommand", () => {
    const config = vscode.workspace.getConfiguration("rho.dap");
    const launch = resolveDapCommand(
      context.extensionPath,
      config.get<string>("path", "rho-dap"),
      config.get<string[]>("args", []),
    );
    return { command: launch.command, args: launch.args };
  });

  context.subscriptions.push(
    output,
    client,
    restartCommand,
    buildCommand,
    checkCommand,
    testCommand,
    runCommand,
    fmtCommand,
    toolchainMenuCommand,
    installHelpCommand,
    dapCommand,
    taskProvider,
    testPanel,
    degradedItem,
    {
      dispose: () => {
        client.onDegradedState = undefined;
        statusBar.dispose();
      },
    },
  );
  void client.start();
  void testPanel.discover();

  return {
    refreshToolchain: async () => {
      await statusBar.refresh();
    },
    statusBarState: () => statusBar.state(),
    semanticTokensFor: (doc) => client.provideDocumentSemanticTokens(doc),
    inlayHintsFor: (doc, range) => client.provideInlayHints(doc, range),
    debounceWindowMs: () => client.debounceWindowMs(),
    handshake: () => client.handshakeShape(),
    refreshTests: () => testPanel.discover(),
  };
}

export async function deactivate(): Promise<void> {
  if (activeClient !== undefined) {
    await activeClient.stop();
    activeClient = undefined;
  }
}
