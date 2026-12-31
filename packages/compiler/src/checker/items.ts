// The type checker, the Item collection pass: type-item contracts, type names, declaration diagnostics, type-expr validation, bounds, type resolution, placement refusals and type bodies.

import {
  Attribute,
  CallExpr,
  DynTypeExpr,
  EnumDecl,
  Expr,
  FnDecl,
  FieldExpr,
  IdentExpr,
  IfExpr,
  ImplDecl,
  Module,
  PathExpr,
  SliceExpr,
  StructDecl,
  TraitDecl,
  TraitMethodSig,
  TypeExpr,
  TypeParamBound, ExternTypeDecl } from "../ast.js";
import { statedRequires } from "../capabilities.js";
import { Span } from "../span.js";
import {
  constArgText,
  EnumDef,
  enumPayloadClosureReachesSelf,
  FnSignature,
  RhoType,
  StructType,
  FIXED_ARRAY_MAX_ELEMENTS,
  fixArrayTotalMembers,
  groupReachesGuardedEnum,
  inlineEnumGuardSlots,
  isFixArray,
  isGuardedInlineEnum,
  isHeap,
  isInlineEnum,
  isPackedView,
  isSlice,
  isV128,
  isVecValue,
  isValueStruct,
  layoutEnumVariants,
  layoutStructFields,
  packedFieldTypeLegal,
  typeName,
  typesEqual,
} from "../types.js";
import { unboxedStructLayout } from "../grouparray.js";
import { forceBoxedIfGuarded as forceBoxedIfGuardedName } from "../types.js";
import { boundaryAbiValue } from "../abi.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { deepCloneAst, typeExprMentionsParamDeep, walkBodyTypeExprs } from "./mono-helpers.js";
import { moduleSuggestionClause, notATypeName } from "./names.js";
import { inlineGroupNoun } from "./overload-types.js";
import { SliceCarrier, ValueStructCarrier, moduleOfName, tailNameIs } from "./records.js";
import { registerExternTypeDecl } from "./extern-class.js";
import { exportClosureWalk, exportedTypeClosureVoice, markBoundaryEnums } from "./signatures.js";
import { boundaryBoxedName, collectBoundaryEnumsFromAst } from "./exportlaw.js";
import {
  OPERATOR_TRAIT_NAMES,
  OPERATOR_TRAIT_SPECS,
  canBeTraitObject,
  makeCloneTraitDecl,
  makeDropTraitDecl,
  makeIndexTraitDecl,
  makeOperatorTraitDecl,
  makeShowTraitDecl,
  primOperatorTraitSupport,
} from "./trait-decls.js";

