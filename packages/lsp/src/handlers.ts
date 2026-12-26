/**
 * LSP 3.17 request and notification handlers for rho.
 * Powered directly by @play-rho/compiler with zero external runtime dependencies.
 *
 * The pure language analysis — scopes, hover, completion, document symbols,
 * coordinate conversion — lives in `./analysis.js`, which is Node-free so the
 * playground can share it. What remains here is the protocol server itself:
 * document sync, the multi-file project resolution that reads imports from
 * disk — the manifest's `[dependencies]` included, through `./manifest.js`,
 * the server-side twin of the CLI's dependency walk — and go-to-definition,
 * which produces locations across files.
 */

import {
  VERSION,
  checkProject,
  check,
  formatResult,
  locateDiagnostic,
  parse,
  scanComments,
  tokenize,
  type CheckResult,
  type ConstDef,
  type Diagnostic,
  type FnDecl,
  type FnSignature,
  type ImplDecl,
  type ProjectCheck,
  type ProjectDependency,
  type ProjectModuleInfo,
  type ProjectOptions,
  type ProjectScope,
  type RhoType,
  type Span,
  type TraitDecl,
  type TraitMethodSig,
} from "@play-rho/compiler";
import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
import { basename, dirname, join, relative, resolve as resolvePath, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { dependencyUnitsFor } from "@play-rho/cli/embed";
import { installedTreeFor, manifestTargetFor, projectScopesFor } from "./manifest.js";

/**
 * The `{ target }` spread the analysis options carry when the manifest above
 * the document names a build target (`[host].target`): the selection input
 * the `#[cfg(target(…))]` arms read, exactly as the build selects. Empty
 * when no manifest answers — the default target, the same default a
 * manifest-less build compiles under.
 */
function manifestTarget(filePath: string): { target: string } | {} {
  const spelled = manifestTargetFor(filePath);
  return spelled !== null ? { target: spelled } : {};
}
import { signatureHelpAtWithMethods } from "./signature.js";
import { completionRequestInProse } from "./completion-prose.js";
import { identityCheckMessage, selfCheckCompilerIdentity } from "./identity.js";
import {
  createParsedModuleCache,
  runAnalysis,
  reviveAnalysisState,
  slimCheckResultForQueries,
  type AnalysisSpec,
  type ImportedGroup,
  type ServedEntry,
} from "./analysisJob.js";
import type { UniverseFile, WorkerOutbound } from "./analysisWorker.js";
import {
  applyContentChanges,
  collectProjectReferences,
  completionsAt,
  createAnalysisDoc,
  defaultStaticCompletions,
  diagnosticToLsp,
  documentHighlightsAt,
  documentSymbolsOf,
  extractFunctionAction,
  extractVariableAction,
  findAstContext,
  findConstDecl,
  findEnclosingFn,
  findEnclosingFnWalk,
  findEnumDecl,
  findFnDecl,
  findStructDecl,
  findTokenAtOffset,
  findTraitDecl,
  foldingRangesOf,
  implementationsOf,
  incomingCallGroups,
  inlineVariableAction,
  organizeImportsOf,
  outgoingCallGroups,
  prepareCallHierarchyAt,
  visibleLocalAt,
  constDeclSignature,
  formatEnumDecl,
  formatFnSignature,
  formatStructDecl,
  formatTraitDecl,
  hoverAt,
  identifierPrefixAt,
  implementMissingMethodsFix,
  CompletionItemKind,
  importDeclsOf,
  importInsertionEdit,
  importPathPrefixAt,
  INLAY_HINT_KIND_PARAMETER,
  inlayHintToWire,
  inlayHintsOf,
  isLintDiagnostic,
  interpIdentSpanAt,
  methodTargetOfFieldAccess,
  plainPathSegments,
  positionToOffset,
  projectDeclNameSpan,
  quickFixesFor,
  resolveRenameTargetAt,
  semanticTokensOf,
  selectionRangesAt,
  spanContains,
  spanToRange,
  symbolQueryMatches,
  validateRenameName,
  workspaceSymbolsOf,
  comparePositions,
  formatRhoType,
  formatTypeExpr,
  baseTypeName,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  type AstContext,
  type AnalysisDoc,
  type AutoImportCandidate,
  type CallHierarchyIncomingCall,
  type CallHierarchyItem,
  type CallHierarchyOutgoingCall,
  type CallHierarchySymbol,
  type CompletionItem,
  type DotRepairHook,
  type DocumentHighlight,
  type DocumentSymbol,
  type ExtractVariableEdit,
  type FoldingRange,
  type Hover,
  type ImportAddition,
  type InlayHintParams,
  type WireInlayHint,
  type LspDiagnostic,
  type LspLocation,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type ProjectTables,
  type PublishDiagnosticsParams,
  type QuickFix,
  type RenameTarget,
  type SelectionRangeEntry,
  type SignatureHelp,
  SymbolKind,
} from "./analysis/index.js";
import { moduleBaseOf, moduleIndexForSpan } from "./analysis/rename.js";
import {
  JSON_RPC_ERROR_CODES,
  isJsonRpcNotification,
  isJsonRpcRequest,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./transport.js";

// Re-exported for the tests and for any client that wants the whole surface
// from the server module.
export {
  CAMELCASE_LINT_CODE,
  CYCLE_LINT_CODE,
  DISCARDED_RESULT_LINT_CODE,
  FLOAT_EQUALITY_LINT_CODE,
  applyContentChanges,
  completionsAt,
  createAnalysisDoc,
  defaultStaticCompletions,
  diagnosticToLsp,
  documentHighlightsAt,
  documentSymbolsOf,
  foldingRangesOf,
  hoverAt,
  identifierPrefixAt,
  implementMissingMethodsFix,
  importDeclsOf,
  importInsertionEdit,
  inlayHintsOf,
  positionToOffset,
  quickFixesFor,
  semanticTokensOf,
  selectionRangesAt,
  spanToRange,
  symbolQueryMatches,
  workspaceSymbolsOf,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from "./analysis/index.js";
export { signatureHelpAtWithMethods } from "./signature.js";
export type {
  AnalysisCompiler,
  AnalysisDoc,
  AutoImportCandidate,
  BuiltinFunctionInfo,
  BuiltinTypeInfo,
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  CallHierarchySymbol,
  CompletionItem,
  DocumentHighlight,
  DocumentSymbol,
  DotRepairHook,
  ExtractFunctionEdit,
  ExtractVariableEdit,
  FoldingRange,
  Hover,
  ImportAddition,
  InlineVariableEdit,
  InlayHintParams,
  WireInlayHint,
  LspDiagnostic,
  LspLocation,
  LspPosition,
  LspRange,
  LspTextEdit,
  MarkupContent,
  ProjectTables,
  PublishDiagnosticsParams,
  QuickFix,
  RenameTarget,
  ResolvedBuiltinConstructor,
  SelectionRangeEntry,
  SemanticTokenSpan,
  SignatureHelp,
  SignatureInformation,
  TraitImplSite,
  WorkspaceSymbolEntry,
} from "./analysis/index.js";
export {
  CompletionItemKind,
  DiagnosticSeverity,
  DocumentHighlightKind,
  RHO_BUILTIN_CONSTRUCTORS,
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_TYPES,
  RHO_KEYWORDS,
  SymbolKind,
} from "./analysis/index.js";

/**
 * The user-declared type name one checker-resolved type carries, as the
 * merged tables key it (`Point`, `vec.Cell`, a trait's name for a `dyn`).
 * Primitives, builtin generics (`Option`, `Map`), fn types and error types
 * carry no user declaration and answer undefined.
 */
function mergedTypeNameOf(type: RhoType | undefined): string | undefined {
  if (type === undefined) return undefined;
  switch (type.kind) {
    case "struct":
    case "enum":
      return type.def.name;
    case "dyn":
      return type.traitName;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// LSP Protocol Data Structures (server-owned)
// ---------------------------------------------------------------------------

/** LSP `MessageType` values for `window/showMessage` and `window/logMessage`. */
export const MessageType = {
  Error: 1,
  Warning: 2,
  Info: 3,
  Log: 4,
} as const;

export interface LogMessageParams {
  type: number;
  message: string;
}

// ---------------------------------------------------------------------------
// Server configuration (initializationOptions + workspace/configuration)
// ---------------------------------------------------------------------------

/** The `rho.inlay.*` knobs: which hint kinds the provider answers with. */
export interface RhoInlayConfig {
  /** The let-binding type hints (`: T` after an unannotated `let`). */
  typeHints: boolean;
  /** The call-site parameter-name hints (`name:` before an argument). */
  parameterHints: boolean;
}

/** The `rho.lint.*` knobs: which lint warnings the publish drops. */
export interface RhoLintConfig {
  /** The diagnostic codes (the W02xx lints) whose warnings never publish. */
  disabled: string[];
}

/** The `rho.format.*` knobs: whether the server formats at all. */
export interface RhoFormatConfig {
  /** When false, `textDocument/formatting` (and range) answer null. */
  enabled: boolean;
}

/**
 * The `rho.analysis.*` knobs: the degrade laws' budgets. Timeouts are
 * milliseconds (0 disables a budget); `maxDocumentBytes` is the size above
 * which a document is skipped with the single too-large diagnostic (0
 * disables the skip).
 */
export interface RhoAnalysisConfig {
  /** The analysis budget: a run outliving it is abandoned, publishing nothing. */
  analysisTimeoutMs: number;
  /** How long a request may wait behind an in-flight analysis before it answers cancelled. */
  requestTimeoutMs: number;
  /** The document size above which analysis is skipped (W0216) rather than served half-way. */
  maxDocumentBytes: number;
}

/** The server's whole configuration, the `rho` section the client holds. */
export interface RhoServerConfig {
  inlay: RhoInlayConfig;
  lint: RhoLintConfig;
  format: RhoFormatConfig;
  analysis: RhoAnalysisConfig;
}

/** The degrade budgets a session starts with, before any client says otherwise. */
export const DEFAULT_RHO_ANALYSIS_CONFIG: RhoAnalysisConfig = {
  analysisTimeoutMs: 30_000,
  requestTimeoutMs: 10_000,
  maxDocumentBytes: 1_048_576,
};

/** The configuration a session starts with, before any client says otherwise. */
export const DEFAULT_RHO_CONFIG: RhoServerConfig = {
  inlay: { typeHints: true, parameterHints: true },
  lint: { disabled: [] },
  format: { enabled: true },
  analysis: { ...DEFAULT_RHO_ANALYSIS_CONFIG },
};

/**
 * The partial `rho` section a client may send — `initializationOptions` at
 * initialize, the `settings` of `workspace/didChangeConfiguration`, or the
 * `workspace/configuration` pull's answer. Every namespace is optional and
 * merged key-wise over what the server already holds, so a change to one
 * namespace never resets the others and a missing key keeps its value.
 */
export interface RhoConfigPartial {
  inlay?: Partial<RhoInlayConfig>;
  lint?: Partial<RhoLintConfig>;
  format?: Partial<RhoFormatConfig>;
  analysis?: Partial<RhoAnalysisConfig>;
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function readStringArray(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? (value as string[])
    : fallback;
}

/** A non-negative finite number, or the fallback (the wire is not to be trusted). */
function readNonNegativeNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Merge a partial `rho` section over a base configuration, key-wise. Unknown
 * namespaces and wrongly-typed values are ignored (the client's shape is not
 * to be trusted); a valid value always wins over the base. `disabled` is a
 * replaced list, not a union: a client that narrows the list means the
 * narrower list, and re-enabling a code must be expressible.
 */
export function mergeRhoConfig(base: RhoServerConfig, partial: RhoConfigPartial | undefined): RhoServerConfig {
  if (partial === undefined || partial === null || typeof partial !== "object") return base;
  const merged: RhoServerConfig = {
    inlay: { ...base.inlay },
    lint: { disabled: [...base.lint.disabled] },
    format: { ...base.format },
    analysis: { ...base.analysis },
  };
  if (partial.inlay !== undefined && partial.inlay !== null && typeof partial.inlay === "object") {
    if ("typeHints" in partial.inlay) merged.inlay.typeHints = readBool(partial.inlay.typeHints, merged.inlay.typeHints);
    if ("parameterHints" in partial.inlay) {
      merged.inlay.parameterHints = readBool(partial.inlay.parameterHints, merged.inlay.parameterHints);
    }
  }
  if (partial.lint !== undefined && partial.lint !== null && typeof partial.lint === "object") {
    if ("disabled" in partial.lint) merged.lint.disabled = readStringArray(partial.lint.disabled, merged.lint.disabled);
  }
  if (partial.format !== undefined && partial.format !== null && typeof partial.format === "object") {
    if ("enabled" in partial.format) merged.format.enabled = readBool(partial.format.enabled, merged.format.enabled);
  }
  if (partial.analysis !== undefined && partial.analysis !== null && typeof partial.analysis === "object") {
    if ("analysisTimeoutMs" in partial.analysis) {
      merged.analysis.analysisTimeoutMs = readNonNegativeNumber(
        partial.analysis.analysisTimeoutMs,
        merged.analysis.analysisTimeoutMs,
      );
    }
    if ("requestTimeoutMs" in partial.analysis) {
      merged.analysis.requestTimeoutMs = readNonNegativeNumber(
        partial.analysis.requestTimeoutMs,
        merged.analysis.requestTimeoutMs,
      );
    }
    if ("maxDocumentBytes" in partial.analysis) {
      merged.analysis.maxDocumentBytes = readNonNegativeNumber(
        partial.analysis.maxDocumentBytes,
        merged.analysis.maxDocumentBytes,
      );
    }
  }
  return merged;
}

export interface InitializeResult {
  capabilities: {
    textDocumentSync: 1;
    hoverProvider: true;
    definitionProvider: true;
    completionProvider: {
      triggerCharacters: string[];
    };
    documentSymbolProvider: true;
    documentHighlightProvider: true;
    renameProvider: {
      prepareProvider: true;
    };
    referencesProvider: true;
    implementationProvider: true;
    declarationProvider: true;
    typeDefinitionProvider: true;
    callHierarchyProvider: true;
    typeHierarchyProvider: true;
    documentFormattingProvider: true;
    documentRangeFormattingProvider: true;
    codeActionProvider: {
      codeActionKinds: string[];
    };
    semanticTokensProvider: {
      legend: {
        tokenTypes: readonly string[];
        tokenModifiers: readonly string[];
      };
      full: boolean | { delta: boolean };
      range?: boolean;
    };
    selectionRangeProvider: true;
    workspaceSymbolProvider: true;
    signatureHelpProvider: {
      triggerCharacters: string[];
    };
    documentLinkProvider: true;
    foldingRangeProvider: true;
    inlayHintProvider?: boolean;
  };
  serverInfo: {
    name: string;
    version: string;
  };
}

interface TextDocumentIdentifier {
  uri: string;
}

interface VersionedTextDocumentIdentifier extends TextDocumentIdentifier {
  version: number;
}

interface TextDocumentItem {
  uri: string;
  languageId: string;
  version: number;
  text: string;
}

interface TextDocumentContentChangeEvent {
  range?: LspRange;
  text: string;
}

interface DidOpenTextDocumentParams {
  textDocument: TextDocumentItem;
}

interface DidChangeTextDocumentParams {
  textDocument: VersionedTextDocumentIdentifier;
  contentChanges: TextDocumentContentChangeEvent[];
}

interface DidSaveTextDocumentParams {
  textDocument: TextDocumentIdentifier;
  text?: string;
}

interface DidCloseTextDocumentParams {
  textDocument: TextDocumentIdentifier;
}

interface TextDocumentPositionParams {
  textDocument: TextDocumentIdentifier;
  position: LspPosition;
}

interface DocumentSymbolParams {
  textDocument: TextDocumentIdentifier;
}

interface RenameParams extends TextDocumentPositionParams {
  newName: string;
}

interface PrepareRenameParams extends TextDocumentPositionParams {}

interface ReferenceParams extends TextDocumentPositionParams {
  context?: {
    includeDeclaration?: boolean;
  };
}

/** `callHierarchy/incomingCalls` and `.../outgoingCalls` (the LSP methods, unprefixed). */
interface CallHierarchyCallsParams {
  item: CallHierarchyItem;
}

/** LSP 3.17 `TypeHierarchyItem`: the same shape a call-hierarchy item has. */
export interface TypeHierarchyItem {
  name: string;
  kind: number;
  uri: string;
  /** The whole declaration, in the item's file. */
  range: LspRange;
  /** The name token, in the item's file. */
  selectionRange: LspRange;
  detail?: string;
}

/** `typeHierarchy/supertypes` and `.../subtypes`. */
interface TypeHierarchyCallsParams {
  item: TypeHierarchyItem;
}

interface DocumentFormattingParams {
  textDocument: TextDocumentIdentifier;
}

interface DocumentRangeFormattingParams {
  textDocument: TextDocumentIdentifier;
  range: LspRange;
}

interface SemanticTokensParams {
  textDocument: TextDocumentIdentifier;
}

interface SemanticTokensRangeParams {
  textDocument: TextDocumentIdentifier;
  range?: LspRange;
}

interface SemanticTokensDeltaParams {
  textDocument: TextDocumentIdentifier;
  previousResultId?: string;
}

/** The encoded semantic tokens: deltas per LSP, five numbers per token. */
export interface SemanticTokens {
  data: number[];
  /** Set on a full answer when the client asked for incremental sync. */
  resultId?: string;
}

/** The `full/delta` answer: one edit splicing the changed token span. */
export interface SemanticTokensDelta {
  resultId: string;
  edits: Array<{ start: number; deleteCount: number; data?: number[] }>;
}

interface CodeActionContext {
  diagnostics?: LspDiagnostic[];
  /**
   * The kinds the client asked for (LSP `context.only`): the Refactor menu
   * sends `refactor`, Source sends `source`, the lightbulb sends nothing.
   * The answer keeps an action when its kind equals one of the requested
   * strings or is a dotted child of one (LSP's kind hierarchy), so `only:
   * ["refactor"]` answers the inline and extract actions and not the fixes.
   */
  only?: string[];
}

interface CodeActionParams {
  textDocument: TextDocumentIdentifier;
  range: LspRange;
  context?: CodeActionContext;
}

/**
 * The code action kinds the server answers: the diagnostics-driven quick
 * fixes, the selection refactorings (inline a variable, extract a function)
 * and the whole-file source action (organize imports).
 */
export type CodeActionKind = "quickfix" | "refactor.inline" | "refactor.extract" | "source.organizeImports";

/** A code action the client can apply: a title, a kind, an edit. */
export interface CodeAction {
  title: string;
  kind: CodeActionKind;
  /** The diagnostics the action repairs, when it repairs diagnostics at all. */
  diagnostics?: LspDiagnostic[];
  /**
   * The lightbulb's default: the top action of a request is the one the
   * client runs without showing the menu (LSP `isPreferred`). Exactly the
   * first action of an answer carries it.
   */
  isPreferred?: boolean;
  edit: { changes: { [uri: string]: LspTextEdit[] } };
}

interface SelectionRangeParams {
  textDocument: TextDocumentIdentifier;
  positions: LspPosition[];
}

/** `workspace/symbol`'s flat result: one declaration with its location. */
export interface WorkspaceSymbolInfo {
  name: string;
  kind: number;
  location: LspLocation;
  containerName?: string;
}

interface WorkspaceSymbolParams {
  query: string;
}

interface DidChangeWatchedFilesParams {
  changes?: Array<{ uri?: string; type?: number }>;
}

/** `textDocument/documentLink`'s result: one link per import path. */
export interface DocumentLink {
  range: LspRange;
  /** The resolved `file:` URI, absent when the import does not resolve. */
  target?: string;
  tooltip?: string;
}

interface DocumentLinkParams {
  textDocument: TextDocumentIdentifier;
}

interface FoldingRangeParams {
  textDocument: TextDocumentIdentifier;
}

/**
 * A rename result: one entry per touched file, edits sorted by position. The
 * analyzed document's entry carries its version; a file that only exists on
 * disk (an imported module the rename reaches) has none, and the client
 * applies its edits without a version check.
 */
export interface WorkspaceEdit {
  documentChanges: Array<{
    textDocument: { uri: string; version?: number };
    edits: LspTextEdit[];
  }>;
}

/** `textDocument/prepareRename`'s result: where the symbol is and its name. */
export interface PrepareRenameResult {
  range: LspRange;
  placeholder: string;
}

// ---------------------------------------------------------------------------
// Document State & Node-side Project Resolution
// ---------------------------------------------------------------------------

interface DocumentState extends AnalysisDoc {
  uri: string;
  version: number;
}

/**
 * One memoized analysis of an open document: the exact text it was computed
 * from, the scopes key it resolved with (the dependency scopes plus the
 * `[host] target` — see analysisScopesKey), and the per-file snapshot of
 * every project file its check served. All three must still hold before the
 * snapshot is reusable — so a changed text, a touched import (disk mtime or
 * an open buffer's text), or a manifest edit forces the fresh path, and a
 * cached snapshot can never publish diagnostics for stale text.
 * `state.version` is replaced on reuse.
 */
interface AnalyzedSnapshot {
  text: string;
  scopesKey: string;
  snapshot: Map<string, SnapshotEntry>;
  published: Diagnostic[];
  importedPublished: ImportedPublished[];
  state: DocumentState;
}

/**
 * The diagnostics of one imported file, in that file's own coordinates under
 * its own URI — the per-file publish that lets an editor's problem panel
 * list a broken import under the broken file, beside the import-line marker
 * the open document itself carries.
 */
interface ImportedPublished {
  uri: string;
  diagnostics: LspDiagnostic[];
}

/**
 * One memoized project check of a candidate importer (references and rename
 * reach several importers per request). Same validity law as
 * `AnalyzedSnapshot`: the candidate's disk text, its scopes key, and every
 * served file's snapshot entry must still hold, else the check reruns.
 *
 * The retained `checked` is the part of the `ProjectCheck` the walks read:
 * the module list (paths, bases, sources, per-file ASTs) and, over the
 * merged program, the query-surface tables (`slimCheckResultForQueries`).
 * The generator-facing rest of a check — the composite source string, the
 * root file's second unshifted parse, and the lowering-only tables — is
 * dropped at memoization: the reverse walk answers from the derived rows,
 * and a request that touches N importers memoizes N of these, so retaining
 * whole checks would hold N copies of mass no query reads.
 */
interface CandidateCheck {
  text: string;
  scopesKey: string;
  snapshot: Map<string, SnapshotEntry>;
  checked: CandidateProjectCheck;
}

/** The query-surface cut of a `ProjectCheck` (see `CandidateCheck`). */
type CandidateProjectCheck = Pick<ProjectCheck, "module" | "modules" | "check">;

/** The memoized cut of a fresh candidate check (see `CandidateCheck`). */
function candidateCheckOf(checked: ProjectCheck): CandidateProjectCheck {
  return {
    module: checked.module,
    modules: checked.modules,
    check: slimCheckResultForQueries(checked.check),
  };
}

/**
 * One in-flight document analysis in worker mode: the generation it claims
 * (a newer dispatch supersedes it), its worker sequence once started, and
 * the promise every waiter (a deferred request, `whenSettled`) resolves
 * on. A queued job whose dispatch is superseded is dropped before it ever
 * reaches the worker; a running one is cancelled through the shared cells
 * and dies at its next checkpoint.
 */
interface AnalysisJobHandle {
  uri: string;
  generation: number;
  version: number;
  text: string;
  spec: AnalysisSpec;
  universe: Map<string, UniverseFile>;
  dirs: Map<string, string[]>;
  attempts: number;
  seq: number | undefined;
  started: boolean;
  /** Why the job left the queue without publishing, when it did. */
  dropReason: "superseded" | "request-cancel" | undefined;
  promise: Promise<void>;
  resolve: () => void;
  /** The analysis budget's timer, armed while the job is on the worker. */
  timeoutTimer: NodeJS.Timeout | undefined;
}

/** The file path behind a `file:` URI, or null for other schemes. */
function uriToFilePath(uri: string): string | null {
  if (!uri.startsWith("file:")) return null;
  let path = uri.slice("file:".length);
  if (path.startsWith("///")) path = path.slice(2);
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the raw path when percent-decoding fails.
  }
  // Windows drive letters arrive as /C:/...
  if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
  return path;
}

/** The shape of the compiler's import resolver callback. */
type ImportResolver = NonNullable<ProjectOptions["resolve"]>;

/**
 * The text of one project file, cached by its mtime: the project driver
 * resolves the same imports on every keystroke, and a file that has not
 * changed on disk must not be re-read each time. An unreadable file answers
 * undefined. `onServe` fires once per resolution with the served mtime and
 * whether the text came from a real disk read (false on a cache hit) —
 * the callers build their invalidation snapshots and read counters on it.
 */
function readProjectFile(
  absolutePath: string,
  onServe?: (path: string, mtimeMs: number, fromCache: boolean) => void,
): { text: string; mtimeMs: number } | undefined {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(absolutePath).mtimeMs;
  } catch {
    projectFileTextCache.delete(absolutePath);
    return undefined;
  }
  const cached = projectFileTextCache.get(absolutePath);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) {
    if (onServe !== undefined) onServe(absolutePath, mtimeMs, true);
    return cached;
  }
  try {
    const entry = { mtimeMs, text: readFileSync(absolutePath, "utf8") };
    projectFileTextCache.set(absolutePath, entry);
    if (projectFileTextCache.size > 256) {
      // Bound the cache: drop the oldest entries when a big project blew past it.
      const oldest = projectFileTextCache.keys().next();
      if (!oldest.done) projectFileTextCache.delete(oldest.value);
    }
    if (onServe !== undefined) onServe(absolutePath, mtimeMs, false);
    return entry;
  } catch {
    projectFileTextCache.delete(absolutePath);
    return undefined;
  }
}

const projectFileTextCache = new Map<string, { mtimeMs: number; text: string }>();

/** Where a path stands right now for the worker universe: the disk text the
 * mtime-keyed cache holds (a hit re-reads nothing), or a validated absence. */
function projectFileEntryFor(path: string): UniverseFile {
  const read = readProjectFile(path);
  return read !== undefined ? { kind: "disk", text: read.text, mtimeMs: read.mtimeMs } : { kind: "absent" };
}

/**
 * The worker universe mirror's hostile-session valve. The per-dispatch drop
 * pass is the real bound — every path no live document serves is dropped
 * before anything posts, so the mirror holds only the current closures and
 * a session moving between projects sheds each one it leaves. The valve
 * exists for the one shape that passes the drop pass: a single import
 * closure so large it exceeds the bound. Evicting it there costs a `need`
 * round per walk that wants the path back (the attempts bound then falls
 * back to the inline analysis) — the honest degradation for a session
 * holding a thousand-file closure, the same shape as every other cap's
 * pathological case.
 */
const WORKER_UNIVERSE_CAPACITY = 1024;

/**
 * The tier-2 intern tables' shared bound (each table evicts by insertion
 * order past it, the law every session cache here carries). One entry per
 * imported symbol per declaring file — a big project's whole name-keyed
 * surface fits many times over, and a hostile session evicts instead of
 * growing without one. An evicted entry simply misses and re-interns on its
 * next arrival.
 */
const PROJECT_ENTRY_INTERN_CAPACITY = 4096;

/**
 * One interned entry's value key: the DISPLAY identity of the value it
 * guards. Two signatures (or constants, or overload sets) share a table
 * slot only when every rendered spelling they can ever produce matches —
 * the names, the doc runs, the receiver and mut flags, each parameter's
 * written surface and its resolved type as `formatRhoType` spells it, the
 * return, the variadic rest, and the declaration's spans (the spans keep
 * the span-matching fallback law whole: a shared signature's composite
 * spans must be the arriving document's own, or `signatureForFnDecl`'s
 * span pass would answer across different merge bases). Rendered-type
 * equality is the surface the queries print: within one merged program a
 * rendered name addresses exactly one declaration (the project namespace
 * refuses duplicates), so equal renderings cannot hide distinct types.
 */
function fnSignatureValueKey(sig: FnSignature): string {
  return JSON.stringify([
    sig.name,
    sig.nameSpan,
    sig.declSpan,
    sig.doc ?? null,
    sig.traitName ?? null,
    sig.mutSelf === true,
    sig.isExport === true,
    sig.exportName ?? null,
    sig.workerExport === true,
    sig.doorKey ?? null,
    sig.variadic === undefined
      ? null
      : [sig.variadic.paramIndex, formatRhoType(sig.variadic.elem), sig.variadic.refined === true],
    sig.params.map((p) => [
      p.name,
      p.nameSpan,
      formatRhoType(p.type),
      p.mutBinding === true,
      p.defaultText ?? null,
      p.defaultValue !== undefined,
    ]),
    formatRhoType(sig.returnType),
  ]);
}

/** The constant's display identity (see `fnSignatureValueKey`): the name,
 * its spans, the resolved type as rendered, the public flag, the comptime
 * family and the requires contract. The compile-time `value` rides out —
 * the editor surfaces render the type and the written initializer, never
 * the checked value. */
function constDefValueKey(def: ConstDef): string {
  return JSON.stringify([
    def.name,
    def.nameSpan,
    formatRhoType(def.type),
    def.isPub === true,
    def.comptime === true,
    def.requires ?? null,
  ]);
}

/**
 * The sibling unit names a directory module's enumeration reads: the `.rho`
 * files beside a `mod.rho` entry, the entry itself and the `*.test.rho`
 * test drivers excluded — exactly the loaders' shared resolver law. An
 * unreadable directory enumerates nothing.
 */
function rhoDirListing(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.endsWith(".rho") &&
          entry.name !== "mod.rho" &&
          !entry.name.endsWith(".test.rho"),
      )
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** The directory listing of `dir`, cached by the directory's mtime: the
 * worker dispatch reads several project directories per keystroke and an
 * unchanged directory must not be re-enumerated each time. */
const dirListingCache = new Map<string, { mtimeMs: number; names: string[] }>();

function cachedDirListing(dir: string): string[] {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(dir).mtimeMs;
  } catch {
    dirListingCache.delete(dir);
    return [];
  }
  const cached = dirListingCache.get(dir);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.names;
  const names = rhoDirListing(dir);
  dirListingCache.set(dir, { mtimeMs, names });
  if (dirListingCache.size > 256) {
    const oldest = dirListingCache.keys().next();
    if (!oldest.done) dirListingCache.delete(oldest.value);
  }
  return names;
}

/** The `.rho` unit names a directory module's namespace holds, relative to
 * `dir`: the directory's own units (its `mod.rho` entry excluded — the
 * caller seeds it), and, where a subdirectory carries its own `mod.rho`,
 * that sub-module's whole merged tree (its entry included) — sorted, the
 * `*.test.rho` drivers excluded. The name-shape of `directoryModuleFiles`'s
 * walk, for a resolver that reads each file through the overlay-and-disk
 * hooks itself; a directory module may nest sub-modules, so the walk is
 * recursive the same way. */
function directoryUnitNames(dir: string): string[] {
  const names: string[] = [];
  const walk = (base: string, prefix: string, top: boolean): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(base, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of entries) {
      const child = resolvePath(base, item.name);
      if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
        if (top && item.name === "mod.rho") continue;
        names.push(`${prefix}${item.name}`);
      } else if (item.isDirectory() && existsSync(resolvePath(child, "mod.rho"))) {
        walk(child, `${prefix}${item.name}/`, false);
      }
    }
  };
  walk(dir, "", true);
  return names;
}

/**
 * How the server saw one file's text in a check it may later reuse: the
 * disk file's mtime, an open buffer's exact text, or the recorded absence
 * of a failed candidate. Validation is per entry — a disk file revalidates
 * by mtime, a buffer entry by the open document's current text, an absence
 * by the file still being missing — so one file's invalidation never
 * forces a re-check of the files whose served state still holds, and a
 * cached snapshot can never publish text it did not check.
 */
type SnapshotEntry = { mtimeMs: number } | { bufferText: string } | { absent: true };

/** Where one served file's text came from (the resolver's report). */
function snapshotEntryFor(
  path: string,
  serve: ServedEntry,
  bufferTextAt: (path: string) => string | undefined,
): SnapshotEntry {
  if (serve.kind === "disk") return { mtimeMs: serve.mtimeMs };
  if (serve.kind === "buffer") {
    // The overlay serve carries no text on the wire (the worker's universe
    // holds it); the inline resolver records the buffer's text at check
    // time through the same live layer the overlay reads.
    const text = bufferTextAt(path);
    return text !== undefined ? { bufferText: text } : { absent: true };
  }
  return { absent: true };
}

/**
 * Whether the worker's mirror entry for a path is still the entry current
 * reality produces: same kind, same mtime for a disk read, same text for an
 * open buffer (the usual case is reference equality — both hold the cache's
 * or the live layer's own string). An absent mirror entry never matches, so
 * a path the thread has not seen posts.
 */
function sameUniverseEntry(mirror: UniverseFile | undefined, current: UniverseFile): boolean {
  if (mirror === undefined || mirror.kind !== current.kind) return false;
  if (current.kind === "absent") return true;
  if (current.kind === "disk") return mirror.kind === "disk" && mirror.mtimeMs === current.mtimeMs;
  return mirror.kind === "buffer" && mirror.text === current.text;
}

/**
 * Whether every file a memoized check served still stands as the check saw
 * it. `overlayRead` answers the CURRENT text of an open buffer (undefined
 * when the path is not open) — a buffer entry survives only while that
 * exact text is still on the screen, a disk entry while the mtime holds,
 * an absence while the file is missing from both the overlay and the disk.
 */
