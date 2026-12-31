/**
 * `rho doc`: the API reference generator.
 *
 * Two documents, both deterministic (declaration order everywhere, no
 * timestamps, no environment-dependent output):
 *
 * - A module's own pub surface: `pub fn` signatures, `pub struct`/`enum`
 *   shapes, `pub trait` method sets, `pub const` contract lines, and the impl
 *   blocks — parsed from the source, not recovered from a compiled artifact,
 *   so a file documents the same surface a reader of it sees. Non-pub items
 *   are not listed: the pub surface is the API. The module itself documents
 *   through its own
 *   doc-comment run: the contiguous `///` block that opens the file — before
 *   the first item, only blank lines and plain comments above it, separated
 *   from the first item (a run glued onto it is that item's doc) — is
 *   `ApiModuleDoc.doc`, the module description a consumer renders as the
 *   page intro.
 * - The language's builtin surface (`--builtins`): rendered from the
 *   compiler's `builtins-doc` tables — the same tables the LSP's completion
 *   and hover data come from — never from a hand copy.
 *
 * Doc comments: a declaration's description is its doc-comment run — a
 * contiguous block of `///` comment lines whose last line sits directly above
 * the declaration (only the line's indentation may sit between). A `///` run
 * ends at a blank line, at any other comment (`//`, a `////` rule, a block
 * comment), or at any code; a run that does not end on the line immediately
 * above a declaration attaches to nothing. Each line's text is the source
 * slice with the leading `///` stripped and one following space removed; the
 * lines keep their order. Extraction is span arithmetic only (each comment's
 * `end` is the offset of its newline, as the lexer reports it), so the
 * compiler needs no changes to support it.
 *
 * A run's TEXT is one plain string; its shape — `# Named` sections, fenced
 * rho code blocks — is the `doc-text` convention the compiler ships
 * (`@play-rho/compiler/doc-text`), parsed by the one shared parser every
 * consumer (this renderer, the LSP's hovers, the website) calls. This
 * module only decides what attaches where; `renderDocMarkdown` decides what
 * the text renders as.
 */

