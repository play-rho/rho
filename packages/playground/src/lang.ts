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
  collectProjectReferences,
  collectReferences,
  completionsAt,
  createAnalysisDoc,
  documentHighlightsAt,
  documentSymbolsOf,
  DocumentHighlightKind,
  findTokenAtOffset,
  formatEnumDecl,
  formatFnSignature,
  formatStructDecl,
  formatTraitDecl,
  hoverAt,
  identifierPrefixAt,
  positionToOffset,
  projectDeclNameSpan,
  resolveRenameTargetAt,
  signatureHelpAt,
  SymbolKind,
  validateRenameName,
  type AnalysisDoc,
  type AutoImportCandidate,
  type CompletionItem,
  type DocumentSymbol,
  type Hover,
  type RenameTarget,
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
  /**
   * The context tier the analysis ranked the item into, lower sorts first:
   * the impl's missing methods, then the locals in scope, the file's own
   * declarations, the builtin calls, the auto-imports (half a step below the
   * builtins — the `3~` tier spelled in the analysis' `sortText`), the
   * keywords, and the builtin types last, so `Array` never outranks an
   * in-scope local however the editor's own matcher scores the prefix.
   * Undefined on the member lists a `.` answers for — that list has one
   * receiver and no tiers.
   */
  rank?: number;
  /**
   * Edits applied alongside the picked completion: the auto-import items
   * carry the `import "x";` line insertion here, in source offsets.
   */
  additionalEdits?: ServiceTextEdit[];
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

/** A rename across the project's tabs: the active file's edits plus the rest. */
export interface ServiceProjectRename {
  /** Edits over the active file's source, ascending. */
  edits: ServiceTextEdit[];
  /** Edits over other tabs' sources, one entry per touched file. */
  fileEdits: Array<{ file: string; edits: ServiceTextEdit[] }>;
}

/** One signature of a call, labeled with its parameters' spans. */
export interface ServiceSignature {
  /** The whole signature label (`fn add(a: i32, b: i32) -> i32`). */
  label: string;
  /** `[start, end)` offsets of each parameter inside the label, when known. */
  params?: Array<{ start: number; end: number }>;
  /** The callee's short description, when it has one (the builtins). */
  documentation?: string;
}

