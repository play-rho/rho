/**
 * Language services for the playground editor: completions, hover, document
 * symbols and diagnostics, backed by the same analysis the rho language
 * server uses (`@play-rho/lsp/analysis`).
 *
 * The compiler is passed in, not imported — pages load it as their own lazy
 * script and hand it over (see `CompilerApi`), so bundling this module does
 * not pull the compiler along. One analysis pass per source text is shared by
 * every query, and the result is cached until the source changes, so
 * completions and hover answer synchronously off the tables the page's
 * keystroke check already produced.
 *
 * Lines and columns are 1-based, matching the rest of this package (the
 * compiler's `offsetToLineCol` and `LocatedDiagnostic`).
 */

import {
  CompletionItemKind,
  collectReferences,
  completionsAt,
  createAnalysisDoc,
  documentHighlightsAt,
  documentSymbolsOf,
  DocumentHighlightKind,
  hoverAt,
  positionToOffset,
  resolveRenameTargetAt,
  SymbolKind,
  validateRenameName,
  type AnalysisDoc,
  type CompletionItem,
  type DocumentSymbol,
  type Hover,
} from "@play-rho/lsp/analysis";
import type { CompilerApi } from "./api.js";
import { locateDiagnostics, type LocatedDiagnostic } from "./core.js";
import { quickFixesOf, type ServiceQuickFix } from "./fixes.js";

/** What kind of item a completion offers, as a CSS- and UI-friendly name. */
export type ServiceCompletionKind =
  | "keyword"
  | "function"
  | "method"
  | "constructor"
  | "variable"
  | "field"
  | "struct"
  | "enum"
  | "enumMember"
  | "type"
  | "trait"
  | "snippet";

export interface ServiceCompletion {
  label: string;
  /** Signature or description shown next to the label. */
  detail?: string;
  kind?: ServiceCompletionKind;
  /** The text that replaces the typed word when the item is picked, when it is not the label. */
  apply?: string;
  /**
   * An LSP snippet template (`$1` tab stops, `$0` the final cursor) that
   * replaces the typed word when the item is picked: the whole-form keyword
   * templates (`fn $1() {\n  $0\n}`), the trait-method stubs, the struct
   * literal sugar. The editor expands it and walks the tab stops.
   */
  snippet?: string;
  /** The text the typed word is matched against, when it is not the label. */
  filterText?: string;
}

export interface ServiceHover {
  /** The symbol's signature and documentation, as plain text. */
  contents: string;
  /** Offsets of the symbol under the cursor (`[start, end)`), when known. */
  range?: { start: number; end: number };
}

/** What kind of outline entry a document symbol is. */
export type ServiceSymbolKind =
  | "function"
  | "struct"
  | "enum"
  | "trait"
  | "impl"
  | "field"
  | "enumMember"
  | "method";

export interface ServiceSymbol {
  name: string;
  kind: ServiceSymbolKind;
  /** Signature or a short description, e.g. `(a: T, b: T) -> unit`. */
  detail?: string;
  /** Offsets of the whole declaration (`[start, end)`). */
  start: number;
  end: number;
  /** Offsets of the declaration's name, for selection and jumping. */
  nameStart: number;
  nameEnd: number;
  children?: ServiceSymbol[];
}

/** One text replacement over half-open `[start, end)` offsets of the source. */
export interface ServiceTextEdit {
  start: number;
  end: number;
  text: string;
}

/** The symbol under a position that a rename may cover. */
export interface ServiceRenameTarget {
  /** The declaration's name as the placeholder for a rename input. */
  name: string;
  /** Offsets of the declaration's name (`[start, end)`). */
  start: number;
  end: number;
}

/** A rename: every occurrence of the symbol as document offsets, ascending. */
export interface ServiceRename {
  edits: ServiceTextEdit[];
}

/** One occurrence of the caret's symbol, with its access kind. */
export interface ServiceHighlight {
  start: number;
  end: number;
  /** `write` for assignment targets and `let` bindings, `read` for uses. */
  kind: "read" | "write" | "text";
}

/** A rejected rename: why the new name (or the position) does not work. */
export interface ServiceRenameError {
  error: string;
}

