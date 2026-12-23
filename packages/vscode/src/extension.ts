import * as vscode from "vscode";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as path from "node:path";
import { resolveServerCommand, resolveDapCommand } from "./serverCommand.js";
import { RhoTaskProvider, cliPathOf, runRhoTask } from "./taskProvider.js";
import { showToolchainMenu, startStatusBar } from "./statusBar.js";
import { showInstallHelp } from "./cliHelp.js";
import { probeVersionCached } from "./toolchain.js";
import { RhoTestPanel } from "./testing.js";

export { resolveServerCommand, resolveDapCommand } from "./serverCommand.js";
export type { ResolvedServerCommand } from "./serverCommand.js";
export { asRhoDefinition, taskArgs, taskName, discoverTasksIn, manifestExistsAbove, TASK_TYPE, PROBLEM_MATCHER } from "./tasks.js";
export { statusBarPresentation, showToolchainMenu } from "./statusBar.js";
export { showInstallHelp } from "./cliHelp.js";
export { parseVersionOutput, probeVersion, probeVersionCached, versionSpawn } from "./toolchain.js";
export { RhoTaskProvider, makeTask, runRhoTask, cliPathOf } from "./taskProvider.js";
export { RhoTestPanel, parseTestFileList, failureSummary } from "./testing.js";

interface LspPosition {
  line: number;
  character: number;
}

interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

interface LspLocation {
  uri: string;
  range: LspRange;
}

interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
  /** The structured quick-fix payload the server's fix layer matches on. */
  data?: Record<string, string | number | boolean | undefined>;
}

interface PublishDiagnosticsParams {
  uri: string;
  diagnostics: LspDiagnostic[];
}

interface LspMarkupContent {
  kind: string;
  value: string;
}

interface LspHoverResult {
  contents: LspMarkupContent | string | Array<string | { language: string; value: string }>;
  range?: LspRange;
}

interface LspCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | LspMarkupContent;
  insertText?: string;
  /** 1 (or absent) is plain text, 2 is an LSP snippet with `$n` tab stops. */
  insertTextFormat?: 1 | 2;
  filterText?: string;
  /** The server's relevance rank (locals above … above builtin types). */
  sortText?: string;
  /** Edits applied alongside the completion: the auto-imports' import line. */
  additionalTextEdits?: LspTextEdit[];
}

interface LspCompletionList {
  isIncomplete?: boolean;
  items: LspCompletionItem[];
}

interface LspTextEdit {
  range: LspRange;
  newText: string;
}

interface LspWorkspaceEdit {
  documentChanges?: Array<{
    textDocument: { uri: string; version?: number };
    edits: LspTextEdit[];
  }>;
  changes?: { [uri: string]: LspTextEdit[] };
}

interface LspPrepareRenameResult {
  range: LspRange;
  placeholder?: string;
}

interface LspSemanticTokens {
  data?: number[];
}

/** One wire hint from the server: the position, the label, the LSP kind. */
interface LspInlayHint {
  line: number;
  character: number;
  label: string;
  kind?: number;
  paddingLeft?: boolean;
  paddingRight?: boolean;
}

interface LspCodeAction {
  title: string;
  kind?: string;
  diagnostics?: LspDiagnostic[];
  /** The server's lightbulb default: the top action of an answer (LSP). */
  isPreferred?: boolean;
  edit?: LspWorkspaceEdit;
}

interface LspSelectionRange {
  range: LspRange;
  parent?: LspSelectionRange;
}

interface LspWorkspaceSymbol {
  name: string;
  kind?: number;
  containerName?: string;
  location: LspLocation;
}

interface LspWorkspaceSymbolParams {
  query: string;
}

interface LspSignatureInformation {
  label: string;
  parameters?: Array<{ label: string | [number, number] }>;
  documentation?: string | LspMarkupContent;
}

interface LspSignatureHelp {
  signatures: LspSignatureInformation[];
  activeSignature?: number;
  activeParameter?: number;
}

interface LspDocumentLink {
  range: LspRange;
  target?: string;
  tooltip?: string;
}

interface LspFoldingRange {
  startLine: number;
  endLine: number;
}

interface DidChangeWatchedFilesParams {
  changes: Array<{ uri: string; type: number }>;
}

interface LspDocumentHighlight {
  range: LspRange;
  kind?: number;
}

interface LspDocumentSymbol {
  name: string;
  detail?: string;
  kind?: number;
  range: LspRange;
  selectionRange: LspRange;
  children?: LspDocumentSymbol[];
}

interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

function toVscodeRange(range: LspRange): vscode.Range {
  return new vscode.Range(
    new vscode.Position(range.start.line, range.start.character),
    new vscode.Position(range.end.line, range.end.character),
  );
}

function toVscodeSeverity(severity: number | undefined): vscode.DiagnosticSeverity {
  switch (severity) {
    case 1:
      return vscode.DiagnosticSeverity.Error;
    case 2:
      return vscode.DiagnosticSeverity.Warning;
    case 3:
      return vscode.DiagnosticSeverity.Information;
    case 4:
      return vscode.DiagnosticSeverity.Hint;
    default:
      return vscode.DiagnosticSeverity.Error;
  }
}

function toVscodeCompletionKind(kind: number | undefined): vscode.CompletionItemKind | undefined {
  if (kind === undefined || kind < 1 || kind > 25) {
    return undefined;
  }
  return (kind - 1) as vscode.CompletionItemKind;
}

function toVscodeHighlightKind(kind: number | undefined): vscode.DocumentHighlightKind {
  if (kind === 2) {
    return vscode.DocumentHighlightKind.Write;
  }
  if (kind === 1) {
    return vscode.DocumentHighlightKind.Read;
  }
  return vscode.DocumentHighlightKind.Text;
}

/**
 * LSP's `CodeActionKind` string onto VS Code's: the dotted hierarchy maps
 * verbatim (`refactor.extract` is RefactorExtract, `source.organizeImports`
 * is SourceOrganizeImports), so a refactor lands in the Refactor menu and a
 * source action in the Source menu instead of every action masquerading as
 * a quick fix. Exported so a test pins the mapping through the same path
 * the providers use.
 */
export function toVscodeCodeActionKind(kind: string | undefined): vscode.CodeActionKind {
  if (kind === undefined || kind.length === 0 || kind === "quickfix") {
    return vscode.CodeActionKind.QuickFix;
  }
  // The dotted LSP hierarchy composes the API's way: Refactor.append("extract").
  if (kind.startsWith("refactor.")) {
    return vscode.CodeActionKind.Refactor.append(kind.slice("refactor.".length));
  }
  if (kind.startsWith("source.")) {
    return vscode.CodeActionKind.Source.append(kind.slice("source.".length));
  }
  if (kind === "refactor") return vscode.CodeActionKind.Refactor;
  if (kind === "source") return vscode.CodeActionKind.Source;
  return vscode.CodeActionKind.Empty.append(kind);
}

/** The wire shape of one call-hierarchy item (the server's answer). */
interface LspCallHierarchyItem {
  name: string;
  kind: number;
  uri: string;
  range: LspRange;
  selectionRange: LspRange;
  detail?: string;
}

