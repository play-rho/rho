/**
 * Rename and references: target resolution (`resolveRenameTargetAt`, the
 * context dispatch and ident-span walkers), the document-level
 * `collectReferences` and the project-wide `collectProjectReferences`.
 */

import type { AnalysisCompiler, BlockExpr, EnumDecl, Expr, FnDecl, Module, PathExpr, Pattern, ProjectModuleInfo, Span, Stmt, TraitDecl, VariantPat } from "./compiler-types.js";
import {
  isIdentCharCode,
  positionToOffset,
  RHO_KEYWORDS,
  spanContains,
  spanContainsInclusive,
  spanToRange,
  type AnalysisDoc,
  type LspPosition,
  type LspTextEdit,
} from "./doc.js";
import {
  findConstDecl,
  findEnumDecl,
  findExternDecl,
  findFnDecl,
  findStructDecl,
  findTokenAtOffset,
  findTraitDecl,
  type AstContext,
} from "./locals.js";
import { findAstContext, findEnclosingFn, visibleLocalAt } from "./visibility-index.js";
import { importedModule, importedModuleFiles } from "./hover.js";
import { importDeclsOf } from "./imports.js";

// ---------------------------------------------------------------------------
// References & Rename
// ---------------------------------------------------------------------------

/** What kind of declaration the symbol under the cursor is. */
export type RenameTargetKind =
  | "local" // parameters, lets, pattern bindings, loop variables, closure parameters
  | "fn"
  | "method" // an impl method named through method-call sugar (`recv.name(...)`)
  | "traitMethod" // a trait's own method signature, reached through `dyn` dispatch
  | "assocMember" // a trait's associated type or const (`type Item;`, `const CAP: i32;`)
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
  /**
   * An associated member's owning trait's name (`Iter` of `type Item;`): the
   * (trait, member) pair is the symbol identity the checker's use records
   * carry, so every projection site of the member joins by record, not by
   * name match.
   */
  traitName?: string;
}

/**
 * The outcome of resolving one identifier position for rename. `undefined`
 * means the position is a plain name use whose owner the lexical scope and
 * the top-level declarations decide; `null` means the position is
 * definitively not renamable (a field, a type position, a module-qualified
 * segment) and must not fall through.
 */
type TargetLookup = RenameTarget | null | undefined;

export function sameSpan(a: Span, b: Span): boolean {
  return a.start === b.start && a.end === b.end;
}

