/**
 * The compiled module's export law: which items cross the host boundary.
 * The `#[export]` attribute's placement walk (E0302), the predicate that
 * decides a function's export registration, and the shared message voices —
 * the placement half of checker/mono.ts's signature collection
 * (`collectFnSignatures` calls in).
 */

import { Attribute, EnumDecl, ExternDecl, ExternTypeDecl, FnDecl, Item, Module, Param, StructDecl, TypeExpr } from "../ast.js";
import { Span } from "../span.js";
import { Checker } from "./core.js";
import { moduleOfName } from "./records.js";

/**
 * The `#[export]` attribute a declaration carries, if any — the only form
 * the export law reads (cfg/requires ride their own machinery).
 */
export function exportAttrOf(decl: { attributes?: Attribute[] }): Attribute | undefined {
  return decl.attributes?.find((a) => a.attr === "export");
}

/**
 * The two-exports-one-JS-name message, shared by the rho-name and rename
 * collisions: one error naming BOTH declarations and the name they fight
 * over, pointed at the later declaration.
 */
export function exportCollisionMessage(name: string, prior: string, jsName: string): string {
  return `'${name}' and '${prior}' both export as '${jsName}' — one JavaScript name carries one export: spell #[export("…")] on one of them to rename it, or make one of them non-pub`;
}

/** The #[export]-on-a-method message: methods are call targets, never exports. */
function exportMethodMessage(name: string): string {
  return `'${name}' carries #[export] — impl and trait methods are call targets inside the module, never host exports; the attribute belongs on a top-level pub fn — drop it here`;
}

/** The #[export]-on-an-item-with-no-export-slot message. */
function exportKindMessage(name: string, kind: string): string {
  return `'${name}' carries #[export] — the attribute marks a pub fn (the wasm export) or a pub struct or enum (a type JavaScript can construct); ${kind} has no export slot — drop the attribute`;
}

/** The #[export]-on-a-non-pub-item message, naming the item. */
function exportNotPubMessage(name: string, kind: string): string {
  return `'${name}' carries #[export] but is not pub — #[export] marks the compiled module's host boundary, and only a pub item may cross it: make the ${kind} pub, or drop the attribute`;
}

/**
 * Whether the compiled module's export law puts this top-level function
 * in: the root module's items only (an imported module's `#[export]` names
 * that module's own surface — a program build never re-exports it), then
 * the mode — every `pub fn` under the default rule, only the
 * `#[export]`-annotated ones in explicit mode. The #[export]-on-non-pub
 * refusal is `collectExportLaw`'s; this predicate only decides
 * registration.
 */
/**
 * The boundary carve-out: the guarded inline lever's exclusion for
 * boundary-facing enums. `collectBoundaryEnumsFromAst` reads the module's
 * raw signature ASTs before collectTypeBodies' enum layout sweeps (the
 * sweeps lay every enum def out, so the carve-out set must be full first);
 * `boundaryBoxedName` is the sweeps' predicate. The signature walks in
 * checker/signatures.ts (`markBoundaryEnums`) collect the same set from the
 * resolved types at registration — a second net over the AST heads.
 */

  /**
   * Whether `name` (a registered enum def's name, possibly module-qualified)
   * sits in the boundary carve-out set: the enum is named by an export,
   * extern or link-door signature (or an `#[export]`-annotated type's
   * crossing shape), so the guarded inline lever excludes it and the sweep
   * lays it out boxed — the boundary wire keeps its heap-composite spelling.
   * Both spellings test: the signatures store the registered name and its
   * bare suffix beside.
   */