import {
  BUILD_POLICY_NAMES,
  inferSourceCapabilities,
  parse,
  pubOverloadMessage,
  SIMD_SURFACE_METHOD_NAMES,
  tokenize,
  WASM_FEATURES,
  type CommentToken,
  type Diagnostic,
  type ImplDecl,
  type Module,
  type Param,
  type TypeExpr,
  type TypeParamBound,
} from "@play-rho/compiler";
import { renderDocMarkdown } from "@play-rho/compiler/doc-text";
import {
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_METHODS,
  RHO_BUILTIN_TRAITS,
  RHO_BUILTIN_TYPES,
} from "@play-rho/compiler/builtins-doc";
import { formatConstArgExpr, formatConstDefault, type FnDecl } from "@play-rho/compiler";
import { type ResolvedBuiltinMethod } from "@play-rho/compiler/builtins-doc";
import { existsSync, readFileSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// The doc-comment convention
// ---------------------------------------------------------------------------

/**
 * True for a doc-comment line: exactly three slashes open it (a `////` rule
 * is a plain comment, not documentation). The line's text is everything after
 * the slashes, with one leading space removed.
 */
function isDocComment(comment: CommentToken): boolean {
  return comment.text.startsWith("///") && comment.text.charAt(3) !== "/";
}

/** A doc-comment line's text: the source slice minus `///` and one space. */
function docCommentText(comment: CommentToken): string {
  return comment.text.slice(3).replace(/^ /, "");
}

/**
 * True when only whitespace and exactly one line break sit between two
 * offsets — the shape of "the next line" in this source. The lexer ends each
 * line comment's span at its newline, so the gap between a comment and the
 * declaration under it is the newline plus the declaration's indentation.
 */
function isNextLine(source: string, from: number, to: number): boolean {
  return /^[ \t\r]*\n[ \t\r]*$/.test(source.slice(from, to));
}

/**
 * The doc-comment run attached to the declaration starting at `start`, or
 * undefined. The run is the contiguous `///` lines ending on the line
 * directly above `start`; walking backwards, a non-doc comment, a blank line
 * or any code ends it.
 */
function attachedDocComment(source: string, comments: CommentToken[], start: number): string | undefined {
  return attachedDocRun(source, comments, start)?.join("\n");
}

/**
 * The contiguous `///` lines ending on the line directly above `anchor`, as
 * their texts, or undefined.
 */
function attachedDocRun(source: string, comments: CommentToken[], anchor: number): string[] | undefined {
  // The last comment that ends before the anchor; comments arrive in
  // source order, so a reverse scan lands on it first.
  let i = comments.length - 1;
  while (i >= 0 && comments[i]!.end > anchor) i--;
  const last = comments[i];
  if (last === undefined || !isDocComment(last)) return undefined;
  if (!isNextLine(source, last.end, anchor)) return undefined;
  const lines = [docCommentText(last)];
  for (i--; i >= 0; i--) {
    const comment = comments[i]!;
    if (!isDocComment(comment) || !isNextLine(source, comment.end, comments[i + 1]!.start)) {
      break;
    }
    lines.unshift(docCommentText(comment));
  }
  return lines;
}

/**
 * The module's own doc run: the contiguous `///` block that OPENS the file —
 * its first line sits before the first item with nothing above it but blank
 * lines and other comments (`// prose`, a `////` rule, a block comment, the
 * version line — anything a doc run cannot join). Two exclusions keep a module doc
 * from ever stealing an item's words:
 *
 * - a run buried below an item never qualifies (the first doc comment must
 *   sit before the first item);
 * - the file-header run that ends on the line directly above the first
 *   item is that item's doc run, and stays exactly that — the classic
 *   shape (a file opening `/// …` glued straight onto `pub fn`) keeps its
 *   item description and grows no module doc. A module doc is separated
 *   from the first item by a blank line, a plain comment or imports.
 *
 * A module with no items at all takes the run above the file's end.
 */
function fileHeaderDocRun(
  source: string,
  comments: CommentToken[],
  firstItemStart: number | undefined,
): string[] | undefined {
  let candidate: number | undefined = undefined;
  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i]!;
    if (firstItemStart !== undefined && comment.start >= firstItemStart) break;
    if (isDocComment(comment)) {
      candidate = i;
      break;
    }
  }
  if (candidate === undefined) return undefined;
  const lines = [docCommentText(comments[candidate]!)];
  let last = candidate;
  for (let i = candidate + 1; i < comments.length; i++) {
    const comment = comments[i]!;
    if (!isDocComment(comment) || !isNextLine(source, comments[i - 1]!.end, comment.start)) {
      break;
    }
    lines.push(docCommentText(comment));
    last = i;
  }
  if (firstItemStart !== undefined && isNextLine(source, comments[last]!.end, firstItemStart)) {
    // The run touches the first item: it is the item's doc, not the
    // module's. The classic shape is preserved byte for byte.
    return undefined;
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Signature printing (the same spellings the formatter prints)
// ---------------------------------------------------------------------------

/** One type expression, exactly as it was written. */
function typeText(t: TypeExpr): string {
  switch (t.kind) {
    case "UnitType":
      return "()";
    case "NamedType":
      return t.typeArgs.length > 0
        ? `${t.name}[${t.typeArgs.map(typeText).join(", ")}]`
        : t.name;
    case "FnTypeExpr":
      // The parameter parentheses are part of the syntax: `(i32) -> i32`
      // keeps them; an empty list prints `()`.
      return `(${t.params.map(typeText).join(", ")}) -> ${typeText(t.ret)}`;
    case "DynTypeExpr":
      return `dyn ${t.name}`;
    case "TupleTypeExpr":
      return `(${t.elems.map(typeText).join(", ")})`;
    case "ArrayTypeExpr":
      // The fixed-array type prints exactly as the formatter prints it — a
      // constant-expression length spelling the expression back.
      if (t.lengthExpr !== undefined) return `[${typeText(t.elem)}; ${formatConstArgExpr(t.lengthExpr)}]`;
      return `[${typeText(t.elem)}; ${t.lengthText}]`;
    case "ConstArgTypeExpr":
      // A constant at a type-argument slot prints its expression back.
      return formatConstArgExpr(t.expr);
    case "ErrorType":
      return "_";
  }
}

/** A parameter list, `self` spelled bare (`mut self` when the receiver mutates): `b: Bytes, upper: bool`. */
function paramsText(params: Param[]): string {
  return params
    .map((p) => {
      if (p.isSelf) return p.mutSelf === true ? "mut self" : "self";
      // A `mut` parameter rides its spelled law, a trailing default its
      // spelled value — the same text the compiler's formatter prints
      // (formatConstDefault is the law; the twin-drift harness pins both
      // printers to it).
      const variadic = p.variadic === true ? "..." : "";
      const type = p.mutBinding === true
        ? `mut ${p.name}: ${typeText(p.type)}${variadic}`
        : `${p.name}: ${typeText(p.type)}${variadic}`;
      return p.defaultValue !== undefined ? `${type} = ${formatConstDefault(p.defaultValue)}` : type;
    })
    .join(", ");
}

/**
 * The `[T, U: Draw + Hashable]` type parameter list of a declaration, keeping
 * every written bound.
 */
function typeParamsText(typeParams: string[] | undefined, bounds?: TypeParamBound[]): string {
  if (!typeParams || typeParams.length === 0) return "";
  const byParam = new Map<string, TypeParamBound>();
  for (const b of bounds ?? []) byParam.set(b.param, b);
  const printed = typeParams.map((p) => {
    const bound = byParam.get(p);
    return bound === undefined ? p : `${p}: ${bound.traits.map((t) => t.name).join(" + ")}`;
  });
  return `[${printed.join(", ")}]`;
}

/** A function's signature line: `pub fn encode(b: Bytes, upper: bool) -> string`. */
export function fnSignature(fn: FnDecl): string {
  const head = fn.isPub ? "pub fn" : "fn";
  const name = `${fn.name}${typeParamsText(fn.typeParams, fn.typeParamBounds)}`;
  const ret = fn.returnType !== undefined ? ` -> ${typeText(fn.returnType)}` : "";
  return `${head} ${name}(${paramsText(fn.params)})${ret}`;
}

/** A trait method's signature line, spelled like a fn without a body — the requirement's own type parameters riding their bounds. */
function traitMethodSignature(method: { name: string; typeParams?: string[]; typeParamBounds?: TypeParamBound[]; params: Param[]; returnType?: TypeExpr }): string {
  const tp = typeParamsText(method.typeParams, method.typeParamBounds);
  const ret = method.returnType !== undefined ? ` -> ${typeText(method.returnType)}` : "";
  return `fn ${method.name}${tp}(${paramsText(method.params)})${ret}`;
}

// ---------------------------------------------------------------------------
// The module document
// ---------------------------------------------------------------------------

/** One documented item of the module's pub surface. `doc` is the `///` run. */
export interface ApiFnDoc {
  kind: "fn";
  name: string;
  /** The full signature line, `pub` included. */
  signature: string;
  doc?: string;
  /** The file inside a multi-file module the item was parsed from. */
  file?: string;
}

export interface ApiStructDoc {
  kind: "struct";
  name: string;
  signature: string;
  /** The fields, in declaration order. */
  fields: { name: string; type: string }[];
  doc?: string;
  /** The file inside a multi-file module the item was parsed from. */
  file?: string;
}

export interface ApiEnumDoc {
  kind: "enum";
  name: string;
  signature: string;
  /** The variants, in declaration order, each with its payload types. */
  variants: { name: string; payload: string[] }[];
  doc?: string;
  /** The file inside a multi-file module the item was parsed from. */
  file?: string;
}

export interface ApiTraitDoc {
  kind: "trait";
  name: string;
  signature: string;
  /** The required methods, in declaration order, with their signatures. */
  methods: { name: string; signature: string; doc?: string }[];
  doc?: string;
  /** The file inside a multi-file module the item was parsed from. */
  file?: string;
}

export interface ApiConstDoc {
  kind: "const";
  name: string;
  /** `pub const NAME: T = INIT` — the contract line with the initializer's own value spelled. */
  signature: string;
  doc?: string;
  /** The file inside a multi-file module the item was parsed from. */
  file?: string;
}

export interface ApiImplDoc {
  /** `impl` for an impl block, `ext` for an extension block (`ext[T] List[T]`). */
  kind: "impl" | "ext";
  /** The heading as written: `impl Eq for Bitset`, `ext[T] List[T]`. */
  name: string;
  /** The implemented trait's name, when the impl is a trait impl. */
  traitName?: string;
  /** The target type, as written. */
  typeName: string;
  methods: { name: string; signature: string; doc?: string }[];
  doc?: string;
  /** The file inside a multi-file module the item was parsed from. */
  file?: string;
}


/** One module's API reference: its pub surface, in declaration order. */
export interface ApiModuleDoc {
  /** The module title: the file stem, or the name the caller passed. */
  name: string;
  /** The source path as given, when one was. */
  path?: string;
  /**
   * The module's own doc-comment run: the contiguous `///` block that opens
   * the file, before the first item, with nothing above it but blank lines
   * and other comments, and separated from the first item (a run glued
   * straight onto the first item's declaration is that item's doc, exactly
   * as the classic convention has always read it; above the file's end for
   * a module with no items). The text keeps the `doc-text` conventions
   * (`# ` sections, fenced rho blocks); rendering is the consumer's job.
   */
  doc?: string;
  /** Parse diagnostics; `rho doc` refuses to document a file that has any. */
  diagnostics: Diagnostic[];
  /** The pub fns, in declaration order. */
  functions: ApiFnDoc[];
  structs: ApiStructDoc[];
  enums: ApiEnumDoc[];
  traits: ApiTraitDoc[];
  /** The pub constants, in declaration order. */
  consts: ApiConstDoc[];
  /** Every impl block, in declaration order (impls have no visibility). */
  impls: ApiImplDoc[];
  /**
   * The module's sub-modules — the `s/` directories holding their own entry
   * beside the sibling units — with the one-line summary each entry's module
   * doc opens with. The caller enumerates them; a single-file document
   * carries none.
   */
  submodules?: Array<{ name: string; summary: string }>;
}

export interface GenerateApiDocOptions {
  /** The module title; defaults to the path's file stem, else `module`. */
  name?: string;
  /** The source path as written, carried into the document. */
  path?: string;
  /**
   * A directory module's files, entry first: each is parsed separately (its
   * own imports, its own diagnostics), the items carry the file's name in
   * their `file` field, and the ENTRY's leading doc run is the module doc.
   * Absent: `source` documents as the one file it is.
   */
  files?: ReadonlyArray<{ path: string; source: string }>;
  /**
   * The project features the manifest's `[features]` table declares, when
   * the source lives in a project: they join the wasm tiers as the cfg
   * vocabulary a `#[cfg(name)]` may name. Absent for a standalone source:
   * the parser's tier-table law applies.
   */
  declaredFeatures?: readonly string[];
}

/**
 * Parse one module's source and collect its pub API: the pub fns, structs,
 * enums, traits and constants, every impl block, and each item's `///`
 * doc-comment run (see the convention at the top of this file). Parsing is
 * error-recovering, so the document always comes back; the caller decides
 * what its `diagnostics` mean (`rho doc` refuses to print a document for a
 * file that carries any).
 */
export function generateApiDoc(source: string, opts: GenerateApiDocOptions = {}): ApiModuleDoc {
  if (opts.files !== undefined) {
    return generateModuleDoc(opts.files, opts);
  }
  // Comments are not tokens: collect them through the lexer's onComment hook
  // (span comparisons only), then parse the same source for the AST. The two
  // passes see identical spans because both lex the identical text.
  const comments: CommentToken[] = [];
  tokenize(source, (comment) => comments.push(comment));
  const parsed: { module: Module; diagnostics: Diagnostic[] } = parse(source, opts.declaredFeatures);

  const doc = (start: number): string | undefined => attachedDocComment(source, comments, start);

  // The module's own doc: the file-header run — the `///` block opening the
  // file, before the first item with only blank lines and other comments
  // above it, separated from the first item (a run glued straight onto the
  // first item is that item's doc, and stays exactly that).
  const firstItem = parsed.module.items[0];
  const moduleDoc = fileHeaderDocRun(source, comments, firstItem?.span.start)?.join("\n");

  const functions: ApiFnDoc[] = [];
  const structs: ApiStructDoc[] = [];
  const enums: ApiEnumDoc[] = [];
  const traits: ApiTraitDoc[] = [];
  const consts: ApiConstDoc[] = [];
  const impls: ApiImplDoc[] = [];
  // The pub surface is the export surface: one name per export. `rho doc`
  // renders from the AST without running the checker, so the same pub-overload
  // boundary the checker enforces at collection time is enforced here — the
  // file refuses to document under the checker's own message (the caller
  // refuses to print when diagnostics are present).
  const pubFnNames = new Map<string, number>();
  const overloadDiagnostics: Diagnostic[] = [];
  for (const item of parsed.module.items) {
    switch (item.kind) {
      case "FnDecl": {
        if (!item.isPub) break;
        if (pubFnNames.has(item.name)) {
          overloadDiagnostics.push({
            severity: "error",
            message: pubOverloadMessage(item.name),
            start: item.nameSpan.start,
            end: item.nameSpan.end,
            code: "E0300",
          });
        }
        pubFnNames.set(item.name, item.nameSpan.start);
        functions.push(withDoc({ kind: "fn", name: item.name, signature: fnSignature(item) }, doc(item.span.start)));
        break;
      }
      case "StructDecl": {
        if (!item.isPub) break;
        structs.push(
          withDoc(
            {
              kind: "struct",
              name: item.name,
              signature: `pub struct ${item.name}${typeParamsText(item.typeParams, item.typeParamBounds)}`,
              fields: item.fields.map((f) => ({ name: f.name, type: typeText(f.type) })),
            },
            doc(item.span.start),
          ),
        );
        break;
      }
      case "EnumDecl": {
        if (!item.isPub) break;
        enums.push(
          withDoc(
            {
              kind: "enum",
              name: item.name,
              signature: `pub enum ${item.name}${typeParamsText(item.typeParams, item.typeParamBounds)}`,
              variants: item.variants.map((v) => ({
                name: v.name,
                payload: (v.payload ?? []).map(typeText),
              })),
            },
            doc(item.span.start),
          ),
        );
        break;
      }
      case "TraitDecl": {
        if (!item.isPub) break;
        traits.push(
          withDoc(
            {
              kind: "trait",
              name: item.name,
              signature: `pub trait ${item.name}`,
              methods: item.methods.map((m) =>
                withDoc(
                  { name: m.name, signature: traitMethodSignature(m) },
                  doc(m.span.start),
                ),
              ),
            },
            doc(item.span.start),
          ),
        );
        break;
      }
      case "ImplDecl": {
        impls.push(withDoc(implDoc(item, doc), doc(item.span.start)));
        break;
      }
      case "ExtDecl": {
        // An extension block lists beside the impl blocks, under its target
        // type: the `ext` header (the block's own parameters riding the
        // keyword) and the methods, spelled like an impl's.
        const target = typeText(item.targetType);
        const params = item.typeParams !== undefined && item.typeParams.length > 0 ? `[${item.typeParams.join(", ")}]` : "";
        impls.push(
          withDoc(
            {
              kind: "ext",
              name: `ext${params} ${target}`,
              typeName: target,
              methods: item.methods.map((m) =>
                withDoc({ name: m.name, signature: fnSignature(m) }, doc(m.span.start)),
              ),
            },
            doc(item.span.start),
          ),
        );
        break;
      }
      case "ConstDecl": {
        if (!item.isPub) break;
        // The initializer's own source text is the value the constant names
        // (a literal spelling, or the constant expression the checker folds
        // once) — the contract line renders it, `pub const NAME: T = INIT`.
        const init = source.slice(item.init.span.start, item.init.span.end).replace(/\s+/g, " ").trim();
        consts.push(
          withDoc(
            {
              kind: "const",
              name: item.name,
              signature: `pub const ${item.name}: ${typeText(item.type)} = ${init}`,
            },
            doc(item.span.start),
          ),
        );
        break;
      }
      default:
        break; // imports and externs are not the documented surface
    }
  }

  const stem = opts.name ?? (opts.path !== undefined ? stemOf(opts.path) : "module");
  return {
    name: stem,
    ...(opts.path !== undefined ? { path: opts.path } : {}),
    ...(moduleDoc !== undefined ? { doc: moduleDoc } : {}),
    diagnostics: [...parsed.diagnostics, ...overloadDiagnostics],
    functions,
    structs,
    enums,
    traits,
    consts,
    impls,
  };
}

/**
 * One directory module's document over its files, entry first: the ENTRY's
 * leading doc run is the module doc, every file parses separately (its own
 * imports and diagnostics — per-file positions, per-file names), and each
 * item carries its file's name so the renderer can group by file. All
 * diagnostics come back for the caller to refuse on.
 */
function generateModuleDoc(
  files: ReadonlyArray<{ path: string; source: string }>,
  opts: GenerateApiDocOptions,
): ApiModuleDoc {
  const stem = opts.name ?? (opts.path !== undefined ? stemOf(opts.path) : "module");
  const out: ApiModuleDoc = {
    name: stem,
    ...(opts.path !== undefined ? { path: opts.path } : {}),
    diagnostics: [],
    functions: [],
    structs: [],
    enums: [],
    traits: [],
    consts: [],
    impls: [],
  };
  files.forEach((file, at) => {
    const name = file.path.split(/[\\/]/).pop() ?? file.path;
    const doc = generateApiDoc(file.source, {
      name: stem,
      ...(opts.declaredFeatures !== undefined ? { declaredFeatures: opts.declaredFeatures } : {}),
    });
    if (at === 0 && doc.doc !== undefined) out.doc = doc.doc;
    out.diagnostics.push(...doc.diagnostics);
    for (const item of [...doc.functions, ...doc.structs, ...doc.enums, ...doc.traits, ...doc.consts, ...doc.impls]) {
      (item as { file?: string }).file = name;
    }
    out.functions.push(...doc.functions);
    out.structs.push(...doc.structs);
    out.enums.push(...doc.enums);
    out.traits.push(...doc.traits);
    out.consts.push(...doc.consts);
    out.impls.push(...doc.impls);
  });
  return out;
}

/**
 * The one-line summary a module's entry opens with: the first line of its
 * leading doc run, the `name — summary` line the module doc convention
 * writes. Undefined when the entry opens with a documented item instead of a
 * module doc.
 */
export function moduleSummaryOf(entrySource: string): string | undefined {
  const comments: CommentToken[] = [];
  tokenize(entrySource, (comment) => comments.push(comment));
  const run = fileHeaderDocRun(entrySource, comments, firstItemStartOf(entrySource));
  const first = run?.[0];
  return first === undefined || first.trim() === "" ? undefined : first;
}

/** The offset where the source's first item starts (undefined for none). */
function firstItemStartOf(source: string): number | undefined {
  return parse(source).module.items[0]?.span.start;
}

/**
 * The module-tree walk (Node-side; the doc command and the capability page
 * read the disk). A module directory's own files: the entry `mod.rho` first,
 * then the sibling units sorted, each `*.test.rho` driver excluded — the
 * module page's per-file groups. Sub-modules (the `s/` directories holding
 * their own entry) are NOT enumerated here: their items live on their own
 * pages, and the parent page carries their one-line summaries.
 */
export function moduleFiles(dir: string): Array<{ path: string; source: string }> | undefined {
  const entry = join(dir, "mod.rho");
  let entryText: string;
  try {
    entryText = readFileSync(entry, "utf8");
  } catch {
    return undefined;
  }
  const files = [{ path: entry, source: entryText }];
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const name of entries.filter((e) => e.isFile() && e.name.endsWith(".rho") && e.name !== "mod.rho" && !e.name.endsWith(".test.rho")).map((e) => e.name).sort()) {
    try {
      files.push({ path: join(dir, name), source: readFileSync(join(dir, name), "utf8") });
    } catch {
      // An unreadable sibling is the resolver's null, not a doc refusal.
    }
  }
  return files;
}