/** Whether `name` is a module loaded anywhere in the document's project. */
export function isProjectModuleName(doc: AnalysisDoc, name: string): boolean {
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
export function onModuleHead(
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
export function writtenHeadOfSpan(doc: AnalysisDoc, span: Span): string | undefined {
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
export function importedItemTarget(
  doc: AnalysisDoc,
  moduleName: string,
  itemName: string,
  variantName?: string,
): RenameTarget | null {
  const project = doc.project;
  if (project === undefined) return null;
  // A directory module compiles to one entry per file — the item can sit in
  // any of them — so the scan runs over every entry the import loads, each
  // with its own composite base.
  const modules = importedModuleFiles(doc, moduleName);
  if (modules.length === 0) return null;
  // The merged AST's items carry the module's INTERNAL name (an import's
  // alias lives only in the importing file), so the scan keys on it while
  // `moduleName` stays the written spelling for the target's display name.
  const qualified = `${modules[0]!.name}.${itemName}`;
  for (const module of modules) {
    const moduleIndex = project.modules.indexOf(module);
    // The module's AST spans are composite-source coordinates; a target's
    // declaration span addresses the declaring file's own text.
    const toLocal = (span: Span): Span => ({
      start: span.start - module.base,
      end: span.end - module.base,
    });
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
export function moduleIndexForSpan(doc: AnalysisDoc, span: Span): number {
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
export function moduleBaseOf(doc: AnalysisDoc, moduleIndex: number): number {
  return moduleIndex === 0 ? 0 : (doc.project?.modules[moduleIndex]?.base ?? 0);
}

/**
 * The checker's mangled fn-table key for an impl method's FnDecl node
 * (`Point__len`), by node identity over the fn table. Undefined when the
 * checker never ran or the declaration is not an impl method: a free
 * function's node lives in the same table under its plain name, so the
 * impl-decl scan is what separates the two.
 */
export function implMethodMangledName(doc: AnalysisDoc, decl: FnDecl): string | undefined {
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
export function traitMethodTarget(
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

export function targetFromContext(doc: AnalysisDoc, ctx: AstContext, word: string): TargetLookup {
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
    case "assocMemberDecl": {
      // The member's declaration: a binding resolves to the trait's own
      // member (the identity every projection carries), the requirement's
      // own name is that declaration.
      const member =
        (ctx.trait.assocTypes ?? []).find((m) => m.name === ctx.memberName) ??
        (ctx.trait.assocConsts ?? []).find((m) => m.name === ctx.memberName);
      return {
        kind: "assocMember",
        name: ctx.memberName,
        nameSpan: member?.nameSpan ?? ctx.memberNameSpan,
        traitName: ctx.trait.name,
        traitDeclSpan: ctx.trait.nameSpan,
      };
    }
    case "assocProjection": {
      // The checker's use record names the (trait, member) the site resolved
      // to; the trait's own member declaration is the target. Every other
      // dotted member — a module-qualified type's item (`vec.Vec3`'s tail) —
      // keeps the qualified-type resolution the whole-name context carried
      // before the segment contexts existed.
      const use = doc.analysis?.assocUses.find((u) => u.span.start === ctx.memberSpan.start);
      if (use === undefined) {
        return targetFromContext(doc, { kind: "type", name: `${ctx.head}.${ctx.member}`, span: ctx.memberSpan }, word);
      }
      const trait = findTraitDecl(doc.module, use.traitName);
      if (trait === undefined) return null;
      const member =
        (trait.assocTypes ?? []).find((m) => m.name === use.member) ??
        (trait.assocConsts ?? []).find((m) => m.name === use.member);
      if (member === undefined) return null;
      return {
        kind: "assocMember",
        name: use.member,
        nameSpan: member.nameSpan,
        siteSpan: ctx.memberSpan,
        traitName: use.traitName,
        traitDeclSpan: trait.nameSpan,
      };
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
export function resolveIdent(doc: AnalysisDoc, offset: number, word: string): RenameTarget | null {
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
export function collectIdentSpansInExpr(expr: Expr, text: string, out: Span[]): void {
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
      for (const idx of expr.indices) collectIdentSpansInExpr(idx, text, out);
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
    case "TypedBindPat":
      out.push(pattern.nameSpan);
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
          ? [stmt.iterable.start, stmt.iterable.end].filter((e) => e !== undefined)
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
    case "DeferStmt":
      collectIdentSpansInStmt(stmt.stmt, text, out);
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
            ? [stmt.iterable.start, stmt.iterable.end].filter((e) => e !== undefined)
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
      case "DeferStmt":
        walkStmt(stmt.stmt);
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
      for (const idx of expr.indices) walkExpr(idx);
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
        return identAt(expr.object) ?? expr.indices.map((idx) => identAt(idx)).find((n) => n !== undefined);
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
            ? [stmt.iterable.start, stmt.iterable.end].filter((e) => e !== undefined)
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
      case "DeferStmt":
        return identInStmt(stmt.stmt);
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
  // An associated member's occurrences resolve through the checker's use
  // records, not through scopes: the projections (`T.Item`, `Self.Item`,
  // `[f32; T.CAP]`, the bound's `Iter[Item = i32]`) carry (trait, member)
  // records keyed by the member segment's span, so a same-named member of
  // another trait never joins. The impls' bindings of the trait rename with
  // the member too — a renamed project must still compile.
  if (target.kind === "assocMember" && target.traitName !== undefined) {
    const found: Span[] = [];
    const inDoc = (span: Span): boolean => span.start < doc.text.length && span.end <= doc.text.length;
    const trait = findTraitDecl(doc.module, target.traitName);
    if (trait !== undefined && sameSpan(trait.nameSpan, target.traitDeclSpan ?? trait.nameSpan)) {
      if (includeDeclaration && inDoc(target.nameSpan)) found.push(target.nameSpan);
      // The impls' bindings: every impl of the trait binds the member by
      // name, and the binding's own nameSpan renames with it.
      for (const item of doc.module.items) {
        if (item.kind !== "ImplDecl" || item.traitName === undefined) continue;
        if (findTraitDecl(doc.module, item.traitName) !== trait) continue;
        for (const binding of [...(item.assocTypes ?? []), ...(item.assocConsts ?? [])]) {
          if (binding.name === target.name && inDoc(binding.nameSpan)) found.push(binding.nameSpan);
        }
      }
      // The recorded uses: every projection site the checker resolved to
      // this (trait, member), in this file's coordinates.
      for (const use of doc.analysis?.assocUses ?? []) {
        if (use.traitName !== target.traitName || use.member !== target.name) continue;
        if (sameSpan(use.span, target.nameSpan)) continue;
        if (inDoc(use.span)) found.push(use.span);
      }
    }
    found.sort((a, b) => a.start - b.start);
    return found;
  }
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
