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
 */

import type * as Compiler from "@play-rho/compiler";
import { errorsUrl, registryEntry } from "@play-rho/compiler/diagnostics";

// The AST and checker types this module works on, all type-only: nothing in
// this file references the compiler at run time (see the file header).
type AssignStmt = Compiler.AssignStmt;
type BinaryExpr = Compiler.BinaryExpr;
type BlockExpr = Compiler.BlockExpr;
type CallExpr = Compiler.CallExpr;
type CheckResult = Compiler.CheckResult;
type CommentToken = Compiler.CommentToken;
type ConstDecl = Compiler.ConstDecl;
type Diagnostic = Compiler.Diagnostic;
type DestructurePattern = Compiler.DestructurePattern;
type EnumDecl = Compiler.EnumDecl;
type EnumDef = Compiler.EnumDef;
type EnumVariant = Compiler.EnumVariant;
type Expr = Compiler.Expr;
type ExprStmt = Compiler.ExprStmt;
type ExternDecl = Compiler.ExternDecl;
type FnDecl = Compiler.FnDecl;
type IfExpr = Compiler.IfExpr;
type SliceExpr = Compiler.SliceExpr;
type ForStmt = Compiler.ForStmt;
type FnSignature = Compiler.FnSignature;
type IdentExpr = Compiler.IdentExpr;
type ImplDecl = Compiler.ImplDecl;
type LetStmt = Compiler.LetStmt;
type Module = Compiler.Module;
type Param = Compiler.Param;
type PathExpr = Compiler.PathExpr;
type Pattern = Compiler.Pattern;
type ProjectModuleInfo = Compiler.ProjectModuleInfo;
type RhoType = Compiler.RhoType;
type Span = Compiler.Span;
type Stmt = Compiler.Stmt;
type StructDecl = Compiler.StructDecl;
type StructDef = Compiler.StructDef;
type StructField = Compiler.StructField;
type Token = Compiler.Token;
type TraitDecl = Compiler.TraitDecl;
type TraitMethodSig = Compiler.TraitMethodSig;
type TypeExpr = Compiler.TypeExpr;
type TypeParamBound = Compiler.TypeParamBound;
type VariantLayout = Compiler.VariantLayout;
type VariantPat = Compiler.VariantPat;

/** The compiler's half-open source offset pair, re-exported for the service APIs. */
export type { Span };

/**
 * The compiler functions the analysis needs at run time. Everything else in
 * this module works on the materialized AST and check tables only.
 */
export type AnalysisCompiler = Pick<typeof Compiler, "tokenize" | "check" | "parse" | "scanComments">;

/** Multi-file tables the server attaches when the document's imports resolved from disk. */
export interface ProjectTables {
  modules: Compiler.ProjectModuleInfo[];
  functions: Map<string, Compiler.FnSignature>;
  /**
   * The merged program's overload sets: set name -> every member's signature,
   * in declaration order (see `CheckResult.overloads`). Qualified set names
   * (`mod.f`) appear here just as they appear in `functions`.
   */
  overloads: Map<string, readonly Compiler.FnSignature[]>;
  /**
   * The merged program's top-level constants by merged name (`mod.NAME`):
   * qualified hover and module-member completion answer from it.
   */
  consts: Map<string, Compiler.ConstDef>;
  ctx: Compiler.CheckResult["ctx"];
}

/**
 * The analyzed state of one source text: tokens, the AST, the checker's
 * tables (when the program type-checked far enough) and the diagnostics.
 * Everything the hover, completion and outline queries need is here.
 */
export interface AnalysisDoc {
  text: string;
  tokens: Token[];
  /** The comments the lexer skipped, in source order (semantic tokens need them). */
  comments: CommentToken[];
  module: Module;
  analysis?: CheckResult;
  diagnostics: Diagnostic[];
  /** Present only in the LSP server, when imports resolved from a real file. */
  project?: ProjectTables;
}

/** Options the per-document analysis accepts: how imports resolve. */
export interface AnalysisDocOptions {
  /**
   * The import resolver the check runs with, the same one the server's
   * project check uses. When set, the checker resolves the document's
   * imports and the analysis tables carry the merged program's types — a
   * binding initialized from an imported call hovers with its real type,
   * and an imported impl's methods complete and hover. The module is the
   * merge of the root file's own AST and every loaded import: root-file
   * nodes keep their file coordinates, imported nodes carry composite
   * spans past the root text's end, so every cursor-anchored walk
   * (`findAstContext`, the scope walks) only ever matches root-file nodes,
   * while the name-keyed tables (`typeOf`, `localTypes`, `functions`) hit
   * for both.
   */
  resolve?: (path: string, importingFile: string) => string | null;
  /**
   * The root file's display path: the `importingFile` the resolver is called
   * with for the document's own imports (the disk resolver answers null for
   * a root it cannot anchor — without a path the imports never resolve).
   */
  path?: string;
  /**
   * The dependency scopes the project walk resolves imports against (the
   * manifest chain's `[dependencies]` plus the builtin `std`): a std import
   * resolves to an absolute candidate under the std root only when its
   * scope is present — without one it resolves as a relative path and finds
   * nothing.
   */
  scopes?: Compiler.ProjectScope[];
  /** The std/dependency unit names the forgotten-import diagnostic reads. */
  dependencyUnits?: ReadonlyMap<string, readonly string[]>;
  /**
   * The lint voice over this document (`ProjectOptions.lints`): the open
   * buffer is the lint target, so the documentation-coverage and style
   * lints ride its analysis exactly as `rho lint` reports them. Absent:
   * no lint voice — the checker's diagnostics alone.
   */
  lints?: Compiler.LintOptions;
}

/**
 * Tokenize and type-check `text`, falling back to the parser's own
 * diagnostics when the checker cannot run (e.g. a file nested past its
 * limit). This is the same analysis pass diagnostics, hover, completion and
 * the outline share, so one call serves all of them.
 */
export function createAnalysisDoc(
  compiler: AnalysisCompiler,
  text: string,
  options?: AnalysisDocOptions,
): AnalysisDoc {
  const tokens = compiler.tokenize(text).tokens;
  const comments = compiler.scanComments(text);
  try {
    const analysis = compiler.check(text, {
      ...(options?.path !== undefined ? { path: options.path } : {}),
      ...(options?.resolve !== undefined ? { resolve: options.resolve } : {}),
      ...(options?.scopes !== undefined && options.scopes.length > 0
        ? { scopes: options.scopes }
        : {}),
      ...(options?.dependencyUnits !== undefined
        ? { dependencyUnits: options.dependencyUnits }
        : {}),
      ...(options?.lints !== undefined ? { lints: options.lints } : {}),
    });
    return withLints({
      text,
      tokens,
      comments,
      module: analysis.module,
      analysis,
      diagnostics: analysis.diagnostics,
    });
  } catch {
    const parsed = compiler.parse(text);
    return withLints({
      text,
      tokens,
      comments,
      module: parsed.module,
      diagnostics: parsed.diagnostics,
    });
  }
}

/**
 * `doc` with the language server's own lint warnings (see `LSP_LINT_CODES`)
 * appended in source order after the checker's own diagnostics. Both analysis
 * paths — the checker's and the parse fallback's — carry an AST, so both
 * lint; a lint warning never displaces or reorders the checker's
 * diagnostics. The type-reading lints (W0204, W0205, W0206) answer only when
 * the checker's tables exist: without them the analysis stays silent rather
 * than guess.
 */
function withLints(doc: AnalysisDoc): AnalysisDoc {
  const warnings = lintWarnings(doc).filter((d) => d.start < doc.text.length && d.end <= doc.text.length);
  return warnings.length === 0 ? doc : { ...doc, diagnostics: [...doc.diagnostics, ...warnings] };
}

// ---------------------------------------------------------------------------
// LSP Protocol Data Structures
// ---------------------------------------------------------------------------

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

export const DiagnosticSeverity = {
  Error: 1,
  Warning: 2,
  Information: 3,
  Hint: 4,
} as const;

export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  code?: string | number;
  /**
   * The errors page's anchor for the code (`codeDescription.href` in LSP
   * terms — the "more information" link an editor renders beside the code).
   * Set only when the code holds a registry row, which the compiler's census
   * keeps true for every code the compiler can emit.
   */
  codeDescription?: { href: string };
  source?: string;
  message: string;
}

export interface PublishDiagnosticsParams {
  uri: string;
  diagnostics: LspDiagnostic[];
}

export interface MarkupContent {
  kind: "markdown" | "plaintext";
  value: string;
}

export interface Hover {
  contents: MarkupContent;
  range?: LspRange;
}

export const CompletionItemKind = {
  Text: 1,
  Method: 2,
  Function: 3,
  Constructor: 4,
  Field: 5,
  Variable: 6,
  Class: 7,
  Interface: 8,
  Module: 9,
  Property: 10,
  Unit: 11,
  Value: 12,
  Enum: 13,
  Keyword: 14,
  Snippet: 15,
  EnumMember: 20,
  Constant: 21,
  Struct: 22,
  TypeParameter: 25,
} as const;

export interface CompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | MarkupContent;
  insertText?: string;
  /**
   * The format of `insertText`: 1 (or absent) is plain text, 2 is an LSP
   * snippet — `$1`/`$2`… tab stops, `$0` the final cursor. The whole-form
   * keyword templates and the trait-method stubs are snippets.
   */
  insertTextFormat?: 1 | 2;
  /** The text a client matches the typed word against, when it is not the label. */
  filterText?: string;
  /**
   * Edits applied alongside the completion itself: the auto-import items
   * carry the `import "x.rho";` line insertion here, so picking one leaves
   * the program with the import it now needs.
   */
  additionalTextEdits?: LspTextEdit[];
  /**
   * The relevance rank the client sorts by (LSP sorts on `sortText` when it
   * is present): the first character is the context rank — locals above
   * declarations above the standard library above keywords above builtin
   * types — the rest is the name, so a list never puts `Array` above a
   * local that matches the same prefix.
   */
  sortText?: string;
}

/**
 * One project-file item an auto-import completion can offer: a pub
 * declaration of a sibling or dependency-root file that is not in scope.
 * `importPath` is the import line's path exactly as the build resolves it
 * (`vec.rho` beside the document, `geom/vec.rho` through a dependency
 * root); `module` is the stem the import binds the file to.
 */
export interface AutoImportCandidate {
  name: string;
  importPath: string;
  module: string;
  kind: "fn" | "const" | "struct" | "enum" | "trait";
  /** The item's signature, as the completion's detail (`fn make(x: i32) -> i32`). */
  detail?: string;
}

export const SymbolKind = {
  File: 1,
  Module: 2,
  Namespace: 3,
  Package: 4,
  Class: 5,
  Method: 6,
  Property: 7,
  Field: 8,
  Constructor: 9,
  Enum: 10,
  Interface: 11,
  Function: 12,
  Variable: 13,
  Constant: 14,
  EnumMember: 22,
  Struct: 23,
} as const;

export interface DocumentSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: LspRange;
  selectionRange: LspRange;
  children?: DocumentSymbol[];
}

/** A single text replacement, as `textDocument/formatting` and rename return it. */
export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

// ---------------------------------------------------------------------------
// Language Metadata (Keywords, Primitives & Builtin Types)
// ---------------------------------------------------------------------------

export const RHO_KEYWORDS: readonly string[] = [
  "fn",
  "let",
  "mut",
  "struct",
  "enum",
  "match",
  "if",
  "else",
  "while",
  "loop",
  "const",
  "return",
  "break",
  "continue",
  "true",
  "false",
  "pub",
  "import",
  "trait",
  "impl",
  "for",
  "as",
  "dyn",
];

/**
 * The keywords a completion expands into a whole form (LSP snippet syntax:
 * `$1`/`$2` tab stops, `$0` the final cursor), not a bare word. Every
 * brace-bearing form carries its body on the next line at one indent step —
 * picking `fn` never leaves a bare `fn` that the braces, the parameter list
 * and the newline still have to be typed for. The 2-space indent matches the
 * formatter, so a picked template is already in formatted shape. The
 * remaining keywords (`let`, `return`, `break`, …) have no braces to forget
 * and stay bare.
 */
const KEYWORD_SNIPPETS: Readonly<Record<string, string>> = {
  fn: "fn $1() {\n  $0\n}",
  struct: "struct $1 {\n  $0\n}",
  enum: "enum $1 {\n  $0\n}",
  trait: "trait $1 {\n  $0\n}",
  impl: "impl $1 for $2 {\n  $0\n}",
  for: "for $1 in $2 {\n  $0\n}",
  while: "while $1 {\n  $0\n}",
  loop: "loop {\n  $0\n}",
  const: "const $1: $2 = $3;$0",
  if: "if $1 {\n  $0\n}",
  else: "else {\n  $0\n}",
  match: "match $1 {\n  $0\n}",
  import: 'import "$1";$0',
};

// The builtin surface (types, functions, per-receiver method tables, the
// `Type.new()` constructor-sugar forms) lives in the compiler's builtins-doc
// module — the one table the LSP's completions, `rho doc --builtins` and the
// website's API reference all render from. The module is pure data with zero
// imports of its own, so this runtime import adds no compiler machinery to a
// browser bundle (see the file header).
export {
  RHO_BUILTIN_TYPES,
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_METHODS,
  RHO_BUILTIN_CONSTRUCTORS,
  builtinMethodsOf,
  builtinConstructorsOf,
  hasConstructorSugar,
  resolveMethodDocumentation,
} from "@play-rho/compiler/builtins-doc";
export type {
  BuiltinTypeInfo,
  BuiltinFunctionInfo,
  BuiltinMethodSpec,
  BuiltinTypeDoc,
  BuiltinConstructorSpec,
  ResolvedBuiltinConstructor,
  ResolvedBuiltinMethod,
} from "@play-rho/compiler/builtins-doc";
// The one doc-text renderer (the compiler's `doc-text` subpath, the same
// module `rho doc` and the website render from): a doc-comment run's `# `
// sections and fenced rho blocks become markdown for hovers and
// completions.
import { renderDocMarkdown } from "@play-rho/compiler/doc-text";
import {
  RHO_BUILTIN_TYPES,
  RHO_BUILTIN_FUNCTIONS,
  ARRAY_METHODS,
  BYTES_METHODS,
  FIXARRAY_METHODS,
  SLICE_METHODS,
  F32_METHODS,
  F64_METHODS,
  I32_METHODS,
  I64_METHODS,
  MAP_METHODS,
  OPTION_METHODS,
  RESULT_METHODS,
  SET_METHODS,
  STRING_METHODS,
  WEAK_METHODS,
  builtinConstructorsOf,
  hasConstructorSugar,
  resolveMethodDocumentation,
  type BuiltinTypeInfo,
  type BuiltinFunctionInfo,
  type BuiltinMethodSpec,
  type ResolvedBuiltinConstructor,
} from "@play-rho/compiler/builtins-doc";

/**
 * The builtin type of `name`, if there is one. A lookup over the plain
 * metadata array, not a top-level `Map`: the module's top level stays free of
 * calls, so bundlers can tree-shake everything a page does not use.
 */
function builtinTypeOf(name: string): BuiltinTypeInfo | undefined {
  return RHO_BUILTIN_TYPES.find((info) => info.name === name);
}

/** The builtin function of `name`, if there is one (see `builtinTypeOf`). */
function builtinFunctionOf(name: string): BuiltinFunctionInfo | undefined {
  return RHO_BUILTIN_FUNCTIONS.find((info) => info.name === name);
}

/**
 * The type-parameter names of the generic builtin types, in declaration
 * order — the same spellings the documentation's receiver forms use
 * (`Array[T]`, `Map[K, V]`, `Weak[T]`). The builtins-doc table spells the
 * parameters only inside its receiver strings, so this map is where the type
 * completions read the arity from; a type not listed here takes no arguments
 * (`i32`, `Bytes`, …) and completes bare. Kept in step with the receiver
 * forms of `RHO_BUILTIN_METHODS` and the documentation strings by the
 * insertion pins in the LSP suite.
 */
const GENERIC_TYPE_PARAMS: Readonly<Record<string, readonly string[]>> = {
  Option: ["T"],
  Result: ["T", "E"],
  Array: ["T"],
  Slice: ["T"],
  Map: ["K", "V"],
  Set: ["T"],
  Weak: ["T"],
};

/**
 * The completion snippet for a generic type named in a type position:
 * `Array[${1:T}]$0`, `Map[${1:K}, ${2:V}]$0` — one tab stop per parameter,
 * pre-filled with the parameter's own name (select-all to overwrite), the
 * cursor walking through the bracket group and ending after it. Picking the
 * type never leaves a bare `Array` the bracket group still has to be typed
 * for: rho has no call-site type arguments, so the annotation is the only
 * place the parameters are named.
 */
function genericTypeSnippet(name: string, params: readonly string[]): string {
  const stops = params.map((param, i) => `\${${i + 1}:${param}}`).join(", ");
  return `${name}[${stops}]$0`;
}

/**
 * The completion for a declared type named in a type-bearing position (a
 * type annotation, a type-argument group, an impl target): the bare name
 * when the declaration takes no parameters, and the whole bracket form when
 * it is generic — `Pair[${1:T}, ${2:U}]$0` for `struct Pair[T, U]` — so the
 * picked item is a usable type, not a name the brackets still have to be
 * typed for. `dyn Trait` names ride beside these as their own items.
 */
function typeDeclCompletion(
  name: string,
  typeParams: readonly string[] | undefined,
  kind: number,
  detail: string,
): CompletionItem {
  const item: CompletionItem = { label: name, kind, detail };
  if (typeParams !== undefined && typeParams.length > 0) {
    item.insertTextFormat = 2;
    item.insertText = genericTypeSnippet(name, typeParams);
  }
  return item;
}

/**
 * The completion `detail` for a declared function name: when the name is an
 * overload set, every member's signature, "; "-joined — the arities are what
 * disambiguates a call, so the picker shows each. Otherwise the single
 * signature. A later member's own signature carries the mangled internal
 * name, so every line spells the set's plain name.
 */
function fnCompletionDetail(item: FnDecl, analysis: CheckResult | undefined): string {
  const set = analysis?.overloads.get(item.name);
  if (set !== undefined && set.length > 0) {
    return set.map((sig) => formatFnSignature(item, { ...sig, name: item.name })).join("; ");
  }
  return formatFnSignature(item, analysis?.functions.get(item.name));
}

/**
 * The completion items for the constructor sugar after a typed `Type.`: one
 * item per arity, each expanding into the whole call after the dot (`new()`,
 * `new(${1:capacity})`). The documentation is the bare builtin's, prefixed
 * with the spelling that reaches it — resolved in the builtins-doc table, so
 * the two cannot drift.
 */
function constructorCompletionItems(specs: readonly ResolvedBuiltinConstructor[]): CompletionItem[] {
  return specs.map((spec) => {
    const item: CompletionItem = {
      label: spec.label,
      kind: CompletionItemKind.Constructor,
      detail: spec.detail,
      insertTextFormat: 2,
      insertText: spec.snippet,
      documentation: `Resolves to \`${spec.builtinDetail}\`: ${spec.documentation}`,
    };
    return item;
  });
}

// ---------------------------------------------------------------------------
// Coordinate & Span Conversion Helpers
// ---------------------------------------------------------------------------

/**
 * 1-based line and column of a 0-based offset, counted in UTF-16 code units.
 * Local copy of the compiler's `offsetToLineCol`: the compiler ships to the
 * browser as its own lazily loaded bundle, and this module must not call into
 * it (see the file header), so the ten-line helper lives here. Exported so
 * `tools/twin-drift.test.mjs` can hold the copy to its original — the two
 * must answer every source and offset identically.
 */
export function lineColAt(source: string, offset: number): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let col = 1;
  for (let i = 0; i < clamped; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col };
}

/**
 * Convert a compiler Span (0-based offsets) into an LSP Range (0-based line/character).
 */
export function spanToRange(source: string, span: Span): LspRange {
  const start = lineColAt(source, span.start);
  const end = lineColAt(source, Math.max(span.end, span.start));
  return {
    start: { line: start.line - 1, character: start.col - 1 },
    end: { line: end.line - 1, character: end.col - 1 },
  };
}

/**
 * The line index of one source: every call below answers by binary search
 * over the line starts instead of rescanning the text from offset 0, so a
 * caller converting many spans (document symbols, folding ranges) pays the
 * scan once, not per span. `lineOf` answers exactly `lineColAt` minus one —
 * the same 0-based line and column `spanToRange` produces.
 */
function lineIndexOf(source: string): {
  lineOf(offset: number): { line: number; character: number };
  rangeOf(span: Span): LspRange;
} {
  const starts: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  const lineOf = (offset: number): { line: number; character: number } => {
    const clamped = Math.max(0, Math.min(offset, source.length));
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= clamped) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: clamped - starts[lo]! };
  };
  return {
    lineOf,
    rangeOf(span: Span): LspRange {
      return { start: lineOf(span.start), end: lineOf(Math.max(span.end, span.start)) };
    },
  };
}

/**
 * Convert a 0-based LSP Position into a 0-based character offset in `source`.
 */
export function positionToOffset(source: string, position: LspPosition): number {
  if (position.line < 0) return 0;
  let line = 0;
  let lineStart = 0;
  while (line < position.line && lineStart < source.length) {
    const nl = source.indexOf("\n", lineStart);
    if (nl === -1) {
      return source.length;
    }
    lineStart = nl + 1;
    line++;
  }
  if (line < position.line) {
    return source.length;
  }
  const nextNl = source.indexOf("\n", lineStart);
  let lineEnd = nextNl === -1 ? source.length : nextNl;
  if (lineEnd > lineStart && source.charCodeAt(lineEnd - 1) === 13) {
    lineEnd--;
  }
  return Math.min(lineStart + Math.max(0, position.character), lineEnd);
}

export function comparePositions(a: LspPosition, b: LspPosition): number {
  if (a.line !== b.line) return a.line - b.line;
  return a.character - b.character;
}

export function ensureSelectionInsideRange(
  selectionRange: LspRange,
  outerRange: LspRange,
): LspRange {
  const start =
    comparePositions(selectionRange.start, outerRange.start) < 0
      ? outerRange.start
      : comparePositions(selectionRange.start, outerRange.end) > 0
        ? outerRange.end
        : selectionRange.start;
  const end =
    comparePositions(selectionRange.end, outerRange.end) > 0
      ? outerRange.end
      : comparePositions(selectionRange.end, start) < 0
        ? start
        : selectionRange.end;
  return { start, end };
}

export function diagnosticToLsp(source: string, diag: Diagnostic): LspDiagnostic {
  const lspDiag: LspDiagnostic = {
    range: spanToRange(source, { start: diag.start, end: diag.end }),
    severity:
      diag.severity === "warning"
        ? DiagnosticSeverity.Warning
        : DiagnosticSeverity.Error,
    source: "rho",
    message: diag.message,
  };
  if (diag.code !== undefined) {
    lspDiag.code = diag.code;
    // Every allocated code has a registry row (the census pins it), and the
    // row's errors-page anchor is the diagnostic's "more information" link.
    if (registryEntry(diag.code) !== undefined) {
      lspDiag.codeDescription = { href: errorsUrl(diag.code) };
    }
  }
  return lspDiag;
}

export function applyContentChanges(
  text: string,
  changes: TextDocumentContentChangeEvent[],
): string {
  let current = text;
  for (const change of changes) {
    if (change.range !== undefined) {
      const start = positionToOffset(current, change.range.start);
      const end = positionToOffset(current, change.range.end);
      current = current.slice(0, start) + change.text + current.slice(end);
    } else {
      current = change.text;
    }
  }
  return current;
}

/** A `didChange` content change as the LSP sends it. */
export interface TextDocumentContentChangeEvent {
  range?: LspRange;
  text: string;
}

export function spanContains(span: Span, offset: number): boolean {
  return offset >= span.start && offset < span.end;
}

export function spanContainsInclusive(span: Span, offset: number): boolean {
  return offset >= span.start && offset <= span.end;
}

export function isIdentCharCode(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    (ch >= 48 && ch <= 57) ||
    ch === 95
  );
}

// ---------------------------------------------------------------------------
// Formatting Helpers
// ---------------------------------------------------------------------------

/**
 * The text of a default parameter value, `= expr`'s expression, for the
 * hover/completion lines that mirror a written declaration. Defaults are
 * constant expressions (literals, `const` names, enum constructors — the
 * checker's E0200 law), and each of those forms renders from its own node
 * fields, so this local renderer spells exactly what the compiler's
 * formatter (`formatConstDefault` in the compiler's format.js) would — kept
 * local because this module references no compiler value at run time (see
 * the file header); the resolved-signature branches carry the checker's own
 * `defaultText` and never consult this.
 */
function formatConstDefaultText(expr: Expr): string {
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
      return expr.raw;
    case "BoolLitExpr":
      return expr.value ? "true" : "false";
    case "CharLitExpr":
      return `'${escapeCharBody(expr.value)}'`;
    case "StringLitExpr":
      return JSON.stringify(expr.value);
    case "IdentExpr":
      return expr.name;
    case "PathExpr":
      return expr.segments.join(".");
    case "UnaryExpr":
      return `-${formatConstDefaultText(expr.operand)}`;
    case "CallExpr":
      return `${formatConstDefaultText(expr.callee)}(${expr.args.map(formatConstDefaultText).join(", ")})`;
    default:
      return "<error>";
  }
}

/** One char literal's body, escaped the way the source spells it. */
function escapeCharBody(value: number): string {
  if (value === 39) return "\\'";
  if (value === 92) return "\\\\";
  if (value === 10) return "\\n";
  if (value === 9) return "\\t";
  if (value === 13) return "\\r";
  if (value < 32 || value > 126) return `\\u{${value.toString(16)}}`;
  return String.fromCharCode(value);
}

export function formatTypeExpr(typeExpr: TypeExpr): string {
  switch (typeExpr.kind) {
    case "NamedType":
      if (typeExpr.typeArgs.length > 0) {
        return `${typeExpr.name}[${typeExpr.typeArgs.map(formatTypeExpr).join(", ")}]`;
      }
      return typeExpr.name;
    case "DynTypeExpr":
      return `dyn ${typeExpr.name}`;
    case "UnitType":
      return "()";
    case "TupleTypeExpr":
      return `(${typeExpr.elems.map(formatTypeExpr).join(", ")})`;
    case "ArrayTypeExpr":
      return `[${formatTypeExpr(typeExpr.elem)}; ${typeExpr.lengthText}]`;
    case "FnTypeExpr":
      return `(${typeExpr.params.map(formatTypeExpr).join(", ")}) -> ${formatTypeExpr(typeExpr.ret)}`;
    case "ErrorType":
      return "<error>";
    default:
      return "<unknown>";
  }
}

export function formatRhoType(type: RhoType): string {
  switch (type.kind) {
    case "prim":
      return type.name;
    case "struct":
      return type.def.name;
    case "enum":
      return type.def.name;
    case "weak":
      return `Weak[${formatRhoType(type.inner)}]`;
    case "array":
      return `Array[${formatRhoType(type.elem)}]`;
    case "bytes":
      return "Bytes";
    case "map":
      return `Map[${formatRhoType(type.key)}, ${formatRhoType(type.val)}]`;
    case "set":
      return `Set[${formatRhoType(type.elem)}]`;
    case "fn":
      return `(${type.params.map(formatRhoType).join(", ")}) -> ${formatRhoType(type.ret)}`;
    case "dyn":
      return `dyn ${type.traitName}`;
    case "error":
      return "<error>";
    default: {
      const candidate = type as { name?: unknown };
      return typeof candidate.name === "string" ? candidate.name : "unknown";
    }
  }
}

/**
 * The `[T, U: Draw + Hashable]` type parameter list of a declaration, keeping
 * every written bound — the spelling the compiler's formatter and `rho doc`
 * print. One law for both mirrors; `tools/twin-drift.test.mjs` holds the two
 * implementations to it over the std surface.
 */
function typeParamsText(
  typeParams: string[] | undefined,
  bounds?: TypeParamBound[],
): string {
  if (typeParams === undefined || typeParams.length === 0) return "";
  const byParam = new Map<string, TypeParamBound>();
  for (const b of bounds ?? []) byParam.set(b.param, b);
  const printed = typeParams.map((p) => {
    const bound = byParam.get(p);
    return bound === undefined ? p : `${p}: ${bound.traits.map((t) => t.name).join(" + ")}`;
  });
  return `[${printed.join(", ")}]`;
}

export function formatFnSignature(fn: FnDecl, sig?: FnSignature): string {
  const pubPrefix = fn.isPub ? "pub " : "";
  if (sig !== undefined) {
    // The receiver carries its mut-ness in the resolved spelling too: a
    // `mut self` method hovers as `fn C__bump(mut self: C) -> ()`. A
    // trailing default rides its spelled value (`width: i32 = 0`), the same
    // text the formatter would print.
    const params = sig.params
      .map((p, i) => {
        const type = sig.mutSelf === true && i === 0 && p.name === "self"
          ? `mut self: ${formatRhoType(p.type)}`
          : p.mutBinding === true
            ? `mut ${p.name}: ${formatRhoType(p.type)}`
            : `${p.name}: ${formatRhoType(p.type)}`;
        return p.defaultText !== undefined ? `${type} = ${p.defaultText}` : type;
      })
      .join(", ");
    const ret = formatRhoType(sig.returnType);
    return `${pubPrefix}fn ${sig.name}(${params}) -> ${ret}`;
  }
  // No checker signature: mirror the written declaration exactly the way the
  // compiler's formatter and `rho doc` spell it — the type parameter list
  // kept, the return printed only when written (`-> unit` here would invent
  // source the author never wrote). The resolved branch above stays the
  // display of the checker's answer, unit included.
  const params = fn.params
    .map((p) => {
      if (p.isSelf) return p.mutSelf === true ? "mut self" : "self";
      const type = p.mutBinding === true
        ? `mut ${p.name}: ${formatTypeExpr(p.type)}`
        : `${p.name}: ${formatTypeExpr(p.type)}`;
      return p.defaultValue !== undefined ? `${type} = ${formatConstDefaultText(p.defaultValue)}` : type;
    })
    .join(", ");
  const name = `${fn.name}${typeParamsText(fn.typeParams, fn.typeParamBounds)}`;
  const ret =
    fn.returnType !== undefined ? ` -> ${formatTypeExpr(fn.returnType)}` : "";
  return `${pubPrefix}fn ${name}(${params})${ret}`;
}

export function formatFnDetail(fn: FnDecl, sig?: FnSignature): string {
  if (sig !== undefined) {
    const params = sig.params
      .map((p, i) => {
        const type = sig.mutSelf === true && i === 0 && p.name === "self"
          ? `mut self: ${formatRhoType(p.type)}`
          : `${p.name}: ${formatRhoType(p.type)}`;
        return p.defaultText !== undefined ? `${type} = ${p.defaultText}` : type;
      })
      .join(", ");
    return `(${params}) -> ${formatRhoType(sig.returnType)}`;
  }
  // The written-declaration mirror: the return spelled only when written.
  const params = fn.params
    .map((p) => {
      if (p.isSelf) return p.mutSelf === true ? "mut self" : "self";
      const type = p.mutBinding === true
        ? `mut ${p.name}: ${formatTypeExpr(p.type)}`
        : `${p.name}: ${formatTypeExpr(p.type)}`;
      return p.defaultValue !== undefined ? `${type} = ${formatConstDefaultText(p.defaultValue)}` : type;
    })
    .join(", ");
  const ret =
    fn.returnType !== undefined ? ` -> ${formatTypeExpr(fn.returnType)}` : "";
  return `(${params})${ret}`;
}

/**
 * One-line extern signature for hover/completions/symbols, mirroring
 * `formatFnSignature`: `extern "env" fn now_ms() -> f64`. The checker's
 * signature carries the resolved types when the declaration checked.
 */
export function formatExternSignature(ex: ExternDecl, sig?: FnSignature): string {
  const params =
    sig !== undefined
      ? sig.params.map((p) => `${p.name}: ${formatRhoType(p.type)}`).join(", ")
      : ex.params.map((p) => `${p.name}: ${formatTypeExpr(p.type)}`).join(", ");
  // The written-declaration mirror spells the return only when written; the
  // resolved branch stays the checker's answer, unit included.
  const ret =
    sig !== undefined
      ? ` -> ${formatRhoType(sig.returnType)}`
      : ex.returnType !== undefined
        ? ` -> ${formatTypeExpr(ex.returnType)}`
        : "";
  return `extern "${ex.module}" fn ${ex.name}(${params})${ret}`;
}

export function formatStructDecl(decl: StructDecl, def?: StructDef): string {
  const pubPrefix = decl.isPub ? "pub " : "";
  // The value modifier prints back exactly where the grammar allows it: a
  // `value struct` hover shows the declaration the user wrote.
  const valuePrefix = decl.isValue === true ? "value " : "";
  if (def !== undefined && def.fields.length > 0) {
    const body = def.fields
      .map((f) => `  ${f.name}: ${formatRhoType(f.type)},`)
      .join("\n");
    return `${pubPrefix}${valuePrefix}struct ${decl.name} {\n${body}\n}`;
  }
  if (decl.fields.length === 0) {
    return `${pubPrefix}${valuePrefix}struct ${decl.name} {}`;
  }
  const body = decl.fields
    .map((f) => `  ${f.name}: ${formatTypeExpr(f.type)},`)
    .join("\n");
  return `${pubPrefix}${valuePrefix}struct ${decl.name} {\n${body}\n}`;
}

export function formatEnumDecl(decl: EnumDecl, def?: EnumDef): string {
  const pubPrefix = decl.isPub ? "pub " : "";
  if (def !== undefined && def.variants.length > 0) {
    const body = def.variants
      .map((v) => {
        const payloads = v.payloads ?? (v.payload !== undefined ? [v.payload] : []);
        return payloads.length > 0
          ? `  ${v.name}(${payloads.map(formatRhoType).join(", ")}),`
          : `  ${v.name},`;
      })
      .join("\n");
    return `${pubPrefix}enum ${decl.name} {\n${body}\n}`;
  }
  if (decl.variants.length === 0) {
    return `${pubPrefix}enum ${decl.name} {}`;
  }
  const body = decl.variants
    .map((v) =>
      v.payload !== undefined && v.payload.length > 0
        ? `  ${v.name}(${v.payload.map(formatTypeExpr).join(", ")}),`
        : `  ${v.name},`,
    )
    .join("\n");
  return `${pubPrefix}enum ${decl.name} {\n${body}\n}`;
}

export function formatVariantSignature(
  enumName: string,
  variant: EnumVariant,
  def?: EnumDef,
): string {
  const layout = def?.variants.find((v) => v.name === variant.name);
  if (layout !== undefined) {
    const payloads = layout.payloads ?? (layout.payload !== undefined ? [layout.payload] : []);
    return payloads.length > 0
      ? `${enumName}.${layout.name}(${payloads.map(formatRhoType).join(", ")})`
      : `${enumName}.${layout.name}`;
  }
  if (variant.payload !== undefined && variant.payload.length > 0) {
    return `${enumName}.${variant.name}(${variant.payload.map(formatTypeExpr).join(", ")})`;
  }
  return `${enumName}.${variant.name}`;
}

export function rhoMarkdown(code: string, extraDoc?: string): MarkupContent {
  const block = `\`\`\`rho\n${code}\n\`\`\``;
  return {
    kind: "markdown",
    value: extraDoc !== undefined ? `${block}\n\n${extraDoc}` : block,
  };
}

/**
 * A doc-comment run as hover/completion markdown: the summary verbatim,
 * each `# Named` section under a bold heading, fenced rho blocks kept as
 * fenced blocks — the shared doc-text conventions, so an editor shows the
 * same structure `rho doc` and the site pages render. Undefined passes
 * through; a run with no renderable text does too.
 */
function docMarkdown(docText: string | undefined): string | undefined {
  if (docText === undefined || docText.trim() === "") return undefined;
  const rendered = renderDocMarkdown(docText, (title) => `**${title}**`);
  return rendered === "" ? undefined : rendered;
}

// ---------------------------------------------------------------------------
// AST / Token Lookup & Lexical Scope Analysis
// ---------------------------------------------------------------------------

export function findTokenAtOffset(tokens: Token[], source: string, offset: number): Token | undefined {
  for (const tok of tokens) {
    if (tok.kind === "Eof") continue;
    if (spanContains(tok.span, offset)) {
      return tok;
    }
  }
  // If cursor sits right at the end of an identifier (e.g. before whitespace/EOF),
  // resolve to that identifier token.
  const nextCh = offset < source.length ? source.charCodeAt(offset) : 0;
  if (!isIdentCharCode(nextCh)) {
    for (const tok of tokens) {
      if (tok.kind === "Ident" && tok.span.end === offset) {
        return tok;
      }
    }
  }
  return undefined;
}

export function findIdentBeforeOffset(tokens: Token[], offset: number): Token | undefined {
  let prev: Token | undefined;
  for (const tok of tokens) {
    if (tok.kind === "Eof") break;
    if (tok.span.end <= offset) {
      prev = tok;
    } else {
      break;
    }
  }
  return prev !== undefined && prev.kind === "Ident" ? prev : undefined;
}

/**
 * The partial identifier typed at `offset` (the walk-back the completions
 * do): `{ prefix, start }`, with `prefix` possibly empty. The auto-import
 * search filters its project candidates with it.
 */
export function identifierPrefixAt(text: string, offset: number): { prefix: string; start: number } {
  let start = offset;
  while (start > 0 && isIdentCharCode(text.charCodeAt(start - 1))) {
    start--;
  }
  return { prefix: text.slice(start, offset), start };
}

export function findFnDecl(module: Module, name: string): FnDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "FnDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

export function findExternDecl(module: Module, name: string): ExternDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "ExternDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/** The module's top-level constant declaration with the given (possibly qualified) name. */
export function findConstDecl(module: Module, name: string): ConstDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "ConstDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/**
 * The one-line signature of a constant: `pub const NAME: T = value` — the
 * initializer spelled as written, sliced from `source` at the initializer's
 * span. A merged project's module ASTs carry composite spans, so callers
 * pass the module's own `base` to subtract (0 for a single-file document).
 */
export function constDeclSignature(c: ConstDecl, source: string, base = 0): string {
  const pub = c.isPub ? "pub " : "";
  const init = source.slice(c.init.span.start - base, c.init.span.end - base);
  return `${pub}const ${c.name}: ${formatTypeExpr(c.type)} = ${init}`;
}

export function findStructDecl(module: Module, name: string): StructDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "StructDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

export function findEnumDecl(module: Module, name: string): EnumDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "EnumDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/** The module's trait declaration with the given (possibly qualified) name. */
export function findTraitDecl(module: Module, name: string): TraitDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "TraitDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/** One-line trait signature for hover/completions: `trait Shape { fn area(self) -> i32; }`. */
export function formatTraitDecl(trait: TraitDecl): string {
  const methods = trait.methods.map((m) => {
    const params = m.params
      .map((p) => (p.isSelf ? "self" : `${p.name}: ${formatTypeExpr(p.type)}`))
      .join(", ");
    const ret = m.returnType !== undefined ? ` -> ${formatTypeExpr(m.returnType)}` : "";
    return `fn ${m.name}(${params})${ret};`;
  });
  return `trait ${trait.name} {${methods.length > 0 ? ` ${methods.join(" ")} ` : ""}}`;
}

/**
 * The enclosing function of `offset`, answered by the direct item scan. Kept
 * as the exactness baseline for the interval index that serves the exported
 * `findEnclosingFn` (and as the fallback for a module with no index); the
 * index encodes the same scan — free functions and impl methods, whose spans
 * are disjoint, sorted by start for a binary search.
 */
export function findEnclosingFnWalk(module: Module, offset: number): FnDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "FnDecl" && spanContainsInclusive(item.span, offset)) {
      return item;
    }
    // An impl method's body is a function body like a free function's: every
    // query that reads the enclosing function's scope (locals, receiver
    // types, deferred assignments) answers inside impls exactly as it does
    // outside them.
    if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        if (spanContainsInclusive(method.span, offset)) {
          return method;
        }
      }
    }
  }
  return undefined;
}

/**
 * The checker's signature for a declaration, by name first and then by
 * span. The span pass answers for impl methods, whose `functions` entries
 * are keyed by the mangled name (`Rect__area`) while the AST spells the
 * plain one — the entry carries the method's own `nameSpan`, which is
 * unique per declaration. The checker's resolved parameter types then feed
 * hover, completions and the locals' types inside impl bodies, exactly as
 * the plain-name lookup does for free functions.
 */
export function signatureForFnDecl(
  analysis: CheckResult | undefined,
  decl: FnDecl,
): FnSignature | undefined {
  const byName = analysis?.functions.get(decl.name);
  if (byName !== undefined) return byName;
  if (analysis === undefined) return undefined;
  for (const sig of analysis.functions.values()) {
    if (
      sig.nameSpan.start === decl.nameSpan.start &&
      sig.nameSpan.end === decl.nameSpan.end
    ) {
      return sig;
    }
  }
  return undefined;
}

export interface LocalBinding {
  kind: "param" | "let" | "pattern" | "for";
  name: string;
  nameSpan: Span;
  isMut: boolean;
  typeText: string;
  resolvedType?: RhoType;
  /**
   * Deferred initialization (`let x: T;`): the binding starts unassigned and
   * its first plain assignment initializes it. Hover states the exact
   * assigned-state at the hovered position through `CheckResult.flow`, with
   * the syntactic hedge as fallback for positions the checker never walked.
   */
  deferred?: boolean;
}

function collectPatternBindings(
  pattern: Pattern,
  analysis: CheckResult | undefined,
  out: Map<string, LocalBinding>,
): void {
  const info = analysis?.patternInfo.get(pattern);
  switch (pattern.kind) {
    case "IdentPat": {
      const binding: LocalBinding = {
        kind: "pattern",
        name: pattern.name,
        nameSpan: pattern.span,
        isMut: false,
        typeText: "unknown",
      };
      out.set(pattern.name, binding);
      return;
    }
    case "VariantPat": {
      // The resolved shape of the pattern: `fields` has one entry per payload
      // slot (multi-payload variants included); `binding` is the legacy
      // single-payload view kept for out-of-tree consumers.
      const fieldInfos =
        info !== undefined && info.kind === "variant" ? info.fields : [];
      const legacyBindingType =
        info !== undefined && info.kind === "variant" && info.binding !== undefined
          ? info.binding.type
          : undefined;
      for (let i = 0; i < pattern.fields.length; i++) {
        const fieldPat = pattern.fields[i]!;
        if (fieldPat.kind === "IdentPat") {
          const slotInfo = fieldInfos[i];
          const slotType =
            slotInfo !== undefined && slotInfo.kind === "bind"
              ? slotInfo.type
              : legacyBindingType;
          const binding: LocalBinding = {
            kind: "pattern",
            name: fieldPat.name,
            nameSpan: fieldPat.span,
            isMut: false,
            typeText: slotType !== undefined ? formatRhoType(slotType) : "unknown",
          };
          if (slotType !== undefined) {
            binding.resolvedType = slotType;
          }
          out.set(fieldPat.name, binding);
        } else {
          collectPatternBindings(fieldPat, analysis, out);
        }
      }
      return;
    }
    case "AtPat": {
      // The at-binding's name binds the whole matched value (the resolved
      // info carries its type); the sub-pattern's own bindings recurse
      // beside it, exactly the checker's declare order.
      const infoAt = info !== undefined && info.kind === "at" ? info : undefined;
      const binding: LocalBinding = {
        kind: "pattern",
        name: pattern.name,
        nameSpan: pattern.nameSpan,
        isMut: false,
        typeText: infoAt !== undefined ? formatRhoType(infoAt.type) : "unknown",
      };
      if (infoAt !== undefined) {
        binding.resolvedType = infoAt.type;
      }
      out.set(pattern.name, binding);
      collectPatternBindings(pattern.pattern, analysis, out);
      return;
    }
    case "SlicePat": {
      // Prefix elements resolve per element column; the `..rest` name binds
      // a Slice[T] view over the remainder (the checker's rest type).
      const sliceInfos = info !== undefined && info.kind === "slice" ? info.prefix : [];
      const restInfo =
        info !== undefined && info.kind === "slice" && info.rest !== undefined ? info.rest : undefined;
      for (let i = 0; i < pattern.prefix.length; i++) {
        const elemPat = pattern.prefix[i]!;
        if (elemPat.kind === "IdentPat") {
          const slotInfo = sliceInfos[i];
          const slotType =
            slotInfo !== undefined && slotInfo.kind === "bind" ? slotInfo.type : undefined;
          const binding: LocalBinding = {
            kind: "pattern",
            name: elemPat.name,
            nameSpan: elemPat.span,
            isMut: false,
            typeText: slotType !== undefined ? formatRhoType(slotType) : "unknown",
          };
          if (slotType !== undefined) {
            binding.resolvedType = slotType;
          }
          out.set(elemPat.name, binding);
        } else {
          collectPatternBindings(elemPat, analysis, out);
        }
      }
      if (pattern.rest?.name !== undefined && pattern.rest.nameSpan !== undefined) {
        const binding: LocalBinding = {
          kind: "pattern",
          name: pattern.rest.name,
          nameSpan: pattern.rest.nameSpan,
          isMut: false,
          typeText: restInfo?.type !== undefined ? formatRhoType(restInfo.type) : "unknown",
        };
        if (restInfo?.type !== undefined) {
          binding.resolvedType = restInfo.type;
        }
        out.set(pattern.rest.name, binding);
      }
      return;
    }
    case "TuplePat": {
      // The checker resolves a tuple pattern to the `struct` info shape (a
      // tuple IS a struct to the passes), so element bindings resolve like
      // struct-field patterns, one per positional field.
      const fieldInfos =
        info !== undefined && info.kind === "struct" ? info.fields : [];
      for (let i = 0; i < pattern.elems.length; i++) {
        const elemPat = pattern.elems[i]!;
        if (elemPat.kind === "IdentPat") {
          const slotInfo = fieldInfos[i];
          const slotType =
            slotInfo !== undefined && slotInfo.kind === "bind" ? slotInfo.type : undefined;
          const binding: LocalBinding = {
            kind: "pattern",
            name: elemPat.name,
            nameSpan: elemPat.span,
            isMut: false,
            typeText: slotType !== undefined ? formatRhoType(slotType) : "unknown",
          };
          if (slotType !== undefined) {
            binding.resolvedType = slotType;
          }
          out.set(elemPat.name, binding);
        } else {
          collectPatternBindings(elemPat, analysis, out);
        }
      }
      return;
    }
    default:
      return;
  }
}

function collectLocalsInExpr(
  expr: Expr,
  offset: number,
  analysis: CheckResult | undefined,
  locals: Map<string, LocalBinding>,
): void {
  if (!spanContainsInclusive(expr.span, offset)) return;
  switch (expr.kind) {
    case "BlockExpr":
      collectLocalsInBlock(expr, offset, analysis, locals);
      return;
    case "LoopExpr":
      // The loop expression's body is the block its locals live in.
      collectLocalsInBlock(expr.body, offset, analysis, locals);
      return;
    case "IfExpr":
      if (spanContainsInclusive(expr.cond.span, offset)) {
        collectLocalsInExpr(expr.cond, offset, analysis, locals);
      } else if (spanContainsInclusive(expr.thenBranch.span, offset)) {
        // An `if let` header's bindings live in the then-branch: collect the
        // pattern the same way a match arm's is, before the branch's own.
        if (expr.letPattern !== undefined) {
          collectPatternBindings(expr.letPattern, analysis, locals);
        }
        collectLocalsInBlock(expr.thenBranch, offset, analysis, locals);
      } else if (
        expr.letPattern !== undefined &&
        spanContainsInclusive(expr.letPattern.span, offset)
      ) {
        // The caret sits on the pattern itself: its bindings are what the
        // position declares.
        collectPatternBindings(expr.letPattern, analysis, locals);
      } else if (
        expr.elseBranch !== undefined &&
        spanContainsInclusive(expr.elseBranch.span, offset)
      ) {
        if (expr.elseBranch.kind === "IfExpr") {
          collectLocalsInExpr(expr.elseBranch, offset, analysis, locals);
        } else {
          collectLocalsInBlock(expr.elseBranch, offset, analysis, locals);
        }
      }
      return;
    case "MatchExpr":
      if (spanContainsInclusive(expr.scrutinee.span, offset)) {
        collectLocalsInExpr(expr.scrutinee, offset, analysis, locals);
        return;
      }
      for (const arm of expr.arms) {
        if (spanContainsInclusive(arm.span, offset)) {
          collectPatternBindings(arm.pattern, analysis, locals);
          if (spanContainsInclusive(arm.body.span, offset)) {
            collectLocalsInExpr(arm.body, offset, analysis, locals);
          }
          return;
        }
      }
      return;
    case "UnaryExpr":
      collectLocalsInExpr(expr.operand, offset, analysis, locals);
      return;
    case "BinaryExpr":
      collectLocalsInExpr(expr.left, offset, analysis, locals);
      collectLocalsInExpr(expr.right, offset, analysis, locals);
      return;
    case "CallExpr":
      collectLocalsInExpr(expr.callee, offset, analysis, locals);
      for (const arg of expr.args) {
        collectLocalsInExpr(arg, offset, analysis, locals);
      }
      return;
    case "FieldExpr":
      collectLocalsInExpr(expr.object, offset, analysis, locals);
      return;
    case "StructLitExpr":
      for (const field of expr.fields) {
        collectLocalsInExpr(field.value, offset, analysis, locals);
      }
      if (expr.base !== undefined) collectLocalsInExpr(expr.base, offset, analysis, locals);
      return;
    case "InterpStringExpr":
      // Bindings an interpolation's `${...}` part introduces (a match arm's
      // pattern, a closure's parameters) are visible inside that part only;
      // follow the one part holding the offset.
      for (const part of expr.parts) {
        if (part.kind !== "expr") continue;
        if (spanContainsInclusive(part.expr.span, offset)) {
          collectLocalsInExpr(part.expr, offset, analysis, locals);
          return;
        }
      }
      return;
    case "TupleExpr":
      for (const elem of expr.elems) {
        collectLocalsInExpr(elem, offset, analysis, locals);
      }
      return;
    case "ClosureExpr": {
      // Closure parameters shadow outer names for the rest of the signature
      // and the whole body; captured outer names were added by the caller.
      // A light `fn(x) => expr` closure writes no parameter types: the
      // checker's expected-type inference is the only place they exist, so
      // the closure's checked fn type supplies each parameter's text (an
      // untyped site keeps the written form).
      const closureType = analysis?.typeOf.get(expr);
      const inferredParams =
        closureType !== undefined && closureType.kind === "fn"
          ? closureType.params
          : undefined;
      for (let paramIndex = 0; paramIndex < expr.params.length; paramIndex++) {
        const param = expr.params[paramIndex]!;
        if (
          spanContainsInclusive(param.nameSpan, offset) ||
          param.nameSpan.end <= offset
        ) {
          locals.set(param.name, closureParamBinding(param, inferredParams?.[paramIndex]).binding);
        }
        if (spanContainsInclusive(param.nameSpan, offset)) {
          return;
        }
      }
      collectLocalsInBlock(expr.body, offset, analysis, locals);
      return;
    }
    default:
      return;
  }
}

function makeLetBinding(
  stmt: LetStmt,
  analysis: CheckResult | undefined,
): LocalBinding {
  const checkedType =
    analysis?.localTypes.get(stmt) ??
    // A deferred declaration's `init` is the parser's zero-width placeholder
    // and the checker never types it — only the annotation carries the type.
    (stmt.deferred !== true ? analysis?.typeOf.get(stmt.init) : undefined);
  const typeText =
    checkedType !== undefined && checkedType.kind !== "error"
      ? formatRhoType(checkedType)
      : stmt.type !== undefined
        ? formatTypeExpr(stmt.type)
        : "unknown";
  const binding: LocalBinding = {
    kind: "let",
    name: stmt.name,
    nameSpan: stmt.nameSpan,
    isMut: stmt.isMut,
    typeText,
  };
  if (stmt.deferred === true) {
    binding.deferred = true;
  }
  if (checkedType !== undefined && checkedType.kind !== "error") {
    binding.resolvedType = checkedType;
  }
  return binding;
}

function collectLocalsInBlock(
  block: BlockExpr,
  offset: number,
  analysis: CheckResult | undefined,
  locals: Map<string, LocalBinding>,
): void {
  for (const stmt of block.stmts) {
    if (stmt.span.start > offset) {
      break;
    }
    if (stmt.kind === "LetStmt") {
      // If cursor is inside the initializer of `let x = expr`, descend before
      // introducing `x` so `let x = x + 1` resolves to the outer `x`.
      if (spanContainsInclusive(stmt.init.span, offset)) {
        collectLocalsInExpr(stmt.init, offset, analysis, locals);
        return;
      }
      if (stmt.destructure !== undefined) {
        // `let (a, b) = t;`: each name binds its own tuple field type once
        // the pattern is past (mid-pattern has no bindings visible yet).
        if (spanContainsInclusive(stmt.destructure.span, offset)) {
          return;
        }
        for (const { name, binding } of letDestructureBindings(stmt, analysis)) {
          locals.set(name, binding);
        }
        continue;
      }
      if (
        spanContainsInclusive(stmt.nameSpan, offset) ||
        stmt.span.end <= offset
      ) {
        locals.set(stmt.name, makeLetBinding(stmt, analysis));
      }
      if (spanContainsInclusive(stmt.nameSpan, offset)) {
        return;
      }
      continue;
    }

    if (spanContainsInclusive(stmt.span, offset)) {
      collectLocalsInStmt(stmt, offset, analysis, locals);
      return;
    }
  }

  if (
    block.tail !== undefined &&
    spanContainsInclusive(block.tail.span, offset)
  ) {
    collectLocalsInExpr(block.tail, offset, analysis, locals);
  }
}

function collectLocalsInStmt(
  stmt: Stmt,
  offset: number,
  analysis: CheckResult | undefined,
  locals: Map<string, LocalBinding>,
): void {
  switch (stmt.kind) {
    case "WhileStmt":
      if (spanContainsInclusive(stmt.cond.span, offset)) {
        collectLocalsInExpr(stmt.cond, offset, analysis, locals);
      } else if (spanContainsInclusive(stmt.body.span, offset)) {
        // A `while let` header's bindings re-bind every iteration and live
        // in the body: collect the pattern the way a match arm's is.
        if (stmt.letPattern !== undefined) {
          collectPatternBindings(stmt.letPattern, analysis, locals);
        }
        collectLocalsInBlock(stmt.body, offset, analysis, locals);
      } else if (
        stmt.letPattern !== undefined &&
        spanContainsInclusive(stmt.letPattern.span, offset)
      ) {
        // The caret sits on the pattern itself: its bindings are what the
        // position declares.
        collectPatternBindings(stmt.letPattern, analysis, locals);
      }
      return;
    case "ForStmt": {
      // Inside the iterable the loop variable does not exist yet; from its
      // name onward it is an immutable binding whose type the checker resolved.
      const iterable =
        stmt.iterable.kind === "range"
          ? [stmt.iterable.start, stmt.iterable.end]
          : [stmt.iterable.expr];
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        iterable.push(stmt.second.iterable.expr);
      }
      for (const part of iterable) {
        if (spanContainsInclusive(part.span, offset)) {
          collectLocalsInExpr(part, offset, analysis, locals);
          return;
        }
      }
      if (stmt.destructure !== undefined) {
        // `for (k, v) in m`: each name binds its own tuple field type; the
        // whole-pattern span itself has no bindings visible yet.
        if (spanContainsInclusive(stmt.destructure.span, offset)) {
          return;
        }
        for (const { name, binding } of forDestructureBindings(stmt, analysis)) {
          locals.set(name, binding);
        }
      } else if (
        spanContainsInclusive(stmt.nameSpan, offset) ||
        stmt.nameSpan.end <= offset
      ) {
        locals.set(stmt.name, forVarBinding(stmt, analysis).binding);
        if (spanContainsInclusive(stmt.nameSpan, offset)) {
          return;
        }
        if (stmt.second !== undefined) {
          locals.set(stmt.second.name, forZipSecondBinding(stmt, analysis).binding);
          if (spanContainsInclusive(stmt.second.nameSpan, offset)) {
            return;
          }
        }
      }
      collectLocalsInBlock(stmt.body, offset, analysis, locals);
      return;
    }
    case "AssignStmt":
      if (
        stmt.target.kind === "FieldTarget" &&
        spanContainsInclusive(stmt.target.object.span, offset)
      ) {
        collectLocalsInExpr(stmt.target.object, offset, analysis, locals);
      } else if (spanContainsInclusive(stmt.value.span, offset)) {
        collectLocalsInExpr(stmt.value, offset, analysis, locals);
      }
      return;
    case "ReturnStmt":
      if (
        stmt.value !== undefined &&
        spanContainsInclusive(stmt.value.span, offset)
      ) {
        collectLocalsInExpr(stmt.value, offset, analysis, locals);
      }
      return;
    case "ExprStmt":
      collectLocalsInExpr(stmt.expr, offset, analysis, locals);
      return;
    default:
      return;
  }
}

/**
 * Whether an initializing assignment to `name` (`x = …`, plain `=` only — a
 * compound form is a read, and a field or index write reads `x` to reach the
 * place) stands anywhere before `before` in `fn`'s body. Assignments inside
 * closure bodies are skipped: they run when the closure runs, not where the
 * closure stands, and the checker's flow never lets them out. This is the
 * analysis's one sound statement about a deferred binding's state: with no
 * such assignment textually before the position, every read there is
 * unassigned — exactly the checker's use-before-assignment error. The
 * converse (an assignment seen) proves nothing about a given position —
 * branch joins and loop exits decide — so callers stay hedged there.
 */
function deferredAssignmentSeen(fn: FnDecl, name: string, before: number): boolean {
  const seen = (expr: Expr): boolean => {
    switch (expr.kind) {
      case "BlockExpr":
        return seenInBlock(expr);
      case "IfExpr":
        return (
          seen(expr.cond) ||
          seenInBlock(expr.thenBranch) ||
          (expr.elseBranch !== undefined && seen(expr.elseBranch))
        );
      case "MatchExpr":
        return (
          seen(expr.scrutinee) ||
          expr.arms.some(
            (arm) =>
              seen(arm.body) || (arm.guard !== undefined && seen(arm.guard)),
          )
        );
      case "LoopExpr":
        return seenInBlock(expr.body);
      case "UnaryExpr":
        return seen(expr.operand);
      case "BinaryExpr":
        return seen(expr.left) || seen(expr.right);
      case "CallExpr":
        return seen(expr.callee) || expr.args.some((arg) => seen(arg));
      case "FieldExpr":
        return seen(expr.object);
      case "StructLitExpr":
        return expr.fields.some((field) => seen(field.value)) || (expr.base !== undefined && seen(expr.base));
      case "TupleExpr":
        return expr.elems.some((elem) => seen(elem));
      case "InterpStringExpr":
        // A block interpolated whole can carry the assignment (`"${ { x = 1;
        // x } }"`); a plain part cannot, and scanning it is exact.
        return expr.parts.some(
          (part) => part.kind === "expr" && seen(part.expr),
        );
      // A closure body's assignments run when the closure runs; they never
      // initialize for code outside it.
      case "ClosureExpr":
        return false;
      default:
        return false;
    }
  };
  const seenStmt = (stmt: Stmt): boolean => {
    switch (stmt.kind) {
      case "AssignStmt":
        // Plain `=` to the name itself: a compound form is a read, and a
        // field or index write reads `x` to reach the place.
        return (
          stmt.op === "=" &&
          stmt.target.kind === "VarTarget" &&
          stmt.target.name === name
        );
      case "WhileStmt":
        return seen(stmt.cond) || seenInBlock(stmt.body);
      case "ForStmt": {
        const iterable =
          stmt.iterable.kind === "range"
            ? [stmt.iterable.start, stmt.iterable.end]
            : [stmt.iterable.expr];
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          iterable.push(stmt.second.iterable.expr);
        }
        return iterable.some((part) => seen(part)) || seenInBlock(stmt.body);
      }
      case "ReturnStmt":
        return stmt.value !== undefined && seen(stmt.value);
      case "ExprStmt":
        return seen(stmt.expr);
      case "LetStmt":
        // A nested block in an initializer can carry an assignment; the
        // placeholder init of a deferred declaration cannot.
        return stmt.deferred !== true && seen(stmt.init);
      default:
        return false;
    }
  };
  const seenInBlock = (block: BlockExpr): boolean => {
    for (const stmt of block.stmts) {
      if (stmt.span.start > before) break; // entirely past the position
      if (seenStmt(stmt)) return true;
      if (stmt.span.end > before) break; // straddles it: later stmts follow it
    }
    // A completed block's tail can carry the assignment too (an `if` tail
    // assigning in both arms is the checker's "assigned at the join"); a tail
    // the position sits inside is scanned whole, which can only hedge.
    return block.tail !== undefined && block.tail.span.start <= before
      ? seen(block.tail)
      : false;
  };
  return seenInBlock(fn.body);
}

/** One name-to-binding pair, in the order the maps were filled. */
interface LocalBindingPair {
  name: string;
  binding: LocalBinding;
}

/** A parameter's binding, its type the checker's resolution when it has one. */
function fnParamBindings(
  fn: FnDecl,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const sig = signatureForFnDecl(analysis, fn);
  const params: LocalBindingPair[] = [];
  for (let i = 0; i < fn.params.length; i++) {
    const param = fn.params[i]!;
    const sigParam = sig?.params[i];
    const resolved =
      sigParam !== undefined && sigParam.type.kind !== "error"
        ? sigParam.type
        : undefined;
    const binding: LocalBinding = {
      kind: "param",
      name: param.name,
      nameSpan: param.nameSpan,
      isMut: false,
      typeText:
        resolved !== undefined
          ? formatRhoType(resolved)
          : formatTypeExpr(param.type),
    };
    if (resolved !== undefined) {
      binding.resolvedType = resolved;
    }
    params.push({ name: param.name, binding });
  }
  return params;
}

/**
 * A destructuring `let (a, b) = t;`'s bindings, each name its tuple field's
 * type once the checker resolved the tuple (empty when it did not — the
 * walkers then introduce nothing).
 */
function letDestructureBindings(
  stmt: LetStmt,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const tupleType = analysis?.localTypes.get(stmt);
  if (tupleType === undefined || tupleType.kind !== "struct") return [];
  const pairs: LocalBindingPair[] = [];
  stmt.destructure!.elems.forEach((elem, i) => {
    if (elem.kind !== "name" || elem.wildcard) return;
    const slot = tupleType.def.fields[i];
    const binding: LocalBinding = {
      kind: "let",
      name: elem.name,
      nameSpan: elem.nameSpan,
      isMut: false,
      typeText: slot !== undefined ? formatRhoType(slot.type) : "unknown",
    };
    if (slot !== undefined) {
      binding.resolvedType = slot.type;
    }
    pairs.push({ name: elem.name, binding });
  });
  return pairs;
}

/** A plain `for x in e` loop variable, its type the checker's resolution. */
function forVarBinding(stmt: ForStmt, analysis: CheckResult | undefined): LocalBindingPair {
  const checkedType = analysis?.forVarTypes.get(stmt);
  const binding: LocalBinding = {
    kind: "for",
    name: stmt.name,
    nameSpan: stmt.nameSpan,
    isMut: false,
    typeText:
      checkedType !== undefined && checkedType.kind !== "error"
        ? formatRhoType(checkedType)
        : "unknown",
  };
  if (checkedType !== undefined && checkedType.kind !== "error") {
    binding.resolvedType = checkedType;
  }
  return { name: stmt.name, binding };
}

/**
 * The zip form's SECOND element binding (`for a, b in xs, ys`): typed by the
 * checker's forZipTypes, the same way the first binding reads forVarTypes.
 */
function forZipSecondBinding(stmt: ForStmt, analysis: CheckResult | undefined): LocalBindingPair {
  const second = stmt.second!;
  const checkedType = analysis?.forZipTypes.get(stmt)?.[1];
  const binding: LocalBinding = {
    kind: "for",
    name: second.name,
    nameSpan: second.nameSpan,
    isMut: false,
    typeText:
      checkedType !== undefined && checkedType.kind !== "error"
        ? formatRhoType(checkedType)
        : "unknown",
  };
  if (checkedType !== undefined && checkedType.kind !== "error") {
    binding.resolvedType = checkedType;
  }
  return { name: second.name, binding };
}

/** A destructuring `for (k, v) in m`'s bindings, one per tuple field. */
function forDestructureBindings(
  stmt: ForStmt,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const pairType = analysis?.forVarTypes.get(stmt);
  if (pairType === undefined || pairType.kind !== "struct") return [];
  const pairs: LocalBindingPair[] = [];
  stmt.destructure!.elems.forEach((elem, i) => {
    if (elem.kind !== "name" || elem.wildcard) return;
    const slot = pairType.def.fields[i];
    const binding: LocalBinding = {
      kind: "for",
      name: elem.name,
      nameSpan: elem.nameSpan,
      isMut: false,
      typeText: slot !== undefined ? formatRhoType(slot.type) : "unknown",
    };
    if (slot !== undefined) {
      binding.resolvedType = slot.type;
    }
    pairs.push({ name: elem.name, binding });
  });
  return pairs;
}

/** A closure parameter, its type the expected fn type's inference when read. */
function closureParamBinding(
  param: Param,
  inferred: RhoType | undefined,
): LocalBindingPair {
  const binding: LocalBinding = {
    kind: "param",
    name: param.name,
    nameSpan: param.nameSpan,
    isMut: false,
    typeText:
      inferred !== undefined && inferred.kind !== "error"
        ? formatRhoType(inferred)
        : formatTypeExpr(param.type),
    ...(inferred !== undefined && inferred.kind !== "error"
      ? { resolvedType: inferred }
      : {}),
  };
  return { name: param.name, binding };
}

/** Every pattern binding in insertion order (the map fill, captured). */
function patternBindingPairs(
  pattern: Pattern,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const out = new Map<string, LocalBinding>();
  collectPatternBindings(pattern, analysis, out);
  return [...out].map(([name, binding]) => ({ name, binding }));
}

/**
 * Every local binding visible at `offset` inside `fn`, answered by the direct
 * block walk. Kept as the exactness baseline for the interval index that
 * serves the exported `collectVisibleLocals` (and as the fallback for a
 * binding site whose index was built against a different analysis); the index
 * encodes the same walk's visibility regions, this function is its spec.
 */
export function collectVisibleLocalsWalk(
  fn: FnDecl,
  offset: number,
  analysis: CheckResult | undefined,
): Map<string, LocalBinding> {
  const locals = new Map<string, LocalBinding>();
  for (const { name, binding } of fnParamBindings(fn, analysis)) {
    locals.set(name, binding);
  }

  if (spanContainsInclusive(fn.body.span, offset)) {
    collectLocalsInBlock(fn.body, offset, analysis, locals);
  }

  return locals;
}

export type AstContext =
  | { kind: "type"; name: string; span: Span }
  | { kind: "fnDecl"; decl: FnDecl }
  | { kind: "structDecl"; decl: StructDecl }
  | { kind: "structFieldDecl"; structDecl: StructDecl; field: StructField }
  | { kind: "enumDecl"; decl: EnumDecl }
  | { kind: "enumVariantDecl"; enumDecl: EnumDecl; variant: EnumVariant }
  | { kind: "fieldAccess"; object: Expr; field: string; fieldSpan: Span }
  | { kind: "structLitName"; structName: string; span: Span }
  | { kind: "structLitField"; structName: string; field: string; fieldSpan: Span }
  | { kind: "path"; expr: PathExpr }
  | { kind: "variantPat"; pat: VariantPat };

function findContextInTypeExpr(
  typeExpr: TypeExpr,
  offset: number,
): AstContext | undefined {
  if (!spanContainsInclusive(typeExpr.span, offset)) return undefined;
  if (typeExpr.kind === "NamedType") {
    for (const arg of typeExpr.typeArgs) {
      const inner = findContextInTypeExpr(arg, offset);
      if (inner !== undefined) return inner;
    }
    return { kind: "type", name: typeExpr.name, span: typeExpr.span };
  }
  // The trait name of a `dyn Trait` type: the name resolves through the
  // ordinary type-position machinery (hover shows the trait declaration).
  if (typeExpr.kind === "DynTypeExpr") {
    return { kind: "type", name: typeExpr.name, span: typeExpr.span };
  }
  return undefined;
}

function findContextInPattern(
  pattern: Pattern,
  offset: number,
): AstContext | undefined {
  if (!spanContainsInclusive(pattern.span, offset)) return undefined;
  if (pattern.kind === "VariantPat") {
    for (const field of pattern.fields) {
      if (spanContainsInclusive(field.span, offset)) {
        const inner = findContextInPattern(field, offset);
        if (inner !== undefined) return inner;
        return undefined;
      }
    }
    return { kind: "variantPat", pat: pattern };
  }
  return undefined;
}

function findContextInExpr(expr: Expr, offset: number): AstContext | undefined {
  if (!spanContainsInclusive(expr.span, offset)) return undefined;
  switch (expr.kind) {
    case "PathExpr":
      return { kind: "path", expr };
    case "IdentExpr":
      // A resolved analysis's merged module rewrites every qualified use
      // (`sort.byCmp`) into one identifier carrying the qualified name —
      // the merge's own spelling rule. The path contexts the qualified
      // queries read are the same spelling split on `.`, so a use under a
      // resolved analysis answers exactly like one under a plain parse
      // (only a merged module produces qualified-name identifiers; a plain
      // parse keeps its PathExpr nodes).
      if (expr.name.includes(".")) {
        return {
          kind: "path",
          expr: { kind: "PathExpr", segments: expr.name.split("."), span: expr.span },
        };
      }
      return undefined;
    case "FieldExpr":
      if (spanContainsInclusive(expr.fieldSpan, offset)) {
        return {
          kind: "fieldAccess",
          object: expr.object,
          field: expr.field,
          fieldSpan: expr.fieldSpan,
        };
      }
      return findContextInExpr(expr.object, offset);
    case "StructLitExpr":
      if (spanContainsInclusive(expr.nameSpan, offset)) {
        return {
          kind: "structLitName",
          structName: expr.name,
          span: expr.nameSpan,
        };
      }
      for (const field of expr.fields) {
        if (spanContainsInclusive(field.nameSpan, offset)) {
          return {
            kind: "structLitField",
            structName: expr.name,
            field: field.name,
            fieldSpan: field.nameSpan,
          };
        }
        const inner = findContextInExpr(field.value, offset);
        if (inner !== undefined) return inner;
      }
      return undefined;
    case "CallExpr": {
      const inCallee = findContextInExpr(expr.callee, offset);
      if (inCallee !== undefined) return inCallee;
      for (const arg of expr.args) {
        const inArg = findContextInExpr(arg, offset);
        if (inArg !== undefined) return inArg;
      }
      return undefined;
    }
    case "CastExpr":
      // `x as T`: the converted expression's positions keep their contexts
      // (a method call under a cast hovers like a bare one); the cast's own
      // type is a type position.
      return (
        findContextInExpr(expr.expr, offset) ??
        findContextInTypeExpr(expr.targetType, offset)
      );
    case "TryExpr":
      // `x?`: the `?` is punctuation; the tried expression's positions are
      // the ones that mean anything.
      return findContextInExpr(expr.expr, offset);
    case "UnaryExpr":
      return findContextInExpr(expr.operand, offset);
    case "BinaryExpr":
      return (
        findContextInExpr(expr.left, offset) ??
        findContextInExpr(expr.right, offset)
      );
    case "InterpStringExpr":
      // A `${...}` part's sub-expression is a full expression the checker
      // type-checks; the context walk descends into it so a use inside an
      // interpolation resolves exactly like the same text outside a string.
      for (const part of expr.parts) {
        if (part.kind !== "expr") continue;
        const inPart = findContextInExpr(part.expr, offset);
        if (inPart !== undefined) return inPart;
      }
      return undefined;
    case "BlockExpr":
      return findContextInBlock(expr, offset);
    case "IfExpr":
      // An `if let` pattern is a context of its own (hover/rename on a
      // binding inside it), checked before the matched expression.
      if (expr.letPattern !== undefined && spanContainsInclusive(expr.letPattern.span, offset)) {
        return findContextInPattern(expr.letPattern, offset);
      }
      return (
        findContextInExpr(expr.cond, offset) ??
        findContextInBlock(expr.thenBranch, offset) ??
        (expr.elseBranch !== undefined
          ? expr.elseBranch.kind === "IfExpr"
            ? findContextInExpr(expr.elseBranch, offset)
            : findContextInBlock(expr.elseBranch, offset)
          : undefined)
      );
    case "MatchExpr": {
      const inScrutinee = findContextInExpr(expr.scrutinee, offset);
      if (inScrutinee !== undefined) return inScrutinee;
      for (const arm of expr.arms) {
        if (spanContainsInclusive(arm.span, offset)) {
          const inPat = findContextInPattern(arm.pattern, offset);
          if (inPat !== undefined) return inPat;
          return findContextInExpr(arm.body, offset);
        }
      }
      return undefined;
    }
    case "LoopExpr":
      return findContextInBlock(expr.body, offset);
    default:
      return undefined;
  }
}

function findContextInStmt(stmt: Stmt, offset: number): AstContext | undefined {
  if (!spanContainsInclusive(stmt.span, offset)) return undefined;
  switch (stmt.kind) {
    case "LetStmt":
      if (stmt.type !== undefined) {
        const inType = findContextInTypeExpr(stmt.type, offset);
        if (inType !== undefined) return inType;
      }
      return findContextInExpr(stmt.init, offset);
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") {
        if (spanContainsInclusive(stmt.target.fieldSpan, offset)) {
          return {
            kind: "fieldAccess",
            object: stmt.target.object,
            field: stmt.target.field,
            fieldSpan: stmt.target.fieldSpan,
          };
        }
        const inObj = findContextInExpr(stmt.target.object, offset);
        if (inObj !== undefined) return inObj;
      }
      return findContextInExpr(stmt.value, offset);
    case "WhileStmt":
      // A `while let` pattern is a context of its own, before the matched
      // expression.
      if (stmt.letPattern !== undefined && spanContainsInclusive(stmt.letPattern.span, offset)) {
        return findContextInPattern(stmt.letPattern, offset);
      }
      return (
        findContextInExpr(stmt.cond, offset) ??
        findContextInBlock(stmt.body, offset)
      );
    case "ReturnStmt":
      return stmt.value !== undefined
        ? findContextInExpr(stmt.value, offset)
        : undefined;
    case "ExprStmt":
      return findContextInExpr(stmt.expr, offset);
    default:
      return undefined;
  }
}

function findContextInBlock(
  block: BlockExpr,
  offset: number,
): AstContext | undefined {
  if (!spanContainsInclusive(block.span, offset)) return undefined;
  for (const stmt of block.stmts) {
    const inner = findContextInStmt(stmt, offset);
    if (inner !== undefined) return inner;
  }
  if (block.tail !== undefined) {
    return findContextInExpr(block.tail, offset);
  }
  return undefined;
}

/**
 * The trait name a type-parameter bound names at `offset`, if any: bounds are
 * plain identifier lists in the grammar (`fn f[T: Draw + Clone]`), so they
 * are scanned by span, not through `findContextInTypeExpr`.
 */
function findContextInBounds(
  bounds: TypeParamBound[] | undefined,
  offset: number,
): AstContext | undefined {
  if (bounds === undefined) return undefined;
  for (const bound of bounds) {
    for (const trait of bound.traits) {
      if (spanContainsInclusive(trait.nameSpan, offset)) {
        return { kind: "type", name: trait.name, span: trait.nameSpan };
      }
    }
  }
  return undefined;
}

/**
 * What the AST node at `offset` is: a declaration name, a type position, a
 * field access, a struct literal field, a (possibly qualified) path or a
 * variant pattern, answered by the direct descent from the module root. Kept
 * as the exactness baseline for the interval index that serves the exported
 * `findAstContext` (and as the fallback for a module with no index); the
 * index records the same walk's answer regions, this function is its spec.
 */
export function findAstContextWalk(module: Module, offset: number): AstContext | undefined {
  for (const item of module.items) {
    if (!spanContainsInclusive(item.span, offset)) continue;
    switch (item.kind) {
      case "FnDecl":
        if (spanContainsInclusive(item.nameSpan, offset)) {
          return { kind: "fnDecl", decl: item };
        }
        const inBounds = findContextInBounds(item.typeParamBounds, offset);
        if (inBounds !== undefined) return inBounds;
        for (const param of item.params) {
          const inType = findContextInTypeExpr(param.type, offset);
          if (inType !== undefined) return inType;
        }
        if (item.returnType !== undefined) {
          const inRet = findContextInTypeExpr(item.returnType, offset);
          if (inRet !== undefined) return inRet;
        }
        return findContextInBlock(item.body, offset);
      case "StructDecl":
        if (spanContainsInclusive(item.nameSpan, offset)) {
          return { kind: "structDecl", decl: item };
        }
        const structBounds = findContextInBounds(item.typeParamBounds, offset);
        if (structBounds !== undefined) return structBounds;
        for (const field of item.fields) {
          if (spanContainsInclusive(field.nameSpan, offset)) {
            return { kind: "structFieldDecl", structDecl: item, field };
          }
          const inType = findContextInTypeExpr(field.type, offset);
          if (inType !== undefined) return inType;
        }
        return undefined;
      case "EnumDecl":
        if (spanContainsInclusive(item.nameSpan, offset)) {
          return { kind: "enumDecl", decl: item };
        }
        const enumBounds = findContextInBounds(item.typeParamBounds, offset);
        if (enumBounds !== undefined) return enumBounds;
        for (const variant of item.variants) {
          if (spanContainsInclusive(variant.nameSpan, offset)) {
            return { kind: "enumVariantDecl", enumDecl: item, variant };
          }
          if (variant.payload !== undefined) {
            for (const payloadType of variant.payload) {
              const inType = findContextInTypeExpr(payloadType, offset);
              if (inType !== undefined) return inType;
            }
          }
        }
        return undefined;
      case "ImplDecl":
        // The impl header: the trait it implements and the type it is for.
        // The methods are function bodies like a free function's: the method
        // name hovers like a fn declaration, and the body's positions get the
        // same contexts (field access, struct literal, path) every other
        // function body gets.
        if (item.traitNameSpan !== undefined && spanContainsInclusive(item.traitNameSpan, offset)) {
          return { kind: "type", name: item.traitName ?? "<error>", span: item.traitNameSpan };
        }
        const inTargetType = findContextInTypeExpr(item.targetType, offset);
        if (inTargetType !== undefined) return inTargetType;
        for (const method of item.methods) {
          if (!spanContainsInclusive(method.span, offset)) continue;
          if (spanContainsInclusive(method.nameSpan, offset)) {
            return { kind: "fnDecl", decl: method };
          }
          const inBounds = findContextInBounds(method.typeParamBounds, offset);
          if (inBounds !== undefined) return inBounds;
          for (const param of method.params) {
            const inParamType = findContextInTypeExpr(param.type, offset);
            if (inParamType !== undefined) return inParamType;
          }
          if (method.returnType !== undefined) {
            const inRet = findContextInTypeExpr(method.returnType, offset);
            if (inRet !== undefined) return inRet;
          }
          return findContextInBlock(method.body, offset);
        }
        return undefined;
      case "TraitDecl":
        // A trait method's signature positions read like a fn declaration's:
        // the name gets the fnDecl context — the same identity a `dyn`
        // dispatch site resolves to — and its parameter and return types get
        // type contexts. There is no body; the signature is everything.
        for (const method of item.methods) {
          if (!spanContainsInclusive(method.span, offset)) continue;
          if (spanContainsInclusive(method.nameSpan, offset)) {
            return { kind: "fnDecl", decl: method as unknown as FnDecl };
          }
          for (const param of method.params) {
            const inParamType = findContextInTypeExpr(param.type, offset);
            if (inParamType !== undefined) return inParamType;
          }
          if (method.returnType !== undefined) {
            const inRet = findContextInTypeExpr(method.returnType, offset);
            if (inRet !== undefined) return inRet;
          }
          return undefined;
        }
        return undefined;
      default:
        break;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Visibility-interval index
// ---------------------------------------------------------------------------

/**
 * The offset queries above walk the AST from the module root on every call,
 * so a single-giant function made each identifier pay a whole-body walk per
 * keystroke. The interval index built here once per analysis answers the same
 * questions from byte intervals: every local binding records where it is
 * visible, every AST-context site records the interval that yields it, and a
 * position's answer is a binary search over intervals instead of a tree walk.
 * The `*Walk` functions are the spec — the index encodes their visibility
 * regions exactly, and the differential tests compare the two answers at
 * every offset of a battery of sources.
 *
 * Shadow law encoding: the walkers accumulate bindings outermost-first along
 * the descent path, so a nested binding of the same name overwrites the outer
 * map entry while keeping its first-insertion slot. The index reproduces this
 * by ordering each binding's intervals into a nesting forest (a piece's
 * parent is the piece it sits inside) and folding the containing pieces
 * outermost-first into the map — the inner binding lands last and wins the
 * value, the outer one keeps the key's insertion position.
 */

/** One visibility region of one binding group: inclusive byte bounds. */
interface ScopePiece {
  start: number;
  end: number;
  /** Index of the piece this one nests in, -1 for none. */
  parent: number;
  bindings: readonly LocalBindingPair[];
}

/** One function's visible-local intervals, with its parameters up front. */
interface FnScopeIndex {
  /** The analysis the binding values were read from; a mismatch falls back to the walk. */
  analysis: CheckResult | undefined;
  params: readonly LocalBindingPair[];
  /** Sorted by (start asc, end desc); `parent` links the nesting forest. */
  pieces: ScopePiece[];
  /** `pieces[i].start`, parallel array for the binary search. */
  starts: number[];
}

/** One AST-context answer region: inclusive byte bounds and the context. */
interface ContextPiece {
  start: number;
  end: number;
  context: AstContext;
}

/** One module's context intervals and its enclosing-function table. */
interface ModuleIndex {
  /**
   * Sorted by start. Pairwise disjoint by construction: each site's region
   * excludes every region the walk descends into, so a position's answer is
   * one binary search plus one containment check.
   */
  contextPieces: ContextPiece[];
  contextStarts: number[];
  /** Free functions and impl methods; disjoint spans, sorted by start. */
  enclosingFns: { start: number; end: number; fn: FnDecl }[];
  enclosingStarts: number[];
}

/**
 * Last index with `starts[i] <= offset`, -1 when every start is past it.
 */
function lastStartAtMost(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! <= offset) {
      at = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return at;
}

/**
 * The inclusive ranges of `[start, end]` minus the closed hole spans. The
 * walkers express "visible everywhere in this region except inside these
 * sub-spans" (an initializer, a destructure pattern, a `for` iterable); this
 * turns that into the interval pieces the index stores.
 */
function regionMinusHoles(
  start: number,
  end: number,
  holes: readonly Span[],
): { start: number; end: number }[] {
  const sorted = [...holes].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  let at = start;
  for (const hole of sorted) {
    if (hole.end < at) continue; // entirely before the filled range
    if (hole.start > at) out.push({ start: at, end: Math.min(hole.start - 1, end) });
    if (hole.end >= at) at = hole.end + 1;
  }
  if (at <= end) out.push({ start: at, end });
  return out.filter((piece) => piece.start <= piece.end);
}

/** Sort the raw pieces into a nesting forest with parent links. */
function buildScopePieces(
  raw: { start: number; end: number; bindings: readonly LocalBindingPair[] }[],
): { pieces: ScopePiece[]; starts: number[] } {
  const sorted = raw
    .filter((piece) => piece.start <= piece.end)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const pieces: ScopePiece[] = [];
  const stack: number[] = [];
  for (const piece of sorted) {
    // Degenerate (error-recovery) spans can make two constructs' regions
    // partially overlap; the reference walk answers with whichever it checks
    // first, so the later piece yields the overlapped bytes to it.
    let start = piece.start;
    const top = stack.length > 0 ? pieces[stack[stack.length - 1]!]! : undefined;
    if (top !== undefined && start <= top.end && piece.end > top.end) {
      start = top.end + 1;
    }
    if (start > piece.end) continue;
    pieces.push({ start, end: piece.end, parent: -1, bindings: piece.bindings });
    const at = pieces.length - 1;
    while (stack.length > 0 && pieces[stack[stack.length - 1]!]!.end < piece.end) {
      stack.pop();
    }
    pieces[at]!.parent = stack.length > 0 ? stack[stack.length - 1]! : -1;
    stack.push(at);
  }
  return { pieces, starts: pieces.map((piece) => piece.start) };
}

/**
 * One function's interval index: the parameters, then the visibility regions
 * of every binding site in the body. The build walk mirrors the reference
 * walk (`collectVisibleLocalsWalk` and its block/stmt/expr helpers) branch
 * for branch; a divergence shows up as a differential mismatch.
 */
function scopeIndexForFn(
  fn: FnDecl,
  analysis: CheckResult | undefined,
): FnScopeIndex {
  const raw: { start: number; end: number; bindings: readonly LocalBindingPair[] }[] = [];
  const record = (
    regions: readonly { start: number; end: number }[],
    bindings: readonly LocalBindingPair[],
  ): void => {
    // An empty group binds nothing (an unresolved destructure, say), so no
    // region of it may surface a stale entry.
    if (bindings.length === 0) return;
    for (const region of regions) {
      raw.push({ start: region.start, end: region.end, bindings });
    }
  };

  // The walk records regions unconditionally; the reference walk's position
  // gates (`spanContainsInclusive` at each step, the `stmt.span.start >
  // offset` break) all become containment facts of the recorded pieces, since
  // every piece stays inside the construct that gates it.
  const walkBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) walkStmt(stmt, block);
    if (block.tail !== undefined) walkExpr(block.tail);
  };

  const walkStmt = (stmt: Stmt, block: BlockExpr): void => {
    switch (stmt.kind) {
      case "LetStmt": {
        if (stmt.destructure !== undefined) {
          // `let (a, b) = t;`: the names bind from the statement's start minus
          // the pattern and the initializer — the caret on the `let` keyword
          // sees them, mid-pattern and inside the initializer nothing does.
          record(
            regionMinusHoles(stmt.span.start, block.span.end, [
              stmt.destructure.span,
              stmt.init.span,
            ]),
            letDestructureBindings(stmt, analysis),
          );
          walkExpr(stmt.init);
          return;
        }
        const pair: LocalBindingPair = { name: stmt.name, binding: makeLetBinding(stmt, analysis) };
        // The name's own span, then everything from the statement's end on:
        // the initializer and the type annotation are the gap between, where
        // `let x = x + 1` still resolves to the outer `x`. The initializer's
        // own span (a zero-width placeholder on a deferred declaration or a
        // recovered `let x = ;`) is a hole in both: the walk descends into it
        // and stops, so the binding is not visible there.
        record(
          regionMinusHoles(stmt.nameSpan.start, stmt.nameSpan.end, [stmt.init.span]),
          [pair],
        );
        record(
          regionMinusHoles(stmt.span.end, block.span.end, [stmt.init.span]),
          [pair],
        );
        walkExpr(stmt.init);
        return;
      }
      case "WhileStmt":
        // A `while let` header's bindings re-bind every iteration and live in
        // the pattern and the body; the condition never sees them.
        if (stmt.letPattern !== undefined) {
          record(
            [stmt.letPattern.span, stmt.body.span],
            patternBindingPairs(stmt.letPattern, analysis),
          );
        }
        walkExpr(stmt.cond);
        walkBlock(stmt.body);
        return;
      case "ForStmt": {
        // Inside the iterable the loop variable does not exist yet.
        const iterable =
          stmt.iterable.kind === "range"
            ? [stmt.iterable.start, stmt.iterable.end]
            : [stmt.iterable.expr];
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          iterable.push(stmt.second.iterable.expr);
        }
        for (const part of iterable) walkExpr(part);
        if (stmt.destructure !== undefined) {
          record(
            regionMinusHoles(stmt.span.start, stmt.span.end, [
              stmt.destructure.span,
              ...iterable.map((part) => part.span),
            ]),
            forDestructureBindings(stmt, analysis),
          );
        } else if (stmt.second !== undefined) {
          // The zip's two element bindings: each name binds from its own
          // span on (the other name's span and the iterables are holes), so
          // hover/completion on `b` answers with the second sequence's
          // element type.
          record(
            regionMinusHoles(stmt.nameSpan.start, stmt.span.end, [
              stmt.second.nameSpan,
              ...iterable.map((part) => part.span),
            ]),
            [forVarBinding(stmt, analysis)],
          );
          record(
            regionMinusHoles(stmt.second.nameSpan.start, stmt.span.end, iterable.map((part) => part.span)),
            [forZipSecondBinding(stmt, analysis)],
          );
        } else {
          record(
            regionMinusHoles(stmt.nameSpan.start, stmt.span.end, iterable.map((part) => part.span)),
            [forVarBinding(stmt, analysis)],
          );
        }
        walkBlock(stmt.body);
        return;
      }
      case "AssignStmt":
        if (stmt.target.kind === "FieldTarget") walkExpr(stmt.target.object);
        else walkExpr(stmt.value);
        return;
      case "ReturnStmt":
        if (stmt.value !== undefined) walkExpr(stmt.value);
        return;
      case "ExprStmt":
        walkExpr(stmt.expr);
        return;
      default:
        return;
    }
  };

  const walkExpr = (expr: Expr): void => {
    switch (expr.kind) {
      case "BlockExpr":
        walkBlock(expr);
        return;
      case "LoopExpr":
        // The loop expression's body is the block its bindings live in: a
        // `for` (the zip included) or a `let` inside a `loop` initializer
        // records its scope pieces the way a statement-position one does.
        walkBlock(expr.body);
        return;
      case "IfExpr":
        // An `if let` header's bindings live in the pattern and the
        // then-branch; the condition and the else branch never see them.
        if (expr.letPattern !== undefined) {
          record(
            [expr.letPattern.span, expr.thenBranch.span],
            patternBindingPairs(expr.letPattern, analysis),
          );
        }
        walkExpr(expr.cond);
        walkBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "IfExpr") walkExpr(expr.elseBranch);
          else walkBlock(expr.elseBranch);
        }
        return;
      case "MatchExpr":
        walkExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          // An arm's bindings run from its first position to its end: the
          // pattern, the guard and the body all see them.
          record([{ start: arm.span.start, end: arm.span.end }], patternBindingPairs(arm.pattern, analysis));
          walkExpr(arm.body);
        }
        return;
      case "UnaryExpr":
        walkExpr(expr.operand);
        return;
      case "BinaryExpr":
        walkExpr(expr.left);
        walkExpr(expr.right);
        return;
      case "CallExpr":
        walkExpr(expr.callee);
        for (const arg of expr.args) walkExpr(arg);
        return;
      case "FieldExpr":
        walkExpr(expr.object);
        return;
      case "StructLitExpr":
        for (const field of expr.fields) walkExpr(field.value);
        if (expr.base !== undefined) walkExpr(expr.base);
        return;
      case "InterpStringExpr":
        for (const part of expr.parts) {
          if (part.kind === "expr") walkExpr(part.expr);
        }
        return;
      case "TupleExpr":
        for (const elem of expr.elems) walkExpr(elem);
        return;
      case "ClosureExpr": {
        // Closure parameters shadow outer names from their own names to the
        // closure's end; captured outer names are outer pieces here the same
        // way the reference walk has them already in the map.
        const closureType = analysis?.typeOf.get(expr);
        const inferredParams =
          closureType !== undefined && closureType.kind === "fn"
            ? closureType.params
            : undefined;
        for (let paramIndex = 0; paramIndex < expr.params.length; paramIndex++) {
          const param = expr.params[paramIndex]!;
          record(
            [{ start: param.nameSpan.start, end: expr.span.end }],
            [closureParamBinding(param, inferredParams?.[paramIndex])],
          );
        }
        walkBlock(expr.body);
        return;
      }
      default:
        return;
    }
  };

  walkBlock(fn.body);

  // The reference walk adds body bindings only for positions inside the
  // body's span; clipping every piece to that span is the exact interval form
  // of the gate.
  const gate = fn.body.span;
  const clipped = raw
    .map((piece) => ({
      start: Math.max(piece.start, gate.start),
      end: Math.min(piece.end, gate.end),
      bindings: piece.bindings,
    }))
    .filter((piece) => piece.start <= piece.end);
  const { pieces, starts } = buildScopePieces(clipped);
  return { analysis, params: fnParamBindings(fn, analysis), pieces, starts };
}

/** The locals visible at `offset`, folded from the containing pieces. */
function visibleLocalsFromIndex(
  index: FnScopeIndex,
  offset: number,
): Map<string, LocalBinding> {
  const locals = new Map<string, LocalBinding>();
  for (const { name, binding } of index.params) {
    locals.set(name, binding);
  }
  // The containing pieces, collected child-first up the nesting chain; a
  // position's visible bindings are exactly its containing pieces, so the
  // outermost-first fold replays the reference walk's map fill.
  const chain: ScopePiece[] = [];
  for (let i = lastStartAtMost(index.starts, offset); i >= 0; i = index.pieces[i]!.parent) {
    const piece = index.pieces[i]!;
    if (piece.start <= offset && offset <= piece.end) chain.push(piece);
  }
  for (let k = chain.length; k-- > 0; ) {
    for (const { name, binding } of chain[k]!.bindings) {
      locals.set(name, binding);
    }
  }
  return locals;
}

/**
 * One visible binding by name, answered without folding the whole map: the
 * innermost containing piece that binds `name` is what the folded map's
 * `get` would return (a nested binding overwrites the outer entry), and the
 * parameters sit under every piece. The per-identifier queries ask for one
 * name each, so this keeps a giant function's token walk linear.
 */
function visibleLocalBindingFromIndex(
  index: FnScopeIndex,
  offset: number,
  name: string,
): LocalBinding | undefined {
  for (let i = lastStartAtMost(index.starts, offset); i >= 0; i = index.pieces[i]!.parent) {
    const piece = index.pieces[i]!;
    if (piece.start <= offset && offset <= piece.end) {
      for (const pair of piece.bindings) {
        if (pair.name === name) return pair.binding;
      }
    }
  }
  for (const param of index.params) {
    if (param.name === name) return param.binding;
  }
  return undefined;
}

/**
 * One local binding visible at `offset` inside `fn`, by name — the indexed
 * form of `collectVisibleLocals(fn, offset, analysis).get(name)` (the
 * reference walk when this function's cached index was built against a
 * different analysis).
 */
export function visibleLocalAt(
  fn: FnDecl,
  offset: number,
  name: string,
  analysis: CheckResult | undefined,
): LocalBinding | undefined {
  const index = fnScopeIndexOf(fn, analysis);
  if (index === undefined) {
    return collectVisibleLocalsWalk(fn, offset, analysis).get(name);
  }
  return visibleLocalBindingFromIndex(index, offset, name);
}

/**
 * The module's context intervals and enclosing-function table. The context
 * build walk mirrors `findAstContextWalk` branch for branch; each answer
 * site's region is its span minus the sub-spans the walk descends into first,
 * so the deepest (only) containing piece is exactly what the walk returns.
 * Every place the reference walk answers terminally — a declaration name, a
 * gate that returns regardless of what the descent below yields — claims its
 * region, and later-recorded pieces are clipped against the claims: when a
 * degenerate (error-recovery) AST makes two constructs' spans overlap, the
 * walk answers with whichever it checks first, and so does the index.
 */
function buildModuleIndex(module: Module): ModuleIndex {
  const raw: { start: number; end: number; context: AstContext }[] = [];
  const claimed: { start: number; end: number }[] = [];

  /** First part of `[start, end]` already claimed, in `at`-order. */
  const claimedAt = (start: number): number => {
    let lo = 0;
    let hi = claimed.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (claimed[mid]!.end < start) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  /** The sub-regions of `[start, end]` no earlier-recorded piece claimed. */
  const unclaimed = (start: number, end: number): { start: number; end: number }[] => {
    const out: { start: number; end: number }[] = [];
    let at = start;
    for (let i = claimedAt(start); i < claimed.length && claimed[i]!.start <= end; i++) {
      const region = claimed[i]!;
      if (region.start > at) out.push({ start: at, end: region.start - 1 });
      if (region.end >= at) at = region.end + 1;
    }
    if (at <= end) out.push({ start: at, end });
    return out.filter((piece) => piece.start <= piece.end);
  };
  const claim = (start: number, end: number): void => {
    if (start > end) return;
    let at = claimedAt(start);
    let s = start;
    let e = end;
    while (at < claimed.length && claimed[at]!.start <= e + 1) {
      s = Math.min(s, claimed[at]!.start);
      e = Math.max(e, claimed[at]!.end);
      claimed.splice(at, 1);
    }
    claimed.splice(at, 0, { start: s, end: e });
  };
  const record = (
    regions: readonly { start: number; end: number }[],
    context: AstContext,
  ): void => {
    for (const region of regions) {
      for (const piece of unclaimed(region.start, region.end)) {
        raw.push({ start: piece.start, end: piece.end, context });
        claim(piece.start, piece.end);
      }
    }
  };
  /** A gate the reference walk answers terminally: later pieces yield it. */
  const claimTerminal = (span: Span): void => {
    claim(span.start, span.end);
  };

  // A named type answers everywhere except inside a type argument that
  // answers itself (another named type, `dyn Trait`): the reference walk's
  // argument loop falls through an argument it cannot resolve (a tuple type,
  // say) and names the outer type there. A `dyn Trait` names its trait across
  // the whole span.
  const walkTypeExpr = (typeExpr: TypeExpr): void => {
    if (typeExpr.kind === "NamedType") {
      for (const arg of typeExpr.typeArgs) walkTypeExpr(arg);
      const holes = typeExpr.typeArgs
        .filter((arg) => arg.kind === "NamedType" || arg.kind === "DynTypeExpr")
        .map((arg) => arg.span);
      record(
        regionMinusHoles(typeExpr.span.start, typeExpr.span.end, holes),
        { kind: "type", name: typeExpr.name, span: typeExpr.span },
      );
      return;
    }
    if (typeExpr.kind === "DynTypeExpr") {
      record([typeExpr.span], { kind: "type", name: typeExpr.name, span: typeExpr.span });
    }
  };

  const walkBounds = (bounds: TypeParamBound[] | undefined): void => {
    if (bounds === undefined) return;
    for (const bound of bounds) {
      for (const trait of bound.traits) {
        record([trait.nameSpan], { kind: "type", name: trait.name, span: trait.nameSpan });
      }
    }
  };

  // A variant pattern's name answers except inside a field's subpattern —
  // the reference walk stops at a field whose subpattern yields nothing, and
  // the hole encodes that: no piece covers it, so the answer stays undefined.
  const walkPattern = (pattern: Pattern): void => {
    if (pattern.kind === "VariantPat") {
      for (const field of pattern.fields) walkPattern(field);
      record(
        regionMinusHoles(pattern.span.start, pattern.span.end, pattern.fields.map((field) => field.span)),
        { kind: "variantPat", pat: pattern },
      );
    }
  };

  const walkExpr = (expr: Expr): void => {
    switch (expr.kind) {
      case "PathExpr":
        record([expr.span], { kind: "path", expr });
        return;
      case "IdentExpr":
        // A resolved analysis's merged module rewrites every qualified use
        // (`sort.byCmp`) into one identifier carrying the qualified name —
        // the path contexts the qualified queries read are the same spelling
        // split on `.`.
        if (expr.name.includes(".")) {
          record([expr.span], {
            kind: "path",
            expr: { kind: "PathExpr", segments: expr.name.split("."), span: expr.span },
          });
        }
        return;
      case "FieldExpr":
        record([expr.fieldSpan], {
          kind: "fieldAccess",
          object: expr.object,
          field: expr.field,
          fieldSpan: expr.fieldSpan,
        });
        walkExpr(expr.object);
        return;
      case "StructLitExpr": {
        record([expr.nameSpan], { kind: "structLitName", structName: expr.name, span: expr.nameSpan });
        for (const field of expr.fields) {
          record([field.nameSpan], {
            kind: "structLitField",
            structName: expr.name,
            field: field.name,
            fieldSpan: field.nameSpan,
          });
          walkExpr(field.value);
        }
        // The `..base` expression is opaque to the context walk: the
        // reference walk answers `undefined` there, so nothing descends.
        return;
      }
      case "CallExpr":
        walkExpr(expr.callee);
        for (const arg of expr.args) walkExpr(arg);
        return;
      case "CastExpr":
        // `x as T`: the converted expression's positions keep their contexts;
        // the cast's own type is a type position.
        walkExpr(expr.expr);
        walkTypeExpr(expr.targetType);
        return;
      case "TryExpr":
        walkExpr(expr.expr);
        return;
      case "UnaryExpr":
        walkExpr(expr.operand);
        return;
      case "BinaryExpr":
        walkExpr(expr.left);
        walkExpr(expr.right);
        return;
      case "InterpStringExpr":
        for (const part of expr.parts) {
          if (part.kind === "expr") walkExpr(part.expr);
        }
        return;
      case "BlockExpr":
        walkBlock(expr);
        return;
      case "IfExpr":
        // An `if let` pattern is a context of its own, checked before the
        // matched expression; the gate answers terminally.
        if (expr.letPattern !== undefined) {
          walkPattern(expr.letPattern);
          claimTerminal(expr.letPattern.span);
        }
        walkExpr(expr.cond);
        walkBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "IfExpr") walkExpr(expr.elseBranch);
          else walkBlock(expr.elseBranch);
        }
        return;
      case "MatchExpr":
        walkExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          // An arm gate answers terminally (pattern, then body), so a later
          // overlapping arm yields it.
          walkPattern(arm.pattern);
          walkExpr(arm.body);
          claimTerminal(arm.span);
        }
        return;
      case "LoopExpr":
        walkBlock(expr.body);
        return;
      default:
        // Closures, tuples and the rest are opaque to the context walk.
        return;
    }
  };

  const walkStmt = (stmt: Stmt): void => {
    switch (stmt.kind) {
      case "LetStmt":
        if (stmt.type !== undefined) walkTypeExpr(stmt.type);
        walkExpr(stmt.init);
        return;
      case "AssignStmt":
        // A field target's span and its object answer first, then the value:
        // the reference walk falls through to it for both target kinds.
        if (stmt.target.kind === "FieldTarget") {
          record([stmt.target.fieldSpan], {
            kind: "fieldAccess",
            object: stmt.target.object,
            field: stmt.target.field,
            fieldSpan: stmt.target.fieldSpan,
          });
          walkExpr(stmt.target.object);
        }
        walkExpr(stmt.value);
        return;
      case "WhileStmt":
        // A `while let` pattern is a context of its own, before the matched
        // expression; the gate answers terminally.
        if (stmt.letPattern !== undefined) {
          walkPattern(stmt.letPattern);
          claimTerminal(stmt.letPattern.span);
        }
        walkExpr(stmt.cond);
        walkBlock(stmt.body);
        return;
      case "ReturnStmt":
        if (stmt.value !== undefined) walkExpr(stmt.value);
        return;
      case "ExprStmt":
        walkExpr(stmt.expr);
        return;
      default:
        // A `for` statement: the context walk does not descend into it.
        return;
    }
  };

  const walkBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) walkStmt(stmt);
    if (block.tail !== undefined) walkExpr(block.tail);
  };

  const walkFnLike = (decl: FnDecl): void => {
    record([decl.nameSpan], { kind: "fnDecl", decl });
    walkBounds(decl.typeParamBounds);
    for (const param of decl.params) walkTypeExpr(param.type);
    if (decl.returnType !== undefined) walkTypeExpr(decl.returnType);
    walkBlock(decl.body);
  };

  const enclosingFns: { start: number; end: number; fn: FnDecl }[] = [];
  for (const item of module.items) {
    switch (item.kind) {
      case "FnDecl":
        walkFnLike(item);
        // Every path through a handled item answers terminally, so the whole
        // item's span is claimed for the index.
        claimTerminal(item.span);
        enclosingFns.push({ start: item.span.start, end: item.span.end, fn: item });
        break;
      case "StructDecl": {
        record([item.nameSpan], { kind: "structDecl", decl: item });
        walkBounds(item.typeParamBounds);
        for (const field of item.fields) {
          record([field.nameSpan], { kind: "structFieldDecl", structDecl: item, field });
          walkTypeExpr(field.type);
        }
        claimTerminal(item.span);
        break;
      }
      case "EnumDecl": {
        record([item.nameSpan], { kind: "enumDecl", decl: item });
        walkBounds(item.typeParamBounds);
        for (const variant of item.variants) {
          record([variant.nameSpan], { kind: "enumVariantDecl", enumDecl: item, variant });
          if (variant.payload !== undefined) {
            for (const payloadType of variant.payload) walkTypeExpr(payloadType);
          }
        }
        claimTerminal(item.span);
        break;
      }
      case "ImplDecl": {
        if (item.traitNameSpan !== undefined) {
          record([item.traitNameSpan], {
            kind: "type",
            name: item.traitName ?? "<error>",
            span: item.traitNameSpan,
          });
        }
        walkTypeExpr(item.targetType);
        // The methods are function bodies like a free function's.
        for (const method of item.methods) {
          walkFnLike(method);
          claimTerminal(method.span);
          enclosingFns.push({ start: method.span.start, end: method.span.end, fn: method });
        }
        break;
      }
      case "TraitDecl": {
        // A trait method's signature mirrors the impl case's fnDecl record,
        // bodyless: the name is the declaration a `dyn` dispatch site
        // resolves to, the parameter and return types are type positions,
        // and the whole signature claims terminally (nothing inside it is a
        // context of its own). The walk answers the same way.
        for (const method of item.methods) {
          record([method.nameSpan], { kind: "fnDecl", decl: method as unknown as FnDecl });
          for (const param of method.params) walkTypeExpr(param.type);
          if (method.returnType !== undefined) walkTypeExpr(method.returnType);
          claimTerminal(method.span);
        }
        claimTerminal(item.span);
        break;
      }
      default:
        // An unhandled item kind (a `use`, say) answers nothing and does not
        // claim: the reference walk's item loop continues past it.
        break;
    }
  }

  const contextPieces = raw
    .filter((piece) => piece.start <= piece.end)
    .sort((a, b) => a.start - b.start);
  enclosingFns.sort((a, b) => a.start - b.start);
  return {
    contextPieces,
    contextStarts: contextPieces.map((piece) => piece.start),
    enclosingFns,
    enclosingStarts: enclosingFns.map((entry) => entry.start),
  };
}

/** The per-analysis index cache: a module object is fresh per analysis. */
const moduleIndexes = new WeakMap<Module, ModuleIndex>();

/** The per-function scope cache; a function object is fresh per analysis. */
const fnScopeIndexes = new WeakMap<FnDecl, FnScopeIndex>();

/** The index for `module`, built on first use, shared by every query after. */
function moduleIndexOf(module: Module): ModuleIndex {
  let index = moduleIndexes.get(module);
  if (index === undefined) {
    index = buildModuleIndex(module);
    moduleIndexes.set(module, index);
  }
  return index;
}

/**
 * The scope index for `fn`, built on first use. Returns undefined when the
 * cached index was built against a different analysis — its binding values
 * (types, mutability) would be stale, so the caller answers from the walk.
 */
function fnScopeIndexOf(
  fn: FnDecl,
  analysis: CheckResult | undefined,
): FnScopeIndex | undefined {
  const cached = fnScopeIndexes.get(fn);
  if (cached !== undefined) {
    return cached.analysis === analysis ? cached : undefined;
  }
  const index = scopeIndexForFn(fn, analysis);
  fnScopeIndexes.set(fn, index);
  return index;
}

/** The enclosing function of `offset`, from the module index (or the walk). */
export function findEnclosingFn(module: Module, offset: number): FnDecl | undefined {
  const index = moduleIndexOf(module);
  const at = lastStartAtMost(index.enclosingStarts, offset);
  if (at < 0) return undefined;
  const entry = index.enclosingFns[at]!;
  return entry.start <= offset && offset <= entry.end ? entry.fn : undefined;
}

/**
 * What the AST node at `offset` is, from the module index: the context site
 * whose interval contains the offset. The sites are pairwise disjoint, so one
 * binary search plus one containment check answers.
 */
export function findAstContext(module: Module, offset: number): AstContext | undefined {
  const index = moduleIndexOf(module);
  const at = lastStartAtMost(index.contextStarts, offset);
  if (at < 0) return undefined;
  const piece = index.contextPieces[at]!;
  return piece.start <= offset && offset <= piece.end ? piece.context : undefined;
}

/**
 * Every local binding visible at `offset` inside `fn`: its parameters, then
 * the `let`s, pattern bindings and loop variables of the blocks that contain
 * the position, with the checker's resolved types where available — answered
 * from the visibility-interval index (the reference walk when this function's
 * cached index was built against a different analysis).
 */
export function collectVisibleLocals(
  fn: FnDecl,
  offset: number,
  analysis: CheckResult | undefined,
): Map<string, LocalBinding> {
  const index = fnScopeIndexOf(fn, analysis);
  if (index === undefined) {
    return collectVisibleLocalsWalk(fn, offset, analysis);
  }
  return visibleLocalsFromIndex(index, offset);
}

export function resolveStructDefByName(
  doc: AnalysisDoc,
  name: string,
): StructDef | undefined {
  const looked = lookupType(doc, name);
  if (looked !== undefined && looked.kind === "struct") {
    return looked.def;
  }
  return undefined;
}

export function resolveEnumDefByName(
  doc: AnalysisDoc,
  name: string,
): EnumDef | undefined {
  const looked = lookupType(doc, name);
  if (looked !== undefined && looked.kind === "enum") {
    return looked.def;
  }
  return undefined;
}

/**
 * The checker's type table under a (possibly qualified, possibly
 * instantiated) type name: the document's own check first, then the merged
 * project tables an imported module's items live in (`fmt.Spec`).
 */
function lookupType(
  doc: AnalysisDoc,
  name: string,
): { kind: "struct"; def: StructDef } | { kind: "enum"; def: EnumDef } | undefined {
  const own = doc.analysis?.ctx.lookup(name);
  if (own !== undefined && own.kind === "struct") return { kind: "struct", def: own.def };
  if (own !== undefined && own.kind === "enum") return { kind: "enum", def: own.def };
  const project = doc.project?.ctx.lookup(name);
  if (project !== undefined && project.kind === "struct") return { kind: "struct", def: project.def };
  if (project !== undefined && project.kind === "enum") return { kind: "enum", def: project.def };
  return undefined;
}

/**
 * The innermost AST node of one of `kinds` whose span contains `offset`
 * (boundaries inclusive), or undefined. A reflective walk, because the
 * position queries this serves — a struct literal's braces mid-edit, an
 * enum constructor call's callee — ask for node shapes the context walk
 * does not name.
 */
function innermostAstNode(
  module: Module,
  offset: number,
  kinds: ReadonlySet<string>,
): Record<string, unknown> | undefined {
  let best: { span: Span; node: Record<string, unknown> } | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (typeof node.kind !== "string") {
      for (const child of Object.values(node)) visit(child);
      return;
    }
    const span = node.span as Span | undefined;
    if (
      span !== undefined &&
      spanContainsInclusive(span, offset) &&
      kinds.has(node.kind) &&
      (best === undefined || span.end - span.start <= best.span.end - best.span.start)
    ) {
      best = { span, node };
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.node;
}

/**
 * The contiguous `//` comment run on the lines directly above a declaration
 * (the way `///` headers are written over std's items), as one string.
 * Undefined when no readable comment sits directly above: every comment of
 * the run stands on its own line (a trailing note on a code line documents
 * nothing that follows it), a blank line ends the run — `rho doc`'s law, so
 * a unit's header comment never joins the first declaration's own run — and
 * between the run and the declaration's own line there may be nothing but
 * whitespace and the declaration's keywords. Block comments stay out — they
 * annotate nothing by position the way a line above a name does.
 */
function docCommentAbove(doc: AnalysisDoc, nameSpan: Span): string | undefined {
  const declLineStart = doc.text.lastIndexOf("\n", Math.max(0, nameSpan.start - 1)) + 1;
  const parts: string[] = [];
  let boundary = declLineStart;
  for (let i = doc.comments.length - 1; i >= 0; i--) {
    const comment = doc.comments[i]!;
    // Scanned nearest-first: a comment at or below the boundary is not a
    // candidate — look higher.
    if (comment.end > boundary) continue;
    // Code between this comment and the boundary ends the block.
    if (doc.text.slice(comment.end, boundary).trim() !== "") break;
    // A blank line ends the run, the way `rho doc` reads one: the unit
    // header a declaration follows stays the module's description and never
    // rides the declaration's hover too.
    if (/\n[^\S\n]*\n/.test(doc.text.slice(comment.end, boundary))) break;
    const ownLineStart = doc.text.lastIndexOf("\n", Math.max(0, comment.start - 1)) + 1;
    if (doc.text.slice(ownLineStart, comment.start).trim() !== "") break;
    const text = comment.text.replace(/\s+$/, "");
    if (!text.startsWith("//")) break;
    parts.unshift(text.replace(/^\/\/+/, "").trimStart());
    boundary = comment.start;
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/**
 * The doc comment above a declaration in an imported module's own source:
 * the same contiguous-own-line law `docCommentAbove` walks the open
 * document's scanned comments with, run as a plain line scan over the
 * module's text (its comments were never scanned into `doc.comments`, and
 * the declaration's span addresses the composite source).
 */
function moduleDocCommentAbove(module: Compiler.ProjectModuleInfo, nameSpan: Span): string | undefined {
  const local = nameSpan.start - module.base;
  const source = module.source;
  const declLineStart = source.lastIndexOf("\n", Math.max(0, local - 1)) + 1;
  // Slice off the final newline first: its split artifact is the empty
  // string, not a blank line above the declaration.
  const head = source.slice(0, declLineStart);
  const lines = head.endsWith("\n") ? head.slice(0, -1).split("\n") : head.split("\n");
  const parts: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i]!.trim();
    // A blank line ends the run — `rho doc`'s law, and what keeps a unit's
    // header (a /// block above a blank line) off its first declaration's
    // hover. Code ends it too.
    if (trimmed === "") break;
    if (!trimmed.startsWith("//")) break;
    parts.unshift(trimmed.replace(/^\/\/+/, "").trimStart());
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/**
 * The doc comment above the declaration `nameSpan` names: the open
 * document's own comment scan for a root-file span, the owning imported
 * module's source scan for a composite one (a resolved analysis's merged
 * module carries imported declarations past the root text's end).
 */
function declDocComment(doc: AnalysisDoc, nameSpan: Span): string | undefined {
  if (nameSpan.start < doc.text.length && nameSpan.end <= doc.text.length) {
    return docCommentAbove(doc, nameSpan);
  }
  const modules = doc.project?.modules;
  if (modules === undefined) return undefined;
  // The owning module: the last one whose base is at or before the span
  // (the same rule the compiler's locateDiagnostic applies to diagnostics;
  // inlined here — this file imports the compiler's types only).
  let owner: ProjectModuleInfo | undefined;
  for (const info of modules) {
    if (nameSpan.start >= info.base) owner = info;
    else break;
  }
  if (owner === undefined || owner.base === 0) return undefined;
  return moduleDocCommentAbove(owner, nameSpan);
}

/** The enum's display name in a variant hover or signature: the builtin Option/Result spellings stay unparameterized (`Option.Some`), a user enum's resolved name stands (a module-qualified one included). */
function variantEnumLabel(def: EnumDef): string {
  return def.genericBase ?? def.name;
}

/**
 * Whether `node` — the innermost call or path at the hover position — spells
 * an enum constructor's name at `word`: a call whose callee is the plain
 * identifier or a path ending in it (`Option.Some`), or a bare path value
 * (`Option.None`). A method call's callee (a `recv.name` field access) is
 * not a constructor.
 */
function isEnumCtorName(node: Record<string, unknown>, word: string): boolean {
  if (node.kind === "CallExpr") {
    const callee = node.callee as Record<string, unknown> | undefined;
    if (callee === undefined) return false;
    if (callee.kind === "IdentExpr") return callee.name === word;
    if (callee.kind === "PathExpr") return pathEndsWith(callee, word);
    return false;
  }
  if (node.kind === "PathExpr") return pathEndsWith(node, word);
  return false;
}

/** Whether a PathExpr's last segment is `word` (`Option.Some` ends in `Some`). */
function pathEndsWith(node: Record<string, unknown>, word: string): boolean {
  const segments = node.segments as string[] | undefined;
  if (segments === undefined || segments.length === 0) return false;
  return segments[segments.length - 1] === word;
}

/**
 * The signature line of one resolved enum variant, from the checker's
 * layout: payloads printed when the variant carries them
 * (`Option.Some(i32)`), the bare `Enum.Variant` spelling otherwise.
 */
function variantLayoutSignature(enumLabel: string, layout: VariantLayout): string {
  return layout.payloads.length > 0
    ? `${enumLabel}.${layout.name}(${layout.payloads.map(formatRhoType).join(", ")})`
    : `${enumLabel}.${layout.name}`;
}

/**
 * The signature line of one checker-resolved enum variant (`enumCtors`'s
 * answer, a pattern resolution's answer).
 */
function resolvedVariantSignature(info: {
  def: EnumDef;
  variantIndex: number;
}): string {
  const layout = info.def.variants[info.variantIndex];
  if (layout === undefined) return variantEnumLabel(info.def);
  return variantLayoutSignature(variantEnumLabel(info.def), layout);
}

/** The fields of one struct, ready for a completion list: the checker's resolved field types when the instance is known, the authored declaration's otherwise, with the field's doc comment when the declaration is this file's. */
function structFieldItems(
  doc: AnalysisDoc,
  name: string,
  skip: ReadonlySet<string>,
): CompletionItem[] {
  const ownDecl = findStructDecl(doc.module, baseTypeName(name));
  let def: StructDef | undefined;
  let decl: StructDecl | undefined;
  if (name.includes(".")) {
    // An imported struct (`fmt.Spec`, aliased as `f.Spec`): the merged
    // tables resolve the qualified name; the declaration lives in the
    // module's own AST. The head may spell either the import's local name
    // (the written text) or the module's internal name (the merged AST's
    // rewritten node) — `importedModule` answers both, and the scan keys on
    // the internal spelling either way.
    const looked = lookupType(doc, name);
    if (looked !== undefined && looked.kind === "struct") def = looked.def;
    const cut = name.indexOf(".");
    const module = importedModule(doc, name.slice(0, cut));
    const scanKey =
      module !== undefined ? `${module.name}${name.slice(cut)}` : name;
    decl = module?.ast.items.find(
      (item): item is StructDecl => item.kind === "StructDecl" && item.name === scanKey,
    );
  } else {
    const looked = lookupType(doc, name);
    if (looked !== undefined && looked.kind === "struct") def = looked.def;
    decl = ownDecl;
  }
  if (def === undefined && decl === undefined) return [];
  // The declaration drives the order and carries the doc comments; the
  // checker's layout, when it resolved the instance, drives the types.
  const authoredFields = decl?.fields ?? [];
  const defFields = def?.fields ?? [];
  const names = authoredFields.length > 0
    ? authoredFields.map((f) => f.name)
    : defFields.map((f) => f.name);
  const items: CompletionItem[] = [];
  for (const fieldName of names) {
    if (skip.has(fieldName)) continue;
    const defField = defFields.find((f) => f.name === fieldName);
    const authoredField = authoredFields.find((f) => f.name === fieldName);
    const detail =
      defField !== undefined
        ? formatRhoType(defField.type)
        : authoredField !== undefined
          ? formatTypeExpr(authoredField.type)
          : "";
    const docComment =
      decl === ownDecl && authoredField !== undefined
        ? docCommentAbove(doc, authoredField.nameSpan)
        : undefined;
    const fieldDoc = docMarkdown(docComment);
    items.push({
      label: fieldName,
      kind: CompletionItemKind.Field,
      detail,
      ...(fieldDoc !== undefined ? { documentation: { kind: "markdown" as const, value: fieldDoc } } : {}),
    });
  }
  return items;
}

/**
 * The struct-literal field completions at a field-name slot: `P { ` and
 * `P { a: 1, ` offer exactly the struct's not-yet-provided fields, each
 * with its type and doc comment. The slot is read off the tokens, so it
 * answers while the literal is unfinished (`P { w` mid-word included);
 * what the parse already produced, when it did, supplies the qualified
 * name and the explicit type arguments. Every other position answers
 * undefined: the value slot after `field:` takes an expression, the `..`
 * slot takes the base expression, another kind of brace (an array, map or
 * set literal, a block) takes no fields, and a struct PATTERN's braces
 * (`match` arm, destructuring) are not a literal.
 */
function structLiteralFieldCompletionsAt(
  doc: AnalysisDoc,
  prefixStart: number,
  cursorOffset: number,
): CompletionItem[] | undefined {
  const tokens = doc.tokens;
  const open = openBrackets(tokens, tokenCountBefore(tokens, prefixStart));
  const inner = open[open.length - 1];
  if (inner === undefined || tokens[inner]!.kind !== "LBrace") return undefined;
  if (!isStructLiteralBrace(doc, tokens, inner)) return undefined;

  // The parse's verdict when it produced structure here: a declaration's
  // or a control construct's braces are not a literal even when the tokens
  // look like one (`struct Point {`, `impl Draw for Point {`,
  // `enum Color {`). An impl's claim defers when the position sits inside
  // one of its methods — those are function bodies, where a literal head
  // is the ordinary shape. The claim wins only as the tighter span — a
  // literal nested inside it keeps its surface.
  const claim = innermostAstNode(doc.module, cursorOffset, BRACE_BODY_OWNERS) as
    | { kind: string; span: Span }
    | undefined;
  const insideImplMethod =
    claim !== undefined &&
    claim.kind === "ImplDecl" &&
    findEnclosingFn(doc.module, cursorOffset) !== undefined;
  if (claim !== undefined && !insideImplMethod) {
    const lit = innermostAstNode(doc.module, cursorOffset, new Set(["StructLitExpr"]));
    if (lit === undefined) return undefined;
    const claimSpan = claim.span as Span;
    const litSpan = lit.span as Span;
    if (claimSpan.end - claimSpan.start <= litSpan.end - litSpan.start) return undefined;
  }

  // A struct pattern's braces close before `=>` (match arm) or `=` (let
  // destructuring); a literal never does. Mid-edit, with the close not yet
  // written, the parse's own StructPat decides.
  const close = closeAfter(tokens, inner);
  if (close !== -1) {
    const after = tokens[close + 1];
    if (after !== undefined && (after.kind === "FatArrow" || after.kind === "Eq")) {
      return undefined;
    }
  } else {
    const pat = innermostAstNode(doc.module, cursorOffset, new Set(["StructPat"]));
    if (pat !== undefined) return undefined;
  }

  // The slot walk: top-level tokens only (nested brackets skipped). A `..`
  // anywhere at the literal's own depth means the base expression's slot;
  // otherwise only the opening `{` or a `,` directly before the caret is a
  // field name. Every `name :` pair already written at this depth is a
  // provided field, and so is every punned one: a bare name that OPENS a
  // field slot (after the brace or a comma) and ends it (before a comma or
  // the brace) — `P { x, y }` provides both. A bare name after a `:` is a
  // longhand value (`P { x: y }`) and stays out.
  const count = tokenCountBefore(tokens, prefixStart);
  const provided = new Set<string>();
  let fieldSlot = true;
  // The literal's own brace opens the first field slot; every token since
  // updates the previous kind (a `,` IS a slot opener), so a bare name
  // reads as punned only when a slot opener directly precedes it.
  let prevKind: string = "LBrace";
  for (let i = inner + 1; i < count; i++) {
    const kind = tokens[i]!.kind;
    if (kind === "LBrace" || kind === "LParen" || kind === "LBracket") continue;
    if (kind === "RBrace" || kind === "RParen" || kind === "RBracket") continue;
    if (kind === "DotDot") return undefined;
    const nextKind = tokens[i + 1]?.kind;
    if (kind === "Ident" && nextKind === "Colon") {
      provided.add(tokens[i]!.text);
    } else if (
      kind === "Ident" &&
      (nextKind === "Comma" || nextKind === "RBrace") &&
      (prevKind === "LBrace" || prevKind === "Comma")
    ) {
      provided.add(tokens[i]!.text);
    }
    prevKind = kind;
    fieldSlot = kind === "Comma";
  }
  if (!fieldSlot) return undefined;

  // The parse's literal node, when it exists, is the truth about the head:
  // its name carries the qualifier and its type arguments the explicit list.
  const lit = innermostAstNode(doc.module, cursorOffset, new Set(["StructLitExpr"])) as
    | { name: string; typeArgs?: TypeExpr[] }
    | undefined;
  let name: string;
  if (lit !== undefined) {
    name = lit.typeArgs !== undefined && lit.typeArgs.length > 0
      ? `${lit.name}[${lit.typeArgs.map(formatTypeExpr).join(", ")}]`
      : lit.name;
  } else {
    // Mid-edit: the identifier before the brace (type arguments skipped).
    // A qualified head resolves below through the project tables.
    const nameToken = identBeforeBracketGroup(tokens, inner);
    if (nameToken === undefined) return undefined;
    const qualifier = qualifierBeforeStructBrace(tokens, inner);
    name = qualifier !== undefined ? `${qualifier}.${nameToken.text}` : nameToken.text;
  }
  return structFieldItems(doc, name, provided);
}

/** The `mod.` qualifier before a struct literal's `{` (tokens already checked to be an `Ident .` pair), or undefined for a bare head. */
function qualifierBeforeStructBrace(tokens: Token[], braceIdx: number): string | undefined {
  if (braceIdx >= 3 && tokens[braceIdx - 1]!.kind === "Ident" && tokens[braceIdx - 2]!.kind === "Dot" && tokens[braceIdx - 3]!.kind === "Ident") {
    return tokens[braceIdx - 3]!.text;
  }
  return undefined;
}

/**
 * The parse nodes whose braces a struct-literal head must never claim: the
 * declarations (whose field lists look exactly like literal heads in the
 * tokens) and the control constructs whose block can follow an identifier.
 * A `match` is left out — its arms carry no braces of their own, and a
 * literal scrutinee (`match Point { }`) really is a literal, the way the
 * parser reads it.
 */
const BRACE_BODY_OWNERS = new Set([
  "StructDecl",
  "EnumDecl",
  "TraitDecl",
  "ImplDecl",
  "IfExpr",
  "WhileStmt",
  "ForStmt",
  "StructPat",
]);

// ---------------------------------------------------------------------------
// Hover
// ---------------------------------------------------------------------------

/**
 * The signature lines a function name's hover shows: one line per overload
 * member when the name is an overload set, else the single signature. A
 * later member's own signature carries the mangled internal name, so every
 * line spells the set's plain name (`decl` is any member's declaration — it
 * supplies the `pub` prefix and the AST fallback spelling).
 */
export function fnHoverLines(
  name: string,
  decl: FnDecl,
  analysis: CheckResult | undefined,
): string {
  const set = analysis?.overloads.get(name);
  if (set !== undefined && set.length > 0) {
    return set.map((sig) => formatFnSignature(decl, { ...sig, name })).join("\n");
  }
  // The span pass finds impl methods, whose table key is the mangled name:
  // the hover always spells the plain name the source wrote.
  const sig = signatureForFnDecl(analysis, decl);
  return formatFnSignature(decl, sig !== undefined ? { ...sig, name } : undefined);
}

/**
 * The hover of the symbol at `position`, or null when the position is not on
 * a symbol (whitespace, a comment, an unknown name). Pure: works on the
 * analysis tables of `doc` only.
 */
export function hoverAt(doc: AnalysisDoc, position: LspPosition): Hover | null {
  const offset = positionToOffset(doc.text, position);
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token === undefined || token.kind === "Eof") return null;

  // An identifier use inside an interpolation `${...}` part has no token of
  // its own (the whole literal lexes as one StringLit); the part's AST names
  // it, and hover shows exactly what the same use outside a string shows.
  const interp =
    token.kind === "Ident" ? undefined : interpIdentSpanAt(doc.module, doc.text, offset);
  const word = interp !== undefined ? doc.text.slice(interp.start, interp.end) : token.text;
  const range = spanToRange(doc.text, interp ?? token.span);
  const ctx = findAstContext(doc.module, offset);

  // A variant-as-fn-value path (`E2.A` where the expected type is the fn
  // type `(P) -> E2`): hover spells the constructor's fn type — the value the
  // site compiles to, not the enum it came from. Checked before the ordinary
  // qualified-item hover, which would answer with the variant's call shape.
  if (doc.analysis !== undefined) {
    const path = innermostAstNode(doc.module, offset, new Set(["PathExpr"]));
    const ctorValue =
      path !== undefined
        ? doc.analysis.variantCtorValues.get(path as unknown as Compiler.PathExpr)
        : undefined;
    if (ctorValue !== undefined) {
      return {
        contents: rhoMarkdown(`(constructor) ${formatRhoType(ctorValue.fnType)}`),
        range,
      };
    }
  }

  if (ctx !== undefined) {
    const contextHover = hoverFromContext(doc, ctx, word, range);
    if (contextHover !== null) return contextHover;
  }

  // An enum constructor's name (`Some(5)`, `Option.Some`, `Option.None`,
  // a bare user variant): the checker resolved the site, so its tables name
  // the variant, its payload types and the owning enum — hover spells
  // exactly that, for the builtin constructors as for a file's own. The
  // resolution keys the call (`Some(5)`) or the bare path value
  // (`Option.None`); a qualified call's own callee path has no entry of
  // its own, so the call is asked first. A name the checker did not resolve
  // as a constructor (a shadowing fn, a local) never reaches here and
  // hovers as what it is.
  if (doc.analysis !== undefined) {
    const call = innermostAstNode(doc.module, offset, new Set(["CallExpr"]));
    const path = innermostAstNode(doc.module, offset, new Set(["PathExpr"]));
    const site =
      call !== undefined && isEnumCtorName(call, word) && doc.analysis.enumCtors.has(call as unknown as Expr)
        ? call
        : path !== undefined && isEnumCtorName(path, word)
          ? path
          : undefined;
    if (site !== undefined) {
      const info = doc.analysis.enumCtors.get(site as unknown as Expr);
      if (info !== undefined) {
        return { contents: rhoMarkdown(resolvedVariantSignature(info)), range };
      }
    }
  }

  // A closure expression's `fn` keyword: hover spells the closure's function
  // type — the written annotation for the typed form, the inference result
  // for the light `fn(a, b) => expr` form (where the checker's expected-type
  // flow is the only place the parameter types exist at all). A single-
  // payload variant used as a fn value hovers like the fn value it compiles
  // to, through the same typeOf entry.
  if (token.kind === "Fn" && doc.analysis !== undefined) {
    const closure = innermostAstNode(doc.module, offset, new Set(["ClosureExpr"])) as unknown as
      | (Compiler.ClosureExpr & { span: Span })
      | undefined;
    const closureType = doc.analysis.typeOf.get(closure as unknown as Expr);
    if (
      closure !== undefined &&
      closure.span.start === token.span.start &&
      closureType !== undefined &&
      closureType.kind === "fn"
    ) {
      const note =
        closure.light !== undefined
          ? "a '=>' closure takes its parameter types from the expected fn type at this site — hover spells the inference result"
          : undefined;
      return {
        contents: rhoMarkdown(`(closure) ${formatRhoType(closureType)}`, note),
        range,
      };
    }
  }

  // Check lexical scope inside enclosing function for params, locals, and patterns.
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    const local = visibleLocalAt(enclosingFn, offset, word, doc.analysis);
    if (local !== undefined) {
      const code =
        local.kind === "param"
          ? `(parameter) ${local.name}: ${local.typeText}`
          : local.kind === "for"
            ? `(loop variable) ${local.name}: ${local.typeText}`
            : `let ${local.isMut ? "mut " : ""}${local.name}: ${local.typeText}`;
      // A deferred binding's state: the checker's exported flow query answers
      // exactly at the positions it walked (every read, the declaration, the
      // initializing assignment's target). Where nothing was recorded — the
      // checker failed early, or the position sits in a straddled construct —
      // the syntactic hedge below keeps a sound statement.
      if (local.deferred === true) {
        // The flow records at each occurrence's own start offset; the hovered
        // occurrence's start is the canonical position even when the cursor
        // sits mid-identifier or inside an interpolation.
        const state = doc.analysis?.flow.stateAt((interp ?? token.span).start);
        const note =
          state === true
            ? "deferred initialization — assigned here: the checker's flow proves the initializing assignment ran on every path reaching this position"
            : state === false
              ? spanContainsInclusive(local.nameSpan, offset)
                ? "deferred initialization — starts unassigned: the first `x = …` initializes it, and reads before that are compile errors"
                : "deferred initialization — not assigned here: no path reaching this position carries the initializing assignment, so a read here is the checker's use-before-assignment error"
              : deferredAssignmentSeen(enclosingFn, local.name, offset)
                ? "deferred initialization — an `x = …` assignment stands earlier in the source; whether the binding is assigned here is the checker's flow question (branches, loops), and its diagnostics report every read it rejects"
                : "deferred initialization — not yet assigned: the first `x = …` initializes it, and reads before that are compile errors";
        return { contents: rhoMarkdown(code, note), range };
      }
      return { contents: rhoMarkdown(code), range };
    }
  }

  // Fallback to top-level declarations, enum variants, and primitive/builtin types.
  const fnDecl = findFnDecl(doc.module, word);
  if (fnDecl !== undefined) {
    return {
      contents: rhoMarkdown(fnHoverLines(fnDecl.name, fnDecl, doc.analysis), docMarkdown(docCommentAbove(doc, fnDecl.nameSpan))),
      range,
    };
  }

  // An extern declaration hovers like the function it is: the signature plus
  // the import module it names, and the host-provided marker saying where
  // the function comes from and how a run binds it.
  const externDecl = findExternDecl(doc.module, word);
  if (externDecl !== undefined) {
    const sig = doc.analysis?.functions.get(externDecl.name);
    return {
      contents: rhoMarkdown(
        formatExternSignature(externDecl, sig),
        `extern (host-provided): the compiled module imports \`${externDecl.module}.${externDecl.name}\` and the host supplies the function at instantiation — \`rho run app.rho --extern ${externDecl.module}=shim.mjs\`.`,
      ),
      range,
    };
  }

  // A top-level constant: the signature with the initializer as written,
  // plus the inlining note — a constant is a named literal, not a runtime
  // binding, so nothing about it exists at run time.
  const constDecl = findConstDecl(doc.module, word);
  if (constDecl !== undefined) {
    return {
      contents: rhoMarkdown(
        constDeclSignature(constDecl, doc.text),
        "top-level constant — inlined at every use site, exactly like the literal it names",
      ),
      range,
    };
  }

  // Built-in functions: declared names always win (the checker lets a user
  // function of the same name shadow them).
  const builtinFn = builtinFunctionOf(word);
  if (builtinFn !== undefined) {
    return {
      contents: rhoMarkdown(builtinFn.detail, builtinFn.documentation),
      range,
    };
  }

  const structDecl = findStructDecl(doc.module, word);
  if (structDecl !== undefined) {
    const def = resolveStructDefByName(doc, structDecl.name);
    return { contents: rhoMarkdown(formatStructDecl(structDecl, def)), range };
  }

  const enumDecl = findEnumDecl(doc.module, word);
  if (enumDecl !== undefined) {
    const def = resolveEnumDefByName(doc, enumDecl.name);
    return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
  }

  for (const item of doc.module.items) {
    if (item.kind === "EnumDecl") {
      const variant = item.variants.find((v) => v.name === word);
      if (variant !== undefined) {
        // A merged module's imported enums qualify their variants' owners; a
        // bare variant name stays a root-file answer (the qualified spelling
        // resolves through the imported-module path above).
        if (item.span.start >= doc.text.length) continue;
        const def = resolveEnumDefByName(doc, item.name);
        return {
          contents: rhoMarkdown(formatVariantSignature(item.name, variant, def)),
          range,
        };
      }
    }
  }

  // Traits: named in bounds, impl headers and `dyn Trait` type positions.
  const traitDecl = findTraitDecl(doc.module, word);
  if (traitDecl !== undefined) {
    return { contents: rhoMarkdown(formatTraitDecl(traitDecl)), range };
  }

  return hoverForBuiltinType(word, range);
}

function hoverFromContext(
  doc: AnalysisDoc,
  ctx: AstContext,
  word: string,
  range: LspRange,
): Hover | null {
  switch (ctx.kind) {
    case "type": {
      // Qualified type (`vector.Point`, `j.Point`): the module segment and
      // the item resolve through the merged project tables; both spell the
      // head the document writes (an alias included).
      if (ctx.name.includes(".")) {
        const parts = ctx.name.split(".");
        if (parts.length === 2) {
          const displayHead = writtenHeadOfSpan(doc, ctx.span) ?? parts[0]!;
          if (onModuleHead(doc, word, parts[0]!, parts[1])) {
            const moduleHover = hoverForImportedModule(doc, displayHead, range);
            if (moduleHover !== null) return moduleHover;
          }
          const itemHover = hoverForQualifiedItem(
            doc,
            displayHead,
            parts[1]!,
            undefined,
            range,
          );
          if (itemHover !== null) return itemHover;
        }
      }
      const structDecl = findStructDecl(doc.module, word);
      if (structDecl !== undefined) {
        const def = resolveStructDefByName(doc, structDecl.name);
        return { contents: rhoMarkdown(formatStructDecl(structDecl, def)), range };
      }
      const enumDecl = findEnumDecl(doc.module, word);
      if (enumDecl !== undefined) {
        const def = resolveEnumDefByName(doc, enumDecl.name);
        return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
      }
      const ctxTraitDecl = findTraitDecl(doc.module, word);
      if (ctxTraitDecl !== undefined) {
        return { contents: rhoMarkdown(formatTraitDecl(ctxTraitDecl)), range };
      }
      return hoverForBuiltinType(word, range);
    }
    case "fnDecl": {
      // The declaration's own doc comment joins the signature, the same
      // hover a use site's fallback answers with — a declaration is where
      // the contract is written and where the panel should show it.
      return {
        contents: rhoMarkdown(
          fnHoverLines(ctx.decl.name, ctx.decl, doc.analysis),
          docMarkdown(docCommentAbove(doc, ctx.decl.nameSpan)),
        ),
        range,
      };
    }
    case "structDecl": {
      const def = resolveStructDefByName(doc, ctx.decl.name);
      return { contents: rhoMarkdown(formatStructDecl(ctx.decl, def)), range };
    }
    case "structFieldDecl": {
      const def = resolveStructDefByName(doc, ctx.structDecl.name);
      const layout = def?.fields.find((f) => f.name === ctx.field.name);
      const fieldType =
        layout !== undefined
          ? formatRhoType(layout.type)
          : formatTypeExpr(ctx.field.type);
      return {
        contents: rhoMarkdown(
          `(field) ${ctx.structDecl.name}.${ctx.field.name}: ${fieldType}`,
        ),
        range,
      };
    }
    case "enumDecl": {
      const def = resolveEnumDefByName(doc, ctx.decl.name);
      return { contents: rhoMarkdown(formatEnumDecl(ctx.decl, def)), range };
    }
    case "enumVariantDecl": {
      const def = resolveEnumDefByName(doc, ctx.enumDecl.name);
      return {
        contents: rhoMarkdown(
          formatVariantSignature(ctx.enumDecl.name, ctx.variant, def),
        ),
        range,
      };
    }
    case "fieldAccess": {
      const objType = doc.analysis?.typeOf.get(ctx.object);
      if (objType !== undefined && objType.kind === "struct") {
        const field = objType.def.fields.find((f) => f.name === ctx.field);
        if (field !== undefined) {
          return {
            contents: rhoMarkdown(
              `(field) ${objType.def.name}.${field.name}: ${formatRhoType(field.type)}`,
            ),
            range,
          };
        }
      }
      // The constructor sugar's `new` (`Map.new`): the checker short-circuits
      // the call and never types the object expression, so the object's name
      // is what decides — with the same local-shadow guard the completions use.
      if (objType === undefined && ctx.object.kind === "IdentExpr") {
        const sugarHover = hoverForConstructorSugar(
          doc,
          ctx.object.name,
          ctx.field,
          ctx.object.span.start,
          range,
        );
        if (sugarHover !== null) return sugarHover;
      }
      const floatHover = hoverForFloatMethod(objType, ctx.field, range);
      if (floatHover !== null) return floatHover;
      const methodHover = methodHoverOf(doc, objType, ctx.field, range);
      if (methodHover !== null) return methodHover;
      return null;
    }
    case "structLitName": {
      // Qualified struct literal (`vec.Vec3 { ... }`, `j.Vec3 { ... }`):
      // the module segment and the type resolve through the merged project
      // tables; both spell the head the document writes.
      if (ctx.structName.includes(".")) {
        const parts = ctx.structName.split(".");
        if (parts.length === 2) {
          const displayHead = writtenHeadOfSpan(doc, ctx.span) ?? parts[0]!;
          if (onModuleHead(doc, word, parts[0]!, parts[1])) {
            const moduleHover = hoverForImportedModule(doc, displayHead, range);
            if (moduleHover !== null) return moduleHover;
          }
          const itemHover = hoverForQualifiedItem(
            doc,
            displayHead,
            parts[1]!,
            undefined,
            range,
          );
          if (itemHover !== null) return itemHover;
        }
        return null;
      }
      const structDecl = findStructDecl(doc.module, ctx.structName);
      if (structDecl !== undefined) {
        const def = resolveStructDefByName(doc, structDecl.name);
        return { contents: rhoMarkdown(formatStructDecl(structDecl, def)), range };
      }
      return null;
    }
    case "structLitField": {
      const structDecl = findStructDecl(doc.module, ctx.structName);
      const def = resolveStructDefByName(doc, ctx.structName);
      const layout = def?.fields.find((f) => f.name === ctx.field);
      if (layout !== undefined) {
        return {
          contents: rhoMarkdown(
            `(field) ${ctx.structName}.${layout.name}: ${formatRhoType(layout.type)}`,
          ),
          range,
        };
      }
      const astField = structDecl?.fields.find((f) => f.name === ctx.field);
      if (astField !== undefined) {
        return {
          contents: rhoMarkdown(
            `(field) ${ctx.structName}.${astField.name}: ${formatTypeExpr(astField.type)}`,
          ),
          range,
        };
      }
      return null;
    }
    case "path": {
      // Module-qualified references: `vector.helper`, `vector.Point`,
      // `vector.Color.Red`, `j.parse` — the module segment, the item, or
      // the variant. The head hovers as the name the document writes (an
      // alias included), the item through the merged tables.
      const qualifiedSegs = plainPathSegments(ctx.expr);
      const qualifiedHead = qualifiedSegs[0];
      if (
        qualifiedHead !== undefined &&
        qualifiedSegs.length >= 2 &&
        qualifiedSegs.length <= 3 &&
        importedModule(doc, qualifiedHead) !== undefined
      ) {
        if (onModuleHead(doc, word, qualifiedHead, qualifiedSegs.length === 3 ? qualifiedSegs[1] : undefined)) {
          return hoverForImportedModule(doc, writtenHeadOfSpan(doc, ctx.expr.span) ?? word, range);
        }
        const itemHover = hoverForQualifiedItem(
          doc,
          writtenHeadOfSpan(doc, ctx.expr.span) ?? qualifiedHead,
          qualifiedSegs[1]!,
          qualifiedSegs.length === 3 ? qualifiedSegs[2] : undefined,
          range,
        );
        if (itemHover !== null) return itemHover;
        return null;
      }
      const plainSegs = plainPathSegments(ctx.expr);
      const seg0 = plainSegs[0];
      const seg1 = plainSegs[1];
      if (seg0 !== undefined && word === seg0) {
        const enumDecl = findEnumDecl(doc.module, seg0);
        if (enumDecl !== undefined) {
          const def = resolveEnumDefByName(doc, enumDecl.name);
          return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
        }
      }
      if (seg0 !== undefined && seg1 !== undefined && word === seg1) {
        const enumDecl = findEnumDecl(doc.module, seg0);
        const variant = enumDecl?.variants.find((v) => v.name === seg1);
        if (enumDecl !== undefined && variant !== undefined) {
          const def = resolveEnumDefByName(doc, enumDecl.name);
          return {
            contents: rhoMarkdown(
              formatVariantSignature(enumDecl.name, variant, def),
            ),
            range,
          };
        }
      }
      return null;
    }
    case "variantPat": {
      // Qualified pattern (`vector.Color.Red`, `j.Color.Red`): the
      // enumName arrives pre-joined; hover names the module, the enum, or
      // the variant, spelling the head the document writes.
      if (ctx.pat.enumName !== undefined && ctx.pat.enumName.includes(".")) {
        const parts = ctx.pat.enumName.split(".");
        if (parts.length === 2) {
          const displayHead = writtenHeadOfSpan(doc, ctx.pat.span) ?? parts[0]!;
          if (onModuleHead(doc, word, parts[0]!, parts[1])) {
            return hoverForImportedModule(doc, displayHead, range);
          }
          const itemHover = hoverForQualifiedItem(
            doc,
            displayHead,
            parts[1]!,
            ctx.pat.variantName,
            range,
          );
          if (itemHover !== null) return itemHover;
        }
        return null;
      }
      if (ctx.pat.enumName !== undefined && word === ctx.pat.enumName) {
        const enumDecl = findEnumDecl(doc.module, ctx.pat.enumName);
        if (enumDecl !== undefined) {
          const def = resolveEnumDefByName(doc, enumDecl.name);
          return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
        }
      }
      if (word === ctx.pat.variantName) {
        if (ctx.pat.enumName !== undefined) {
          const enumDecl = findEnumDecl(doc.module, ctx.pat.enumName);
          const variant = enumDecl?.variants.find(
            (v) => v.name === ctx.pat.variantName,
          );
          if (enumDecl !== undefined && variant !== undefined) {
            const def = resolveEnumDefByName(doc, enumDecl.name);
            return {
              contents: rhoMarkdown(
                formatVariantSignature(enumDecl.name, variant, def),
              ),
              range,
            };
          }
        }
      }
      // No file table named it — the builtin Option/Result variants the
      // checker resolved (`Some(x) => ...`): its pattern resolution is the
      // same truth the ctor-call hover reads.
      const patInfo = doc.analysis?.patternInfo.get(ctx.pat);
      if (patInfo !== undefined && patInfo.kind === "variant") {
        return {
          contents: rhoMarkdown(resolvedVariantSignature(patInfo)),
          range,
        };
      }
      return null;
    }
  }
}

/**
 * The hover of a method name at a member access (`r.area`, `hit.unwrapOr`):
 * an impl block's method shows the checker's signature — the same lines the
 * method's own declaration hovers with — plus its doc comment; a builtin
 * method shows the table's signature and documentation; a `show` call on a
 * type whose Show impl is the compiler-provided default printer shows the
 * trait's law signature off the checker's materialized set. Null when the
 * receiver type names no such method.
 */
function methodHoverOf(
  doc: AnalysisDoc,
  objType: RhoType | undefined,
  methodName: string,
  range: LspRange,
): Hover | null {
  if (objType === undefined) return null;
  const receiver = receiverOfRhoType(objType);
  if (receiver === undefined) return null;
  if (receiver.kind === "struct" || receiver.kind === "enum") {
    // An impl block's method: the checker's signature — the same lines the
    // method's own declaration hovers with — plus its doc comment.
    const targetName = baseTypeName(receiver.name);
    for (const item of doc.module.items) {
      if (item.kind !== "ImplDecl") continue;
      if (item.targetType.kind !== "NamedType" || baseTypeName(item.targetType.name) !== targetName) {
        continue;
      }
      const method = item.methods.find((candidate) => candidate.name === methodName);
      if (method === undefined) continue;
      return {
        contents: rhoMarkdown(fnHoverLines(method.name, method, doc.analysis), docMarkdown(declDocComment(doc, method.nameSpan))),
        range,
      };
    }
    // No source impl answered: the printer the checker materialized for
    // this type (a print site, a `T: Show` bound, a dyn cast) is the impl
    // the editor shows — the same truth the `show` completion reads.
    return showDefaultHover(doc, receiver, range);
  }
  if (receiver.kind === "tupleShape") return null;
  // A builtin receiver: the method tables are the surface (`unwrapOr` on an
  // Option, `push` on an Array, `abs` on an f64). The receiver kind itself
  // names the table — `builtinMethodsOfTypeName` accepts the kind spellings
  // (`slice`, `fixarray` included), so the view's three methods and the
  // fixed array's `toArray` hover like every other builtin method. The doc
  // text resolves through the compiler's one law: a linked entry (`charAt`,
  // `getOr`) shows the linked builtin's contract.
  const spec = builtinMethodsOfTypeName(receiver.kind)?.find((candidate) => candidate.name === methodName);
  if (spec === undefined) return showDefaultHover(doc, receiver, range);
  return { contents: rhoMarkdown(spec.signature, resolveMethodDocumentation(spec)), range };
}

function hoverForBuiltinType(name: string, range: LspRange): Hover | null {
  const info = builtinTypeOf(name);
  if (info === undefined) return null;
  const prefix = info.category === "primitive" ? "(primitive type)" : "(builtin type)";
  return {
    contents: rhoMarkdown(`${prefix} ${info.name}`, info.documentation),
    range,
  };
}

/**
 * The import of module `name` in the open document, when resolved. `name` is
 * matched in BOTH spellings a caller can hold: the name the document WRITES
 * (the import's alias or stem — the head of a qualified reference), and the
 * loaded module's internal name (the merged AST's rewritten nodes carry it).
 * Only an import of this document makes a module nameable either way.
 */
function importedModule(doc: AnalysisDoc, name: string): ProjectModuleInfo | undefined {
  const project = doc.project;
  if (project === undefined) return undefined;
  const root = project.modules[0];
  if (root === undefined) return undefined;
  const bound = root.imports.find((imp) => imp.name === name);
  if (bound !== undefined) {
    return bound.module === undefined
      ? undefined
      : project.modules.find((m) => m.name === bound.module);
  }
  return root.imports.some((imp) => imp.module === name)
    ? project.modules.find((m) => m.name === name)
    : undefined;
}

/** Hover for the module segment of a qualified reference (`vector.helper`). */
function hoverForImportedModule(
  doc: AnalysisDoc,
  name: string,
  range: LspRange,
): Hover | null {
  const module = importedModule(doc, name);
  if (module === undefined) return null;
  return {
    contents: rhoMarkdown(`(module) ${name}`, `imported from "${module.path}"`),
    range,
  };
}

/**
 * Hover for a module-qualified item through the merged project tables:
 * `vector.helper` (a function), `vector.Point` (a type),
 * `vector.Color.Red` (a variant). Returns null outside project mode.
 */
function hoverForQualifiedItem(
  doc: AnalysisDoc,
  moduleName: string,
  itemName: string,
  variantName: string | undefined,
  range: LspRange,
): Hover | null {
  const project = doc.project;
  if (project === undefined) return null;
  const owner = importedModule(doc, moduleName);
  if (owner === undefined) return null;
  // The merged tables key the item under the module's INTERNAL name; the
  // hover TEXT spells the name as the document writes it (alias included).
  const qualified = `${owner.name}.${itemName}`;
  const display = `${moduleName}.${itemName}`;

  if (variantName === undefined) {
    // A module constant: the checker's table answers by the merged name.
    const cnst = project.consts?.get(qualified);
    if (cnst !== undefined) {
      // The declaration lives in the MODULE's source, not the importing
      // file's: the module AST's spans are composite offsets, so the
      // initializer slices from the module's own text minus its base.
      const decl = findConstDecl(owner.ast, qualified);
      const head =
        decl !== undefined
          ? constDeclSignature(decl, owner.source, owner.base)
          : `(constant) ${display}: ${formatRhoType(cnst.type)}`;
      return {
        contents: rhoMarkdown(
          head,
          "top-level constant — inlined at every use site, exactly like the literal it names",
        ),
        range,
      };
    }
    const sig = project.functions.get(qualified);
    if (sig !== undefined) {
      // An overload set lists every member, one line each, the qualified
      // plain name spelled on every line (a later member's own signature
      // carries the mangled internal name).
      const set = project.overloads.get(qualified);
      const lines =
        set !== undefined && set.length > 0
          ? set.map((member) => `(function) fn ${display}(${member.params.map((p) => `${p.name}: ${formatRhoType(p.type)}`).join(", ")}) -> ${formatRhoType(member.returnType)}`)
          : [`(function) fn ${display}(${sig.params.map((p) => `${p.name}: ${formatRhoType(p.type)}`).join(", ")}) -> ${formatRhoType(sig.returnType)}`];
      // The declaration's doc comment (a std unit's `///` block, a project
      // module's `//` run): the same module-source scan the generic path
      // answers with, read off the imported module's own AST.
      const decl = findFnDecl(owner.ast, qualified);
      const docText = decl !== undefined ? moduleDocCommentAbove(owner, decl.nameSpan) : undefined;
      return { contents: rhoMarkdown(lines.join("\n"), docMarkdown(docText)), range };
    }
    // A generic's own signature: the checker's tables key monomorphized
    // instances (`sort.byCmp__i32`), so the declaration answers from the
    // merged module's AST — the type parameters spelled as written, the
    // merged (qualified) name on the line.
    const decl = findFnDecl(doc.module, qualified);
    if (decl !== undefined) {
      return {
        contents: rhoMarkdown(
          `(function) ${formatFnSignature(decl, undefined)}`,
          declDocComment(doc, decl.nameSpan),
        ),
        range,
      };
    }
  }

  const type = project.ctx.lookup(qualified);
  if (type?.kind === "struct") {
    const fields = type.def.fields
      .map((f) => `${f.name}: ${formatRhoType(f.type)}`)
      .join(", ");
    return { contents: rhoMarkdown(`(struct) ${display} { ${fields} }`), range };
  }
  if (type?.kind === "enum") {
    const def = type.def;
    if (variantName !== undefined) {
      const variant = def.variants.find((v) => v.name === variantName);
      if (variant !== undefined) {
        const text =
          variant.payloads.length > 0
            ? `${display}.${variant.name}(${variant.payloads.map(formatRhoType).join(", ")})`
            : `${display}.${variant.name}`;
        return { contents: rhoMarkdown(`(variant) ${text}`), range };
      }
      return null;
    }
    const variants = def.variants.map((v) => v.name).join(", ");
    return { contents: rhoMarkdown(`(enum) ${display} { ${variants} }`), range };
  }

  // A trait has no entry in the constructor tables: `dyn vec.Shape` answers
  // from the imported module's own (shifted) AST, mangled name included.
  if (variantName === undefined) {
    const trait = findTraitDecl(owner.ast, qualified);
    if (trait !== undefined) {
      return { contents: rhoMarkdown(`(trait) ${formatTraitDecl(trait)}`), range };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

/**
 * The extern declaration's module-string position at `offset`, when the caret
 * sits inside the StringLit of an `extern "..."` header: the typed prefix
 * between the opening quote and the caret, with its start offset. Undefined
 * everywhere else. Token-based — the nearest token before the literal must be
 * the `extern` keyword — so it answers mid-edit while the declaration itself
 * does not parse. The server's prose guard asks the same question to let the
 * position through: a module string's content is a name the document's
 * externs enumerate, not prose.
 */
export function externModulePrefixAt(
  doc: AnalysisDoc,
  offset: number,
): { prefixStart: number; prefix: string } | undefined {
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token === undefined || token.kind !== "StringLit") return undefined;
  // An interpolated literal is an expression context, never a module name.
  if (token.text.includes("${")) return undefined;
  const openQuote = token.span.start;
  const closeQuote = token.span.end - 1;
  // Strictly between the quotes: after the opening one, at or before the
  // closing one (the keystroke inserting the last character lands there).
  if (offset <= openQuote || offset > closeQuote) return undefined;
  let prev: Token | undefined;
  for (const tok of doc.tokens) {
    if (tok.kind === "Eof") break;
    if (tok.span.end <= openQuote) prev = tok;
    else break;
  }
  if (prev === undefined || prev.kind !== "Extern") return undefined;
  const prefixStart = openQuote + 1;
  return { prefixStart, prefix: doc.text.slice(prefixStart, offset) };
}

/**
 * The import declaration's path-string position at `offset`, when the caret
 * sits inside a StringLit whose preceding significant token is the `import`
 * keyword: the typed path between the opening quote and the caret, with its
 * start offset. Undefined everywhere else. Token-based — the same shape
 * `externModulePrefixAt` answers with — so it holds mid-edit while the
 * import itself does not parse, and an interpolation can never match (an
 * import path is a plain literal). The prose guard consults this to let the
 * position through, and the server completes the path's candidates there.
 */
export function importPathPrefixAt(
  doc: AnalysisDoc,
  offset: number,
): { prefixStart: number; prefix: string } | undefined {
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token === undefined || token.kind !== "StringLit") return undefined;
  if (token.text.includes("${")) return undefined;
  const openQuote = token.span.start;
  const closeQuote = token.span.end - 1;
  if (offset <= openQuote || offset > closeQuote) return undefined;
  let prev: Token | undefined;
  for (const tok of doc.tokens) {
    if (tok.kind === "Eof") break;
    if (tok.span.end <= openQuote) prev = tok;
    else break;
  }
  if (prev === undefined || prev.kind !== "Import") return undefined;
  const prefixStart = openQuote + 1;
  return { prefixStart, prefix: doc.text.slice(prefixStart, offset) };
}

/**
 * The completions for an extern header's module string: the wasm import
 * module names the document's extern declarations already use, deduped,
 * each naming the externs that bind it. The module is the extern feature's
 * namespace segment — there is no `ns.` form, the string literal is the
 * whole spelling — and a second extern almost always repeats a module an
 * earlier one introduced (the `--extern env=shim.mjs` namespace).
 */
function externModuleCompletions(doc: AnalysisDoc, prefix: string): CompletionItem[] {
  const users = new Map<string, string[]>();
  for (const item of doc.module.items) {
    if (item.kind !== "ExternDecl") continue;
    if (item.module === "" || item.name === "<error>") continue;
    const names = users.get(item.module);
    if (names !== undefined) names.push(item.name);
    else users.set(item.module, [item.name]);
  }
  const items: CompletionItem[] = [];
  for (const [module, names] of users) {
    items.push({
      label: module,
      kind: CompletionItemKind.Module,
      detail: `extern module — used by ${names.join(", ")}`,
    });
  }
  return filterByPrefix(items, prefix).map((item) => atRank(RANK_DECL, item));
}

/**
 * The completion items at `position`: the `.` and `.` trigger completions
 * when the characters before the word resolve to a typed receiver or an enum,
 * and otherwise only what the position can take — types where a type is
 * written, trait names where a bound or a `dyn` is written, and elsewhere
 * in-scope locals, in-file declarations, the builtin functions, keywords and
 * builtin types, ranked in that order of relevance. When a partial word is
 * typed, only the names matching it come back — in any position. Pure and
 * synchronous: it reads the analysis tables of `doc`, never recompiles
 * anything.
 */
export function completionsAt(
  doc: AnalysisDoc,
  position: LspPosition,
  autoImports?: readonly AutoImportCandidate[],
  moduleSurface?: (moduleName: string) => CompletionItem[] | undefined,
  dotRepair?: DotRepairHook,
): CompletionItem[] {
  const offset = positionToOffset(doc.text, position);

  // An extern header's module string completes the wasm import modules the
  // document's externs use — the feature's namespace segment (the module is
  // the string literal; there is no `ns.` form). Before every other
  // trigger: the prefix walk-back below would read the string's text as
  // identifier characters.
  const externModule = externModulePrefixAt(doc, offset);
  if (externModule !== undefined) {
    return externModuleCompletions(doc, externModule.prefix);
  }

  // Walk back across any partial identifier prefix to inspect trigger characters.
  let prefixStart = offset;
  while (prefixStart > 0 && isIdentCharCode(doc.text.charCodeAt(prefixStart - 1))) {
    prefixStart--;
  }
  const prefix = doc.text.slice(prefixStart, offset);

  // Trigger `.`: complete the receiver type's fields and methods, filtered to
  // the partial member name being typed (clients filter again their own way).
  if (prefixStart >= 1 && doc.text.charCodeAt(prefixStart - 1) === 46 /* '.' */) {
    const dotItems = dotCompletions(doc, prefixStart - 1, offset, dotRepair);
    if (dotItems !== undefined) {
      return filterByPrefix(dotItems, prefix);
    }
  }

  // Trigger `.`: complete what the qualifier resolves to — an enum's
  // variants, an imported module's pub surface (project or std unit), or a
  // qualified enum's variants — filtered to the partial name like every
  // other trigger. `moduleSurface`, when given, answers for the modules the
  // document's own tables do not carry (the std units the server can read).
  if (prefixStart >= 1 && doc.text.slice(prefixStart - 1, prefixStart) === ".") {
    const variantItems = qualifiedDotCompletions(doc, prefixStart - 1, moduleSurface);
    if (variantItems !== undefined) {
      return filterByPrefix(variantItems, prefix);
    }
  }

  // A struct literal's field-name slot (`P { `, `P { a: 1, `, mid-word
  // `P { w`): exactly the struct's not-yet-provided fields. Every other
  // position — a value slot, the `..base` slot, a pattern's braces, another
  // kind of literal — keeps the general answer.
  const structFields = structLiteralFieldCompletionsAt(doc, prefixStart, offset);
  if (structFields !== undefined) {
    return filterByPrefix(structFields, prefix);
  }

  return generalCompletions(doc, prefixStart, offset, autoImports);
}

/**
 * The context ranks a completion list is ordered — and `sortText`-marked —
 * by: a trait impl's missing methods first (they are the reason the cursor
 * is inside the body at all), then the identifiers in scope, then the file's
 * own declarations, the standard library's functions, the keywords, and the
 * builtin types last — `Array` must never outrank a local that matches the
 * same prefix.
 */
const RANK_MISSING_METHOD = 0;
const RANK_LOCAL = 1;
const RANK_DECL = 2;
const RANK_STD = 3;
const RANK_KEYWORD = 4;
const RANK_TYPE = 5;

/**
 * `sortText` = rank digit + name, so the client's sort keeps this order and
 * alphabetizes within a rank. `rank` may carry a suffix (`"3~"`): the
 * auto-import items ride the standard-library rank with a `~` after the
 * digit, and `~` sorts past every identifier character — so a project file's
 * imports land below locals and in-file declarations, below the standard
 * library, and still above the keywords.
 */
function atRank(rank: number | string, item: CompletionItem): CompletionItem {
  return {
    ...item,
    sortText: `${rank}${(item.filterText ?? item.label).toLowerCase()}`,
  };
}

/**
 * The completions for a name whose partial identifier starts at `prefixStart`
 * (the cursor at `cursorOffset`), chosen by what that position asks for
 * (`nameContextAt`). A trait's bare name is never a type: a type position
 * offers it as a `dyn Trait` item that replaces the typed word with the whole
 * spelling, a trait position offers it bare, and a value position leaves it
 * out. `autoImports` carries the project's pub exports that are not in scope;
 * in a plain value position each becomes an item that inserts the qualified
 * spelling and — through its additional text edit — the import line the
 * spelling needs. When a prefix is typed, only the names matching it (case
 * insensitively, the way editors match) come back — in every position.
 */
function generalCompletions(
  doc: AnalysisDoc,
  prefixStart: number,
  cursorOffset: number,
  autoImports?: readonly AutoImportCandidate[],
): CompletionItem[] {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const add = (item: CompletionItem, rank: number | string): void => {
    if (seen.has(item.label)) return;
    seen.add(item.label);
    items.push(atRank(rank, item));
  };
  const declaredTypes = (): void => {
    for (const item of doc.module.items) {
      if (item.kind === "StructDecl" && item.name !== "<error>") {
        add(typeDeclCompletion(item.name, item.typeParams, CompletionItemKind.Struct, `struct ${item.name}`), RANK_DECL);
      } else if (item.kind === "EnumDecl" && item.name !== "<error>") {
        add(typeDeclCompletion(item.name, item.typeParams, CompletionItemKind.Enum, `enum ${item.name}`), RANK_DECL);
      }
    }
  };

  const offset = prefixStart;
  const context = nameContextAt(doc, offset);
  switch (context) {
    case "trait": {
      for (const trait of declaredTraits(doc.module)) {
        add({ label: trait.name, kind: CompletionItemKind.Interface, detail: formatTraitDecl(trait) }, RANK_DECL);
      }
      return filterByPrefix(items, doc.text.slice(prefixStart, cursorOffset));
    }
    case "cast":
    case "type": {
      for (const builtin of RHO_BUILTIN_TYPES) {
        // A cast names a numeric type, `byte` or `char`; nothing else is a target.
        if (context === "cast" && !CAST_TYPES.includes(builtin.name)) continue;
        const params = GENERIC_TYPE_PARAMS[builtin.name];
        add(
          {
            label: builtin.name,
            kind: CompletionItemKind.Class,
            detail: builtin.detail,
            documentation: builtin.documentation,
            // A generic type completes into its whole bracket form —
            // `Array[${1:T}]$0` — because a bare `Array` in a type position is
            // not a type yet, and rho has no call-site type arguments to mend
            // it with later.
            ...(params !== undefined
              ? { insertTextFormat: 2 as const, insertText: genericTypeSnippet(builtin.name, params) }
              : {}),
          },
          RANK_TYPE,
        );
      }
      if (context === "type") {
        declaredTypes();
        for (const param of typeParamsInScope(doc, offset)) {
          add({ label: param, kind: CompletionItemKind.TypeParameter, detail: "type parameter" }, RANK_TYPE);
        }
      }
      add({ label: "dyn", kind: CompletionItemKind.Keyword, detail: "keyword" }, RANK_KEYWORD);
      for (const trait of declaredTraits(doc.module)) {
        add(
          {
            label: `dyn ${trait.name}`,
            kind: CompletionItemKind.Interface,
            detail: formatTraitDecl(trait),
            documentation:
              "A trait is not a type on its own: `dyn Trait` is the type of a heap box " +
              "holding a value that implements the trait.",
            insertText: `dyn ${trait.name}`,
            filterText: trait.name,
          },
          RANK_TYPE,
        );
      }
      return filterByPrefix(items, doc.text.slice(prefixStart, cursorOffset));
    }
    case "typeOrTrait": {
      declaredTypes();
      for (const trait of declaredTraits(doc.module)) {
        add({ label: trait.name, kind: CompletionItemKind.Interface, detail: formatTraitDecl(trait) }, RANK_DECL);
      }
      return filterByPrefix(items, doc.text.slice(prefixStart, cursorOffset));
    }
    case "implTarget":
      // Only a declared struct or enum can be implemented for.
      declaredTypes();
      return filterByPrefix(items, doc.text.slice(prefixStart, cursorOffset));
    default:
      break;
  }

  // 0. Directly inside `impl Trait for T { }`: the trait's not-yet-
  // implemented methods come first, each expanding into a whole stub with the
  // trait's own signature.
  const gap = implTraitGapAt(doc, offset);
  if (gap !== undefined) {
    for (const method of gap.missing) {
      add(
        {
          label: method.name,
          kind: CompletionItemKind.Method,
          detail: traitMethodSignature(method),
          insertTextFormat: 2,
          insertText: traitMethodSnippet(method),
        },
        RANK_MISSING_METHOD,
      );
    }
  }

  // 0b. A match arm's pattern slot: the scrutinee's variants, spelled the
  // way an arm reads them — bare. The same reason-the-cursor-is-here rank
  // the impl gap rides: an arm's variants are what the position asks for,
  // above every identifier in scope.
  for (const variant of matchArmVariantsAt(doc, offset)) {
    add(variant, RANK_MISSING_METHOD);
  }

  // 1. Local bindings and parameters in scope at cursor.
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    const locals = collectVisibleLocals(enclosingFn, offset, doc.analysis);
    for (const local of locals.values()) {
      add(
        {
          label: local.name,
          kind: CompletionItemKind.Variable,
          detail: local.typeText,
        },
        RANK_LOCAL,
      );
    }
  }

  // 2. In-file declared top-level symbols (fns, externs, structs, enums). A
  // trait has no use as a bare name outside a bound, an impl header or after
  // `dyn`, so it is not offered here. A struct or enum name in a value
  // position is only useful as the start of its constructor, so it expands
  // into one: `Order { id: $1 }`, `Color.$0`.
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl": {
        if (item.name === "<error>") break;
        add(
          {
            label: item.name,
            kind: CompletionItemKind.Function,
            detail: fnCompletionDetail(item, doc.analysis),
          },
          RANK_DECL,
        );
        break;
      }
      case "ExternDecl": {
        if (item.name === "<error>") break;
        const sig = doc.analysis?.functions.get(item.name);
        add(
          {
            label: item.name,
            kind: CompletionItemKind.Function,
            detail: formatExternSignature(item, sig),
          },
          RANK_DECL,
        );
        break;
      }
      case "ConstDecl": {
        if (item.name === "<error>") break;
        add(
          {
            label: item.name,
            kind: CompletionItemKind.Constant,
            detail: constDeclSignature(item, doc.text),
          },
          RANK_DECL,
        );
        break;
      }
      case "StructDecl": {
        if (item.name === "<error>") break;
        const item_: CompletionItem = {
          label: item.name,
          kind: CompletionItemKind.Struct,
          detail: `struct ${item.name}`,
        };
        const sugar = structLiteralSnippet(item);
        if (sugar !== undefined) {
          item_.insertTextFormat = 2;
          item_.insertText = sugar;
        }
        add(item_, RANK_DECL);
        break;
      }
      case "EnumDecl": {
        if (item.name === "<error>") break;
        add(
          {
            label: item.name,
            kind: CompletionItemKind.Enum,
            detail: `enum ${item.name}`,
            insertTextFormat: 2,
            insertText: `${item.name}.$0`,
          },
          RANK_DECL,
        );
        break;
      }
      default:
        break;
    }
  }

  // 3. Built-in functions (print family, collections, stdin, weak refs,
  //    f32/f64 bit casts) — the standard library a value position draws on.
  for (const builtin of RHO_BUILTIN_FUNCTIONS) {
    add(
      {
        label: builtin.name,
        kind: CompletionItemKind.Function,
        detail: builtin.detail,
        documentation: builtin.documentation,
      },
      RANK_STD,
    );
  }

  // 3b. The project's pub exports that are not in scope: each offers the
  //     qualified spelling (`vec.make`) as its insert text and carries the
  //     import line as an additional text edit. Items already offered in a
  //     higher rank (a local, an in-file declaration, a builtin of the same
  //     name) were added first, so `add`'s seen-set drops the shadowed
  //     auto-import here — exactly the "not in scope" law the offer is.
  if (autoImports !== undefined && autoImports.length > 0) {
    for (const candidate of autoImports) {
      const kind =
        candidate.kind === "fn"
          ? CompletionItemKind.Function
          : candidate.kind === "const"
            ? CompletionItemKind.Constant
            : candidate.kind === "struct"
              ? CompletionItemKind.Struct
              : candidate.kind === "enum"
                ? CompletionItemKind.Enum
                : CompletionItemKind.Interface;
      add(
        {
          label: candidate.name,
          kind,
          detail:
            candidate.detail !== undefined
              ? `${candidate.importPath} — ${candidate.detail}`
              : `${candidate.importPath} — ${candidate.module}.${candidate.name}`,
          insertText: `${candidate.module}.${candidate.name}`,
          filterText: candidate.name,
          additionalTextEdits: [importInsertionEdit(doc, candidate.importPath)],
        },
        "3~",
      );
    }
  }

  // 4. rho keywords — the brace-bearing forms as whole-form snippets.
  for (const kw of RHO_KEYWORDS) {
    const snippet = KEYWORD_SNIPPETS[kw];
    add(
      {
        label: kw,
        kind: CompletionItemKind.Keyword,
        detail: "keyword",
        ...(snippet !== undefined
          ? { insertTextFormat: 2 as const, insertText: snippet }
          : {}),
      },
      RANK_KEYWORD,
    );
  }

  // 5. Primitive and builtin types, ranked last: `Array` is a type, not a
  // value, so in an expression it loses to everything that can actually
  // appear there. The two literal spellings that carry a law to teach ride
  // beside them at the same rank — ahead of the types in insertion order, so
  // a client that keeps the list's order (the playground's popup does) still
  // ends it with a type.
  add(
    {
      label: "map literal",
      kind: CompletionItemKind.Snippet,
      detail: "{ key: value, ... } — builds a Map[K, V]; the empty {} is the empty map",
      documentation:
        "Each entry inserts through the same operation `m.set(k, v)` performs, in written order. " +
        "A bare `{}` is the empty MAP, not a set — the empty set has no literal, write `Set.new()`.",
      insertTextFormat: 2,
      insertText: "{ $1: $2 }$0",
      filterText: "map",
    },
    RANK_TYPE,
  );
  add(
    {
      label: "set literal",
      kind: CompletionItemKind.Snippet,
      detail: "{ elem, ... } — builds a Set[T]; one element keeps the trailing comma: { x, }",
      documentation:
        "Elements insert through the same operation `s.add(v)` performs, so duplicates dedup. " +
        "The trailing comma is what keeps a one-element set a set: without it the braces read as a block.",
      insertTextFormat: 2,
      insertText: "{ $1, }$0",
      filterText: "set",
    },
    RANK_TYPE,
  );
  // A constructor-sugar type completed in a value position expands into its
  // constructor (`Map.new()`), the way a struct expands into its literal —
  // the type name alone is never a value.
  for (const builtin of RHO_BUILTIN_TYPES) {
    const item: CompletionItem = {
      label: builtin.name,
      kind: CompletionItemKind.Class,
      detail: builtin.detail,
      documentation: hasConstructorSugar(builtin.name)
        ? `${builtin.documentation}\n\nIn a value position this completes as \`${builtin.name}.new()\` — the constructor sugar. rho has no call-site type arguments: annotate the binding to pin the element types.`
        : builtin.documentation,
    };
    if (hasConstructorSugar(builtin.name)) {
      item.insertTextFormat = 2;
      item.insertText = `${builtin.name}.new()$0`;
    }
    add(item, RANK_TYPE);
  }

  return filterByPrefix(items, doc.text.slice(prefixStart, cursorOffset));
}

/**
 * The constructor sugar for a struct completed in a value position:
 * `Order { id: $1, paid: $2 }$0` with one tab stop per field. Undefined for a
 * generic struct (its arguments are not decidable here) and for a field-less
 * one (nothing to fill).
 */
function structLiteralSnippet(decl: StructDecl): string | undefined {
  if ((decl.typeParams?.length ?? 0) > 0 || decl.fields.length === 0) return undefined;
  const fields = decl.fields
    .map((field, i) => `${field.name}: $${i + 1}`)
    .join(", ");
  return `${decl.name} { ${fields} }$0`;
}

/**
 * The trait an impl body's top level (not a method's inside) is missing
 * methods of, with those methods: the position right after
 * `impl Trait for T {` before any of the impl's own methods. Undefined
 * outside an impl body, inside one of its methods, for a plain `impl Type`,
 * and when the trait is not declared in this document or its project (the
 * builtin operator traits among them — their method lists are the checker's,
 * not the source's).
 */
function implTraitGapAt(
  doc: AnalysisDoc,
  offset: number,
): { trait: TraitDecl; missing: TraitMethodSig[] } | undefined {
  let impl: ImplDecl | undefined;
  for (const item of doc.module.items) {
    if (item.kind === "ImplDecl" && spanContainsInclusive(item.span, offset)) {
      impl = item;
      break;
    }
  }
  if (impl === undefined || impl.traitName === undefined || impl.traitName === "<error>") {
    return undefined;
  }
  // The body's top level only: inside a method's span the missing-method
  // offers would only be noise around the method's own locals.
  for (const method of impl.methods) {
    if (method.span.start < offset && offset <= method.span.end) return undefined;
  }
  const trait = findTraitDeclAnywhere(doc, impl.traitName);
  if (trait === undefined) return undefined;
  const implemented = new Set(impl.methods.map((method) => method.name));
  const missing = trait.methods.filter((method) => !implemented.has(method.name));
  return { trait, missing };
}

/** The trait called `name` in this document, or in a project module it imports. */
function findTraitDeclAnywhere(doc: AnalysisDoc, name: string): TraitDecl | undefined {
  const local = findTraitDecl(doc.module, name);
  if (local !== undefined) return local;
  for (const module of doc.project?.modules ?? []) {
    for (const item of module.ast.items) {
      if (item.kind === "TraitDecl" && item.name === name) return item;
    }
  }
  return undefined;
}

/**
 * The variant completions for a match arm's pattern slot: the innermost
 * match containing the position, its scrutinee's enum resolved through the
 * checker's own type table (a local enum, an imported one through the
 * project tables, or the builtin Option/Result), and each variant offered
 * the way an arm spells it — bare. Empty when the position is not a pattern
 * slot (inside an arm body or the scrutinee it is a value position), when
 * the scrutinee's type is unknown to the checker, or when it names no enum.
 */
function matchArmVariantsAt(doc: AnalysisDoc, offset: number): CompletionItem[] {
  const match = innermostAstNode(doc.module, offset, new Set(["MatchExpr"])) as unknown as
    | (Compiler.MatchExpr & { span: Span })
    | undefined;
  if (match === undefined) return [];
  const scrutinee = match.scrutinee as unknown as Expr;
  if (spanContainsInclusive((match.scrutinee as unknown as { span: Span }).span, offset)) return [];
  for (const arm of match.arms) {
    if (spanContainsInclusive(arm.body.span, offset)) return [];
  }
  const type = doc.analysis?.typeOf.get(scrutinee);
  if (type === undefined || type.kind !== "enum") return [];
  const items: CompletionItem[] = [];
  const push = (name: string, payloads: readonly string[], enumLabel: string): void => {
    items.push({
      label: name,
      kind: CompletionItemKind.EnumMember,
      detail:
        payloads.length > 0
          ? `${enumLabel}.${name}(${payloads.join(", ")})`
          : `${enumLabel}.${name}`,
    });
  };
  // The builtin constructors: wherever an Option/Result sits in the
  // scrutinee, its two arms' vocabulary rides with it — the generic letters
  // stand for the instantiation's types, the way the arm writes them.
  const def = resolveEnumDefByName(doc, baseTypeName(type.def.name)) ?? type.def;
  const genericBase = def.genericBase;
  const enumLabel = genericBase ?? type.def.name;
  if (genericBase === "Option" || genericBase === "Result") {
    const variants =
      genericBase === "Option"
        ? ([["Some", ["T"]], ["None", []]] as const)
        : ([["Ok", ["T"]], ["Err", ["E"]]] as const);
    for (const [name, payloads] of variants) {
      push(name, payloads, enumLabel);
    }
    return items;
  }
  for (const variant of def.variants) {
    push(variant.name, variant.payloads.map(formatRhoType), enumLabel);
  }
  return items;
}

/** The `fn name(params) -> ret` line of a trait's method signature. */
function traitMethodSignature(method: TraitMethodSig): string {
  const params = method.params
    .map((p) => (p.isSelf ? "self" : `${p.name}: ${formatTypeExpr(p.type)}`))
    .join(", ");
  const ret = method.returnType !== undefined ? ` -> ${formatTypeExpr(method.returnType)}` : "";
  return `fn ${method.name}(${params})${ret}`;
}

/** The completion snippet a trait's missing method expands into: a whole stub. */
function traitMethodSnippet(method: TraitMethodSig): string {
  // The leading newline puts the stub on its own line, because the position
  // that offers it is most often right after the impl body's `{`. The
  // playground's editor drops it again when the caret already sits on a
  // fresh line.
  return `\n${traitMethodSignature(method)} {\n  $0\n}`;
}

/** The module's trait declarations, in source order. */
function declaredTraits(module: Module): TraitDecl[] {
  return module.items.filter(
    (item): item is TraitDecl => item.kind === "TraitDecl" && item.name !== "<error>",
  );
}

/**
 * The type parameter names a type written at `offset` may use: those of the
 * enclosing fn, struct or enum declaration, and inside an impl block's body
 * `Self` (the header names the type `Self` would stand for).
 */
function typeParamsInScope(doc: AnalysisDoc, offset: number): string[] {
  for (const item of doc.module.items) {
    if (!spanContainsInclusive(item.span, offset)) continue;
    if (item.kind === "ImplDecl") {
      // The header cannot hold a `{`, so the first one after `impl` opens the body.
      const body = doc.tokens.find(
        (token) => token.kind === "LBrace" && token.span.start > item.span.start,
      );
      return body !== undefined && offset > body.span.start ? ["Self"] : [];
    }
    if (item.kind === "FnDecl" || item.kind === "StructDecl" || item.kind === "EnumDecl") {
      return item.typeParams ?? [];
    }
    break;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Completion context
// ---------------------------------------------------------------------------

/**
 * What kind of name a completion position asks for, read off the significant
 * tokens before the word being typed. A trait's bare name is never a type: it
 * is written in a bound (`[T: Shape]`), after `impl`, or after `dyn`. So a
 * type position offers traits as `dyn Trait`, a trait position offers them
 * bare, and every other position leaves them out.
 */
type NameContext = "value" | "type" | "trait" | "typeOrTrait" | "implTarget" | "cast";

/** The types a cast can name (`expr as Type`): the numbers, `byte` and `char`. */
const CAST_TYPES: readonly string[] = ["i32", "i64", "f32", "f64", "byte", "char"];

/** Which opener each closer token closes. */
const OPENER_OF: Readonly<Record<string, string>> = {
  RBrace: "LBrace",
  RBracket: "LBracket",
  RParen: "LParen",
};

/** Which closer each opener token needs. */
const CLOSER_OF: Readonly<Record<string, string>> = {
  LBrace: "RBrace",
  LBracket: "RBracket",
  LParen: "RParen",
};

/** The number of tokens that end at or before `offset`. */
function tokenCountBefore(tokens: Token[], offset: number): number {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid]!.span.end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The indices of the brackets `tokens[0..count)` leaves open, outermost first. */
function openBrackets(tokens: Token[], count: number): number[] {
  const open: number[] = [];
  for (let i = 0; i < count; i++) {
    const kind = tokens[i]!.kind;
    const opener = OPENER_OF[kind];
    if (opener !== undefined) {
      // A closer with nothing of its own to close (a stray `}`) is ignored.
      if (open.length > 0 && tokens[open[open.length - 1]!]!.kind === opener) open.pop();
    } else if (CLOSER_OF[kind] !== undefined) {
      open.push(i);
    }
  }
  return open;
}

/** The index of the bracket that the closer at `close` closes, or -1. */
function openerBefore(tokens: Token[], close: number): number {
  const opener = OPENER_OF[tokens[close]!.kind];
  if (opener === undefined) return -1;
  let depth = 0;
  for (let i = close - 1; i >= 0; i--) {
    const kind = tokens[i]!.kind;
    if (kind === tokens[close]!.kind) depth++;
    else if (kind === opener && depth-- === 0) return i;
  }
  return -1;
}

/** The index of the bracket that closes the opener at `open`, or -1. */
function closeAfter(tokens: Token[], open: number): number {
  const closer = CLOSER_OF[tokens[open]!.kind];
  if (closer === undefined) return -1;
  let depth = 0;
  for (let i = open + 1; i < tokens.length; i++) {
    const kind = tokens[i]!.kind;
    if (kind === tokens[open]!.kind) depth++;
    else if (kind === closer && depth-- === 0) return i;
  }
  return -1;
}

/**
 * The index of the declared name before the bracket at `index`, across an
 * optional type parameter list (`name[T](`), or -1 when there is none.
 */
function declNameBefore(tokens: Token[], index: number): number {
  let at = index - 1;
  if (at >= 0 && tokens[at]!.kind === "RBracket") at = openerBefore(tokens, at) - 1;
  return at >= 0 && tokens[at]!.kind === "Ident" ? at : -1;
}

/** Whether the `(` at `index` lists the parameters of a fn declaration or closure. */
function isParamList(tokens: Token[], index: number): boolean {
  const name = declNameBefore(tokens, index);
  if (name === -1) return tokens[index - 1]?.kind === "Fn";
  return tokens[name - 1]?.kind === "Fn";
}

/** Whether the `[` at `index` is the type parameter list of a declaration. */
function isTypeParamList(tokens: Token[], index: number): boolean {
  const name = declNameBefore(tokens, index);
  const keyword = name === -1 ? undefined : tokens[name - 1]?.kind;
  return keyword === "Fn" || keyword === "Struct" || keyword === "Enum";
}

/** Whether the `{` at `index` opens the body of a declaration introduced by `keyword`. */
function opensDeclBody(tokens: Token[], index: number, keyword: string): boolean {
  const name = declNameBefore(tokens, index);
  return name !== -1 && tokens[name - 1]?.kind === keyword;
}

/** The in-file — or, in a project, an imported module's — struct or enum called `name`. */
function declaredTypeOf(doc: AnalysisDoc, name: string): StructDecl | EnumDecl | undefined {
  const local = findStructDecl(doc.module, name) ?? findEnumDecl(doc.module, name);
  if (local !== undefined) return local;
  for (const module of doc.project?.modules ?? []) {
    const imported = findStructDecl(module.ast, name) ?? findEnumDecl(module.ast, name);
    if (imported !== undefined) return imported;
  }
  return undefined;
}

/** Whether `token` names a type, so a `[` right after it holds type arguments. */
function isTypeName(doc: AnalysisDoc, token: Token | undefined): boolean {
  return (
    token !== undefined &&
    token.kind === "Ident" &&
    (builtinTypeOf(token.text) !== undefined || declaredTypeOf(doc, token.text) !== undefined)
  );
}

/**
 * What the name after the `:` that ends right before token index `at` is.
 * `let x: T`, `let mut x: T` and `let (a, b): T` annotate wherever they stand;
 * inside a struct body and a parameter list a colon annotates too. Every
 * other colon (a struct literal's `Point { x: 1 }`, a struct pattern's
 * `Point { x: px }`, a type parameter's bound) is told apart by the bracket
 * it sits in.
 */
function colonContext(doc: AnalysisDoc, at: number, open?: number[]): NameContext {
  const tokens = doc.tokens;
  const named = tokens[at - 2];
  if (named?.kind === "Ident") {
    if (tokens[at - 3]?.kind === "Let") return "type";
    if (tokens[at - 3]?.kind === "Mut" && tokens[at - 4]?.kind === "Let") return "type";
    // A constant's annotation (`const NAME: T`, optionally behind `pub`):
    // the type is the contract every use site sees, read like a let's.
    if (tokens[at - 3]?.kind === "Const") return "type";
    if (tokens[at - 3]?.kind === "Pub" && tokens[at - 4]?.kind === "Const") return "type";
  }
  if (named?.kind === "RParen") {
    const opener = openerBefore(tokens, at - 2);
    if (opener > 0 && tokens[opener - 1]?.kind === "Let") return "type";
  }
  // A caller walking every token in order (semantic tokens) hands in the
  // bracket state it already holds: the per-call prefix rescan is quadratic.
  const brackets = open ?? openBrackets(tokens, at);
  const inner = brackets[brackets.length - 1];
  if (inner === undefined) return "value";
  const kind = tokens[inner]!.kind;
  if (kind === "LBracket") return isTypeParamList(tokens, inner) ? "trait" : "value";
  if (kind === "LBrace") return opensDeclBody(tokens, inner, "Struct") ? "type" : "value";
  return isParamList(tokens, inner) ? "type" : "value";
}

/**
 * What the bracket `inner` — the innermost of the open ones in `open` —
 * holds: types (type arguments, an enum payload, a function type's list) or
 * values.
 */
function bracketContext(doc: AnalysisDoc, open: number[], inner: number): NameContext {
  const tokens = doc.tokens;
  const before = tokens[inner - 1];
  if (tokens[inner]!.kind === "LBracket") return isTypeName(doc, before) ? "type" : "value";
  if (tokens[inner]!.kind !== "LParen") return "value";
  // A fn declaration's or closure's own list holds parameter names, not types.
  if (isParamList(tokens, inner)) return "value";
  // A function type's list follows a type position (`cb: (i32,`) or a return arrow.
  if (before?.kind === "Arrow") return "type";
  if (before?.kind === "Colon") return colonContext(doc, inner) === "type" ? "type" : "value";
  // An enum variant's payload: `Rgb(i32, i32)`.
  const body = open[open.length - 2];
  if (before?.kind === "Ident" && body !== undefined && opensDeclBody(tokens, body, "Enum")) {
    return "type";
  }
  // `(A, B) -> R`, told by the arrow after the closing parenthesis.
  const close = closeAfter(tokens, inner);
  return close !== -1 && tokens[close + 1]?.kind === "Arrow" ? "type" : "value";
}

/**
 * What kind of name the word starting at `offset` is: read off the tokens
 * before it, so it also answers while the surrounding syntax is unfinished
 * (`fn f(x: ` with the type not yet written).
 */
function nameContextAt(doc: AnalysisDoc, offset: number, open?: number[]): NameContext {
  const tokens = doc.tokens;
  // A qualified path (`mod.Item`) asks for the kind of name its first segment does.
  let at = tokenCountBefore(tokens, offset);
  const word = at;
  while (at >= 2 && tokens[at - 1]!.kind === "Dot") at -= 2;
  if (at !== word && tokens[at - 1]?.kind === "Ident") at -= 1;

  // `at` only walks back over `.` and identifier tokens, which open and close
  // nothing: the bracket state the caller holds for the whole prefix answers
  // for `at` too. A single-position caller (completion) omits it and the
  // state is computed here.
  const brackets = open ?? openBrackets(tokens, at);

  const previous = tokens[at - 1];
  if (previous === undefined) return "value";
  switch (previous.kind) {
    case "Arrow":
      return "type";
    case "Dyn":
      return "trait";
    case "As":
      return "cast";
    case "Impl":
      return "typeOrTrait";
    case "For": {
      // `impl Shape for |` names the type implemented for; `for x in ...` names
      // a binding. The trait before `for` is the keyword's own (`impl for` is
      // not written), an imported one, or follows the `impl` itself.
      const trait = tokens[at - 2];
      const implHeader =
        trait?.kind === "Impl" ||
        (trait?.kind === "Ident" &&
          (tokens[at - 3]?.kind === "Impl" ||
            findTraitDecl(doc.module, trait.text) !== undefined));
      return implHeader ? "implTarget" : "value";
    }
    case "Colon":
      return colonContext(doc, at, brackets);
    case "Plus": {
      const inner = brackets[brackets.length - 1];
      return inner !== undefined &&
        tokens[inner]!.kind === "LBracket" &&
        isTypeParamList(tokens, inner)
        ? "trait"
        : "value";
    }
    case "LBracket":
      // `Pair[|]` opens type arguments; `arr[|]` indexes.
      return isTypeName(doc, tokens[at - 2]) ? "type" : "value";
    case "LParen":
    case "Comma":
      return brackets.length === 0 ? "value" : bracketContext(doc, brackets, brackets[brackets.length - 1]!);
    default:
      return "value";
  }
}

/**
 * The items whose name starts with the partial word typed: matched against
 * `filterText` when one is set (a `dyn Trait` item is picked by the trait's
 * name and spells both words), case insensitively — the way editors match a
 * prefix — and dropped entirely when they do not match. An empty prefix
 * keeps every item.
 */
function filterByPrefix(items: CompletionItem[], prefix: string): CompletionItem[] {
  if (prefix === "") return items;
  const typed = prefix.toLowerCase();
  return items.filter((item) => (item.filterText ?? item.label).toLowerCase().startsWith(typed));
}

/**
 * The type the expression before a `.` resolves to, as far as completions
 * need it: a user type by name, a builtin collection shape with its concrete
 * type arguments where the checker resolved them, or one of the primitive
 * receivers that carry builtin methods (string, f64, f32).
 */
type ReceiverInfo =
  | { kind: "struct"; name: string }
  | { kind: "enum"; name: string }
  | { kind: "tuple"; type: RhoType }
  /** Mid-edit fallback: a tuple literal whose element count is visible but whose types are not (the program does not typecheck yet). */
  | { kind: "tupleShape"; count: number }
  | { kind: "string" }
  | { kind: "f64" }
  | { kind: "f32" }
  | { kind: "i64" }
  | { kind: "i32" }
  | { kind: "bytes" }
  | { kind: "array"; typeArgs?: RhoType[] }
  /** A fixed array `[T; N]`: the one-method surface (`toArray`). */
  | { kind: "fixarray"; elem: RhoType }
  /**
   * A slice view `Slice[T]`: the three-method view surface. `elem` is the
   * checker's element type; the mid-edit text path knows only the `Slice[`
   * spelling, so the generic parameter stands until the checker answers.
   */
  | { kind: "slice"; elem?: RhoType }
  | { kind: "set"; typeArgs?: RhoType[] }
  | { kind: "map"; typeArgs?: RhoType[] }
  | { kind: "option"; typeArgs?: RhoType[] }
  | { kind: "result"; typeArgs?: RhoType[] };

function receiverOfRhoType(type: RhoType): ReceiverInfo | undefined {
  switch (type.kind) {
    case "prim":
      if (type.name === "string") return { kind: "string" };
      if (type.name === "f64") return { kind: "f64" };
      if (type.name === "f32") return { kind: "f32" };
      if (type.name === "i64") return { kind: "i64" };
      if (type.name === "i32") return { kind: "i32" };
      return undefined;
    case "struct":
      if (type.def.isTuple) return { kind: "tuple", type };
      if (type.def.slice !== undefined) return { kind: "slice", elem: type.def.slice.elem };
      if (type.def.fixArray !== undefined) return { kind: "fixarray", elem: type.def.fixArray.elem };
      return { kind: "struct", name: type.def.name };
    case "enum":
      if (type.def.genericBase === "Option") return { kind: "option", typeArgs: type.def.typeArgs ?? [] };
      if (type.def.genericBase === "Result") return { kind: "result", typeArgs: type.def.typeArgs ?? [] };
      return { kind: "enum", name: type.def.name };
    case "array":
      return { kind: "array", typeArgs: [type.elem] };
    case "bytes":
      return { kind: "bytes" };
    case "map":
      return { kind: "map", typeArgs: [type.key, type.val] };
    case "set":
      return { kind: "set", typeArgs: [type.elem] };
    default:
      return undefined;
  }
}

/**
 * The receiver's source text when the checker-typed field access's object is
 * a plain identifier (`s.` — the receiver IS `s`), undefined for any bigger
 * expression (`s.trim().`, `make().`) whose spelling a call's first argument
 * cannot reuse blind.
 */
function contextReceiverIdentText(doc: AnalysisDoc, offset: number): string | undefined {
  const ctx = findAstContext(doc.module, offset);
  return ctx?.kind === "fieldAccess" && ctx.object.kind === "IdentExpr"
    ? ctx.object.name
    : undefined;
}

/**
 * The receiver's type straight off the checker: when the cursor sits in the
 * member name of a field access, the accessed object's resolved type is the
 * receiver — whatever expression it is (`self.x`, `make().`, `a.b.`), not
 * just a local's name.
 */
function receiverFromContext(doc: AnalysisDoc, offset: number): ReceiverInfo | undefined {
  if (doc.analysis === undefined) return undefined;
  const ctx = findAstContext(doc.module, offset);
  if (ctx === undefined || ctx.kind !== "fieldAccess") return undefined;
  const type = doc.analysis.typeOf.get(ctx.object);
  return type !== undefined ? receiverOfRhoType(type) : undefined;
}

/**
 * The receiver's type from the identifier before the dot, read out of the
 * visible local's resolved type. This path works while the program is
 * mid-edit (`let a = p.` does not parse, so there is no field access whose
 * object the checker has typed) — it only needs the tokens and the scope.
 */
function receiverFromLocal(doc: AnalysisDoc, dotOffset: number): ReceiverInfo | undefined {
  const receiverToken = findIdentBeforeOffset(doc.tokens, dotOffset);
  if (receiverToken === undefined) return undefined;
  const enclosingFn = findEnclosingFn(doc.module, dotOffset);
  if (enclosingFn === undefined) return undefined;
  const local = visibleLocalAt(enclosingFn, dotOffset, receiverToken.text, doc.analysis);
  if (local === undefined) return undefined;
  if (local.resolvedType !== undefined) return receiverOfRhoType(local.resolvedType);
  // The checker has not run (a broken program mid-edit): read the shape off
  // the printed type of the binding's declaration.
  const text = local.typeText;
  if (text.startsWith("Array[")) return { kind: "array" };
  if (text.startsWith("Slice[")) return { kind: "slice" };
  if (text.startsWith("Map[")) return { kind: "map" };
  if (text.startsWith("Set[")) return { kind: "set" };
  if (text.startsWith("Option[")) return { kind: "option" };
  if (text.startsWith("Result[")) return { kind: "result" };
  if (text === "Bytes") return { kind: "bytes" };
  if (text === "string") return { kind: "string" };
  if (text === "f64") return { kind: "f64" };
  if (text === "f32") return { kind: "f32" };
  if (text === "i64") return { kind: "i64" };
  if (text === "i32") return { kind: "i32" };
  if (findStructDecl(doc.module, text) !== undefined) return { kind: "struct", name: text };
  if (findEnumDecl(doc.module, text) !== undefined) return { kind: "enum", name: text };
  // A tuple binding mid-edit: the shape comes straight off the initializer's
  // tuple literal, whose element count is all the field labels need.
  const count = tupleInitShape(enclosingFn, receiverToken.text, dotOffset);
  if (count !== undefined) return { kind: "tupleShape", count };
  return undefined;
}

/**
 * The element count of the tuple literal a `let` binding was initialized
 * from, found in the enclosing function before `before`. This is the
 * mid-edit path: the program does not typecheck, so there is no resolved
 * type to read — only the literal's shape.
 */
function tupleInitShape(fn: FnDecl, name: string, before: number): number | undefined {
  const visitBlock = (block: BlockExpr): number | undefined => {
    for (const stmt of block.stmts) {
      if (stmt.span.start > before) return undefined;
      if (stmt.kind === "LetStmt") {
        if (
          stmt.name === name &&
          stmt.destructure === undefined &&
          stmt.init.kind === "TupleExpr" &&
          stmt.init.span.end <= before
        ) {
          return stmt.init.elems.length;
        }
      } else if (stmt.kind === "WhileStmt") {
        const inBody = visitBlock(stmt.body);
        if (inBody !== undefined) return inBody;
      } else if (stmt.kind === "ForStmt") {
        const inBody = visitBlock(stmt.body);
        if (inBody !== undefined) return inBody;
      }
    }
    return undefined;
  };
  return visitBlock(fn.body);
}

/** Replace the receiver type's parameter names with their concrete types. */
function substituteTypeNames(
  signature: string,
  names: readonly string[],
  args: RhoType[] | undefined,
): string {
  if (args === undefined) return signature;
  let result = signature;
  for (let i = 0; i < names.length && i < args.length; i++) {
    result = result.replace(new RegExp(`\\b${names[i]}\\b`, "g"), formatRhoType(args[i]!));
  }
  return result;
}

/**
 * The hover of a builtin primitive method (`x.sqrt()`, `x.checked_add(y)`):
 * the signature spelled with the receiver's own type, the same text the
 * after-dot completions show. Null when the receiver is not an f64/f32/i64/
 * i32 or the name is not one of the checker's builtin methods for it.
 */
function hoverForFloatMethod(
  objType: RhoType | undefined,
  methodName: string,
  range: LspRange,
): Hover | null {
  if (objType?.kind !== "prim") return null;
  const methods =
    objType.name === "f64"
      ? F64_METHODS
      : objType.name === "f32"
        ? F32_METHODS
        : objType.name === "i64"
          ? I64_METHODS
          : objType.name === "i32"
            ? I32_METHODS
            : undefined;
  if (methods === undefined) return null;
  const spec = methods.find((candidate) => candidate.name === methodName);
  if (spec === undefined) return null;
  return { contents: rhoMarkdown(spec.signature, resolveMethodDocumentation(spec)), range };
}

/** The builtin methods of a string/Array/Bytes/Map/Set/f32/f64 receiver. */
function builtinMethodCompletions(receiver: ReceiverInfo): CompletionItem[] {
  let methods: readonly BuiltinMethodSpec[];
  let typeParamNames: readonly string[] = [];
  let typeArgs: RhoType[] | undefined;
  switch (receiver.kind) {
    case "string":
      methods = STRING_METHODS;
      break;
    case "array":
      methods = ARRAY_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.typeArgs;
      break;
    case "fixarray":
      methods = FIXARRAY_METHODS;
      typeParamNames = ["T"];
      typeArgs = [receiver.elem];
      break;
    case "slice":
      methods = SLICE_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.elem !== undefined ? [receiver.elem] : undefined;
      break;
    case "bytes":
      methods = BYTES_METHODS;
      break;
    case "map":
      methods = MAP_METHODS;
      typeParamNames = ["K", "V"];
      typeArgs = receiver.typeArgs;
      break;
    case "set":
      methods = SET_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.typeArgs;
      break;
    case "option":
      methods = OPTION_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.typeArgs;
      break;
    case "result":
      methods = RESULT_METHODS;
      typeParamNames = ["T", "E"];
      typeArgs = receiver.typeArgs;
      break;
    case "f64":
      methods = F64_METHODS;
      break;
    case "f32":
      methods = F32_METHODS;
      break;
    case "i64":
      methods = I64_METHODS;
      break;
    case "i32":
      methods = I32_METHODS;
      break;
    default:
      return [];
  }
  return methods.map((spec) => {
    const item: CompletionItem = {
      label: spec.name,
      kind: CompletionItemKind.Method,
      detail: substituteTypeNames(spec.signature, typeParamNames, typeArgs),
      ...methodCallFields(spec.signature),
      // The same resolution law hover and `rho doc --builtins` follow: a
      // linked entry (`charAt`, `getOr`) completes with the linked builtin's
      // contract, so the picker never ships a bare detail line.
      documentation: resolveMethodDocumentation(spec),
    };
    return item;
  });
}

/**
 * The insert fields a method's completion carries: the call shape as an LSP
 * snippet, one named tab stop per parameter (`get(${1:index})$0`) and the
 * final cursor after the closing paren — picking `push` writes the whole
 * call, not just the name. The names come from the shown signature (`fn
 * get(index: i32) -> T`), so a snippet the checker typed concrete arguments
 * into (`fn set(key: string, value: i32)`) still reads like its own
 * parameter list. Both callers spell the label `fn name(...)`; a signature
 * without the paren pair inserts nothing.
 */
function methodCallFields(signature: string): Pick<CompletionItem, "insertText" | "insertTextFormat"> {
  const open = signature.indexOf("(");
  if (open === -1) return { insertTextFormat: 2, insertText: "" };
  const stops = (paramsOfLabel(signature) ?? []).map((span, index) => {
    // `${1:name}` — one tab stop per parameter, spelled from pieces so the
    // template syntax never reads as the TypeScript interpolation around it.
    const placeholder = signature.slice(span[0], span[1]).split(":")[0]!.trim();
    return "${" + (index + 1) + ":" + placeholder + "}";
  });
  return {
    insertTextFormat: 2,
    insertText: `${signature.slice(3, open).trim()}(${stops.join(", ")})$0`,
  };
}

/**
 * The methods the document's impl blocks provide for `typeName` (a struct or
 * an enum): every method of an `impl TypeName` or `impl Trait for TypeName`
 * block, with `self` left out of the shown arguments. An inherent and a
 * trait method of the same name appear once, inherent first.
 *
 * `typeName` may be the checker's monomorphized spelling (`Pair[i32]`) while
 * the impl blocks are authored over the generic type (`impl Pair[T]`), so the
 * match is on the base name and the impl's parameter names are substituted
 * with the receiver's concrete arguments in the shown signatures.
 */
function implMethodCompletions(doc: AnalysisDoc, typeName: string): CompletionItem[] {
  const targetName = baseTypeName(typeName);
  const receiverArgs = typeArgsText(typeName);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  for (const item of doc.module.items) {
    if (item.kind !== "ImplDecl") continue;
    if (item.targetType.kind !== "NamedType" || baseTypeName(item.targetType.name) !== targetName) {
      continue;
    }
    // The impl's own parameter names (`impl Pair[T]` -> `["T"]`): authored on
    // the target type's argument list, one plain name per parameter.
    const paramNames = item.targetType.typeArgs
      .filter((arg) => arg.kind === "NamedType" && arg.typeArgs.length === 0)
      .map((arg) => (arg as { name: string }).name);
    for (const method of item.methods) {
      if (method.name === "<error>" || seen.has(method.name)) continue;
      seen.add(method.name);
      // `self` is the receiver: the shown signature starts at the first argument.
      const selfFirst = method.params[0]?.name === "self" ? 1 : 0;
      const params = method.params
        .slice(selfFirst)
        .map((p) => `${p.name}: ${formatTypeExpr(p.type)}`)
        .join(", ");
      const ret = method.returnType !== undefined ? formatTypeExpr(method.returnType) : "unit";
      const detail = substituteTypeTexts(`fn ${method.name}(${params}) -> ${ret}`, paramNames, receiverArgs);
      items.push({
        label: method.name,
        kind: CompletionItemKind.Method,
        detail,
        ...methodCallFields(detail),
      });
    }
  }
  return items;
}

/**
 * The `showDefaults` key for a receiver whose Show impl is the
 * compiler-provided default printer: the same `typeName` spelling the
 * checker keys its method table by. Undefined for the receivers Show
 * cannot render through a default (`weak`, slices, fixed arrays, the
 * scalars).
 */
function showDefaultKey(receiver: ReceiverInfo): string | undefined {
  switch (receiver.kind) {
    case "struct":
    case "enum":
      return receiver.name;
    case "bytes":
      return "Bytes";
    case "tuple":
      return formatRhoType(receiver.type);
    case "array":
      return receiver.typeArgs === undefined ? undefined : `Array[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "map":
      return receiver.typeArgs === undefined ? undefined : `Map[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "set":
      return receiver.typeArgs === undefined ? undefined : `Set[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "option":
      return receiver.typeArgs === undefined ? undefined : `Option[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "result":
      return receiver.typeArgs === undefined ? undefined : `Result[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    default:
      return undefined;
  }
}

/**
 * The `show` completion for a receiver whose Show impl is the
 * compiler-provided default printer (no source `impl Show` block): the
 * checker's `showDefaults` set — the types a printer was materialized for
 * — is the truth, keyed by the same `typeName` spelling the checker keys
 * its method table by. Undefined when the receiver's type carries no
 * default (or never printed anywhere, which is the same set).
 */
function showDefaultCompletion(doc: AnalysisDoc, receiver: ReceiverInfo): CompletionItem | undefined {
  const defaults = doc.analysis?.showDefaults;
  if (defaults === undefined) return undefined;
  const key = showDefaultKey(receiver);
  if (key === undefined || !defaults.has(key)) return undefined;
  const detail = "fn show() -> string";
  return {
    label: "show",
    kind: CompletionItemKind.Method,
    detail,
    ...methodCallFields(detail),
  };
}

/**
 * The `show` hover for a receiver whose Show impl is the compiler-provided
 * default printer: the same `showDefaults` truth the completion reads, so
 * a call site on a default-printed type (`p.show()`, `[1].show()`) hovers
 * the trait's law signature even though no source impl block names it. A
 * source impl always wins — `methodHoverOf` consults this only after its
 * impl walk missed. Null when the type carries no materialized default.
 */
function showDefaultHover(doc: AnalysisDoc, receiver: ReceiverInfo, range: LspRange): Hover | null {
  const defaults = doc.analysis?.showDefaults;
  if (defaults === undefined) return null;
  const key = showDefaultKey(receiver);
  if (key === undefined || !defaults.has(key)) return null;
  return {
    contents: rhoMarkdown(
      "fn show() -> string",
      "The compiler-provided Show printer for this type: `println` and `${...}` render through it. A user `impl Show for T { fn show(self) -> string }` replaces it.",
    ),
    range,
  };
}

/** The `show` completion, unless the source impls already offer one. */
function showCompletionUnlessListed(doc: AnalysisDoc, receiver: ReceiverInfo, items: CompletionItem[]): CompletionItem[] {
  if (items.some((item) => item.label === "show")) return items;
  const item = showDefaultCompletion(doc, receiver);
  return item === undefined ? items : [...items, item];
}

/** The type name without its generic arguments (`Pair[i32]` -> `Pair`). */
export function baseTypeName(name: string): string {
  const open = name.indexOf("[");
  return open === -1 ? name : name.slice(0, open);
}

/**
 * The concrete type arguments of a checker-resolved type name, as display
 * text (`Pair[i32]` -> `["i32"]`, `Map[i32, string]` -> `["i32", "string"]`).
 * Undefined when the name carries no argument list.
 */
function typeArgsText(name: string): string[] | undefined {
  const open = name.indexOf("[");
  if (open === -1 || !name.endsWith("]")) return undefined;
  const inner = name.slice(open + 1, name.length - 1);
  // Split on top-level commas: an argument may itself be generic
  // (`Pair[Array[i32]]` has one argument, not two).
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
    } else if (ch === "," && depth === 0) {
      args.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(inner.slice(start).trim());
  return args;
}

/**
 * Replace the impl's parameter names with the receiver's concrete argument
 * types (`fn swap() -> Pair[T]` over receiver `Pair[i32]` -> `-> Pair[i32]`).
 * Without a resolved argument list the authored parameter names stay, which
 * is honest about what the impl block declares.
 */
function substituteTypeTexts(
  signature: string,
  names: readonly string[],
  args: readonly string[] | undefined,
): string {
  if (args === undefined) return signature;
  let result = signature;
  for (let i = 0; i < names.length && i < args.length; i++) {
    result = result.replace(new RegExp(`\\b${names[i]}\\b`, "g"), args[i]!);
  }
  return result;
}

/** The fields of the struct `structName`, checker layout when available. */
function fieldCompletionsOf(doc: AnalysisDoc, structName: string): CompletionItem[] {
  // A monomorphized receiver names its type with concrete arguments
  // (`pqueue.Heap[i32]`); the declaration is authored over the base name.
  const base = baseTypeName(structName);
  const structDecl = findStructDecl(doc.module, structName) ?? findStructDecl(doc.module, base);
  const structDef = resolveStructDefByName(doc, structName) ?? resolveStructDefByName(doc, base);
  if (structDef !== undefined && structDef.fields.length > 0) {
    return structDef.fields.map((f) => ({
      label: f.name,
      kind: CompletionItemKind.Field,
      detail: formatRhoType(f.type),
    }));
  }
  if (structDecl !== undefined) {
    return structDecl.fields.map((f) => ({
      label: f.name,
      kind: CompletionItemKind.Field,
      detail: formatTypeExpr(f.type),
    }));
  }
  return [];
}

/**
 * The error-recovery guess for a dot position whose receiver the analysis
 * cannot type: the identifier before the dot matches exactly ONE declared
 * type's name, case-insensitively — offer that type's member surface (the
 * one "did you mean this type" guess worth making). One match only: a
 * second candidate makes the guess a coin toss, and zero matches mean the
 * receiver names nothing the document declares. Undefined when the shape is
 * not an identifier or the match is not unique — the caller keeps its
 * previous answer for those.
 */
function membersOfCaseInsensitiveTypeMatch(
  doc: AnalysisDoc,
  dotOffset: number,
): CompletionItem[] | undefined {
  const receiverToken = findIdentBeforeOffset(doc.tokens, dotOffset);
  if (receiverToken === undefined) return undefined;
  const typed = receiverToken.text.toLowerCase();
  let match: { kind: "struct" | "enum"; name: string } | undefined;
  for (const item of doc.module.items) {
    if (item.kind !== "StructDecl" && item.kind !== "EnumDecl") continue;
    if (item.name === "<error>" || item.name.toLowerCase() !== typed) continue;
    if (match !== undefined) return undefined;
    match = { kind: item.kind === "StructDecl" ? "struct" : "enum", name: item.name };
  }
  if (match === undefined) return undefined;
  return match.kind === "struct"
    ? [...fieldCompletionsOf(doc, match.name), ...implMethodCompletions(doc, match.name)]
    : implMethodCompletions(doc, match.name);
}

/**
 * The completions for a `.` at `dotOffset` with the caret at `cursorOffset`:
 * the receiver type's fields and methods, or undefined when the receiver's
 * type is unknown (the caller then offers the general completions). A struct
 * receiver lists its fields and then its impl blocks' methods; an enum
 * receiver lists its impl blocks' methods; builtin collections and the
 * f64/f32 primitives list their methods with concrete type arguments where
 * the checker resolved them — and a receiver that names a builtin collection
 * TYPE (`Map.`) offers the `Type.new()` constructor sugar, its arity forms
 * ranked as separate items.
 */
function dotCompletions(
  doc: AnalysisDoc,
  dotOffset: number,
  cursorOffset: number,
  dotRepair?: DotRepairHook,
): CompletionItem[] | undefined {
  const fromContext = receiverFromContext(doc, cursorOffset);
  const receiver = fromContext ?? receiverFromLocal(doc, dotOffset);
  // The receiver's source text, when the expression before the dot IS a
  // plain name: the callable module completions pre-fill it as the call's
  // first argument. From the checker-typed path the name is the field
  // access's own object (`s.` recovers mid-edit, `s.trim().` is a bigger
  // expression whose last ident is a method name, not the receiver); from
  // the token path the ident before the dot is the receiver itself.
  const receiverIdentText =
    fromContext !== undefined
      ? contextReceiverIdentText(doc, cursorOffset)
      : findIdentBeforeOffset(doc.tokens, dotOffset)?.text;
  if (receiver === undefined) {
    // The fixed resolution order: a name that resolves to no VALUE may still
    // be a TYPE — an in-document enum's exact name answers its VARIANTS (the
    // qualifier surface the caller tries next), not the member machinery.
    // Declining here hands the dot to that branch; a case-insensitive
    // near-miss keeps the "did you mean this type" guess below.
    const head = findIdentBeforeOffset(doc.tokens, dotOffset)?.text;
    if (head !== undefined && findEnumDecl(doc.module, head) !== undefined) {
      return undefined;
    }
    // A receiver that names a builtin collection TYPE offers the `Type.new()`
    // sugar arities — ahead of the recovery guess, so `Array.` keeps its
    // constructor forms when no local shadows the name.
    const sugar = constructorCompletionsOnTypeName(doc, dotOffset);
    if (sugar !== undefined) return sugar;
    // Error recovery — the receiver could not be typed. An identifier that
    // is one declared type's name, case-insensitively, completes that type's
    // members: the one "did you mean this type" guess worth making. Anything
    // else hands the question to the repair re-check (below) when the server
    // supplies one, and keeps the general answer when it declines.
    const recovered = membersOfCaseInsensitiveTypeMatch(doc, dotOffset);
    if (recovered !== undefined) return recovered;
    return repairedDotCompletions(doc, dotOffset, cursorOffset, dotRepair);
  }
  return dotCompletionsForReceiver(doc, receiver, dotOffset, receiverIdentText);
}

/**
 * The dot answer for a resolved receiver, shared by the direct paths and the
 * repair re-check: a struct's fields and impl methods, an enum's impl
 * methods, a tuple's positional elements, a builtin receiver's method table —
 * every list closed by the imported units' callable fns (the method-sugar
 * discovery surface) and the `show` fallback. Undefined keeps the caller's
 * fallback (the general list).
 */
function dotCompletionsForReceiver(
  doc: AnalysisDoc,
  receiver: ReceiverInfo,
  dotOffset: number,
  receiverIdentText: string | undefined,
): CompletionItem[] | undefined {
  if (receiver.kind === "struct") {
    const items = [
      ...fieldCompletionsOf(doc, receiver.name),
      ...implMethodCompletions(doc, receiver.name),
    ];
    return showCompletionUnlessListed(
      doc,
      receiver,
      withCallableModuleFns(doc, receiver, items, dotOffset, receiverIdentText),
    );
  }
  if (receiver.kind === "enum") {
    return showCompletionUnlessListed(
      doc,
      receiver,
      withCallableModuleFns(doc, receiver, implMethodCompletions(doc, receiver.name), dotOffset, receiverIdentText),
    );
  }
  if (receiver.kind === "tuple") {
    // Tuple element access: positional fields `0..n-1` with the checker's
    // element types. Tuples have no methods, so this is the whole list.
    const tupleType = receiver.type;
    if (tupleType.kind !== "struct") return undefined;
    return tupleType.def.fields.map((field) => ({
      label: field.name,
      kind: CompletionItemKind.Field,
      detail: `.${field.name}: ${formatRhoType(field.type)}`,
    }));
  }
  if (receiver.kind === "tupleShape") {
    // Mid-edit: the labels are known, the element types are not yet.
    const items: CompletionItem[] = [];
    for (let i = 0; i < receiver.count; i++) {
      items.push({
        label: String(i),
        kind: CompletionItemKind.Field,
        detail: `.${i}: <unknown>`,
      });
    }
    return items;
  }
  return showCompletionUnlessListed(
    doc,
    receiver,
    withCallableModuleFns(doc, receiver, builtinMethodCompletions(receiver), dotOffset, receiverIdentText),
  );
}

/**
 * The hook the server supplies for the dot-completion repair: a re-check of a
 * patched source text with the document's own import resolution. The pure
 * analysis stays Node-free — the closure carries the disk resolver, the
 * manifest scopes and the dependency units; the playground passes none and
 * keeps the plain answer for the shapes only the repair can reach.
 */
export interface DotRepairHook {
  /** Re-check patched source; undefined when the check cannot run at all. */
  check: (patchedText: string) => CheckResult | undefined;
}

/** The member name the repair inserts after the dot. Anything but a keyword. */
const DOT_REPAIR_MEMBER = "rhoDotMember";

/**
 * The last-resort dot answer: the parser DROPPED the statement the dot lives
 * in (a dot followed by `,` or `)` inside an argument list recovers nothing —
 * `text.contains(s.trim()., "x")` mid-edit has no field access to read), so
 * no direct path can type the receiver. The repair re-checks a patched copy:
 * a placeholder member right after the dot, the partial member text dropped —
 * the repaired statement parses, the checker types the receiver expression,
 * and the SAME receiver machinery answers. Every span at or before the dot is
 * untouched by the patch, and the receiver's type comes from the checker's
 * own tables — the repair adds no acceptance law of its own. Undefined (keep
 * the general list) when no hook was supplied, the dot-to-cursor gap is not a
 * plain partial member name, the patched text still does not parse, or the
 * receiver's type cannot be read.
 */
function repairedDotCompletions(
  doc: AnalysisDoc,
  dotOffset: number,
  cursorOffset: number,
  repair?: DotRepairHook,
): CompletionItem[] | undefined {
  if (repair === undefined) return undefined;
  // The gap between the dot and the cursor must be a short member-name
  // prefix: no newline, string quote or comment opener — a bigger gap is a
  // stale dot, not a member being typed.
  for (let i = dotOffset + 1; i < cursorOffset; i++) {
    const ch = doc.text.charCodeAt(i);
    if (ch === 10 || ch === 13 || ch === 34 || ch === 47 || ch === 42) return undefined;
  }
  const patched = `${doc.text.slice(0, dotOffset + 1)}${DOT_REPAIR_MEMBER}${doc.text.slice(cursorOffset)}`;
  const analysis = repair.check(patched);
  if (analysis === undefined) return undefined;
  // The placeholder's own offset starts one past the dot; the field-access
  // context there carries the receiver expression as its object.
  const ctx = findAstContext(analysis.module, dotOffset + 1);
  if (ctx === undefined || ctx.kind !== "fieldAccess") return undefined;
  const type = analysis.typeOf.get(ctx.object);
  if (type === undefined) return undefined;
  const receiver = receiverOfRhoType(type);
  if (receiver === undefined) return undefined;
  const receiverIdentText = ctx.object.kind === "IdentExpr" ? ctx.object.name : undefined;
  return dotCompletionsForReceiver(doc, receiver, dotOffset, receiverIdentText);
}

/**
 * The receiver's type as a type-expression spelling (`string`,
 * `Array[string]`, `vec.Point`), the text the first-parameter acceptance
 * check compares against. Undefined for the receivers no free function can
 * take as a first parameter (a tuple shape mid-edit, a fixed array whose
 * length a parameter cannot spell).
 */
function receiverTypeText(receiver: ReceiverInfo): string | undefined {
  const generic = (head: string, args: readonly RhoType[] | undefined): string =>
    args !== undefined && args.length > 0
      ? `${head}[${args.map(formatRhoType).join(", ")}]`
      : head;
  switch (receiver.kind) {
    case "string":
      return "string";
    case "f64":
      return "f64";
    case "f32":
      return "f32";
    case "i64":
      return "i64";
    case "i32":
      return "i32";
    case "bytes":
      return "Bytes";
    case "array":
      return generic("Array", receiver.typeArgs);
    case "slice":
      return receiver.elem !== undefined ? `Slice[${formatRhoType(receiver.elem)}]` : "Slice";
    case "map":
      return generic("Map", receiver.typeArgs);
    case "set":
      return generic("Set", receiver.typeArgs);
    case "option":
      return generic("Option", receiver.typeArgs);
    case "result":
      return generic("Result", receiver.typeArgs);
    case "struct":
    case "enum":
      return receiver.name;
    case "tuple":
      return formatRhoType(receiver.type);
    case "tupleShape":
    case "fixarray":
      return undefined;
  }
}

/**
 * Whether a first parameter spelled `paramText` accepts a receiver spelled
 * `receiverText` — the law a method-style call rests on: the receiver goes
 * into the first parameter, so its type must fit. A bare declared type
 * parameter accepts anything; every other parameter argument must either be
 * a declared type parameter (accepts whatever argument the receiver carries)
 * or spell the receiver's own argument exactly. `Slice[T]` accepts
 * `Slice[i32]` and a bare `Slice` mid-edit; `Array[string]` refuses an
 * `Array[i32]` receiver.
 */
function firstParamAccepts(
  paramText: string,
  typeParams: readonly string[],
  receiverText: string,
): boolean {
  if (typeParams.includes(paramText)) return true;
  if (baseTypeName(paramText) !== baseTypeName(receiverText)) return false;
  const paramArgs = typeArgsText(paramText);
  if (paramArgs === undefined) return typeArgsText(receiverText) === undefined;
  const receiverArgs = typeArgsText(receiverText);
  if (receiverArgs === undefined) return paramArgs.every((arg) => typeParams.includes(arg));
  if (paramArgs.length !== receiverArgs.length) return false;
  return paramArgs.every((arg, i) => typeParams.includes(arg) || arg === receiverArgs[i]);
}

/**
 * The snippet that writes the callable form of a module fn after a dot: the
 * full qualified call with the receiver spelled as the first argument (its
 * source text when the receiver is a plain name, a placeholder otherwise)
 * and one tab stop per remaining parameter — picking `text.split` after
 * `parts.` writes `text.split(parts, sep)` with the separator selected.
 */
function callableModuleFnInsert(
  fn: FnDecl,
  receiverText: string | undefined,
): Pick<CompletionItem, "insertText" | "insertTextFormat"> {
  const parts: string[] = [];
  let stop = 1;
  if (receiverText !== undefined) {
    parts.push(receiverText);
  } else {
    parts.push(`\${${stop++}:${fn.params[0]!.name}}`);
  }
  for (const param of fn.params.slice(1)) {
    parts.push(`\${${stop++}:${param.name}}`);
  }
  return { insertTextFormat: 2, insertText: `${fn.name}(${parts.join(", ")})$0` };
}

/**
 * The imported modules' free functions whose first parameter accepts the
 * receiver, appended below the receiver's own methods: `parts.` after an
 * `import "std/text";` offers `text.split` beside `len`, spelling the
 * callable form the site compiles to. The discovery surface for the
 * method-style call law — the item shows the fn's own signature (the
 * receiver visible as the first parameter, the receiver's concrete type
 * arguments substituted in), inserts the whole call, and ranks after every
 * real method so the receiver's own surface stays first. Root-file functions
 * are the author's own and stay out; an unimported module is not nameable
 * and stays out; a name the receiver's methods already offer stays out.
 */
function withCallableModuleFns(
  doc: AnalysisDoc,
  receiver: ReceiverInfo,
  items: CompletionItem[],
  dotOffset: number,
  receiverIdentText: string | undefined,
): CompletionItem[] {
  const project = doc.project;
  if (project === undefined) return items;
  const root = project.modules[0];
  if (root === undefined) return items;
  const receiverText = receiverTypeText(receiver);
  if (receiverText === undefined) return items;
  const out = [...items];
  const listed = new Set(items.map((item) => item.label));
  const seenBare = new Set<string>();
  for (const module of project.modules) {
    // The root file's own fns (composite base 0) are not module surface, and
    // only an import makes a module's fns nameable here.
    if (module.base === 0) continue;
    if (!root.imports.some((imp) => imp.module === module.name)) continue;
    for (const item of module.ast.items) {
      if (item.kind !== "FnDecl" || !item.isPub || item.name === "<error>") continue;
      const bare = item.name.slice(module.name.length + 1);
      if (listed.has(bare) || listed.has(item.name) || seenBare.has(bare)) continue;
      const first = item.params[0];
      if (first === undefined || first.name === "self") continue;
      const typeParams = item.typeParams ?? [];
      if (!firstParamAccepts(formatTypeExpr(first.type), typeParams, receiverText)) continue;
      seenBare.add(bare);
      const params = item.params
        .map((p) => `${p.name}: ${formatTypeExpr(p.type)}`)
        .join(", ");
      const ret = item.returnType !== undefined ? formatTypeExpr(item.returnType) : "unit";
      const detail = substituteTypeTexts(
        `fn ${item.name}(${params}) -> ${ret}`,
        typeParams,
        typeArgsText(receiverText),
      );
      out.push({
        label: item.name,
        filterText: bare,
        kind: CompletionItemKind.Function,
        detail,
        // Sorts after every plain-labeled method item: the receiver's own
        // surface first, the call-style suggestions beneath it.
        sortText: `~${bare.toLowerCase()}`,
        ...callableModuleFnInsert(item, receiverIdentText),
      });
    }
  }
  return out;
}

/**
 * The constructor-sugar completions for a receiver that names a builtin
 * collection type (`Map.` with the caret after the dot): the `Type.new()`
 * forms, one item per arity. Undefined when the identifier before the dot is
 * not a sugar-bearing type name — or when a local binding of the same name is
 * visible there, because a local keeps its meaning (the checker's own shadow
 * law: `let Map = ...; Map.` is that value's field access, not the sugar).
 * Works on the tokens alone, so it answers mid-edit while the program does
 * not parse — the same contract the local-receiver path has.
 */
function constructorCompletionsOnTypeName(
  doc: AnalysisDoc,
  dotOffset: number,
): CompletionItem[] | undefined {
  const receiverToken = findIdentBeforeOffset(doc.tokens, dotOffset);
  if (receiverToken === undefined || !hasConstructorSugar(receiverToken.text)) {
    return undefined;
  }
  const enclosingFn = findEnclosingFn(doc.module, dotOffset);
  if (
    enclosingFn !== undefined &&
    visibleLocalAt(enclosingFn, dotOffset, receiverToken.text, doc.analysis) !== undefined
  ) {
    return undefined;
  }
  return constructorCompletionItems(builtinConstructorsOf(receiverToken.text));
}

/**
 * The hover of the constructor sugar itself — the `new` of `Map.new()`: the
 * full spelling with its signature and the bare builtin's documentation. Null
 * when the word is not `new` after a sugar-bearing type name, or when a local
 * binding shadows the type name (then `Map.new` is that value's own field
 * access and says nothing here).
 */
function hoverForConstructorSugar(
  doc: AnalysisDoc,
  objectName: string,
  word: string,
  offset: number,
  range: LspRange,
): Hover | null {
  if (!hasConstructorSugar(objectName)) return null;
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (
    enclosingFn !== undefined &&
    visibleLocalAt(enclosingFn, offset, objectName, doc.analysis) !== undefined
  ) {
    return null;
  }
  const specs = builtinConstructorsOf(objectName);
  // A member past the sugar head (`fromBits`, `fromBytes`, …): the static's
  // own hover, rendered from the registry entry the spec resolves to — the
  // same signature-plus-documentation shape every builtin function's hover
  // shows.
  if (word !== "new") {
    const spec = specs.find((candidate) => candidate.label.split("(")[0] === word);
    if (spec === undefined) return null;
    return { contents: rhoMarkdown(spec.builtinDetail, spec.documentation), range };
  }
  const newSpecs = specs.filter((spec) => spec.label.startsWith("new"));
  if (newSpecs.length === 0) return null;
  const lines = newSpecs.map((spec) => spec.detail);
  const note = `Resolves to \`${newSpecs[0]!.builtinDetail}\` — the same lowering the bare spelling performs.`;
  return { contents: rhoMarkdown(lines.join("\n"), note), range };
}

function qualifiedDotCompletions(
  doc: AnalysisDoc,
  colonOffset: number,
  moduleSurface?: (moduleName: string) => CompletionItem[] | undefined,
): CompletionItem[] | undefined {
  const qualifierToken = findIdentBeforeOffset(doc.tokens, colonOffset);
  if (qualifierToken === undefined) {
    return undefined;
  }
  const qualifier = qualifierToken.text;

  // A qualified variant position (`vec.Color.`): the qualifier is the enum,
  // the text before it names its module. Answered through the module's own
  // (mangled) AST, like the qualified hover.
  if (qualifierToken.span.start >= 1) {
    const before = doc.text.slice(qualifierToken.span.start - 1, qualifierToken.span.start);
    if (before === ".") {
      const moduleToken = findIdentBeforeOffset(doc.tokens, qualifierToken.span.start - 1);
      if (moduleToken !== undefined) {
        const qualifiedEnum = qualifiedEnumVariants(doc, moduleToken.text, qualifier);
        if (qualifiedEnum !== undefined) return qualifiedEnum;
      }
    }
  }

  // The qualifier names an enum of this document: its variants.
  const enumDecl = findEnumDecl(doc.module, qualifier);
  if (enumDecl !== undefined) {
    const enumDef = resolveEnumDefByName(doc, enumDecl.name);
    return enumDecl.variants.map((variant) => ({
      label: variant.name,
      kind: CompletionItemKind.EnumMember,
      detail: formatVariantSignature(enumDecl.name, variant, enumDef),
    }));
  }

  // The builtin Option/Result qualifiers: their constructors are the
  // checker's, not any source enum's, and `Option.Some` is a spelling an
  // arm or a value writes — the generic letters stand where the
  // instantiation's types go.
  if (qualifier === "Option" || qualifier === "Result") {
    const variants =
      qualifier === "Option"
        ? ([["Some", ["T"]], ["None", []]] as const)
        : ([["Ok", ["T"]], ["Err", ["E"]]] as const);
    return variants.map(([name, payloads]) => ({
      label: name,
      kind: CompletionItemKind.EnumMember,
      detail:
        payloads.length > 0
          ? `${qualifier}.${name}(${payloads.join(", ")})`
          : `${qualifier}.${name}`,
    }));
  }

  // The qualifier names an imported module (or an imported std unit, which
  // the project check loads as one): its pub surface.
  const projectItems = projectModuleCompletions(doc, qualifier);
  if (projectItems !== undefined) return projectItems;

  // The hook — the server's std-unit surfaces — answers last, for the module
  // names the document's own tables do not carry (an unimported unit).
  if (moduleSurface !== undefined) {
    const hooked = moduleSurface(qualifier);
    if (hooked !== undefined && hooked.length > 0) return hooked;
  }
  return undefined;
}

/**
 * The variants of an imported module's enum (`vec.Color.`), each with its
 * payload signature. Undefined when `moduleName.enumName` is not an enum an
 * imported module declares — the caller tries the plain-enum and module
 * shapes next.
 */
function qualifiedEnumVariants(
  doc: AnalysisDoc,
  moduleName: string,
  enumName: string,
): CompletionItem[] | undefined {
  const project = doc.project;
  if (project === undefined) return undefined;
  const module = importedModule(doc, moduleName);
  if (module === undefined) return undefined;
  // The merged AST keys the enum under the module's internal name; the
  // signatures spell the name the document writes (alias included).
  const qualified = `${module.name}.${enumName}`;
  const display = `${moduleName}.${enumName}`;
  const enumDecl = module.ast.items.find(
    (item) => item.kind === "EnumDecl" && item.name === qualified,
  );
  if (enumDecl === undefined || enumDecl.kind !== "EnumDecl") return undefined;
  const enumDef = resolveEnumDefByName(doc, qualified);
  return enumDecl.variants.map((variant) => ({
    label: variant.name,
    kind: CompletionItemKind.EnumMember,
    detail: formatVariantSignature(display, variant, enumDef),
  }));
}

/**
 * The pub surface of an imported module (`vec.` with the caret after the
 * colons): its pub functions with their signatures — the overload sets the
 * merged tables carry one line each — structs with their fields, enums and
 * traits, all read from the module's own (mangled) AST with the details the
 * merged project tables give. Only an import makes a module nameable, so an
 * unimported project module answers undefined. Undefined too when the
 * qualifier names no imported module at all, so the caller can hand the
 * question to the std-unit hook.
 */
export function projectModuleCompletions(
  doc: AnalysisDoc,
  moduleName: string,
): CompletionItem[] | undefined {
  const project = doc.project;
  if (project === undefined) return undefined;
  const module = importedModule(doc, moduleName);
  if (module === undefined) return undefined;
  const prefix = `${module.name}.`;
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  for (const item of module.ast.items) {
    if (
      item.kind !== "FnDecl" &&
      item.kind !== "StructDecl" &&
      item.kind !== "EnumDecl" &&
      item.kind !== "ConstDecl" &&
      item.kind !== "TraitDecl"
    ) {
      continue;
    }
    if (!item.isPub || item.name === "<error>" || !item.name.startsWith(prefix)) continue;
    const label = item.name.slice(prefix.length);
    if (seen.has(label)) continue;
    seen.add(label);
    let completion: CompletionItem;
    if (item.kind === "FnDecl") {
      const set = project.overloads.get(item.name);
      const sig = project.functions.get(item.name);
      const lines =
        set !== undefined && set.length > 0
          ? set.map(
              (member) =>
                `fn ${item.name}(${member.params.map((p) => `${p.name}: ${formatRhoType(p.type)}`).join(", ")}) -> ${formatRhoType(member.returnType)}`,
            )
          : [
              sig !== undefined
                ? `fn ${item.name}(${sig.params.map((p) => `${p.name}: ${formatRhoType(p.type)}`).join(", ")}) -> ${formatRhoType(sig.returnType)}`
                : formatFnSignature(item),
            ];
      completion = { label, kind: CompletionItemKind.Function, detail: lines.join("\n") };
    } else if (item.kind === "StructDecl") {
      const type = project.ctx.lookup(item.name);
      const fields =
        type?.kind === "struct"
          ? type.def.fields.map((f) => `${f.name}: ${formatRhoType(f.type)}`).join(", ")
          : undefined;
      completion = {
        label,
        kind: CompletionItemKind.Struct,
        detail:
          fields !== undefined
            ? `struct ${item.name} { ${fields} }`
            : formatStructDecl(item),
      };
    } else if (item.kind === "EnumDecl") {
      completion = {
        label,
        kind: CompletionItemKind.Enum,
        detail: formatEnumDecl(item),
      };
    } else if (item.kind === "ConstDecl") {
      // The declaration lives in the MODULE's file: its spans are composite
      // coordinates, so the initializer slices from the module's own source
      // minus its base (the same mapping the qualified hover applies).
      completion = {
        label,
        kind: CompletionItemKind.Constant,
        detail: constDeclSignature(item, module.source, module.base),
      };
    } else {
      completion = {
        label,
        kind: CompletionItemKind.Interface,
        detail: formatTraitDecl(item),
      };
    }
    items.push(completion);
  }
  return items.length > 0 ? items : undefined;
}

// ---------------------------------------------------------------------------
// Signature Help
// ---------------------------------------------------------------------------

/** One parameter of a signature, labeled by `[start, end)` offsets into the signature's label string. */
export interface SignatureParameter {
  label: [number, number];
}

/** One callable's signature as `textDocument/signatureHelp` shows it. */
export interface SignatureInformation {
  label: string;
  parameters?: SignatureParameter[];
  documentation?: MarkupContent;
}

/** LSP `SignatureHelp`: every overload of the call under the caret. */
export interface SignatureHelp {
  signatures: SignatureInformation[];
  activeSignature: number;
  activeParameter?: number;
}

/**
 * A signature label built piecewise, so each parameter's `[start, end)` span
 * inside the label string is exact for the client's parameter highlighting.
 */
interface LabeledSignature {
  label: string;
  params: Array<[number, number]>;
}

function labelFromCheckerSig(
  plainName: string,
  sig: Compiler.FnSignature,
  isPub: boolean,
): LabeledSignature {
  let label = `${isPub ? "pub " : ""}fn ${plainName}(`;
  const params: Array<[number, number]> = [];
  for (let i = 0; i < sig.params.length; i++) {
    if (i > 0) label += ", ";
    const start = label.length;
    // A trailing default rides its spelled value (`width: i32 = 0`) — the
    // checker wrote the text, the same the formatter would print — so the
    // help names the defaulted parameter AND shows what omission fills.
    const type = `${sig.params[i]!.name}: ${formatRhoType(sig.params[i]!.type)}`;
    label +=
      sig.params[i]!.defaultText !== undefined ? `${type} = ${sig.params[i]!.defaultText}` : type;
    params.push([start, label.length]);
  }
  label += `) -> ${formatRhoType(sig.returnType)}`;
  return { label, params };
}

/** The AST half of `labelFromCheckerSig`, for programs the checker could not run on. */
function labelFromAstParams(
  spelling: string,
  params: ReadonlyArray<{ name: string; type: TypeExpr; defaultValue?: Expr }>,
  returnType: TypeExpr | undefined,
): LabeledSignature {
  let label = spelling;
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < params.length; i++) {
    if (i > 0) label += ", ";
    const start = label.length;
    const type = `${params[i]!.name}: ${formatTypeExpr(params[i]!.type)}`;
    label +=
      params[i]!.defaultValue !== undefined
        ? `${type} = ${formatConstDefaultText(params[i]!.defaultValue!)}`
        : type;
    spans.push([start, label.length]);
  }
  label += `) -> ${returnType !== undefined ? formatTypeExpr(returnType) : "unit"}`;
  return { label, params: spans };
}

/**
 * Parameter spans read back out of a finished signature string (a builtin's
 * `detail`): the first `(`..the matching `)` split on top-level commas.
 * Undefined when the label does not spell a call shape.
 */
export function paramsOfLabel(label: string): Array<[number, number]> | undefined {
  const open = label.indexOf("(");
  if (open === -1) return undefined;
  let depth = 0;
  const spans: Array<[number, number]> = [];
  let start = open + 1;
  for (let i = open; i < label.length; i++) {
    const ch = label[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) {
        const text = label.slice(start, i).trim();
        if (text !== "") spans.push([start, start + text.length]);
        return spans;
      }
    } else if (ch === "," && depth === 1) {
      const text = label.slice(start, i).trim();
      if (text !== "") spans.push([start, start + text.length]);
      start = i + 1;
    }
  }
  return undefined;
}

/** Build a `SignatureInformation` from a label and optional spans/doc. */
export function signatureOf(
  label: string,
  spans?: Array<[number, number]>,
  documentation?: string,
): SignatureInformation {
  const info: SignatureInformation = { label };
  if (spans !== undefined && spans.length > 0) {
    info.parameters = spans.map((label_) => ({ label: label_ }));
  }
  if (documentation !== undefined) info.documentation = { kind: "markdown", value: documentation };
  return info;
}

/** The signature list of a plain (unqualified) callee name. */
function signaturesOfName(doc: AnalysisDoc, name: string): SignatureInformation[] {
  const overloadSet = doc.analysis?.overloads.get(name);
  if (overloadSet !== undefined && overloadSet.length > 0) {
    const decl = findFnDecl(doc.module, name);
    const isPub = decl?.isPub ?? false;
    const setDoc = decl !== undefined ? docMarkdown(docCommentAbove(doc, decl.nameSpan)) : undefined;
    return overloadSet.map((sig) => {
      const built = labelFromCheckerSig(name, { ...sig, name }, isPub);
      return signatureOf(built.label, built.params, setDoc);
    });
  }
  const resolved = doc.analysis?.functions.get(name);
  const decl = findFnDecl(doc.module, name);
  if (decl !== undefined) {
    const built =
      resolved !== undefined
        ? labelFromCheckerSig(name, { ...resolved, name }, decl.isPub)
        : labelFromAstParams(`${decl.isPub ? "pub " : ""}fn ${name}(`, decl.params, decl.returnType);
    return [signatureOf(built.label, built.params, docMarkdown(docCommentAbove(doc, decl.nameSpan)))];
  }
  const extern = findExternDecl(doc.module, name);
  if (extern !== undefined) {
    const sig = resolved !== undefined ? { ...resolved, name } : undefined;
    const built = sig !== undefined
      ? labelFromCheckerSig(name, sig, false)
      : labelFromAstParams(`extern "${extern.module}" fn ${name}(`, extern.params, extern.returnType);
    return [signatureOf(built.label, built.params)];
  }
  const builtin = builtinFunctionOf(name);
  if (builtin !== undefined) {
    return [signatureOf(builtin.detail, paramsOfLabel(builtin.detail), builtin.documentation)];
  }
  return [];
}

/** The signature list of a qualified callee (`vec.make`, `vec.Color.Red`). */
function signaturesOfQualified(doc: AnalysisDoc, callee: string): SignatureInformation[] {
  const parts = callee.split(".");
  if (parts.length === 2) {
    // An in-file enum's variant call (`Color.Rgb(1, 2)`): the payloads are
    // the parameters.
    const enumDecl = findEnumDecl(doc.module, parts[0]!);
    const variant = enumDecl?.variants.find((v) => v.name === parts[1]);
    if (enumDecl !== undefined && variant !== undefined) {
      const def = resolveEnumDefByName(doc, enumDecl.name);
      const layout = def?.variants.find((v) => v.name === variant.name);
      let label = `${enumDecl.name}.${variant.name}(`;
      const spans: Array<[number, number]> = [];
      const appendPayload = (text: string): void => {
        if (spans.length > 0) label += ", ";
        const start = label.length;
        label += text;
        spans.push([start, label.length]);
      };
      if (layout !== undefined) {
        const payloads = layout.payloads ?? (layout.payload !== undefined ? [layout.payload] : []);
        for (const payload of payloads) appendPayload(formatRhoType(payload));
      } else if (variant.payload !== undefined && variant.payload.length > 0) {
        for (const payload of variant.payload) appendPayload(formatTypeExpr(payload));
      }
      return [signatureOf(`${label})`, spans)];
    }
  }
  // A project module's item: the merged tables key it `mod.name`.
  const overloads = doc.project?.overloads.get(callee);
  if (overloads !== undefined && overloads.length > 0) {
    const module = doc.project?.modules.find((m) => callee.startsWith(`${m.name}.`));
    const plainName = parts[parts.length - 1]!;
    const isPub = module?.ast.items.some(
      (item) => item.kind === "FnDecl" && item.name === callee && item.isPub,
    );
    return overloads.map((sig) => {
      const built = labelFromCheckerSig(plainName, { ...sig, name: plainName }, isPub ?? false);
      return signatureOf(built.label, built.params);
    });
  }
  const single = doc.project?.functions.get(callee);
  if (single !== undefined) {
    const module = doc.project?.modules.find((m) => callee.startsWith(`${m.name}.`));
    const plainName = parts[parts.length - 1]!;
    const isPub = module?.ast.items.some(
      (item) => item.kind === "FnDecl" && item.name === callee && item.isPub,
    );
    const built = labelFromCheckerSig(plainName, { ...single, name: plainName }, isPub ?? false);
    return [signatureOf(built.label, built.params)];
  }
  return [];
}

/**
 * The builtin method table of a receiver type name, if any. Both spellings
 * each receiver carries are accepted: the display name (`Array`, `Slice` —
 * what completion's receiver text spells) and the checker's receiver kind
 * (`array`, `slice`, `fixarray` — what the hover path's `receiverOfRhoType`
 * yields), so a hover or a signature help cannot miss a table by passing the
 * kind where the display name was expected.
 */
export function builtinMethodsOfTypeName(name: string): readonly BuiltinMethodSpec[] | undefined {
  switch (name) {
    case "string":
      return STRING_METHODS;
    case "Array":
    case "array":
      return ARRAY_METHODS;
    case "Slice":
    case "slice":
      return SLICE_METHODS;
    case "fixarray":
      return FIXARRAY_METHODS;
    case "Bytes":
    case "bytes":
      return BYTES_METHODS;
    case "Map":
    case "map":
      return MAP_METHODS;
    case "Set":
    case "set":
      return SET_METHODS;
    case "Option":
    case "option":
      return OPTION_METHODS;
    case "Result":
    case "result":
      return RESULT_METHODS;
    case "Weak":
    case "weak":
      return WEAK_METHODS;
    case "f64":
      return F64_METHODS;
    case "f32":
      return F32_METHODS;
    case "i64":
      return I64_METHODS;
    case "i32":
      return I32_METHODS;
    default:
      return undefined;
  }
}

/**
 * The innermost unmatched call paren at or before the caret, with the
 * 0-based index of the argument the caret sits in. A forward scan keeps the
 * law exact: strings (escapes included), line comments and block comments
 * never count, brackets nest, and only commas at the paren's own depth
 * count as argument separators.
 */
export function enclosingCallArg(text: string, offset: number): { paren: number; argIndex: number } | undefined {
  const stack: number[] = [];
  const brackets: string[] = [];
  let i = 0;
  const end = Math.min(offset, text.length);
  while (i < end) {
    const ch = text[i]!;
    const next = i + 1 < text.length ? text[i + 1]! : "";
    if (ch === "/" && next === "/") {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? end : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? end : close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i++;
      while (i < end) {
        const c = text[i]!;
        if (c === "\\") {
          i += 2;
          continue;
        }
        i++;
        if (c === ch) break;
      }
      continue;
    }
    if (ch === "(") stack.push(i);
    else if (ch === ")") stack.pop();
    else if (ch === "{" || ch === "[") brackets.push(ch);
    else if (ch === "}" || ch === "]") brackets.pop();
    i++;
  }
  const paren = stack[stack.length - 1];
  if (paren === undefined) return undefined;
  let argIndex = 0;
  let depth = 0;
  for (let j = paren + 1; j < end; j++) {
    const c = text[j];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) argIndex++;
  }
  return { paren, argIndex };
}

/** The callee spelled before a call paren: identifiers, `.` and `.` segments, no whitespace gaps. */
export function calleeBeforeParen(text: string, paren: number): string {
  let end = paren;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  let start = end;
  while (start > 0) {
    const c = text[start - 1]!;
    if (isIdentCharCode(c.charCodeAt(0)) || c === "." || c === ":") start--;
    else break;
  }
  const callee = text.slice(start, end);
  // A lone `.` or `.` prefix (mid-typing) names nothing yet.
  return /^[A-Za-z_][A-Za-z0-9_]*(?:\.\w+)*$/.test(callee) ? callee : "";
}

/**
 * The signature help of the call whose argument list the caret sits in: the
 * callee resolved plain or module-qualified — overloads all listed — with
 * `activeParameter` from the commas before the caret and `activeSignature`
 * set to the overload the argument count fits, when one does. Null
 * everywhere else (no open paren, an unresolvable callee). Method calls
 * (`text.split(`) resolve through `signatureHelpAtWithMethods` in the
 * server's `./signature.js`, layered on top of this base.
 */
/**
 * The signature list of the constructor sugar (`Array.new(`, `Bytes.new(`):
 * one entry per arity form of the builtin type — the capacity form's
 * parameter is named `capacity`, the two-argument forms' `count`. Undefined
 * when the callee is not `Type.new` over a sugar-bearing type name, or when
 * a local binding shadows the type name (then `x.new` is that value's own
 * field access and the method layer answers).
 */
function signaturesOfConstructorSugar(
  doc: AnalysisDoc,
  callee: string,
  offset: number,
): SignatureInformation[] | undefined {
  if (!callee.includes(".")) return undefined;
  const dot = callee.lastIndexOf(".");
  const objectName = callee.slice(0, dot);
  if (callee.slice(dot + 1) !== "new") return undefined;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(objectName)) return undefined;
  if (!hasConstructorSugar(objectName)) return undefined;
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (
    enclosingFn !== undefined &&
    visibleLocalAt(enclosingFn, offset, objectName, doc.analysis) !== undefined
  ) {
    return undefined;
  }
  // The detail's signature is everything before the " — " note; the
  // parameter spans read back out of it, so the editor can highlight the
  // slot the caret sits in.
  return builtinConstructorsOf(objectName).map((spec) => {
    const signature = spec.detail.split(" — ")[0] ?? spec.detail;
    return signatureOf(signature, paramsOfLabel(signature), spec.documentation);
  });
}

/**
 * The help for a listed signature set with no checker-resolved overload
 * table to consult (the constructor sugar's forms): the arity heuristics
 * alone — the form whose parameter count fits the caret's argument slot,
 * then the smallest form that reaches the slot, then the widest, then the
 * first — with `activeParameter` capped at the chosen form's last slot.
 */
function helpWithActiveOverload(signatures: SignatureInformation[], argIndex: number): SignatureHelp | null {
  if (signatures.length === 0) return null;
  const arityOf = (info: SignatureInformation): number => info.parameters?.length ?? 0;
  const argCount = argIndex + 1;
  let activeSignature = signatures.findIndex((info) => arityOf(info) === argCount);
  if (activeSignature === -1) {
    for (let i = 0; i < signatures.length; i++) {
      const arity = arityOf(signatures[i]!);
      if (arity > argIndex && (activeSignature === -1 || arity < arityOf(signatures[activeSignature]!))) {
        activeSignature = i;
      }
    }
  }
  if (activeSignature === -1) {
    let widest = -1;
    for (const info of signatures) {
      if (arityOf(info) > widest) widest = arityOf(info);
    }
    activeSignature = signatures.findIndex((info) => arityOf(info) === widest);
  }
  if (activeSignature === -1) activeSignature = 0;
  const help: SignatureHelp = { signatures, activeSignature };
  const parameterCount = arityOf(signatures[activeSignature]!);
  if (parameterCount > 0) {
    help.activeParameter = Math.min(argIndex, parameterCount - 1);
  }
  return help;
}

export function signatureHelpAt(doc: AnalysisDoc, position: LspPosition): SignatureHelp | null {
  const offset = positionToOffset(doc.text, position);
  const call = enclosingCallArg(doc.text, offset);
  if (call === undefined) return null;
  const argIndex = call.argIndex;
  const callee = calleeBeforeParen(doc.text, call.paren);
  if (callee === "") return null;

  // The constructor sugar's own help (`Array.new(`, `Bytes.new(`): the
  // builtin type's arity forms, every one listed — `capacity` names the
  // one-argument form's parameter, `count` the two-argument forms'. A local
  // binding shadowing the type name keeps its meaning (no sugar help), the
  // same guard the completions and the hover carry.
  const sugarSignatures = signaturesOfConstructorSugar(doc, callee, offset);
  if (sugarSignatures !== undefined) {
    return helpWithActiveOverload(sugarSignatures, argIndex);
  }

  const signatures = callee.includes(".")
    ? signaturesOfQualified(doc, callee)
    : signaturesOfName(doc, callee);
  if (signatures.length === 0) return null;

  // The overload the caret's argument list fits, in order of preference:
  // the checker's own answer — the call's resolved argument types against
  // each member's parameter types, exact interned-type equality (the law
  // `5` lands on the i32 member and `5i64` on the i64 one); failing that,
  // an exact arity match; failing that, the smallest overload that reaches
  // the caret's argument slot (a caret right after a comma sits in the next
  // slot, which only the longer overloads have); failing that, the largest
  // — the call may simply over-fill its overload set, and the widest
  // signature is the honest host for the capped parameter below.
  const arityOf = (info: SignatureInformation): number => info.parameters?.length ?? 0;
  const argCount = argIndex + 1;
  let activeSignature = overloadByArgTypes(doc, callee, call.paren, signatures);
  if (activeSignature === -1) {
    activeSignature = signatures.findIndex((info) => arityOf(info) === argCount);
  }
  if (activeSignature === -1) {
    let widest = -1;
    for (let i = 0; i < signatures.length; i++) {
      const arity = arityOf(signatures[i]!);
      if (arity > argIndex && (activeSignature === -1 || arity < arityOf(signatures[activeSignature]!))) {
        activeSignature = i;
      }
      if (arity > widest) widest = arity;
    }
    if (activeSignature === -1) {
      activeSignature = signatures.findIndex((info) => arityOf(info) === widest);
    }
  }
  if (activeSignature === -1) activeSignature = 0;
  const help: SignatureHelp = { signatures, activeSignature };
  // The active parameter is capped at the chosen signature's last slot: a
  // call that over-fills its arguments keeps the help honest about where the
  // caret is without pointing past the parameter list.
  const shown = signatures[activeSignature]!;
  const parameterCount = shown.parameters?.length ?? 0;
  if (parameterCount > 0) {
    help.activeParameter = Math.min(argIndex, parameterCount - 1);
  }
  return help;
}

/**
 * The overload member the call's written arguments pick, by exact type
 * identity against the checker's tables: the innermost CallExpr containing
 * `paren`, each argument's resolved RhoType, and the callee's overload set
 * (`overloads` — the same table the signature list was built from). The
 * member whose parameter types all equal the argument types wins; types are
 * interned, so identity is the checker's own equality. -1 when the call's
 * arguments are not all typed yet (mid-edit), when the callee names no
 * overload set, or when no member matches exactly — the arity heuristics
 * answer then.
 */
function overloadByArgTypes(
  doc: AnalysisDoc,
  callee: string,
  paren: number,
  signatures: SignatureInformation[],
): number {
  const analysis = doc.analysis;
  if (analysis === undefined || signatures.length < 2) return -1;
  const plain = callee.includes(".") ? callee.split(".").pop()! : callee;
  // The plain callee's set lives in the document's own tables; a qualified
  // callee's in the merged project tables, under the qualified name.
  const set = analysis.overloads.get(plain) ?? doc.project?.overloads.get(callee);
  if (set === undefined || set.length !== signatures.length) return -1;
  const callNode = innermostAstNode(doc.module, Math.max(0, paren - 1), new Set(["CallExpr"])) as unknown as
    | (Compiler.CallExpr & { span: Span })
    | undefined;
  if (callNode === undefined) return -1;
  const argTypes: RhoType[] = [];
  for (const arg of callNode.args) {
    const type = analysis.typeOf.get(arg as unknown as Expr);
    if (type === undefined) return -1;
    argTypes.push(type);
  }
  if (argTypes.length === 0) return -1;
  for (let i = 0; i < set.length; i++) {
    const member = set[i]!;
    if (member.params.length !== argTypes.length) continue;
    let all = true;
    for (let p = 0; p < member.params.length; p++) {
      if (member.params[p]!.type !== argTypes[p]) {
        all = false;
        break;
      }
    }
    if (all) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Folding Ranges
// ---------------------------------------------------------------------------

/** LSP `FoldingRange`: one collapsible region by line span. */
export interface FoldingRange {
  startLine: number;
  endLine: number;
}

/**
 * The collapsible declaration bodies of the document: every function's body
 * (an impl's methods included) folded over its braces, every struct, enum,
 * trait and impl folded over its members — multi-line regions only, in
 * source order. A one-line declaration has nothing to fold.
 */
export function foldingRangesOf(doc: AnalysisDoc): FoldingRange[] {
  const text = doc.text;
  const ranges: FoldingRange[] = [];
  // One line index for the whole document: a per-declaration rescan of the
  // text was quadratic over files with many declarations.
  const lines = lineIndexOf(text);
  const push = (startOffset: number, endOffset: number): void => {
    // Imported declarations (a resolved analysis's merged module carries them
    // at composite offsets past the root text) fold nothing in this file.
    if (startOffset >= text.length || endOffset > text.length) return;
    const startLine = lines.lineOf(startOffset).line;
    const endLine = lines.lineOf(endOffset).line;
    if (endLine > startLine) ranges.push({ startLine, endLine });
  };

  const visitFn = (fn: { body: BlockExpr }): void => {
    push(fn.body.span.start, fn.body.span.end);
  };

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    switch (node.kind) {
      case "FnDecl": {
        const fn = node as unknown as FnDecl;
        visitFn(fn);
        return;
      }
      case "StructDecl": {
        const decl = node as unknown as StructDecl;
        if (decl.fields.length > 0) push(decl.span.start, decl.span.end);
        return;
      }
      case "EnumDecl": {
        const decl = node as unknown as EnumDecl;
        if (decl.variants.length > 0) push(decl.span.start, decl.span.end);
        return;
      }
      case "TraitDecl": {
        const decl = node as unknown as TraitDecl;
        // A trait's methods are signatures, not bodies: only the trait's own
        // member region folds.
        if (decl.methods.length > 0) push(decl.span.start, decl.span.end);
        return;
      }
      case "ImplDecl": {
        const decl = node as unknown as ImplDecl;
        if (decl.methods.length > 0) push(decl.span.start, decl.span.end);
        for (const method of decl.methods) visitFn(method);
        return;
      }
      case "ExternDecl":
        return;
      default:
        for (const child of Object.values(node)) visit(child);
    }
  };
  visit(doc.module.items);
  ranges.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  return ranges;
}

/** Completions for a source the analysis could not attach context to. */
export function defaultStaticCompletions(): CompletionItem[] {
  const items: CompletionItem[] = [];
  for (const builtin of RHO_BUILTIN_TYPES) {
    items.push({
      label: builtin.name,
      kind: CompletionItemKind.Class,
      detail: builtin.detail,
      documentation: builtin.documentation,
    });
  }
  for (const builtin of RHO_BUILTIN_FUNCTIONS) {
    items.push({
      label: builtin.name,
      kind: CompletionItemKind.Function,
      detail: builtin.detail,
      documentation: builtin.documentation,
    });
  }
  for (const kw of RHO_KEYWORDS) {
    items.push({
      label: kw,
      kind: CompletionItemKind.Keyword,
      detail: "keyword",
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Document Symbols
// ---------------------------------------------------------------------------

/**
 * The outline of the document: top-level functions, structs (with their
 * fields), enums (with their variants), traits (with their method
 * signatures) and impl blocks (with their methods), each with the range of
 * the declaration and of its name.
 */
export function documentSymbolsOf(doc: AnalysisDoc): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = [];
  // One line index for every span below: converting each declaration's range
  // from the raw text rescan was quadratic over files with many declarations.
  const lines = lineIndexOf(doc.text);
  for (const item of doc.module.items) {
    // A resolved analysis's module is the merge of the root file and every
    // loaded import: imported declarations carry composite spans past the
    // root text's end. The outline is the open file's own, so those stay out.
    if (item.span.start >= doc.text.length || item.span.end > doc.text.length) continue;
    switch (item.kind) {
      case "FnDecl": {
        if (item.name === "<error>") break;
        const range = lines.rangeOf(item.span);
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(item.nameSpan),
          range,
        );
        const sig = doc.analysis?.functions.get(item.name);
        symbols.push({
          name: item.name,
          detail: formatFnDetail(item, sig),
          kind: SymbolKind.Function,
          range,
          selectionRange,
        });
        break;
      }
      case "ExternDecl": {
        if (item.name === "<error>") break;
        const range = lines.rangeOf(item.span);
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(item.nameSpan),
          range,
        );
        symbols.push({
          name: item.name,
          detail: formatExternSignature(item, doc.analysis?.functions.get(item.name)),
          kind: SymbolKind.Function,
          range,
          selectionRange,
        });
        break;
      }
      case "ConstDecl": {
        if (item.name === "<error>") break;
        const range = lines.rangeOf(item.span);
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(item.nameSpan),
          range,
        );
        symbols.push({
          name: item.name,
          detail: constDeclSignature(item, doc.text),
          kind: SymbolKind.Constant,
          range,
          selectionRange,
        });
        break;
      }
      case "StructDecl": {
        if (item.name === "<error>") break;
        const range = lines.rangeOf(item.span);
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(item.nameSpan),
          range,
        );
        const symbol: DocumentSymbol = {
          name: item.name,
          detail: "struct",
          kind: SymbolKind.Struct,
          range,
          selectionRange,
        };
        if (item.fields.length > 0) {
          symbol.children = item.fields.map((field) => {
            const fieldRange = ensureSelectionInsideRange(
              lines.rangeOf(field.span),
              range,
            );
            const fieldSel = ensureSelectionInsideRange(
              lines.rangeOf(field.nameSpan),
              fieldRange,
            );
            return {
              name: field.name,
              detail: formatTypeExpr(field.type),
              kind: SymbolKind.Field,
              range: fieldRange,
              selectionRange: fieldSel,
            };
          });
        }
        symbols.push(symbol);
        break;
      }
      case "EnumDecl": {
        if (item.name === "<error>") break;
        const range = lines.rangeOf(item.span);
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(item.nameSpan),
          range,
        );
        const symbol: DocumentSymbol = {
          name: item.name,
          detail: "enum",
          kind: SymbolKind.Enum,
          range,
          selectionRange,
        };
        if (item.variants.length > 0) {
          symbol.children = item.variants.map((variant) => {
            const varRange = ensureSelectionInsideRange(
              lines.rangeOf(variant.span),
              range,
            );
            const varSel = ensureSelectionInsideRange(
              lines.rangeOf(variant.nameSpan),
              varRange,
            );
            const detail =
              variant.payload !== undefined && variant.payload.length > 0
                ? `(${variant.payload.map(formatTypeExpr).join(", ")})`
                : item.name;
            return {
              name: variant.name,
              detail,
              kind: SymbolKind.EnumMember,
              range: varRange,
              selectionRange: varSel,
            };
          });
        }
        symbols.push(symbol);
        break;
      }
      case "TraitDecl": {
        if (item.name === "<error>") break;
        const range = lines.rangeOf(item.span);
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(item.nameSpan),
          range,
        );
        const symbol: DocumentSymbol = {
          name: item.name,
          detail: "trait",
          kind: SymbolKind.Interface,
          range,
          selectionRange,
        };
        if (item.methods.length > 0) {
          symbol.children = item.methods.map((method) => {
            const methodRange = ensureSelectionInsideRange(
              lines.rangeOf(method.span),
              range,
            );
            const methodSel = ensureSelectionInsideRange(
              lines.rangeOf(method.nameSpan),
              methodRange,
            );
            const params = method.params
              .map((p) => `${p.name}: ${formatTypeExpr(p.type)}`)
              .join(", ");
            const ret =
              method.returnType !== undefined
                ? formatTypeExpr(method.returnType)
                : "unit";
            return {
              name: method.name,
              detail: `(${params}) -> ${ret}`,
              kind: SymbolKind.Method,
              range: methodRange,
              selectionRange: methodSel,
            };
          });
        }
        symbols.push(symbol);
        break;
      }
      case "ImplDecl": {
        const target = formatTypeExpr(item.targetType);
        if (target === "<error>") break;
        const range = lines.rangeOf(item.span);
        // An impl block names a trait and a type instead of one identifier;
        // the trait name, when present, is where the selection goes.
        const nameSpan = item.traitNameSpan ?? item.targetType.span;
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(nameSpan),
          range,
        );
        const symbol: DocumentSymbol = {
          name: item.traitName !== undefined ? `${item.traitName} for ${target}` : target,
          detail: "impl",
          // The LSP kind set has no impl; clients render Class as a
          // container of methods, which is what an impl block is.
          kind: SymbolKind.Class,
          range,
          selectionRange,
        };
        if (item.methods.length > 0) {
          symbol.children = item.methods
            .filter((method) => method.name !== "<error>")
            .map((method) => {
              const methodRange = ensureSelectionInsideRange(
                lines.rangeOf(method.span),
                range,
              );
              const methodSel = ensureSelectionInsideRange(
                lines.rangeOf(method.nameSpan),
                methodRange,
              );
              return {
                name: method.name,
                detail: formatFnDetail(method),
                kind: SymbolKind.Method,
                range: methodRange,
                selectionRange: methodSel,
              };
            });
        }
        symbols.push(symbol);
        break;
      }
      default:
        break;
    }
  }

  return symbols;
}

// ---------------------------------------------------------------------------
// References & Rename
// ---------------------------------------------------------------------------

/** What kind of declaration the symbol under the cursor is. */
export type RenameTargetKind =
  | "local" // parameters, lets, pattern bindings, loop variables, closure parameters
  | "fn"
  | "method" // an impl method named through method-call sugar (`recv.name(...)`)
  | "traitMethod" // a trait's own method signature, reached through `dyn` dispatch
  | "const"
  | "struct"
  | "enum"
  | "variant"
  | "trait"
  | "importAlias"; // an import's `as` name — a file-local rename of the binding

/**
 * The symbol a rename or a references query resolves to. Its identity across
 * the document is the declaration's name span: two occurrences belong to the
 * same symbol exactly when their resolutions name the same span, which is
 * what makes the queries shadowing-aware.
 *
 * A symbol declared in an imported module carries the project fields: the
 * merged top-level name the project's tables key it under (`vec.make` — for
 * a variant, its enum's merged name plus `variantName`), and the declaring
 * module's index into `doc.project.modules`. Its `nameSpan` then addresses
 * the declaring file's own text, not `doc.text`; `siteSpan` stays the
 * occurrence inside the analyzed document the query started from.
 */
export interface RenameTarget {
  kind: RenameTargetKind;
  name: string;
  /**
   * In-document coordinates: the declaration's name span for a symbol of the
   * analyzed document, otherwise the declaring file's span of the imported
   * declaration.
   */
  nameSpan: Span;
  /** The occurrence in the analyzed document the resolution started from. */
  siteSpan?: Span;
  /** The merged top-level name (`vec.make`) when declared in an imported module. */
  qualifiedName?: string;
  /** The variant's own name when the target is a variant of `qualifiedName`. */
  variantName?: string;
  /** The declaring module's index in `doc.project.modules` (imported targets only). */
  moduleIndex?: number;
  /**
   * A trait method's declaring anchor (kind `traitMethod`): the owning trait
   * declaration's name span, in the trait's own file's coordinates. Together
   * with `nameSpan` (the method signature's name span, same coordinates) it
   * is the identity every resolution of the trait method carries — a `dyn`
   * dispatch site resolves to (trait declaration, method index), and this
   * span pair pins the exact declaration that resolution names — so the
   * reverse walk matches checker-exactly and a same-named method of another
   * trait, or of an impl, never joins.
   */
  traitDeclSpan?: Span;
}

/**
 * The outcome of resolving one identifier position for rename. `undefined`
 * means the position is a plain name use whose owner the lexical scope and
 * the top-level declarations decide; `null` means the position is
 * definitively not renamable (a field, a type position, a module-qualified
 * segment) and must not fall through.
 */
type TargetLookup = RenameTarget | null | undefined;

function sameSpan(a: Span, b: Span): boolean {
  return a.start === b.start && a.end === b.end;
}

/** Whether `name` is a module loaded anywhere in the document's project. */
function isProjectModuleName(doc: AnalysisDoc, name: string): boolean {
  return doc.project?.modules.some((m) => m.name === name) ?? false;
}

/**
 * The rename target for a written module head (`j` of `j.parse`): the
 * import's `as` name, when the file binds `head` through an ALIASED import.
 * A plain stem binding answers null — a stem names the file, not a symbol
 * of this file, and renaming it is a file rename. The target's nameSpan is
 * the alias identifier's own span in the import line, which is what makes
 * the alias declaration and every head use one file-local symbol.
 */
function aliasTargetAt(doc: AnalysisDoc, head: string): RenameTarget | null {
  for (const decl of importDeclsOf(doc)) {
    if (decl.alias === head && decl.aliasSpan !== undefined) {
      return { kind: "importAlias", name: head, nameSpan: decl.aliasSpan };
    }
  }
  return null;
}

/**
 * Whether the identifier `word` at a qualified name sits on its MODULE head
 * rather than the item: it spells the head the AST carries (the plain-stem
 * case, written and internal alike), or it is the written alias that binds
 * the module the (rewritten) internal head names. `itemName` is the segment
 * after the head; any word matching that is the item.
 */
function onModuleHead(
  doc: AnalysisDoc,
  word: string,
  head: string,
  itemName: string | undefined,
): boolean {
  if (word === head) return true;
  if (word === itemName) return false;
  const module = importedModule(doc, head);
  return module !== undefined && module.name === head && importedModule(doc, word) === module;
}

/**
 * The module head a qualified name WRITES, read off the document's text at
 * the name's span: the merged AST carries the internal head (an alias lives
 * only in the importing file's text), so hover and definition spell the head
 * the file actually writes.
 */
function writtenHeadOfSpan(doc: AnalysisDoc, span: Span): string | undefined {
  const at = doc.text.indexOf(".", span.start);
  if (at <= span.start || at >= span.end) return undefined;
  const head = doc.text.slice(span.start, at).trim();
  return head.length > 0 ? head : undefined;
}

/**
 * The declaration of an imported item (`vec.make`, `vec.Vec3`,
 * `vec.Color.Red`) in its own module's file, as a rename target. The
 * project rewrite mangles each module's top-level names into `module.item`,
 * so one scan of the module's span-shifted AST finds the declaration a
 * qualified reference names — the variant included. Returns null when the
 * module does not declare the item; the module segment itself is never
 * renamable (it names a file stem, and renaming it is a file rename).
 */
function importedItemTarget(
  doc: AnalysisDoc,
  moduleName: string,
  itemName: string,
  variantName?: string,
): RenameTarget | null {
  const project = doc.project;
  if (project === undefined) return null;
  const module = importedModule(doc, moduleName);
  if (module === undefined) return null;
  const moduleIndex = project.modules.indexOf(module);
  // The module's AST spans are composite-source coordinates; a target's
  // declaration span addresses the declaring file's own text.
  const toLocal = (span: Span): Span => ({
    start: span.start - module.base,
    end: span.end - module.base,
  });
  // The merged AST's items carry the module's INTERNAL name (an import's
  // alias lives only in the importing file), so the scan keys on it while
  // `moduleName` stays the written spelling for the target's display name.
  const qualified = `${module.name}.${itemName}`;
  for (const item of module.ast.items) {
    if (variantName === undefined) {
      if (item.kind === "FnDecl" || item.kind === "ExternDecl") {
        if (item.name === qualified) {
          return { kind: "fn", name: itemName, nameSpan: toLocal(item.nameSpan), qualifiedName: qualified, moduleIndex };
        }
      } else if (item.kind === "ConstDecl") {
        if (item.name === qualified) {
          return { kind: "const", name: itemName, nameSpan: toLocal(item.nameSpan), qualifiedName: qualified, moduleIndex };
        }
      } else if (item.kind === "StructDecl" || item.kind === "EnumDecl" || item.kind === "TraitDecl") {
        if (item.name === qualified) {
          const kind: RenameTargetKind =
            item.kind === "StructDecl" ? "struct" : item.kind === "EnumDecl" ? "enum" : "trait";
          return { kind, name: itemName, nameSpan: toLocal(item.nameSpan), qualifiedName: qualified, moduleIndex };
        }
      }
    } else if (item.kind === "EnumDecl" && item.name === qualified) {
      const variant = item.variants.find((v) => v.name === variantName);
      if (variant === undefined) return null;
      return {
        kind: "variant",
        name: variantName,
        nameSpan: toLocal(variant.nameSpan),
        qualifiedName: qualified,
        variantName,
        moduleIndex,
      };
    }
  }
  return null;
}

/**
 * What the identifier at a context position is, mirroring
 * `definitionFromContext` in the server: declaration names resolve to
 * themselves, type positions to the struct, enum or trait they name, paths to
 * the enum or variant they qualify. Field positions are refused outright: a
 * rename there would silently hit an unrelated local of the same name, which
 * hover tolerates but rename must not. Module-qualified segments resolve in
 * the imported file through the project tables, so a rename that starts on a
 * `vec.make` use site renames the declaration and every use across the
 * project's files.
 */
/**
 * A path's segments in the plain spelling: a resolved analysis's merged
 * module rewrites `vec.Color.Red` into segments `["vec.Color", "Red"]`
 * (the enum carrying its module qualifier) and a qualified fn's callee into
 * one `module.fn` identifier. Splitting the rewritten head restores the
 * plain `["vec", "Color", "Red"]` spelling the qualified queries read; a
 * plain parse's segments pass through unchanged.
 */
export function plainPathSegments(expr: PathExpr): string[] {
  const segments = expr.segments;
  if (segments.length >= 1 && segments[0]!.includes(".")) {
    return [...segments[0]!.split("."), ...segments.slice(1)];
  }
  return segments;
}

/**
 * The module of `doc.project.modules` a composite span lands in: 0 (the
 * analyzed document) for a span inside the root text, else the last module
 * whose base is at or before the span's start — the same rule
 * `declDocComment` and the compiler's `locateDiagnostic` apply. Only
 * meaningful for spans past the root text; an in-document span answers 0.
 */
function moduleIndexForSpan(doc: AnalysisDoc, span: Span): number {
  if (span.start < doc.text.length && span.end <= doc.text.length) return 0;
  const modules = doc.project?.modules;
  if (modules === undefined) return 0;
  let owner = 0;
  for (let i = 0; i < modules.length; i++) {
    if (span.start >= modules[i]!.base) owner = i;
    else break;
  }
  return owner;
}

/** The declaring module's base offset (0 for the analyzed document). */
function moduleBaseOf(doc: AnalysisDoc, moduleIndex: number): number {
  return moduleIndex === 0 ? 0 : (doc.project?.modules[moduleIndex]?.base ?? 0);
}

/**
 * The checker's mangled fn-table key for an impl method's FnDecl node
 * (`Point__len`), by node identity over the fn table. Undefined when the
 * checker never ran or the declaration is not an impl method: a free
 * function's node lives in the same table under its plain name, so the
 * impl-decl scan is what separates the two.
 */
function implMethodMangledName(doc: AnalysisDoc, decl: FnDecl): string | undefined {
  const fnDecls = doc.analysis?.fnDecls;
  if (fnDecls === undefined) return undefined;
  let mangled: string | undefined;
  for (const [key, node] of fnDecls) {
    if (node === decl) {
      mangled = key;
      break;
    }
  }
  if (mangled === undefined) return undefined;
  for (const item of doc.module.items) {
    if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        if (method === decl) return mangled;
      }
    }
  }
  return undefined;
}

/**
 * The trait declaration whose method signature `decl` is, by node identity
 * over the merged module. Undefined when `decl` is not a trait's own method
 * signature (a free fn or an impl method of the same shape).
 */
function owningTraitDecl(doc: AnalysisDoc, decl: FnDecl): TraitDecl | undefined {
  for (const item of doc.module.items) {
    if (item.kind === "TraitDecl") {
      for (const method of item.methods) {
        if ((method as unknown as FnDecl) === decl) return item;
      }
    }
  }
  return undefined;
}

/**
 * The rename target for a trait's own method signature: the declaration a
 * `dyn` dispatch site resolves to, in the declaring file's own coordinates
 * (the imported-target law) with the trait's name span riding along as the
 * identity anchor. A trait method navigates and — through the project-wide
 * reverse walk (`collectProjectReferences`' trait-method branch and the
 * server's reverse importer walk) — renames: the walk aggregates every
 * dispatch site and every impl of the trait across the project's known
 * files, which is the reach a rename of a trait method must prove.
 */
function traitMethodTarget(
  doc: AnalysisDoc,
  method: { name: string; nameSpan: Span },
  trait: TraitDecl,
): RenameTarget {
  const moduleIndex = moduleIndexForSpan(doc, method.nameSpan);
  const base = moduleBaseOf(doc, moduleIndex);
  return {
    kind: "traitMethod",
    name: method.name,
    nameSpan: { start: method.nameSpan.start - base, end: method.nameSpan.end - base },
    traitDeclSpan: { start: trait.nameSpan.start - base, end: trait.nameSpan.end - base },
    moduleIndex,
  };
}

/**
 * The declaration an impl-method call names, as a rename target. The
 * checker's `methodCalls` map resolves the call site to a mangled fn name
 * (`Point__len`), whose `fnDecls` entry is the impl method's own FnDecl —
 * so the target is the checker's exact answer, not a name-match guess, and
 * a same-name method on another type never joins. A declared-in-module
 * method's name span moves into that file's own coordinates (the
 * imported-target law), with the module index and the mangled name riding
 * along for the per-file reference walks. `null` when no recorded call's
 * callee sits at `fieldSpan` (a plain field read among them) or the checker
 * never ran.
 */
export function methodTargetOfFieldAccess(
  doc: AnalysisDoc,
  fieldSpan: Span,
  field: string,
): RenameTarget | null {
  const analysis = doc.analysis;
  if (analysis === undefined) return null;
  for (const [call, mangled] of analysis.methodCalls) {
    const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
    if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
    if (callee.fieldSpan.start !== fieldSpan.start || callee.fieldSpan.end !== fieldSpan.end) {
      continue;
    }
    const decl = analysis.fnDecls.get(mangled);
    if (decl === undefined) return null;
    const moduleIndex = moduleIndexForSpan(doc, decl.nameSpan);
    const base = moduleBaseOf(doc, moduleIndex);
    return {
      kind: "method",
      name: field,
      nameSpan: { start: decl.nameSpan.start - base, end: decl.nameSpan.end - base },
      siteSpan: fieldSpan,
      qualifiedName: mangled,
      moduleIndex,
    };
  }
  // A dyn dispatch (`s.area()` on a `dyn Area` receiver) has no static impl
  // to land on: the trait's own method declaration is the declaration the
  // name spells, and the one target every dispatch site of that trait
  // method shares. The target carries the trait anchor, so references and
  // rename aggregate the trait method's sites across the project's files.
  for (const [call, info] of analysis.dynMethodCalls) {
    const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
    if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
    if (callee.fieldSpan.start !== fieldSpan.start || callee.fieldSpan.end !== fieldSpan.end) {
      continue;
    }
    const trait = findTraitDecl(doc.module, info.traitName);
    const method = trait?.methods[info.methodIndex];
    if (trait === undefined || method === undefined) return null;
    const target = traitMethodTarget(doc, method, trait);
    target.siteSpan = fieldSpan;
    return target;
  }
  return null;
}

function targetFromContext(doc: AnalysisDoc, ctx: AstContext, word: string): TargetLookup {
  switch (ctx.kind) {
    case "fnDecl": {
      // An impl method's declaration resolves as a method target — the same
      // identity its call sites carry through the checker's records — so
      // references and rename start consistently from the declaration or
      // from any `recv.name(...)` site. A free function keeps the
      // overload-set law below.
      const methodMangled = implMethodMangledName(doc, ctx.decl);
      if (methodMangled !== undefined) {
        const moduleIndex = moduleIndexForSpan(doc, ctx.decl.nameSpan);
        const base = moduleBaseOf(doc, moduleIndex);
        return {
          kind: "method",
          name: ctx.decl.name,
          nameSpan: {
            start: ctx.decl.nameSpan.start - base,
            end: ctx.decl.nameSpan.end - base,
          },
          qualifiedName: methodMangled,
          moduleIndex,
        };
      }
      // A trait method's signature navigates and renames through the
      // project-wide reverse walk: every `dyn` dispatch site and every impl
      // of the trait resolves to this same declaration, and the walk
      // aggregates them across the project's known files. The declaring file
      // must sit on disk for the rename to run (the server refuses when the
      // walk cannot ground itself) — that check lives with the rename
      // request, not here.
      const traitOwner = owningTraitDecl(doc, ctx.decl);
      if (traitOwner !== undefined) return traitMethodTarget(doc, ctx.decl, traitOwner);
      // A name with overloads declares several FnDecls; every member's
      // declaration — and every call site, which resolves through the same
      // first-declaration lookup — must resolve to ONE target, so rename
      // from any member renames the whole set.
      const canonical = findFnDecl(doc.module, ctx.decl.name) ?? ctx.decl;
      return { kind: "fn", name: canonical.name, nameSpan: canonical.nameSpan };
    }
    case "structDecl":
      return { kind: "struct", name: ctx.decl.name, nameSpan: ctx.decl.nameSpan };
    case "enumDecl":
      return { kind: "enum", name: ctx.decl.name, nameSpan: ctx.decl.nameSpan };
    case "enumVariantDecl":
      return { kind: "variant", name: ctx.variant.name, nameSpan: ctx.variant.nameSpan };
    case "fieldAccess":
      // A method call's callee (`recv.name(...)`) resolves through the
      // checker's own call-site records — the impl method (or, under `dyn`,
      // the trait method) the name dispatches to. A plain field read
      // (`obj.field`, no recorded call) is not renamable: its occurrences
      // resolve by type, not by scope, and this module's scope walk would
      // misread them.
      return methodTargetOfFieldAccess(doc, ctx.fieldSpan, ctx.field) ?? null;
    case "structLitField":
    case "structFieldDecl":
      // Fields are not renamable: their occurrences (`obj.field`, struct
      // literal names) resolve by type, not by scope, and this module's scope
      // walk would misread them.
      return null;
    case "type": {
      // Qualified (`vec.Vec3`, `dyn vec.Shape`): the item resolves in the
      // imported module; the module segment names a file stem — or, when the
      // import spells an alias, that alias is a renamable file-local name.
      // A resolved analysis's merged AST carries the internal head (the
      // alias lives only in the text), so the head test accepts both
      // spellings via the document's imports.
      if (ctx.name.includes(".")) {
        const parts = ctx.name.split(".");
        if (parts.length !== 2) return null;
        if (onModuleHead(doc, word, parts[0]!, parts[1])) {
          return aliasTargetAt(doc, word);
        }
        return importedItemTarget(doc, parts[0]!, parts[1]!, undefined);
      }
      const structDecl = findStructDecl(doc.module, word);
      if (structDecl !== undefined) {
        return { kind: "struct", name: structDecl.name, nameSpan: structDecl.nameSpan };
      }
      const enumDecl = findEnumDecl(doc.module, word);
      if (enumDecl !== undefined) {
        return { kind: "enum", name: enumDecl.name, nameSpan: enumDecl.nameSpan };
      }
      // A bound (`fn f[T: Draw]`) and a `dyn Trait` type name a trait like
      // any type position names a type.
      const ctxTraitDecl = findTraitDecl(doc.module, word);
      if (ctxTraitDecl !== undefined) {
        return { kind: "trait", name: ctxTraitDecl.name, nameSpan: ctxTraitDecl.nameSpan };
      }
      // A type position is never a variable: primitives and unknown names
      // stop here instead of falling through to the lexical scope.
      return null;
    }
    case "structLitName": {
      if (ctx.structName.includes(".")) {
        const parts = ctx.structName.split(".");
        if (parts.length !== 2) return null;
        if (onModuleHead(doc, word, parts[0]!, parts[1])) {
          return aliasTargetAt(doc, word);
        }
        return importedItemTarget(doc, parts[0]!, parts[1]!, undefined);
      }
      const structDecl = findStructDecl(doc.module, ctx.structName);
      return structDecl !== undefined
        ? { kind: "struct", name: structDecl.name, nameSpan: structDecl.nameSpan }
        : null;
    }
    case "path": {
      const plainSegs = plainPathSegments(ctx.expr);
      const seg0 = plainSegs[0];
      const seg1 = plainSegs[1];
      // Module-qualified (`vec.make`, `vec.Color.Red`, `j.parse`): the
      // item and the variant resolve in the imported module; the module
      // segment is a file stem — or, under an aliased import, the renamable
      // file-local alias. A resolved analysis carries the internal head in
      // the (synthesized) segments, so the head test accepts both spellings.
      if (
        seg0 !== undefined &&
        plainSegs.length >= 2 &&
        plainSegs.length <= 3 &&
        importedModule(doc, seg0) !== undefined
      ) {
        if (onModuleHead(doc, word, seg0, plainSegs.length === 3 ? seg1 : undefined)) {
          return aliasTargetAt(doc, word);
        }
        if (plainSegs.length === 3) {
          if (word === seg1) {
            return importedItemTarget(doc, seg0, seg1!, undefined);
          }
          if (word === plainSegs[2]) {
            return importedItemTarget(doc, seg0, seg1!, plainSegs[2]!);
          }
          return null;
        }
        return importedItemTarget(doc, seg0, seg1!);
      }
      // A module loaded in the project but not imported here (the
      // "not imported" diagnostic case): equally out of reach.
      if (seg0 !== undefined && plainSegs.length >= 2 && isProjectModuleName(doc, seg0)) {
        return null;
      }
      if (seg0 !== undefined && word === seg0) {
        const enumDecl = findEnumDecl(doc.module, seg0);
        if (enumDecl !== undefined) {
          return { kind: "enum", name: enumDecl.name, nameSpan: enumDecl.nameSpan };
        }
      }
      if (seg0 !== undefined && seg1 !== undefined && word === seg1) {
        const enumDecl = findEnumDecl(doc.module, seg0);
        const variant = enumDecl?.variants.find((v) => v.name === seg1);
        if (enumDecl !== undefined && variant !== undefined) {
          return { kind: "variant", name: variant.name, nameSpan: variant.nameSpan };
        }
      }
      // A single-segment path is an ordinary name use: the caller resolves it
      // through the lexical scope and the top-level declarations. A qualified
      // path that matched neither segment never does — its segments name
      // module items, not locals.
      return plainSegs.length >= 2 ? null : undefined;
    }
    case "variantPat": {
      // Qualified pattern (`vec.Color.Red`, `j.Color.Red`): the enum and
      // the variant resolve in the imported module; the head is renamable
      // exactly when the import spells it as an alias.
      const enumName = ctx.pat.enumName;
      if (enumName !== undefined && enumName.includes(".")) {
        const parts = enumName.split(".");
        if (parts.length !== 2) return null;
        if (onModuleHead(doc, word, parts[0]!, parts[1])) {
          return aliasTargetAt(doc, word);
        }
        if (word === parts[1]) {
          return importedItemTarget(doc, parts[0]!, parts[1]!, undefined);
        }
        if (word === ctx.pat.variantName) {
          return importedItemTarget(doc, parts[0]!, parts[1]!, ctx.pat.variantName);
        }
        return null;
      }
      if (enumName !== undefined && word === enumName) {
        const enumDecl = findEnumDecl(doc.module, enumName);
        if (enumDecl !== undefined) {
          return { kind: "enum", name: enumDecl.name, nameSpan: enumDecl.nameSpan };
        }
      }
      if (enumName !== undefined && word === ctx.pat.variantName) {
        const enumDecl = findEnumDecl(doc.module, enumName);
        const variant = enumDecl?.variants.find((v) => v.name === ctx.pat.variantName);
        if (enumDecl !== undefined && variant !== undefined) {
          return { kind: "variant", name: variant.name, nameSpan: variant.nameSpan };
        }
      }
      return undefined;
    }
  }
}

/**
 * What the identifier `word` at `offset` (the start of its token) resolves
 * to, if anything. Resolution mirrors go-to-definition: the AST context
 * first, then the lexical scope inside the enclosing function, then the
 * top-level declarations — so a local of the same name shadows a top-level
 * one exactly as the checker sees it.
 */
function resolveIdent(doc: AnalysisDoc, offset: number, word: string): RenameTarget | null {
  const ctx = findAstContext(doc.module, offset);
  if (ctx !== undefined) {
    const target = targetFromContext(doc, ctx, word);
    if (target !== undefined) return target;
    // undefined: a plain name use — scope and declarations decide below.
  }

  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    const local = visibleLocalAt(enclosingFn, offset, word, doc.analysis);
    if (local !== undefined) {
      return { kind: "local", name: local.name, nameSpan: local.nameSpan };
    }
  }

  const fnDecl = findFnDecl(doc.module, word);
  if (fnDecl !== undefined) {
    return { kind: "fn", name: fnDecl.name, nameSpan: fnDecl.nameSpan };
  }
  // An extern renames and resolves like the function it is: occurrences are
  // plain identifier uses of the module-scope name.
  const externDecl = findExternDecl(doc.module, word);
  if (externDecl !== undefined) {
    return { kind: "fn", name: externDecl.name, nameSpan: externDecl.nameSpan };
  }
  // A top-level constant is a value name like a fn: every use site resolves
  // to its declaration (the checker inlines the initializer's literal, but
  // the NAME stays navigable). A constant can never share a name with a fn,
  // so the lookup order against the branches above is unobservable.
  const constDecl = findConstDecl(doc.module, word);
  if (constDecl !== undefined) {
    return { kind: "const", name: constDecl.name, nameSpan: constDecl.nameSpan };
  }
  const structDecl = findStructDecl(doc.module, word);
  if (structDecl !== undefined) {
    return { kind: "struct", name: structDecl.name, nameSpan: structDecl.nameSpan };
  }
  const enumDecl = findEnumDecl(doc.module, word);
  if (enumDecl !== undefined) {
    return { kind: "enum", name: enumDecl.name, nameSpan: enumDecl.nameSpan };
  }
  for (const item of doc.module.items) {
    if (item.kind === "EnumDecl") {
      const variant = item.variants.find((v) => v.name === word);
      if (variant !== undefined) {
        // A merged module's imported enums qualify their variants' owners;
        // a bare variant name never resolves across the import boundary —
        // the qualified spelling (`json.Json.Null`) is its own target.
        if (item.span.start >= doc.text.length) continue;
        return { kind: "variant", name: variant.name, nameSpan: variant.nameSpan };
      }
    }
  }
  // Traits have no value uses, but type-parameter bounds (`fn f[T: Draw]`)
  // and impl headers (`impl Draw for Counter`) name them like any identifier.
  for (const item of doc.module.items) {
    if (item.kind === "TraitDecl" && item.name === word) {
      if (item.span.start >= doc.text.length) continue;
      return { kind: "trait", name: item.name, nameSpan: item.nameSpan };
    }
  }
  // An import alias is a file-local name: the `as` token in the import line
  // is its declaration, and every qualified head the file writes through it
  // resolves to the same target (the path, type, literal and pattern
  // contexts above). The fallback runs last — a local or a top-level item of
  // the same name outbinds it, exactly as the checker sees the file.
  const aliasTarget = aliasTargetAt(doc, word);
  if (aliasTarget !== null) return aliasTarget;
  return null;
}

/**
 * The sub-spans of a `PathExpr`'s segments (`vec.make` -> [`vec`, `make`]),
 * recovered by scanning the path's own span: the AST keeps the segment texts
 * but only the whole span, and the scan is exact because the span holds just
 * the path's own tokens (`.` separators and any whitespace between them).
 * Shorter than the full list when the scan cannot place a segment — the
 * callers drop what was not found rather than guess.
 */
function pathSegmentSpans(expr: PathExpr, text: string): Span[] {
  const spans: Span[] = [];
  let cursor = expr.span.start;
  for (let i = 0; i < expr.segments.length; i++) {
    const seg = expr.segments[i]!;
    const at = text.indexOf(seg, cursor);
    if (at < 0) break;
    const end = at + seg.length;
    spans.push({ start: at, end });
    cursor = end;
    if (i + 1 < expr.segments.length) {
      const sep = text.indexOf(".", end);
      if (sep < 0) break;
      cursor = sep + 1;
    }
  }
  return spans;
}

/**
 * The identifier spans a rename or an occurrence query can act on inside one
 * interpolation `${...}` part's sub-expression: plain `IdentExpr` uses, path
 * segments, struct-literal names, pattern bindings and closure parameters.
 * The lexer folds a whole interpolated string into one StringLit token (the
 * parser lexes each part's text on its own), so the token stream never has
 * these; the AST carries every part with absolute spans, and this walk
 * recovers the identifier spans from it. Field names after a dot are not
 * collected: a field resolves by type, not by scope, and is never renamable.
 */
function collectIdentSpansInExpr(expr: Expr, text: string, out: Span[]): void {
  switch (expr.kind) {
    case "IdentExpr":
      out.push(expr.span);
      return;
    case "PathExpr":
      out.push(...pathSegmentSpans(expr, text));
      return;
    case "UnaryExpr":
      collectIdentSpansInExpr(expr.operand, text, out);
      return;
    case "BinaryExpr":
      collectIdentSpansInExpr(expr.left, text, out);
      collectIdentSpansInExpr(expr.right, text, out);
      return;
    case "CallExpr":
      collectIdentSpansInExpr(expr.callee, text, out);
      for (const arg of expr.args) collectIdentSpansInExpr(arg, text, out);
      return;
    case "FieldExpr":
      collectIdentSpansInExpr(expr.object, text, out);
      return;
    case "IndexExpr":
      collectIdentSpansInExpr(expr.object, text, out);
      collectIdentSpansInExpr(expr.index, text, out);
      return;
    case "TryExpr":
    case "CastExpr":
      collectIdentSpansInExpr(expr.expr, text, out);
      return;
    case "InterpStringExpr":
      // A string interpolated inside a part: same treatment, recursively.
      for (const part of expr.parts) {
        if (part.kind === "expr") collectIdentSpansInExpr(part.expr, text, out);
      }
      return;
    case "StructLitExpr":
      out.push(expr.nameSpan);
      for (const field of expr.fields) collectIdentSpansInExpr(field.value, text, out);
      if (expr.base !== undefined) collectIdentSpansInExpr(expr.base, text, out);
      return;
    case "TupleExpr":
      for (const elem of expr.elems) collectIdentSpansInExpr(elem, text, out);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      for (const elem of expr.elems) collectIdentSpansInExpr(elem, text, out);
      return;
    case "MapLitExpr":
      for (const entry of expr.entries) {
        collectIdentSpansInExpr(entry.key, text, out);
        collectIdentSpansInExpr(entry.value, text, out);
      }
      return;
    case "BlockExpr":
      collectIdentSpansInBlock(expr, text, out);
      return;
    case "LoopExpr":
      collectIdentSpansInBlock(expr.body, text, out);
      return;
    case "IfExpr":
      if (expr.letPattern !== undefined) collectIdentSpansInPattern(expr.letPattern, out);
      collectIdentSpansInExpr(expr.cond, text, out);
      collectIdentSpansInBlock(expr.thenBranch, text, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") collectIdentSpansInExpr(expr.elseBranch, text, out);
        else collectIdentSpansInBlock(expr.elseBranch, text, out);
      }
      return;
    case "MatchExpr":
      collectIdentSpansInExpr(expr.scrutinee, text, out);
      for (const arm of expr.arms) {
        collectIdentSpansInPattern(arm.pattern, out);
        if (arm.guard !== undefined) collectIdentSpansInExpr(arm.guard, text, out);
        collectIdentSpansInExpr(arm.body, text, out);
      }
      return;
    case "ClosureExpr":
      for (const param of expr.params) out.push(param.nameSpan);
      collectIdentSpansInBlock(expr.body, text, out);
      return;
    default:
      return;
  }
}

/** Pattern bindings an interpolation part introduces, declaration spans only. */
function collectIdentSpansInPattern(pattern: Pattern, out: Span[]): void {
  switch (pattern.kind) {
    case "IdentPat":
      // An IdentPat's span is the name itself: a single-token pattern.
      out.push(pattern.span);
      return;
    case "VariantPat":
      for (const field of pattern.fields) collectIdentSpansInPattern(field, out);
      return;
    case "StructPat":
      for (const field of pattern.fields) collectIdentSpansInPattern(field.pattern, out);
      return;
    case "OrPat":
      for (const alt of pattern.alts) collectIdentSpansInPattern(alt, out);
      return;
    case "AtPat":
      out.push(pattern.nameSpan);
      collectIdentSpansInPattern(pattern.pattern, out);
      return;
    case "SlicePat":
      for (const elem of pattern.prefix) collectIdentSpansInPattern(elem, out);
      if (pattern.rest?.nameSpan !== undefined) out.push(pattern.rest.nameSpan);
      return;
    default:
      return;
  }
}

function collectIdentSpansInBlock(block: BlockExpr, text: string, out: Span[]): void {
  for (const stmt of block.stmts) collectIdentSpansInStmt(stmt, text, out);
  if (block.tail !== undefined) collectIdentSpansInExpr(block.tail, text, out);
}

function collectIdentSpansInStmt(stmt: Stmt, text: string, out: Span[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      collectIdentSpansInExpr(stmt.init, text, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") {
        collectIdentSpansInExpr(stmt.target.object, text, out);
      }
      collectIdentSpansInExpr(stmt.value, text, out);
      return;
    case "WhileStmt":
      if (stmt.letPattern !== undefined) collectIdentSpansInPattern(stmt.letPattern, out);
      collectIdentSpansInExpr(stmt.cond, text, out);
      collectIdentSpansInBlock(stmt.body, text, out);
      return;
    case "ForStmt": {
      const iterable =
        stmt.iterable.kind === "range"
          ? [stmt.iterable.start, stmt.iterable.end]
          : [stmt.iterable.expr];
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        collectIdentSpansInExpr(stmt.second.iterable.expr, text, out);
      }
      for (const part of iterable) collectIdentSpansInExpr(part, text, out);
      collectIdentSpansInBlock(stmt.body, text, out);
      return;
    }
    case "ReturnStmt":
      if (stmt.value !== undefined) collectIdentSpansInExpr(stmt.value, text, out);
      return;
    case "ExprStmt":
      collectIdentSpansInExpr(stmt.expr, text, out);
      return;
    default:
      return;
  }
}

/**
 * Every identifier span inside an interpolation `${...}` part in the module,
 * in source order — the occurrence candidates the token stream cannot offer
 * (see `collectIdentSpansInExpr`). Function and impl-method bodies are the
 * only item shapes that hold expressions.
 */
function collectInterpIdentSpans(module: Module, text: string): Span[] {
  const out: Span[] = [];
  const walkBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) walkStmt(stmt);
    if (block.tail !== undefined) walkExpr(block.tail);
  };
  const walkExpr = (expr: Expr): void => {
    if (expr.kind === "InterpStringExpr") {
      for (const part of expr.parts) {
        if (part.kind === "expr") collectIdentSpansInExpr(part.expr, text, out);
      }
      return;
    }
    // Any other expression shape can hold an interpolated string one level
    // down; mirror collectKindsInExpr's descent to reach it.
    collectIdentSpansInExprShallow(expr, text, walkExpr, walkBlock);
  };
  const walkStmt = (stmt: Stmt): void => {
    switch (stmt.kind) {
      case "LetStmt":
        walkExpr(stmt.init);
        return;
      case "AssignStmt":
        if (stmt.target.kind === "FieldTarget") walkExpr(stmt.target.object);
        walkExpr(stmt.value);
        return;
      case "WhileStmt":
        walkExpr(stmt.cond);
        walkBlock(stmt.body);
        return;
      case "ForStmt": {
        const iterable =
          stmt.iterable.kind === "range"
            ? [stmt.iterable.start, stmt.iterable.end]
            : [stmt.iterable.expr];
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          iterable.push(stmt.second.iterable.expr);
        }
        for (const part of iterable) walkExpr(part);
        walkBlock(stmt.body);
        return;
      }
      case "ReturnStmt":
        if (stmt.value !== undefined) walkExpr(stmt.value);
        return;
      case "ExprStmt":
        walkExpr(stmt.expr);
        return;
      default:
        return;
    }
  };
  for (const item of module.items) {
    if (item.kind === "FnDecl") walkBlock(item.body);
    else if (item.kind === "ImplDecl") {
      for (const method of item.methods) walkBlock(method.body);
    }
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

/**
 * One level of the descent `collectInterpIdentSpans` uses to reach nested
 * interpolated strings: every expression shape that can hold a child
 * expression, recursing through the caller's walkers. Identifier spans
 * themselves are never collected here — outside a part the token stream
 * already has them, and collecting them twice would duplicate edits.
 */
function collectIdentSpansInExprShallow(
  expr: Expr,
  text: string,
  walkExpr: (expr: Expr) => void,
  walkBlock: (block: BlockExpr) => void,
): void {
  switch (expr.kind) {
    case "UnaryExpr":
      walkExpr(expr.operand);
      return;
    case "BinaryExpr":
      walkExpr(expr.left);
      walkExpr(expr.right);
      return;
    case "CallExpr":
      walkExpr(expr.callee);
      for (const arg of expr.args) walkExpr(arg);
      return;
    case "FieldExpr":
      walkExpr(expr.object);
      return;
    case "IndexExpr":
      walkExpr(expr.object);
      walkExpr(expr.index);
      return;
    case "TryExpr":
    case "CastExpr":
      walkExpr(expr.expr);
      return;
    case "StructLitExpr":
      for (const field of expr.fields) walkExpr(field.value);
      if (expr.base !== undefined) walkExpr(expr.base);
      return;
    case "TupleExpr":
      for (const elem of expr.elems) walkExpr(elem);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      for (const elem of expr.elems) walkExpr(elem);
      return;
    case "MapLitExpr":
      for (const entry of expr.entries) {
        walkExpr(entry.key);
        walkExpr(entry.value);
      }
      return;
    case "IfExpr":
      walkExpr(expr.cond);
      walkBlock(expr.thenBranch);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") walkExpr(expr.elseBranch);
        else walkBlock(expr.elseBranch);
      }
      return;
    case "LoopExpr":
      // The loop expression's body is a block like an if's: its statements
      // can hold the interpolated string the scan hunts for.
      walkBlock(expr.body);
      return;
    case "MatchExpr":
      walkExpr(expr.scrutinee);
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) walkExpr(arm.guard);
        walkExpr(arm.body);
      }
      return;
    case "ClosureExpr":
      walkBlock(expr.body);
      return;
    default:
      return;
  }
}

/**
 * The identifier span an interpolation part's sub-expression carries at
 * `offset` — a plain use, a path segment, a struct-literal name — or
 * undefined (literal text between parts, a field name after a dot,
 * punctuation). This is the caret-side twin of `collectIdentSpansInExpr`: the
 * whole literal lexes as one StringLit token, so hover, highlight, rename and
 * definition use this to act on an interpolation use like on any other.
 */
export function interpIdentSpanAt(module: Module, text: string, offset: number): Span | undefined {
  const identAt = (expr: Expr): Span | undefined => {
    if (!spanContainsInclusive(expr.span, offset)) return undefined;
    switch (expr.kind) {
      case "IdentExpr":
        return identSpanAtOffset(expr.span, text, offset);
      case "PathExpr":
        for (const seg of pathSegmentSpans(expr, text)) {
          const found = identSpanAtOffset(seg, text, offset);
          if (found !== undefined) return found;
        }
        return undefined;
      case "FieldExpr":
        if (spanContainsInclusive(expr.fieldSpan, offset)) return undefined;
        return identAt(expr.object);
      case "StructLitExpr":
        if (spanContainsInclusive(expr.nameSpan, offset)) {
          return identSpanAtOffset(expr.nameSpan, text, offset);
        }
        for (const field of expr.fields) {
          if (spanContainsInclusive(field.nameSpan, offset)) return undefined;
          const inValue = identAt(field.value);
          if (inValue !== undefined) return inValue;
        }
        return expr.base !== undefined ? identAt(expr.base) : undefined;
      case "UnaryExpr":
        return identAt(expr.operand);
      case "BinaryExpr":
        return identAt(expr.left) ?? identAt(expr.right);
      case "CallExpr": {
        const inCallee = identAt(expr.callee);
        if (inCallee !== undefined) return inCallee;
        for (const arg of expr.args) {
          const inArg = identAt(arg);
          if (inArg !== undefined) return inArg;
        }
        return undefined;
      }
      case "IndexExpr":
        return identAt(expr.object) ?? identAt(expr.index);
      case "TryExpr":
      case "CastExpr":
        return identAt(expr.expr);
      case "InterpStringExpr":
        for (const part of expr.parts) {
          if (part.kind !== "expr") continue;
          const inPart = identAt(part.expr);
          if (inPart !== undefined) return inPart;
        }
        return undefined;
      case "BlockExpr":
        for (const stmt of expr.stmts) {
          const inStmt = identInStmt(stmt);
          if (inStmt !== undefined) return inStmt;
        }
        return expr.tail !== undefined ? identAt(expr.tail) : undefined;
      case "LoopExpr":
        return identInBlock(expr.body);
      case "IfExpr": {
        const inCond = identAt(expr.cond);
        if (inCond !== undefined) return inCond;
        const inThen = identInBlock(expr.thenBranch);
        if (inThen !== undefined) return inThen;
        if (expr.elseBranch !== undefined) {
          return expr.elseBranch.kind === "IfExpr"
            ? identAt(expr.elseBranch)
            : identInBlock(expr.elseBranch);
        }
        return undefined;
      }
      case "MatchExpr": {
        const inScrutinee = identAt(expr.scrutinee);
        if (inScrutinee !== undefined) return inScrutinee;
        for (const arm of expr.arms) {
          if (!spanContainsInclusive(arm.span, offset)) continue;
          if (arm.guard !== undefined) {
            const inGuard = identAt(arm.guard);
            if (inGuard !== undefined) return inGuard;
          }
          return identAt(arm.body);
        }
        return undefined;
      }
      case "ClosureExpr": {
        for (const param of expr.params) {
          if (spanContainsInclusive(param.nameSpan, offset)) {
            return identSpanAtOffset(param.nameSpan, text, offset);
          }
        }
        return identInBlock(expr.body);
      }
      default:
        return undefined;
      }
  };
  const identInStmt = (stmt: Stmt): Span | undefined => {
    if (!spanContainsInclusive(stmt.span, offset)) return undefined;
    switch (stmt.kind) {
      case "LetStmt":
        return identAt(stmt.init);
      case "AssignStmt":
        if (stmt.target.kind === "FieldTarget") {
          const inObj = identAt(stmt.target.object);
          if (inObj !== undefined) return inObj;
        }
        return identAt(stmt.value);
      case "WhileStmt":
        return identAt(stmt.cond) ?? identInBlock(stmt.body);
      case "ForStmt": {
        const iterable =
          stmt.iterable.kind === "range"
            ? [stmt.iterable.start, stmt.iterable.end]
            : [stmt.iterable.expr];
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          iterable.push(stmt.second.iterable.expr);
        }
        for (const part of iterable) {
          const inPart = identAt(part);
          if (inPart !== undefined) return inPart;
        }
        return identInBlock(stmt.body);
      }
      case "ReturnStmt":
        return stmt.value !== undefined ? identAt(stmt.value) : undefined;
      case "ExprStmt":
        return identAt(stmt.expr);
      default:
        return undefined;
    }
  };
  const identInBlock = (block: BlockExpr): Span | undefined => {
    if (!spanContainsInclusive(block.span, offset)) return undefined;
    for (const stmt of block.stmts) {
      const inStmt = identInStmt(stmt);
      if (inStmt !== undefined) return inStmt;
    }
    return block.tail !== undefined ? identAt(block.tail) : undefined;
  };
  for (const item of module.items) {
    if (item.kind === "FnDecl") {
      const inBody = identInBlock(item.body);
      if (inBody !== undefined) return inBody;
    } else if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        const inBody = identInBlock(method.body);
        if (inBody !== undefined) return inBody;
      }
    }
  }
  return undefined;
}

/**
 * `span` when `offset` sits inside it the way `findTokenAtOffset` places a
 * token: strictly inside, or on the end boundary when nothing can start
 * there — the next character is whitespace, the part's closing `}` or the
 * end of the text, so no punctuation (`p.`'s dot, a call's paren, a struct
 * literal's brace) owns the caret. The punctuation check is what keeps the
 * boundary from naming the identifier a separator follows: outside a string
 * the dot token would win over the identifier's tail, and this mirrors that.
 */
function identSpanAtOffset(span: Span, text: string, offset: number): Span | undefined {
  if (spanContains(span, offset)) return span;
  if (span.end !== offset) return undefined;
  const nextCh = offset < text.length ? text.charCodeAt(offset) : 0;
  if (isIdentCharCode(nextCh)) return undefined;
  // Whitespace, `}` or the end of the text: nothing starts here.
  return nextCh === 0 || nextCh === 32 || nextCh === 9 || nextCh === 10 || nextCh === 125
    ? span
    : undefined;
}

/**
 * What the position renames, or null when it is not on a renamable symbol
 * (whitespace, a string literal outside an interpolation, a keyword, a
 * field, a builtin, a module segment). Pure: reads the analysis tables only.
 */
export function resolveRenameTargetAt(doc: AnalysisDoc, position: LspPosition): RenameTarget | null {
  const offset = positionToOffset(doc.text, position);
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token !== undefined && token.kind === "Ident") {
    const target = resolveIdent(doc, token.span.start, token.text);
    if (target !== null) {
      // The occurrence in the analyzed document the query started from; for an
      // in-document declaration it is the declaration span itself.
      target.siteSpan = token.span;
    }
    return target;
  }
  // Inside an interpolated string the token stream has no identifier: the
  // whole literal is one StringLit. A `${...}` part's sub-expression can
  // still carry an identifier use at the offset; resolve it exactly like a
  // token use (the context and scope walks descend into parts).
  const interp = interpIdentSpanAt(doc.module, doc.text, offset);
  if (interp === undefined) return null;
  const target = resolveIdent(doc, interp.start, doc.text.slice(interp.start, interp.end));
  if (target !== null) {
    target.siteSpan = interp;
  }
  return target;
}

/**
 * Every occurrence of `target` in the document, declaration first position
 * included only when `includeDeclaration`. Each identifier token whose text
 * matches is resolved exactly like the cursor position would be, so an inner
 * binding of the same name is never counted for the shadowed outer one.
 * Occurrences inside interpolation `${...}` parts join the same resolution:
 * the token stream has none of them (a whole interpolated string lexes as one
 * StringLit), so the AST's part expressions supply their identifier spans.
 * Occurrences are returned in source order. Rename and references are
 * user-triggered requests (not per-keystroke), so resolving each of the —
 * typically few — matching candidates against the shared analysis tables is
 * comfortably fast.
 */
export function collectReferences(
  doc: AnalysisDoc,
  target: RenameTarget,
  includeDeclaration: boolean,
): Span[] {
  const found: Span[] = [];
  const consider = (span: Span): void => {
    if (doc.text.slice(span.start, span.end) !== target.name) return;
    // A token that IS the target's declaration span counts by position:
    // the declaration is that span, whether or not the occurrence resolves
    // to a renamable target (a trait method's dyn dispatch sites still name
    // the declaration even where the file-local rename refuses it).
    if (sameSpan(span, target.nameSpan)) {
      if (!includeDeclaration) return;
      found.push(span);
      return;
    }
    const resolved = resolveIdent(doc, span.start, target.name);
    if (resolved === null || !sameSpan(resolved.nameSpan, target.nameSpan)) return;
    found.push(span);
  };
  for (const token of doc.tokens) {
    if (token.kind === "Ident") consider(token.span);
  }
  for (const span of collectInterpIdentSpans(doc.module, doc.text)) {
    consider(span);
  }
  found.sort((a, b) => a.start - b.start);
  return found;
}

/** One occurrence of a project-wide symbol, in its own file's coordinates. */
export interface ProjectReference {
  /** The file's index in `doc.project.modules` (0 is the analyzed document). */
  moduleIndex: number;
  /** The occurrence's span in that module file's own coordinates. */
  span: Span;
  /** True for the declaration itself, false for a use. */
  isDeclaration: boolean;
}

/**
 * The declaration span of the merged top-level name `qualified`
 * (`vec.make`) in module `moduleIndex`'s own merged AST — the nameSpan a
 * rename target for that symbol carries in the merged coordinates
 * `collectProjectReferences` maps back into per-file offsets. The variant
 * form finds the variant's span instead of the enum's. Undefined when the
 * module does not declare it.
 */
export function projectDeclNameSpan(
  modules: readonly ProjectModuleInfo[],
  moduleIndex: number,
  qualified: string,
  variantName?: string,
): Span | undefined {
  const module = modules[moduleIndex];
  if (module === undefined) return undefined;
  for (const item of module.ast.items) {
    if (variantName !== undefined) {
      if (item.kind !== "EnumDecl" || item.name !== qualified) continue;
      const variant = item.variants.find((v) => v.name === variantName);
      if (variant !== undefined) return variant.nameSpan;
      continue;
    }
    if (
      (item.kind === "FnDecl" ||
        item.kind === "ExternDecl" ||
        item.kind === "ConstDecl" ||
        item.kind === "StructDecl" ||
        item.kind === "EnumDecl" ||
        item.kind === "TraitDecl") &&
      item.name === qualified
    ) {
      return item.nameSpan;
    }
  }
  return undefined;
}

/** Whether a merged AST declaration node kind can declare a target of `kind`. */
function declKindMatches(nodeKind: string, kind: RenameTargetKind): boolean {
  if (kind === "fn") return nodeKind === "FnDecl" || nodeKind === "ExternDecl";
  if (kind === "const") return nodeKind === "ConstDecl";
  if (kind === "struct") return nodeKind === "StructDecl";
  if (kind === "enum") return nodeKind === "EnumDecl";
  if (kind === "trait") return nodeKind === "TraitDecl";
  return false;
}

/**
 * Every occurrence of `target` across the project's files, in file order
 * (the analyzed document first, then the imported modules in load order) and
 * source order within a file, with per-file coordinates. A symbol of the
 * analyzed document — a local, or a root-file declaration — is collected
 * there alone: the module law keeps root items unqualified, so no other file
 * can name them. A symbol declared in an imported module is collected
 * through the merged per-module ASTs, where the rewrite has already made
 * every use carry the mangled name — the declaring file's plain spellings
 * and the importing files' `module.name` spellings alike — so identity is
 * exact: no same-name guessing, and a local that shadows a module item never
 * counts (the rewrite leaves shadowed uses unmangled). Occurrences are
 * user-triggered queries, so tokenizing each file once here is comfortably
 * cheap.
 */
export function collectProjectReferences(
  tokenize: AnalysisCompiler["tokenize"],
  doc: AnalysisDoc,
  target: RenameTarget,
  includeDeclaration: boolean,
): ProjectReference[] {
  const docRefs = collectReferences(doc, target, includeDeclaration).map((span) => ({
    moduleIndex: 0,
    span,
    isDeclaration: sameSpan(span, target.nameSpan),
  }));
  const project = doc.project;
  if (target.qualifiedName === undefined || project === undefined) {
    return docRefs;
  }

  // A method target (`qualifiedName` is the checker's mangled fn name) is
  // collected through the checker's own records over the merged program —
  // the call-site map and the fn table name the exact declaration and every
  // site that dispatches to it, in every file the merge carries, with no
  // name-match guessing. The written name at each site is the callee's field
  // span; per-file coordinates come from each span's owning module.
  if (target.kind === "method" && doc.analysis !== undefined) {
    const out: ProjectReference[] = [];
    const push = (span: Span, isDeclaration: boolean): void => {
      const moduleIndex = moduleIndexForSpan(doc, span);
      const base = moduleBaseOf(doc, moduleIndex);
      out.push({
        moduleIndex,
        span: { start: span.start - base, end: span.end - base },
        isDeclaration,
      });
    };
    const decl = doc.analysis.fnDecls.get(target.qualifiedName);
    if (decl !== undefined && includeDeclaration) {
      push(decl.nameSpan, true);
    }
    for (const [call, mangled] of doc.analysis.methodCalls) {
      if (mangled !== target.qualifiedName) continue;
      const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
      if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
      push(callee.fieldSpan, false);
    }
    out.sort((a, b) => a.moduleIndex - b.moduleIndex || a.span.start - b.span.start);
    return out;
  }

  // A trait method is collected through the merged program's own dyn records:
  // every `dyn` dispatch site the merge carries resolves to (trait
  // declaration, method index), and the entries whose resolution names this
  // exact declaration join — node-exact, so a same-named method of another
  // trait never joins. The trait's impls complete the answer: a rename of a
  // trait method must also rename every impl's matching method (requirement
  // matching is by name) and every direct call site of those impl methods,
  // or the renamed project stops compiling. This is the forward half of the
  // coverage law — the analyzed document's whole import closure; the server's
  // reverse walk adds the declaring unit's importers (see
  // `reverseProjectReferences`), and together they cover every dispatch site
  // in the project's known file set.
  if (target.kind === "traitMethod" && doc.analysis !== undefined) {
    const out: ProjectReference[] = [];
    const push = (span: Span, isDeclaration: boolean): void => {
      const moduleIndex = moduleIndexForSpan(doc, span);
      const base = moduleBaseOf(doc, moduleIndex);
      out.push({
        moduleIndex,
        span: { start: span.start - base, end: span.end - base },
        isDeclaration,
      });
    };
    // The declaration the target anchors: its name span back in merged
    // coordinates locates the exact signature node in the merged module.
    const base = moduleBaseOf(doc, target.moduleIndex ?? 0);
    const mergedNameSpan: Span = {
      start: target.nameSpan.start + base,
      end: target.nameSpan.end + base,
    };
    let traitNode: TraitDecl | undefined;
    for (const item of doc.module.items) {
      if (item.kind !== "TraitDecl") continue;
      if (
        item.methods.some(
          (method) =>
            method.nameSpan.start === mergedNameSpan.start &&
            method.nameSpan.end === mergedNameSpan.end,
        )
      ) {
        traitNode = item;
        break;
      }
    }
    if (traitNode !== undefined) {
      if (includeDeclaration) {
        out.push({
          moduleIndex: target.moduleIndex ?? 0,
          span: target.nameSpan,
          isDeclaration: true,
        });
      }
      for (const [call, info] of doc.analysis.dynMethodCalls) {
        const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
        if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
        const trait = findTraitDecl(doc.module, info.traitName);
        if (trait !== traitNode) continue;
        const method = trait.methods[info.methodIndex];
        if (
          method === undefined ||
          method.nameSpan.start !== mergedNameSpan.start ||
          method.nameSpan.end !== mergedNameSpan.end
        ) {
          continue;
        }
        push(callee.fieldSpan, false);
      }
      // The trait's impls: an impl header names the trait the same way a
      // `dyn` type does (the merged spelling), so the resolved trait
      // declaration decides membership — every impl method sharing the trait
      // method's name renames with it, and its resolved call sites ride the
      // methodCalls table exactly like an inherent method's. A generic
      // impl's materialized instance clones keep the original's nameSpan, so
      // the call-site match runs on node identity OR that span — one test
      // covers the original declaration and every instantiation's clone —
      // and the method-value sites (`let f = c.area`) join through the same
      // fnDecls entries: the value's written field span renames with the
      // method or the renamed project stops compiling.
      const implMethods: FnDecl[] = [];
      for (const item of doc.module.items) {
        if (item.kind !== "ImplDecl" || item.traitName === undefined) continue;
        if (findTraitDecl(doc.module, item.traitName) !== traitNode) continue;
        for (const method of item.methods) {
          if (method.name === target.name) implMethods.push(method);
        }
      }
      for (const method of implMethods) {
        push(method.nameSpan, false);
      }
      if (implMethods.length > 0) {
        const renames = new Set<FnDecl>(implMethods);
        const renameSpans = new Set(implMethods.map((method) => method.nameSpan.start));
        const renamesDecl = (declNode: FnDecl | undefined): boolean =>
          declNode !== undefined && (renames.has(declNode) || renameSpans.has(declNode.nameSpan.start));
        for (const [call, mangled] of doc.analysis.methodCalls) {
          if (!renamesDecl(doc.analysis.fnDecls.get(mangled))) continue;
          const callee = call.callee as { kind?: string; fieldSpan?: Span } | undefined;
          if (callee?.kind !== "FieldExpr" || callee.fieldSpan === undefined) continue;
          push(callee.fieldSpan, false);
        }
        for (const [expr, info] of doc.analysis.methodValues) {
          if (!renamesDecl(doc.analysis.fnDecls.get(info.fnName))) continue;
          push(expr.fieldSpan, false);
        }
      }
    }
    out.sort((a, b) => a.moduleIndex - b.moduleIndex || a.span.start - b.span.start);
    return out;
  }

  const qualified = target.qualifiedName;
  const { variantName } = target;
  const out: ProjectReference[] = [];
  for (let moduleIndex = 0; moduleIndex < project.modules.length; moduleIndex++) {
    const module = project.modules[moduleIndex]!;
    const perFile: ProjectReference[] = [];
    // Node spans are composite-source coordinates; the file's own text and
    // tokens are per-file, so every span moves back by the module's base.
    const toLocal = (span: Span): Span => ({
      start: span.start - module.base,
      end: span.end - module.base,
    });
    const tokens = tokenize(module.source).tokens;
    // The Ident token of the written segment inside a node span. Node spans
    // can cover more than the name (type arguments after a NamedType, the
    // payload of a variant pattern, the `dyn` keyword), so the token text
    // decides where the editable name is.
    const identIn = (span: Span, name: string): Span | undefined => {
      const lo = span.start - module.base;
      const hi = span.end - module.base;
      for (const tok of tokens) {
        if (
          tok.kind === "Ident" &&
          tok.text === name &&
          tok.span.start >= lo &&
          tok.span.end <= hi
        ) {
          return tok.span;
        }
      }
      return undefined;
    };
    const push = (span: Span | undefined, isDeclaration: boolean): void => {
      if (span !== undefined) perFile.push({ moduleIndex, span, isDeclaration });
    };

    // Structural walk over the module's merged (mangled) AST. Declaration
    // nodes match by mangled name; every use form the rewrite produces
    // (mangled IdentExpr, qualified NamedType and struct literals, collapsed
    // variant paths, qualified variant patterns, `dyn` and impl trait names,
    // mangled bounds) matches the same way.
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (value === null || typeof value !== "object") return;
      const node = value as Record<string, unknown>;
      if (typeof node.kind !== "string") {
        // Plain data (bound lists, variant entries) holds no occurrences on
        // its own; keep walking so nothing under it is missed.
        for (const child of Object.values(node)) visit(child);
        return;
      }
      switch (node.kind) {
        case "FnDecl":
        case "ExternDecl":
        case "ConstDecl":
        case "StructDecl":
        case "EnumDecl":
        case "TraitDecl": {
          const decl = node as unknown as FnDecl;
          if (target.kind === "trait" && decl.typeParamBounds !== undefined) {
            for (const bound of decl.typeParamBounds) {
              for (const trait of bound.traits) {
                if (trait.name === qualified) {
                  push(identIn(trait.nameSpan, target.name), false);
                }
              }
            }
          }
          if (variantName === undefined) {
            if (declKindMatches(node.kind, target.kind) && decl.name === qualified) {
              const isDecl = moduleIndex === target.moduleIndex;
              if (!isDecl || includeDeclaration) {
                push(toLocal(decl.nameSpan), isDecl);
              }
            }
          } else if (node.kind === "EnumDecl" && decl.name === qualified) {
            const variant = (node as unknown as EnumDecl).variants.find(
              (v) => v.name === variantName,
            );
            if (variant !== undefined) {
              const isDecl = moduleIndex === target.moduleIndex;
              if (!isDecl || includeDeclaration) {
                push(toLocal(variant.nameSpan), isDecl);
              }
            }
          }
          break;
        }
        case "IdentExpr": {
          const expr = node as unknown as { name: string; span: Span };
          // The rewrite collapses both a fn value use and a constant use into
          // the mangled IdentExpr (`vec.make`, `lib.SCALE` — a qualified
          // spelling and the declaring file's bare spelling alike).
          if (
            (target.kind === "fn" || target.kind === "const") &&
            variantName === undefined &&
            expr.name === qualified
          ) {
            push(identIn(expr.span, target.name), false);
          }
          break;
        }
        case "NamedType": {
          const named = node as unknown as { name: string; span: Span };
          if (
            variantName === undefined &&
            (target.kind === "struct" || target.kind === "enum") &&
            named.name === qualified
          ) {
            push(identIn(named.span, target.name), false);
          }
          break;
        }
        case "StructLitExpr": {
          const lit = node as unknown as { name: string; nameSpan: Span };
          if (target.kind === "struct" && variantName === undefined && lit.name === qualified) {
            push(identIn(lit.nameSpan, target.name), false);
          }
          break;
        }
        case "PathExpr": {
          // `vec.Color.Red` as a value collapses to segments
          // [`vec.Color`, `Red`]: the first segment carries the enum.
          const path = node as unknown as { segments: string[]; span: Span };
          if (path.segments.length === 2 && path.segments[0] === qualified) {
            if (target.kind === "enum" && variantName === undefined) {
              push(identIn(path.span, target.name), false);
            } else if (
              target.kind === "variant" &&
              variantName !== undefined &&
              path.segments[1] === variantName
            ) {
              push(identIn(path.span, variantName), false);
            }
          }
          break;
        }
        case "VariantPat": {
          const pat = node as unknown as VariantPat;
          if (pat.enumName === qualified) {
            if (target.kind === "enum" && variantName === undefined) {
              push(identIn(pat.span, target.name), false);
            } else if (
              target.kind === "variant" &&
              variantName !== undefined &&
              pat.variantName === variantName
            ) {
              push(identIn(pat.span, variantName), false);
            }
          }
          break;
        }
        case "DynTypeExpr":
        case "ImplDecl": {
          // `dyn vec.Shape` keeps its qualified trait name; an impl header
          // in any file names the mangled trait the same way.
          const traitName =
            node.kind === "DynTypeExpr"
              ? (node as unknown as { name: string; span: Span }).name
              : (node as unknown as { traitName?: string }).traitName;
          const traitSpan =
            node.kind === "DynTypeExpr"
              ? (node as unknown as { span: Span }).span
              : (node as unknown as { traitNameSpan?: Span }).traitNameSpan;
          if (
            target.kind === "trait" &&
            variantName === undefined &&
            traitName === qualified &&
            traitSpan !== undefined
          ) {
            push(identIn(traitSpan, target.name), false);
          }
          break;
        }
        default:
          break;
      }
      for (const child of Object.values(node)) visit(child);
    };
    visit(module.ast.items);
    perFile.sort((a, b) => a.span.start - b.span.start);
    out.push(...perFile);
  }
  return out;
}

/**
 * The error message for an unusable rename target name, or undefined when
 * `name` is a legal rho identifier that is not a keyword.
 */
export function validateRenameName(name: string): string | undefined {
  if (name.length === 0) return "the new name is empty";
  const firstIsDigit = name.charCodeAt(0) >= 48 && name.charCodeAt(0) <= 57;
  if (firstIsDigit || [...name].some((ch) => !isIdentCharCode(ch.charCodeAt(0)))) {
    return `'${name}' is not a valid identifier`;
  }
  if (RHO_KEYWORDS.includes(name)) return `'${name}' is a reserved keyword`;
  return undefined;
}

/**
 * The text edits that rename every occurrence of `target` to `newName`, in
 * ascending position order (disjoint ranges, ready for a WorkspaceEdit).
 * Empty when the position is not renamable; call `validateRenameName` for
 * the new name first.
 */
export function renameEditsAt(
  doc: AnalysisDoc,
  position: LspPosition,
  newName: string,
): LspTextEdit[] {
  const target = resolveRenameTargetAt(doc, position);
  if (target === null) return [];
  // A trait method's occurrences resolve through the receiver's type — the
  // in-document walk sees this file's dispatch sites, but the impls and the
  // dispatch sites of the other files are exactly what a rename of a trait
  // method must reach, and a file-local edit set cannot prove them. The
  // file-local fix (the naming lint's quick fix) refuses; the project-wide
  // rename is the server's reverse-walk path, not this one.
  if (target.kind === "traitMethod") return [];
  // A resolved analysis's merged module answers an imported name's use with
  // the declaration's composite span (past this file's text): the edits the
  // references collect stay in this file, but the declaration itself is
  // another file's, so renaming here would split the name. Refuse — the same
  // null a name with no target answers with.
  if (target.nameSpan.start >= doc.text.length || target.nameSpan.end > doc.text.length) {
    return [];
  }
  return collectReferences(doc, target, true).map((span) => ({
    range: spanToRange(doc.text, span),
    newText: newName,
  }));
}

// ---------------------------------------------------------------------------
// Document Highlights
// ---------------------------------------------------------------------------

/** LSP `DocumentHighlightKind` values, as the protocol numbers them. */
export const DocumentHighlightKind = {
  Text: 0,
  Read: 1,
  Write: 2,
} as const;

/** One occurrence of the symbol under the cursor, with its access kind. */
export interface DocumentHighlight {
  range: LspRange;
  kind?: number;
}

/**
 * Where a name is provably written or introduced, keyed by span start (name
 * spans never share one). Writes are assignment targets (`x = ` and the whole
 * `+=` family) and `let` declarations' initial bindings. Every other binding
 * introduction — parameters, loop variables, pattern bindings, closure
 * parameters — plus declaration names are neither reads nor writes.
 */
interface OccurrenceKinds {
  writes: Set<number>;
  plainBindings: Set<number>;
  declNames: Set<number>;
}

function collectKindsInPattern(pattern: Pattern, kinds: OccurrenceKinds): void {
  switch (pattern.kind) {
    case "IdentPat":
      kinds.plainBindings.add(pattern.span.start);
      return;
    case "VariantPat":
      for (const field of pattern.fields) collectKindsInPattern(field, kinds);
      return;
    case "StructPat":
      for (const field of pattern.fields) collectKindsInPattern(field.pattern, kinds);
      return;
    case "OrPat":
      for (const alt of pattern.alts) collectKindsInPattern(alt, kinds);
      return;
    case "AtPat":
      kinds.plainBindings.add(pattern.nameSpan.start);
      collectKindsInPattern(pattern.pattern, kinds);
      return;
    case "SlicePat":
      for (const elem of pattern.prefix) collectKindsInPattern(elem, kinds);
      if (pattern.rest?.nameSpan !== undefined) kinds.plainBindings.add(pattern.rest.nameSpan.start);
      return;
    default:
      return;
  }
}

function collectKindsInExpr(expr: Expr, kinds: OccurrenceKinds): void {
  switch (expr.kind) {
    case "UnaryExpr":
      collectKindsInExpr(expr.operand, kinds);
      return;
    case "BinaryExpr":
      collectKindsInExpr(expr.left, kinds);
      collectKindsInExpr(expr.right, kinds);
      return;
    case "CallExpr":
      collectKindsInExpr(expr.callee, kinds);
      for (const arg of expr.args) collectKindsInExpr(arg, kinds);
      return;
    case "FieldExpr":
      collectKindsInExpr(expr.object, kinds);
      return;
    case "TryExpr":
    case "CastExpr":
      collectKindsInExpr(expr.expr, kinds);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") collectKindsInExpr(part.expr, kinds);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) collectKindsInExpr(field.value, kinds);
      if (expr.base !== undefined) collectKindsInExpr(expr.base, kinds);
      return;
    case "BlockExpr":
      collectKindsInBlock(expr, kinds);
      return;
    case "LoopExpr":
      collectKindsInBlock(expr.body, kinds);
      return;
    case "IfExpr":
      if (expr.letPattern !== undefined) collectKindsInPattern(expr.letPattern, kinds);
      collectKindsInExpr(expr.cond, kinds);
      collectKindsInBlock(expr.thenBranch, kinds);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") collectKindsInExpr(expr.elseBranch, kinds);
        else collectKindsInBlock(expr.elseBranch, kinds);
      }
      return;
    case "MatchExpr":
      collectKindsInExpr(expr.scrutinee, kinds);
      for (const arm of expr.arms) {
        collectKindsInPattern(arm.pattern, kinds);
        if (arm.guard !== undefined) collectKindsInExpr(arm.guard, kinds);
        collectKindsInExpr(arm.body, kinds);
      }
      return;
    case "ClosureExpr":
      for (const param of expr.params) kinds.plainBindings.add(param.nameSpan.start);
      collectKindsInBlock(expr.body, kinds);
      return;
    default:
      return;
  }
}

function collectKindsInBlock(block: BlockExpr, kinds: OccurrenceKinds): void {
  for (const stmt of block.stmts) collectKindsInStmt(stmt, kinds);
  if (block.tail !== undefined) collectKindsInExpr(block.tail, kinds);
}

function collectKindsInStmt(stmt: Stmt, kinds: OccurrenceKinds): void {
  switch (stmt.kind) {
    case "LetStmt":
      kinds.writes.add(stmt.nameSpan.start);
      collectKindsInExpr(stmt.init, kinds);
      return;
    case "AssignStmt":
      // A `VarTarget`'s span is the variable name itself; a field target
      // writes the field, so its base object is still just read.
      if (stmt.target.kind === "VarTarget") kinds.writes.add(stmt.target.span.start);
      else collectKindsInExpr(stmt.target.object, kinds);
      collectKindsInExpr(stmt.value, kinds);
      return;
    case "WhileStmt":
      if (stmt.letPattern !== undefined) collectKindsInPattern(stmt.letPattern, kinds);
      collectKindsInExpr(stmt.cond, kinds);
      collectKindsInBlock(stmt.body, kinds);
      return;
    case "ForStmt":
      kinds.plainBindings.add(stmt.nameSpan.start);
      if (stmt.second !== undefined) kinds.plainBindings.add(stmt.second.nameSpan.start);
      if (stmt.iterable.kind === "range") {
        collectKindsInExpr(stmt.iterable.start, kinds);
        collectKindsInExpr(stmt.iterable.end, kinds);
      } else {
        collectKindsInExpr(stmt.iterable.expr, kinds);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        collectKindsInExpr(stmt.second.iterable.expr, kinds);
      }
      collectKindsInBlock(stmt.body, kinds);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) collectKindsInExpr(stmt.value, kinds);
      return;
    case "ExprStmt":
      collectKindsInExpr(stmt.expr, kinds);
      return;
    default:
      return;
  }
}

function collectKindsInFn(fn: FnDecl, kinds: OccurrenceKinds): void {
  for (const param of fn.params) kinds.plainBindings.add(param.nameSpan.start);
  collectKindsInBlock(fn.body, kinds);
}

function occurrenceKindsOf(doc: AnalysisDoc): OccurrenceKinds {
  const kinds: OccurrenceKinds = {
    writes: new Set(),
    plainBindings: new Set(),
    declNames: new Set(),
  };
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
        kinds.declNames.add(item.nameSpan.start);
        collectKindsInFn(item, kinds);
        break;
      case "StructDecl":
        kinds.declNames.add(item.nameSpan.start);
        for (const field of item.fields) kinds.declNames.add(field.nameSpan.start);
        break;
      case "EnumDecl":
        kinds.declNames.add(item.nameSpan.start);
        for (const variant of item.variants) kinds.declNames.add(variant.nameSpan.start);
        break;
      case "TraitDecl":
        kinds.declNames.add(item.nameSpan.start);
        for (const method of item.methods) {
          kinds.declNames.add(method.nameSpan.start);
          for (const param of method.params) kinds.plainBindings.add(param.nameSpan.start);
        }
        break;
      case "ImplDecl":
        for (const method of item.methods) {
          kinds.declNames.add(method.nameSpan.start);
          collectKindsInFn(method, kinds);
        }
        break;
      default:
        break;
    }
  }
  return kinds;
}

/**
 * Every occurrence of the symbol under the cursor, with Read/Write where the
 * analysis can tell them apart: assignment targets and `let` bindings' names
 * are writes (kind Write), plain name uses are reads (kind Read), and
 * introductions the list does not provably cover — parameters, loop and
 * pattern bindings, declaration names of functions and types — carry no kind.
 * Returns [] when the position is not on a highlightable symbol (whitespace,
 * a keyword, a string, a field). Pure: reads the analysis tables only.
 */
export function documentHighlightsAt(doc: AnalysisDoc, position: LspPosition): DocumentHighlight[] {
  const target = resolveRenameTargetAt(doc, position);
  if (target === null) return [];
  const spans = collectReferences(doc, target, true);
  if (spans.length === 0) return [];
  const kinds = occurrenceKindsOf(doc);
  return spans.map((span) => {
    const highlight: DocumentHighlight = { range: spanToRange(doc.text, span) };
    let kind: number | undefined;
    if (kinds.writes.has(span.start)) {
      kind = DocumentHighlightKind.Write;
    } else if (!kinds.plainBindings.has(span.start) && !kinds.declNames.has(span.start)) {
      kind = DocumentHighlightKind.Read;
    }
    if (kind !== undefined) highlight.kind = kind;
    return highlight;
  });
}

// ---------------------------------------------------------------------------
// Semantic Tokens
// ---------------------------------------------------------------------------

/**
 * The semantic token types the server classifies. Kept small on purpose:
 * every entry must be something the token stream plus the analysis tables can
 * name correctly — nothing that would need a guess.
 */
export const SEMANTIC_TOKEN_TYPES: readonly string[] = [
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

/**
 * `declaration` marks the defining occurrence of a symbol; `modification`
 * marks `let mut` bindings (uses included), so a theme can tell a mutable
 * local from an immutable one.
 */
export const SEMANTIC_TOKEN_MODIFIERS: readonly string[] = ["declaration", "modification"];

/** The lexer keyword kinds, colored as keywords. */
const KEYWORD_TOKEN_KINDS: ReadonlySet<string> = new Set([
  "Fn", "Let", "Mut", "Struct", "Enum", "Match", "If", "Else", "While",
  "Loop", "Return", "Break", "Continue", "True", "False", "Pub", "Import",
  "Const", "Trait", "Impl", "For", "As", "Dyn", "Extern",
]);

/** The operator kinds the legend colors; pure punctuation stays untouched. */
const OPERATOR_TOKEN_KINDS: ReadonlySet<string> = new Set([
  "Plus", "Minus", "Star", "StarEq", "Slash", "SlashEq", "Percent", "PercentEq",
  "EqEq", "BangEq", "Lt", "LtEq", "Gt", "GtEq", "AmpAmp", "PipePipe", "Amp",
  "Pipe", "Caret", "Shl", "Shr", "AmpEq", "PipeEq", "CaretEq", "ShlEq",
  "ShrEq", "Bang", "Eq", "PlusEq", "MinusEq", "Arrow", "FatArrow", "Question",
  "DotDot", "DotDotEq", "At",
]);

/** One classified token: absolute offsets and legend indices. */
interface RawSemanticToken {
  start: number;
  end: number;
  typeIndex: number;
  modifierBits: number;
}

type SemanticClassification = { type: string; mods: Set<string> };

function typeIndex(type: string): number {
  const at = SEMANTIC_TOKEN_TYPES.indexOf(type);
  return at === -1 ? 0 : at;
}

function modifierBits(mods: Set<string>): number {
  let bits = 0;
  for (const mod of mods) {
    const at = SEMANTIC_TOKEN_MODIFIERS.indexOf(mod);
    if (at >= 0) bits |= 1 << at;
  }
  return bits;
}

/**
 * The identifier token at `idx` classified, or null to leave it untouched.
 * The decision order runs from the cheapest exact facts outward: declaration
 * keywords, the bracket the name sits in (parameters, fields, variants,
 * destructurings, type parameters), qualified path segments, `.` members, the
 * completion machinery's type/trait position reader, call position, and last
 * the same resolution go-to-definition uses (locals with their binding kind,
 * then top-level declarations). A name none of these can name stays
 * unclassified — honest blank over a wrong color.
 */
function classifyIdentToken(
  doc: AnalysisDoc,
  idx: number,
  open: number[],
  declNames: TopLevelDeclNames,
): SemanticClassification | null {
  const tokens = doc.tokens;
  const tok = tokens[idx]!;
  const prev = idx > 0 ? tokens[idx - 1] : undefined;
  const next = idx + 1 < tokens.length ? tokens[idx + 1] : undefined;
  const word = tok.text;
  const declMods = new Set<string>(["declaration"]);

  // Declaration names introduced by their keyword.
  if (prev !== undefined) {
    switch (prev.kind) {
      case "Fn":
        return { type: "function", mods: declMods };
      case "Struct":
        return { type: "struct", mods: declMods };
      case "Enum":
        return { type: "enum", mods: declMods };
      case "Trait":
        return { type: "interface", mods: declMods };
      case "Let":
        return { type: "variable", mods: declMods };
      case "Const":
        // A top-level constant's own name (`const LIMIT: i32 = 4;`) — a value
        // declaration like a `let`, at module scope.
        return { type: "variable", mods: declMods };
      case "For":
        // A loop variable (`for i in ...`); `impl Trait for Type` is not one.
        if (next !== undefined && next.kind === "Ident" && next.text === "in") {
          return { type: "variable", mods: declMods };
        }
        break;
      default:
        break;
    }
  }

  // `open` is the bracket state over tokens [0, idx), maintained by the
  // caller walking the token stream in order — the same array openBrackets
  // would rebuild here at quadratic cost over a whole-document scan.
  const inner = open[open.length - 1];
  const innerKind = inner !== undefined ? tokens[inner]!.kind : undefined;

  // A type parameter (`fn id[T](...)`); its bounds fall through to the trait
  // context below.
  if (innerKind === "LBracket" && isTypeParamList(tokens, inner!)) {
    if (prev === undefined || (prev.kind !== "Colon" && prev.kind !== "Plus")) {
      return { type: "typeParameter", mods: declMods };
    }
  }

  // Parameters of a fn declaration, trait method or closure. A name that
  // follows its `:` is the parameter's TYPE, not a parameter — that one falls
  // through to the type context below.
  if (innerKind === "LParen" && isParamList(tokens, inner!)) {
    if (prev === undefined || prev.kind !== "Colon") {
      return { type: "parameter", mods: declMods };
    }
  }

  // Destructured bindings: `let (a, b) = t;` and `for (k, v) in m {`.
  if (innerKind === "LParen" && inner! > 0) {
    const beforeOpener = tokens[inner! - 1]!.kind;
    if (beforeOpener === "Let" || beforeOpener === "For") {
      return { type: "variable", mods: declMods };
    }
  }

  // Inside a declaration body's braces: struct fields before their `:`, enum
  // variants anywhere (a payload type sits inside its own parentheses and so
  // reaches the type context below instead).
  if (innerKind === "LBrace") {
    if (opensDeclBody(tokens, inner!, "Struct") && next !== undefined && next.kind === "Colon") {
      return { type: "property", mods: declMods };
    }
    if (opensDeclBody(tokens, inner!, "Enum")) {
      return { type: "enumMember", mods: declMods };
    }
    // A struct literal's punned fields (`P { x, y }`): a bare name at a
    // field slot — opened by the brace or a comma, closed by `,` or `}` —
    // colors exactly like the longhand field name it abbreviates
    // (`P { x: x, y: y }`). The base expression after `..` is no field slot
    // (it opens with the `..` token) and keeps the use classification.
    if (
      isStructLiteralBrace(doc, tokens, inner!) &&
      prev !== undefined &&
      (prev.kind === "LBrace" || prev.kind === "Comma") &&
      next !== undefined &&
      (next.kind === "Comma" || next.kind === "RBrace")
    ) {
      return { type: "property", mods: new Set<string>() };
    }
    // A struct literal's fields: the brace follows the struct's name — plain,
    // generic (`Pair[i32] { ... }`) or module-qualified (`vec.Cell { ... }`).
    if (next !== undefined && next.kind === "Colon" && isStructLiteralBrace(doc, tokens, inner!)) {
      return { type: "property", mods: new Set<string>() };
    }
  }

  // Qualified heads: `mod.item` and `Enum.Variant` (the segment a dot
  // follows). The head of a qualified chain keeps its namespace/enum shape.
  if (next !== undefined && next.kind === "Dot") {
    if (importedModule(doc, word) !== undefined || isProjectModuleName(doc, word)) {
      return { type: "namespace", mods: new Set<string>() };
    }
    if (findEnumDecl(doc.module, word) !== undefined) {
      return { type: "enum", mods: new Set<string>() };
    }
  }
  // A segment after a dot: a chain whose head qualifies (a module's item, an
  // enum's variant) keeps the qualified shape; a plain receiver's member is a
  // method in call form, a field otherwise.
  if (prev !== undefined && prev.kind === "Dot") {
    const classified = classifyQualifiedSegment(doc, tokens, idx);
    if (classified !== null) return classified;
    if (next !== undefined && next.kind === "LParen") {
      return { type: "method", mods: new Set<string>() };
    }
    return { type: "property", mods: new Set<string>() };
  }

  // A call by position: the name directly before its argument list. `f[T](...)`
  // (the turbofish shape) has a bracket in between and falls through.
  if (next !== undefined && next.kind === "LParen") {
    return { type: "function", mods: new Set<string>() };
  }

  // Type, trait and cast positions, read the way completions read them.
  const context = nameContextAt(doc, tok.span.start, open);
  switch (context) {
    case "cast":
      return builtinTypeOf(word) !== undefined ? { type: "type", mods: new Set<string>() } : null;
    case "trait": {
      if (findTraitDecl(doc.module, word) !== undefined) {
        return { type: "interface", mods: new Set<string>() };
      }
      return null;
    }
    case "type":
    case "implTarget":
    case "typeOrTrait": {
      const named = classifyTypeName(doc, word);
      if (named !== null) return { type: named, mods: new Set<string>() };
      if (context === "type" && typeParamsInScope(doc, tok.span.start).includes(word)) {
        return { type: "typeParameter", mods: new Set<string>() };
      }
      return null;
    }
    default:
      break;
  }

  return resolveUseClassification(doc, tok.span.start, word, declNames);
}

/**
 * The identifier before an opener, skipping one balanced `[...]` group
 * (`Pair[i32] {`): the name a struct literal's brace follows, when there is
 * one.
 */
function identBeforeBracketGroup(tokens: Token[], openIdx: number): Token | undefined {
  let at = openIdx - 1;
  if (at >= 0 && tokens[at]!.kind === "RBracket") {
    const open = openerBefore(tokens, at);
    if (open === -1) return undefined;
    at = open - 1;
  }
  return at >= 0 && tokens[at]!.kind === "Ident" ? tokens[at] : undefined;
}

/**
 * Whether the brace at `braceIdx` opens a struct literal: the name before it
 * (type arguments skipped) is a declared struct of this file, or a qualified
 * `mod.Struct` the project tables resolve.
 */
function isStructLiteralBrace(doc: AnalysisDoc, tokens: Token[], braceIdx: number): boolean {
  const name = identBeforeBracketGroup(tokens, braceIdx);
  if (name === undefined) return false;
  const before = braceIdx - 1 >= 0 ? tokens[braceIdx - 1] : undefined;
  if (
    before !== undefined &&
    before.kind === "Ident" &&
    braceIdx - 2 >= 0 &&
    tokens[braceIdx - 2]!.kind === "Dot" &&
    braceIdx - 3 >= 0 &&
    tokens[braceIdx - 3]!.kind === "Ident"
  ) {
    // `vec.Cell { ... }`: resolve through the imported module.
    const qualifier = tokens[braceIdx - 3]!.text;
    const module = importedModule(doc, qualifier);
    const project = doc.project;
    if (module === undefined || project === undefined) return false;
    return project.ctx.lookup(`${qualifier}.${name.text}`)?.kind === "struct";
  }
  return declaredTypeOf(doc, name.text) !== undefined;
}

/** The token type of a declared or builtin type name, or null. */
function classifyTypeName(doc: AnalysisDoc, name: string): string | null {
  if (builtinTypeOf(name) !== undefined) return "type";
  if (findStructDecl(doc.module, name) !== undefined) return "struct";
  if (findEnumDecl(doc.module, name) !== undefined) return "enum";
  if (findTraitDecl(doc.module, name) !== undefined) return "interface";
  return null;
}

/**
 * One segment of a qualified path after a `.`: the item of an imported
 * module (`vec.make`, `vec.Vec3`, `vec.Color.Red`) or the variant of a
 * local enum (`Color.Red`). Names the tables cannot resolve stay null.
 */
function classifyQualifiedSegment(
  doc: AnalysisDoc,
  tokens: Token[],
  idx: number,
): SemanticClassification | null {
  const word = tokens[idx]!.text;
  const segs: string[] = [];
  let at = idx;
  while (at >= 2 && tokens[at - 1]!.kind === "Dot" && tokens[at - 2]!.kind === "Ident") {
    segs.unshift(tokens[at - 2]!.text);
    at -= 2;
  }
  if (segs.length === 0) return null;
  const qualifier = segs[0]!;

  if (segs.length === 1 && findEnumDecl(doc.module, qualifier) !== undefined) {
    // `Color.Red`: the variant of a same-file enum.
    return { type: "enumMember", mods: new Set<string>() };
  }

  const module = importedModule(doc, qualifier);
  if (module === undefined) return null;
  const project = doc.project;
  if (project === undefined) return null;
  // The written qualifier resolves through the import map; the merged tables
  // key items under the module's internal name, which the written head may
  // or may not spell (an alias never does).
  const internalHead = module.name;
  if (segs.length === 1) {
    const qualified = `${internalHead}.${word}`;
    if (project.functions.get(qualified) !== undefined) {
      return { type: "function", mods: new Set<string>() };
    }
    if (project.consts?.get(qualified) !== undefined) {
      return { type: "variable", mods: new Set<string>() };
    }
    const type = project.ctx.lookup(qualified);
    if (type?.kind === "struct") return { type: "struct", mods: new Set<string>() };
    if (type?.kind === "enum") return { type: "enum", mods: new Set<string>() };
    if (findTraitDecl(module.ast, qualified) !== undefined) {
      return { type: "interface", mods: new Set<string>() };
    }
    return null;
  }
  if (segs.length === 2) {
    // `vec.Color.Red`: the variant of the imported enum.
    const type = project.ctx.lookup(`${internalHead}.${segs[1]!}`);
    if (type?.kind === "enum" && type.def.variants.some((v) => v.name === word)) {
      return { type: "enumMember", mods: new Set<string>() };
    }
  }
  return null;
}

/**
 * The module's top-level declaration names, in the lookup order the use
 * classification applies them. Built once per document walk (semantic
 * tokens) so each identifier answers with a set probe instead of a rescan
 * of every item.
 */
interface TopLevelDeclNames {
  fns: Set<string>;
  externs: Set<string>;
  consts: Set<string>;
  structs: Set<string>;
  enums: Set<string>;
  traits: Set<string>;
  variants: Set<string>;
}

function topLevelDeclNames(module: Module): TopLevelDeclNames {
  const names: TopLevelDeclNames = {
    fns: new Set(),
    externs: new Set(),
    consts: new Set(),
    structs: new Set(),
    enums: new Set(),
    traits: new Set(),
    variants: new Set(),
  };
  for (const item of module.items) {
    if (item.kind === "FnDecl") names.fns.add(item.name);
    else if (item.kind === "ExternDecl") names.externs.add(item.name);
    else if (item.kind === "ConstDecl") names.consts.add(item.name);
    else if (item.kind === "StructDecl") names.structs.add(item.name);
    else if (item.kind === "EnumDecl") {
      names.enums.add(item.name);
      for (const variant of item.variants) names.variants.add(variant.name);
    } else if (item.kind === "TraitDecl") names.traits.add(item.name);
  }
  return names;
}

/**
 * The classification of a plain name use: the same resolution go-to-definition
 * runs (AST context, then the lexical scope, then top-level declarations), but
 * a local keeps its binding kind — a parameter is a `parameter`, a mutable
 * `let` a `variable` carrying the `modification` modifier.
 */
function resolveUseClassification(
  doc: AnalysisDoc,
  offset: number,
  word: string,
  declNames: TopLevelDeclNames,
): SemanticClassification | null {
  const ctx = findAstContext(doc.module, offset);
  if (ctx !== undefined) {
    const target = targetFromContext(doc, ctx, word);
    if (target !== null && target !== undefined) {
      const type =
        target.kind === "fn"
          ? "function"
          : target.kind === "struct"
            ? "struct"
            : target.kind === "enum"
              ? "enum"
              : target.kind === "variant"
                ? "enumMember"
                : target.kind === "const"
                  // A constant use is a value read like a local's; the LSP
                  // token model has no separate constant type, so it rides
                  // `variable` (never the `modification` modifier — a
                  // constant cannot be reassigned).
                  ? "variable"
                  : "interface";
      return { type, mods: new Set<string>() };
    }
    // undefined: a plain name use — scope and declarations decide below.
  }

  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    const local = visibleLocalAt(enclosingFn, offset, word, doc.analysis);
    if (local !== undefined) {
      const mods = new Set<string>();
      if (local.nameSpan.start === offset) mods.add("declaration");
      if (local.isMut) mods.add("modification");
      return { type: local.kind === "param" ? "parameter" : "variable", mods };
    }
  }

  // The top-level declaration tables, answered from the name sets the caller
  // built once for the whole token walk (rescanning every item per ident was
  // a second quadratic term over large documents).
  if (declNames.fns.has(word) || declNames.externs.has(word)) {
    return { type: "function", mods: new Set<string>() };
  }
  if (declNames.consts.has(word)) return { type: "variable", mods: new Set<string>() };
  if (declNames.structs.has(word)) return { type: "struct", mods: new Set<string>() };
  if (declNames.enums.has(word)) return { type: "enum", mods: new Set<string>() };
  if (declNames.variants.has(word)) return { type: "enumMember", mods: new Set<string>() };
  if (declNames.traits.has(word)) {
    return { type: "interface", mods: new Set<string>() };
  }
  return null;
}

/**
 * Every semantic token of the document, source order, absolute 0-based
 * lines and UTF-16 columns: keywords, literals, operators and comments from
 * the exact lexer spans; identifiers classified against the analysis tables;
 * the requested document only. The server encodes the deltas per LSP.
 */
export interface SemanticTokenSpan {
  /** 0-based line. */
  line: number;
  /** 0-based UTF-16 column. */
  character: number;
  /** Length in UTF-16 code units. */
  length: number;
  /** Index into `SEMANTIC_TOKEN_TYPES`. */
  typeIndex: number;
  /** Bit set of indices into `SEMANTIC_TOKEN_MODIFIERS`. */
  modifierBits: number;
}

export function semanticTokensOf(doc: AnalysisDoc): SemanticTokenSpan[] {
  const raw: RawSemanticToken[] = [];
  // The visibility-interval index (AST contexts, enclosing functions, local
  // scopes), built once here so every identifier's classification below — and
  // every hover, completion and definition query after — answers from one
  // shared structure instead of a per-position AST walk.
  moduleIndexOf(doc.module);
  // The bracket state over the tokens seen so far, updated in step with the
  // walk (the same rule openBrackets applies) and handed to each
  // identifier's classification — the per-ident prefix rescan was the
  // quadratic term that made a big document's token walk crawl.
  const open: number[] = [];
  // The top-level declaration names, probed per identifier below.
  const declNames = topLevelDeclNames(doc.module);
  for (let i = 0; i < doc.tokens.length; i++) {
    const tok = doc.tokens[i]!;
    if (tok.kind === "Eof") continue;
    let type: string | null = null;
    let mods: Set<string> = new Set<string>();
    if (KEYWORD_TOKEN_KINDS.has(tok.kind)) type = "keyword";
    else if (tok.kind === "IntLit" || tok.kind === "FloatLit") type = "number";
    else if (tok.kind === "StringLit" || tok.kind === "CharLit") type = "string";
    else if (OPERATOR_TOKEN_KINDS.has(tok.kind)) type = "operator";
    else if (tok.kind === "Ident") {
      const classified = classifyIdentToken(doc, i, open, declNames);
      if (classified !== null) {
        type = classified.type;
        mods = classified.mods;
      }
    }
    // The state moves with every token, classified or not: identifiers and
    // keywords open and close nothing, so the update is a no-op for them.
    const opener = OPENER_OF[tok.kind];
    if (opener !== undefined) {
      if (open.length > 0 && doc.tokens[open[open.length - 1]!]!.kind === opener) open.pop();
    } else if (CLOSER_OF[tok.kind] !== undefined) {
      open.push(i);
    }
    if (type === null) continue;
    raw.push({ start: tok.span.start, end: tok.span.end, typeIndex: typeIndex(type), modifierBits: modifierBits(mods) });
  }
  for (const comment of doc.comments) {
    raw.push({ start: comment.start, end: comment.end, typeIndex: typeIndex("comment"), modifierBits: 0 });
  }
  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  // Line starts, for the absolute line/column of each offset.
  const lineStarts: number[] = [0];
  for (let i = 0; i < doc.text.length; i++) {
    if (doc.text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }
  const lineOf = (offset: number): { line: number; character: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: offset - lineStarts[lo]! };
  };

  return raw.map((token) => {
    const start = lineOf(token.start);
    return {
      line: start.line,
      character: start.character,
      length: token.end - token.start,
      typeIndex: token.typeIndex,
      modifierBits: token.modifierBits,
    };
  });
}

// ---------------------------------------------------------------------------
// Selection Ranges
// ---------------------------------------------------------------------------

/** LSP `SelectionRange`: the range plus the range it sits in. */
export interface SelectionRangeEntry {
  range: LspRange;
  parent?: SelectionRangeEntry;
}

/**
 * Every AST node's span, collected by a structural walk (declarations,
 * statements, expressions, patterns, type expressions — every node carrying
 * `kind` and a `span`). The selection spine is built from these.
 */
function collectNodeSpans(items: unknown, out: Span[]): void {
  if (Array.isArray(items)) {
    for (const item of items) collectNodeSpans(item, out);
    return;
  }
  if (items === null || typeof items !== "object") return;
  const node = items as Record<string, unknown>;
  if (
    typeof node.kind === "string" &&
    typeof node.span === "object" &&
    node.span !== null &&
    typeof (node.span as Span).start === "number" &&
    typeof (node.span as Span).end === "number"
  ) {
    out.push(node.span as Span);
  }
  for (const child of Object.values(node)) collectNodeSpans(child, out);
}

/**
 * One selection range chain per position: the token under it, then every AST
 * node containing it (each strictly containing the last), up to the whole
 * document. Positions answer in order.
 */
export function selectionRangesAt(doc: AnalysisDoc, positions: LspPosition[]): SelectionRangeEntry[] {
  const spans: Span[] = [];
  collectNodeSpans(doc.module.items, spans);
  spans.push({ start: 0, end: doc.text.length });

  return positions.map((position) => {
    const offset = positionToOffset(doc.text, position);
    // Innermost first: the token under the caret, then enclosing nodes.
    const chain: Span[] = [];
    const token = findTokenAtOffset(doc.tokens, doc.text, offset);
    if (token !== undefined && token.kind !== "Eof") chain.push(token.span);
    const containing = spans
      .filter((span) => span.start <= offset && offset <= span.end)
      .sort((a, b) => a.start - b.start || b.end - a.end);
    for (let i = containing.length; i-- > 0; ) {
      const span = containing[i]!;
      const last = chain[chain.length - 1];
      if (
        last === undefined ||
        (span.start <= last.start && span.end >= last.end && (span.start < last.start || span.end > last.end))
      ) {
        chain.push(span);
      }
    }
    // Link outward: walk outermost-inward so the innermost entry the caller
    // receives carries a parent chain to every enclosing range.
    let entry: SelectionRangeEntry | undefined;
    for (let i = chain.length; i-- > 0; ) {
      const span = chain[i]!;
      entry = { range: spanToRange(doc.text, span), ...(entry !== undefined ? { parent: entry } : {}) };
    }
    return entry ?? { range: { start: position, end: position } };
  });
}

// ---------------------------------------------------------------------------
// Workspace Symbols
// ---------------------------------------------------------------------------

/** One `workspace/symbol` result, in its file's own coordinates. */
export interface WorkspaceSymbolEntry {
  name: string;
  kind: number;
  containerName?: string;
  /** 0 is the analyzed document; otherwise the index into `project.modules`. */
  moduleIndex: number;
  /** The symbol's range in that file's own text. */
  span: Span;
}

/** Case-insensitive fuzzy subsequence match: every query character in order. */
export function symbolQueryMatches(query: string, name: string): boolean {
  if (query.length === 0) return true;
  const lowerQuery = query.toLowerCase();
  const lowerName = name.toLowerCase();
  let at = 0;
  for (let i = 0; i < lowerQuery.length; i++) {
    const found = lowerName.indexOf(lowerQuery[i]!, at);
    if (found === -1) return false;
    at = found + 1;
  }
  return true;
}

/**
 * Every declaration of the document and — when the project tables are
 * attached — of the imported modules' files, flat with container names
 * (fields, variants and impl methods carry their container). Query matches by
 * fuzzy subsequence; the empty query matches everything. Deduplication is the
 * handler's: two open documents of one project would list a module twice.
 */
export function workspaceSymbolsOf(doc: AnalysisDoc, query: string): WorkspaceSymbolEntry[] {
  const out: WorkspaceSymbolEntry[] = [];
  const add = (
    moduleIndex: number,
    name: string,
    kind: number,
    span: Span,
    containerName?: string,
  ): void => {
    if (name === "<error>" || !symbolQueryMatches(query, name)) return;
    out.push({ name, kind, span, ...(containerName !== undefined ? { containerName } : {}) , moduleIndex });
  };

  for (const item of doc.module.items) {
    // A resolved analysis's merged module carries the imported declarations
    // too (composite spans, qualified names); the project walk below adds
    // each of them in its own file's coordinates — the root-file loop keeps
    // the open file's own.
    if (item.span.start >= doc.text.length) continue;
    switch (item.kind) {
      case "FnDecl":
        add(0, item.name, SymbolKind.Function, item.nameSpan);
        break;
      case "ExternDecl":
        add(0, item.name, SymbolKind.Function, item.nameSpan);
        break;
      case "ConstDecl":
        add(0, item.name, SymbolKind.Constant, item.nameSpan);
        break;
      case "StructDecl":
        add(0, item.name, SymbolKind.Struct, item.nameSpan);
        for (const field of item.fields) add(0, field.name, SymbolKind.Field, field.nameSpan, item.name);
        break;
      case "EnumDecl":
        add(0, item.name, SymbolKind.Enum, item.nameSpan);
        for (const variant of item.variants) {
          add(0, variant.name, SymbolKind.EnumMember, variant.nameSpan, item.name);
        }
        break;
      case "TraitDecl":
        add(0, item.name, SymbolKind.Interface, item.nameSpan);
        for (const method of item.methods) add(0, method.name, SymbolKind.Method, method.nameSpan, item.name);
        break;
      case "ImplDecl": {
        const target = formatTypeExpr(item.targetType);
        if (target === "<error>") break;
        const container = item.traitName !== undefined ? `${item.traitName} for ${target}` : target;
        for (const method of item.methods) add(0, method.name, SymbolKind.Method, method.nameSpan, container);
        break;
      }
      default:
        break;
    }
  }

  const project = doc.project;
  if (project !== undefined) {
    for (let moduleIndex = 1; moduleIndex < project.modules.length; moduleIndex++) {
      const module = project.modules[moduleIndex]!;
      const toLocal = (span: Span): Span => ({
        start: span.start - module.base,
        end: span.end - module.base,
      });
      // The project rewrite mangles each module's top-level names into
      // `module.item`; the display name strips the qualifier.
      const display = (name: string): string => {
        const prefix = `${module.name}.`;
        return name.startsWith(prefix) ? name.slice(prefix.length) : name;
      };
      for (const item of module.ast.items) {
        switch (item.kind) {
          case "FnDecl":
          case "ExternDecl":
            add(moduleIndex, display(item.name), SymbolKind.Function, toLocal(item.nameSpan), module.name);
            break;
          case "StructDecl": {
            const structName = display(item.name);
            add(moduleIndex, structName, SymbolKind.Struct, toLocal(item.nameSpan), module.name);
            for (const field of item.fields) {
              add(moduleIndex, field.name, SymbolKind.Field, toLocal(field.nameSpan), structName);
            }
            break;
          }
          case "EnumDecl": {
            const enumName = display(item.name);
            add(moduleIndex, enumName, SymbolKind.Enum, toLocal(item.nameSpan), module.name);
            for (const variant of item.variants) {
              add(moduleIndex, variant.name, SymbolKind.EnumMember, toLocal(variant.nameSpan), enumName);
            }
            break;
          }
          case "TraitDecl": {
            const traitName = display(item.name);
            add(moduleIndex, traitName, SymbolKind.Interface, toLocal(item.nameSpan), module.name);
            for (const method of item.methods) {
              add(moduleIndex, method.name, SymbolKind.Method, toLocal(method.nameSpan), traitName);
            }
            break;
          }
          case "ImplDecl": {
            const target = formatTypeExpr(item.targetType);
            if (target === "<error>") break;
            const container = item.traitName !== undefined ? `${item.traitName} for ${target}` : target;
            for (const method of item.methods) {
              add(moduleIndex, method.name, SymbolKind.Method, toLocal(method.nameSpan), container);
            }
            break;
          }
          default:
            break;
        }
      }
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// The camelCase lint (W0203, the language server's naming voice)
// ---------------------------------------------------------------------------

/**
 * The camelCase lint (W0203): the language server's WARNING for a declared
 * function, method, parameter or local binding whose name does not start
 * lowercase — `fn Double(...)`, `let Total = ...` — the camelCase half of
 * spec/style.md's naming laws that no checker diagnostic names. The checker's
 * naming lint (W0201) owns the underscore shapes (`text_sub`) and the
 * non-PascalCase type names (`csvPlan`); a name that merely starts uppercase
 * trips neither, so this lint is the missing voice. It is LSP-side analysis
 * over the same parsed AST every query walks — deliberately not a checker
 * diagnostic (naming stays convention in 0.1.x; the checker's error surface
 * stays fixed for the tools that enumerate it) — and every message ends with
 * the checker-shaped trailing `(write '...')` clause carrying the style-guide
 * spelling, so the rename quick fix keys on the message exactly as it does
 * for W0201.
 *
 * Reported once per declaration span, never on uses. The walk mirrors the
 * checker's local-coverage law: function, method and trait-method names,
 * every parameter (`self` excepted), `let` bindings and their destructured
 * names, `for` loop and index variables, closure parameters, and every
 * match-pattern binding (an `IdentPat`, a struct pattern's shorthand and
 * renamed fields, nested tuple and variant fields).
 *
 * Not linted here, each for the reason another owner states: type, trait and
 * enum-member names (W0201's PascalCase law), names carrying an underscore
 * anywhere (W0201's own warning — reporting the same span twice would
 * double-squiggle one declaration), `extern` names (they mirror the host
 * ABI's own spellings, WASI's included), file and module names (the project
 * driver owns module names under E0210), and type parameters (`T`, `K` —
 * PascalCase is their own convention, and they are not values).
 *
 * The allowlist, documented in spec/style.md beside the law it serves:
 * single-letter names of either case (`x`, `i`, `T` as a value — the shape
 * generic parameters train readers to accept), and `self` with the wildcard
 * `_` (the language writes both). Everything else that starts uppercase
 * warns.
 */
export const CAMELCASE_LINT_CODE = "W0203";

/** True for a name the camelCase law accepts: it starts lowercase. */
function isCamelCaseName(name: string): boolean {
  const first = name.charCodeAt(0);
  return first >= 97 && first <= 122;
}

/**
 * The style-guide spelling of a name that broke the camelCase law, the same
 * shape the checker's camelCaseSuggestion spells for its underscore warning:
 * shouting acronym members fold (`CSVParser` -> `csvParser` through
 * `CsvParser`), the first character lowercases (`Total` -> `total`). The
 * underscore word-splitting never applies — the lint skips underscore names,
 * which are W0201's to report.
 */
function camelCaseSpelling(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const ch = name[i]!;
    const prev = name[i - 1];
    const next = name[i + 1];
    const upper = ch >= "A" && ch <= "Z";
    const prevUpper = prev !== undefined && prev >= "A" && prev <= "Z";
    const nextLower = next !== undefined && next >= "a" && next <= "z";
    // The first character always lowercases; every other uppercase folds
    // only when it shouts (follows an uppercase with no lowercase after).
    out += i === 0 || (upper && prevUpper && !nextLower) ? ch.toLowerCase() : ch;
  }
  return out;
}

/** One declaration the lint walks past: the bare name, its span and its law. */
interface LintBinding {
  name: string;
  nameSpan: Span;
  kind: "function" | "local";
}

function lintParams(params: Param[], out: LintBinding[]): void {
  for (const param of params) {
    if (param.isSelf) continue;
    out.push({ name: param.name, nameSpan: param.nameSpan, kind: "local" });
  }
}

function lintFnDecl(fn: FnDecl, out: LintBinding[]): void {
  out.push({ name: fn.name, nameSpan: fn.nameSpan, kind: "function" });
  lintParams(fn.params, out);
  lintBindingsInBlock(fn.body, out);
}

function lintDestructure(pattern: DestructurePattern, out: LintBinding[]): void {
  for (const elem of pattern.elems) {
    if (elem.kind === "name") {
      if (!elem.wildcard) out.push({ name: elem.name, nameSpan: elem.nameSpan, kind: "local" });
    } else {
      lintDestructure(elem.pattern, out);
    }
  }
}

function lintBindingsInPattern(pattern: Pattern, out: LintBinding[]): void {
  switch (pattern.kind) {
    case "IdentPat":
      out.push({ name: pattern.name, nameSpan: pattern.span, kind: "local" });
      return;
    case "TuplePat":
      for (const elem of pattern.elems) lintBindingsInPattern(elem, out);
      return;
    case "VariantPat":
      for (const field of pattern.fields) lintBindingsInPattern(field, out);
      return;
    case "StructPat":
      // The field names name the struct's own fields (uses); the sub-patterns
      // carry the bindings — a shorthand `Point { x, y }` parses to IdentPats.
      for (const field of pattern.fields) lintBindingsInPattern(field.pattern, out);
      return;
    case "OrPat":
      for (const alt of pattern.alts) lintBindingsInPattern(alt, out);
      return;
    case "AtPat":
      out.push({ name: pattern.name, nameSpan: pattern.nameSpan, kind: "local" });
      lintBindingsInPattern(pattern.pattern, out);
      return;
    case "SlicePat":
      for (const elem of pattern.prefix) lintBindingsInPattern(elem, out);
      if (pattern.rest?.name !== undefined && pattern.rest.nameSpan !== undefined) {
        out.push({ name: pattern.rest.name, nameSpan: pattern.rest.nameSpan, kind: "local" });
      }
      return;
    default:
      return; // wildcards, literals, ranges and error patterns bind nothing
  }
}

function lintBindingsInBlock(block: BlockExpr, out: LintBinding[]): void {
  for (const stmt of block.stmts) lintBindingsInStmt(stmt, out);
  if (block.tail !== undefined) lintBindingsInExpr(block.tail, out);
}

function lintBindingsInStmt(stmt: Stmt, out: LintBinding[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      // With a destructuring pattern, `name`/`nameSpan` are the parser's
      // placeholders — the element list is the binding list.
      if (stmt.destructure === undefined) {
        out.push({ name: stmt.name, nameSpan: stmt.nameSpan, kind: "local" });
      } else {
        lintDestructure(stmt.destructure, out);
      }
      lintBindingsInExpr(stmt.init, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") lintBindingsInExpr(stmt.target.object, out);
      else if (stmt.target.kind === "IndexTarget") lintBindingsInExpr(stmt.target.index, out);
      lintBindingsInExpr(stmt.value, out);
      return;
    case "WhileStmt":
      if (stmt.letPattern !== undefined) lintBindingsInPattern(stmt.letPattern, out);
      lintBindingsInExpr(stmt.cond, out);
      lintBindingsInBlock(stmt.body, out);
      return;
    case "ForStmt":
      if (stmt.destructure === undefined) {
        out.push({ name: stmt.name, nameSpan: stmt.nameSpan, kind: "local" });
      } else {
        lintDestructure(stmt.destructure, out);
      }
      if (stmt.indexName !== undefined && stmt.indexNameSpan !== undefined) {
        out.push({ name: stmt.indexName, nameSpan: stmt.indexNameSpan, kind: "local" });
      }
      if (stmt.second !== undefined) {
        out.push({ name: stmt.second.name, nameSpan: stmt.second.nameSpan, kind: "local" });
      }
      if (stmt.iterable.kind === "range") {
        lintBindingsInExpr(stmt.iterable.start, out);
        lintBindingsInExpr(stmt.iterable.end, out);
      } else {
        lintBindingsInExpr(stmt.iterable.expr, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        lintBindingsInExpr(stmt.second.iterable.expr, out);
      }
      lintBindingsInBlock(stmt.body, out);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) lintBindingsInExpr(stmt.value, out);
      return;
    case "ExprStmt":
      lintBindingsInExpr(stmt.expr, out);
      return;
    default:
      return; // break/continue bind nothing
  }
}

function lintBindingsInExpr(expr: Expr, out: LintBinding[]): void {
  switch (expr.kind) {
    case "LoopExpr":
      lintBindingsInBlock(expr.body, out);
      return;
    case "UnaryExpr":
      lintBindingsInExpr(expr.operand, out);
      return;
    case "BinaryExpr":
      lintBindingsInExpr(expr.left, out);
      lintBindingsInExpr(expr.right, out);
      return;
    case "CallExpr":
      lintBindingsInExpr(expr.callee, out);
      for (const arg of expr.args) lintBindingsInExpr(arg, out);
      return;
    case "FieldExpr":
      lintBindingsInExpr(expr.object, out);
      return;
    case "IndexExpr":
      lintBindingsInExpr(expr.object, out);
      lintBindingsInExpr(expr.index, out);
      return;
    case "TryExpr":
    case "CastExpr":
      lintBindingsInExpr(expr.expr, out);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") lintBindingsInExpr(part.expr, out);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) lintBindingsInExpr(field.value, out);
      return;
    case "BlockExpr":
      lintBindingsInBlock(expr, out);
      return;
    case "IfExpr":
      if (expr.letPattern !== undefined) lintBindingsInPattern(expr.letPattern, out);
      lintBindingsInExpr(expr.cond, out);
      lintBindingsInBlock(expr.thenBranch, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") lintBindingsInExpr(expr.elseBranch, out);
        else lintBindingsInBlock(expr.elseBranch, out);
      }
      return;
    case "MatchExpr":
      lintBindingsInExpr(expr.scrutinee, out);
      for (const arm of expr.arms) {
        lintBindingsInPattern(arm.pattern, out);
        if (arm.guard !== undefined) lintBindingsInExpr(arm.guard, out);
        lintBindingsInExpr(arm.body, out);
      }
      return;
    case "ClosureExpr":
      lintParams(expr.params, out);
      lintBindingsInBlock(expr.body, out);
      return;
    default:
      return; // literals, identifiers, paths and the collection literals bind nothing
  }
}

/**
 * The camelCase lint's warnings over the document's own declarations: one
 * WARNING per function, method, parameter or local binding whose name starts
 * uppercase (with the allowlist and the W0201 boundary applied), in source
 * order — ready to append to the checker's own diagnostics.
 */
export function camelCaseLint(doc: AnalysisDoc): Diagnostic[] {
  const bindings: LintBinding[] = [];
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
        lintFnDecl(item, bindings);
        break;
      case "TraitDecl":
        for (const method of item.methods) {
          bindings.push({ name: method.name, nameSpan: method.nameSpan, kind: "function" });
          lintParams(method.params, bindings);
        }
        break;
      case "ImplDecl":
        for (const method of item.methods) lintFnDecl(method, bindings);
        break;
      default:
        break;
    }
  }

  const seen = new Set<number>();
  const diagnostics: Diagnostic[] = [];
  for (const binding of bindings) {
    const bare = binding.name.includes(".")
      ? binding.name.slice(binding.name.lastIndexOf(".") + 1)
      : binding.name;
    if (bare === "<error>" || bare === "self" || bare === "_") continue;
    // An underscore anywhere is W0201's declaration, not this lint's.
    if (bare.includes("_")) continue;
    // The allowlist: single-letter names of either case.
    if (bare.length === 1) continue;
    if (isCamelCaseName(bare)) continue;
    if (seen.has(binding.nameSpan.start)) continue;
    seen.add(binding.nameSpan.start);
    const what = binding.kind === "function" ? "functions and methods" : "locals";
    const suggestion = camelCaseSpelling(bare);
    const write =
      validateRenameName(suggestion) === undefined ? ` (write '${suggestion}')` : "";
    diagnostics.push({
      severity: "warning",
      message: `'${bare}' is not camelCase — ${what} are camelCase per spec/style.md's naming laws${write}`,
      start: binding.nameSpan.start,
      end: binding.nameSpan.end,
      code: CAMELCASE_LINT_CODE,
    });
  }
  diagnostics.sort((a, b) => a.start - b.start);
  return diagnostics;
}

// ---------------------------------------------------------------------------
// Style lints: discarded results (W0204), float equality (W0205) and the
// direct reference cycle (W0206)
// ---------------------------------------------------------------------------

/**
 * The discarded-result lint (W0204): an expression statement that computes a
 * value of a kept type and drops it on the floor — `1 + 2;`, `n;`,
 * `point.name;` — a value no call could hand back later. A statement whose
 * expression is a call (or a `?` unwrap of one) stays silent: acting through
 * side effects and ignoring the return is rho's own idiom (`a.pop();` in a
 * shrink loop), and the analysis cannot know a call's intent. The checker
 * already warns on the `if`-without-else shape (W0200); this lint continues
 * that voice over the other statement shapes, answered from the checker's
 * own `typeOf` table. `error`-typed and unresolved expressions stay silent —
 * a broken program is the checker's voice, not the lint's.
 */
export const DISCARDED_RESULT_LINT_CODE = "W0204";

/**
 * The float-equality lint (W0205): `==` / `!=` between two computed
 * `f32`/`f64` operands — two values rounding built on the way to each other,
 * where exact equality almost never holds. rho's exact comparisons that ARE
 * deliberate stay quiet: a written constant anchors one side (`x == 0.0`,
 * `v == 1.0 / 0.0` — exact by construction), and a self-comparison
 * (`x != x`) is the NaN probe. The warning names an epsilon comparison and
 * offers no quick fix — the right epsilon (or the deliberate exact spelling)
 * is the program's own decision, not the editor's.
 */
export const FLOAT_EQUALITY_LINT_CODE = "W0205";

/**
 * The reference-cycle lint (W0206): an assignment or push that stores an
 * object into a slot of itself — `a.next = Option.Some(a);`,
 * `a.kids.push(a);` — the one self-reference the language can check at the
 * write. Reference counting cannot free a cycle (no cycle collector; the
 * shape is pinned leaking through the real pipeline: the objects stay
 * counted live forever), so the write is a defect every time. rho's
 * legitimate shapes stay quiet, each for a stated reason: a chain step
 * (`a.next = Option.Some(b)`) stores another object and frees normally; a
 * field write-back (`r.acc = r.acc | bit`) only reads the receiver; the
 * weak spelling (`a.next = Option.Some(Weak.new(a))`) observes without
 * keeping alive; and a self-referential TYPE definition (a `Tree` enum with
 * `Fork(Tree[T], Tree[T])`, a `Json.Arr(Array[Json])` payload) cannot tie
 * a knot without one of these mutating stores, so the type shape itself is
 * nobody's defect — the corpus's recursive types are exactly such value
 * trees. A call to a plain function or method stays silent too: it could
 * transform its argument, and a lint that guesses would cry wolf. The
 * two-step mutual cycle (`a.next = Some(b); b.next = Some(a);`) needs
 * cross-statement flow the lint does not attempt — the host's exit-time
 * leak check remains its detector. The warning names `Weak.new`/`.upgrade()`
 * cross-statement flow the lint does not attempt — README's exit-time leak
 * check remains its detector. The warning names `Weak.new`/`.upgrade()`
 * because breaking the cycle with a weak reference is the documented
 * remedy, and offers no quick fix — which side turns weak is the
 * program's own decision.
 */
export const CYCLE_LINT_CODE = "W0206";

/**
 * The lint codes the language server allocates, in order. The compiler's
 * warning block ends at W0202; the server's lint voice starts at W0203 and
 * continues append-only — no gap, no re-use (spec/style.md's allocation law;
 * pinned by the lsp test suites).
 */
export const LSP_LINT_CODES: readonly string[] = [
  CAMELCASE_LINT_CODE,
  DISCARDED_RESULT_LINT_CODE,
  FLOAT_EQUALITY_LINT_CODE,
  CYCLE_LINT_CODE,
];

/** True for a code the language server's lint voice allocated (not the checker's). */
export function isLintDiagnostic(code: string | undefined): boolean {
  return code !== undefined && (LSP_LINT_CODES as readonly string[]).includes(code);
}

/** True when `t` is the `unit` type: the value an expression statement may drop. */
function isUnitType(t: RhoType): boolean {
  return t.kind === "prim" && t.name === "unit";
}

/** True when `t` is a `f32`/`f64`: the operand shape float equality warns on. */
function isFloatType(t: RhoType): boolean {
  return t.kind === "prim" && (t.name === "f32" || t.name === "f64");
}

/**
 * Every lint warning over the document, source order, ready to append after
 * the checker's diagnostics. The camelCase lint answers on the AST alone;
 * the type-reading lints run only when the checker's tables are present
 * (the parse fallback leaves the doc without `analysis`, and those lints
 * stay silent rather than guess).
 */
function lintWarnings(doc: AnalysisDoc): Diagnostic[] {
  const diagnostics = camelCaseLint(doc);
  if (doc.analysis !== undefined) {
    diagnostics.push(...styleLints(doc));
  }
  diagnostics.sort((a, b) => a.start - b.start);
  return diagnostics;
}

/**
 * The type-reading lints over the whole module, source order: one combined
 * walk over statements and expressions (the same shape the camelCase
 * binding walk uses), reading types only from the checker's own `typeOf`
 * table — no inference, no guesses, one Map lookup per site.
 */
function styleLints(doc: AnalysisDoc): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
        lintBlock(item.body, doc, diagnostics);
        break;
      case "ImplDecl":
        for (const method of item.methods) lintBlock(method.body, doc, diagnostics);
        break;
      default:
        break; // structs, enums, imports, traits (sigs only) and externs carry no statements
    }
  }
  diagnostics.sort((a, b) => a.start - b.start);
  return diagnostics;
}

/** The statements and tail expression of one block, in walk order. */
function lintBlock(block: BlockExpr, doc: AnalysisDoc, out: Diagnostic[]): void {
  for (const stmt of block.stmts) lintStmt(stmt, doc, out);
  if (block.tail !== undefined) lintExpr(block.tail, doc, out);
}

function lintStmt(stmt: Stmt, doc: AnalysisDoc, out: Diagnostic[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      lintExpr(stmt.init, doc, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") lintExpr(stmt.target.object, doc, out);
      else if (stmt.target.kind === "IndexTarget") {
        lintExpr(stmt.target.object, doc, out);
        lintExpr(stmt.target.index, doc, out);
      }
      lintExpr(stmt.value, doc, out);
      lintCycleAssignment(stmt, doc, out);
      return;
    case "WhileStmt":
      lintExpr(stmt.cond, doc, out);
      lintBlock(stmt.body, doc, out);
      return;
    case "ForStmt":
      if (stmt.iterable.kind === "range") {
        lintExpr(stmt.iterable.start, doc, out);
        lintExpr(stmt.iterable.end, doc, out);
      } else {
        lintExpr(stmt.iterable.expr, doc, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        lintExpr(stmt.second.iterable.expr, doc, out);
      }
      lintBlock(stmt.body, doc, out);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) lintExpr(stmt.value, doc, out);
      return;
    case "ExprStmt":
      lintExpr(stmt.expr, doc, out);
      lintDiscardedResult(stmt, doc, out);
      return;
    default:
      return; // break/continue carry no expressions
  }
}

function lintExpr(expr: Expr, doc: AnalysisDoc, out: Diagnostic[]): void {
  switch (expr.kind) {
    case "UnaryExpr":
      lintExpr(expr.operand, doc, out);
      return;
    case "BinaryExpr":
      lintExpr(expr.left, doc, out);
      lintExpr(expr.right, doc, out);
      lintFloatEquality(expr, doc, out);
      return;
    case "CallExpr":
      lintExpr(expr.callee, doc, out);
      for (const arg of expr.args) lintExpr(arg, doc, out);
      lintCyclePush(expr, doc, out);
      return;
    case "FieldExpr":
      lintExpr(expr.object, doc, out);
      return;
    case "IndexExpr":
      lintExpr(expr.object, doc, out);
      lintExpr(expr.index, doc, out);
      return;
    case "TryExpr":
    case "CastExpr":
      lintExpr(expr.expr, doc, out);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") lintExpr(part.expr, doc, out);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) lintExpr(field.value, doc, out);
      return;
    case "BlockExpr":
      lintBlock(expr, doc, out);
      return;
    case "IfExpr":
      lintExpr(expr.cond, doc, out);
      lintBlock(expr.thenBranch, doc, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") lintExpr(expr.elseBranch, doc, out);
        else lintBlock(expr.elseBranch, doc, out);
      }
      return;
    case "MatchExpr":
      lintExpr(expr.scrutinee, doc, out);
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) lintExpr(arm.guard, doc, out);
        lintExpr(arm.body, doc, out);
      }
      return;
    case "LoopExpr":
      lintBlock(expr.body, doc, out);
      return;
    case "ClosureExpr":
      lintBlock(expr.body, doc, out);
      return;
    default:
      return; // literals, identifiers, paths and the collection literals hold no subexpressions
  }
}

/**
 * The discarded-result warning for one expression statement, when its value
 * is a kept type and the shape is not a call (or a `?` unwrap of one) —
 * see `DISCARDED_RESULT_LINT_CODE` for the law and its call idiom boundary.
 */
function lintDiscardedResult(stmt: ExprStmt, doc: AnalysisDoc, out: Diagnostic[]): void {
  switch (stmt.expr.kind) {
    case "CallExpr":
    case "TryExpr": // a call's result is the caller's to ignore (the pop idiom)
      return;
    case "IntLitExpr":
    case "FloatLitExpr":
    case "BoolLitExpr":
    case "CharLitExpr":
    case "StringLitExpr":
    case "UnitLitExpr":
      // A bare constant statement (`0;`) computes nothing and reads nothing:
      // a no-op filler body, not a discarded value.
      return;
    default:
      break;
  }
  const type = doc.analysis?.typeOf.get(stmt.expr);
  if (type === undefined || type.kind === "error" || isUnitType(type)) return;
  const span = stmt.expr.span;
  out.push({
    severity: "warning",
    message:
      `this statement's value of type '${formatRhoType(type)}' is discarded — ` +
      "no call produced it, so nothing else can read it (assign it, " +
      "'let _ = ...;', if the discard is deliberate)",
    start: span.start,
    end: span.end,
    code: DISCARDED_RESULT_LINT_CODE,
  });
}

/** The float-equality warning for one binary comparison, when an operand is a float. */
function lintFloatEquality(expr: BinaryExpr, doc: AnalysisDoc, out: Diagnostic[]): void {
  if (expr.op !== "==" && expr.op !== "!=") return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  const left = analysis.typeOf.get(expr.left);
  const right = analysis.typeOf.get(expr.right);
  const isFloat = (t: RhoType | undefined): boolean => t !== undefined && isFloatType(t);
  if (!isFloat(left) && !isFloat(right)) return;
  // The deliberate shapes stay quiet: one side a written constant (exact by
  // construction), or both sides the same name (the NaN probe `x != x`).
  if (isLiteralAnchored(expr.left) || isLiteralAnchored(expr.right)) return;
  if (isSameName(expr.left, expr.right)) return;
  const operand = isFloat(left) ? left! : right!;
  const opSpan = operatorSpan(doc.tokens, expr.left.span.end, expr.right.span.start, expr.op);
  const span = opSpan ?? expr.span;
  out.push({
    severity: "warning",
    message:
      `'${expr.op}' on computed '${formatRhoType(operand)}' operands compares floats exactly — ` +
      "rounding makes it almost never hold; compare with an epsilon " +
      "(e.g. '(a - b).abs() < eps'), or anchor one side to a written " +
      "constant if the exact comparison is intended",
    start: span.start,
    end: span.end,
    code: FLOAT_EQUALITY_LINT_CODE,
  });
}

/**
 * True when the expression is a written constant: every leaf is a numeric
 * literal (`0.0`, `1.0 / 0.0`, `0.0 - 0.5`, `-1.0`) — exact by construction,
 * the spelling rho's exactness code uses to state intent. Anything that
 * reads a value (a name, a field, an index, a call) is computed.
 */
function isLiteralAnchored(expr: Expr): boolean {
  switch (expr.kind) {
    case "FloatLitExpr":
    case "IntLitExpr":
      return true;
    case "UnaryExpr":
      return isLiteralAnchored(expr.operand);
    case "BinaryExpr":
      return isLiteralAnchored(expr.left) && isLiteralAnchored(expr.right);
    default:
      return false;
  }
}

/** True when both sides are the same plain name: `x != x`, the NaN probe. */
function isSameName(left: Expr, right: Expr): boolean {
  return left.kind === "IdentExpr" && right.kind === "IdentExpr" && left.name === right.name;
}

/**
 * The root identifier of a place expression: `a`, `a.next` and `a.kids[i]`
 * all root to `a`. Null when the chain starts anywhere but a plain name
 * (`f(x).kids`) — the lint answers only on traceable local receivers, since
 * a name written at one site is one binding and therefore one object.
 */
function rootIdent(expr: Expr): IdentExpr | null {
  switch (expr.kind) {
    case "IdentExpr":
      return expr;
    case "FieldExpr":
    case "IndexExpr":
      return rootIdent(expr.object);
    default:
      return null;
  }
}

/**
 * True when `t`'s shape can hold a reference to a value of struct `def`:
 * the struct itself, or an aggregate wrapping it (an enum payload, an array
 * element, a map key or value, a set element, a fn capture). A `weak` slot
 * breaks the chain — it observes without keeping alive — so `Weak[...]`
 * contains nothing, and the plain primitives, `Bytes` and `dyn` never do.
 *
 * The walk's `seen` set holds the type objects already being walked above:
 * the checker interns every type, so a recursive shape revisits the very
 * same object (`Json.Arr(Array[Json])`, `Tree[i32]`'s `Fork(Tree[i32], …)`)
 * and bottoms out there, while a genuinely deeper nesting
 * (`Option[Option[Node]]`) is a different object each level and walks on.
 */
function typeContainsStructDef(t: RhoType | undefined, def: StructDef, seen: Set<RhoType>): boolean {
  if (t === undefined || seen.has(t)) return false;
  switch (t.kind) {
    case "struct":
      if (t.def === def) return true;
      seen.add(t);
      return t.def.fields.some((f) => typeContainsStructDef(f.type, def, seen));
    case "enum":
      seen.add(t);
      return t.def.variants.some((v) => v.slots.some((s) => typeContainsStructDef(s.type, def, seen)));
    case "array":
      seen.add(t);
      return typeContainsStructDef(t.elem, def, seen);
    case "map":
      seen.add(t);
      return typeContainsStructDef(t.key, def, seen) || typeContainsStructDef(t.val, def, seen);
    case "set":
      seen.add(t);
      return typeContainsStructDef(t.elem, def, seen);
    case "fn":
      seen.add(t);
      return t.params.some((p) => typeContainsStructDef(p, def, seen)) || typeContainsStructDef(t.ret, def, seen);
    case "weak":
    case "dyn":
    case "prim":
    case "bytes":
    case "error":
      return false;
  }
}

/**
 * True when `value` hands the object `name` over unchanged: the name
 * itself, or wrapped in a constructor or literal that stores its parts as
 * they are (`Option.Some(a)`, `Pair { first: a }`, `[a]`, `(a, b)`). A
 * call to a plain function or method transforms its argument, so nothing
 * else counts — the lint stays silent rather than guess (a missed cycle is
 * the leak check's business; a wrong one is the lint's own failure).
 */
function carriesValue(value: Expr, name: string, typeOf: Map<Expr, RhoType>): boolean {
  switch (value.kind) {
    case "IdentExpr":
      return value.name === name;
    case "CallExpr": {
      // An enum constructor stores its payloads unchanged (`Option.Some(a)`).
      const t = typeOf.get(value);
      return t !== undefined && t.kind === "enum" && value.args.some((a) => carriesValue(a, name, typeOf));
    }
    case "StructLitExpr":
      return value.fields.some((f) => carriesValue(f.value, name, typeOf));
    case "TupleExpr":
    case "ArrayLitExpr":
    case "SetLitExpr":
      return value.elems.some((elem) => carriesValue(elem, name, typeOf));
    case "MapLitExpr":
      return value.entries.some((en) => carriesValue(en.key, name, typeOf) || carriesValue(en.value, name, typeOf));
    default:
      return false;
  }
}

/** The cycle warning's message: the shape, the law, the remedy. */
function cycleMessage(what: string, name: string): string {
  return (
    `this ${what} stores '${name}' inside itself — a reference cycle: ` +
    "reference counting cannot free it, so the objects stay live forever " +
    `(break the cycle: store 'Weak.new(${name})' instead and read it back ` +
    "with '.upgrade()', or remove the self-reference)"
  );
}

/**
 * The reference-cycle warning for one assignment, when the place's root is
 * a struct-typed local and the stored value is that same object (possibly
 * wrapped in a constructor or literal that stores it unchanged) — see
 * `CYCLE_LINT_CODE` for the law and its quiet shapes.
 */
function lintCycleAssignment(stmt: AssignStmt, doc: AnalysisDoc, out: Diagnostic[]): void {
  if (stmt.op !== "=") return; // a compound assignment stores the operator impl's result, not the written value
  if (stmt.target.kind !== "FieldTarget" && stmt.target.kind !== "IndexTarget") return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  const root = rootIdent(stmt.target.object);
  if (root === null) return;
  const rootType = analysis.typeOf.get(root);
  if (rootType === undefined || rootType.kind !== "struct") return;
  if (!typeContainsStructDef(analysis.typeOf.get(stmt.value), rootType.def, new Set<RhoType>())) return;
  if (!carriesValue(stmt.value, root.name, analysis.typeOf)) return;
  out.push({
    severity: "warning",
    message: cycleMessage("assignment", root.name),
    start: stmt.span.start,
    end: stmt.span.end,
    code: CYCLE_LINT_CODE,
  });
}

/**
 * The reference-cycle warning for one `push`, when the call is the builtin
 * array/bytes push (the method that stores its argument in the receiver's
 * buffer), the receiver roots to a struct-typed local, and an argument is
 * that same object — `a.kids.push(a)`. A user-defined `push` method could
 * ignore its argument, so only the builtin's store semantics count.
 */
function lintCyclePush(expr: CallExpr, doc: AnalysisDoc, out: Diagnostic[]): void {
  const callee = expr.callee;
  if (callee.kind !== "FieldExpr" || callee.field !== "push") return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  const builtin = analysis.builtinCalls.get(expr);
  if (builtin === undefined || (builtin.kind !== "array_push" && builtin.kind !== "bytes_push")) return;
  const root = rootIdent(callee.object);
  if (root === null) return;
  const rootType = analysis.typeOf.get(root);
  if (rootType === undefined || rootType.kind !== "struct") return;
  for (const arg of expr.args) {
    if (!typeContainsStructDef(analysis.typeOf.get(arg), rootType.def, new Set<RhoType>())) continue;
    if (!carriesValue(arg, root.name, analysis.typeOf)) continue;
    out.push({
      severity: "warning",
      message: cycleMessage("push", root.name),
      start: expr.span.start,
      end: expr.span.end,
      code: CYCLE_LINT_CODE,
    });
    return; // one warning per call, however many arguments carry the object
  }
}

/**
 * The operator token between two expressions' spans, by a binary search into
 * the token stream and a bounded forward scan — the region between the
 * operands is a handful of tokens. Null when the operator cannot be located
 * (the caller widens to the whole binary expression's span).
 */
function operatorSpan(tokens: Token[], from: number, to: number, op: string): Span | null {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid]!.span.end <= from) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < tokens.length && tokens[i]!.span.start < to; i++) {
    const tok = tokens[i]!;
    if (tok.text === op) return tok.span;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Inlay Hints
// ---------------------------------------------------------------------------

/** LSP InlayHintKind: the Type kind (a `: T` label after a binding's name). */
export const INLAY_HINT_KIND_TYPE = 1;

/** One editor hint printed into the source's gaps: a position, a label, a kind. */
export interface InlayHint {
  /** 0-based line. */
  line: number;
  /** 0-based UTF-16 column. */
  character: number;
  /** The hint's text, spelled the way the source would write it (`: i32`). */
  label: string;
  /** Index per LSP's InlayHintKind (1 = Type). */
  kind: number;
  /** Whether a space goes before the label (true for the parameter-name shape `name:`). */
  paddingLeft: boolean;
  /** Whether a space goes after the label. */
  paddingRight: boolean;
}

/** LSP InlayHintParams: the document and the range the editor asks about. */
export interface InlayHintParams {
  textDocument: { uri: string };
  range?: LspRange;
}

/**
 * The inferred-type hints over the document's `let` bindings: every plain
 * `let x = init;` without a written annotation gets `: T` printed after the
 * binding's name — the type the checker's own `typeOf`/`localTypes` tables
 * resolved, never a guess. Annotated lets, deferred declarations and
 * destructurings already carry their shape in the source; error-typed
 * initializers (a broken program) stay silent — hints never lie over a
 * program the checker could not resolve. Textedit-free: the hint is a
 * decoration, the source keeps every byte of it.
 */
export function inlayHintsOf(doc: AnalysisDoc, params?: InlayHintParams): InlayHint[] {
  const analysis = doc.analysis;
  if (analysis === undefined) return [];
  const hints: InlayHint[] = [];
  collectInlayHints(doc.module, doc, hints);
  // A resolved analysis's merged module walks imported declarations too;
  // their positions are composite offsets past this file's last line. The
  // hints this file's editor shows are the ones inside its own text.
  const lastLine = doc.text.split("\n").length - 1;
  const visible = hints.filter((hint) => hint.line <= lastLine);
  visible.sort((a, b) => a.line - b.line || a.character - b.character);
  if (params?.range === undefined) return visible;
  const range = params.range;
  const inRange = (hint: InlayHint): boolean => {
    const startLine = range.start.line;
    const endLine = range.end.line;
    if (startLine === endLine) {
      return (
        hint.line === startLine &&
        hint.character >= range.start.character &&
        hint.character <= range.end.character
      );
    }
    if (hint.line === startLine) return hint.character >= range.start.character;
    if (hint.line === endLine) return hint.character <= range.end.character;
    return hint.line > startLine && hint.line < endLine;
  };
  return visible.filter(inRange);
}

/** Walk one module's declarations, collecting let-type hints in source order. */
function collectInlayHints(module: Module, doc: AnalysisDoc, out: InlayHint[]): void {
  for (const item of module.items) {
    switch (item.kind) {
      case "FnDecl":
        hintBlockLets(item.body, doc, out);
        break;
      case "ImplDecl":
        for (const method of item.methods) hintBlockLets(method.body, doc, out);
        break;
      default:
        break;
    }
  }
}

function hintBlockLets(block: BlockExpr, doc: AnalysisDoc, out: InlayHint[]): void {
  for (const stmt of block.stmts) {
    if (stmt.kind === "LetStmt") {
      hintLet(stmt, doc, out);
      hintExprAll(stmt.init, doc, out);
    } else if (stmt.kind === "ExprStmt") {
      hintExprAll(stmt.expr, doc, out);
    } else if (stmt.kind === "AssignStmt") {
      hintExprAll(stmt.value, doc, out);
    } else if (stmt.kind === "WhileStmt") {
      hintExprAll(stmt.cond, doc, out);
      hintBlockLets(stmt.body, doc, out);
    } else if (stmt.kind === "ForStmt") {
      if (stmt.iterable.kind === "range") {
        hintExprAll(stmt.iterable.start, doc, out);
        hintExprAll(stmt.iterable.end, doc, out);
      } else {
        hintExprAll(stmt.iterable.expr, doc, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        hintExprAll(stmt.second.iterable.expr, doc, out);
      }
      hintBlockLets(stmt.body, doc, out);
    } else if (stmt.kind === "ReturnStmt" && stmt.value !== undefined) {
      hintExprAll(stmt.value, doc, out);
    }
  }
  if (block.tail !== undefined) hintExprAll(block.tail, doc, out);
}

/** The let-type hint for one binding, when it infers a nameable type. */
function hintLet(stmt: LetStmt, doc: AnalysisDoc, out: InlayHint[]): void {
  if (stmt.destructure !== undefined || stmt.type !== undefined || stmt.deferred === true) return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  // The checker's own declared type for the binding — the same answer the
  // checker recorded when it resolved the initializer.
  const type = analysis.localTypes.get(stmt);
  if (type === undefined || type.kind === "error") return;
  // A zero-width range at the name's end: 0-based coordinates like every
  // other LSP surface here (lineColAt is the playground's 1-based twin).
  const at = spanToRange(doc.text, { start: stmt.nameSpan.end, end: stmt.nameSpan.end });
  out.push({
    line: at.start.line,
    character: at.start.character,
    label: `: ${formatRhoType(type)}`,
    kind: INLAY_HINT_KIND_TYPE,
    paddingLeft: false,
    paddingRight: false,
  });
}

/** Hints under every expression of a tree — the sub-expressions a let can hide in. */
function hintExprAll(expr: Expr, doc: AnalysisDoc, out: InlayHint[]): void {
  if (expr.kind === "BlockExpr") {
    hintBlockLets(expr, doc, out);
    return;
  }
  if (expr.kind === "ClosureExpr") {
    hintBlockLets(expr.body, doc, out);
    return;
  }
  if (expr.kind === "IfExpr") {
    hintExprAll(expr.cond, doc, out);
    hintBlockLets(expr.thenBranch, doc, out);
    if (expr.elseBranch !== undefined) {
      if (expr.elseBranch.kind === "IfExpr") hintExprAll(expr.elseBranch, doc, out);
      else hintBlockLets(expr.elseBranch, doc, out);
    }
    return;
  }
  if (expr.kind === "MatchExpr") {
    hintExprAll(expr.scrutinee, doc, out);
    for (const arm of expr.arms) {
      if (arm.guard !== undefined) hintExprAll(arm.guard, doc, out);
      hintExprAll(arm.body, doc, out);
    }
    return;
  }
  // Leaf and intermediate expressions cannot hold a `let`; the walk stops here.
}

// ---------------------------------------------------------------------------
// Quick Fixes (code actions)
// ---------------------------------------------------------------------------

/** One mechanical fix: an edit over an exact span plus its diagnostic. */
export interface QuickFix {
  title: string;
  kind: "quickfix";
  diagnostic: LspDiagnostic;
  /** The main edit: the removal, the rename, or the import line's insertion. */
  edit: LspTextEdit;
  /**
   * Additional edits of the same fix, over spans of the same document: the
   * missing-import fix qualifies the unknown name's use site
   * (`triple(n)` -> `helper.triple(n)`) beside inserting the import, since
   * an import only makes a name reachable through its module.
   */
  extraEdits?: LspTextEdit[];
}

/** The marker the checker's targeted type-arguments hint carries. */
const TURBOFISH_MESSAGE_MARKER = "explicit type argument";
/**
 * The unknown-name diagnostics a rename suggestion can repair. The compiler
 * may append its own did-you-mean clause to the same diagnostic (the
 * checker's suggestion over its candidate pool); the fix still computes the
 * candidate over the LSP's own pool, so the clause is accepted and ignored —
 * the two laws agree closely enough that either naming the neighbor is the
 * same repair.
 */
const UNKNOWN_NAME_MESSAGE =
  /^(?:undefined variable|undefined function|unknown type) '([^']+)'(?: — did you mean '[^']+'\?)?$/;
/**
 * The naming-lint diagnostics a rename-to-the-suggested-spelling fix can
 * repair: the checker's W0201 warnings (an underscore in a function, method,
 * parameter or local name; a type, trait or enum member that is not
 * PascalCase) and the server's own camelCase lint (W0203). Every such warning
 * ends with the `(write '...')` clause — the style-guide spelling of the name
 * it warns on — and names the offending identifier in its leading quotes. A
 * warning without the clause (`__`, a keyword-shaped suggestion) has nothing
 * usable to rename to.
 */
const NAMING_LINT_MESSAGE =
  /^'([^']+)' (?:carries an underscore|is not PascalCase|is not camelCase) — .*spec\/style\.md's naming laws \(write '([^']+)'\)$/;

/**
 * The mechanical fixes for a batch of diagnostics: an explicit-type-arguments
 * list the callee cannot take (`f[T](x)` on a non-generic or overloaded
 * callee — rho takes the list on a generic call, so removing the group makes
 * the call the callee can answer), the no-method refusal whose hint names a
 * qualified free function (the dot call rewrites into that qualified call
 * with the receiver first), unknown names with exactly one close
 * candidate (a rename to it), naming
 * warnings (a rename to the suggested spelling), and the handler adds
 * missing-import suggestions on top (they need the file system).
 * Every fix carries a real edit over an exact span; diagnostics that match no
 * known shape get no fix.
 */
export function quickFixesFor(doc: AnalysisDoc, diagnostics: LspDiagnostic[]): QuickFix[] {
  const fixes: QuickFix[] = [];
  for (const diagnostic of diagnostics) {
    const turbofish = turbofishFix(doc, diagnostic);
    if (turbofish !== null) {
      fixes.push(turbofish);
      continue;
    }
    const qualifiedCall = qualifiedCallFix(doc, diagnostic);
    if (qualifiedCall !== null) {
      fixes.push(qualifiedCall);
      continue;
    }
    const rename = renameSuggestionFix(doc, diagnostic);
    if (rename !== null) fixes.push(rename);
    const naming = namingLintFix(doc, diagnostic);
    if (naming !== null) fixes.push(naming);
    const missingDoc = missingDocFix(doc, diagnostic);
    if (missingDoc !== null) fixes.push(missingDoc);
    const redundantCast = redundantCastFix(doc, diagnostic);
    if (redundantCast !== null) fixes.push(redundantCast);
  }
  return fixes;
}

/**
 * The W0212 quick fix: the diagnostic spans exactly the removable text (the
 * ` as T` suffix of the cast), so the fix is a plain deletion of that range.
 * The edit always yields compiling code — the checker fired only where the
 * implicit widening absorbs the removal — and it carries no text rewrite a
 * comment could hide in.
 */
function redundantCastFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "W0212") return null;
  return {
    title: "Remove the redundant cast",
    kind: "quickfix",
    diagnostic,
    edit: { range: diagnostic.range, newText: "" },
  };
}

/**
 * The missing-doc lint's message shape (W0208, the lint command's
 * documentation voice): the item's written name in the leading quotes, the
 * item kind in the `every pub <kind>` clause — everything the skeleton
 * insertion needs.
 */
const MISSING_DOC_MESSAGE = /^'([^']+)' carries no doc paragraph — every pub ([a-z]+) carries/;

/**
 * The W0208 quick fix: insert the doc paragraph skeleton directly above the
 * item, indented like it. The edit always yields compiling code — a comment
 * line above a declaration changes nothing the parser sees — and the lint
 * goes quiet the moment the author's own paragraph replaces the skeleton.
 */
function missingDocFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "W0208") return null;
  const match = MISSING_DOC_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const kind = match[2]!;
  // The diagnostic spans the item's name; the declaration shares its line,
  // so that line's start and its leading whitespace are the insertion home.
  const nameOffset = positionToOffset(doc.text, diagnostic.range.start);
  const lineStart = doc.text.lastIndexOf("\n", Math.max(0, nameOffset - 1)) + 1;
  const indent = doc.text.slice(lineStart, nameOffset).match(/^[ \t]*/)?.[0] ?? "";
  const skeleton = `${indent}/// TODO: describe ${kind} \`${name}\`.\n${indent}`;
  return {
    title: `Add the /// doc paragraph for '${name}'`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, { start: lineStart, end: lineStart }), newText: skeleton },
  };
}

/**
 * The fix for the E0220 refusals whose repair is the same edit — the callee
 * takes no list (`f[T](x)` on a non-generic function or an overload set): delete
 * the whole `[...]` group that follows the callee. The edit only happens when
 * the tokens really spell `name[...](` — a stale diagnostic or an ordinary
 * index (`arr[i]`) refuses.
 */
function turbofishFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (!diagnostic.message.includes(TURBOFISH_MESSAGE_MARKER)) return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident") return null;
  const idx = doc.tokens.findIndex((t) => t.span.start === token.span.start && t.kind === "Ident");
  if (idx <= 0) return null;
  const lbracket = doc.tokens[idx - 1]!;
  if (lbracket.kind !== "LBracket") return null;
  const rbracketIdx = closeAfter(doc.tokens, idx - 1);
  if (rbracketIdx === -1) return null;
  const rbracket = doc.tokens[rbracketIdx]!;
  const after = doc.tokens[rbracketIdx + 1];
  const callee = doc.tokens[idx - 2];
  if (after === undefined || after.kind !== "LParen") return null;
  if (callee === undefined || callee.kind !== "Ident") return null;
  const span: Span = { start: lbracket.span.start, end: rbracket.span.end };
  return {
    title: "Remove explicit type arguments — this callee takes none",
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, span), newText: "" },
  };
}

/**
 * The message shape the qualified-call rewrite repairs: the singular hint
 * (`is a free function of an imported unit`) with one qualified spelling and
 * the receiver's field-path spelling as the named first argument. The plural
 * voice (`are free functions of imported units`) names an ambiguity and never
 * matches — two candidate units are a human choice, not a mechanical edit.
 */
const QUALIFIED_CALL_HINT_MESSAGE =
  /^type '[^']+' has no method '([^']+)' — '[^']+' is a free function of an imported unit; call it qualified with the receiver first: '([A-Za-z0-9_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_][A-Za-z0-9_]*)*)\(([^()]*), \.\.\.\)'$/;

/**
 * The E0206 no-method refusal whose hint names exactly one imported unit's
 * free function (`'text.split' is a free function of an imported unit; call
 * it qualified with the receiver first: 'text.split(b, ...)'`): the dot call
 * rewrites into that qualified call — the receiver becomes argument 1, the
 * written arguments follow. The refusal fires exactly when the receiver's own
 * surface cannot answer (nothing took the receiver, or the receiver is not
 * one the sugar replays safely), and the hint's law is that the qualified
 * call reports the real argument mismatch itself when one exists — so the
 * edit moves the site to the spelling that can say something pointed even
 * when it is not yet clean. The plural hint (several units ship the name) is
 * an ambiguity, not a mechanical fix, and gets none; the edit only happens
 * when the tokens really spell `receiver.method(` with a plain
 * name-chain receiver (`b.split(`, `self.items.split(`) — a stale diagnostic
 * or a computed receiver refuses.
 */
function qualifiedCallFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "E0206") return null;
  const match = QUALIFIED_CALL_HINT_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const qualified = match[2]!;
  const methodName = match[1]!;
  const hintReceiver = match[3]!.trim();
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== methodName) return null;
  const idx = doc.tokens.findIndex((t) => t.span.start === token.span.start && t.kind === "Ident");
  if (idx <= 0) return null;
  const dot = doc.tokens[idx - 1]!;
  if (dot.kind !== "Dot") return null;
  // The receiver must be a plain name chain (`b`, `self.items`) — the shape
  // the hint's receiver spelling can name and the rewrite can move verbatim.
  let at = idx - 2;
  if (at < 0 || doc.tokens[at]!.kind !== "Ident") return null;
  while (at >= 2) {
    const sep = doc.tokens[at - 1]!;
    if (sep.kind === "Dot" && doc.tokens[at - 2]!.kind === "Ident") {
      at -= 2;
    } else {
      break;
    }
  }
  const receiverStart = doc.tokens[at]!.span.start;
  const receiverText = doc.text.slice(receiverStart, dot.span.start).trim();
  if (receiverText.length === 0 || receiverText !== hintReceiver) return null;
  const lparen = doc.tokens[idx + 1];
  if (lparen === undefined || lparen.kind !== "LParen") return null;
  const rparenIdx = closeAfter(doc.tokens, idx + 1);
  if (rparenIdx === -1) return null;
  const rparen = doc.tokens[rparenIdx]!;
  const args = doc.text.slice(lparen.span.end, rparen.span.start).trim();
  const span: Span = { start: receiverStart, end: rparen.span.end };
  const replacement = `${qualified}(${receiverText}${args.length > 0 ? `, ${args}` : ""})`;
  return {
    title: `Rewrite as the qualified call '${qualified}(${receiverText}${args.length > 0 ? ", ..." : ""})'`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, span), newText: replacement },
  };
}

/** The closest name above the similarity bar, or undefined. */
export function closestCandidate(name: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let ties = 0;
  const SIMILARITY_BAR = 2;
  for (const candidate of candidates) {
    if (candidate === name) continue;
    const distance = levenshtein(name, candidate);
    if (distance > SIMILARITY_BAR) continue;
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
      ties = 1;
    } else if (distance === bestDistance) {
      ties++;
    }
  }
  return ties === 1 ? best : undefined;
}

/** Plain edit-distance DP over the two names. */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous: number[] = [];
  for (let j = 0; j <= b.length; j++) previous.push(j);
  for (let i = 1; i <= a.length; i++) {
    const current: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** Every name a rename suggestion may propose, locals and declarations included. */
function candidateNamesAt(doc: AnalysisDoc, offset: number): string[] {
  const names = new Set<string>();
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    for (const name of collectVisibleLocals(enclosingFn, offset, doc.analysis).keys()) names.add(name);
  }
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
      case "ExternDecl":
      case "StructDecl":
      case "EnumDecl":
      case "TraitDecl":
        names.add(item.name);
        break;
      default:
        break;
    }
    if (item.kind === "EnumDecl") {
      for (const variant of item.variants) names.add(variant.name);
    }
  }
  for (const builtin of RHO_BUILTIN_TYPES) names.add(builtin.name);
  for (const builtin of RHO_BUILTIN_FUNCTIONS) names.add(builtin.name);
  return [...names];
}

/**
 * The fix for an unknown name with exactly one closest candidate: replace the
 * misspelled identifier with it. Two equally close candidates, or none within
 * the similarity bar, produce no fix — a wrong guess is worse than silence.
 */
function renameSuggestionFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  const match = UNKNOWN_NAME_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== name) return null;
  const candidate = closestCandidate(name, candidateNamesAt(doc, token.span.start));
  if (candidate === undefined) return null;
  return {
    title: `Did you mean '${candidate}'?`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, token.span), newText: candidate },
  };
}

/**
 * Whether `suggested` already names something the renamed symbol's new
 * spelling could reach, at the declaration's site: a visible local, a
 * module-level declaration, an enum variant, a builtin, a module an import
 * binds (its file's stem) or one of the project's loaded modules. On top of
 * the scope-level names, every identifier the enclosing function — its header
 * included — already spells counts: a same- or nested-scope binding of the
 * suggestion would be shadowed or re-bound from the renamed declaration on,
 * silently changing what its neighbors mean. Conservative by design — a legal
 * shadowing in a sibling scope refuses too — because a wrong mechanical
 * rename is worse than silence.
 */
function suggestedNameTaken(doc: AnalysisDoc, offset: number, suggested: string): boolean {
  if (candidateNamesAt(doc, offset).includes(suggested)) return true;
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    for (const token of doc.tokens) {
      if (
        token.kind === "Ident" &&
        token.text === suggested &&
        token.span.start >= enclosingFn.span.start &&
        token.span.end <= enclosingFn.span.end
      ) {
        return true;
      }
    }
  }
  // The names this file's imports bind — the alias when one is spelled, the
  // stem otherwise — are taken too. Read off the token stream: the merged
  // module folds the declarations out of its items.
  for (const decl of importDeclsOf(doc)) {
    const stem = decl.path.slice(
      Math.max(decl.path.lastIndexOf("/"), decl.path.lastIndexOf("\\")) + 1,
    );
    const module = stem.endsWith(".rho") ? stem.slice(0, -".rho".length) : stem;
    if (module === suggested) return true;
    if (decl.alias !== undefined && decl.alias === suggested) return true;
  }
  return doc.project?.modules.some((m) => m.name === suggested) ?? false;
}

/**
 * The fix for a naming warning — the checker's W0201 and the server's own
 * camelCase lint (W0203): rename the declaration to the spelling the warning
 * itself suggests (`(write 'textSub')`), every reference inside the document
 * included, through the same rename machinery the interactive rename runs on
 * (`renameEditsAt` — file-local references, declaration first).
 * The rename refuses — no fix — when the suggested spelling is already taken
 * in scope (a duplicate definition is not a mechanical repair), when the
 * tokens under the diagnostic no longer spell the warned name (a stale
 * diagnostic), or when the symbol is not renamable there (an impl or trait
 * method: occurrences resolve through the receiver's type, which the scope
 * walk does not cover). The suggested spelling is the checker's own — the
 * warning carries it — so the fix and the lint can never disagree about what
 * the style guide wants.
 */
function namingLintFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  const match = NAMING_LINT_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const suggested = match[2]!;
  if (suggested === name) return null;
  if (validateRenameName(suggested) !== undefined) return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== name) return null;
  if (suggestedNameTaken(doc, token.span.start, suggested)) return null;
  const edits = renameEditsAt(doc, spanToRange(doc.text, token.span).start, suggested);
  if (edits.length === 0) return null;
  return {
    title: `Rename to '${suggested}'`,
    kind: "quickfix",
    diagnostic,
    edit: edits[0]!,
    extraEdits: edits.slice(1),
  };
}

/**
 * The open document's import declarations, read off the token stream: an
 * `import` keyword, the path string literal, an optional `as` alias, the
 * semicolon. The token stream is this file's own lexing, so the answer is
 * the same whether the analysis resolved the imports — a resolved check's
 * merged module folds the declarations out of its items — or not, and it
 * answers mid-edit while the program does not parse.
 */
export interface DocImportDecl {
  path: string;
  /**
   * The alias the import spells (`j` of `import "std/json" as j;`), read off
   * the identifier token between `as` and the semicolon. Undefined for the
   * plain form, whose module name is the path's stem.
   */
  alias?: string;
  /** The alias identifier's own span, in file coordinates. */
  aliasSpan?: Span;
  /** The whole `import "path";` statement, in file coordinates. */
  span: Span;
}

export function importDeclsOf(doc: AnalysisDoc): DocImportDecl[] {
  const out: DocImportDecl[] = [];
  for (let i = 0; i < doc.tokens.length; i++) {
    const token = doc.tokens[i]!;
    if (token.kind !== "Import") continue;
    const pathToken = doc.tokens[i + 1];
    if (pathToken === undefined || pathToken.kind !== "StringLit") continue;
    // The optional `as IDENT` before the semicolon: recognized only when the
    // spelling is complete, so a half-typed alias falls back to the plain
    // shape (its own diagnostics stay on the line).
    let at = i + 2;
    let alias: string | undefined;
    let aliasSpan: Span | undefined;
    if (doc.tokens[at]?.kind === "As" && doc.tokens[at + 1]?.kind === "Ident") {
      const aliasToken = doc.tokens[at + 1]!;
      alias = aliasToken.text;
      aliasSpan = aliasToken.span;
      at += 2;
    }
    const semi = doc.tokens[at];
    if (semi === undefined || semi.kind !== "Semi") continue;
    const text = pathToken.text;
    const decl: DocImportDecl = {
      path: text.startsWith('"') && text.endsWith('"') ? text.slice(1, text.length - 1) : text,
      span: { start: token.span.start, end: semi.span.end },
    };
    if (alias !== undefined && aliasSpan !== undefined) {
      decl.alias = alias;
      decl.aliasSpan = aliasSpan;
    }
    out.push(decl);
  }
  return out;
}

/**
 * The edit that adds `import "path";` to the document: after the last
 * existing import declaration (on its own line), or at the very top when
 * there is none. Pure — the handler decides the path from disk.
 */
export function importInsertionEdit(doc: AnalysisDoc, path: string): LspTextEdit {
  let insertOffset = 0;
  for (const decl of importDeclsOf(doc)) {
    insertOffset = Math.max(insertOffset, decl.span.end);
  }
  if (insertOffset > 0) {
    const newline = doc.text.indexOf("\n", insertOffset);
    insertOffset = newline === -1 ? doc.text.length : newline + 1;
  }
  const range = spanToRange(doc.text, { start: insertOffset, end: insertOffset });
  return { range, newText: `import "${path}";\n` };
}

/**
 * What "implement the missing methods" inserts for a trait impl: the edit
 * (every trait method the impl does not have yet, as a formatted stub at the
 * TOP of the impl body) plus the names it covers. Null when the range is not
 * over a trait impl with something missing — a plain `impl Type`, a trait
 * this document does not declare, or an impl that already has every method.
 *
 * The stubs are written in the formatter's own shape (2-space indent, body on
 * its own line), so a program that was formatted before the edit stays
 * formatted after it. A stub's body is a placeholder value of the trait
 * method's return type when one exists (`0` for the integers, `""` for
 * `string`, …) — the program compiles right after the action — and an empty
 * body otherwise, leaving the one expression the trait cannot guess to the
 * author.
 */
export interface MissingMethodsFix {
  /** The trait the impl realizes. */
  traitName: string;
  /** The trait methods the edit adds stubs for, in trait order. */
  methods: string[];
  /** The insertion: every stub, after the impl body's opening brace. */
  edit: LspTextEdit;
}

export function implementMissingMethodsFix(doc: AnalysisDoc, range: LspRange): MissingMethodsFix | null {
  const start = positionToOffset(doc.text, range.start);
  const end = positionToOffset(doc.text, range.end);
  let impl: ImplDecl | undefined;
  for (const item of doc.module.items) {
    if (item.kind === "ImplDecl" && item.span.start <= end && start <= item.span.end) {
      impl = item;
      break;
    }
  }
  if (impl === undefined || impl.traitName === undefined || impl.traitName === "<error>") {
    return null;
  }
  const trait = findTraitDeclAnywhere(doc, impl.traitName);
  if (trait === undefined) return null;
  const implemented = new Set(impl.methods.map((method) => method.name));
  const missing = trait.methods.filter((method) => !implemented.has(method.name));
  if (missing.length === 0) return null;

  // The impl header's `{` — the first brace after `impl` (a header of names
  // and types cannot hold one) — opens the body the stubs go to the top of.
  const lbrace = doc.tokens.find(
    (token) => token.kind === "LBrace" && token.span.start > impl!.span.start && token.span.end <= impl!.span.end,
  );
  if (lbrace === undefined) return null;

  // One indent step deeper than the line the body opener sits on, the way the
  // formatter would print the methods.
  const lineStart = doc.text.lastIndexOf("\n", lbrace.span.start - 1) + 1;
  const baseIndent = /^ */.exec(doc.text.slice(lineStart, lbrace.span.start))![0];
  const indent = `${baseIndent}  `;
  const stubs = missing.map((method) => {
    const signature = traitMethodSignature(method);
    const returnType = method.returnType !== undefined ? formatTypeExpr(method.returnType) : "unit";
    const body = stubBodyExpression(returnType);
    return body === undefined
      ? `${indent}${signature} {}`
      : `${indent}${signature} {\n${indent}  ${body}\n${indent}}`;
  });
  // The formatter's own spacing: methods in a body are separated by one
  // blank line, so the stub block ends with one too — unless the body was
  // empty (`{}`), where the body's own closer follows the last stub directly.
  const afterBody = doc.text.slice(lbrace.span.end).search(/\S/);
  const closesHere = afterBody >= 0 && doc.text[lbrace.span.end + afterBody] === "}";
  const edit: LspTextEdit = {
    range: spanToRange(doc.text, { start: lbrace.span.end, end: lbrace.span.end }),
    newText: `\n${stubs.join("\n\n")}${closesHere ? "" : "\n"}`,
  };
  return {
    traitName: trait.name,
    methods: missing.map((method) => method.name),
    edit,
  };
}

/**
 * A compiling placeholder for a stub body, by the trait method's declared
 * return type. Undefined when the type has no literal the stub could honest
 * borrow (a user struct, a collection, a type parameter) — the body stays
 * empty and the checker points at it.
 */
function stubBodyExpression(returnType: string): string | undefined {
  switch (returnType) {
    case "i32":
    case "i64":
    case "byte":
      return "0";
    case "f32":
    case "f64":
      return "0.0";
    case "bool":
      return "false";
    case "char":
      return "'a'";
    case "string":
      return '""';
    case "unit":
      return undefined;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Refactorings and call-graph queries
//
// The editing actions and the call-graph queries ride the same resolution
// machinery rename and references use (`resolveIdent`, `collectReferences`,
// the merged project module). Everything here is pure: spans in, text edits
// and symbol records out — no `fs`, no protocol. The server translates the
// records into URIs, ranges and responses.
// ---------------------------------------------------------------------------

/** The line's start offset `offset` sits on (the text between the previous `\n` and `offset`). */
function lineStartOf(text: string, offset: number): number {
  return text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
}

/** The offset just past the line `offset` sits on, before the line's `\n`. */
function lineEndOf(text: string, offset: number): number {
  const at = text.indexOf("\n", offset);
  return at === -1 ? text.length : at;
}

/** Whether `text.slice(a, b)` is all whitespace (blank between two units). */
function isBlankRange(text: string, a: number, b: number): boolean {
  return !/\S/.test(text.slice(a, b));
}

/**
 * One import the server asks the organize-imports action to add: the path
 * exactly as the build routes it (`vec.rho` beside the document,
 * `geom/vec.rho` through a dependency root, `std/json` for a builtin unit).
 * The binding the line spells is the path's stem — the only name the
 * auto-import tiers can answer for.
 */
export interface ImportAddition {
  path: string;
}

/** The module name an import path binds: the file's stem (the build's rule). */
function importModuleStem(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return base.endsWith(".rho") ? base.slice(0, -".rho".length) : base;
}

/** The file-local binding one import declaration provides. */
function importBindingName(decl: DocImportDecl): string {
  return decl.alias ?? importModuleStem(decl.path);
}

/** The spelled line of an addition, exactly the shape the author would write. */
function importAdditionLine(addition: ImportAddition): string {
  return `import "${addition.path}";`;
}

/**
 * The names the document's code reads as module bindings: every identifier
 * token outside the import declarations, plus the identifier uses the AST
 * carries inside interpolated strings (which lex as one literal, so the
 * token stream has none of them). Null when nothing parsed at all — the
 * analysis then sees no use anywhere and refuses to drop rather than guess.
 */
function usedBindingNames(doc: AnalysisDoc, decls: DocImportDecl[]): Set<string> | null {
  if (doc.module.items.length === 0) return null;
  const used = new Set<string>();
  const insideImport = (span: Span): boolean =>
    decls.some((d) => d.span.start <= span.start && span.end <= d.span.end);
  for (const token of doc.tokens) {
    if (token.kind !== "Ident" || insideImport(token.span)) continue;
    used.add(token.text);
  }
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "IdentExpr" && typeof node.name === "string") {
      used.add(node.name);
      return;
    }
    if (node.kind === "PathExpr" && Array.isArray(node.segments)) {
      const head = node.segments[0];
      if (typeof head === "string") used.add(head);
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(doc.module.items);
  return used;
}

/**
 * The single edit `source.organizeImports` answers: the document's import
 * lines sorted by module path, exact duplicates dropped, the unused dropped,
 * the missing added through the auto-import additions the server supplies,
 * every alias kept, in one replacement over the imports' shared block.
 *
 * Laws the action honors:
 * - The edited range runs from the first import's line start to the last
 *   import's line end. Doc comments and everything else above that range sit
 *   outside the edit and survive untouched — a doc comment above the first
 *   import stays attached to the block. An import-less document inserts its
 *   additions above the first line of code.
 * - Every token and comment inside the block must belong to an import
 *   declaration. A comment wedged between imports (a trailing same-line note
 *   included) would not survive a sort, so the action refuses: null means
 *   "nothing offered", and the imports stay as written.
 * - Duplicates are exact spellings — the same path AND the same alias, where
 *   the plain form's module name is the path's stem. The first spelling
 *   wins; two imports of one path under two different aliases are two
 *   distinct file-local bindings and both stay.
 * - An import whose binding name never appears as an identifier outside the
 *   import block is unused and drops. The name test reads the token stream
 *   and the AST's interpolation parts, so a use the lexer folds into a
 *   string literal still keeps its import; when nothing parsed at all, the
 *   action refuses to drop (it cannot see any use, so it guesses at none).
 * - An addition joins the sort only when no kept import binds its stem — a
 *   binding the file already provides (by that path or another) is not
 *   re-imported, and a name two kept imports would both bind is a collision
 *   the action does not create. Each added line is spelled plainly, the way
 *   the build routes the path.
 * - Each kept line is re-emitted exactly as written (the decl's own span),
 *   so aliases, spacing and semicolons are the author's.
 *
 * Null when the block would not change, or on the comment refusal above.
 */
export function organizeImportsOf(doc: AnalysisDoc, additions?: readonly ImportAddition[]): LspTextEdit | null {
  const decls = importDeclsOf(doc);
  const sortKey = (a: { path: string; alias?: string }, b: { path: string; alias?: string }): number => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    const aa = a.alias ?? "\u0000";
    const bb = b.alias ?? "\u0000";
    return aa === bb ? 0 : aa < bb ? -1 : 1;
  };

  if (decls.length === 0) {
    // No block to sort: the additions alone can still act, inserted above the
    // first line of code (a leading comment stays attached to what it
    // documents) or at the very top of an empty file.
    const additions0 = additions ?? [];
    if (additions0.length === 0) return null;
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const addition of additions0) {
      if (seen.has(addition.path)) continue;
      seen.add(addition.path);
      lines.push(importAdditionLine(addition));
    }
    if (lines.length === 0) return null;
    lines.sort();
    const firstToken = doc.tokens[0]?.span.start ?? 0;
    const insertAt = doc.tokens.length > 0 ? lineStartOf(doc.text, firstToken) : 0;
    return {
      range: spanToRange(doc.text, { start: insertAt, end: insertAt }),
      newText: `${lines.join("\n")}\n`,
    };
  }

  const first = decls[0]!;
  const last = decls[decls.length - 1]!;
  const blockStart = lineStartOf(doc.text, first.span.start);
  const blockEnd = lineEndOf(doc.text, last.span.end);

  // Refuse rather than garble: anything inside the block that is not part of
  // an import declaration (a comment between imports, a stray statement)
  // cannot survive the reorder honestly.
  const covered = (span: Span): boolean =>
    decls.some((d) => d.span.start <= span.start && span.end <= d.span.end);
  for (const token of doc.tokens) {
    if (token.span.start >= blockStart && token.span.end <= blockEnd && !covered(token.span)) {
      return null;
    }
  }
  for (const comment of doc.comments) {
    const span: Span = { start: comment.start, end: comment.end };
    if (span.start >= blockStart && span.end <= blockEnd && !covered(span)) {
      return null;
    }
  }

  // Dedupe exact spellings (path + alias), keep the first, then drop the
  // imports whose binding name the code never reads.
  const seen = new Set<string>();
  const deduped: DocImportDecl[] = [];
  for (const decl of decls) {
    const key = `${decl.path}\u0000${decl.alias ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(decl);
  }
  const usedNames = usedBindingNames(doc, decls);
  const kept = usedNames === null ? deduped : deduped.filter((decl) => usedNames.has(importBindingName(decl)));

  // The additions: one plain import per path the server supplied, skipped
  // when a kept import already binds its stem (that path or another) or when
  // an earlier addition took the same binding.
  const records: Array<{ path: string; alias?: string; line: string }> = kept.map((decl) => ({
    path: decl.path,
    ...(decl.alias !== undefined ? { alias: decl.alias } : {}),
    line: doc.text.slice(decl.span.start, decl.span.end),
  }));
  const takenBindings = new Set(kept.map(importBindingName));
  for (const addition of additions ?? []) {
    const binding = importModuleStem(addition.path);
    if (takenBindings.has(binding)) continue;
    takenBindings.add(binding);
    records.push({ path: addition.path, line: importAdditionLine(addition) });
  }

  // Sort by path — a path's plain spelling before its aliased ones, aliases
  // alphabetical — so an addition lands exactly where the author keeps the
  // block.
  records.sort((a, b) => sortKey(a, b));
  const organized = records.map((record) => record.line).join("\n");
  if (doc.text.slice(blockStart, blockEnd) === organized) return null;
  return {
    range: spanToRange(doc.text, { start: blockStart, end: blockEnd }),
    newText: organized,
  };
}

// --- Extract variable -------------------------------------------------------

/**
 * The extract-variable action: the binding's name and its edits — the
 * inserted `let` above the expression's statement and the expression
 * replaced by the name.
 */
export interface ExtractVariableEdit {
  name: string;
  edits: LspTextEdit[];
}

/** The expression kinds a `let` initializer can spell (the compiler's Expr union). */
const EXPR_KINDS = new Set([
  "IntLitExpr",
  "FloatLitExpr",
  "BoolLitExpr",
  "CharLitExpr",
  "StringLitExpr",
  "BytesLitExpr",
  "InterpStringExpr",
  "UnitLitExpr",
  "IdentExpr",
  "PathExpr",
  "UnaryExpr",
  "BinaryExpr",
  "CallExpr",
  "FieldExpr",
  "IndexExpr",
  "SliceExpr",
  "TryExpr",
  "CastExpr",
  "StructLitExpr",
  "TupleExpr",
  "ArrayLitExpr",
  "MapLitExpr",
  "SetLitExpr",
  "IfExpr",
  "MatchExpr",
  "ClosureExpr",
]);

/** The statement kinds the innermost-statement walk names. */
const STMT_KINDS = new Set([
  "LetStmt",
  "AssignStmt",
  "WhileStmt",
  "ForStmt",
  "ReturnStmt",
  "BreakStmt",
  "ContinueStmt",
  "ExprStmt",
]);

/**
 * The innermost expression covering the whole `[start, end]` span — or the
 * one containing the `start` offset when the selection is a caret — with
 * block bodies excluded (a `{...}` is not a variable initializer; the
 * statements inside it are reachable through their own expressions).
 */
function innermostInitializerExpr(
  module: Module,
  start: number,
  end: number,
): Expr | undefined {
  let best: { span: Span; node: Expr } | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (typeof node.kind === "string" && EXPR_KINDS.has(node.kind)) {
      const span = node.span as Span | undefined;
      if (
        span !== undefined &&
        spanContainsInclusive(span, start) &&
        spanContainsInclusive(span, end) &&
        (best === undefined || span.end - span.start <= best.span.end - best.span.start)
      ) {
        best = { span, node: node as unknown as Expr };
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.node;
}

/**
 * The tail's start offset of the innermost block whose tail covers the whole
 * `[start, end]` span — the anchor for an expression no statement wraps (a
 * fn body's tail, a branch's tail, a braced match arm's tail). Undefined
 * when no block tail hosts the span: a bare `pattern => expr` arm body has
 * no statement list a `let` could join.
 */
function innermostTailHost(module: Module, start: number, end: number): number | undefined {
  let best: Span | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "BlockExpr" && node.tail !== undefined) {
      const span = (node.tail as { span?: Span }).span;
      if (
        span !== undefined &&
        spanContainsInclusive(span, start) &&
        spanContainsInclusive(span, end) &&
        (best === undefined || span.end - span.start <= best.end - best.start)
      ) {
        best = span;
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.start;
}

/** The innermost statement whose span contains the whole `[start, end]` span. */
function innermostStmtContaining(module: Module, start: number, end: number): Stmt | undefined {
  let best: { span: Span; node: Stmt } | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (typeof node.kind === "string" && STMT_KINDS.has(node.kind)) {
      const span = node.span as Span | undefined;
      if (
        span !== undefined &&
        spanContainsInclusive(span, start) &&
        spanContainsInclusive(span, end) &&
        (best === undefined || span.end - span.start <= best.span.end - best.span.start)
      ) {
        best = { span, node: node as unknown as Stmt };
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.node;
}

/**
 * Whether `name` is already taken in the enclosing function or the module:
 * a declaration of any kind, an import binding, a parameter, or a binding
 * any statement of the fn declares. A conservative whole-fn test — the new
 * binding must never shadow or be shadowed anywhere the author can see.
 */
function bindingNameTaken(doc: AnalysisDoc, fn: FnDecl, name: string): boolean {
  if (
    findFnDecl(doc.module, name) !== undefined ||
    findConstDecl(doc.module, name) !== undefined ||
    findStructDecl(doc.module, name) !== undefined ||
    findEnumDecl(doc.module, name) !== undefined ||
    findTraitDecl(doc.module, name) !== undefined
  ) {
    return true;
  }
  if (importDeclsOf(doc).some((decl) => importBindingName(decl) === name)) return true;
  for (const param of fn.params) {
    if (param.name === name) return true;
  }
  let taken = false;
  const visit = (value: unknown): void => {
    if (taken) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "LetStmt" && node.name === name) {
      taken = true;
      return;
    }
    if (node.kind === "ForStmt" && node.name === name) {
      taken = true;
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(fn.body);
  return taken;
}

/**
 * The extract-variable action for the expression the range selects — a
 * whole-expression selection, or a caret whose innermost expression is
 * offered. The expression becomes the initializer of a new `let extracted`
 * inserted above the expression's statement (its line, its indentation), and
 * the expression is replaced by the name. The result compiles because the
 * visibility law holds it: every name the initializer reads must resolve to
 * the same binding at the insertion point as at the read — a name the read
 * site sees but the insertion point does not refuses.
 *
 * Refusals, each a readable message: the selection spans no single
 * expression (two statements, half of one expression); the expression sits
 * outside any function (a top-level initializer has no statement to host the
 * new `let`); the anchor's line is not a statement line of the same fn (a
 * single-line fn body's tail); or the visibility law above. Null when the
 * caret is on no expression at all (whitespace between statements, a
 * keyword).
 */
export function extractVariableAction(doc: AnalysisDoc, range: LspRange): ExtractVariableEdit | string | null {
  const start = positionToOffset(doc.text, range.start);
  const end = positionToOffset(doc.text, range.end);
  const expr = innermostInitializerExpr(doc.module, start, end);
  if (expr === undefined) {
    return start === end
      ? null
      : "the selection spans no single expression — extract variable takes one expression, extract function takes whole statements";
  }

  const fn = findEnclosingFnWalk(doc.module, expr.span.start);
  if (fn === undefined) {
    return "the expression sits outside any function — extract variable works inside a fn body";
  }
  if (expr.span.start >= doc.text.length || expr.span.end > doc.text.length) {
    return "the expression is inside an imported module — extract works within the open file";
  }

  // The insertion anchor: the expression's own statement (its line, its
  // indentation); when no statement wraps it, the enclosing block's tail (the
  // same line law); a bare expression that is neither — a match arm's body
  // without braces — has no statement list to host a `let` and refuses. The
  // `let` line always lands at the anchor's LINE start, so that line start
  // must itself sit inside the same fn — a single-line fn body's tail has no
  // statement line to join and refuses.
  const stmt = innermostStmtContaining(doc.module, expr.span.start, expr.span.end);
  let anchorOffset: number;
  if (stmt !== undefined) {
    anchorOffset = stmt.span.start;
  } else {
    const tail = innermostTailHost(doc.module, expr.span.start, expr.span.end);
    if (tail === undefined) {
      return "the expression sits where no statement list hosts a new binding — extract an expression inside a block or statement";
    }
    anchorOffset = tail;
  }
  const anchorLine = lineStartOf(doc.text, anchorOffset);
  if (findEnclosingFnWalk(doc.module, anchorLine) !== fn) {
    return "the expression sits where no statement line hosts a new binding — extract an expression whose statement starts its own line";
  }
  const resolveOffset = anchorLine;
  const indent = /^ */.exec(doc.text.slice(anchorLine, anchorOffset))![0];

  // The visibility law: each name the initializer reads must resolve to the
  // same binding at the insertion point as at the read, so the moved
  // expression cannot change meaning or read a not-yet-declared binding.
  const identSpans: Span[] = [];
  collectIdentSpansInExpr(expr, doc.text, identSpans);
  for (const span of identSpans) {
    const word = doc.text.slice(span.start, span.end);
    const atRead = resolveIdent(doc, span.start, word);
    const atInsert = resolveIdent(doc, resolveOffset, word);
    const same =
      atRead !== null &&
      atInsert !== null &&
      atRead.kind === atInsert.kind &&
      sameSpan(atRead.nameSpan, atInsert.nameSpan);
    if (!same) {
      return `'${word}' is not visible where the new binding would go — extract an expression whose reads are already declared`;
    }
  }

  // The name: `extracted`, then numbered, until nothing of the fn or the
  // module binds it.
  let name = "extracted";
  for (let n = 2; bindingNameTaken(doc, fn, name); n++) {
    name = `extracted${n}`;
  }

  const exprText = doc.text.slice(expr.span.start, expr.span.end);
  const edits: LspTextEdit[] = [
    {
      range: spanToRange(doc.text, { start: anchorLine, end: anchorLine }),
      newText: `${indent}let ${name} = ${exprText};\n`,
    },
    { range: spanToRange(doc.text, expr.span), newText: name },
  ];
  // Ascending position order, the same law rename's edits follow.
  edits.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
  return { name, edits };
}

// --- Call hierarchy ---------------------------------------------------------

/** LSP 3.17 `CallHierarchyItem`: the server fills `uri` and the ranges. */
export interface CallHierarchyItem {
  name: string;
  kind: number;
  uri: string;
  /** The whole declaration, in the item's file. */
  range: LspRange;
  /** The name token, in the item's file. */
  selectionRange: LspRange;
  detail?: string;
}

export interface CallHierarchyIncomingCall {
  from: CallHierarchyItem;
  /** Every call site of the target inside `from`, in `from`'s file. */
  fromRanges: LspRange[];
}

export interface CallHierarchyOutgoingCall {
  to: CallHierarchyItem;
  /** Every call site of `to` inside the target fn, in the target's file. */
  toRanges: LspRange[];
}

/**
 * One callable the call-hierarchy queries name, in file coordinates: the
 * declaring module's index (0 = the analyzed document), the declaration's
 * spans in that module file's own text, and the resolved target the
 * incoming/outgoing walks re-use. The server turns a symbol into an item by
 * mapping `moduleIndex` to a URI and the spans through that file's text.
 */
export interface CallHierarchySymbol {
  name: string;
  kind: number;
  moduleIndex: number;
  /** The whole declaration, in the declaring file's own coordinates. */
  declSpan: Span;
  /** The name token, in the declaring file's own coordinates. */
  nameSpan: Span;
  /** The resolution the call-graph walks share with rename and references. */
  target: RenameTarget;
}

/** The FnDecl (or ExternDecl) node a resolved fn target names, with its module placement. */
interface FnNodeForTarget {
  decl: FnLikeDecl;
  moduleIndex: number;
  base: number;
  /** True when the declaration is an impl method (the checker mangles it). */
  isMethod: boolean;
}

/**
 * The merged-AST declaration node a fn/method target names. The target's
 * `nameSpan` addresses the declaring file; the merged module's node carries
 * the same span in composite coordinates, so the scan matches on
 * `nameSpan + base` across top-level fns, externs and impl methods.
 */
function fnNodeForTarget(doc: AnalysisDoc, target: RenameTarget): FnNodeForTarget | undefined {
  const moduleIndex = target.moduleIndex ?? 0;
  const base = moduleBaseOf(doc, moduleIndex);
  const merged: Span = {
    start: target.nameSpan.start + base,
    end: target.nameSpan.end + base,
  };
  for (const item of doc.module.items) {
    if (item.kind === "FnDecl" || item.kind === "ExternDecl") {
      if (item.nameSpan.start === merged.start && item.nameSpan.end === merged.end) {
        return { decl: item, moduleIndex, base, isMethod: false };
      }
    } else if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        if (method.nameSpan.start === merged.start && method.nameSpan.end === merged.end) {
          return { decl: method, moduleIndex, base, isMethod: true };
        }
      }
    }
  }
  return undefined;
}

/** The plain display name of a merged fn name (`vec.make` -> `make`). */
function plainFnName(name: string): string {
  const cut = name.lastIndexOf(".");
  return cut === -1 ? name : name.slice(cut + 1);
}

/** A declaration with a callable's surface: a fn, an extern, or an impl method. */
type FnLikeDecl = FnDecl | ExternDecl;

/** The rename target a fn (or extern, or impl method) declaration node names. */
function targetForFnDecl(doc: AnalysisDoc, decl: FnLikeDecl): RenameTarget {
  const moduleIndex = moduleIndexForSpan(doc, decl.nameSpan);
  const base = moduleBaseOf(doc, moduleIndex);
  const nameSpan: Span = {
    start: decl.nameSpan.start - base,
    end: decl.nameSpan.end - base,
  };
  const mangled = decl.kind === "FnDecl" ? implMethodMangledName(doc, decl) : undefined;
  if (mangled !== undefined) {
    return { kind: "method", name: decl.name, nameSpan, qualifiedName: mangled, moduleIndex };
  }
  if (moduleIndex > 0) {
    return {
      kind: "fn",
      name: plainFnName(decl.name),
      nameSpan,
      qualifiedName: decl.name,
      moduleIndex,
    };
  }
  return { kind: "fn", name: decl.name, nameSpan };
}

function symbolForFnDecl(doc: AnalysisDoc, decl: FnLikeDecl, target: RenameTarget): CallHierarchySymbol {
  const moduleIndex = moduleIndexForSpan(doc, decl.nameSpan);
  const base = moduleBaseOf(doc, moduleIndex);
  const isMethod = decl.kind === "FnDecl" && implMethodMangledName(doc, decl) !== undefined;
  return {
    name: plainFnName(decl.name),
    kind: isMethod ? SymbolKind.Method : SymbolKind.Function,
    moduleIndex,
    declSpan: { start: decl.span.start - base, end: decl.span.end - base },
    nameSpan: { start: decl.nameSpan.start - base, end: decl.nameSpan.end - base },
    target,
  };
}

/**
 * The callable the position resolves to, as a call-hierarchy anchor. Free
 * functions, externs and impl methods anchor; the item is always the
 * declaration — preparing from any use site of the fn names the same
 * declaration, exactly as rename does. Null when the position resolves to
 * nothing callable (a local, a struct, a field).
 */
export function prepareCallHierarchyAt(doc: AnalysisDoc, position: LspPosition): CallHierarchySymbol | null {
  const target = resolveRenameTargetAt(doc, position);
  if (target === null || target === undefined) return null;
  if (target.kind !== "fn" && target.kind !== "method") return null;
  const node = fnNodeForTarget(doc, target);
  if (node === undefined) return null;
  return symbolForFnDecl(doc, node.decl, target);
}

export interface CallHierarchyCallGroup {
  /** The caller (incoming) or callee (outgoing) the sites sit inside. */
  symbol: CallHierarchySymbol;
  /** Every call site, in that symbol's declaring file's own coordinates. */
  sites: Span[];
}

/**
 * The callers of `symbol` across the analyzed document's import closure —
 * the forward half of the incoming-calls answer, collected through the same
 * project reference walk rename uses (identity by declaration span, so a
 * same-named local never joins). Each use site is folded into its enclosing
 * fn via the merged AST; sites outside any fn (there are none in a checked
 * program) drop. The server adds the reverse half: the files that import the
 * declaring unit, whose call sites never appear in the forward closure.
 */
export function incomingCallGroups(
  tokenize: AnalysisCompiler["tokenize"],
  doc: AnalysisDoc,
  symbol: CallHierarchySymbol,
): CallHierarchyCallGroup[] {
  const uses = collectProjectReferences(tokenize, doc, symbol.target, false);
  const groups = new Map<string, CallHierarchyCallGroup>();
  for (const use of uses) {
    const base = moduleBaseOf(doc, use.moduleIndex);
    const fn = findEnclosingFnWalk(doc.module, use.span.start + base);
    if (fn === undefined) continue;
    const key = `${use.moduleIndex}:${fn.nameSpan.start}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { symbol: symbolForFnDecl(doc, fn, targetForFnDecl(doc, fn)), sites: [] };
      groups.set(key, group);
    }
    group.sites.push(use.span);
  }
  const out = [...groups.values()];
  for (const group of out) group.sites.sort((a, b) => a.start - b.start);
  out.sort((a, b) => a.symbol.moduleIndex - b.symbol.moduleIndex || a.symbol.declSpan.start - b.symbol.declSpan.start);
  return out;
}

/** The call sites of `calls`, in the caller symbol's file coordinates. */
function callSiteSpans(doc: AnalysisDoc, caller: CallHierarchySymbol, calls: CallExpr[]): Span[] {
  const base = moduleBaseOf(doc, caller.moduleIndex);
  const sites: Span[] = [];
  for (const call of calls) {
    const callee = call.callee as { kind?: string; fieldSpan?: Span; span: Span };
    const span = callee.kind === "FieldExpr" && callee.fieldSpan !== undefined ? callee.fieldSpan : callee.span;
    sites.push({ start: span.start - base, end: span.end - base });
  }
  sites.sort((a, b) => a.start - b.start);
  return sites;
}

/**
 * Every call the target fn's body makes, grouped by callee — the outgoing
 * half of the answer. Callees resolve through the checker's own tables (the
 * same records rename and go-to-definition read): plain names through the
 * module's declarations, qualified heads through the merged spelling, method
 * calls through `methodCalls`, generic and overload sites through their
 * mangled records, and a `dyn` dispatch site names the trait method it
 * dispatches to. Variant constructors, builtin calls and unresolved callees
 * (a call through a fn-typed value) have no declaration to name and drop.
 */
export function outgoingCallGroups(doc: AnalysisDoc, symbol: CallHierarchySymbol): CallHierarchyCallGroup[] {
  const node = fnNodeForTarget(doc, symbol.target);
  if (node === undefined || node.decl.kind === "ExternDecl") return [];
  const calls: CallExpr[] = [];
  collectCallsInBlock(node.decl.body, calls);
  const groups = new Map<string, { symbol: CallHierarchySymbol; calls: CallExpr[] }>();
  for (const call of calls) {
    const calleeSymbol = calleeSymbolForCall(doc, call);
    if (calleeSymbol === undefined) continue;
    const key = `${calleeSymbol.moduleIndex}:${calleeSymbol.nameSpan.start}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { symbol: calleeSymbol, calls: [call] });
    } else {
      group.calls.push(call);
    }
  }
  const out: CallHierarchyCallGroup[] = [];
  for (const group of groups.values()) {
    out.push({ symbol: group.symbol, sites: callSiteSpans(doc, symbol, group.calls) });
  }
  out.sort((a, b) => a.symbol.moduleIndex - b.symbol.moduleIndex || a.symbol.nameSpan.start - b.symbol.nameSpan.start);
  return out;
}

/**
 * The callee one call site names, as a call-hierarchy symbol — the same
 * resolution go-to-definition answers through. Undefined for the callees
 * with no declaration of their own (variants, builtins, dynamic dispatch on
 * a fn value).
 */
function calleeSymbolForCall(doc: AnalysisDoc, call: CallExpr): CallHierarchySymbol | undefined {
  const analysis = doc.analysis;
  const asDecl = (decl: FnLikeDecl): CallHierarchySymbol => symbolForFnDecl(doc, decl, targetForFnDecl(doc, decl));
  // A variant constructor (`Color.Red(...)`) is not a call.
  if (analysis?.enumCtors.has(call) === true) return undefined;
  // A builtin call (`s.len()`) has no user declaration to name.
  if (analysis?.builtinCalls.has(call) === true) return undefined;
  // A dispatch through a fn-typed value is dynamic.
  if (analysis?.fnCalls.has(call) === true) return undefined;

  const mangled = analysis?.methodCalls.get(call) ?? analysis?.genericCalls.get(call) ?? analysis?.overloadCalls.get(call);
  if (mangled !== undefined) {
    const decl = analysis?.fnDecls.get(mangled);
    return decl !== undefined ? asDecl(decl) : undefined;
  }
  // A `dyn Trait` receiver's dispatch names the trait method it resolves to.
  const dyn = analysis?.dynMethodCalls.get(call);
  if (dyn !== undefined) {
    const trait = findTraitDecl(doc.module, dyn.traitName);
    const method = trait?.methods[dyn.methodIndex];
    if (trait !== undefined && method !== undefined) {
      const target = traitMethodTarget(doc, method, trait);
      const moduleIndex = target.moduleIndex ?? 0;
      const base = moduleBaseOf(doc, moduleIndex);
      return {
        name: method.name,
        kind: SymbolKind.Method,
        moduleIndex,
        declSpan: { start: method.span.start - base, end: method.span.end - base },
        nameSpan: target.nameSpan,
        target,
      };
    }
    return undefined;
  }

  const callee = call.callee;
  if (callee.kind === "IdentExpr") {
    const decl =
      (analysis?.fnDecls.get(callee.name) as FnLikeDecl | undefined) ??
      findFnDecl(doc.module, callee.name) ??
      findExternDecl(doc.module, callee.name);
    return decl !== undefined ? asDecl(decl) : undefined;
  }
  if (callee.kind === "PathExpr") {
    const segments = plainPathSegments(callee);
    if (segments.length === 2) {
      const target = importedItemTarget(doc, segments[0]!, segments[1]!);
      if (target !== null && target.kind === "fn") {
        const node = fnNodeForTarget(doc, target);
        return node !== undefined ? symbolForFnDecl(doc, node.decl, target) : undefined;
      }
      return undefined;
    }
    if (segments.length === 1) {
      const decl: FnLikeDecl | undefined =
        findFnDecl(doc.module, segments[0]!) ?? findExternDecl(doc.module, segments[0]!);
      return decl !== undefined ? asDecl(decl) : undefined;
    }
  }
  return undefined;
}

/** The `CallExpr` nodes of one expression, callee objects included. */
function collectCallsInExpr(expr: Expr, out: CallExpr[]): void {
  switch (expr.kind) {
    case "CallExpr":
      out.push(expr);
      collectCallsInExpr(expr.callee, out);
      for (const arg of expr.args) collectCallsInExpr(arg, out);
      return;
    case "UnaryExpr":
      collectCallsInExpr(expr.operand, out);
      return;
    case "BinaryExpr":
      collectCallsInExpr(expr.left, out);
      collectCallsInExpr(expr.right, out);
      return;
    case "FieldExpr":
      collectCallsInExpr(expr.object, out);
      return;
    case "IndexExpr":
      collectCallsInExpr(expr.object, out);
      collectCallsInExpr(expr.index, out);
      return;
    case "SliceExpr":
      collectCallsInExpr(expr.object, out);
      collectCallsInExpr(expr.start, out);
      if (expr.end !== undefined) collectCallsInExpr(expr.end, out);
      return;
    case "TryExpr":
    case "CastExpr":
      collectCallsInExpr(expr.expr, out);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") collectCallsInExpr(part.expr, out);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) collectCallsInExpr(field.value, out);
      if (expr.base !== undefined) collectCallsInExpr(expr.base, out);
      return;
    case "TupleExpr":
      for (const elem of expr.elems) collectCallsInExpr(elem, out);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      for (const elem of expr.elems) collectCallsInExpr(elem, out);
      return;
    case "MapLitExpr":
      for (const entry of expr.entries) {
        collectCallsInExpr(entry.key, out);
        collectCallsInExpr(entry.value, out);
      }
      return;
    case "BlockExpr":
      collectCallsInBlock(expr, out);
      return;
    case "LoopExpr":
      collectCallsInBlock(expr.body, out);
      return;
    case "IfExpr":
      collectCallsInExpr(expr.cond, out);
      collectCallsInBlock(expr.thenBranch, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "BlockExpr") collectCallsInBlock(expr.elseBranch, out);
        else collectCallsInExpr(expr.elseBranch, out);
      }
      return;
    case "MatchExpr":
      collectCallsInExpr(expr.scrutinee, out);
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) collectCallsInExpr(arm.guard, out);
        collectCallsInExpr(arm.body, out);
      }
      return;
    default:
      return;
  }
}

function collectCallsInBlock(block: BlockExpr, out: CallExpr[]): void {
  for (const stmt of block.stmts) collectCallsInStmt(stmt, out);
  if (block.tail !== undefined) collectCallsInExpr(block.tail, out);
}

function collectCallsInStmt(stmt: Stmt, out: CallExpr[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      collectCallsInExpr(stmt.init, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind !== "VarTarget") collectCallsInExpr(stmt.target.object, out);
      if (stmt.target.kind === "IndexTarget") collectCallsInExpr(stmt.target.index, out);
      collectCallsInExpr(stmt.value, out);
      return;
    case "ExprStmt":
      collectCallsInExpr(stmt.expr, out);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) collectCallsInExpr(stmt.value, out);
      return;
    case "WhileStmt":
      collectCallsInExpr(stmt.cond, out);
      collectCallsInBlock(stmt.body, out);
      return;
    case "ForStmt":
      if (stmt.iterable.kind === "range") {
        collectCallsInExpr(stmt.iterable.start, out);
        collectCallsInExpr(stmt.iterable.end, out);
      } else {
        collectCallsInExpr(stmt.iterable.expr, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        collectCallsInExpr(stmt.second.iterable.expr, out);
      }
      collectCallsInBlock(stmt.body, out);
      return;
    default:
      return;
  }
}

// --- Implementations --------------------------------------------------------

/** One impl block, in its own file's coordinates. */
export interface TraitImplSite {
  moduleIndex: number;
  /** The impl block's span, in that module file's own coordinates. */
  span: Span;
  /** The impl's target type, as the merged AST spells it (`Point`, `Pair[T]`). */
  targetType: string;
}

/**
 * The impl blocks implementing the trait the position names: the trait's own
 * declaration, any use in a type position (`dyn Trait`, a bound, an impl
 * header) — or a trait-typed binding's use, whose resolved `dyn` type names
 * the trait. The impls come from the merged module, so the answer spans the
 * analyzed document's whole import closure — the project's files as the
 * session knows them; a file no open document imports is outside every
 * query's reach, exactly as for references. Null when the position resolves
 * to nothing trait-shaped; empty when the trait has no impl yet.
 */
export function implementationsOf(doc: AnalysisDoc, position: LspPosition): TraitImplSite[] | null {
  const target = resolveRenameTargetAt(doc, position);
  if (target === null || target === undefined) return null;
  let traitName: string | undefined;
  if (target.kind === "trait") {
    traitName = target.qualifiedName ?? target.name;
  } else if (target.kind === "local") {
    // A trait-typed use: the binding's resolved `dyn` type names the trait.
    const fn = findEnclosingFn(doc.module, positionToOffset(doc.text, position));
    if (fn !== undefined && doc.analysis !== undefined) {
      const binding = visibleLocalAt(fn, positionToOffset(doc.text, position), target.name, doc.analysis);
      const type = binding?.resolvedType;
      if (type !== undefined && type.kind === "dyn") traitName = type.traitName;
    }
  }
  if (traitName === undefined) return null;

  const sites: TraitImplSite[] = [];
  for (const item of doc.module.items) {
    if (item.kind !== "ImplDecl" || item.traitName === undefined || item.traitName === "<error>") {
      continue;
    }
    if (item.traitName !== traitName) continue;
    const moduleIndex = moduleIndexForSpan(doc, item.span);
    const base = moduleBaseOf(doc, moduleIndex);
    sites.push({
      moduleIndex,
      span: { start: item.span.start - base, end: item.span.end - base },
      targetType: formatTypeExpr(item.targetType),
    });
  }
  sites.sort((a, b) => a.moduleIndex - b.moduleIndex || a.span.start - b.span.start);
  return sites;
}

// --- Inline variable --------------------------------------------------------

/** The inline-variable action: the binding's name and its edits. */
export interface InlineVariableEdit {
  name: string;
  /** The use-site replacement and the declaration removal, disjoint. */
  edits: LspTextEdit[];
}

/** The let statements of the merged module, innermost first for a position. */
function letStmtsOf(module: Module): LetStmt[] {
  const out: LetStmt[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "LetStmt") {
      out.push(node as unknown as LetStmt);
      return;
    }
    if (typeof node.kind !== "string") {
      for (const child of Object.values(node)) visit(child);
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return out;
}

/**
 * The initializer kinds the inline action refuses outright: a control-flow
 * expression or a closure cannot be spliced into an arbitrary expression
 * position, and a block's assignments would move with it.
 */
const INLINE_REFUSED_INIT_KINDS = new Set(["BlockExpr", "IfExpr", "MatchExpr", "ClosureExpr"]);

/**
 * The print-family builtins the purity law refuses: they write to the host's
 * output, and inlining would move the write to the use site's point in the
 * program's output.
 */
const PRINT_FAMILY_FNS = new Set(["print", "println", "eprint", "eprintln"]);

/** The builtin method names that write through their receiver. */
const MUTATING_METHOD_NAMES = new Set([
  "push",
  "pop",
  "insert",
  "removeAt",
  "remove",
  "set",
  "setUnchecked",
  "clear",
  "truncate",
  "store",
  "storeUnchecked",
]);

/**
 * The inline purity law, stated so a refusal reads as the rule rather than a
 * mood: the initializer must be side-effect-free, judged as
 *
 * - no control-flow expression or closure (they cannot splice into an
 *   arbitrary expression position);
 * - a call is pure only when every callee it resolves to is a user fn whose
 *   own body passes the same law — checked transitively, depth-bounded, with
 *   a seen-set so recursion cannot loop;
 * - an extern fn, a print-family builtin, a builtin method (mutators hide
 *   among the readers and the table cannot tell them apart cheaply), a
 *   `dyn` dispatch, a call through a fn-typed value, and a generic or
 *   overload instance the tables expose no body for all refuse — each one's
 *   purity is exactly what this law cannot prove.
 */
function initializerPurityRefusal(doc: AnalysisDoc, expr: Expr, seen: Set<FnDecl>, depth: number): string | undefined {
  if (INLINE_REFUSED_INIT_KINDS.has(expr.kind)) {
    return "the initializer is a control-flow or closure expression";
  }
  switch (expr.kind) {
    case "CallExpr": {
      const analysis = doc.analysis;
      // A variant constructor is a value; a builtin call's purity is exactly
      // what the law cannot prove (mutators hide among the readers).
      if (analysis?.enumCtors.has(expr) === true) {
        for (const arg of expr.args) {
          const reason = initializerPurityRefusal(doc, arg, seen, depth);
          if (reason !== undefined) return reason;
        }
        return undefined;
      }
      if (analysis?.builtinCalls.has(expr) === true) {
        return "the initializer calls a builtin";
      }
      const mangled =
        analysis?.methodCalls.get(expr) ?? analysis?.genericCalls.get(expr) ?? analysis?.overloadCalls.get(expr);
      if (mangled !== undefined) {
        if (analysis?.mutMethodCalls.has(expr) === true) {
          return "the initializer calls a mutating method";
        }
        const decl = analysis?.fnDecls.get(mangled);
        if (decl === undefined) return "the initializer calls a body the analysis cannot read";
        const nested = callTargetPurity(doc, decl, seen, depth);
        if (nested !== undefined) return nested;
      } else if (analysis?.dynMethodCalls.has(expr) === true) {
        return "the initializer dispatches through a trait object";
      } else if (analysis?.fnCalls.has(expr) === true) {
        return "the initializer calls through a function value";
      } else {
        const callee = expr.callee;
        let name: string | undefined;
        if (callee.kind === "IdentExpr") name = callee.name;
        else if (callee.kind === "PathExpr" && callee.segments.length === 1) name = callee.segments[0];
        if (name !== undefined && PRINT_FAMILY_FNS.has(name)) {
          return "the initializer prints";
        }
        const externDecl = name !== undefined ? findExternDecl(doc.module, name) : undefined;
        if (externDecl !== undefined) {
          return "the initializer calls an extern";
        }
        const decl =
          name !== undefined
            ? ((analysis?.fnDecls.get(name) as FnDecl | undefined) ?? findFnDecl(doc.module, name))
            : undefined;
        if (decl === undefined) return "the initializer calls something the analysis cannot resolve";
        const nested = callTargetPurity(doc, decl, seen, depth);
        if (nested !== undefined) return nested;
      }
      for (const arg of expr.args) {
        const reason = initializerPurityRefusal(doc, arg, seen, depth);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
    default: {
      for (const child of childExprs(expr)) {
        const reason = initializerPurityRefusal(doc, child, seen, depth);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
  }
}

/** The transitive half of the purity law: one user fn's body. */
function callTargetPurity(doc: AnalysisDoc, decl: FnDecl, seen: Set<FnDecl>, depth: number): string | undefined {
  if (seen.has(decl)) return undefined; // recursion: already being checked
  if (depth > 12) return "the initializer's call chain is too deep to prove pure";
  seen.add(decl);
  const inner = new Set<FnDecl>();
  for (const stmt of decl.body.stmts) {
    const reason = stmtPurityRefusal(doc, stmt, inner, depth + 1);
    if (reason !== undefined) return reason;
  }
  if (decl.body.tail !== undefined) {
    const reason = initializerPurityRefusal(doc, decl.body.tail, inner, depth + 1);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

function stmtPurityRefusal(doc: AnalysisDoc, stmt: Stmt, seen: Set<FnDecl>, depth: number): string | undefined {
  switch (stmt.kind) {
    case "LetStmt":
      return initializerPurityRefusal(doc, stmt.init, seen, depth);
    case "ExprStmt":
      return initializerPurityRefusal(doc, stmt.expr, seen, depth);
    case "ReturnStmt":
      return stmt.value !== undefined ? initializerPurityRefusal(doc, stmt.value, seen, depth) : undefined;
    default:
      // An assignment, a loop, a `for` — a side effect the law refuses.
      return "the initializer's call chain assigns or loops";
  }
}

/** The direct child expressions of one expression (empty for leaves). */
function childExprs(expr: Expr): Expr[] {
  switch (expr.kind) {
    case "UnaryExpr":
      return [expr.operand];
    case "BinaryExpr":
      return [expr.left, expr.right];
    case "FieldExpr":
      return [expr.object];
    case "IndexExpr":
      return [expr.object, expr.index];
    case "SliceExpr":
      return expr.end !== undefined ? [expr.object, expr.start, expr.end] : [expr.object, expr.start];
    case "TryExpr":
    case "CastExpr":
      return [expr.expr];
    case "InterpStringExpr":
      return expr.parts.filter((part) => part.kind === "expr").map((part) => (part as { expr: Expr }).expr);
    case "StructLitExpr":
      return [...expr.fields.map((field) => field.value), ...(expr.base !== undefined ? [expr.base] : [])];
    case "TupleExpr":
      return [...expr.elems];
    case "ArrayLitExpr":
    case "SetLitExpr":
      return [...expr.elems];
    case "MapLitExpr":
      return expr.entries.flatMap((entry) => [entry.key, entry.value]);
    default:
      return [];
  }
}

/**
 * The inline-variable action for the `let` binding the position names — on
 * the declaration or on its one use. The single use is replaced with the
 * initializer's written text (parenthesized when the initializer is not an
 * atom, so `a + b` never re-binds inside the use's operators) and the
 * declaration's line is removed.
 *
 * Refusals, each returned as a readable message: the binding is destructured
 * or deferred; it is `let mut` (the use may write through it); it has zero
 * or several uses; the initializer fails the purity law (see
 * `initializerPurityRefusal`); or a name the initializer reads resolves to a
 * different binding at the use site — a shadowing collision that would
 * silently change the meaning. Null when the position is not on a `let`
 * binding or its use at all.
 */
export function inlineVariableAction(doc: AnalysisDoc, position: LspPosition): InlineVariableEdit | string | null {
  const offset = positionToOffset(doc.text, position);
  const allLets = letStmtsOf(doc.module);

  // The binding: the let the position sits on, or the one a use resolves to.
  let target: LetStmt | undefined;
  let best: LetStmt | undefined;
  for (const decl of allLets) {
    if (spanContainsInclusive(decl.span, offset)) {
      if (best === undefined || decl.span.end - decl.span.start <= best.span.end - best.span.start) {
        best = decl;
      }
    }
  }
  const word = wordAt(doc, offset);
  if (best === undefined && word !== undefined) {
    const resolved = resolveIdent(doc, offset, word);
    if (resolved !== null && resolved.kind === "local") {
      target = allLets.find((decl) => sameSpan(decl.nameSpan, resolved.nameSpan));
    }
  } else if (best !== undefined) {
    // A caret on the initializer's own name refers to an outer binding of the
    // same name, not to the binding being declared: resolve the word first.
    const resolved = word !== undefined ? resolveIdent(doc, offset, word) : null;
    if (resolved !== null && resolved.kind === "local" && !sameSpan(resolved.nameSpan, best.nameSpan)) {
      target = allLets.find((decl) => sameSpan(decl.nameSpan, resolved.nameSpan)) ?? best;
    } else {
      target = best;
    }
  }
  if (target === undefined) return null;

  if (target.destructure !== undefined) {
    return "the binding destructures a tuple — inline works on a single-name binding";
  }
  if (target.deferred === true) {
    return "the binding is a deferred declaration with no initializer";
  }
  if (target.isMut) {
    return "'let mut' bindings refuse: the use may write through the binding";
  }

  const uses = collectReferences(doc, { kind: "local", name: target.name, nameSpan: target.nameSpan }, false);
  if (uses.length === 0) return "the binding is never used — delete it instead";
  if (uses.length > 1) return `'${target.name}' has ${uses.length} uses — only a single-use binding inlines`;
  const use = uses[0]!;

  const refusal = initializerPurityRefusal(doc, target.init, new Set(), 0);
  if (refusal !== undefined) return `cannot inline: ${refusal}`;

  // Shadowing law: every name the initializer reads must resolve to the same
  // binding at the use site as at the declaration, or the inlined copy would
  // silently change meaning. Pattern bindings declared inside the
  // initializer fail this naturally (they are not visible at the use site).
  const identSpans: Span[] = [];
  collectIdentSpansInExpr(target.init, doc.text, identSpans);
  for (const span of identSpans) {
    const name = doc.text.slice(span.start, span.end);
    const atInit = resolveIdent(doc, span.start, name);
    const atUse = resolveIdent(doc, use.start, name);
    const same =
      atInit !== null &&
      atUse !== null &&
      atInit.kind === atUse.kind &&
      sameSpan(atInit.nameSpan, atUse.nameSpan);
    if (!same) {
      return `'${name}' does not resolve to the same binding at the use site — the inline would change its meaning`;
    }
  }

  // The use-site replacement: the initializer's written text, parenthesized
  // when it is not an atom (`a + b` at `d * 2` must not re-bind).
  const initText = doc.text.slice(target.init.span.start, target.init.span.end);
  const needsParens = !isAtomExpr(target.init);
  const replacement = needsParens ? `(${initText})` : initText;

  // The declaration removal: a whole-line `let` takes its line (and the
  // newline) with it; one wedged between other code is cut in place.
  const declStart = lineStartOf(doc.text, target.span.start);
  const declEnd = lineEndOf(doc.text, target.span.end);
  const wholeLine =
    isBlankRange(doc.text, declStart, target.span.start) && isBlankRange(doc.text, target.span.end, declEnd);
  let delStart = target.span.start;
  let delEnd = target.span.end;
  if (wholeLine) {
    delStart = declStart;
    delEnd = declEnd < doc.text.length && doc.text[declEnd] === "\n" ? declEnd + 1 : declEnd;
  }

  const edits: LspTextEdit[] = [
    { range: spanToRange(doc.text, { start: delStart, end: delEnd }), newText: "" },
    { range: spanToRange(doc.text, use), newText: replacement },
  ];
  // Ascending position order, the same law rename's edits follow.
  edits.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
  return { name: target.name, edits };
}

/** Whether an expression splices into any operator position without parens. */
function isAtomExpr(expr: Expr): boolean {
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
    case "BoolLitExpr":
    case "CharLitExpr":
    case "StringLitExpr":
    case "BytesLitExpr":
    case "InterpStringExpr":
    case "UnitLitExpr":
    case "IdentExpr":
    case "PathExpr":
    case "CallExpr":
    case "FieldExpr":
    case "IndexExpr":
    case "StructLitExpr":
    case "TupleExpr":
    case "ArrayLitExpr":
    case "MapLitExpr":
    case "SetLitExpr":
      return true;
    default:
      return false;
  }
}

/** The identifier word at an offset, or undefined when none is there. */
function wordAt(doc: AnalysisDoc, offset: number): string | undefined {
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token !== undefined && token.kind === "Ident") return token.text;
  return undefined;
}

// --- Extract function -------------------------------------------------------

/**
 * The extract-function action for a selection of whole statements inside one
 * block of one function of the analyzed document. The new fn is inserted
 * above the current one; its parameters are the free variables the selection
 * reads (each spelled `mut x: T` when the selection writes through it — the
 * one-mutability law's parameter form); the call site replaces the selection.
 *
 * What comes back:
 * - no value — the selection's last statement is a plain statement and the
 *   call site is `extractedFn(args);`;
 * - the tail's value — when the selection covers the block's tail
 *   expression, the new fn returns it and the call site is the tail
 *   expression `extractedFn(args)`;
 * - one escaped binding — when exactly one binding declared in the selection
 *   is used after it, the new fn returns it as its tail and the call site is
 *   `let name = extractedFn(args);` (`let mut` when the binding is one).
 *
 * Refusals, each a readable message: the selection spans a block or match
 * boundary or covers only part of a statement; it carries a `return`, or a
 * `break`/`continue` targeting a loop outside the selection; it reads
 * `self`; several bindings escape; a free variable's type cannot be named;
 * or the enclosing fn lives in an imported module (extract edits one file).
 */
export interface ExtractFunctionEdit {
  fnName: string;
  /** The new fn's first line, for the action's title. */
  signature: string;
  /** The insertion above the enclosing fn and the call-site replacement. */
  edits: LspTextEdit[];
}

interface ExtractedRegion {
  block: BlockExpr;
  /** The whole statements the selection covers, in source order. */
  stmts: Stmt[];
  /** The block's tail expression, when the selection covers it. */
  tail?: Expr;
  /** First covered statement's start .. last covered unit's end. */
  region: Span;
}

/**
 * The deepest block containing the whole selection, with the statements it
 * covers. `"no-block"` when no single block holds both ends — the caller
 * names match arms when that is the boundary the selection crossed;
 * `"partial"` when a block holds them but the selection covers only part of
 * a statement (or the tail), which cannot extract.
 */
function extractRegionInBlocks(
  module: Module,
  start: number,
  end: number,
): { ok: true; region: ExtractedRegion } | { ok: false; reason: "no-block" | "partial" } {
  const blocks: BlockExpr[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "BlockExpr") {
      blocks.push(node as unknown as BlockExpr);
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  let best: BlockExpr | undefined;
  for (const block of blocks) {
    if (spanContainsInclusive(block.span, start) && spanContainsInclusive(block.span, end)) {
      if (best === undefined || block.span.end - block.span.start <= best.span.end - best.span.start) {
        best = block;
      }
    }
  }
  if (best === undefined) return { ok: false, reason: "no-block" };
  const stmts = best.stmts.filter((stmt) => stmt.span.end > start && stmt.span.start < end);
  const tailCovered =
    best.tail !== undefined && best.tail.span.end > start && best.tail.span.start < end;
  for (const stmt of stmts) {
    if (stmt.span.start < start || stmt.span.end > end) return { ok: false, reason: "partial" };
  }
  if (tailCovered && (best.tail!.span.start < start || best.tail!.span.end > end)) {
    return { ok: false, reason: "partial" };
  }
  if (stmts.length === 0 && !tailCovered) return { ok: false, reason: "partial" };
  const lastEnd = tailCovered ? best.tail!.span.end : stmts[stmts.length - 1]!.span.end;
  const firstStart = stmts.length > 0 ? stmts[0]!.span.start : best.tail!.span.start;
  return {
    ok: true,
    region: {
      block: best,
      stmts,
      ...(tailCovered ? { tail: best.tail } : {}),
      region: { start: firstStart, end: lastEnd },
    },
  };
}

/**
 * Every local binding the selection reads but does not declare, with the
 * offsets it is read at — the free variables that become parameters — plus
 * the bindings the selection declares that the rest of the fn uses (the
 * escapees).
 */
interface FreeReads {
  /** name -> the reads (each with the offset the name resolves from). */
  params: Map<string, { nameSpan: Span; reads: Span[]; isMut: boolean }>;
  /** name -> the escapee's binding, for the return-value spelling. */
  escapees: Map<string, { nameSpan: Span; isMut: boolean }>;
}

function collectFreeReads(doc: AnalysisDoc, fn: FnDecl, region: ExtractedRegion, fnEnd: number): FreeReads {
  const params = new Map<string, { nameSpan: Span; reads: Span[]; isMut: boolean }>();
  const escapees = new Map<string, { nameSpan: Span; isMut: boolean }>();
  const considerUse = (span: Span, word: string): void => {
    const resolved = resolveIdent(doc, span.start, word);
    if (resolved === null || resolved.kind !== "local") return;
    const inside = resolved.nameSpan.start >= region.region.start && resolved.nameSpan.end <= region.region.end;
    if (inside) {
      // Declared by the selection: an escapee candidate, resolved by the
      // caller's use-after walk. Reads inside stay local to the new fn.
      return;
    }
    const entry = params.get(word);
    if (entry === undefined) {
      params.set(word, { nameSpan: resolved.nameSpan, reads: [span], isMut: false });
    } else if (!sameSpan(entry.nameSpan, resolved.nameSpan)) {
      // The same word names two outer bindings — the later read shadows.
      // Both stay separate parameters keyed by span; the entry keeps the first.
      const shadowKey = `${word}#${resolved.nameSpan.start}`;
      if (!params.has(shadowKey)) {
        params.set(shadowKey, { nameSpan: resolved.nameSpan, reads: [span], isMut: false });
      } else {
        params.get(shadowKey)!.reads.push(span);
      }
    } else {
      entry.reads.push(span);
    }
  };
  const considerDeclared = (nameSpan: Span, name: string, isMut: boolean): void => {
    // A binding the selection declares: an escapee when the rest of the fn
    // uses it after the region.
    if (escapees.has(name)) return;
    const after = collectReferences(doc, { kind: "local", name, nameSpan }, false).filter(
      (span) => span.start >= region.region.end && span.start <= fnEnd,
    );
    if (after.length > 0) escapees.set(name, { nameSpan, isMut });
  };

  const walkPattern = (pattern: Pattern): void => {
    if (pattern.kind === "IdentPat") considerDeclared(pattern.span, pattern.name, false);
    else if (pattern.kind === "VariantPat") for (const field of pattern.fields) walkPattern(field);
    else if (pattern.kind === "StructPat") for (const field of pattern.fields) walkPattern(field.pattern);
    else if (pattern.kind === "OrPat") for (const alt of pattern.alts) walkPattern(alt);
  };
  const walkDestructure = (elems: Compiler.DestructureElem[]): void => {
    for (const elem of elems) {
      if (elem.kind === "name") {
        if (!elem.wildcard) considerDeclared(elem.nameSpan, elem.name, false);
      } else {
        walkDestructure(elem.pattern.elems);
      }
    }
  };
  const walkStmt = (stmt: Stmt): void => {
    switch (stmt.kind) {
      case "LetStmt": {
        if (stmt.destructure !== undefined) {
          walkDestructure(stmt.destructure.elems);
        } else {
          considerDeclared(stmt.nameSpan, stmt.name, stmt.isMut);
        }
        collectIdentSpansInExpr(stmt.init, doc.text, useSpans);
        return;
      }
      case "AssignStmt": {
        // A write through a name: the site is recorded and judged after the
        // parameters exist (see the markMut pass below the walk).
        const spans: Span[] = [];
        if (stmt.target.kind === "VarTarget") {
          writeSites.push({ span: stmt.target.span, word: stmt.target.name });
        } else {
          collectIdentSpansInExpr(stmt.target.object, doc.text, spans);
        }
        if (stmt.target.kind === "IndexTarget") collectIdentSpansInExpr(stmt.target.index, doc.text, spans);
        for (const span of spans) writeSites.push({ span, word: doc.text.slice(span.start, span.end) });
        const valueSpans: Span[] = [];
        collectIdentSpansInExpr(stmt.value, doc.text, valueSpans);
        for (const span of valueSpans) considerUse(span, doc.text.slice(span.start, span.end));
        return;
      }
      case "ExprStmt":
      case "ReturnStmt": {
        const expr = stmt.kind === "ExprStmt" ? stmt.expr : stmt.value;
        if (expr !== undefined) {
          // A statement-position `loop` is an expression now: its body's
          // statements recurse through walkStmt (their declarations and uses
          // answer the way a while body's do), its tail stays the ordinary
          // ident walk.
          if (expr.kind === "LoopExpr") {
            for (const inner of expr.body.stmts) walkStmt(inner);
            if (expr.body.tail !== undefined) collectIdentSpansInExpr(expr.body.tail, doc.text, useSpans);
            return;
          }
          collectIdentSpansInExpr(expr, doc.text, useSpans);
        }
        return;
      }
      case "WhileStmt":
        if (stmt.letPattern !== undefined) walkPattern(stmt.letPattern);
        collectIdentSpansInExpr(stmt.cond, doc.text, useSpans);
        for (const inner of stmt.body.stmts) walkStmt(inner);
        if (stmt.body.tail !== undefined) collectIdentSpansInExpr(stmt.body.tail, doc.text, useSpans);
        return;
      case "ForStmt":
        if (stmt.destructure === undefined) considerDeclared(stmt.nameSpan, stmt.name, stmt.mutVars === true);
        else walkDestructure(stmt.destructure.elems);
        if (stmt.iterable.kind === "range") {
          collectIdentSpansInExpr(stmt.iterable.start, doc.text, useSpans);
          collectIdentSpansInExpr(stmt.iterable.end, doc.text, useSpans);
        } else {
          collectIdentSpansInExpr(stmt.iterable.expr, doc.text, useSpans);
        }
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          collectIdentSpansInExpr(stmt.second.iterable.expr, doc.text, useSpans);
        }
        for (const inner of stmt.body.stmts) walkStmt(inner);
        if (stmt.body.tail !== undefined) collectIdentSpansInExpr(stmt.body.tail, doc.text, useSpans);
        return;
      default:
        return;
    }
  };
  const useSpans: Span[] = [];
  const writeSites: Array<{ span: Span; word: string }> = [];
  const markMutAt = (span: Span, word: string): void => {
    const resolved = resolveIdent(doc, span.start, word);
    if (resolved === null || resolved.kind !== "local") return;
    if (resolved.nameSpan.start >= region.region.start && resolved.nameSpan.end <= region.region.end) return;
    for (const entry of params.values()) {
      if (sameSpan(entry.nameSpan, resolved.nameSpan)) entry.isMut = true;
    }
  };

  for (const stmt of region.stmts) walkStmt(stmt);
  if (region.tail !== undefined) collectIdentSpansInExpr(region.tail, doc.text, useSpans);
  for (const span of useSpans) considerUse(span, doc.text.slice(span.start, span.end));
  // The write-through marks run now: the parameters they annotate exist.
  for (const site of writeSites) markMutAt(site.span, site.word);

  // Builtin mutator method calls on a free local (`xs.push(v)`) write through
  // it, as does a call to a user fn whose matching parameter spells `mut`.
  const analysis = doc.analysis;
  const calls: CallExpr[] = [];
  for (const stmt of region.stmts) collectCallsInStmt(stmt, calls);
  if (region.tail !== undefined) collectCallsInExpr(region.tail, calls);
  for (const call of calls) {
    const callee = call.callee;
    if (callee.kind !== "FieldExpr") continue;
    const objectSpans: Span[] = [];
    collectIdentSpansInExpr(callee.object, doc.text, objectSpans);
    const mutatesReceiver =
      (analysis?.mutMethodCalls.has(call) === true) ||
      (analysis?.builtinCalls.has(call) === true && MUTATING_METHOD_NAMES.has(callee.field));
    if (!mutatesReceiver) continue;
    for (const span of objectSpans) markMutAt(span, doc.text.slice(span.start, span.end));
  }
  for (const call of calls) {
    const signature = signatureOfPlainCall(doc, call);
    if (signature === undefined) continue;
    const checkArg = (index: number, arg: Expr): void => {
      const param = signature.params[index];
      const receiverMut = index === 0 && signature.mutSelf === true;
      if (param?.mutBinding !== true && !receiverMut) return;
      const spans: Span[] = [];
      collectIdentSpansInExpr(arg, doc.text, spans);
      for (const span of spans) markMutAt(span, doc.text.slice(span.start, span.end));
    };
    if (call.callee.kind === "FieldExpr") {
      // A method call: arg 0 is the receiver.
      checkArg(0, call.callee.object);
      call.args.forEach((arg, i) => checkArg(i + 1, arg));
    } else {
      call.args.forEach((arg, i) => checkArg(i, arg));
    }
  }
  return { params, escapees };
}

/** The checker signature of a call whose callee resolves by plain name. */
function signatureOfPlainCall(doc: AnalysisDoc, call: CallExpr): FnSignature | undefined {
  const analysis = doc.analysis;
  if (analysis === undefined) return undefined;
  const mangled =
    analysis.methodCalls.get(call) ?? analysis.genericCalls.get(call) ?? analysis.overloadCalls.get(call);
  if (mangled !== undefined) return analysis.functions.get(mangled);
  const callee = call.callee;
  if (callee.kind === "IdentExpr") return analysis.functions.get(callee.name);
  if (callee.kind === "PathExpr" && callee.segments.length === 2) {
    return analysis.functions.get(`${callee.segments[0]}.${callee.segments[1]}`);
  }
  return undefined;
}

/**
 * The extract-function action; see `ExtractFunctionEdit` and the doc comment
 * on the refusal law. Null when the selection is empty or outside any
 * function of the analyzed document.
 */
export function extractFunctionAction(doc: AnalysisDoc, range: LspRange): ExtractFunctionEdit | string | null {
  const start = positionToOffset(doc.text, range.start);
  const end = positionToOffset(doc.text, range.end);
  if (start === end) return null;

  const fn = findEnclosingFn(doc.module, start);
  if (fn === undefined || findEnclosingFn(doc.module, end) !== fn) return null;
  if (fn.span.start >= doc.text.length || fn.span.end > doc.text.length) {
    return "the selection is inside an imported module — extract works within the open file";
  }

  const found = extractRegionInBlocks(doc.module, start, end);
  if (!found.ok) {
    if (found.reason === "no-block") {
      // Name the boundary honestly when it is match arms the selection crossed.
      const startMatch = innermostAstNode(doc.module, start, new Set(["MatchExpr"]));
      const endMatch = innermostAstNode(doc.module, end, new Set(["MatchExpr"]));
      if (startMatch !== undefined && endMatch !== undefined && startMatch !== endMatch) {
        return "the selection spans match arms — select whole statements of one block";
      }
      return "the selection spans a block boundary — select whole statements of one block";
    }
    return "the selection must cover whole statements — extend it or shrink it to full lines of one block";
  }
  const region = found.region;

  // `return` inside the selection would leave the new fn mid-body.
  for (const stmt of region.stmts) {
    if (stmtContainsReturn(stmt)) {
      return "the selection contains a `return` — extract a selection without one";
    }
  }
  if (region.tail !== undefined && exprContainsReturn(region.tail)) {
    return "the selection contains a `return` — extract a selection without one";
  }

  // A `break`/`continue` whose target loop is not inside the selection would
  // jump out of the new fn. Loops fully inside the selection own their breaks.
  const loopRefusal = loopExitRefusal(region.stmts, region.tail);
  if (loopRefusal !== undefined) return loopRefusal;

  const freeReads = collectFreeReads(doc, fn, region, fn.span.end);
  if (freeReads.params.has("self")) {
    return "the selection reads `self` — extracting a method's receiver is not supported";
  }
  if (freeReads.escapees.size > 1) {
    return `the selection declares ${freeReads.escapees.size} bindings the rest of the fn uses — extract a smaller selection`;
  }

  // The parameters, in first-use order, each with a nameable type.
  const ordered = [...freeReads.params.entries()].sort(
    (a, b) => Math.min(...a[1].reads.map((s) => s.start)) - Math.min(...b[1].reads.map((s) => s.start)),
  );
  const paramTexts: string[] = [];
  const paramNames: string[] = [];
  for (const [name, entry] of ordered) {
    const binding = visibleLocalAt(fn, entry.reads[0]!.start, name, doc.analysis);
    const type = binding?.typeText !== undefined && binding.typeText !== "unknown"
      ? binding.typeText
      : binding?.resolvedType !== undefined
        ? formatRhoType(binding.resolvedType)
        : undefined;
    if (type === undefined) {
      return `cannot name the type of '${name}' — write the annotation on the binding first`;
    }
    paramNames.push(name);
    paramTexts.push(entry.isMut ? `mut ${name}: ${type}` : `${name}: ${type}`);
  }

  // The name: `extractedFn`, then numbered, until nothing of the file binds it.
  let fnName = "extractedFn";
  for (let n = 2; ; n++) {
    const taken =
      findFnDecl(doc.module, fnName) !== undefined ||
      findConstDecl(doc.module, fnName) !== undefined ||
      findStructDecl(doc.module, fnName) !== undefined ||
      findEnumDecl(doc.module, fnName) !== undefined ||
      findTraitDecl(doc.module, fnName) !== undefined;
    if (!taken) break;
    fnName = `extractedFn${n}`;
  }

  // The return value: the tail's, one escaped binding's, or none.
  const escapee = freeReads.escapees.size === 1 ? [...freeReads.escapees.entries()][0]! : undefined;
  let returnType: string | undefined;
  if (region.tail !== undefined) {
    const type = doc.analysis?.typeOf.get(region.tail);
    const isUnit = type !== undefined && type.kind === "prim" && type.name === "unit";
    if (type === undefined || (isUnit && escapee === undefined)) {
      returnType = undefined;
    } else {
      returnType = formatRhoType(type);
    }
  } else if (escapee !== undefined) {
    const binding = visibleLocalAt(fn, region.region.end, escapee[0], doc.analysis);
    returnType =
      binding?.typeText !== undefined && binding.typeText !== "unknown"
        ? binding.typeText
        : binding?.resolvedType !== undefined
          ? formatRhoType(binding.resolvedType)
          : undefined;
    if (returnType === undefined) {
      return `cannot name the type of '${escapee[0]}' — write the annotation on the binding first`;
    }
  }

  // The body: the covered statements re-indented one level under the new fn,
  // then the returned value as the tail.
  const firstStart = region.region.start;
  const baseIndent = /^ */.exec(doc.text.slice(lineStartOf(doc.text, firstStart), firstStart))![0];
  const bodySlice = doc.text.slice(firstStart, region.region.end);
  const bodyText = bodySlice
    .split("\n")
    .map((line) => {
      if (line.trim().length === 0) return "";
      const stripped = line.startsWith(baseIndent) ? line.slice(baseIndent.length) : line.replace(/^\s+/, "");
      return `  ${stripped}`;
    })
    .join("\n");
  const tailLine =
    // A covered tail is already the body slice's last line; re-appending it
    // would duplicate. Only an escaped binding becomes an added tail.
    region.tail !== undefined
      ? ""
      : escapee !== undefined
        ? `\n  ${escapee[0]}`
        : "";
  const paramsPart = paramTexts.length > 0 ? `${paramTexts.join(", ")}` : "";
  const retPart = returnType !== undefined && returnType !== "unit" ? ` -> ${returnType}` : "";
  const newFn = `fn ${fnName}(${paramsPart})${retPart} {\n${bodyText}${tailLine}\n}`;

  // The insertion: above the enclosing fn, but above its doc comment when one
  // runs up to the declaration's line (the comment stays the enclosing fn's).
  const fnLine = lineStartOf(doc.text, fn.span.start);
  let insertAt = fnLine;
  for (;;) {
    const prevLineEnd = insertAt - 1;
    if (prevLineEnd <= 0 || doc.text[prevLineEnd] !== "\n") break;
    const prevStart = lineStartOf(doc.text, prevLineEnd);
    const prevText = doc.text.slice(prevStart, prevLineEnd);
    if (!/^\s*\/\/(.*)$/.test(prevText)) break;
    insertAt = prevStart;
  }

  // The call site: a plain statement, a `let` for the escaped binding, or the
  // tail expression without a semicolon.
  const argsPart = paramNames.join(", ");
  let callText: string;
  if (region.tail !== undefined) {
    callText = `${fnName}(${argsPart})`;
  } else if (escapee !== undefined) {
    callText = `${escapee[1].isMut ? "let mut " : "let "}${escapee[0]} = ${fnName}(${argsPart});`;
  } else {
    callText = `${fnName}(${argsPart});`;
  }

  const signature = `fn ${fnName}(${paramsPart})${retPart}`;
  return {
    fnName,
    signature,
    edits: [
      {
        range: spanToRange(doc.text, { start: insertAt, end: insertAt }),
        newText: `${newFn}\n\n`,
      },
      { range: spanToRange(doc.text, region.region), newText: callText },
    ],
  };
}

/** Whether a statement (however nested) carries a `return`. */
function stmtContainsReturn(stmt: Stmt): boolean {
  switch (stmt.kind) {
    case "ReturnStmt":
      return true;
    case "LetStmt":
      return exprContainsReturn(stmt.init);
    case "AssignStmt":
      return exprContainsReturn(stmt.value);
    case "ExprStmt":
      return exprContainsReturn(stmt.expr);
    case "WhileStmt":
      return exprContainsReturn(stmt.cond) || blockContainsReturn(stmt.body);
    case "ForStmt":
      return (
        (stmt.iterable.kind === "range"
          ? exprContainsReturn(stmt.iterable.start) || exprContainsReturn(stmt.iterable.end)
          : exprContainsReturn(stmt.iterable.expr)) ||
        (stmt.second !== undefined &&
          stmt.second.iterable.kind === "expr" &&
          exprContainsReturn(stmt.second.iterable.expr)) ||
        blockContainsReturn(stmt.body)
      );
    default:
      return false;
  }
}

function exprContainsReturn(expr: Expr): boolean {
  switch (expr.kind) {
    case "BlockExpr":
      return blockContainsReturn(expr);
    case "LoopExpr":
      return blockContainsReturn(expr.body);
    case "IfExpr":
      return (
        exprContainsReturn(expr.cond) ||
        blockContainsReturn(expr.thenBranch) ||
        (expr.elseBranch !== undefined &&
          (expr.elseBranch.kind === "BlockExpr" ? blockContainsReturn(expr.elseBranch) : exprContainsReturn(expr.elseBranch)))
      );
    case "MatchExpr":
      return (
        exprContainsReturn(expr.scrutinee) ||
        expr.arms.some((arm) => (arm.guard !== undefined && exprContainsReturn(arm.guard)) || exprContainsReturn(arm.body))
      );
    default:
      return childExprs(expr).some(exprContainsReturn);
  }
}

function blockContainsReturn(block: BlockExpr): boolean {
  return block.stmts.some(stmtContainsReturn) || (block.tail !== undefined && exprContainsReturn(block.tail));
}

/**
 * The readable refusal when the selection carries a `break`/`continue` whose
 * target loop is not fully inside the selection. Loops inside the selection
 * own their unlabeled breaks (the jump stays within the extracted body); a
 * labeled jump is legal only when the labeled loop is inside the selection
 * too. The walk descends through nested statements and expressions, so a
 * `break` inside an `if` inside the selection is judged by the same rule.
 */
function loopExitRefusal(stmts: Stmt[], tail: Expr | undefined): string | undefined {
  const jumpRefusal = (label: string | undefined, inSelectionLoops: string[]): string | undefined => {
    if (label !== undefined) {
      return inSelectionLoops.includes(label)
        ? undefined
        : "the selection jumps to a loop outside it — extract a selection without that `break`/`continue`";
    }
    return inSelectionLoops.length > 0
      ? undefined
      : "the selection breaks or continues a loop outside it — extract a selection without that jump";
  };
  const walkExpr = (expr: Expr, loops: string[]): string | undefined => {
    if (expr.kind === "BlockExpr") return walkBlock(expr, loops);
    if (expr.kind === "IfExpr") {
      if (expr.letPattern !== undefined) {
        const refused = walkExpr(expr.cond, loops);
        if (refused !== undefined) return refused;
        return walkBlock(expr.thenBranch, loops) ?? (expr.elseBranch !== undefined ? walkElse(expr.elseBranch, loops) : undefined);
      }
      const refused = walkExpr(expr.cond, loops);
      if (refused !== undefined) return refused;
      const thenRefusal = walkBlock(expr.thenBranch, loops);
      if (thenRefusal !== undefined) return thenRefusal;
      return expr.elseBranch !== undefined ? walkElse(expr.elseBranch, loops) : undefined;
    }
    if (expr.kind === "MatchExpr") {
      const scrutinee = walkExpr(expr.scrutinee, loops);
      if (scrutinee !== undefined) return scrutinee;
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) {
          const guard = walkExpr(arm.guard, loops);
          if (guard !== undefined) return guard;
        }
        const body = walkExpr(arm.body, loops);
        if (body !== undefined) return body;
      }
      return undefined;
    }
    if (expr.kind === "LoopExpr") {
      // The loop expression is a loop of the selection: its label joins the
      // scope its body's jumps resolve against.
      const inner = expr.label !== undefined ? [...loops, expr.label] : loops;
      return walkBlock(expr.body, inner);
    }
    for (const child of childExprs(expr)) {
      const refused = walkExpr(child, loops);
      if (refused !== undefined) return refused;
    }
    return undefined;
  };
  const walkElse = (branch: BlockExpr | IfExpr, loops: string[]): string | undefined =>
    branch.kind === "BlockExpr" ? walkBlock(branch, loops) : walkExpr(branch, loops);
  const walkBlock = (block: BlockExpr, loops: string[]): string | undefined => {
    for (const stmt of block.stmts) {
      const refused = walkStmt(stmt, loops);
      if (refused !== undefined) return refused;
    }
    return block.tail !== undefined ? walkExpr(block.tail, loops) : undefined;
  };
  const walkStmt = (stmt: Stmt, loops: string[]): string | undefined => {
    switch (stmt.kind) {
      case "BreakStmt":
      case "ContinueStmt":
        return jumpRefusal(stmt.label, loops);
      case "WhileStmt":
      case "ForStmt": {
        const inner = stmt.label !== undefined ? [...loops, stmt.label] : loops;
        const cond =
          stmt.kind === "WhileStmt"
            ? walkExpr(stmt.cond, inner)
            : stmt.kind === "ForStmt"
              ? stmt.iterable.kind === "range"
                ? walkExpr(stmt.iterable.start, inner) ?? walkExpr(stmt.iterable.end, inner)
                : walkExpr(stmt.iterable.expr, inner)
              : undefined;
        if (cond !== undefined) return cond;
        return walkBlock(stmt.body, inner);
      }
      case "LetStmt":
        return walkExpr(stmt.init, loops);
      case "AssignStmt":
        return walkExpr(stmt.value, loops);
      case "ExprStmt":
        return walkExpr(stmt.expr, loops);
      case "ReturnStmt":
        return stmt.value !== undefined ? walkExpr(stmt.value, loops) : undefined;
      default:
        return undefined;
    }
  };
  for (const stmt of stmts) {
    const refused = walkStmt(stmt, []);
    if (refused !== undefined) return refused;
  }
  return tail !== undefined ? walkExpr(tail, []) : undefined;
}
