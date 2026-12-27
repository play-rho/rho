/**
 * The analysis document core: `createAnalysisDoc` and its options, the LSP
 * protocol data structures, the keyword/builtin-surface metadata, the
 * span/coordinate conversion and the signature formatting helpers.
 */

import type * as Compiler from "@play-rho/compiler";
import { errorsUrl, registryEntry } from "@play-rho/compiler/diagnostics";
import { renderDocMarkdown } from "@play-rho/compiler/doc-text";
import {
  ARRAY_METHODS,
  builtinConstructorsOf,
  BYTES_METHODS,
  F32_METHODS,
  F64_METHODS,
  FIXARRAY_METHODS,
  hasConstructorSugar,
  I32_METHODS,
  I64_METHODS,
  MAP_METHODS,
  OPTION_METHODS,
  resolveMethodDocumentation,
  RESULT_METHODS,
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_TYPES,
  SET_METHODS,
  SLICE_METHODS,
  STRING_METHODS,
  WEAK_METHODS,
  type BuiltinFunctionInfo,
  type BuiltinMethodSpec,
  type BuiltinTypeInfo,
  type ResolvedBuiltinConstructor,
} from "@play-rho/compiler/builtins-doc";
import type { AnalysisCompiler, CallExpr, CheckResult, CommentToken, Diagnostic, DiagnosticData, EnumDecl, EnumDef, EnumVariant, Expr, ExternDecl, FnDecl, FnSignature, IdentExpr, Module, PathExpr, ProjectModuleInfo, RhoType, Span, StructDecl, StructDef, Token, TypeExpr, TypeParamBound } from "./compiler-types.js";
import { lintWarnings } from "./lints.js";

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
  resolve?: Compiler.ProjectOptions["resolve"];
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
  /**
   * A check result the caller already holds for this exact text under
   * these exact options. When set, the doc assembles from it and no
   * second check runs — the analysis job hands in the project check it
   * just ran (same resolver, same served files, same lint voice), so a
   * keystroke pays one full load and check of the import closure instead
   * of two. The contract is the caller's: the passed result must be what
   * `check` over this text with these options would return, and the
   * single-file parse fallback (the catch below) never applies — a passed
   * result already ran, or the caller would not hold it.
   */
  analysis?: CheckResult;
  /**
   * The host's parsed-module supply (`ProjectOptions.parsedModules`), riding
   * the standalone check this options object drives: unchanged imports enter
   * it pre-parsed, moved ones parse fresh and refill the cache. Only the
   * standalone path reads it — the `analysis` reuse above assembles from the
   * caller's check result and loads nothing, so the supply never matters
   * there.
   */
  parsedModules?: Compiler.ProjectOptions["parsedModules"];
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
  if (options?.analysis !== undefined) {
    // The caller's own check of this text: assemble from it, run nothing.
    // The shape is exactly what the check path below returns — the merged
    // module (imported nodes carry composite spans past the root text's
    // end), the checker's tables and its diagnostics — so every consumer
    // reads the same doc either way.
    return withLints({
      text,
      tokens,
      comments,
      module: options.analysis.module,
      analysis: options.analysis,
      diagnostics: options.analysis.diagnostics,
    });
  }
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
      ...(options?.parsedModules !== undefined ? { parsedModules: options.parsedModules } : {}),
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
 * diagnostics. The type-reading lints (W0213, W0214, W0215) answer only when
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
  /**
   * The compiler diagnostic's secondary labels, mapped to LSP
   * `relatedInformation`: one entry per note, over this document's URI and
   * the note's own range. Present only where the raise site knows the root
   * cause's second place (the annotation a mismatch came from, the pattern
   * whose dropped bindings a use reads through).
   */
  relatedInformation?: DiagnosticRelatedInformation[];
  /**
   * The compiler's own mechanical fix edits (the diagnostic's
   * `Diagnostic.fix.edits`, passed through in this file's coordinates): the
   * table's compiler-voice fixes reach the editor as the SAME edits
   * `rho lint --fix` applies — one fix, two appliers. Present only when the
   * diagnostic carries edits.
   */
  fixEdits?: LspTextEdit[];
  /**
   * The structured payload the quick-fix layer matches on (the compiler's
   * `Diagnostic.data`, passed through verbatim): `fix` names the mechanical
   * family, the other keys carry the family's values. A code action never
   * parses message text — it reads this.
   */
  data?: DiagnosticData;
}

