// The type checker, the expression dispatcher: identifiers, paths, try, casts, interpolated strings and enum ctors.

import {
  ArrayLitExpr,
  BinaryExpr,
  BlockExpr,
  BoolLitExpr,
  CallExpr,
  CastExpr,
  CharLitExpr,
  ClosureExpr,
  Expr,
  FieldExpr,
  FloatLitExpr,
  IdentExpr,
  IfExpr,
  IndexExpr,
  IntLitExpr,
  InterpFormatSpec,
  InterpStringExpr,
  LoopExpr,
  MapLitExpr,
  MatchExpr,
  PathExpr,
  SetLitExpr,
  SliceExpr,
  StringLitExpr,
  StructLitExpr,
  TraitMethodSig,
  TryExpr,
  TupleExpr,
  UnaryExpr,
} from "../ast.js";
import { Span } from "../span.js";
import {
  DynType,
  EnumType,
  FnSignature,
  PrimType,
  RhoType,
  enumVariantIndex,
  isFormattable,
  isHeap,
  isInlineEnum,
  isVecValue,
  isValueStruct,
  typeName,
  typesEqual,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { headSegmentSpan } from "./names.js";
import { twoSegmentPathSpan } from "./naming-lints.js";
import { overloadSigSpelling } from "./overload-types.js";
import { CAST_TARGETS, DynReboxTarget, DynVtableEntry, EnumCtorInfo } from "./records.js";
import { isSimdFamilyHead } from "./surfaces.js";

export function WithExpressions<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  checkExpr(expr: Expr, expected: RhoType | undefined): RhoType {
    const type = this.checkExprInner(expr, expected);
    const result = this.maybeRecordDynUpcast(expr, type, expected);
    this.typeOf.set(expr, result);
    return result;
  }

  /**
   * Implicit upcast into a `dyn Trait` position. Every place a value flows
   * into a context of type `dyn Trait` passes that expectation into
   * `checkExpr` (let annotations, assignments, call arguments, returns,
   * struct fields, enum payloads, branch tails), so this single hook covers
   * them all: a heap-typed value whose type implements the trait is accepted
   * and the site is recorded for the lowerer to box. A value that does not
   * implement the trait is reported here and poisons the expression so the
   * caller's unify does not add a second diagnostic.
   */
  maybeRecordDynUpcast(expr: Expr, type: RhoType, expected: RhoType | undefined): RhoType {
    if (expected === undefined || expected.kind !== "dyn") return type;
    if (type.kind === "error") return type;
    // Identity only: a dyn value flows into the same trait's positions as
    // itself. A DIFFERENT trait's object needs the explicit form (`d as dyn
    // Super`) — the implicit widening would hide a re-box (an allocation)
    // behind an annotation.
    if (type.kind === "dyn") return type;
    if (typesEqual(type, expected)) return type;
    // A value struct never boxes (E0220): the dyn box stores one reference,
    // and an inline group of locals has no reference to store.
    if (isValueStruct(type)) {
      this.refuseValueStructPlacement(type, expr.span, "dyn box");
      return { kind: "error" };
    }
    if (!this.dynUpcastable(type)) {
      // Leave non-heap sources (and fn/weak) to the caller's unify, whose
      // message fits ("expected 'dyn Shape', found 'i32'").
      return type;
    }
    // A Show upcast materializes the compiler-provided printer for a
    // printable source on demand — the cast is a reachability site. The
    // ToJson trait carries the same law for the tree: a `dyn ToJson` cast
    // materializes the compiler-provided impl for the source type.
    if (expected.traitName === "Show") {
      this.ensureShowDefault(type, expr.span);
    } else {
      const toJson = this.toJsonTraitInfo();
      if (toJson !== undefined && expected.traitName === toJson.name) {
        this.ensureToJsonDefault(type, expr.span);
      }
    }
    if (!this.hasTraitImpl(expected.traitName, type)) {
      this.error(
        `cannot use '${typeName(type)}' as '${typeName(expected)}': '${typeName(type)}' does not implement '${expected.traitName}'`,
        expr.span,
        "E0231",
      );
      return { kind: "error" };
    }
    const entries = this.materializeDynVtable(expected.traitName, type, expr.span);
    if (entries === undefined) return { kind: "error" };
    this.dynUpcasts.set(expr, { dynType: expected, srcType: type, entries });
    return expected;
  }

  /**
   * Whether a value of this type can live as a `dyn Trait` payload: any heap
   * type except function values (which have their own object convention) and
   * weak references (not an impl receiver). Primitives qualify only when they
   * are heap-allocated (string); numbers and bool stay out — their impl
   * methods expect a pointer receiver the box does not have. An ENUM
   * qualifies on either layout: the box-at-the-cast lever spells an inline
   * enum's group into the carrier's capture span member-wise (the method
   * value env's own law), so the vtable carrier needs no heap identity from
   * the value itself — the dyn box IS the identity.
   */
  dynUpcastable(type: RhoType): boolean {
    if (type.kind === "enum") return true;
    if (!isHeap(type)) return false;
    return type.kind === "struct" || type.kind === "prim";
  }

  /**
   * Materialize the vtable entries of `traitName` for `concreteType`: one
   * entry per trait method in declaration order, each pointing at the
   * concrete impl method (instantiating generic impl methods on demand).
   * Also verifies the impl's signatures match the trait's requirements —
   * a mismatch is harmless for devirtualized calls (the impl method is
   * called directly) but would corrupt a vtable-thunk forwarding.
   */
  materializeDynVtable(traitName: string, concreteType: RhoType, span: Span): DynVtableEntry[] | undefined {
    const traitDecl = this.traits.get(traitName);
    if (traitDecl === undefined) return undefined;
    const entries: DynVtableEntry[] = [];
    for (const req of traitDecl.methods) {
      const sig = this.materializeDynImplMethod(concreteType, traitName, req, span);
      if (sig === undefined) return undefined;
      const paramTypes: RhoType[] = [];
      let mismatch = false;
      for (let i = 1; i < req.params.length; i++) {
        const reqType = this.resolveTypeExpr(req.params[i]!.type);
        const implType = sig.params[i]?.type;
        if (implType === undefined || !typesEqual(reqType, implType)) mismatch = true;
        paramTypes.push(reqType);
      }
      if (mismatch) {
        this.error(
          `method '${req.name}' of the impl '${traitName} for ${typeName(concreteType)}' does not match the trait's parameter types; the trait object's vtable would forward the wrong types`,
          span,
          "E0231",
        );
        return undefined;
      }
      // A mut requirement's dyn dispatch is the borrowed view: the impl
      // method mutates through the receiver the box hands it, and for a HEAP
      // payload that view is the shared object — the write lands in the box's
      // payload. An INLINE enum's box stores the VALUE member-wise (the
      // capture-span lever), and a group crosses the call ABI by value —
      // there is no place the borrowed dispatch could write the mutation
      // back to, so a requirement spelling 'mut self' would silently lose
      // every write. The same law refuses a mut method value over a group
      // receiver (E0217, no cell to capture). The box refuses; taking the
      // requirement by value or boxing a heap type (a struct wrapping the
      // enum) are the named cures.
      if ((req.params[0]?.mutSelf === true || sig.mutSelf === true) && isInlineEnum(concreteType)) {
        this.error(
          `cannot use '${typeName(concreteType)}' as 'dyn ${traitName}': trait '${traitName}' requires '${req.name}' to take 'mut self', and an inline enum's trait-object box stores the value member-wise — the borrowed dispatch has no place to write the mutation back to, so the requirement's writes would be lost. Take the requirement by 'self', or hold the enum in a heap struct and box that`,
          span,
          "E0231",
        );
        return undefined;
      }
      entries.push({
        methodName: req.name,
        mangled: sig.name,
        paramTypes,
        returnType: sig.returnType,
        ...(req.params[0]?.mutSelf === true || sig.mutSelf === true ? { mutRecv: true } : {}),
        // The boxed-result object form: the requirement answers the plain
        // `Self`, so the vtable entry's thunk boxes the concrete answer into
        // this trait's own object (the dyn call site reads the boxed type).
        ...(req.returnType !== undefined &&
        req.returnType.kind === "NamedType" &&
        req.returnType.name === "Self"
          ? { boxesSelf: true as const }
          : {}),
      });
    }
    return entries;
  }

  /**
   * The concrete impl method behind one vtable entry. Concrete impls have
   * registered their methods up front; generic impls materialize the method
   * for this instance on demand, exactly like a devirtualized call site.
   */
  materializeDynImplMethod(
    concreteType: RhoType,
    traitName: string,
    req: TraitMethodSig,
    span: Span,
  ): FnSignature | undefined {
    if (concreteType.kind === "struct" || concreteType.kind === "enum") {
      const base = concreteType.def.genericBase;
      if (base !== undefined && this.genericTraitImpls.get(base)?.has(traitName)) {
        const sig = this.instantiateGenericTraitMethod(concreteType, req.name, span, traitName);
        return sig ?? undefined;
      }
    }
    const sig = this.methods.get(typeName(concreteType))?.get(req.name);
    if (sig === undefined) {
      this.error(
        `'${typeName(concreteType)}' has no method '${req.name}' for the '${traitName}' vtable`,
        span,
        "E0231",
      );
      return undefined;
    }
    if (sig.traitName !== undefined && sig.traitName !== traitName) {
      this.error(
        `method '${req.name}' on '${typeName(concreteType)}' belongs to trait '${sig.traitName}', not '${traitName}'`,
        span,
        "E0231",
      );
      return undefined;
    }
    return sig;
  }

  checkExprInner(expr: Expr, expected: RhoType | undefined): RhoType {
    switch (expr.kind) {
      case "AwaitExpr":
        return this.checkAwait(expr, expected);

      case "IntLitExpr":
        return this.checkIntLiteral(expr, expected);

      case "FloatLitExpr":
        // The width decision (suffix, expectation, f64 default) and the fit
        // law (E0209) ride the literal-law helper beside checkIntLiteral.
        return this.checkFloatLiteral(expr, expected);

      case "BoolLitExpr":
        return this.ctx.bool;

      case "CharLitExpr":
        return this.ctx.char;

      case "StringLitExpr":
        return this.ctx.string;

      case "BytesLitExpr":
        // A bytes literal IS a Bytes: its content bytes are the object's
        // buffer, and every Bytes surface (len, get, ==, iteration) answers
        // it like any other Bytes value.
        return this.ctx.bytes;

      case "InterpStringExpr":
        return this.checkInterpStringExpr(expr);

      case "UnitLitExpr":
        return this.ctx.unit;

      case "IdentExpr":
        return this.checkIdentExpr(expr, expected);

      case "PathExpr":
        return this.checkPathExpr(expr, expected);

      case "UnaryExpr":
        return this.checkUnaryExpr(expr, expected);

      case "BinaryExpr":
        return this.checkBinaryExpr(expr, expected);

      case "CallExpr":
        return this.checkCallExpr(expr, expected);

      case "FieldExpr":
        return this.checkFieldExpr(expr);

      case "IndexExpr":
        return this.checkIndexExpr(expr);

      case "SliceExpr":
        return this.checkSliceExpr(expr);

      case "RangeExpr":
        return this.checkRangeExpr(expr);

      case "TryExpr":
        return this.checkTryExpr(expr);

      case "CastExpr":
        return this.checkCastExpr(expr);

      case "StructLitExpr":
        return this.checkStructLitExpr(expr, expected);

      case "TupleExpr":
        return this.checkTupleExpr(expr, expected);

      case "ArrayLitExpr":
        return this.checkArrayLitExpr(expr, expected);

      case "MapLitExpr":
        return this.checkMapLitExpr(expr, expected);

      case "SetLitExpr":
        return this.checkSetLitExpr(expr, expected);

      case "BlockExpr":
        // The block's value crossing its braces: a slice-typed value rooted
        // at a block-local binding escapes the block (E0222, the
        // slice-value escape law). The branch blocks inside if/else check
        // through checkBlock directly and are policed at their own join,
        // never here.
        return this.refuseSliceValueEscape(expr, this.checkBlock(expr, expected), expr.span, "block");

      case "IfExpr":
        return this.checkIfExpr(expr, expected);

      case "MatchExpr":
        return this.checkMatchExpr(expr, expected);

      case "LoopExpr":
        return this.checkLoopExpr(expr, expected);

      case "ClosureExpr":
        return this.checkClosureExpr(expr, expected);

      case "SpreadExpr":
        // The spread is a call-argument shape, not a value: the parser only
        // produces it in an argument list, and every call path that accepts
        // it (the variadic callee's) checks the wrapped expression itself.
        // Reaching the general checker means the spread sits where no rest
        // parameter can receive it — the refusal names the shape.
        this.error(
          "a spread 'xs...' is only legal as the last argument of a call to a variadic function — write the elements where the callee's rest parameter receives them",
          expr.span,
          "E0225",
        );
        this.checkExpr(expr.expr, undefined);
        return { kind: "error" };

      case "ComptimeExpr": {
        // The comptime prefix is a constant-initializer form, not a value
        // expression: the const collection decides the shape (mono.ts's
        // queue) before this general check ever sees one. Reaching here
        // means the prefix sits inside a larger initializer or a body — the
        // refusal names the whole-initializer spelling.
        this.error(
          "comptime is a constant-initializer form — write the whole initializer as 'const NAME: T = comptime f(...);' (E0212)",
          expr.span,
          "E0212",
        );
        return { kind: "error" };
      }

      case "ErrorExpr":
        return { kind: "error" };
    }
  }

  checkIdentExpr(expr: IdentExpr, expected: RhoType | undefined): RhoType {
    const local = this.lookupLocal(expr.name);
    if (local !== undefined) {
      this.noteLocalUse(local, expr.name, expr.span);
      // A field-path view's whole-object law: outside navigation (the guard
      // is down), the root binding's VALUE cannot be consumed while any
      // field-path view over it lives — a move into a call, a copy, a
      // capture would hand the object (and with it the viewed field's
      // lifetime) to someone the view's scope does not protect. Navigation
      // (`img.w`, the walk toward `img.data.len()`) runs under the guard and
      // passes; the guards' parents decide read-vs-refusal for their own
      // shapes.
      if (this.frozenNavDepth === 0 && local.sliceFrozenPaths !== undefined && local.sliceFrozenPaths.size > 0) {
        this.error(
          `cannot use '${expr.name}': a field-path slice view is live over its fields — the object cannot move while a view borrows a field; read the fields in place or wait for the view's scope to end`,
          expr.span,
          "E0222",
        );
        return { kind: "error" };
      }
      return local.type;
    }
    // Unqualified built-in Option.None. A struct field or enum payload whose
    // type mentions Option[..]/Result[..] registers the built-in's variants in
    // the unqualified index; that must not hide the built-in fallback, so only
    // a user enum with its own `None` variant does.
    if (expr.name === "None" && !this.functions.has("None") && !this.hasUserVariantNamed("None")) {
      const optType =
        expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Option"
          ? expected
          : this.ctx.getOrCreateOption(this.ctx.i32);
      this.enumCtors.set(expr, { def: optType.def, variantIndex: 1, payloadTypes: [] });
      return optType;
    }
    // A top-level constant: every use site inlines its literal initializer,
    // so the site records the constant and answers the declared type. The
    // lowerer reads `constUses` and lowers the initializer expression at this
    // exact node — the value the literal would have produced.
    const cnst = this.consts.get(expr.name);
    if (cnst !== undefined) {
      // The stated #[requires] contract on a constant: the use inlines the
      // value, and a build whose features lack the capability refuses (E0318).
      if (cnst.requires !== undefined) {
        this.requireStatedTiers(cnst.requires, expr.name, expr.span, "use of constant");
      }
      this.constUses.set(expr, cnst);
      return cnst.type;
    }
    const fnSig = this.functions.get(expr.name);
    if (fnSig !== undefined) {
      // A bare name that names an overload set cannot become a value: there is
      // no single function to wrap, and explicit type arguments cannot pick a
      // member either (E0227). Calling with arguments resolves one.
      if (this.overloadSets.has(expr.name)) {
        const set = this.overloadSets.get(expr.name)!;
        this.error(
          `function '${expr.name}' is overloaded (${set.members
            .map((m) => overloadSigSpelling(set.name, m.sig))
            .join(", ")}); a bare function name cannot pick one — call '${expr.name}' with arguments so a member resolves`,
          expr.span,
          "E0225",
        );
        return { kind: "error" };
      }
      // The stated #[requires] contract rides a first-class use too: taking
      // the function as a value is a use (E0318).
      this.requireCapabilities(fnSig.name, expr.name, expr.span, fnSig, "use of");
      // A variadic function has no first-class type: the fn type is a fixed
      // parameter list, and a rest parameter is the call law's, not the
      // value's. Call it directly — every argument count at or above its
      // required prefix resolves at its own call site.
      if (fnSig.variadic !== undefined) {
        this.error(
          `function '${expr.name}' is variadic and has no first-class type — call '${expr.name}' with arguments (every count at or above its ${fnSig.params.length - 1} fixed parameter(s) resolves at the call site)`,
          expr.span,
          "E0225",
        );
        return { kind: "error" };
      }
      // A trap entry has no first-class value either: a direct call lowers as
      // the record fill itself, the call site the record's site word, while a
      // value could dispatch from anywhere — a record with no site, exactly
      // the wrong-record shape the entry exists to cure. The direct call stays
      // legal (that is the entry's one spelling); only taking the value
      // refuses (E0317).
      if (this.isTrapEntryShape(fnSig)) {
        this.error(
          `'${expr.name}' is a trap entry and has no first-class value — the record's site word is the trap's law, and a call through a fn value carries no call site to name; call it directly ('${expr.name}(kind, a, b, c)') so the record locates at that call`,
          expr.span,
          "E0317",
        );
        return { kind: "error" };
      }
      // An async fn has no first-class value either: its call allocates the
      // state machine's frame and answers the future, and the delivery law
      // is provable only where the call site's own `await` consumes that one
      // future. A fn value would give the machine a copyable face — the
      // value could be called twice, and the checker's call typing would
      // name the delivered answer while the entry returns the frame. The
      // direct call stays legal (the await or the callback face consumes
      // it); only taking the value refuses.
      if (fnSig.async === true) {
        this.error(
          `'${expr.name}' is an async fn and has no first-class value — its call runs the state machine and answers the future the call site's 'await' must consume ('await ${expr.name}(...)' or 'let f = ${expr.name}(...); await f;'); a fn value could be copied and called twice, and a second delivery would silently drop the first awaiter`,
          expr.span,
          "E0316",
        );
        return { kind: "error" };
      }
      // First-class function value: `let f = twice;` produces a zero-capture
      // closure object wrapping the function.
      const fnType = this.ctx.internFn(
        fnSig.params.map((p) => p.type),
        fnSig.returnType,
      );
      this.fnValues.set(expr, { fnName: fnSig.name, fnType });
      return fnType;
    }
    if (this.genericFns.has(expr.name)) {
      const decl = this.genericFns.get(expr.name)!;
      // The expected fn type infers the instantiation where it binds every
      // parameter: `let f: fn(i32) -> i32 = id;` takes the `id[i32]`
      // instance. Structural inference only — nothing binds from an impl's
      // existence; a parameter the expectation leaves open refuses naming
      // the instantiation to write.
      if (expected !== undefined && expected.kind === "fn" && decl.typeParams !== undefined) {
        const bindings = new Map<string, RhoType | undefined>(decl.typeParams.map((p) => [p, undefined]));
        const paramCount = Math.min(decl.params.length, expected.params.length);
        for (let i = 0; i < paramCount; i++) {
          const te = decl.params[i]?.type;
          if (te !== undefined) {
            this.inferFromArg(te, expected.params[i], bindings, expr.span, `the expected fn type of '${expr.name}'`);
          }
        }
        if (decl.returnType !== undefined) {
          this.inferFromArg(decl.returnType, expected.ret, bindings, expr.span, `the expected fn type of '${expr.name}'`);
        }
        const unbound = decl.typeParams.filter((p) => bindings.get(p) === undefined);
        if (unbound.length === 0) {
          const beforeBounds = this.diagnostics.length;
          this.checkBoundsSatisfied(decl.typeParamBounds, bindings as Map<string, RhoType>, expr.span, expr.name);
          if (this.diagnostics.length === beforeBounds) {
            const sig = this.instantiateGenericFn(decl, bindings as Map<string, RhoType>, this.instanceDepth + 1);
            const fnType = this.ctx.internFn(sig.params.map((p) => p.type), sig.returnType);
            this.fnValues.set(expr, { fnName: sig.name, fnType });
            return fnType;
          }
          return { kind: "error" };
        }
        this.error(
          `function '${expr.name}' is generic — the expected fn type leaves ${unbound.map((p) => `'${p}'`).join(" and ")} unbound, so no single instantiation fits; name it explicitly: '${expr.name}[${decl.typeParams.join(", ")}]'`,
          expr.span,
          "E0227",
        );
        return { kind: "error" };
      }
      const paramNames = decl.typeParams ?? [];
      this.error(
        `function '${expr.name}' is generic and has no single type as a bare name — call it (the arguments infer its parameters) or name the instantiation to take the value ('${expr.name}[${paramNames.length > 0 ? paramNames.map(() => "<type>").join(", ") : "T"}]')`,
        expr.span,
        "E0227",
      );
      return { kind: "error" };
    }
    if (expr.name === "self") {
      this.error(
        "undefined variable 'self'; 'self' names the receiver inside an impl method",
        expr.span,
      );
      return { kind: "error" };
    }
    // Attribution: when the enclosing construct's pattern bindings were
    // dropped (a failed match scrutinee, a pattern that resolved to nothing),
    // a name that pattern WOULD have bound is not an independent mistake —
    // the message names the cause and the diagnostic is marked downstream,
    // so one root cause stops reading as a second bug in this file.
    const loose = this.loosePatternBindings;
    if (loose !== undefined && loose.names.has(expr.name)) {
      const diag = this.error(
        `undefined variable '${expr.name}'; ${loose.reason}, so ${loose.binding} did not bind '${expr.name}' — fix that error first`,
        expr.span,
      );
      if (diag !== undefined) {
        diag.downstream = true;
        // The root cause's second place: the pattern whose resolution died,
        // so the report shows both the use and the lost binding in one look.
        if (loose.span !== undefined) {
          this.noteOn(diag, loose.span, `this is where '${expr.name}' should have been bound`);
        }
      }
      return { kind: "error" };
    }
    // A typo one edit from a name this scope holds earns the did-you-mean
    // clause; a name nothing sits close to keeps the plain message. A name
    // the build cfg'd out names its variant instead — the ordinary
    // undefined-variable shape with the selection named. The suggestion and
    // the rename fix travel as fields beside the text, so a quick-fix layer
    // never parses the message.
    const suggestion = this.suggestIdentifiers(expr.name);
    const cfgClause = this.cfgClause(expr.name);
    this.error(
      `undefined variable '${expr.name}'${cfgClause}${suggestion !== undefined ? ` — did you mean '${suggestion}'?` : ""}`,
      expr.span,
      "E0208",
      suggestion !== undefined
        ? { suggestion, data: { fix: "rename", name: expr.name } }
        : { data: { fix: "rename", name: expr.name } },
    );
    return { kind: "error" };
  }

  /**
   * The builtin static-call heads: the constructor sugar's type names
   * (`Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()`, `Weak.new(v)`)
   * and the primitive types that carry static functions (`f64.fromBits(b)`,
   * `f32.fromBits(b)`, the string namespace's conversions). With `.` the
   * one separator these spell like any other dot chain, so the fixed
   * resolution order routes them to the same FieldExpr shape the postfix
   * parser always built for the sugar — after locals, before/after the enum
   * heads as each surface needs. User declarations cannot take these names
   * (typeNameTaken rejects them), so a plain name check is sound.
   */
  isStaticSugarHead(head: string): boolean {
    return (
      head === "Array" || head === "Map" || head === "Set" || head === "Bytes" ||
      head === "Weak" || head === "f64" || head === "f32" || head === "string" ||
      head === "f16" || head === "bf16" || isSimdFamilyHead(head)
    );
  }

  /**
   * Whether `Head.Variant` names a real enum constructor, without emitting
   * anything — the silent probe the greedy dot chains need: `Option.None
   * .unwrap()` parses as ONE three-segment chain, and the resolution has to
   * discover that the first two segments are the constructor while the rest
   * is an ordinary method walk.
   */
  enumCtorProbe(enumName: string, variantName: string): boolean {
    const type = this.ctx.lookup(enumName);
    if (type?.kind === "enum") return type.def.variants.some((v) => v.name === variantName);
    if (enumName === "Option") return variantName === "Some" || variantName === "None";
    if (enumName === "Result") return variantName === "Ok" || variantName === "Err";
    const genericDecl = this.genericEnums.get(enumName);
    return genericDecl !== undefined && genericDecl.variants.some((v) => v.name === variantName);
  }

  /**
   * Split a greedy dot chain at an enum-constructor prefix: the first two
   * segments become the constructor path (the node the enum side tables
   * key on), the remaining segments an ordinary field walk over its value.
   * In place, the way every desugar here works — the node's parents hold it
   * by identity. Only for chains of three or more segments whose head names
   * no local: a local head is always a field walk from the first dot.
   */
  splitCtorHeadChain(expr: PathExpr): boolean {
    // Exactly three: a constructor, then one step over its value. Longer
    // chains keep the too-many-segments voice — the constructor shape is
    // bounded, and a fourth segment is the shape error, not a walk.
    if (expr.segments.length !== 3) return false;
    if (!this.enumCtorProbe(expr.segments[0]!, expr.segments[1]!)) return false;
    const spans = expr.segmentSpans;
    const inner: PathExpr = {
      kind: "PathExpr",
      segments: [expr.segments[0]!, expr.segments[1]!],
      ...(spans !== undefined ? { segmentSpans: [spans[0]!, spans[1]!] } : {}),
      span: spans?.[1] ?? expr.span,
    };
    let object: Expr = inner;
    for (let i = 2; i < expr.segments.length - 1; i++) {
      const field = expr.segments[i]!;
      const fieldSpan = spans?.[i] ?? expr.span;
      object = {
        kind: "FieldExpr",
        object,
        field,
        fieldSpan,
        span: { start: i === 2 ? inner.span.start : object.span.start, end: fieldSpan.end },
      };
    }
    const record = expr as unknown as Record<string, unknown>;
    record.kind = "FieldExpr";
    record.object = object;
    record.field = expr.segments[expr.segments.length - 1]!;
    record.fieldSpan = spans?.[spans.length - 1] ?? expr.span;
    record.span = expr.span;
    delete record.segments;
    delete record.segmentSpans;
    return true;
  }

  /**
   * Rewrite a PathExpr into the FieldExpr chain it means under the fixed
   * resolution order's first answer (a local binding of the head), in place
   * — the node's parents hold it by identity, and the checker's side tables
   * key on that identity. `x.y.z` over a local `x` becomes
   * FieldExpr(FieldExpr(IdentExpr x, y), z); the parsed segment spans ride
   * along as the chain's fieldSpans, so hover, go-to-definition and rename
   * stay pointed at the segment that was written.
   */
  desugarPathToFieldChain(expr: PathExpr): void {
    const segments = expr.segments;
    const spans = expr.segmentSpans;
    const record = expr as unknown as Record<string, unknown>;
    let object: Expr = {
      kind: "IdentExpr",
      name: segments[0]!,
      span: spans?.[0] ?? expr.span,
    };
    for (let i = 1; i < segments.length - 1; i++) {
      const field = segments[i]!;
      const fieldSpan = spans?.[i] ?? expr.span;
      object = {
        kind: "FieldExpr",
        object,
        field,
        fieldSpan,
        span: { start: object.span.start, end: fieldSpan.end },
      };
    }
    const last = segments.length - 1;
    record.kind = "FieldExpr";
    record.object = object;
    record.field = segments[last]!;
    record.fieldSpan = spans?.[last] ?? expr.span;
    record.span = expr.span;
    delete record.segments;
    delete record.segmentSpans;
  }

  /**
   * The too-many-segments voice for a path that survived the driver's
   * rewrite with a module-shaped head (`module.Enum.Variant` with the module
   * forgotten): the forgotten-import hint when the head names a unit the
   * host enumerated, the grammar voice otherwise.
   */
  tooManySegmentsError(segments: string[], span: Span): void {
    const head = segments[0]!;
    const hint = this.moduleHints?.get(head);
    if (hint !== undefined && hint !== "") {
      // The message names the head (`sort`), so the span underlines the head
      // segment alone — the whole `sort.byCmp` would underline a callee the
      // diagnostic never blamed.
      this.error(
        `unknown name '${head}' — ${hint} exists but is not imported; add 'import "${hint}";'`,
        headSegmentSpan(span, head),
        "E0208",
        { data: { fix: "rename", name: head } },
      );
      return;
    }
    this.error(
      `path '${segments.join(".")}' has too many segments; at most module.Type.Variant is supported`,
      span,
      "E0207",
    );
  }

  checkPathExpr(expr: PathExpr, expected: RhoType | undefined): RhoType {
    // The fixed resolution order, first answer: a local binding of the head.
    // `x.y` under a local `x` is field/method access on it — desugared in
    // place into the ordinary field chain, so every downstream surface (the
    // side tables the lowerer reads, the LSP's span-true hovers) sees the
    // exact shape the postfix parser builds for an `expr.field` read. A
    // top-level constant answers the same way: `LABEL.len()` reads the
    // constant's inlined value.
    if (this.lookupLocal(expr.segments[0]!) !== undefined || this.consts.has(expr.segments[0]!)) {
      this.desugarPathToFieldChain(expr);
      return this.checkFieldExpr(expr as unknown as FieldExpr);
    }
    if (expr.segments.length === 2) {
      const enumName = expr.segments[0]!;
      const variantName = expr.segments[1]!;
      if (enumName === "Option" && variantName === "None") {
        // The W0008 voice fires only on a directly written two-segment path:
        // a ctor prefix under further dots arrived here through the split
        // (`Option.None.unwrapOr(d)`), and there the qualification is
        // load-bearing — the bare spelling parses as a path call
        // (`None.unwrapOr(d)` is a two-segment callee, never the ctor), so
        // no mechanical rewrite compiles. The split node's span starts at
        // its second segment; a written path starts at its first.
        const spans = expr.segmentSpans;
        const direct = spans === undefined || expr.span.start === spans[0]!.start;
        if (direct) this.lintQualifiedCtor("Option", "None", twoSegmentPathSpan(expr));
        const optType =
          expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Option"
            ? expected
            : this.ctx.getOrCreateOption(this.ctx.i32);
        this.enumCtors.set(expr, { def: optType.def, variantIndex: 1, payloadTypes: [] });
        return optType;
      }
      // The builtin constructor sugar heads (`Array.new` read as a value —
      // an error shape, but the same one the FieldExpr spelling reports, so
      // the unified syntax keeps one voice per mistake).
      if (this.isStaticSugarHead(enumName)) {
        this.desugarStaticHead(expr);
        return this.checkFieldExpr(expr as unknown as FieldExpr);
      }
      // The tag-dispatch law's expression-position read: a two-segment path
      // headed by a bound type parameter whose second segment names exactly
      // one bound trait's associated const (`T.TAG`) is that const's value —
      // the checker folds it per instantiation and the lowerer answers the
      // node with the constant instruction. The head is never an enum name,
      // so this shape owns the refusal when the const does not resolve.
      const constRead = this.tryReadBoundConstPath(expr);
      if (constRead !== undefined) return constRead;
      // Under a fn-type expectation the variant resolves against the fn's
      // RETURN enum (the constructor's result type), not the fn type itself.
      const ctorExpected = expected !== undefined && expected.kind === "fn" ? expected.ret : expected;
      const info = this.resolveEnumCtor(enumName, variantName, expr.span, ctorExpected);
      if (info !== undefined) {
        // Variants as functions: a single-payload variant spelled where the
        // expected type is the fn type `(P) -> Enum` IS the constructor (the
        // method-value shape — a zero-capture closure whose hoisted body
        // allocates the variant). Zero-payload variants keep their ordinary
        // value spelling below; any other payload count refuses.
        if (
          info.payloadTypes.length === 1 &&
          expected !== undefined &&
          expected.kind === "fn" &&
          expected.ret.kind === "enum" &&
          typesEqual(expected.ret, { kind: "enum", def: info.def }) &&
          expected.params.length === 1 &&
          typesEqual(info.payloadTypes[0]!, expected.params[0]!)
        ) {
          this.variantCtorValues.set(expr, {
            def: info.def,
            variantIndex: info.variantIndex,
            payloadTypes: info.payloadTypes,
            fnType: expected,
          });
          return expected;
        }
        this.enumCtors.set(expr, info);
        if (info.payloadTypes.length > 0) {
          const count = info.payloadTypes.length;
          // A built-in instantiation's def name carries the default type
          // arguments (`Option[i32]`) the user never wrote; the generic base
          // is the spelling that matches the site.
          const defDisplay = info.def.genericBase ?? info.def.name;
          this.error(
            count === 1
              ? `variant '${defDisplay}.${info.def.variants[info.variantIndex]!.name}' has a payload; call it like a function`
              : `variant '${defDisplay}.${info.def.variants[info.variantIndex]!.name}' has ${count} payloads; call it like a function`,
            expr.span,
            "E0225",
          );
        }
        return { kind: "enum", def: info.def };
      }
      return { kind: "error" };
    }
    // The projection chain's expression-position const read
    // (`T.Compute.LANES`): a three-segment path whose head is a bound type
    // parameter, whose middle names one of its bounds' associated types,
    // and whose tail a const of the bounds that type carries — the same
    // fold the two-segment read answers, one hop deeper. The shape owns the
    // refusal when the const does not resolve.
    if (expr.segments.length === 3) {
      const constRead = this.tryReadBoundConstPath(expr);
      if (constRead !== undefined) return constRead;
    }
    // A constructor prefix under further dots (`Option.None.unwrap()`) is a
    // ctor value with an ordinary method walk over it — split and read as
    // the field chain it is.
    if (this.splitCtorHeadChain(expr)) {
      return this.checkFieldExpr(expr as unknown as FieldExpr);
    }
    // `module.Enum.Variant` only parses into a value when the head is an
    // imported module (the driver collapses the module segment); with the
    // module forgotten, the too-many-segments shape is really the
    // forgotten-import one — say that instead when the head names a unit the
    // host enumerated, and keep the grammar voice for everything else.
    this.tooManySegmentsError(expr.segments, expr.span);
    return { kind: "error" };
  }

  /**
   * Rewrite a static-sugar-headed PathExpr into the FieldExpr shape the
   * constructor-sugar machinery resolves (`Array.new` → FieldExpr over the
   * bare `Array` head), in place. The head names no local (the fixed order's
   * first answer already passed) and no user declaration can take these
   * names.
   */
  desugarStaticHead(expr: PathExpr): void {
    const spans = expr.segmentSpans;
    const record = expr as unknown as Record<string, unknown>;
    record.kind = "FieldExpr";
    record.object = { kind: "IdentExpr", name: expr.segments[0]!, span: spans?.[0] ?? expr.span };
    record.field = expr.segments[expr.segments.length - 1]!;
    record.fieldSpan = spans?.[spans.length - 1] ?? expr.span;
    record.span = expr.span;
    delete record.segments;
    delete record.segmentSpans;
  }

  checkTryExpr(expr: TryExpr): RhoType {
    const innerType = this.checkExpr(expr.expr, undefined);
    if (innerType.kind === "error") return innerType;
    // The operand kind picks the law. A Result rides with the From
    // conversion (the original path below); an Option rides same-kind only —
    // Some(v) unwraps to v, None returns None — with no From involvement and
    // no cross-kind bridge: an Option in a Result-returning function (and
    // the reverse) stays refused, the message naming both kinds.
    const isOptionOperand =
      innerType.kind === "enum" &&
      innerType.def.genericBase === "Option" &&
      !!innerType.def.typeArgs &&
      innerType.def.typeArgs.length === 1;
    const isResultOperand =
      innerType.kind === "enum" &&
      innerType.def.genericBase === "Result" &&
      !!innerType.def.typeArgs &&
      innerType.def.typeArgs.length === 2;
    if (!isOptionOperand && !isResultOperand) {
      this.error(
        `operator '?' requires a Result[T, E] or Option[T] value, found '${typeName(innerType)}'`,
        expr.span,
      );
      return { kind: "error" };
    }

    const fnRet = this.fnCtx?.sig.returnType;
    const retIsOption =
      fnRet !== undefined &&
      fnRet.kind === "enum" &&
      fnRet.def.genericBase === "Option" &&
      !!fnRet.def.typeArgs &&
      fnRet.def.typeArgs.length === 1;
    const retIsResult =
      fnRet !== undefined &&
      fnRet.kind === "enum" &&
      fnRet.def.genericBase === "Result" &&
      !!fnRet.def.typeArgs &&
      fnRet.def.typeArgs.length === 2;

    if (isOptionOperand) {
      if (!retIsOption) {
        // The pointed cross-kind refusal: both kinds named, the law stated.
        const tail =
          fnRet === undefined
            ? ""
            : retIsResult
              ? ` — this function returns '${typeName(fnRet)}'; '?' does not convert between Option and Result`
              : ` — this function returns '${typeName(fnRet)}'`;
        this.error(
          `operator '?' on '${typeName(innerType)}' needs a function returning Option[R]${tail}`,
          expr.span,
        );
        return { kind: "error" };
      }
      const optType = innerType as EnumType;
      const okType = optType.def.typeArgs![0]!;
      this.tryInfos.set(expr, {
        resultType: optType,
        okType,
        // None has no payload: the absent arm allocates the function's None
        // and nothing is extracted (errType is unit so no extraction runs).
        errType: this.ctx.unit,
        fnRetType: fnRet as EnumType,
      });
      return okType;
    }

    if (!retIsResult) {
      const inner = innerType as EnumType;
      this.error(
        retIsOption
          ? `operator '?' on '${typeName(inner)}' needs a function returning Result[_, E] — this function returns '${typeName(fnRet)}'; '?' does not convert between Option and Result`
          : `operator '?' can only be used in a function returning Result[_, E]`,
        expr.span,
      );
      return { kind: "error" };
    }
    const resType = innerType as EnumType;
    const retEnum = fnRet as EnumType;
    const okType = resType.def.typeArgs![0]!;
    const errType = resType.def.typeArgs![1]!;
    const fnErrType = retEnum.def.typeArgs![1]!;
    if (!typesEqual(errType, fnErrType)) {
      // Cross-error-type `?`: a From impl in scope lifts the operand's error
      // into the function's. Without one the wall is pointed — the diagnostic
      // names both sides and the impl header that would bridge them.
      const fromFn = this.lookupFromImpl(errType, fnErrType);
      if (fromFn === undefined) {
        this.error(
          `incompatible error type in '?': expected '${typeName(fnErrType)}', found '${typeName(errType)}' — no From[${typeName(errType)}] for ${typeName(fnErrType)}; write 'impl From[${typeName(errType)}] for ${typeName(fnErrType)}' with a 'from' method, or convert before the '?'`,
          expr.span,
        );
        return { kind: "error" };
      }
      this.tryInfos.set(expr, {
        resultType: resType,
        okType,
        errType,
        fnRetType: retEnum,
        fromFn,
        convertedErrType: fnErrType,
      });
      return okType;
    }

    this.tryInfos.set(expr, {
      resultType: resType,
      okType,
      errType,
      fnRetType: retEnum,
    });
    return okType;
  }

  /**
   * `expr as Target`: a numeric/char conversion checked against CAST_TARGETS.
   * Casts never involve heap types, so lowering needs no RC handling.
   */
  checkCastExpr(expr: CastExpr): RhoType {
    const targetType = this.resolveTypeExpr(expr.targetType);
    const fromType = this.checkExpr(expr.expr, undefined);
    if (targetType.kind === "error") return targetType;
    if (fromType.kind === "error") return fromType;

    // `expr as dyn Trait`: the upcast that boxes a concrete impl value. The
    // same rules as the implicit coercion apply, plus the dyn-source cases:
    // identity re-wraps (the box is rebuilt; cheap and obvious) and a
    // different trait is the unsupported sub-trait upcast.
    if (targetType.kind === "dyn") {
      if (expr.fallible === true) {
        this.error(
          `cannot '${typeName(fromType)} as? ${typeName(targetType)}': the trait-object cast is infallible ('as') — 'as?' converts through 'impl TryFrom[S] for T'`,
          expr.span,
        );
        return { kind: "error" };
      }
      return this.checkDynCastExpr(expr, targetType, fromType);
    }
    if (fromType.kind === "dyn") {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': a trait object's concrete type is tested with the downcast match, not a cast — write 'match obj { c: ${typeName(targetType)} => ..., _ => ... }'`,
        expr.span,
      );
      return { kind: "error" };
    }

    // The SIMD vectors take no `as` casts in either position: lanes move
    // through the splats, the extract/replace methods and the conversion
    // surface, never through the scalar cast table.
    if (isVecValue(targetType) || isVecValue(fromType)) {
      const toVec = isVecValue(targetType);
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': SIMD vectors have no casts — use ${toVec ? "F32x4.splat/I32x4.splat" : "the lane/withLane methods"} to move values across the scalar/vector line`,
        expr.span,
      );
      return { kind: "error" };
    }

    // Function values are heap identities with no numeric meaning; `as` is
    // defined only between numeric types and char/byte.
    if (targetType.kind === "fn" || fromType.kind === "fn") {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': function types cannot be cast with 'as'`,
        expr.span,
      );
      return { kind: "error" };
    }

    // A cast off a dynamic: the fallible spelling to a boundary LEAF is the
    // surface's leaf conversion — the `dynamic.as.<T>` door answers
    // Result[T, JsError], the throws law carrying the host's mismatch as
    // the Err arm's two facts. The infallible spelling (and the fallible
    // spelling to anything but a leaf) refuses with the surface voice: the
    // surface IS its door set, and no door hands the host tree over as a
    // rho composite.
    if (fromType.kind === "handle" && fromType.def.dynamic === true) {
      if (expr.fallible === true && this.dynamicAsLeaf(targetType) !== undefined) {
        return this.checkDynamicAsDoor(expr, fromType, targetType);
      }
      const leafVoice =
        expr.fallible === true
          ? `'as?' off a dynamic converts a boundary leaf only (i32, i64, f32, f64, byte, bool, char, string, Bytes) — '${typeName(targetType)}' is not one: read the field through the doors and convert the leaf it answers`
          : `the dynamic surface answers through its doors only (get, has, index, set, call, json, as?) and none hands out a '${typeName(targetType)}' — spell 'as?' to a boundary leaf (i32, i64, f32, f64, byte, bool, char, string, Bytes) for the Result[T, JsError] conversion, declare a typed boundary function that returns '${typeName(targetType)}', or keep the value opaque and read through the doors`;
      this.error(
        `cannot cast 'dynamic' to '${typeName(targetType)}' — ${leafVoice}`,
        expr.span,
        "E0301",
      );
      return { kind: "error" };
    }

    // The fallible spelling first: `as?` never borrows the built-in paths —
    // the scalar table is total (nothing to try), and the only conversions it
    // knows are the project's `impl TryFrom[S] for T` methods.
    if (expr.fallible === true) {
      return this.checkTryCastExpr(expr, fromType, targetType);
    }

    // `c as string`: the one cast whose answer is a heap value. The char's
    // UTF-8 encoding becomes a fresh one-character string — the same helper
    // (`rho_fmt_char`) the formatter's scalar path calls — so no new runtime
    // exists for it. It is the string-ification the interpolation `"\${c}"`
    // spelled, without the wrapper.
    if (
      fromType.kind === "prim" &&
      fromType.name === "char" &&
      targetType.kind === "prim" &&
      targetType.name === "string"
    ) {
      return targetType;
    }

    // A castable scalar: i32, i64, f32, f64, byte, char. bool/string/unit and
    // every heap type are excluded, in either position of the cast.
    const castable = (t: RhoType): t is PrimType =>
      t.kind === "prim" && CAST_TARGETS[t.name] !== undefined;

    if (castable(fromType) && castable(targetType)) {
      const from = fromType.name;
      const to = targetType.name;

      if (from === to) {
        // Identity cast on a scalar type (`x as i32` when x is already i32).
        return targetType;
      }

      const targets = CAST_TARGETS[from];
      if (targets !== undefined && targets.includes(to)) {
        return targetType;
      }

      // Specific, actionable reasons for the pairs people are most likely to try.
      if (to === "char" && (from === "i32" || from === "i64")) {
        this.error(
          `cannot cast '${from}' to 'char': a char must stay a valid Unicode scalar value; cast to byte first for the Latin-1 range`,
          expr.span,
        );
        return { kind: "error" };
      }
      if (to === "char" && (from === "f32" || from === "f64")) {
        this.error(
          `cannot cast '${from}' to 'char': only byte can be cast to char (Latin-1)`,
          expr.span,
        );
        return { kind: "error" };
      }
      if (from === "char" && (to === "f32" || to === "f64")) {
        this.error(
          `cannot cast 'char' to '${to}': cast to i32 first`,
          expr.span,
        );
        return { kind: "error" };
      }

      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}'`,
        expr.span,
      );
      return { kind: "error" };
    }

    // The project's `From` impls: the pair the scalar table does not own
    // converts through the impl's one `from` method, lowered as the plain
    // call the method is. `?` shares the same table (the error-lift lookup),
    // so one impl serves both surfaces.
    const fromFn = this.fromImpls.get(`${typeName(targetType)}\u0000${typeName(fromType)}`);
    if (fromFn !== undefined) {
      this.castCalls.set(expr, fromFn);
      return targetType;
    }

    this.error(
      `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[${typeName(fromType)}] for ${typeName(targetType)}' with a 'from' method ('s as ${typeName(targetType)}'), or through 'impl TryFrom[${typeName(fromType)}] for ${typeName(targetType)}' when it can fail ('s as? ${typeName(targetType)}')`,
      expr.span,
    );
    return { kind: "error" };
  }

  /**
   * `expr as? T`: the fallible conversion. The scalar cast table is total —
   * every pair it covers converts already, truncating or saturating by the
   * table, so `as?` refuses there naming the infallible spelling. Every
   * other pair goes through the project's `impl TryFrom[S] for T`: the
   * impl's one `tryFrom` method answers `Result[T, E]`, and the site lowers
   * as the plain call that method is.
   */
  checkTryCastExpr(expr: CastExpr, fromType: RhoType, targetType: RhoType): RhoType {
    const sName = typeName(fromType);
    const tName = typeName(targetType);
    const bothCastable =
      fromType.kind === "prim" &&
      targetType.kind === "prim" &&
      CAST_TARGETS[fromType.name] !== undefined &&
      CAST_TARGETS[targetType.name] !== undefined;
    if (bothCastable) {
      this.error(
        `cannot '${sName} as? ${tName}': the scalar cast table is total — '${sName} as ${tName}' already converts, truncating or saturating by the table; 'as?' converts through 'impl TryFrom[S] for T'`,
        expr.span,
      );
      return { kind: "error" };
    }
    const tryFn = this.lookupTryFromImpl(fromType, targetType);
    if (tryFn === undefined) {
      this.error(
        `cannot '${sName} as? ${tName}': no TryFrom[${sName}] for ${tName} impl in this project — write 'impl TryFrom[${sName}] for ${tName}' with a 'fn tryFrom(s: ${sName}) -> Result[${tName}, E]' method, or use 'as' for the pairs the scalar cast table owns`,
        expr.span,
      );
      return { kind: "error" };
    }
    this.castCalls.set(expr, tryFn);
    return this.functions.get(tryFn)!.returnType;
  }

  /**
   * `expr as dyn Trait`. A concrete heap value whose type implements the
   * trait is recorded as an upcast site (the lowerer boxes it); a value that
   * already is a `dyn` of the same trait re-wraps into a fresh box; a `dyn`
   * of a SUB-trait upcasts when the written trait is one of its
   * (transitive) supertraits — the compare-and-re-box chain over the source
   * trait's impl receivers, the box's own vtable slot naming the concrete
   * type; any other source — an unrelated trait's object, a scalar, a
   * function value — is a compile error.
   */
  checkDynCastExpr(expr: CastExpr, targetType: DynType, fromType: RhoType): RhoType {
    if (fromType.kind === "dyn") {
      if (typesEqual(fromType, targetType)) {
        return targetType;
      }
      if (!this.isSupertraitOf(targetType.traitName, fromType.traitName)) {
        this.error(
          `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': an object upcasts only to a trait its own trait requires — declare it with 'trait ${fromType.traitName}: ${targetType.traitName}' and impl '${targetType.traitName}' beside every impl of '${fromType.traitName}', then this cast answers a fresh '${typeName(targetType)}'`,
          expr.span,
        );
        return { kind: "error" };
      }
      // A generic template impl of the source trait makes the concrete-pair
      // universe open-ended (`impl[T] Shape for Box[T]` answers for every
      // instantiation), so no closed compare chain exists — refused, the
      // template named.
      for (const [base, byTrait] of this.genericTraitImpls) {
        if (!byTrait.has(fromType.traitName)) continue;
        this.error(
          `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}' yet: '${fromType.traitName}' has a generic template impl ('impl[..] ${fromType.traitName} for ${base}[..]'), so the concrete types a box may carry are not enumerable and the upcast's compare chain has no closed arm set — upcast the concrete value before boxing it`,
          expr.span,
        );
        return { kind: "error" };
      }
      const targets: DynReboxTarget[] = [];
      const byType = this.traitImpls.get(fromType.traitName);
      if (byType !== undefined) {
        for (const tName of byType.keys()) {
          const t = this.ctx.lookup(tName);
          if (t === undefined || !this.dynUpcastable(t)) continue;
          // Every impl of a trait with supertraits carries the supertrait's
          // impl too (the drained law), so the destination side materializes;
          // a miss is refused here rather than silently dropping the arm the
          // chain would need.
          if (!this.hasTraitImpl(targetType.traitName, t)) {
            this.error(
              `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': '${tName}' implements '${fromType.traitName}' but not '${targetType.traitName}' — the supertrait law wants an impl of '${targetType.traitName}' for every impl of '${fromType.traitName}'`,
              expr.span,
              "E0231",
            );
            return { kind: "error" };
          }
          const fromEntries = this.materializeDynVtable(fromType.traitName, t, expr.span);
          if (fromEntries === undefined) return { kind: "error" };
          const toEntries = this.materializeDynVtable(targetType.traitName, t, expr.span);
          if (toEntries === undefined) return { kind: "error" };
          targets.push({ type: t, fromEntries, toEntries });
        }
      }
      this.dynReboxes.set(expr, {
        srcTrait: fromType.traitName,
        dstTrait: targetType.traitName,
        targets,
      });
      return targetType;
    }
    if (isValueStruct(fromType)) {
      this.refuseValueStructPlacement(fromType, expr.span, "dyn box");
      return { kind: "error" };
    }
    if (!this.dynUpcastable(fromType)) {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': only a value whose type implements '${targetType.traitName}' can become a trait object`,
        expr.span,
        "E0231",
      );
      return { kind: "error" };
    }
    // Same reachability law as the implicit coercion above (the ToJson tree
    // impl materializes for its trait's cast like Show's printer does).
    if (targetType.traitName === "Show") {
      this.ensureShowDefault(fromType, expr.span);
    } else {
      const toJson = this.toJsonTraitInfo();
      if (toJson !== undefined && targetType.traitName === toJson.name) {
        this.ensureToJsonDefault(fromType, expr.span);
      }
    }
    if (!this.hasTraitImpl(targetType.traitName, fromType)) {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': '${typeName(fromType)}' does not implement '${targetType.traitName}'`,
        expr.span,
        "E0231",
      );
      return { kind: "error" };
    }
    const entries = this.materializeDynVtable(targetType.traitName, fromType, expr.span);
    if (entries === undefined) return { kind: "error" };
    this.dynUpcasts.set(expr, { dynType: targetType, srcType: fromType, entries });
    return targetType;
  }

  resolveEnumCtor(
    enumName: string,
    variantName: string,
    span: Span,
    expected?: RhoType,
  ): EnumCtorInfo | undefined {
    const type = this.ctx.lookup(enumName);
    if (type === undefined || type.kind !== "enum") {
      // A user-generic enum referenced by its bare name resolves against the
      // expected type, the only place the type arguments can come from.
      const genericDecl = this.genericEnums.get(enumName);
      if (genericDecl !== undefined) {
        if (
          expected !== undefined &&
          expected.kind === "enum" &&
          expected.def.genericBase === enumName
        ) {
          const def = expected.def;
          const index = enumVariantIndex(def, variantName);
          if (index === -1) {
            this.error(this.noVariantMessage(def.name, variantName, def.variants), span);
            return undefined;
          }
          return { def, variantIndex: index, payloadTypes: def.variants[index]!.payloads };
        }
        this.error(
          `cannot infer the type arguments of generic enum '${enumName}' for '${enumName}.${variantName}'; add a type annotation mentioning '${enumName}[...]'`,
          span,
          "E0226",
        );
        return undefined;
      }
      // The built-in generic enums (`Option`, `Result`) carry no declaration:
      // their bare name resolves against the expected instantiation the same
      // way a user-generic enum does, so `Result.Err` can name the
      // constructor where the expected type pins the type arguments.
      if (
        expected !== undefined &&
        expected.kind === "enum" &&
        expected.def.genericBase === enumName
      ) {
        const def = expected.def;
        const index = enumVariantIndex(def, variantName);
        if (index === -1) {
          this.error(this.noVariantMessage(def.name, variantName, def.variants), span);
          return undefined;
        }
        return { def, variantIndex: index, payloadTypes: def.variants[index]!.payloads };
      }
      // The built-in generic enums (`Option`, `Result`) carry no declaration
      // and no expected instantiation here (the value spelling `Option.Some`
      // as a bare name, say): resolve against the default instantiation so a
      // payload variant keeps the ordinary "call it like a function" voice
      // below instead of claiming the enum unknown, and a miss keeps the
      // no-such-variant voice.
      if (enumName === "Option" || enumName === "Result") {
        const def =
          enumName === "Option"
            ? this.ctx.getOrCreateOption(this.ctx.i32).def
            : this.ctx.getOrCreateResult(this.ctx.i32, this.ctx.i32).def;
        const index = enumVariantIndex(def, variantName);
        if (index === -1) {
          this.error(this.noVariantMessage(enumName, variantName, def.variants), span);
          return undefined;
        }
        return { def, variantIndex: index, payloadTypes: def.variants[index]!.payloads };
      }
      // The library trap entry's closed kind set: a bare variant spelling
      // (`TrapKind.InvariantFailed` as a call's kind argument, no type
      // annotation anywhere) materializes the compiler-provided enum on
      // first naming — the TrapInfo law — so the closed set is complete at
      // the argument, never a function of what the site annotated.
      if (enumName === "TrapKind") {
        const def = this.ctx.getOrCreateTrapKind().def;
        const index = enumVariantIndex(def, variantName);
        if (index === -1) {
          this.error(this.noVariantMessage(enumName, variantName, def.variants), span);
          return undefined;
        }
        return { def, variantIndex: index, payloadTypes: [] };
      }
      // The message names the enum (`unknown name 'sort'`, `'sort' is a
      // function, ...`), so the span underlines the enum's segments of the
      // path — the variant the diagnostic never blamed stays out of it. The
      // variant rides along for the module row: a path that skipped the type
      // level (`vec.Red`) names the enum carrying it when exactly one does.
      const message = this.notAnEnumName(enumName, variantName);
      this.error(
        message,
        headSegmentSpan(span, enumName),
        "E0208",
        message.startsWith("unknown ") ? { data: { fix: "rename", name: enumName } } : undefined,
      );
      return undefined;
    }
    const index = enumVariantIndex(type.def, variantName);
    if (index === -1) {
      this.error(this.noVariantMessage(enumName, variantName, type.def.variants), span);
      return undefined;
    }
    const payloadTypes = type.def.variants[index]!.payloads;
    return { def: type.def, variantIndex: index, payloadTypes };
  }

  /** `"${a + 1}"`: every embedded expression must be of a type that can be written as text. */
  checkInterpStringExpr(expr: InterpStringExpr): RhoType {
    for (const part of expr.parts) {
      if (part.kind !== "expr") continue;
      const type = this.checkExpr(part.expr, undefined);
      if (type.kind === "error") continue;
      if (!isFormattable(type)) {
        // Not a scalar: the piece renders through the Show trait when the
        // type carries it (a user impl, or a default printer a site
        // materializes); the refusal names Show for every type that could
        // implement it, and keeps the plain wording where implementing it is
        // not a thing (`unit`, `V128`, `weak`, function values, a foreign
        // trait object) so the pins stay put.
        const show = this.resolveShow(type, part.expr.span);
        if (show !== undefined) {
          this.showCalls.set(part.expr, show);
        } else if (this.showableTypeName(type) !== undefined) {
          this.error(
            `cannot put a value of type '${typeName(type)}' in a string; implement 'Show' (fn show(self) -> string) to print it`,
            part.expr.span,
          );
          continue;
        } else {
          this.error(
            `cannot put a value of type '${typeName(type)}' in a string; only numbers, bool, char and string can be embedded`,
            part.expr.span,
          );
          continue;
        }
      }
      if (part.spec !== undefined) this.checkInterpFormatSpec(part.spec, type);
    }
    return this.ctx.string;
  }

  /**
   * Whether a parsed `${expr:spec}` applies to the embedded expression's type.
   * The knobs carry std/fmt `Spec`'s own semantics: a precision truncates a
   * string and pins a float's digits and is ignored by integers; the radix
   * types (`x` `X` `o` `b`) redefine the number system and are refused
   * everywhere but on the integer types, the exponent types (`e` `E`)
   * everywhere but on the floats; `#` prefixes the radix form and dies
   * without one; `,` groups a number's digits. `bool` and `char` have no
   * number law at all: anything beyond a width and an alignment is refused
   * with a pointed message rather than silently ignored. A dynamic width or
   * precision (`${expr}`) is checked like any expression and pinned to i32 —
   * the runtime formatter reads it as a word.
   */
  checkInterpFormatSpec(spec: InterpFormatSpec, type: RhoType): void {
    const name = type.kind === "prim" ? type.name : undefined;
    const isInteger =
      name === "i32" || name === "i64" || name === "byte" || name === "u32" ||
      name === "u64" || name === "u16" || name === "i8" || name === "i16";
    const isFloat = name === "f64" || name === "f32";
    const radixType = spec.type === "x" || spec.type === "X" || spec.type === "o" || spec.type === "b";
    if (spec.widthExpr !== undefined) {
      const widthType = this.checkExpr(spec.widthExpr, this.ctx.i32);
      if (widthType.kind !== "error" && !typesEqual(widthType, this.ctx.i32)) {
        this.error(
          `a dynamic format-spec width must be i32, found '${typeName(widthType)}'`,
          spec.widthExpr.span,
        );
      }
    }
    if (spec.precExpr !== undefined) {
      const precType = this.checkExpr(spec.precExpr, this.ctx.i32);
      if (precType.kind !== "error" && !typesEqual(precType, this.ctx.i32)) {
        this.error(
          `a dynamic format-spec precision must be i32, found '${typeName(precType)}'`,
          spec.precExpr.span,
        );
      }
    }
    if (spec.type !== undefined && radixType && !isInteger) {
      this.error(
        `radix spec '${spec.type}' applies to integers (i32, i64, byte, u32, u64, u16, i8 and i16) only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if ((spec.type === "e" || spec.type === "E") && !isFloat) {
      this.error(
        `exponent spec '${spec.type}' applies to f64 and f32 only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if (spec.prefix && !(isInteger && radixType)) {
      this.error(
        isInteger
          ? `the '#' prefix needs a radix type (x, X, o or b), found '${spec.type ?? "none"}'`
          : `the '#' prefix applies to integers (i32, i64 and byte) only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if (spec.group && !isInteger && !isFloat) {
      this.error(
        `the ',' grouping applies to numbers only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if (name === "bool" || name === "char" || name === "string") {
      let offender: string | undefined;
      if (spec.plus) offender = "'+'";
      else if (spec.zero) offender = "'0'";
      else if (spec.group) offender = "','";
      else if (spec.prefix) offender = "'#'";
      else if (spec.type !== undefined) offender = `'${spec.type}'`;
      else if (spec.hasPrec && name !== "string") offender = "'.N'";
      if (offender !== undefined) {
        this.error(
          `format spec ${offender} does not apply to '${name}'; only a width and an alignment do`,
          spec.span,
        );
      }
    }
  }

};
}
