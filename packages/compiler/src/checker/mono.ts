// The type checker, monomorphization of user-generic types and functions, plus function/extern signature and constant collection.

import {
  Attribute,
  BoolLitExpr,
  CallExpr,
  CharLitExpr,
  ClosureExpr,
  DynTypeExpr,
  EnumDecl,
  ExtDecl,
  Expr,
  ExternDecl,
  FieldExpr,
  FloatLitExpr,
  FnDecl,
  ImplDecl,
  IntLitExpr,
  Module,
  Param,
  StringLitExpr,
  StructDecl,
  TraitDecl,
  TypeExpr,
  UnaryExpr, ExternTypeDecl, ExternTypeMember, RECOVERY_NAME } from "../ast.js";
import { statedRequires, wasiTierForFunction } from "../capabilities.js";

/**
 * Whether `expr` is the builtin collection constructor sugar spelled with no
 * explicit type arguments and at most the capacity argument — the shapes
 * whose element type only an expectation can name (`Array.new()`,
 * `Array.new(n)`, `Map.new()`, `Map.new(n)`, `Set.new()`, `Set.new(n)`).
 * The generic-call and overload paths defer such an argument the way they
 * defer an empty literal: a later argument (or the resolved member's
 * parameter) names the type, and the real check reads it.
 */
export function isTypelessCollectionCtor(expr: Expr): boolean {
  if (expr.kind !== "CallExpr" || expr.typeArgs !== undefined || expr.args.length > 1) return false;
  const callee = expr.callee;
  // The parser spells `Array.new` as a two-segment path; the checker's sugar
  // desugar may already have rewritten it into the field chain, so both
  // shapes answer.
  if (callee.kind === "PathExpr") {
    return (
      callee.segments.length === 2 &&
      (callee.segments[0] === "Array" || callee.segments[0] === "Map" || callee.segments[0] === "Set") &&
      callee.segments[1] === "new"
    );
  }
  if (callee.kind !== "FieldExpr" || callee.field !== "new") return false;
  const head = callee.object;
  return head.kind === "IdentExpr" && (head.name === "Array" || head.name === "Map" || head.name === "Set");
}
import { formatConstDefault } from "../format.js";
import { parse } from "../parser.js";
import { flatDoorValue, boundaryAbiValue } from "../abi.js";
import { isLinkImportModule } from "../link.js";
import { Span, makeSpan, mergeSpans } from "../span.js";
import {
  EnumType,
  FnSignature,
  isGroupType,
  isInlineEnum,
  isValueStruct,
  PrimType,
  RhoType,
  StructType,
  constArgText,
  ConstArgValue,
  displayTypeName,
  isFormattable,
  layoutEnumVariants,
  layoutStructFields,
  typeName,
  typesEqual,
  wideningTarget, HandleType } from "../types.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { implMethodShellOf } from "./impl-sig.js";
import { indexNoTrapAnswer, isBinaryOperatorTrait, writtenNoTrapAnswerShape } from "./trait-decls.js";
import { traitMethodSlotOf, traitMethodTemplateOf } from "./trait-template.js";
import { mainStatusShape, resultMainShape } from "./coverage.js";
import { TS_IDENTIFIER, TS_RESERVED } from "../dts.js";
import { deepCloneAst, typeExprMentions, typeExprMentionsAny, walkBodyTypeExprs } from "./mono-helpers.js";
import { ZERO_SPAN, parseLinkInstantiationKey, resolveSpellingToType } from "./linkseed.js";
import {
  RESERVED_EXPORT_NAMES,
  RESERVED_FUNCTION_NAMES,
  exportRestriction,
  externRestriction,
  pubOverloadMessage,
} from "./names.js";
import { OverloadMember, overloadMangledName } from "./overload-types.js";
import { ConstValue, GenericImplEntry, MethodTemplate, moduleOfName, ExternClassInfo, ExternClassMemberSig } from "./records.js";
import { CONST_INIT_LAW_MESSAGE, foldConstInit } from "./const-fold.js";
import { DEFINE_MISMATCH_CODE, DEFINE_UNKNOWN_CODE, overrideLiteral } from "./builddefine.js";
import { COMPTIME_CODE } from "./comptime.js";
import { exportSignatureDiagnostics, externSignatureDiagnostics, exportClosureWalk, externClosureVoice, fnInvokeDiagnostics, isClosureComposite, linkDoorSignatureDiagnostics } from "./signatures.js";

/**
 * The `#[export]` attribute a declaration carries, if any — the only form
 * the export law reads (cfg/requires ride their own machinery).
 */
function exportAttrOf(decl: { attributes?: Attribute[] }): Attribute | undefined {
  return decl.attributes?.find((a) => a.attr === "export");
}

/**
 * The two-exports-one-JS-name message, shared by the rho-name and rename
 * collisions: one error naming BOTH declarations and the name they fight
 * over, pointed at the later declaration.
 */
