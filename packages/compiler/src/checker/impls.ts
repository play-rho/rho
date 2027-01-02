// The type checker, impl collection: operator/Drop/Show/From/ToJson/FromJson impls and their lookup helpers, the impl-ownership laws (the module law, the partial inherent impls, coherence, the orphan rule) and the ext blocks.

import { ConstParamDecl, ExtDecl, FnDecl, ImplDecl, Module, TraitDecl, TypeExpr, TypeParamBound } from "../ast.js";
import { Span } from "../span.js";
import {
  ConstArgValue,
  constArgText,
  EnumType,
  FnSignature,
  PrimType,
  RhoType,
  StructType,
  isFixArray,
  isSlice,
  isValueStruct,
  isV128,
  isVecValue,
  typeName,
  typesEqual,
} from "../types.js";
import { exportSignatureDiagnostics } from "./signatures.js";
import { CAST_TARGETS } from "./records.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { walkBodyTypeExprs } from "./mono-helpers.js";
import { moduleOfName } from "./records.js";
import { tailNameIs } from "./records.js";
import { OPERATOR_TRAIT_NAMES, indexNoTrapAnswer, isBinaryOperatorTrait, writtenNoTrapAnswerShape } from "./trait-decls.js";
import { overloadMangledName } from "./overload-types.js";
import { genericTraitMethodConformance } from "./trait-shape.js";
import type { OperatorRhsEntry } from "./records.js";
import { BUILTIN_EXT_SURFACE_NAMES } from "./surfaces.js";

/**
 * The builtin containers an ext block may target, keyed by the target's
 * surface name with the container's parameter count: `Array` (one), `Map`
 * (two), `Set` (one), `Bytes` (none — a concrete target). The ext-block
 * law's widening to the builtin types: the extension-method idiom the
 * collections' helper libraries spell (`ext[T] Array[T] { pub fn map... }`)
 * lands on the same static dispatch a user type's ext rides — the method is
 * an ordinary function whose receiver rides as parameter 0, found after the
 * builtin vocabulary misses, and a name the vocabulary already owns refuses
 * at the collection (BUILTIN_EXT_SURFACE_NAMES). `Slice` stays out: the
 * view exposes no user-method surface (its spellings are the compiler's
 * own, E0222's law), and the primitives, string, `Option` and `Result`
 * keep the refusal — their surfaces are total and compiler-owned, so an
 * ext method there would promise a shadow no dispatch honors.
 */
export const BUILTIN_EXT_TARGETS: ReadonlyMap<string, number> = new Map([
  ["Array", 1],
  ["Map", 2],
  ["Set", 1],
  ["Bytes", 0],
]);