export function WithItems<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Item collection
  // ------------------------------------------------------------------

  /**
   * The stated `#[requires(...)]` contracts on the type-carrying items — a
   * struct, an enum, a trait, an impl block — evaluated at the declaration
   * against the build's features (E0318, one report per item). A function's
   * contract has the use-site voice (`requireCapabilities`); a type's every
   * use is a use of the capability, so the declaration is the one pointed
   * place.
   */
  checkTypeItemContracts(module: Module): void {
    for (const item of module.items) {
      let attrs: Attribute[] | undefined;
      let span: Span;
      let what: string;
      if (item.kind === "StructDecl" || item.kind === "EnumDecl" || item.kind === "TraitDecl") {
        attrs = item.attributes;
        span = item.nameSpan;
        what = `${item.kind === "StructDecl" ? "struct" : item.kind === "EnumDecl" ? "enum" : "trait"} '${item.name}'`;
      } else if (item.kind === "ImplDecl") {
        attrs = item.attributes;
        span = item.targetType.span;
        what = `impl block for '${item.targetType.kind === "NamedType" ? item.targetType.name : "<type>"}'`;
      } else if (item.kind === "ExtDecl") {
        attrs = item.attributes;
        span = item.targetType.span;
        what = `ext block for '${item.targetType.kind === "NamedType" ? item.targetType.name : "<type>"}'`;
      } else {
        continue;
      }
      const required = statedRequires(attrs);
      if (required.length === 0) continue;
      const unmet = required.filter((tier) => !this.enabledFeatureSet().includes(tier));
      if (unmet.length === 0) continue;
      const list = unmet.map((tier) => `'${tier}'`).join(", ");
      const attr = unmet.length === 1 ? `#[requires(${unmet[0]})]` : `#[requires(${unmet.join(" ")})]`;
      const flags = unmet.map((tier) => `"${tier}"`).join(", ");
      this.error(
        `${what} states ${attr} and this build does not provide ${list} — add ${flags} to the build's [build].features list, or drop the contract`,
        span,
        "E0318",
      );
    }
  }

  collectTypeNames(module: Module): void {
    // Pass 0a: the predefined operator traits come first, so a user trait of
    // the same name is rejected as a duplicate and `impl Add for X` resolves
    // without any user declaration. Show joins them: the one printing
    // contract `println` and `${...}` dispatch through (see
    // makeShowTraitDecl for the one-trait law). Clone joins too: the one
    // deep-copy contract `x.clone()` dispatches through (see
    // makeCloneTraitDecl for the deep-copy law).
    for (const spec of OPERATOR_TRAIT_SPECS) {
      this.traits.set(spec.trait, makeOperatorTraitDecl(spec));
    }
    this.traits.set("Show", makeShowTraitDecl());
    this.traits.set("Drop", makeDropTraitDecl());
    this.traits.set("Clone", makeCloneTraitDecl());
    this.traits.set("Index", makeIndexTraitDecl());

    // Pass 0: register every trait name, so a type parameter bound may
    // reference a trait declared later in the file.
    for (const item of module.items) {
      if (item.kind !== "TraitDecl") continue;
      this.lintName(item.name, item.nameSpan, "type");
      // `From` is the compiler's conversion trait: `?` consults `impl
      // From[E] for F` headers, and the name must keep meaning exactly that.
      if (item.name === "From") {
        this.error(
          `trait 'From' is the compiler's conversion trait — the '?' operator consults 'impl From[E] for F' headers; it cannot be re-declared`,
          item.nameSpan,
          "E0231",
        );
        continue;
      }
      // `Drop` is the compiler's destructor trait: the disposal walk calls
      // `impl Drop for S` hooks when a value's strong count reaches zero,
      // and the name must keep meaning exactly that.
      if (item.name === "Drop") {
        this.error(
          `trait 'Drop' is the compiler's destructor trait — write 'impl Drop for S { fn drop(mut self) { ... } }' to hook a struct's release; the trait itself cannot be re-declared`,
          item.nameSpan,
          "E0231",
        );
        continue;
      }
      // `Index` is the compiler's indexing trait: `t[i]` and `t[i] = v`
      // consult `impl Index for T` headers, and the name must keep meaning
      // exactly that.
      if (item.name === "Index") {
        this.error(
          `trait 'Index' is the compiler's indexing trait — write 'impl Index for T { type Item = ...; fn get(self, i: i32) -> Item; fn set(mut self, i: i32, v: Item); }' to make 't[i]' and 't[i] = v' legal; the trait itself cannot be re-declared`,
          item.nameSpan,
          "E0231",
        );
        continue;
      }
      // `TryFrom` is the compiler's fallible conversion trait: `s as? T`
      // consults `impl TryFrom[S] for T` headers, and the name must keep
      // meaning exactly that.
      if (item.name === "TryFrom") {
        this.error(
          `trait 'TryFrom' is the compiler's fallible conversion trait — write 'impl TryFrom[S] for T { fn tryFrom(s: S) -> Result[T, E] }' to make 's as? T' legal; the trait itself cannot be re-declared`,
          item.nameSpan,
          "E0231",
        );
        continue;
      }
      if (this.traits.has(item.name)) {
        this.error(`trait '${item.name}' is already defined`, item.nameSpan, "E0231");
        continue;
      }
      for (const method of item.methods) {
        this.lintName(method.name, method.nameSpan, "function");
        // The FromJson conversion form is the json surface's associated
        // conversion: a FromJson-named trait whose single method is named
        // `fromJson` with a non-self first parameter is the conversion form
        // (the target type named by the impl header). It keeps its own
        // voices — the conversion takes no type parameters of its own, and
        // the impl registers through the json surface's registry.
        const isFromJsonConversion =
          tailNameIs(item.name, "FromJson") &&
          item.methods.length === 1 &&
          method.name === "fromJson" &&
          method.params[0]?.isSelf !== true;
        // A trait member spells one of two shapes: the receiver form
        // (`fn area(self, ...)`) every method has always taken, or — since
        // the receiverless members opened — the receiverless form, `self`
        // spelled nowhere (`fn zero()`, `fn widen(x: Self) -> Self.Acc`,
        // `fn load(buf: Array[Self.Store], i: i32) -> Self`). The
        // receiverless member is an identity or conversion of the
        // implementing type itself, called through the type parameter the
        // bound hangs on (`T.zero()`, `T.load(buffer, i)`); the impl spells
        // the member the same way, and a member that takes a receiver keeps
        // its law untouched. `Self` and the trait's associated members stay
        // legal in the receiverless signature — the requirement resolves
        // under the impl's context.
        // A requirement dispatches through one fixed signature (static and
        // dyn alike); the variadic parameter is the free function's trailing
        // shape only.
        this.refuseVariadicCarrier(method.params, "a trait requirement", method.nameSpan, "E0231");
        // The requirement's own type parameters validate at the declaration:
        // duplicates refuse, the conversion form takes none, bounds resolve,
        // and the signature (plus a default body's) type spellings resolve
        // against the method's own parameters — the same
        // declaration-validates-its-annotations law every generic
        // declaration lives by, so a never-impl'd trait still reports its
        // unknown type names.
        this.validateTraitMethodOwnParams(item, method, isFromJsonConversion);
        // A requirement may spell `mut self`: static dispatch passes the
        // bound receiver as the borrowed place, and the dyn path dispatches
        // through the box as a borrowed view (the thunk reads the payload
        // without consuming it, so the box keeps its value and the mutation
        // lands in the shared payload object). The impl half must spell the
        // same mutability — the agreement law sits where impls register
        // their methods.
      }
      // The associated members (`type Item;`, `const CAP: i32;`) validate
      // like the methods: names, uniqueness, the const's integer law.
      this.validateTraitAssocMembers(item);
      this.traits.set(item.name, item);
      // The orphan rule's registry: a user trait impl is written in the
      // trait's module or the implementing type's. The compiler-provided
      // traits above never enter this table, so their impls keep the
      // module-free law they have always had.
      this.userTraitModules.set(item.name, moduleOfName(item.name));
    }

    // Pass 0b: the supertrait lists resolve after every trait name registers,
    // so `trait A: B` may name a `B` declared later in the file (or in another
    // module of the merge).
    this.resolveSupertraits(module);

    // Pass 1: register every type name — concrete structs/enums in the
    // TypeContext, generic templates in the checker — so member validation and
    // instantiation work regardless of declaration order, and a self-
    // referential use (`struct Node[T] { next: Node[T] }`) finds its template.
    // Every declaration also lands in `typeDecls` (the export-closure walk's
    // privacy table), and a `#[export]`-annotated root `pub` concrete one is
    // marked on its def — the emitter's host-surface law reads the flag.
    for (const item of module.items) {
      if (item.kind === "StructDecl") {
        this.lintName(item.name, item.nameSpan, "type");
        this.typeDecls.set(item.name, { isPub: item.isPub, kind: "struct" });
        const exportFace = this.exportFaceOf(item, module, false);
        if (this.isGenericDecl(item.typeParams)) {
          if (!this.checkGenericDecl(item.name, item.nameSpan, item.typeParams!)) continue;
          this.genericStructs.set(item.name, item);
          continue;
        }
        if (this.typeNameTaken(item.name)) {
          this.error(`type '${item.name}' is already defined`, item.nameSpan);
          continue;
        }
        const registered = this.ctx.defineStruct(item.name, item.nameSpan, []);
        if (item.isValue === true) registered.def.value = true;
        // `#[repr(packed)]`: the packed layout implies the value law (the
        // value rides the same flat scalar locals; only the placement packs).
        if (item.isPacked === true) {
          registered.def.packed = true;
          registered.def.value = true;
        }
        if (exportFace !== undefined) {
          registered.def.exported = true;
          registered.def.exportHandle = exportFace === "handle";
        }
      } else if (item.kind === "EnumDecl") {
        this.lintName(item.name, item.nameSpan, "type");
        this.typeDecls.set(item.name, { isPub: item.isPub, kind: "enum" });
        const exportFace = this.exportFaceOf(item, module, false);
        if (this.isGenericDecl(item.typeParams)) {
          if (!this.checkGenericDecl(item.name, item.nameSpan, item.typeParams!)) continue;
          this.genericEnums.set(item.name, item);
          continue;
        }
        if (this.typeNameTaken(item.name)) {
          this.error(`type '${item.name}' is already defined`, item.nameSpan);
          continue;
        }
        const registered = this.ctx.defineEnum(item.name, item.nameSpan, []);
        if (exportFace !== undefined) registered.def.exported = true;
      } else if (item.kind === "ExternTypeDecl") {
        registerExternTypeDecl(this, item);
      }
    }

    // Pass 2: validate generic members now that every name is registered.
    for (const item of module.items) {
      if (item.kind === "StructDecl" && this.isGenericDecl(item.typeParams)) {
        this.validateTypeParamBounds(item.typeParamBounds, item.name, item.typeParams ?? []);
        this.validateConstParams(item);
        if (item.fields.length === 0) {
          this.warning(`struct '${item.name}' has no fields`, item.nameSpan);
        }
        const constList = (item.constParams ?? []).map((c) => c.name);
        for (const field of item.fields) {
          this.validateTypeExprInScope(field.type, item.typeParams!, `field '${field.name}' of struct '${item.name}'`, item.typeParamBounds, constList);
        }
        // A const parameter is exempt from the mention law: it is never
        // inferred, so nothing could determine it is not the valve the law
        // answers — every instantiation spells it explicitly. A `phantom`
        // parameter is exempt the same way: no field type names it by
        // declaration, and every construction spells its argument through
        // the explicit list or the annotation.
        const phantomNames = new Set(item.phantomParams ?? []);
        const inferable = item.typeParams!.filter((p) => !constList.includes(p) && !phantomNames.has(p));
        this.requireParamsUsed(item.name, item.nameSpan, inferable, item.fields.map((f) => f.type), "field");
      } else if (item.kind === "EnumDecl" && this.isGenericDecl(item.typeParams)) {
        this.validateTypeParamBounds(item.typeParamBounds, item.name, item.typeParams ?? []);
        this.validateConstParams(item);
        if (item.variants.length === 0) {
          this.error(`enum '${item.name}' has no variants`, item.nameSpan);
        }
        const constList = (item.constParams ?? []).map((c) => c.name);
        const payloadTypes: TypeExpr[] = [];
        for (const variant of item.variants) {
          this.lintName(variant.name, variant.nameSpan, "member");
          for (const payload of variant.payload ?? []) {
            payloadTypes.push(payload);
            this.validateTypeExprInScope(payload, item.typeParams!, `payload of variant '${variant.name}' of enum '${item.name}'`, item.typeParamBounds, constList);
          }
        }
        const phantomNames = new Set(item.phantomParams ?? []);
        const inferable = item.typeParams!.filter((p) => !constList.includes(p) && !phantomNames.has(p));
        this.requireParamsUsed(item.name, item.nameSpan, inferable, payloadTypes, "variant payload");
      }
    }

    // Single-file mode (`compile(source)` without a resolver). An import is
    // parsed, but accepting it silently would let a program depend on a
    // module that does not exist. Multi-file programs never reach this: the
    // project driver consumes the imports before checking. The message names
    // the project path because imports ARE supported — by the project
    // driver, which this entry point does not run.
    for (const item of module.items) {
      if (item.kind === "ImportDecl") {
        this.error(
          "imports resolve in a multi-file project (a rho.toml naming the files) — a single-file program cannot resolve them; move the sources into a project or drop the import",
          item.span,
          "E0207",
        );
      }
    }
  }

  /** Whether a declaration carries type parameters (`[T, U]` after the name). */
  isGenericDecl(typeParams?: string[]): boolean {
    return typeParams !== undefined && typeParams.length > 0;
  }

  /** Whether `name` is taken: a registered type, a generic template, or the compiler-provided surface (a user `struct Range` refuses as the duplicate it is). */
  typeNameTaken(name: string): boolean {
    return (
      this.ctx.lookup(name) !== undefined ||
      this.genericStructs.has(name) ||
      this.genericEnums.has(name) || this.ctx.builtinTypeNameTaken(name)
    );
  }

  /**
   * The diagnostic for `Name[...]` where `Name` takes no type arguments. A
   * known non-generic struct/enum keeps the expression-position wording
   * ("struct 'S' is not generic and takes no type arguments"); a trait routes
   * through `notATypeName` (its 'dyn' guidance is the fix); anything else is
   * the plain unknown-type message, so a typo is never blamed on generics.
   */
  notGenericOrUnknown(name: string, place: string): string {
    const known = this.ctx.lookup(name);
    if (known?.kind === "struct") {
      return `struct '${name}' is not generic and takes no type arguments`;
    }
    if (known?.kind === "enum") {
      return `enum '${name}' is not generic and takes no type arguments`;
    }
    return notATypeName(this.traits, name, place, this.typeNameCandidates());
  }

  /**
   * The declared type names a type-position did-you-mean may pick from:
   * every registered type plus the generic templates (a generic's bare name
   * is spelled exactly as it is declared). Error-path only.
   */
  typeNameCandidates(): string[] {
    return [...this.ctx.typeNames(), ...this.genericStructs.keys(), ...this.genericEnums.keys()];
  }

  /**
   * The diagnostic for `Name.Variant` where `Name` is no enum. When the name
   * IS something the user declared, say what it is: "unknown enum 'id'" on a
   * function reads like a resolver bug instead of a wrong `.` use — and the
   * same holds for a struct or a trait, which the plain wording would call an
   * unknown enum. When the name is a `.` path whose head is a module of the
   * build (`vec.Wrong`), the module exists and the missing thing is the
   * segment after it, so the diagnostic names the module and what it lacks.
   * When the name matches a unit the host enumerated (the toolchain's std, a
   * project dependency) the diagnostic BECOMES the fix: the import spelling
   * is the primary message, the forgotten-import shape being the commonest
   * cheap repair. An empty hint (two units answering
   * one name) is no hint; a name nothing offers keeps the plain unknown
   * wording, so a typo never gets a false suggestion.
   */
  notAnEnumName(name: string, variant?: string): string {
    // A cfg'd-out name names its variant first (the dropped-import case —
    // `simd.f32x4Splat` under a build whose features omit simd — lands here
    // through the 2-segment path's failed enum resolution).
    const dropped = this.cfgClause(name);
    if (dropped !== "") return `unknown name '${name}'${dropped}`;
    if (this.lookupLocal(name) !== undefined) {
      return `'${name}' is a variable, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    if (this.functions.has(name)) {
      return `'${name}' is a function, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    if (this.traits.has(name)) {
      return `'${name}' is a trait, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    if (this.ctx.lookup(name)?.kind === "struct") {
      return `'${name}' is a struct, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    const moduleRow = this.moduleNotAnEnumRow(name, variant);
    if (moduleRow !== undefined) return moduleRow;
    const hint = this.moduleHints?.get(name);
    if (hint !== undefined && hint !== "") {
      return `unknown name '${name}' — ${hint} exists but is not imported; add 'import "${hint}";'`;
    }
    // A typo one edit from a declared enum earns the did-you-mean clause over
    // the enum names (declared and generic); nothing else matches, so a name
    // of some other kind keeps the plain wording.
    return `unknown enum '${name}'${this.didYouMean(name, [...this.ctx.enumNames(), ...this.genericEnums.keys()])}`;
  }

  /**
   * Whether any registered name answers under `${head}.`: the merged table
   * holds a module's items only when some file imported it, so a hit says the
   * head is a real module, not a typo. Error-path only — the scan walks the
   * name tables, nothing on the check's hot path consults it.
   */
  isModuleHead(head: string): boolean {
    const prefix = `${head}.`;
    for (const name of this.ctx.typeNames()) if (name.startsWith(prefix)) return true;
    for (const name of this.functions.keys()) if (name.startsWith(prefix)) return true;
    for (const name of this.consts.keys()) if (name.startsWith(prefix)) return true;
    for (const name of this.traits.keys()) if (name.startsWith(prefix)) return true;
    for (const name of this.genericFns.keys()) if (name.startsWith(prefix)) return true;
    return false;
  }

  /** The registered names of one pool that answer under `${head}.`. */
  namesUnder(head: string, pool: Iterable<string>): string[] {
    const prefix = `${head}.`;
    return [...pool].filter((name) => name.startsWith(prefix));
  }

  /**
   * The one enum under `${head}.` whose variants include `variant`, or
   * undefined when none (or more than one) does — the evidence must pick a
   * single carrier before the diagnostic names it.
   */
  enumUnderCarryingVariant(head: string, variant: string): string | undefined {
    let hit: string | undefined;
    for (const name of this.namesUnder(head, this.ctx.enumNames())) {
      const t = this.ctx.lookup(name);
      if (t?.kind === "enum" && t.def.variants.some((v) => v.name === variant)) {
        if (hit !== undefined) return undefined;
        hit = name;
      }
    }
    return hit;
  }

  /**
   * The row for a `.` path whose head is a module of the build — the case
   * where the module is real and the missing thing is elsewhere. A qualified
   * enum path (`vec.Wrong` from `vec.Wrong.Red`) lacks the enum after the
   * module; a bare module name in an enum position (the pattern `vec.Red`,
   * which skipped the type level) is a module used as an enum. Undefined when
   * the head names no module, so a plain typo keeps the plain wording and the
   * forgotten-import hint keeps its turn.
   */
  moduleNotAnEnumRow(name: string, variant?: string): string | undefined {
    const sep = name.indexOf(".");
    const head = sep === -1 ? name : name.slice(0, sep);
    if (!this.isModuleHead(head)) return undefined;
    if (sep !== -1) {
      const tail = name.slice(sep + 1);
      const enums = this.namesUnder(head, this.ctx.enumNames());
      return `module '${head}' has no enum '${tail}'${moduleSuggestionClause(head, tail, enums)}`;
    }
    // The path skipped the type level: name the enum that carries the
    // variant when exactly one does, else the shape to write.
    const carrier = variant !== undefined ? this.enumUnderCarryingVariant(head, variant) : undefined;
    if (carrier !== undefined) {
      return `'${head}' is a module, not an enum: the variant lives at '${carrier}.${variant}'`;
    }
    return `'${head}' is a module, not an enum: the path names the enum too — '${head}.Enum.Variant'`;
  }

  /**
   * Validate the name and type parameters of a generic declaration:
   * the name must not collide with another type (a generic whose name shadows
   * a built-in generic such as `Option` would hijack its syntax), and every
   * parameter must be a fresh name that is not itself a known type
   * (`struct P[i32]` is rejected).
   */
  checkGenericDecl(name: string, nameSpan: Span, typeParams: string[]): boolean {
    if (this.typeNameTaken(name) || Checker.RESERVED_TYPE_NAMES.has(name)) {
      this.error(`type '${name}' is already defined`, nameSpan);
      return false;
    }
    const seen = new Set<string>();
    for (const param of typeParams) {
      if (seen.has(param)) {
        this.error(`duplicate type parameter '${param}'`, nameSpan, "E0228");
        return false;
      }
      if (Checker.RESERVED_TYPE_NAMES.has(param)) {
        this.error(
          `type parameter '${param}' shadows a known type name; choose another name`,
          nameSpan,
          "E0228",
        );
        return false;
      }
      seen.add(param);
    }
    return true;
  }

  /**
   * Declaration-time type check of a type expression inside a generic
   * declaration: every named type must be a known type, a built-in generic
   * with well-formed arguments, or one of the declaration's type parameters
   * (which never takes arguments of its own).
   */
  validateTypeExprInScope(
    te: TypeExpr,
    params: string[],
    where: string,
    bounds?: TypeParamBound[],
    constParams?: readonly string[],
  ): void {
    if (te.kind === "ConstArgTypeExpr") {
      this.validateConstArgExpr(te.expr, params, where);
      return;
    }
    if (te.kind === "ArrayTypeExpr") {
      // A constant-expression length validates the names it reads (const
      // items and const parameters in scope); the element keeps the
      // declaration-time law.
      if (te.lengthExpr !== undefined) {
        this.validateConstArgExpr(te.lengthExpr, params, where);
      }
      return;
    }
    if (te.kind === "DynTypeExpr") {
      if (!this.traits.has(te.name)) {
        this.error(`unknown trait '${te.name}' in 'dyn ${te.name}' in ${where}`, te.span, "E0231");
      }
      return;
    }
    if (te.kind === "TupleTypeExpr") {
      for (const elem of te.elems) this.validateTypeExprInScope(elem, params, where, bounds, constParams);
      return;
    }
    if (te.kind !== "NamedType") return;
    if (te.name === "Self" && this.currentSelfType !== undefined) return;
    if (params.includes(te.name)) {
      if (te.typeArgs.length > 0) {
        this.error(`type parameter '${te.name}' cannot take type arguments`, te.span, "E0227");
      }
      // A bare CONST parameter in a type slot: it names a value, not a type
      // — its slots are the const-argument positions.
      if (constParams?.includes(te.name) === true && te.typeArgs.length === 0) {
        this.error(
          `'${te.name}' is a const parameter — it names a value, not a type; its slots are the const-argument positions ('Mat[${te.name}]', '[f64; ${te.name}]') (E0213)`,
          te.span,
          "E0213",
        );
      }
      return;
    }
    // The associated-type projection (`T.Item`, `T.Compute.Vec`): the
    // declaration-time chain walk lives beside the resolution-time twin in
    // checker/assoc.ts, so both read the same bounds and supertrait closure.
    if (te.typeArgs.length === 0 && te.name.includes(".")) {
      const head = te.name.slice(0, te.name.indexOf("."));
      if (params.includes(head)) {
        this.validateProjectionInScope(te.name, head, bounds?.find((b) => b.param === head), te.span);
        return;
      }
    }
    const builtinArity: Record<string, number> = {
      Option: 1, Result: 2, Weak: 1, Array: 1, Slice: 1, Map: 2, Set: 1,
    };
    if (te.typeArgs.length > 0) {
      // hasOwn guard: `te.name` is user source text, and a bare member
      // lookup would answer an inherited Object.prototype function for
      // names like `toString`, turning the "unknown type" path below into
      // a garbled arity diagnostic.
      const arity = Object.hasOwn(builtinArity, te.name) ? builtinArity[te.name] : undefined;
      const generic = this.genericStructs.has(te.name) || this.genericEnums.has(te.name);
      if (generic) {
        const decl = this.genericStructs.get(te.name) ?? this.genericEnums.get(te.name)!;
        if (te.typeArgs.length !== decl.typeParams!.length) {
          this.error(
            `type '${te.name}' expects ${decl.typeParams!.length} type argument(s), found ${te.typeArgs.length}`,
            te.span,
            "E0227",
          );
        }
        // The argument list maps onto the parameters IN WRITTEN ORDER: a
        // type slot validates as a type, a `const` slot as a constant
        // expression (a bare name reading a const parameter of this
        // declaration or a registered const item).
        const declConstNames = this.constParamNameSet(decl);
        const declConstList = (decl.constParams ?? []).map((c) => c.name);
        for (let i = 0; i < te.typeArgs.length; i++) {
          const arg = te.typeArgs[i]!;
          if (declConstNames.has(decl.typeParams![i]!)) {
            if (arg.kind === "ConstArgTypeExpr") {
              this.validateConstArgExpr(arg.expr, params, where);
              continue;
            }
            if (arg.kind === "NamedType" && arg.typeArgs.length === 0) {
              if (this.consts.has(arg.name) || (constParams !== undefined && constParams.includes(arg.name))) {
                continue;
              }
              if (params.includes(arg.name)) {
                // The name IS a parameter of the enclosing declaration, but
                // a plain type parameter: a dimension is a value, not a
                // type — the declaration spells the const head.
                const owner = where.includes("of function") ? "the function" : "the declaration";
                this.error(
                  `'${arg.name}' fills a const slot of '${te.name}' but is an ordinary type parameter of ${owner} — a dimension is a value, not a type: declare it 'const ${arg.name}: i32' on ${owner} to take the constant (E0213)`,
                  arg.span,
                  "E0213",
                );
                continue;
              }
            }
            this.error(
              `the slot fills '${decl.typeParams![i]}', a const parameter of '${te.name}', and takes a constant expression — a literal, a const item, or arithmetic over those (E0213)`,
              arg.span,
              "E0213",
            );
            continue;
          }
          this.validateTypeExprInScope(arg, params, where, bounds, declConstList);
        }
        return;
      } else if (arity === undefined) {
        this.error(this.notGenericOrUnknown(te.name, ` in ${where}`), te.span);
      } else if (te.typeArgs.length !== arity) {
        this.error(
          `type '${te.name}' expects ${arity} type argument(s), found ${te.typeArgs.length}`,
          te.span,
          "E0227",
        );
      }
      for (const arg of te.typeArgs) {
        this.validateTypeExprInScope(arg, params, where, bounds);
      }
      return;
    }
    if (this.typeNameTaken(te.name) || this.ctx.primNames().has(te.name)) return;
    this.error(
      notATypeName(this.traits, te.name, ` in ${where}`, this.typeNameCandidates()),
      te.span,
      "E0208",
      { data: { fix: "rename", name: te.name } },
    );
  }

  /**
   * The declaration-time scalar law of a generic struct/enum's `const`
   * parameters: each declares one of the const-scalar families (the integer
   * widths, `bool`, `char`), the same law a `const` fn parameter runs at
   * its registration.
   */
  validateConstParams(decl: StructDecl | EnumDecl): void {
    for (const c of decl.constParams ?? []) {
      this.constParamScalarType(c.type, c.type.span, decl.name);
    }
  }

  /**
   * Declaration-time validation of a constant expression written in a type
   * position (`[f64; SIZE * 2]`'s length, a const slot's argument): every
   * name it reads must be a const parameter of the declaration or a
   * registered constant, and every form must be one the const-argument law
   * folds (the literals, the negation, the arithmetic/bitwise operators).
   * The resolution-time fold carries the value law; this pass is what a
   * dead declaration reports.
   */
  validateConstArgExpr(expr: Expr, params: string[], where: string): void {
    switch (expr.kind) {
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
        return;
      case "UnaryExpr":
        this.validateConstArgExpr(expr.operand, params, where);
        return;
      case "BinaryExpr":
        this.validateConstArgExpr(expr.left, params, where);
        this.validateConstArgExpr(expr.right, params, where);
        return;
      case "IdentExpr":
        if (params.includes(expr.name) || this.consts.has(expr.name)) return;
        this.error(
          `'${expr.name}' names no constant in ${where} — a constant expression in a type position reads a const parameter of the declaration or a registered const item (E0213)`,
          expr.span,
          "E0213",
        );
        return;
      case "PathExpr": {
        const name = expr.segments.join(".");
        if (this.consts.has(name)) return;
        this.error(
          `'${name}' names no constant in ${where} — a constant expression in a type position reads a const parameter of the declaration or a registered const item (E0213)`,
          expr.span,
          "E0213",
        );
        return;
      }
      default:
        this.error(
          `this is not a constant form — a constant expression in a type position takes the literals, a const item, a const parameter, or arithmetic over those (E0213)`,
          expr.span,
          "E0213",
        );
    }
  }

  /**
   * Every type parameter of a generic struct/enum must be determinable at
   * each construction: either it appears in at least one field or variant
   * payload type — named directly or through an associated-type projection
   * (`data: Array[T.Store]` names `T`, the head of the dotted spelling) — or
   * the declaration marks it `phantom` and every construction spells its
   * type argument explicitly (the annotation list or the literal's argument
   * list). The deep walker counts the projection; the phantom marker
   * subtracts the parameter from this check at the call sites, and a value
   * never infers a phantom (no field type names it, so no sample exists).
   */
  requireParamsUsed(
    name: string,
    nameSpan: Span,
    params: string[],
    memberTypes: TypeExpr[],
    what: string,
  ): void {
    for (const param of params) {
      if (!memberTypes.some((te) => typeExprMentionsParamDeep(te, [param]))) {
        this.error(
          `type parameter '${param}' does not appear in any ${what} type of '${name}', so it cannot be inferred; name it in at least one ${what} type — a projection counts ('data: Array[${param}.Store]' names '${param}') — or declare it 'phantom ${param}' and spell its type argument at every construction`,
          nameSpan,
          "E0226",
        );
      }
    }
  }

  /**
   * Declaration-time check of a type parameter bound list: every named trait
   * must exist, and one parameter's list may not name the same trait twice.
   */
  validateTypeParamBounds(bounds: TypeParamBound[] | undefined, declName: string, params: string[] = []): void {
    if (bounds === undefined) return;
    for (const bound of bounds) {
      const seen = new Set<string>();
      for (const trait of bound.traits) {
        if (!this.traits.has(trait.name)) {
          this.error(`unknown trait '${trait.name}' in the bound of type parameter '${bound.param}' of '${declName}'`, trait.nameSpan, "E0231");
          continue;
        }
        if (seen.has(trait.name)) {
          this.error(
            `duplicate trait '${trait.name}' in the bound of type parameter '${bound.param}' of '${declName}'`,
            trait.nameSpan,
            "E0231",
          );
          continue;
        }
        seen.add(trait.name);
      }
    }
    // The bounds' associated-type constraints (`T: Iter[Item = i32]`):
    // every constrained name must be an associated type of its trait, and
    // the required binding resolves as a type of the declaring scope.
    this.validateAssocConstraints(bounds, params, declName);
  }

  /**
   * The declaration-time validation of a trait requirement method's own
   * type parameters. A trait method may declare its own parameters — the
   * requirement's signature variables, fresh per method: every impl serving
   * the requirement declares the same count of its own (the call infers
   * them from its arguments). The laws here mirror the generic fn's: a
   * duplicate parameter refuses (E0228), a `const` parameter refuses (the
   * method law — a method's own parameters infer from the call's arguments,
   * and a constant is a value no runtime argument carries, E0213), the
   * FromJson conversion form takes none (the decoded type is the impl
   * header's target, E0231), the bounds resolve like every bound's, and the
   * signature — plus a default body's — type spellings resolve against the
   * method's own parameters, so a never-impl'd trait still reports an
   * unknown type name.
   */
  validateTraitMethodOwnParams(trait: TraitDecl, method: TraitMethodSig, isFromJsonConversion: boolean): void {
    for (const c of method.constParams ?? []) {
      this.error(
        `trait method '${method.name}' cannot declare its own const parameter '${c.name}' — a method's own parameters infer from the call's arguments, and a constant is a value no runtime argument carries (E0213); spell the parameter as a type parameter`,
        c.nameSpan,
        "E0213",
      );
    }
    if (method.typeParams === undefined || method.typeParams.length === 0) return;
    if (isFromJsonConversion) {
      this.error(
        `the FromJson conversion method takes no type parameters — the decoded type is the impl header's target, not a method parameter: write 'fn fromJson(v: <the Json shape>) -> Result[<the target>, <the error>]'`,
        method.nameSpan,
        "E0231",
      );
    }
    const seen = new Set<string>();
    for (const tp of method.typeParams) {
      if (seen.has(tp)) {
        this.error(
          `duplicate type parameter '${tp}' on trait method '${trait.name}.${method.name}'`,
          method.nameSpan,
          "E0228",
        );
      }
      seen.add(tp);
    }
    this.validateTypeParamBounds(method.typeParamBounds, `trait '${trait.name}' method '${method.name}'`, method.typeParams);
    // The trait's own abstract names stay out of the scope walk: `Self` (the
    // receiver's placeholder, resolving at the impl) and the trait's
    // associated members (`Item`, `Self.Item` — resolving under the impl's
    // bindings) are legal in the trait's own signatures the same way they
    // are in the non-generic requirements' spellings, which resolve lazily.
    const abstractNames = new Set<string>([
      "Self",
      ...(trait.assocTypes ?? []).map((a) => a.name),
    ]);
    const inScope = (te: TypeExpr): boolean =>
      te.kind === "NamedType" &&
      (abstractNames.has(te.name) || te.name.startsWith("Self."));
    const check = (te: TypeExpr, where: string): void => {
      if (inScope(te)) return;
      this.validateTypeExprInScope(te, method.typeParams!, where, method.typeParamBounds);
    };
    for (const param of method.params) {
      // The receiver's parsed type is the `Self` placeholder; its type
      // expression carries no user-written name to validate.
      if (param.isSelf) continue;
      check(param.type, `parameter '${param.name}' of trait method '${trait.name}.${method.name}'`);
    }
    if (method.returnType !== undefined) {
      check(method.returnType, `return type of trait method '${trait.name}.${method.name}'`);
    }
    if (method.body !== undefined) {
      walkBodyTypeExprs(method.body, (te) => {
        check(te, `default body of trait method '${trait.name}.${method.name}'`);
      });
    }
  }

  /**
   * Whether a `trait` impl exists for `type`: the registry of concrete trait
   * impls, or a generic trait impl template of the type's base (`impl Shape
   * for Box[T]` satisfies `Shape` for every `Box[X]`).
   */
  hasTraitImpl(trait: string, type: RhoType): boolean {
    // A trait object satisfies its own trait's bound: a `dyn Shape` value can
    // flow into any generic position bounded by `T: Shape` (dispatch stays
    // dynamic inside the instance body).
    if (type.kind === "dyn") return type.traitName === trait;
    // The operator traits' primitive half: the compiler itself is the impl,
    // wherever the trait's operator is defined by the builtin operand rules.
    // The answer is a table read, never a materialization — a bound emits no
    // code (the operator keeps its machine op; the method spelling
    // materializes `prim-traits.ts`'s impl on demand). An operator trait is
    // never a trait object (`other: Self` refuses the vtable), so no dyn
    // path can consult this branch.
    if (type.kind === "prim" && OPERATOR_TRAIT_NAMES.has(trait)) {
      return primOperatorTraitSupport(trait, type.name);
    }
    if (this.traitImpls.get(trait)?.has(typeName(type))) return true;
    if (type.kind === "struct" || type.kind === "enum") {
      const base = type.def.genericBase;
      if (base !== undefined) {
        const templates = this.genericTraitImpls.get(base)?.get(trait);
        if (templates === undefined || templates.length === 0) return false;
        // The candidate gate: a bounded template satisfies the trait only
        // where the instance's type argument carries the template's bounds —
        // bounds never specialize, and an impl block's members resolve only
        // where the bound holds (any one covering template makes the bound
        // hold; the binary operator traits' Rhs-keyed templates share the
        // gate).
        const params = this.genericStructs.get(base)?.typeParams ?? this.genericEnums.get(base)?.typeParams ?? [];
        return templates.some((template) => {
          if (template.typeParamBounds === undefined || template.typeParamBounds.length === 0) return true;
          return this.boundsCarriedByArgs(template.typeParamBounds, type.def.typeArgs ?? [], params);
        });
      }
    }
    return false;
  }

  /**
   * Resolve every trait's written supertrait list (`trait Shape: Show`,
   * several names comma-separated): each entry is a trait name in type
   * position — the project merge already rewrote the module-qualified
   * spellings — that must name a registered trait, never the trait itself,
   * and never a cycle. The resolved list rides `traitSupertraits` beside the
   * written span, so a violation points at the name that caused it.
   */
  resolveSupertraits(module: Module): void {
    for (const item of module.items) {
      if (item.kind !== "TraitDecl") continue;
      const written = item.supertraits;
      if (written === undefined || written.length === 0) continue;
      const resolved: { name: string; span: Span }[] = [];
      const seen = new Set<string>();
      for (const te of written) {
        const span = te.span;
        if (te.kind !== "NamedType") {
          this.error(
            `a supertrait names a trait — this position reads a trait's name, so write it plainly ('trait ${item.name}: Show')`,
            span,
            "E0231",
          );
          continue;
        }
        const target = this.traits.get(te.name);
        if (target === undefined) {
          this.error(
            `unknown trait '${te.name}' in the supertrait list of '${item.name}' — a supertrait must name a declared trait`,
            span,
            "E0231",
          );
          continue;
        }
        if (te.name === item.name) {
          this.error(
            `trait '${item.name}' cannot require itself as a supertrait`,
            span,
            "E0231",
          );
          continue;
        }
        if (seen.has(te.name)) {
          this.error(
            `trait '${item.name}' names supertrait '${te.name}' twice — one requirement per name`,
            span,
            "E0231",
          );
          continue;
        }
        seen.add(te.name);
        resolved.push({ name: te.name, span });
      }
      this.traitSupertraits.set(item.name, resolved);
      // The transitive cycle: A requires B and B requires A makes every impl
      // of either impossible — the impl law would demand an impl of A for a
      // type impl-ing B which demands A again. Refused at the declaration
      // whose supertrait closes the loop.
      const visiting = new Set<string>([item.name]);
      const walk = (traitName: string): { name: string; span: Span } | undefined => {
        for (const sup of this.traitSupertraits.get(traitName) ?? []) {
          if (visiting.has(sup.name)) return sup;
          visiting.add(sup.name);
          const deeper = walk(sup.name);
          if (deeper !== undefined) return deeper;
        }
        return undefined;
      };
      const cycle = walk(item.name);
      if (cycle !== undefined) {
        this.error(
          `the supertrait requirement of '${item.name}' closes a cycle through '${cycle.name}' — no type could implement either trait; break the chain by dropping one of the requirements`,
          cycle.span,
          "E0231",
        );
      }
    }
  }

  /**
   * The transitive supertrait names of `traitName`, nearest first (an empty
   * list when the trait declares none). Cycle-safe: the walk remembers every
   * name it entered, so a (refused-at-declaration) cycle cannot hang it.
   */
  supertraitClosure(traitName: string): string[] {
    const out: string[] = [];
    const entered = new Set<string>([traitName]);
    const stack = [...(this.traitSupertraits.get(traitName)?.map((s) => s.name) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (entered.has(cur)) continue;
      entered.add(cur);
      out.push(cur);
      for (const sup of this.traitSupertraits.get(cur)?.map((s) => s.name) ?? []) stack.push(sup);
    }
    return out;
  }

  /** Whether `superName` is a transitive supertrait of `traitName`. */
  isSupertraitOf(superName: string, traitName: string): boolean {
    if (superName === traitName) return true;
    return this.supertraitClosure(traitName).includes(superName);
  }

  /**
   * Drain the queued supertrait laws: every concrete impl's transitive
   * supertraits must have an impl for the same target, and every generic
   * template's must have the matching template for the same base. Runs after
   * all impls register, so the file's impl order never turns a later impl
   * into a false refusal.
   */
  checkPendingSupertraitImpls(): void {
    for (const pending of this.pendingSupertraitChecks) {
      for (const superName of this.supertraitClosure(pending.traitName)) {
        if (pending.target !== undefined) {
          if (this.hasTraitImpl(superName, pending.target)) continue;
          const tName = typeName(pending.target);
          this.error(
            `the impl of '${pending.traitName}' for '${tName}' requires an impl of '${superName}' for the same type — the trait declares '${superName}' as a supertrait, so the impl comes with it; write 'impl ${superName} for ${tName}'`,
            pending.span,
            "E0231",
          );
        } else if (pending.base !== undefined) {
          if (this.genericTraitImpls.get(pending.base)?.has(superName)) continue;
          const params =
            this.genericStructs.get(pending.base)?.typeParams ??
            this.genericEnums.get(pending.base)?.typeParams ?? [];
          const paramList = params.join(", ");
          this.error(
            `the impl of '${pending.traitName}' for '${pending.base}[${paramList}]' requires an impl of '${superName}' for the same parameterized form — the trait declares '${superName}' as a supertrait; write 'impl ${superName} for ${pending.base}[${paramList}]'`,
            pending.span,
            "E0231",
          );
        }
      }
    }
    this.pendingSupertraitChecks.length = 0;
  }

  /**
   * A trait impl that omits a method whose trait declaration carries a
   * default body inherits it: the trait's own signature and body become an
   * impl-side method, appended to the impl's written methods so every later
   * law (registration, the agreement checks, the dyn vtable, the ext
   * uniqueness) reads the inherited method exactly like a written one. The
   * body checks in the impl's context — `Self` is this impl's target type,
   * and `self.other()` resolves through the impl's own method set, the other
   * defaults included. The mangle callback names the concrete impl's
   * registration key (a template passes the bare name — templates register
   * per instantiation).
   */
  synthesizeInheritedDefaults(decl: ImplDecl, traitDecl: TraitDecl, mangle: (name: string) => string): void {
    for (const req of traitDecl.methods) {
      if (req.body === undefined) continue;
      if (decl.methods.some((m) => m.name === req.name)) continue;
      if (this.functions.has(mangle(req.name))) continue;
      // The synthesized method owns a DEEP CLONE of the trait's signature
      // and body: the checker and the lowerer key their answers by AST node
      // identity, and two impls inheriting the same default must not share
      // the nodes — the second body's check would overwrite the first's
      // resolutions (a `self` in Plot's bundle resolving to Row's methods).
      // A generic requirement's own parameters ride the clone (the trait's
      // written names become the inherited method's own — the conformance
      // checks read the identity renaming), so an impl inheriting a generic
      // default serves it exactly like a written one.
      const fnDecl: FnDecl = {
        kind: "FnDecl",
        isPub: false,
        name: req.name,
        nameSpan: req.nameSpan,
        params: req.params.map((p) => deepCloneAst(p)),
        ...(req.returnType !== undefined ? { returnType: deepCloneAst(req.returnType) } : {}),
        ...((req.typeParams?.length ?? 0) > 0
          ? {
              typeParams: [...(req.typeParams ?? [])],
              ...(req.typeParamBounds !== undefined ? { typeParamBounds: deepCloneAst(req.typeParamBounds) } : {}),
            }
          : {}),
        body: deepCloneAst(req.body),
        span: req.span,
      };
      decl.methods.push(fnDecl);
    }
  }

  /**
   * Per-instantiation bound check: every concrete type argument bound to a
   * bounded type parameter must have an impl of each bounding trait. Called
   * with the fully inferred bindings of a generic call site and with the
   * arguments of a generic struct/enum instantiation.
   */
  checkBoundsSatisfied(
    bounds: TypeParamBound[] | undefined,
    bindings: Map<string, RhoType>,
    span: Span,
    declName: string,
  ): void {
    if (bounds === undefined) return;
    for (const bound of bounds) {
      const concrete = bindings.get(bound.param);
      if (concrete === undefined || concrete.kind === "error") continue;
      for (const trait of bound.traits) {
        if (!this.traits.has(trait.name)) continue; // reported at declaration
        // A Show bound materializes the compiler-provided printer for a
        // printable concrete type on demand — the bound itself is a
        // reachability site (the same law a print site follows). The json
        // traits carry the same law: a `T: ToJson` / `T: FromJson` bound
        // materializes the compiler-provided impl for the concrete type,
        // after any user impl had its chance to register.
        if (trait.name === "Show") {
          this.ensureShowDefault(concrete, span);
        } else if (trait.name === "Eq" || trait.name === "Cmp") {
          // The structural walks materialize for their bounds exactly as a
          // printer does for `T: Show` — the bound is a reachability site.
          if (trait.name === "Eq") {
            this.ensureEqDefault(concrete, span);
          } else {
            this.ensureCmpDefault(concrete, span);
          }
        } else if (trait.name === "Clone") {
          // The deep copy materializes for its bound the same way: a
          // `T: Clone` bound on a copy-carrying concrete type is the site
          // the synthesized walk exists for.
          this.ensureCloneDefault(concrete, span);
        } else {
          const toJson = this.toJsonTraitInfo();
          if (toJson !== undefined && trait.name === toJson.name) {
            this.ensureToJsonDefault(concrete, span);
          } else {
            const fromJson = this.fromJsonTraitInfo();
            if (fromJson !== undefined && trait.name === fromJson.name) {
              this.ensureFromJsonDefault(concrete, span);
            }
          }
        }
        if (!this.hasTraitImpl(trait.name, concrete) && !this.builtinBoundHolds(trait.name, concrete)) {
          this.error(
            `'${typeName(concrete)}' does not implement '${trait.name}' (bound of parameter '${bound.param}' in '${declName}')${this.primitiveBoundNote(trait.name, concrete)}`,
            span,
            "E0231",
          );
        }
      }
    }
    // The bound constraints' projection half: a `T: Iter[Item = i32]` bound
    // holds at this instantiation exactly when the concrete argument's impl
    // binds `Item` as `i32`.
    this.checkAssocConstraintsSatisfied(bounds, bindings, span, declName);
  }

  /**
   * The candidate gate's predicate: whether `args` (an instance's type
   * arguments, in the declaration's parameter order) carry `bounds` — every
   * bounding trait has an impl for the argument, and every bound's
   * associated-type constraint holds as written. A non-concrete argument
   * (an error, or a slot the enclosing declaration has not fixed) skips
   * like `checkBoundsSatisfied`'s own law: the enclosing check verifies at
   * the same site. This is the PURE half of `checkBoundsSatisfied` — no
   * diagnostics, no materialization — for the match gate and the
   * hasTraitImpl template branch, which must answer without reporting.
   */
  boundsCarriedByArgs(bounds: TypeParamBound[], args: RhoType[], params: readonly string[]): boolean {
    for (const bound of bounds) {
      const idx = params.indexOf(bound.param);
      const concrete = idx >= 0 ? args[idx] : undefined;
      if (concrete === undefined || concrete.kind === "error") continue;
      for (const trait of bound.traits) {
        if (!this.traits.has(trait.name)) continue; // reported at declaration
        if (!this.hasTraitImpl(trait.name, concrete) && !this.builtinBoundHolds(trait.name, concrete)) {
          return false;
        }
        // The bound's associated-type constraints (`T: Iter[Item = i32]`)
        // hold exactly when the concrete impl binds the member as written.
        const traitDecl = this.traits.get(trait.name)!;
        for (const constraint of trait.assoc ?? []) {
          if (this.assocMemberOf(traitDecl, constraint.name) !== "type") continue;
          const actual = this.materializeAssocType(trait.name, constraint.name, concrete, constraint.nameSpan);
          if (actual === undefined) continue; // reported at the projection
          const required = this.resolveTypeExpr(constraint.type);
          if (required.kind === "error") continue;
          if (!typesEqual(actual, required)) return false;
        }
      }
    }
    return true;
  }

  /**
   * The builtin machinery's own bound half, for the traits whose primitive
   * answer is not an impl function: `Show` on a primitive prints through the
   * scalar formatters (no printer exists to materialize — `canShow` is the
   * law), so the bound holds without registering anything. The operator
   * traits answer inside `hasTraitImpl` itself; everything else needs a
   * real impl and stays refused here.
   */
  builtinBoundHolds(trait: string, concrete: RhoType): boolean {
    if (trait === "Show" && concrete.kind === "prim") {
      return this.canShow(concrete, new Set());
    }
    return false;
  }

  /**
   * The primitive note on an unsatisfied bound: when the concrete argument
   * is a primitive and the bound names an operator trait, the refusal says
   * what the trait holds on here — the trait rides its operator, and the
   * operator is defined on a fixed set of widths (`Cmp` orders the numerics
   * and char, `Rem` and the bitwise/shift traits live on the integer
   * widths). Every other miss keeps the plain wording.
   */
  primitiveBoundNote(trait: string, concrete: RhoType): string {
    if (concrete.kind !== "prim" || !OPERATOR_TRAIT_NAMES.has(trait)) return "";
    return ` — the trait holds on a primitive only where its operator is defined: '${typeName(concrete)}' carries none of '${trait}'`;
  }

  /**
   * Which of a declaration's parameters are declared with a bare type
   * parameter (`s: T`): parameter name -> the type parameter and its traits
   * (empty when the parameter carries no bound). A method call on such a
   * parameter must be provided by one of the parameter's bounds, so unbounded
   * ones are tracked too — with no traits, nothing can satisfy a method call.
   * Parameters of composite types (`p: Pair[T]`) are resolved per
   * instantiation instead and are not listed.
   */
  bareParamBounds(
    params: { name: string; type: TypeExpr }[],
    typeParams: string[],
    bounds: TypeParamBound[] | undefined,
  ): Map<string, { typeParam: string; traits: string[] }> | undefined {
    const byParam = new Map<string, TypeParamBound>();
    for (const b of bounds ?? []) byParam.set(b.param, b);
    let out: Map<string, { typeParam: string; traits: string[] }> | undefined;
    for (const param of params) {
      if (param.type.kind !== "NamedType" || param.type.typeArgs.length > 0) continue;
      if (!typeParams.includes(param.type.name)) continue;
      out = out ?? new Map();
      const bound = byParam.get(param.type.name);
      if (bound === undefined) {
        out.set(param.name, { typeParam: param.type.name, traits: [] });
        continue;
      }
      out.set(param.name, {
        typeParam: bound.param,
        traits: bound.traits.filter((t) => this.traits.has(t.name)).map((t) => t.name),
      });
    }
    return out;
  }

  resolveTypeExpr(typeExpr: TypeExpr): RhoType {
    // The raw SIMD surface's type spelling rides the same off-build gate the
    // surface's calls do (E0318): on a build whose features omit simd the
    // name refuses in every type position, so no annotation can slip a v128
    // slot into the emitted module or record the tier the build omitted. The
    // compiler-synthesized call sites never name V128 (Array/Map/Set only),
    // so this fires for written spellings alone.
    if (typeExpr.kind === "NamedType" && typeExpr.name === "V128" && this.v128TypeGateFired(typeExpr.span)) {
      return { kind: "error" };
    }
    if (typeExpr.kind === "UnitType") {
      return this.ctx.unit;
    }
    if (typeExpr.kind === "TupleTypeExpr") {
      const elems = typeExpr.elems.map((e) => this.resolveTypeExpr(e));
      if (elems.some((e) => e.kind === "error")) {
        return { kind: "error" };
      }
      // A tuple is a heap struct in every pass that follows, so its element
      // law is the struct-field law: the field layout carries a SIMD vector
      // element (the 16-byte slot), and a slice view cannot ride a field
      // that outlives one scope (E0222).
      for (let i = 0; i < elems.length; i++) {
        if (!this.refuseSlicePlacement(elems[i]!, typeExpr.span, "struct field")) {
          return { kind: "error" };
        }
      }
      return this.ctx.tupleType(elems);
    }
    if (typeExpr.kind === "FnTypeExpr") {
      const params = typeExpr.params.map((p) => this.resolveTypeExpr(p));
      const ret = this.resolveTypeExpr(typeExpr.ret);
      if (params.some((p) => p.kind === "error") || ret.kind === "error") {
        return { kind: "error" };
      }
      // A fn value returning a slice would dangle (E0222): a returned view
      // outlives the owner the callee frame protected. A value struct (or a
      // fixed array) return is legal — the call_indirect ABI flattens the
      // group into one wasm result per member, like any rho function's.
      this.refuseSliceReturnType(ret, typeExpr.ret.span);
      return this.ctx.internFn(params, ret);
    }
    if (typeExpr.kind === "DynTypeExpr") {
      return this.resolveDynType(typeExpr);
    }
    if (typeExpr.kind === "ErrorType") {
      return { kind: "error" };
    }
    if (typeExpr.kind === "ArrayTypeExpr") {
      // The fixed-array type `[T; N]`: an inline, unboxed sequence of exactly
      // N elements. The length is a plain positive integer literal — or one
      // of the three constant spellings the length law carries: the
      // associated-const projection `T.CAP` (resolved per instantiation
      // through the head's bound traits), or a constant expression over a
      // `const` item or a `const` parameter of the enclosing declaration
      // (`[f64; SIZE * 2]`, `[f64; N]` — folded under the const-argument
      // law). Every spelling lands the value in `length` (the resolved
      // fields the downstream passes read), so the lowering sees the fixed
      // array. `[T; 0]` is refused here (an inline group of
      // zero elements has no layout to name). The element law is the
      // value-struct eligibility law extended: non-heap T only, checked at
      // EVERY resolution site — declarations, annotations, parameters, and
      // every generic instantiation re-resolves its field types through
      // here.
      if (typeExpr.lengthProj !== undefined) {
        const n = this.assocConstValue(
          typeExpr.lengthProj.head,
          typeExpr.lengthProj.member,
          typeExpr.lengthProj.memberSpan,
          true,
        );
        if (n === undefined) return { kind: "error" };
        typeExpr.length = n;
        typeExpr.lengthText = String(n);
      } else if (typeExpr.lengthExpr !== undefined) {
        const lengthI32 = this.ctx.i32;
        const folded = this.foldConstArgExpr(
          typeExpr.lengthExpr,
          lengthI32,
          typeExpr.lengthExpr.span,
          "the fixed-array length",
        );
        if (folded === undefined) return { kind: "error" };
        const n = Number(folded.value);
        if (!(n >= 1)) {
          this.error(
            `the fixed-array length folds to ${constArgText(folded)} — a fixed array holds at least one element (E0213)`,
            typeExpr.lengthExpr.span,
            "E0213",
          );
          return { kind: "error" };
        }
        typeExpr.length = n;
        typeExpr.lengthText = String(n);
      }
      if (typeExpr.length === 0) {
        this.error(
          `'[T; 0]' is refused: a fixed array holds at least one element — a zero-length inline group has no layout and no element to copy; use 'Array[T]' (which starts empty) or declare at least one element`,
          typeExpr.span,
          "E0220",
        );
        return { kind: "error" };
      }
      const elem = this.resolveTypeExpr(typeExpr.elem);
      if (elem.kind === "error") return { kind: "error" };
      if (isHeap(elem)) {
        this.error(
          `'[${typeName(elem)}; ${typeExpr.length}]' is refused: a fixed array's element type must be non-heap — i32, i64, f32, f64, bool, byte, char, a SIMD vector, a value struct, or another fixed array — because the whole array is stored inline without a heap object; use 'Array[${typeName(elem)}]' for heap-typed elements`,
          typeExpr.span,
          "E0220",
        );
        return { kind: "error" };
      }
      // A view never rides the fixed-array element position (E0222): the
      // array is an inline VALUE that copies by assignment, so the carriers
      // the view laws refuse one hop out would carry it past its owner's
      // scope. (The audit found the hole: `[Slice[i32]; 1]` compiled, and a
      // fn returning the array read freed memory after the owner died.)
      if (!this.refuseSlicePlacement(elem, typeExpr.span, "fixed array element")) return { kind: "error" };
      // A SIMD vector element rides the inline layout as a 16-byte member
      // (the field layout's slot); the rest of the group law answers below.
      if (!this.refuseGroupArrayElem(elem, typeExpr.span, `'[${typeName(elem)}; ${typeExpr.length}]' elements`)) return { kind: "error" };
      // A GUARDED inline enum element refuses the fixed array: the runtime
      // index families move member words raw (no guard dup on a read, no
      // guard release on an overwrite). The growable array carries the
      // whole lifecycle (the guarded g-family) — use 'Array[T]'.
      if (elem.kind === "enum" && elem.def.inline === true && inlineEnumGuardSlots(elem.def).length > 0) {
        this.error(
          `'[${typeName(elem)}; ${typeExpr.length}]' is refused: the element's heap-handle payload slots need the guarded growable array's tag-guarded lifecycle — use 'Array[${typeName(elem)}]'`,
          typeExpr.span,
          "E0219",
        );
        return { kind: "error" };
      }
      if (groupReachesGuardedEnum(elem, new Set())) {
        this.error(
          `'[${typeName(elem)}; ${typeExpr.length}]' is refused: the element embeds a heap-handle enum payload whose words would move without the tag-guarded lifecycle — embed it in a heap struct instead`,
          typeExpr.span,
          "E0219",
        );
        return { kind: "error" };
      }
      // The width law (`FIXED_ARRAY_MAX_ELEMENTS`, judged by the laid-out
      // total so a nested spelling cannot sneak a wide array through a
      // small outer count): past it the array's inline group crowds the
      // function frame the engines bound, and the refusal names the heap
      // cures instead of leaving the death to the engine's own validation.
      const totalMembers = fixArrayTotalMembers(elem, typeExpr.length);
      if (totalMembers > FIXED_ARRAY_MAX_ELEMENTS) {
        this.error(
          `'[${typeName(elem)}; ${typeExpr.length}]' is refused: a fixed array holds at most ${FIXED_ARRAY_MAX_ELEMENTS} laid-out elements — the array is an inline group of wasm locals (one slot per element per copy) and the engines cap a function at 50000 declared locals; build bulk data on the heap with 'Array[${typeName(elem)}]' ('Array.new(N, v)') or 'Bytes', or spell smaller fixed arrays`,
          typeExpr.span,
          "E0220",
        );
        return { kind: "error" };
      }
      return this.ctx.fixArrayType(elem, typeExpr.length);
    }
    if (typeExpr.kind === "ConstArgTypeExpr") {
      // A constant expression written where a TYPE was the slot's answer:
      // the const slots are the ones that take constants (`Mat[3, 4]`, the
      // fixed-array length), and this is not one.
      this.error(
        `a constant expression names a value, not a type — this slot takes a type; the constant belongs at a const-argument position ('Mat[3, 4]', '[f64; N]') (E0213)`,
        typeExpr.span,
        "E0213",
      );
      return { kind: "error" };
    }
    if (typeExpr.name === "Self" && this.currentSelfType !== undefined) {
      return this.currentSelfType;
    }
    // A bare type parameter of the generic body currently being instantiated.
    if (typeExpr.typeArgs.length === 0 && this.typeBindings !== undefined) {
      const bound = this.typeBindings.get(typeExpr.name);
      if (bound !== undefined) return bound;
      // A bare const parameter spelled where a TYPE was the slot's answer:
      // it names a value (`Mat[N]`, `[f64; N]` are its slots), so the
      // refusal says so instead of the plain unknown-type voice.
      if (this.constBindings?.has(typeExpr.name) === true) {
        this.error(
          `'${typeExpr.name}' is a const parameter — it names a value, not a type; its slots are the const-argument positions ('Mat[${typeExpr.name}]', '[f64; ${typeExpr.name}]') (E0213)`,
          typeExpr.span,
          "E0213",
        );
        return { kind: "error" };
      }
    }
    // A bare ASSOCIATED name (`Item` inside the trait's own requirement
    // signatures): the active trait context answers it through the impl
    // being checked. Everything else keeps the ordinary resolution.
    if (typeExpr.typeArgs.length === 0 && this.assocTraitContext !== undefined) {
      const traitDecl = this.traits.get(this.assocTraitContext);
      if (traitDecl !== undefined && this.assocMemberOf(traitDecl, typeExpr.name) === "type") {
        const answer = this.resolveSelfAssocProjection(typeExpr.name, typeExpr.span);
        if (answer !== undefined) return answer;
        return { kind: "error" };
      }
    }
    // A dotted name that spells an associated-type projection (`T.Item`,
    // `Self.Item`): the head is `Self` inside an impl or a bounded type
    // parameter of the generic declaration being resolved, and the tail
    // names an associated type one of those bounds' traits declares. Any
    // other dotted spelling keeps the module-qualified path below.
    if (typeExpr.name.includes(".") && typeExpr.typeArgs.length === 0) {
      const projected = this.tryResolveAssocProjection(typeExpr);
      if (projected !== undefined) return projected;
    }
    if (typeExpr.typeArgs.length > 0) {
      if (typeExpr.name === "Option") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Option' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        const inner = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (inner.kind === "error") return inner;
        // A non-heap group payload (a value struct, or an inline enum) is
        // welcome: an Option that qualifies for the inline layout carries it
        // as group words beside the tag, and a boxed one embeds the group's
        // members in the payload slot's span — the slot model is group-aware.
        // A SLICE still refuses (E0222): a view cannot ride a payload slot.
        if (!this.refuseSlicePlacement(inner, typeExpr.span, "enum payload")) {
          return { kind: "error" };
        }
        return this.ctx.getOrCreateOption(inner);
      }
      if (typeExpr.name === "Result") {
        if (typeExpr.typeArgs.length !== 2) {
          this.error(`type 'Result' expects 2 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        const okT = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        const errT = this.resolveTypeExpr(typeExpr.typeArgs[1]!);
        if (okT.kind === "error" || errT.kind === "error") return { kind: "error" };
        // The same group-aware slot law: a qualifying Result flattens its
        // non-heap payloads beside the tag; a boxed one embeds them in the
        // slots' spans. Slices refuse (E0222) as everywhere above.
        if (
          !this.refuseSlicePlacement(okT, typeExpr.typeArgs[0]!.span, "enum payload") ||
          !this.refuseSlicePlacement(errT, typeExpr.typeArgs[1]!.span, "enum payload")
        ) {
          return { kind: "error" };
        }
        return this.ctx.getOrCreateResult(okT, errT);
      }
      if (typeExpr.name === "Weak") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Weak' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        const inner = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (inner.kind === "error") return inner;
        // A value struct is refused with its own wording (E0220) — a weak
        // reference points at a heap object and an inline group is not one.
        if (!this.refuseValueStructPlacement(inner, typeExpr.span, "weak")) {
          return { kind: "error" };
        }
        if (!isHeap(inner)) {
          this.error(`Weak[T] requires a heap-allocated type, found '${typeName(inner)}'`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        return { kind: "weak", inner };
      }
      // The lowercase `weak[T]` spelling is retired: the weak-reference type
      // is the one builtin type that read lower-case, and the naming law
      // (spec/style.md) spells every type PascalCase. The error names the
      // one spelling that exists so a stale source fixes itself in one step.
      if (typeExpr.name === "weak") {
        const inner = typeExpr.typeArgs[0];
        const innerName = inner !== undefined && inner.kind === "NamedType" ? inner.name : "T";
        this.error(
          `unknown type 'weak' — the weak-reference type is spelled 'Weak[T]'; write 'Weak[${innerName}]'`,
          typeExpr.span,
          "E0227",
        );
        return { kind: "error" };
      }
      if (typeExpr.name === "Array") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Array' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        const elem = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (elem.kind === "error") return elem;
        // A value struct (or fixed array — the anonymous value struct) element
        // RIDES an Array slot since the arrays went group-aware: the elements
        // store inline in the array's own buffer, one packed group per
        // element, no heap object and no RC word per element. A SIMD vector
        // element rides the same family as a one-member group (the whole
        // element is one 16-byte slot at stride 16). The other
        // group kinds keep their refusals: a slice cannot ride a slot it
        // would outlive, an inline enum keeps its collection-element refusal.
        if (!this.refuseGroupArrayElem(elem, typeExpr.span, `Array[${typeName(elem)}] elements`)) return { kind: "error" };
        // A qualifying heap struct mints its unboxed-element tag here — the
        // one choke point every spelled `Array[S]` resolves through, so the
        // tag exists before any lowering site asks for it and the module's
        // shape rows collect every shape the program uses.
        if (unboxedStructLayout(elem) !== undefined) {
          this.ctx.unboxedArrayTagFor((elem as StructType).def);
        }
        // A GUARDED inline enum element mints its array tag here (the
        // disposal walk's per-shape branch releases each element's guarded
        // handle words under the element tag's guard).
        if (elem.kind === "enum" && elem.def.inline === true && inlineEnumGuardSlots(elem.def).length > 0) {
          this.ctx.guardedGroupArrayTagFor(elem.def);
        } else if (groupReachesGuardedEnum(elem, new Set())) {
          // A group element whose OWN members embed a guarded enum rides the
          // plain g-family only when its layout carries the guard flags — a
          // value struct or fixed array does not (the word-slot law spells
          // no O/Q letters), so its embedded handle words would move raw.
          // Embed the guarded enum in a HEAP struct instead (the unboxed
          // struct family carries the nested guard spans), or array the
          // guarded enum directly.
          this.error(
            `'Array[${typeName(elem)}]' is refused: the element embeds a heap-handle enum payload, and an inline group element's words move without the tag-guarded lifecycle — array '${typeName(elem)}' through a heap struct's field (the unboxed family) or array the guarded enum itself`,
            typeExpr.span,
            "E0219",
          );
          return { kind: "error" };
        }
        return { kind: "array", elem };
      }
      if (typeExpr.name === "Map") {
        if (typeExpr.typeArgs.length !== 2) {
          this.error(`type 'Map' expects 2 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        const key = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        const val = this.resolveTypeExpr(typeExpr.typeArgs[1]!);
        if (key.kind === "error" || val.kind === "error") return { kind: "error" };
        // The key side defers to the key-type law: a composite key boxes (a
        // value struct or an inline enum boxes into the equivalent tuple the
        // slot stores), so an accepted key skips the heap law — what the law
        // refuses (a float member, a user impl Eq) still refuses, at the
        // keyRefusal check below, with its own reason. The VALUE side keeps
        // the unconditional heap law.
        const keyTypeOk = this.keyRefusal(key, new Set<string>(), typeExpr.span) === undefined;
        if (!keyTypeOk && !this.refuseHeapValue(key, typeExpr.span, `Map[${typeName(key)}, ${typeName(val)}] keys`)) return { kind: "error" };
        if (!this.refuseHeapValue(val, typeExpr.span, `Map[${typeName(key)}, ${typeName(val)}] values`)) return { kind: "error" };
        // A value struct MAY key a table (every operation boxes the group into
        // the equivalent tuple the slot stores), but it still cannot ride an
        // Array slot — the law the VALUE side keeps here.
        if (!this.refuseValueStructPlacement(val, typeExpr.span, "collection element")) return { kind: "error" };
        if (!this.checkHashable(key, "Map keys", typeExpr.span)) return { kind: "error" };
        return { kind: "map", key, val };
      }
      if (typeExpr.name === "Set") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Set' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        const elem = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (elem.kind === "error") return elem;
        // The element IS the key: the same deferral — an accepted composite
        // element boxes, the heap law only answers what the key-type law
        // rejects.
        const elemKeyOk = this.keyRefusal(elem, new Set<string>(), typeExpr.span) === undefined;
        if (!elemKeyOk && !this.refuseHeapValue(elem, typeExpr.span, `Set[${typeName(elem)}] elements`)) return { kind: "error" };
        if (!this.checkHashable(elem, "Set elements", typeExpr.span)) return { kind: "error" };
        return { kind: "set", elem };
      }
      if (typeExpr.name === "TrapInfo") {
        this.error(`type 'TrapInfo' takes no type arguments`, typeExpr.span, "E0227");
        return { kind: "error" };
      }
      if (typeExpr.name === "Slice") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Slice' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0227");
          return { kind: "error" };
        }
        const elem = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (elem.kind === "error") return elem;
        // The view's element law mirrors Array[T]'s exactly — the slice
        // exists only over an `Array[elem]` (or `Bytes` at `Slice[byte]`), so
        // every element an Array[T] cannot hold is refused here too, with
        // the array's own wording. One extra row: a slice of slices has no
        // creator (an Array[Slice[T]] is refused above), so E0222 names it.
        // The slice-element row fires first: Slice[Slice[...]] names its own
        // law (no creator) before the shared collection-element dispatch.
        if (!this.refuseSlicePlacement(elem, typeExpr.span, "slice element")) return { kind: "error" };
        // The view's element law mirrors Array[T]'s: value structs ride the
        // view too (the reads copy member-wise out of the owner's buffer),
        // a SIMD vector element rides the one-member group slot, and slices
        // and inline enums keep their refusals.
        if (!this.refuseGroupArrayElem(elem, typeExpr.span, `Slice[${typeName(elem)}] elements`)) return { kind: "error" };
        return this.ctx.sliceType(elem);
      }
      // A use site of a user-generic type: instantiate it (cached). The
      // argument list maps onto the parameters IN WRITTEN ORDER — a type
      // slot takes a type, a `const` slot a constant expression (the
      // const-argument law) — and each distinct argument tuple, constants
      // included, is its own instance.
      const genericDecl = this.genericStructs.get(typeExpr.name) ?? this.genericEnums.get(typeExpr.name);
      if (genericDecl !== undefined) {
        if (typeExpr.typeArgs.length !== genericDecl.typeParams!.length) {
          this.error(
            `type '${genericDecl.name}' expects ${genericDecl.typeParams!.length} type argument(s), found ${typeExpr.typeArgs.length}`,
            typeExpr.span,
            "E0227",
          );
          return { kind: "error" };
        }
        const slots = this.resolveTypeArgSlots(
          genericDecl,
          typeExpr.typeArgs,
          typeExpr.span,
          `the type arguments of '${genericDecl.name}'`,
        );
        if (slots === undefined) return { kind: "error" };
        if (slots.args.some((a) => a.kind === "error")) return { kind: "error" };
        return this.instantiateUserType(genericDecl, slots.args, typeExpr.span, slots.constArgs);
      }
      this.error(this.notGenericOrUnknown(typeExpr.name, ""), typeExpr.span);
      return { kind: "error" };
    }
    // A bare use of a user-generic type: usable only with explicit arguments.
    // The fix's spelling names every parameter's kind: a type slot its
    // parameter, a const slot a placeholder constant.
    const genericDecl = this.genericStructs.get(typeExpr.name) ?? this.genericEnums.get(typeExpr.name);
    if (genericDecl !== undefined) {
      const constNames = this.constParamNameSet(genericDecl);
      const slots = genericDecl.typeParams!.map((p) => (constNames.has(p) ? "<const>" : p)).join(", ");
      this.error(
        `generic type '${genericDecl.name}' requires type arguments; write '${genericDecl.name}[${slots}]' with concrete types (and constants at its const positions)`,
        typeExpr.span,
        "E0227",
      );
      return { kind: "error" };
    }
    // The panic hook's `TrapInfo` (bare — the struct takes no type arguments;
    // a parameterized spelling falls through to the unknown-type voice): the
    // compiler-provided struct materializes on first naming, the Option/Result
    // law. A hook function's parameter is the spelling a program writes.
    if (typeExpr.name === "TrapInfo") {
      return this.ctx.getOrCreateTrapInfo();
    }
    // The builtin `dynamic`: a JavaScript value held opaque, no
    // declaration written — the bare name (type arguments refuse with the
    // ordinary arity law below) resolves to the context's interned handle,
    // and the FIRST mention marks the def used (the drop walk's release
    // branch, the `rho.js_release` import, the namespace table — the
    // machinery joins exactly when a program writes the type).
    if (typeExpr.name === "dynamic" && typeExpr.typeArgs.length === 0) {
      return this.ctx.markDynamicUsed();
    }
    const found = this.ctx.lookup(typeExpr.name);
    if (found !== undefined) return found;
    // The library trap entry's closed kind set (bare — the inline enum takes
    // no type arguments): the compiler-provided enum materializes on first
    // naming, the TrapInfo law — but only when no user declaration holds
    // the name (a program's own `enum TrapKind` shadows it as an ordinary
    // enum; the entry law reads the compiler's def by identity, so a
    // shadowed spelling never becomes a trap entry). A trap entry's kind
    // parameter is the spelling a program writes; the variants construct
    // where a `TrapKind` is expected, and a call to an entry-shaped
    // function lowers as the record fill itself (the std trap entry's law).
    if (typeExpr.name === "TrapKind") {
      return this.ctx.getOrCreateTrapKind();
    }
    // The compiler-provided `Range` (bare — the four-word value struct takes
    // no type arguments, so a parameterized spelling fell through to the
    // not-generic voice above): it materializes on first naming, the
    // TrapInfo law. No shadow law to keep straight — the name is taken
    // before any user declaration (a user `struct Range` refuses as the
    // duplicate it is), so reaching here is always the builtin's spelling.
    if (typeExpr.name === "Range") {
      return this.ctx.getOrCreateRange();
    }
    const message = this.notATypeNameRow(typeExpr.name);
    this.error(
      message,
      typeExpr.span,
      "E0208",
      message.startsWith("unknown type ")
        ? { data: { fix: "rename", name: typeExpr.name } }
        : undefined,
    );
    return { kind: "error" };
  }

  /**
   * The diagnostic for a written type that names no type. A `.` path whose
   * head is a module of the build (`vec.Point`) keeps the module out of the
   * blame — the module is real, and the missing thing is the segment after it
   * (`module 'vec' has no type 'Point'`, with the did-you-mean over that
   * module's own types) or the tail is a function or constant where a type
   * was written. A bare module name in a type position says what the name is.
   * A trait keeps its exact-name answer, and a head that names no module
   * keeps the plain wording — a typo earns no module story.
   */
  notATypeNameRow(name: string): string {
    // A cfg'd-out type names its variant before anything else: the
    // declaration exists in the source, this build does not select it.
    const dropped = this.cfgClause(name);
    if (dropped !== "") return `unknown type '${name}'${dropped}`;
    if (this.traits.has(name)) {
      return notATypeName(this.traits, name, "", this.typeNameCandidates());
    }
    const sep = name.indexOf(".");
    const head = sep === -1 ? name : name.slice(0, sep);
    if (this.isModuleHead(head)) {
      if (sep === -1) return `'${name}' is a module, not a type`;
      if (this.functions.has(name)) return `'${name}' is a function, not a type`;
      if (this.consts.has(name)) return `'${name}' is a constant, not a type`;
      const tail = name.slice(sep + 1);
      const types = this.namesUnder(head, this.ctx.typeNames());
      return `module '${head}' has no type '${tail}'${moduleSuggestionClause(head, tail, types)}`;
    }
    return notATypeName(this.traits, name, "", this.typeNameCandidates());
  }

  /**
   * The diagnostic for a struct literal or struct pattern that names no
   * struct. The same law the enum and type rows speak: a name that IS
   * something declared says what it is (an enum built like a struct, a module
   * used where a struct was written), and a `.` path through a module of the
   * build blames the segment after the module — `module 'vec' has no struct
   * 'Wrong'` — with the did-you-mean over that module's own structs. A name
   * nothing answers for keeps the plain unknown-struct wording.
   */
  notAStructNameRow(name: string): string {
    // A cfg'd-out struct names its variant before anything else.
    const droppedClause = this.cfgClause(name);
    if (droppedClause !== "") return `unknown struct '${name}'${droppedClause}`;
    if (this.ctx.lookup(name)?.kind === "enum") {
      return `'${name}' is an enum, not a struct`;
    }
    const sep = name.indexOf(".");
    const head = sep === -1 ? name : name.slice(0, sep);
    if (this.isModuleHead(head)) {
      if (sep === -1) return `'${name}' is a module, not a struct`;
      const tail = name.slice(sep + 1);
      const structs = this.namesUnder(head, this.ctx.structNames());
      return `module '${head}' has no struct '${tail}'${moduleSuggestionClause(head, tail, structs)}`;
    }
    return `unknown struct '${name}'${this.didYouMean(name, [...this.ctx.structNames(), ...this.genericStructs.keys()])}`;
  }

  /**
   * Resolve a written `dyn Trait` type. The name must be a declared trait
   * (module qualification was already rewritten into the registered name),
   * and the trait must have a trait-object form: signatures naming `Self`
   * (`canBeTraitObject`) cannot fill a flat vtable, and without this guard
   * the Self in such a signature later resolves outside any impl — the
   * misleading `unknown type 'Self'` at the declaration. Returns the
   * interned `DynType`.
   */
  resolveDynType(typeExpr: DynTypeExpr): RhoType {
    const traitDecl = this.traits.get(typeExpr.name);
    if (traitDecl === undefined) {
      this.error(`unknown trait '${typeExpr.name}' in 'dyn ${typeExpr.name}'`, typeExpr.span, "E0231");
      return { kind: "error" };
    }
    if (!canBeTraitObject(traitDecl)) {
      const assocNames = [
        ...(traitDecl.assocTypes ?? []).map((m) => `type ${m.name}`),
        ...(traitDecl.assocConsts ?? []).map((m) => `const ${m.name}`),
      ];
      const genericMethods = traitDecl.methods.filter((m) => (m.typeParams?.length ?? 0) > 0);
      const receiverlessMethods = traitDecl.methods.filter((m) => m.params[0]?.isSelf !== true);
      // The operator traits answer in their own voice first (the receiver
      // and the answer are `Self`, and the binary traits' `Rhs` binding is
      // per-impl besides): the static-only statement is the one the bounds
      // law points at.
      const why = OPERATOR_TRAIT_NAMES.has(typeExpr.name)
        ? `the operator traits declare their methods over 'Self', which only the implementing type resolves — they keep their static-only form; bound a type parameter with '[T: ${typeExpr.name}]' instead — 'dyn' is for traits whose signatures stay concrete`
        : genericMethods.length > 0
          ? `its method${genericMethods.length > 1 ? "s" : ""} ${genericMethods.map((m) => `'${m.name}'`).join(", ")} declare${genericMethods.length > 1 ? "" : "s"} type parameters of ${genericMethods.length > 1 ? "their" : "its"} own (${genericMethods.map((m) => `[${(m.typeParams ?? []).join(", ")}]`).join(", ")}), and a flat vtable cannot spell a generic signature — one slot would have to serve every call's binding, and dispatch pins nothing at run time`
          : receiverlessMethods.length > 0
            ? `its member${receiverlessMethods.length > 1 ? "s" : ""} ${receiverlessMethods.map((m) => `'${m.name}'`).join(", ")} take${receiverlessMethods.length > 1 ? "" : "s"} no receiver — the member is a conversion or identity of the implementing type itself, resolved through the type parameter at compile time ('T.${receiverlessMethods[0]!.name}(...)'), and a vtable entry is a call on the boxed value with no member resolution to hang it on`
            : assocNames.length > 0
              ? `its associated members (${assocNames.join(", ")}) are names only the implementing type's impl resolves, and a flat vtable needs every signature concrete`
            : `a method takes a 'Self' parameter (or returns a shape carrying it, like 'Array[Self]'), and a parameter's concrete type is only the implementing type's to give`;
      this.error(
        `'dyn ${typeExpr.name}' has no trait-object form: ${why}; bound a type parameter with '[T: ${typeExpr.name}]' instead — 'dyn' is for traits whose signatures stay concrete`,
        typeExpr.span,
        "E0231",
      );
      return { kind: "error" };
    }
    // A `mut self` requirement keeps its trait-object form: the mutating
    // dispatch is the BORROWED shape — the call reads the box (`borrowRecv`),
    // the vtable thunk reads the payload as a non-owning view and hands the
    // impl method the borrowed receiver it declares, so the box survives
    // with the mutated payload inside. (The drop hook is still never
    // dispatched: it runs when the payload's reference count reaches zero,
    // boxed or not.)
    return this.ctx.internDyn(typeExpr.name);
  }

  /**
   * Map keys and Set elements must be KEY types: the primitive leaves
   * (string, i32, i64, byte, char, bool), `Bytes` (content-hashed like
   * strings), or a composite — a tuple, a struct (`value struct` included) or
   * an enum whose every member is itself a key type (`Option` and `Result`
   * included). The table stores a deep copy of a composite key and the
   * compiler synthesizes the hash, the equality and the copy walks for it
   * (see `ensureKeyHelpers`), so anything without such a walk is refused up
   * front, each with its reason: a float member (a float's bit pattern is not
   * its value), a user `impl Eq` (the impl's equality and the field-walk hash
   * could disagree), a self-referential shape (no bounded walk), `dyn`,
   * closures, `Array`/`Map`/`Set`, `Weak`, `Slice`, `V128` and `unit`.
   */
  checkHashable(t: RhoType, what: "Map keys" | "Set elements", span: Span): boolean {
    const why = this.keyRefusal(t, new Set<string>(), span);
    if (why === undefined) {
      this.ensureKeyHelpers(t);
      return true;
    }
    this.error(`${what}: ${why}`, span, "E0219");
    return false;
  }

  /**
   * Why `t` cannot key a hash table, or undefined when it can. The `visiting`
   * set holds the composite names already being decided on this walk: a shape
   * that reaches one of them again has no bounded hash walk (a `struct Node {
   * next: Option<Node> }` key could cycle forever), so it is refused with its
   * own reason rather than left to hang at runtime.
   */
  keyRefusal(t: RhoType, visiting: Set<string>, span: Span): string | undefined {
    if (t.kind === "error") return undefined; // poison: suppress cascading diagnostics
    if (t.kind === "bytes") {
      // Bytes hash and compare by content, exactly like string keys.
      return undefined;
    }
    if (t.kind === "prim") {
      if (
        t.name === "string" ||
        t.name === "i32" ||
        t.name === "i64" ||
        t.name === "byte" ||
        t.name === "u32" ||
        t.name === "u64" ||
        t.name === "u16" ||
        t.name === "i8" ||
        t.name === "i16" ||
        t.name === "char" ||
        t.name === "bool"
      ) {
        return undefined;
      }
      if (t.name === "f32" || t.name === "f64") {
        return `'${t.name}' cannot be hashed — a float's bit pattern is not its value (0.0 and -0.0 compare equal, NaN is not even equal to itself)`;
      }
      return `'${typeName(t)}' cannot be hashed`;
    }
    if (t.kind === "array" || t.kind === "map" || t.kind === "set") {
      return `'${typeName(t)}' cannot be hashed — a collection is not a fixed-size key (its elements change under the table)`;
    }
    if (t.kind === "weak") {
      return `'${typeName(t)}' cannot be hashed — a weak reference can die while the entry lives`;
    }
    if (t.kind === "fn") {
      return `'${typeName(t)}' cannot be hashed — a closure has no value identity`;
    }
    if (t.kind === "dyn") {
      return `'${typeName(t)}' cannot be hashed — a trait object's equality lives behind its vtable, where the field walk cannot reach`;
    }
    if (t.kind === "struct" && isSlice(t)) {
      return `'${typeName(t)}' cannot be hashed — a slice borrows its owner instead of owning its bytes`;
    }
    if (t.kind === "struct" || t.kind === "enum") {
      const tName = typeName(t);
      // The user-Eq wall: a type with a USER `impl Eq` compares by the impl,
      // while the table would hash it by the field walk — the two could
      // disagree (hash-equal fields, impl-unequal values), so the type is
      // not a key. A compiler-synthesized structural `Eq` (see
      // `ensureEqDefault`) is the same member walk the table spells, so it
      // is no wall: the type compares and keys by the same law, and the
      // synthesized walk's set (`eqDefaults`) is how the two synthesis
      // machines tell each other's impls from a user's.
      const eqImpl = this.resolveOperatorImpl(t, "==", span);
      if (eqImpl !== undefined && !this.eqDefaults.has(tName)) {
        return `'${tName}' cannot be hashed — it carries a user 'impl Eq', so the table's field-walk hash and the impl's equality could disagree`;
      }
      if (visiting.has(tName)) {
        return `'${tName}' cannot be hashed — the type reaches itself through its members, so the hash walk has no bound`;
      }
      visiting.add(tName);
      let ok = true;
      let reason: string | undefined;
      const walk = (member: RhoType): void => {
        if (!ok) return;
        const why = this.keyRefusal(member, visiting, span);
        if (why !== undefined) {
          ok = false;
          reason = why;
        }
      };
      if (t.kind === "struct") {
        for (const f of t.def.fields) walk(f.type);
      } else {
        for (const v of t.def.variants) for (const p of v.payloads) walk(p);
      }
      visiting.delete(tName);
      if (ok) return undefined;
      // The walk stops at the first offending member, so the message names
      // the exact spot the fix goes to.
      return `'${tName}' cannot be hashed — not every member is a key type${reason !== undefined ? ` (${reason})` : ""}`;
    }
    return `'${typeName(t)}' cannot be hashed`;
  }

  /**
   * The SIMD-vector placement refusal: the raw `V128` and the six lane-typed
   * family primitives (`F32x4`, `I32x4`, ...) are pure values (like f64)
   * that never live on the heap and never ride a pointer, so every construct
   * that would box, embed, or point at one is a loud type error rather than
   * a miscompile. `what` names the refused placement for the message; the
   * diagnostic names the type it refused (the family's own name on the typed
   * surface). Field layout admits the 16-byte slot, so the carried
   * placements are: locals, rho function parameters and returns (including
   * closure bodies' parameters), struct fields, tuples, fixed arrays,
   * `Array` elements at stride 16, enum payload slots, and closure captures;
   * the refusals that reach this walk are the reference-sized slots and the
   * packed spans — a `Map`/`Set` slot, a packed struct field — plus the
   * carriers with their own walks (the dyn box, `Weak`, the host boundary).
   */
  refuseHeapValue(t: RhoType, span: Span, what: string): boolean {
    if (isVecValue(t)) {
      this.error(
        `${what} cannot hold ${typeName(t)}: the SIMD vector is a pure value type that never lives on the heap or behind a pointer — keep it in a local, a parameter, a return, a struct field, or an Array element`,
        span,
        "E0220",
      );
      return false;
    }
    return true;
  }

  /**
   * The E0220 refusal set: the placements a `value struct` cannot travel to.
   * A value struct is an inline group of wasm locals — one per scalar member
   * — so every carrier that would box it or embed it in an RC-managed slot is
   * refused here, each diagnostic naming its carrier and the workaround.
   * Function returns are not carriers: the multi-value wasm ABI flattens a
   * group result into one wasm value per member (see `flattenWasmResults`),
   * so functions, methods and closures answer value structs at zero RC cost;
   * only the export/extern boundaries still refuse (a group cannot cross the
   * host ABI). The slice's allowed placements (locals, `let mut` field
   * writes, inline fields of containing objects, rho function parameters,
   * method receivers) never call this — and the slice's REFUSED placements
   * still include the function return (E0222, the slice-return lifetime law),
   * which routes through `refuseSliceReturnType` at the paired call sites.
   * Public because the export/extern boundary diagnostics are module-level
   * functions that receive the checker.
   */
  refuseValueStructPlacement(t: RhoType, span: Span, carrier: ValueStructCarrier): boolean {
    // A slice is a value struct only in REPRESENTATION (the anonymous
    // three-word group); in LAW it is the view family, so its refusal speaks
    // E0222's own wording through the same call sites — the carriers' laws
    // are the same (nothing that boxes or embeds a group can hold a view
    // either), only the code, the message and the allowed placements differ.
    if (isSlice(t)) return this.refuseSlicePlacement(t, span, carrier);
    // An inline enum is a group too; its refusal set is the same shape (the
    // carriers that would box it or embed it in an RC-managed slot), with its
    // own code and wording — checked here so both group kinds refuse through
    // every shared call site in one hop.
    if (isInlineEnum(t)) return this.refuseInlineEnumPlacement(t, span, carrier);
    if (!isValueStruct(t)) return true;
    // A value struct RIDES an enum payload slot since the slot model went
    // group-aware: a qualifying enum flattens the struct's members beside
    // the tag, a boxed one embeds them in the slot's span (the old
    // single-word-slot refusal is gone). The CLOSURE CAPTURE span packs the
    // group's member words the same way (the group-capture layout — the env
    // object's capture span, the body's reads copying back out member-wise),
    // so a value struct rides it too: the env's disposal releases every
    // embedded guarded handle word depth-first (the closure drop arm's
    // walk). The other carriers keep their refusals below.
    if (carrier === "enum payload") return true;
    if (carrier === "closure capture") return true;
    // The flat-boundary lift: under `[abi] canonical = "flat"` the inline
    // group crosses the export and extern boundaries on the flat wire — the
    // group's whole representation IS the flat expansion — when the
    // boundary record is spellable: every field a boundary scalar and the
    // flat expansion within the slot budget, exactly `boundaryAbiValue`'s
    // answer (the section writer reads the same table, so the two cannot
    // drift). An unspellable group falls to the refusal below, whose
    // wording names the member law.
    if (
      (carrier === "export boundary" || carrier === "extern boundary") &&
      this.canonicalFlat === true &&
      boundaryAbiValue(t) !== undefined
    ) {
      return true;
    }
    const name = typeName(t);
    const noun = inlineGroupNoun(t);
    const inline = `${noun} is an inline group of wasm locals`;
    const forArray = isFixArray(t);
    const flatCure =
      "or build with '[abi] canonical = \"flat\"' so the signature crosses as its flat member expansion (scalar members, sixteen words or fewer)";
    const messages: Record<Exclude<ValueStructCarrier, "enum payload" | "closure capture">, string> = {
      "dyn box":
        `cannot box '${name}' into a trait object: ${inline} and a dyn box stores one reference — box a plain struct instead`,
      "collection element": forArray
        ? `collections cannot hold '${name}': ${inline} and collection slots are reference-sized words — store the array's 'toArray()' copy instead, or a plain struct`
        : `collections cannot hold '${name}': ${inline} and collection slots are reference-sized words — use a plain struct, or store the fields separately`,
      weak: `Weak[${name}] is refused: a weak reference points at a heap object and ${inline} — there is nothing to point at; Weak[T] takes heap-typed T`,
      "export boundary":
        `exported functions cannot take or return '${name}': ${inline} and the host ABI carries single values and heap pointers — export a plain struct, ${flatCure}`,
      "extern boundary":
        `externs cannot take or return '${name}': ${inline} and an imported host function receives single values — flatten the ${forArray ? "elements" : "fields"} into scalar parameters instead, ${flatCure}`,
      "link door boundary":
        `link doors cannot take or return '${name}': ${inline} and a door's crossing carries single values and heap pointers — narrow the door to a plain struct's shape (the flat expansion serves the host boundary's own wire; a door between two modules spells no member list the caller's plain call could speak)`,
    };
    this.error(messages[carrier], span, "E0220");
    return false;
  }

  /**
   * The collection element law for the GROUP-AWARE arrays: an inline group
   * element — a value struct, a fixed array, an inline enum, or a SIMD
   * vector value (the one-member group whose whole element is one 16-byte
   * slot) — rides an
   * `Array[T]` (and the `Slice[T]` view over it) INLINE — one packed group
   * per element in the array's own buffer, no heap object and no RC word
   * per element; the enum's tag word is member 0 of the same flat list the
   * value structs' members speak. The group kinds that cannot ride a slot
   * keep the collection-element refusal: a slice's owner word names an
   * array that may die before the slot. Map and Set slots keep their own
   * refusals (they reach this through the `collection element` carrier,
   * never this law — their slots are reference-sized words, not packed
   * groups). Heap-typed elements and tuples take the pointer families as
   * before. Returns true when the element may ride the slot.
   */
  refuseGroupArrayElem(t: RhoType, span: Span, what: string): boolean {
    if (isSlice(t)) return this.refuseSlicePlacement(t, span, "collection element");
    // A SIMD vector element rides the inline layout (a one-member group,
    // the whole element one 16-byte slot at stride 16) — no refusal here
    // since the field layout admits the 16-byte slot.
    // A packed-struct view is a borrowed (region, offset) pair — an array
    // slot outlives one scope, so the copy would read and write a dropped
    // region once the Bytes binding dies (E0222, the capture law's voice).
    if (isPackedView(t)) {
      this.error(
        `arrays cannot hold '${typeName(t)}': the view's words are a borrowed address over the Bytes it was created from, and an array slot outlives one scope — copy the fields out ('let x = view.field;') and store those`,
        span,
        "E0222",
      );
      return false;
    }
    // A GUARDED inline enum element rides the guarded g-family (the Array
    // site mints its tag); every OTHER group element whose members embed a
    // guarded enum refuses here — the plain word-slot layout spells no
    // O/Q letters, so the embedded handle words would move raw.
    if (t.kind !== "enum" && !(t.kind === "struct" && t.def.unboxedArrayTag !== undefined) && groupReachesGuardedEnum(t, new Set())) {
      this.error(
        `arrays cannot hold '${typeName(t)}': the element embeds a heap-handle enum payload whose words move without the tag-guarded lifecycle — embed it in a heap struct (the unboxed family carries the nested guards) or array the guarded enum itself`,
        span,
        "E0219",
      );
      return false;
    }
    return true;
  }

  /**
   * The E0223 refusal set: the placements an INLINE enum cannot travel to.
   * An inline enum is a group of scalar wasm locals — a tag word plus payload
   * words — so every carrier that would box it into a reference-sized slot
   * or embed it in an RC-managed word is refused here, each diagnostic naming
   * the carrier and the boxing alternative. The allowed placements — locals,
   * parameters, returns (the multi-value ABI flattens the group), heap-struct
   * fields (embedded words), enum payloads (a boxed enum's slots embed the
   * group member-wise, the disposal walk releases an embedded GUARDED group's
   * words under the embedded enum's own tag), tuples, fixed arrays, value
   * structs, the closure environment (the capture span packs the member
   * words), and the `dyn` box (the box-at-the-cast lever spells the group
   * into the carrier's capture span — the closure env's own law; a mut
   * requirement refuses at the vtable's materialization, the borrowed
   * dispatch having no place to write a group's mutation back to) — never
   * refuse here. Function returns are not carriers, exactly like the
   * value-struct law above. The boundary checks reach this through
   * `refuseValueStructPlacement`'s shared dispatch.
   */
  refuseInlineEnumPlacement(t: RhoType, span: Span, carrier: ValueStructCarrier): boolean {
    if (!isInlineEnum(t)) return true;
    if (carrier === "enum payload") {
      // A boxed enum's payload slots embed a non-heap group member-wise, a
      // GUARDED group included: the disposal walk releases the embedded
      // handle words under the embedded enum's own tag (the enum drop arm's
      // per-variant guarded walk, the struct-field law's twin), the
      // pattern read dups the copied words, and the construction moves
      // them in. The carrier is lawful for the guarded shapes too.
      return true;
    }
    if (carrier === "dyn box") {
      // The box-at-the-cast lever: a trait-object box spells the inline
      // enum's group into the carrier's capture span member-wise (the method
      // value env's own closure-capture shape), the vtable thunk reads it
      // back member-wise, and the box's disposal releases a guarded handle
      // word under the captured group's own tag. Lawful on both layouts.
      return true;
    }
    if (carrier === "closure capture") {
      // The closure capture span: the env object packs the group's member
      // words (the group-capture layout), the body's reads copy back out
      // member-wise with the embedded copy bump, and the env's disposal
      // releases every guarded handle word under its own group tag,
      // depth-first (the closure drop arm's walk — the value-struct capture
      // span's own law). Lawful for plain and guarded inline enums alike;
      // the old reference-sized-slot refusal predates the group-capture
      // layout and never fired through any call site.
      return true;
    }
    // A GUARDED inline enum (a payload slot with heap-handle variants) rides
    // the guarded RC laws only where the tag guard exists: plain bindings,
    // `Array[E]` elements, heap-struct fields, enum payload slots, closure
    // capture spans and `dyn` boxes (the group's own tag gates the handle in
    // each). Every carrier the dispatch below names boxes the group into a
    // reference-sized slot whose disposal walks speak no tag guard (the
    // map/set tuple cell, the weak entry, the boundary wire) — refused
    // here, each message naming the boxing workaround.
    if (isGuardedInlineEnum(t)) {
      const name = typeName(t);
      const what: Record<Exclude<ValueStructCarrier, "enum payload" | "dyn box" | "closure capture">, string> = {
        "collection element": `collections cannot hold '${name}' here: the value slot stores a boxed tuple whose disposal speaks no tag guard — map the raw heap value and wrap at the read, or hold the payload in a plain struct`,
        weak: `Weak[${name}] is refused: a weak reference points at a heap object and '${name}' rides inline — Weak[T] takes heap-typed T`,
        "export boundary": `exported functions cannot take or return '${name}' yet: the boundary wire spells no tag guard for its handle words — wrap the payload in a plain (heap) struct`,
        "extern boundary": `externs cannot take or return '${name}' yet: the boundary wire spells no tag guard for its handle words — wrap the payload in a plain (heap) struct`,
        "link door boundary": `link doors cannot take or return '${name}' yet: the door's crossing carries single values and heap pointers — wrap the payload in a plain (heap) struct`,
      };
      this.error(what[carrier], span, "E0222");
      return false;
    }
    // The flat-boundary lift, the value-struct law's twin: under
    // `[abi] canonical = "flat"` the inline enum crosses the export and
    // extern boundaries on the flat wire (the tag word plus the payload
    // words — the group's own member list), when the boundary record is
    // spellable. An unspellable shape (a group payload — no embed spelling
    // on the wire yet) falls to the refusal.
    if (
      (carrier === "export boundary" || carrier === "extern boundary") &&
      this.canonicalFlat === true &&
      boundaryAbiValue(t) !== undefined
    ) {
      return true;
    }
    const name = typeName(t);
    const inline = `an inline enum is a group of scalar locals (a tag word plus payload words) that never lives on the heap`;
    const flatCure =
      "or build with '[abi] canonical = \"flat\"' so the signature crosses as its flat member expansion (the variant tag plus the payload words)";
    switch (carrier) {
      case "collection element":
        this.error(
          `collections cannot hold '${name}': ${inline} and collection slots are reference-sized words — store a plain struct that holds the value instead ('Map[i32, BoxedOpt]' over 'struct BoxedOpt { v: ${name} }'; an Array slot rides the inline element layout)`,
          span,
          "E0223",
        );
        return false;
      case "weak":
        // Reached only through the shared dispatch; the weak[T] type check's
        // own `isHeap` refusal (E0226) is the message that fits.
        return true;
      case "export boundary":
        this.error(
          `exported functions cannot take or return '${name}': ${inline} and the host ABI carries single values and heap pointers — export a plain struct holding the value, or flatten the variants into scalar parameters, ${flatCure}`,
          span,
          "E0223",
        );
        return false;
      case "extern boundary":
        this.error(
          `externs cannot take or return '${name}': ${inline} and an imported host function receives single values — pass the pieces as scalar parameters instead, ${flatCure}`,
          span,
          "E0223",
        );
        return false;
      case "link door boundary":
        this.error(
          `link doors cannot take or return '${name}': ${inline} and a door's crossing carries single values and heap pointers — narrow the door to a plain struct's shape (the flat expansion serves the host boundary's own wire; a door between two modules spells no member list the caller's plain call could speak)`,
          span,
          "E0223",
        );
        return false;
    }
  }

  /**
   * The E0222 refusal set: the laws a slice view cannot satisfy. A slice is
   * a borrowing three-i32 view — (owner, start, len) — that never lives on
   * the heap and holds no reference of its own, so every carrier that would
   * box it, embed it in an RC-managed slot, hand it across a single-value
   * ABI, or let it outlive the owner whose scope protects it is refused
   * here, each diagnostic naming the law and the workaround. The allowed
   * placements — locals (including deferred and `let mut` bindings), rho
   * function parameters (the caller's owner outlives the call by
   * construction), re-slices, element access and `for v in s` — never call
   * this. The function RETURN is legal under the slice-return law (a view
   * returned over one of the returning function's parameters, enforced at
   * the body's `return` statements and tail by `enforceSliceReturnLaw`),
   * so the signature positions that still refuse here are the ones with no
   * parameter discipline: closures (the env object outlives scopes), fn
   * values, trait requirements and their impls, the contract methods
   * (From/FromJson), and the export/extern boundaries.
   */
  refuseSlicePlacement(t: RhoType, span: Span, carrier: SliceCarrier): boolean {
    if (!isSlice(t)) return true;
    const name = typeName(t);
    const view = `a slice is a borrowing three-i32 view that never lives on the heap`;
    const law = `a returned view is legal only when its root owner is a PARAMETER of the returning function — the caller's argument owns the region, and this spelling has no such owner law`;
    const messages: Record<SliceCarrier, string> = {
      "function return":
        `cannot return '${name}': ${view} and a function result outlives the callee's frame — ${law}; return the array and slice at the call site, or take the region as a parameter and return a view of it`,
      "trait method":
        `cannot return '${name}' from a trait method: ${view} and a view returned across a trait boundary dispatches through the dyn vtable, whose indirect call carries no borrow marks — the dispatch could not tell the caller which argument's region the view borrows, so the caller's move/drop law could not be derived (a value-struct or owning return crosses the vtable fine; a borrowing view cannot); dispatch statically through a generic bound ('fn f[T: Trait](...) -> ${name}', whose monomorphized call sites the slice-return law checks), or return the owning array and slice at the call site`,
      "closure capture":
        `cannot capture a '${name}' value in a closure: ${view} and the closure object may outlive the owner's scope, so the captured view would dangle; slice inside the closure, or pass the view as a closure parameter`,
      "dyn box":
        `cannot box '${name}' into a trait object: ${view} and a dyn box stores one reference that outlives any single scope — box a plain struct instead`,
      "collection element":
        `collections cannot hold '${name}': ${view} and collection slots are reference-sized words that outlive one scope — store the owner array and slice it where it is used`,
      "enum payload":
        `enum variants cannot carry '${name}': ${view} and payload slots live inside a heap object's tagged layout that outlives one scope — give the variant a plain-struct payload instead`,
      weak: `Weak[${name}] is refused: a weak reference points at a heap object and ${view} — there is nothing to point at; Weak[T] takes heap-typed T`,
      "struct field":
        `struct fields cannot hold '${name}': ${view} and a field lives as long as its containing object, which no one scope protects — store the owner array in the field and slice it where it is used`,
      "fixed array element":
        `fixed arrays cannot hold '${name}': ${view} and a fixed array is an inline value that copies by assignment — a return, a capture or a struct embedding carries the view past the owner's scope and the view dangles — store the owner array instead and slice it where it is used`,
      "slice element":
        `Slice[${name}] is refused: a slice's elements are the owner array's elements, and an Array of slices cannot exist (E0222, the collection-element law) — so this slice type has no creator; slice to the element's own depth instead`,
      "export boundary":
        `exported functions cannot take or return '${name}': ${view} and the host ABI carries single values and heap pointers — export the array, or flatten the bounds into scalar parameters`,
      "extern boundary":
        `externs cannot take or return '${name}': ${view} and an imported host function receives single values — pass the bounds as scalar parameters instead`,
      "link door boundary":
        `link doors cannot take or return '${name}': ${view} and a door's crossing carries single values and heap pointers — pass the bounds as scalar parameters instead`,
      construction: `a slice has no literal or constructor: ${view} built by slicing — write 'xs[start..end]' over an Array[T]/Bytes binding`,
    };
    this.error(messages[carrier], span, "E0222");
    return false;
  }

  /**
   * The signature positions that keep the slice-return refusal (E0222): the
   * spellings with no parameter discipline — fn values, closures, trait
   * requirements and their impl methods, the From/FromJson contract
   * methods. The law covers the ordinary fn and inherent-method
   * signatures (their bodies enforce the parameter law at every `return`
   * and the body tail); these positions never run that law, so they refuse
   * at the signature. A `traitName` names the trait-method surface, whose
   * voice states the dispatch law: the dyn vtable's indirect call carries no
   * borrow marks, so a returned view's caller-side move/drop law could not
   * be derived — the honest refusal until an ABI ever carries the marks
   * through the table (the owning and flat value returns cross it fine).
   */
  refuseSliceReturnType(t: RhoType, span: Span, traitName?: string): void {
    if (isSlice(t)) this.refuseSlicePlacement(t, span, traitName !== undefined ? "trait method" : "function return");
  }

  /**
   * The slice-return law, at one return site (`return e;` or the
   * function body's tail): the slice value leaving the function must root
   * at one of the returning function's PARAMETERS. The view chain's root
   * owner (resolved through `sliceViewInfo` — direct views, field-path
   * views rooted at a parameter, re-slice chains, slice-typed bindings and
   * slice-valued calls all carry their root) must be a parameter of THIS
   * function: the caller's argument owns the region, so the view lives as
   * long as that argument's scope back at the call site. A view over a
   * LOCAL refuses — the local's frame ends at return and the view would
   * dangle (E0222, the message stating the parameter law). An unresolvable
   * chain refuses too: the checker names what it could not prove.
   *
   * Every legal site registers its root-owner parameter indices into
   * `fnCtx.sliceReturn.ownerParams`, which lands on the signature
   * (`sliceReturnOwnerParams`) when the body check ends — the call sites'
   * owner-scope and freeze law reads it there.
   */
  enforceSliceReturnLaw(value: Expr, span: Span): void {
    const ctx = this.fnCtx?.sliceReturn;
    if (ctx === undefined) return;
    const name = typeName(this.fnCtx!.sig.returnType);
    const info = this.sliceViewInfo(value);
    if (info === undefined || info.roots.length === 0) {
      this.error(
        `cannot return '${name}' from here: the checker cannot prove the view's root owner — a returned view is legal only over one of this function's PARAMETERS (the caller's argument owns the region); take the region as a parameter and return a view of it`,
        span,
        "E0222",
      );
      return;
    }
    const locals = info.roots.filter((r) => !r.isParameter);
    if (locals.length > 0) {
      const who = locals.map((r) => `'${this.nameOfLocal(r)}'`).join(", ");
      this.error(
        `cannot return '${name}' over the local ${who}: the binding lives in this function's own frame, and its scope ends at return — the view would dangle. The parameter law: a function may return a view only when the view's root owner is one of its PARAMETERS, whose caller argument owns the region; take the region as a parameter and slice it here`,
        span,
        "E0222",
      );
      return;
    }
    for (const root of info.roots) {
      const idx = ctx.paramIndexById.get(root.id);
      if (idx !== undefined) ctx.ownerParams.add(idx);
    }
  }

  /**
   * The caller's half of the slice-return law, at one call whose
   * result is a slice value. The returned view roots at the callee's
   * owner parameters (`sig.sliceReturnOwnerParams`; a body still unchecked
   * — an impl body calling a free function the body pass has not reached, or
   * an instance calling one drained later; impl-method bodies check before
   * free-function bodies precisely so the common method call from a free
   * body reads the exact set — falls back to every owner-CAPABLE parameter:
   * heap- or slice-typed, the only shapes a view can root at. The fallback
   * is the sound over-approximation — it freezes strictly more bindings
   * than the exact set, so it only refuses more). For each owner argument
   * the law:
   *
   * - reads its owner scope — a named `Array`/`Bytes`/struct binding gives
   *   its binding scope, a slice-typed binding or view expression gives its
   *   inherited root scope — and FREEZES the owner binding the way a direct
   *   view's move law does: the binding is silenced against every mutating
   *   or moving use while the view lives (`push`, `set`, reassignment, a
   *   second root view, handing the value to a call — the same refusal a
   *   `xs[a..b]` view's move produces), because growth or replacement could
   *   reallocate the region under the view. Observing reads stay legal,
   *   exactly like the direct view's root. One owner binding yields one
   *   root view: a second call rooting at the same binding refuses there —
   *   re-slice the view instead. A slice-typed argument freezes nothing:
   *   its root was frozen when the root view was created, and slice values
   *   are three scalar words, freely copied.
   * - a TEMPORARY argument (a call result, a literal, an index read)
   *   refuses outright (E0222): the region a temporary owns is dropped when
   *   the call returns — the RC pass releases a temp at its last mention,
   *   which is this call — so the returned view would dangle before the
   *   statement even ends. The cure is the owning snapshot: `let xs =
   *   mk();` and then `row(xs, 0)`, whose view lives as long as `xs`'s
   *   scope.
   *
   * The combined owner scope — the MOST restrictive of the owner arguments'
   * scopes — lands on the call expression, so the outlives law's one
   * comparison governs every later binding of the result exactly as it
   * governs a direct view. The owner arguments' own roots ride along on the
   * call expression, so a return site handing the call result onward
   * (`return row(xs, w, i)`) resolves the same parameter law one frame up.
   * `displayName` lets a generic call site spell the written name instead
   * of the mangled instance the diagnostic would otherwise quote.
   */
  recordSliceCallResult(expr: CallExpr, sig: FnSignature, allArgs: Expr[], displayName?: string): void {
    if (!isSlice(sig.returnType)) return;
    let ownerIdxs = sig.sliceReturnOwnerParams;
    if (ownerIdxs === undefined && this.pendingInstances.some((p) => p.mangled === sig.name)) {
      // A generic callee's body checks after its caller's — the instance
      // queue drains at module end by default. The owner set is the
      // declaration-level fact the caller's law reads, and the instance
      // signature IS the object the caller resolved, so draining the
      // queue here lands the set on it directly. The caller's own frame
      // survives the drain: its fnCtx and parameter-bounds seat are saved
      // around it (a body check swaps and clears both), and the drain's
      // own scopes balance, so the caller's remaining body checks see
      // exactly the state they left.
      const savedFnCtx = this.fnCtx;
      const savedBounds = this.bareParamBoundsById;
      this.processPendingInstances();
      this.fnCtx = savedFnCtx;
      this.bareParamBoundsById = savedBounds;
      ownerIdxs = sig.sliceReturnOwnerParams;
    }
    const fallback = ownerIdxs === undefined;
    let scope = 0;
    let sawOwner = false;
    const roots: LocalVar[] = [];
    for (let i = 0; i < sig.params.length && i < allArgs.length; i++) {
      if (!fallback && !ownerIdxs!.has(i)) continue;
      const paramType = sig.params[i]!.type;
      // An owner-capable parameter is heap- or slice-typed; a scalar owner
      // index cannot root a view and contributes nothing.
      if (!isHeap(paramType) && !isSlice(paramType)) continue;
      const arg = allArgs[i]!;
      let argRoots: LocalVar[] = [];
      const info = this.sliceViewInfo(arg);
      if (info !== undefined) {
        // A slice-typed argument (a view handed onward): its root scope is
        // inherited, no freeze (the root was frozen at the root view). The
        // chain's known roots ride along; when the argument names a binding
        // whose own root is unknown (a slice parameter — its caller
        // guarantees life through the call), the binding itself is the
        // root the return law one frame up reads.
        scope = Math.max(scope, info.scope);
        if (info.roots.length > 0) {
          argRoots = info.roots;
        } else {
          const carrier = this.ownerRootBinding(arg);
          if (carrier !== undefined) argRoots = [carrier];
        }
        sawOwner = true;
      } else {
        const root = this.ownerRootBinding(arg);
        if (root === undefined) {
          // A temporary argument: the region dies at this call (the RC pass
          // releases a temp at its last mention), so the returned view would
          // dangle at once. Refuse with the owning-snapshot cure.
          this.error(
            `cannot pass a temporary as parameter ${i + 1} of '${displayName ?? sig.name}': the returned view borrows this argument's region, and a temporary's region is dropped when the call returns — the view would dangle at once. Bind the region to a name first ('let xs = ...;') and pass the binding`,
            arg.span,
            "E0222",
          );
          sawOwner = true;
        } else if (isSlice(root.type)) {
          scope = Math.max(scope, root.sliceOwnerScope ?? root.scopeIndex);
          argRoots = root.sliceRootOwners ?? [root];
          sawOwner = true;
        } else {
          scope = Math.max(scope, root.scopeIndex);
          argRoots = [root];
          sawOwner = true;
          // The freeze: the whole binding is silenced while the view lives —
          // the moved-binding law a direct view's root lives under, so the
          // returned view cannot watch its region be reallocated or replaced.
          // The silence ends at this scope's pop, like a direct view's move
          // (`holdSliceMoveUntil` lifts it further out when the returned view
          // binds into an outer binding): the returned view's words die with
          // the statement or the binding that holds them, and the outlives
          // law refuses any binding shallower than the owner's scope.
          if (!root.moved) {
            root.moved = true;
            root.movedKind = "slice";
            root.movedBy = expr;
            // The un-move rides the CURRENT scope's undo log when one exists
            // (body checking); a call resolved outside any scope frame keeps
            // the permanent silence — there is no frame whose pop could
            // end it.
            const undoFrame = this.frozenUndo[this.frozenUndo.length - 1];
            if (undoFrame !== undefined) {
              const undo = (): void => {
                if (!root.moved || root.movedKind !== "slice") return;
                root.moved = false;
                delete root.movedKind;
                delete root.movedBy;
                this.sliceMoveHolds.delete(root.id);
              };
              const createdScope = this.scope.length - 1;
              undoFrame.push(undo);
              this.sliceMoveHolds.set(root.id, { scope: createdScope, undo });
            }
          } else {
            // Already rooted: the same straight-line scope's second root
            // view is the one-root law's refusal (re-slice the first view);
            // a DEEPER scope is a new scope — a loop body is a scope per
            // iteration, a block its own — and the call roots there under
            // the outer hold, whose undo still ends the outer view's life.
            const hold = this.sliceMoveHolds.get(root.id);
            if (hold === undefined || hold.scope === this.scope.length - 1) {
              this.error(
                `one binding yields one root view per straight-line scope: '${this.nameOfLocal(root)}' already roots a slice view here — re-slice that view ('s[a..b]') instead, or take the next view in a nested scope (a loop body is a scope per iteration)`,
                arg.span,
                "E0208",
              );
            }
          }
        }
      }
      for (const r of argRoots) {
        if (!roots.some((seen) => seen.id === r.id)) roots.push(r);
      }
    }
    if (!sawOwner) return;
    this.sliceCallInfos.set(expr, { scope, roots });
  }

  /**
   * The named binding at the root of an argument expression, for the
   * caller-side freeze: a plain identifier, or a field path rooted at one
   * (the path's ROOT binding owns the object the view borrows). Anything
   * else — a call result, an index read, a literal — has no binding root
   * and answers undefined (the statement-bound law).
   */
  ownerRootBinding(expr: Expr): LocalVar | undefined {
    if (expr.kind === "IdentExpr") {
      const local = this.lookupLocal(expr.name);
      if (local === undefined) return undefined;
      return local;
    }
    if (expr.kind === "FieldExpr" || expr.kind === "PathExpr") {
      const path = this.fieldPathInfo(expr);
      if (path === undefined) return undefined;
      return path.root;
    }
    return undefined;
  }


  /**
   * The eligibility law for one field of a `value struct`: the field's type
   * must itself be non-heap — a scalar, or another value struct. Refused,
   * each naming the field (E0220):
   * - a self-referential field (directly, or through other value structs) —
   *   an inline group needs a finite layout, checked BEFORE layout runs;
   * - a heap-typed field (string, arrays, plain structs, ...) — the whole
   *   struct is stored inline, so there is no place for an RC-managed value.
   * A SIMD vector field rides the group layout (one 16-byte member at the
   * slot the field layout lays out). The law runs at the declaration and
   * again at every generic
   * instantiation (a `value struct Wrap[T]` at a heap `T` is refused at that
   * instantiation, naming the field).
   */
  checkValueStructFieldType(field: { name: string; type: TypeExpr }, ft: RhoType, ownerName: string): boolean {
    if (ft.kind === "error") return false;
    // Self-containment first: an inline group contains its members by value,
    // so a cycle has no finite layout. The guard walks value-struct fields
    // only — heap types break the chain by being pointers.
    if (this.valueStructReaches(ft, ownerName, new Set())) {
      this.error(
        `field '${field.name}' of value struct '${ownerName}' cannot hold '${typeName(ft)}': a value struct cannot contain itself (directly or through another value struct) — an inline group needs a finite layout; hold the cycle through a plain struct or a collection instead`,
        field.type.span,
        "E0220",
      );
      return false;
    }
    if (isHeap(ft)) {
      this.error(
        `field '${field.name}' of value struct '${ownerName}' cannot hold '${typeName(ft)}': every field of a value struct must be non-heap — i32, i64, f32, f64, bool, byte, char, a SIMD vector, or another value struct — because the whole struct is stored inline without a heap object; use a plain struct for heap-typed fields`,
        field.type.span,
        "E0220",
      );
      return false;
    }
    // A slice field is refused even though the group could carry the three
    // words (E0222): the view holds no reference of its own, and a field
    // lives as long as its containing object — no one scope protects it.
    if (!this.refuseSlicePlacement(ft, field.type.span, "struct field")) {
      return false;
    }
    return true;
  }

  /**
   * Whether a struct/enum declaration is a valid `#[export]` mark the def
   * records: a root-module, `pub`, concrete type. The refusals for the
   * invalid shapes (non-pub, generic, the rename form) live in
   * `collectExportLaw` — this predicate only decides the marking, so an
   * invalid annotation never puts a def on the host surface.
   */
  exportMarkedType(item: StructDecl | EnumDecl, module: Module): boolean {
    return this.exportFaceOf(item, module, false) !== undefined;
  }

  /**
   * The export FACE an annotated type's instances cross with (the handle
   * face): `"handle"` — a live pointer the host class holds across
   * calls and releases once through the handle surface's release door, the
   * type's `pub` inherent methods the class's methods — or `"value"` — the
   * plain by-value object. `#[export(handle)]` and `#[export(value)]` spell
   * the face; the bare `#[export]` lets the explicit mode's default answer
   * (handle for a struct with `pub` inherent methods, value otherwise). An
   * enum has no handle face (its instances are tagged values, not identities)
   * and a value struct has no pointer to hold — both refuse at the mode law
   * when the handle spelling names them, resolving to the value face so the
   * rest of the walk keeps one answer. Undefined when the mark cannot exist
   * here at all (not pub, imported, generic) — `collectExportLaw` owns those
   * refusals.
   */
  exportFaceOf(
    item: StructDecl | EnumDecl,
    module: Module,
    reportFaceRefusal: boolean,
  ): "value" | "handle" | undefined {
    if (!item.isPub) return undefined;
    if (moduleOfName(item.name) !== "") return undefined;
    if (this.isGenericDecl(item.typeParams)) return undefined;
    const attr = item.attributes?.find((a) => a.attr === "export");
    if (attr === undefined) return undefined;
    if (attr.mode === "handle") {
      if (item.kind === "EnumDecl") {
        if (reportFaceRefusal) {
          this.error(
            `#[export(handle)] on '${item.name}' — the handle face is a struct's face: an enum's instances are tagged values with no identity to hold, so an enum always crosses by value; drop the parentheses for the value face`,
            item.nameSpan,
            "E0302",
          );
        }
        return "value";
      }
      if (item.isValue === true) {
        if (reportFaceRefusal) {
          this.error(
            `#[export(handle)] on '${item.name}' — the handle face is a heap struct's face: a value struct's instances are inline member groups with no pointer to hold; drop the parentheses for the flat-wire value face`,
            item.nameSpan,
            "E0302",
          );
        }
        return "value";
      }
      return "handle";
    }
    if (attr.mode === "value") return "value";
    // The bare mark: the explicit mode's default answers handle for a struct
    // whose inherent impls carry a `pub` method (behavior lives on the type),
    // value otherwise.
    if (item.kind === "StructDecl" && item.isValue !== true && hasPubInherentMethod(module, item.name)) {
      return "handle";
    }
    return "value";
  }

  /**
   * The `#[export]`-annotated types' own closure law, run after the type
   * bodies resolve: an annotated struct or enum is itself a host-surface
   * export (JavaScript constructs it), so its every field and payload walks
   * the same boundary the exported signatures walk — the privacy law
   * (E0304) and the member law (E0305/E0220), with the path rooted at the
   * type (`Image.pixels → Slice[byte]`). Runs for every validly annotated
   * root type, default mode included: the mark exports the type in both.
   */
  checkExportedTypeClosures(module: Module): void {
    for (const item of module.items) {
      if (item.kind !== "StructDecl" && item.kind !== "EnumDecl") continue;
      if (!this.exportMarkedType(item, module)) continue;
      const registered = this.ctx.lookup(item.name);
      if (registered === undefined) continue;
      if ((item.kind === "StructDecl" && registered.kind === "struct") ||
          (item.kind === "EnumDecl" && registered.kind === "enum")) {
        // The exported type's own shape crosses: its enums ride the carve-out.
        markBoundaryEnums(this, registered);
        exportClosureWalk(this, exportedTypeClosureVoice(this, item.name, item.nameSpan), registered);
      }
    }
  }

  collectTypeBodies(module: Module): void {
    for (const item of module.items) {
      if (item.kind === "StructDecl") {
        if (this.isGenericDecl(item.typeParams)) continue; // instantiated per use
        const registered = this.ctx.lookup(item.name);
        if (registered === undefined || registered.kind !== "struct") continue;
        const structType = registered as StructType;
        const isValue = item.isValue === true;

        const seen = new Set<string>();
        const fieldTypes: { name: string; type: RhoType; nameSpan: Span }[] = [];
        let duplicate = false;
        const isPacked = item.isPacked === true;
        for (const field of item.fields) {
          if (seen.has(field.name)) {
            this.error(`duplicate field '${field.name}' in struct '${item.name}'`, field.nameSpan);
            duplicate = true;
            continue;
          }
          seen.add(field.name);
          const ft = this.resolveTypeExpr(field.type);
          // A value struct runs the eligibility law on every field: non-heap
          // only, no self-containment. A SIMD vector field rides the field
          // layout (the 16-byte slot) in all three shapes. A PACKED
          // struct runs the tightened law (every field packed-legal; a
          // vector keeps its refusal — the packed law has no 16-byte width).
          // All three refuse
          // a slice field (E0222): a field lives as long as its object.
          if (isPacked) {
            this.checkPackedStructFieldType(field, ft, item.name);
          } else if (isValue) {
            this.checkValueStructFieldType(field, ft, item.name);
          }
          this.refuseSlicePlacement(ft, field.type.span, "struct field");
          fieldTypes.push({
            name: field.name,
            type: ft,
            nameSpan: field.nameSpan,
          });
        }
        if (item.fields.length === 0) {
          this.warning(
            `struct '${item.name}' has no fields`,
            item.nameSpan,
          );
        }
        const updated = layoutStructFields(fieldTypes, structType.def.typeId, { packed: isPacked });
        structType.def.fields = updated.fields;
        structType.def.size = updated.size;
        if (duplicate) {
          // Layout is still produced from the deduplicated field list.
        }
      } else if (item.kind === "EnumDecl") {
        if (this.isGenericDecl(item.typeParams)) continue; // instantiated per use
        const registered = this.ctx.lookup(item.name);
        if (registered === undefined || registered.kind !== "enum") continue;

        const seen = new Set<string>();
        const variantTypes: { name: string; payloads?: RhoType[]; nameSpan: Span }[] = [];
        for (const variant of item.variants) {
          this.lintName(variant.name, variant.nameSpan, "member");
          if (seen.has(variant.name)) {
            this.error(`duplicate variant '${variant.name}' in enum '${item.name}'`, variant.nameSpan);
            continue;
          }
          seen.add(variant.name);
          if (variant.payload === undefined || variant.payload.length === 0) {
            variantTypes.push({ name: variant.name, nameSpan: variant.nameSpan });
          } else {
            const pts = variant.payload.map((t) => this.resolveTypeExpr(t));
            pts.forEach((pt, i) => {
              // A slice payload refuses (E0222): the view cannot ride a
              // slot that outlives one scope. Non-heap groups are welcome
              // (the slot model is group-aware); heap types stay legal, and
              // a SIMD vector payload rides the slot (the 16-byte member the
              // field layout lays out — an inline-qualifying enum keeps the
              // variant-independent slot words width-homogeneous, a mixed
              // spelling boxes).
              this.refuseSlicePlacement(pt, variant.payload![i]!.span, "enum payload");
            });
            variantTypes.push({
              name: variant.name,
              payloads: pts,
              nameSpan: variant.nameSpan,
            });
          }
        }
        if (item.variants.length === 0) {
          this.error(`enum '${item.name}' has no variants`, item.nameSpan);
        }
        const updated = layoutEnumVariants(
          variantTypes,
          registered.def.typeId,
          // A generic declaration's instances stay boxed (the knob's law);
          // the declaration's own template def re-lays here too. A
          // boundary-named enum keeps the boxed layout (the carve-out).
          forceBoxedIfGuardedName(item.name) || (item.typeParams?.length ?? 0) > 0 ||
            boundaryBoxedName(this, item.name),
        );
        registered.def.variants = updated.variants;
        registered.def.size = updated.size;
        // The inline stamp follows the re-layout (an enum whose payloads
        // changed must re-qualify; the flag may also have to go). A
        // self-referential family refuses the stamp: the flat member list
        // would never terminate, so the def keeps the boxed layout whose
        // slots measure payload pointers.
        if (updated.inline === true && !enumPayloadClosureReachesSelf(registered.def)) {
          registered.def.inline = true;
        } else {
          delete registered.def.inline;
        }
      }
    }

    // The FINAL layout sweep. A body collected before another unit's enum
    // laid out its real variants recorded STALE per-field facts: a field's
    // `heap` flag (and the whole inline stamp) answered for the other def's
    // zero-variant pre-registration stub — every stub reads boxed — so a
    // field of an enum that then went inline carried a phantom RC flag into
    // the lowering. Every declared def re-lays out here, now that every
    // type is final (FieldLayout and VariantLayout carry the resolved types,
    // whose own defs are complete by this point), and the lowering reads
    // only these post-sweep layouts. Generic instantiations and the
    // anonymous groups (tuples, fixed arrays, slices, cells) re-laid out at
    // their creation — always after collection — need no correction.
    for (const def of this.ctx.structDefs()) {
      const restructured = layoutStructFields(
        def.fields.map((f) => ({ name: f.name, type: f.type, nameSpan: { start: 0, end: 0 } })),
        def.typeId,
        // A packed def re-lays out under the packed law (cursor from 0, no
        // alignment, no rounding) — the sweep must not undo the packed
        // field offsets the collection pass produced.
        { packed: def.packed === true },
      );
      def.fields = restructured.fields;
      def.size = restructured.size;
    }
    for (const def of this.ctx.enumDefs()) {
      const relaid = layoutEnumVariants(
        def.variants.map((v) => ({ name: v.name, payloads: v.payloads, nameSpan: { start: 0, end: 0 } })),
        def.typeId,
        // A generic instance (its genericBase set) stays boxed — the knob's
        // law; a boundary-named enum keeps the boxed layout (the carve-out);
        // a non-generic user enum rides the guarded lever.
        forceBoxedIfGuardedName(def.name) || def.genericBase !== undefined || boundaryBoxedName(this, def.name),
      );
      def.variants = relaid.variants;
      def.size = relaid.size;
      // The same self-reference refusal the collection re-layout carries:
      // a cyclic family's member list never bottoms out, so the sweep's
      // stamp keeps it boxed regardless of which member laid out first.
      if (relaid.inline === true && !enumPayloadClosureReachesSelf(def)) def.inline = true;
      else delete def.inline;
    }

    // Build the unqualified variant lookup index: one flat table keyed by
    // bare variant name over every enum registered so far — including any
    // Option[..]/Result[..] instantiations the collected type bodies
    // created. This runs ONCE, here: fn signatures and bodies are checked
    // afterwards, so the instantiations they create through
    // `getOrCreateOption`/`getOrCreateResult` never enter the table (only
    // user-generic instantiations do, at the moment `instantiateUserType`
    // makes them). Anything reading the table as "whose variant is this?"
    // is therefore reading a stale, order-dependent set — resolution by
    // bare name must instead come from the call site's expected type (see
    // `hasUserVariantNamed` and the builtin ctor gate in checkCallExpr).
    for (const def of this.ctx.enumDefs()) {
      this.indexEnumVariants(def);
    }
  }

  /**
   * Add one enum def's variants to the unqualified variant lookup index.
   * The key is the bare variant name only — no owning unit, no payload —
   * so an entry answers "some unit mentions this name", never "whose
   * variant is this"; see the builtin ctor gate in checkCallExpr.
   */
  indexEnumVariants(def: EnumDef): void {
    def.variants.forEach((variant, index) => {
      const existing = this.variantIndex.get(variant.name) ?? [];
      existing.push({ def, variantIndex: index });
      this.variantIndex.set(variant.name, existing);
    });
  }
  /**
   * Whether a variant with the given unqualified name shadows the built-in
   * Option/Result constructors for the module currently being checked. Only
   * two things may do that: a user fn of the same name (checked separately by
   * the callers) and a USER enum's variant — the built-ins' own instantiations
   * (whose synthesized names like `Option[i32]` carry brackets a user enum
   * name cannot, so the prefix check excludes them) are the built-in fallback
   * itself and never count. The user enum's variant also must be visible in
   * the module currently being checked (`variantVisibleInModule`): the index
   * is one flat table keyed by bare name with no owning unit, and every
   * module's enums are indexed into it at collection time, so without the
   * visibility filter one unit's `Maybe.None` would reach into every other
   * unit's shadow decision — it must neither hijack nor hide another unit's
   * bare `None`/`Some(x)`, which resolve by expected type.
   */
  hasUserVariantNamed(name: string): boolean {
    const entries = this.variantIndex.get(name);
    return (
      entries !== undefined &&
      entries.some(
        (e) =>
          !e.def.name.startsWith("Option[") &&
          !e.def.name.startsWith("Result[") &&
          this.variantVisibleInModule(e.def),
      )
    );
  }

  /**
   * Whether an enum's variants may be referenced unqualified from the module
   * currently being checked: built-ins (Option/Result) may from anywhere; a
   * user enum only from its own module (merged multi-file projects mangle
   * module enum names, so `vector.Color` variants are module-scoped).
   */
  variantVisibleInModule(def: EnumDef): boolean {
    return def.genericBase !== undefined || moduleOfName(def.name) === this.currentModule;
  }

};
}

/**
 * Whether `module`'s inherent impl blocks for `typeName` declare at least
 * one `pub` method (a `self` method — the surface the handle face exports).
 * Trait impls implement their contract's requirements and never count: the
 * face exports the type's own inherent surface. The textual target head is
 * enough here — the default reads the declaration shapes, not resolutions.
 */
function hasPubInherentMethod(module: Module, typeName: string): boolean {
  const head = (t: TypeExpr): string => (t.kind === "NamedType" ? t.name.split(".").pop()! : "");
  return module.items.some(
    (item) =>
      item.kind === "ImplDecl" &&
      (item as ImplDecl).traitName === undefined &&
      head((item as ImplDecl).targetType) === typeName &&
      (item as ImplDecl).methods.some((m) => m.isPub && m.params[0]?.isSelf === true),
  );
}