function snapshotMatches(
  snapshot: Map<string, SnapshotEntry>,
  overlayRead: (path: string) => string | undefined,
): boolean {
  for (const [path, entry] of snapshot) {
    if ("mtimeMs" in entry) {
      let current: number;
      try {
        current = statSync(path).mtimeMs;
      } catch {
        return false; // the file the check read is gone
      }
      if (current !== entry.mtimeMs) return false;
      // The check read this file from disk; if it is an open buffer NOW,
      // the memo holds only while the buffer still agrees with the disk —
      // an unsaved edit must not keep serving the disk view.
      const live = overlayRead(path);
      if (live !== undefined && live !== readProjectFile(path)?.text) return false;
    } else if ("bufferText" in entry) {
      if (overlayRead(path) !== entry.bufferText) return false;
    } else {
      if (overlayRead(path) !== undefined) return false; // the absent path is open now
      try {
        statSync(path);
        return false; // the missing file appeared on disk
      } catch {
        // still missing, as the check saw it
      }
    }
  }
  return true;
}

/**
 * The resolver every server-side check shares, and the open-documents
 * overlay's one home: an open buffer's CURRENT text answers before the
 * disk is touched, a disk file answers through the mtime-keyed read cache
 * (real reads report to the optional counter), and a failed candidate
 * records a validated absence. The directory-entry probe answers the whole
 * directory module exactly as the loaders' resolver spells it. Every serve
 * — disk, buffer, absent — reports to `onServe` so the caller's
 * invalidation snapshot covers each file by the law of where its text
 * came from.
 */
function projectResolverFor(
  overlayRead: (path: string) => string | undefined,
  onServe?: (path: string, serve: ServedEntry, fromCache: boolean) => void,
): ImportResolver {
  return (path, importingFile) => {
    if (importingFile === "<root>") return null;
    const baseDir = dirname(resolvePath(importingFile));
    const candidate = resolvePath(baseDir, path);
    const overlayText = overlayRead(candidate);
    if (overlayText !== undefined) {
      onServe?.(candidate, { kind: "buffer" }, true);
      return overlayAnswer(candidate, overlayText, overlayRead, onServe, () => directoryUnitNames(dirname(candidate)));
    }
    const read = readProjectFile(candidate, (served, mtimeMs, fromCache) => {
      // The counter reports only real disk reads; the snapshot records
      // every serve either way.
      onServe?.(served, { kind: "disk", mtimeMs }, fromCache);
    });
    if (read === undefined) {
      // The failed candidate joins the caller's snapshot as a validated
      // absence: the memo stays valid while the file stays missing, and
      // its creation (in the editor or on disk) breaks the match, so a
      // same-text publish can never serve stale cannot-resolve
      // diagnostics. fromCache is true — nothing was read, so the read
      // counter must not count it.
      onServe?.(candidate, { kind: "absent" }, true);
      return null;
    }
    return overlayAnswer(candidate, read.text, overlayRead, onServe, () => directoryUnitNames(dirname(candidate)));
  };
}

/** One resolution answer over text already in hand: a plain file, or a
 * directory module assembled from the (cached) sibling listing — each
 * sibling read reporting through the same hooks, so a touched unit
 * invalidates the caller's snapshot like any other served file. */
function overlayAnswer(
  candidate: string,
  text: string,
  overlayRead: (path: string) => string | undefined,
  onServe: ((path: string, serve: ServedEntry, fromCache: boolean) => void) | undefined,
  siblings: () => string[],
): ReturnType<ImportResolver> {
  const display = candidate.split(sep).join("/");
  // The entry probe is the candidate whose FILE NAME is the entry —
  // `mod.rho`, exact; a suffix test would read a unit whose stem ends in
  // "mod" (`lonemod.rho`) as an entry and enumerate its whole directory.
  if (basename(candidate) !== "mod.rho") {
    return { source: text, display };
  }
  const dir = dirname(candidate);
  const files: Array<{ path: string; source: string }> = [{ path: display, source: text }];
  for (const name of siblings()) {
    const siblingPath = resolvePath(dir, name);
    const overlayText = overlayRead(siblingPath);
    if (overlayText !== undefined) {
      onServe?.(siblingPath, { kind: "buffer" }, true);
      files.push({ path: siblingPath.split(sep).join("/"), source: overlayText });
      continue;
    }
    const sibling = readProjectFile(siblingPath, (served, mtimeMs, fromCache) => {
      onServe?.(served, { kind: "disk", mtimeMs }, fromCache);
    });
    if (sibling !== undefined) {
      files.push({ path: siblingPath.split(sep).join("/"), source: sibling.text });
    } else {
      onServe?.(siblingPath, { kind: "absent" }, true);
    }
  }
  return { entry: display, files };
}

/** The module name behind an import path: the file's stem (project.ts rule). */
function importStem(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return base.endsWith(".rho") ? base.slice(0, -".rho".length) : base;
}

/**
 * The module stem a disk file's importers spell: the file's own stem — or,
 * when the file sits inside a directory module (the entry `mod.rho` or any
 * of its sibling units), the topmost enclosing module directory's name: the
 * unit the import names. A split unit's declaring file (`text/case.rho`)
 * takes its importers' spelling (`std/text`) from the directory, not from
 * the file's own stem.
 */
function importingStemOf(filePath: string): string {
  const resolved = resolvePath(filePath);
  const dir = dirname(resolved);
  if (existsSync(resolvePath(dir, "mod.rho"))) return basename(dir);
  return importStem(resolved);
}

/**
 * The import path a disk file offers: the file's path with the extension
 * stripped, any directory kept — an import names a module, never a file, so
 * the server spells `vec.rho` as `vec` and `geom/vec.rho` as `geom/vec`.
 */
function importPathOf(fileName: string): string {
  return fileName.endsWith(".rho") ? fileName.slice(0, -".rho".length) : fileName;
}

/**
 * A `file:` URI for a display path — the inverse of `uriToFilePath` for the
 * absolute, lexically normalized paths the project driver records.
 */
function filePathToUri(filePath: string): string {
  const encoded = filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment).replaceAll("%3A", ":"))
    .join("/");
  return `file://${encoded}`;
}

/** A request whose answer must wait for its document's in-flight analysis. */
interface DeferredRequest {
  job: AnalysisJobHandle;
  promise: Promise<JsonRpcResponse>;
}

/** The LSP `RequestCancelled` answer a cancelled request settles with. */
function cancelledResponse(id: string | number): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: JSON_RPC_ERROR_CODES.REQUEST_CANCELLED,
      message: "Request cancelled",
    },
  };
}

/** The shared control cells over the worker's SharedArrayBuffer (the worker
 * reads them through Atomics at its checkpoints; the indices are the
 * worker's `CELLS` layout — analysisWorker must stay worker-only, so the
 * two constants cannot share a module). */
const CELL_CANCEL = 1;
const CELL_HOLD = 2;
const CELL_HOLD_EPOCH = 3;

/** Whether a diagnostic's span lies inside its own file's text. */
function ownTextOf(d: Diagnostic, text: string): boolean {
  return d.start < text.length && d.end <= text.length;
}

/**
 * LSP's code action kind hierarchy: the request's `only` list names the
 * roots the caller's menu carries, and an action answers when its kind is
 * one of them or a dotted refinement (`refactor.inline` under `refactor`).
 */
function kindRequested(kind: string, only: string[]): boolean {
  return only.some((wanted) => kind === wanted || kind.startsWith(`${wanted}.`));
}

/**
 * One imported-file group the analysis produced, as the publish path
 * consumes it: the group's diagnostics were built without a URI (the job
 * runs path-keyed), so the relatedInformation entries — notes that live in
 * the imported file's own coordinates — gain that file's URI here.
 */
function groupPublish(group: ImportedGroup): ImportedPublished {
  const uri = filePathToUri(group.path);
  return {
    uri,
    diagnostics: group.diagnostics.map((d) =>
      d.relatedInformation !== undefined
        ? {
            ...d,
            relatedInformation: d.relatedInformation.map((r) => ({
              ...r,
              location: { ...r.location, uri },
            })),
          }
        : d,
    ),
  };
}

// ---------------------------------------------------------------------------
// The degrade laws (timeouts, failure publishes, the degraded latch, the size skip)
// ---------------------------------------------------------------------------

/**
 * The diagnostic code (W0216, the W02 block's next slot) the server publishes
 * — alone — for a document above the size budget: the analysis is skipped
 * rather than served half-way. The registry row lives in the compiler's
 * diagnostics table like every W02xx code; this is its only raise site.
 */
export const DOCUMENT_TOO_LARGE_CODE = "W0216";

/**
 * The server-to-client notification that carries the degraded latch's state:
 * `{ degraded: false, failures: 0 }` once after `initialized`, then on every
 * latch and recovery transition. The extension renders it in the status bar;
 * every other host can listen for the same shape.
 */
export const DEGRADED_NOTIFICATION_METHOD = "rho/degradedState";

/** The `rho/degradedState` params: the latch's state and its failure streak. */
export interface DegradedStateParams {
  degraded: boolean;
  /** The consecutive analysis failures behind the state (0 when healthy). */
  failures: number;
}

/**
 * How many consecutive analysis failures latch the degraded mode. Three, not
 * one: a single failed analysis is published as a cleared panel (the
 * no-stale law) and the next keystroke retries; a streak is what says the
 * analysis infrastructure itself is unwell. Any completed analysis — fresh
 * or recovered — resets the streak and clears the latch.
 */
export const DEGRADED_AFTER_FAILURES = 3;

/**
 * The one failure shape every analysis failure takes, whichever mode ran it:
 * the stale-diagnostics law. A failed (or abandoned) analysis publishes
 * NOTHING for the new text — the client's panel is cleared for the document
 * and for the imported files the document's last good analysis spoke for —
 * because diagnostics that survive from the previous text are a lie about
 * the text on screen. The document state keeps its last good tables (the
 * requests degrade to the previous answer) and nothing is memoized.
 */
export interface LspServerOptions {
  sendNotification: (method: string, params?: unknown) => void;
  onExit?: (exitCode: number) => void;
  /**
   * Observes each project file the resolution layer actually reads from
   * disk — files served from the mtime-keyed project file cache do not
   * fire it. Tests count real disk reads through it; hosts can attach
   * telemetry.
   */
  onProjectFileRead?: (path: string) => void;
  /**
   * The re-check instrument: fires once per COMPLETED fresh document
   * analysis, with the analyzed file's path. Memo-served publishes,
   * cancelled runs and runs superseded before completion never fire it, so
   * a host (or a test) counting calls per change counts exactly the files
   * whose analysis was recomputed — the changed file plus the open
   * documents whose last check served it.
   */
  onFileRechecked?: (filePath: string) => void;
  /**
   * Run the analysis in a worker thread: document sync and all disk I/O
   * stay on the server thread, and every parse and type check runs in
   * `analysisWorker.js`. Requests that race an in-flight analysis answer
   * through `handleMessageAsync`, which defers them until the document's
   * current analysis settles (and answers `RequestCancelled` once
   * `$/cancelRequest` names them); the synchronous `handleMessage` stays
   * the inline mode's surface.
   */
  workerAnalysis?: boolean;
  /**
   * The server-to-client request channel (`workspace/configuration` needs
   * it): `sendRequest` writes one outgoing JSON-RPC request, and the
   * transport routes the client's response back into `handleMessage`/
   * `handleMessageAsync`, where the pending pull resolves. Absent: the
   * server never pulls — the client pushes everything through
   * `initializationOptions` and `workspace/didChangeConfiguration`.
   */
  sendRequest?: (request: JsonRpcRequest) => void;
  /**
   * The analysis budget the session starts with (ms): a worker run that
   * outlives it is abandoned — the worker thread is terminated (a run hung
   * inside a phase never reaches a checkpoint), the document publishes the
   * failure shape (a cleared panel, never stale diagnostics), the failure
   * joins the degraded streak, and every other queued job degrades to the
   * inline analysis the way a lost worker's do. 0 disables the budget. The
   * client's `rho.analysis.analysisTimeoutMs` (handshake or configuration
   * change) overrides this for the session; the synchronous inline mode
   * cannot interrupt a run, so the budget is the worker mode's law.
   */
  analysisTimeoutMs?: number;
  /**
   * How long a request may wait behind an in-flight analysis (ms) before it
   * answers `RequestCancelled` naming the timeout — the client drops the
   * answer instead of hanging its provider. 0 disables. The client's
   * `rho.analysis.requestTimeoutMs` overrides this for the session.
   */
  requestTimeoutMs?: number;
  /**
   * The document size above which analysis is skipped (bytes, UTF-8): the
   * document publishes the single W0216 too-large diagnostic instead of a
   * half-served analysis. 0 disables. The client's
   * `rho.analysis.maxDocumentBytes` overrides this for the session.
   */
  maxDocumentBytes?: number;
}

export class LspServer {
  /**
   * The open documents' analyzed states, one graph per document. A graph is
   * per ROOT by construction — the checker's merged program is the root
   * file's own items plus its resolved import closure, and every query
   * answers from that program — so two documents of one project hold two
   * genuinely different graphs and cannot share one; the sharing this
   * session does soundly is at the layers below the graph: the parsed
   * modules' parse results (the per-thread supply) and, in worker mode, the
   * served sources' text (see `servedSources`), each state otherwise cut to
   * the query surface (`slimCheckResultForQueries`).
   */
  private readonly documents = new Map<string, DocumentState>();
  /** Per-document analysis claim counter; see `analyzeAndPublish`. */
  private readonly analysisGenerations = new Map<string, number>();
  /** Per-document analysis memo; see `analyzeAndPublish`. */
  private readonly analysisMemo = new Map<string, AnalyzedSnapshot>();
  /**
   * The imported-file URIs each root document last published diagnostics
   * for (see `publishAnalyzed`): the record a dropped import or a root
   * close clears against, so a closed or fixed import leaves no stale
   * panel entry behind.
   */
  private readonly importedPublishers = new Map<string, string[]>();
  /** Per-candidate-importer project check memo; see `reverseProjectReferences`. */
  private readonly candidateChecks = new Map<string, CandidateCheck>();
  /**
   * The resolved call-hierarchy anchors the server handed out, keyed by the
   * item's identity (URI + declaration ranges): `incomingCalls` and
   * `outgoingCalls` resolve their item back to the symbol `prepareCallHierarchy`
   * answered. An item the client built itself resolves from its own
   * selection range when the declaring file is open; an anchor for a file
   * that is not open has no resolution (the honest empty answer), exactly as
   * every project query needs an open document to anchor on.
   */
  private readonly callHierarchyAnchors = new Map<string, CallHierarchySymbol>();
  /**
   * The resolved type-hierarchy anchors the server handed out, keyed by the
   * item's URI plus a monotonic stamp the item's selection range carries
   * back: `supertypes` and `subtypes` resolve their item to the type's
   * merged name and kind. A client-built item re-resolves from its own
   * selection range in the open document, exactly as the call hierarchy's
   * does.
   */
  private readonly typeHierarchyAnchors = new Map<
    string,
    { doc: DocumentState; name: string; kind: "struct" | "enum" | "trait"; selection: LspRange }
  >();
  private typeAnchorKey = 0;
  private readonly sendNotification: (method: string, params?: unknown) => void;
  private readonly sendRequestToClient: ((request: JsonRpcRequest) => void) | undefined;
  private readonly onExit: ((exitCode: number) => void) | undefined;
  private readonly onProjectFileRead: ((path: string) => void) | undefined;
  private readonly onFileRechecked: ((filePath: string) => void) | undefined;
  /** The worker-analysis mode: parse/check off the server thread (see the option). */
  private readonly workerAnalysis: boolean;
  /**
   * The synchronous text layer: every open document's CURRENT text and
   * version, updated the moment a sync notification lands — ahead of the
   * analysis, which may be a queued worker job. The overlay reads this, so
   * a dependent's re-check always sees the newest buffer even while the
   * changed file's own analysis is still in flight.
   */
  private readonly liveDocuments = new Map<string, { text: string; version: number }>();
  /** Open document paths (resolved) → their URIs: the overlay index. */
  private readonly overlayPaths = new Map<string, string>();
  /** Request ids `$/cancelRequest` has cancelled, bounded (answers the gate). */
  private readonly cancelledIds = new Set<string | number>();
  /** Request id → the analysis job the deferred request is waiting on. */
  private readonly requestJobs = new Map<string | number, AnalysisJobHandle>();
  /** Worker mode: the analysis job per document (queued or running). */
  private readonly jobs = new Map<string, AnalysisJobHandle>();
  /** Worker mode: the worker thread plus its control cells. */
  private workerThread: { worker: Worker; cells: Int32Array; nextSeq: number } | undefined;
  private readonly workerJobs = new Map<number, AnalysisJobHandle>();
  /** Jobs waiting for a free worker, in dispatch order. */
  private readonly jobQueue: AnalysisJobHandle[] = [];
  private workerRunning = false;
  /**
   * Worker mode: the server's mirror of the universe the worker thread
   * holds across its jobs — one entry per posted file text. Each dispatch
   * posts only the delta against this mirror (moved buffers, revalidated
   * disk files, need-round fills) plus the paths to forget, so a keystroke
   * never re-clones a whole project's text across the boundary. The mirror
   * resets whenever the thread does: a fresh worker holds nothing.
   */
  private readonly workerUniverse = new Map<string, UniverseFile>();
  /**
   * Worker mode: the served-source intern table, keyed by path. Every
   * document state arrives over the thread boundary carrying its own clone
   * of every served file's text, so K open documents of one project hold K
   * equal copies of the whole closure's sources. Revival routes each
   * module's source through this table, so a path's text is retained once
   * per session and a revival's private copy drops with it. Bounded like
   * every session cache here (eviction by insertion order); an evicted
   * path simply interns again on its next arrival.
   */
  private readonly servedSources = new Map<string, string>();
  /**
   * Worker mode: the tier-2 intern tables over the name-keyed project
   * surfaces (see `internProjectEntries`): one slot per (declaring file,
   * merged name), each holding the value's display-identity key beside the
   * interned object, so an arrival whose value renders identically re-points
   * its table entry at the shared object instead of retaining its own copy.
   * Bounded like every session cache here (`PROJECT_ENTRY_INTERN_CAPACITY`).
   */
  private readonly internedFnSignatures = new Map<string, { key: string; sig: FnSignature }>();
  private readonly internedOverloadSets = new Map<string, { key: string; set: readonly FnSignature[] }>();
  private readonly internedConsts = new Map<string, { key: string; def: ConstDef }>();
  /** Worker mode: the uri whose next job parks at its checkpoints. */
  private holdRequestedFor: string | undefined;
  private shutdownRequested = false;
  /** The latest semantic-tokens result per document (the delta sync's base). */
  private readonly semanticTokensCache = new Map<string, { resultId: string; data: number[] }>();
  private nextSemanticTokensId = 0;
  /** The server's configuration, seeded by initialize and updated live. */
  private config: RhoServerConfig = DEFAULT_RHO_CONFIG;
  /**
   * The degrade laws' budgets the session starts with: the host's explicit
   * options, else the defaults. The client's `rho.analysis.*` section
   * (handshake or a configuration change) overrides these per value — the
   * handlers read the merged config, never these seeds directly.
   */
  private readonly budgetSeed: RhoAnalysisConfig;
  /**
   * The degraded latch: the consecutive analysis failures (the streak a
   * completed analysis resets) and whether the threshold has latched the
   * degraded mode. State changes ride `rho/degradedState` to the client;
   * the extension renders them in the status bar.
   */
  private consecutiveAnalysisFailures = 0;
  private degraded = false;
  /**
   * The deterministic failure seam's counters (see `failNextAnalysesFor`):
   * per-document counts of upcoming dispatches that fail without running,
   * the degrade laws' tests' way to drive the real failure path — worker
   * and inline alike — without a sleep or a monkey patch.
   */
  private readonly faultDispatches = new Map<string, number>();
  /** The id counter for the server's own outgoing requests. */
  private nextServerRequestId = 0;
  /** Outgoing request id -> the callback its response resolves. */
  private readonly pendingServerRequests = new Map<string | number, (result: unknown) => void>();
  /**
   * The inline path's parsed-module supply: the bounded cache of imported
   * units' parse results the loader consults before it parses, for the
   * server's whole life. The worker-analysis mode runs its own (the worker
   * module holds one for the thread's life) — the two never share objects,
   * and the loader validates every entry against the served text, so a unit
   * whose file or buffer moved parses fresh exactly as before. The
   * candidate-check memos below (references, rename) run their own
   * `checkProject` calls through the compiler WITHOUT this supply: their
   * cache law already elides the whole re-check, and a caller-side supply
   * there would put entries for closures the analysis path also walks —
   * harmless, but the memo is the lever those requests pull.
   */
  private readonly parsedModules = createParsedModuleCache();

  constructor(options: LspServerOptions) {
    this.sendNotification = options.sendNotification;
    this.sendRequestToClient = options.sendRequest;
    this.onExit = options.onExit;
    this.onProjectFileRead = options.onProjectFileRead;
    this.onFileRechecked = options.onFileRechecked;
    this.workerAnalysis = options.workerAnalysis === true;
    this.budgetSeed = {
      analysisTimeoutMs: readNonNegativeNumber(options.analysisTimeoutMs, DEFAULT_RHO_ANALYSIS_CONFIG.analysisTimeoutMs),
      requestTimeoutMs: readNonNegativeNumber(options.requestTimeoutMs, DEFAULT_RHO_ANALYSIS_CONFIG.requestTimeoutMs),
      maxDocumentBytes: readNonNegativeNumber(options.maxDocumentBytes, DEFAULT_RHO_ANALYSIS_CONFIG.maxDocumentBytes),
    };
    this.config = { ...DEFAULT_RHO_CONFIG, analysis: { ...this.budgetSeed } };
  }

  /** The configuration the server currently serves with. */
  get rhoConfig(): RhoServerConfig {
    return this.config;
  }

  /**
   * Dispatch an incoming JSON-RPC 2.0 message and return a response if it was
   * a request (notifications return undefined). The synchronous surface:
   * inline analysis answers every request immediately; in worker analysis
   * mode a request racing an in-flight analysis of its document needs
   * `handleMessageAsync`, and calling this throws rather than answer stale.
   */
  handleMessage(message: JsonRpcMessage): JsonRpcResponse | undefined {
    if (isJsonRpcRequest(message)) {
      if (this.cancelledIds.has(message.id)) {
        this.cancelledIds.delete(message.id);
        return cancelledResponse(message.id);
      }
      const dispatch = this.dispatchRequest(message);
      if (dispatch !== undefined && "promise" in dispatch) {
        throw new Error(
          `${message.method} must wait for an in-flight analysis: a worker-analysis server answers through handleMessageAsync`,
        );
      }
      return dispatch as JsonRpcResponse | undefined;
    }
    if (isJsonRpcNotification(message)) {
      this.handleNotification(message);
      return undefined;
    }
    // Neither request nor notification: a response to one of this server's
    // own outgoing requests (the configuration pull), routed by id.
    this.routeServerResponse(message);
    return undefined;
  }

  /**
   * The asynchronous surface, and the one a worker-analysis host drives:
   * same dispatch as `handleMessage`, except a request whose document has
   * an analysis in flight returns a promise that settles once the
   * document's current analysis does — so the answer is computed from the
   * freshest state, never from the text a superseded job was checking.
   * `$/cancelRequest` on a deferred request cancels the job it waits on
   * and settles the promise with the standard RequestCancelled error.
   */
  handleMessageAsync(message: JsonRpcMessage): JsonRpcResponse | undefined | Promise<JsonRpcResponse | undefined> {
    if (isJsonRpcRequest(message)) {
      if (this.cancelledIds.has(message.id)) {
        this.cancelledIds.delete(message.id);
        return cancelledResponse(message.id);
      }
      const dispatch = this.dispatchRequest(message);
      if (dispatch === undefined || !("promise" in dispatch)) {
        return dispatch as JsonRpcResponse | undefined;
      }
      const id = message.id;
      this.requestJobs.set(id, dispatch.job);
      return dispatch.promise.finally(() => {
        this.requestJobs.delete(id);
        this.cancelledIds.delete(id);
      });
    }
    if (isJsonRpcNotification(message)) {
      this.handleNotification(message);
      return undefined;
    }
    this.routeServerResponse(message);
    return undefined;
  }

  /**
   * A response to one of this server's own outgoing requests, routed by id
   * to the pull that awaits it. An id nothing waits on (a stray response,
   * one whose pull already timed its guard) is dropped: the server cannot
   * answer it and must not treat it as a client error.
   */
  private routeServerResponse(message: JsonRpcMessage): void {
    if (typeof message !== "object" || message === null || !("id" in message)) return;
    if ("method" in message) return;
    const id = (message as JsonRpcResponse).id;
    if (id === null) return;
    const pending = this.pendingServerRequests.get(id);
    if (pending === undefined) return;
    this.pendingServerRequests.delete(id);
    const response = message as JsonRpcResponse;
    pending(response.error === undefined ? response.result : undefined);
  }

  getDocument(uri: string): DocumentState | undefined {
    return this.documents.get(uri);
  }

  /**
   * The document a request addresses, when its answer must reflect a
   * possibly-in-flight analysis: every `textDocument/*` query carries the
   * URI, and the call-hierarchy calls carry it on the item.
   */
  private docUriOfRequest(method: string, params: unknown): string | undefined {
    const p = params as { textDocument?: { uri?: string }; item?: { uri?: string } } | undefined;
    // `shutdown` carries `params: null`, and `typeof null` is "object" — the
    // guard must refuse it before the field reads below.
    if (p === undefined || p === null || typeof p !== "object") return undefined;
    if (method === "callHierarchy/incomingCalls" || method === "callHierarchy/outgoingCalls") {
      return typeof p.item?.uri === "string" ? p.item.uri : undefined;
    }
    return typeof p.textDocument?.uri === "string" ? p.textDocument.uri : undefined;
  }

