/**
 * Document structure queries: the outline (`documentSymbolsOf`), folding
 * ranges and the workspace symbol query.
 */

import type { BlockExpr, EnumDecl, ExternTypeDecl, FnDecl, ImplDecl, Param, Span, StructDecl, TraitDecl, TypeExpr } from "./compiler-types.js";
import {
  ensureSelectionInsideRange,
  formatExternSignature,
  formatFnDetail,
  formatTypeExpr,
  lineIndexOf,
  SymbolKind,
  type AnalysisDoc,
  type DocumentSymbol,
} from "./doc.js";
import { constDeclSignature } from "./locals.js";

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
      case "ExternTypeDecl": {
        if (item.name === "<error>") break;
        const range = lines.rangeOf(item.span);
        const selectionRange = ensureSelectionInsideRange(
          lines.rangeOf(item.nameSpan),
          range,
        );
        // The extern family's detail carries the namespace like the extern
        // fn's signature does: the bare `type` form is the opaque handle
        // the host owns (an interface whose surface is spelled elsewhere),
        // the `class` form the container of its member doors — the same
        // container reading that renders an impl block as Class.
        const symbol: DocumentSymbol = {
          name: item.name,
          detail: `extern "${item.ns}" ${item.isClass ? "class" : "type"} ${item.name}`,
          kind: item.isClass ? SymbolKind.Class : SymbolKind.Interface,
          range,
          selectionRange,
        };
        if (item.isClass && item.members.length > 0) {
          // The member doors as written: the constructor's door name with
          // its parameters, the statics and methods spelled `(params) -> ret`
          // like the trait's method signatures (the return only when
          // written), the accessors as the Property kind.
          const paramsOf = (list: Param[]): string =>
            list.map((p) => `${p.name}: ${formatTypeExpr(p.type)}`).join(", ");
          const retOf = (ret: TypeExpr | undefined): string =>
            ret !== undefined ? ` -> ${formatTypeExpr(ret)}` : "";
          symbol.children = item.members.map((member) => {
            const memberRange = ensureSelectionInsideRange(
              lines.rangeOf(member.span),
              range,
            );
            switch (member.kind) {
              case "constructor": {
                // The door has no separate name token to select: `new` is
                // the door's name, so the member's own range selects.
                return {
                  name: "new",
                  detail: `(${paramsOf(member.params)})`,
                  kind: SymbolKind.Constructor,
                  range: memberRange,
                  selectionRange: memberRange,
                };
              }
              case "static":
              case "method": {
                const memberSel = ensureSelectionInsideRange(
                  lines.rangeOf(member.nameSpan),
                  memberRange,
                );
                return {
                  name: member.name,
                  detail: `(${paramsOf(member.params)})${retOf(member.returnType)}`,
                  kind: SymbolKind.Method,
                  range: memberRange,
                  selectionRange: memberSel,
                };
              }
              case "getter": {
                const memberSel = ensureSelectionInsideRange(
                  lines.rangeOf(member.nameSpan),
                  memberRange,
                );
                return {
                  name: member.name,
                  detail: `()${retOf(member.returnType)}`,
                  kind: SymbolKind.Property,
                  range: memberRange,
                  selectionRange: memberSel,
                };
              }
              case "setter": {
                const memberSel = ensureSelectionInsideRange(
                  lines.rangeOf(member.nameSpan),
                  memberRange,
                );
                return {
                  name: member.name,
                  detail: `(${paramsOf([member.param])})`,
                  kind: SymbolKind.Property,
                  range: memberRange,
                  selectionRange: memberSel,
                };
              }
            }
          });
        }
        symbols.push(symbol);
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
      case "ExternTypeDecl":
        // The opaque host surfaces answer like the outline's entries do:
        // the class form the Class kind, the bare type form Interface.
        add(0, item.name, item.isClass ? SymbolKind.Class : SymbolKind.Interface, item.nameSpan);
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
          case "ExternTypeDecl":
            add(
              moduleIndex,
              display(item.name),
              item.isClass ? SymbolKind.Class : SymbolKind.Interface,
              toLocal(item.nameSpan),
              module.name,
            );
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