export interface LanguageService {
  /**
   * The diagnostics of `source` with 1-based line and column numbers — the
   * same pass the other queries of this service read from.
   */
  diagnostics(source: string): LocatedDiagnostic[];
  /**
   * The completions at a 1-based line and column: in-file declarations, the
   * identifiers in scope there, builtin types, builtin functions and the
   * language's keywords. After a `.` it offers the receiver type's fields and
   * methods — a struct's fields with its impl blocks' methods, an enum's impl
   * methods, the builtin methods of string/Array/Bytes/Map/Set and the
   * f32/f64 math intrinsics, and the `Type.new()` constructor sugar when the
   * receiver names a builtin collection type (`Map.` offers `new()`) — after
   * `::` the variants of the enum. Where a type is written only types are
   * offered, a trait among them as the `dyn Trait` item that inserts both
   * words; a trait's bare name is offered only after `dyn`, in a bound and
   * after `impl`. In a value position a collection type completes as its
   * constructor (`Map.new()`), with the map and set literal templates beside
   * it; a deferred binding completes like any local, with its annotated type.
   */
  completions(source: string, line: number, col: number): ServiceCompletion[];
  /** The type or signature of the symbol at a 1-based line and column. */
  hover(source: string, line: number, col: number): ServiceHover | undefined;
  /** The top-level functions, structs, enums, traits and impl blocks of `source`. */
  documentSymbols(source: string): ServiceSymbol[];
  /**
   * The renamable symbol at a 1-based line and column: its name and the
   * offsets of its declaration, or undefined when the position is on
   * whitespace, a keyword, a string, a field or anything else rename does
   * not cover.
   */
  prepareRename(source: string, line: number, col: number): ServiceRenameTarget | undefined;
  /**
   * Every occurrence of the symbol at a 1-based line and column, as
   * document-offset edits in ascending order. Returns the reason as
   * `{ error }` when `newName` is not a legal identifier or is a keyword,
   * and undefined when the position is not renamable. Shadowing-aware: an
   * inner binding of the same name is never touched.
   */
  rename(
    source: string,
    line: number,
    col: number,
    newName: string,
  ): ServiceRename | ServiceRenameError | undefined;
  /**
   * Every reference to the symbol at a 1-based line and column, as
   * `[start, end)` offsets in source order, the declaration included unless
   * `includeDeclaration` is false.
   */
  references(
    source: string,
    line: number,
    col: number,
    includeDeclaration?: boolean,
  ): Array<{ start: number; end: number }>;
  /**
   * Every occurrence of the symbol at a 1-based line and column, as
   * `[start, end)` offsets in source order, with the access kind where the
   * analysis can tell one: `write` for assignment targets and `let` bindings,
   * `read` for plain uses, `text` for introductions it does not provably
   * cover (parameters, pattern bindings, declaration names). Empty when the
   * position is not on a symbol (whitespace, a keyword, a string, a field).
   */
  documentHighlights(
    source: string,
    line: number,
    col: number,
  ): ServiceHighlight[];
  /**
   * The formatted form of `source` (2-space indent, same comments), or
   * undefined when the formatter refuses it: like `rho fmt`, a program the
   * formatter cannot reformat without moving a comment — and a program that
   * does not parse — comes back untouched.
   */
  format(source: string): string | undefined;
  /**
   * The quick fixes whose diagnostics the `[start, end)` offsets cover: the
   * turbofish removal, the close-name rename suggestion, the import of an
   * unknown name when exactly one `siblings` file pub-exports it, and — over
   * a trait impl with unimplemented methods — the action that inserts the
   * missing stubs. The same fixes the language server serves as code actions.
   */
  quickFixes(
    source: string,
    start: number,
    end: number,
    siblings?: ReadonlyArray<{ path: string; source: string }>,
  ): ServiceQuickFix[];
}

/**
 * LSP completion kinds, as the playground names them. A switch, not a
 * top-level table: this module must stay free of side effects, so pages that
 * bundle the package without the language services tree-shake it away.
 */
function completionKindName(kind: number | undefined): ServiceCompletionKind | undefined {
  switch (kind) {
    case CompletionItemKind.Function:
      return "function";
    case CompletionItemKind.Method:
      return "method";
    case CompletionItemKind.Constructor:
      // The `Type.new()` sugar: a constructor's call shape, shown with the
      // method icon the popup styles.
      return "constructor";
    case CompletionItemKind.Snippet:
      // A literal template (`{ $1: $2 }`) or another whole-form insert.
      return "snippet";
    case CompletionItemKind.Field:
      return "field";
    case CompletionItemKind.Variable:
      return "variable";
    case CompletionItemKind.Class:
      return "type";
    case CompletionItemKind.Enum:
      return "enum";
    case CompletionItemKind.Keyword:
      return "keyword";
    case CompletionItemKind.EnumMember:
      return "enumMember";
    case CompletionItemKind.Struct:
      return "struct";
    case CompletionItemKind.Interface:
      return "trait";
    case CompletionItemKind.TypeParameter:
      return "type";
    default:
      return undefined;
  }
}

function symbolKindName(kind: number): ServiceSymbolKind {
  switch (kind) {
    case SymbolKind.Method:
      return "method";
    case SymbolKind.Field:
      return "field";
    case SymbolKind.Enum:
      return "enum";
    case SymbolKind.Interface:
      return "trait";
    case SymbolKind.Function:
      return "function";
    case SymbolKind.EnumMember:
      return "enumMember";
    case SymbolKind.Struct:
      return "struct";
    case SymbolKind.Class:
      // The analysis reports impl blocks as Class, the LSP kind closest to a
      // container of methods; the outline shows them as impl blocks.
      return "impl";
    default:
      return "function";
  }
}

/**
 * The plain text of a hover: the LSP hover carries the signature in a
 * ```rho fence followed by optional prose; a tooltip shows the signature and
 * drops the fence.
 */
