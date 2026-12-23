/**
 * Import editing: parsing the document's imports (`importDeclsOf`), the
 * auto-import insertion and organize-imports edits, and the
 * implement-missing-methods fix.
 */

import type { IdentExpr, ImplDecl, PathExpr, Span } from "./compiler-types.js";
import {
  formatTypeExpr,
  positionToOffset,
  spanToRange,
  type AnalysisDoc,
  type LspRange,
  type LspTextEdit,
} from "./doc.js";
import { findTraitDeclAnywhere, traitMethodSignature } from "./completion.js";

/**
 * The open document's module-binding declarations, read off the token
 * stream: an `import` keyword, the path string literal, an optional `as`
 * alias, the semicolon — or the dotted spelling's `use` keyword, the
 * dot-separated segment identifiers, the optional alias, the semicolon. The
 * token stream is this file's own lexing, so the answer is the same whether
 * the analysis resolved the imports — a resolved check's merged module folds
 * the declarations out of its items — or not, and it answers mid-edit while
 * the program does not parse. A `use` declaration's `path` carries the
 * segments joined with `/` — the import the compiler resolves it as — with
 * `use` set, so the consumers below sort, resolve and rename it under the
 * one law both spellings share.
 */
export interface DocImportDecl {
  path: string;
  /**
   * The alias the declaration spells (`j` of `import "std/json" as j;`, `xf`
   * of `use graphics.linalg.transform as xf;`), read off the identifier
   * token between `as` and the semicolon. Undefined for the plain form,
   * whose module name is the path's stem.
   */
  alias?: string;
  /** The alias identifier's own span, in file coordinates. */
  aliasSpan?: Span;
  /** The whole `import "path";` / `use a.b.c;` statement, in file coordinates. */
  span: Span;
  /** True for the dotted-path spelling (`use a.b.c as x;`); the path reads as its slash form. */
  use?: boolean;
}

export function importDeclsOf(doc: AnalysisDoc): DocImportDecl[] {
  const out: DocImportDecl[] = [];
  for (let i = 0; i < doc.tokens.length; i++) {
    const token = doc.tokens[i]!;
    if (token.kind === "Use") {
      // The dotted spelling: segment (`.` segment)*, optional `as`, `;`.
      let at = i + 1;
      const segments: string[] = [];
      if (doc.tokens[at]?.kind !== "Ident") continue;
      segments.push((doc.tokens[at] as { text: string }).text);
      at += 1;
      while (doc.tokens[at]?.kind === "Dot" && doc.tokens[at + 1]?.kind === "Ident") {
        segments.push((doc.tokens[at + 1] as { text: string }).text);
        at += 2;
      }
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
      const decl: DocImportDecl = {
        path: segments.join("/"),
        span: { start: token.span.start, end: semi.span.end },
        use: true,
      };
      if (alias !== undefined && aliasSpan !== undefined) {
        decl.alias = alias;
        decl.aliasSpan = aliasSpan;
      }
      out.push(decl);
      continue;
    }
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
export function lineStartOf(text: string, offset: number): number {
  return text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
}

/** The offset just past the line `offset` sits on, before the line's `\n`. */
export function lineEndOf(text: string, offset: number): number {
  const at = text.indexOf("\n", offset);
  return at === -1 ? text.length : at;
}

/** Whether `text.slice(a, b)` is all whitespace (blank between two units). */
export function isBlankRange(text: string, a: number, b: number): boolean {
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
export function importBindingName(decl: DocImportDecl): string {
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