interface LspCallHierarchyIncomingCall {
  from: LspCallHierarchyItem;
  fromRanges: LspRange[];
}

interface LspCallHierarchyOutgoingCall {
  to: LspCallHierarchyItem;
  /** The server spells the outgoing call sites `toRanges`. */
  toRanges?: LspRange[];
  fromRanges?: LspRange[];
}

/** The wire shape of one type-hierarchy item (the server's answer). */
interface LspTypeHierarchyItem {
  name: string;
  kind: number;
  uri: string;
  range: LspRange;
  selectionRange: LspRange;
  detail?: string;
}

/** One wire type-hierarchy item onto VS Code's (the tree's node shape). */
function toVscodeTypeHierarchyItem(item: LspTypeHierarchyItem): vscode.TypeHierarchyItem {
  return new vscode.TypeHierarchyItem(
    toVscodeSymbolKind(item.kind),
    item.name,
    item.detail ?? "",
    vscode.Uri.parse(item.uri),
    toVscodeRange(item.range),
    toVscodeRange(item.selectionRange),
  );
}

/** One VS Code hierarchy item back onto the wire (the supertypes/subtypes
 * requests carry the client's item verbatim). */
function toWireTypeHierarchyItem(item: vscode.TypeHierarchyItem): LspTypeHierarchyItem {
  return {
    name: item.name,
    kind: toLspSymbolKind(item.kind),
    uri: item.uri.toString(),
    range: {
      start: { line: item.range.start.line, character: item.range.start.character },
      end: { line: item.range.end.line, character: item.range.end.character },
    },
    selectionRange: {
      start: { line: item.selectionRange.start.line, character: item.selectionRange.start.character },
      end: { line: item.selectionRange.end.line, character: item.selectionRange.end.character },
    },
    ...(item.detail !== undefined && item.detail.length > 0 ? { detail: item.detail } : {}),
  };
}

/**
 * LSP's SymbolKind values (1-based, EnumMember 22, Struct 23) onto VS Code's
 * (0-based, EnumMember 21, Struct 22): the two enumerations agree on order
 * through `Constant`, then part ways.
 */
const SYMBOL_KINDS: ReadonlyArray<vscode.SymbolKind | undefined> = [
  vscode.SymbolKind.File,
  vscode.SymbolKind.Module,
  vscode.SymbolKind.Namespace,
  vscode.SymbolKind.Package,
  vscode.SymbolKind.Class,
  vscode.SymbolKind.Method,
  vscode.SymbolKind.Property,
  vscode.SymbolKind.Field,
  vscode.SymbolKind.Constructor,
  vscode.SymbolKind.Enum,
  vscode.SymbolKind.Interface,
  vscode.SymbolKind.Function,
  vscode.SymbolKind.Variable,
  vscode.SymbolKind.Constant,
  vscode.SymbolKind.String,
  vscode.SymbolKind.Number,
  vscode.SymbolKind.Boolean,
  vscode.SymbolKind.Array,
  vscode.SymbolKind.Object,
  vscode.SymbolKind.Key,
  vscode.SymbolKind.Null,
  vscode.SymbolKind.EnumMember,
  vscode.SymbolKind.Struct,
];

function toVscodeSymbolKind(kind: number | undefined): vscode.SymbolKind {
  if (kind === undefined || kind < 1 || kind > SYMBOL_KINDS.length) {
    return vscode.SymbolKind.Object;
  }
  return SYMBOL_KINDS[kind - 1] ?? vscode.SymbolKind.Object;
}

/** The reverse of `toVscodeSymbolKind`: the wire item a hierarchy round
 * trip sends back to the server carries LSP's 1-based numbering again. */
function toLspSymbolKind(kind: vscode.SymbolKind): number {
  const index = SYMBOL_KINDS.indexOf(kind);
  return index === -1 ? 0 : index + 1;
}

function toVscodeDocumentSymbol(entry: LspDocumentSymbol): vscode.DocumentSymbol {
  const symbol = new vscode.DocumentSymbol(
    entry.name,
    entry.detail ?? "",
    toVscodeSymbolKind(entry.kind),
    toVscodeRange(entry.range),
    toVscodeRange(entry.selectionRange),
  );
  if (entry.children !== undefined) {
    symbol.children = entry.children.map(toVscodeDocumentSymbol);
  }
  return symbol;
}

/** One wire call-hierarchy item onto VS Code's (the tree's node shape). */
function toVscodeCallHierarchyItem(item: LspCallHierarchyItem): vscode.CallHierarchyItem {
  return new vscode.CallHierarchyItem(
    toVscodeSymbolKind(item.kind),
    item.name,
    item.detail ?? "",
    vscode.Uri.parse(item.uri),
    toVscodeRange(item.range),
    toVscodeRange(item.selectionRange),
  );
}

/** One VS Code hierarchy item back onto the wire (the incoming/outgoing
 * requests carry the client's item verbatim). */
function toWireCallHierarchyItem(item: vscode.CallHierarchyItem): LspCallHierarchyItem {
  return {
    name: item.name,
    kind: toLspSymbolKind(item.kind),
    uri: item.uri.toString(),
    range: {
      start: { line: item.range.start.line, character: item.range.start.character },
      end: { line: item.range.end.line, character: item.range.end.character },
    },
    selectionRange: {
      start: { line: item.selectionRange.start.line, character: item.selectionRange.start.character },
      end: { line: item.selectionRange.end.line, character: item.selectionRange.end.character },
    },
    ...(item.detail !== undefined && item.detail.length > 0 ? { detail: item.detail } : {}),
  };
}

function formatHoverContents(
  contents: LspHoverResult["contents"],
): vscode.MarkdownString | string | Array<vscode.MarkdownString | string> {
  if (typeof contents === "string") {
    return new vscode.MarkdownString(contents);
  }
  if (Array.isArray(contents)) {
    return contents.map((entry) => {
      if (typeof entry === "string") {
        return new vscode.MarkdownString(entry);
      }
      return new vscode.MarkdownString(`\`\`\`${entry.language}\n${entry.value}\n\`\`\``);
    });
  }
  return new vscode.MarkdownString(contents.value);
}

/**
 * The one place an LSP WorkspaceEdit becomes a VS Code one: both shapes the
 * server may answer with — `changes` (URI → edits, the code actions' shape)
 * and `documentChanges` (per-document entries, the rename shape, versioned
 * for the open document) — land in a single `vscode.WorkspaceEdit`. Exported
 * so a test can pin both shapes through the same path the providers use.
 */
export function toVscodeWorkspaceEdit(lspEdit: LspWorkspaceEdit | undefined): vscode.WorkspaceEdit | undefined {
  if (lspEdit === undefined) {
    return undefined;
  }
  const edit = new vscode.WorkspaceEdit();
  const applied = new Set<string>();
  for (const change of lspEdit.documentChanges ?? []) {
    const uri = vscode.Uri.parse(change.textDocument.uri);
    applied.add(change.textDocument.uri);
    for (const editItem of change.edits) {
      edit.replace(uri, toVscodeRange(editItem.range), editItem.newText);
    }
  }
  for (const [uri, edits] of Object.entries(lspEdit.changes ?? {})) {
    if (applied.has(uri)) continue;
    const target = vscode.Uri.parse(uri);
    for (const editItem of edits) {
      edit.replace(target, toVscodeRange(editItem.range), editItem.newText);
    }
  }
  return edit;
}