  /** A request's answer, or the job it must wait out first (worker mode). */
  private dispatchRequest(request: JsonRpcRequest): JsonRpcResponse | DeferredRequest | undefined {
    const uri = this.workerAnalysis ? this.docUriOfRequest(request.method, request.params) : undefined;
    if (uri === undefined) {
      return this.runRequestHandler(request);
    }
    const job = this.jobs.get(uri);
    if (job === undefined) {
      return this.runRequestHandler(request);
    }
    // Deferred: wait out the document's analysis — and any newer dispatch
    // that supersedes it while waiting — then run the handler against the
    // settled state, unless the request was cancelled or the wait outlived
    // the request budget. The budget's answer is `RequestCancelled` naming
    // the timeout: the client drops the provider call cleanly instead of
    // hanging on a wedged analysis, while the analysis itself keeps
    // running and its own law decides what publishes.
    const promise = (async (): Promise<JsonRpcResponse> => {
      const budget = this.config.analysis.requestTimeoutMs;
      let timer: NodeJS.Timeout | undefined;
      let timedOut = false;
      const wait = (async () => {
        for (;;) {
          const current = this.jobs.get(uri);
          if (current === undefined) break;
          await current.promise;
        }
      })();
      const timeout = budget > 0
        ? new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              timedOut = true;
              resolve();
            }, budget);
            timer.unref?.();
          })
        : undefined;
      await (timeout !== undefined ? Promise.race([wait, timeout]) : wait);
      if (timer !== undefined) clearTimeout(timer);
      if (timedOut) {
        return {
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: JSON_RPC_ERROR_CODES.REQUEST_CANCELLED,
            message: `timed out after ${budget}ms waiting for the document's analysis`,
          },
        };
      }
      if (this.cancelledIds.has(request.id)) {
        return cancelledResponse(request.id);
      }
      return this.runRequestHandler(request);
    })();
    return { job, promise };
  }

  private runRequestHandler(request: JsonRpcRequest): JsonRpcResponse {
    try {
      switch (request.method) {
        case "initialize":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onInitialize(request.params),
          };
        case "shutdown":
          this.shutdownRequested = true;
          return { jsonrpc: "2.0", id: request.id, result: null };
        case "textDocument/hover":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onHover(request.params as TextDocumentPositionParams),
          };
        case "textDocument/definition":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onDefinition(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "textDocument/completion":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onCompletion(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "textDocument/documentSymbol":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onDocumentSymbol(
              request.params as DocumentSymbolParams,
            ),
          };
        case "textDocument/documentHighlight":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onDocumentHighlight(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "textDocument/prepareRename":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onPrepareRename(
              request.params as PrepareRenameParams,
            ),
          };
        case "textDocument/rename": {
          const rename = this.onRename(request.params as RenameParams);
          if (rename === null) {
            return { jsonrpc: "2.0", id: request.id, result: null };
          }
          if (typeof rename === "string") {
            // An unusable new name is a client-recoverable input problem:
            // INVALID_PARAMS carries the reason back to the editor's UI.
            return {
              jsonrpc: "2.0",
              id: request.id,
              error: {
                code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                message: rename,
              },
            };
          }
          return { jsonrpc: "2.0", id: request.id, result: rename };
        }
        case "textDocument/references":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onReferences(request.params as ReferenceParams),
          };
        case "textDocument/implementation":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onImplementation(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "textDocument/declaration":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onDeclaration(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "textDocument/typeDefinition":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onTypeDefinition(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "textDocument/prepareTypeHierarchy":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onPrepareTypeHierarchy(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "typeHierarchy/supertypes":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onTypeHierarchySupertypes(
              request.params as TypeHierarchyCallsParams,
            ),
          };
        case "typeHierarchy/subtypes":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onTypeHierarchySubtypes(
              request.params as TypeHierarchyCallsParams,
            ),
          };
        case "textDocument/prepareCallHierarchy":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onPrepareCallHierarchy(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "callHierarchy/incomingCalls":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onIncomingCalls(
              request.params as CallHierarchyCallsParams,
            ),
          };
        case "callHierarchy/outgoingCalls":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onOutgoingCalls(
              request.params as CallHierarchyCallsParams,
            ),
          };
        case "textDocument/formatting":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onFormatting(
              request.params as DocumentFormattingParams,
            ),
          };
        case "textDocument/rangeFormatting":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onRangeFormatting(
              request.params as DocumentRangeFormattingParams,
            ),
          };
        case "textDocument/semanticTokens/full":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onSemanticTokens(
              request.params as SemanticTokensParams,
            ),
          };
        case "textDocument/semanticTokens/full/delta":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onSemanticTokensDelta(
              request.params as SemanticTokensDeltaParams,
            ),
          };
        case "textDocument/semanticTokens/range":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onSemanticTokensRange(
              request.params as SemanticTokensRangeParams,
            ),
          };
        case "textDocument/inlayHint":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onInlayHint(request.params as InlayHintParams),
          };
        case "textDocument/codeAction":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onCodeAction(request.params as CodeActionParams),
          };
        case "textDocument/selectionRange":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onSelectionRange(
              request.params as SelectionRangeParams,
            ),
          };
        case "workspace/symbol":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onWorkspaceSymbol(
              request.params as WorkspaceSymbolParams,
            ),
          };
        case "textDocument/signatureHelp":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onSignatureHelp(
              request.params as TextDocumentPositionParams,
            ),
          };
        case "textDocument/documentLink":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onDocumentLink(
              request.params as DocumentLinkParams,
            ),
          };
        case "textDocument/foldingRange":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onFoldingRange(
              request.params as FoldingRangeParams,
            ),
          };
        default:
          return {
            jsonrpc: "2.0",
            id: request.id,
            error: {
              code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
              message: `Method not found: ${request.method}`,
            },
          };
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const message = `Internal error handling ${request.method}: ${detail}`;
      // The error goes back as a response, and into the client log so both
      // paths report failures the same way and the server keeps serving.
      this.sendNotification("window/logMessage", {
        type: MessageType.Error,
        message,
      } satisfies LogMessageParams);
      return {
        jsonrpc: "2.0",
        id: request.id,
        error: {
          code: JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
          message,
        },
      };
    }
  }

  private handleNotification(notification: JsonRpcNotification): void {
    // Notifications have no response channel: an error thrown while handling
    // one must be reported to the client and swallowed here, or a single
    // pathological message (e.g. a didOpen of a hostile file) would take the
    // whole language server down.
    try {
      switch (notification.method) {
        case "initialized":
          // The pull half of the configuration story: a client that answers
          // server-initiated requests gets the `rho` section asked for once,
          // after the handshake (LSP forbids requests before it). The push
          // channels — initializationOptions and didChangeConfiguration —
          // work without this; a host with no request channel loses nothing.
          this.pullClientConfiguration();
          // The startup self-check rides the initialized moment (the first
          // moment the protocol allows server-to-client traffic): the
          // artifact's recorded compiler hash against the compiler this
          // process resolved, inert by law.
          this.logStartupSelfCheck();
          // The degraded latch's first announcement: the client learns the
          // server's health state once, then hears every transition.
          this.sendDegradedState();
          return;
        case "exit":
          this.disposeWorker();
          this.onExit?.(this.shutdownRequested ? 0 : 1);
          return;
        case "workspace/didChangeConfiguration":
          this.onDidChangeConfiguration(notification.params);
          return;
        case "textDocument/didOpen":
          this.onDidOpen(notification.params as DidOpenTextDocumentParams);
          return;
        case "textDocument/didChange":
          this.onDidChange(notification.params as DidChangeTextDocumentParams);
          return;
        case "textDocument/didSave":
          this.onDidSave(notification.params as DidSaveTextDocumentParams);
          return;
        case "textDocument/didClose":
          this.onDidClose(notification.params as DidCloseTextDocumentParams);
          return;
        case "workspace/didChangeWatchedFiles":
          this.onDidChangeWatchedFiles(
            notification.params as DidChangeWatchedFilesParams,
          );
          return;
        case "$/cancelRequest": {
          // The cancellation the protocol names: the id is answered
          // RequestCancelled if it has not been answered yet, and when it
          // is waiting on a document's in-flight analysis, that analysis
          // is cancelled at its next checkpoint — no response and no
          // diagnostics publish for it. Bounded: a client that cancels
          // ids that never existed cannot grow the set without end.
          const id = (notification.params as { id?: string | number } | undefined)?.id;
          if (id === undefined) return;
          this.cancelledIds.add(id);
          if (this.cancelledIds.size > 256) {
            const oldest = this.cancelledIds.values().next();
            if (!oldest.done) this.cancelledIds.delete(oldest.value);
          }
          const job = this.requestJobs.get(id);
          this.requestJobs.delete(id);
          if (job !== undefined) {
            job.dropReason = "request-cancel";
            this.cancelJob(job);
          }
          return;
        }
        default:
          // Unknown notifications (e.g. $/setTrace) carry no work: ignored per LSP spec.
          return;
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.sendNotification("window/logMessage", {
        type: MessageType.Error,
        message: `Internal error handling ${notification.method}: ${detail}`,
      } satisfies LogMessageParams);
    }
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  private onInitialize(params: unknown): InitializeResult {
    // The client's `rho` section rides `initializationOptions` — the push
    // half of the configuration story. The pull half (`workspace/
    // configuration`) runs once the client confirms `initialized`. The
    // merge base carries the host's budget seed, so a client that says
    // nothing about `rho.analysis` keeps the host's numbers.
    const options = (params as { initializationOptions?: unknown } | undefined)?.initializationOptions;
    this.config = mergeRhoConfig({ ...DEFAULT_RHO_CONFIG, analysis: { ...this.budgetSeed } }, this.rhoSectionOf(options));
    return {
      capabilities: {
        textDocumentSync: 1,
        hoverProvider: true,
        definitionProvider: true,
        completionProvider: {
          triggerCharacters: [".", ":"],
        },
        documentSymbolProvider: true,
        documentHighlightProvider: true,
        renameProvider: {
          prepareProvider: true,
        },
        referencesProvider: true,
        implementationProvider: true,
        declarationProvider: true,
        typeDefinitionProvider: true,
        callHierarchyProvider: true,
        typeHierarchyProvider: true,
        documentFormattingProvider: true,
        documentRangeFormattingProvider: true,
        codeActionProvider: {
          codeActionKinds: ["quickfix", "refactor.inline", "refactor.extract", "source.organizeImports"],
        },
        semanticTokensProvider: {
          legend: {
            tokenTypes: SEMANTIC_TOKEN_TYPES,
            tokenModifiers: SEMANTIC_TOKEN_MODIFIERS,
          },
          // Range answers the editor's visible window; delta answers the
          // incremental re-encode over the client's previous result.
          full: { delta: true },
          range: true,
        },
        selectionRangeProvider: true,
        workspaceSymbolProvider: true,
        signatureHelpProvider: {
          triggerCharacters: ["(", ","],
        },
        documentLinkProvider: true,
        foldingRangeProvider: true,
        // The inferred-type hints on `let` bindings without an annotation:
        // read off the checker's own tables, so a hint never invents a type.
        inlayHintProvider: true,
      },
      serverInfo: {
        name: "@play-rho/lsp",
        version: VERSION,
      },
    };
  }

  // -------------------------------------------------------------------------
  // Document Sync & Diagnostics
  // -------------------------------------------------------------------------

  private analyzeAndPublish(uri: string, version: number, text: string): void {
    // The stale-generation guard: every analysis claim bumps the document's
    // generation, and the publish at the end only leaves the server when its
    // claim is still the newest one. The inline analysis runs synchronously,
    // so a superseded publish cannot arise there; in worker mode the guard
    // is what keeps a job finishing late (past its last checkpoint when the
    // cancel landed) from publishing over the newer claim.
    const generation = (this.analysisGenerations.get(uri) ?? 0) + 1;
    this.analysisGenerations.set(uri, generation);
    // The size law: a document above the budget is skipped, not served
    // half-way — one W0216 diagnostic instead of an analysis that would
    // dominate every keystroke. The live layer still tracks the text (the
    // dependents' overlay law), and the document's previous imported-file
    // publishes go dark: this document's project is no longer being
    // analyzed. Not a failure — the analysis infrastructure is healthy —
    // so the degraded streak does not move.
    const limit = this.config.analysis.maxDocumentBytes;
    if (limit > 0 && Buffer.byteLength(text, "utf8") > limit) {
      this.publishTooLarge(uri, generation, text);
      return;
    }
    if (this.workerAnalysis) {
      this.enqueueAnalysis(uri, version, text, generation);
      return;
    }
    this.runInlineAnalysis(uri, version, text, generation);
  }

  /**
   * The deterministic failure seam (the degrade laws' tests, a host's
   * rehearsal): the next `count` analysis dispatches for `uri` take the
   * real failure path — the worker posts the same `failed` answer a
   * throwing analysis produces, the inline path returns the same
   * `{ status: "failed" }` shape — without a sleep, a monkey patch or a
   * genuinely wedged compiler. Counters are consumed by dispatch; a
   * dispatch with no remaining count runs normally.
   */
  failNextAnalysesFor(uri: string, count: number): void {
    const next = (this.faultDispatches.get(uri) ?? 0) + count;
    this.faultDispatches.set(uri, next);
  }

  /** Consumes one fault dispatch for `uri`, when one is queued. */
  private takeFaultDispatch(uri: string): boolean {
    const remaining = this.faultDispatches.get(uri) ?? 0;
    if (remaining <= 0) return false;
    if (remaining === 1) this.faultDispatches.delete(uri);
    else this.faultDispatches.set(uri, remaining - 1);
    return true;
  }

  /** The degraded streak advanced by one analysis failure: always logged,
   * latched (and announced) when the streak reaches the threshold. */
  private noteAnalysisFailure(uri: string, detail: string): void {
    this.consecutiveAnalysisFailures += 1;
    this.sendNotification("window/logMessage", {
      type: MessageType.Warning,
      message: `rho-lsp analysis failed for ${uri} (${detail}); failure ${this.consecutiveAnalysisFailures} of ${DEGRADED_AFTER_FAILURES} before the degraded mode latches`,
    } satisfies LogMessageParams);
    if (this.degraded || this.consecutiveAnalysisFailures < DEGRADED_AFTER_FAILURES) return;
    this.degraded = true;
    this.sendDegradedState();
  }

  /** A completed analysis: the streak resets, a latched degraded mode
   * recovers (and says so) on this first success. */
  private noteAnalysisSuccess(): void {
    this.consecutiveAnalysisFailures = 0;
    if (!this.degraded) return;
    this.degraded = false;
    this.sendDegradedState();
  }

  /** The latch's state to the client — the first announcement rides
   * `initialized`, the rest every transition. */
  private sendDegradedState(): void {
    this.sendNotification(DEGRADED_NOTIFICATION_METHOD, {
      degraded: this.degraded,
      failures: this.consecutiveAnalysisFailures,
    } satisfies DegradedStateParams);
  }

  /**
   * The startup self-check of the compiler's identity: the artifact's
   * recorded hash against the compiler this process resolved. Inert on
   * every path — the verdict only lands in the client's log (a warning on
   * a mismatch, a quiet line otherwise) and the session always continues.
   */
  private logStartupSelfCheck(): void {
    try {
      const result = selfCheckCompilerIdentity();
      this.sendNotification("window/logMessage", {
        type: result.status === "mismatch" ? MessageType.Warning : MessageType.Log,
        message: identityCheckMessage(result),
      } satisfies LogMessageParams);
    } catch {
      // The check itself threw: inert means inert — no verdict, no failure.
    }
  }

  /** The degraded latch's current state, for hosts and tests. */
  get degradedState(): DegradedStateParams {
    return { degraded: this.degraded, failures: this.consecutiveAnalysisFailures };
  }

  /**
   * The failure publish: an empty diagnostic list for the document (the
   * client's panel cannot keep the previous text's findings), the same
   * darkness for the imported files this document's last good analysis
   * spoke for, and the degraded streak advanced. Generation-guarded like
   * every publish — a superseded failure never speaks over the newer
   * dispatch's claim.
   */
  private publishAnalysisFailure(uri: string, generation: number, detail: string): void {
    this.noteAnalysisFailure(uri, detail);
    if (this.analysisGenerations.get(uri) !== generation) return;
    this.sendNotification("textDocument/publishDiagnostics", {
      uri,
      diagnostics: [],
    } satisfies PublishDiagnosticsParams);
    this.clearImportedPublishers(uri);
  }

  /**
   * The imported files the document `uri` last published diagnostics for go
   * dark (their findings came from this document's project walk, which no
   * longer holds). A file that is itself open keeps its own analysis's
   * publish. Shared by the failure publish, the too-large skip and the
   * document close.
   */
  private clearImportedPublishers(uri: string): void {
    const importedUris = this.importedPublishers.get(uri);
    if (importedUris === undefined) return;
    this.importedPublishers.delete(uri);
    for (const importedUri of importedUris) {
      if (!this.documents.has(importedUri)) {
        this.sendNotification("textDocument/publishDiagnostics", {
          uri: importedUri,
          diagnostics: [],
        } satisfies PublishDiagnosticsParams);
      }
    }
  }

  /** The size law's publish: exactly one W0216 diagnostic spanning the
   * document's first line, nothing else analyzed or served. */
  private publishTooLarge(uri: string, generation: number, text: string): void {
    if (this.analysisGenerations.get(uri) !== generation) return;
    const bytes = Buffer.byteLength(text, "utf8");
    const limit = this.config.analysis.maxDocumentBytes;
    const newline = text.indexOf("\n");
    const end = newline === -1 ? Math.min(text.length, 1) : Math.min(newline + 1, text.length);
    const diagnostic: Diagnostic = {
      severity: "warning",
      message: `this document is too large to analyze (${bytes} bytes; the limit is ${limit}) — the language server skips it rather than serve a half-answer`,
      start: 0,
      end,
      code: DOCUMENT_TOO_LARGE_CODE,
    };
    this.sendNotification("textDocument/publishDiagnostics", {
      uri,
      diagnostics: [diagnosticToLsp(text, diagnostic, uri)],
    } satisfies PublishDiagnosticsParams);
    this.clearImportedPublishers(uri);
  }

  /** The current text of an open buffer by resolved path, or undefined. */
  private overlayReader(): (path: string) => string | undefined {
    return (path: string) => {
      const openUri = this.overlayPaths.get(path);
      if (openUri === undefined) return undefined;
      return this.liveDocuments.get(openUri)?.text;
    };
  }

  /**
   * The inline analysis: the same `runAnalysis` the worker runs, on the
   * server thread. This is the fallback mode (a host that did not ask for
   * the worker) and the degrade path when the worker thread is lost — one
   * behavior, one home, whichever thread it runs on.
   */
  private runInlineAnalysis(uri: string, version: number, text: string, generation: number): void {
    const filePath = uriToFilePath(uri);
    const scopes = filePath !== null ? projectScopesFor(filePath) : null;
    const scopesKey = this.analysisScopesKey(filePath, scopes);
    const overlayRead = this.overlayReader();

    // The per-document memo: the same text over the same served state —
    // every file the previous check read revalidated by the law of where
    // its text came from, the manifest walk by the scopes key — yields the
    // same diagnostics and the same analysis tables, so the re-analysis a
    // same-text publish would run (didSave after didChange, a no-op resync,
    // a watched-file change that touches nothing) is elided. A different
    // text, a touched import, a created import file, a changed open buffer
    // or a manifest edit falls through to the fresh path: that is what
    // keeps a cached snapshot from ever publishing stale text.
    const memo = this.analysisMemo.get(uri);
    if (
      memo !== undefined &&
      memo.text === text &&
      memo.scopesKey === scopesKey &&
      snapshotMatches(memo.snapshot, overlayRead)
    ) {
      this.publishAnalyzed(
        uri,
        generation,
        text,
        memo.published,
        memo.importedPublished,
        { ...memo.state, version },
      );
      return;
    }

    if (filePath === null) {
      // A document without a file path (an untitled buffer) has no project
      // to walk: the single-file analysis is the whole answer, its lints
      // over the buffer text, and the empty snapshot trivially holds. The
      // fault seam fails it like any other dispatch.
      if (this.takeFaultDispatch(uri)) {
        this.publishAnalysisFailure(uri, generation, "injected fault");
        return;
      }
      const state: DocumentState = {
        uri,
        version,
        ...createAnalysisDoc({ tokenize, check, parse, scanComments }, text, { lints: { all: true } }),
      };
      const published = state.diagnostics.filter((d) => ownTextOf(d, text));
      const memoSnapshot = new Map<string, SnapshotEntry>();
      this.analysisMemo.set(uri, {
        text,
        scopesKey,
        snapshot: memoSnapshot,
        published,
        importedPublished: [],
        state,
      });
      this.noteAnalysisSuccess();
      this.publishAnalyzed(uri, generation, text, published, [], state);
      return;
    }

    // The fault seam: this dispatch fails without running, the exact shape
    // a throwing analysis takes (nothing computed, nothing memoized).
    if (this.takeFaultDispatch(uri)) {
      this.publishAnalysisFailure(uri, generation, "injected fault");
      return;
    }

    // Every project file the resolver serves joins the fresh analysis's
    // snapshot; real disk reads report to the optional counter.
    const snapshot = new Map<string, SnapshotEntry>();
    const result = runAnalysis(
      {
        rootPath: filePath,
        rootText: text,
        ...(scopes !== null && scopes.length > 0
          ? { scopes, dependencyUnits: dependencyUnitsFor(scopes) }
          : {}),
        ...(manifestTarget(filePath)),
        lintAll: false,
      },
      {
        resolve: projectResolverFor(overlayRead, (path, serve, fromCache) => {
          if (!fromCache && this.onProjectFileRead !== undefined) this.onProjectFileRead(path);
          snapshot.set(path, snapshotEntryFor(path, serve, overlayRead));
        }),
        onServe: () => {},
        // The parsed-module supply: unchanged imports enter pre-parsed, moved
        // ones parse fresh and refill — the loader validates each entry
        // against the text it serves, so the snapshot law above is untouched.
        parsedModules: this.parsedModules,
        // The inline run cannot be interrupted: nothing reenters the server
        // thread mid-analysis, so there is nothing to check.
        checkpoint: () => {},
      },
    );
    if (result.status === "failed") {
      // The analysis infrastructure threw outside the check (the single-file
      // assembly): the failure shape — the client's panel cleared for this
      // text (never the previous text's diagnostics), the imported-file
      // publishes gone dark, the degraded streak advanced — and nothing
      // memoized, so the fresh path reruns on the next change.
      this.publishAnalysisFailure(uri, generation, "the analysis threw");
      return;
    }
    const importedPublished = result.importedGroups.map(groupPublish);
    if (!result.projectCheckThrew) {
      this.analysisMemo.set(uri, {
        text,
        scopesKey,
        snapshot,
        published: result.published,
        importedPublished,
        state: { uri, version, ...result.state },
      });
      if (this.analysisMemo.size > 256) {
        // Bound the memo: drop the oldest entries when a big session blew past it.
        const oldest = this.analysisMemo.keys().next();
        if (!oldest.done) this.analysisMemo.delete(oldest.value);
      }
    }
    this.onFileRechecked?.(filePath);
    this.noteAnalysisSuccess();
    this.publishAnalyzed(uri, generation, text, result.published, importedPublished, {
      uri,
      version,
      ...result.state,
    });
  }

  // -------------------------------------------------------------------------
  // The analysis worker
  // -------------------------------------------------------------------------

  /**
   * The worker-mode dispatch: supersede the document's previous job (cancel
   * it through the shared cells if it is already running), queue the new
   * one, and let the pump drive the single worker thread. The server thread
   * here does only I/O and protocol: the universe assembly, the retry loop
   * on the worker's `need` answers, and the publish.
   */
  private enqueueAnalysis(uri: string, version: number, text: string, generation: number): void {
    const filePath = uriToFilePath(uri);
    if (filePath === null) {
      // A job needs a root path; an untitled buffer analyzes inline.
      this.runInlineAnalysis(uri, version, text, generation);
      return;
    }
    const scopes = projectScopesFor(filePath);
    const scopesKey = this.analysisScopesKey(filePath, scopes);
    const overlayRead = this.overlayReader();

    // The per-document memo rides the worker dispatch exactly as it rides
    // the inline path: the same text over the same served state answers
    // without a job — a same-text publish (didSave after didChange, a
    // no-op resync) never re-checks anything.
    const memo = this.analysisMemo.get(uri);
    if (
      memo !== undefined &&
      memo.text === text &&
      memo.scopesKey === scopesKey &&
      snapshotMatches(memo.snapshot, overlayRead)
    ) {
      const previous = this.jobs.get(uri);
      if (previous !== undefined) {
        previous.dropReason = "superseded";
        this.cancelJob(previous);
      }
      this.publishAnalyzed(uri, generation, text, memo.published, memo.importedPublished, {
        ...memo.state,
        version,
      });
      return;
    }

    const previous = this.jobs.get(uri);
    if (previous !== undefined) {
      previous.dropReason = "superseded";
      this.cancelJob(previous);
    }
    let promiseResolve: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      promiseResolve = resolve;
    });
    const job: AnalysisJobHandle = {
      uri,
      generation,
      version,
      text,
      spec: {
        rootPath: filePath,
        rootText: text,
        ...(scopes.length > 0 ? { scopes, dependencyUnits: dependencyUnitsFor(scopes) } : {}),
        ...(manifestTarget(filePath)),
        lintAll: false,
        // The fault seam rides the spec across the worker boundary: the
        // worker's runAnalysis returns the failed shape before running, and
        // the failed message takes the same road a thrown analysis does.
        ...(this.takeFaultDispatch(uri) ? { fault: "throw" as const } : {}),
      },
      universe: new Map(),
      dirs: new Map(),
      attempts: 0,
      seq: undefined,
      started: false,
      dropReason: undefined,
      promise,
      resolve: promiseResolve,
      timeoutTimer: undefined,
    };
    this.jobs.set(uri, job);
    this.jobQueue.push(job);
    this.pump();
  }

  /** Seed a job's universe: the root buffer, every open buffer (the overlay),
   * and the directory listings those files sit in. */
  private buildUniverse(job: AnalysisJobHandle): void {
    job.universe.set(job.spec.rootPath, { kind: "buffer", text: job.spec.rootText });
    for (const [path, openUri] of this.overlayPaths) {
      const live = this.liveDocuments.get(openUri);
      if (live !== undefined) job.universe.set(path, { kind: "buffer", text: live.text });
      const dir = dirname(path);
      if (!job.dirs.has(dir)) job.dirs.set(dir, cachedDirListing(dir));
    }
    const rootDir = dirname(job.spec.rootPath);
    if (!job.dirs.has(rootDir)) job.dirs.set(rootDir, cachedDirListing(rootDir));
  }

  /**
   * The universe delta a dispatch posts. The live set — every path an open
   * document's last check served (the closure the walk may read again) plus
   * the job's own seeds — is revalidated against current reality (the open
   * buffers' overlay first, then the disk by mtime) and diffed against the
   * mirror of what the worker thread already holds: an unchanged entry
   * posts nothing, a moved one posts once, and an entry no live document
   * serves anymore posts as a drop, so the thread's map is always exactly
   * the set this server revalidated. The capacity valve (see
   * `WORKER_UNIVERSE_CAPACITY`) covers the one shape the drop pass cannot.
   */
  private universeDelta(job: AnalysisJobHandle): { updates: Map<string, UniverseFile>; drops: string[] } {
    const updates = new Map<string, UniverseFile>();
    const drops: string[] = [];
    const live = new Set<string>(job.universe.keys());
    for (const memo of this.analysisMemo.values()) {
      for (const path of memo.snapshot.keys()) live.add(path);
    }
    for (const path of [...this.workerUniverse.keys()]) {
      if (!live.has(path)) {
        this.workerUniverse.delete(path);
        drops.push(path);
      }
    }
    const overlayRead = this.overlayReader();
    for (const path of live) {
      const overlay = overlayRead(path);
      const entry: UniverseFile =
        overlay !== undefined
          ? { kind: "buffer", text: overlay }
          : projectFileEntryFor(path);
      if (sameUniverseEntry(this.workerUniverse.get(path), entry)) continue;
      this.workerUniverse.set(path, entry);
      updates.set(path, entry);
    }
    while (this.workerUniverse.size > WORKER_UNIVERSE_CAPACITY) {
      const oldest = this.workerUniverse.keys().next();
      if (oldest.done) break;
      this.workerUniverse.delete(oldest.value);
      drops.push(oldest.value);
    }
    return { updates, drops };
  }

  /** Fill the paths a worker round reported missing: the overlay answers
   * open buffers, the disk cache answers files, and each filled file's
   * directory joins with its `.rho` siblings — rho imports are
   * directory-local, so the next round usually closes the walk. */
  private fillUniverse(job: AnalysisJobHandle, files: string[], dirs: string[]): void {
    const readOne = (path: string): void => {
      if (job.universe.has(path)) return;
      const overlay = this.overlayReader()(path);
      if (overlay !== undefined) {
        job.universe.set(path, { kind: "buffer", text: overlay });
        return;
      }
      const read = readProjectFile(path);
      job.universe.set(
        path,
        read !== undefined ? { kind: "disk", text: read.text, mtimeMs: read.mtimeMs } : { kind: "absent" },
      );
    };
    for (const path of files) readOne(path);
    for (const path of files) {
      const dir = dirname(path);
      if (!job.dirs.has(dir)) job.dirs.set(dir, cachedDirListing(dir));
      for (const name of cachedDirListing(dir)) readOne(resolvePath(dir, name));
    }
    for (const dir of dirs) {
      if (!job.dirs.has(dir)) job.dirs.set(dir, cachedDirListing(dir));
      for (const name of cachedDirListing(dir)) readOne(resolvePath(dir, name));
    }
  }

  /** Start the worker thread on first use (the cell layout is the worker's:
   * 0 the running sequence, 1 the sequence to cancel, 2 the sequence to
   * hold at its checkpoints, 3 the hold epoch the release wakes). */
  private ensureWorker(): { worker: Worker; cells: Int32Array } {
    if (this.workerThread === undefined) {
      const cells = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
      const worker = new Worker(new URL("./analysisWorker.js", import.meta.url), {
        workerData: { cells },
      });
      worker.unref();
      worker.on("message", (msg: WorkerOutbound) => this.onWorkerMessage(msg));
      worker.on("error", (err: Error) => this.onWorkerLost(`worker error: ${err.message}`));
      worker.on("exit", () => {
        if (this.workerThread !== undefined && this.workerThread.worker === worker) {
          this.onWorkerLost("worker exited");
        }
      });
      this.workerThread = { worker, cells, nextSeq: 1 };
    }
    return this.workerThread;
  }

  private pump(): void {
    if (this.workerRunning) return;
    const job = this.jobQueue.shift();
    if (job === undefined) return;
    if (job.dropReason !== undefined || this.jobs.get(job.uri) !== job) {
      // Superseded or cancelled before it ever ran: resolve its waiters and
      // move on — nothing it would compute may publish. A newer dispatch
      // owns the map entry; only the job's own entry may go.
      if (this.jobs.get(job.uri) === job) this.jobs.delete(job.uri);
      job.resolve();
      this.pump();
      return;
    }
    const { worker, cells } = this.ensureWorker();
    this.buildUniverse(job);
    const delta = this.universeDelta(job);
    const seq = this.workerThread!.nextSeq++;
    job.seq = seq;
    job.started = true;
    job.attempts += 1;
    this.workerJobs.set(seq, job);
    this.workerRunning = true;
    Atomics.store(cells, CELL_CANCEL, 0);
    // The checkpoint-hold seam: the uri a host (or a test) asked to park
    // holds at its checkpoints until releaseAnalysisHold wakes it.
    if (this.holdRequestedFor === job.uri) {
      Atomics.store(cells, CELL_HOLD, seq);
      this.holdRequestedFor = undefined;
    }
    worker.postMessage({ type: "run", seq, spec: job.spec, updates: delta.updates, drops: delta.drops, dirs: job.dirs });
    this.armJobTimeout(job);
  }

  /**
   * The analysis budget: a run on the worker must answer within the
   * session's `analysisTimeoutMs`. The checkpoints bound an abandoned
   * run's tail, but a run hung INSIDE a phase never reaches one — the only
   * honest answer is to terminate the thread. Armed per post (a `need`
   * round re-arms), cleared on every exit path; never holds the process.
   */
  private armJobTimeout(job: AnalysisJobHandle): void {
    this.clearJobTimeout(job);
    const budget = this.config.analysis.analysisTimeoutMs;
    if (!(budget > 0)) return;
    job.timeoutTimer = setTimeout(() => this.onAnalysisTimeout(job), budget);
    job.timeoutTimer.unref?.();
  }

  private clearJobTimeout(job: AnalysisJobHandle): void {
    if (job.timeoutTimer !== undefined) {
      clearTimeout(job.timeoutTimer);
      job.timeoutTimer = undefined;
    }
  }

  /**
   * The budget fired while the job is still the document's live claim: the
   * run is presumed wedged. The job takes the failure shape (cleared panel,
   * no stale diagnostics, the degraded streak advanced), the worker thread
   * is terminated (stealing its state first, so the exit event does not
   * double-report), and every other affected job degrades to the inline
   * analysis exactly as a lost worker's do — except the timed-out
   * document's, which must NOT run inline: a genuinely hung compiler would
   * hang the server thread with it. The document recovers on its next
   * dispatch.
   */
  private onAnalysisTimeout(job: AnalysisJobHandle): void {
    job.timeoutTimer = undefined;
    if (job.dropReason !== undefined || this.jobs.get(job.uri) !== job) return;
    const seq = job.seq;
    this.jobs.delete(job.uri);
    if (seq !== undefined) this.workerJobs.delete(seq);
    job.resolve();
    const worker = this.workerThread;
    if (worker === undefined) return;
    // Steal the worker state synchronously: the exit event's guard sees a
    // different (undefined) thread and stays quiet.
    this.workerThread = undefined;
    this.workerJobs.clear();
    this.workerUniverse.clear();
    this.workerRunning = false;
    void worker.worker.terminate();
    this.sendNotification("window/logMessage", {
      type: MessageType.Warning,
      message: `rho-lsp analysis for ${job.uri} exceeded its budget (${this.config.analysis.analysisTimeoutMs}ms); the worker thread was terminated and will restart on demand`,
    } satisfies LogMessageParams);
    this.publishAnalysisFailure(job.uri, job.generation, `timed out after ${this.config.analysis.analysisTimeoutMs}ms`);
    // The remaining jobs (queued or riding the terminated thread) re-run
    // inline, minus the timed-out document — the onWorkerLost law.
    const affected = [...this.jobQueue, ...this.jobs.values()];
    this.jobQueue.length = 0;
    const seen = new Set<string>();
    for (const affectedJob of affected) {
      if (seen.has(affectedJob.uri)) continue;
      seen.add(affectedJob.uri);
      this.clearJobTimeout(affectedJob);
      this.jobs.delete(affectedJob.uri);
      affectedJob.resolve();
      const text = this.liveDocuments.get(affectedJob.uri)?.text ?? affectedJob.text;
      this.runInlineAnalysis(affectedJob.uri, affectedJob.version, text, affectedJob.generation);
    }
  }

  private onWorkerMessage(msg: WorkerOutbound): void {
    switch (msg.type) {
      case "need": {
        const needJob = this.workerJobs.get(msg.seq);
        if (needJob === undefined) {
          this.workerRunning = false;
          this.pump();
          return;
        }
        if (needJob.dropReason !== undefined || this.jobs.get(needJob.uri) !== needJob) {
          // Superseded while running: drop without the retry — the newer
          // dispatch owns the document now.
          this.workerJobs.delete(msg.seq);
          this.workerRunning = false;
          if (this.jobs.get(needJob.uri) === needJob) this.jobs.delete(needJob.uri);
          needJob.resolve();
          this.pump();
          return;
        }
        if (needJob.attempts >= 32) {
          // A walk that will not close (nothing finite should need this many
          // rounds): finish on the server thread instead of looping.
          this.dropWorkerJob(needJob, msg.seq);
          this.workerRunning = false;
          needJob.resolve();
          this.jobs.delete(needJob.uri);
          this.runInlineAnalysis(needJob.uri, needJob.version, needJob.text, needJob.generation);
          this.pump();
          return;
        }
        this.fillUniverse(needJob, msg.files, msg.dirs);
        const { worker, cells } = this.ensureWorker();
        const delta = this.universeDelta(needJob);
        const seq = this.workerThread!.nextSeq++;
        needJob.seq = seq;
        needJob.attempts += 1;
        // The map holds the runs a worker message can still answer. The need
        // being handled is that message: the run moves to the new seq, so the
        // old seq's entry can never hear from the worker again — leaving it
        // would keep the job handle (its dispatch text, its universe seeds,
        // its promise) alive for the rest of the session, one entry per need
        // round. Every other exit path deletes its seq; this one does too.
        this.workerJobs.delete(msg.seq);
        this.workerJobs.set(seq, needJob);
        Atomics.store(cells, CELL_CANCEL, 0);
        worker.postMessage({
          type: "run",
          seq,
          spec: needJob.spec,
          updates: delta.updates,
          drops: delta.drops,
          dirs: needJob.dirs,
        });
        this.armJobTimeout(needJob);
        return;
      }
      case "ok": {
        const okJob = this.workerJobs.get(msg.seq);
        this.dropWorkerJob(okJob ?? undefined, "seq" in msg ? msg.seq : undefined);
        this.workerRunning = false;
        if (okJob === undefined) return;
        this.clearJobTimeout(okJob);
        okJob.resolve();
        if (okJob.dropReason !== undefined || this.jobs.get(okJob.uri) !== okJob) {
          // A cancel that landed past the last checkpoint, or a supersede:
          // nothing this run saw may publish or memoize. A newer dispatch
          // owns the map entry; only the job's own may go.
          if (this.jobs.get(okJob.uri) === okJob) this.jobs.delete(okJob.uri);
          this.pump();
          return;
        }
        const state = reviveAnalysisState(msg.state as AnalysisDoc);
        this.internServedSources(okJob.uri, state);
        this.internProjectEntries(state);
        const importedPublished = (msg.importedGroups as ImportedGroup[]).map(groupPublish);
        if (msg.projectCheckThrew !== true) {
          // The memo records where every served file's text came from, per
          // entry: disk files by the mtime the worker read at, buffers by
          // the exact text the check saw, failed candidates as absences.
          const snapshot = new Map<string, SnapshotEntry>();
          const overlayRead = this.overlayReader();
          for (const served of msg.served) {
            snapshot.set(served.path, snapshotEntryFor(served.path, served.serve, overlayRead));
          }
          this.analysisMemo.set(okJob.uri, {
            text: okJob.text,
            scopesKey: this.scopesKeyFor(okJob.spec.rootPath),
            snapshot,
            published: msg.published as Diagnostic[],
            importedPublished,
            state: { uri: okJob.uri, version: okJob.version, ...state },
          });
          if (this.analysisMemo.size > 256) {
            const oldest = this.analysisMemo.keys().next();
            if (!oldest.done) this.analysisMemo.delete(oldest.value);
          }
        }
        if (this.jobs.get(okJob.uri) === okJob) this.jobs.delete(okJob.uri);
        this.onFileRechecked?.(okJob.spec.rootPath);
        this.noteAnalysisSuccess();
        this.publishAnalyzed(okJob.uri, okJob.generation, okJob.text, msg.published as Diagnostic[], importedPublished, {
          uri: okJob.uri,
          version: okJob.version,
          ...state,
        });
        this.pump();
        return;
      }
      case "cancelled": {
        const cancelledJob = this.workerJobs.get(msg.seq);
        this.dropWorkerJob(cancelledJob, msg.seq);
        this.workerRunning = false;
        if (cancelledJob !== undefined) {
          this.clearJobTimeout(cancelledJob);
          cancelledJob.resolve();
          if (this.jobs.get(cancelledJob.uri) === cancelledJob) this.jobs.delete(cancelledJob.uri);
        }
        this.pump();
        return;
      }
      case "failed": {
        // The analysis threw (or the fault seam fired): the failure shape —
        // the document's panel cleared for its current text (never the
        // previous text's diagnostics), its imported-file publishes gone
        // dark, the degraded streak advanced — and nothing memoized, so
        // the next dispatch runs the fresh path. The requests waiting on
        // this job answer from the last good state.
        const failedJob = this.workerJobs.get("seq" in msg ? msg.seq : -1);
        this.dropWorkerJob(failedJob, "seq" in msg ? msg.seq : undefined);
        this.workerRunning = false;
        if (failedJob !== undefined) {
          this.clearJobTimeout(failedJob);
          failedJob.resolve();
          if (this.jobs.get(failedJob.uri) === failedJob) this.jobs.delete(failedJob.uri);
          this.publishAnalysisFailure(failedJob.uri, failedJob.generation, "the analysis threw");
        }
        this.pump();
        return;
      }
    }
  }

  /** The worker thread is gone (error or exit): degrade to inline analysis
   * for every job it held, so the documents still publish. */
  private onWorkerLost(reason: string): void {
    if (this.workerThread === undefined) return;
    this.sendNotification("window/logMessage", {
      type: MessageType.Warning,
      message: `rho-lsp analysis worker lost (${reason}); analyzing on the server thread until it restarts`,
    } satisfies LogMessageParams);
    this.workerThread = undefined;
    this.workerJobs.clear();
    this.workerUniverse.clear();
    this.workerRunning = false;
    const affected = [...this.jobQueue, ...this.jobs.values()];
    this.jobQueue.length = 0;
    const seen = new Set<string>();
    for (const job of affected) {
      if (seen.has(job.uri)) continue;
      seen.add(job.uri);
      this.clearJobTimeout(job);
      this.jobs.delete(job.uri);
      job.resolve();
      const text = this.liveDocuments.get(job.uri)?.text ?? job.text;
      this.runInlineAnalysis(job.uri, job.version, text, job.generation);
    }
  }

  /** Forget a worker-side job registration (idempotent for undefined). */
  private dropWorkerJob(job: AnalysisJobHandle | undefined, seq: number | undefined): void {
    if (seq !== undefined) this.workerJobs.delete(seq);
    void job;
  }

  /** The scopes key a job's root resolved with (the memo's manifest guard). */
  private scopesKeyFor(rootPath: string): string {
    return this.analysisScopesKey(rootPath, projectScopesFor(rootPath));
  }

  /**
   * The manifest state a memo guard keys on: the dependency scopes the walk
   * answers now, plus the `[host] target` the manifest selects — the two
   * manifest facts an analysis consumes (the routes the imports resolve
   * through, the cfg arms the target selects). A manifest edit that moves
   * either falls through the memo to the fresh path; one that changes
   * neither (a comment, an unrelated project's table) hits it.
   */
  private analysisScopesKey(filePath: string | null, scopes: ProjectScope[] | null): string {
    const target = filePath !== null ? manifestTarget(filePath) : {};
    return `${scopes === null ? "" : JSON.stringify(scopes)}|${JSON.stringify(target)}`;
  }

  /**
   * Route a revived state's served texts through the session intern table
   * (see `servedSources`): the document's own text reuses the live layer's
   * string, each project module's source reuses the table's entry for its
   * path. Value equality decides — a moved file's fresh clone misses and
   * re-interns. The memo and the document store share this same state
   * object, so one pass interns for both.
   */
  private internServedSources(uri: string, state: AnalysisDoc): void {
    const live = this.liveDocuments.get(uri);
    if (live !== undefined && live.text === state.text) {
      state.text = live.text;
    }
    if (state.project === undefined) return;
    for (const module of state.project.modules) {
      const interned = this.servedSources.get(module.path);
      if (interned !== undefined && interned === module.source) {
        module.source = interned;
        continue;
      }
      this.servedSources.set(module.path, module.source);
    }
    while (this.servedSources.size > WORKER_UNIVERSE_CAPACITY) {
      const oldest = this.servedSources.keys().next();
      if (oldest.done) break;
      this.servedSources.delete(oldest.value);
    }
  }

  /**
   * The tier-2 intern pass, riding the same revival point as
   * `internServedSources`: every name-keyed project-surface entry a revived
   * state carries for an IMPORTED symbol re-points at the session's shared
   * object when the value's display identity matches, so K open documents
   * of one project hold the closure's signatures and constants once instead
   * of K times. The value-identity law is `internServedSources`' verbatim at
   * one level up: a table hit shares only on an equal display key (spans
   * included — see `fnSignatureValueKey`), a moved file's fresh values miss
   * and re-intern, and nothing is ever copied — the maps' entries re-point,
   * the objects stay untouched (every consumer renders them; none writes).
   * The root file's own entries stay out: one document's own declarations
   * have no second reader to share with, and their spans are base-zero
   * anchors the span laws already rely on. Bounded by
   * `PROJECT_ENTRY_INTERN_CAPACITY` per table, insertion order evicting.
   */
  private internProjectEntries(state: AnalysisDoc): void {
    const project = state.project;
    if (project === undefined) return;
    // The declaring file of every imported merged name: the module's own
    // header items, whose post-rewrite names are the merged names. The
    // first-dot prefix alone cannot decide this — a directory module's
    // files share the internal name — so the declaring walk reads the
    // headers once per arrival (the kept headers, post-prune: cheap).
    const declaringPath = new Map<string, string>();
    for (let i = 1; i < project.modules.length; i++) {
      const module = project.modules[i]!;
      for (const item of module.ast.items) {
        if (item.kind === "FnDecl" || item.kind === "ExternDecl" || item.kind === "ConstDecl") {
          declaringPath.set(item.name, module.path);
        } else if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
          for (const method of item.methods) declaringPath.set(method.name, module.path);
        }
      }
    }
    const bound = (table: Map<unknown, unknown>): void => {
      while (table.size > PROJECT_ENTRY_INTERN_CAPACITY) {
        const oldest = table.keys().next();
        if (oldest.done) break;
        table.delete(oldest.value);
      }
    };
    for (const [mergedName, sig] of project.functions) {
      const path = declaringPath.get(mergedName);
      if (path === undefined) continue;
      const internKey = `${path}|${mergedName}`;
      const key = fnSignatureValueKey(sig);
      const prior = this.internedFnSignatures.get(internKey);
      if (prior !== undefined && prior.key === key) {
        project.functions.set(mergedName, prior.sig);
      } else {
        this.internedFnSignatures.set(internKey, { key, sig });
        bound(this.internedFnSignatures);
      }
    }
    for (const [setName, set] of project.overloads) {
      const path = declaringPath.get(setName);
      if (path === undefined) continue;
      const internKey = `${path}|overloads|${setName}`;
      const key = set.map(fnSignatureValueKey).join("");
      const prior = this.internedOverloadSets.get(internKey);
      if (prior !== undefined && prior.key === key) {
        project.overloads.set(setName, prior.set);
      } else {
        this.internedOverloadSets.set(internKey, { key, set });
        bound(this.internedOverloadSets);
      }
    }
    for (const [mergedName, def] of project.consts) {
      const path = declaringPath.get(mergedName);
      if (path === undefined) continue;
      const internKey = `${path}|${mergedName}`;
      const key = constDefValueKey(def);
      const prior = this.internedConsts.get(internKey);
      if (prior !== undefined && prior.key === key) {
        project.consts.set(mergedName, prior.def);
      } else {
        this.internedConsts.set(internKey, { key, def });
        bound(this.internedConsts);
      }
    }
  }

  /** Cancel a job through the shared cells: a running run dies at its next
   * checkpoint; a queued one is skipped when it reaches the pump. */
  private cancelJob(job: AnalysisJobHandle): void {
    if (!job.started || job.seq === undefined) return;
    const wt = this.workerThread;
    if (wt !== undefined) Atomics.store(wt.cells, CELL_CANCEL, job.seq);
  }

  /**
   * The deterministic checkpoint seam: the NEXT analysis dispatched for
   * `uri` parks at its checkpoints (and every checkpoint after) until
   * `releaseAnalysisHold` wakes it. Hosts and tests use it to observe a run
   * mid-flight — to cancel a request whose analysis provably has not
   * finished — without polling or sleeps.
   */
  holdAnalysisFor(uri: string): void {
    this.holdRequestedFor = uri;
  }

  /** Wake a held analysis (all of them): clears the hold cell and bumps the
   * epoch the parked checkpoints wait on. */
  releaseAnalysisHold(): void {
    const wt = this.workerThread;
    if (wt === undefined) return;
    Atomics.store(wt.cells, CELL_HOLD, 0);
    Atomics.add(wt.cells, CELL_HOLD_EPOCH, 1);
    Atomics.notify(wt.cells, CELL_HOLD_EPOCH);
  }

  /** Resolves when the document has no analysis in flight (worker mode): the
   * await every deferred request implicitly performs. */
  async whenSettled(uri: string): Promise<void> {
    for (;;) {
      const job = this.jobs.get(uri);
      if (job === undefined) return;
      await job.promise;
    }
  }

  /** Stop the worker thread (shutdown): queued and running jobs die with it. */
  disposeWorker(): void {
    if (this.workerThread === undefined) return;
    const { worker } = this.workerThread;
    this.workerThread = undefined;
    this.workerJobs.clear();
    this.workerUniverse.clear();
    this.workerRunning = false;
    this.jobQueue.length = 0;
    for (const job of this.jobs.values()) {
      this.clearJobTimeout(job);
      job.resolve();
    }
    this.jobs.clear();
    void worker.terminate();
  }

  // -------------------------------------------------------------------------
  // Configuration (rho.inlay.* / rho.lint.* / rho.format.*)
  // -------------------------------------------------------------------------

  /**
   * The `rho` section out of one of the three carrier shapes the client may
   * use: `initializationOptions` (the section itself), `workspace/
   * didChangeConfiguration`'s `settings` (either the whole settings tree
   * with the section under `rho`, or the section directly), or the
   * `workspace/configuration` pull's answer (one element per requested
   * item, the section itself). Anything else reads as "no section".
   */
  private rhoSectionOf(value: unknown): RhoConfigPartial | undefined {
    if (value === undefined || value === null || typeof value !== "object") return undefined;
    const record = value as Record<string, unknown>;
    if (
      record.inlay !== undefined ||
      record.lint !== undefined ||
      record.format !== undefined ||
      record.analysis !== undefined
    ) {
      return record as RhoConfigPartial;
    }
    if (record.rho !== undefined && record.rho !== null && typeof record.rho === "object") {
      return record.rho as RhoConfigPartial;
    }
    return undefined;
  }

  /**
   * The one door a configuration change walks through, whichever channel
   * carried it. The merged config applies to the next request of each kind
   * (inlay hints and formatting are pull-shaped, so the next request
   * answers under the new knobs); the lint filter is publish-shaped, so a
   * change to it re-publishes every open document's diagnostics — the
   * panel's view follows the setting without the user touching a buffer.
   */
  private applyConfiguration(section: unknown): void {
    const next = mergeRhoConfig(this.config, this.rhoSectionOf(section));
    const lintChanged =
      next.lint.disabled.length !== this.config.lint.disabled.length ||
      next.lint.disabled.some((code, i) => code !== this.config.lint.disabled[i]);
    this.config = next;
    if (lintChanged) this.republishOpenDocuments();
  }

  /**
   * Re-run the publish for every open document under the current config.
   * The per-document memo serves the analysis when the text still holds —
   * the lint filter is applied at publish time from the live config — and
   * a document whose memo does not hold re-analyzes, the same fresh path a
   * text change takes. The generation guard keeps a superseded re-publish
   * from overrunning an in-flight analysis.
   */
  private republishOpenDocuments(): void {
    for (const [uri, live] of this.liveDocuments) {
      this.analyzeAndPublish(uri, live.version, live.text);
    }
  }

  /**
   * The configuration pull: one `workspace/configuration` request naming the
   * `rho` section, answered on the same transport. Fire-and-forget with a
   * bounded pending set — the pull is a convenience over the push channels,
   * and a client that never answers simply leaves the request pending (the
   * next pull's id replaces nothing; the set cannot grow without bound
   * because there is exactly one pull per session).
   */
  private pullClientConfiguration(): void {
    if (this.sendRequestToClient === undefined) return;
    const id = `rho-cfg-${this.nextServerRequestId++}`;
    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method: "workspace/configuration",
      params: { items: [{ section: "rho" }] },
    };
    this.pendingServerRequests.set(id, (result) => {
      const section = Array.isArray(result) ? result[0] : undefined;
      if (section !== undefined && section !== null) this.applyConfiguration(section);
    });
    this.sendRequestToClient(request);
  }

  private onDidChangeConfiguration(params: unknown): void {
    const settings = (params as { settings?: unknown } | undefined)?.settings;
    // The LSP shape is the whole settings tree with the section under the
    // server's own key (`settings.rho`); a client that pushes only the
    // changed section spells the section itself — `rhoSectionOf` accepts
    // both.
    this.applyConfiguration(settings);
  }

  /** Store the newest analysis and publish its diagnostics, if still newest. */
  private publishAnalyzed(
    uri: string,
    generation: number,
    text: string,
    published: Diagnostic[],
    importedPublished: ImportedPublished[],
    state: DocumentState,
  ): void {
    this.documents.set(uri, state);
    // A superseded claim never publishes: the document state above is always
    // the newest analysis, and the diagnostics below would only drag an
    // older snapshot's view of it to the client.
    if (this.analysisGenerations.get(uri) !== generation) return;
    const disabled = new Set(this.config.lint.disabled);
    const visible = disabled.size === 0 ? published : published.filter((d) => d.code === undefined || !disabled.has(d.code));
    const params: PublishDiagnosticsParams = {
      uri,
      diagnostics: visible.map((d) => diagnosticToLsp(text, d, uri)),
    };
    this.sendNotification("textDocument/publishDiagnostics", params);
    // The imported files' own diagnostics, under their own URIs. A file that
    // is itself open is skipped — its own didOpen/didChange analysis owns its
    // publish (the project check reads disk, which trails an unsaved edit) —
    // and only the URIs actually published here are remembered, so a later
    // clear can never wipe an open file's own diagnostics.
    const previous = this.importedPublishers.get(uri) ?? [];
    const current = new Set<string>();
    for (const entry of importedPublished) {
      if (this.documents.has(entry.uri)) continue;
      current.add(entry.uri);
      this.sendNotification("textDocument/publishDiagnostics", {
        uri: entry.uri,
        diagnostics: disabled.size === 0
          ? entry.diagnostics
          : entry.diagnostics.filter(
              (d) => d.code === undefined || typeof d.code !== "string" || !disabled.has(d.code),
            ),
      } satisfies PublishDiagnosticsParams);
    }
    // A URI this root published before but no longer groups (the import was
    // removed, the file was fixed) clears — unless the file is open now, in
    // which case its own analysis already owns the panel entry.
    for (const stale of previous) {
      if (current.has(stale) || this.documents.has(stale)) continue;
      this.sendNotification("textDocument/publishDiagnostics", {
        uri: stale,
        diagnostics: [],
      } satisfies PublishDiagnosticsParams);
    }
    if (current.size > 0) this.importedPublishers.set(uri, [...current]);
    else this.importedPublishers.delete(uri);
  }

  private onDidOpen(params: DidOpenTextDocumentParams | undefined): void {
    if (params?.textDocument === undefined) return;
    const { uri, version, text } = params.textDocument;
    this.trackLiveDocument(uri, text, version);
    this.analyzeAndPublish(uri, version, text);
    this.reanalyzeDependentsOf(uri);
  }

  private onDidChange(params: DidChangeTextDocumentParams | undefined): void {
    if (params?.textDocument === undefined) return;
    const { uri, version } = params.textDocument;
    const existing = this.documents.get(uri);
    const live = this.liveDocuments.get(uri);
    if (existing === undefined && live === undefined) {
      // A didChange for a never-opened document has no base text: applying
      // its ranged changes against "" would invent a document the client
      // never opened. Notifications cannot error, so the change is dropped
      // per the server's notification posture — didOpen is the only door
      // into the document store.
      return;
    }
    // A failed analysis never replaced the analyzed state, so the base the
    // edits apply against is the live layer — the exact text of the last
    // didOpen/didChange, which is what the client edited against. The
    // analyzed state is only the fallback for a document the live layer
    // somehow lost.
    const baseText = live?.text ?? existing!.text;
    const baseVersion = live?.version ?? existing!.version;
    // A version below the stored one is an out-of-order or replayed
    // notification: its edits are stale, the stored state is already newer.
    // An equal-or-newer version is the document moving forward and is
    // analyzed. A client that omits the version (the interface types it as
    // required, but the wire is not to be trusted) keeps the safe default:
    // every change is analyzed.
    if (typeof version === "number" && typeof baseVersion === "number" && version < baseVersion) {
      return;
    }
    const updatedText = applyContentChanges(
      baseText,
      params.contentChanges ?? [],
    );
    this.trackLiveDocument(uri, updatedText, version);
    this.analyzeAndPublish(uri, version, updatedText);
    this.reanalyzeDependentsOf(uri);
  }

  /**
   * Record the buffer's current text in the live layer the overlay reads:
   * ahead of the analysis (which may be a queued worker job), so a
   * dependent's check always resolves this file to what the editor holds
   * NOW — the open-documents overlay is synchronous text, not a promise.
   */
  private trackLiveDocument(uri: string, text: string, version: number): void {
    const filePath = uriToFilePath(uri);
    if (filePath === null) return;
    const resolved = resolvePath(filePath);
    this.liveDocuments.set(uri, { text, version });
    this.overlayPaths.set(resolved, uri);
  }

  /**
   * The dependents' follow-up: every OTHER open document whose last check
   * served this document's file re-analyzes now, so an unsaved edit in an
   * imported file shows its diagnostic in the importer without waiting for
   * a save. The per-document memo's snapshot names exactly the files a
   * check read (disk, buffer, or absent), and the change has already
   * broken those entries — the re-analysis runs the fresh path, re-checking
   * the importer and not the project. A document whose served view still
   * holds (its memo survives the change) re-publishes from the memo, no
   * re-check behind it.
   */
  private reanalyzeDependentsOf(uri: string): void {
    const filePath = uriToFilePath(uri);
    if (filePath === null) return;
    const resolved = resolvePath(filePath);
    for (const [dependentUri, memo] of [...this.analysisMemo]) {
      if (dependentUri === uri) continue;
      if (!memo.snapshot.has(resolved)) continue;
      const live = this.liveDocuments.get(dependentUri);
      if (live === undefined) continue;
      const state = this.documents.get(dependentUri);
      this.analyzeAndPublish(dependentUri, state?.version ?? 0, live.text);
    }
  }

  private forgetLiveDocument(uri: string): void {
    this.liveDocuments.delete(uri);
    for (const [path, openUri] of this.overlayPaths) {
      if (openUri === uri) this.overlayPaths.delete(path);
    }
  }

  private onDidSave(params: DidSaveTextDocumentParams | undefined): void {
    if (params?.textDocument === undefined) return;
    if (params.text !== undefined) {
      const existing = this.documents.get(params.textDocument.uri);
      this.analyzeAndPublish(
        params.textDocument.uri,
        existing?.version ?? 0,
        params.text,
      );
    }
  }

  private onDidClose(params: DidCloseTextDocumentParams | undefined): void {
    if (params?.textDocument === undefined) return;
    const { uri } = params.textDocument;
    this.forgetLiveDocument(uri);
    this.documents.delete(uri);
    // The analysis memo lives exactly as long as the document is open: a
    // reopened document re-analyzes once, and no closed file's AST lingers.
    this.analysisMemo.delete(uri);
    // The generation counter goes with it: its only readers are the
    // in-flight publish guards, and against a missing entry every guard
    // suppresses — a closed document's straggler dispatch cannot publish.
    // Without this the map holds one entry per uri ever dispatched, for the
    // session's whole life.
    this.analysisGenerations.delete(uri);
    // The imported files this document published diagnostics for go dark
    // with it: their findings came from this document's project walk, and
    // no open analysis holds them anymore (the same law the failure
    // publish and the too-large skip serve).
    this.clearImportedPublishers(uri);
    const clearParams: PublishDiagnosticsParams = { uri, diagnostics: [] };
    this.sendNotification("textDocument/publishDiagnostics", clearParams);
  }

  // -------------------------------------------------------------------------
  // Hover
  // -------------------------------------------------------------------------

  private onHover(params: TextDocumentPositionParams | undefined): Hover | null {
    if (params?.textDocument === undefined || params.position === undefined) {
      return null;
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    return hoverAt(doc, params.position);
  }

  // -------------------------------------------------------------------------
  // Signature Help
  // -------------------------------------------------------------------------

  /**
   * Every overload of the call whose argument list the caret sits in, with
   * the active parameter and — where the argument count decides it — the
   * active overload. Null off a call (no open paren under any nesting, an
   * unresolvable callee), like hover at a non-symbol.
   */
  private onSignatureHelp(
    params: TextDocumentPositionParams | undefined,
  ): SignatureHelp | null {
    if (params?.textDocument === undefined || params.position === undefined) {
      return null;
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    return signatureHelpAtWithMethods(doc, params.position);
  }

  // -------------------------------------------------------------------------
  // Document Links
  // -------------------------------------------------------------------------

  /**
   * One link per import declaration, over the path string, targeting the
   * imported file when it resolves: beside the document first, then routed
   * through the project's dependency roots the way the build resolves the
   * path. An unresolved import keeps its diagnostic and gets no link.
   */
  private onDocumentLink(params: DocumentLinkParams | undefined): DocumentLink[] {
    if (params?.textDocument === undefined) return [];
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return [];
    const filePath = uriToFilePath(params.textDocument.uri);
    if (filePath === null) return [];
    const links: DocumentLink[] = [];
    // The imports read off the token stream: a resolved analysis's merged
    // module folds the declarations out of its items.
    for (const decl of importDeclsOf(doc)) {
      const literal = doc.tokens.find(
        (token) =>
          token.kind === "StringLit" &&
          token.span.start >= decl.span.start &&
          token.span.end <= decl.span.end,
      );
      if (literal === undefined) continue;
      const target = this.importTargetUri(filePath, decl.path);
      if (target === undefined) continue;
      links.push({
        range: spanToRange(doc.text, literal.span),
        target,
        tooltip: decl.path,
      });
    }
    return links;
  }

  /** The `file:` URI an import path resolves to, or undefined when it does not.
   * The path spells a module (`vec`, `geom/vec`), so both module shapes — the
   * file `x.rho` and the entry `x/mod.rho` — answer. */
  private importTargetUri(filePath: string, importPath: string): string | undefined {
    for (const shape of [`${importPath}.rho`, `${importPath}/mod.rho`]) {
      const local = resolvePath(dirname(filePath), shape);
      if (existsSync(local)) return filePathToUri(local);
    }
    const scopes = projectScopesFor(filePath);
    if (scopes !== null) {
      for (const dep of scopes[0]?.dependencies ?? []) {
        const prefix = `${dep.name}/`;
        if (!importPath.startsWith(prefix)) continue;
        const rest = importPath.slice(prefix.length);
        for (const shape of [`${rest}.rho`, `${rest}/mod.rho`]) {
          const routed = resolvePath(dep.root, shape);
          if (existsSync(routed)) return filePathToUri(routed);
        }
      }
    }
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Folding Ranges
  // -------------------------------------------------------------------------

  /** The document's collapsible declaration bodies, by line spans. */
  private onFoldingRange(params: FoldingRangeParams | undefined): FoldingRange[] {
    if (params?.textDocument === undefined) return [];
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return [];
    return foldingRangesOf(doc);
  }

  // -------------------------------------------------------------------------
  // Go to Definition
  // -------------------------------------------------------------------------

  private onDefinition(
    params: TextDocumentPositionParams | undefined,
  ): LspLocation | null {
    if (params?.textDocument === undefined || params.position === undefined) {
      return null;
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;

    const offset = positionToOffset(doc.text, params.position);
    const token = findTokenAtOffset(doc.tokens, doc.text, offset);
    if (token === undefined || token.kind === "Eof") return null;

    // An identifier use inside an interpolation `${...}` part has no token of
    // its own (the whole literal lexes as one StringLit); the part's AST names
    // it, and definition resolves it exactly like the same use outside a
    // string — the context and scope walks descend into the parts.
    const interp =
      token.kind === "Ident" ? undefined : interpIdentSpanAt(doc.module, doc.text, offset);
    const word = interp !== undefined ? doc.text.slice(interp.start, interp.end) : token.text;

    // On an `import "vec";` declaration (the keyword, the path string,
    // or the `as` alias): the imported file itself. An import that did not
    // resolve from disk has no target — null, like its diagnostic stays on
    // the line. The imports read off the token stream: a resolved analysis's
    // merged module folds the declarations out of its items, and the
    // matching name is the one the import BINDS (the alias when spelled,
    // else the stem) — an import whose stem collides with a sibling module's
    // resolves to its own file, not the namesake's.
    for (const decl of importDeclsOf(doc)) {
      if (spanContains(decl.span, offset)) {
        const localName = decl.alias ?? importStem(decl.path);
        const module = this.importedModule(doc, localName);
        return module !== undefined ? this.locationForModuleFile(module) : null;
      }
    }

    const ctx = findAstContext(doc.module, offset);

    if (ctx !== undefined) {
      const loc = this.definitionFromContext(doc, ctx, word);
      if (loc !== null) return loc;
      if (ctx.kind === "type") {
        // A type position that did not match a user-defined struct/enum is a primitive or unknown type.
        return null;
      }
    }

    // Check lexical scope inside enclosing function for local `let` bindings, params, and pattern bindings.
    const enclosingFn = findEnclosingFn(doc.module, offset);
    if (enclosingFn !== undefined) {
      const local = visibleLocalAt(enclosingFn, offset, word, doc.analysis);
      if (local !== undefined) {
        return {
          uri: doc.uri,
          range: spanToRange(doc.text, local.nameSpan),
        };
      }
    }

    // Check top-level declarations (functions, structs, enums).
    const fnDecl = findFnDecl(doc.module, word);
    if (fnDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, fnDecl.nameSpan) };
    }

    const structDecl = findStructDecl(doc.module, word);
    if (structDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, structDecl.nameSpan) };
    }

    const enumDecl = findEnumDecl(doc.module, word);
    if (enumDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, enumDecl.nameSpan) };
    }

    // Check unqualified enum variants.
    for (const item of doc.module.items) {
      if (item.kind === "EnumDecl") {
        const variant = item.variants.find((v) => v.name === word);
        if (variant !== undefined) {
          return { uri: doc.uri, range: spanToRange(doc.text, variant.nameSpan) };
        }
      }
    }

    // A trait declaration's own name goes to itself, like any declaration.
    const traitDecl = findTraitDecl(doc.module, word);
    if (traitDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, traitDecl.nameSpan) };
    }

    // A top-level constant: the declaration and every bare use site go to it
    // (qualified uses resolve through locationForImportedItem below).
    const constDecl = findConstDecl(doc.module, word);
    if (constDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, constDecl.nameSpan) };
    }

    return null;
  }

  private definitionFromContext(
    doc: DocumentState,
    ctx: AstContext,
    word: string,
  ): LspLocation | null {
    switch (ctx.kind) {
      case "type": {
        // A qualified type (`vec.Vec3`, `dyn vec.Shape`): the module
        // segment opens the imported file, the item lands on its declaration
        // there. A qualified name never falls back to same-file lookup, so a
        // local type of the same name cannot shadow the import.
        if (ctx.name.includes(".")) {
          const parts = ctx.name.split(".");
          if (parts.length !== 2) return null;
          if (word === parts[0]) {
            return this.locationForImportedModule(doc, parts[0]!);
          }
          return this.locationForImportedItem(doc, parts[0]!, parts[1]!);
        }
        const structDecl = findStructDecl(doc.module, word);
        if (structDecl !== undefined) {
          return { uri: doc.uri, range: spanToRange(doc.text, structDecl.nameSpan) };
        }
        const enumDecl = findEnumDecl(doc.module, word);
        if (enumDecl !== undefined) {
          return { uri: doc.uri, range: spanToRange(doc.text, enumDecl.nameSpan) };
        }
        // A type-parameter bound (`fn f[T: Draw]`) and a `dyn Trait` type
        // name a trait in type position.
        const traitDecl = findTraitDecl(doc.module, word);
        if (traitDecl !== undefined) {
          return { uri: doc.uri, range: spanToRange(doc.text, traitDecl.nameSpan) };
        }
        return null;
      }
      case "assocMemberDecl": {
        // The member's own declaration: go-to-definition from a binding or
        // from the trait's requirement lands on the trait's requirement —
        // the one declaration every projection resolves to.
        return { uri: doc.uri, range: spanToRange(doc.text, ctx.memberNameSpan) };
      }
      case "assocProjection": {
        // The checker's use record names the (trait, member) this site
        // resolved to; the trait's own member declaration is the definition.
        // A member segment that resolved to nothing keeps the
        // qualified-type definition the whole-name context carried.
        const use = doc.analysis?.assocUses.find((u) => u.span.start === ctx.memberSpan.start);
        if (use === undefined) {
          return this.definitionFromContext(doc, { kind: "type", name: `${ctx.head}.${ctx.member}`, span: ctx.memberSpan }, word);
        }
        const traitDecl = findTraitDecl(doc.module, use.traitName);
        if (traitDecl === undefined) return null;
        const member =
          (traitDecl.assocTypes ?? []).find((m) => m.name === use.member) ??
          (traitDecl.assocConsts ?? []).find((m) => m.name === use.member);
        if (member === undefined) return null;
        return { uri: doc.uri, range: spanToRange(doc.text, member.nameSpan) };
      }
      case "fnDecl":
        return { uri: doc.uri, range: spanToRange(doc.text, ctx.decl.nameSpan) };
      case "structDecl":
        return { uri: doc.uri, range: spanToRange(doc.text, ctx.decl.nameSpan) };
      case "structFieldDecl":
        return { uri: doc.uri, range: spanToRange(doc.text, ctx.field.nameSpan) };
      case "enumDecl":
        return { uri: doc.uri, range: spanToRange(doc.text, ctx.decl.nameSpan) };
      case "enumVariantDecl":
        return { uri: doc.uri, range: spanToRange(doc.text, ctx.variant.nameSpan) };
      case "fieldAccess": {
        const objType = doc.analysis?.typeOf.get(ctx.object);
        if (objType !== undefined && objType.kind === "struct") {
          const structDecl = findStructDecl(doc.module, objType.def.name);
          const field = structDecl?.fields.find((f) => f.name === ctx.field);
          // A resolved analysis's merged module answers an imported struct's
          // declaration with a composite span: the field's declaration is
          // another file's, and fields keep their no-cross-file-link law.
          if (
            field !== undefined &&
            field.nameSpan.start < doc.text.length &&
            field.nameSpan.end <= doc.text.length
          ) {
            return { uri: doc.uri, range: spanToRange(doc.text, field.nameSpan) };
          }
        }
        // A method call's callee (`recv.len(...)`): the checker's own
        // call-site records name the impl method (or, under `dyn`, the trait
        // method) the site dispatches to — in this file or, through the
        // merged analysis, in the declaring module's own file.
        const methodTarget = methodTargetOfFieldAccess(doc, ctx.fieldSpan, ctx.field);
        if (methodTarget !== null) {
          return this.locationForRenameTarget(doc, methodTarget);
        }
        return null;
      }
      case "structLitName": {
        // Qualified struct literal (`vec.Vec3 { ... }`): same targets as a
        // qualified type.
        if (ctx.structName.includes(".")) {
          const parts = ctx.structName.split(".");
          if (parts.length !== 2) return null;
          if (word === parts[0]) {
            return this.locationForImportedModule(doc, parts[0]!);
          }
          return this.locationForImportedItem(doc, parts[0]!, parts[1]!);
        }
        const structDecl = findStructDecl(doc.module, ctx.structName);
        if (structDecl !== undefined) {
          return { uri: doc.uri, range: spanToRange(doc.text, structDecl.nameSpan) };
        }
        return null;
      }
      case "structLitField": {
        const structDecl = findStructDecl(doc.module, ctx.structName);
        const field = structDecl?.fields.find((f) => f.name === ctx.field);
        // An imported struct's fields stay linkless (the pin above holds for
        // a qualified literal: the declaration is another file's).
        if (
          field !== undefined &&
          field.nameSpan.start < doc.text.length &&
          field.nameSpan.end <= doc.text.length
        ) {
          return { uri: doc.uri, range: spanToRange(doc.text, field.nameSpan) };
        }
        return null;
      }
      case "path": {
        const plainSegs = plainPathSegments(ctx.expr);
        const seg0 = plainSegs[0];
        const seg1 = plainSegs[1];
        if (seg0 !== undefined && plainSegs.length >= 2 && plainSegs.length <= 3) {
          // Module-qualified (`vec.make`, `vec.Vec3`, `vec.Color.Red`):
          // the module segment opens the imported file, the item and the
          // variant land on their declarations there.
          if (this.importedModule(doc, seg0) !== undefined) {
            if (word === seg0) {
              return this.locationForImportedModule(doc, seg0);
            }
            if (plainSegs.length === 3 && word === plainSegs[2]) {
              return this.locationForImportedVariant(doc, seg0, seg1!, plainSegs[2]!);
            }
            return this.locationForImportedItem(doc, seg0, seg1!);
          }
          // A module loaded somewhere in the project but not imported by
          // this file (the "not imported here" diagnostic case): no
          // location, and no same-file fallback that could mislead.
          if (this.isProjectModuleName(doc, seg0)) {
            return null;
          }
        }
        if (seg0 !== undefined && word === seg0) {
          const enumDecl = findEnumDecl(doc.module, seg0);
          if (enumDecl !== undefined) {
            return { uri: doc.uri, range: spanToRange(doc.text, enumDecl.nameSpan) };
          }
        }
        if (seg0 !== undefined && seg1 !== undefined && word === seg1) {
          const enumDecl = findEnumDecl(doc.module, seg0);
          const variant = enumDecl?.variants.find((v) => v.name === seg1);
          if (variant !== undefined) {
            return { uri: doc.uri, range: spanToRange(doc.text, variant.nameSpan) };
          }
        }
        return null;
      }
      case "variantPat": {
        // Qualified pattern (`vec.Color.Red`): the enumName arrives
        // pre-joined as `vec.Color`.
        if (ctx.pat.enumName !== undefined && ctx.pat.enumName.includes(".")) {
          const parts = ctx.pat.enumName.split(".");
          if (parts.length !== 2) return null;
          if (word === parts[0]) {
            return this.locationForImportedModule(doc, parts[0]!);
          }
          if (word === parts[1]) {
            return this.locationForImportedItem(doc, parts[0]!, parts[1]!);
          }
          if (word === ctx.pat.variantName) {
            return this.locationForImportedVariant(doc, parts[0]!, parts[1]!, ctx.pat.variantName);
          }
          return this.locationForImportedItem(doc, parts[0]!, parts[1]!);
        }
        if (ctx.pat.enumName !== undefined && word === ctx.pat.enumName) {
          const enumDecl = findEnumDecl(doc.module, ctx.pat.enumName);
          if (enumDecl !== undefined) {
            return { uri: doc.uri, range: spanToRange(doc.text, enumDecl.nameSpan) };
          }
        }
        if (ctx.pat.enumName !== undefined && word === ctx.pat.variantName) {
          const enumDecl = findEnumDecl(doc.module, ctx.pat.enumName);
          const variant = enumDecl?.variants.find(
            (v) => v.name === ctx.pat.variantName,
          );
          if (variant !== undefined) {
            return { uri: doc.uri, range: spanToRange(doc.text, variant.nameSpan) };
          }
        }
        return null;
      }
    }
  }

  /** Whether `name` is a module loaded anywhere in the document's project. */
  private isProjectModuleName(doc: DocumentState, name: string): boolean {
    return doc.project?.modules.some((m) => m.name === name) ?? false;
  }

  /**
   * The top of a module's own file: the target for a qualified reference's
   * module segment and for an import declaration.
   */
  private locationForModuleFile(module: ProjectModuleInfo): LspLocation {
    const range: LspRange = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
    return { uri: filePathToUri(module.path), range };
  }

  /**
   * A Location for a span of one loaded module, in that module's own file.
   * Module ASTs carry composite-source spans; `locateDiagnostic` is the
   * shared mapping back into per-file coordinates (identity for the root,
   * which sits at composite offset 0).
   */
  private locationInModule(module: ProjectModuleInfo, span: Span): LspLocation {
    const pseudo: Diagnostic = {
      severity: "error",
      message: "",
      start: span.start,
      end: span.end,
    };
    const { local } = locateDiagnostic(pseudo, [module]);
    return {
      uri: filePathToUri(module.path),
      range: spanToRange(module.source, { start: local.start, end: local.end }),
    };
  }

  /** The imported module's file, for the module segment of a qualified reference. */
  private locationForImportedModule(
    doc: DocumentState,
    moduleName: string,
  ): LspLocation | null {
    const module = this.importedModule(doc, moduleName);
    return module !== undefined ? this.locationForModuleFile(module) : null;
  }

  /**
   * A Location for a rename target's declaration: a target of the analyzed
   * document carries its own coordinates, a target declared in an imported
   * module carries that file's local coordinates (the imported-target law)
   * plus the module index to find the file by.
   */
  private locationForRenameTarget(doc: DocumentState, target: RenameTarget): LspLocation | null {
    if (target.moduleIndex === undefined || target.moduleIndex === 0) {
      return { uri: doc.uri, range: spanToRange(doc.text, target.nameSpan) };
    }
    const module = doc.project?.modules[target.moduleIndex];
    if (module === undefined) return null;
    const base = module.base;
    return this.locationInModule(module, {
      start: target.nameSpan.start + base,
      end: target.nameSpan.end + base,
    });
  }

  /**
   * The declaration of an imported item (`vec.Vec3`, `vec.make`,
   * `vec.Shape`) inside the target module's own file. The project rewrite
   * mangles each module's top-level names into `module.item`, and
   * `module.ast` shares those span-shifted nodes with the merged module, so
   * one scan finds the function, struct, enum or trait a qualified reference
   * names — the generic declaration included, for a use site that
   * instantiated it.
   */
  private locationForImportedItem(
    doc: DocumentState,
    moduleName: string,
    itemName: string,
  ): LspLocation | null {
    const modules = this.importedModuleFiles(doc, moduleName);
    if (modules.length === 0) return null;
    // The merged AST keys the item under the module's internal name; the
    // written head (an alias included) resolves through the import map. A
    // directory module compiles to one entry per file — the item can sit in
    // any of them, each entry carrying its own file's spans and base.
    const internalName = modules[0]!.name;
    const qualified = `${internalName}.${itemName}`;
    for (const module of modules) {
      for (const item of module.ast.items) {
        if (
          (item.kind === "FnDecl" ||
            item.kind === "ConstDecl" ||
            item.kind === "StructDecl" ||
            item.kind === "EnumDecl" ||
            item.kind === "TraitDecl") &&
          item.name === qualified
        ) {
          return this.locationInModule(module, item.nameSpan);
        }
      }
    }
    return null;
  }

  /** The declaration of an imported enum variant (`vec.Color.Red`). */
  private locationForImportedVariant(
    doc: DocumentState,
    moduleName: string,
    itemName: string,
    variantName: string,
  ): LspLocation | null {
    const modules = this.importedModuleFiles(doc, moduleName);
    if (modules.length === 0) return null;
    const qualified = `${modules[0]!.name}.${itemName}`;
    for (const module of modules) {
      for (const item of module.ast.items) {
        if (item.kind === "EnumDecl" && item.name === qualified) {
          const variant = item.variants.find((v) => v.name === variantName);
          if (variant !== undefined) {
            return this.locationInModule(module, variant.nameSpan);
          }
        }
      }
    }
    return null;
  }

  /**
   * The import of module `name` in the open document, when resolved. `name`
   * is matched in BOTH spellings a caller can hold: the name the document
   * WRITES (the import's alias or stem — the head of a qualified reference),
   * and the loaded module's internal name (the merged AST's rewritten nodes
   * carry it). Only an import of this document makes a module nameable
   * either way.
   */
  private importedModule(doc: DocumentState, name: string): ProjectModuleInfo | undefined {
    return this.importedModuleFiles(doc, name)[0];
  }

  /**
   * Every ProjectModuleInfo entry the document's import of `name` loads,
   * the entry file first. A directory module compiles to one entry per file
   — all sharing the module's internal name, each carrying its own file's
   * items and composite base — so an item lookup must scan them all.
   * Matched in BOTH spellings a caller can hold: the name the document
   * writes (the import's alias or stem), and the loaded module's internal
   * name.
   */
  private importedModuleFiles(doc: DocumentState, name: string): ProjectModuleInfo[] {
    const project = doc.project;
    if (project === undefined) return [];
    const root = project.modules[0];
    if (root === undefined) return [];
    const bound = root.imports.find((imp) => imp.name === name);
    const internal =
      bound !== undefined
        ? bound.module
        : root.imports.some((imp) => imp.module === name)
          ? name
          : undefined;
    if (internal === undefined) return [];
    return project.modules.filter((m) => m.name === internal);
  }

  // -------------------------------------------------------------------------
  // Completion
  // -------------------------------------------------------------------------

  private onCompletion(
    params: TextDocumentPositionParams | undefined,
  ): CompletionItem[] {
    if (params?.textDocument === undefined || params.position === undefined) {
      return defaultStaticCompletions();
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) {
      return defaultStaticCompletions();
    }
    // Prose positions complete to nothing: a request inside a comment or in a
    // string's literal text would walk back over the prose characters and pop
    // the whole keyword and identifier list. A `${...}` interpolation part of
    // a string is its own code context and completes normally.
    if (completionRequestInProse(doc, params.position)) {
      return [];
    }
    const offset = positionToOffset(doc.text, params.position);
    // An import declaration's path string: the std units and the sibling
    // files the build resolves, filtered to the segment being typed. The
    // guard above lets the position through as a name context.
    const importPrefix = importPathPrefixAt(doc, offset);
    if (importPrefix !== undefined) {
      return this.importPathCompletions(uriToFilePath(params.textDocument.uri), importPrefix.prefix);
    }
    // Auto-imports: the project files' pub exports under the typed prefix,
    // offered when nothing in scope already answers to it (the analysis
    // drops shadowed candidates itself). Only real files: an untitled buffer
    // has no directory to search.
    const filePath = uriToFilePath(params.textDocument.uri);
    if (filePath !== null) {
      const { prefix } = identifierPrefixAt(doc.text, offset);
      const candidates = prefix.length >= 2 ? this.autoImportCandidates(doc, filePath, prefix) : [];
      return completionsAt(doc, params.position, candidates, this.declaredUnitSurface(filePath), this.dotRepairHook(filePath));
    }
    return completionsAt(doc, params.position);
  }

  /**
   * The declared dependency's unit a qualifier names: `json.` completes the
   * unit's pub surface before any import exists — the same declared table
   * the build resolves and the std-tier import fix offers from, read
   * through the mtime-cached parse (a file that has not changed on disk is
   * not re-parsed per keystroke). Undefined when no declared route carries
   * a unit of that name, so the general answer stands.
   */
  private declaredUnitSurface = (filePath: string) => (qualifier: string): CompletionItem[] | undefined => {
    for (const dep of projectScopesFor(filePath)[0]?.dependencies ?? []) {
      // A directory unit's namespace merges across its files (the entry
      // first, then the siblings, names deduped) — the same shape the
      // imported-module surface reads.
      for (const [files, isDir] of [
        [[join(dep.root, `${qualifier}.rho`)], false],
        [
          existsSync(join(dep.root, qualifier, "mod.rho"))
            ? readdirSync(join(dep.root, qualifier), { withFileTypes: true })
                .filter((e) => e.isFile() && e.name.endsWith(".rho") && !e.name.endsWith(".test.rho"))
                .map((e) => join(dep.root, qualifier, e.name))
                .sort((a, b) => (basename(a) === "mod.rho" ? -1 : basename(b) === "mod.rho" ? 1 : a.localeCompare(b)))
            : [],
          true,
        ],
      ] as const) {
        if (files.length === 0) continue;
        const items: CompletionItem[] = [];
        const seen = new Set<string>();
        for (const file of files) {
          const parsed = cachedFileExports(file);
          if (parsed === undefined) continue;
          for (const entry of parsed.exports) {
            if (seen.has(entry.name)) continue;
            seen.add(entry.name);
            items.push({
              label: entry.name,
              kind:
                entry.kind === "fn"
                  ? CompletionItemKind.Function
                  : entry.kind === "enum"
                    ? CompletionItemKind.Enum
                    : entry.kind === "struct"
                      ? CompletionItemKind.Struct
                      : entry.kind === "const"
                        ? CompletionItemKind.Constant
                        : CompletionItemKind.Interface,
              ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
            });
          }
        }
        if (items.length > 0) return items;
      }
    }
    return undefined;
  };

  /**
   * The completions for an import declaration's path string, filtered to the
   * segment after the last `/` the caret sits behind. Three tiers, in the
   * order the build resolves them: a bare prefix lists `std/` and the
   * document's sibling files; a `std/…` prefix lists the toolchain's units,
   * each with the unit header's first line as its detail (the same
   * mtime-cached parse the `unit.` surfaces read); the sibling tier reads
   * the document's directory. Labels carry the path text the import line
   * keeps, `insertText` only the segment that replaces the typed one — the
   * client's word range at the caret is the segment after the slash.
   */
  private importPathCompletions(
    filePath: string | null,
    prefix: string,
  ): CompletionItem[] {
    const typed = prefix.slice(prefix.lastIndexOf("/") + 1);
    const items: CompletionItem[] = [];
    const seen = new Set<string>();
    // The segment the client matches and replaces: the label's text after
    // the last slash — the whole label for one that ends in a slash (the
    // `std/` namespace entry, whose typed prefix sits before the slash).
    const segmentOf = (label: string): string =>
      label.endsWith("/") ? label : label.slice(label.lastIndexOf("/") + 1);
    const add = (label: string, detail: string | undefined, kind: number): void => {
      if (seen.has(label)) return;
      const segment = segmentOf(label);
      if (typed !== "" && !segment.toLowerCase().startsWith(typed.toLowerCase())) {
        return;
      }
      seen.add(label);
      items.push({
        label,
        kind,
        ...(detail !== undefined ? { detail } : {}),
        insertText: segment,
        filterText: segment,
      });
    };

    // The dependency tier: every route the document's project declares, the
    // `dep/` namespace entry while the prefix is bare or a partial spelling
    // of the route, the units under it once the prefix enters the
    // namespace. The rho.toml table is the completion law — the same routes
    // the build resolves.
    const scopes = filePath !== null ? projectScopesFor(filePath) : null;
    for (const dep of scopes?.[0]?.dependencies ?? []) {
      if (prefix === "" || prefix.startsWith(`${dep.name}/`)) {
        if (prefix === "") {
          add(`${dep.name}/`, `the '${dep.name}' dependency's units`, CompletionItemKind.Module);
        } else {
          const rest = prefix.slice(dep.name.length + 1);
          const restSlash = rest.lastIndexOf("/");
          const dirPrefix = restSlash === -1 ? "" : rest.slice(0, restSlash + 1);
          const dir = join(dep.root, dirPrefix);
          // The file units: one completion per `.rho` directly under the
          // directory. The directory units join them: a subdirectory holding
          // its own `mod.rho` names its own module — one completion at the
          // directory's name, its detail the entry's first export's line.
          let entries: Dirent[];
          try {
            entries = readdirSync(dir, { withFileTypes: true });
          } catch {
            entries = [];
          }
          entries.sort((a, b) => a.name.localeCompare(b.name));
          for (const item of entries) {
            if (item.isFile() && item.name.endsWith(".rho")) {
              const unit = `${dirPrefix}${item.name.slice(0, -".rho".length)}`;
              const cached = cachedFileExports(join(dir, item.name));
              const detail = cached?.exports[0]?.detail;
              add(`${dep.name}/${unit}`, detail, CompletionItemKind.Module);
            } else if (item.isDirectory() && existsSync(join(dir, item.name, "mod.rho"))) {
              const unit = `${dirPrefix}${item.name}`;
              const cached = cachedFileExports(join(dir, item.name, "mod.rho"));
              const detail = cached?.exports[0]?.detail;
              add(`${dep.name}/${unit}`, detail, CompletionItemKind.Module);
            }
          }
        }
      } else if (dep.name.startsWith(prefix)) {
        // A partial route spelling (`w` for `words/`): the namespace entry
        // completes the word.
        add(`${dep.name}/`, `the '${dep.name}' dependency's units`, CompletionItemKind.Module);
      }
    }

    // The sibling tier: the modules the .rho files beside the document name
    // (a real file only; an untitled buffer has no directory). The document
    // itself is no candidate — importing itself is a cycle the build refuses.
    if (filePath !== null) {
      const self = basename(filePath);
      for (const entry of listRhoFiles(dirname(filePath))) {
        if (entry === self) continue;
        add(entry.slice(0, -".rho".length), undefined, CompletionItemKind.Module);
      }
    }
    return items;
  }

  /**
   * The dot-completion repair hook: a re-check of a patched source with this
   * document's own import resolution — the same resolver, manifest scopes and
   * dependency units the analysis ran, so a project document's repaired
   * receiver types come off the merged program's tables too. The hook only
   * fires as the last resort (every direct receiver path failed), its
   * diagnostics are discarded (the repair reads the checker's types, it never
   * publishes), and its file reads join no snapshot — a completion request
   * must not extend a memo's validity.
   */
  private dotRepairHook(filePath: string): DotRepairHook {
    return {
      check: (patchedText: string): CheckResult | undefined => {
        try {
          const scopes = projectScopesFor(filePath);
          return check(patchedText, {
            path: filePath,
            resolve: projectResolverFor(this.overlayReader()),
            ...(scopes !== null && scopes.length > 0 ? { scopes } : {}),
            ...(scopes !== null && scopes.length > 0
              ? { dependencyUnits: dependencyUnitsFor(scopes) }
              : {}),
          });
        } catch {
          return undefined;
        }
      },
    };
  }

  /**
   * The project-file pub exports matching `prefix` that the document does not
   * already import, as completion candidates: the sibling tier first, then
   * the dependency roots in manifest order. Both tiers read through the
   * parsed-export cache (`cachedFileExports`), so typing never re-parses a
   * file that has not changed on disk. The dependency tier routes through the
   * pub-export name index (`autoImportIndexFor`), so a request pays the
   * dependency tree's walk once per tree version instead of once per
   * keystroke — the index enumerates the files, every surfaced name, kind
   * and detail still comes from the routed file's current parse.
   */
  private autoImportCandidates(
    doc: DocumentState,
    filePath: string,
    prefix: string,
  ): AutoImportCandidate[] {
    try {
      const alreadyImported = new Set(
        importDeclsOf(doc).map((decl) => decl.path),
      );
      const lowerPrefix = prefix.toLowerCase();
      const candidates: AutoImportCandidate[] = [];
      const seenPaths = new Set<string>();
      const consider = (absolutePath: string, importPath: string, parsed: ParsedFile): void => {
        if (seenPaths.has(absolutePath)) return;
        seenPaths.add(absolutePath);
        for (const entry of parsed.exports) {
          if (!entry.name.toLowerCase().startsWith(lowerPrefix)) continue;
          candidates.push({
            name: entry.name,
            importPath,
            module: importStem(importPath),
            kind: entry.kind,
            ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
          });
        }
      };

      const dir = dirname(filePath);
      const self = basename(filePath);
      for (const entry of listRhoFiles(dir)) {
        const path = importPathOf(entry);
        if (entry === self || alreadyImported.has(path)) continue;
        const absolute = join(dir, entry);
        const cached = cachedFileExports(absolute);
        if (cached === undefined) continue;
        consider(absolute, path, cached);
      }

      const scopes = projectScopesFor(filePath);
      if (scopes !== null && scopes.length > 0) {
        const selfPath = resolvePath(filePath);
        // The dependency tier, through the name index. The per-file checks
        // and the candidate shape are the walk's own — only the enumeration
        // moved from per-request to per-tree-version.
        /** Rebuilds allowed within one request; a mid-request disk race must
         * not loop, and one rebuild re-routes with every recorded mtime
         * fresh, so two is already generous. */
        let rebuilds = 0;
        for (;;) {
          const index = autoImportIndexFor(scopes[0]!.dependencies);
          let stale = false;
          const routed: number[] = [];
          for (const [nameLower, indices] of index.byName) {
            if (!nameLower.startsWith(lowerPrefix)) continue;
            for (const at of indices) routed.push(at);
          }
          routed.sort((a, b) => a - b);
          for (const at of routed) {
            const file = index.files[at]!;
            if (alreadyImported.has(file.routed)) continue;
            if (resolvePath(file.absolute) === selfPath) continue;
            // A routed path that would also resolve as a local file is the
            // build's ambiguous case; the quick fix refuses it and so does
            // the completion.
            if (existsSync(join(dir, `${file.routed}.rho`))) continue;
            const cached = cachedFileExports(file.absolute);
            if (cached === undefined) continue;
            // A routed file whose mtime moved since the index recorded it
            // has been edited since the build: its current parse answers
            // here, and a rebuild re-records its exports for the next
            // request's routing.
            const parsed = parsedFileCache.get(file.absolute);
            if (parsed !== undefined && parsed.mtimeMs !== file.mtimeMs && rebuilds < 2) {
              rebuilds += 1;
              autoImportIndexRebuild(scopes[0]!.dependencies);
              stale = true;
              break;
            }
            consider(file.absolute, file.routed, cached);
          }
          if (!stale) break;
        }
      }
      return candidates;
    } catch {
      return [];
    }
  }

  /**
   * The imports the organize-imports action can add: the module-shaped uses
   * (`head.member`) the document spells but does not bind, each matched
   * against the auto-import tiers — exactly one sibling file of that stem,
   * else exactly one dependency-routed file of that stem. An ambiguous or
   * unmatchable head suggests nothing, the same
   * exactly-one law the module-shaped quick fix applies (with the
   * completions' dependency tier added, since organize imports without the
   * qualify-use edit the quick fix carries).
   */
  private moduleImportAdditions(doc: DocumentState, filePath: string): ImportAddition[] {
    const bound = new Set(
      importDeclsOf(doc).map((decl) => decl.alias ?? importStem(decl.path)),
    );
    const heads = new Set<string>();
    for (let i = 0; i < doc.tokens.length - 1; i++) {
      const token = doc.tokens[i]!;
      const after = doc.tokens[i + 1]!;
      if (token.kind !== "Ident" || after.kind !== "Dot") continue;
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(token.text)) continue;
      if (bound.has(token.text)) continue;
      // A head that resolves to anything — a local, a declared enum, a
      // module — is not a missing import; only the unresolvable qualifier
      // shape can be repaired by an import alone.
      if (resolveRenameTargetAt(doc, spanToRange(doc.text, token.span).start) !== null) continue;
      heads.add(token.text);
    }
    if (heads.size === 0) return [];
    const additions: ImportAddition[] = [];
    const seenPaths = new Set<string>();
    try {
      const dir = dirname(filePath);
      for (const name of heads) {
        const path = this.moduleImportPathFor(name, filePath, dir);
        if (path === null || seenPaths.has(path)) continue;
        seenPaths.add(path);
        additions.push({ path });
      }
    } catch {
      return additions;
    }
    return additions;
  }

  /**
   * The import path that binds the module `name`: exactly one sibling .rho
   * file of that stem, else exactly one dependency-routed file of that stem
   * (the module path, spelled extension-less: `geom/vec`). Null on
   * ambiguity or no match — a guess is not a fix.
   */
  private moduleImportPathFor(name: string, filePath: string, dir: string): string | null {
    let siblings: string[] = [];
    for (const entry of listRhoFiles(dir)) {
      if (entry === basename(filePath)) continue;
      if (importStem(entry) === name) {
        siblings.push(importPathOf(entry));
        if (siblings.length > 1) break;
      }
    }
    if (siblings.length === 1) return siblings[0]!;
    if (siblings.length > 1) return null;

    const scopes = projectScopesFor(filePath);
    if (scopes === null || scopes.length === 0) return null;
    const selfPath = resolvePath(filePath);
    const found: string[] = [];
    let stop = false;
    for (const dep of scopes[0]!.dependencies) {
      walkRhoFiles(dep.root, (absolute) => {
        if (stop) return;
        if (resolvePath(absolute) === selfPath) return;
        const routed = importPathOf(
          `${dep.name}/${relative(dep.root, absolute).split("\\").join("/")}`,
        );
        // A routed path that would also resolve as a local file is the
        // build's ambiguous case; the completions skip it and so does the
        // addition.
        if (existsSync(join(dir, `${routed}.rho`))) return;
        if (importStem(routed) === name) {
          found.push(routed);
          if (found.length > 1) stop = true;
        }
      });
      if (stop) break;
      // A directory unit whose folder is the stem: `json` names
      // `std/json`'s own folder, the entry `mod.rho` carrying the module —
      // the shape the official units' split trees spell. The exactly-one
      // law spans the flat files and the folders together.
      if (existsSync(join(dep.root, name, "mod.rho")) && !existsSync(join(dir, `${dep.name}/${name}.rho`))) {
        found.push(`${dep.name}/${name}`);
        if (found.length > 1) stop = true;
      }
      if (stop) break;
    }
    return found.length === 1 ? found[0]! : null;
  }

  // -------------------------------------------------------------------------
  // Document Symbols
  // -------------------------------------------------------------------------

  private onDocumentSymbol(
    params: DocumentSymbolParams | undefined,
  ): DocumentSymbol[] {
    if (params?.textDocument === undefined) return [];
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return [];
    return documentSymbolsOf(doc);
  }

  // -------------------------------------------------------------------------
  // Document Highlights
  // -------------------------------------------------------------------------

  /**
   * Every occurrence of the symbol at the position, with Read/Write where the
   * analysis can tell them apart. An empty array when the position is not on
   * a symbol the highlighting covers (whitespace, a keyword, a string, a
   * field), like `references` for the positions it does not resolve.
   */
  private onDocumentHighlight(
    params: TextDocumentPositionParams | undefined,
  ): DocumentHighlight[] {
    if (params?.textDocument === undefined || params.position === undefined) {
      return [];
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return [];
    return documentHighlightsAt(doc, params.position);
  }

  // -------------------------------------------------------------------------
  // Rename, References & Formatting
  // -------------------------------------------------------------------------

  /**
   * The file that declares the rename target: the imported module's file for
   * a qualified target, else the open document itself. Null when the document
   * is not a real file.
   */
  /** The scopes the open document's analysis compiles with (null path: none). */
  private docScopesFor(doc: DocumentState): ProjectScope[] | undefined {
    const filePath = uriToFilePath(doc.uri);
    return filePath !== null ? projectScopesFor(filePath) : undefined;
  }

  private declaringFilePath(doc: DocumentState, target: RenameTarget): string | null {
    if (target.qualifiedName !== undefined && target.moduleIndex !== undefined) {
      const module = doc.project?.modules[target.moduleIndex];
      if (module !== undefined) return module.path;
    }
    return uriToFilePath(doc.uri);
  }

  /**
   * Whether `filePath` sits inside INSTALLED material — a node_modules tree
   * an npm install laid down. That tree is the dependency's own surface
   * (its shipped sources and declarations are what the import law serves):
   * a rename must never edit it, and the editor declines to offer one. A
   * vendored dependency — a path entry in rho.toml, inside the project — is
   * authored source and renames like any other file.
   */
  private inInstalledTree(filePath: string): boolean {
    const canonical = resolvePath(filePath);
    // The declaring file's own walk records its installed roots here (the
    // reader collects them wherever the subset subset runs), so the check
    // answers from this file's own manifest, not from a prior request's.
    projectScopesFor(canonical);
    return installedTreeFor(canonical) !== null;
  }

  /**
   * Whether the position is on a renamable symbol, and where its name is.
   * Null means the client should not even offer a rename box there. For a
   * symbol declared in an imported module, the range is the occurrence in
   * the open document (the only coordinates the client can show); the
   * placeholder is the declaration's own name. A symbol installed material
   * declares is not renamable at all — no rename box, like a
   * field or a module segment.
   */
  private onPrepareRename(
    params: PrepareRenameParams | undefined,
  ): PrepareRenameResult | null {
    if (params?.textDocument === undefined || params.position === undefined) {
      return null;
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const target = resolveRenameTargetAt(doc, params.position);
    if (target === null) return null;
    const declaringPath = this.declaringFilePath(doc, target);
    if (declaringPath !== null && this.inInstalledTree(declaringPath)) return null;
    // A trait method's rename box is offered only where the reverse walk can
    // ground itself (the declaring file on disk — see `onRename`'s coverage
    // law); an in-memory declaring file keeps the old no-box refusal.
    if (target.kind === "traitMethod" && declaringPath === null) return null;
    // A symbol of this document shows its declaration span (the client
    // pre-fills the same range from any occurrence); a symbol declared in an
    // imported module can only show the occurrence under the cursor, since
    // its declaration span addresses another file.
    const range =
      target.qualifiedName !== undefined && target.siteSpan !== undefined
        ? target.siteSpan
        : target.nameSpan;
    return {
      range: spanToRange(doc.text, range),
      placeholder: target.name,
    };
  }

  /**
   * The rename of the symbol at the position, across the project's files —
   * the import closure of the open document AND the importers of the
   * declaring unit: renaming a pub symbol of the open file edits its
   * declaration, the uses inside the open file, every qualified use in the
   * files it imports, and every `stem.name` use in the files that import
   * its declaring unit — from a declaration site or from any use site. A
   * trait method renames the same way through its own walk: the declaration,
   * every `dyn` dispatch site, every impl of the trait's matching method and
   * those methods' direct call sites, across the project's known file set
   * (see `traitSiteCandidates` for the coverage law) — renamable exactly
   * when the declaring file sits on disk for the walk to ground on. Returns
   * null when the position is not renamable, and the reason as a plain
   * message when the new name itself is unusable, the symbol is installed
   * material, or the trait-method walk cannot ground (the
   * request case turns those into INVALID_PARAMS).
   */
  private onRename(params: RenameParams | undefined): WorkspaceEdit | string | null {
    if (
      params?.textDocument === undefined ||
      params.position === undefined ||
      typeof params.newName !== "string"
    ) {
      return null;
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const invalid = validateRenameName(params.newName);
    if (invalid !== undefined) return invalid;
    const target = resolveRenameTargetAt(doc, params.position);
    if (target === null) return null;
    // Installed material is read-only surface: renaming one of its names
    // would rewrite an installed tree, not the project. The refusal rides
    // the same channel as an unusable new name — a client-recoverable input
    // problem, with the vendored escape hatch spelled out.
    const declaringPath = this.declaringFilePath(doc, target);
    if (declaringPath !== null && this.inInstalledTree(declaringPath)) {
      return "an installed dependency's units cannot be renamed — the toolchain's std is read-only the same way; declare the dependency as a path (vendored) to rename it";
    }
    // A trait method renames only when the reverse walk can ground itself:
    // the coverage law reaches every dispatch site in the project's known
    // file set (the declaring unit's project tree, the open documents and
    // their trees — `traitSiteCandidates`), and a dispatch site needs the
    // declaring unit in the site file's import closure, so the enumeration
    // over that set is exact. When the declaring unit is not a real file on
    // disk, no tree enumerates it and no candidate's check can load it —
    // dispatch sites outside this buffer would be exactly the ones the walk
    // cannot reach — so the honest answer stays a refusal, naming the limit.
    if (target.kind === "traitMethod" && declaringPath === null) {
      return "a trait method renames only across the files the session knows on disk — this trait's declaring file is not on disk, so dispatch sites outside this buffer cannot be enumerated";
    }
    // An import alias renames within its file, and the compiler holds the
    // new spelling to the same name laws: it must not bind a name another
    // import of this file already binds, nor collide with a top-level item.
    // Refusing here names the conflict; applying the edit would only move
    // the error from the rename dialog to the next compile.
    if (target.kind === "importAlias") {
      const clash = importDeclsOf(doc).find(
        (decl) =>
          (decl.alias ?? importStem(basename(decl.path))) === params.newName &&
          decl.alias !== undefined,
      );
      if (clash !== undefined) {
        return `'${params.newName}' is already bound by another import of this file (line ${doc.text
          .slice(0, clash.span.start)
          .split("\n").length}) — module names are per file and one file cannot bind a name twice`;
      }
      const taken =
        findFnDecl(doc.module, params.newName) !== undefined ||
        findStructDecl(doc.module, params.newName) !== undefined ||
        findEnumDecl(doc.module, params.newName) !== undefined ||
        findTraitDecl(doc.module, params.newName) !== undefined ||
        findConstDecl(doc.module, params.newName) !== undefined;
      if (taken) {
        return `'${params.newName}' collides with a top-level item of this file — an alias must not shadow one`;
      }
    }

    // Per-URI edit groups; the open document carries its version so a stale
    // client edit is refused, disk files go versionless.
    const grouped = new Map<string, { version: number | undefined; edits: LspTextEdit[] }>();
    const seen = new Set<string>();
    const addEdit = (uri: string, version: number | undefined, edit: LspTextEdit): void => {
      const key = `${uri}:${edit.range.start.line}:${edit.range.start.character}`;
      if (seen.has(key)) return;
      seen.add(key);
      const group = grouped.get(uri) ?? { version, edits: [] };
      group.edits.push(edit);
      grouped.set(uri, group);
    };

    for (const ref of collectProjectReferences(tokenize, doc, target, true)) {
      const module = doc.project?.modules[ref.moduleIndex];
      if (module === undefined) continue;
      addEdit(
        ref.moduleIndex === 0 ? doc.uri : filePathToUri(module.path),
        ref.moduleIndex === 0 ? doc.version : undefined,
        { range: spanToRange(module.source, ref.span), newText: params.newName },
      );
    }
    for (const ref of this.reverseProjectReferences(doc, target, true)) {
      addEdit(ref.uri, ref.uri === doc.uri ? doc.version : undefined, {
        range: ref.range,
        newText: params.newName,
      });
    }

    // The open document first, then the others in first-touched order; each
    // file's edits in ascending position order.
    const documentChanges = [...grouped.entries()]
      .sort((a, b) => (a[0] === doc.uri ? -1 : b[0] === doc.uri ? 1 : 0))
      .map(([uri, group]) => ({
        textDocument: { uri, ...(group.version !== undefined ? { version: group.version } : {}) },
        edits: group.edits.sort(compareEdits),
      }));
    return { documentChanges };
  }

  /**
   * Every reference to the symbol at the position across the project's
   * files — its imports and its reverse importers — each in its own file's
   * coordinates, in file order then source order, deduplicated where the
   * import and reverse walks meet. The declaration itself is only included
   * when the client asks for it.
   */
  private onReferences(params: ReferenceParams | undefined): LspLocation[] {
    if (params?.textDocument === undefined || params.position === undefined) {
      return [];
    }
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return [];
    const target = resolveRenameTargetAt(doc, params.position);
    if (target === null) return [];
    const includeDeclaration = params.context?.includeDeclaration ?? true;
    const seen = new Set<string>();
    const locations: LspLocation[] = [];
    const consider = (uri: string, range: LspRange): void => {
      const key = `${uri}:${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
      if (seen.has(key)) return;
      seen.add(key);
      locations.push({ uri, range });
    };
    for (const ref of collectProjectReferences(tokenize, doc, target, includeDeclaration)) {
      const module = doc.project?.modules[ref.moduleIndex];
      consider(
        ref.moduleIndex === 0 || module === undefined ? doc.uri : filePathToUri(module.path),
        spanToRange(
          ref.moduleIndex === 0 || module === undefined ? doc.text : module.source,
          ref.span,
        ),
      );
    }
    for (const ref of this.reverseProjectReferences(doc, target, includeDeclaration)) {
      consider(ref.uri, ref.range);
    }
    return locations;
  }

  /**
   * The impl blocks implementing the trait the position names — the trait's
   * own declaration, a type-position use (`dyn Trait`, a bound, an impl
   * header), or a trait-typed binding's use. The impls come from the merged
   * module, so the answer spans the analyzed document's whole import
   * closure, each in its own file's coordinates.
   */
  private onImplementation(params: TextDocumentPositionParams | undefined): LspLocation[] | null {
    if (params?.textDocument === undefined || params.position === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const sites = implementationsOf(doc, params.position);
    // Null means the position is definitively not trait-shaped; an empty
    // list means the trait is real but nobody implements it. LSP allows
    // both, and the distinction is the editor's to show.
    if (sites === null) return null;
    return sites.map((site) => {
      const module = site.moduleIndex === 0 ? undefined : doc.project?.modules[site.moduleIndex];
      return {
        uri: module !== undefined ? filePathToUri(module.path) : doc.uri,
        range: spanToRange(module !== undefined ? module.source : doc.text, site.span),
      };
    });
  }

  // -------------------------------------------------------------------------
  // Go to Declaration / Go to Type Definition
  // -------------------------------------------------------------------------

  /**
   * Go to Declaration: rho has no forward declarations — every declaration
   * is its own definition — so the honest answer is exactly the definition
   * answer. The capability exists so the editor's Go to Declaration command
   * works instead of falling back to nothing.
   */
  private onDeclaration(params: TextDocumentPositionParams | undefined): LspLocation | null {
    return this.onDefinition(params);
  }

  /**
   * Go to Type Definition: the declaration of the TYPE the position's symbol
   * carries. A binding (let, parameter, pattern, loop or closure variable)
   * answers from the checker's own resolved type — the same table the hover
   * reads, so an inferred generic instance answers its concrete base; a
   * function or method answers its return type; a constant answers its
   * declared type; a type name in a type position, a struct literal's name
   * or a field's use answers the field's declared type; a trait name (a
   * `dyn` bound) answers the trait itself. A primitive, a builtin generic
   * (`Option` and kin), a fn-typed value or an unresolved symbol answer
   * null — no user declaration exists to open.
   */
  private onTypeDefinition(params: TextDocumentPositionParams | undefined): LspLocation | null {
    if (params?.textDocument === undefined || params.position === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const offset = positionToOffset(doc.text, params.position);

    const typeName = this.typeNameAt(doc, offset);
    if (typeName !== undefined) return this.locationForTypeName(doc, typeName);

    // No rename target (a field access, a type position): the AST context
    // names the shapes the target walk cannot.
    const ctx = findAstContext(doc.module, offset);
    if (ctx !== undefined) {
      if (ctx.kind === "type") {
        return this.locationForTypeName(doc, ctx.name);
      }
      if (ctx.kind === "structLitName") {
        return this.locationForTypeName(doc, ctx.structName);
      }
      if (ctx.kind === "fieldAccess") {
        const objType = doc.analysis?.typeOf.get(ctx.object);
        if (objType !== undefined && objType.kind === "struct") {
          const structDecl = findStructDecl(doc.module, objType.def.name);
          const field = structDecl?.fields.find((f) => f.name === ctx.field);
          if (field !== undefined) {
            return this.locationForTypeName(doc, baseTypeName(formatTypeExpr(field.type)));
          }
        }
      }
    }
    return null;
  }

  /**
   * The merged type name the position's symbol carries (`Point`,
   * `vec.Cell`, a trait's merged name for a `dyn` use), read off the same
   * resolution rename uses. Undefined when the symbol carries no
   * user-declared type.
   */
  private typeNameAt(doc: DocumentState, offset: number): string | undefined {
    const at = spanToRange(doc.text, { start: offset, end: offset }).start;
    const target = resolveRenameTargetAt(doc, at);
    if (target !== null && target !== undefined) {
      switch (target.kind) {
        case "local": {
          const fn = findEnclosingFn(doc.module, offset);
          if (fn === undefined) return undefined;
          const word = doc.text.slice(target.siteSpan?.start ?? target.nameSpan.start, target.siteSpan?.end ?? target.nameSpan.end);
          const local = visibleLocalAt(fn, offset, word, doc.analysis);
          return local?.resolvedType !== undefined ? mergedTypeNameOf(local.resolvedType) : undefined;
        }
        case "fn":
        case "method": {
          const sig = doc.analysis?.functions.get(target.qualifiedName ?? target.name);
          return sig !== undefined ? mergedTypeNameOf(sig.returnType) : undefined;
        }
        case "const": {
          const def = doc.analysis?.consts.get(target.qualifiedName ?? target.name);
          return def !== undefined ? mergedTypeNameOf(def.type) : undefined;
        }
        case "trait":
          // A trait name in a `dyn` bound is itself the type definition.
          return target.qualifiedName ?? target.name;
        case "struct":
        case "enum":
          // A type's own name: the type definition is the declaration.
          return target.qualifiedName ?? target.name;
        case "variant":
          return target.variantName !== undefined
            ? (target.qualifiedName ?? target.name)
            : undefined;
        default:
          return undefined;
      }
    }
    return undefined;
  }

  /**
   * The location of a type by its merged name: a qualified name resolves
   * through the imported item's own file, a plain name through this
   * document's structs, enums and traits. A primitive or builtin generic
   * name finds no declaration and answers null.
   */
  private locationForTypeName(doc: DocumentState, name: string): LspLocation | null {
    if (name.includes(".")) {
      const parts = name.split(".");
      if (parts.length !== 2) return null;
      return this.locationForImportedItem(doc, parts[0]!, parts[1]!);
    }
    const structDecl = findStructDecl(doc.module, name);
    if (structDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, structDecl.nameSpan) };
    }
    const enumDecl = findEnumDecl(doc.module, name);
    if (enumDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, enumDecl.nameSpan) };
    }
    const traitDecl = findTraitDecl(doc.module, name);
    if (traitDecl !== undefined) {
      return { uri: doc.uri, range: spanToRange(doc.text, traitDecl.nameSpan) };
    }
    return null;
  }

  /**
   * The callable the position names, as a call-hierarchy item: the item is
   * always the declaration, whether the caret sat on it or on a use site —
   * the same identity rename resolves. Null when the position resolves to
   * nothing callable.
   */
  private onPrepareCallHierarchy(params: TextDocumentPositionParams | undefined): CallHierarchyItem[] | null {
    if (params?.textDocument === undefined || params.position === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const symbol = prepareCallHierarchyAt(doc, params.position);
    return symbol === null ? null : [this.callHierarchyItem(doc, symbol)];
  }

  /**
   * The callers of the prepared item's symbol: the forward closure through
   * the same reference walk rename uses, plus the reverse importers of the
   * declaring unit (whose call sites never appear in the forward closure).
   * Each caller folds into one entry with its call-site ranges.
   */
  private onIncomingCalls(params: CallHierarchyCallsParams | undefined): CallHierarchyIncomingCall[] {
    const anchor = params?.item !== undefined ? this.anchorForItem(params.item) : null;
    if (anchor === null) return [];
    const { doc, symbol } = anchor;

    const groups = new Map<string, { uri: string; source: string; symbol: CallHierarchySymbol; ranges: LspRange[] }>();
    const add = (uri: string, source: string, symbol: CallHierarchySymbol, sites: Span[]): void => {
      const key = `${uri}:${symbol.declSpan.start}:${symbol.declSpan.end}`;
      const entry = groups.get(key);
      const ranges = sites.map((span) => spanToRange(source, span));
      if (entry === undefined) {
        groups.set(key, { uri, source, symbol, ranges });
      } else {
        entry.ranges.push(...ranges);
      }
    };
    for (const group of incomingCallGroups(tokenize, doc, symbol)) {
      const module = group.symbol.moduleIndex === 0 ? undefined : doc.project?.modules[group.symbol.moduleIndex];
      add(
        module !== undefined ? filePathToUri(module.path) : doc.uri,
        module !== undefined ? module.source : doc.text,
        group.symbol,
        group.sites,
      );
    }
    for (const caller of this.reverseCallers(doc, symbol)) {
      add(caller.uri, caller.source, caller.symbol, caller.sites);
    }

    return [...groups.values()]
      .sort((a, b) => a.uri.localeCompare(b.uri) || a.symbol.declSpan.start - b.symbol.declSpan.start)
      .map((group) => ({
        from: this.itemFor(group.uri, group.source, group.symbol),
        fromRanges: group.ranges.sort(compareRanges),
      }));
  }

  /**
   * The calls the prepared item's body makes, each with its call-site ranges
   * in the item's own file. Callees resolve through the checker's tables —
   * the same records go-to-definition answers through; builtins and dynamic
   * dispatch have no declaration to name and drop.
   */
  private onOutgoingCalls(params: CallHierarchyCallsParams | undefined): CallHierarchyOutgoingCall[] {
    const anchor = params?.item !== undefined ? this.anchorForItem(params.item) : null;
    if (anchor === null) return [];
    const { doc, symbol } = anchor;
    return outgoingCallGroups(doc, symbol).map((group) => {
      const module = group.symbol.moduleIndex === 0 ? undefined : doc.project?.modules[group.symbol.moduleIndex];
      return {
        to: this.itemFor(
          module !== undefined ? filePathToUri(module.path) : doc.uri,
          module !== undefined ? module.source : doc.text,
          group.symbol,
        ),
        toRanges: group.sites.map((span) => spanToRange(module !== undefined ? module.source : doc.text, span)),
      };
    });
  }

  /** The stash key of one call-hierarchy item (URI + declaration ranges). */
  private anchorKey(uri: string, symbol: CallHierarchySymbol): string {
    return `${uri}|${symbol.declSpan.start}|${symbol.declSpan.end}|${symbol.nameSpan.start}|${symbol.nameSpan.end}`;
  }

  /** A call-hierarchy item for a symbol of `doc`'s project, stashed for the calls queries. */
  private callHierarchyItem(doc: DocumentState, symbol: CallHierarchySymbol): CallHierarchyItem {
    const module = symbol.moduleIndex === 0 ? undefined : doc.project?.modules[symbol.moduleIndex];
    return this.itemFor(
      module !== undefined ? filePathToUri(module.path) : doc.uri,
      module !== undefined ? module.source : doc.text,
      symbol,
    );
  }

  /** The item for a symbol of one file, stashing the anchor for the calls queries. */
  private itemFor(uri: string, source: string, symbol: CallHierarchySymbol): CallHierarchyItem {
    this.callHierarchyAnchors.set(this.anchorKey(uri, symbol), symbol);
    if (this.callHierarchyAnchors.size > 256) {
      // Bound the stash: drop the oldest entries (Map insertion order).
      const oldest = this.callHierarchyAnchors.keys().next();
      if (!oldest.done) this.callHierarchyAnchors.delete(oldest.value);
    }
    return {
      name: symbol.name,
      kind: symbol.kind,
      uri,
      range: spanToRange(source, symbol.declSpan),
      selectionRange: spanToRange(source, symbol.nameSpan),
      ...(symbol.target.kind === "method" && symbol.target.qualifiedName !== undefined
        ? { detail: symbol.target.qualifiedName }
        : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Type Hierarchy
  // -------------------------------------------------------------------------

  /**
   * The type the position resolves to, as a hierarchy item: a struct, an
   * enum or a trait — the item is always the declaration, whether the caret
   * sat on the declaration or on any use site the rename resolution names.
   * Null off a type (a fn, a local, a field — the hierarchy has no root
   * there).
   */
  private onPrepareTypeHierarchy(params: TextDocumentPositionParams | undefined): TypeHierarchyItem[] | null {
    if (params?.textDocument === undefined || params.position === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const target = resolveRenameTargetAt(doc, params.position);
    if (target === null || target === undefined) return null;
    if (target.kind !== "struct" && target.kind !== "enum" && target.kind !== "trait") return null;
    const item = this.typeHierarchyItemFor(doc, target.qualifiedName ?? target.name);
    return item !== null ? [item] : null;
  }

  /**
   * The supertypes of the prepared type — the traits its impl blocks
   * satisfy, the rho reading of the hierarchy's upper half (rho has no
   * trait inheritance and no structural supertypes, so a trait itself has
   * none above it). Each item is the trait's declaration, in its own file.
   */
  private onTypeHierarchySupertypes(params: { item: TypeHierarchyItem } | undefined): TypeHierarchyItem[] | null {
    const resolved = params?.item !== undefined ? this.typeAnchorForItem(params.item) : null;
    if (resolved === null) return null;
    const { doc, name } = resolved;
    const plain = name.split(".").pop()!;
    const items: TypeHierarchyItem[] = [];
    const seen = new Set<string>();
    for (const item of doc.module.items) {
      if (item.kind !== "ImplDecl" || item.traitName === undefined || item.traitName === "<error>") continue;
      if (!this.implTargets(doc, item, plain, name)) continue;
      const traitDecl = findTraitDecl(doc.module, item.traitName);
      if (traitDecl === undefined) continue;
      const traitItem = this.typeHierarchyItemForNode(doc, traitDecl, "trait");
      if (traitItem !== null && !seen.has(`${traitItem.uri}#${traitItem.selectionRange.start.line}:${traitItem.selectionRange.start.character}`)) {
        seen.add(`${traitItem.uri}#${traitItem.selectionRange.start.line}:${traitItem.selectionRange.start.character}`);
        items.push(traitItem);
      }
    }
    return items;
  }

  /**
   * The subtypes of the prepared trait — the types whose impl blocks
   * satisfy it, the hierarchy's lower half (a struct or enum has no
   * subtypes: rho has no inheritance between types). Each item is the
   * implementing type's declaration, in its own file — the merged tables
   * key it, so an imported implementor answers its own file's coordinates.
   */
  private onTypeHierarchySubtypes(params: { item: TypeHierarchyItem } | undefined): TypeHierarchyItem[] | null {
    const resolved = params?.item !== undefined ? this.typeAnchorForItem(params.item) : null;
    if (resolved === null) return null;
    const { doc, name, kind } = resolved;
    if (kind !== "trait") return [];
    const items: TypeHierarchyItem[] = [];
    const seen = new Set<string>();
    for (const item of doc.module.items) {
      if (item.kind !== "ImplDecl" || item.traitName !== name) continue;
      const base = baseTypeName(formatTypeExpr(item.targetType));
      if (base === "<error>" || base === "") continue;
      // The impl's own module prefixes the merged name; a cross-module impl
      // spelling the qualified name answers as written.
      const implModule = moduleIndexForSpan(doc, item.span);
      const internal = implModule === 0 ? "" : `${doc.project?.modules[implModule]?.name ?? ""}.`;
      const merged = base.includes(".") ? base : `${internal}${base}`;
      const typeItem = this.typeHierarchyItemFor(doc, merged);
      if (typeItem !== null && !seen.has(`${typeItem.uri}#${typeItem.selectionRange.start.line}:${typeItem.selectionRange.start.character}`)) {
        seen.add(`${typeItem.uri}#${typeItem.selectionRange.start.line}:${typeItem.selectionRange.start.character}`);
        items.push(typeItem);
      }
    }
    return items;
  }

  /** Whether one impl block targets the named type (its own module's plain
   * spelling, or the qualified spelling a cross-module impl writes). */
  private implTargets(doc: DocumentState, impl: ImplDecl, plain: string, qualified: string): boolean {
    const base = baseTypeName(formatTypeExpr(impl.targetType));
    if (base === qualified) return true;
    if (base !== plain) return false;
    // A plain spelling only names this type inside the type's own module.
    const implModule = moduleIndexForSpan(doc, impl.span);
    const typeModule = moduleIndexForSpan(doc, findStructDecl(doc.module, qualified)?.nameSpan ?? findEnumDecl(doc.module, qualified)?.nameSpan ?? { start: -1, end: -1 });
    return implModule === typeModule;
  }

  /** The prepared type by its item: the stash first, then the open file. */
  private typeAnchorForItem(item: TypeHierarchyItem): { doc: DocumentState; name: string; kind: "struct" | "enum" | "trait" } | null {
    for (const [key, anchor] of this.typeHierarchyAnchors) {
      if (!key.startsWith(`${item.uri}|`)) continue;
      if (sameRange(anchor.selection, item.selectionRange)) {
        return { doc: anchor.doc, name: anchor.name, kind: anchor.kind };
      }
    }
    // A client-built item: the selection names the declaration in an open
    // file — re-resolve it the way prepare would.
    const doc = this.documents.get(item.uri);
    if (doc === undefined) return null;
    const target = resolveRenameTargetAt(doc, item.selectionRange.start);
    if (target === null || target === undefined) return null;
    if (target.kind !== "struct" && target.kind !== "enum" && target.kind !== "trait") return null;
    return { doc, name: target.qualifiedName ?? target.name, kind: target.kind };
  }

  /** The hierarchy item for a type by its merged name, stashing the anchor. */
  private typeHierarchyItemFor(doc: DocumentState, name: string): TypeHierarchyItem | null {
    const structDecl = findStructDecl(doc.module, name);
    if (structDecl !== undefined) return this.typeHierarchyItemForNode(doc, structDecl, "struct");
    const enumDecl = findEnumDecl(doc.module, name);
    if (enumDecl !== undefined) return this.typeHierarchyItemForNode(doc, enumDecl, "enum");
    const traitDecl = findTraitDecl(doc.module, name);
    if (traitDecl !== undefined) return this.typeHierarchyItemForNode(doc, traitDecl, "trait");
    return null;
  }

  /** The item for one merged declaration node, mapped into its own file. */
  private typeHierarchyItemForNode(
    doc: DocumentState,
    decl: { name: string; nameSpan: Span; span: Span },
    kind: "struct" | "enum" | "trait",
  ): TypeHierarchyItem | null {
    const moduleIndex = moduleIndexForSpan(doc, decl.nameSpan);
    const base = moduleBaseOf(doc, moduleIndex);
    const localName: Span = { start: decl.nameSpan.start - base, end: decl.nameSpan.end - base };
    const localDecl: Span = { start: decl.span.start - base, end: decl.span.end - base };
    let uri: string;
    let source: string;
    if (moduleIndex === 0) {
      uri = doc.uri;
      source = doc.text;
    } else {
      const module = doc.project?.modules[moduleIndex];
      if (module === undefined) return null;
      uri = filePathToUri(module.path);
      source = module.source;
    }
    const selectionRange = spanToRange(source, localName);
    const item: TypeHierarchyItem = {
      name: decl.name.split(".").pop()!,
      kind:
        kind === "struct"
          ? SymbolKind.Struct
          : kind === "enum"
            ? SymbolKind.Enum
            : SymbolKind.Interface,
      uri,
      range: spanToRange(source, localDecl),
      selectionRange,
      ...(kind === "trait" ? { detail: "trait" } : {}),
    };
    const key = `${uri}|${this.typeAnchorKey}`;
    this.typeHierarchyAnchors.set(key, {
      doc,
      name: decl.name,
      kind,
      selection: item.selectionRange,
    });
    this.typeAnchorKey += 1;
    if (this.typeHierarchyAnchors.size > 256) {
      const oldest = this.typeHierarchyAnchors.keys().next();
      if (!oldest.done) this.typeHierarchyAnchors.delete(oldest.value);
    }
    return item;
  }

  /** The stashed anchor for an item, re-resolving a client-built item when its file is open. */
  private anchorForItem(item: CallHierarchyItem): { doc: DocumentState; symbol: CallHierarchySymbol } | null {
    const doc = this.documents.get(item.uri) ?? this.diskDocumentFor(uriToFilePath(item.uri));
    if (doc === undefined) return null;
    for (const [key, symbol] of this.callHierarchyAnchors) {
      if (key.startsWith(`${item.uri}|`)) {
        const stored = this.callHierarchyAnchors.get(key)!;
        const module = stored.moduleIndex === 0 ? undefined : doc.project?.modules[stored.moduleIndex];
        const source = module !== undefined ? module.source : doc.text;
        if (
          sameRange(spanToRange(source, stored.declSpan), item.range) &&
          sameRange(spanToRange(source, stored.nameSpan), item.selectionRange)
        ) {
          return { doc, symbol: stored };
        }
      }
    }
    // A client-built item: the selection range names the declaration in an
    // open file — resolve it the way prepare would from that position.
    const symbol = prepareCallHierarchyAt(doc, item.selectionRange.start);
    return symbol !== null ? { doc, symbol } : null;
  }

  /**
   * A query-only analysis of a disk file the session has not opened: the
   * declaring file a call-hierarchy item points at is usually not in the
   * editor — the item was prepared from a use site in the importing file —
   * and the calls queries still need a full analysis of that file to walk
   * its import closure. The document is never published (no diagnostics ride
   * it) and its project check is memoized exactly like a reverse walk's
   * candidate check, so an unchanged disk answers from the memo.
   */
  private diskDocumentFor(filePath: string | null): DocumentState | undefined {
    if (filePath === null) return undefined;
    const resolved = resolvePath(filePath);
    const read = readProjectFile(resolved);
    if (read === undefined) return undefined;
    const scopes = projectScopesFor(resolved);
    const scopesKey = scopes === null ? "" : JSON.stringify(scopes);
    const overlayRead = this.overlayReader();
    const cached = this.candidateChecks.get(resolved);
    let checked: CandidateProjectCheck;
    if (
      cached !== undefined &&
      cached.text === read.text &&
      cached.scopesKey === scopesKey &&
      snapshotMatches(cached.snapshot, overlayRead)
    ) {
      checked = cached.checked;
    } else {
      const snapshot = new Map<string, SnapshotEntry>();
      try {
        checked = candidateCheckOf(
          checkProject(read.text, {
            path: resolved,
            resolve: projectResolverFor(overlayRead, (path, serve, fromCache) => {
              if (!fromCache && this.onProjectFileRead !== undefined) {
                this.onProjectFileRead(path);
              }
              snapshot.set(path, snapshotEntryFor(path, serve, overlayRead));
            }),
            ...(scopes !== null && scopes.length > 0 ? { scopes } : {}),
          }),
        );
      } catch {
        return undefined;
      }
      this.candidateChecks.set(resolved, { text: read.text, scopesKey, snapshot, checked });
      if (this.candidateChecks.size > 256) {
        const oldest = this.candidateChecks.keys().next();
        if (!oldest.done) this.candidateChecks.delete(oldest.value);
      }
    }
    const analyzed = createAnalysisDoc({ tokenize, check, parse, scanComments }, read.text, {
      path: resolved,
      resolve: projectResolverFor(overlayRead),
      ...(scopes !== null && scopes.length > 0 ? { scopes } : {}),
    });
    const state: DocumentState = {
      ...analyzed,
      uri: filePathToUri(resolved),
      version: 0,
    };
    state.project = {
      modules: checked.modules,
      functions: checked.check.functions,
      overloads: checked.check.overloads,
      consts: checked.check.consts,
      ctx: checked.check.ctx,
    };
    return state;
  }

  /**
   * The reverse leg of incoming calls: the callers in the files that IMPORT
   * the declaring unit — call sites the forward closure never sees. Each
   * caller file is read and parsed once, and every use-site range folds into
   * the fn that encloses it. A caller whose file cannot be read (it was
   * deleted since the last check) drops; a site outside any fn (a top-level
   * initializer — rho has none) drops with it.
   */
  private reverseCallers(
    doc: DocumentState,
    symbol: CallHierarchySymbol,
  ): Array<{ uri: string; source: string; symbol: CallHierarchySymbol; sites: Span[] }> {
    if (symbol.target.kind !== "fn") return [];
    const refs = this.reverseProjectReferences(doc, symbol.target, false);
    const byUri = new Map<string, LspRange[]>();
    for (const ref of refs) {
      const list = byUri.get(ref.uri);
      if (list === undefined) byUri.set(ref.uri, [ref.range]);
      else list.push(ref.range);
    }
    const out: Array<{ uri: string; source: string; symbol: CallHierarchySymbol; sites: Span[] }> = [];
    for (const [uri, ranges] of byUri) {
      const filePath = uriToFilePath(uri);
      if (filePath === null) continue;
      const read = readProjectFile(filePath);
      if (read === undefined) continue;
      let module;
      try {
        module = parse(read.text).module;
      } catch {
        continue;
      }
      const groups = new Map<FnDecl, Span[]>();
      for (const range of ranges) {
        const fn = findEnclosingFnWalk(module, positionToOffset(read.text, range.start));
        if (fn === undefined) continue;
        const sites = groups.get(fn) ?? [];
        sites.push({
          start: positionToOffset(read.text, range.start),
          end: positionToOffset(read.text, range.end),
        });
        groups.set(fn, sites);
      }
      for (const [fn, sites] of groups) {
        const target: RenameTarget = { kind: "fn", name: fn.name, nameSpan: fn.nameSpan };
        out.push({
          uri,
          source: read.text,
          // The caller lives outside the anchored document's module list; its
          // item is built from its own file here, and a later calls query on
          // it re-anchors through the file's own open document.
          symbol: {
            name: fn.name,
            kind: SymbolKind.Function,
            moduleIndex: -1,
            declSpan: fn.span,
            nameSpan: fn.nameSpan,
            target,
          },
          sites,
        });
      }
    }
    return out;
  }

  /**
   * The references the query's project cannot see: the uses of the symbol in
   * the files that IMPORT its declaring unit. The declaring unit — the open
   * document for an in-document symbol, the imported module's file for a
   * qualified one — decides where the walk looks: renaming `lib.helper` from
   * a use site in main.rho must reach main.rho's sibling importers of
   * lib.rho, not main.rho's own importers, and a std unit's importers live in
   * the session's files, not beside the std source. Each importer is checked
   * as a project root of its own (the compiler's resolution law: imports
   * resolve relative to the importer), and the merged tables there key the
   * declaring unit's items `stem.name` — the same mangled-AST walk the
   * forward direction uses, aimed the other way. Positions already in the
   * forward answer are skipped by the callers' deduplication.
   *
   * Candidate sources, each bounded and deduplicated by resolved path: the
   * declaring unit's directory and project tree (where project-sibling
   * importers live), the open documents themselves (the session's live
   * files — the only place a dependency unit's user-side importers are
   * knowable without a workspace root), and each open document's own
   * directory and project tree (the disk importers of the open projects).
   * Every candidate still faces the definitive test — its project check must
   * actually load the declaring file — so a file that merely mentions the
   * stem costs one filtered read, never a compile.
   *
   * A trait method enumerates wider (`traitSiteCandidates`): a dispatch site
   * needs the trait's declaring unit anywhere in the file's import closure,
   * not a direct import of it, so the stem filter would be unsound — a `dyn`
   * value can flow through an intermediate unit (`makeArea()` from a helper
   * file) and dispatch in a file that never spells the trait's stem. The
   * walk's own coverage law is stated at `traitSiteCandidates`.
   */
  private reverseProjectReferences(
    doc: DocumentState,
    target: RenameTarget,
    includeDeclaration: boolean,
  ): Array<{ uri: string; range: LspRange }> {
    // A local binding and an import alias live in the one file: no importer
    // can reach either, so the reverse walk has nothing to enumerate.
    if (target.kind === "local" || target.kind === "importAlias") return [];
    const filePath = uriToFilePath(doc.uri);
    if (filePath === null) return [];
    const declaringModule =
      target.moduleIndex !== undefined &&
      (target.kind === "traitMethod" || target.qualifiedName !== undefined)
        ? doc.project?.modules[target.moduleIndex]
        : undefined;
    const selfPath = resolvePath(filePath);
    const declaringPath =
      declaringModule !== undefined ? resolvePath(declaringModule.path) : selfPath;
    const stem = importingStemOf(declaringPath);
    const out: Array<{ uri: string; range: LspRange }> = [];
    const candidates =
      target.kind === "traitMethod"
        ? this.traitSiteCandidates(declaringPath, target.name)
        : this.importerCandidates(declaringPath, stem);
    for (const candidatePath of candidates) {
      // The candidate read reports only real disk reads to the counter —
      // the raw serve hook would also fire on mtime-cache hits.
      const countReads = this.onProjectFileRead;
      const read = readProjectFile(
        candidatePath,
        countReads === undefined
          ? undefined
          : (path, _mtimeMs, fromCache) => {
              if (!fromCache) countReads(path);
            },
      );
      if (read === undefined) continue;
      // The candidate's project check is memoized like the open document's:
      // the same disk text, scopes and served-file mtimes answer from the
      // memo, so a second references/rename request over an unchanged disk
      // does not re-check the importer's whole project. A fresh check that
      // throws stores nothing, so it reruns on the next request.
      const scopes = projectScopesFor(candidatePath);
      const scopesKey = scopes === null ? "" : JSON.stringify(scopes);
      const overlayRead = this.overlayReader();
      const cached = this.candidateChecks.get(candidatePath);
      let checked: CandidateProjectCheck;
      if (
        cached !== undefined &&
        cached.text === read.text &&
        cached.scopesKey === scopesKey &&
        snapshotMatches(cached.snapshot, overlayRead)
      ) {
        checked = cached.checked;
      } else {
        const snapshot = new Map<string, SnapshotEntry>();
        try {
          checked = candidateCheckOf(
            checkProject(read.text, {
              path: candidatePath,
              resolve: projectResolverFor(overlayRead, (path, serve, fromCache) => {
                if (!fromCache && this.onProjectFileRead !== undefined) {
                  this.onProjectFileRead(path);
                }
                snapshot.set(path, snapshotEntryFor(path, serve, overlayRead));
              }),
              ...(scopes !== null && scopes.length > 0 ? { scopes } : {}),
              // The std/dependency unit names, matching the open-file check.
              ...(scopes !== null && scopes.length > 0
                ? { dependencyUnits: dependencyUnitsFor(scopes) }
                : {}),
            }),
          );
        } catch {
          continue;
        }
        this.candidateChecks.set(candidatePath, {
          text: read.text,
          scopesKey,
          snapshot,
          checked,
        });
        if (this.candidateChecks.size > 256) {
          // Bound the memo: drop the oldest entries when a big session blew past it.
          const oldest = this.candidateChecks.keys().next();
          if (!oldest.done) this.candidateChecks.delete(oldest.value);
        }
      }
      // The declaring unit must actually be one of the importer's modules —
      // a file that merely mentions the stem is not an importer.
      const moduleIndex = checked.modules.findIndex(
        (module) => resolvePath(module.path) === declaringPath,
      );
      if (moduleIndex === -1) continue;
      // A trait method's reverse walk runs over the candidate's own check
      // records, anchored by spans exactly like the impl-method walk below:
      // the declaring unit is one of the candidate's modules, and the trait
      // declaration is the candidate's TraitDecl whose name span lands at
      // the same local offset the target's anchor carries. Every `dyn`
      // dispatch site the candidate's merged program records resolves to
      // (trait declaration, method index) — the entries whose resolution
      // names exactly this declaration are the trait method's dispatch sites
      // in the candidate's whole import closure, the transitive importers
      // included. The trait's impls join too (a rename of a trait method
      // must rename every impl's matching method — requirement matching is
      // by name — and every direct call site of those impl methods, or the
      // renamed project stops compiling): an impl header names the trait the
      // same way a `dyn` type does, so the resolved trait declaration
      // decides membership, and the impl methods' call sites ride the
      // candidate's methodCalls table under their mangled names.
      if (target.kind === "traitMethod") {
        const declaringUnit = checked.modules[moduleIndex]!;
        const traitBase = declaringUnit.base;
        let traitNode: TraitDecl | undefined;
        for (const item of checked.check.module.items) {
          if (item.kind !== "TraitDecl") continue;
          if (item.nameSpan.start - traitBase === target.traitDeclSpan?.start) {
            traitNode = item;
            break;
          }
        }
        let methodNode: TraitMethodSig | undefined;
        for (const method of traitNode?.methods ?? []) {
          if (method.nameSpan.start - traitBase === target.nameSpan.start) {
            methodNode = method;
            break;
          }
        }
        if (traitNode === undefined || methodNode === undefined) continue;
        // The query document owns its own occurrences: the forward walk
        // (collectProjectReferences over the open buffer's merged analysis)
        // already lists every dispatch site, impl method and call site in
        // the query document's import closure — buffer-exactly — so the
        // reverse walk records only the OTHER files' occurrences, in their
        // own file's coordinates. (The callers' deduplication would drop the
        // self duplicates anyway; skipping them keeps a stale-disk candidate
        // check from ever placing a buffer-coordinate edit.)
        const push = (modulePath: string, sourceText: string, local: Span): void => {
          if (resolvePath(modulePath) === selfPath) return;
          out.push({
            uri: filePathToUri(modulePath),
            range: spanToRange(sourceText, local),
          });
        };
        if (includeDeclaration && resolvePath(declaringUnit.path) !== selfPath) {
          push(declaringUnit.path, declaringUnit.source, {
            start: methodNode.nameSpan.start - traitBase,
            end: methodNode.nameSpan.end - traitBase,
          });
        }
        for (const [call, info] of checked.check.dynMethodCalls) {
          const trait = findTraitDecl(checked.check.module, info.traitName);
          if (trait !== traitNode) continue;
          if (trait.methods[info.methodIndex] !== methodNode) continue;
          const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
          if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
          const site = locateDiagnostic(
            {
              severity: "error",
              message: "",
              start: callee.fieldSpan.start,
              end: callee.fieldSpan.end,
            },
            checked.modules,
          );
          push(site.module.path, site.module.source, {
            start: site.local.start,
            end: site.local.end,
          });
        }
        const implMethods: FnDecl[] = [];
        for (const item of checked.check.module.items) {
          if (item.kind !== "ImplDecl" || item.traitName === undefined) continue;
          if (findTraitDecl(checked.check.module, item.traitName) !== traitNode) continue;
          for (const method of item.methods) {
            if (method.name === target.name) implMethods.push(method);
          }
        }
        for (const method of implMethods) {
          const declSite = locateDiagnostic(
            { severity: "error", message: "", start: method.nameSpan.start, end: method.nameSpan.end },
            checked.modules,
          );
          push(declSite.module.path, declSite.module.source, {
            start: declSite.local.start,
            end: declSite.local.end,
          });
        }
        // A generic impl's materialized instance clones keep the original's
        // nameSpan, so the call-site match runs on node identity OR that
        // span; the method-value sites join through the same fnDecls entries.
        if (implMethods.length > 0) {
          const renames = new Set<FnDecl>(implMethods);
          const renameSpans = new Set(implMethods.map((method) => method.nameSpan.start));
          const renamesDecl = (declNode: FnDecl | undefined): boolean =>
            declNode !== undefined && (renames.has(declNode) || renameSpans.has(declNode.nameSpan.start));
          const pushCallee = (fieldSpan: Span): void => {
            const site = locateDiagnostic(
              { severity: "error", message: "", start: fieldSpan.start, end: fieldSpan.end },
              checked.modules,
            );
            push(site.module.path, site.module.source, {
              start: site.local.start,
              end: site.local.end,
            });
          };
          for (const [call, mangled] of checked.check.methodCalls) {
            if (!renamesDecl(checked.check.fnDecls.get(mangled))) continue;
            const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
            if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
            pushCallee(callee.fieldSpan);
          }
          for (const [expr, info] of checked.check.methodValues) {
            if (!renamesDecl(checked.check.fnDecls.get(info.fnName))) continue;
            pushCallee(expr.fieldSpan);
          }
        }
        continue;
      }
      // A method's reverse walk runs over the importer's own check records:
      // the declaration is the importer's fn-table entry whose span lands at
      // the same local offset the anchor target carries, and the call sites
      // are the importer's resolved method calls whose mangled name names
      // exactly that entry — checker-exact identity in the importer's own
      // coordinates, generic instances included.
      if (target.kind === "method" && target.qualifiedName !== undefined) {
        const declaringModule = checked.modules[moduleIndex]!;
        const localStart = target.nameSpan.start;
        let declMangled: string | undefined;
        for (const [mangled, decl] of checked.check.fnDecls) {
          const inModule =
            decl.nameSpan.start >= declaringModule.base &&
            decl.nameSpan.start - declaringModule.base === localStart;
          if (inModule) {
            declMangled = mangled;
            break;
          }
        }
        if (declMangled === undefined) continue;
        // A site inside the open document rides its editor buffer (the
        // freshest text); every other file's occurrence maps into that
        // file's own coordinates.
        const push = (modulePath: string, sourceText: string, local: Span): void => {
          const isSelf = resolvePath(modulePath) === selfPath;
          out.push({
            uri: isSelf ? doc.uri : filePathToUri(modulePath),
            range: spanToRange(isSelf ? doc.text : sourceText, local),
          });
        };
        if (includeDeclaration) {
          const decl = checked.check.fnDecls.get(declMangled)!;
          push(declaringModule.path, declaringModule.source, {
            start: decl.nameSpan.start - declaringModule.base,
            end: decl.nameSpan.end - declaringModule.base,
          });
        }
        for (const [call, mangled] of checked.check.methodCalls) {
          if (mangled !== declMangled) continue;
          const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
          if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
          // The site's file: the importer's merged coordinates decide which
          // module carries it (the importer itself, or a module its project
          // loads — a sibling that imports the same declaring unit).
          const site = locateDiagnostic(
            {
              severity: "error",
              message: "",
              start: callee.fieldSpan.start,
              end: callee.fieldSpan.end,
            },
            checked.modules,
          );
          push(site.module.path, site.module.source, {
            start: site.local.start,
            end: site.local.end,
          });
        }
        continue;
      }
      const moduleName = checked.modules[moduleIndex]!.name;
      const qualified = `${moduleName}.${target.name}`;
      // The declaration's own span, in the merged (composite) coordinates
      // the importer's project tables address it by.
      const nameSpan = projectDeclNameSpan(checked.modules, moduleIndex, qualified, target.variantName);
      if (nameSpan === undefined) continue;
      const candDoc: AnalysisDoc = {
        text: read.text,
        tokens: tokenize(read.text).tokens,
        comments: [],
        module: checked.check.module,
        analysis: checked.check,
        // The walk reads no diagnostics off this document; the checker's own
        // list fills the field the AnalysisDoc shape requires.
        diagnostics: checked.check.diagnostics,
        project: {
          modules: checked.modules,
          functions: checked.check.functions,
          overloads: checked.check.overloads,
          consts: checked.check.consts,
          ctx: checked.check.ctx,
        },
      };
      const candTarget: RenameTarget = {
        kind: target.kind,
        name: target.name,
        nameSpan,
        qualifiedName: qualified,
        ...(target.variantName !== undefined ? { variantName: target.variantName } : {}),
        moduleIndex,
      };
      for (const ref of collectProjectReferences(tokenize, candDoc, candTarget, includeDeclaration)) {
        const module = candDoc.project!.modules[ref.moduleIndex]!;
        // The open document's own occurrences ride its editor buffer (the
        // freshest text); every other file's occurrences map into that
        // file's own coordinates — including the declaring unit's, which
        // here is usually a disk module of the importer's project, not the
        // open document the query started from.
        const uri = resolvePath(module.path) === selfPath ? doc.uri : filePathToUri(module.path);
        const sourceText = resolvePath(module.path) === selfPath ? doc.text : module.source;
        out.push({ uri, range: spanToRange(sourceText, ref.span) });
      }
    }
    return out;
  }

  /**
   * The union of the importer-candidate sources, deduplicated by resolved
   * path with the declaring unit itself excluded. The stem filter's reads
   * are raw and uncached (the definitive project check below is the memoized
   * part), so the sets are kept minimal: an open document that is the
   * declaring unit contributes nothing (its tree was already walked), and
   * the seen set keeps a file from being read or checked twice in one
   * request. Each open document's tree is the price of knowing a dependency
   * unit's disk importers inside the open projects — a user-triggered
   * references/rename query, not a keystroke path.
   */
  private importerCandidates(declaringPath: string, stem: string): string[] {
    const seen = new Set<string>([declaringPath]);
    const candidates: string[] = [];
    const consider = (absolute: string): void => {
      const resolved = resolvePath(absolute);
      if (seen.has(resolved)) return;
      seen.add(resolved);
      candidates.push(resolved);
    };
    for (const path of reverseImporterCandidates(declaringPath, stem)) consider(path);
    // The session's open documents: a document that imports the declaring
    // unit is an importer, and for a dependency unit (std/text) the user
    // files that import it are knowable only here — no walk from the std
    // source reaches them. When the declaring unit IS the open document the
    // set deduplicates against it.
    for (const uri of this.documents.keys()) {
      const path = uriToFilePath(uri);
      if (path !== null) consider(path);
    }
    // The open documents' own trees: a dependency unit's disk importers
    // inside the open projects (a sibling that imports the same std unit but
    // is not open). Each tree walk excludes its own root, so the open
    // documents needed the source above.
    for (const uri of this.documents.keys()) {
      const path = uriToFilePath(uri);
      if (path === null || resolvePath(path) === declaringPath) continue;
      for (const candidate of reverseImporterCandidates(path, stem)) consider(candidate);
    }
    return candidates;
  }

  /**
   * The files a trait-method walk can still owe answers for: every .rho file
   * of the declaring unit's project (its directory and, when a manifest
   * scopes it, the whole project tree), every open document, and every open
   * document's project tree — the declaring unit itself excluded, its
   * dispatch sites already being inside the query document's merged answer.
   *
   * This is the coverage law's known file set: a `dyn` dispatch site of the
   * trait method requires the trait's declaring unit somewhere in the site
   * file's import closure (the `dyn Trait` spelling, or the dyn value a
   * transitive import supplies, resolves through it), and each enumerated
   * file faces the definitive test — its project check must actually load
   * the declaring unit — so within this set the walk misses nothing that
   * type-checks. Files outside the set — a sibling tree no manifest scopes
   * and no open document anchors — are outside every guarantee: references
   * never claim them, and the rename's message names the limit when the
   * declaring unit itself is not on disk for the walk to ground on.
   *
   * The one pre-check is textual and one-directional (it never accepts a
   * file the definitive test would reject, it only cheaply skips): a file
   * that nowhere spells the method name cannot hold a dispatch site (the
   * callee spells it), an impl method of that name (the declaration spells
   * it), or a direct call (the callee spells it). The reads are raw and
   * uncached — the memoized project check below stays the expensive part —
   * and this is an explicit references/rename request, never a keystroke
   * path.
   */
  private traitSiteCandidates(declaringPath: string, methodName: string): string[] {
    const word = new RegExp(
      `(^|[^A-Za-z0-9_])${methodName.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`,
    );
    const seen = new Set<string>([resolvePath(declaringPath)]);
    const candidates: string[] = [];
    const admit = (resolved: string): void => {
      seen.add(resolved);
      candidates.push(resolved);
    };
    const consider = (absolute: string): void => {
      const resolved = resolvePath(absolute);
      if (seen.has(resolved)) return;
      let source: string;
      try {
        source = readFileSync(resolved, "utf8");
      } catch {
        seen.add(resolved);
        return;
      }
      if (word.test(source)) admit(resolved);
      else seen.add(resolved);
    };
    // The session's open documents first, unfiltered: their editor buffers
    // are fresher than disk, so a disk text that does not spell the name
    // says nothing about what the buffer holds.
    for (const uri of this.documents.keys()) {
      const path = uriToFilePath(uri);
      if (path === null) continue;
      const resolved = resolvePath(path);
      if (seen.has(resolved)) continue;
      admit(resolved);
    }
    // The declaring unit's own project: directory first, then the manifest's
    // project tree when one scopes it (the same file set workspace symbols
    // index), and the open documents' projects' trees.
    for (const path of projectIndexFiles(declaringPath)) consider(path);
    for (const uri of this.documents.keys()) {
      const path = uriToFilePath(uri);
      if (path === null) continue;
      for (const candidate of projectIndexFiles(path)) consider(candidate);
    }
    return candidates;
  }

  /**
   * One whole-document replacement with the formatter's output, or null when
   * formatting is refused. The formatter itself leaves the source untouched
   * when the program does not parse or when a comment sits where it would
   * have to move — and so does this handler: like `rho fmt`, a comment is
   * never dropped. An already-formatted document produces no edits.
   */
  private onFormatting(params: DocumentFormattingParams | undefined): LspTextEdit[] | null {
    if (params?.textDocument === undefined) return null;
    // rho.format.enabled: the server's formatting service switched off —
    // the null answer is the client's signal to leave the file alone.
    if (!this.config.format.enabled) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const result = formatResult(doc.text);
    if (result.diagnostics.length > 0 || result.unplacedComments > 0) {
      return null;
    }
    if (!result.changed) {
      return [];
    }
    return [
      {
        range: spanToRange(doc.text, { start: 0, end: doc.text.length }),
        newText: result.text,
      },
    ];
  }

  /**
   * The enclosing top-level declaration's lines reformatted, or null when the
   * position is outside any declaration or the splice cannot be proven exact.
   * The proof: formatting the declaration's slice must, applied to the whole
   * document, yield exactly what formatting the whole document yields — the
   * same output the whole-document formatter would produce, reached without
   * touching any other line. A comment that would have to move, or a slice the
   * formatter cannot stand behind, refuses (null), like whole-document
   * formatting does.
   */
  private onRangeFormatting(params: DocumentRangeFormattingParams | undefined): LspTextEdit[] | null {
    if (params?.textDocument === undefined || params.range === undefined) return null;
    if (!this.config.format.enabled) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const rangeStart = positionToOffset(doc.text, params.range.start);
    const rangeEnd = positionToOffset(doc.text, params.range.end);

    // The enclosing top-level declarations: from the first one the range
    // starts in to the last one it reaches.
    const enclosing = doc.module.items.filter(
      (item) => item.span.start <= rangeEnd && rangeStart < item.span.end,
    );
    if (enclosing.length === 0) return null;
    const first = enclosing[0]!;
    const last = enclosing[enclosing.length - 1]!;

    // Extend to whole lines: the slice must start and end on line boundaries.
    const lineStart = doc.text.lastIndexOf("\n", first.span.start - 1) + 1;
    let lineEnd = doc.text.indexOf("\n", last.span.end);
    if (lineEnd === -1) lineEnd = doc.text.length;

    const whole = formatResult(doc.text);
    if (whole.diagnostics.length > 0 || whole.unplacedComments > 0) {
      return null;
    }
    const slice = doc.text.slice(lineStart, lineEnd);
    const sliceFormat = formatResult(slice);
    if (sliceFormat.diagnostics.length > 0 || sliceFormat.unplacedComments > 0) {
      return null;
    }
    // A mid-file slice ends without its newline; the printer always writes
    // one, so it comes back off before the splice. The equality check below
    // is the law: any mismatch refuses.
    let formatted = sliceFormat.text;
    if (lineEnd < doc.text.length && formatted.endsWith("\n")) {
      formatted = formatted.slice(0, -1);
    }
    const spliced = doc.text.slice(0, lineStart) + formatted + doc.text.slice(lineEnd);
    if (spliced !== whole.text) {
      return null;
    }
    if (formatted === slice) {
      return [];
    }
    return [
      {
        range: spanToRange(doc.text, { start: lineStart, end: lineEnd }),
        newText: formatted,
      },
    ];
  }

  /**
   * The document's semantic tokens, LSP delta-encoded: keywords, literals,
   * operators and comments from the exact lexer spans, identifiers classified
   * against the analysis tables. The requested document only — an imported
   * module's highlighting comes with its own open document. The answer
   * carries a `resultId` (the cache key a `full/delta` request names) — the
   * client's signal that incremental sync is available.
   */
  private onSemanticTokens(params: SemanticTokensParams | undefined): SemanticTokens | null {
    if (params?.textDocument === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const data = this.encodeSemanticTokens(doc);
    const resultId = this.cacheSemanticTokens(params.textDocument.uri, data);
    return { data, resultId };
  }

  /**
   * The semantic tokens of the requested range only: the tokens whose start
   * sits inside it, re-encoded relative to the range's own window (the
   * first token in the range starts at its absolute position, the rest
   * delta from there, per LSP). An unseen document answers null like the
   * full request does.
   */
  private onSemanticTokensRange(params: SemanticTokensRangeParams | undefined): SemanticTokens | null {
    if (params?.textDocument === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const spans = semanticTokensOf(doc);
    if (params.range === undefined) {
      return { data: this.encodeFromSpans(spans) };
    }
    const start = params.range.start;
    const end = params.range.end;
    const inRange = spans.filter((token) => {
      if (token.line < start.line) return false;
      if (token.line > end.line) return false;
      if (token.line === start.line && token.character < start.character) return false;
      if (token.line === end.line && token.character > end.character) return false;
      return true;
    });
    return { data: this.encodeFromSpans(inRange) };
  }

  /**
   * The incremental answer: the tokens' five-number stream compared against
   * the cached result `previousResultId` names, spliced as one edit over
   * the changed middle (the longest common prefix and suffix found, the
   * span between them replaced). A resultId the cache does not hold — an
   * older result, another document's, a cache the document's analysis
   * replaced — answers the whole stream as one edit, the honest
   * "everything changed" spelling.
   */
  private onSemanticTokensDelta(params: SemanticTokensDeltaParams | undefined): SemanticTokens | SemanticTokensDelta | null {
    if (params?.textDocument === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const uri = params.textDocument.uri;
    const data = this.encodeSemanticTokens(doc);
    // The previous result BEFORE the fresh one replaces it in the cache:
    // the delta is computed against exactly the result the client names.
    const cached = this.semanticTokensCache.get(uri);
    const resultId = this.cacheSemanticTokens(uri, data);
    const previous =
      params.previousResultId !== undefined &&
      cached !== undefined &&
      cached.resultId === params.previousResultId
        ? cached.data
        : undefined;
    if (previous === undefined) {
      // The id the client names is not the cache's newest result (an older
      // answer, another document's, a replaced cache): the protocol lets the
      // delta request answer the FULL result, the honest "compute from
      // scratch" spelling.
      return { data, resultId };
    }
    // The longest common prefix, then the longest common suffix of what
    // remains — the changed middle is one edit.
    let prefix = 0;
    const limit = Math.min(previous.length, data.length);
    while (prefix < limit && previous[prefix] === data[prefix]) prefix += 1;
    let suffix = 0;
    while (
      suffix < limit - prefix &&
      previous[previous.length - 1 - suffix] === data[data.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    const start = prefix;
    const deleteCount = previous.length - prefix - suffix;
    const replacement = data.slice(prefix, data.length - suffix);
    return {
      resultId,
      edits: [
        deleteCount === 0 && replacement.length === 0
          ? { start, deleteCount: 0 }
          : { start, deleteCount, ...(replacement.length > 0 ? { data: replacement } : {}) },
      ],
    };
  }

  /** The document's tokens, encoded relative to each other. */
  private encodeSemanticTokens(doc: DocumentState): number[] {
    return this.encodeFromSpans(semanticTokensOf(doc));
  }

  /** The relative-encode over a token span list: five numbers per token. */
  private encodeFromSpans(spans: ReturnType<typeof semanticTokensOf>): number[] {
    const data: number[] = [];
    let previousLine = 0;
    let previousStart = 0;
    for (const token of spans) {
      const deltaLine = token.line - previousLine;
      const deltaStart = deltaLine === 0 ? token.character - previousStart : token.character;
      data.push(deltaLine, deltaStart, token.length, token.typeIndex, token.modifierBits);
      previousLine = token.line;
      previousStart = token.character;
    }
    return data;
  }

  /** Store the document's latest result and mint its id. */
  private cacheSemanticTokens(uri: string, data: number[]): string {
    const resultId = `${uri}#${this.nextSemanticTokensId}`;
    this.nextSemanticTokensId += 1;
    this.semanticTokensCache.set(uri, { resultId, data });
    if (this.semanticTokensCache.size > 64) {
      // Bound the cache: drop the oldest document entries (Map insertion
      // order); a dropped entry just costs one full re-emission.
      const oldest = this.semanticTokensCache.keys().next();
      if (!oldest.done) this.semanticTokensCache.delete(oldest.value);
    }
    return resultId;
  }

  /**
   * The hints for the requested range — the let-binding types and the
   * call-site parameter names — each kind gated by its `rho.inlay.*` knob
   * (the pull-shaped answer follows the current config; a change applies
   * from the next request, no re-publish involved). An unseen document
   * answers null (the client asked before the didOpen arrived); the
   * analysis layer returns an empty list for a document whose checker could
   * not run, so a broken file hints nothing rather than guessing.
   */
  private onInlayHint(params: InlayHintParams | undefined): WireInlayHint[] | null {
    if (params?.textDocument === undefined) return null;
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const hints = inlayHintsOf(doc, params);
    const { typeHints, parameterHints } = this.config.inlay;
    const visible =
      typeHints && parameterHints
        ? hints
        : hints.filter((hint) =>
            hint.kind === INLAY_HINT_KIND_PARAMETER ? parameterHints : typeHints,
          );
    return visible.map(inlayHintToWire);
  }

  /**
   * The quick fixes whose diagnostics the requested range covers: the
   * mechanical edits of `quickFixesFor` (turbofish removal, the single-close
   * rename suggestion) plus — for a document on disk — the missing-import
   * insertion when exactly one sibling file pub-exports the unknown name.
   * On top of those, a range over a trait impl with unimplemented methods
   * gets "implement the N missing methods", which has no diagnostic to
   * attach to. Every action carries a real edit over an exact span; unknown
   * shapes carry none.
   */
  private onCodeAction(params: CodeActionParams | undefined): CodeAction[] {
    if (params?.textDocument === undefined || params.range === undefined) return [];
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return [];

    // The client echoes the published diagnostics; the document's own
    // analysis is authoritative either way (clients that send an empty
    // context still get fixes). One entry per distinct diagnostic, only those
    // intersecting the requested range.
    const collected: LspDiagnostic[] = [];
    const seen = new Set<string>();
    const consider = (diagnostic: LspDiagnostic): void => {
      const key = `${diagnostic.range.start.line}:${diagnostic.range.start.character}:${diagnostic.message}`;
      if (seen.has(key)) return;
      if (!rangeIntersects(diagnostic.range, params!.range)) return;
      seen.add(key);
      collected.push(diagnostic);
    };
    // The document's own analysis is authoritative, so it is considered
    // FIRST: the client echoes the published diagnostics and an echo may
    // lack the structured fields (data, relatedInformation) — the doc's own
    // entry, which carries them, must be the one the fix layer sees.
    for (const diagnostic of doc.diagnostics) {
      consider(diagnosticToLsp(doc.text, diagnostic, params.textDocument.uri));
    }
    for (const diagnostic of params.context?.diagnostics ?? []) consider(diagnostic);

    const actions: CodeAction[] = [];
    const fix = implementMissingMethodsFix(doc, params.range);
    if (fix !== null) {
      actions.push({
        title: `Implement the ${fix.methods.length} missing ${fix.traitName} method${fix.methods.length === 1 ? "" : "s"}`,
        kind: "quickfix",
        // The action the range asks for first is the one the lightbulb runs
        // by default: the missing-methods insertion is why the caret is here.
        isPreferred: true,
        edit: { changes: { [params.textDocument.uri]: [fix.edit] } },
      });
    }
    for (const quick of quickFixesFor(doc, collected)) {
      actions.push({
        title: quick.title,
        kind: quick.kind,
        isPreferred: actions.length === 0,
        diagnostics: [quick.diagnostic],
        edit: {
          changes: {
            [params.textDocument.uri]: [quick.edit, ...(quick.extraEdits ?? [])],
          },
        },
      });
    }

    const filePath = uriToFilePath(params.textDocument.uri);
    if (filePath !== null) {
      for (const diagnostic of collected) {
        const boundaryFix = this.boundaryPubFix(doc, filePath, diagnostic);
        if (boundaryFix !== null) {
          actions.push({
            ...boundaryFix,
            isPreferred: actions.length === 0,
          });
          continue;
        }
        const importFix = this.missingImportFix(doc, filePath, diagnostic);
        if (importFix !== null) {
          actions.push({
            title: importFix.title,
            kind: importFix.kind,
            isPreferred: actions.length === 0,
            diagnostics: [importFix.diagnostic],
            edit: {
              changes: {
                [params.textDocument.uri]: [importFix.edit, ...(importFix.extraEdits ?? [])],
              },
            },
          });
        }
      }
    }

    // The refactorings and the source action. Each one answers only when its
    // edit exists; a refusal (a multi-use binding, a selection that spans a
    // block boundary) leaves the menu unchanged rather than offering an
    // action that could not apply.
    const inline = inlineVariableAction(doc, params.range.start);
    if (inline !== null && typeof inline !== "string") {
      actions.push({
        title: `Inline variable '${inline.name}'`,
        kind: "refactor.inline",
        isPreferred: actions.length === 0,
        edit: { changes: { [params.textDocument.uri]: inline.edits } },
      });
    }
    const extract = extractFunctionAction(doc, params.range);
    if (extract !== null && typeof extract !== "string") {
      actions.push({
        title: `Extract into function '${extract.fnName}'`,
        kind: "refactor.extract",
        isPreferred: actions.length === 0,
        edit: { changes: { [params.textDocument.uri]: extract.edits } },
      });
    }
    const extractVar = extractVariableAction(doc, params.range);
    if (extractVar !== null && typeof extractVar !== "string") {
      actions.push({
        title: `Extract into variable '${extractVar.name}'`,
        kind: "refactor.extract",
        isPreferred: actions.length === 0,
        edit: { changes: { [params.textDocument.uri]: extractVar.edits } },
      });
    }
    const organized = organizeImportsOf(
      doc,
      filePath !== null ? this.moduleImportAdditions(doc, filePath) : [],
    );
    if (organized !== null) {
      actions.push({
        title: "Organize imports",
        kind: "source.organizeImports",
        isPreferred: actions.length === 0,
        edit: { changes: { [params.textDocument.uri]: [organized] } },
      });
    }
    const only = params.context?.only;
    if (only === undefined || only.length === 0) return actions;
    const filtered = actions.filter((action) => kindRequested(action.kind, only));
    // The lightbulb's default rides the FIRST action of the answer; a kind
    // filter that reordered nothing keeps it first, and an empty answer has
    // nothing to prefer.
    if (filtered.length > 0) {
      for (const action of filtered) action.isPreferred = false;
      filtered[0]!.isPreferred = true;
    }
    return filtered;
  }

  /**
   * The import insertion for an unknown name that exactly one candidate file
   * pub-exports. The candidates answer in the same order the build resolves
   * imports: the open file's own directory first (its unchanged law — exactly
   * one sibling exporter decides, two refuse as a guess), then, when the
   * directory offers nothing, the dependency roots of the document's project
   * in manifest order, spelled the way the build routes them (`geom/vec.rho`
   * for a file under the `geom` dependency's root). Two dependency roots
   * exporting the same name refuse — an ambiguous or redundant import is not
   * a mechanical fix — and outside any rho.toml project the directory scan is
   * the whole search.
   */
  /**
   * The visibility boundary's fix (E0251): "make '<name>' pub" — the edit
   * lands in the DECLARING module's file, which the use site's own import
   * spells: the qualified head before the dot names the import (alias or
   * stem), the decl's path resolves beside the open document (the file
   * module or the directory entry), and the top-level declaration of the
   * name takes the mark at its line start. A head no import of this file
   * spells, a target whose declaration is already pub or cannot be found,
   * and a stale diagnostic whose span no longer anchors the name all get no
   * fix — the message's own words carry the repair.
   */
  private boundaryPubFix(
    doc: DocumentState,
    filePath: string,
    diagnostic: LspDiagnostic,
  ): CodeAction | null {
    if (diagnostic.data?.fix !== "make-pub" || diagnostic.code !== "E0251") return null;
    const name = diagnostic.data.name;
    if (name === undefined) return null;
    // The name's own token inside the diagnostic's span (a value refusal
    // anchors the item's segment; a type position anchors the whole head —
    // either way the named token sits inside the range).
    const rangeStart = positionToOffset(doc.text, diagnostic.range.start);
    const rangeEnd = positionToOffset(doc.text, diagnostic.range.end);
    let idx = -1;
    for (let i = 0; i < doc.tokens.length; i++) {
      const t = doc.tokens[i]!;
      if (t.kind !== "Ident" || t.text !== name) continue;
      if (t.span.start < rangeStart || t.span.start > rangeEnd) continue;
      idx = i;
      break;
    }
    if (idx < 2) return null;
    const dot = doc.tokens[idx - 1]!;
    if (dot.kind !== "Dot") return null;
    const head = doc.tokens[idx - 2]!;
    if (head.kind !== "Ident") return null;
    // The import that binds the head: alias match first, else the path's
    // stem.
    const decl = importDeclsOf(doc).find(
      (candidate) =>
        candidate.alias === head.text ||
        (candidate.alias === undefined && importStemOf(candidate.path) === head.text),
    );
    if (decl === undefined) return null;
    // The declaring file: the file module beside this document, or the
    // directory entry.
    const dir = dirname(filePath);
    const file = [join(dir, `${decl.path}.rho`), join(dir, decl.path, "mod.rho")].find((candidate) =>
      existsSync(candidate),
    );
    if (file === undefined) return null;
    let target: string;
    try {
      target = readFileSync(file, "utf8");
    } catch {
      return null;
    }
    // The top-level declaration of the name without the mark: the line
    // takes `pub ` at its first non-whitespace character. A declaration
    // already pub (the diagnostic is stale) and a name the file does not
    // declare at top level get no fix.
    const lines = target.split("\n");
    const linePattern = new RegExp(`^(?:fn|struct|enum|const|trait)\\s+${name}\\b`);
    const declLine = lines.findIndex(
      (line) => DECL_KEYWORDS_PREFIX_PATTERN.test(line.trimStart()) && linePattern.test(line.trimStart()),
    );
    if (declLine === -1) return null;
    const trimmed = lines[declLine]!.trimStart();
    const lineOffset =
      lines.slice(0, declLine).reduce((sum, line) => sum + line.length + 1, 0) +
      (lines[declLine]!.length - trimmed.length);
    const targetUri = pathToFileURL(file).href;
    return {
      title: `Make '${name}' pub`,
      kind: "quickfix" as const,
      diagnostics: [diagnostic],
      isPreferred: false,
      edit: {
        changes: {
          [targetUri]: [
            { range: spanToRange(target, { start: lineOffset, end: lineOffset }), newText: "pub " },
          ],
        },
      },
    };
  }

  private missingImportFix(
    doc: DocumentState,
    filePath: string,
    diagnostic: LspDiagnostic,
  ): QuickFix | null {
    // The bare-value shape only: an undefined name used alone, with no
    // did-you-mean tail (a named suggestion is a rename, not a missing
    // import) and no module qualifier after it (`sort.` is the module path's
    // own fix below). The structured fields carry all three facts.
    if (diagnostic.data?.fix !== "rename" || diagnostic.data.suggested !== undefined) {
      return this.moduleImportFix(doc, filePath, diagnostic);
    }
    const name = diagnostic.data.name;
    if (name === undefined) return null;
    const qualifierProbe = positionToOffset(doc.text, diagnostic.range.start);
    const probeToken = findTokenAtOffset(doc.tokens, doc.text, qualifierProbe);
    if (probeToken === undefined || probeToken.kind !== "Ident" || probeToken.text !== name) {
      return this.moduleImportFix(doc, filePath, diagnostic);
    }
    const afterProbe = doc.tokens.find((candidate) => candidate.span.start === probeToken.span.end);
    if (afterProbe !== undefined && afterProbe.kind === "Dot") {
      return this.moduleImportFix(doc, filePath, diagnostic);
    }
    const start = positionToOffset(doc.text, diagnostic.range.start);
    const token = findTokenAtOffset(doc.tokens, doc.text, start);
    if (token === undefined || token.kind !== "Ident" || token.text !== name) return null;

    const dir = dirname(filePath);
    try {
      const alreadyImported = new Set(
        importDeclsOf(doc).map((decl) => decl.path),
      );

      // The document's own directory answers first: exactly one sibling
      // exporter wins outright (dependency roots are not even consulted), two
      // refuse, none hands the question to the dependencies below.
      const siblings = siblingExporters(dir, basename(filePath), alreadyImported, name);
      if (siblings.length === 1) {
        const file = siblings[0]!;
        return {
          title: `Import "${file}"`,
          kind: "quickfix",
          diagnostic,
          edit: importInsertionEdit(doc, file),
          extraEdits: [qualifyUseEdit(doc, token.span, file)],
        };
      }
      if (siblings.length > 1) return null;

      const routed = dependencyExporters(filePath, dir, alreadyImported, name);
      if (routed.length !== 1) return null;
      const path = routed[0]!;
      return {
        title: `Import "${path}"`,
        kind: "quickfix",
        diagnostic,
        edit: importInsertionEdit(doc, path),
        extraEdits: [qualifyUseEdit(doc, token.span, path)],
      };
    } catch {
      return null;
    }
  }

  /**
   * The import fixes for the MODULE-shaped failures, which the value-name
   * path above must not answer:
   *
   * - `json.parse(...)` with `json` unimported is the checker's "unknown
   *   enum 'json'" — `X.y` reads as enum-variant — with the name used as a
   *   module qualifier (`.` right after). Exactly one sibling file whose
   *   stem is the name, or exactly one dependency-routed file of that stem,
   *   supplies the import; the use site is already module-qualified, so no
   *   qualification edit rides along. A route the project declares no
   *   dependency for has nothing to suggest — the cure is the rho.toml
   *   entry, not a fix.
   *
   * A name this document already binds — a declared enum of the same name, a
   * resolved project module, an import whose stem matches — refuses the
   * module-shape fix, because there the diagnostic means something else
   * (a variant typo, a missing member) that no import repairs.
   */
  private moduleImportFix(
    doc: DocumentState,
    filePath: string,
    diagnostic: LspDiagnostic,
  ): QuickFix | null {
    // The unresolved-import shape first: its own data, its own edit. A path
    // whose stem names exactly one declared dependency's unit re-spells the
    // path the way the build routes it (`std/json` — exact, no extension);
    // a path already under a route prefix is left alone (the unit is
    // missing, not misspelled-elsewhere).
    if (diagnostic.data?.fix === "unresolved-import") {
      const path = diagnostic.data.path;
      if (typeof path !== "string") return null;
      if (path.includes("/")) return null;
      const stem = importStem(basename(path));
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(stem)) return null;
      let routed: string | null = null;
      let matches = 0;
      for (const dep of projectScopesFor(filePath)[0]?.dependencies ?? []) {
        if (existsSync(join(dep.root, `${stem}.rho`)) || existsSync(join(dep.root, stem, "mod.rho"))) {
          routed = `${dep.name}/${stem}`;
          matches += 1;
          if (matches > 1) break;
        }
      }
      if (matches !== 1 || routed === null) return null;
      const start = positionToOffset(doc.text, diagnostic.range.start);
      const end = positionToOffset(doc.text, diagnostic.range.end);
      const literal = doc.tokens.find(
        (token) =>
          token.kind === "StringLit" && token.span.start >= start && token.span.end <= end,
      );
      if (literal === undefined) return null;
      return {
        title: `Import "${routed}"`,
        kind: "quickfix",
        diagnostic,
        edit: {
          range: spanToRange(doc.text, {
            start: literal.span.start + 1,
            end: literal.span.end - 1,
          }),
          newText: routed,
        },
      };
    }

    // The module-qualifier use: an unknown name spelled before `.` — the
    // checker's blind "unknown enum 'json'" or its forgotten-import form
    // ("unknown name 'json' — std/json exists but is not imported; ...").
    // The name travels as the diagnostic's data; a diagnostic without it is
    // some other refusal this fix cannot repair.
    if (diagnostic.data?.fix !== "rename") return null;
    const name = diagnostic.data.name;
    if (name === undefined || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) return null;
    const start = positionToOffset(doc.text, diagnostic.range.start);
    const token = findTokenAtOffset(doc.tokens, doc.text, start);
    if (token === undefined || token.kind !== "Ident" || token.text !== name) return null;
    // The name must actually be used as a qualifier — `.` right after — and
    // must not already name anything (an enum of the document, a module this
    // file binds by an import — through an alias or a stem): those
    // diagnostics are about the member, and no import repairs them. Module
    // names are per file, so a module loaded elsewhere in the project under
    // this name is no obstacle here.
    const after = doc.tokens.find((candidate) => candidate.span.start === token.span.end);
    if (after === undefined || after.kind !== "Dot") return null;
    if (findEnumDecl(doc.module, name) !== undefined) return null;
    if (importDeclsOf(doc).some((decl) => (decl.alias ?? importStem(basename(decl.path))) === name)) {
      return null;
    }

    const dir = dirname(filePath);
    try {
      // The document's own directory first, exactly the sibling law: one file
      // whose stem is the name.
      let matches: string[] = [];
      for (const entry of readdirSync(dir)) {
        if (!entry.endsWith(".rho") || entry === basename(filePath)) continue;
        if (importStem(entry) === name) {
          matches.push(entry);
          if (matches.length > 1) break;
        }
      }
      if (matches.length === 1) {
        const path = importPathOf(matches[0]!);
        return {
          title: `Import "${path}"`,
          kind: "quickfix",
          diagnostic,
          edit: importInsertionEdit(doc, path),
        };
      }
      if (matches.length > 1) return null;
      // No sibling ships the module: the declared dependencies do — exactly
      // one routed answer (a flat file or a directory unit of that stem)
      // fixes, the same exactly-one law the organize-imports additions
      // apply.
      const routed = this.moduleImportPathFor(name, filePath, dir);
      if (routed !== null) {
        return {
          title: `Import "${routed}"`,
          kind: "quickfix",
          diagnostic,
          edit: importInsertionEdit(doc, routed),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * One selection range per position: the token under it, then every
   * enclosing AST node, up to the whole document.
   */
  private onSelectionRange(params: SelectionRangeParams | undefined): SelectionRangeEntry[] {
    if (params?.textDocument === undefined || params.positions === undefined) return [];
    const doc = this.documents.get(params.textDocument.uri);
    if (doc === undefined) return [];
    return selectionRangesAt(doc, params.positions);
  }

  /**
   * Every declaration across the open documents' projects — the analyzed
   * documents and their imported modules' files — whose name matches the
   * query by fuzzy subsequence, plus the top-level declarations of the
   * projects' other files on disk (the reverse-import index's file set), plus
   * the pub surface of every dependency unit the open projects have NOT
   * loaded — so a dependency's fn is findable by name before any file
   * imports its unit. Each symbol lands in its own file's
   * coordinates; a file two open documents share, a disk file an open
   * document's project already loads, and a dependency unit anything in the
   * session already covers is listed once.
   *
   * Query cost: the project walk reads the analyses already held; the disk
   * and dependency halves read only mtime-cached parses (one statSync per
   * file per query, one parse per file per mtime) over one readdir tree per
   * dependency root and one project-tree walk per open document — no
   * re-analysis, no re-resolution, and the per-file parse cache makes every
   * repeat query O(files) stats.
   */
  private onWorkspaceSymbol(params: WorkspaceSymbolParams | undefined): WorkspaceSymbolInfo[] {
    const query = typeof params?.query === "string" ? params.query : "";
    const results: WorkspaceSymbolInfo[] = [];
    const listed = new Set<string>();
    for (const doc of this.documents.values()) {
      for (const entry of workspaceSymbolsOf(doc, query)) {
        const key = `${entry.moduleIndex}:${entry.span.start}:${entry.span.end}:${entry.name}`;
        if (listed.has(key)) continue;
        listed.add(key);
        const uri =
          entry.moduleIndex === 0
            ? doc.uri
            : filePathToUri(doc.project!.modules[entry.moduleIndex]!.path);
        const source =
          entry.moduleIndex === 0
            ? doc.text
            : doc.project!.modules[entry.moduleIndex]!.source;
        results.push({
          name: entry.name,
          kind: entry.kind,
          location: { uri, range: spanToRange(source, entry.span) },
          ...(entry.containerName !== undefined ? { containerName: entry.containerName } : {}),
        });
      }
    }
    // The disk half: files in the open projects that no open document loads.
    // Sorted URIs keep the answer stable across calls.
    const diskFiles = new Set<string>();
    const loaded = new Set<string>();
    for (const doc of this.documents.values()) {
      const filePath = uriToFilePath(doc.uri);
      if (filePath === null) continue;
      loaded.add(resolvePath(filePath));
      if (doc.project !== undefined) {
        for (const path of this.transitiveImportPaths(doc.project)) loaded.add(path);
      }
      for (const file of projectIndexFiles(filePath)) {
        if (!loaded.has(file)) diskFiles.add(file);
      }
    }
    for (const file of [...diskFiles].sort()) {
      const parsed = cachedFileExports(file);
      if (parsed === undefined) continue;
      const uri = filePathToUri(file);
      for (const symbol of parsed.symbols) {
        if (!symbolQueryMatches(query, symbol.name)) continue;
        const key = `disk:${file}:${symbol.span.start}:${symbol.span.end}:${symbol.name}`;
        if (listed.has(key)) continue;
        listed.add(key);
        results.push({
          name: symbol.name,
          kind: symbol.kind,
          location: {
            uri,
            range: spanToRange(parsed.source, { start: symbol.span.start, end: symbol.span.end }),
          },
        });
      }
    }
    // The dependency half: the pub surface of every unit under the open
    // documents' dependency roots that the session does not already cover. A dependency unit's public API is its
    // search surface (the loaded units' walk lists internals; the units no
    // file imports yet offer only what an import could name), grouped under
    // the unit stem the way the loaded units' container names read. The disk
    // half already owns the files inside the open projects' trees (a vendored
    // dependency), so those stay there.
    const covered = new Set<string>(diskFiles);
    for (const path of loaded) covered.add(path);
    const depRootsSeen = new Set<string>();
    for (const doc of this.documents.values()) {
      const filePath = uriToFilePath(doc.uri);
      if (filePath === null) continue;
      const root = projectScopesFor(filePath)[0];
      if (root === undefined) continue;
      for (const dep of root.dependencies) {
        const depRoot = resolvePath(dep.root);
        if (depRootsSeen.has(depRoot)) continue;
        depRootsSeen.add(depRoot);
        const files: string[] = [];
        walkRhoFiles(dep.root, (absolute) => files.push(absolute));
        for (const file of files.sort()) {
          const resolved = resolvePath(file);
          if (covered.has(resolved)) continue;
          const parsed = cachedFileExports(resolved);
          if (parsed === undefined) continue;
          const uri = filePathToUri(resolved);
          // The container is the unit the file belongs to, spelled the way
          // the loaded units' container names read: a directory unit's whole
          // tree groups under the directory's name (the merged namespace's
          // module), a plain folder's file modules under the path segment
          // spelling they import at.
          const rel = relative(depRoot, resolved).split("\\").join("/");
          const firstSlash = rel.indexOf("/");
          const head = firstSlash === -1 ? "" : rel.slice(0, firstSlash);
          const container =
            head !== "" && existsSync(join(depRoot, head, "mod.rho")) ? head : rel.slice(0, -".rho".length);
          for (const entry of parsed.exports) {
            if (!symbolQueryMatches(query, entry.name)) continue;
            const key = `dep:${resolved}:${entry.span.start}:${entry.span.end}:${entry.name}`;
            if (listed.has(key)) continue;
            listed.add(key);
            results.push({
              name: entry.name,
              kind: symbolKindOfDecl(entry.kind),
              location: { uri, range: spanToRange(parsed.source, entry.span) },
              containerName: container,
            });
          }
          // The unit's pub impl methods ride the same grouping: a method is
          // the unit's pub surface (what an imported value answers through
          // the dot), findable by name before any file imports the unit,
          // under the unit stem, at the method's own file and position.
          for (const method of parsed.methods) {
            if (!symbolQueryMatches(query, method.name)) continue;
            const key = `dep:${resolved}:${method.span.start}:${method.span.end}:${method.name}`;
            if (listed.has(key)) continue;
            listed.add(key);
            results.push({
              name: method.name,
              kind: SymbolKind.Method,
              location: { uri, range: spanToRange(parsed.source, method.span) },
              containerName: container,
            });
          }
        }
      }
    }
    return results;
  }

  /**
   * A file changed on disk: every open document whose imports transitively
   * include it re-analyzes and republishes its diagnostics — editing an
   * imported-but-closed file must reach the open importer's problem list. The
   * changed file's own open document (if any) is skipped: its editor buffer
   * owns its diagnostics through the ordinary sync.
   *
   * The manifest class (a rho.toml at any depth) is its own path: a manifest
   * edit re-routes the import law — a dependency added or removed, a source
   * root moved, an install materialized under node_modules (the installed
   * packages' own rho.toml files are the package metadata the resolver
   * reads; rho keeps no lockfile, and no package.json decides rho identity,
   * routes or dependencies). An authored manifest touches the documents it
   * governs: the ones whose directory it sits at or above (its own project,
   * a created manifest above a file that sat outside any project included,
   * a deleted one alike — the ancestor test reads the walk's shape, not the
   * file's presence), and the ones whose project currently resolves it under
   * a dependency root (a path dependency's or vendored tree's own manifest,
   * whose table routes the imported files' diagnostics). An installed
   * manifest (under node_modules) touches every open document: which
   * project depends on it is not readable from the scopes the walk answered
   * before the install — a declared-but-uninstalled dependency is dropped
   * from those tables, and the create event is the first sign the route now
   * resolves. The per-document analysis memo (the same text over the same
   * manifest state and served snapshot — see runInlineAnalysis) elides every
   * dispatch the change cannot touch, so an unrelated project's manifest
   * edit costs the scopes walk and nothing else.
   */
  private onDidChangeWatchedFiles(params: DidChangeWatchedFilesParams | undefined): void {
    if (params?.changes === undefined || !Array.isArray(params.changes)) return;
    const changed = new Set<string>();
    /** Changed authored manifests: the project-level re-route candidates. */
    const authoredManifests: string[] = [];
    /** A changed manifest under node_modules: every open document re-resolves. */
    let installedManifestChanged = false;
    for (const change of params.changes) {
      if (change === undefined || typeof change.uri !== "string") continue;
      const path = uriToFilePath(change.uri);
      if (path === null) continue;
      const resolved = resolvePath(path);
      changed.add(resolved);
      if (basename(resolved) !== "rho.toml") continue;
      if (resolved.split("/").includes("node_modules")) installedManifestChanged = true;
      else authoredManifests.push(resolved);
    }
    if (changed.size === 0) return;
    for (const doc of this.documents.values()) {
      const docPath = uriToFilePath(doc.uri);
      if (docPath === null) continue;
      if (changed.has(resolvePath(docPath))) continue;
      if (installedManifestChanged || this.manifestTouchesDoc(docPath, authoredManifests)) {
        this.analyzeAndPublish(doc.uri, doc.version, doc.text);
        continue;
      }
      if (doc.project === undefined) continue;
      const imports = this.transitiveImportPaths(doc.project);
      let touches = false;
      for (const path of changed) {
        if (imports.has(path)) {
          touches = true;
          break;
        }
      }
      if (touches) this.analyzeAndPublish(doc.uri, doc.version, doc.text);
    }
  }

  /**
   * Whether one of the changed authored manifests re-routes the document's
   * project: the manifest at or above the document's directory (its own
   * project's manifest — the ancestor test covers the created and deleted
   * shapes, whose answer lives in the directory tree, not the file), or
   * under a dependency root the document's project currently resolves.
   */
  private manifestTouchesDoc(docPath: string, manifests: string[]): boolean {
    const docDir = dirname(docPath);
    for (const manifest of manifests) {
      const down = relative(dirname(manifest), docDir);
      if (down === "" || !down.startsWith("..")) return true;
      for (const scope of projectScopesFor(docPath)) {
        for (const dep of scope.dependencies) {
          if (manifest === dep.root || manifest.startsWith(`${dep.root}/`)) return true;
        }
      }
    }
    return false;
  }

  /** The absolute paths of every module the document's imports reach. */
  private transitiveImportPaths(project: ProjectTables): Set<string> {
    const paths = new Set<string>();
    const root = project.modules[0];
    if (root === undefined) return paths;
    // A directory module compiles to one entry per file — all sharing the
    // module's name — so the name maps to EVERY entry: an import of the
    // module loads the whole tree, each file covered by name.
    const byName = new Map<string, ProjectModuleInfo[]>();
    for (const module of project.modules) {
      const entries = byName.get(module.name);
      if (entries === undefined) byName.set(module.name, [module]);
      else entries.push(module);
    }
    const queue: string[] = [];
    for (const imported of root.imports) {
      if (imported.module !== undefined) queue.push(imported.module);
    }
    const visited = new Set<string>();
    while (queue.length > 0) {
      const name = queue.pop()!;
      if (visited.has(name)) continue;
      visited.add(name);
      const entries = byName.get(name);
      if (entries === undefined) continue;
      for (const module of entries) {
        paths.add(resolvePath(module.path));
        for (const imported of module.imports) {
          if (imported.module !== undefined) queue.push(imported.module);
        }
      }
    }
    return paths;
  }
}

/** Whether two LSP ranges overlap at all. */
function rangeIntersects(a: LspRange, b: LspRange): boolean {
  return (
    comparePositions(a.start, b.end) <= 0 && comparePositions(b.start, a.end) <= 0
  );
}

/** Document order for two ranges: by start position, then end. */
function compareRanges(a: LspRange, b: LspRange): number {
  const start = comparePositions(a.start, b.start);
  if (start !== 0) return start;
  return comparePositions(a.end, b.end);
}

/** Whether two ranges name the same span of the same file. */
function sameRange(a: LspRange, b: LspRange): boolean {
  return comparePositions(a.start, b.start) === 0 && comparePositions(a.end, b.end) === 0;
}

/** Document order for text edits: by start position, then end. */
function compareEdits(a: LspTextEdit, b: LspTextEdit): number {
  const start = comparePositions(a.range.start, b.range.start);
  if (start !== 0) return start;
  return comparePositions(a.range.end, b.range.end);
}

/**
 * The use-site half of the missing-import fix: the unknown name spelled the
 * way rho's imports resolve it — through its module (`triple(n)` becomes
 * `helper.triple(n)`, the module being the imported file's stem). Without
 * this the inserted import alone leaves the name unreachable and the program
 * still broken.
 */
function qualifyUseEdit(doc: DocumentState, span: Span, importPath: string): LspTextEdit {
  const stem = importPath.slice(Math.max(importPath.lastIndexOf("/"), importPath.lastIndexOf("\\")) + 1);
  const module = stem.endsWith(".rho") ? stem.slice(0, -".rho".length) : stem;
  return { range: spanToRange(doc.text, span), newText: `${module}.${doc.text.slice(span.start, span.end)}` };
}

/**
 * The document's own directory tier of the missing-import search: the .rho
 * files directly in `dir` that pub-export `name`. Self is skipped, a file the
 * document already imports is skipped (a redundant import is not a fix), and
 * an unparseable sibling exports nothing. readdir order decides nothing — the
 * caller's exactly-one law does.
 */
/** The declaration keywords a top-level `pub` insertion lands before. */
const DECL_KEYWORDS_PREFIX_PATTERN = /^(fn|struct|enum|const|trait)\s/;

/** A module import path's stem: the segment after the last slash. */
function importStemOf(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut === -1 ? path : path.slice(cut + 1);
}

function siblingExporters(
  dir: string,
  self: string,
  alreadyImported: Set<string>,
  name: string,
): string[] {
  const exporters: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".rho") || entry === self) continue;
    if (alreadyImported.has(importPathOf(entry))) continue;
    let source: string;
    try {
      source = readFileSync(join(dir, entry), "utf8");
    } catch {
      continue;
    }
    if (fileExportsName(source, name)) exporters.push(importPathOf(entry));
    if (exporters.length > 1) break;
  }
  return exporters;
}

/**
 * The dependency tier of the missing-import search: the dependency-routed
 * module paths (`geom/vec`, extension-less — an import names a module)
 * whose file pub-exports `name`, across the
 * dependency roots of the project `filePath` belongs to, in manifest order.
 * The scopes come from the same walk the diagnostics use
 * (`projectScopesFor` — the server's twin of the CLI's dependency walk, so
 * no manifest is parsed twice or differently); a file the document already
 * imports by its routed path is skipped, a routed path that would also
 * resolve as a local file is skipped (the build calls that import ambiguous),
 * and the open document itself never suggests its own import. Candidates are
 * collected with an early exit past one, because only "exactly one" can
 * become a fix.
 */
function dependencyExporters(
  filePath: string,
  docDir: string,
  alreadyImported: Set<string>,
  name: string,
): string[] {
  const scopes = projectScopesFor(filePath);
  // Outside any project, or a manifest beyond the reader's subset: no
  // dependency candidates, the directory scan stays the whole search.
  if (scopes === null || scopes.length === 0) return [];
  const selfPath = resolvePath(filePath);
  const found: string[] = [];
  // The first scope is the document's own project, whose `[dependencies]`
  // table routes its files' imports — exactly the routes the suggested text
  // must take to resolve in the build, every declared dependency
  // participating (the table is the whole law).
  for (const dep of scopes[0]!.dependencies) {
    let stop = false;
    walkRhoFiles(dep.root, (absolute) => {
      if (stop) return;
      const routed = importPathOf(
        `${dep.name}/${relative(dep.root, absolute).split("\\").join("/")}`,
      );
      if (alreadyImported.has(routed)) return;
      if (resolvePath(absolute) === selfPath) return;
      // A file answering under the same relative path in the document's own
      // directory would make the suggested import ambiguous for the build.
      if (existsSync(join(docDir, `${routed}.rho`))) return;
      let source: string;
      try {
        source = readFileSync(absolute, "utf8");
      } catch {
        return;
      }
      if (fileExportsName(source, name)) {
        found.push(routed);
        if (found.length > 1) stop = true;
      }
    });
    if (stop) break;
  }
  return found;
}

/**
 * Every .rho file under `dir`, depth-first in readdir order — vendored
 * dependencies may nest their sources. A missing or unreadable directory
 * contributes nothing (the build reports it); symlinked entries are left
 * alone, so a symlink cycle cannot recurse.
 */
function walkRhoFiles(dir: string, onFile: (absolute: string) => void): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isFile()) {
      if (entry.name.endsWith(".rho")) onFile(join(dir, entry.name));
    } else if (entry.isDirectory()) {
      walkRhoFiles(join(dir, entry.name), onFile);
    }
  }
}

/** The .rho files directly in `dir`, in readdir order (an unreadable dir yields none). */
function listRhoFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((entry) => entry.endsWith(".rho"));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// The auto-import name index: the dependency tier's enumeration, built once
// per dependency-tree version and consulted by prefix per completion request.
// ---------------------------------------------------------------------------

/** One dependency-routed unit the index holds, in walk order. */
interface AutoImportIndexedFile {
  absolute: string;
  /** The routed import path the completion offers (`dep.name/…`). */
  routed: string;
  /** The file's own mtime when the index recorded it. */
  mtimeMs: number;
}

/**
 * The pub-export name index over a dependency tier. `dirs` is the version
 * stamp: every walked directory's mtime at build time — a file added,
 * removed or renamed moves its containing directory's mtime, so one
 * statSync per known directory per request detects every structural change.
 * A content-only edit moves only the file's mtime, which the request's
 * routed-file check catches; the surfaced names, kinds and details always
 * come from the routed file's current parse, so the index routes and the
 * mtime-keyed parse cache answers.
 */
interface AutoImportIndex {
  dirs: Map<string, number>;
  files: AutoImportIndexedFile[];
  /** Lowercased export name -> indices into `files`, ascending (walk order). */
  byName: Map<string, number[]>;
}

/** The per-scope-set indexes; the key is the dependency table's identity. */
const autoImportIndexes = new Map<string, AutoImportIndex>();

/** The key one dependency table's index rides: names and roots in order. */
function autoImportIndexKey(deps: readonly ProjectDependency[]): string {
  return deps.map((dep) => `${dep.name}\u0000${dep.root}`).join("\u0001");
}

/**
 * The index for a dependency table, built on first use and re-used until a
 * stamp check or a routed-file edit says the tree moved. The walk mirrors
 * `walkRhoFiles` exactly (readdir order, symlinks skipped, an unreadable
 * directory contributes nothing), so the file order — and therefore the
 * candidate order the prefix routes into — is the walk's own.
 */
function autoImportIndexFor(deps: readonly ProjectDependency[]): AutoImportIndex {
  const key = autoImportIndexKey(deps);
  const cached = autoImportIndexes.get(key);
  if (cached !== undefined && autoImportIndexFresh(cached)) return cached;
  const index = autoImportIndexBuild(deps);
  if (autoImportIndexes.size >= 8) {
    // Bound the table the same way the parse cache bounds itself: the oldest
    // scope set drops when a workspace keeps opening fresh ones.
    const oldest = autoImportIndexes.keys().next();
    if (!oldest.done) autoImportIndexes.delete(oldest.value);
  }
  autoImportIndexes.set(key, index);
  return index;
}

/** Discard a scope set's index outright: the caller re-routes mid-request. */
function autoImportIndexRebuild(deps: readonly ProjectDependency[]): void {
  autoImportIndexes.set(autoImportIndexKey(deps), autoImportIndexBuild(deps));
}

/** True when every walked directory's mtime still reads as recorded. */
function autoImportIndexFresh(index: AutoImportIndex): boolean {
  for (const [dir, mtimeMs] of index.dirs) {
    let now: number;
    try {
      now = statSync(dir).mtimeMs;
    } catch {
      return false;
    }
    if (now !== mtimeMs) return false;
  }
  return true;
}

/** Build the index over one dependency table, roots walked in manifest order. */
function autoImportIndexBuild(deps: readonly ProjectDependency[]): AutoImportIndex {
  const dirs = new Map<string, number>();
  const files: AutoImportIndexedFile[] = [];
  const byName = new Map<string, number[]>();
  const walk = (dep: ProjectDependency, dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    try {
      dirs.set(dir, statSync(dir).mtimeMs);
    } catch {
      // An unreadable directory cannot be stamped; its files were not read
      // either, and the next request's walk skips it again.
      return;
    }
    for (const entry of entries) {
      if (entry.isFile()) {
        if (!entry.name.endsWith(".rho")) continue;
        const absolute = join(dir, entry.name);
        let mtimeMs: number;
        try {
          mtimeMs = statSync(absolute).mtimeMs;
        } catch {
          continue;
        }
        files.push({
          absolute,
          routed: importPathOf(`${dep.name}/${relative(dep.root, absolute).split("\\").join("/")}`),
          mtimeMs,
        });
        const parsed = cachedFileExports(absolute);
        if (parsed === undefined) continue;
        const at = files.length - 1;
        for (const exp of parsed.exports) {
          const key = exp.name.toLowerCase();
          const indices = byName.get(key);
          if (indices === undefined) byName.set(key, [at]);
          else indices.push(at);
        }
      } else if (entry.isDirectory()) {
        walk(dep, join(dir, entry.name));
      }
    }
  };
  for (const dep of deps) walk(dep, dep.root);
  return { dirs, files, byName };
}

/**
 * The directory module one entry path names: the entry first, then its
 * sibling units sorted, then each sub-module's tree (a subdirectory holding
 * its own `mod.rho` recurses) — the whole merged namespace, the `*.test.rho`
 * drivers excluded, the enclosing entries above the probe's own directory
 * left out (a sub-module import answers the enclosing namespace minus the
 * entries above it). `undefined` when the entry cannot be read. Reads go
 * through the mtime-keyed project file cache, exactly like the resolver.
 */
function directoryModuleFiles(
  entryPath: string,
  onServe?: (path: string, mtimeMs: number, fromCache: boolean) => void,
): Array<{ path: string; source: string }> | undefined {
  const entry = readProjectFile(entryPath, onServe);
  if (entry === undefined) return undefined;
  const files: Array<{ path: string; source: string }> = [
    { path: entryPath.split(sep).join("/"), source: entry.text },
  ];
  const probeDir = dirname(entryPath);
  let top = probeDir;
  for (;;) {
    const parent = dirname(top);
    if (parent === top || !existsSync(resolvePath(parent, "mod.rho"))) break;
    top = parent;
  }
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of entries) {
      const child = resolvePath(dir, item.name);
      if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
        if (item.name === "mod.rho" && (dir === top || child === entryPath)) continue;
        const sibling = readProjectFile(child, onServe);
        if (sibling !== undefined) {
          files.push({ path: child.split(sep).join("/"), source: sibling.text });
        }
      } else if (item.isDirectory() && existsSync(resolvePath(child, "mod.rho"))) {
        walk(child);
      }
    }
  };
  walk(top);
  return files;
}