/** LSP `DiagnosticRelatedInformation` — one secondary label's location and text. */
export interface DiagnosticRelatedInformation {
  location: { uri: string; range: LspRange };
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
   * carry the `import "x";` line insertion here, so picking one leaves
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
 * `importPath` is the import line's path exactly as the build resolves it —
 * the module path, spelled extension-less (`vec` beside the document,
 * `geom/vec` through a dependency root); `module` is the stem the import
 * binds the module to.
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
  "defer",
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
export const KEYWORD_SNIPPETS: Readonly<Record<string, string>> = {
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

/**
 * The builtin type of `name`, if there is one. A lookup over the plain
 * metadata array, not a top-level `Map`: the module's top level stays free of
 * calls, so bundlers can tree-shake everything a page does not use.
 */
export function builtinTypeOf(name: string): BuiltinTypeInfo | undefined {
  return RHO_BUILTIN_TYPES.find((info) => info.name === name);
}

/** The builtin function of `name`, if there is one (see `builtinTypeOf`). */
export function builtinFunctionOf(name: string): BuiltinFunctionInfo | undefined {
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
export const GENERIC_TYPE_PARAMS: Readonly<Record<string, readonly string[]>> = {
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
export function genericTypeSnippet(name: string, params: readonly string[]): string {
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
export function typeDeclCompletion(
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
export function fnCompletionDetail(item: FnDecl, analysis: CheckResult | undefined): string {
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
export function constructorCompletionItems(specs: readonly ResolvedBuiltinConstructor[]): CompletionItem[] {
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
export function lineIndexOf(source: string): {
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

export function diagnosticToLsp(
  source: string,
  diag: Diagnostic,
  uri?: string,
): LspDiagnostic {
  const lspDiag: LspDiagnostic = {
    range: spanToRange(source, { start: diag.start, end: diag.end }),
    severity:
      diag.severity === "warning"
        ? DiagnosticSeverity.Warning
        : diag.severity === "hint"
          ? DiagnosticSeverity.Hint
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
  // The structured did-you-mean travels beside the human clause, and the
  // quick-fix family travels as data — the code actions read the fields,
  // never the message text.
  if (diag.fix !== undefined) {
    lspDiag.fixEdits = diag.fix.edits.map((edit) => ({
      range: spanToRange(source, { start: edit.start, end: edit.end }),
      newText: edit.text,
    }));
  }
  if (diag.data !== undefined) {
    lspDiag.data = diag.data;
  }
  if (diag.suggestion !== undefined) {
    lspDiag.data = { ...(lspDiag.data ?? {}), suggested: diag.suggestion };
  }
  // A note maps to LSP relatedInformation over the diagnostic's own file;
  // a help footer joins the message the way rustc prints it, under the
  // main text.
  if (diag.notes !== undefined && diag.notes.length > 0) {
    lspDiag.relatedInformation = diag.notes.map((note) => ({
      location: {
        uri: uri ?? "",
        range: spanToRange(source, { start: note.start, end: note.end }),
      },
      message: note.message,
    }));
  }
  if (diag.help !== undefined) {
    lspDiag.message = `${diag.message}\n\nhelp: ${diag.help}`;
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
 * checker's E0207 law), and each of those forms renders from its own node
 * fields, so this local renderer spells exactly what the compiler's
 * formatter (`formatConstDefault` in the compiler's format.js) would — kept
 * local because this module references no compiler value at run time (see
 * the file header); the resolved-signature branches carry the checker's own
 * `defaultText` and never consult this.
 */
export function formatConstDefaultText(expr: Expr): string {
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
      // A future prints the designed async name, never the internal
      // `Future$<fnName>` mangled form — the same display the compiler's
      // diagnostics spell (see the def marker's law in the compiler's
      // types.ts).
      if (type.def.future !== undefined) return `Future[${formatRhoType(type.def.future.result)}]`;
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
    // text the formatter would print. A variadic rest spells the element it
    // gathers (`rest: i32...`), the shape the source wrote — never the
    // gathered array (or the refined slice view) the checker builds.
    const params = sig.params
      .map((p, i) => {
        const v = sig.variadic;
        const spelled =
          v !== undefined && i === v.paramIndex
            ? `${formatRhoType(v.elem)}...`
            : formatRhoType(p.type);
        const type = sig.mutSelf === true && i === 0 && p.name === "self"
          ? `mut self: ${spelled}`
          : p.mutBinding === true
            ? `mut ${p.name}: ${spelled}`
            : `${p.name}: ${spelled}`;
        return p.defaultText !== undefined ? `${type} = ${p.defaultText}` : type;
      })
      .join(", ");
    const ret = formatRhoType(sig.returnType);
    // A method with type parameters of its own spells them on the hover —
    // the resolved signature is one instantiation, and the declaration's
    // own parameter list is the law the source wrote.
    const own = typeParamsText(fn.typeParams, fn.typeParamBounds);
    return `${pubPrefix}fn ${sig.name}${own}(${params}) -> ${ret}`;
  }
  // No checker signature: mirror the written declaration exactly the way the
  // compiler's formatter and `rho doc` spell it — the type parameter list
  // kept, the return printed only when written (`-> unit` here would invent
  // source the author never wrote). The resolved branch above stays the
  // display of the checker's answer, unit included.
  const params = fn.params
    .map((p) => {
      if (p.isSelf) return p.mutSelf === true ? "mut self" : "self";
      const variadic = p.variadic === true ? "..." : "";
      const type = p.mutBinding === true
        ? `mut ${p.name}: ${formatTypeExpr(p.type)}${variadic}`
        : `${p.name}: ${formatTypeExpr(p.type)}${variadic}`;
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
    // The variadic rest spells the element it gathers (`rest: i32...`), the
    // same law formatFnSignature carries.
    const params = sig.params
      .map((p, i) => {
        const v = sig.variadic;
        const spelled =
          v !== undefined && i === v.paramIndex
            ? `${formatRhoType(v.elem)}...`
            : formatRhoType(p.type);
        const type = sig.mutSelf === true && i === 0 && p.name === "self"
          ? `mut self: ${spelled}`
          : `${p.name}: ${spelled}`;
        return p.defaultText !== undefined ? `${type} = ${p.defaultText}` : type;
      })
      .join(", ");
    return `(${params}) -> ${formatRhoType(sig.returnType)}`;
  }
  // The written-declaration mirror: the return spelled only when written.
  const params = fn.params
    .map((p) => {
      if (p.isSelf) return p.mutSelf === true ? "mut self" : "self";
      const variadic = p.variadic === true ? "..." : "";
      const type = p.mutBinding === true
        ? `mut ${p.name}: ${formatTypeExpr(p.type)}${variadic}`
        : `${p.name}: ${formatTypeExpr(p.type)}${variadic}`;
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
        return v.payloads.length > 0
          ? `  ${v.name}(${v.payloads.map(formatRhoType).join(", ")}),`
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
    return layout.payloads.length > 0
      ? `${enumName}.${layout.name}(${layout.payloads.map(formatRhoType).join(", ")})`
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
export function docMarkdown(docText: string | undefined): string | undefined {
  if (docText === undefined || docText.trim() === "") return undefined;
  const rendered = renderDocMarkdown(docText, (title) => `**${title}**`);
  return rendered === "" ? undefined : rendered;
}