function exportCollisionMessage(name: string, prior: string, jsName: string): string {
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


export function WithMono<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Monomorphization: user-generic types and functions
  // ------------------------------------------------------------------

  /**
   * Seed the `[lib.instantiate]` doors (the library build's cross-module
   * surface): for each listed key — the item's name with its type arguments
   * in the bracket spelling (`map[i32]`, `Pair[i32, string]`) or the
   * checker's own mangled one (`map__i32`) — instantiate the generic item
   * and mark the instance with the door key. The instance compiles into the
   * module although no wasm-side call site reaches it (the consumer's
   * import is the caller, resolved at link time): it roots the dead-code
   * walk and owns a `$name` door in the section's link record, never a
   * host export. A key that names no generic item of the package refuses
   * with E0211 naming the fix.
   */
  seedLinkInstantiations(keys: readonly string[]): void {
    for (const key of keys) {
      const parsed = parseLinkInstantiationKey(key);
      if (parsed === undefined) {
        this.error(
          `the [lib.instantiate] key '${key}' is not an instantiation spelling — write the item's name with its type arguments in brackets ('map[i32]', 'Pair[i32, string]') and rebuild the package's library`,
          ZERO_SPAN,
          "E0242",
        );
        continue;
      }
      const decl = this.genericFns.get(parsed.name);
      if (decl === undefined || decl.typeParams === undefined) {
        this.error(
          `the [lib.instantiate] key '${key}' names no generic function of this package — a library link import exists only for an item that declares type parameters; check the spelling, or drop the key`,
          ZERO_SPAN,
          "E0242",
        );
        continue;
      }
      if (parsed.args.length !== decl.typeParams.length) {
        this.error(
          `the [lib.instantiate] key '${key}' carries ${parsed.args.length} type argument(s) but '${parsed.name}' declares ${decl.typeParams.length}`,
          ZERO_SPAN,
          "E0242",
        );
        continue;
      }
      const bindings = new Map<string, RhoType>();
      let bad = false;
      decl.typeParams.forEach((param, i) => {
        const arg = resolveSpellingToType(parsed.args[i]!, this);
        if (arg === undefined) {
          this.error(
            `the [lib.instantiate] key '${key}' spells the type argument ${i + 1} as '${parsed.args[i]}', which does not resolve as a rho type of this package`,
            ZERO_SPAN,
            "E0242",
          );
          bad = true;
          return;
        }
        bindings.set(param, arg);
      });
      if (bad) continue;
      const sig = this.instantiateGenericFn(decl, bindings, 1);
      // The instantiation seed's own gate: an instantiation door's
      // signature carries the flat set only — the kinds a shared-heap call
      // hands over raw (the scalars, string, the buffers). A fn value has
      // no door spelling: its handle is an index into the defining
      // module's call table, which the linked module does not share, so
      // the callee's call would read the wrong table's slot. The same
      // refusal covers every other non-boundary shape, naming the type and
      // the fix. The package's plain exports' doors are the wider law's —
      // the export boundary's own set, spelled whole in the section's rows
      // and read back by the generated surface.
      const doorValues = [...sig.params.map((p) => p.type), sig.returnType];
      for (const value of doorValues) {
        if (flatDoorValue(value) === undefined) {
          this.error(
            `the [lib.instantiate] door '${key}' cannot carry '${typeName(value)}' — a link door's signature crosses the boundary set only (scalars, string, Bytes, the scalar arrays); drop the parameter, spell the value as a boundary kind, or drop the key`,
            ZERO_SPAN,
            "E0243",
          );
          bad = true;
          break;
        }
      }
      if (bad) continue;
      sig.doorKey = key;
    }
  }

  /**
   * Instantiate a user-generic struct or enum for concrete `args`.
   * Instantiate a user-generic struct or enum for concrete `args` (the
   * const positions carrying their declared scalar types) and `constArgs`
   * (the folded constants at the `const` positions, `undefined` at the type
   * ones).
   *
   * The instantiation is cached under its canonical mangled key
   * (`Pair[i32, string]`, matching `typeName`; a constant argument spells
   * its value — `Mat[3, 4]` vs `Mat[4, 3]` are two instances) in the
   * TypeContext, so the resulting def flows into lowering and `rho_drop`
   * like any concrete type. The placeholder is reserved under its key
   * *before* the members are resolved, so a recursive reference (`enum
   * Tree[T] { Node(Tree[T], T) }`) inside its own body hits the cache and
   * keeps the late-filled def. Inherent impls of the base type are
   * instantiated eagerly per instance so method resolution stays uniform
   * with concrete impls.
   */
  instantiateUserType(decl: StructDecl | EnumDecl, args: RhoType[], span: Span, constArgs?: (ConstArgValue | undefined)[]): RhoType {
    const constNames = this.constParamNameSet(decl);
    const key = `${decl.name}[${args
      .map((a, i) => {
        const c = constArgs?.[i];
        return constNames.has(decl.typeParams![i]!) && c !== undefined ? constArgText(c) : typeName(a);
      })
      .join(", ")}]`;
    if (key.length > Checker.MAX_MANGLED_NAME_LENGTH) {
      this.error(
        `generic instantiation is runaway: the type name '${key.slice(0, 80)}...' exceeds ${Checker.MAX_MANGLED_NAME_LENGTH} characters, so a generic type or function recurses without converging`,
        span,
        "E0227",
      );
      return { kind: "error" };
    }
    const cached = this.ctx.lookup(key);
    if (cached !== undefined && (cached.kind === "struct" || cached.kind === "enum")) {
      return cached;
    }
    if (this.instanceDepth >= Checker.MAX_INSTANTIATION_DEPTH) {
      this.error(
        `generic instantiation depth limit (${Checker.MAX_INSTANTIATION_DEPTH}) exceeded while instantiating '${key}'; a generic type or function recurses without converging`,
        span,
        "E0227",
      );
      return { kind: "error" };
    }
    this.instanceDepth++;

    const bindings = new Map<string, RhoType>();
    const constBindings = new Map<string, ConstArgValue>();
    decl.typeParams!.forEach((param, i) => {
      const c = constArgs?.[i];
      if (constNames.has(param) && c !== undefined) {
        constBindings.set(param, c);
        return;
      }
      bindings.set(param, args[i]!);
    });

    // Bounds of a generic struct/enum are checked at each instantiation, like
    // a generic function's: every type argument must satisfy the parameter's
    // trait bound (`Box[Circle]` needs `impl Shape for Circle`).
    this.checkBoundsSatisfied(decl.typeParamBounds, bindings, span, decl.name);

    // Reserve the key first so members referencing the same instantiation
    // (recursion) resolve to this def instead of instantiating again.
    if (decl.kind === "StructDecl") {
      const structType = this.ctx.defineStruct(key, decl.nameSpan, []);
      structType.def.genericBase = decl.name;
      structType.def.typeArgs = args;
      if (constBindings.size > 0) structType.def.constArgs = decl.typeParams!.map((p) => constBindings.get(p));
      if (decl.isValue === true) structType.def.value = true;
      // `#[repr(packed)]`: the mark carries to every instantiation — the
      // packed law rides the declaration, the eligibility re-check below
      // runs the tightened field law, and the instantiation's layout uses
      // the packed offsets.
      if (decl.isPacked === true) {
        structType.def.packed = true;
        structType.def.value = true;
      }
      this.fillStructInstantiation(decl, structType, bindings, constBindings);
      this.instanceDepth--;
      return structType;
    }
    const enumType = this.ctx.defineEnum(key, decl.nameSpan, []);
    enumType.def.genericBase = decl.name;
    enumType.def.typeArgs = args;
    if (constBindings.size > 0) enumType.def.constArgs = decl.typeParams!.map((p) => constBindings.get(p));
    this.fillEnumInstantiation(decl, enumType, bindings, constBindings);
    this.instanceDepth--;
    return enumType;
  }

  /** Resolve and lay out the fields of a fresh struct instantiation. */
  fillStructInstantiation(decl: StructDecl, target: StructType, bindings: Map<string, RhoType>, constBindings?: Map<string, ConstArgValue>): void {
    const prevBindings = this.typeBindings;
    const prevConstBindings = this.constBindings;
    const prevBounds = this.activeBounds;
    this.typeBindings = bindings;
    this.constBindings = constBindings;
    this.activeBounds = decl.typeParamBounds;
    try {
      const fieldTypes: { name: string; type: RhoType; nameSpan: Span }[] = [];
      const seen = new Set<string>();
      const isValue = decl.isValue === true;
      const isPacked = decl.isPacked === true;
      for (const field of decl.fields) {
        if (seen.has(field.name)) {
          this.error(`duplicate field '${field.name}' in struct '${decl.name}'`, field.nameSpan);
          continue;
        }
        seen.add(field.name);
        const ft = this.resolveTypeExpr(field.type);
        // The eligibility law runs again at every instantiation: a generic
        // value struct instantiated at a heap type argument is refused HERE,
        // naming the field, not at the declaration. A packed instantiation
        // runs the tightened packed field law the same way (a SIMD vector
        // keeps its refusal there — the packed law has no 16-byte width; the
        // plain shapes carry it through the field layout's 16-byte slot).
        if (isPacked) {
          this.checkPackedStructFieldType(field, ft, target.def.name);
        } else if (isValue) {
          this.checkValueStructFieldType(field, ft, target.def.name);
        }
        fieldTypes.push({
          name: field.name,
          type: ft,
          nameSpan: field.nameSpan,
        });
      }
      const updated = layoutStructFields(fieldTypes, target.def.typeId, { packed: isPacked });
      target.def.fields = updated.fields;
      target.def.size = updated.size;
    } finally {
      this.typeBindings = prevBindings;
      this.constBindings = prevConstBindings;
      this.activeBounds = prevBounds;
    }
  }

  /** Resolve and lay out the variants of a fresh enum instantiation. */
  fillEnumInstantiation(decl: EnumDecl, target: EnumType, bindings: Map<string, RhoType>, constBindings?: Map<string, ConstArgValue>): void {
    const prevBindings = this.typeBindings;
    const prevConstBindings = this.constBindings;
    const prevBounds = this.activeBounds;
    this.typeBindings = bindings;
    this.constBindings = constBindings;
    this.activeBounds = decl.typeParamBounds;
    try {
      const variantTypes: { name: string; payloads?: RhoType[]; nameSpan: Span }[] = [];
      const seen = new Set<string>();
      for (const variant of decl.variants) {
        if (seen.has(variant.name)) {
          this.error(`duplicate variant '${variant.name}' in enum '${decl.name}'`, variant.nameSpan);
          continue;
        }
        seen.add(variant.name);
          if (variant.payload === undefined || variant.payload.length === 0) {
            variantTypes.push({ name: variant.name, nameSpan: variant.nameSpan });
          } else {
            const pts = variant.payload.map((te) => this.resolveTypeExpr(te));
            pts.forEach((pt, i) => {
              // A SIMD vector payload rides the slot (the 16-byte member);
              // a slice keeps its E0221 refusal.
              this.refuseSlicePlacement(pt, variant.payload![i]!.span, "enum payload");
            });
            variantTypes.push({
              name: variant.name,
              payloads: pts,
              nameSpan: variant.nameSpan,
            });
          }
        }
      const updated = layoutEnumVariants(variantTypes, target.def.typeId);
      target.def.variants = updated.variants;
      target.def.size = updated.size;
      if (updated.inline === true) target.def.inline = true;
      else delete target.def.inline;
      this.indexEnumVariants(target.def);
    } finally {
      this.typeBindings = prevBindings;
      this.constBindings = prevConstBindings;
      this.activeBounds = prevBounds;
    }
  }

  /**
   * Instantiate the generic impl method `methodName` for the concrete
   * `instance`, when the most specific matching inherent impl declares a
   * NON-generic form of it. Methods with type parameters of their own are
   * the call site's job (`findMethodTemplate` + `materializeGenericMethodCall`):
   * their parameters infer from the call's arguments, which this eager path
   * does not see. Methods materialize lazily per call site (C++-style):
   * only the methods actually called are checked for a given instantiation,
   * so one invalid for some argument set never blocks the others. The name
   * mangles per instantiation, extending the existing `Type__method` scheme:
   * `Pair[i32, i32]__first`.
   */
  instantiateGenericMethod(instance: StructType | EnumType, methodName: string, span: Span): FnSignature | undefined {
    const base = instance.def.genericBase;
    if (base === undefined) return undefined;
    if (instance.def.typeArgs === undefined) return undefined;
    const args = instance.def.typeArgs;
    const entries = this.matchingGenericImpls(base, args, instance.def.constArgs);
    const resolved = this.declaringEntries(entries, methodName, span, base);
    const impl = resolved.length === 1 ? resolved[0]!.decl : undefined;
    if (impl === undefined) return undefined;
    const method: FnDecl | undefined = impl.methods.find((m: FnDecl) => m.name === methodName);
    if (method === undefined) return undefined;
    if (this.isGenericDecl(method.typeParams)) return undefined; // the template path's
    const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
    // An inherent template is recorded only over a collected generic base,
    // so these misses are unreachable in a healthy compile — guarded anyway:
    // the checker never throws on user code.
    if (genericDecl === undefined || genericDecl.typeParams === undefined) return undefined;
    const bindings = new Map<string, RhoType>();
    const methodConstBindings = new Map<string, ConstArgValue>();
    const templateParams = genericDecl.typeParams;
    templateParams.forEach((param: string, i: number) => {
      const c = instance.def.constArgs?.[i];
      if (c !== undefined) {
        methodConstBindings.set(param, c);
        return;
      }
      bindings.set(param, args[i]!);
    });
    // The owner's merged bounds: the declaration's own joined with the
    // resolved impl block's (`impl[T: Dtype] NdArray[T]`'s `[T: Dtype]`) —
    // inside the block the parameter carries every bound, so the signature
    // and the body resolve their projections per instance. Bounds never
    // specialize: the block's bounds gate the candidate (the match), and
    // here they only widen what the body's parameters carry.
    const ownerMergedBounds = [
      ...(genericDecl.typeParamBounds ?? []),
      ...(impl.typeParamBounds ?? []),
    ];

    // The methods table keys on the display spelling (its readers answer
    // through typeName, which spells module-qualified names with dots); the
    // mangled method name stays on the raw internal name.
    const key = displayTypeName(instance.def.name);
    const mangled = `${instance.def.name}__${methodName}`;
    const existing = this.materializedMethod(mangled, key, methodName, method.nameSpan);
    if (existing !== undefined) return existing;

    const typeMethods = this.methods.get(key) ?? new Map<string, FnSignature>();
    this.methods.set(key, typeMethods);

    const prevSelf = this.currentSelfType;
    const prevBindings = this.typeBindings;
    const prevConstBindings = this.constBindings;
    const prevBounds = this.activeBounds;
    this.currentSelfType = instance;
    this.typeBindings = bindings;
    this.constBindings = methodConstBindings.size > 0 ? methodConstBindings : undefined;
    // The method signature resolves against the type's own bounds (a
    // projection on a bounded parameter reads them).
    this.activeBounds = ownerMergedBounds.length > 0 ? ownerMergedBounds : undefined;
    let clone: FnDecl;
    let sig: FnSignature;
    try {
      // A slice-returning inherent method signature is legal since the
      // slice-return law — the body enforces the parameter rule at every
      // `return` and the body tail (`enforceSliceReturnLaw`).
      const shell = implMethodShellOf(this, instance, method, mangled);
      sig = shell.sig;
      if (method.params[0]?.mutSelf === true) {
        // Every carrier the concrete collector registers materializes the
        // same surface per instance: an enum's borrowed receiver with the
        // whole-variant replace, a value struct's field-wise in-and-out.
        sig.mutSelf = true;
      }
      clone = shell.clone;
      // The method body reads the TYPE's const parameters as plain
      // immutable locals, exactly like a generic fn instance's.
      this.prependConstParamLets(clone, methodConstBindings, genericDecl.constParams);
    } finally {
      this.currentSelfType = prevSelf;
      this.typeBindings = prevBindings;
      this.constBindings = prevConstBindings;
      this.activeBounds = prevBounds;
    }

    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    this.fnOrder.push(mangled);
    typeMethods.set(methodName, sig);
    this.pendingInstances.push({
      mangled,
      decl: clone,
      bindings,
      ...(methodConstBindings.size > 0 ? { constBindings: methodConstBindings } : {}),
      selfType: instance,
      // A method parameter declared with a bare type parameter of the generic
      // target inherits the target's bounds (`impl Box[T: Shape]` bounds `x: T`).
      paramBounds: this.bareParamBounds(method.params, templateParams, ownerMergedBounds),
      ...(ownerMergedBounds.length > 0 ? { ownerBounds: ownerMergedBounds } : {}),
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * Materialize the method `methodName` of a generic trait impl template
   * (`impl Shape for Box[T]`) for the concrete `instance`, when the template
   * declares it. Runs after `instantiateGenericMethod` found no inherent
   * method, so a trait impl method of the base materializes under the same
   * per-instantiation mangled key (`Box[i32]__area`).
   */
  instantiateGenericTraitMethod(
    instance: StructType | EnumType,
    methodName: string,
    span: Span,
    wantTrait?: string,
    wantRhs?: RhoType,
  ): FnSignature | undefined {
    const template = traitMethodTemplateOf(this, instance, methodName, wantTrait, wantRhs);
    if (template === undefined) return undefined;
    const { base, traitName, method, genericDecl, bindings, impl: templateImpl } = template;
    const traitConstBindings = new Map<string, ConstArgValue>();
    genericDecl.typeParams!.forEach((param, i) => {
      const c = instance.def.constArgs?.[i];
      if (c !== undefined) {
        traitConstBindings.set(param, c);
        return;
      }
      bindings.set(param, instance.def.typeArgs![i]!);
    });

    const slot = traitMethodSlotOf(this, instance, traitName, methodName, method, template.rhs, template.rhsExplicit);
    if (slot === undefined) return undefined;
    if (slot.taken) return slot.existing; // already materialized for this instance
    const { mangled, req, typeMethods } = slot;

    const prevSelf = this.currentSelfType;
    const prevBindings = this.typeBindings;
    const prevConstBindings = this.constBindings;
    const prevBounds = this.activeBounds;
    this.currentSelfType = instance;
    this.typeBindings = bindings;
    this.constBindings = traitConstBindings.size > 0 ? traitConstBindings : undefined;
    // The impl materializes against the TYPE's own bounds (a projection on a
    // bounded parameter of the signature reads them) under the trait's
    // associated-member context (the requirement's bare `Item` and
    // `Self.Item` answer through this impl's bindings). The trait impl
    // block's own bounds join: inside the block the parameter carries every
    // bound, the declaration's and the block's.
    const ownerMergedBounds = [
      ...(genericDecl.typeParamBounds ?? []),
      ...(templateImpl.typeParamBounds ?? []),
    ];
    this.activeBounds = ownerMergedBounds.length > 0 ? ownerMergedBounds : undefined;
    let clone: FnDecl;
    let sig: FnSignature;
    let reqRet: RhoType;
    try {
      const shell = implMethodShellOf(this, instance, method, mangled);
      this.refuseSliceReturnType(shell.returnType, method.returnType?.span ?? method.nameSpan, traitName);
      sig = shell.sig;
      sig.traitName = traitName;
      // The receiver's mutability rides the template's spelling to every
      // instance (the same marking the inherent materializer applies): a
      // `mut self` requirement materializes the borrowed receiver per
      // instance, so the body's field writes and whole-variant replaces
      // check through the mut-self law exactly as a concrete impl's do.
      if (method.params[0]?.mutSelf === true) {
        sig.mutSelf = true;
      }
      // This eager path answers the CONCRETE requirements only (a method
      // with its own parameters materializes per call site through the
      // generic-method probe, `traitMethodTemplateOf`'s guard), so the
      // requirement's signature resolves against this instance and must
      // agree with the impl's concrete signature. Associated members in the
      // requirement's spelling resolve through this impl's bindings.
      reqRet = this.withAssocTraitContext(traitName, () =>
        req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit,
      );
      this.refuseSliceReturnType(reqRet, req.returnType?.span ?? method.nameSpan, traitName);
      clone = shell.clone;
      this.prependConstParamLets(clone, traitConstBindings, genericDecl.constParams);
    } finally {
      this.currentSelfType = prevSelf;
      this.typeBindings = prevBindings;
      this.constBindings = prevConstBindings;
      this.activeBounds = prevBounds;
    }
    // The index law's one refusal, at the required pair's materialization:
    // a `get`/`set` whose resolved return answers Result or Option never
    // registers (the declaration refuses the written shapes; a template
    // parameter's instantiation names the answer here — `impl Index for
    // Wrap[T] { type Item = T; fn get(...) -> T }` at `Wrap[Option[i32]]`).
    if (
      traitName === "Index" &&
      (methodName === "get" || methodName === "set") &&
      (method.returnType === undefined || writtenNoTrapAnswerShape(method.returnType) === undefined)
    ) {
      const trapAnswer = indexNoTrapAnswer(sig.returnType);
      if (trapAnswer !== undefined) {
        this.error(
          `an Index impl's '${methodName}' cannot answer '${typeName(sig.returnType)}': no overload of an index form answers ${trapAnswer} — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')`,
          method.returnType?.span ?? method.nameSpan,
          "E0255",
        );
        return undefined;
      }
    }
    if (!typesEqual(sig.returnType, reqRet)) {
      this.error(
        `method '${methodName}' of the generic impl '${traitName} for ${base}[${genericDecl.typeParams!.join(", ")}]' returns '${typeName(sig.returnType)}', but trait '${traitName}' expects '${typeName(reqRet)}'`,
        span,
        "E0230",
      );
    }
    // The binary operator traits' conformance, per instance: the impl
    // method takes its right operand by the binding the template's header
    // makes — the written type argument resolved at this instance, or the
    // instance itself for the un-named spelling. The same law the concrete
    // collector judges at its declaration, judged here with concrete
    // bindings (a parameter spelling a projection of the block's own
    // parameters resolves per instance).
    if (isBinaryOperatorTrait(traitName) && sig.params[1] !== undefined) {
      if (!typesEqual(sig.params[1]!.type, template.rhs)) {
        this.error(
          template.rhsExplicit
            ? `method '${methodName}' takes its right operand by '${typeName(sig.params[1]!.type)}', but the impl's header binds 'Rhs' to '${typeName(template.rhs)}' — the impl of a binary operator trait takes the right operand by the binding its header spells`
            : `method '${methodName}' takes its right operand by '${typeName(sig.params[1]!.type)}', but this impl binds 'Rhs' to 'Self' ('${typeName(template.rhs)}') — an impl that names no right-hand type in its header takes the right operand by the implementing type`,
          method.nameSpan,
          "E0230",
        );
      }
    }

    // The iterator adoption carve (traitMethodSlotOf's): a mangled slot
    // taken by an inherent `next` keeps its fnOrder position — the trait's
    // member replaces the body in place, never a second push (one mangled
    // name lowers once). A fresh key pushes as always.
    const overwrite = this.functions.has(mangled);
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    if (!overwrite) {
      this.fnOrder.push(mangled);
    }
    // The dot-call row: only the binding's canonical template writes it (the
    // un-named `Self`-binding impl when one exists, else the first entry) —
    // the operator itself resolves over the full binding set either way.
    if (template.recordsMethodRow) {
      typeMethods.set(methodName, sig);
    }
    this.pendingInstances.push({
      mangled,
      decl: clone,
      bindings,
      ...(traitConstBindings.size > 0 ? { constBindings: traitConstBindings } : {}),
      selfType: instance,
      paramBounds: this.bareParamBounds(method.params, genericDecl.typeParams!, ownerMergedBounds),
      ...(ownerMergedBounds.length > 0 ? { ownerBounds: ownerMergedBounds } : {}),
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * Materialize the FURTHER `get`/`set` overload members of a generic trait
   * impl template (`impl[X] Index for Grid[X]`) for the concrete `instance`:
   * the template's same-name members after the first — the required member
   * the trait path materializes — join the instance's overload set under
   * their own overload-mangled keys, each guarded by the taken check so one
   * instance materializes one copy of a member. The context window, the
   * bounds activation, the slice-return refusal and the pending-instance
   * shape ride the same laws the required member's materialization runs; a
   * member whose resolved return answers `Result` or `Option` refuses (the
   * index law's impl-side refusal) and never registers.
   */
  instantiateIndexOverloadMembers(
    instance: StructType | EnumType,
    methodName: string,
    wantTrait?: string,
  ): FnSignature[] {
    const out: FnSignature[] = [];
    const base = instance.def.genericBase;
    if (base === undefined || instance.def.typeArgs === undefined) return out;
    const traitName = wantTrait ?? "Index";
    const impl = (this.genericTraitImpls.get(base)?.get(traitName) ?? [])[0];
    if (impl === undefined) return out;
    const members = impl.methods.filter((m) => m.name === methodName).slice(1);
    if (members.length === 0) return out;
    const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
    if (genericDecl === undefined || genericDecl.typeParams === undefined) return out;
    const key = displayTypeName(instance.def.name);
    for (const method of members) {
      // Own-parameter members refuse at the declaration (E0227); they never
      // materialize.
      if (this.isGenericDecl(method.typeParams)) continue;
      const bindings = new Map<string, RhoType>();
      const memberConstBindings = new Map<string, ConstArgValue>();
      genericDecl.typeParams.forEach((param, i) => {
        const c = instance.def.constArgs?.[i];
        if (c !== undefined) {
          memberConstBindings.set(param, c);
          return;
        }
        bindings.set(param, instance.def.typeArgs![i]!);
      });
      const prevSelf = this.currentSelfType;
      const prevBindings = this.typeBindings;
      const prevConstBindings = this.constBindings;
      const prevBounds = this.activeBounds;
      this.currentSelfType = instance;
      this.typeBindings = bindings;
      this.constBindings = memberConstBindings.size > 0 ? memberConstBindings : undefined;
      this.activeBounds = genericDecl.typeParamBounds;
      let registered = false;
      let sig: FnSignature;
      let clone: FnDecl;
      try {
        // The mangled key reads the member's RESOLVED parameter types, so
        // two members differing in parameter types never collide and the
        // taken check runs before any body clone.
        const probeParams: FnSignature["params"] = method.params.map((param) => ({
          name: param.name,
          type: param.isSelf ? instance : this.resolveTypeExpr(param.type),
          nameSpan: param.nameSpan,
        }));
        const memberMangled = overloadMangledName(`${instance.def.name}__${methodName}`, probeParams);
        const existing = this.functions.get(memberMangled);
        if (existing !== undefined) {
          out.push(existing);
          registered = true;
          continue;
        }
        const shell = implMethodShellOf(this, instance, method, memberMangled);
        this.refuseSliceReturnType(shell.returnType, method.returnType?.span ?? method.nameSpan, traitName);
        sig = shell.sig;
        sig.traitName = traitName;
        if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
        // The index law's one refusal, at the materialization: a member
        // whose resolved return answers Result or Option never registers
        // (the declaration refuses the written shapes; a template
        // parameter's instantiation names the answer here).
        const trapAnswer = indexNoTrapAnswer(sig.returnType);
        if (trapAnswer !== undefined) {
          this.error(
            `an Index impl's '${methodName}' cannot answer '${typeName(sig.returnType)}': no overload of an index form answers ${trapAnswer} — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')`,
            method.returnType?.span ?? method.nameSpan,
            "E0255",
          );
          registered = true;
          continue;
        }
        clone = shell.clone;
        this.prependConstParamLets(clone, memberConstBindings, genericDecl.constParams);
      } finally {
        this.currentSelfType = prevSelf;
        this.typeBindings = prevBindings;
        this.constBindings = prevConstBindings;
        this.activeBounds = prevBounds;
      }
      if (registered) continue;
      this.functions.set(sig.name, sig);
      this.fnDecls.set(sig.name, clone);
      this.fnOrder.push(sig.name);
      const byName = this.indexOverloads.get(key) ?? new Map<string, FnSignature[]>();
      const set = byName.get(methodName) ?? [];
      set.push(sig);
      byName.set(methodName, set);
      this.indexOverloads.set(key, byName);
      this.pendingInstances.push({
        mangled: sig.name,
        decl: clone,
        bindings,
        ...(memberConstBindings.size > 0 ? { constBindings: memberConstBindings } : {}),
        selfType: instance,
        paramBounds: this.bareParamBounds(method.params, genericDecl.typeParams!, genericDecl.typeParamBounds),
        depth: this.instanceDepth + 1,
      });
      out.push(sig);
    }
    return out;
  }

  /**
   * Instantiate a generic function for concrete `bindings` (the type
   * parameters) and `constBindings` (the folded constants at the
   * declaration's `const` parameters). The instance is cached by its
   * canonical mangled name (`id__i32`; one segment per parameter in
   * parameter order, a constant spelling its value — `sumTo__4096`); a
   * later call with the same argument tuple — constants included — reuses
   * the first instance's body, so one compiled body exists per distinct
   * argument tuple. The body itself is checked later, from the
   * pending-instance queue.
   */
  instantiateGenericFn(decl: FnDecl, bindings: Map<string, RhoType>, depth: number, constBindings?: Map<string, ConstArgValue>): FnSignature {
    const constNames = this.constParamNameSet(decl);
    const mangled = `${decl.name}__${decl
      .typeParams!.map((p) => {
        const c = constBindings?.get(p);
        return constNames.has(p) && c !== undefined ? constArgText(c) : typeName(bindings.get(p)!);
      })
      .join("__")}`;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) {
      this.error(
        `generic instantiation is runaway: the instance name of '${decl.name}' exceeds ${Checker.MAX_MANGLED_NAME_LENGTH} characters, so a generic type or function recurses without converging`,
        decl.nameSpan,
        "E0227",
      );
      // Reuse (or fabricate) an instance so checking can continue without it.
      const fallback = this.functions.get(`${decl.name}__<runaway>`);
      if (fallback !== undefined) return fallback;
      const stub: FnSignature = {
        name: `${decl.name}__<runaway>`,
        nameSpan: decl.nameSpan,
        params: [],
        returnType: { kind: "error" },
        declSpan: decl.span,
      };
      this.functions.set(stub.name, stub);
      return stub;
    }
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;

    const prevBindings = this.typeBindings;
    const prevConstBindings = this.constBindings;
    const prevBounds = this.activeBounds;
    this.typeBindings = bindings;
    if (constBindings !== undefined && constBindings.size > 0) this.constBindings = constBindings;
    // The instance's parameter and return types resolve under the
    // DECLARATION's bounds: a projection `T.Store` in a parameter type
    // (`T.load(buf: Array[T.Store], ...)`, the protocol's own shape) reads
    // the head's bounds on the declaration, not the caller's.
    this.activeBounds = decl.typeParamBounds;
    const params: FnSignature["params"] = decl.params.map((param) => {
      let type = this.resolveTypeExpr(param.type);
      // The variadic rest row wraps to the gathered `Array[elem]` — the
      // instance's body sees `rest` as an owned array, exactly as a plain
      // variadic function's body does.
      if (param.variadic === true && type.kind !== "error") {
        type = { kind: "array", elem: type };
      }
      return {
        name: param.name,
        type,
        nameSpan: param.nameSpan,
        ...(param.defaultValue !== undefined ? { defaultText: formatConstDefault(param.defaultValue) } : {}),
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      };
    });
    const returnType = decl.returnType
      ? this.resolveTypeExpr(decl.returnType)
      : this.ctx.unit;
    this.activeBounds = prevBounds;
    // A slice return is legal on a generic function under the slice-return law —
    // each instance's body enforces the parameter rule like a plain fn's —
    // but never on a variadic one: the rest array is built at the call site
    // and no scope protects a view rooted at it.
    if (decl.params[decl.params.length - 1]?.variadic === true) {
      this.refuseSliceReturnType(returnType, decl.returnType?.span ?? decl.nameSpan);
    }
    this.typeBindings = prevBindings;
    this.constBindings = prevConstBindings;

    const instanceVariadic = this.variadicMarkerOf(decl.params, params);
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params,
      returnType,
      declSpan: decl.span,
      ...(instanceVariadic !== undefined ? { variadic: instanceVariadic } : {}),
    };
    const clone = deepCloneAst(decl);
    // The instance body reads its const parameters as plain immutable
    // locals: one synthesized `let N = <value>;` per const parameter.
    this.prependConstParamLets(clone, constBindings);
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    this.fnOrder.push(mangled);
    this.pendingInstances.push({
      mangled,
      decl: this.fnDecls.get(mangled)!,
      bindings: new Map(bindings),
      ...(constBindings !== undefined && constBindings.size > 0 ? { constBindings: new Map(constBindings) } : {}),
      selfType: undefined,
      paramBounds: this.bareParamBounds(decl.params, decl.typeParams!, decl.typeParamBounds),
      depth,
    });
    return sig;
  }

  /**
   * Check every queued monomorphized body. Checking one body may enqueue more
   * (generic calls inside generic bodies), so this runs to a fixpoint. Each
   * instance carries the depth of its instantiation chain; a chain that keeps
   * producing new instances trips the runaway guard.
   */
  /** Check every queued monomorphized body (called by `checkModule`). */
  processPendingInstances(): void {
    // Head-cursor FIFO instead of `shift()`: every shift renumbers the whole
    // tail, which made draining I queued instances O(I^2). Checking a body
    // appends new instances to this same array, so the cursor simply keeps
    // reading until it reaches the live length; semantics are unchanged.
    // The drain is re-entrant: checking a body can meet a slice-returning
    // generic call whose owner set the call-site law drains for (see
    // `recordSliceCallResult`), so a nested `processPendingInstances` runs
    // while this frame is suspended inside `checkFnBody`. Each entry carries
    // its own `checking`/`checked` marks: the nested drain skips the body
    // that is on the stack right now (it cannot be checked twice, and its
    // owner set stays unresolved — the caller's sound over-approximation
    // handles that) and any body already finished, then walks on to the
    // entries ahead. Only the outermost drain clears the queue, so the
    // nested frame never drops entries the suspended outer frame still owns.
    this.pendingDrainDepth++;
    try {
      let head = 0;
      while (head < this.pendingInstances.length) {
        const instance = this.pendingInstances[head++]!;
        if (instance.checking === true || instance.checked === true) continue;
        if (instance.depth > Checker.MAX_INSTANTIATION_DEPTH) {
          this.error(
            `generic instantiation depth limit (${Checker.MAX_INSTANTIATION_DEPTH}) exceeded while instantiating '${instance.mangled}'; a generic type or function recurses without converging`,
            instance.decl.nameSpan,
            "E0227",
          );
          instance.checked = true;
          continue;
        }
        instance.checking = true;
        const prevBindings = this.typeBindings;
        const prevConstBindings = this.constBindings;
        const prevSelf = this.currentSelfType;
        const prevParamBounds = this.instanceParamBounds;
        const prevBounds = this.activeBounds;
        this.typeBindings = instance.bindings;
        this.constBindings = instance.constBindings;
        this.currentSelfType = instance.selfType;
        this.instanceParamBounds = instance.paramBounds;
        // The body's type positions resolve against the declaration's own
        // bounds (a projection `T.Item` reads the traits bounding `T`). An
        // impl-materialized method joins its OWNER's merged bounds (the
        // declaration's and the impl block's): inside the block the parameter
        // carries every bound, and a projection spelled outside any bare
        // parameter still resolves.
        this.activeBounds =
          instance.ownerBounds !== undefined && instance.ownerBounds.length > 0
            ? [...instance.ownerBounds, ...(instance.decl.typeParamBounds ?? [])]
            : instance.decl.typeParamBounds;
        this.instanceDepth = instance.depth;
        try {
          this.checkFnBody(instance.decl, this.functions.get(instance.mangled)!);
        } finally {
          instance.checking = false;
          instance.checked = true;
          this.instanceDepth = 0;
          this.typeBindings = prevBindings;
          this.constBindings = prevConstBindings;
          this.currentSelfType = prevSelf;
          this.instanceParamBounds = prevParamBounds;
          this.activeBounds = prevBounds;
        }
      }
    } finally {
      this.pendingDrainDepth--;
      if (this.pendingDrainDepth === 0) {
        this.pendingInstances = []; // fully drained; release the consumed entries
      }
    }
  }

  /**
   * Type-check a call to a generic function, inferring the type parameters
   * from the argument expressions (this release has no explicit type
   * arguments). Inference is structural per argument: the declared parameter
   * type is matched against the argument's concrete type, binding parameters
   * as they are met.
   */
  checkGenericFnCall(expr: CallExpr, decl: FnDecl, _expected: RhoType | undefined): RhoType {
    // The written argument list resolves in the CALLER's scope first (a
    // const-argument projection `T.TAG` names the caller's bounds — the
    // tag-dispatch law's const-argument position), then the call's signature
    // resolution (argument expectations, the partial slot resolutions) reads
    // the declaration's own bounds — a projection `T.Item` on a bounded
    // parameter answers through them.
    return this.checkGenericFnCallInner(expr, decl, _expected);
  }

  checkGenericFnCallInner(expr: CallExpr, decl: FnDecl, _expected: RhoType | undefined): RhoType {
    const paramNames = decl.typeParams!;
    // The declaration's const parameters: never inferred, only pinned.
    const constNames = this.constParamNameSet(decl);
    // The written argument list resolves in the caller's scope (the bounds
    // the caller's declaration carries — activeBounds here is untouched);
    // the callee's own bounds take over for the signature resolution after.
    const slots =
      expr.typeArgs !== undefined
        ? this.resolveTypeArgSlots(decl, expr.typeArgs, this.typeArgsSpan(expr), `the type arguments of '${decl.name}'`)
        : undefined;
    const prevBounds = this.activeBounds;
    this.activeBounds = decl.typeParamBounds;
    try {
      return this.checkGenericFnCallAfterSlots(expr, decl, _expected, slots);
    } finally {
      this.activeBounds = prevBounds;
    }
  }

  checkGenericFnCallAfterSlots(
    expr: CallExpr,
    decl: FnDecl,
    _expected: RhoType | undefined,
    slots: { args: RhoType[]; constArgs: (ConstArgValue | undefined)[] } | undefined,
  ): RhoType {
    const paramNames = decl.typeParams!;
    const constNames = this.constParamNameSet(decl);
    // The inference valves only read the TYPE parameters: a const parameter
    // is never inferred (its valve is the const one below), so it never
    // enters this map as an unbound row.
    const bindings = new Map<string, RhoType | undefined>(
      paramNames.filter((p) => !constNames.has(p)).map((p) => [p, undefined]),
    );

    // Explicit type arguments pin their parameters up front (`id[i32](5)`).
    // The list maps positionally onto the declaration's type parameters and
    // may be a PREFIX of them: a pinned head, an inferred tail
    // (`store[i64](0, 5)` pins T and lets U ride the argument). A longer list
    // than the declaration takes is the E0226 arity refusal. Every written
    // argument must resolve as a type (the ordinary resolver's voices apply),
    // and the pinned bindings steer the argument check — a parameter type
    // mentioning only pinned parameters resolves concretely, so literal
    // adaptation runs against the pinned type. The unpinned tail keeps
    // the ordinary inference from the arguments; the caller's expectation still
    // never binds anything.
    let pinned: Set<string> | undefined;
    // The call's const pins, filled by the explicit argument list only: a
    // constant is never inferred from a runtime value, so every `const`
    // parameter must be spelled here (a constant expression of its declared
    // scalar type). The fold reads this map as it grows, so a later
    // argument's expectation (`xs: [f64; N]` with `sumTo[N]`'s `N` pinned
    // first) resolves concretely.
    const constPins = new Map<string, ConstArgValue>();
    // The inference context the const descent reads: which of the
    // declaration's parameters are `const`, and the pins so far.
    const constCtx = { names: constNames, pins: constPins };
    if (expr.typeArgs !== undefined) {
      if (expr.typeArgs.length > paramNames.length) {
        this.error(
          `function '${decl.name}' expects ${paramNames.length} type argument(s), found ${expr.typeArgs.length}`,
          expr.typeArgs
            .map((te) => te.span)
            .reduce((acc, s) => mergeSpans(acc, s)),
          "E0226",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      // The slots resolved in the caller's scope (see the caller of this
      // function); a failed resolution stops the call here.
      if (slots === undefined) {
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      pinned = new Set<string>();
      for (let i = 0; i < slots.args.length; i++) {
        const p = paramNames[i]!;
        const c = slots.constArgs[i];
        if (c !== undefined) {
          constPins.set(p, c);
          pinned!.add(p);
          continue;
        }
        bindings.set(p, slots.args[i]!);
        pinned!.add(p);
      }
    }

    // Trailing defaults fill at the call site (the same law a plain call
    // lives by): the omitted slots take fresh clones of the declaration's
    // default expressions, checked with the instantiated parameter types
    // below, and recorded for the lowerer. A default never mentions a type
    // parameter (the declaration law refuses that), but its PARAMETER's type
    // may: the clones sit after the written arguments in the loop, so the
    // bindings the written arguments pinned resolve their expectations.
    const genericRequired = Checker.requiredArgCount(decl.params);
    if (expr.args.length < genericRequired || expr.args.length > decl.params.length) {
      const firstDefault = decl.params.findIndex((p) => p.defaultValue !== undefined);
      this.error(
        firstDefault >= 0
          ? `function '${decl.name}' expects between ${firstDefault} and ${decl.params.length} argument(s), found ${expr.args.length} — the trailing parameters with '= expr' defaults may be omitted`
          : `function '${decl.name}' expects ${decl.params.length} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0224",
      );
    }
    let genericFills: Expr[] | undefined;
    if (
      expr.args.length >= genericRequired &&
      expr.args.length < decl.params.length
    ) {
      genericFills = Checker.trailingDefaultFills(decl.params, expr.args.length);
      if (genericFills !== undefined) this.defaultArgs.set(expr, genericFills);
    }
    const allArgs = genericFills !== undefined ? [...expr.args, ...genericFills] : expr.args;

    const unpinnedNames =
      pinned === undefined ? paramNames : paramNames.filter((p) => !pinned!.has(p));
    // Arguments check in two passes so a light closure's parameter types can
    // come from the generic scheme. First every argument EXCEPT a light
    // closure sitting at a type-param-mentioning parameter: those arguments'
    // own types are what bind the parameters (iter.map's array pins T), and
    // they must be checked before the closures can read a substituted
    // parameter type. Then the deferred light closures, in argument order:
    // the declared fn parameter type, with the bindings so far substituted,
    // becomes the closure's expected fn type (`(T) -> U` reads `(i32) -> ?`),
    // and the closure's inferred return binds the still-open parameter (U).
    const deferred: number[] = [];
    // The argument expression that pinned each type parameter (scalar
    // binders only): the widening join reads it to convert the narrower
    // argument when a later, wider one lifts the binding.
    const binders = new Map<string, { expr: Expr; type: RhoType }>();
    // A slice-returning generic door's argument reads are observing reads
    // (the same law the plain call path wraps): the door takes the owner
    // binding without moving or freeing it, so a binding already rooted at
    // an outer scope's view may root this call's view too — a loop body is
    // a scope per iteration. The decl's return annotation names the slice
    // before inference runs.
    const sliceReturnCall = decl.returnType !== undefined && typeExprMentionsAny(decl.returnType, ["Slice"]);
    if (sliceReturnCall) this.sliceOwnerReadDepth++;
    for (let i = 0; i < allArgs.length; i++) {
      const arg = allArgs[i]!;
      const paramDecl = decl.params[i];
      const te = paramDecl?.type;
      const mentions = te !== undefined && typeExprMentionsAny(te, paramNames);
      // An empty collection literal — or the type-less constructor sugar
      // call — defers like the light closure: context-free it names no
      // element type (E0227), and a later argument binds the parameter the
      // real check reads.
      const typelessCollection =
        (arg.kind === "ArrayLitExpr" && arg.elems.length === 0) ||
        (arg.kind === "MapLitExpr" && arg.entries.length === 0) ||
        isTypelessCollectionCtor(arg);
      if (mentions && ((arg.kind === "ClosureExpr" && arg.light !== undefined) || typelessCollection)) {
        // Deferred even when the parameters are not resolvable yet: a later
        // non-closure argument may still bind what this closure needs (the
        // array may follow the closure), and phase two answers honestly
        // (E0225, the inference wall) when nothing ever binds it.
        deferred.push(i);
        continue;
      }
      // A parameter type that mentions a type parameter cannot drive literal
      // adaptation unless every parameter it mentions is pinned by the
      // explicit type arguments (then the type resolves concretely); an
      // unpinned mention checks the argument without an expectation first,
      // and its inferred type is what binds the parameter.
      let expectation: RhoType | undefined;
      if (te !== undefined && !typeExprMentionsAny(te, unpinnedNames)) {
        // Resolve against this call's bindings (the pinned parameters and
        // const pins): the same save/restore dance every instantiation site
        // uses, so a nested outer binding stays visible and the resolution
        // cannot leak.
        const prevBindings = this.typeBindings;
        const prevConstBindings = this.constBindings;
        this.typeBindings = bindings as Map<string, RhoType>;
        if (constPins.size > 0) this.constBindings = constPins;
        try {
          expectation = this.resolveTypeExpr(te);
        } finally {
          this.typeBindings = prevBindings;
          this.constBindings = prevConstBindings;
        }
      }
      const argType = this.checkExpr(arg, expectation);
      if (te !== undefined) {
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${decl.name}'`, pinned, arg, binders, constCtx);
      } else {
        this.checkExpr(arg, undefined);
      }
    }
    for (let i = decl.params.length; i < allArgs.length; i++) {
      this.checkExpr(allArgs[i]!, undefined);
    }

    for (const i of deferred) {
      const arg = expr.args[i]!;
      const te = decl.params[i]!.type!;
      if (arg.kind !== "ClosureExpr") {
        // The deferred empty literal or type-less constructor reads the
        // substituted parameter type whole (a bound T names its element
        // type; an unbound one leaves the ordinary E0227, and the
        // cannot-infer valve right after names the valve).
        const argType = this.checkExpr(arg, this.resolveTypeExprPartial(te, bindings, constPins));
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${decl.name}'`, undefined, arg, binders, constCtx);
        continue;
      }
      // The parameters-only expectation (`ret` the error marker): the closure
      // body infers its own type, and the answer binds the open parameter —
      // exactly the argument-inference contract, fed by the closure instead
      // of a concrete type.
      const argType = this.checkExpr(arg, this.partialFnExpected(te, bindings));
      this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${decl.name}'`, undefined, arg, binders, constCtx);
    }
    if (sliceReturnCall) this.sliceOwnerReadDepth--;

    for (const [name, bound] of bindings) {
      if (bound === undefined) {
        // A parameter no argument and no explicit type argument reached: with
        // explicit type arguments on the surface, the refusal names the valve.
        this.error(
          `cannot infer type parameter '${name}' at this call; pass it explicitly — write '${decl.name}[${paramNames.join(", ")}](...)' — or annotate the arguments`,
          expr.span,
          "E0225",
        );
        bindings.set(name, this.ctx.i32);
      }
    }
    // A const parameter the call never pinned: a constant is a value the
    // call must spell — nothing runtime can infer it.
    for (const name of constCtx.names) {
      if (!constPins.has(name)) {
        const c = decl.constParams?.find((p) => p.name === name);
        const scalar = c !== undefined ? typeName(this.resolveTypeExpr(c.type)) : "i32";
        this.error(
          `const parameter '${name}' has no argument at this call — a constant is never inferred: pass it in the list, '${decl.name}[..., ${name}: ${scalar}, ...](...)' spells the shape (write the value, not the parameter)`,
          expr.span,
          "E0225",
        );
        constPins.set(name, { type: this.ctx.i32, value: 0 });
      }
    }

    // Every bound is re-checked at each instantiation: the concrete argument
    // must have an impl of every trait the parameter is bounded by. A failed
    // bound stops the call here — the instance is not formed, so its body
    // adds no cascading errors.
    const beforeBounds = this.diagnostics.length;
    this.checkBoundsSatisfied(decl.typeParamBounds, bindings as Map<string, RhoType>, expr.span, decl.name);
    if (this.diagnostics.length > beforeBounds) {
      return { kind: "error" };
    }

    const sig = this.instantiateGenericFn(decl, bindings as Map<string, RhoType>, this.instanceDepth + 1, constPins);
    this.genericCalls.set(expr, sig.name);
    // The caller's half of the slice-return law reads the instance's
    // signature exactly like a plain call's: the instance body is still
    // queued (it checks after every module body), so the law falls back to
    // the owner-CAPABLE parameters — heap- or slice-typed, the only shapes a
    // view can root at — and the temporary-owner refusal fires here too. The
    // diagnostic spells the WRITTEN name (`decl.name`), never the mangled
    // instance the call resolved to.
    this.recordSliceCallResult(expr, sig, allArgs, decl.name);
    // Inference-only release: the caller's expectation does not pick instances.
    return sig.returnType;
  }

  /**
   * Structural inference: match declared type expression `te` (which may
   * mention type parameters) against the concrete `actual`, binding parameters
   * in `bindings`. Unification is per-kind: Array[T] against Array[string]
   * binds T=string; a parameter met with two different types is an error.
   */
  inferFromArg(
    te: TypeExpr,
    actual: RhoType | undefined,
    bindings: Map<string, RhoType | undefined>,
    span: Span,
    what: string,
    pinned?: ReadonlySet<string>,
    expr?: Expr,
    binders?: Map<string, { expr: Expr; type: RhoType }>,
    constCtx?: { names: ReadonlySet<string>; pins: Map<string, ConstArgValue> },
  ): void {
    if (actual === undefined || actual.kind === "error") return;
    if (te.kind === "ErrorType" || te.kind === "UnitType") {
      if (te.kind === "UnitType") this.unify(actual, this.ctx.unit, span, what);
      return;
    }
    // The generic-shape mismatch voice (`te` names the expected generic).
    const mismatch = (): void => {
      const spelled = te.kind === "NamedType" ? te.name : "<type>";
      this.error(`${what}: expected '${spelled}[...]', found '${typeName(actual)}'`, span, "E0225");
    };

    // A function type: descend into params and the return type so a generic
    // callback parameter like `f: (T) -> i32` still binds T from the argument.
    if (te.kind === "FnTypeExpr") {
      if (actual.kind !== "fn") {
        // Only resolve the declared type when it mentions no type parameter:
        // an unbound parameter cannot be resolved outside an instantiation.
        for (const name of bindings.keys()) {
          if (typeExprMentions(te, name)) return;
        }
        this.unify(actual, this.resolveTypeExpr(te), span, what);
        return;
      }
      const count = Math.min(te.params.length, actual.params.length);
      for (let i = 0; i < count; i++) {
        this.inferFromArg(te.params[i]!, actual.params[i], bindings, span, what, pinned, undefined, binders, constCtx);
      }
      this.inferFromArg(te.ret, actual.ret, bindings, span, what, pinned, undefined, binders, constCtx);
      return;
    }
    // A trait object type mentions no type parameters (traits cannot be
    // generic here); ordinary equality applies.
    if (te.kind === "DynTypeExpr") {
      this.unify(actual, this.resolveTypeExpr(te), span, what);
      return;
    }
    // A tuple type: descend into the elements so a generic annotation like
    // `p: (T, i32)` still binds T from the argument's tuple elements.
    if (te.kind === "TupleTypeExpr") {
      if (!(actual.kind === "struct" && actual.def.isTuple)) {
        // Only resolve when it mentions no type parameter (unbound type
        // parameters cannot resolve outside an instantiation).
        for (const name of bindings.keys()) {
          if (typeExprMentions(te, name)) return;
        }
        this.unify(actual, this.resolveTypeExpr(te), span, what);
        return;
      }
      const count = Math.min(te.elems.length, actual.def.fields.length);
      for (let i = 0; i < count; i++) {
        this.inferFromArg(te.elems[i]!, actual.def.fields[i]!.type, bindings, span, what, pinned, undefined, binders, constCtx);
      }
      return;
    }
    // A fixed-array type: descend into the element so a generic annotation
    // like `a: [T; 3]` still binds T from the argument's element type (the
    // length is part of the annotation, so it must match too).
    if (te.kind === "ArrayTypeExpr") {
      // The length is part of the annotation — except a length written as a
      // constant expression (`[f64; N]` over a `const N: i32` parameter):
      // a const slot never infers from a runtime value (the const-argument
      // law), so the length comparison skips there and the const parameter
      // the expression names binds only from the call's explicit arguments.
      const fa = actual.kind === "struct" ? actual.def.fixArray : undefined;
      if (te.lengthExpr === undefined && !(fa !== undefined && fa.n === te.length)) {
        // Only resolve when it mentions no type parameter (unbound type
        // parameters cannot resolve outside an instantiation).
        for (const name of bindings.keys()) {
          if (typeExprMentions(te, name)) return;
        }
        this.unify(actual, this.resolveTypeExpr(te), span, what);
        return;
      }
      if (fa === undefined) return mismatch();
      this.inferFromArg(te.elem, fa.elem, bindings, span, what, pinned, undefined, binders, constCtx);
      return;
    }
    // A constant expression written at a type-argument slot: it names a
    // value, never a type a runtime argument can bind — the const-argument
    // law pins it explicitly at every call site, so inference has nothing
    // to answer here.
    if (te.kind === "ConstArgTypeExpr") return;
    // A type parameter: bind it, or check it stays consistent — through the
    // lossless widening when one candidate joins the other (the widening the
    // language already applies at call boundaries; a generic call is one).
    // The join pins the WIDER type and records the conversion on the
    // narrower argument's own expression, so the lowering emits it where the
    // value flows. Only a DIRECT scalar argument can be re-widened after the
    // fact: a structurally bound parameter (an `Array[T]` element, a closure
    // return) has no expression to convert — and an `Array[byte]` argument
    // under a later `i32` join would need an element copy, not a widening —
    // so those keep the conflict error.
    if (te.typeArgs.length === 0 && bindings.has(te.name)) {
      const bound = bindings.get(te.name);
      if (bound === undefined) {
        bindings.set(te.name, actual);
        if (binders !== undefined && expr !== undefined) {
          binders.set(te.name, { expr, type: actual });
        }
        return;
      }
      if (!typesEqual(bound, actual)) {
        if (pinned === undefined || !pinned.has(te.name)) {
          const up = wideningTarget(actual, bound);
          if (up !== undefined && expr !== undefined && actual.kind === "prim") {
            // The current argument widens into the binding already pinned
            // (wider) by an earlier argument.
            this.recordWidening(expr, actual, up);
            return;
          }
          const lift = wideningTarget(bound, actual);
          if (lift !== undefined && actual.kind === "prim" && bound.kind === "prim") {
            const prev = binders?.get(te.name);
            if (prev !== undefined && prev.type.kind === "prim") {
              // The earlier scalar binder widens into the current (wider)
              // type: the binding lifts, the earlier argument converts. The
              // current argument needs no conversion — its own type IS the
              // new binding (a scalar with its expression at hand, or the
              // structurally carried type an `Array[T]` descent named).
              bindings.set(te.name, actual);
              this.recordWidening(prev.expr, prev.type, lift);
              if (expr !== undefined) binders!.set(te.name, { expr, type: actual });
              else binders!.delete(te.name);
              return;
            }
          }
        }
        this.error(
          pinned !== undefined && pinned.has(te.name)
            ? `type parameter '${te.name}' is pinned to '${typeName(bound)}' by the explicit type arguments, but ${what} gives '${typeName(actual)}'`
            : `type parameter '${te.name}' cannot be both '${typeName(bound)}' and '${typeName(actual)}'`,
          span,
          "E0225",
        );
      }
      return;
    }
    if (te.typeArgs.length === 0) {
      // Concrete declared type: ordinary equality — a projection slot
      // (`T.Store`) resolves against the call's made bindings first, the
      // head's concrete argument read under the declaration's own bounds
      // (already active here), exactly the descent answer.
      const dot = te.name.indexOf(".");
      if (
        te.kind === "NamedType" &&
        dot > 0 &&
        bindings.has(te.name.slice(0, dot)) &&
        bindings.get(te.name.slice(0, dot)) !== undefined
      ) {
        const made = new Map<string, RhoType>();
        for (const [k, v] of bindings) {
          if (v !== undefined) made.set(k, v);
        }
        const prev = this.typeBindings;
        this.typeBindings = made;
        try {
          this.unify(actual, this.resolveTypeExpr(te), span, what);
        } finally {
          this.typeBindings = prev;
        }
        return;
      }
      this.unify(actual, this.resolveTypeExpr(te), span, what);
      return;
    }

    // Structural descent for the built-in generic shapes.
    if (te.name === "Array" && te.typeArgs.length === 1) {
      if (actual.kind !== "array") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.elem, bindings, span, what, pinned, undefined, binders);
      return;
    }
    if (te.name === "Slice" && te.typeArgs.length === 1) {
      // The view's element rides the anonymous group's marker; descent binds
      // T from the argument slice's element (`first(v: Slice[T])` over a
      // Slice[i32] binds T = i32).
      if (!(actual.kind === "struct" && actual.def.slice !== undefined)) return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.def.slice.elem, bindings, span, what, pinned, undefined, binders);
      return;
    }
    if (te.name === "Set" && te.typeArgs.length === 1) {
      if (actual.kind !== "set") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.elem, bindings, span, what, pinned, undefined, binders);
      return;
    }
    if (te.name === "Weak" && te.typeArgs.length === 1) {
      if (actual.kind !== "weak") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.inner, bindings, span, what, pinned, undefined, binders);
      return;
    }
    if (te.name === "Map" && te.typeArgs.length === 2) {
      if (actual.kind !== "map") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.key, bindings, span, what, pinned, undefined, binders);
      this.inferFromArg(te.typeArgs[1]!, actual.val, bindings, span, what, pinned, undefined, binders);
      return;
    }
    if ((te.name === "Option" || te.name === "Result") && actual.kind === "enum") {
      const innerCount = te.name === "Option" ? 1 : 2;
      if (actual.def.genericBase !== te.name || (actual.def.typeArgs?.length ?? 0) !== innerCount) {
        return mismatch();
      }
      te.typeArgs.forEach((argTe, i) => {
        this.inferFromArg(argTe, actual.def.typeArgs![i]!, bindings, span, what, pinned, undefined, binders);
      });
      return;
    }
    // A user-generic struct/enum declared type: descend into the concrete
    // instantiation's recorded type arguments — the const positions reading
    // the recorded constants and pinning (or conflicting with) the const
    // parameters the written type names. The conflict is where the
    // dimensions-law refusal fires: `mul(mat33, mat23)` descends `Mat[C,
    // K]` against `Mat[2, 3]` with C already pinned 3, and the mismatch
    // names both values.
    const genericDecl = this.genericStructs.get(te.name) ?? this.genericEnums.get(te.name);
    if (genericDecl !== undefined) {
      if (te.typeArgs.length !== genericDecl.typeParams!.length) return mismatch();
      if (actual.kind !== "struct" && actual.kind !== "enum") return mismatch();
      if (actual.def.genericBase !== te.name) {
        this.error(
          `${what}: expected an instantiation of '${te.name}', found '${typeName(actual)}'`,
          span,
          "E0225",
        );
        return;
      }
      const constNames = constCtx?.names ?? this.constParamNameSet(genericDecl);
      te.typeArgs.forEach((argTe, i) => {
        const constParam = genericDecl.constParams?.find((c) => c.name === genericDecl.typeParams![i]);
        if (constParam !== undefined && constCtx !== undefined) {
          const recorded = actual.def.constArgs?.[i];
          if (recorded === undefined) return;
          // A FIXED const slot in the written type (`a: Mat[3, C]`): fold
          // the written constant under the declaration's declared scalar
          // type and hold the argument to it.
          if (argTe.kind === "ConstArgTypeExpr") {
            const scalar = this.constParamScalarType(constParam.type, argTe.span, te.name);
            if (scalar === undefined) return;
            const wanted = this.foldConstArgExpr(argTe.expr, scalar, argTe.span, what);
            if (wanted !== undefined && constArgText(wanted) !== constArgText(recorded)) {
              this.error(
                `${what}: expected '${te.name}[${te.typeArgs.map((t) => (t.kind === "ConstArgTypeExpr" ? constArgText(wanted!) : "...")).join(", ")}]' at this position, found '${actual.def.name}' — the constant is part of the type`,
                span,
                "E0225",
              );
              return;
            }
            return;
          }
          // A const PARAMETER named at the slot (`Mat[C, K]`): bind it from
          // the argument's recorded constant, or refuse the conflict naming
          // both values — the dimensions, spelled.
          if (argTe.kind === "NamedType" && argTe.typeArgs.length === 0 && constNames.has(argTe.name)) {

            const name = argTe.name;
            const bound = constCtx.pins.get(name);
            if (bound === undefined) {
              constCtx.pins.set(name, recorded);
              return;
            }
            if (constArgText(bound) !== constArgText(recorded)) {
              this.error(
                `const parameter '${name}' cannot be both ${constArgText(bound)} and ${constArgText(recorded)} — the instantiation '${actual.def.name}' disagrees with what an earlier argument pinned`,
                span,
                "E0225",
              );
              return;
            }
            return;
          }
          // A plain type parameter named at a CONST slot (`fn mul[R](a:
          // Mat[R, C])` with R an ordinary type parameter): a dimension is
          // a value, not a type — the declaration spells the const head.
          if (argTe.kind === "NamedType" && argTe.typeArgs.length === 0 && !constNames.has(argTe.name)) {
            this.error(
              `'${argTe.name}' fills a const slot of '${te.name}' but is an ordinary type parameter of the declaration — a dimension is a value, not a type: declare it 'const ${argTe.name}: i32' on the declaration to take the constant (E0212)`,
              argTe.span,
              "E0212",
            );
            return;
          }
          return;
        }
        this.inferFromArg(argTe, actual.def.typeArgs![i]!, bindings, span, what, pinned, undefined, binders, constCtx);
      });
      return;
    }
    // Concrete declared generic shape (built-in with concrete args).
    this.unify(actual, this.resolveTypeExpr(te), span, what);
  }

  /**
   * The parameters-only fn expectation a generic call hands a deferred light
   * closure argument (see `checkGenericFnCall`). The declared parameter type
   * must be a fn type; each of ITS parameter slots resolves against the
   * bindings the call's other arguments have made so far. The return slot
   * resolves the same way, and an unbound return becomes the error-type
   * marker `checkLightClosure` reads as "the body decides" — `iter.map`'s
   * `(T) -> U` with T pinned reads `(i32) -> ?`, and the closure's body
   * binds U. Undefined answers "the closure's parameters cannot be decided
   * here" (a parameter slot still mentions an unbound parameter, or the
   * parameter is no fn type at all): the caller checks the closure without
   * an expectation and the honest E0225 wall fires.
   */
  partialFnExpected(
    te: TypeExpr,
    bindings: Map<string, RhoType | undefined>,
  ): RhoType | undefined {
    if (te.kind !== "FnTypeExpr") return undefined;
    const params: RhoType[] = [];
    for (const p of te.params) {
      const t = this.resolveTypeExprPartial(p, bindings);
      if (t === undefined) return undefined;
      params.push(t);
    }
    const ret = this.resolveTypeExprPartial(te.ret, bindings);
    return { kind: "fn", params, ret: ret ?? { kind: "error" } };
  }

  /**
   * Resolve a type expression against a call's PARTIAL bindings: a bound
   * type parameter answers with its binding, an unbound one answers
   * undefined (the slot is not decidable yet), and every other name is
   * concrete (validated where the declaration was checked). Composite types
   * resolve slot-wise; once every slot answers, the whole resolves through
   * the ordinary path so the instantiation interns exactly like any other
   * site's (`Array[T]` with T=i32 yields the same interned `Array[i32]`).
   */
  resolveTypeExprPartial(
    te: TypeExpr,
    bindings: Map<string, RhoType | undefined>,
    constBindings?: Map<string, ConstArgValue>,
  ): RhoType | undefined {
    if (te.kind === "NamedType" && te.typeArgs.length === 0) {
      if (bindings.has(te.name)) return bindings.get(te.name) ?? undefined;
      // A projection slot (`T.Store` inside `Array[T.Store]`): the head is a
      // parameter the call's bindings carry, so the slot resolves against
      // the made bindings — the head's concrete argument plus the bounds the
      // declaration gives it. An unbound head leaves the slot undecided,
      // exactly the unbound-parameter answer.
      const dot = te.name.indexOf(".");
      if (dot > 0) {
        const head = te.name.slice(0, dot);
        if (bindings.has(head)) {
          if (bindings.get(head) === undefined) return undefined;
          const made = new Map<string, RhoType>();
          for (const [k, v] of bindings) {
            if (v !== undefined) made.set(k, v);
          }
          const prev = this.typeBindings;
          this.typeBindings = made;
          try {
            const whole = this.resolveTypeExpr(te);
            return whole.kind === "error" ? undefined : whole;
          } finally {
            this.typeBindings = prev;
          }
        }
      }
      return this.resolveTypeExpr(te);
    }
    if (te.kind === "UnitType" || te.kind === "DynTypeExpr" || te.kind === "ErrorType") {
      return this.resolveTypeExpr(te);
    }
    // A constant expression at a type-argument slot leaves the whole type
    // undecided here: the partial walk answers types only, and the const
    // slot's value law runs at the whole resolution (where the call's pins
    // are visible).
    if (te.kind === "ConstArgTypeExpr") return undefined;
    // Composite: FnTypeExpr, TupleTypeExpr, ArrayTypeExpr, and NamedType with
    // type arguments. Every slot must resolve; any unbound parameter inside
    // leaves the whole type undecided.
    const slots: TypeExpr[] =
      te.kind === "FnTypeExpr"
        ? [...te.params, te.ret]
        : te.kind === "TupleTypeExpr"
          ? [...te.elems]
          : te.kind === "ArrayTypeExpr"
            ? [te.elem]
            : [...te.typeArgs];
    const resolved: RhoType[] = [];
    for (const slot of slots) {
      const t = this.resolveTypeExprPartial(slot, bindings);
      if (t === undefined) return undefined;
      resolved.push(t);
    }
    // All slots concrete: the ordinary resolver needs no unbound name to
    // answer, so a temporary bindings view of only the made bindings resolves
    // (and validates) the whole shape exactly like a concrete annotation.
    const prev = this.typeBindings;
    const prevConst = this.constBindings;
    this.typeBindings = new Map(
      [...bindings].filter((entry): entry is [string, RhoType] => entry[1] !== undefined),
    );
    if (constBindings !== undefined && constBindings.size > 0) this.constBindings = constBindings;
    try {
      const whole = this.resolveTypeExpr(te);
      return whole.kind === "error" ? undefined : whole;
    } finally {
      this.typeBindings = prev;
      this.constBindings = prevConst;
    }
  }

  /**
   * The concrete parameter list a fn or extern signature carries: duplicate
   * names rejected, every type resolved. Shared by both declaration paths.
   */
  collectParamSignatures(params: Param[]): FnSignature["params"] {
    const seen = new Set<string>();
    const out: FnSignature["params"] = [];
    for (const param of params) {
      if (seen.has(param.name)) {
        this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
        continue;
      }
      seen.add(param.name);
      // The variadic parameter's written type is the ELEMENT; the signature
      // (and the callee's whole body view) carries the gathered
      // `Array[elem]` — the call site builds that array from the arguments
      // beyond the fixed prefix.
      let type = this.resolveTypeExpr(param.type);
      if (param.variadic === true && type.kind !== "error") {
        type = { kind: "array", elem: type };
      }
      out.push({
        name: param.name,
        type,
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      });
    }
    return out;
  }

  /**
   * Register one `extern` declaration as a module-scope function whose
   * signature carries the wasm import pair (`sig.extern`). Nothing is put in
   * `fnDecls`: the declaration has no body to check or lower, so a name that
   * resolves here never enters the body-checking or function-lowering loops —
   * its calls lower to the import by name.
   *
   * The name lives in the same table the plain functions use, so collisions
   * (extern vs extern, extern vs fn) report the same "already defined" the
   * fn-vs-fn case does, and shadowing behaves like any top-level function:
   * locals shadow it, imported modules see only their own qualified names.
   */
  collectExternSignature(decl: ExternDecl, ordinal: number): void {
    if (decl.optional === true) this.optionalExternsDeclared = true;
    // The host-surface gate (E0302): a preview1 declaration IS the import
    // need — the declared function rides the module's import section when
    // reachable — so a declaration whose seam tier the build's `[host]
    // wasi` setting withholds refuses here, naming the setting. The tier
    // derives from the WASM field name (`wasmName`, the plain declared
    // name preview1 binds by — the merged mangled name prefixes imported
    // modules' rho names, and the import section keeps the plain one), the
    // same derivation the capability recording applies. The two std seam
    // units (std/stream's fd_read/fd_write, std/fs's file functions)
    // declare preview1 and nowhere else; a user declaration of the same
    // functions is the same need and refuses the same way.
    if (decl.module === "wasi_snapshot_preview1") {
      const wasmName = decl.wasmName ?? decl.name;
      const tier = wasiTierForFunction(wasmName);
      if (tier !== undefined) {
        this.refuseWasiNeed(tier, wasmName, `extern '${decl.name}'`, decl.nameSpan, "drop the declaration");
      }
    }
    // An extern cannot join an overload set, from either side: it imports one
    // fixed host function, so same-named functions have nothing to dispatch
    // between. (The fn-arrives-over-extern side is reported where the fn
    // joins; both spellings name the extern.)
    if (
      this.overloadSets.has(decl.name) ||
      (this.functions.has(decl.name) && this.functions.get(decl.name)!.extern === undefined)
    ) {
      this.error(
        `extern '${decl.name}' cannot join an overload set: an extern imports a single fixed host function, so same-named functions cannot overload it`,
        decl.nameSpan,
        "E0224",
      );
      return;
    }
    if (this.functions.has(decl.name) || this.genericFns.has(decl.name)) {
      this.error(`function '${decl.name}' is already defined`, decl.nameSpan);
      return;
    }
    if (decl.name.startsWith("rho_")) {
      this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
      return;
    }
    if (RESERVED_FUNCTION_NAMES.has(decl.name)) {
      this.error(
        externRestriction(
          decl.name,
          "collides with a name the module itself defines (main, _start, __rho_live_objects, __rho_trap_leaked, the __rho_stats_* getters); pick another",
        ),
        decl.nameSpan,
        "E0237",
      );
      return;
    }
    // Type parameters are parsed for recovery, never accepted: the calls
    // monomorphize per call site, and a host import has no per-instantiation
    // function to call. Nothing is registered, so each call site's plain
    // "undefined function" follows the one pointed error.
    if (this.isGenericDecl(decl.typeParams)) {
      this.error(
        externRestriction(
          decl.name,
          "must not take type parameters — a generic extern has no host function to monomorphize to",
        ),
        decl.nameSpan,
        "E0237",
      );
      return;
    }

    // A host import has a fixed signature: the variadic parameter is the
    // direct-call law's, so an extern never carries one.
    this.refuseVariadicCarrier(decl.params, "an extern", decl.nameSpan, "E0237");
    const params = this.collectParamSignatures(decl.params);

    // The `throws` mark's laws, before anything registers. (1) The optional
    // dispatch runs INSIDE the module — call_indirect through the exported
    // rho_optional table — so a host exception unwinds the wasm frames with
    // no JavaScript boundary anywhere to catch at: the mark on an optional
    // extern has no machinery to attach to and refuses by name. (2) The
    // wrap is the mark's own doing: a source-declared Result return would
    // be wrapped AGAIN (Result[Result[T, E], JsError]), a shape no boundary
    // mapping answers, so the double wrap refuses by name.
    const declaredReturnType = decl.returnType
      ? this.resolveTypeExpr(decl.returnType)
      : this.ctx.unit;
    if (decl.throws === true) {
      if (decl.optional === true) {
        this.error(
          externRestriction(
            decl.name,
            "cannot be both 'optional' and 'throws' — an optional extern dispatches through the module's exported rho_optional table inside the module, so a host exception has no boundary to catch at; drop one of the two marks",
          ),
          decl.nameSpan,
          "E0246",
        );
        return;
      }
      if (declaredReturnType.kind === "enum" && declaredReturnType.def.genericBase === "Result") {
        this.error(
          externRestriction(
            decl.name,
            `already returns '${typeName(declaredReturnType)}' — the 'throws' mark wraps the declared return into Result[T, JsError] itself, so a Result return would be wrapped twice; declare the plain Ok type (-> ${typeName(
              declaredReturnType.def.typeArgs?.[0] ?? this.ctx.unit,
            )}) and let the mark add the Result`,
          ),
          decl.returnType?.span ?? decl.nameSpan,
          "E0245",
        );
        return;
      }
    // The wrap's Ok arm must be spellable: a unit return wraps into
    // Result[unit, JsError], and the boundary's edge alphabet has no unit
    // spelling — the section could not record the composite, and the
    // wrapper could not build the Ok arm it answers (E0247).
    if (declaredReturnType.kind === "prim" && declaredReturnType.name === "unit") {
      this.error(
        externRestriction(
          decl.name,
          "returns unit — the 'throws' mark wraps the return into Result[T, JsError], and a unit Ok arm has no boundary spelling; declare a value return (-> bool, answering true) or drop the mark",
        ),
        decl.returnType?.span ?? decl.nameSpan,
        "E0247",
      );
        return;
      }
    }

    // The `async` mark's laws, before anything registers. (1) The optional
    // dispatch runs INSIDE the module through the exported rho_optional
    // table — its JS bridge is a static wasm wrapper that answers
    // synchronously, so there is no boundary able to drive a Promise and
    // resolve the completion. (2) The async delivery is already the
    // Result[T, JsError] the `throws` mark would build — both marks wrap
    // the same answer, and a double wrap has no meaning. (3) A unit return
    // has no boundary spelling for the section's import row (the same law
    // the throws mark's unit refusal states, E0247).
    if (decl.async === true) {
      if (decl.optional === true) {
        this.error(
          externRestriction(
            decl.name,
            "cannot be both 'optional' and 'async' — an optional extern dispatches through the module's exported rho_optional table inside the module, and the dispatch's bridge answers synchronously: no boundary drives a Promise to resolve the completion; drop one of the two marks",
          ),
          decl.nameSpan,
          "E0252",
        );
        return;
      }
      if (decl.throws === true) {
        this.error(
          externRestriction(
            decl.name,
            "cannot be both 'throws' and 'async' — the async delivery already answers Result[T, JsError] to the completion (the host's resolve builds the Ok arm, its rejection the Err arm), so a throws wrap would wrap twice; the async mark alone spells the boundary's catch law",
          ),
          decl.nameSpan,
          "E0252",
        );
        return;
      }
      if (declaredReturnType.kind === "prim" && declaredReturnType.name === "unit") {
        this.error(
          externRestriction(
            decl.name,
            "returns unit — an async extern's delivery carries the declared Ok type to the completion closure, and a unit Ok arm has no boundary spelling for the section's import row; declare a value return (-> bool, answering true) or drop the mark",
          ),
          decl.returnType?.span ?? decl.nameSpan,
          "E0252",
        );
        return;
      }
      // The delivery's Err facts materialize at registration: the
      // completion closure's Result[T, JsError] is spellable from here on —
      // a signature annotation (a helper taking the completion type) names
      // it exactly as the call sites' own annotations do, without waiting
      // for the first call to mint it.
      this.ctx.getOrCreateJsError();
    }

    // The boundary diagnostics run on the DECLARED return: the mark changes
    // what the call site sees, not what the host function itself produces —
    // T stays inside the extern result's flat set (scalars, string, Bytes,
    // Array[byte], unit), and the Err arm rides no host hand at all (the
    // boundary builds it from the caught exception). A LINK-KEY extern (the
    // `rho.link.<dep>` declarations the generated surface spells) is the
    // doors' callee side: its signature carries the export boundary's own
    // set on both positions — the door law, not the host extern's.
    if (isLinkImportModule(decl.module)) {
      linkDoorSignatureDiagnostics(this, decl.name, params, declaredReturnType, decl.returnType?.span ?? decl.nameSpan);
    } else {
      externSignatureDiagnostics(
        this,
        decl.name,
        params,
        declaredReturnType,
        decl.returnType?.span ?? decl.nameSpan,
      );
    }
    // An OPTIONAL extern cannot carry an fn parameter: the fn kind crosses
    // the import section as two i32 words the registration machinery
    // serves, while an optional extern dispatches through its one-slot
    // funcref table and the JS bridge's flat signature — the two laws do
    // not meet. The cure names it: drop `optional` (the required import
    // carries the fn words natively).
    if (decl.optional === true) {
      for (const param of params) {
        if (param.type.kind !== "fn") continue;
        this.error(
          externRestriction(
            decl.name,
            `is optional and takes an 'fn' parameter ('${param.name}') — an optional extern dispatches through its funcref-table slot, an fn value crosses the import section as the registration pair the required import carries; drop 'optional', or change the parameter to a boundary kind`,
          ),
          param.nameSpan,
          "E0237",
        );
      }
    }

    // The throws wrap: the checker types the extern as Result[T, JsError] —
    // the call site's `?`, `match` and `unwrap` see an ordinary Result; the
    // wasm import still returns the one i32 the heap object is. JsError
    // materializes on first need (the TrapInfo law).
    const returnType =
      decl.throws === true
        ? this.ctx.getOrCreateResult(declaredReturnType, this.ctx.getOrCreateJsError())
        : declaredReturnType;

    const sig: FnSignature = {
      name: decl.name,
      nameSpan: decl.nameSpan,
      params,
      returnType,
      declSpan: decl.span,
      // The declaration's stated `#[requires(...)]` contract rides the
      // signature — the extern has no AST node in `fnDecls` for the use
      // sites to read, so the signature row IS the contract's carrier: the
      // call sites' E0300 gate and the first-class uses read it through
      // `statedRequiresOf`, and the lowered stub records it into the
      // `rho_abi` section's feature list over the kept externs (the same
      // law the body-carrying functions ride through `FnDecl.attributes`).
      ...(statedRequires(decl.attributes).length > 0
        ? { requires: statedRequires(decl.attributes) }
        : {}),
      extern: {
        module: decl.module,
        name: decl.name,
        ...(decl.wasmName !== undefined ? { wasmName: decl.wasmName } : {}),
        ...(decl.intrinsicExit === true ? { exitHandoff: true } : {}),
        ordinal,
        ...(decl.optional === true ? { optional: true } : {}),
        ...(decl.throws === true ? { throws: true } : {}),
        ...(decl.async === true ? { async: true } : {}),
      },
    };
    this.functions.set(decl.name, sig);
    this.fnOrder.push(decl.name);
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
  fnWantsExport(decl: FnDecl): boolean {
    if (moduleOfName(decl.name) !== "") return false;
    const attr = exportAttrOf(decl);
    if (this.exportMode === "explicit") return attr !== undefined;
    return decl.isPub;
  }

  /**
   * The `#[export]` attribute's placement law (E0238), run before anything
   * registers: the mode is explicit once any root item carries the mark, the
   * item kinds with no export slot (a trait, a constant, an extern, an impl
   * or trait method) refuse it, and a non-pub fn or type carrying it
   * refuses — `#[export]` marks the host boundary, and only a pub item may
   * cross. Returns the JS-name table the registration fills and the
   * collision check reads.
   */
  collectExportLaw(module: Module): Map<string, { name: string; nameSpan: Span }> {
    const exportJsNames = new Map<string, { name: string; nameSpan: Span }>();
    for (const item of module.items) {
      // The impl block scans FIRST and unconditionally: its methods carry
      // their own attributes, and an impl itself almost never does — a guard
      // on the item's attributes here would swallow every method mark.
      if (item.kind === "ImplDecl") {
        for (const method of item.methods) {
          if (exportAttrOf(method) !== undefined) {
            this.error(exportMethodMessage(method.name), method.nameSpan, "E0238");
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
        this.error(exportKindMessage(item.name, "a trait"), item.nameSpan, "E0238");
        continue;
      }
      if (item.kind === "ConstDecl") {
        this.error(exportKindMessage(item.name, "a constant"), item.nameSpan, "E0238");
        continue;
      }
      if (item.kind === "ExternDecl") {
        this.error(
          `'${item.name}' carries #[export] — an extern imports a host function; the host boundary is this module's own surface — drop the attribute`,
          item.nameSpan,
          "E0238",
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
      this.exportMode = "explicit";
      if (item.kind === "FnDecl") {
        if (attr.mode !== undefined) {
          this.error(
            `#[export(${attr.mode})] on '${item.name}' — the face form names a TYPE's crossing (how an annotated struct's instances cross the boundary); a function export has one form — drop the parentheses, or rename with #[export("jsName")]`,
            item.nameSpan,
            "E0238",
          );
        }
        if (!item.isPub) {
          this.error(exportNotPubMessage(item.name, "function"), item.nameSpan, "E0238", {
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
        this.error(
          `#[export("${attr.rename}")] on '${item.name}' — the rename form names a function export; a type's JavaScript name is its own declared name — use the bare #[export]`,
          item.nameSpan,
          "E0238",
        );
      }
      // The handle face is a heap struct's face: an enum's instances are
      // tagged values and a value struct's are inline member groups — neither
      // has an identity the host can hold, so the handle spelling on either
      // refuses here and the mark resolves to the value face downstream.
      if (attr.mode === "handle") {
        if (item.kind === "EnumDecl") {
          this.error(
            `#[export(handle)] on '${item.name}' — the handle face is a struct's face: an enum's instances are tagged values with no identity to hold, so an enum always crosses by value; drop the parentheses for the value face`,
            item.nameSpan,
            "E0238",
          );
        } else if (item.kind === "StructDecl" && (item as StructDecl).isValue === true) {
          this.error(
            `#[export(handle)] on '${item.name}' — the handle face is a heap struct's face: a value struct's instances are inline member groups with no pointer to hold; drop the parentheses for the flat-wire value face`,
            item.nameSpan,
            "E0238",
          );
        }
      }
      // The worker form names a function export: a type crosses by value (or
      // as the handle face's held pointers) and carries no worker mode.
      if (attr.worker === true) {
        this.error(
          `#[export(worker)] on '${item.name}' — the worker form names a function export (the long-running call a worker instance answers); a type crosses by value and carries no worker mode — drop the mark`,
          item.nameSpan,
          "E0238",
        );
      }
      if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
        if (!item.isPub) {
          this.error(exportNotPubMessage(item.name, "type"), item.nameSpan, "E0238", {
            data: { fix: "make-pub", name: item.name, kind: "type" },
          });
        } else if (this.isGenericDecl(item.typeParams)) {
          this.error(
            `'${item.name}' carries #[export] but is generic — an export carries one concrete shape the host ABI records, and a generic type has none until its call sites instantiate it: export a concrete struct or enum instead`,
            item.nameSpan,
            "E0238",
          );
        }
      }
    }
    return exportJsNames;
  }

  collectFnSignatures(module: Module): void {
    // The export attribute law runs first: the compiled module's mode (the
    // default entry-file `pub fn` rule, or explicit mode once any root item
    // carries #[export]), the misplaced-attribute refusals, and the JS-name
    // table the collision check reads.
    const exportJsNames = this.collectExportLaw(module);
    // Externs take their declaration-order ordinal here: the index among the
    // module's externs, recorded in the signature so the IR import stubs stay
    // individually addressable and the emitted imports keep a deterministic
    // order.
    let externOrdinal = 0;

    // The compiler-provided JsError materializes on first need (the
    // TrapInfo law), and the extern signatures that mint it collect AFTER
    // the impl blocks — so a module spelling `impl From[JsError]` beside the
    // async or throws extern it belongs to would resolve the name before
    // anything minted it. Pre-mint from the extern marks the module carries:
    // the same condition collectExternSignature would hit on its own pass.
    if (
      module.items.some(
        (item) =>
          item.kind === "ExternDecl" &&
          ((item as ExternDecl).async === true || (item as ExternDecl).throws === true),
      )
    ) {
      this.ctx.getOrCreateJsError();
    }

    // Collect impl blocks. Generic-target impls (`impl Pair[T]`) are recorded
    // first, so concrete instantiations created while resolving the concrete
    // impls below already see the generic impls' methods. Both passes run
    // the dependency units' blocks before the entry's own: an entry impl
    // whose requirement spells a projection through another impl's binding
    // (`Self.Compute.Vec` against the protocol's per-row `Vec`) reads that
    // binding at its own collection, and the merged order never decides
    // whose projections answer.
    const implItems = module.items.filter((item) => item.kind === "ImplDecl") as ImplDecl[];
    const owned = implItems.filter((item) => item.originModule === "" || item.originModule === undefined);
    const imported = implItems.filter((item) => item.originModule !== "" && item.originModule !== undefined);
    // implCollectionOrder puts a module after its imports: an impl header's
    // instantiation reads the bounds its dependencies registered at their
    // own collection — the load order interleaves siblings, so it must
    // never decide whose impls answer. Stable, and the root's blocks rank
    // last (the imports-first law).
    // The imported blocks sort DEPENDENCY-FIRST by the load's completion
    // rank (Module.moduleCompleteOrder; the merged order is pre-order
    // ENTRY): an impl header's bound check reads the full impl registry at
    // concrete arguments, so a dependency's impls register first. The
    // ambient implCollectionOrder path does not reach every entry point —
    // the smoke drivers' kernels+ndarray+complex ordering refused with
    // E0230 until the sort rode the module's own completion rank.
    const rankOf = (item: ImplDecl): number => {
      const o = item.originModule ?? "";
      return module.moduleCompleteOrder?.get(o.endsWith(".") ? o.slice(0, -1) : o) ?? Number.MAX_SAFE_INTEGER;
    };
    const implOrder = [...imported].sort((a, b) => rankOf(a) - rankOf(b)).concat(owned);
    for (const item of implOrder) {
      if (this.isFromJsonConversionImpl(item)) {
        this.collectFromJsonImpl(item);
        continue;
      }
      if (this.isGenericImplTarget(item)) {
        this.collectGenericImplDecl(item);
      }
    }
    for (const item of implOrder) {
      if (this.isFromJsonConversionImpl(item) || this.isGenericImplTarget(item)) continue;
      this.collectImplDecl(item);
    }
    // The ext blocks collect last: their uniqueness law reads the type's
    // whole registered surface (the eager methods table, the concrete
    // generic templates, the generic impl templates).

    for (const item of module.items) {
      if (item.kind === "ExternDecl") {
        this.collectExternSignature(item, externOrdinal++);
        continue;
      }
      if (item.kind === "ExternTypeDecl") {
        this.collectExternTypeSignature(item, (mangled) => {
          // An ordinal per declared door, ordered like the declarations.
          return externOrdinal++;
        });
        continue;
      }
      if (item.kind !== "FnDecl") continue;
      const decl = item as FnDecl;
      this.lintName(decl.name, decl.nameSpan, "function");
      // The variadic element's implicit type parameter: a bare elem name that
      // names no visible type becomes the function's own inferred parameter
      // BEFORE the generic branch reads `decl.typeParams`, so a `rest: T...`
      // function registers through the ordinary generic machinery.
      this.introduceVariadicTypeParam(decl);

      // Generic function template: not callable directly; monomorphized per
      // call site with inferred type arguments.
      if (this.isGenericDecl(decl.typeParams)) {
        // The `[lib.instantiate]` carve-out: a library build that lists the
        // item's instantiations compiles each one into the module with its
        // own `$name` door (the seeding marks the instances) — the
        // "an export has none" objection does not apply, and the door keys,
        // not the host export surface, carry the concrete surface.
        if (this.fnWantsExport(decl) && !(this.libInstantiateKeys ?? []).some((k) => k === decl.name || k.startsWith(`${decl.name}[`) || k.startsWith(`${decl.name}__`))) {
          this.error(exportRestriction(decl.name, "must not be generic — each call site compiles its own specialized copy, and an export has none (a library build that ships the generic item lists its instantiations under [lib.instantiate])"), decl.nameSpan, "E0236");
        }
        if (decl.async === true) {
          this.error(
            `async fn '${decl.name}' must not be generic — the state machine's frame is one per-source-function shape, and a generic async fn has no single frame layout to lower; spell the generic work in a plain generic fn and keep the async fn concrete`,
            decl.nameSpan,
            "E0252",
          );
          continue;
        }
        // The const parameters carry the scalar law at the declaration: one
        // of the const-scalar families (the integer widths, bool, char).
        for (const c of decl.constParams ?? []) {
          this.constParamScalarType(c.type, c.type.span, decl.name);
        }
        if (this.functions.has(decl.name) || this.overloadSets.has(decl.name)) {
          this.error(
            `cannot overload a generic function: '${decl.name}' takes type parameters and compiles one specialized copy per call site, so its name must stay unique`,
            decl.nameSpan,
            "E0224",
          );
          continue;
        }
        if (this.genericFns.has(decl.name)) {
          this.error(`function '${decl.name}' is already defined`, decl.nameSpan);
          continue;
        }
        if (decl.name.startsWith("rho_")) {
          this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
          continue;
        }
        this.validateTypeParamBounds(decl.typeParamBounds, decl.name, decl.typeParams ?? []);
        const paramNames = new Set<string>();
        for (const param of decl.params) {
          if (paramNames.has(param.name)) {
            this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
            continue;
          }
          paramNames.add(param.name);
          this.validateTypeExprInScope(param.type, decl.typeParams!, `parameter '${param.name}' of function '${decl.name}'`, decl.typeParamBounds, (decl.constParams ?? []).map((c) => c.name));
        }
        if (decl.returnType !== undefined) {
          this.validateTypeExprInScope(decl.returnType, decl.typeParams!, `return type of function '${decl.name}'`, decl.typeParamBounds, (decl.constParams ?? []).map((c) => c.name));
        }
        // A never-called generic function is never instantiated, so its body's
        // own type annotations are validated up front.
        walkBodyTypeExprs(decl.body, (te) => {
          this.validateTypeExprInScope(te, decl.typeParams!, `body of function '${decl.name}'`, decl.typeParamBounds, (decl.constParams ?? []).map((c) => c.name));
        });
        // A type parameter that appears in no parameter type is legal since
        // explicit type arguments exist: no argument can infer it, so every
        // call site must pass it in the `[T, ...]` list (`Map.new`-style
        // zero-sample constructors). A call that omits it is refused there,
        // with the cannot-infer diagnostic naming this valve.
        this.genericFns.set(decl.name, decl);
        continue;
      }

      // A second declaration under a live name is either an overload member or
      // an error. The rules (each with its own diagnostic below):
      // - a set never mixes with a generic fn or an extern;
      // - two members with the same arity and parameter types are a
      //   redefinition, not an overload (the return type cannot distinguish
      //   them either, since resolution looks only at the arguments);
      // - a `pub` fn (root module) never joins: one export per name.
      const existingSig = this.functions.get(decl.name);
      const existingSet = this.overloadSets.get(decl.name);
      if (this.genericFns.has(decl.name)) {
        this.error(
          `cannot overload a generic function: '${decl.name}' takes type parameters and compiles one specialized copy per call site, so its name must stay unique`,
          decl.nameSpan,
          "E0224",
        );
        continue;
      }
      if (existingSig !== undefined || existingSet !== undefined) {
        if (existingSig?.extern !== undefined) {
          this.error(
            `function '${decl.name}' cannot overload 'extern ${decl.name}': an extern imports a single fixed host function and cannot join an overload set`,
            decl.nameSpan,
            "E0224",
          );
          continue;
        }
        if (decl.name.startsWith("rho_")) {
          this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
          continue;
        }
        const priorMembers: OverloadMember[] =
          existingSet !== undefined
            ? existingSet.members
            : [
                {
                  mangled: decl.name,
                  sig: existingSig!,
                  decl: this.fnDecls.get(decl.name)!,
                },
              ];
        const params = this.collectParamSignatures(decl.params);
        const returnType = decl.returnType
          ? this.resolveTypeExpr(decl.returnType)
          : this.ctx.unit;
        // A slice return is legal on an overload member under the
        // slice-return law — the body enforces the parameter rule like any fn's.
        // Same shape here must not lean on typesEqual's poison law: an
        // unknown-type parameter already reports its own error, and two such
        // members are the same broken shape only when both positions err.
        const sameShape = (a: RhoType, b: RhoType): boolean =>
          a.kind === "error" || b.kind === "error" ? a.kind === b.kind : typesEqual(a, b);
        const identical = priorMembers.find(
          (m) =>
            m.sig.params.length === params.length &&
            m.sig.params.every((p, i) => sameShape(p.type, params[i]!.type)),
        );
        if (identical !== undefined) {
          this.error(
            `function '${decl.name}' is already defined with the same parameter types (${params
              .map((p) => typeName(p.type))
              .join(", ")}) -> ${typeName(returnType)}; an overload must differ in arity or parameter types`,
            decl.nameSpan,
            "E0224",
          );
          continue;
        }
        // Defaults never take part in overload resolution: resolution reads
        // only the written arguments, so a defaulted member's default could
        // never fill (the set's arity law matches exact argument counts), and
        // the one shape a default seems to serve next to an overload — a
        // member whose required prefix equals a sibling's full list — is
        // exactly the redundancy one function with trailing defaults
        // expresses. Either side carrying a default refuses the join.
        if (
          decl.params.some((p) => p.defaultValue !== undefined) ||
          priorMembers.some((m) => m.decl.params.some((p) => p.defaultValue !== undefined))
        ) {
          this.error(
            `cannot overload '${decl.name}' while default parameters are in play: resolution reads only the written arguments, so a default inside a set would never fill — write one function whose trailing parameters carry '= expr' and every call omits them there`,
            decl.nameSpan,
            "E0224",
          );
          continue;
        }
        if (
          (decl.isPub && !decl.name.includes(".")) ||
          priorMembers.some((m) => m.sig.isExport === true)
        ) {
          this.error(pubOverloadMessage(decl.name), decl.nameSpan, "E0236");
          continue;
        }
        // Join: the first member keeps the plain name; this member takes the
        // mangled one. The IR sees one callee per call site after resolution,
        // so the RC discipline is untouched.
        let set = existingSet;
        if (set === undefined) {
          set = { name: decl.name, members: priorMembers };
          this.overloadSets.set(decl.name, set);
        }
        const mangled = overloadMangledName(decl.name, params);
        const memberVariadic = this.variadicMarkerOf(decl.params, params);
        const sig: FnSignature = {
          name: mangled,
          nameSpan: decl.nameSpan,
          params,
          returnType,
          declSpan: decl.span,
          ...(memberVariadic !== undefined ? { variadic: memberVariadic } : {}),
        };
        // A variadic member never returns a view: the rest array is built at
        // the call site and no scope protects a view of it.
        if (sig.variadic !== undefined) {
          this.refuseSliceReturnType(returnType, decl.returnType?.span ?? decl.nameSpan);
        }
        this.functions.set(mangled, sig);
        this.fnDecls.set(mangled, decl);
        this.fnOrder.push(mangled);
        set.members.push({ mangled, sig, decl });
        continue;
      }
      if (decl.name.startsWith("rho_")) {
        this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
        continue;
      }

      const params = this.collectParamSignatures(decl.params);

      const returnType = decl.returnType
        ? this.resolveTypeExpr(decl.returnType)
        : this.ctx.unit;
      // A value-struct (or fixed-array) result is a legal return of any
      // module-internal function — the multi-value ABI flattens the group —
      // and a SLICE result is legal under the slice-return law: the body
      // enforces the parameter rule at every `return` and the body tail
      // (`enforceSliceReturnLaw`), and the call sites read the recorded
      // owners for the caller-scope law. The EXPORT boundary keeps its
      // refusal: `exportSignatureDiagnostics` (checked just before the
      // signature registers) reports its own wording for a `pub fn` — a
      // view never crosses the host ABI.

      // The program's entry point must be callable with nothing: zero
      // parameters, returning an integer status (i32) or a wider i64 value, or
      // unit — or a `Result[T, E]` over one of those statuses, which lowers to
      // the same scalar entry point: `Ok(v)` behaves exactly like a `v`-typed
      // main, and an `Err(e)` prints one diagnostic line to stderr rendering
      // the payload exactly the way `print` renders the same value (the Show
      // source shape for an enum) with the source site of the return that
      // produced it, then fails the run. A module without a `main` at all
      // stays allowed (rho check and rho build accept libraries); a present
      // `main` with another shape is one clear error. i64 is admitted so a
      // benchmarking total can return from main without a narrowing cast.
      if (decl.name === 'main') {
        const returnsStatus =
          returnType.kind === 'error' || mainStatusShape(returnType) !== undefined;
        if (params.length !== 0 || !returnsStatus) {
          this.error(
            `main must take no parameters and return i32, i64, unit or a Result over one of those, found (${params
              .map((p) => typeName(p.type))
              .join(', ')}) -> ${typeName(returnType)}`,
            decl.nameSpan,
          );
        }
        if (returnType.kind !== 'error') {
          const result = resultMainShape(returnType);
          if (result !== undefined) {
            const [okType, errType] = result;
            if (okType.kind !== 'prim' || !(okType.name === 'i32' || okType.name === 'i64' || okType.name === 'unit')) {
              this.error(
                `main's Result ok type must be i32, i64 or unit, found '${typeName(okType)}'`,
                decl.nameSpan,
              );
            }
            if (!isFormattable(errType) && errType.kind !== 'enum') {
              this.error(
                `main's Result error type must be a string, a printable scalar or an enum, found '${typeName(errType)}'`,
                decl.nameSpan,
              );
            }
          }
        }
        // The host-surface gate (E0302): a status-returning main's `_start`
        // wrapper calls WASI's proc_exit (a unit main's wrapper returns to
        // the engine and imports nothing), so a PROGRAM build whose
        // `[host] wasi` setting withholds the streams tier refuses at the
        // entry point, naming the setting. A library build has no wrapper —
        // its main is inert — so the gate skips it.
        if (!this.libraryBuild && returnType.kind !== 'error') {
          const result = resultMainShape(returnType);
          const statusOk =
            returnType.kind === 'prim' && (returnType.name === 'i32' || returnType.name === 'i64');
          const resultStatusOk =
            result !== undefined &&
            result[0]!.kind === 'prim' &&
            (result[0]!.name === 'i32' || result[0]!.name === 'i64');
          if (statusOk || resultStatusOk) {
            this.refuseWasiNeed(
              'wasi-streams',
              'proc_exit',
              'main',
              decl.nameSpan,
              "return unit instead (a unit main's wrapper imports nothing)",
            );
          }
        }
      }

      // The async fn's registration laws, before the signature exists. The
      // state machine frame is one per-source-function shape: a generic
      // async fn has no single frame layout to lower (E0248 names the fix).
      // A value-struct return has no frame field to buffer through (the
      // group members ride the call ABI, not a heap field). `main` has no
      // driver for a future answer. And an export answers the host, whose
      // Promise face the async export machinery owns — refused until that
      // machinery lands, with the callback form as the boundary's answer.
      if (decl.async === true) {
        // A group return (a value struct or an inline enum — the user-spelled
        // Result/Option ride the inline layout) buffers through the frame
        // like any other value: the frame def's __result field expands into
        // the group's member words under the ordinary struct law, and the
        // completion's store/delivery speak the member-wise ABI the heap
        // struct's group fields already use.
        if (decl.name === "main") {
          this.error(
            "'main' cannot be 'async' — the entry point has no driver for a future answer: keep 'main' synchronous and start the chain through the callback form (the completion closure the async extern's call spells)",
            decl.nameSpan,
            "E0252",
          );
          continue;
        }
        if (this.fnWantsExport(decl)) {
          // The Promise-face set (the exported async fn's answer): the
          // scalars, string and unit — the shapes whose boundary value is
          // one word the done import hands the host natively (a unit answer
          // settles the Promise empty). Anything else — a group's member
          // words, an aggregate's reference — has no single Promise face;
          // the callback form stays the boundary's answer for those.
          const face = returnType.kind === "prim" ? returnType.wasm : undefined;
          const faceOk =
            returnType.kind === "prim" &&
            (returnType.name === "unit" ||
              face === "i32" ||
              face === "i64" ||
              face === "f32" ||
              face === "f64");
          if (!faceOk) {
            this.error(
              `async fn '${decl.name}' cannot carry the export mark with this answer type — the Promise face carries the scalars, string and unit, and '${typeName(returnType)}' has no single face word; spell the answer as a scalar, or keep the fn unexported and drive it through an exported synchronous starter (the callback form)`,
              decl.nameSpan,
              "E0252",
            );
            continue;
          }
        }
        // The future's VALUE type: minted at registration (before any body
        // checks — an async body may call another async fn whose body has
        // not run yet). The frame plan at body end grows the def's field
        // list; the type object and its typeId never change. The def
        // carries the future marker: the display name every user-facing
        // surface prints is `Future[result]`, and the frame's fields are
        // the machine's own (the checker refuses field access).
        const futureType = this.ctx.defineStruct(`Future$${decl.name}`, decl.nameSpan, [
          { name: "__state", type: this.ctx.i32, nameSpan: decl.nameSpan },
          { name: "__parent", type: this.ctx.internFn([returnType], this.ctx.unit), nameSpan: decl.nameSpan },
          { name: "__result", type: returnType, nameSpan: decl.nameSpan },
        ]);
        futureType.def.future = { result: returnType };
        this.futureStructs.set(decl.name, futureType);
      }
      const variadicMarker = this.variadicMarkerOf(decl.params, params);
      const sig: FnSignature = {
        name: decl.name,
        nameSpan: decl.nameSpan,
        params,
        returnType,
        declSpan: decl.span,
        ...(decl.doc !== undefined ? { doc: decl.doc } : {}),
        ...(variadicMarker !== undefined ? { variadic: variadicMarker } : {}),
        ...(decl.async === true ? { async: true } : {}),
        // The boundary fact the method sugar reads (E0205's eligibility):
        // the declaration's own pub mark, whatever module the fn sits in.
        pub: decl.isPub === true,
      };
      // A variadic function never returns a view: the rest array is built at
      // the call site, so no parameter's scope protects a view rooted at it.
      if (variadicMarker !== undefined) {
        this.refuseSliceReturnType(returnType, decl.returnType?.span ?? decl.nameSpan);
      }
      // The export law, at the registration: `pub fn` in the root module
      // exports under the DEFAULT mode (no `#[export]` anywhere); in EXPLICIT
      // mode only the `#[export]`-annotated ones do, under the JS-facing name
      // the attribute spells (a rename, or the rho name). An imported
      // module's items carry the `module.` prefix from the flattener; its
      // `#[export]` stays inert there (a module never exports — the compiled
      // module is the program's), while its `pub` is the import surface the
      // boundary law serves: a qualified head or the method sugar reaches a
      // module fn only when its declaration carries the mark (E0205), which
      // is what lets library sources like std mark their public surface.
      if (this.fnWantsExport(decl)) {
        exportSignatureDiagnostics(this, decl.name, decl.nameSpan, params, returnType);
        const rename = exportAttrOf(decl)?.rename;
        if (rename !== undefined) {
          // The JS-facing name must be declarable: a legal, unreserved
          // JavaScript identifier that no module plumbing entry takes (the
          // reserved set's E0236 voice, the shape law's E0238).
          if (!TS_IDENTIFIER.test(rename) || TS_RESERVED.has(rename)) {
            this.error(
              `'${rename}' cannot name a JavaScript export (#[export("${rename}")]) — an export name must be a legal JavaScript identifier outside the language's reserved words: pick another name, or drop the parentheses for the rho name`,
              decl.nameSpan,
              "E0238",
            );
          } else if (RESERVED_EXPORT_NAMES.has(rename)) {
            this.error(
              exportRestriction(decl.name, `renames to '${rename}', which collides with a name the compiled module exports; pick another`),
              decl.nameSpan,
              "E0236",
            );
          } else if (exportJsNames.has(rename)) {
            this.error(
              exportCollisionMessage(decl.name, exportJsNames.get(rename)!.name, rename),
              decl.nameSpan,
              "E0239",
            );
          } else {
            exportJsNames.set(rename, { name: decl.name, nameSpan: decl.nameSpan });
            sig.exportName = rename;
            sig.isExport = true;
          }
        } else if (exportJsNames.has(decl.name)) {
          this.error(
            exportCollisionMessage(decl.name, exportJsNames.get(decl.name)!.name, decl.name),
            decl.nameSpan,
            "E0239",
          );
        } else {
          exportJsNames.set(decl.name, { name: decl.name, nameSpan: decl.nameSpan });
          sig.isExport = true;
        }
        // The worker mark rides the same attribute the rename does; a
        // default-mode `pub fn` export carries no attribute at all.
        const exportAttr = exportAttrOf(decl);
        if (exportAttr?.worker === true) {
          sig.workerExport = true;
        }
      }
      this.functions.set(decl.name, sig);
      this.fnDecls.set(decl.name, decl);
      this.fnOrder.push(decl.name);
    }
    this.collectExtDecls(module);

    // A method name may not be declared twice for the same generic base IN
    // ONE IMPL PATTERN: materializing both would map one mangled name to two
    // bodies. Different patterns (`impl List[T]` and `impl List[i32]`) own
    // disjoint instances — the pattern law refuses their identical shapes,
    // and a call resolves to the most specific matching impl — so the
    // duplicate check runs per pattern.
    const bases = new Set<string>([...this.genericImpls.keys(), ...this.genericTraitImpls.keys()]);
    for (const base of bases) {
      const traitNames = new Map<string, string>();
      for (const entries of this.genericTraitImpls.get(base)?.values() ?? []) {
        for (const impl of entries) {
          for (const method of impl.methods) traitNames.set(method.name, impl.traitName ?? "trait");
        }
      }
      // A trait impl template covers every instance of the base, so its
      // method names collide with every inherent pattern's same-named
      // method (one mangled body per name per instance). Two inherent
      // PATTERNS own disjoint instances — the pattern law refuses identical
      // shapes and the call resolves most-specific — so each pattern checks
      // only against the trait names and its own.
      const report = (seen: Map<string, string>, methodName: string, implName: string, nameSpan: Span): void => {
        const first = seen.get(methodName);
        if (first !== undefined) {
          this.error(
          `method '${methodName}' is already defined on '${base}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
          nameSpan,
          "E0230",
        );
          return;
        }
        seen.set(methodName, implName);
      };
      for (const entry of this.genericImpls.get(base) ?? []) {
        const seen = new Map<string, string>(traitNames);
        for (const method of entry.decl.methods) {
          report(seen, method.name, "inherent", method.nameSpan);
        }
      }
    }

    // The worker export's module law (E0250): a `#[export(worker)]` export
    // needs a module a worker instance can instantiate — the worker binds
    // the WASI shims and the built-in groups' defaults, but a REQUIRED
    // extern is a host FUNCTION, and a JS function cannot cross postMessage.
    // The refusal names the externs, once per worker-marked export; an
    // `optional` extern stays legal (the worker leaves its slot null — the
    // documented absent-binding law). The exit handoff's import stays out
    // of the enumeration: the compiler's own `core/raw` module carries it
    // into every compile's module set whether the program exits or not,
    // and the dead-extern elimination answers the worker case the law
    // would name — an artifact whose reach includes the exit intrinsic
    // carries the required import and a worker instance refuses to
    // instantiate with the missing-import error naming the pair, exactly
    // the loud refusal every extern gives.
    const requiredExterns: string[] = [];
    for (const [name, sig] of this.functions) {
      if (sig.extern === undefined || sig.extern.optional === true || sig.extern.exitHandoff === true) {
        continue;
      }
      requiredExterns.push(`${sig.extern.module}.${sig.extern.wasmName ?? sig.extern.name}`);
    }
    if (requiredExterns.length > 0) {
      for (const [name, sig] of this.functions) {
        if (sig.workerExport !== true) continue;
        this.error(
          `#[export(worker)] on '${sig.exportName ?? name}' — the module imports the host function${requiredExterns.length === 1 ? "" : "s"} ${requiredExterns.map((e) => `'${e}'`).join(", ")}, and a worker instance binds no host function (a JS function cannot cross postMessage): drop the worker mark, or make ${requiredExterns.length === 1 ? "that extern" : "those externs"} optional`,
          sig.nameSpan,
          "E0250",
        );
      }
    }
  }

  /**
   * Top-level constants: the merged names register, the annotations resolve,
   * and each initializer is checked ONCE against its annotation. The
   * scalar-literal family keeps the source-inlining law (the initializer
   * expression copies to every use site); every other accepted shape — an
   * array, struct, enum or tuple literal of the declared type, nested, or a
   * constant expression over other constants of scalar type — EVALUATES here
   * into the def's compile-time value (E0209 refuses the rest). Runs after
   * the type and fn collections and before any body check, so every function
   * body sees every constant. A constant collides with nothing else in the
   * value namespace: functions, overload sets and other constants refuse a
   * shared name (one name, one value answer at every site), while type names
   * are a different namespace the value lookup never consults.
   */
  collectConsts(module: Module): void {
    for (const item of module.items) {
      if (item.kind !== "ConstDecl") continue;
      const decl = item;
      const prevModule = this.currentModule;
      this.currentModule = moduleOfName(decl.name);
      // The initializer's check needs a scope to resolve against; constants
      // never reference bindings (a name resolves to another constant or
      // refuses), so one empty scope suffices.
      this.pushScope();
      const type = this.resolveTypeExpr(decl.type);
      // The build's override (`EmitOptions.define` — `--set NAME=value`,
      // `[build.define]`, the plugins' `define`): when the table names this
      // constant, the parsed literal BECOMES the initializer before any
      // check, so both const families read the build's value — the
      // scalar-literal family inlines the literal at every use site and the
      // folded family evaluates it here. A value that does not fit the
      // declared type refuses with E0210 naming both sides, and the source
      // initializer stays (the compile fails anyway; the diagnostic keeps
      // the const's own site pointed).
      const overrideRaw = this.define?.[decl.name];
      // An error-typed annotation keeps its poison-or-answer law: the
      // annotation's own diagnostic reported, so the override parses
      // against nothing and stays silent.
      if (overrideRaw !== undefined && type.kind !== "error") {
        const overridden = overrideLiteral(type, overrideRaw, decl.init.span);
        if (overridden.ok) {
          decl.init = overridden.expr;
        } else {
          this.error(
            `build-time override '${decl.name}' = '${overrideRaw}' does not fit the declared type '${typeName(
              type,
            )}' — ${overridden.message} (E0210); spell a value the declared type accepts, or drop the override`,
            decl.nameSpan,
            DEFINE_MISMATCH_CODE,
          );
        }
      }
      // The comptime family checks the WRAPPED call (the prefix itself is
      // the collection's shape decision below, never a general expression);
      // every other initializer checks as itself.
      const checkedInit = decl.init.kind === "ComptimeExpr" ? decl.init.expr : decl.init;
      const initType = this.checkExpr(checkedInit, type);
      // Literals ADAPT to their expected type, so a mismatched pair never
      // errors inside checkExpr — the annotation is the contract, and this
      // unify is the check that the initializer honors it.
      if (initType.kind !== "error" && type.kind !== "error") {
        this.unify(initType, type, checkedInit.span, `constant '${decl.name}'`);
      }
      this.popScope();
      this.currentModule = prevModule;

      // The opt-in comptime family: `const NAME: T = comptime f(args);`.
      // The law lives in two places. Here (constants register before any
      // body checks, so the call resolves against full signatures) the
      // SHAPE is decided: the prefix must wrap exactly one call, the call
      // must have checked clean, and the whole form must BE the
      // initializer — a comptime nested inside a larger initializer
      // expression refuses with the pointed spelling. The evaluation
      // itself waits: the callee's body (and every body it reaches) only
      // checks in the body pass that follows, so the def joins the
      // comptime queue and `runComptimeEvals` fills `value` once every
      // body has checked. A refused evaluation is the compile's error
      // (E0211), so the def never lowers value-less.
      let comptime = false;
      if (decl.init.kind === "ComptimeExpr") {
        if (decl.init.expr.kind !== "CallExpr") {
          if (type.kind !== "error" && initType.kind !== "error") {
            this.error(
              `the comptime prefix wraps one call — write 'const ${decl.name}: ${typeName(type)} = comptime f(...);' (E0211); the evaluation needs a function to evaluate`,
              decl.init.expr.span,
              COMPTIME_CODE,
            );
          }
        } else if (type.kind === "error" || initType.kind === "error") {
          // The initializer's own check already refused: one report per
          // root cause (the poison-or-answer law).
        } else {
          comptime = true;
          this.comptimeQueue.push({ name: decl.name, call: decl.init.expr, type });
        }
      }

      // The folded family evaluates only when the initializer's own check
      // came back clean: a site the checker already refused keeps its one
      // diagnostic (the same poison-or-answer law the annotation follows).
      let folded: ConstValue | undefined;
      if (comptime) {
        // The comptime family's value lands later; the registration below
        // carries the `comptime` mark so the queue and the def agree.
      } else if (decl.name.startsWith("rho_")) {
        this.error(`constant name '${decl.name}' is reserved`, decl.nameSpan, "E0209");
      } else if (
        this.functions.has(decl.name) ||
        this.genericFns.has(decl.name) ||
        this.overloadSets.has(decl.name)
      ) {
        this.error(
          `constant '${decl.name}' collides with a function of the same name — a name cannot be both a constant and a function, since every use site must resolve to one value`,
          decl.nameSpan,
          "E0209",
        );
        // The function owns the name: every use site keeps resolving to it,
        // so the declaration never registers.
        continue;
      } else if (this.consts.has(decl.name)) {
        this.error(`constant '${decl.name}' is already defined`, decl.nameSpan, "E0209");
        // The first declaration owns the name and is already registered.
        continue;
      } else if (!this.constInitShape(decl.init) && decl.init.kind !== "ComptimeExpr") {
        if (type.kind !== "error" && initType.kind !== "error") {
          const outcome = foldConstInit(this, decl.init, type);
          if (outcome.ok) {
            folded = outcome.value;
          } else if (!outcome.reported) {
            this.error(CONST_INIT_LAW_MESSAGE, decl.init.span, "E0209");
          }
        }
      }
      // Every non-colliding declaration registers, its initializer refused or
      // not: a refused one still answers its declared annotation at the use
      // sites, so the one E0209 reports per root cause and the sites never
      // re-report the declaration as an undefined name (the same
      // poison-or-answer law an error-typed annotation already follows).
      // The declaration's stated #[requires] contract rides the def (E0300
      // at the uses; capabilities.ts carries the vocabulary).
      const stated = statedRequires(decl.attributes);
      this.consts.set(decl.name, {
        name: decl.name,
        nameSpan: decl.nameSpan,
        type,
        init: decl.init,
        isPub: decl.isPub,
        ...(folded !== undefined ? { value: folded } : {}),
        ...(comptime ? { comptime: true } : {}),
        ...(stated.length > 0 ? { requires: stated } : {}),
      });
    }
    // The override table's unknown keys: the whole merged program's
    // constants are registered by now, so a key nothing answered names a
    // constant the source does not declare — the W0204 warning names it,
    // once per unknown key (the source never sees it, and a silent override
    // would read as applied). Sorted, so the report order is an identity
    // fact the same inputs always produce.
    if (this.define !== undefined) {
      for (const key of Object.keys(this.define).sort()) {
        if (!this.consts.has(key)) {
          this.warning(
            `build-time override names '${key}', which no constant in this program declares — the value compiles nowhere (W0204); check the spelling (another module's constant is its qualified name) or drop the override`,
            makeSpan(0, 0),
            DEFINE_UNKNOWN_CODE,
          );
        }
      }
    }
  }

  /**
   * The constant initializer law's shape test: a scalar literal — int, float,
   * bool, char or string — or a leading `-` over an int or float literal.
   * These take the source-inlining path (the lowering copies the expression
   * to the use site); every other shape the wider law accepts folds through
   * `foldConstInit` instead.
   */
  constInitShape(init: Expr): boolean {
    switch (init.kind) {
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
      case "StringLitExpr":
        return true;
      case "UnaryExpr":
        return (
          init.op === "-" &&
          (init.operand.kind === "IntLitExpr" || init.operand.kind === "FloatLitExpr")
        );
      default:
        return false;
    }
  }


};

}

/**
 * The E0209 refusal for an initializer shape the constant law does not
 * accept. The message states the whole accepted set: the literals of the
 * declared type (scalars and aggregates, nested) and the constant
 * expressions over other constants of scalar type.
 */

/** The fold's outcome: a value, a refusal that already reported, or a plain refusal. */
