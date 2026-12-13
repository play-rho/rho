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
  tokenize,
  type Diagnostic,
  type ProjectModuleInfo,
  type Span,
} from "@play-rho/compiler";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { dependencyScopesFor } from "./manifest.js";
import {
  applyContentChanges,
  collectProjectReferences,
  collectVisibleLocals,
  completionsAt,
  createAnalysisDoc,
  defaultStaticCompletions,
  diagnosticToLsp,
  documentHighlightsAt,
  documentSymbolsOf,
  findAstContext,
  findEnclosingFn,
  findEnumDecl,
  findFnDecl,
  findStructDecl,
  findTokenAtOffset,
  findTraitDecl,
  hoverAt,
  positionToOffset,
  resolveRenameTargetAt,
  spanContains,
  spanToRange,
  validateRenameName,
  type AstContext,
  type AnalysisDoc,
  type CompletionItem,
  type DocumentHighlight,
  type DocumentSymbol,
  type Hover,
  type LspLocation,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type ProjectTables,
  type PublishDiagnosticsParams,
  type RenameTarget,
} from "./analysis.js";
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
// from the server module, as it did before the analysis split.
export {
  applyContentChanges,
  completionsAt,
  createAnalysisDoc,
  defaultStaticCompletions,
  diagnosticToLsp,
  documentHighlightsAt,
  documentSymbolsOf,
  hoverAt,
  positionToOffset,
  spanToRange,
} from "./analysis.js";
export type {
  AnalysisCompiler,
  AnalysisDoc,
  BuiltinFunctionInfo,
  BuiltinTypeInfo,
  CompletionItem,
  DocumentHighlight,
  DocumentSymbol,
  Hover,
  LspDiagnostic,
  LspLocation,
  LspPosition,
  LspRange,
  LspTextEdit,
  MarkupContent,
  ProjectTables,
  PublishDiagnosticsParams,
  RenameTarget,
} from "./analysis.js";
export {
  CompletionItemKind,
  DiagnosticSeverity,
  DocumentHighlightKind,
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_TYPES,
  RHO_KEYWORDS,
  SymbolKind,
} from "./analysis.js";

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
    documentFormattingProvider: true;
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