export function boundaryBoxedName(checker: Checker, name: string): boolean {
  if (checker.boundaryEnumNames.size === 0) return false;
  if (checker.boundaryEnumNames.has(name)) return true;
  const dot = name.lastIndexOf(".");
  return dot >= 0 && checker.boundaryEnumNames.has(name.slice(dot + 1));
}

  /**
   * The boundary carve-out's AST collector, run BEFORE collectTypeBodies'
   * enum layout sweeps: the sweeps lay every enum def out, so the carve-out
   * set must be full before they run — and the resolved-type marks (the
   * signature diagnostics' own walk) fire at registration, after these
   * sweeps. The module's raw signature ASTs carry the answer: the export
   * law's own export set (every root `pub fn` in the default mode, the
   * `#[export]`-annotated ones in explicit mode), every extern's signature
   * (the extern boundary), every extern-class member's, and the
   * `#[export]`-annotated types' crossing shapes. The walk gathers the
   * NamedType heads as written (the registered spelling and the bare suffix
   * both enter the set; a name the program never declares as an enum is
   * inert).
   */
  export function collectBoundaryEnumsFromAst(checker: Checker, module: Module): void {
    const isRoot = (name: string): boolean => moduleOfName(name) === "";
    const hasExport = (attrs?: Attribute[]): boolean =>
      attrs?.some((a) => a.attr === "export") ?? false;
    const named = (item: Item): string | undefined => {
      const name = (item as { name?: unknown }).name;
      return typeof name === "string" ? name : undefined;
    };
    const explicit = module.items.some((item) => {
      const name = named(item);
      return name !== undefined && isRoot(name) && hasExport(item.attributes);
    });
    const walkType = (t: TypeExpr): void => {
      switch (t.kind) {
        case "NamedType": {
          checker.boundaryEnumNames.add(t.name);
          const dot = t.name.lastIndexOf(".");
          if (dot >= 0) checker.boundaryEnumNames.add(t.name.slice(dot + 1));
          for (const arg of t.typeArgs) walkType(arg);
          break;
        }
        case "FnTypeExpr":
          for (const p of t.params) walkType(p);
          walkType(t.ret);
          break;
        case "TupleTypeExpr":
          for (const e of t.elems) walkType(e);
          break;
        case "ArrayTypeExpr":
          walkType(t.elem);
          break;
        default:
          break;
      }
    };
    const walkSig = (params: Param[], returnType?: TypeExpr): void => {
      for (const p of params) {
        if (p.isSelf !== true) walkType(p.type);
      }
      if (returnType !== undefined) walkType(returnType);
    };
    for (const item of module.items) {
      if (item.kind === "FnDecl") {
        if (!isRoot(item.name)) continue;
        const exported = explicit ? hasExport(item.attributes) : item.isPub === true;
        if (!exported) continue;
        walkSig(item.params, item.returnType);
      } else if (item.kind === "ExternDecl") {
        walkSig(item.params, item.returnType);
      } else if (item.kind === "ExternTypeDecl") {
        for (const member of item.members) {
          if (member.kind === "constructor") walkSig(member.params, undefined);
          else if (member.kind === "getter") walkSig([], member.returnType);
          else if (member.kind === "setter") walkSig([member.param], undefined);
          else walkSig(member.params, member.returnType);
        }
      } else if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
        if (!isRoot(item.name) || !hasExport(item.attributes)) continue;
        if (item.kind === "EnumDecl") {
          checker.boundaryEnumNames.add(item.name);
        } else {
          for (const field of item.fields) walkType(field.type);
        }
      }
    }
  }


export function fnWantsExport(checker: Checker, decl: FnDecl): boolean {
  if (moduleOfName(decl.name) !== "") return false;
  const attr = exportAttrOf(decl);
  if (checker.exportMode === "explicit") return attr !== undefined;
  return decl.isPub;
}

/**
 * The `#[export]` attribute's placement law (E0302), run before anything
 * registers: the mode is explicit once any root item carries the mark, the
 * item kinds with no export slot (a trait, a constant, an extern, an impl
 * or trait method) refuse it, and a non-pub fn or type carrying it
 * refuses — `#[export]` marks the host boundary, and only a pub item may
 * cross. Returns the JS-name table the registration fills and the
 * collision check reads.
 */