/** One parsed pub export of a project file, as completions name it. */
interface ExportEntry {
  name: string;
  kind: "fn" | "const" | "struct" | "enum" | "trait";
  /** The declaration name's span in the file's own coordinates (workspace symbols). */
  span: { start: number; end: number };
  detail?: string;
}

/** One top-level declaration of a project file, as workspace symbols name it. */
interface SymbolEntry {
  name: string;
  kind: number;
  /** The declaration name's span in the file's own coordinates. */
  span: { start: number; end: number };
}

/**
 * One pub impl method of a project file, as workspace symbols name it: the
 * unit's method surface. A method rides no import (it needs a receiver), so
 * completions' auto-imports never list it — this list is workspace symbols'
 * alone.
 */
interface MethodEntry {
  name: string;
  /** The method name's span in the file's own coordinates. */
  span: { start: number; end: number };
}

/**
 * The parsed surface of one project file: its pub exports (completions'
 * auto-imports), every top-level declaration (workspace symbols), and its
 * pub impl methods (workspace symbols' dependency half), from one parse. An
 * unparseable file exports nothing and declares nothing.
 */
interface ParsedFile {
  source: string;
  exports: ExportEntry[];
  symbols: SymbolEntry[];
  methods: MethodEntry[];
}

const symbolKindOfDecl = (kind: string): number =>
  kind === "fn" ? SymbolKind.Function : kind === "const" ? SymbolKind.Constant : kind === "struct" ? SymbolKind.Struct : kind === "enum" ? SymbolKind.Enum : SymbolKind.Interface;

