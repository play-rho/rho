// The type checker, impl collection: operator/Drop/Show/From/ToJson/FromJson impls and their lookup helpers — Checker members moved verbatim from checker.ts.

import { ImplDecl, TraitDecl } from "../ast.js";
import { Span } from "../span.js";
import {
  FnSignature,
  RhoType,
  isSlice,
  isValueStruct,
  typeName,
  typesEqual,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { tailNameIs } from "./records.js";
import { OPERATOR_TRAIT_NAMES } from "./trait-decls.js";

export function WithImpls<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * Whether an impl block targets a user-generic type in the parameterized
   * form. Inherent impls of a generic type always are (`impl Pair[T]`, and an
   * `impl Pair[i32]` is the mis-parameterized case this reports); a trait impl
   * is the generic case only when its arguments are bare parameter names —
   * concrete arguments (`impl Show for Pair[i32]`) are the supported
   * concrete-instantiation trait impl.
   */
  isGenericImplTarget(item: ImplDecl): boolean {
    const te = item.targetType;
    if (te.kind !== "NamedType") return false;
    const genericDecl = this.genericStructs.get(te.name) ?? this.genericEnums.get(te.name);
    if (genericDecl === undefined) return false;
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
   * Inherent impls are parameterized by the type's own parameters
   * (`impl Pair[T] { ... }`). Trait impls over the bare parameters
   * (`impl Shape for Box[T]`) are generic trait impl templates: they make
   * every instantiation of the type satisfy the trait (so `T: Shape` accepts
   * a `Box[...]` argument) and materialize their methods per instantiation
   * like generic inherent methods.
   */
  collectGenericImplDecl(decl: ImplDecl): void {
    const baseName = decl.targetType.kind === "NamedType" ? decl.targetType.name : "<error>";
    // A From impl always names one concrete conversion pair: the source type
    // is spelled on the header (`From[ParseErr]`), so a generic target would
    // have to bind two independent parameter families at one `?` site, which
    // the per-instantiation lookup cannot name. Honest wall, not inference.
    if (decl.traitName === "From") {
      this.error(
        `a From impl cannot target a generic type's parameter form — write 'impl From[E] for ConcreteType' with a concrete error type; a generic body that needs the conversion names its own concrete error types at each instantiation`,
        decl.targetType.span,
        "E0219",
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
        "E0221",
      );
      return;
    }
    // A generic impl over the slice view (`impl[T] Slice[T]`) is refused like
    // the concrete form (E0216): the view's surface is the compiler's own
    // spellings, with no user-method dispatch to extend.
    if (baseName === "Slice") {
      this.error(
        `cannot impl for a slice type: a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own`,
        decl.targetType.span,
        "E0216",
      );
      return;
    }
    const genericDecl = this.genericStructs.get(baseName) ?? this.genericEnums.get(baseName)!;
    const params = genericDecl.typeParams!;

    // Associated bindings live in trait impls: an inherent impl declares no
    // trait, so there is no requirement set for a binding to answer.
    if (decl.traitName === undefined && ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0)) {
      this.refuseAssocOnInherentImpl(decl);
    }

    // Every method must take `self` (same law as concrete impls): the
    // receiver is params[0] at every call path, and a method without it can
    // only produce a signature the call paths cannot honor.
    for (const method of decl.methods) {
      this.lintName(method.name, method.nameSpan, "function");
      if (method.params[0]?.isSelf !== true) {
        this.error(
          `method '${method.name}' must take 'self' as its first parameter`,
          method.nameSpan,
          "E0206",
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
              "E0218",
            );
            continue;
          }
        }
      }
    }

    if (decl.traitName !== undefined) {
      const traitDecl = this.traits.get(decl.traitName);
      if (traitDecl === undefined) {
        this.error(`unknown trait '${decl.traitName}'`, decl.traitNameSpan ?? decl.span, "E0206");
        return;
      }
      // The associated bindings validate symbolically against the template's
      // own parameters (`type Item = U;`): completeness and name laws here,
      // the binding types materialized per instantiation like the method
      // signatures.
      this.collectImplAssocBindings(decl, traitDecl.name, traitDecl, params);
      // Completeness against the trait is checked on the template: method
      // names and parameter counts. Return-type agreement is re-checked with
      // concrete bindings when a method materializes.
      for (const req of traitDecl.methods) {
        const impl = decl.methods.find((m) => m.name === req.name);
        if (impl === undefined) {
          this.error(
            `missing method '${req.name}' in impl '${traitDecl.name}' for '${baseName}[${params.join(", ")}]'`,
            decl.span,
            "E0206",
          );
          continue;
        }
        if (impl.params.length !== req.params.length) {
          this.error(
            `method '${req.name}' has ${impl.params.length} parameter(s), but trait '${traitDecl.name}' expects ${req.params.length}`,
            impl.nameSpan,
            "E0206",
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
            "E0218",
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
            "E0222",
          );
        }
      }
      const byTrait = this.genericTraitImpls.get(baseName) ?? new Map<string, ImplDecl>();
      byTrait.set(traitDecl.name, decl);
      this.genericTraitImpls.set(baseName, byTrait);
      return;
    }

    const targetTe = decl.targetType;
    if (targetTe.kind !== "NamedType") return; // caller guarantees a named target
    let ok = targetTe.typeArgs.length === params.length;
    if (ok) {
      targetTe.typeArgs.forEach((arg, i) => {
        if (!(arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === params[i])) {
          this.error(
            `impl blocks for generic type '${baseName}' must be parameterized by its type parameters; write 'impl ${baseName}[${params.join(", ")}]'`,
            arg.span,
            "E0206",
          );
          ok = false;
        }
      });
    } else {
      this.error(
        `impl blocks for generic type '${baseName}' must be parameterized by its type parameters; write 'impl ${baseName}[${params.join(", ")}]'`,
        targetTe.span,
        "E0206",
      );
    }
    if (!ok) return;

    const seen = new Set<string>();
    for (const method of decl.methods) {
      if (this.isGenericDecl(method.typeParams)) {
        this.error(
          `methods of a generic impl cannot declare their own type parameters`,
          method.nameSpan,
          "E0229",
        );
      }
      if (seen.has(method.name)) {
        this.error(`duplicate method '${method.name}' in impl of '${baseName}'`, method.nameSpan, "E0206");
      }
      seen.add(method.name);
    }

    const list = this.genericImpls.get(baseName) ?? [];
    list.push(decl);
    this.genericImpls.set(baseName, list);
  }

  collectImplDecl(decl: ImplDecl): void {
    // `impl From[E] for F`: the `?` operator's conversion surface. It shares
    // the impl machinery (the `from` method lowers like any impl method) but
    // carries its own header law — the source type rides the trait name — so
    // it collects through its own path below.
    if (decl.traitName === "From") {
      this.collectFromImpl(decl);
      return;
    }
    // Any other trait takes no type arguments on the impl header: a trait has
    // no type parameters of its own, so `impl Wrap[X] for T` spells nothing.
    if (decl.traitName !== undefined && (decl.traitTypeArgs?.length ?? 0) > 0) {
      this.error(
        `trait '${decl.traitName}' takes no type arguments on the impl header; only 'From[E]' names a source type there`,
        decl.traitNameSpan ?? decl.span,
        "E0206",
      );
      return;
    }
    // `impl Drop for S`: the destructor hook's own header law (E0221). The
    // runtime's disposal walk calls the hook — no user call site dispatches
    // it — so the whole impl is one shape: a concrete heap struct carrying
    // exactly one method `fn drop(mut self)` with no return value.
    if (decl.traitName === "Drop") {
      this.collectDropImpl(decl);
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    // An impl on a slice view is refused (E0216): the view's surface is the
    // builtin spellings (len/getUnchecked/setUnchecked, s[i], s[a..b], for)
    // — there is no user-method dispatch to extend, and the receiver's
    // borrowed-by-construction ABI has no user entry point.
    if (isSlice(targetType)) {
      this.error(
        `cannot impl for '${typeName(targetType)}': a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own`,
        decl.targetType.span,
        "E0216",
      );
      return;
    }
    const tName = typeName(targetType);

    let traitDecl: TraitDecl | undefined;
    if (decl.traitName !== undefined) {
      traitDecl = this.traits.get(decl.traitName);
      if (traitDecl === undefined) {
        this.error(`unknown trait '${decl.traitName}'`, decl.traitNameSpan ?? decl.span, "E0206");
      }
    } else if ((decl.assocTypes?.length ?? 0) > 0 || (decl.assocConsts?.length ?? 0) > 0) {
      // Associated bindings live in trait impls: an inherent impl declares
      // no trait, so there is no requirement set for a binding to answer.
      this.refuseAssocOnInherentImpl(decl);
    }

    // Operator traits cannot be implemented for primitives: they keep their
    // built-in operators, and registering an `add` method on `i32` would
    // promise a shadowing the operator dispatcher never honors. Non-operator
    // trait impls on primitives keep their existing behavior. (Tuples are out
    // of reach here by construction: a tuple type has no writable name.)
    if (
      traitDecl !== undefined &&
      OPERATOR_TRAIT_NAMES.has(traitDecl.name) &&
      targetType.kind !== "struct" &&
      targetType.kind !== "enum"
    ) {
      this.error(
        `cannot impl '${traitDecl.name}' for '${tName}': primitives keep their built-in operators`,
        decl.traitNameSpan ?? decl.span,
        "E0206",
      );
      return;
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
    }

    const implementedNames = new Set<string>();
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
          "E0222",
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
          "E0206",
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
            "E0218",
          );
          continue;
        }
        // A trait impl's `mut self` is legal when the requirement spells it
        // (the agreement law just below); an inherent impl's is legal on
        // every carrier: an enum's receiver is the borrowed pointer with the
        // whole-variant replace, a value struct's rides the group ABI
        // field-wise in and out.
      }
      const mangled = `${tName}__${method.name}`;
      if (this.functions.has(mangled)) {
        this.error(
          `method '${method.name}' is already defined on '${tName}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
          method.nameSpan,
          "E0206",
        );
        continue;
      }

      const paramNames = new Set<string>();
      const params: FnSignature["params"] = [];
      // A method dispatches on its receiver's type through one fixed
      // signature; the variadic parameter is the free function's trailing
      // shape only.
      this.refuseVariadicCarrier(method.params, "an impl method", method.nameSpan, "E0206");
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
      // A slice return is legal on an INHERENT method since the phase-2 law
      // (the body enforces the parameter rule); a trait impl's method keeps
      // the refusal — a trait requirement never spells one (E0216), because
      // the view would cross the dyn vtable, whose indirect call carries no
      // borrow marks, and an impl cannot return what its requirement forbids.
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
      };
      if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
      if (traitDecl !== undefined) sig.traitName = traitDecl.name;
      this.functions.set(mangled, sig);
      this.fnDecls.set(mangled, method);
      this.fnOrder.push(mangled);
      typeMethods.set(method.name, sig);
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
            "E0206",
          );
          continue;
        }
        const implSig = typeMethods.get(req.name);
        if (implSig !== undefined) {
          if (implSig.params.length !== req.params.length) {
            this.error(
              `method '${req.name}' has ${implSig.params.length} parameter(s), but trait '${traitDecl.name}' expects ${req.params.length}`,
              implSig.nameSpan,
              "E0206",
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
              "E0218",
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
              "E0206",
            );
          }
        }
      }
    }

    this.currentSelfType = prevSelf;
  }

  /**
   * `impl Drop for S { fn drop(mut self) { ... } }`: the destructor hook's
   * header law (E0221). The impl must target a concrete HEAP struct — a
   * value struct has no heap identity, so no release moment exists to hook
   * (E0221), an enum is refused the same way its other `mut self` methods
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
   * registry (E0206, "already defined"), one hook per struct.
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
        "E0221",
      );
      return;
    }
    const def = targetType.def;
    if (isValueStruct(targetType)) {
      this.error(
        `cannot impl 'Drop' for value struct '${typeName(targetType)}': a value struct is an inline group of scalars — it is never on the heap, so its strong count never reaches zero and no hook can run; make '${typeName(targetType)}' a plain (heap) struct, or move the cleanup into a method the code calls explicitly`,
        decl.targetType.span,
        "E0221",
      );
      return;
    }
    const tName = typeName(targetType);
    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "drop") {
      this.error(
        `an impl 'Drop' for '${tName}' carries exactly one method 'fn drop(mut self)' — the runtime's disposal walk calls it when a '${tName}' value's strong count reaches zero`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0221",
      );
      return;
    }
    const selfParam = method.params[0];
    if (selfParam === undefined || !selfParam.isSelf || method.params.length !== 1) {
      this.error(
        `the drop hook takes exactly the receiver: write 'fn drop(mut self)' — no other parameters, and no return value`,
        method.params.length > 0 ? method.params[0]!.nameSpan : method.nameSpan,
        "E0221",
      );
      return;
    }
    if (selfParam.mutSelf !== true) {
      this.error(
        `the drop hook's receiver must be mutable: write 'fn drop(mut self)' — the plain 'self' spelling would hand the hook an owned reference and release the object the disposal walk still owns`,
        selfParam.nameSpan,
        "E0221",
      );
      return;
    }
    if (method.returnType !== undefined) {
      this.error(
        `the drop hook returns nothing: write 'fn drop(mut self)' without a '-> T' — the walk calls it for its effect, and its value has no reader`,
        method.returnType.span,
        "E0221",
      );
      return;
    }

    const mangled = `${tName}__drop`;
    if (this.functions.has(mangled)) {
      this.error(
        `method 'drop' is already defined on '${tName}'; impl methods are not overloadable — a method name is unique per type, and one struct carries one drop hook`,
        method.nameSpan,
        "E0206",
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
   * `impl From[E] for F { fn from(e: E) -> F { ... } }`: the `?` operator's
   * conversion surface. The header law is its own (the source type rides the
   * trait name as `From[E]`; the target type stands after `for`), and the
   * impl carries exactly one `from` method taking `e: E` (no `self`) and
   * returning `F`. The method registers like a plain mangled function, so its
   * body checks and lowers with the ordinary function machinery; the `?`
   * sites look the conversion up per instantiation in `fromImpls`.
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
        `a From impl names the source error type on the trait's header: write 'impl From[E] for F' with one type argument, and one method 'fn from(e: E) -> F'`,
        traitSpan,
        "E0219",
      );
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    if (targetType.kind !== "struct" && targetType.kind !== "enum") {
      this.error(
        `a From impl converts into a user struct or enum — '${typeName(targetType)}' has no user conversions to join`,
        decl.targetType.span,
        "E0219",
      );
      return;
    }
    const srcType = this.resolveTypeExpr(decl.traitTypeArgs![0]!);
    if (srcType.kind === "error") return;
    const tName = typeName(targetType);
    const sName = typeName(srcType);

    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "from") {
      this.error(
        `a From impl carries exactly one method 'fn from(e: ${sName}) -> ${tName}'`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0219",
      );
      return;
    }
    if (method.params.length !== 1 || method.params[0]!.isSelf) {
      this.error(
        `the 'from' method takes exactly one non-self parameter: write 'fn from(e: ${sName}) -> ${tName}' — it is a conversion function, not a method call`,
        method.nameSpan,
        "E0219",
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
        "E0219",
      );
      return;
    }
    this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan);

    const mangled = `${tName}__from__${sName}`;
    if (this.functions.has(mangled) || this.fromImpls.has(`${tName}\u0000${sName}`)) {
      this.error(
        `duplicate From impl: 'From[${sName}] for ${tName}' is already defined — one conversion per pair`,
        traitSpan,
        "E0219",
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
        "E0206",
      );
      return;
    }
    if (this.isGenericImplTarget(decl)) {
      this.error(
        `a FromJson impl cannot target a generic type's parameter form — the compiler provides a generic type's conversions per instantiation; write the impl for a concrete type or take the synthesized one`,
        traitSpan,
        "E0206",
      );
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    if (targetType.kind !== "struct" && targetType.kind !== "enum") {
      this.error(
        `a FromJson impl decodes into a user struct or enum — '${typeName(targetType)}' has no tree decoding to join`,
        decl.targetType.span,
        "E0206",
      );
      return;
    }
    if (isSlice(targetType)) {
      this.error(
        `cannot impl for '${typeName(targetType)}': a slice exposes no user-method surface`,
        decl.targetType.span,
        "E0216",
      );
      return;
    }
    const tName = typeName(targetType);
    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "fromJson") {
      this.error(
        `a FromJson impl carries exactly one method 'fn fromJson(v: JSON) -> Result[${tName}, JERR]'`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0206",
      );
      return;
    }
    if (method.params.length !== 1 || method.params[0]!.isSelf) {
      this.error(
        `the 'fromJson' method takes exactly one non-self parameter: write 'fn fromJson(v: JSON) -> Result[${tName}, JERR]' — it is a conversion function, not a method call`,
        method.nameSpan,
        "E0206",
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
        "E0206",
      );
      return;
    }
    this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan);

    const mangled = `${tName}__fromJson`;
    if (this.functions.has(mangled) || this.fromJsonImpls.has(tName)) {
      this.error(
        `duplicate FromJson impl: 'FromJson for ${tName}' is already defined — one conversion per type (the compiler-provided one is a fallback, never a collision)`,
        traitSpan,
        "E0206",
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