export function WithImpls<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * Whether an impl block targets a user-generic type in the parameterized
   * form. Inherent impls of a generic type always are (`impl Pair[T]`, and an
   * `impl Pair[i32]` is the mis-parameterized case this reports); a trait impl
   * is the generic case only when its arguments are bare parameter names —
   * concrete arguments (`impl Show for Pair[i32]`) are the supported
   * concrete-instantiation trait impl. A block carrying its own parameter
   * list (`impl[T: Dtype] NdArray[T]`) is the generic case when the target's
   * arguments are exactly those names, positionally — the ext header law.
   */
  isGenericImplTarget(item: ImplDecl): boolean {
    const te = item.targetType;
    if (te.kind !== "NamedType") return false;
    const genericDecl = this.genericStructs.get(te.name) ?? this.genericEnums.get(te.name);
    if (genericDecl === undefined) return false;
    if (item.typeParams !== undefined && item.typeParams.length > 0) {
      return (
        te.typeArgs.length === item.typeParams.length &&
        te.typeArgs.every(
          (arg, i) => arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === item.typeParams![i],
        )
      );
    }
    if (item.traitName === undefined) return true;
    return (
      te.typeArgs.length === genericDecl.typeParams!.length &&
      te.typeArgs.every(
        (arg, i) =>
          arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === genericDecl.typeParams![i],
      )
    );
  }

  /**
   * Record an impl block whose target is a user-generic type.
   *
   * Inherent impls are spelled over the type's parameter form with any of
   * the parameters fixed: `impl Pair[T, U]` leaves both free, `impl
   * Pair[i32, U]` fixes the first, `impl Pair[i32, i32]` fixes both. The
   * pattern rides the registered entry, and a call on an instance resolves
   * to the most specific matching impl; two equally specific ones are
   * refused (identical patterns here, incomparable shapes at the call),
   * naming both. Trait impls over the bare parameters (`impl Shape for
   * Box[T]`) stay the generic trait impl templates: they make every
   * instantiation of the type satisfy the trait and materialize their
   * methods per instantiation like generic inherent methods.
   */
  collectGenericImplDecl(decl: ImplDecl): void {
    const baseName = decl.targetType.kind === "NamedType" ? decl.targetType.name : "<error>";
    // The impl-ownership law, module half: an inherent impl is written only
    // in the type's own module. A third module spells the same merged target
    // (`impl pair.Pair[T]` in `app`) and refuses by name, with the two legal
    // carriers named — the owner's impl, or an ext block anywhere.
    const originModule = moduleTail(decl.originModule);
    const ownerModule = moduleOfName(baseName);
    if (decl.traitName === undefined && originModule !== ownerModule) {
      this.error(
        `an inherent impl of '${baseName}' must be written in the type's own module '${ownerModule}' — this block sits in ${originModule === "" ? "the root module" : `module '${originModule}'`}; move the block into ${ownerModule === "" ? "the root file" : `${ownerModule}'s source`}, or spell the method as an 'ext' block (an ext adds methods to a type from any module)`,
        decl.targetType.span,
        "E0236",
      );
      return;
    }
    // A From or TryFrom impl always names one concrete conversion pair: the
    // source type is spelled on the header (`From[ParseErr]`), so a generic
    // target would have to bind two independent parameter families at one
    // conversion site, which the per-instantiation lookup cannot name.
    // Honest wall, not inference.
    if (decl.traitName === "From" || decl.traitName === "TryFrom") {
      this.error(
        `a ${decl.traitName} impl cannot target a generic type's parameter form — write 'impl ${decl.traitName}[S] for ConcreteType' with a concrete target type; a generic body that needs the conversion names its own concrete conversions at each instantiation`,
        decl.targetType.span,
        "E0232",
      );
      return;
    }
    // A Drop impl cannot be generic: the hook is recorded per concrete struct
    // def (the disposal walk dispatches on the layout's type tag), so the
    // parameterized form has no def to record it on — each instantiation
    // names its own `impl Drop for Pair[i32, i32]`.
    if (decl.traitName === "Drop") {
      this.error(
        `a Drop impl cannot target a generic type's parameter form — the hook is recorded per concrete struct, so write 'impl Drop for ${baseName}[<concrete types>]' (one impl per instantiation you need released)`,
        decl.targetType.span,
        "E0233",
      );
      return;
    }
    const genericDecl = this.genericStructs.get(baseName) ?? this.genericEnums.get(baseName)!;
    const params = genericDecl.typeParams!;

    // The block's own parameter list (`impl[T: Dtype] NdArray[T]`): the
    // bounded-impl law. The list names the type's own parameters, in order,
    // exactly — the template's bindings key on the type's parameter names —
    // and the target spells them whole: a bounded block is a template over
    // every instance whose arguments carry the bounds, and the fixed-subset
    // law belongs to the unbounded partial-impl spelling. The declaration's
    // own bounds still hold; the block's are additional (the coherence law:
    // bounds never specialize — at most one impl of one trait for one
    // generic type head, whatever its bounds).
    const blockBounds = decl.typeParams !== undefined && decl.typeParams.length > 0 ? decl.typeParamBounds : undefined;
    if (decl.typeParams !== undefined && decl.typeParams.length > 0) {
      const headerOk =
        decl.typeParams.length === params.length &&
        decl.typeParams.every((p, i) => p === params[i]) &&
        decl.targetType.kind === "NamedType" &&
        decl.targetType.typeArgs.length === params.length &&
        decl.targetType.typeArgs.every(
          (arg, i) => arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === params[i],
        );
      if (!headerOk) {
        this.error(
          `the impl block's parameter list binds the type's parameters: write 'impl[${params.join(", ")}] ${baseName}[${params.join(", ")}]' — the block's parameters are the type's own, in order, and the target spells them whole; a bounded block is a template over every carrying instance, and fixing a subset of the parameters keeps the unbounded spelling ('impl ${baseName}[i32, U]')`,
          decl.targetType.span,
          "E0231",
        );
        return;
      }
      this.validateTypeParamBounds(decl.typeParamBounds, `impl block of '${baseName}'`, params);
    }

    // The block's members validate their annotations against the block's
    // parameters jointly, with the merged bounds active (the struct
    // pattern): the parameter carries every bound — the declaration's and
    // the block's — so a projection on a bounded block parameter
    // (`T.Compute`) resolves here, and a never-called method still reports
    // its annotations honestly. Methods with their own parameters validate
    // through validateOwnTypeParams, whose walk threads the same bounds.
    if (blockBounds !== undefined) {
      const mergedValidationBounds = [...(genericDecl.typeParamBounds ?? []), ...blockBounds];
      const blockConstList = (decl.constParams ?? []).map((c) => c.name);
      for (const method of decl.methods) {
        if (this.isGenericDecl(method.typeParams)) continue; // validateOwnTypeParams' walk
        for (const param of method.params) {
          if (param.isSelf) continue;
          this.validateTypeExprInScope(param.type, params, `parameter '${param.name}' of method '${method.name}' of '${baseName}'`, mergedValidationBounds, blockConstList);
        }
        if (method.returnType !== undefined) {
          this.validateTypeExprInScope(method.returnType, params, `return type of method '${method.name}' of '${baseName}'`, mergedValidationBounds, blockConstList);
        }
        walkBodyTypeExprs(method.body, (te) => {
          this.validateTypeExprInScope(te, params, `body of method '${method.name}' of '${baseName}'`, mergedValidationBounds, blockConstList);
        });
      }
    }

    // Associated bindings live in trait impls: an inherent impl declares no
    // trait, so there is no requirement set for a binding to answer.
    if (decl.traitName === undefined && ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0)) {
      this.refuseAssocOnInherentImpl(decl);
    }

    // Every method must take `self` (same law as concrete impls): the
    // receiver is params[0] at every call path, and a method without it can
    // only produce a signature the call paths cannot honor. The trait impl
    // templates keep the receiverless members' exemption: a requirement the
    // trait spells with no receiver is spelled the same way here — `self`
    // spelled nowhere, parameters the trait's shape carries — and the member
    // materializes per instantiation like every template member (the call
    // through the bounded type parameter resolves it). An inherent template
    // carries no trait, so its methods take a receiver.
    for (const method of decl.methods) {
      this.lintName(method.name, method.nameSpan, "function");
      const templateTrait = decl.traitName !== undefined ? this.traits.get(decl.traitName) : undefined;
      const reqForMethod = templateTrait?.methods.find((m) => m.name === method.name);
      if (method.params[0]?.isSelf !== true) {
        if (reqForMethod === undefined || reqForMethod.params[0]?.isSelf === true) {
          this.error(
            `method '${method.name}' must take 'self' as its first parameter — an inherent impl's method is a method on the type, and a receiverless member belongs to a trait impl (the trait declares 'fn ${method.name}(...)', and the call resolves through the bounded type parameter)`,
            method.nameSpan,
            "E0231",
          );
          continue;
        }
        continue;
      }
      if (reqForMethod !== undefined && reqForMethod.params[0]?.isSelf !== true) {
        this.error(
          `method '${method.name}' must not take a receiver — trait '${decl.traitName}' spells '${method.name}' receiverless, and the impl spells the member the same way: write 'fn ${method.name}(${method.params.slice(1).map((p) => `${p.name}: <the type>`).join(", ")})' with no 'self' (the call resolves through the bounded type parameter: 'T.${method.name}(...)')`,
          method.nameSpan,
          "E0231",
        );
        continue;
      }
      if (method.params[0]?.isSelf !== true) {
        this.error(
          `method '${method.name}' must take 'self' as its first parameter`,
          method.nameSpan,
          "E0231",
        );
        continue;
      }
      if (method.params[0]?.mutSelf === true) {
        // The same family the concrete collector judges, on the template: an
        // operator impl refuses `mut self` outright; a trait impl's mut
        // spelling is judged by the agreement law against the requirement
        // (just below, in the completeness loop).
        if (decl.traitName !== undefined) {
          const templateTrait = this.traits.get(decl.traitName);
          if (templateTrait !== undefined && OPERATOR_TRAIT_NAMES.has(templateTrait.name)) {
            this.error(
              `method '${method.name}' cannot declare 'mut self': an operator impl keeps the operator laws' by-value 'self' — implement '${method.name}' with the plain 'self' the operator dispatcher forwards`,
              method.nameSpan,
              "E0217",
            );
            continue;
          }
        }
      }
      // The index law's one refusal, at the template's declaration: a
      // `get`/`set` member whose WRITTEN return names `Option` or `Result`
      // refuses naming the trait, the overload and the trap law — the
      // written shapes the declaration can judge itself (a member whose
      // return names one of the template's own parameters instantiates to
      // the answer per receiver, and the materialization's resolved check
      // refuses that there).
      if (
        decl.traitName === "Index" &&
        (method.name === "get" || method.name === "set") &&
        method.returnType !== undefined
      ) {
        const writtenAnswer = writtenNoTrapAnswerShape(method.returnType);
        if (writtenAnswer !== undefined) {
          this.error(
            `an Index impl's '${method.name}' cannot answer ${writtenAnswer}: no overload of an index form answers ${writtenAnswer} — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')`,
            method.returnType.span,
            "E0238",
          );
          continue;
        }
      }
    }

    if (decl.traitName !== undefined) {
      const traitDecl = this.traits.get(decl.traitName);
      if (traitDecl === undefined) {
        this.error(`unknown trait '${decl.traitName}'`, decl.traitNameSpan ?? decl.span, "E0231");
        return;
      }
      // The header's `Rhs` binding, on the binary operator traits: at most
      // one type argument, and a written one validates against the block's
      // parameters jointly with the declaration's bounds (the binding may
      // name them — `impl[T] Mul[Vec2[T]] for A[T]` — and a never-called
      // template still reports a bogus spelling honestly).
      if (isBinaryOperatorTrait(traitDecl.name)) {
        const traitArgs = decl.traitTypeArgs ?? [];
        if (traitArgs.length > 1) {
          this.error(
            `trait '${traitDecl.name}' takes at most one type argument on the impl header — the right-hand operand type its associated 'Rhs' binds to: write 'impl[${params.join(", ")}] ${traitDecl.name}[<type>] for ${baseName}[${params.join(", ")}]' (omitting the list binds 'Rhs' to 'Self')`,
            decl.traitNameSpan ?? decl.span,
            "E0231",
          );
          return;
        }
        if (traitArgs.length === 1) {
          const mergedBounds = [...(genericDecl.typeParamBounds ?? []), ...(blockBounds ?? [])];
          const blockConstList = (decl.constParams ?? []).map((c) => c.name);
          this.validateTypeExprInScope(
            traitArgs[0]!,
            params,
            `the right-hand type of trait '${traitDecl.name}' on this impl block`,
            mergedBounds,
            blockConstList,
          );
        }
      }
      // The associated bindings validate symbolically against the template's
      // own parameters (`type Item = U;`): completeness and name laws here,
      // the binding types materialized per instantiation like the method
      // signatures.
      this.collectImplAssocBindings(decl, traitDecl.name, traitDecl, params);
      // The supertrait law on the template: the drain waits for every impl to
      // register (the paired supertrait template may sit below in the file),
      // and a default body the template omits joins its written methods so
      // the completeness loop and the per-instantiation materializer read it
      // like a written one.
      this.pendingSupertraitChecks.push({ traitName: traitDecl.name, base: baseName, span: decl.span });
      this.synthesizeInheritedDefaults(decl, traitDecl, (name) => name);
      // Completeness against the trait is checked on the template: method
      // names, parameter counts, and — for a generic requirement — the
      // method-level shape law (the impl's own parameters against the
      // requirement's, checker/trait-shape.ts). Return-type agreement for
      // concrete signatures is re-checked with concrete bindings when a
      // method materializes.
      for (const req of traitDecl.methods) {
        const impl = decl.methods.find((m) => m.name === req.name);
        if (impl === undefined) {
          this.error(
            `missing method '${req.name}' in impl '${traitDecl.name}' for '${baseName}[${params.join(", ")}]'`,
            decl.span,
            "E0231",
          );
          continue;
        }
        if (this.isGenericDecl(req.typeParams)) {
          // The requirement declares its own type parameters: the whole
          // conformance (count, mut agreement, shape, bounds) runs here once
          // — the materializers re-check the return type with concrete
          // bindings per instantiation.
          const verdict = genericTraitMethodConformance(traitDecl.name, req, impl, `${baseName}[${params.join(", ")}]`, decl.assocTypes);
          if (verdict.kind === "refusal") {
            this.error(verdict.refusal.message, impl.nameSpan, verdict.refusal.code);
          }
          continue;
        }
        if (impl.params.length !== req.params.length) {
          this.error(
            `method '${req.name}' has ${impl.params.length} parameter(s), but trait '${traitDecl.name}' expects ${req.params.length}`,
            impl.nameSpan,
            "E0231",
          );
        }
        // The receiver-mutability agreement, on the template: the same law
        // the concrete collector enforces per instance.
        const implMut = impl.params[0]?.mutSelf === true;
        const reqMut = req.params[0]?.mutSelf === true;
        if (implMut !== reqMut) {
          this.error(
            reqMut
              ? `method '${req.name}' must declare 'mut self': trait '${traitDecl.name}' spells the mutating receiver, and every dispatch through the bound hands the impl the borrowed place — write 'fn ${req.name}(mut self)'`
              : `method '${req.name}' cannot declare 'mut self': trait '${traitDecl.name}' spells the plain by-value 'self', so the dispatcher hands an owned copy whose mutation would be lost — write 'fn ${req.name}(self)'`,
            impl.nameSpan,
            "E0217",
          );
        }
      }
      // The same extra-method law as concrete impls, on the template: a
      // method the trait does not require is refused at the declaration, so
      // it never materializes per instantiation with no requirement
      // signature to conform to (the materializer only answers requirement
      // names — an extra one falls through to the call site's ordinary
      // no-method diagnostic).
      const requiredNames = traitDecl.methods.map((req) => req.name);
      for (const method of decl.methods) {
        if (!requiredNames.includes(method.name)) {
          this.error(
            `method '${method.name}' is not a requirement of trait '${traitDecl.name}'; a trait impl carries exactly its trait's requirements (${requiredNames.map((n) => `'${n}'`).join(", ")}) — move '${method.name}' into an inherent 'impl ${baseName}[${params.join(", ")}]'`,
            method.nameSpan,
            "E0234",
          );
        }
        // A trait impl method conforms to one requirement signature: a
        // method declaring its own type parameters against a CONCRETE
        // requirement refuses (E0228) — the signature is fixed and the impl
        // must match it exactly; against a generic requirement the own
        // parameters are the conformance's subject (checked above). The
        // genuinely-wrong spellings keep the generic-declaration law.
        const reqForMethod = traitDecl.methods.find((r) => r.name === method.name);
        if (
          this.isGenericDecl(method.typeParams) &&
          (reqForMethod === undefined || !this.isGenericDecl(reqForMethod.typeParams))
        ) {
          this.error(
            `method '${method.name}' of a trait impl cannot declare its own type parameters — the requirement signature of '${traitDecl.name}.${method.name}' is concrete, and the impl must match it exactly; the own-parameter form belongs to an inherent 'impl ${baseName}[...]' method or an 'ext' block`,
            method.nameSpan,
            "E0228",
          );
        }
        // The template's own-parameter method validates its annotations
        // against the owner's parameters jointly (the same
        // declaration-validates law the inherent templates' methods run), so
        // a never-called method still reports an unknown type. The block's
        // bounds join the declaration's in the walk: inside the block the
        // parameter carries every bound.
        if (this.isGenericDecl(method.typeParams) && reqForMethod !== undefined && this.isGenericDecl(reqForMethod.typeParams)) {
          this.validateOwnTypeParams(method, params, "impl", undefined, blockBounds !== undefined ? [...(genericDecl.typeParamBounds ?? []), ...blockBounds] : undefined);
        }
      }
      // Coherence, template half: a second template of the same trait over
      // the same base never registers — two blanket impls would make every
      // instantiation satisfy the trait twice (E0208, naming both). On the
      // binary operator traits the key gains the `Rhs` binding: two
      // templates whose WRITTEN bindings differ both register (each covers
      // its binding for every instantiation); a coincidence refuses, and a
      // written-vs-instantiated coincidence a structural compare cannot see
      // refuses at the operator site, which names both headers.
      const byTrait = this.genericTraitImpls.get(baseName);
      const priorEntries = byTrait?.get(traitDecl.name) ?? [];
      if (priorEntries.length > 0) {
        const myArgs = decl.traitTypeArgs ?? [];
        const overlaps = (other: ImplDecl): boolean => {
          if (!isBinaryOperatorTrait(traitDecl.name)) return true;
          const theirArgs = other.traitTypeArgs ?? [];
          if (theirArgs.length === 0 && myArgs.length === 0) return true;
          if (theirArgs.length === 1 && myArgs.length === 1) {
            return writtenTypeExprsEqual(theirArgs[0]!, myArgs[0]!);
          }
          return false;
        };
        const prior = priorEntries.find((e) => overlaps(e));
        if (prior !== undefined) {
          const bothUnnamed = (prior.traitTypeArgs?.length ?? 0) === 0 && myArgs.length === 0;
          const diag = this.error(
            bothUnnamed
              ? `two impls of trait '${traitDecl.name}' for '${baseName}[${params.join(", ")}]' overlap — coherence: one trait has one impl per type; the template already registered at this impl makes every instantiation of '${baseName}' satisfy the trait`
              : `two impls of trait '${traitDecl.name}' for '${baseName}[${params.join(", ")}]' bind 'Rhs' to the same type — coherence keys an impl by trait, type head and right-hand type: one binding has one impl per type; give one a different right-hand type (write it in the trait's type-argument list) or remove one`,
            decl.span,
            "E0208",
            { data: { fix: "remove-impl" } },
          );
          this.noteOn(diag, prior.span, "the earlier template impl sits here");
          return;
        }
      }
      const traitMap = byTrait ?? new Map<string, ImplDecl[]>();
      traitMap.set(traitDecl.name, [...priorEntries, decl]);
      this.genericTraitImpls.set(baseName, traitMap);
      // The operator resolution's registry, template half: the entry keyed
      // by the base name, carrying the written binding. The operator site
      // resolves it per instance and matches the pair against it like a
      // concrete entry.
      if (isBinaryOperatorTrait(traitDecl.name)) {
        const byTraitEntries = this.operatorRhsEntries.get(traitDecl.name) ?? new Map<string, OperatorRhsEntry[]>();
        const list = byTraitEntries.get(baseName) ?? [];
        list.push({
          decl,
          ...(decl.traitTypeArgs !== undefined && decl.traitTypeArgs.length > 0
            ? { rhsExpr: decl.traitTypeArgs[0] }
            : {}),
          explicit: (decl.traitTypeArgs?.length ?? 0) > 0,
          span: decl.span,
          header: implBlockHeaderSpelling(decl, baseName),
        });
        byTraitEntries.set(baseName, list);
        this.operatorRhsEntries.set(traitDecl.name, byTraitEntries);
      }
      return;
    }

    const targetTe = decl.targetType;
    if (targetTe.kind !== "NamedType") return; // caller guarantees a named target
    if (targetTe.typeArgs.length !== params.length) {
      this.error(
        `impl blocks for generic type '${baseName}' spell every parameter position: write 'impl ${baseName}[${params.join(", ")}]', fixing any subset of the parameters with concrete types ('impl ${baseName}[i32, U]')`,
        targetTe.span,
        "E0231",
      );
      return;
    }
    // The pattern: each argument either leaves its position's own parameter
    // free (the bare parameter name, `impl Pair[T, U]`) or fixes a concrete
    // type (`impl Pair[i32, U]`). Swapped parameter names refuse — the
    // positions spell which method code sees which parameter, so a header
    // that permutes them reads as a different impl than it writes.
    const free: boolean[] = [];
    const fixed: (RhoType | undefined)[] = [];
    const fixedConst: (ConstArgValue | undefined)[] = [];
    const constParamDecls = new Map<string, ConstParamDecl>();
    for (const c of genericDecl.constParams ?? []) constParamDecls.set(c.name, c);
    let patternOk = true;
    targetTe.typeArgs.forEach((arg, i) => {
      const constParam = constParamDecls.get(params[i]!);
      if (constParam !== undefined) {
        // A const position: the free spelling is the position's own
        // parameter name, the fixed one a constant expression folded under
        // the const-argument law — the value is part of the pattern, and
        // arithmetic that spells one value fixes exactly that value.
        if (arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === params[i]) {
          free.push(true);
          fixed.push(undefined);
          fixedConst.push(undefined);
          return;
        }
        free.push(false);
        fixed.push(undefined);
        if (arg.kind === "NamedType" && arg.typeArgs.length === 0 && params.includes(arg.name)) {
          this.error(
            `impl blocks for generic type '${baseName}' spell its parameters positionally: parameter '${arg.name}' stands at position ${params.indexOf(arg.name)}, so write it there ('impl ${baseName}[${params.join(", ")}]') or fix this position with a constant`,
            arg.span,
            "E0231",
          );
          fixedConst.push(undefined);
          patternOk = false;
          return;
        }
        if (arg.kind !== "ConstArgTypeExpr") {
          this.error(
            `the slot fills '${params[i]}', a const parameter of '${baseName}', and takes a constant expression — a type names nothing there (E0213)`,
            arg.span,
            "E0213",
          );
          fixedConst.push(undefined);
          patternOk = false;
          return;
        }
        const scalar = this.constParamScalarType(constParam.type, constParam.type.span, baseName);
        if (scalar === undefined) {
          fixedConst.push(undefined);
          patternOk = false;
          return;
        }
        const folded = this.foldConstArgExpr(arg.expr, scalar, arg.span, `the pattern of '${baseName}'`);
        if (folded === undefined) {
          fixedConst.push(undefined);
          patternOk = false;
          return;
        }
        fixedConst.push(folded);
        return;
      }
      fixedConst.push(undefined);
      if (arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === params[i]) {
        free.push(true);
        fixed.push(undefined);
        return;
      }
      free.push(false);
      const resolved = this.resolveTypeExpr(arg);
      if (resolved.kind === "error") {
        patternOk = false;
        fixed.push(undefined);
        return;
      }
      if (arg.kind === "NamedType" && arg.typeArgs.length === 0 && params.includes(arg.name)) {
        this.error(
          `impl blocks for generic type '${baseName}' spell its parameters positionally: parameter '${arg.name}' stands at position ${params.indexOf(arg.name)}, so write it there ('impl ${baseName}[${params.join(", ")}]') or fix this position with a concrete type`,
          arg.span,
          "E0231",
        );
        patternOk = false;
      }
      fixed.push(resolved);
    });
    if (!patternOk) return;

    // A duplicate pattern is the ambiguity the resolution law refuses:
    // identical fixed sets are equally specific at every instance they
    // match, so the second block never dispatches (E0208, naming both).
    // The bounds soften exactly one case: two blocks of one pattern whose
    // BOUNDS differ keep disjoint candidate sets only while their method
    // names stay disjoint — blocks do not overload, so a name both declare
    // refuses on the second declaration (E0231, naming both headers), and
    // the refused method never registers.
    const entries = this.genericImpls.get(baseName) ?? [];
    for (const entry of entries) {
      const sameShape =
        entry.free.length === free.length &&
        entry.free.every((f: boolean, i: number) => f === free[i]);
      if (!sameShape) continue;
      const sameTypes = entry.fixed.every((t: RhoType | undefined, i: number) => {
        const other = fixed[i];
        const entryConst = entry.fixedConst?.[i];
        const thisConst = fixedConst[i];
        if (entryConst !== undefined || thisConst !== undefined) {
          return (
            entryConst !== undefined &&
            thisConst !== undefined &&
            constArgText(entryConst) === constArgText(thisConst)
          );
        }
        return t === undefined ? other === undefined : other !== undefined && typesEqual(t, other);
      });
      if (!sameTypes) continue;
      const sameBounds = implBoundsKey(entry.bounds) === implBoundsKey(blockBounds);
      if (sameBounds) {
        this.error(
          `two inherent impls of '${baseName}' spell the same pattern ('${this.implHeaderSpelling(baseName, free, fixed, params, fixedConst)}') — the call on a matching instance cannot pick between them (equally specific); the second block never dispatches — merge the blocks or fix a different subset of the parameters in one`,
          decl.span,
          "E0208",
          { data: { fix: "remove-impl" } },
        );
        this.noteOn(this.diagnostics[this.diagnostics.length - 1], entry.decl.span, "the earlier impl of the same pattern sits here");
        return;
      }
      // The same pattern, different bounds: the shared-name law.
      for (const method of [...decl.methods]) {
        const prior = entry.decl.methods.find((m: FnDecl) => m.name === method.name);
        if (prior === undefined) continue;
        const diag = this.error(
          `method '${method.name}' is declared by two impl blocks of '${baseName}' whose bounds differ ('${implBlockHeaderSpelling(entry.decl, baseName)}' and '${implBlockHeaderSpelling(decl, baseName)}') — impl methods are not overloadable: a call on an instance carrying both bounds matches both blocks equally, so the second declaration refuses; rename one method`,
          method.nameSpan,
          "E0231",
        );
        this.noteOn(diag, prior.nameSpan, "the first declaration sits here");
        decl.methods = decl.methods.filter((m: FnDecl) => m !== method);
      }
    }

    const seen = new Set<string>();
    for (const method of decl.methods) {
      // A method of an inherent impl may declare type parameters of its own
      // (`impl Lazy[T, U] { fn map[V](...) }`): the own parameters join the
      // impl's at every resolution, validated here so a never-called method
      // still reports its annotations, and instantiated per call site under
      // the monomorphizer's budget (the instance key gains the method's own
      // bindings: `Lazy[i32, string]__map__f64`). The block's bounds join
      // the declaration's in the walk.
      this.validateOwnTypeParams(method, params, "impl", undefined, blockBounds !== undefined ? [...(genericDecl.typeParamBounds ?? []), ...blockBounds] : undefined);
      if (seen.has(method.name)) {
        this.error(`duplicate method '${method.name}' in impl of '${baseName}'`, method.nameSpan, "E0231");
      }
      seen.add(method.name);
    }

    entries.push({ decl, free, fixed, fixedConst, ...(blockBounds !== undefined ? { bounds: blockBounds } : {}) });
    this.genericImpls.set(baseName, entries);
  }

  /**
   * The header spelling of an inherent impl's pattern, for the diagnostics:
   * free positions print the type's parameter, fixed ones the concrete type.
   */
  implHeaderSpelling(
    baseName: string,
    free: boolean[],
    fixed: (RhoType | undefined)[],
    params: string[],
    fixedConst?: (ConstArgValue | undefined)[],
  ): string {
    const args = free.map((f, i) => {
      if (f) return params[i]!;
      const c = fixedConst?.[i];
      return c !== undefined ? constArgText(c) : typeName(fixed[i]!);
    });
    return `impl ${baseName}[${args.join(", ")}]`;
  }

  /**
   * The declaration-time validation of a method's own type parameters: no
   * duplicates, none shadowing the owner's parameters, and every type
   * annotation in the signature and the body (checked per instantiation
   * otherwise — a never-called method never resolves them) resolves against
   * the owner's and the method's parameters jointly. Bounds validate like a
   * generic function's. `ownerParams` is the owning declaration's parameter
   * list (the impl's, or an ext block's); `ownerBounds` its bounds.
   */
  validateOwnTypeParams(
    method: FnDecl,
    ownerParams: string[],
    ownerLabel: string,
    ownerConstParams?: readonly string[],
    ownerBounds?: TypeParamBound[],
  ): void {
    // A method's own CONST parameter is not in this release: the method's
    // own parameters infer from the call's arguments (the generic-method
    // law), and a constant is a value no runtime argument can infer — the
    // declaration refuses the form outright (E0213).
    for (const c of method.constParams ?? []) {
      this.error(
        `method '${method.name}' cannot declare its own const parameter '${c.name}' — a method's own parameters infer from the call's arguments, and a constant is a value no runtime argument carries; put the const parameter on the type the impl (or the ext block) targets, or fix the constant at the call site`,
        c.nameSpan,
        "E0213",
      );
    }
    if (method.typeParams === undefined || method.typeParams.length === 0) return;
    const scope = [...ownerParams, ...method.typeParams];
    const seenOwn = new Set<string>();
    for (const tp of method.typeParams) {
      if (seenOwn.has(tp)) {
        this.error(`duplicate type parameter '${tp}' on method '${method.name}'`, method.nameSpan, "E0228");
      }
      seenOwn.add(tp);
      if (ownerParams.includes(tp)) {
        this.error(
          `method '${method.name}' declares type parameter '${tp}', shadowing ${ownerLabel === "ext block" ? "the ext block's" : "the impl's"} own parameter of the same name — the two families must stay nameable apart; rename the method's parameter`,
          method.nameSpan,
          "E0228",
        );
      }
    }
    this.validateTypeParamBounds(method.typeParamBounds, `${ownerLabel} method '${method.name}'`);
    for (const param of method.params) {
      // The receiver's parsed type is the `Self` placeholder; the
      // materializers resolve it against the instance. Its type expression
      // carries no user-written name to validate.
      if (param.isSelf) continue;
      this.validateTypeExprInScope(param.type, scope, `parameter '${param.name}' of method '${method.name}'`, ownerBounds);
    }
    if (method.returnType !== undefined) {
      this.validateTypeExprInScope(method.returnType, scope, `return type of method '${method.name}'`, ownerBounds);
    }
    walkBodyTypeExprs(method.body, (te) => {
      this.validateTypeExprInScope(te, scope, `body of method '${method.name}'`, ownerBounds);
    });
  }

  /**
   * True when `tName` names a root-module struct whose export face is the
   * HANDLE face (`#[export(handle)]`, or the explicit mode's default for a
   * struct with `pub` inherent methods): its instances cross as live handles
   * and its `pub` inherent methods are the host class's methods.
   */
  isHandleExportedStruct(tName: string): boolean {
    const t = this.ctx.lookup(tName);
    return t !== undefined && t.kind === "struct" && (t as StructType).def.exportHandle === true;
  }

  /**
   * The impl block's rank in the dependency order (`implCollectionOrder`, the
   * project driver's dependencies-first module list): the origin module's
   * position, the root and anything unlisted last. The origin rides the
   * merged declaration as the module's own prefix (`numeric.`); the root
   * spells "". The rank keeps an impl header's instantiation reading the
   * bounds its dependencies' impl blocks registered at their own
   * collection — never the load order, which interleaves siblings.
   */
  implCollectionRank(decl: ImplDecl): number {
    const order = this.implCollectionOrder;
    if (order === undefined) return 0;
    if (decl.originModule === undefined || decl.originModule === "") return Number.MAX_SAFE_INTEGER;
    const name = decl.originModule.endsWith(".") ? decl.originModule.slice(0, -1) : decl.originModule;
    const at = order.indexOf(name);
    return at === -1 ? Number.MAX_SAFE_INTEGER - 1 : at;
  }

  collectImplDecl(decl: ImplDecl): void {
    // The bounded-impl spelling over a target that is no generic type's
    // parameter form: the block's parameter list binds nothing here (the
    // header law lives in the generic collector) — refuse with the bounded
    // block's spelling named.
    if (decl.typeParams !== undefined && decl.typeParams.length > 0) {
      this.error(
        `the impl block's parameter list binds a generic type's parameters — this target names no parameter form, so the list binds nothing; write the block over the type's parameter form ('impl[${decl.typeParams.join(", ")}] <Type>[${decl.typeParams.join(", ")}]') or drop the list`,
        decl.targetType.span,
        "E0231",
      );
      return;
    }
    // `impl From[E] for F`: the conversion surface — `?` consults the pair,
    // and `s as F` converts through the same impl. It shares the impl
    // machinery (the `from` method lowers like any impl method) but carries
    // its own header law — the source type rides the trait name — so it
    // collects through its own path below.
    if (decl.traitName === "From") {
      this.collectFromImpl(decl);
      return;
    }
    // `impl TryFrom[S] for T`: the fallible conversion — `s as? T` answers
    // `Result[T, E]` through the impl's one `tryFrom` method. Same header
    // shape as `From`, its own path below.
    if (decl.traitName === "TryFrom") {
      this.collectTryFromImpl(decl);
      return;
    }
    // The impl header's trait type arguments. The ten binary operator traits
    // take exactly one — the right-hand operand type the trait's associated
    // `Rhs` binds to (`impl Mul[f64] for V`; omitting the list binds `Rhs` to
    // `Self`). Every other trait takes none: a trait has no type parameters
    // of its own, so `impl Wrap[X] for T` spells nothing (the From/TryFrom
    // source-type headers dispatched above).
    if (decl.traitName !== undefined && (decl.traitTypeArgs?.length ?? 0) > 0) {
      if (isBinaryOperatorTrait(decl.traitName)) {
        if (decl.traitTypeArgs!.length > 1) {
          this.error(
            `trait '${decl.traitName}' takes at most one type argument on the impl header — the right-hand operand type its associated 'Rhs' binds to: write 'impl ${decl.traitName}[<type>] for <the type>' (omitting the list binds 'Rhs' to 'Self')`,
            decl.traitNameSpan ?? decl.span,
            "E0231",
          );
          return;
        }
      } else {
        this.error(
          `trait '${decl.traitName}' takes no type arguments on the impl header — only the binary operator traits (Add, Sub, Mul, Div, Rem, BitAnd, BitOr, BitXor, Shl, Shr) name their right-hand operand type there, and only 'From[E]' and 'TryFrom[S]' name a source type`,
          decl.traitNameSpan ?? decl.span,
          "E0231",
        );
        return;
      }
    }
    // `impl Drop for S`: the destructor hook's own header law (E0233). The
    // runtime's disposal walk calls the hook — no user call site dispatches
    // it — so the whole impl is one shape: a concrete heap struct carrying
    // exactly one method `fn drop(mut self)` with no return value.
    if (decl.traitName === "Drop") {
      this.collectDropImpl(decl);
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") {
      // The parameterized spelling (`impl Slice[T]`) never resolves: Slice
      // registers no generic template, so the resolver answers "unknown
      // type 'T'" and buries the actual law. Refuse at the header with the
      // slice view's own voice — the same refusal a concrete target gets
      // below, for every spelling that names the view.
      if (decl.targetType.kind === "NamedType" && decl.targetType.name === "Slice") {
        this.error(
          `cannot impl for a slice type: a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own`,
          decl.targetType.span,
          "E0222",
        );
      }
      return;
    }
    // An impl on a slice view is refused (E0222): the view's surface is the
    // builtin spellings (len/getUnchecked/setUnchecked, s[i], s[a..b], for)
    // — there is no user-method dispatch to extend, and the receiver's
    // borrowed-by-construction ABI has no user entry point.
    if (isSlice(targetType)) {
      this.error(
        `cannot impl for '${typeName(targetType)}': a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own`,
        decl.targetType.span,
        "E0222",
      );
      return;
    }
    const tName = typeName(targetType);

    // The impl-ownership laws, at the resolved header:
    // - an inherent impl only in the type's own module (the same voice the
    //   generic collector reports, at the concrete header);
    // - a trait impl of a user trait only in the trait's module or the
    //   type's (the orphan rule) — the compiler-provided traits (the
    //   operator set, Show, Drop, Clone, the conversion pair) have no module
    //   and answer to no orphan rule;
    // - coherence: a second impl of one trait for one type never registers.
    //   Two concrete impls of the pair refuse here, naming both blocks, and
    //   a concrete-instantiation impl under an existing template
    //   (`impl Shape for Box[i32]` beside `impl Shape for Box[T]`) refuses
    //   the same way — the template already makes every instantiation
    //   satisfy the trait.
    // The right-hand binding this impl makes, the coherence key's third
    // component on the binary operator traits: the header's written type
    // argument, or the implementing type itself for the un-named spelling
    // (`Rhs` bound to `Self`). The bare `Self` argument spells the same
    // binding the omission does, so the two spellings coincide. Computed
    // here (the target has resolved) so both the coherence key and the
    // method conformance below read one binding.
    const rhsExplicit =
      decl.traitName !== undefined &&
      isBinaryOperatorTrait(decl.traitName) &&
      (decl.traitTypeArgs?.length ?? 0) === 1;
    let rhsBinding: RhoType | undefined;
    if (rhsExplicit) {
      const arg = decl.traitTypeArgs![0]!;
      if (arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === "Self") {
        rhsBinding = targetType;
      } else {
        rhsBinding = this.resolveTypeExpr(arg);
        if (rhsBinding.kind === "error") return;
      }
    }
    const originModule = moduleTail(decl.originModule);
    if (decl.traitName === undefined) {
      const ownerModule = moduleOfName(tName);
      if (originModule !== ownerModule) {
        this.error(
          `an inherent impl of '${tName}' must be written in the type's own module '${ownerModule}' — this block sits in ${originModule === "" ? "the root module" : `module '${originModule}'`}; move the block into ${ownerModule === "" ? "the root file" : `${ownerModule}'s source`}, or spell the method as an 'ext' block (an ext adds methods to a type from any module)`,
          decl.targetType.span,
          "E0236",
        );
        return;
      }
    } else {
      const traitModule = this.userTraitModules.get(decl.traitName);
      if (traitModule !== undefined && originModule !== traitModule && originModule !== moduleOfName(tName)) {
        this.error(
          `the impl of trait '${decl.traitName}' for '${tName}' must be written in the trait's module ('${traitModule}') or the type's ('${moduleOfName(tName) || "the root module"}') — this block sits in ${originModule === "" ? "the root module" : `module '${originModule}'`}, a third module: move it, or add the method as an 'ext' block, which any module may write`,
          decl.span,
          "E0236",
        );
        return;
      }
      // The right-hand binding this impl makes, the coherence key's third
      // component on the binary operator traits: the header's written type
      // argument, or the implementing type itself for the un-named spelling
      // (`Rhs` bound to `Self`). The bare `Self` argument spells the same
      // binding the omission does, so the two spellings coincide.
      if (isBinaryOperatorTrait(decl.traitName)) {
        // Coherence on a binary operator trait keys by trait, implementing
        // type and `Rhs` binding: two impls of one trait for one type are
        // legal when their bindings differ and refuse when they coincide.
        const binding = rhsExplicit ? rhsBinding! : targetType;
        const entries = this.operatorRhsEntries.get(decl.traitName)?.get(tName) ?? [];
        const prior = entries.find((e) => e.rhs !== undefined && typesEqual(e.rhs, binding));
        if (prior !== undefined) {
          const bothUnnamed = !prior.explicit && !rhsExplicit;
          const diag = this.error(
            bothUnnamed
              ? `two impls of trait '${decl.traitName}' for '${tName}' overlap — coherence: one trait has one impl per type, so the second block never dispatches and the bound reads twice`
              : `two impls of trait '${decl.traitName}' for '${tName}' bind 'Rhs' to the same type ('${typeName(binding)}') — coherence keys an impl by trait, type and right-hand type: one binding has one impl; give one a different right-hand type (write it in the trait's type-argument list, 'impl ${decl.traitName}[<type>] for ${tName}') or remove one`,
            decl.span,
            "E0208",
            { data: { fix: "remove-impl" } },
          );
          this.noteOn(diag, prior.span, "the earlier impl of the same pair sits here");
          return;
        }
      } else {
        const priorSpan = this.traitImpls.get(decl.traitName)?.get(tName);
        if (priorSpan !== undefined) {
          const diag = this.error(
            `two impls of trait '${decl.traitName}' for '${tName}' overlap — coherence: one trait has one impl per type, so the second block never dispatches and the bound reads twice`,
            decl.span,
            "E0208",
            { data: { fix: "remove-impl" } },
          );
          this.noteOn(diag, priorSpan, "the earlier impl of the same pair sits here");
          return;
        }
      }
      const base = targetType.kind === "struct" || targetType.kind === "enum" ? targetType.def.genericBase : undefined;
      if (base !== undefined) {
        const templates = this.genericTraitImpls.get(base)?.get(decl.traitName) ?? [];
        for (const template of templates) {
          if (!isBinaryOperatorTrait(decl.traitName)) {
            const diag = this.error(
              `two impls of trait '${decl.traitName}' for '${tName}' overlap — coherence: the template 'impl ${decl.traitName} for ${base}[T]' already makes every instantiation of '${base}' satisfy the trait, and this concrete impl names one of them twice`,
              decl.span,
              "E0208",
              { data: { fix: "remove-impl" } },
            );
            this.noteOn(diag, template.span, "the template impl sits here");
            return;
          }
          // The template's binding, instantiated at this concrete target's
          // arguments: the un-named spelling binds `Rhs` to the instance
          // (this very target), the written one resolves under the
          // instance's bindings. A coincidence is the overlap the law
          // refuses; a difference is the second legal impl.
          const templateArg = template.traitTypeArgs?.[0];
          let templateRhs: RhoType = targetType;
          if (templateArg !== undefined) {
            const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base)!;
            const instance = targetType as StructType | EnumType;
            const prev = this.typeBindings;
            const bindings = new Map<string, RhoType>();
            (genericDecl.typeParams ?? []).forEach((p, i) => bindings.set(p, instance.def.typeArgs![i]!));
            this.typeBindings = bindings;
            try {
              const resolved = this.resolveTypeExpr(templateArg);
              if (resolved.kind !== "error") templateRhs = resolved;
            } finally {
              this.typeBindings = prev;
            }
          }
          const binding = rhsExplicit ? rhsBinding! : targetType;
          if (!typesEqual(templateRhs, binding)) continue;
          const bothUnnamed = (template.traitTypeArgs?.length ?? 0) === 0 && !rhsExplicit;
          const diag = this.error(
            bothUnnamed
              ? `two impls of trait '${decl.traitName}' for '${tName}' overlap — coherence: the template 'impl ${decl.traitName} for ${base}[T]' already makes every instantiation of '${base}' satisfy the trait, and this concrete impl names one of them twice`
              : `two impls of trait '${decl.traitName}' for '${tName}' bind 'Rhs' to the same type ('${typeName(binding)}') — coherence keys an impl by trait, type and right-hand type: the template ${implBlockHeaderSpelling(template, base)} already answers the pair; give one a different right-hand type or remove one`,
            decl.span,
            "E0208",
            { data: { fix: "remove-impl" } },
          );
          this.noteOn(diag, template.span, "the template impl sits here");
          return;
        }
      }
    }

    let traitDecl: TraitDecl | undefined;
    if (decl.traitName !== undefined) {
      traitDecl = this.traits.get(decl.traitName);
      if (traitDecl === undefined) {
        this.error(`unknown trait '${decl.traitName}'`, decl.traitNameSpan ?? decl.span, "E0231");
      }
    } else if ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0) {
      // Associated bindings live in trait impls: an inherent impl declares
      // no trait, so there is no requirement set for a binding to answer.
      this.refuseAssocOnInherentImpl(decl);
    }

    // Operator traits cannot be implemented for the scalar primitives: they
    // keep their built-in operators, and registering an `add` method on `i32`
    // would promise a shadowing the operator dispatcher never honors.
    // Non-operator trait impls on primitives keep their existing behavior.
    // (Tuples are out of reach here by construction: a tuple type has no
    // writable name.) The law's one widening — the raw `V128` vector — is
    // the record's (spec/reference/generics.md, the operator-impl record):
    // V128 carries NO builtin operators (the family-typed primitives keep
    // theirs, total and compiler-owned; a raw vector has no lane family to
    // bind an arithmetic to), so an impl defines the program's operator
    // surface over raw vectors instead of shadowing one, and it lowers
    // through the ordinary static dispatch a struct's operator impl uses —
    // the wrapper carrier (`value struct Wrap { v: V128 }` with `impl Add
    // for Wrap`) already proved the shape compiles. The compare pair
    // refuses with the mask law: a SIMD compare answers the family's lane
    // mask, never `bool`, so `==`/`<` on a vector have no operator shape
    // for an impl to define — the mask methods (`a.eq(b)`, `a.lt(b)`, ...)
    // are the compare surface, and `select` blends through one.
    if (
      traitDecl !== undefined &&
      OPERATOR_TRAIT_NAMES.has(traitDecl.name) &&
      targetType.kind !== "struct" &&
      targetType.kind !== "enum"
    ) {
      if (isV128(targetType)) {
        if (traitDecl.name === "Eq" || traitDecl.name === "Cmp") {
          this.error(
            `cannot impl '${traitDecl.name}' for '${tName}': a SIMD compare answers the family's lane mask, not bool — the masks are the methods ('a.eq(b)', 'a.ltS(b)'/'a.ltU(b)' on the integer families, 'a.lt(b)' on the floats), and 'a.select(b, mask)' blends through one, so the compare operators have no impl shape for a vector`,
            decl.traitNameSpan ?? decl.span,
            "E0231",
          );
          return;
        }
      } else if (
        targetType.kind === "array" ||
        targetType.kind === "map" ||
        targetType.kind === "set" ||
        targetType.kind === "bytes"
      ) {
        // The deferred half of the same record: the builtin containers keep
        // the compiler's own operator surface (`==` on an Array compares
        // structurally by the language's law, on Bytes bytewise), and an
        // impl would promise a shadow the dispatcher never honors. The law
        // moves here only when a record answers the aliasing and semantics
        // questions — `==` on a Map must not begin to deep-compare
        // invisibly, and the containers' operator set has no per-lane
        // machine to fall back to the way V128's arithmetic has.
        this.error(
          `cannot impl '${traitDecl.name}' for '${tName}': the builtin containers keep the compiler's own operator surface — '==' and the arithmetic on a container answer by the language's law, and an impl would promise a shadow the dispatcher never honors (the record that moves this law must answer aliasing and the deep-compare question first: '==' on a Map must not deep-compare invisibly)`,
          decl.traitNameSpan ?? decl.span,
          "E0231",
        );
        return;
      } else {
        this.error(
          `cannot impl '${traitDecl.name}' for '${tName}': primitives keep their built-in operators`,
          decl.traitNameSpan ?? decl.span,
          "E0231",
        );
        return;
      }
    }
    // The Index trait's own target law: the types whose `t[i]`/`t[i] = v`
    // already answers — or whose lookup surface the index form must never
    // shadow — keep the compiler's own index surface. A user type (struct or
    // enum) joins through the impl; a scalar joins too (the methods table
    // already carries user methods per prim name).
    if (traitDecl !== undefined && traitDecl.name === "Index") {
      const builtinIndex =
        targetType.kind === "array" ||
        targetType.kind === "bytes" ||
        targetType.kind === "map" ||
        targetType.kind === "set" ||
        isFixArray(targetType) ||
        (targetType.kind === "prim" && targetType.name === "string");
      if (builtinIndex) {
        this.error(
          `cannot impl 'Index' for '${tName}': the built-in index surface is the compiler's own — 't[i]' and 't[i] = v' already answer for this type, and a user impl could only shadow them (Map.get stays a lookup answering Option[V], never an index form)`,
          decl.traitNameSpan ?? decl.span,
          "E0231",
        );
        return;
      }
    }
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    this.methods.set(tName, typeMethods);

    const prevSelf = this.currentSelfType;
    this.currentSelfType = targetType;

    // The associated bindings collect before the methods, so the
    // requirement-resolution half of the completeness loop reads them
    // (`Self.Item`, and the trait's bare `Item`) from the tables.
    if (traitDecl !== undefined) {
      this.collectImplAssocBindings(decl, traitDecl.name, traitDecl, undefined);
      // The supertrait law queues here (drained after every impl registers —
      // the file's impl order must not turn a later impl into a false
      // refusal), and a method the impl omits but the trait gives a default
      // body joins the written methods, so every law below reads it like a
      // written one.
      this.pendingSupertraitChecks.push({ traitName: traitDecl.name, target: targetType, span: decl.span });
      this.synthesizeInheritedDefaults(decl, traitDecl, (name) => `${tName}__${name}`);
      // The Index trait's trap law, at the binding: an impl whose `Item`
      // answers `Option[...]` would make `t[i]` answer an Option — the one
      // shape the index surface exists to refuse. The non-trapping read is
      // an ordinary method the author writes (`tryGet(i) -> Option[Item]`,
      // `getOr(i, fallback)`), never the index form.
      if (traitDecl.name === "Index") {
        const item = this.assocTypeBindings.get("Index")?.get(tName)?.get("Item");
        if (
          item !== undefined &&
          item.kind === "enum" &&
          item.def.genericBase === "Option" &&
          !!item.def.typeArgs &&
          item.def.typeArgs.length === 1
        ) {
          this.error(
            `an Index impl cannot bind 'type Item = ${typeName(item)}': indexing never answers Option — 't[i]' is the trapping read, and the non-trapping one is an ordinary method the type's author writes ('tryGet(i) -> ${typeName(item)}', 'getOr(i, fallback)')`,
            decl.assocTypes?.find((b) => b.name === "Item")?.span ?? decl.span,
            "E0231",
          );
        }
      }
    }

    const implementedNames = new Set<string>();
    // The signatures this impl's methods registered under, by written name —
    // the completeness loop reads the required method's signature here when
    // the methods-table row went to another binding impl (the dot-call
    // surface's single row).
    const methodSigs = new Map<string, FnSignature>();
    const requiredNames = traitDecl !== undefined ? traitDecl.methods.map((req) => req.name) : [];
    for (const method of decl.methods) {
      this.lintName(method.name, method.nameSpan, "function");
      implementedNames.add(method.name);
      // A trait impl carries exactly the trait's requirements: the trait is
      // the whole contract, so a method outside its requirement set has no
      // law to conform to (no requirement signature to check against) and
      // nothing to dispatch through — the method belongs in an inherent
      // impl, where it is an ordinary method of the type. The refusal fires
      // before registration, so the name never reaches the method surface
      // and a call site reads the ordinary no-method diagnostic.
      if (traitDecl !== undefined && !requiredNames.includes(method.name)) {
        this.error(
          `method '${method.name}' is not a requirement of trait '${traitDecl.name}'; a trait impl carries exactly its trait's requirements (${requiredNames.map((n) => `'${n}'`).join(", ")}) — move '${method.name}' into an inherent 'impl ${tName}'`,
          method.nameSpan,
          "E0234",
        );
        continue;
      }
      // A trait impl method conforms to the trait's requirement signature —
      // concrete or generic. A generic requirement (`fn make[T](self, seed:
      // T) -> T;`) is served by the impl method declaring the same count of
      // its own parameters, bounds at least the requirement's, and the
      // matching signature shape (checker/trait-shape.ts answers the
      // structured verdict); the method joins the per-call-site template
      // table, the trait's name riding every materialized signature so a
      // call through a bound reads the static-dispatch law unchanged. A
      // method declaring its own parameters against a CONCRETE requirement
      // still refuses (E0228) — the requirement's signature is fixed, and
      // the impl must match it exactly. An inherent method may declare its
      // own: the declaration validates against the empty owner scope here (a
      // concrete impl has no parameters of its own), and the method joins
      // the per-call-site template table instead of the eager surface.
      const req = traitDecl !== undefined ? traitDecl.methods.find((m) => m.name === method.name) : undefined;
      const reqGeneric = req !== undefined && this.isGenericDecl(req.typeParams);
      if (this.isGenericDecl(method.typeParams) || reqGeneric) {
        if (traitDecl === undefined) {
          // The inherent impl's own-parameter method: the declaration
          // validates against the empty owner scope (a concrete impl has no
          // parameters of its own) and joins the per-call-site template
          // table — the shape it has had since the generic-method law.
          this.validateOwnTypeParams(method, [], "impl");
          const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
          this.methods.set(tName, typeMethods);
          const byName = this.concreteGenericMethods.get(tName) ?? new Map<string, FnDecl>();
          if (byName.has(method.name) || typeMethods.has(method.name) || this.traitGenericMethods.get(tName)?.has(method.name)) {
            this.error(
              `method '${method.name}' is already defined on '${tName}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
              method.nameSpan,
              "E0231",
            );
            continue;
          }
          byName.set(method.name, method);
          this.concreteGenericMethods.set(tName, byName);
          continue;
        }
        if (req === undefined) {
          // The trait itself refused earlier on this tape (unknown name);
          // an own-parameter spelling keeps its refusal voice.
          if (this.isGenericDecl(method.typeParams)) {
            this.error(
              `method '${method.name}' of a trait impl cannot declare its own type parameters — the trait's requirement signature is concrete, and the impl must match it exactly; the own-parameter form belongs to an inherent 'impl ${tName}' method or an 'ext' block`,
              method.nameSpan,
              "E0228",
            );
          }
          continue;
        }
        if (!reqGeneric) {
          this.error(
            `method '${method.name}' of a trait impl cannot declare its own type parameters — the requirement signature of '${traitDecl.name}.${method.name}' is concrete, and the impl must match it exactly; the own-parameter form belongs to an inherent 'impl ${tName}' method or an 'ext' block`,
            method.nameSpan,
            "E0228",
          );
          continue;
        }
        this.validateOwnTypeParams(method, [], "impl");
        const verdict = genericTraitMethodConformance(traitDecl.name, req, method, tName, decl.assocTypes);
        if (verdict.kind === "refusal") {
          this.error(verdict.refusal.message, method.nameSpan, verdict.refusal.code);
          continue;
        }
        const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
        this.methods.set(tName, typeMethods);
        if (
          this.concreteGenericMethods.get(tName)?.has(method.name) ||
          this.traitGenericMethods.get(tName)?.has(method.name) ||
          typeMethods.has(method.name)
        ) {
          this.error(
            `method '${method.name}' is already defined on '${tName}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
            method.nameSpan,
            "E0231",
          );
          continue;
        }
        const byName = this.traitGenericMethods.get(tName) ?? new Map<string, { decl: FnDecl; traitName: string }>();
        byName.set(method.name, { decl: method, traitName: traitDecl.name });
        this.traitGenericMethods.set(tName, byName);
        continue;
      }
      // The receiverless members: a trait impl may spell a requirement the
      // trait declares with no receiver at all — `trait Numeric { fn zero()
      // -> Self; }`, and with parameters the trait's shape carries
      // (`fn load(buf: Array[Self.Store], i: i32) -> Self`). The member is
      // an identity or conversion of the implementing type itself, resolved
      // through the type parameter the bound hangs on (`T.zero()`,
      // `T.load(buffer, i)`), never through a receiver. The impl spells the
      // member the same way (no `self` anywhere), the signature resolves
      // under the impl's own context (Self and the trait's associated
      // members answer through this impl), and the member registers as a
      // plain function keyed in the receiverless table — never the methods
      // table, whose readers dispatch on a receiver. An inherent impl
      // carries no trait to name the implementing type, so its
      // receiverless spelling keeps the method law: a method on the type
      // takes a receiver.
      if (method.params[0]?.isSelf !== true) {
        if (traitDecl === undefined) {
          this.error(
            `method '${method.name}' must take 'self' as its first parameter — an inherent impl's method is a method on the type, and a receiverless member belongs to a trait impl (the trait declares 'fn ${method.name}(...)', and the call resolves through the bounded type parameter)`,
            method.nameSpan,
            "E0231",
          );
          continue;
        }
        const reqNoReceiver = traitDecl.methods.find((m) => m.name === method.name);
        if (reqNoReceiver === undefined || reqNoReceiver.params[0]?.isSelf === true) {
          this.error(
            `method '${method.name}' must take 'self' as its first parameter — trait '${traitDecl.name}' spells '${method.name}' with a receiver, and the impl spells the member the same way`,
            method.nameSpan,
            "E0231",
          );
          continue;
        }
        const mangled = `${tName}__${method.name}`;
        if (
          this.functions.has(mangled) ||
          this.concreteGenericMethods.get(tName)?.has(method.name) ||
          this.traitGenericMethods.get(tName)?.has(method.name) ||
          this.receiverlessMembers.get(tName)?.has(method.name)
        ) {
          this.error(
            `method '${method.name}' is already defined on '${tName}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
            method.nameSpan,
            "E0231",
          );
          continue;
        }
        if (method.async === true) {
          this.error(
            `'${method.name}' cannot be 'async' — an async fn is a top-level state machine; impl and trait methods have no async form`,
            method.nameSpan,
            "E0214",
          );
        }
        this.refuseVariadicCarrier(method.params, "an impl method", method.nameSpan, "E0231");
        const params: FnSignature["params"] = [];
        const paramNames = new Set<string>();
        for (const param of method.params) {
          if (paramNames.has(param.name)) {
            this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
            continue;
          }
          paramNames.add(param.name);
          params.push({
            name: param.name,
            type: this.resolveTypeExpr(param.type),
            nameSpan: param.nameSpan,
          });
        }
        const returnType = method.returnType
          ? this.resolveTypeExpr(method.returnType)
          : this.ctx.unit;
        if (traitDecl !== undefined) {
          this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan, traitDecl.name);
        }
        const sig: FnSignature = {
          name: mangled,
          nameSpan: method.nameSpan,
          params,
          returnType,
          declSpan: method.span,
          isImplMethod: true,
          implSelfType: targetType,
          traitName: traitDecl.name,
        };
        this.functions.set(mangled, sig);
        this.fnDecls.set(mangled, method);
        this.fnOrder.push(mangled);
        const byMember = this.receiverlessMembers.get(tName) ?? new Map<string, { decl: FnDecl; traitName: string; mangled: string }>();
        byMember.set(method.name, { decl: method, traitName: traitDecl.name, mangled });
        this.receiverlessMembers.set(tName, byMember);
        continue;
      }
      // The impl-side spelling mismatch: the trait spells the member
      // receiverless and the impl hangs a receiver on it — the impl spells
      // the member the same way the trait does, and a receiver-carrying
      // spelling is a different member the call through the type parameter
      // could never resolve.
      if (
        traitDecl !== undefined &&
        traitDecl.methods.find((m) => m.name === method.name)?.params[0]?.isSelf !== true
      ) {
        this.error(
          `method '${method.name}' must not take a receiver — trait '${traitDecl.name}' spells '${method.name}' receiverless, and the impl spells the member the same way: write 'fn ${method.name}(${method.params.slice(1).map((p) => `${p.name}: <the type>`).join(", ")})' with no 'self' (the call resolves through the bounded type parameter: 'T.${method.name}(...)')`,
          method.nameSpan,
          "E0231",
        );
        continue;
      }
      // The dispatch model passes the receiver as params[0]; a method without
      // `self` cannot be called as a method, so refuse it here instead of
      // registering a signature the call paths cannot honor.
      if (method.params[0]?.isSelf !== true) {
        this.error(
          `method '${method.name}' must take 'self' as its first parameter`,
          method.nameSpan,
          "E0231",
        );
        continue;
      }
      // `mut self` on the carriers the design refuses, one diagnostic per
      // method naming its carrier and the workaround. The method is not
      // registered, so a call site cannot reach a mut signature that was
      // refused here (no cascade).
      if (method.params[0]?.mutSelf === true) {
        if (traitDecl !== undefined && OPERATOR_TRAIT_NAMES.has(traitDecl.name)) {
          this.error(
            `method '${method.name}' cannot declare 'mut self' in an impl of operator trait '${traitDecl.name}': the operator laws pin by-value 'self' (the dispatcher owns the operands it forwards) — implement '${method.name}' with the plain 'self'`,
            method.nameSpan,
            "E0217",
          );
          continue;
        }
        // A trait impl's `mut self` is legal when the requirement spells it
        // (the agreement law just below); an inherent impl's is legal on
        // every carrier: an enum's receiver is the borrowed pointer with the
        // whole-variant replace, a value struct's rides the group ABI
        // field-wise in and out.
      }
      // The key claim runs first: rho's naming laws are lints, so two legal
      // (type, method) spellings can concat to one natural key (`A.f__g` and
      // `A__f.g` both spell `A__f__g`). `claimFnKey` gives this identity its
      // own key — the natural one, or a `$N` mint when a foreign method got
      // there first — so the one-name guards below read only true same-type
      // duplicates and a foreign collision never refuses a legal method or
      // adopts a foreign body. Same-name members of one type share the
      // identity and keep the shared key the carves ride.
      const primaryMangled = this.claimFnKey(
        `${tName}\u0000${method.name}`,
        `${tName}__${method.name}`,
      );
      // The binary operator traits' mangled key carries the impl's `Rhs`
      // binding when the header spelled it (`V__mul$f64`) — two impls of one
      // trait for one type never collide. The un-named spelling keeps the
      // plain key every existing impl registered under; a same-binding pair
      // already refused at the coherence key, and a suffixed key cannot
      // collide with the plain one (the explicit spelling coinciding with
      // the un-named binding is that same refused pair).
      const isRhsTrait = traitDecl !== undefined && isBinaryOperatorTrait(traitDecl.name);
      const mangled =
        isRhsTrait && rhsExplicit
          ? overloadMangledName(primaryMangled, [{ type: rhsBinding! }])
          : primaryMangled;
      // The dot-call surface's row: the type's `Self`-binding impl is the
      // canonical reader (`a.mul(b)` resolves the un-named impl, exactly the
      // surface a single impl has always had). An explicit-Rhs impl takes
      // the row only when no entry registered before it — the operator
      // itself resolves over the full binding set either way.
      const rhsEntriesSoFar =
        traitDecl !== undefined && isRhsTrait
          ? this.operatorRhsEntries.get(traitDecl.name)?.get(tName) ?? []
          : [];
      const writesMethodRow = !isRhsTrait || !rhsExplicit || rhsEntriesSoFar.length === 0;
      // The iterator trait's adoption carve (the record's section 12): a
      // trait impl's member beside an inherent method of the same name is
      // the trait's — the impl's `next` registering while a plain method
      // (traitName unset) already took the mangled slot does not refuse; the
      // impl's member takes the name (the methods table below overwrites)
      // and the registration keeps the existing fnOrder position. The
      // inherent method neither satisfies the trait (completeness still
      // demands the impl's own declaration) nor collides with it. An
      // own-parameter method of the same name keeps its refusal — the carve
      // is the plain-method adoption only.
      const iterTrait =
        traitDecl !== undefined && method.name === "next"
          ? this.iteratorTraitOf()
          : undefined;
      const existed = this.functions.has(mangled);
      const adoptOverInherent =
        existed &&
        iterTrait !== undefined &&
        traitDecl!.name === iterTrait.name &&
        this.functions.get(mangled)?.traitName === undefined;
      // An Index impl's `get`/`set` overload join: the trait's required
      // member registers first under the plain mangled key, and a further
      // same-name member joins the impl's overload set under its own
      // overload-mangled key instead of refusing — a bracket list and the
      // written call resolve over the set by the ordinary overload rules.
      // The join reads the EXISTING member's trait name: only the Index
      // trait's own member is the set's primary — an inherent method of the
      // name (or a generic one) keeps the one-name law and the duplicate
      // refuses exactly as before this surface existed. The adoption carve
      // and the join are independent exemptions of the one-name law.
      const indexOverloadJoin =
        traitDecl !== undefined &&
        traitDecl.name === "Index" &&
        (method.name === "get" || method.name === "set") &&
        this.functions.get(primaryMangled)?.traitName === "Index";
      if (
        (existed && !adoptOverInherent && !indexOverloadJoin) ||
        this.concreteGenericMethods.get(tName)?.has(method.name) === true ||
        this.traitGenericMethods.get(tName)?.has(method.name) === true
      ) {
        this.error(
          `method '${method.name}' is already defined on '${tName}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
          method.nameSpan,
          "E0231",
        );
        continue;
      }
      if (indexOverloadJoin && method.params.some((p) => p.defaultValue !== undefined)) {
        this.error(
          `cannot overload '${tName}.${method.name}' while default parameters are in play: resolution reads only the written arguments, so a default inside a set would never fill — write one method whose trailing parameters carry '= expr' and every call omits them there`,
          method.nameSpan,
          "E0225",
        );
        continue;
      }

      const paramNames = new Set<string>();
      // The async form is a top-level function's: an impl or trait method
      // carries no async state machine (the frame's parent cell would have
      // no owner to deliver to through the method dispatch).
      if (method.async === true) {
        this.error(
          `'${method.name}' cannot be 'async' — an async fn is a top-level state machine; impl and trait methods have no async form`,
          method.nameSpan,
          "E0214",
        );
      }
      const params: FnSignature["params"] = [];
      // A method dispatches on its receiver's type through one fixed
      // signature; the variadic parameter is the free function's trailing
      // shape only.
      this.refuseVariadicCarrier(method.params, "an impl method", method.nameSpan, "E0231");
      for (const param of method.params) {
        if (paramNames.has(param.name)) {
          this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
          continue;
        }
        paramNames.add(param.name);
        params.push({
          name: param.name,
          type: param.isSelf ? targetType : this.resolveTypeExpr(param.type),
          nameSpan: param.nameSpan,
        });
      }

      const returnType = method.returnType
        ? this.resolveTypeExpr(method.returnType)
        : this.ctx.unit;
      // The one refusal that holds for every index form: no overload of an
      // index form answers `Result` or `Option` — `t[i]` is the trapping read
      // (the trait's required `get` answers the trait's `Item` and traps out
      // of range), and a read that may fail is an ordinary method the type's
      // author writes under its own name (`tryGet(i) -> Option[Item]`,
      // `getOr(i, fallback)`). The refused member never registers, so no
      // bracket and no written call can reach it.
      if (
        traitDecl !== undefined &&
        traitDecl.name === "Index" &&
        (method.name === "get" || method.name === "set")
      ) {
        const trapAnswer = indexNoTrapAnswer(returnType);
        if (trapAnswer !== undefined) {
          this.error(
            `an Index impl's '${method.name}' cannot answer '${typeName(returnType)}': no overload of an index form answers ${trapAnswer} — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')`,
            method.returnType?.span ?? method.nameSpan,
            "E0238",
          );
          continue;
        }
      }
      // A slice return is legal on an INHERENT method under the slice-return law
      // (the body enforces the parameter rule); a trait impl's method keeps
      // the refusal — a trait requirement never spells one (E0222), because
      // the view would cross the dyn vtable, whose indirect call carries no
      // borrow marks, and an impl cannot return what its requirement forbids.
      if (traitDecl !== undefined) {
        this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan, traitDecl.name);
      }

      const sig: FnSignature = {
        name: indexOverloadJoin
          ? overloadMangledName(primaryMangled, params)
          : mangled,
        nameSpan: method.nameSpan,
        params,
        returnType,
        declSpan: method.span,
        isImplMethod: true,
          implSelfType: targetType,
      };
      if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
      if (traitDecl !== undefined) sig.traitName = traitDecl.name;
      // The handle face: a handle-exported struct's `pub` inherent
      // methods join the boundary as the host class's methods — the wasm
      // export under the dotted name (`Decoder.decode`), the receiver riding
      // the borrowed convention (the module's live-handle side holds the
      // strong reference; the method borrows it for the turn). A trait impl's
      // methods implement their contract and never cross; an imported
      // module's surface is that module's own (a program build never
      // re-exports it). The face's own `dispose` member is reserved — one
      // JavaScript name, one meaning (E0303).
      if (
        traitDecl === undefined &&
        moduleOfName(tName) === "" &&
        method.isPub === true &&
        this.isHandleExportedStruct(tName)
      ) {
        // The class's member namespace: the face's own `dispose` and a field
        // of the same name (the class spells the fields as accessors) each
        // take one JavaScript name — a method spelled the same refuses
        // (E0303's one-name law).
        const fieldCollision =
          targetType.kind === "struct" && targetType.def.fields.some((f) => f.name === method.name);
        if (method.name === "dispose") {
          this.error(
            `method 'dispose' on '${tName}' collides with the handle face's own member — #[export] marks '${tName}' as a handle export, and the host class's dispose() (and [Symbol.dispose]) is the release the face installs; rename the method`,
            method.nameSpan,
            "E0303",
          );
        } else if (fieldCollision) {
          this.error(
            `method '${method.name}' on '${tName}' collides with the struct's own field — the handle face's class spells the fields as accessors and the \`pub\` methods as members, and one JavaScript name carries one member; rename the method or the field`,
            method.nameSpan,
            "E0303",
          );
        } else {
          exportSignatureDiagnostics(this, `${tName}.${method.name}`, method.nameSpan, params, returnType);
          sig.isExport = true;
          sig.exportName = `${tName}.${method.name}`;
          sig.boundarySelf = true;
        }
      }
      this.functions.set(sig.name, sig);
      this.fnDecls.set(sig.name, method);
      methodSigs.set(method.name, sig);
      // The adoption carve: the mangled slot already carried the inherent
      // method's fnOrder entry — the impl's member replaces its body in
      // place, never a second push (one mangled name lowers once). A fresh
      // registration pushes its own entry; the overload join pushes under
      // its overload-mangled name the same way.
      if (!existed || sig.name !== mangled) this.fnOrder.push(sig.name);
      if (indexOverloadJoin) {
        // The overload member joins the impl's set; the required member's
        // methods-table row stays the primary the single-index form reads.
        const byName = this.indexOverloads.get(tName) ?? new Map<string, FnSignature[]>();
        const members = byName.get(method.name) ?? [];
        members.push(sig);
        byName.set(method.name, members);
        this.indexOverloads.set(tName, byName);
      } else if (writesMethodRow) {
        typeMethods.set(method.name, sig);
      }
    }

    // Register the impl so type parameter bounds can be checked against it:
    // `T: Shape` is satisfied at an instantiation by an `impl Shape for T`.
    if (traitDecl !== undefined) {
      const byType = this.traitImpls.get(traitDecl.name) ?? new Map<string, Span>();
      if (!byType.has(tName)) byType.set(tName, decl.span);
      this.traitImpls.set(traitDecl.name, byType);
    }

    if (traitDecl !== undefined) {
      for (const req of traitDecl.methods) {
        if (!implementedNames.has(req.name)) {
          this.error(
            `missing method '${req.name}' in impl '${traitDecl.name}' for '${tName}'`,
            decl.span,
            "E0231",
          );
          continue;
        }
        const implSig = typeMethods.get(req.name) ?? methodSigs.get(req.name);
        if (implSig === undefined && req.params[0]?.isSelf !== true) {
          // A receiverless requirement's member registered in the
          // receiverless table, not the methods table (no receiver to
          // dispatch on): the return agreement runs against the registered
          // signature's answer here, the same law the receiver members'
          // row runs. The mutability row does not apply — a receiverless
          // member spells no receiver to agree on — and the parameter
          // count agrees by the registration's own arity.
          const rl = this.receiverlessMembers.get(tName)?.get(req.name);
          if (rl !== undefined) {
            const rlSig = this.functions.get(rl.mangled)!;
            if (rlSig.params.length !== req.params.length) {
              this.error(
                `method '${req.name}' has ${rlSig.params.length} parameter(s), but trait '${traitDecl.name}' expects ${req.params.length}`,
                rlSig.nameSpan,
                "E0231",
              );
            }
            const reqRet = this.withAssocTraitContext(traitDecl.name, () =>
              req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit,
            );
            this.refuseSliceReturnType(reqRet, req.returnType?.span ?? rlSig.nameSpan, traitDecl.name);
            if (!typesEqual(rlSig.returnType, reqRet)) {
              this.error(
                `method '${req.name}' returns '${typeName(rlSig.returnType)}', but trait '${traitDecl.name}' expects '${typeName(reqRet)}'`,
                rlSig.nameSpan,
                "E0231",
              );
            }
          }
          continue;
        }
        if (implSig !== undefined) {
          if (implSig.params.length !== req.params.length) {
            this.error(
              `method '${req.name}' has ${implSig.params.length} parameter(s), but trait '${traitDecl.name}' expects ${req.params.length}`,
              implSig.nameSpan,
              "E0231",
            );
          }
          // The receiver-mutability agreement: the requirement's spelling is
          // the contract — a `mut self` requirement dispatches through the
          // borrowed receiver (bound or dyn), and a plain-`self` requirement
          // hands every impl an owned copy — so the impl must spell exactly
          // what the trait spells.
          const implMut = implSig.mutSelf === true;
          const reqMut = req.params[0]?.mutSelf === true;
          if (implMut !== reqMut) {
            this.error(
              reqMut
                ? `method '${req.name}' must declare 'mut self': trait '${traitDecl.name}' spells the mutating receiver, and every dispatch through the bound hands the impl the borrowed place — write 'fn ${req.name}(mut self)'`
                : `method '${req.name}' cannot declare 'mut self': trait '${traitDecl.name}' spells the plain by-value 'self', so the dispatcher hands an owned copy whose mutation would be lost — write 'fn ${req.name}(self)'`,
              implSig.nameSpan,
              "E0217",
            );
          }
          // The requirement's signature resolves under the trait's
          // associated-member context: a bare `Item` and `Self.Item` in the
          // trait's own spelling answer through this impl's bindings.
          const reqRet = this.withAssocTraitContext(traitDecl.name, () =>
            req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit,
          );
          this.refuseSliceReturnType(reqRet, req.returnType?.span ?? implSig.nameSpan, traitDecl.name);
          if (!typesEqual(implSig.returnType, reqRet)) {
            this.error(
              `method '${req.name}' returns '${typeName(implSig.returnType)}', but trait '${traitDecl.name}' expects '${typeName(reqRet)}'`,
              implSig.nameSpan,
              "E0231",
            );
          }
        }
      }
      // The binary operator traits' conformance: the impl's method takes its
      // right operand by the binding the header makes — the written type
      // argument (`impl Mul[f64]`'s method takes `f64`), or the implementing
      // type for the un-named spelling (the `Self` binding every existing
      // operator impl spells). A mismatching parameter is the misbinding the
      // header's own spelling refuses, with the two cures named.
      if (isBinaryOperatorTrait(traitDecl.name)) {
        const binding = rhsExplicit ? rhsBinding! : targetType;
        for (const req of traitDecl.methods) {
          const implSig = methodSigs.get(req.name);
          const rhsParamType = implSig?.params[1]?.type;
          if (rhsParamType === undefined || typesEqual(rhsParamType, binding)) continue;
          this.error(
            rhsExplicit
              ? `method '${req.name}' takes its right operand by '${typeName(rhsParamType)}', but this impl's header binds 'Rhs' to '${typeName(binding)}' — the impl of a binary operator trait takes the right operand by the binding its header spells: take the parameter by '${typeName(binding)}', or change the header to 'impl ${decl.traitName}[${typeName(rhsParamType)}] for ${tName}'`
              : `method '${req.name}' takes its right operand by '${typeName(rhsParamType)}', but this impl binds 'Rhs' to 'Self' — an impl that names no right-hand type in its header takes the right operand by the implementing type ('${typeName(binding)}'): take the parameter by '${typeName(binding)}', or spell the binding ('impl ${decl.traitName}[${typeName(rhsParamType)}] for ${tName}')`,
            implSig!.nameSpan,
            "E0231",
          );
        }
        // The operator resolution's registry entry: one row per impl, keyed
        // by trait and type, carrying the binding and the registered method
        // key. `a op b` reads the rows to answer the operand pair — an
        // exact `Rhs` match beats the un-named `Self` binding.
        const reqSig = methodSigs.get(traitDecl.methods[0]!.name);
        const byTrait = this.operatorRhsEntries.get(traitDecl.name) ?? new Map<string, OperatorRhsEntry[]>();
        const list = byTrait.get(tName) ?? [];
        list.push({
          decl,
          rhs: binding,
          explicit: rhsExplicit,
          ...(reqSig !== undefined ? { mangled: reqSig.name, returnType: reqSig.returnType } : {}),
          span: decl.span,
          header: implBlockHeaderSpelling(decl, tName),
        });
        byTrait.set(tName, list);
        this.operatorRhsEntries.set(traitDecl.name, byTrait);
      }
    }

    this.currentSelfType = prevSelf;
  }

  /**
   * The ext blocks: `ext[T] List[T] { pub fn sum() -> T { ... } }` — methods
   * added to a type from a module that does not own it. The header law: the
   * target names a user struct or enum, or one of the builtin containers
   * (`ext[T] Array[T]`, `ext[K, V] Map[K, V]`, `ext[T] Set[T]`, `ext Bytes`) —
   * the extension-method idiom the collections' helper libraries spell. The
   * target's argument list is exactly the block's own parameters in order
   * (`ext[T] List[T]`, `ext[K, V] Map2[K, V]`) — a parameterized instance
   * (`ext List[i32]`) refuses, because a fixed-argument ext is a
   * specialization and specialization belongs to the inherent impls, which
   * only the type's own module writes. A non-generic target takes no block
   * parameters (`ext Circle { ... }`). The methods dispatch statically
   * through the ordinary method lookup (found after the type's own surface
   * misses — the builtin vocabulary included), carry exactly the impl
   * methods' laws (`self` first, no variadic rest, the mut spellings, no
   * `#[export]`), and a method name is unique per type across the inherent
   * impls, the builtin surface, and every ext block: an ext that names a
   * method the type already declares — a builtin method of the family
   * included (BUILTIN_EXT_SURFACE_NAMES) — refuses (E0236), and two ext
   * blocks adding the same name refuse as the equally-specific ambiguity
   * they are (E0208, naming both).
   */
  collectExtDecls(module: Module): void {
    for (const item of module.items) {
      if (item.kind !== "ExtDecl") continue;
      const decl = item;
      const target = decl.targetType;
      if (target.kind !== "NamedType") {
        this.error(
          `an ext block's target must name a struct or an enum — the block adds methods to one type, spelled like an impl header's target`,
          decl.targetType.span,
          "E0236",
        );
        continue;
      }
      const baseName = target.name;
      // The builtin containers take ext blocks: the extension-method idiom
      // the helper libraries spell (`ext[T] Array[T] { pub fn map... }`).
      // The target names the container whole (`Array`, not `Array[i32]` — a
      // fixed instance is a specialization, refused below like any ext's).
      // Everything else that is not a user type keeps the refusal: the
      // primitives and string keep their operator surfaces (an ext method
      // would promise a shadow the dispatch never honors), Option/Result
      // carry their own method vocabularies and rebuild by variant (no mut
      // receiver exists to serve), and Slice exposes no user-method surface
      // at all (the view's spellings are the compiler's own).
      const builtinExtArity = BUILTIN_EXT_TARGETS.get(baseName);
      if (builtinExtArity === undefined && !this.typeDecls.has(baseName)) {
        this.error(
          `an ext block extends a user struct or enum, or a builtin container ('Array', 'Map', 'Set', 'Bytes') — '${baseName}' names neither: the primitives and string keep their operator surfaces, Option/Result and Slice carry the compiler's own method vocabularies, and a user type must be declared before a block extends it`,
          decl.targetType.span,
          "E0236",
        );
        continue;
      }
      const isGenericTarget =
        builtinExtArity !== undefined
          ? builtinExtArity > 0
          : this.genericStructs.has(baseName) || this.genericEnums.has(baseName);
      const targetParamCount =
        builtinExtArity !== undefined
          ? builtinExtArity
          : (this.genericStructs.get(baseName) ?? this.genericEnums.get(baseName))?.typeParams?.length;
      const blockParams = decl.typeParams ?? [];
      if (this.validateTypeParamList(decl, blockParams, baseName)) continue;
      // The header law: the target's arguments are the block's parameters,
      // positionally. `ext List[i32]` fixes a parameter — a specialization
      // — and refuses by name with the two legal carriers spelled.
      const args = target.typeArgs;
      if (!isGenericTarget) {
        if (blockParams.length > 0 || args.length > 0) {
          this.error(
            `'${baseName}' takes no type parameters, so the ext block spells none: write 'ext ${baseName} { ... }' — a bracketed list here would name type arguments, and an ext never specializes`,
            decl.targetType.span,
            "E0236",
          );
          continue;
        }
      } else {
        const paramsCount = targetParamCount!;
        const syntheticParams =
          builtinExtArity !== undefined
            ? Array.from({ length: paramsCount }, (_, i) => `P${i + 1}`)
            : (this.genericStructs.get(baseName) ?? this.genericEnums.get(baseName)!).typeParams!;
        const headerOk =
          blockParams.length === paramsCount &&
          args.length === paramsCount &&
          args.every((arg, i) => arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === blockParams[i]);
        if (!headerOk) {
          const fixesItems = args.some((arg) => !(arg.kind === "NamedType" && arg.typeArgs.length === 0 && paramsHere(blockParams, arg)));
          const fixedNote = fixesItems
            ? `this header fixes a parameter with a concrete type — a specialization, and specialization belongs to the inherent impls only the type's own module writes`
            : `the block's parameters must bind the target's positionally, one per parameter ('ext[${syntheticParams.map((_, i) => `P${i + 1}`).join(", ")}] ${baseName}[...]')`;
          this.error(
            `an ext block over '${baseName}' takes the type's parameter form whole: ${fixedNote}; to add a method for every instantiation, write 'ext[${syntheticParams.join(", ")}] ${baseName}[${syntheticParams.join(", ")}]'`,
            decl.targetType.span,
            "E0236",
          );
          continue;
        }
      }

      // The block's parameters are the owner scope its methods resolve
      // against; duplicates and type-name shadows refuse like a generic fn's.
      const paramSpans = args.map((a) => a.span);
      void paramSpans;
      const seenParams = new Set<string>();
      for (const tp of blockParams) {
        if (seenParams.has(tp)) {
          this.error(`duplicate type parameter '${tp}' on the ext block of '${baseName}'`, decl.targetType.span, "E0228");
        }
        seenParams.add(tp);
      }
      this.validateTypeParamBounds(decl.typeParamBounds, `ext block of '${baseName}'`);
      // The block's own const parameters carry the scalar law like a
      // generic fn's: one of the const-scalar families.
      for (const c of decl.constParams ?? []) {
        this.constParamScalarType(c.type, c.type.span, `the ext block of '${baseName}'`);
      }

      const methodNames = new Map<string, FnDecl>();
      for (const method of decl.methods) {
        this.lintName(method.name, method.nameSpan, "function");
        if (method.params[0]?.isSelf !== true) {
          this.error(
            `method '${method.name}' must take 'self' as its first parameter`,
            method.nameSpan,
            "E0231",
          );
          continue;
        }
        this.refuseVariadicCarrier(method.params, "an ext method", method.nameSpan, "E0231");
        if (methodAttributesIncludeExport(method)) {
          this.error(
            `'${method.name}' carries #[export] — ext methods are call targets dispatched through the ordinary method lookup, never host exports; the attribute belongs on a top-level pub fn — drop it here`,
            method.nameSpan,
            "E0302",
          );
        }
        if (methodNames.has(method.name)) {
          this.error(
            `duplicate method '${method.name}' in the ext block of '${baseName}'`,
            method.nameSpan,
            "E0231",
          );
          continue;
        }
        methodNames.set(method.name, method);
      }

      // The uniqueness law across the type's whole surface: an inherent
      // method (eager or template, concrete or generic) of the same name
      // refuses the ext method outright (E0236), and a name another ext
      // block already added refuses as the equally-specific ambiguity it is
      // (E0208, naming both blocks). On a builtin container the builtin
      // method vocabulary counts as the type's own: those names dispatch
      // before the ext surface ever reads, so an ext method of one refuses
      // by name instead of registering a method that can never answer.
      const builtinExtSurface = builtinExtArity !== undefined ? BUILTIN_EXT_SURFACE_NAMES.get(baseName) : undefined;
      for (const [methodName, method] of methodNames) {
        if (builtinExtSurface !== undefined && builtinExtSurface.has(methodName)) {
          this.error(
            `method '${methodName}' of this ext block is already defined on '${baseName}' by the builtin surface — the container's own method vocabulary wins the lookup, so an ext method of the name would sit behind it and never dispatch; rename the ext method`,
            method.nameSpan,
            "E0236",
          );
          methodNames.delete(methodName); // refused: never registers, never dispatches
          continue;
        }
        const inherentSpan =
          this.methods.get(baseName)?.get(methodName)?.declSpan ??
          this.concreteGenericMethods.get(baseName)?.get(methodName)?.nameSpan ??
          this.traitGenericMethods.get(baseName)?.get(methodName)?.decl.nameSpan ??
          this.inherentGenericMethodSpan(baseName, methodName);
        const extOwner = this.extMethodOwners.get(baseName)?.get(methodName);
        if (inherentSpan !== undefined) {
          const diag = this.error(
            `method '${methodName}' of this ext block is already defined on '${baseName}' by the type's own impl — a method name is unique per type across its impls and exts, and the inherent method wins the lookup; rename the ext method`,
            method.nameSpan,
            "E0236",
          );
          this.noteOn(diag, inherentSpan, "the type's own method sits here");
          methodNames.delete(methodName); // refused: never registers, never dispatches
          continue;
        }
        if (extOwner !== undefined) {
          const diag = this.error(
            `two ext blocks add '${methodName}' to '${baseName}' — the call would not resolve (both sit equally close), so the second never dispatches; merge the blocks or rename one method`,
            method.nameSpan,
            "E0208",
            { data: { fix: "remove-impl" } },
          );
          this.noteOn(diag, extOwner.declSpan, "the other ext method sits here");
          methodNames.delete(methodName);
          continue;
        }
        const owners = this.extMethodOwners.get(baseName) ?? new Map<string, { declSpan: Span; module: string }>();
        owners.set(methodName, { declSpan: method.nameSpan, module: decl.originModule ?? "" });
        this.extMethodOwners.set(baseName, owners);
      }
      if (methodNames.size === 0) continue;

      if (isGenericTarget) {
        const list = this.extImpls.get(baseName) ?? [];
        list.push(decl);
        this.extImpls.set(baseName, list);
      } else {
        // A concrete target's ext methods register eagerly, exactly like an
        // inherent concrete impl's: the mangled surface, the methods table,
        // the eager body pass. A method with type parameters of its own
        // joins the per-call-site template table instead.
        for (const [methodName, method] of methodNames) {
          if (this.isGenericDecl(method.typeParams)) {
            this.validateOwnTypeParams(method, blockParams, "ext block", decl.constParams?.map((c) => c.name));
            const byName = this.concreteGenericMethods.get(baseName) ?? new Map<string, FnDecl>();
            byName.set(methodName, method);
            this.concreteGenericMethods.set(baseName, byName);
            continue;
          }
          this.registerConcreteExtMethod(baseName, method, blockParams);
        }
      }
    }
  }

  /**
   * Whether the ext block's type-parameter list is clean: no name taken by a
   * type of the program (the target's own parameters included — the block's
   * list is the owner scope, and a shadow would make the target's argument
   * positions unreadable). Reports and answers true when a duplicate or
   * shadow refuses.
   */
  validateTypeParamList(decl: ExtDecl, blockParams: string[], baseName: string): boolean {
    let refused = false;
    for (const tp of blockParams) {
      if (this.typeNameTaken(tp)) {
        this.error(
          `type parameter '${tp}' of the ext block shadows the type '${tp}' — rename the block's parameter, or the header's binding ('ext[${tp}] ${baseName}[${tp}]') reads as two types`,
          decl.targetType.span,
          "E0228",
        );
        refused = true;
      }
    }
    return refused;
  }

  /** The name span of an inherent generic impl method of `baseName`, when any registered template declares it. The generic trait impl templates count — a trait impl template covers every instance of the base, so its method names are the type's own. */
  inherentGenericMethodSpan(baseName: string, methodName: string): Span | undefined {
    for (const entry of this.genericImpls.get(baseName) ?? []) {
      const found: FnDecl | undefined = entry.decl.methods.find((m: FnDecl) => m.name === methodName);
      if (found !== undefined) return found.nameSpan;
    }
    for (const template of this.genericTraitImpls.get(baseName)?.values() ?? []) {
      for (const entry of template) {
        const found: FnDecl | undefined = entry.methods.find((m: FnDecl) => m.name === methodName);
        if (found !== undefined) return found.nameSpan;
      }
    }
    return undefined;
  }

  /**
   * Eager registration of one non-generic ext method on a concrete target:
   * the same surface an inherent concrete impl method takes (the mangled
   * function, the methods table, the declaration maps), with the ext's own
   * uniqueness voice on a collision. The block's parameters are already
   * bound 1:1 to a non-generic target's — there are none — so the
   * signature resolves like an inherent method's.
   */
  registerConcreteExtMethod(baseName: string, method: FnDecl, blockParams: string[]): void {
    void blockParams;
    // A builtin container target resolves its receiver type directly (`ext
    // Bytes` carries the bytes receiver the builtin surface serves); a user
    // target resolves through the type environment. The gate below only
    // judges the user path — the builtin self type needs no declaration to
    // stand on.
    const builtinSelf = baseName === "Bytes" ? { kind: "bytes" as const } : undefined;
    const resolved = builtinSelf !== undefined ? builtinSelf : this.ctx.lookup(baseName);
    if (resolved === undefined) return;
    if (builtinSelf === undefined && resolved.kind !== "struct" && resolved.kind !== "enum") return;
    const targetType: RhoType = resolved;
    const tName = typeName(targetType);
    const mangled = `${tName}__${method.name}`;
    if (this.functions.has(mangled)) {
      this.error(
        `method '${method.name}' is already defined on '${tName}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
        method.nameSpan,
        "E0231",
      );
      return;
    }
    const paramNames = new Set<string>();
    const params: FnSignature["params"] = [];
    for (const param of method.params) {
      if (paramNames.has(param.name)) {
        this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
        continue;
      }
      paramNames.add(param.name);
      params.push({
        name: param.name,
        type: param.isSelf ? targetType : this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
      });
    }
    const returnType = method.returnType ? this.resolveTypeExpr(method.returnType) : this.ctx.unit;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params,
      returnType,
      declSpan: method.span,
      isImplMethod: true,
          implSelfType: targetType,
    };
    if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set(method.name, sig);
    this.methods.set(tName, typeMethods);
  }

  /**
   * `impl Drop for S { fn drop(mut self) { ... } }`: the destructor hook's
   * header law (E0233). The impl must target a concrete HEAP struct — a
   * value struct has no heap identity, so no release moment exists to hook
   * (E0233), an enum is refused the same way its other `mut self` methods
   * are (variants rebuild, they do not mutate in place), and a primitive or
   * a slice never had a hook surface. The block carries exactly one method
   * spelled `fn drop(mut self)` — the plain-`self` spelling is refused with
   * the fix-it (an owned receiver would release the object the walk still
   * owns), as are extra parameters and a return value. Registration rides
   * the ordinary method machinery (`S__drop`, `mutSelf`, trait `Drop`), so
   * the body checks and lowers like any mut method — the receiver enters as
   * a borrowed view the disposal walk owns — and the struct's def records
   * the mangled hook name for the emit stage's disposal walk and dead-code
   * walk. A second `impl Drop for S` collides with the first at the method
   * registry (E0231, "already defined"), one hook per struct.
   */
  collectDropImpl(decl: ImplDecl): void {
    const traitSpan = decl.traitNameSpan ?? decl.span;
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    // The compiler-provided traits declare no associated members; an impl
    // that carries bindings anyway refuses (nothing for them to answer).
    if ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0) {
      this.refuseAssocOnInherentImpl(decl);
      return;
    }
    if (targetType.kind !== "struct") {
      this.error(
        `cannot impl 'Drop' for '${typeName(targetType)}': the drop hook rides a heap struct's release — a struct's 'fn drop(mut self)' runs when its strong count reaches zero, and '${typeName(targetType)}' has no such death to hook`,
        decl.targetType.span,
        "E0233",
      );
      return;
    }
    const def = targetType.def;
    if (isValueStruct(targetType)) {
      this.error(
        `cannot impl 'Drop' for value struct '${typeName(targetType)}': a value struct is an inline group of scalars — it is never on the heap, so its strong count never reaches zero and no hook can run; make '${typeName(targetType)}' a plain (heap) struct, or move the cleanup into a method the code calls explicitly`,
        decl.targetType.span,
        "E0233",
      );
      return;
    }
    const tName = typeName(targetType);
    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "drop") {
      this.error(
        `an impl 'Drop' for '${tName}' carries exactly one method 'fn drop(mut self)' — the runtime's disposal walk calls it when a '${tName}' value's strong count reaches zero`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0233",
      );
      return;
    }
    const selfParam = method.params[0];
    if (selfParam === undefined || !selfParam.isSelf || method.params.length !== 1) {
      this.error(
        `the drop hook takes exactly the receiver: write 'fn drop(mut self)' — no other parameters, and no return value`,
        method.params.length > 0 ? method.params[0]!.nameSpan : method.nameSpan,
        "E0233",
      );
      return;
    }
    if (selfParam.mutSelf !== true) {
      this.error(
        `the drop hook's receiver must be mutable: write 'fn drop(mut self)' — the plain 'self' spelling would hand the hook an owned reference and release the object the disposal walk still owns`,
        selfParam.nameSpan,
        "E0233",
      );
      return;
    }
    if (method.returnType !== undefined) {
      this.error(
        `the drop hook returns nothing: write 'fn drop(mut self)' without a '-> T' — the walk calls it for its effect, and its value has no reader`,
        method.returnType.span,
        "E0233",
      );
      return;
    }

    const mangled = `${tName}__drop`;
    if (this.functions.has(mangled)) {
      this.error(
        `method 'drop' is already defined on '${tName}'; impl methods are not overloadable — a method name is unique per type, and one struct carries one drop hook`,
        method.nameSpan,
        "E0231",
      );
      return;
    }

    const prevSelf = this.currentSelfType;
    this.currentSelfType = targetType;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params: [{ name: selfParam.name, type: targetType, nameSpan: selfParam.nameSpan }],
      returnType: this.ctx.unit,
      declSpan: method.span,
      mutSelf: true,
      traitName: "Drop",
      isImplMethod: true,
          implSelfType: targetType,
    };
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("drop", sig);
    this.methods.set(tName, typeMethods);
    this.currentSelfType = prevSelf;

    // Register the impl for the bounds law (`T: Drop` is satisfied by an
    // `impl Drop for T`), and record the hook on the struct's def — the emit
    // stage's disposal walk and dead-code walk both read it.
    const byType = this.traitImpls.get("Drop") ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, decl.span);
    this.traitImpls.set("Drop", byType);
    def.dropFunc = mangled;
  }

  /**
   * The conversion impls' target law, shared by `From` and `TryFrom`: the
   * target after `for` is a concrete user struct or enum — the shapes a
   * conversion joins by identity — or a scalar prim, `string` or `Bytes`,
   * whose conversions the project provides (the `string.fromBytes` and
   * parser shapes). The pairs the SCALAR CAST TABLE owns refuse: the
   * built-in law wins where both apply, so `impl From[i64] for i32` cannot
   * exist — `x as i32` already converts. Answers the refusal message, or
   * undefined when the pair is legal.
   */
  conversionImplTargetLaw(traitName: string, targetType: RhoType, srcType: RhoType): string | undefined {
    const tName = typeName(targetType);
    const sName = typeName(srcType);
    const joinable =
      targetType.kind === "struct" ||
      targetType.kind === "enum" ||
      targetType.kind === "bytes" ||
      (targetType.kind === "prim" && !isVecValue(targetType) && targetType.name !== "unit");
    if (!joinable) {
      return `a ${traitName} impl converts into a user struct or enum, or a scalar prim, string or Bytes — '${tName}' has no conversion surface to join`;
    }
    const castable = (t: RhoType): t is PrimType =>
      t.kind === "prim" && CAST_TARGETS[t.name] !== undefined;
    if (castable(srcType) && castable(targetType)) {
      return `the scalar cast table owns '${sName} as ${tName}' — the built-in law wins where both apply, so a ${traitName} impl cannot shadow it; the table answers '${sName} as ${tName}' directly`;
    }
    return undefined;
  }

  /**
   * `impl From[S] for T { fn from(s: S) -> T { ... } }`: the conversion
   * surface. `?` consults the pair to lift one error type into another, and
   * `s as T` converts through the same impl when the scalar cast table does
   * not own the pair. The header law is its own (the source type rides the
   * trait name as `From[S]`; the target type stands after `for`), and the
   * impl carries exactly one `from` method taking `s: S` (no `self`) and
   * returning `T`. The method registers like a plain mangled function, so
   * its body checks and lowers with the ordinary function machinery; the
   * `?` sites look the conversion up per instantiation in `fromImpls`, the
   * `as` sites in the same table through `lookupFromImpl`.
   */
  collectFromImpl(decl: ImplDecl): void {
    const traitSpan = decl.traitNameSpan ?? decl.span;
    // The compiler-provided traits declare no associated members; an impl
    // that carries bindings anyway refuses (nothing for them to answer).
    if ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0) {
      this.refuseAssocOnInherentImpl(decl);
      return;
    }
    if ((decl.traitTypeArgs?.length ?? 0) !== 1) {
      this.error(
        `a From impl names the source type on the trait's header: write 'impl From[S] for T' with one type argument, and one method 'fn from(s: S) -> T'`,
        traitSpan,
        "E0232",
      );
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    const srcType = this.resolveTypeExpr(decl.traitTypeArgs![0]!);
    if (srcType.kind === "error") return;
    const targetLaw = this.conversionImplTargetLaw("From", targetType, srcType);
    if (targetLaw !== undefined) {
      this.error(targetLaw, decl.targetType.span, "E0232");
      return;
    }
    const tName = typeName(targetType);
    const sName = typeName(srcType);

    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "from") {
      this.error(
        `a From impl carries exactly one method 'fn from(e: ${sName}) -> ${tName}'`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0232",
      );
      return;
    }
    if (method.params.length !== 1 || method.params[0]!.isSelf) {
      this.error(
        `the 'from' method takes exactly one non-self parameter: write 'fn from(e: ${sName}) -> ${tName}' — it is a conversion function, not a method call`,
        method.nameSpan,
        "E0232",
      );
      return;
    }
    const paramType = this.resolveTypeExpr(method.params[0]!.type);
    if (paramType.kind === "error") return;
    const returnType = method.returnType
      ? this.resolveTypeExpr(method.returnType)
      : this.ctx.unit;
    if (!typesEqual(paramType, srcType) || !typesEqual(returnType, targetType)) {
      this.error(
        `the 'from' method must convert '${sName}' into '${tName}': write 'fn from(e: ${sName}) -> ${tName}'`,
        method.nameSpan,
        "E0232",
      );
      return;
    }
    this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan);

    // The bridge's key claims through the same ownership law every method
    // key rides: a user method spelled `from__S` and the `From[S]` bridge
    // both naturally spell `T__from__S`, and the naming lints never make
    // either illegal — the second identity mints its own key.
    const mangled = this.claimFnKey(`${tName}\u0000from\u0000${sName}`, `${tName}__from__${sName}`);
    if (this.functions.has(mangled) || this.fromImpls.has(`${tName}\u0000${sName}`)) {
      this.error(
        `duplicate From impl: 'From[${sName}] for ${tName}' is already defined — one conversion per pair`,
        traitSpan,
        "E0232",
      );
      return;
    }

    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params: [{ name: method.params[0]!.name, type: srcType, nameSpan: method.params[0]!.nameSpan }],
      returnType: targetType,
      declSpan: method.span,
      isImplMethod: true,
          implSelfType: targetType,
    };
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    this.fromImpls.set(`${tName}\u0000${sName}`, mangled);
  }

  /**
   * The `?` conversion lookup: the mangled `from` method of the `From` impl
   * lifting `errType` into `fnErrType`, or undefined when no impl in the
   * project provides it.
   */
  lookupFromImpl(errType: RhoType, fnErrType: RhoType): string | undefined {
    return this.fromImpls.get(`${typeName(fnErrType)}\u0000${typeName(errType)}`);
  }

  /**
   * `impl TryFrom[S] for T { fn tryFrom(s: S) -> Result[T, E] { ... } }`:
   * the fallible conversion — `s as? T` answers `Result[T, E]` through the
   * impl's one `tryFrom` method. The header law is `From`'s (the source type
   * rides the trait name; the target stands after `for`; the same target
   * shapes join, and the scalar cast table's pairs refuse — the table is
   * total, so `as?` never borrows it). The method registers like a plain
   * mangled function, so its body checks and lowers with the ordinary
   * function machinery; the `as?` sites look the conversion up per
   * instantiation in `tryFromImpls`.
   */
  collectTryFromImpl(decl: ImplDecl): void {
    const traitSpan = decl.traitNameSpan ?? decl.span;
    // The compiler-provided traits declare no associated members; an impl
    // that carries bindings anyway refuses (nothing for them to answer).
    if ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0) {
      this.refuseAssocOnInherentImpl(decl);
      return;
    }
    if ((decl.traitTypeArgs?.length ?? 0) !== 1) {
      this.error(
        `a TryFrom impl names the source type on the trait's header: write 'impl TryFrom[S] for T' with one type argument, and one method 'fn tryFrom(s: S) -> Result[T, E]'`,
        traitSpan,
        "E0232",
      );
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    const srcType = this.resolveTypeExpr(decl.traitTypeArgs![0]!);
    if (srcType.kind === "error") return;
    const targetLaw = this.conversionImplTargetLaw("TryFrom", targetType, srcType);
    if (targetLaw !== undefined) {
      this.error(targetLaw, decl.targetType.span, "E0232");
      return;
    }
    const tName = typeName(targetType);
    const sName = typeName(srcType);

    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "tryFrom") {
      this.error(
        `a TryFrom impl carries exactly one method 'fn tryFrom(s: ${sName}) -> Result[${tName}, E]'`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0232",
      );
      return;
    }
    if (method.params.length !== 1 || method.params[0]!.isSelf) {
      this.error(
        `the 'tryFrom' method takes exactly one non-self parameter: write 'fn tryFrom(s: ${sName}) -> Result[${tName}, E]' — it is a conversion function, not a method call`,
        method.nameSpan,
        "E0232",
      );
      return;
    }
    const paramType = this.resolveTypeExpr(method.params[0]!.type);
    if (paramType.kind === "error") return;
    const returnType = method.returnType
      ? this.resolveTypeExpr(method.returnType)
      : this.ctx.unit;
    if (
      returnType.kind !== "enum" ||
      returnType.def.genericBase !== "Result" ||
      returnType.def.typeArgs?.length !== 2 ||
      !typesEqual(returnType.def.typeArgs[0]!, targetType)
    ) {
      this.error(
        `the 'tryFrom' method answers 'Result[${tName}, E]' — the fallible conversion's own shape; write 'fn tryFrom(s: ${sName}) -> Result[${tName}, E]' with the error type the conversion fails with`,
        method.returnType?.span ?? method.nameSpan,
        "E0232",
      );
      return;
    }
    this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan);

    const mangled = `${tName}__tryFrom__${sName}`;
    if (this.functions.has(mangled) || this.tryFromImpls.has(`${tName}\u0000${sName}`)) {
      this.error(
        `duplicate TryFrom impl: 'TryFrom[${sName}] for ${tName}' is already defined — one conversion per pair`,
        traitSpan,
        "E0232",
      );
      return;
    }

    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params: [{ name: method.params[0]!.name, type: srcType, nameSpan: method.params[0]!.nameSpan }],
      returnType,
      declSpan: method.span,
      isImplMethod: true,
          implSelfType: targetType,
    };
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    this.tryFromImpls.set(`${tName}\u0000${sName}`, mangled);
  }

  /**
   * The `as?` conversion lookup: the mangled `tryFrom` method of the
   * `TryFrom` impl converting `srcType` into `targetType`, or undefined when
   * no impl in the project provides it.
   */
  lookupTryFromImpl(srcType: RhoType, targetType: RhoType): string | undefined {
    return this.tryFromImpls.get(`${typeName(targetType)}\u0000${typeName(srcType)}`);
  }

  /**
   * Whether this impl header names the FromJson conversion form: the trait
   * exists and declares the one non-self `fromJson` method (the trait
   * declaration law gates the shape; a FromJson-named trait with an
   * ordinary self-taking method is just a trait).
   */
  isFromJsonConversionImpl(decl: ImplDecl): boolean {
    if (decl.traitName === undefined) return false;
    const trait = this.traits.get(decl.traitName);
    if (trait === undefined || !tailNameIs(trait.name, "FromJson")) return false;
    const method = trait.methods.length === 1 ? trait.methods[0]! : undefined;
    return method !== undefined && method.name === "fromJson" && method.params[0]?.isSelf !== true;
  }

  /**
   * `impl json.FromJson for P { fn fromJson(v: Json) -> Result[P, JErr] }`:
   * the tree-decoding twin of the `From` conversion. The header names the
   * target type after `for`, the one method is a conversion function taking
   * `v: Json` (no `self`) and answering `Result[P, JErr]`, and it registers
   * like a plain mangled function — `P__fromJson` — so its body checks and
   * lowers with the ordinary machinery while the `T.fromJson(v)` dispatch
   * and the synthesized parents look it up in `fromJsonImpls`. The impl
   * also registers in the trait-impl registry, so a `T: FromJson` bound is
   * satisfied exactly when a conversion exists. A generic-target header is
   * refused: a generic type's conversion is the compiler-provided form (a
   * per-instantiation synthesis), and a hand-written one would have to
   * spell every instantiation itself.
   */
  collectFromJsonImpl(decl: ImplDecl): void {
    const traitSpan = decl.traitNameSpan ?? decl.span;
    // The compiler-provided traits declare no associated members; an impl
    // that carries bindings anyway refuses (nothing for them to answer).
    if ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0) {
      this.refuseAssocOnInherentImpl(decl);
      return;
    }
    const prop = this.fromJsonTraitInfo();
    if (prop === undefined) {
      this.error(
        `the FromJson trait must declare one method 'fn fromJson(v: JSON) -> Result[_, JERR]' over the module's Json shape enum`,
        traitSpan,
        "E0231",
      );
      return;
    }
    if (this.isGenericImplTarget(decl)) {
      this.error(
        `a FromJson impl cannot target a generic type's parameter form — the compiler provides a generic type's conversions per instantiation; write the impl for a concrete type or take the synthesized one`,
        traitSpan,
        "E0231",
      );
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    if (targetType.kind !== "struct" && targetType.kind !== "enum") {
      this.error(
        `a FromJson impl decodes into a user struct or enum — '${typeName(targetType)}' has no tree decoding to join`,
        decl.targetType.span,
        "E0231",
      );
      return;
    }
    if (isSlice(targetType)) {
      this.error(
        `cannot impl for '${typeName(targetType)}': a slice exposes no user-method surface`,
        decl.targetType.span,
        "E0222",
      );
      return;
    }
    const tName = typeName(targetType);
    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "fromJson") {
      this.error(
        `a FromJson impl carries exactly one method 'fn fromJson(v: JSON) -> Result[${tName}, JERR]'`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0231",
      );
      return;
    }
    if (method.params.length !== 1 || method.params[0]!.isSelf) {
      this.error(
        `the 'fromJson' method takes exactly one non-self parameter: write 'fn fromJson(v: JSON) -> Result[${tName}, JERR]' — it is a conversion function, not a method call`,
        method.nameSpan,
        "E0231",
      );
      return;
    }
    const paramType = this.resolveTypeExpr(method.params[0]!.type);
    if (paramType.kind === "error") return;
    const returnType = method.returnType ? this.resolveTypeExpr(method.returnType) : this.ctx.unit;
    if (!typesEqual(paramType, prop.jsonType) || !typesEqual(returnType, this.ctx.getOrCreateResult(targetType, prop.jerrType))) {
      this.error(
        `the 'fromJson' method must decode the tree into '${tName}': write 'fn fromJson(v: JSON) -> Result[${tName}, JERR]'`,
        method.nameSpan,
        "E0231",
      );
      return;
    }
    this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan);

    const mangled = `${tName}__fromJson`;
    if (this.functions.has(mangled) || this.fromJsonImpls.has(tName)) {
      this.error(
        `duplicate FromJson impl: 'FromJson for ${tName}' is already defined — one conversion per type (the compiler-provided one is a fallback, never a collision)`,
        traitSpan,
        "E0231",
      );
      return;
    }

    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params: [{ name: method.params[0]!.name, type: paramType, nameSpan: method.params[0]!.nameSpan }],
      returnType,
      declSpan: method.span,
      isImplMethod: true,
          implSelfType: targetType,
    };
    sig.traitName = prop.name;
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    this.fromJsonImpls.set(tName, mangled);
    const byType = this.traitImpls.get(prop.name) ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, decl.span);
    this.traitImpls.set(prop.name, byType);
  }


};
}