/**
 * The sub-modules a module directory holds, each with the one-line summary
 * its entry opens with — the parent page's Sub-modules section.
 */
export function submodulesOf(dir: string): Array<{ name: string; summary: string }> {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ name: string; summary: string }> = [];
  for (const item of entries.filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    const entry = join(dir, item, "mod.rho");
    let source: string;
    try {
      source = readFileSync(entry, "utf8");
    } catch {
      continue; // a plain folder contributes no sub-module
    }
    out.push({ name: item, summary: moduleSummaryOf(source) ?? item });
  }
  return out;
}

/**
 * One module tree's whole source: the module's own files (the entry first,
 * then the siblings) and, recursively, each sub-module's — the capability
 * row's maximal source reading, so a directory module's row unions its
 * whole tree exactly as the capability page's composite walk does.
 */
export function moduleTreeSource(dir: string): string {
  const parts: string[] = [];
  const walk = (d: string) => {
    for (const file of moduleFiles(d) ?? []) parts.push(file.source);
    for (const sub of submodulesOf(d)) walk(join(d, sub.name));
  };
  walk(dir);
  return parts.join("\n");
}

/**
 * The modules a package-like directory holds, sorted: the file modules (the
 * `.rho` stems) and the directory modules (the `x/` folders holding
 * `mod.rho` — their entry's summary rides along). A directory without
 * `mod.rho` is a plain folder and appears only as the path segment of the
 * file modules it holds, exactly the import law's words.
 */