/**
 * The client capabilities the extension declares at initialize. Exported so
 * a test can pin what the server is told (rename with prepare support,
 * semantic tokens, code actions, range formatting, selection ranges, workspace
 * symbols and file watchers among them) without a running editor.
 */
export function clientCapabilities(): Record<string, unknown> {
  return {
    textDocument: {
      synchronization: {
        didSave: true,
      },
      hover: {
        contentFormat: ["markdown", "plaintext"],
      },
      completion: {
        completionItem: {
          documentationFormat: ["markdown", "plaintext"],
          // The whole-form keyword templates and the trait-method stubs ride
          // as LSP snippets; declaring support keeps the server free to send
          // them.
          snippetSupport: true,
        },
      },
      definition: {},
      implementation: {},
      documentHighlight: {},
      references: {},
      documentSymbol: {},
      callHierarchy: {},
      rename: {
        prepareSupport: true,
      },
      formatting: {},
      rangeFormatting: {},
      signatureHelp: {
        signatureInformation: {
          documentationFormat: ["markdown", "plaintext"],
        },
        parameterInformation: {
          labelOffsetSupport: true,
        },
        activeParameterSupport: true,
      },
      documentLink: {},
      foldingRange: {},
      codeAction: {
        codeActionLiteralSupport: {
          codeActionKind: {
            // The literal kinds the client understands: telling the server
            // the refactor and source families keeps the actions flowing
            // (and the editor routes each to its own menu by the kind).
            valueSet: [
              "quickfix",
              "refactor",
              "refactor.extract",
              "refactor.inline",
              "source",
              "source.organizeImports",
            ],
          },
        },
      },
      semanticTokens: {
        tokenTypes: SEMANTIC_TOKEN_TYPES,
        tokenModifiers: SEMANTIC_TOKEN_MODIFIERS,
        formats: ["full"],
        requests: {
          full: true,
        },
      },
      inlayHint: {},
      selectionRange: {},
      publishDiagnostics: {},
    },
    workspace: {
      symbol: {},
      didChangeWatchedFiles: {
        relativePatternSupport: false,
      },
    },
  };
}

/**
 * The semantic token legend the extension understands, in the order the
 * server numbers them. The types and modifiers mirror the server's exactly —
 * the wire data is bare indices into this legend.
 */
const SEMANTIC_TOKEN_TYPES = [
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

const SEMANTIC_TOKEN_MODIFIERS = ["declaration", "modification"];

/**
 * How long after the last edit a `textDocument/didChange` leaves the client:
 * a burst of keystrokes coalesces into one full-text notification after the
 * quiet window, instead of one full-document re-analysis per keystroke on
 * the server. Any request flushes what is pending first, so an answer is
 * never computed from stale text.
 */
export const CHANGE_DEBOUNCE_MS_DEFAULT = 200;

/**
 * The `rho` section the extension forwards to the server: the three
 * namespaces the server serves with (`rho.inlay.*`, `rho.lint.*`,
 * `rho.format.*`), read off the workspace configuration at whatever moment
 * the caller needs them — `initializationOptions` at the handshake, the
 * `settings` of `workspace/didChangeConfiguration` when one of them
 * changes. Exported so a test pins the shape the server merges from.
 */
export function rhoSection(): Record<string, unknown> {
  const inlay = vscode.workspace.getConfiguration("rho.inlay");
  const lint = vscode.workspace.getConfiguration("rho.lint");
  const format = vscode.workspace.getConfiguration("rho.format");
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
  };
}

/** The configuration keys the rho section covers; a change event touching
 * one of them forwards the section to the server. */
const RHO_SECTION_SECTIONS = ["rho.inlay", "rho.lint", "rho.format", "rho"];

function rhoSectionAffects(event: vscode.ConfigurationChangeEvent): boolean {
  return RHO_SECTION_SECTIONS.some((section) => event.affectsConfiguration(section));
}

/**
 * The didChange coalescer: one pending payload per key (a document URI),
 * sent by a timer after the quiet window — or immediately by `flushNow`
 * (requests, save, close) — later payloads for the same key replacing the
 * scheduled one. Exported for the tests, which drive it without an editor.
 */
export class ChangeScheduler<T> {
  private readonly pending = new Map<string, { value: T; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly delayMs: number,
    private readonly flush: (entries: Array<{ key: string; value: T }>) => void,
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
    const entries: Array<{ key: string; value: T }> = [];
    for (const [key, entry] of this.pending) {
      clearTimeout(entry.timer);
      entries.push({ key, value: entry.value });
    }
    this.pending.clear();
    this.flush(entries);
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

  dispose(): void {
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
  }
}

/**
 * Lightweight stdio JSON-RPC 2.0 client for `@play-rho/lsp` (`rho-lsp`).
 * Uses only Node built-in modules and the VS Code API to keep packaging minimal.
 */
class RhoLspClient implements vscode.Disposable {
  /** Commands whose install hint was already surfaced in this session. */
  private static readonly installHintShown = new Set<string>();

  private proc: ChildProcessWithoutNullStreams | undefined;
  private readBuffer: Buffer = Buffer.alloc(0);
  private nextRequestId = 1;
  private pending = new Map<number, PendingRequest>();
  private initialized = false;
  private disposed = false;
  /** The debounced didChange scheduler; created in `start` with the configured delay. */
  private changeScheduler: ChangeScheduler<vscode.TextDocument> | undefined;

  /** The debounce window the current scheduler runs with (a test's pin on
   * the restart promise — see `ChangeScheduler.windowMs`). */
  debounceWindowMs(): number {
    return this.changeScheduler?.windowMs ?? -1;
  }
  private readonly diagnostics: vscode.DiagnosticCollection;
  private readonly output: vscode.OutputChannel;
  private readonly extensionPath: string;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(extensionPath: string, output: vscode.OutputChannel) {
    this.extensionPath = extensionPath;
    this.output = output;
    this.diagnostics = vscode.languages.createDiagnosticCollection("rho");
    this.changeScheduler = this.makeChangeScheduler();
  }

  /**
   * The didChange coalescer, built from the current configuration. Built on
   * every start, not once per client: `rho.restartServer` promises that
   * rho.lsp.* settings changes need a restart, not a window reload, and the
   * debounce window is one of those settings.
   */
  private makeChangeScheduler(): ChangeScheduler<vscode.TextDocument> {
    return new ChangeScheduler(
      vscode.workspace.getConfiguration("rho.lsp").get<number>("changeDebounceMs", CHANGE_DEBOUNCE_MS_DEFAULT),
      (entries) => {
        for (const entry of entries) {
          this.sendDidChange(entry.value);
        }
      },
    );
  }