function parseFileSurface(source: string): ParsedFile {
  const parsed: ParsedFile = { source, exports: [], symbols: [], methods: [] };
  let module;
  try {
    module = parse(source).module;
  } catch {
    return parsed;
  }
  for (const item of module.items) {
    // The impl blocks' pub methods: the file's method surface. An impl block
    // itself names a trait and a type, not one identifier, so it lists no
    // export and no top-level symbol — only its pub methods do (and they
    // stay out of `exports`: a method needs a receiver, so no import can
    // name it).
    if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        if (!method.isPub || method.name === "<error>") continue;
        parsed.methods.push({
          name: method.name,
          span: { start: method.nameSpan.start, end: method.nameSpan.end },
        });
      }
      continue;
    }
    if (
      item.kind !== "FnDecl" &&
      item.kind !== "ConstDecl" &&
      item.kind !== "StructDecl" &&
      item.kind !== "EnumDecl" &&
      item.kind !== "TraitDecl"
    ) {
      continue;
    }
    const kind: ExportEntry["kind"] =
      item.kind === "FnDecl"
        ? "fn"
        : item.kind === "ConstDecl"
          ? "const"
          : item.kind === "StructDecl"
            ? "struct"
            : item.kind === "EnumDecl"
              ? "enum"
              : "trait";
    parsed.symbols.push({ name: item.name, kind: symbolKindOfDecl(kind), span: item.nameSpan });
    if (!item.isPub || item.name === "<error>") continue;
    const sig =
      item.kind === "FnDecl"
        ? formatFnSignature(item)
        : item.kind === "ConstDecl"
          ? constDeclSignature(item, source)
          : item.kind === "StructDecl"
            ? formatStructDecl(item)
            : item.kind === "EnumDecl"
              ? formatEnumDecl(item)
              : formatTraitDecl(item);
    parsed.exports.push({
      name: item.name,
      kind,
      span: { start: item.nameSpan.start, end: item.nameSpan.end },
      ...(sig !== undefined ? { detail: sig } : {}),
    });
  }
  return parsed;
}

