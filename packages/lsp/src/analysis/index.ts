/**
 * Pure language analysis for rho: diagnostics, lexical scopes, hover,
 * completion, document symbols, highlights, rename and references over a
 * single source text — plus, when the server attaches the merged project
 * tables, rename and references that reach into the imported modules' files.
 *
 * This module is the Node-free half of the language server. It never touches
 * `fs`/`path`/`child_process`, and the compiler's machinery is passed in
 * rather than imported: the analysis calls the compiler through the injected
 * `AnalysisCompiler` api, so a browser bundle that includes this module (the
 * playground imports it) pulls none of the compiler's passes along. The
 * runtime imports from `@play-rho/compiler` are pure-data subpaths, each
 * with zero imports of its own, so they add data, not code: `builtins-doc`
 * (the builtin tables shared with `rho doc --builtins` and the website's API
 * reference) and `diagnostics` (the diagnostic registry, whose rows carry
 * the errors-page URL every published diagnostic links to). The LSP server
 * passes the real compiler module in; the playground passes the lazily
 * loaded `CompilerApi`.
 *
 * Positions are LSP 3.17 style: 0-based `line`/`character` pairs. Spans are
 * the compiler's half-open 0-based offsets. `spanToRange` and
 * `positionToOffset` translate between the two.
  *
 * The module is a directory of successors, one per feature seam, assembled
 * back into this one surface by ./index.ts: doc (the document core, protocol
 * shapes and shared helpers), compiler-types (the AST aliases), locals and
 * visibility-index (scopes), hover, completion and dot-completions,
 * signature-help, symbols, rename, highlights, semantic-tokens,
 * selection-ranges, lints, inlays, fixes, imports, refactors and calls.
 */

export type { AnalysisCompiler } from "./compiler-types.js";
export type { Span } from "./compiler-types.js";
export {
  applyContentChanges,
  comparePositions,
  CompletionItemKind,
  createAnalysisDoc,
  DiagnosticSeverity,
  diagnosticToLsp,
  ensureSelectionInsideRange,
  formatEnumDecl,
  formatExternSignature,
  formatFnDetail,
  formatFnSignature,
  formatRhoType,
  formatStructDecl,
  formatTypeExpr,
  formatVariantSignature,
  isIdentCharCode,
  lineColAt,
  positionToOffset,
  RHO_KEYWORDS,
  rhoMarkdown,
  spanContains,
  spanContainsInclusive,
  spanToRange,
  SymbolKind,
  type AnalysisDoc,
  type AnalysisDocOptions,
  type AutoImportCandidate,
  type CompletionItem,
  type DocumentSymbol,
  type Hover,
  type LspDiagnostic,
  type LspLocation,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type MarkupContent,
  type ProjectTables,
  type PublishDiagnosticsParams,
  type TextDocumentContentChangeEvent,
} from "./doc.js";
export {
  collectVisibleLocalsWalk,
  constDeclSignature,
  findAstContextWalk,
  findConstDecl,
  findEnclosingFnWalk,
  findEnumDecl,
  findExternDecl,
  findFnDecl,
  findIdentBeforeOffset,
  findStructDecl,
  findTokenAtOffset,
  findTraitDecl,
  formatTraitDecl,
  identifierPrefixAt,
  ownGenericParamAt,
  signatureForFnDecl,
  type AstContext,
  type LocalBinding,
  type OwnGenericParam,
} from "./locals.js";
export {
  collectVisibleLocals,
  findAstContext,
  findEnclosingFn,
  resolveEnumDefByName,
  resolveStructDefByName,
  visibleLocalAt,
} from "./visibility-index.js";
export { fnHoverLines, hoverAt } from "./hover.js";
export {
  completionsAt,
  defaultStaticCompletions,
  externModulePrefixAt,
  importPathPrefixAt,
} from "./completion.js";
export { baseTypeName, projectModuleCompletions, type DotRepairHook } from "./dot-completions.js";
export {
  builtinMethodsOfTypeName,
  calleeBeforeParen,
  enclosingCallArg,
  paramsOfLabel,
  signatureHelpAt,
  signatureOf,
  type SignatureHelp,
  type SignatureInformation,
  type SignatureParameter,
} from "./signature-help.js";
export {
  documentSymbolsOf,
  foldingRangesOf,
  symbolQueryMatches,
  workspaceSymbolsOf,
  type FoldingRange,
  type WorkspaceSymbolEntry,
} from "./symbols.js";
export {
  collectProjectReferences,
  collectReferences,
  interpIdentSpanAt,
  methodTargetOfFieldAccess,
  plainPathSegments,
  projectDeclNameSpan,
  renameEditsAt,
  resolveRenameTargetAt,
  validateRenameName,
  type ProjectReference,
  type RenameTarget,
  type RenameTargetKind,
} from "./rename.js";
export {
  DocumentHighlightKind,
  documentHighlightsAt,
  type DocumentHighlight,
} from "./highlights.js";
export {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  semanticTokensOf,
  type SemanticTokenSpan,
} from "./semantic-tokens.js";
export { selectionRangesAt, type SelectionRangeEntry } from "./selection-ranges.js";
export {
  CAMELCASE_LINT_CODE,
  camelCaseLint,
  CYCLE_LINT_CODE,
  DISCARDED_RESULT_LINT_CODE,
  FLOAT_EQUALITY_LINT_CODE,
  isLintDiagnostic,
  LSP_LINT_CODES,
} from "./lints.js";
export {
  INLAY_HINT_KIND_PARAMETER,
  INLAY_HINT_KIND_TYPE,
  inlayHintToWire,
  inlayHintsOf,
  type InlayHint,
  type InlayHintParams,
  type WireInlayHint,
} from "./inlays.js";
export { closestCandidate, quickFixesFor, type QuickFix } from "./fixes.js";
export {
  implementMissingMethodsFix,
  importDeclsOf,
  importInsertionEdit,
  organizeImportsOf,
  type DocImportDecl,
  type ImportAddition,
  type MissingMethodsFix,
} from "./imports.js";
export {
  extractFunctionAction,
  extractVariableAction,
  inlineVariableAction,
  type ExtractFunctionEdit,
  type ExtractVariableEdit,
  type InlineVariableEdit,
} from "./refactors.js";
export {
  implementationsOf,
  incomingCallGroups,
  outgoingCallGroups,
  prepareCallHierarchyAt,
  type CallHierarchyCallGroup,
  type CallHierarchyIncomingCall,
  type CallHierarchyItem,
  type CallHierarchyOutgoingCall,
  type CallHierarchySymbol,
  type TraitImplSite,
} from "./calls.js";
export {
  RHO_BUILTIN_TYPES,
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_METHODS,
  RHO_BUILTIN_CONSTRUCTORS,
  builtinMethodsOf,
  builtinConstructorsOf,
  hasConstructorSugar,
  resolveMethodDocumentation,
} from "./doc.js";
export type {
  BuiltinTypeInfo,
  BuiltinFunctionInfo,
  BuiltinMethodSpec,
  BuiltinTypeDoc,
  BuiltinConstructorSpec,
  ResolvedBuiltinConstructor,
  ResolvedBuiltinMethod,
} from "./doc.js";