export function modulesUnder(
  dir: string,
): Array<{ name: string; path: string; files: Array<{ path: string; source: string }> }> {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ name: string; path: string; files: Array<{ path: string; source: string }> }> = [];
  for (const item of entries) {
    if (item.isFile() && item.name.endsWith(".rho")) {
      const path = join(dir, item.name);
      out.push({ name: item.name.slice(0, -".rho".length), path, files: [{ path, source: readFileSync(path, "utf8") }] });
    } else if (item.isDirectory() && existsSync(join(dir, item.name, "mod.rho"))) {
      const files = moduleFiles(join(dir, item.name));
      if (files !== undefined) out.push({ name: item.name, path: join(dir, item.name), files });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The package-tree page: one bullet per module with its one-line summary —
 * the package level of the package → module → sub-module tree.
 */
export function renderModuleTreeMarkdown(name: string, modules: Array<{ name: string; summary: string; path: string }>): string {
  const out: string[] = [`# ${name}`, ""];
  for (const mod of modules) {
    out.push(`- **${mod.name}** — ${summaryWithoutName(mod.name, mod.summary)}`, "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/**
 * The summary without the `name — ` opening the module doc convention puts
 * on its first line: the bullet already names the module.
 */
function summaryWithoutName(name: string, summary: string): string {
  const head = `${name} — `;
  return summary.startsWith(head) ? summary.slice(head.length) : summary;
}

/** Attach an optional `doc` field without tripping `exactOptionalPropertyTypes`. */
function withDoc<T extends object>(item: T, docText: string | undefined): T & { doc?: string } {
  return docText === undefined ? { ...item } : { ...item, doc: docText };
}

/** One impl block's document entry, heading spelled as the source wrote it. */
function implDoc(item: ImplDecl, docText: (start: number) => string | undefined): ApiImplDoc {
  const target = typeText(item.targetType);
  const name = item.traitName !== undefined ? `impl ${item.traitName} for ${target}` : `impl ${target}`;
  return {
    kind: "impl",
    name,
    ...(item.traitName !== undefined ? { traitName: item.traitName } : {}),
    typeName: target,
    methods: item.methods.map((m) =>
      withDoc({ name: m.name, signature: fnSignature(m) }, docText(m.span.start)),
    ),
  };
}

/** A path's file stem without directories (`std/hex.rho` -> `hex`). */
export function stemOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

// ---------------------------------------------------------------------------
// The builtins document
// ---------------------------------------------------------------------------

/** One documented builtin function, from the compiler's function table. */
export interface ApiBuiltinFunctionDoc {
  name: string;
  /** The signature as the compiler's table spells it (`fn print(value) -> unit`). */
  signature: string;
  doc: string;
}

/** One documented builtin type, with its method surface when it has one. */
export interface ApiBuiltinTypeDoc {
  name: string;
  /** The table's category: a primitive (`i32`, `string`) or a builtin generic (`Array`). */
  category: "primitive" | "builtin";
  doc: string;
  /** The methods, in the compiler table's order; empty for method-less types. */
  methods: { name: string; signature: string; doc: string }[];
}

/** The language's builtin surface, read straight from the compiler's tables. */
export interface ApiBuiltinsDoc {
  functions: ApiBuiltinFunctionDoc[];
  types: ApiBuiltinTypeDoc[];
  /** The predefined traits (the operator contracts and `Show`). */
  traits: ApiBuiltinTraitDoc[];
}

export interface ApiBuiltinTraitDoc {
  name: string;
  detail: string;
  doc: string;
  methods: { name: string; signature: string; doc: string }[];
}

/**
 * The `--builtins` document: every builtin function and every builtin type,
 * with the method surface the checker resolves for it (`Option` and
 * `Result` carry none: they are the builtin enums used through `match` and
 * the try operator). The single source of truth is the compiler's
 * `builtins-doc` module — the same tables the LSP serves to editors — so
 * this document and editor tooling cannot drift apart.
 */
export function generateBuiltinsDoc(): ApiBuiltinsDoc {
  return {
    traits: RHO_BUILTIN_TRAITS.map((trait) => ({
      name: trait.name,
      detail: trait.detail,
      doc: trait.documentation,
      methods: trait.methods.map((method) => ({
        name: method.name,
        signature: method.signature,
        doc: method.documentation,
      })),
    })),
    functions: RHO_BUILTIN_FUNCTIONS.map((fn) => ({
      name: fn.name,
      signature: fn.detail,
      doc: fn.documentation,
    })),
    types: RHO_BUILTIN_TYPES.map((type) => {
      // A type's methods live under the spelled receiver (`Array[T]`); match
      // the table entry on the base name before the bracket — or on the
      // whole spelling when the type IS spelled with brackets (`[T; N]`, the
      // fixed array, whose name starts with one).
      const surface = RHO_BUILTIN_METHODS.find((entry) => {
        if (entry.type === type.name) return true;
        const bracket = entry.type.indexOf("[");
        return (bracket === -1 ? entry.type : entry.type.slice(0, bracket)) === type.name;
      });
      return {
        name: type.name,
        category: type.category,
        doc: type.documentation,
        methods: (surface?.methods ?? []).map((method: ResolvedBuiltinMethod) => ({
          name: method.name,
          signature: method.signature,
          doc: method.documentation,
        })),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------

/**
 * One `- ` bullet per method signature; a method's own doc-comment run, when
 * it has one, rides under its bullet as an indented continuation — rendered
 * through the shared doc-text renderer (sections as headings, fenced blocks
 * as fenced blocks), every line re-indented to the bullet.
 */
function methodBullets(methods: { signature: string; doc?: string }[]): string[] {
  return methods.flatMap((m) => {
    if (m.doc === undefined) return [`- \`${m.signature}\``];
    const continuation = renderDocMarkdown(m.doc)
      .split("\n")
      .map((line) => (line === "" ? "" : `  ${line}`))
      .join("\n");
    return [`- \`${m.signature}\``, "", continuation];
  });
}

/**
 * Render a module document as markdown: the module's own doc-comment run (a
 * `##` heading per `# Named` section) as the description under the title,
 * then one `##` section per item kind (only the non-empty ones), one `###`
 * heading per item with its signature in a fenced rho block and its
 * doc-comment run as the body — rendered through the shared doc-text
 * renderer, so a run's `# Named` sections come out as `####` headings under
 * the item and its fenced rho blocks come out as fenced blocks.
 * Declaration order everywhere; byte-identical output for identical input.
 */
export function renderApiMarkdown(module: ApiModuleDoc): string {
  const multiFile =
    (module.submodules !== undefined && module.submodules.length > 0) ||
    new Set(
      [...module.functions, ...module.structs, ...module.enums, ...module.traits, ...module.consts, ...module.impls]
        .map((i) => (i as { file?: string }).file)
        .filter((f) => f !== undefined),
    ).size > 1;
  if (!multiFile) return renderSingleFileMarkdown(module);
  // The module tree: the module doc, then one section per file holding that
  // file's items in the kind order above, then the sub-modules with their
  // one-line summaries each.
  const out: string[] = [`# ${module.name}`, ""];
  if (module.doc !== undefined && module.doc !== "") {
    out.push(renderDocMarkdown(module.doc, (title) => `## ${title}`), "");
  }
  const byFile = new Map<string, ApiModuleDoc>();
  const partOf = (file: string): ApiModuleDoc => {
    let part = byFile.get(file);
    if (part === undefined) {
      byFile.set(file, (part = { name: module.name, diagnostics: [], functions: [], structs: [], enums: [], traits: [], consts: [], impls: [] }));
    }
    return part;
  };
  for (const fn of module.functions) partOf(fn.file ?? "").functions.push(fn);
  for (const s of module.structs) partOf(s.file ?? "").structs.push(s);
  for (const e of module.enums) partOf(e.file ?? "").enums.push(e);
  for (const t of module.traits) partOf(t.file ?? "").traits.push(t);
  for (const c of module.consts) partOf(c.file ?? "").consts.push(c);
  for (const impl of module.impls) partOf(impl.file ?? "").impls.push(impl);
  for (const [file, part] of byFile) {
    out.push(`## ${file === "" ? module.name : file}`, "");
    // The part renders without its own title line: the file heading is the
    // grouping, the kind sections follow it.
    out.push(renderSingleFileMarkdown(part).split("\n").slice(2).join("\n").trimStart(), "");
  }
  if (module.submodules !== undefined && module.submodules.length > 0) {
    out.push("## Sub-modules", "");
    for (const sub of module.submodules) {
      out.push(`- **${sub.name}** — ${summaryWithoutName(sub.name, sub.summary)}`, "");
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

function renderSingleFileMarkdown(module: ApiModuleDoc): string {
  const out: string[] = [`# ${module.name}`, ""];
  if (module.doc !== undefined && module.doc !== "") {
    out.push(renderDocMarkdown(module.doc, (title) => `## ${title}`), "");
  }
  const item = (heading: string, signature: string, docText: string | undefined, body: string[] = []) => {
    out.push(`### \`${heading}\``, "", "```rho", signature, "```", "");
    if (docText !== undefined && docText !== "") out.push(renderDocMarkdown(docText), "");
    if (body.length > 0) out.push(...body, "");
  };
  if (module.functions.length > 0) {
    out.push("## Functions", "");
    for (const fn of module.functions) item(fn.name, fn.signature, fn.doc);
  }
  if (module.structs.length > 0) {
    out.push("## Structs", "");
    for (const s of module.structs) {
      item(
        s.name,
        s.signature,
        s.doc,
        s.fields.map((f) => `- \`${f.name}: ${f.type}\``),
      );
    }
  }
  if (module.enums.length > 0) {
    out.push("## Enums", "");
    for (const e of module.enums) {
      item(
        e.name,
        e.signature,
        e.doc,
        e.variants.map((v) => (v.payload.length > 0 ? `- \`${v.name}(${v.payload.join(", ")})\`` : `- \`${v.name}\``)),
      );
    }
  }
  if (module.traits.length > 0) {
    out.push("## Traits", "");
    for (const t of module.traits) {
      item(t.name, t.signature, t.doc, methodBullets(t.methods));
    }
  }
  if (module.consts.length > 0) {
    out.push("## Constants", "");
    for (const c of module.consts) item(c.name, c.signature, c.doc);
  }
  if (module.impls.length > 0) {
    out.push("## Implementations", "");
    for (const entry of module.impls) {
      item(entry.name, entry.name, entry.doc, methodBullets(entry.methods));
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/**
 * Render the builtins document as markdown: the functions first, then every
 * type with its method surface under it, in the compiler tables' order.
 */
export function renderBuiltinsMarkdown(builtins: ApiBuiltinsDoc): string {
  const out: string[] = [
    "# rho builtins",
    "",
    "The language's builtin surface: the functions the checker resolves without a",
    "declaration, the builtin types, and each type's methods — rendered from the",
    "compiler's own tables. The user-visible names are camelCase and PascalCase;",
    "no snake_case primitive spelling resolves in any source — the collection,",
    "string, weak-reference and float-bit twins behind the methods refuse",
    "everywhere with the method named, and the raw implementation vocabulary",
    "answers only through the compiler's reserved `core/raw` intrinsic module",
    "(both documented in spec/internals/primitives.md, never on this page).",
    "",
    "## Functions",
    "",
  ];
  for (const fn of builtins.functions) {
    out.push(`### \`${fn.name}\``, "", "```rho", fn.signature, "```", "", fn.doc, "");
  }
  out.push("## Types", "");
  for (const type of builtins.types) {
    out.push(`### \`${type.name}\``, "", type.doc, "");
    for (const method of type.methods) {
      out.push(`#### \`${method.name}\``, "", "```rho", method.signature, "```", "", method.doc, "");
    }
  }
  out.push("## Traits", "");
  for (const trait of builtins.traits) {
    out.push(`### \`${trait.name}\``, "", "```rho", trait.detail, "```", "", trait.doc, "");
    for (const method of trait.methods) {
      out.push(`#### \`${method.name}\``, "", "```rho", method.signature, "```", "", method.doc, "");
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

// ----------------------------------------------------------------------
// `rho doc --capabilities`: the per-unit capability list
// ----------------------------------------------------------------------

/** One unit's source as the capabilities mode receives it. */
export interface CapabilitiesUnit {
  /** The unit's display name (the file's stem, or `src/main`'s stem). */
  name: string;
  /** The source text; parsed, never compiled. */
  source: string;
  /** The project features the manifest's `[features]` table declares, when the unit lives in a project. */
  declaredFeatures?: readonly string[];
}

/** One unit's inferred capability row: the wasm tiers and the host groups. */
export interface UnitCapabilities {
  name: string;
  /** The stated-or-inferred wasm feature tiers, canonical order. */
  features: string[];
  /** The host import groups the unit's extern declarations name. */
  hostGroups: string[];
}

/**
 * Infer each unit's capability set from its parsed body: the stated
 * `requires` contracts (wasm tiers only — the attribute grammar names the
 * build's feature set), the `simd` tier when the body spells the V128 type
 * or calls a SIMD builtin, and the built-in host groups among the `extern`
 * declarations. The maximal reading of the source (a `#[cfg(not(simd))]`
 * baseline body does not subtract); the emitted module's `rho_abi` section
 * records the build-shaped union. Parse diagnostics surface through the
 * same refusal law the API doc mode follows: the caller refuses to print
 * over any.
 */
export function inferUnitsCapabilities(units: CapabilitiesUnit[]): {
  rows: UnitCapabilities[];
  diagnostics: Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const rows: UnitCapabilities[] = [];
  for (const unit of units) {
    const parsed = parse(unit.source, unit.declaredFeatures);
    for (const d of parsed.diagnostics) diagnostics.push(d);
    const inferred = inferSourceCapabilities(parsed.module, SIMD_SURFACE_METHOD_NAMES);
    const declared = new Set(inferred.features);
    // The build-policy names the source reading states (an `fn`-typed
    // extern parameter's `fn-values`) ride the row beside the wasm tiers:
    // both halves are the maximal source reading the page documents, and
    // the build-shaped section records the same union per build.
    const policyNames = new Set<string>(BUILD_POLICY_NAMES);
    const policies = [...declared].filter((f) => policyNames.has(f));
    rows.push({
      name: unit.name,
      features: [...WASM_FEATURES.filter((f) => declared.has(f)), ...policies],
      hostGroups: inferred.hostGroups,
    });
  }
  return { rows, diagnostics };
}

/**
 * Render the capability list as markdown: one row per unit, `pure` spelled
 * for the empty set, plus the vocabulary legend and the page cross-reference
 * (docs/capabilities.md carries the whole std tree; the engine matrix says
 * which engine answers each wasm tier).
 */
export function renderCapabilitiesMarkdown(rows: UnitCapabilities[]): string {
  const out: string[] = [];
  out.push("# Capabilities", "");
  out.push(
    "Each unit's needs, inferred from its parsed body: the wasm feature tiers it states (`#[requires(...)]`) or uses (the `V128` type, a SIMD builtin call), and the built-in host groups (`rho_*` namespaces) its `extern` declarations read. A unit with none is **pure** — it instantiates from the empty import object on any baseline engine. This is the maximal source reading; a build's own `[build].features` list decides which bodies compile, and the compiled module's `rho_abi` section records the build-shaped union.",
  );
  out.push("");
  const render = (row: UnitCapabilities): string => {
    const caps = [...row.features, ...row.hostGroups];
    return caps.length === 0 ? "pure" : caps.map((c) => `\`${c}\``).join(", ");
  };
  out.push("| Unit | Capabilities |", "| --- | --- |");
  for (const row of rows) out.push(`| ${row.name} | ${render(row)} |`);
  out.push("");
  out.push(
    "The tiers are the build's feature vocabulary (`simd`, and the reserved `relaxed-simd`, `threads`, `tail-call`, `memory64`, `js-promise-integration` — [the engine matrix](engine-matrix.md) says which engine answers each). The host groups ride the import table: a host that cannot bind one refuses the module at instantiate, naming the group. A policy name (`fn-values` — an `fn`-typed parameter hands the host a callable under the ABI's registration law, spec/abi.md chapter 5) names the boundary surface the compiled module carries.",
  );
  return out.join("\n");
}