  async start(): Promise<void> {
    if (this.proc !== undefined) {
      return;
    }

    const config = vscode.workspace.getConfiguration("rho.lsp");
    const enabled = config.get<boolean>("enabled", true);
    if (!enabled) {
      this.output.appendLine("rho-lsp is disabled by configuration (rho.lsp.enabled = false).");
      return;
    }

    this.changeScheduler?.dispose();
    this.changeScheduler = this.makeChangeScheduler();

    const configuredPath = config.get<string>("path", "rho-lsp");
    const configuredArgs = config.get<string[]>("args", []);
    const launch = resolveServerCommand(this.extensionPath, configuredPath, configuredArgs);

    this.output.appendLine(`Starting rho-lsp: ${launch.command} ${launch.args.join(" ")}`.trim());

    // Inside VS Code `process.execPath` is Electron: without this variable it
    // would open another editor window instead of running the script as Node.
    const child = spawn(launch.command, launch.args, {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      ...(launch.runWithNode
        ? { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } }
        : {}),
    });

    this.proc = child;
    this.readBuffer = Buffer.alloc(0);
    this.initialized = false;

    child.stdout.on("data", (chunk: Buffer) => {
      this.handleStdout(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trimEnd();
      if (text.length > 0) {
        this.output.appendLine(`[stderr] ${text}`);
      }
    });

    // A server that was stopped on purpose may report its exit only after its
    // replacement started; it must not touch the state of that replacement.
    child.on("error", (err: Error) => {
      this.output.appendLine(`Failed to launch rho-lsp: ${err.message}`);
      if (err.message.includes("ENOENT") && !path.isAbsolute(launch.command)) {
        this.output.appendLine(
          `'${launch.command}' was not found on PATH. Install @play-rho/lsp ` +
            `(its bin is \`rho-lsp\`) or point "rho.lsp.path" at the executable.`,
        );
        this.suggestServerInstall(launch.command);
      }
      if (this.proc !== child) return;
      this.rejectAllPending(err);
      this.proc = undefined;
      this.initialized = false;
    });

    child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      this.output.appendLine(
        `rho-lsp exited (code=${code ?? "null"}, signal=${signal ?? "null"}).`,
      );
      if (this.proc !== child) return;
      this.rejectAllPending(new Error("rho-lsp process exited"));
      this.proc = undefined;
      this.initialized = false;
    });

    const rootFolder = vscode.workspace.workspaceFolders?.[0];
    try {
      await this.sendRequest("initialize", {
        processId: process.pid,
        rootUri: rootFolder ? rootFolder.uri.toString() : null,
        capabilities: clientCapabilities(),
        clientInfo: {
          name: "rho",
          version: "0.1.0",
        },
        // The rho section rides the handshake: the server seeds its
        // rho.inlay/lint/format knobs from it before the first request.
        initializationOptions: rhoSection(),
      });

      this.sendNotification("initialized", {});
      this.initialized = true;
      this.output.appendLine("rho-lsp initialized.");

      for (const doc of vscode.workspace.textDocuments) {
        if (doc.languageId === "rho") {
          this.didOpen(doc);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`rho-lsp initialization failed: ${message}`);
    }
  }

