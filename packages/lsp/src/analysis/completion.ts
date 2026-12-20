/**
 * Completion: `completionsAt` and the identifier/bracket context machinery,
 * the ranked keyword-and-declaration list, trait-impl gap and match-arm
 * variants, and the static builtin list.
 */

import type * as Compiler from "@play-rho/compiler";
import {
  hasConstructorSugar,
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_TYPES,
} from "@play-rho/compiler/builtins-doc";
import type { ConstDecl, EnumDecl, Expr, ExternDecl, FnDecl, ImplDecl, Module, Span, StructDecl, Token, TraitDecl, TraitMethodSig } from "./compiler-types.js";
import {
  builtinTypeOf,
  CompletionItemKind,
  fnCompletionDetail,
  formatExternSignature,
  formatRhoType,
  formatTypeExpr,
  GENERIC_TYPE_PARAMS,
  genericTypeSnippet,
  isIdentCharCode,
  KEYWORD_SNIPPETS,
  positionToOffset,
  RHO_KEYWORDS,
  spanContainsInclusive,
  typeDeclCompletion,
  type AnalysisDoc,
  type AutoImportCandidate,
  type CompletionItem,
  type LspPosition,
} from "./doc.js";
import {
  constDeclSignature,
  findEnumDecl,
  findStructDecl,
  findTokenAtOffset,
  findTraitDecl,
  formatTraitDecl,
} from "./locals.js";
import {
  collectVisibleLocals,
  findEnclosingFn,
  innermostAstNode,
  resolveEnumDefByName,
} from "./visibility-index.js";
import { structLiteralFieldCompletionsAt } from "./hover.js";
import {
  baseTypeName,
  dotCompletions,
  qualifiedDotCompletions,
  type DotRepairHook,
} from "./dot-completions.js";
import { importInsertionEdit } from "./imports.js";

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
export function findTraitDeclAnywhere(doc: AnalysisDoc, name: string): TraitDecl | undefined {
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
export function traitMethodSignature(method: TraitMethodSig): string {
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
export function typeParamsInScope(doc: AnalysisDoc, offset: number): string[] {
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
export const OPENER_OF: Readonly<Record<string, string>> = {
  RBrace: "LBrace",
  RBracket: "LBracket",
  RParen: "LParen",
};

/** Which closer each opener token needs. */
export const CLOSER_OF: Readonly<Record<string, string>> = {
  LBrace: "RBrace",
  LBracket: "RBracket",
  LParen: "RParen",
};

/** The number of tokens that end at or before `offset`. */
export function tokenCountBefore(tokens: Token[], offset: number): number {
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
export function openBrackets(tokens: Token[], count: number): number[] {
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
export function openerBefore(tokens: Token[], close: number): number {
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
export function closeAfter(tokens: Token[], open: number): number {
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
export function isParamList(tokens: Token[], index: number): boolean {
  const name = declNameBefore(tokens, index);
  if (name === -1) return tokens[index - 1]?.kind === "Fn";
  return tokens[name - 1]?.kind === "Fn";
}

/** Whether the `[` at `index` is the type parameter list of a declaration. */
export function isTypeParamList(tokens: Token[], index: number): boolean {
  const name = declNameBefore(tokens, index);
  const keyword = name === -1 ? undefined : tokens[name - 1]?.kind;
  return keyword === "Fn" || keyword === "Struct" || keyword === "Enum";
}

/** Whether the `{` at `index` opens the body of a declaration introduced by `keyword`. */
export function opensDeclBody(tokens: Token[], index: number, keyword: string): boolean {
  const name = declNameBefore(tokens, index);
  return name !== -1 && tokens[name - 1]?.kind === keyword;
}

/** The in-file — or, in a project, an imported module's — struct or enum called `name`. */
export function declaredTypeOf(doc: AnalysisDoc, name: string): StructDecl | EnumDecl | undefined {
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
export function nameContextAt(doc: AnalysisDoc, offset: number, open?: number[]): NameContext {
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