/** The signatures of the call whose argument list the caret sits in. */
export interface ServiceSignatureHelp {
  signatures: ServiceSignature[];
  /** The overload the argument count fits, when one does. */
  activeSignature: number;
  /** The 0-based argument slot the caret fills. */
  activeParameter?: number;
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
   * `.` the variants of the enum. Where a type is written only types are
   * offered, a trait among them as the `dyn Trait` item that inserts both
   * words; a trait's bare name is offered only after `dyn`, in a bound and
   * after `impl`. In a value position a collection type completes as its
   * constructor (`Map.new()`), with the map and set literal templates beside
   * it; a deferred binding completes like any local, with its annotated type.
   * `siblings`, when given, are the project's other tabs: a typed prefix
   * that no in-scope name answers to offers their pub exports as
   * auto-imports — the qualified spelling as the insert, the import line as
   * an additional edit, ranked below the in-file names but above the
   * keywords.
   */
  completions(
    source: string,
    line: number,
    col: number,
    siblings?: ReadonlyArray<{ path: string; source: string }>,
  ): ServiceCompletion[];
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
   * unknown name when exactly one `siblings` file pub-exports it, the import
   * of an unknown module name (an unresolved `name.` qualifier or import
   * path) when a sibling tab's stem or one of the `stdUnits` names answers,
   * and — over a trait impl with unimplemented methods — the action that
   * inserts the missing stubs. `shown` carries the diagnostics the page is
   * displaying when they come from the project check (an unresolved import
   * only ever appears there), so a fix exists for every shown line. The same
   * fixes the language server serves as code actions.
   */
  quickFixes(
    source: string,
    start: number,
    end: number,
    siblings?: ReadonlyArray<{ path: string; source: string }>,
    stdUnits?: readonly string[],
    shown?: ReadonlyArray<{ start: number; end: number; message: string }>,
  ): ServiceQuickFix[];
  /**
   * The signatures of the call whose argument list the 1-based line and
   * column sits in: every overload of the callee — plain, module-qualified
   * (`vec.make`) or a method (`s.split`, an impl's method with `self` left
   * out so the shown parameters line up with the call's arguments) — with
   * the active parameter from the commas before the caret and the active
   * overload where the argument count decides one. Undefined off a call.
   */
  signatureHelp(source: string, line: number, col: number): ServiceSignatureHelp | undefined;
  /**
   * The rename of the symbol at a 1-based line and column across the
   * project's tabs: the active file's edits plus every other tab's
   * `stem.name` uses of the renamed pub declaration. A local (or a
   * non-pub declaration no other tab can name) renames the active file
   * alone; the reason comes back as `{ error }` for an unusable name and
   * undefined for a position that is not renamable.
   */
  renameProject(
    files: ReadonlyMap<string, string>,
    activeFile: string,
    line: number,
    col: number,
    newName: string,
  ): ServiceProjectRename | ServiceRenameError | undefined;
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

function completionOf(item: CompletionItem, source: string): ServiceCompletion {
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
  // The context tier the analysis spells in `sortText` (rank digit + name),
  // for the editor to order by: the auto-import tier rides the
  // standard-library rank with a `~` — the suffix that sorts past every
  // identifier character — so it is seen half a step below the builtins,
  // above the keywords. The member lists a `.` answers for carry no
  // `sortText` and so no tier.
  const sortText = item.sortText;
  const digit = Number(sortText?.[0]);
  if (sortText && !Number.isNaN(digit)) {
    result.rank = digit + (sortText.includes("~") ? 0.5 : 0);
  }
  if (item.additionalTextEdits !== undefined && item.additionalTextEdits.length > 0) {
    // The auto-imports' import line, in the source offsets the editor
    // applies alongside the picked insertion.
    result.additionalEdits = item.additionalTextEdits.map((edit) => ({
      start: positionToOffset(source, edit.range.start),
      end: positionToOffset(source, edit.range.end),
      text: edit.newText,
    }));
  }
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

    completions(source, line, col, siblings) {
      const doc = docFor(source);
      const offset = positionToOffset(source, { line: line - 1, character: col - 1 });
      // The prose guard, the LSP server's law at its own request layer: a
      // position inside a comment or a string's literal text completes to
      // nothing — the walk-back over identifier characters would pop the
      // whole keyword and identifier list for the prose. A `${...}`
      // interpolation part of a string is code and completes normally.
      if (requestInProse(doc, offset, api.splitInterpolation)) return [];
      let candidates: AutoImportCandidate[] | undefined;
      if (siblings !== undefined && siblings.length > 0) {
        const { prefix } = identifierPrefixAt(source, offset);
        if (prefix.length >= 2) {
          candidates = siblingAutoImports(api, doc, prefix, siblings);
        }
      }
      // A `name.` position whose name no in-document table answers for asks
      // the sibling tabs: a project tab or a fetched std unit whose stem is
      // the name offers its pub surface.
      const surface =
        siblings !== undefined && siblings.length > 0
          ? siblingModuleSurface(api, siblings)
          : undefined;
      const items = completionsAt(
        doc,
        { line: line - 1, character: col - 1 },
        candidates,
        surface,
      );
      return items.map((item) => completionOf(item, source));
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

    quickFixes(source, start, end, siblings, stdUnits, shown) {
      return quickFixesOf(api, docFor(source), start, end, siblings ?? [], stdUnits ?? [], shown ?? []);
    },

    signatureHelp(source, line, col) {
      const help = signatureHelpAt(docFor(source), {
        line: line - 1,
        character: col - 1,
      });
      if (help === null) return undefined;
      const signatures = help.signatures.map((signature) => {
        const result: ServiceSignature = { label: signature.label };
        if (signature.parameters !== undefined && signature.parameters.length > 0) {
          result.params = signature.parameters.map((parameter) => ({
            start: parameter.label[0],
            end: parameter.label[1],
          }));
        }
        const documentation = signature.documentation;
        if (documentation !== undefined) {
          const text = hoverText({ kind: documentation.kind, value: documentation.value });
          if (text !== "") result.documentation = text;
        }
        return result;
      });
      const result: ServiceSignatureHelp = {
        signatures,
        activeSignature: help.activeSignature,
      };
      if (help.activeParameter !== undefined) {
        result.activeParameter = help.activeParameter;
      }
      return result;
    },

    renameProject(files, activeFile, line, col, newName) {
      const source = files.get(activeFile) ?? "";
      const doc = docFor(source);
      const invalid = validateRenameName(newName);
      if (invalid !== undefined) return { error: invalid };
      const target = resolveRenameTargetAt(doc, { line: line - 1, character: col - 1 });
      if (target === null) return undefined;
      const edits: ServiceTextEdit[] = collectReferences(doc, target, true).map((span) => ({
        start: span.start,
        end: span.end,
        text: newName,
      }));
      // Only a pub top-level declaration can be named through an import:
      // locals and private items rename the active file alone.
      if (!isPubTopLevelDecl(doc, target)) {
        return { edits, fileEdits: [] };
      }
      const activeStem = stemOf(activeFile);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(activeStem)) {
        return { edits, fileEdits: [] };
      }
      const fileEdits: Array<{ file: string; edits: ServiceTextEdit[] }> = [];
      for (const [name, other] of files) {
        if (name === activeFile || !importsStem(api, other, activeStem)) continue;
        let checked;
        try {
          checked = api.checkProject(other, {
            path: name,
            resolve: (path: string) => files.get(path) ?? null,
          });
        } catch {
          continue;
        }
        const moduleIndex = checked.modules.findIndex((module) => module.path === activeFile);
        if (moduleIndex === -1) continue;
        const qualified = `${checked.modules[moduleIndex]!.name}.${target.name}`;
        const nameSpan = projectDeclNameSpan(checked.modules, moduleIndex, qualified, target.variantName);
        if (nameSpan === undefined) continue;
        const candDoc: AnalysisDoc = {
          text: other,
          tokens: api.tokenize(other).tokens,
          comments: [],
          module: checked.check.module,
          analysis: checked.check,
          diagnostics: checked.diagnostics,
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
        const perFile = new Map<string, ServiceTextEdit[]>();
        for (const ref of collectProjectReferences(api.tokenize, candDoc, candTarget, true)) {
          const module = candDoc.project!.modules[ref.moduleIndex]!;
          // The active tab's own occurrences are already in `edits` from the
          // plain analysis; only the other tabs' occurrences land here.
          if (module.path === activeFile || !files.has(module.path)) continue;
          const list = perFile.get(module.path) ?? [];
          list.push({ start: ref.span.start, end: ref.span.end, text: newName });
          perFile.set(module.path, list);
        }
        for (const [file, list] of perFile) {
          list.sort((a, b) => a.start - b.start);
          fileEdits.push({ file, edits: list });
        }
      }
      return { edits, fileEdits };
    },
  };
}

/**
 * The `fn`/`struct`/`enum`/`trait` signatures of one sibling's source, as
 * detail text for the auto-import items. An unparseable sibling exports
 * nothing, exactly like the quick-fix path.
 */
function siblingAutoImports(
  api: CompilerApi,
  doc: AnalysisDoc,
  prefix: string,
  siblings: ReadonlyArray<{ path: string; source: string }>,
): AutoImportCandidate[] {
  const lower = prefix.toLowerCase();
  const alreadyImported = new Set(
    doc.module.items
      .filter((item) => item.kind === "ImportDecl")
      .map((item) => (item as { path: string }).path),
  );
  const candidates: AutoImportCandidate[] = [];
  for (const sibling of siblings) {
    const siblingPath = importPathOf(sibling.path);
    if (alreadyImported.has(siblingPath)) continue;
    let module;
    try {
      module = api.parse(sibling.source).module;
    } catch {
      continue;
    }
    const stem = stemOf(sibling.path);
    for (const item of module.items) {
      if (
        (item.kind !== "FnDecl" &&
          item.kind !== "StructDecl" &&
          item.kind !== "EnumDecl" &&
          item.kind !== "TraitDecl") ||
        !item.isPub ||
        item.name === "<error>" ||
        !item.name.toLowerCase().startsWith(lower)
      ) {
        continue;
      }
      const detail =
        item.kind === "FnDecl"
          ? formatFnSignature(item)
          : item.kind === "StructDecl"
            ? formatStructDecl(item)
            : item.kind === "EnumDecl"
              ? formatEnumDecl(item)
              : formatTraitDecl(item);
      candidates.push({
        name: item.name,
        importPath: siblingPath,
        module: stem,
        kind:
          item.kind === "FnDecl"
            ? "fn"
            : item.kind === "StructDecl"
              ? "struct"
              : item.kind === "EnumDecl"
                ? "enum"
                : "trait",
        detail,
      });
    }
  }
  return candidates;
}

/** Whether the document pub-declares the rename target at its top level. */
function isPubTopLevelDecl(doc: AnalysisDoc, target: RenameTarget): boolean {
  if (target.kind === "local") return false;
  for (const item of doc.module.items) {
    if (
      (item.kind === "FnDecl" ||
        item.kind === "StructDecl" ||
        item.kind === "EnumDecl" ||
        item.kind === "TraitDecl") &&
      item.name === target.name &&
      item.isPub
    ) {
      return true;
    }
  }
  return false;
}

/** A tab name's module stem: `lib/vec.rho` names the module `vec`. */
function stemOf(name: string): string {
  // The separator itself is not part of the stem: slice past whichever slash
  // sits last (a bare tab name has none, and slices from the top).
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  return base.endsWith(".rho") ? base.slice(0, -".rho".length) : base;
}

/**
 * A tab name's import path: the name with the extension stripped, any
 * directory kept — an import names a module, never a file, so the offered
 * line spells the tab `vec.rho` as `import "vec";`.
 */
function importPathOf(name: string): string {
  return name.endsWith(".rho") ? name.slice(0, -".rho".length) : name;
}

/** Whether `source` has an import declaration whose module stem is `stem`. */
function importsStem(api: CompilerApi, source: string, stem: string): boolean {
  try {
    const module = api.parse(source).module;
    return module.items.some((item) => item.kind === "ImportDecl" && stemOf(item.path) === stem);
  } catch {
    return false;
  }
}

/**
 * The playground's side of the LSP server's prose guard: whether a completion
 * request at `offset` sits strictly inside a comment, or in a string literal's
 * own text. A string's `${...}` interpolation parts are code — the token
 * stream folds the whole literal into one token, so the parts are found by
 * splitting the token's text, and a request inside a part (its `${` and `}`
 * edges included) passes through to the normal completion paths.
 */
function requestInProse(
  doc: AnalysisDoc,
  offset: number,
  splitInterpolation: (text: string) => ReadonlyArray<{ kind: string; start: number; text: string }>,
): boolean {
  // Strictly inside a comment; typing in a comment keeps extending it, so the
  // end boundary counts too (the keystroke-by-keystroke case lands there).
  for (const comment of doc.comments) {
    if (offset > comment.start && offset <= comment.end) return true;
  }
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token === undefined) return false;
  // A raw triple-quoted string carries no interpolation: the whole token is
  // its own literal text.
  if (token.kind === "RawStringLit") return true;
  if (token.kind !== "StringLit") return false;
  for (const piece of splitInterpolation(token.text)) {
    const start = token.span.start + piece.start;
    if (piece.kind === "expr" && offset >= start && offset <= start + piece.text.length) {
      return false; // inside an interpolation part: code, complete normally
    }
  }
  return true; // in the string's literal text
}