/**
 * The module name an origin prefix spells: the merge prefixes item names
 * with `module.`, so the origin carries the trailing dot — strip it for the
 * diagnostics' display (the root's empty prefix stays empty).
 */
function moduleTail(prefix: string | undefined): string {
  if (prefix === undefined || prefix === "") return "";
  return prefix.endsWith(".") ? prefix.slice(0, -1) : prefix;
}

/** Whether one of the method's attributes is the `#[export]` mark. */
function methodAttributesIncludeExport(method: FnDecl): boolean {
  return (method.attributes ?? []).some((a) => a.attr === "export");
}

/** Whether `arg` is a bare name equal to one of `names`. */
function paramsHere(names: string[], arg: { kind: string; typeArgs: unknown[]; name?: string }): boolean {
  return arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name !== undefined && names.includes(arg.name);
}

/**
 * The comparability key of an impl block's own bounds: two blocks' bounds
 * coincide exactly when their keys are equal (parameter name and bound
 * traits, in written order). Undefined bounds (an unbounded block) and an
 * empty list read the same — neither constrains anything.
 */
export function implBoundsKey(bounds: TypeParamBound[] | undefined): string {
  if (bounds === undefined || bounds.length === 0) return "";
  return bounds.map((b) => `${b.param}:${b.traits.map((t) => t.name).join("+")}`).join(",");
}