interface DocumentFormattingParams {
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
type ImportResolver = (path: string, importingFile: string) => string | null;

/**
 * Best-effort disk resolver for one open document: imports resolve relative
 * to the importing file's directory; an unreadable file resolves to null and
 * surfaces as a diagnostic on the import line.
 */
function diskResolverFor(): ImportResolver {
  return (path, importingFile) => {
    if (importingFile === "<root>") return null;
    const baseDir = dirname(resolvePath(importingFile));
    try {
      return readFileSync(resolvePath(baseDir, path), "utf8");
    } catch {
      return null;
    }
  };
}

/** The module name behind an import path: the file's stem (project.ts rule). */
function importStem(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return base.endsWith(".rho") ? base.slice(0, -".rho".length) : base;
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

// ---------------------------------------------------------------------------
// LSP Server Implementation
// ---------------------------------------------------------------------------

export interface LspServerOptions {
  sendNotification: (method: string, params?: unknown) => void;
  onExit?: (exitCode: number) => void;
}

export class LspServer {
  private readonly documents = new Map<string, DocumentState>();
  private readonly sendNotification: (method: string, params?: unknown) => void;
  private readonly onExit: ((exitCode: number) => void) | undefined;
  private shutdownRequested = false;

  constructor(options: LspServerOptions) {
    this.sendNotification = options.sendNotification;
    this.onExit = options.onExit;
  }

  /**
   * Dispatch an incoming JSON-RPC 2.0 message and return a response if it was
   * a request (notifications return undefined).
   */
  handleMessage(message: JsonRpcMessage): JsonRpcResponse | undefined {
    if (isJsonRpcRequest(message)) {
      return this.handleRequest(message);
    }
    if (isJsonRpcNotification(message)) {
      this.handleNotification(message);
      return undefined;
    }
    return undefined;
  }

  getDocument(uri: string): DocumentState | undefined {
    return this.documents.get(uri);
  }

  private handleRequest(request: JsonRpcRequest): JsonRpcResponse {
    try {
      switch (request.method) {
        case "initialize":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onInitialize(),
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
        case "textDocument/formatting":
          return {
            jsonrpc: "2.0",
            id: request.id,
            result: this.onFormatting(
              request.params as DocumentFormattingParams,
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
          return;
        case "exit":
          this.onExit?.(this.shutdownRequested ? 0 : 1);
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
        default:
          // Ignore unknown notifications (e.g. $/cancelRequest, $/setTrace) per LSP spec.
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

  private onInitialize(): InitializeResult {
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
        documentFormattingProvider: true,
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
    let published: Diagnostic[];
    const filePath = uriToFilePath(uri);

    // Multi-file analysis, best-effort: when the document is a real file,
    // its imports resolve from disk and the whole project is checked. The
    // manifest's `[dependencies]` join the search (dependencyScopesFor walks
    // the manifests the way the CLI does; a manifest beyond the reader's
    // subset resolves nothing extra — the build reports it). The open file's
    // own diagnostics publish here; a problem inside an imported module
    // surfaces on the import line that pulled it in. A missing import file
    // is already a diagnostic on its import line.
    let project: ProjectTables | undefined;
    if (filePath !== null) {
      try {
        const scopes = dependencyScopesFor(filePath);
        const projectCheck = checkProject(text, {
          path: filePath,
          resolve: diskResolverFor(),
          ...(scopes !== null && scopes.length > 0 ? { scopes } : {}),
        });
        published = projectCheck.diagnostics.filter(
          (d) => d.file === undefined || d.file === filePath,
        );
        const imported = projectCheck.diagnostics.filter(
          (d) => d.file !== undefined && d.file !== filePath,
        );
        for (const d of imported) {
          const { module } = locateDiagnostic(d, projectCheck.modules);
          if (module.rootImportSpan === undefined) continue;
          const remapped: Diagnostic = {
            severity: d.severity,
            message: `${module.path}: ${d.message}`,
            start: module.rootImportSpan.start,
            end: module.rootImportSpan.end,
          };
          if (d.code !== undefined) remapped.code = d.code;
          published.push(remapped);
        }
        project = {
          modules: projectCheck.modules,
          functions: projectCheck.check.functions,
          ctx: projectCheck.check.ctx,
        };
      } catch {
        published = [];
      }
    } else {
      published = [];
    }

    // The single-file analysis keeps powering hover, go-to-definition,
    // completion and document symbols exactly as before (project type maps
    // are keyed by the merged module's nodes). Its "imports are a single
    // file" rejection is never published; the project check decides.
    const state: DocumentState = {
      uri,
      version,
      ...createAnalysisDoc({ tokenize, check, parse }, text),
    };
    if (project !== undefined) state.project = project;
    if (published.length === 0 && project === undefined) {
      published = state.diagnostics;
    }

    this.documents.set(uri, state);
    const params: PublishDiagnosticsParams = {
      uri,
      diagnostics: published.map((d) => diagnosticToLsp(text, d)),
    };
    this.sendNotification("textDocument/publishDiagnostics", params);
  }

  private onDidOpen(params: DidOpenTextDocumentParams | undefined): void {
    if (params?.textDocument === undefined) return;
    const { uri, version, text } = params.textDocument;
    this.analyzeAndPublish(uri, version, text);
  }

  private onDidChange(params: DidChangeTextDocumentParams | undefined): void {
    if (params?.textDocument === undefined) return;
    const { uri, version } = params.textDocument;
    const existing = this.documents.get(uri);
    const baseText = existing?.text ?? "";
    const updatedText = applyContentChanges(
      baseText,
      params.contentChanges ?? [],
    );
    this.analyzeAndPublish(uri, version, updatedText);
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
    this.documents.delete(uri);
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

    const word = token.text;

    // On an `import "vec.rho";` declaration (the keyword or the path
    // string): the imported file itself. An import that did not resolve
    // from disk has no target — null, like its diagnostic stays on the line.
    for (const item of doc.module.items) {
      if (item.kind === "ImportDecl" && spanContains(item.span, offset)) {
        const module = this.importedModule(doc, importStem(item.path));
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
      const locals = collectVisibleLocals(enclosingFn, offset, doc.analysis);
      const local = locals.get(word);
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

    return null;
  }

  private definitionFromContext(
    doc: DocumentState,
    ctx: AstContext,
    word: string,
  ): LspLocation | null {
    switch (ctx.kind) {
      case "type": {
        // A qualified type (`vec::Vec3`, `dyn vec::Shape`): the module
        // segment opens the imported file, the item lands on its declaration
        // there. A qualified name never falls back to same-file lookup, so a
        // local type of the same name cannot shadow the import.
        if (ctx.name.includes("::")) {
          const parts = ctx.name.split("::");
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
          if (field !== undefined) {
            return { uri: doc.uri, range: spanToRange(doc.text, field.nameSpan) };
          }
        }
        return null;
      }
      case "structLitName": {
        // Qualified struct literal (`vec::Vec3 { ... }`): same targets as a
        // qualified type.
        if (ctx.structName.includes("::")) {
          const parts = ctx.structName.split("::");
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
        if (field !== undefined) {
          return { uri: doc.uri, range: spanToRange(doc.text, field.nameSpan) };
        }
        return null;
      }
      case "path": {
        const seg0 = ctx.expr.segments[0];
        const seg1 = ctx.expr.segments[1];
        if (seg0 !== undefined && ctx.expr.segments.length >= 2 && ctx.expr.segments.length <= 3) {
          // Module-qualified (`vec::make`, `vec::Vec3`, `vec::Color::Red`):
          // the module segment opens the imported file, the item and the
          // variant land on their declarations there.
          if (this.importedModule(doc, seg0) !== undefined) {
            if (word === seg0) {
              return this.locationForImportedModule(doc, seg0);
            }
            if (ctx.expr.segments.length === 3 && word === ctx.expr.segments[2]) {
              return this.locationForImportedVariant(doc, seg0, seg1!, ctx.expr.segments[2]!);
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
        // Qualified pattern (`vec::Color::Red`): the enumName arrives
        // pre-joined as `vec::Color`.
        if (ctx.pat.enumName !== undefined && ctx.pat.enumName.includes("::")) {
          const parts = ctx.pat.enumName.split("::");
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
   * The declaration of an imported item (`vec::Vec3`, `vec::make`,
   * `vec::Shape`) inside the target module's own file. The project rewrite
   * mangles each module's top-level names into `module::item`, and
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
    const module = this.importedModule(doc, moduleName);
    if (module === undefined) return null;
    const qualified = `${moduleName}::${itemName}`;
    for (const item of module.ast.items) {
      if (
        (item.kind === "FnDecl" ||
          item.kind === "StructDecl" ||
          item.kind === "EnumDecl" ||
          item.kind === "TraitDecl") &&
        item.name === qualified
      ) {
        return this.locationInModule(module, item.nameSpan);
      }
    }
    return null;
  }

  /** The declaration of an imported enum variant (`vec::Color::Red`). */
  private locationForImportedVariant(
    doc: DocumentState,
    moduleName: string,
    itemName: string,
    variantName: string,
  ): LspLocation | null {
    const module = this.importedModule(doc, moduleName);
    if (module === undefined) return null;
    const qualified = `${moduleName}::${itemName}`;
    for (const item of module.ast.items) {
      if (item.kind === "EnumDecl" && item.name === qualified) {
        const variant = item.variants.find((v) => v.name === variantName);
        if (variant !== undefined) {
          return this.locationInModule(module, variant.nameSpan);
        }
      }
    }
    return null;
  }

  /** The import of module `name` in the open document, when resolved. */
  private importedModule(doc: DocumentState, name: string): ProjectModuleInfo | undefined {
    const project = doc.project;
    if (project === undefined) return undefined;
    const root = project.modules[0];
    if (root === undefined) return undefined;
    return root.imports.some((imp) => imp.module === name)
      ? project.modules.find((m) => m.name === name)
      : undefined;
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
    return completionsAt(doc, params.position);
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
   * Whether the position is on a renamable symbol, and where its name is.
   * Null means the client should not even offer a rename box there. For a
   * symbol declared in an imported module, the range is the occurrence in
   * the open document (the only coordinates the client can show); the
   * placeholder is the declaration's own name.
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
   * The rename of the symbol at the position, across the project's files:
   * renaming a function, struct, enum, variant or trait of an imported
   * module edits its declaration, the uses inside the declaring file, and
   * every qualified use in the files that import it (a symbol of the open
   * document renames exactly this document, since no other file can name
   * root items). Returns null when the position is not renamable, and the
   * reason as a plain message when the new name itself is unusable (the
   * request case turns that into INVALID_PARAMS).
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
    const editsByModule = new Map<number, LspTextEdit[]>();
    for (const ref of collectProjectReferences(tokenize, doc, target, true)) {
      const module = doc.project?.modules[ref.moduleIndex];
      if (module === undefined) continue;
      const edits = editsByModule.get(ref.moduleIndex) ?? [];
      edits.push({
        range: spanToRange(module.source, ref.span),
        newText: params.newName,
      });
      editsByModule.set(ref.moduleIndex, edits);
    }
    const documentChanges = [...editsByModule.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([moduleIndex, edits]) => {
        const module = doc.project!.modules[moduleIndex]!;
        return moduleIndex === 0
          ? { textDocument: { uri: doc.uri, version: doc.version }, edits }
          : { textDocument: { uri: filePathToUri(module.path) }, edits };
      });
    return { documentChanges };
  }

  /**
   * Every reference to the symbol at the position across the project's
   * files, each in its own file's coordinates, in file order then source
   * order. The declaration itself is only included when the client asks for
   * it.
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
    return collectProjectReferences(tokenize, doc, target, includeDeclaration).map(
      (ref) => {
        const module = doc.project?.modules[ref.moduleIndex];
        return {
          uri: ref.moduleIndex === 0 || module === undefined ? doc.uri : filePathToUri(module.path),
          range: spanToRange(
            ref.moduleIndex === 0 || module === undefined ? doc.text : module.source,
            ref.span,
          ),
        };
      },
    );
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
}