  registerProviders(context: vscode.ExtensionContext): void {
    const selector: vscode.DocumentFilter = { language: "rho" };

    this.subscriptions.push(
      vscode.workspace.onDidOpenTextDocument((doc) => {
        if (doc.languageId === "rho") {
          this.didOpen(doc);
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.languageId === "rho") {
          this.didChange(event.document);
        }
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.languageId === "rho") {
          this.didSave(doc);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        if (doc.languageId === "rho") {
          this.didClose(doc);
        }
      }),
      vscode.languages.registerHoverProvider(selector, {
        provideHover: (doc, pos) => this.provideHover(doc, pos),
      }),
      vscode.languages.registerSignatureHelpProvider(
        selector,
        {
          provideSignatureHelp: (doc, pos) => this.provideSignatureHelp(doc, pos),
        },
        "(",
        ",",
      ),
      vscode.languages.registerDocumentLinkProvider(selector, {
        provideDocumentLinks: (doc) => this.provideDocumentLinks(doc),
      }),
      vscode.languages.registerFoldingRangeProvider(selector, {
        provideFoldingRanges: (doc) => this.provideFoldingRanges(doc),
      }),
      vscode.languages.registerCompletionItemProvider(
        selector,
        {
          provideCompletionItems: (doc, pos) => this.provideCompletionItems(doc, pos),
        },
        ".",
        ":",
      ),
      vscode.languages.registerDefinitionProvider(selector, {
        provideDefinition: (doc, pos) => this.provideDefinition(doc, pos),
      }),
      // Go to Declaration: rho has no forward declarations, so the server
      // answers the definition's location — the command works, not falls
      // back to nothing.
      vscode.languages.registerDeclarationProvider(selector, {
        provideDeclaration: (doc, pos) => this.provideDefinition(doc, pos),
      }),
      // Go to Type Definition: the declared type behind the symbol under the
      // cursor, resolved from the checker's own tables.
      vscode.languages.registerTypeDefinitionProvider(selector, {
        provideTypeDefinition: (doc, pos) => this.provideDefinition(doc, pos, "textDocument/typeDefinition"),
      }),
      // Type Hierarchy: a type's supertypes are the traits its impls
      // satisfy; a trait's subtypes are the implementing types.
      vscode.languages.registerTypeHierarchyProvider(selector, {
        prepareTypeHierarchy: (doc, pos) => this.providePrepareTypeHierarchy(doc, pos),
        provideTypeHierarchySupertypes: (item) => this.provideTypeHierarchyDirection(item, "supertypes"),
        provideTypeHierarchySubtypes: (item) => this.provideTypeHierarchyDirection(item, "subtypes"),
      }),
      vscode.languages.registerDocumentHighlightProvider(selector, {
        provideDocumentHighlights: (doc, pos) => this.provideDocumentHighlights(doc, pos),
      }),
      vscode.languages.registerRenameProvider(selector, {
        prepareRename: (doc, pos) => this.providePrepareRename(doc, pos),
        provideRenameEdits: (doc, pos, newName) => this.provideRenameEdits(doc, pos, newName),
      }),
      vscode.languages.registerReferenceProvider(selector, {
        provideReferences: (doc, pos) => this.provideReferences(doc, pos),
      }),
      // Go to Implementation: the server resolves a trait-method use to the
      // impls that satisfy it (and a use of a value to its concrete type's
      // sites), so the editor's Go to Implementation answers.
      vscode.languages.registerImplementationProvider(selector, {
        provideImplementation: (doc, pos) => this.provideImplementation(doc, pos),
      }),
      // Call Hierarchy: the server answers prepare over functions, methods
      // and trait methods, with the incoming/outgoing walks across the
      // project's importers and imports.
      vscode.languages.registerCallHierarchyProvider(selector, {
        prepareCallHierarchy: (doc, pos) => this.providePrepareCallHierarchy(doc, pos),
        provideCallHierarchyIncomingCalls: (item) => this.provideIncomingCalls(item),
        provideCallHierarchyOutgoingCalls: (item) => this.provideOutgoingCalls(item),
      }),
      vscode.languages.registerDocumentSymbolProvider(selector, {
        provideDocumentSymbols: (doc) => this.provideDocumentSymbols(doc),
      }),
      vscode.languages.registerDocumentFormattingEditProvider(selector, {
        provideDocumentFormattingEdits: (doc) => this.provideDocumentFormattingEdits(doc),
      }),
      vscode.languages.registerDocumentRangeFormattingEditProvider(selector, {
        provideDocumentRangeFormattingEdits: (doc, range) =>
          this.provideDocumentRangeFormattingEdits(doc, range),
      }),
      // Semantic highlighting from the real parser: the server's legend is
      // this module's constant (both are pinned by tests), the wire data is
      // delta-encoded indices into it.
      vscode.languages.registerDocumentSemanticTokensProvider(
        selector,
        {
          provideDocumentSemanticTokens: (doc) => this.provideDocumentSemanticTokens(doc),
        },
        new vscode.SemanticTokensLegend(SEMANTIC_TOKEN_TYPES, SEMANTIC_TOKEN_MODIFIERS),
      ),
      vscode.languages.registerCodeActionsProvider(
        selector,
        {
          provideCodeActions: (doc, range, context) => this.provideCodeActions(doc, range, context),
        },
        // Every family the server answers: the metadata lets the editor
        // filter without calling into the provider and is what puts the
        // refactorings in the Refactor menu and organize imports in the
        // Source menu.
        {
          providedCodeActionKinds: [
            vscode.CodeActionKind.QuickFix,
            vscode.CodeActionKind.Refactor,
            vscode.CodeActionKind.Source,
          ],
        },
      ),
      // Inlay hints: the inferred type printed after an unannotated `let`,
      // read off the checker's tables — a decoration, never an edit.
      vscode.languages.registerInlayHintsProvider(selector, {
        provideInlayHints: (doc, range) => this.provideInlayHints(doc, range),
      }),
      vscode.languages.registerSelectionRangeProvider(selector, {
        provideSelectionRanges: (doc, positions) =>
          this.provideSelectionRanges(doc, [...positions]),
      }),
      // Workspace symbols take no document selector: the query spans every
      // open project.
      vscode.languages.registerWorkspaceSymbolProvider({
        provideWorkspaceSymbols: (query) => this.provideWorkspaceSymbols(query),
      }),
      // The rho section's settings push to the server as they change: the
      // inlay and format knobs govern the next request of their kind, and a
      // lint-filter change re-publishes every open document server-side.
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!rhoSectionAffects(event) || !this.initialized) return;
        this.sendNotification("workspace/didChangeConfiguration", {
          settings: { rho: rhoSection() },
        });
      }),
    );
    // A file changed on disk behind the editor's back (an imported-but-closed
    // module): the server re-analyzes every open document that imports it and
    // republishes its diagnostics.
    const watcher = vscode.workspace.createFileSystemWatcher("**/*.rho");
    this.subscriptions.push(
      watcher,
      watcher.onDidChange((uri) => this.notifyWatchedFile(uri, 2)),
      watcher.onDidCreate((uri) => this.notifyWatchedFile(uri, 1)),
      watcher.onDidDelete((uri) => this.notifyWatchedFile(uri, 3)),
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
        event.waitUntil(this.provideDocumentFormattingEdits(event.document));
      }),
    );

    context.subscriptions.push(...this.subscriptions);
  }

  async stop(): Promise<void> {
    // Claim the child: a second stop (dispose racing deactivate, or a restart
    // command racing teardown) must not send shutdown into a replacement
    // process started meanwhile.
    const child = this.proc;
    if (child === undefined) {
      return;
    }
    this.proc = undefined;
    this.initialized = false;
    try {
      await Promise.race([
        this.sendRequestOn(child, "shutdown", null),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
      this.sendNotificationOn(child, "exit", undefined);
    } catch {
      // Ignore shutdown errors during teardown.
    }

    this.rejectAllPending(new Error("rho-lsp client stopped"));
    if (!child.killed) {
      child.kill();
    }
    if (!this.disposed) {
      this.diagnostics.clear();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.changeScheduler?.dispose();
    void this.stop();
    this.diagnostics.dispose();
    for (const sub of this.subscriptions) {
      sub.dispose();
    }
    this.subscriptions.length = 0;
  }

  private didOpen(doc: vscode.TextDocument): void {
    if (!this.initialized) return;
    // A fresh open is the document's truth; nothing scheduled for it may
    // still fire after it.
    this.changeScheduler?.cancel(doc.uri.toString());
    this.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri: doc.uri.toString(),
        languageId: doc.languageId,
        version: doc.version,
        text: doc.getText(),
      },
    });
  }

  /**
   * An edit schedules its full text on the debounce window; a burst of
   * keystrokes coalesces into the last one. Requests flush what is pending
   * first (see `sendRequest`), so no answer is computed from stale text.
   */
  private didChange(doc: vscode.TextDocument): void {
    if (!this.initialized) return;
    this.changeScheduler?.schedule(doc.uri.toString(), doc);
  }

  private sendDidChange(doc: vscode.TextDocument): void {
    this.sendNotification("textDocument/didChange", {
      textDocument: {
        uri: doc.uri.toString(),
        version: doc.version,
      },
      contentChanges: [{ text: doc.getText() }],
    });
  }

  private didSave(doc: vscode.TextDocument): void {
    if (!this.initialized) return;
    this.changeScheduler?.cancel(doc.uri.toString());
    this.sendNotification("textDocument/didSave", {
      textDocument: {
        uri: doc.uri.toString(),
      },
      text: doc.getText(),
    });
  }

  private didClose(doc: vscode.TextDocument): void {
    this.diagnostics.delete(doc.uri);
    this.changeScheduler?.cancel(doc.uri.toString());
    if (!this.initialized) return;
    this.sendNotification("textDocument/didClose", {
      textDocument: {
        uri: doc.uri.toString(),
      },
    });
  }

  /**
   * Every reference to the symbol at the position across the project's
   * files, each in its own file's coordinates — the shapes Find References
   * renders. undefined keeps the editor quiet at positions that resolve to
   * nothing.
   */
  private async provideReferences(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/references", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
        context: { includeDeclaration: true },
      })) as LspLocation[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(
        (loc) => new vscode.Location(vscode.Uri.parse(loc.uri), toVscodeRange(loc.range)),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * The implementations of the symbol at the position: the trait method's
   * satisfying impl methods, the impl method's trait declaration, each in
   * its own file's coordinates. undefined keeps the editor quiet at
   * positions that resolve to nothing.
   */
  private async provideImplementation(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/implementation", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspLocation[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(
        (loc) => new vscode.Location(vscode.Uri.parse(loc.uri), toVscodeRange(loc.range)),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * The call-hierarchy item at the position (the tree's entry): an array
   * because LSP says so, empty when the position names no callable.
   */
  private async providePrepareCallHierarchy(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CallHierarchyItem[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/prepareCallHierarchy", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspCallHierarchyItem[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(toVscodeCallHierarchyItem);
    } catch {
      return undefined;
    }
  }

  /**
   * The callers of the prepared item: who imports and calls it, each caller
   * as its own hierarchy item with its call-site ranges.
   */
  private async provideIncomingCalls(
    item: vscode.CallHierarchyItem,
  ): Promise<vscode.CallHierarchyIncomingCall[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/callHierarchy/incomingCalls", {
        item: toWireCallHierarchyItem(item),
      })) as LspCallHierarchyIncomingCall[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(
        (call) =>
          new vscode.CallHierarchyIncomingCall(
            toVscodeCallHierarchyItem(call.from),
            call.fromRanges.map(toVscodeRange),
          ),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * What the prepared item calls: the callees each with the ranges of their
   * call sites inside the item's body.
   */
  private async provideOutgoingCalls(
    item: vscode.CallHierarchyItem,
  ): Promise<vscode.CallHierarchyOutgoingCall[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/callHierarchy/outgoingCalls", {
        item: toWireCallHierarchyItem(item),
      })) as LspCallHierarchyOutgoingCall[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(
        (call) =>
          new vscode.CallHierarchyOutgoingCall(
            toVscodeCallHierarchyItem(call.to),
            (call.toRanges ?? call.fromRanges ?? []).map(toVscodeRange),
          ),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * The document's outline: functions, structs (fields nested), enums
   * (variants nested), traits and inherent impls (methods nested), each with
   * its full range and its name's selection range.
   */
  private async provideDocumentSymbols(
    doc: vscode.TextDocument,
  ): Promise<vscode.DocumentSymbol[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/documentSymbol", {
        textDocument: { uri: doc.uri.toString() },
      })) as LspDocumentSymbol[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(toVscodeDocumentSymbol);
    } catch {
      return undefined;
    }
  }

  private async provideHover(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Hover | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/hover", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspHoverResult | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      const contents = formatHoverContents(result.contents);
      const range = result.range !== undefined ? toVscodeRange(result.range) : undefined;
      return new vscode.Hover(contents, range);
    } catch {
      return undefined;
    }
  }

  /**
   * Every overload of the call whose argument list the caret sits in, with
   * the active parameter and — where the argument count decides it — the
   * active overload. Triggered by the editor on `(` and `,`.
   */
  private async provideSignatureHelp(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.SignatureHelp | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/signatureHelp", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspSignatureHelp | null;

      if (result === null || result === undefined || result.signatures.length === 0) {
        return undefined;
      }
      const help = new vscode.SignatureHelp();
      help.signatures = result.signatures.map((signature) => {
        const info = new vscode.SignatureInformation(signature.label);
        if (signature.parameters !== undefined) {
          info.parameters = signature.parameters.map((parameter) =>
            new vscode.ParameterInformation(parameter.label),
          );
        }
        if (signature.documentation !== undefined) {
          info.documentation =
            typeof signature.documentation === "string"
              ? signature.documentation
              : new vscode.MarkdownString(signature.documentation.value);
        }
        return info;
      });
      help.activeSignature = result.activeSignature ?? 0;
      if (result.activeParameter !== undefined) {
        help.activeParameter = result.activeParameter;
      }
      return help;
    } catch {
      return undefined;
    }
  }

  /**
   * One link per import declaration whose path resolves on disk: the editor
   * Ctrl+Clicks through to the imported file's own buffer.
   */
  private async provideDocumentLinks(
    doc: vscode.TextDocument,
  ): Promise<vscode.DocumentLink[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/documentLink", {
        textDocument: { uri: doc.uri.toString() },
      })) as LspDocumentLink[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(
        (link) =>
          new vscode.DocumentLink(
            toVscodeRange(link.range),
            link.target !== undefined ? vscode.Uri.parse(link.target) : undefined,
          ),
      );
    } catch {
      return undefined;
    }
  }

  /** The document's collapsible declaration bodies, by line spans. */
  private async provideFoldingRanges(
    doc: vscode.TextDocument,
  ): Promise<vscode.FoldingRange[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/foldingRange", {
        textDocument: { uri: doc.uri.toString() },
      })) as LspFoldingRange[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map((range) => new vscode.FoldingRange(range.startLine, range.endLine));
    } catch {
      return undefined;
    }
  }

  private async provideCompletionItems(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CompletionItem[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/completion", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspCompletionItem[] | LspCompletionList | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      const rawItems = Array.isArray(result) ? result : result.items;
      return rawItems.map((entry) => {
        const item = new vscode.CompletionItem(entry.label, toVscodeCompletionKind(entry.kind));
        if (entry.detail !== undefined) {
          item.detail = entry.detail;
        }
        if (entry.insertText !== undefined) {
          // The whole-form keyword templates and the trait-method stubs are
          // snippets: as SnippetString, VS Code walks their tab stops with
          // Tab. Plain insert text stays plain.
          item.insertText =
            entry.insertTextFormat === 2
              ? new vscode.SnippetString(entry.insertText)
              : entry.insertText;
        }
        if (entry.filterText !== undefined) {
          item.filterText = entry.filterText;
        }
        if (entry.sortText !== undefined) {
          item.sortText = entry.sortText;
        }
        if (entry.documentation !== undefined) {
          item.documentation =
            typeof entry.documentation === "string"
              ? entry.documentation
              : new vscode.MarkdownString(entry.documentation.value);
        }
        if (entry.additionalTextEdits !== undefined && entry.additionalTextEdits.length > 0) {
          // The auto-import completions: the import line the picked spelling
          // needs goes in alongside the insertion itself.
          item.additionalTextEdits = entry.additionalTextEdits.map((editItem) =>
            vscode.TextEdit.replace(toVscodeRange(editItem.range), editItem.newText),
          );
        }
        return item;
      });
    } catch {
      return undefined;
    }
  }

  private async provideDefinition(
    doc: vscode.TextDocument,
    position: vscode.Position,
    method: "textDocument/definition" | "textDocument/typeDefinition" = "textDocument/definition",
  ): Promise<vscode.Location | vscode.Location[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest(method, {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspLocation | LspLocation[] | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      if (Array.isArray(result)) {
        return result.map(
          (loc) => new vscode.Location(vscode.Uri.parse(loc.uri), toVscodeRange(loc.range)),
        );
      }
      return new vscode.Location(vscode.Uri.parse(result.uri), toVscodeRange(result.range));
    } catch {
      return undefined;
    }
  }

  /**
   * The type at the position (the hierarchy's entry): an array because LSP
   * says so, empty when the position names no type.
   */
  private async providePrepareTypeHierarchy(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.TypeHierarchyItem[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/prepareTypeHierarchy", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspTypeHierarchyItem[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(toVscodeTypeHierarchyItem);
    } catch {
      return undefined;
    }
  }

  /**
   * One direction of the prepared type: a struct or enum answers the traits
   * its impls satisfy upward; a trait answers the implementing types
   * downward. undefined keeps the editor quiet when nothing resolves.
   */
  private async provideTypeHierarchyDirection(
    item: vscode.TypeHierarchyItem,
    direction: "supertypes" | "subtypes",
  ): Promise<vscode.TypeHierarchyItem[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest(`textDocument/typeHierarchy/${direction}`, {
        item: toWireTypeHierarchyItem(item),
      })) as LspTypeHierarchyItem[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(toVscodeTypeHierarchyItem);
    } catch {
      return undefined;
    }
  }

  /**
   * Every occurrence of the symbol under the cursor, with Read/Write where
   * the server classifies one. undefined (or an empty list) keeps the editor
   * quiet at positions that are not a symbol.
   */
  private async provideDocumentHighlights(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.DocumentHighlight[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/documentHighlight", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspDocumentHighlight[] | null;

      if (result === null || result === undefined || result.length === 0) {
        return undefined;
      }
      return result.map(
        (entry) =>
          new vscode.DocumentHighlight(toVscodeRange(entry.range), toVscodeHighlightKind(entry.kind)),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * A range signals "renamable here"; undefined lets VS Code skip the
   * rename command at that position.
   */
  private async providePrepareRename(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<{ range: vscode.Range; placeholder: string } | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/prepareRename", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
      })) as LspPrepareRenameResult | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      return {
        range: toVscodeRange(result.range),
        placeholder: result.placeholder ?? "",
      };
    } catch {
      return undefined;
    }
  }

  private async provideRenameEdits(
    doc: vscode.TextDocument,
    position: vscode.Position,
    newName: string,
  ): Promise<vscode.WorkspaceEdit | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/rename", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: position.line, character: position.character },
        newName,
      })) as LspWorkspaceEdit | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      return toVscodeWorkspaceEdit(result);
    } catch {
      return undefined;
    }
  }

  /**
   * The whole-document replacement the server proposes, or undefined when
   * formatting is refused (parse errors, or a comment that would have to
   * move — the formatter never drops one).
   */
  private async provideDocumentFormattingEdits(
    doc: vscode.TextDocument,
  ): Promise<vscode.TextEdit[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/formatting", {
        textDocument: { uri: doc.uri.toString() },
        options: { tabSize: 2, insertSpaces: true },
      })) as LspTextEdit[] | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      return result.map((editItem) =>
        vscode.TextEdit.replace(toVscodeRange(editItem.range), editItem.newText),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * The whole-document replacement the server proposes for the range's
   * enclosing declaration, or undefined when formatting is refused (the range
   * is outside any declaration, or the splice cannot be proven exact).
   */
  private async provideDocumentRangeFormattingEdits(
    doc: vscode.TextDocument,
    range: vscode.Range,
  ): Promise<vscode.TextEdit[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/rangeFormatting", {
        textDocument: { uri: doc.uri.toString() },
        range: {
          start: { line: range.start.line, character: range.start.character },
          end: { line: range.end.line, character: range.end.character },
        },
        options: { tabSize: 2, insertSpaces: true },
      })) as LspTextEdit[] | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      return result.map((editItem) =>
        vscode.TextEdit.replace(toVscodeRange(editItem.range), editItem.newText),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * The document's semantic tokens, passed through delta-encoded: the wire
   * data is exactly what the server sent, indices into this module's legend.
   */
  async provideDocumentSemanticTokens(
    doc: vscode.TextDocument,
  ): Promise<vscode.SemanticTokens | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/semanticTokens/full", {
        textDocument: { uri: doc.uri.toString() },
      })) as LspSemanticTokens | null;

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
  async provideInlayHints(
    doc: vscode.TextDocument,
    range: vscode.Range,
  ): Promise<vscode.InlayHint[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/inlayHint", {
        textDocument: { uri: doc.uri.toString() },
        range: {
          start: { line: range.start.line, character: range.start.character },
          end: { line: range.end.line, character: range.end.character },
        },
      })) as LspInlayHint[] | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      return result.map((hint) => {
        const inlay = new vscode.InlayHint(
          new vscode.Position(hint.line, hint.character),
          hint.label,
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

  /**
   * The server's actions for the range: quick fixes for the diagnostics it
   * covers, the refactorings (inline a variable, extract a function or
   * variable) and the source action (organize imports). Each action carries
   * its LSP kind mapped to VS Code's — the Refactor and Source menus route
   * by it — and `context.only` (the menu that invoked the request) travels
   * to the server so it answers just that family.
   */
  private async provideCodeActions(
    doc: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.CodeActionContext,
  ): Promise<vscode.CodeAction[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/codeAction", {
        textDocument: { uri: doc.uri.toString() },
        range: {
          start: { line: range.start.line, character: range.start.character },
          end: { line: range.end.line, character: range.end.character },
        },
        context: {
          diagnostics: context.diagnostics.map((diagnostic) => ({
            range: {
              start: {
                line: diagnostic.range.start.line,
                character: diagnostic.range.start.character,
              },
              end: {
                line: diagnostic.range.end.line,
                character: diagnostic.range.end.character,
              },
            },
            message: diagnostic.message,
            // The echoed diagnostic rides beside the document's own finding
            // (the server considers the doc's own entry first, so the echo
            // cannot shadow it), and every fix keys on the diagnostic's
            // structured `data` — the quick-fix family and its values —
            // never on parsed message text. An echo without `code` and
            // `data` would strand exactly the real-editor path where VS Code
            // passes the diagnostics it holds.
            code: diagnostic.code,
            data: (diagnostic as unknown as { data?: Record<string, string | number | boolean | undefined> })
              .data,
          })),
          // The menu that invoked the request: the Refactor menu sends
          // `refactor`, Source sends `source`, the lightbulb nothing. The
          // typings of this API level name one kind; the editor's runtime
          // hands an array over (the shape the API grew into), so both are
          // normalized into the one-element `only` list LSP defines.
          ...((() => {
            const requested = Array.isArray(context.only)
              ? context.only.map((kind) => kind.value)
              : context.only !== undefined
                ? [context.only.value]
                : [];
            return requested.length > 0 ? { only: requested } : {};
          })()),
        },
      })) as LspCodeAction[] | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      return result.map((entry) => {
        const action = new vscode.CodeAction(entry.title, toVscodeCodeActionKind(entry.kind));
        // The server pins the top action as the lightbulb's default; carrying
        // it here lets VS Code run it without showing the menu.
        if (entry.isPreferred === true) {
          action.isPreferred = true;
        }
        if (entry.diagnostics !== undefined) {
          action.diagnostics = entry.diagnostics.map(
            (diagnostic) =>
              new vscode.Diagnostic(
                toVscodeRange(diagnostic.range),
                diagnostic.message,
                toVscodeSeverity(diagnostic.severity),
              ),
          );
        }
        const edit = toVscodeWorkspaceEdit(entry.edit);
        if (edit !== undefined) {
          action.edit = edit;
        }
        return action;
      });
    } catch {
      return undefined;
    }
  }

  /**
   * One selection range per position: the token under the caret, then every
   * enclosing AST node, out to the whole document — the chain Shift+Alt+Arrow
   * grows along.
   */
  private async provideSelectionRanges(
    doc: vscode.TextDocument,
    positions: vscode.Position[],
  ): Promise<vscode.SelectionRange[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const result = (await this.sendRequest("textDocument/selectionRange", {
        textDocument: { uri: doc.uri.toString() },
        positions: positions.map((position) => ({
          line: position.line,
          character: position.character,
        })),
      })) as LspSelectionRange[] | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      const toVscode = (entry: LspSelectionRange): vscode.SelectionRange =>
        new vscode.SelectionRange(
          toVscodeRange(entry.range),
          entry.parent !== undefined ? toVscode(entry.parent) : undefined,
        );
      return result.map(toVscode);
    } catch {
      return undefined;
    }
  }

  /**
   * Every declaration across the open documents' projects matching the query
   * by fuzzy subsequence, each in its own file's coordinates.
   */
  private async provideWorkspaceSymbols(
    query: string,
  ): Promise<vscode.SymbolInformation[] | undefined> {
    if (!this.initialized) return undefined;
    try {
      const params: LspWorkspaceSymbolParams = { query };
      const result = (await this.sendRequest("workspace/symbol", params)) as
        | LspWorkspaceSymbol[]
        | null;

      if (result === null || result === undefined) {
        return undefined;
      }
      return result.map(
        (symbol) =>
          new vscode.SymbolInformation(
            symbol.name,
            toVscodeSymbolKind(symbol.kind),
            symbol.containerName ?? "",
            new vscode.Location(vscode.Uri.parse(symbol.location.uri), toVscodeRange(symbol.location.range)),
          ),
      );
    } catch {
      return undefined;
    }
  }

  /** Forward one watcher event as the workspace notification. */
  private notifyWatchedFile(uri: vscode.Uri, type: number): void {
    if (!this.initialized) return;
    const params: DidChangeWatchedFilesParams = {
      changes: [{ uri: uri.toString(), type }],
    };
    this.sendNotification("workspace/didChangeWatchedFiles", params);
  }

  /**
   * One actionable message when the server binary is missing: install the
   * language server or point the settings at it. Shown once per activation
   * (per configured command), never in a loop on every keystroke.
   */
  private suggestServerInstall(command: string): void {
    if (RhoLspClient.installHintShown.has(command)) {
      return;
    }
    RhoLspClient.installHintShown.add(command);
    void vscode.window
      .showErrorMessage(
        `The rho language server '${command}' was not found. ` +
          `Diagnostics, completions and formatting need it. Install @play-rho/lsp (npm install -g @play-rho/lsp, its bin is \`rho-lsp\`) or point "rho.lsp.path" at the executable.`,
        "Open rho.lsp.path setting",
        "Show output",
      )
      .then(async (choice) => {
        if (choice === "Open rho.lsp.path setting") {
          await vscode.commands.executeCommand("workbench.action.openSettings", "rho.lsp.path");
        } else if (choice === "Show output") {
          this.output.show();
        }
      });
  }

  private sendRequest(method: string, params: unknown): Promise<unknown> {
    const child = this.proc;
    if (child === undefined || child.killed) {
      return Promise.reject(new Error("rho-lsp process is not running"));
    }
    // The answer must reflect what the editor holds now: a pending debounced
    // didChange goes out first.
    this.changeScheduler?.flushNow();
    return this.sendRequestOn(child, method, params);
  }

  private sendRequestOn(
    child: ChildProcessWithoutNullStreams,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    if (child.killed) {
      return Promise.reject(new Error("rho-lsp process is not running"));
    }

    const id = this.nextRequestId++;
    const payload: JsonRpcMessage = { jsonrpc: "2.0", id, method, params };

    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.writeMessage(child, payload);
    });
  }

  private sendNotification(method: string, params: unknown): void {
    const child = this.proc;
    if (child === undefined || child.killed) {
      return;
    }
    this.sendNotificationOn(child, method, params);
  }

  private sendNotificationOn(
    child: ChildProcessWithoutNullStreams,
    method: string,
    params: unknown,
  ): void {
    const payload: JsonRpcMessage =
      params === undefined
        ? { jsonrpc: "2.0", method }
        : { jsonrpc: "2.0", method, params };
    this.writeMessage(child, payload);
  }

  private writeMessage(child: ChildProcessWithoutNullStreams, message: JsonRpcMessage): void {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const header = Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii");
    child.stdin.write(Buffer.concat([header, body]));
  }

  private handleStdout(chunk: Buffer): void {
    this.readBuffer = Buffer.concat([this.readBuffer, chunk]);

    while (true) {
      const headerEnd = this.readBuffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        return;
      }

      const headerText = this.readBuffer.subarray(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (match === null || match[1] === undefined) {
        this.output.appendLine(`Malformed LSP header from rho-lsp: ${headerText}`);
        this.readBuffer = this.readBuffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = Number.parseInt(match[1], 10);
      const messageStart = headerEnd + 4;
      const messageEnd = messageStart + contentLength;
      if (this.readBuffer.byteLength < messageEnd) {
        return;
      }

      const bodyText = this.readBuffer.subarray(messageStart, messageEnd).toString("utf8");
      this.readBuffer = this.readBuffer.subarray(messageEnd);

      try {
        const message = JSON.parse(bodyText) as JsonRpcMessage;
        this.dispatchMessage(message);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.output.appendLine(`Failed to parse JSON-RPC message: ${msg}`);
      }
    }
  }

  private dispatchMessage(message: JsonRpcMessage): void {
    if (message.id !== undefined && typeof message.id === "number" && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (pending !== undefined) {
        this.pending.delete(message.id);
        if (message.error !== undefined) {
          pending.reject(new Error(`LSP error ${message.error.code}: ${message.error.message}`));
        } else {
          pending.resolve(message.result);
        }
      }
      return;
    }

    if (message.method === "textDocument/publishDiagnostics" && message.params !== undefined) {
      this.handlePublishDiagnostics(message.params as PublishDiagnosticsParams);
    }
  }

  private handlePublishDiagnostics(params: PublishDiagnosticsParams): void {
    const uri = vscode.Uri.parse(params.uri);
    const diags = params.diagnostics.map((d) => {
      const diag = new vscode.Diagnostic(
        toVscodeRange(d.range),
        d.message,
        toVscodeSeverity(d.severity),
      );
      diag.source = d.source ?? "rho";
      if (d.code !== undefined) {
        diag.code = d.code;
      }
      return diag;
    });
    this.diagnostics.set(uri, diags);
  }

  private rejectAllPending(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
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
  /** The Testing panel's discovery, for tests and the refresh pin: syncs
   * the items with `rho test --list` and resolves when the sync lands. */
  refreshTests: () => Promise<void>;
}

export function activate(context: vscode.ExtensionContext): RhoExtensionApi {
  const output = vscode.window.createOutputChannel("rho Language Server");
  const client = new RhoLspClient(context.extensionPath, output);
  activeClient = client;

  client.registerProviders(context);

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
    {
      dispose: () => statusBar.dispose(),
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
    refreshTests: () => testPanel.discover(),
  };
}

export async function deactivate(): Promise<void> {
  if (activeClient !== undefined) {
    await activeClient.stop();
    activeClient = undefined;
  }
}