/**
 * The diagnostic spelling of an impl block's header, for the shared-name and
 * coherence refusals: the bounds as written, then the target
 * (`impl[T: Dtype] NdArray[T]`), the trait impl's trait name between
 * (`impl[T: Dtype] Add for NdArray[T]`).
 */
export function implBlockHeaderSpelling(decl: ImplDecl, baseName: string): string {
  const target = decl.targetType.kind === "NamedType" ? decl.targetType.name : baseName;
  const args = decl.targetType.kind === "NamedType" ? decl.targetType.typeArgs.map((a) => (a.kind === "NamedType" ? a.name : "<...>")) : [];
  const list = decl.typeParams !== undefined && decl.typeParams.length > 0 ? `[${implBoundsText(decl.typeParamBounds)}]` : "";
  // The trait's written type arguments ride the header's spelling (`impl
  // Mul[f64] for NdArray[T]` — the Rhs binding is part of the impl's
  // identity); the From/TryFrom pair spell their source type the same way.
  const traitArgs =
    decl.traitTypeArgs !== undefined && decl.traitTypeArgs.length > 0
      ? `[${decl.traitTypeArgs.map(formatTraitArgForNote).join(", ")}]`
      : "";
  const traitPart = decl.traitName !== undefined ? `${decl.traitName}${traitArgs} for ` : "";
  return `impl${list} ${traitPart}${target}[${args.join(", ")}]`;
}