/**
 * The module-surface completions the sibling tabs answer for: a `name.`
 * position whose name is neither an enum nor an in-document module asks here,
 * and a tab whose stem is `name` — a project tab, or a fetched std unit
 * (they join the tab strip under their `std/<name>.rho` names) — offers its
 * pub surface. Each qualifier parses at most once per source edit (the
 * completion source rebuilds this closure per call), so typing never
 * re-parses a 2,000-line unit per keystroke.
 */
function siblingModuleSurface(
  api: CompilerApi,
  siblings: ReadonlyArray<{ path: string; source: string }>,
): (moduleName: string) => CompletionItem[] | undefined {
  const cache = new Map<string, CompletionItem[] | undefined>();
  return (moduleName: string) => {
    if (cache.has(moduleName)) return cache.get(moduleName);
    const sibling = siblings.find((candidate) => stemOf(candidate.path) === moduleName);
    const items = sibling === undefined ? undefined : moduleSurfaceItems(api, sibling.source);
    cache.set(moduleName, items);
    return items;
  };
}

/**
 * The pub surface of one sibling source, as completion items: functions with
 * their signatures, structs, enums and traits — the same shape the analysis
 * answers for an imported project module. An unparseable sibling exports
 * nothing (undefined), exactly like the quick-fix path.
 */
function moduleSurfaceItems(api: CompilerApi, source: string): CompletionItem[] | undefined {
  let module;
  try {
    module = api.parse(source).module;
  } catch {
    return undefined;
  }
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  for (const item of module.items) {
    if (
      (item.kind !== "FnDecl" &&
        item.kind !== "StructDecl" &&
        item.kind !== "EnumDecl" &&
        item.kind !== "TraitDecl") ||
      !item.isPub ||
      item.name === "<error>" ||
      seen.has(item.name)
    ) {
      continue;
    }
    seen.add(item.name);
    const detail =
      item.kind === "FnDecl"
        ? formatFnSignature(item)
        : item.kind === "StructDecl"
          ? formatStructDecl(item)
          : item.kind === "EnumDecl"
            ? formatEnumDecl(item)
            : formatTraitDecl(item);
    items.push({
      label: item.name,
      kind:
        item.kind === "FnDecl"
          ? CompletionItemKind.Function
          : item.kind === "StructDecl"
            ? CompletionItemKind.Struct
            : item.kind === "EnumDecl"
              ? CompletionItemKind.Enum
              : CompletionItemKind.Interface,
      ...(detail !== undefined ? { detail } : {}),
    });
  }
  return items.length > 0 ? items : undefined;
}