/**
 * The parsed surface of one project file, cached by its mtime: completion
 * requests arrive per keystroke, and a file that has not changed on disk
 * must not be re-parsed each time. An unreadable file answers undefined.
 */
function cachedFileExports(absolutePath: string): ParsedFile | undefined {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(absolutePath).mtimeMs;
  } catch {
    parsedFileCache.delete(absolutePath);
    return undefined;
  }
  const cached = parsedFileCache.get(absolutePath);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.parsed;
  let parsed: ParsedFile | undefined;
  try {
    parsed = parseFileSurface(readFileSync(absolutePath, "utf8"));
  } catch {
    parsedFileCache.delete(absolutePath);
    return undefined;
  }
  parsedFileCache.set(absolutePath, { mtimeMs, parsed });
  if (parsedFileCache.size > 256) {
    // Bound the cache: drop the oldest entries when a big project blew past it.
    const oldest = parsedFileCache.keys().next();
    if (!oldest.done) parsedFileCache.delete(oldest.value);
  }
  return parsed;
}

const parsedFileCache = new Map<string, { mtimeMs: number; parsed: ParsedFile }>();

/**
 * The .rho files that could import the file at `filePath` and so name its
 * pub items through it: the same directory's files, plus — when the file
 * belongs to a project — the rest of that project's tree. Candidates are
 * pre-filtered to files whose import lines could name the file's stem (a
 * real importer must carry the import line — a transitive import never
 * makes the module's items qualified-accessible — and the stem decides the
 * module name wherever the file sits): `import "text"`, `import
 * "std/text"`, `import "sub/text"` all match, `mytext.rho` never does.
 * The definitive test (does the candidate's project actually load this
 * file?) is the caller's project check; the filter only keeps a doc-comment
 * mention from paying for one.
 */