/**
 * The written form of a trait header's type argument, for the diagnostics
 * (the templates' arguments may name the block's parameters).
 */
function formatTraitArgForNote(te: TypeExpr): string {
  if (te.kind === "NamedType") {
    return te.typeArgs.length > 0
      ? `${te.name}[${te.typeArgs.map(formatTraitArgForNote).join(", ")}]`
      : te.name;
  }
  if (te.kind === "ConstArgTypeExpr") return "<const>";
  return "<type>";
}

/**
 * The structural equality of two WRITTEN type expressions, the
 * template-vs-template Rhs overlap test: two templates whose written
 * bindings spell the same type (`Mul[f64]` and `Mul[f64]`) refuse at the
 * second declaration, whatever the spans say. Name-structural only — the
 * written forms the checker already validated in scope.
 */
function writtenTypeExprsEqual(a: TypeExpr, b: TypeExpr): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "NamedType" && b.kind === "NamedType") {
    if (a.name !== b.name || a.typeArgs.length !== b.typeArgs.length) return false;
    return a.typeArgs.every((arg, i) => writtenTypeExprsEqual(arg, b.typeArgs[i]!));
  }
  return false;
}

/** The bounds' diagnostic text (`T: Dtype + Show, U: Clone`); empty when none. */
export function implBoundsText(bounds: TypeParamBound[] | undefined): string {
  if (bounds === undefined || bounds.length === 0) return "";
  return bounds
    .map((b) => {
      const traits = b.traits
        .map((t) => (t.assoc !== undefined && t.assoc.length > 0 ? `${t.name}[${t.assoc.map((c) => `${c.name} = <type>`).join(", ")}]` : t.name))
        .join(" + ");
      return `${b.param}: ${traits}`;
    })
    .join(", ");
}