function hoverText(contents: { kind: string; value: string }): string {
  const value = contents.value;
  const fence = /```(?:rho)?\r?\n([\s\S]*?)\r?\n```/.exec(value);
  if (fence === null) return value.trim();
  const signature = fence[1]!.trim();
  const extra = value.slice(fence.index + fence[0].length).trim();
  return extra !== "" ? `${signature}\n${extra}` : signature;
}

function completionOf(item: CompletionItem): ServiceCompletion {
  const result: ServiceCompletion = { label: item.label };
  if (item.detail !== undefined) result.detail = item.detail;
  const kind = completionKindName(item.kind);
  if (kind !== undefined) result.kind = kind;
  if (item.insertText !== undefined) {
    // A snippet-format insert text is a template with tab stops, not a
    // literal: it rides in `snippet` and the editor expands it.
    if (item.insertTextFormat === 2) result.snippet = item.insertText;
    else result.apply = item.insertText;
  }
  if (item.filterText !== undefined) result.filterText = item.filterText;
  return result;
}

function symbolOf(source: string, symbol: DocumentSymbol): ServiceSymbol {
  const result: ServiceSymbol = {
    name: symbol.name,
    kind: symbolKindName(symbol.kind),
    start: positionToOffset(source, symbol.range.start),
    end: positionToOffset(source, symbol.range.end),
    nameStart: positionToOffset(source, symbol.selectionRange.start),
    nameEnd: positionToOffset(source, symbol.selectionRange.end),
  };
  if (symbol.detail !== undefined) result.detail = symbol.detail;
  if (symbol.children !== undefined) {
    result.children = symbol.children.map((child) => symbolOf(source, child));
  }
  return result;
}

/**
 * Build a language service on top of the loaded compiler. Every query runs
 * one tokenize + check over the current source (never a WASM compile) and the
 * result is reused until the source changes.
 */
export function createLanguageService(api: CompilerApi): LanguageService {
  let cached: { source: string; doc: AnalysisDoc } | undefined;

  const docFor = (source: string): AnalysisDoc => {
    if (cached !== undefined && cached.source === source) return cached.doc;
    const doc = createAnalysisDoc(api, source);
    cached = { source, doc };
    return doc;
  };

  return {
    diagnostics(source) {
      return locateDiagnostics(api, source, docFor(source).diagnostics);
    },

    completions(source, line, col) {
      const items = completionsAt(docFor(source), {
        line: line - 1,
        character: col - 1,
      });
      return items.map(completionOf);
    },

    hover(source, line, col) {
      const hover: Hover | null = hoverAt(docFor(source), {
        line: line - 1,
        character: col - 1,
      });
      if (hover === null) return undefined;
      const result: ServiceHover = { contents: hoverText(hover.contents) };
      if (hover.range !== undefined) {
        result.range = {
          start: positionToOffset(source, hover.range.start),
          end: positionToOffset(source, hover.range.end),
        };
      }
      return result;
    },

    documentSymbols(source) {
      return documentSymbolsOf(docFor(source)).map((symbol) =>
        symbolOf(source, symbol),
      );
    },

    prepareRename(source, line, col) {
      const target = resolveRenameTargetAt(docFor(source), {
        line: line - 1,
        character: col - 1,
      });
      if (target === null) return undefined;
      return {
        name: target.name,
        start: target.nameSpan.start,
        end: target.nameSpan.end,
      };
    },

    rename(source, line, col, newName) {
      const doc = docFor(source);
      const invalid = validateRenameName(newName);
      if (invalid !== undefined) return { error: invalid };
      const target = resolveRenameTargetAt(doc, {
        line: line - 1,
        character: col - 1,
      });
      if (target === null) return undefined;
      return {
        edits: collectReferences(doc, target, true).map((span) => ({
          start: span.start,
          end: span.end,
          text: newName,
        })),
      };
    },

    references(source, line, col, includeDeclaration = true) {
      const doc = docFor(source);
      const target = resolveRenameTargetAt(doc, {
        line: line - 1,
        character: col - 1,
      });
      if (target === null) return [];
      return collectReferences(doc, target, includeDeclaration).map((span) => ({
        start: span.start,
        end: span.end,
      }));
    },

    documentHighlights(source, line, col) {
      return documentHighlightsAt(docFor(source), {
        line: line - 1,
        character: col - 1,
      }).map((highlight) => ({
        start: positionToOffset(source, highlight.range.start),
        end: positionToOffset(source, highlight.range.end),
        kind:
          highlight.kind === DocumentHighlightKind.Write
            ? ("write" as const)
            : highlight.kind === DocumentHighlightKind.Read
              ? ("read" as const)
              : ("text" as const),
      }));
    },

    format(source) {
      const result = api.formatResult(source);
      // The formatter returns the input untouched when it cannot place every
      // comment or the program does not parse; the service reports that as
      // undefined so a page never applies a lossy format.
      if (result.diagnostics.length > 0 || result.unplacedComments > 0) {
        return undefined;
      }
      return result.text;
    },

    quickFixes(source, start, end, siblings) {
      return quickFixesOf(api, docFor(source), start, end, siblings ?? []);
    },
  };
}