function reverseImporterCandidates(filePath: string, stem: string): string[] {
  const dir = dirname(filePath);
  const seen = new Set<string>([resolvePath(filePath)]);
  const candidates: string[] = [];
  const escaped = stem.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The import line is the pre-filter (it only cheap-skips files, and the
  // definitive test stays the caller's project load).
  const importLine = new RegExp(`import\\s+"(?:[^"\\\\/]+/)*${escaped}(\\.rho)?"`);
  const consider = (absolute: string): void => {
    const resolved = resolvePath(absolute);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    let source: string;
    try {
      source = readFileSync(resolved, "utf8");
    } catch {
      return;
    }
    if (importLine.test(source)) candidates.push(resolved);
  };
  for (const entry of listRhoFiles(dir)) {
    consider(join(dir, entry));
  }
  const scopes = projectScopesFor(filePath);
  if (scopes !== null && scopes.length > 0) {
    walkRhoFiles(scopes[0]!.dir, consider);
  }
  return candidates;
}

/**
 * The .rho file set of the project `filePath` belongs to: the document's own
 * directory and, when a manifest scopes it, the whole project tree under the
 * first scope's root. Resolved absolute paths, the document itself included
 * (the caller filters what it has already covered).
 */
function projectIndexFiles(filePath: string): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  const consider = (absolute: string): void => {
    const resolved = resolvePath(absolute);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    files.push(resolved);
  };
  const dir = dirname(filePath);
  for (const entry of listRhoFiles(dir)) {
    consider(join(dir, entry));
  }
  const scopes = projectScopesFor(filePath);
  if (scopes !== null && scopes.length > 0) {
    walkRhoFiles(scopes[0]!.dir, consider);
  }
  return files;
}

/** Whether `source` pub-declares `name` (a fn, const, struct, enum or trait). */
function fileExportsName(source: string, name: string): boolean {
  try {
    const module = parse(source).module;
    for (const item of module.items) {
      if (
        (item.kind === "FnDecl" ||
          item.kind === "ConstDecl" ||
          item.kind === "StructDecl" ||
          item.kind === "EnumDecl" ||
          item.kind === "TraitDecl") &&
        item.isPub &&
        item.name === name
      ) {
        return true;
      }
    }
  } catch {
    // An unparseable sibling exports nothing.
  }
  return false;
}