export function collectExportLaw(checker: Checker, module: Module): Map<string, { name: string; nameSpan: Span }> {
  const exportJsNames = new Map<string, { name: string; nameSpan: Span }>();
  for (const item of module.items) {
    // The impl block scans FIRST and unconditionally: its methods carry
    // their own attributes, and an impl itself almost never does — a guard
    // on the item's attributes here would swallow every method mark.
    if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        if (exportAttrOf(method) !== undefined) {
          checker.error(exportMethodMessage(method.name), method.nameSpan, "E0302");
        }
      }
      continue;
    }
    const attr = item.attributes?.find((a) => a.attr === "export");
    if (attr === undefined) continue;
    // The misplaced kinds refuse wherever they are declared — a
    // constant has no export slot, an extern imports rather than exports.
    if (item.kind === "TraitDecl") {
      // A trait carries no export slot (its methods are contract
      // requirements, dispatched inside the module — the grammar gives
      // trait methods no attribute position at all, so the item-level mark
      // is the only spelling to refuse).
      checker.error(exportKindMessage(item.name, "a trait"), item.nameSpan, "E0302");
      continue;
    }
    if (item.kind === "ConstDecl") {
      checker.error(exportKindMessage(item.name, "a constant"), item.nameSpan, "E0302");
      continue;
    }
    if (item.kind === "ExternDecl") {
      checker.error(
        `'${item.name}' carries #[export] — an extern imports a host function; the host boundary is this module's own surface — drop the attribute`,
        item.nameSpan,
        "E0302",
      );
      continue;
    }
    // FnDecl / StructDecl / EnumDecl: the mark is meaningful only on the
    // root module's items; an imported module's #[export] is that module's
    // own surface, inert in a program build. (ImportDecls and ext blocks
    // never reach the checker's name surface — the merge consumes the
    // bindings and an ext carries no name of its own — so the narrowing
    // below is safe.)
    if (item.kind === "ImportDecl") continue;
    if (item.kind === "ExtDecl") continue; // an ext carries no name of its own
    if (moduleOfName(item.name) !== "") continue;
    checker.exportMode = "explicit";
    if (item.kind === "FnDecl") {
      if (attr.mode !== undefined) {
        checker.error(
          `#[export(${attr.mode})] on '${item.name}' — the face form names a TYPE's crossing (how an annotated struct's instances cross the boundary); a function export has one form — drop the parentheses, or rename with #[export("jsName")]`,
          item.nameSpan,
          "E0302",
        );
      }
      if (!item.isPub) {
        checker.error(exportNotPubMessage(item.name, "function"), item.nameSpan, "E0302", {
          data: { fix: "make-pub", name: item.name, kind: "function" },
        });
      }
      continue;
    }
    // A struct or enum: the rename form names a FUNCTION export — a type's
    // JS name comes from its own declared name (the shape record carries
    // it) — and the type law holds like a function's: pub, and (no shape
    // existing before instantiation) concrete.
    if (attr.rename !== undefined) {
      checker.error(
        `#[export("${attr.rename}")] on '${item.name}' — the rename form names a function export; a type's JavaScript name is its own declared name — use the bare #[export]`,
        item.nameSpan,
        "E0302",
      );
    }
    // The handle face is a heap struct's face: an enum's instances are
    // tagged values and a value struct's are inline member groups — neither
    // has an identity the host can hold, so the handle spelling on either
    // refuses here and the mark resolves to the value face downstream.
    if (attr.mode === "handle") {
      if (item.kind === "EnumDecl") {
        checker.error(
          `#[export(handle)] on '${item.name}' — the handle face is a struct's face: an enum's instances are tagged values with no identity to hold, so an enum always crosses by value; drop the parentheses for the value face`,
          item.nameSpan,
          "E0302",
        );
      } else if (item.kind === "StructDecl" && (item as StructDecl).isValue === true) {
        checker.error(
          `#[export(handle)] on '${item.name}' — the handle face is a heap struct's face: a value struct's instances are inline member groups with no pointer to hold; drop the parentheses for the flat-wire value face`,
          item.nameSpan,
          "E0302",
        );
      }
    }
    // The worker form names a function export: a type crosses by value (or
    // as the handle face's held pointers) and carries no worker mode.
    if (attr.worker === true) {
      checker.error(
        `#[export(worker)] on '${item.name}' — the worker form names a function export (the long-running call a worker instance answers); a type crosses by value and carries no worker mode — drop the mark`,
        item.nameSpan,
        "E0302",
      );
    }
    if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
      if (!item.isPub) {
        checker.error(exportNotPubMessage(item.name, "type"), item.nameSpan, "E0302", {
          data: { fix: "make-pub", name: item.name, kind: "type" },
        });
      } else if (checker.isGenericDecl(item.typeParams)) {
        checker.error(
          `'${item.name}' carries #[export] but is generic — an export carries one concrete shape the host ABI records, and a generic type has none until its call sites instantiate it: export a concrete struct or enum instead`,
          item.nameSpan,
          "E0302",
        );
      }
    }
  }
  return exportJsNames;
}
