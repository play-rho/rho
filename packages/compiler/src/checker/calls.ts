// The type checker, the plain-call dispatcher and overload-independent call resolution.

import {
  ConstArgTypeExpr,
  IndexExpr,
  TraitDecl,
  TraitMethodSig,
  TypeExpr, CallExpr, Expr, FieldExpr, FnDecl, IdentExpr, PathExpr } from "../ast.js";
import { mergeSpans, closestName, MAX_DIAGNOSTICS, Span } from "../span.js";
import { statedRequires } from "../capabilities.js";
import { FnSignature, isSlice, RhoType, typeName } from "../types.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { twoSegmentPathSpan } from "./naming-lints.js";
import { EMPTY_TRAIT } from "./assoc.js";

export function WithCalls<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  checkCallExpr(expr: CallExpr, expected: RhoType | undefined): RhoType {
    // Every call form (plain, method, overload, generic, builtin, enum ctor)
    // resolves inside this frame, so a light closure argument can read
    // whether the call carrying it has already refused. Nested calls nest
    // frames: a healthy inner call answers its own arguments from its own
    // frame and never inherits the outer refusal.
    const frame = {
      diagBase: this.diagnostics.length,
      errBase: this.errorCount,
      wallBase: this.closureWallCount,
    };
    const outer = this.callFrame;
    this.callFrame = frame;
    try {
      return this.checkCallExprResolved(expr, expected);
    } finally {
      this.callFrame = outer;
    }
  }

  checkCallExprResolved(expr: CallExpr, expected: RhoType | undefined): RhoType {
    // Method call: receiver.method(args...)
    if (expr.callee.kind === "FieldExpr") {
      return this.checkMethodCallExpr(expr, expr.callee, expected);
    }

    // Enum variant construction: Some(x), Option.Some(x), Ok(x), Result.Ok(x), Err(e), Result.Err(e)
    if (expr.callee.kind === "IdentExpr") {
      const name = (expr.callee as IdentExpr).name;
      // Explicit type arguments name the instantiation nominally, so a typed
      // call routes before the expectation-driven paths: a generic function
      // takes them (its parameters are pinned there), every other callee —
      // a non-generic function, an overload set, a bare builtin constructor
      // or builtin function, a plain value — is refused with the voice that
      // names what it is. Untyped calls keep the resolution order below
      // untouched (a user variant of the same bare name still wins).
      const genericFn = this.genericFns.get(name);
      // A variadic template intercepts the typed and untyped generic routes
      // alike: its tail arguments are the element's inference samples, not a
      // fixed-arity parameter list.
      if (genericFn !== undefined && !this.functions.has(name) && this.variadicParamOf(genericFn.params) !== undefined) {
        return this.checkVariadicCall(expr, name, genericFn, undefined);
      }
      if (expr.typeArgs !== undefined) {
        if (genericFn !== undefined && !this.functions.has(name)) {
          return this.checkGenericFnCall(expr, genericFn, expected);
        }
        // A LOCAL head whose bracket list carries only constant expressions
        // is an index the postfix read as a typed call (`fns[0](3)` — a
        // numeric index before a call stays an index): the list is
        // rewritten onto the callee as the index read it spells, and the
        // ordinary call path answers. A mixed list (a constant beside a
        // type) keeps the typed-call refusal voice.
        if (
          this.lookupLocal(name) !== undefined &&
          expr.typeArgs.length > 0 &&
          expr.typeArgs.every((t) => t.kind === "ConstArgTypeExpr")
        ) {
          const entries = expr.typeArgs as ConstArgTypeExpr[];
          const lastIndex = entries[entries.length - 1]!;
          const indexCallee: IndexExpr = {
            kind: "IndexExpr",
            object: expr.callee,
            indices: entries.map((e) => e.expr),
            span: mergeSpans(expr.callee.span, lastIndex.span),
          };
          delete (expr as unknown as { typeArgs?: TypeExpr[] }).typeArgs;
          expr.callee = indexCallee;
        } else {
          const refused = this.refuseTypedCallOnNonGeneric(expr, name);
          if (refused !== undefined) return refused;
        }
        // The callee is neither a user name nor a local: the ordinary flow's
        // builtin dispatcher and undefined-name voice answer from here.
      }
      // Built-in Option / Result constructors resolve by expected type. The
      // unqualified variant index must not arbitrate for them, because it
      // cannot: it is one flat table keyed by BARE variant name over the
      // whole merged project — no owning unit and no payload type in the
      // key — and it is filled once at the end of type-body collection. So
      // one unit's struct field like std/text's `err: Option[Utf8Err]`
      // files its Some/None under the shared bare name, while the CALLING
      // unit's own Option[Q] instantiation — created later, at fn-signature
      // and body time, straight through `getOrCreateOption` — never enters
      // the table at all. Presence in that table therefore proves nothing
      // about the site: a bare `Some(x)` resolved through it would match the
      // foreign-only entry of whichever unit registered first, with the
      // expected type's own def not even a candidate. The gate never consults
      // it: the expected type the site carries decides, and only a user fn or
      // a user enum variant visible in the module being
      // checked (`hasUserVariantNamed`) may shadow the built-ins: a bare
      // `Some(x)`/`Ok(x)`/`Err(e)` is not a nominal name and always
      // resolves by the expected type its own site carries. The law is the
      // one bare `None` (checkIdentExpr) already implemented.
      if (!this.functions.has(name) && !this.hasUserVariantNamed(name)) {
        if (name === "Some") {
          return this.checkBuiltinOptionSome(expr, expected);
        }
        if (name === "Ok" || name === "Err") {
          return this.checkBuiltinResultCtor(expr, name, expected);
        }
      }
      // The layout constants (sizeOf/alignOf/offsetOf) answer before the
      // builtin-function dispatcher: their argument is TYPE position, a
      // shape the function dispatcher does not speak.
      const layoutConst = this.tryCheckLayoutConstCall(expr, name);
      if (layoutConst !== undefined) {
        return layoutConst;
      }

      // Built-in runtime functions
      const builtinRet = this.tryCheckBuiltinFn(expr, name, expected);
      if (builtinRet !== undefined) {
        return builtinRet;
      }

      const candidates = this.variantIndex.get(name);
      // Unqualified variant call only when it is not a function name.
      // Candidates are scoped to the current module: an imported module's
      // enum variants must be written qualified (vector.Color.Red(x)).
      if (candidates !== undefined && !this.functions.has(name)) {
        const visible = candidates.filter((c) => this.variantVisibleInModule(c.def));
        if (visible.length > 0) {
          return this.checkEnumCtorCall(expr, visible, expected);
        }
      }
      // Generic function call: type parameters are inferred from the arguments.
      if (genericFn !== undefined && !this.functions.has(name)) {
        // (A variadic template answered above.)
        // The template's stated #[requires] contract gates every
        // instantiation (E0318 before the instance is even queued). The
        // template lives in `genericFns`, not `fnDecls`, so its attribute
        // run is read directly.
        const required = statedRequires(genericFn.attributes).filter(
          (tier) => !this.enabledFeatureSet().includes(tier),
        );
        if (required.length > 0) {
          const list = required.map((tier) => `'${tier}'`).join(", ");
          const attr =
            required.length === 1 ? `#[requires(${required[0]})]` : `#[requires(${required.join(" ")})]`;
          const flags = required.map((tier) => `"${tier}"`).join(", ");
          this.error(
            `call '${name}' states ${attr} and this build does not provide ${list} — add ${flags} to the build's [build].features list, or drop the call`,
            expr.callee.span,
            "E0318",
          );
        }
        return this.checkGenericFnCall(expr, genericFn, expected);
      }
    } else if (expr.callee.kind === "PathExpr" && expr.callee.segments.length >= 2) {
      const path = expr.callee as PathExpr;
      // The fixed resolution order, first answer: a local-headed callee is
      // field/method access (`s.len()`, `pair.first.reset()`) — desugared to
      // the exact FieldExpr shape the postfix parser built before `.` became
      // the one separator, so the method-call machinery answers unchanged.
      if (this.lookupLocal(path.segments[0]!) !== undefined || this.consts.has(path.segments[0]!)) {
        this.desugarPathToFieldChain(path);
        return this.checkMethodCallExpr(expr, path as unknown as FieldExpr, expected);
      }
      if (path.segments.length === 2) {
        const enumName = path.segments[0]!;
        const variantName = path.segments[1]!;
        // The packed-struct view creation (`Vertex.view(bytes, off)`) answers
        // before the constructor voices: the head names a #[repr(packed)]
        // struct, and 'view' is its zero-copy static — a shape neither the
        // enum-ctor nor the builtin-sugar dispatcher speaks.
        const viewCreated = this.tryCheckPackedViewCreation(expr, enumName, variantName);
        if (viewCreated !== undefined) {
          return viewCreated;
        }
        // An extern class's companion door: `Blob.new(...)` builds
        // the host object, `Blob.create(...)` names a static. The desugar
        // keeps the ONE method-call shape the FieldExpr route carries, so
        // the member resolution below answers unchanged.
        const externCls = this.externClasses.get(enumName);
        if (externCls !== undefined) {
          this.desugarStaticHead(path);
          return this.checkMethodCallExpr(expr, path as unknown as FieldExpr, expected);
        }
        // The builtin constructor sugar (`Array.new(...)`, `Map.new[K, V](...)`)
        // rides the same FieldExpr shape the postfix parser built for it — the
        // sugar reads explicit type arguments off the call node itself.
        if (this.isStaticSugarHead(enumName)) {
          this.desugarStaticHead(path);
          return this.checkMethodCallExpr(expr, path as unknown as FieldExpr, expected);
        }
        // A receiverless member called through the head: the head is a type
        // parameter of the instance being checked and the member is one its
        // bounds provide (`T.zero()`, `T.load(buffer, i)`) — the call
        // resolves to the impl's member and lowers as a monomorphized direct
        // call with no receiver argument. A concrete type's head
        // (`i32.zero()`) keeps its refusal: the member is not callable on a
        // concrete type in this release. Every other two-segment shape (the
        // enum constructor voices, the FromJson conversion) answers below.
        const receiverless = this.tryCheckReceiverlessMemberCall(expr, path, expected);
        if (receiverless !== undefined) {
          return receiverless;
        }
        // Explicit type arguments on a variant constructor (`Result.Err[T, E](e)`,
        // `Option.None[i32]()`, a user-generic enum's `Tree.Leaf[T]()`) resolve
        // the enum nominally: the instantiation is built from the list, so no
        // expected type is needed and none may contradict it. The same resolver
        // answers for the built-in generics and a user-generic enum alike, and
        // the payload check below runs exactly as the expectation-driven form's.
        if (expr.typeArgs !== undefined) {
          return this.checkTypedVariantCtor(expr, enumName, variantName);
        }
      // `T.fromJson(v)` where T is a type parameter of the generic instance
      // being checked: the FromJson conversion is an associated function of
      // the bound (there is no receiver to hang a method on — the From
      // conversion's shape). The dispatch resolves to the registered
      // conversion (a user impl, else the compiler-provided form the bound
      // satisfaction materialized) and lowers like a monomorphized call.
      const assoc = this.tryCheckFromJsonAssocCall(expr, path, expected);
      if (assoc !== undefined) {
        return assoc;
      }
        if (enumName === "Option" && variantName === "Some") {
          this.lintQualifiedCtor("Option", "Some", twoSegmentPathSpan(path));
          return this.checkBuiltinOptionSome(expr, expected);
        }
        if (enumName === "Result" && (variantName === "Ok" || variantName === "Err")) {
          this.lintQualifiedCtor("Result", variantName, twoSegmentPathSpan(path));
          return this.checkBuiltinResultCtor(expr, variantName, expected);
        }
        const info = this.resolveEnumCtor(enumName, variantName, expr.callee.span, expected);
        if (info === undefined) return { kind: "error" };
        return this.checkEnumCtorCallWithInfo(expr, info);      }
      // A 3+-segment callee over a non-local head: the driver collapses the
      // imported-module forms, so a head that names a module of the build
      // (imported elsewhere, or hinted by the host) wears the
      // too-many-segments shape — say that. Any other head is no known shape
      // at all and falls to the generic call voice below, the same refusal a
      // single-file `A.b.c()` has always earned.
      const headName = path.segments[0]!;
      const headHint = this.moduleHints?.get(headName);
      if ((headHint !== undefined && headHint !== "") || this.isModuleHead(headName)) {
        this.tooManySegmentsError(path.segments, path.span);
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      // A receiverless member called through a projection chain
      // (`T.Compute.zero()`, `T.Compute.sumVec(v)`): the head is a bound
      // type parameter, the middle one of its bounds' associated types, and
      // the tail a receiverless member the associated type's own bounds
      // provide — the resolution reads the impl's member for the bound
      // concrete Compute type, exactly the two-segment call's law one hop
      // deeper.
      if (path.segments.length === 3) {
        const projectionCall = this.tryCheckProjectionMemberCall(expr, path, expected);
        if (projectionCall !== undefined) return projectionCall;
      }
      // `Option.None.unwrap(...)`: a constructor prefix under further dots
      // is a ctor value with a method walk over it — split, then answer
      // through the method-call machinery.
      if (this.splitCtorHeadChain(path)) {
        return this.checkMethodCallExpr(expr, path as unknown as FieldExpr, expected);
      }
    }

    // Call through a function-typed value: the callee is any expression whose
    // type is `(params) -> ret` (a closure, a function value, a fn-typed
    // local, field, or call result). Lowered to call_indirect.
    if (expr.callee.kind !== "IdentExpr" && expr.callee.kind !== "PathExpr") {
      const calleeType = this.checkExpr(expr.callee, undefined);
      if (calleeType.kind === "fn") {
        return this.checkFnValueCall(expr, calleeType);
      }
      if (calleeType.kind !== "error") {
        this.error(
          `value of type '${typeName(calleeType)}' is not callable`,
          expr.callee.span,
          "E0225",
        );
      }
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return calleeType.kind === "error" ? calleeType : { kind: "error" };
    }

    const name = expr.callee.kind === "IdentExpr" ? (expr.callee as IdentExpr).name : "";
    // Overload set: resolve the member first, then check like a plain call.
    const set = name !== "" ? this.overloadSets.get(name) : undefined;
    if (set !== undefined) {
      return this.checkOverloadCall(expr, set);
    }
    const sig = name !== "" ? this.functions.get(name) : undefined;
    if (sig === undefined) {
      if (expr.callee.kind === "IdentExpr") {
        const local = this.lookupLocal(name);
        if (local !== undefined) {
          if (local.type.kind === "fn") {
            return this.checkFnValueCall(expr, local.type);
          }
          if (local.type.kind === "error") {
            // The binding's own check already refused (an untyped closure's
            // wall, a failed initializer): the root cause is on the tape and
            // this call is noise, not a second refusal. The arguments still
            // check exactly once so their own errors stand.
            for (const arg of expr.args) this.checkExpr(arg, undefined);
            return { kind: "error" };
          }
          this.error(
            `value of type '${typeName(local.type)}' is not callable`,
            expr.callee.span,
            "E0225",
          );
        } else if (this.consts.get(name) !== undefined) {
          this.error(
            `'${name}' is a constant, not a function — a constant is an inlined value and cannot be called`,
            expr.callee.span,
            "E0225",
          );
        } else {
          // A typo one edit from a callable name earns the did-you-mean
          // clause: the overload sets and generic functions are callable
          // spellings too, and a constant is named so the retry can meet the
          // constants-are-not-callable voice one step later. The name tables'
          // iterables go in directly (the same order a concatenated list had,
          // duplicates included) — no fresh ~N-element array per miss site.
          // Budget gate: a tape already at the cap drops whatever this site
          // raises, so the walk over every callable spelling is pure waste
          // there. `error` applies the same condition at raise time and
          // nothing between here and the raise moves the tape.
          const suggestion =
            this.diagnostics.length >= MAX_DIAGNOSTICS
              ? undefined
              : closestName(name, this.functions.keys(), this.genericFns.keys(), this.overloadSets.keys(), this.consts.keys());
          // A link dependency's generic item called through an unlisted
          // spelling (the door surface offers only the listed
          // instantiations, under their `__`-mangled names): E0321 names the
          // two fixes — depend on the package's sources, or ask its owner to
          // list the instantiation — instead of a plain undefined name.
          const dot = name.indexOf(".");
          if (dot > 0) {
            const head = name.slice(0, dot);
            const item = name.slice(dot + 1);
            const items = this.linkDepGenericItems?.get(head);
            if (items !== undefined && items.includes(item)) {
              this.error(
                `'${item}' is a generic item of the binary dependency '${head}', and no listed instantiation answers this call — a binary package offers only the instantiations its [lib.instantiate] lists, each under its own mangled door name. Fix one of two ways: depend on the package's sources (a source dependency compiles the instantiation into your program), or ask its owner to list it under [lib.instantiate] in its rho.toml and rebuild`,
                expr.callee.span,
                "E0204",
              );
              for (const arg of expr.args) this.checkExpr(arg, undefined);
              return { kind: "error" };
            }
          }
          this.error(
            `undefined function '${name}'${this.cfgClause(name)}${suggestion !== undefined ? ` — did you mean '${suggestion}'?` : ""}`,
            expr.callee.span,
            "E0225",
            suggestion !== undefined
              ? { suggestion, data: { fix: "rename", name } }
              : { data: { fix: "rename", name } },
          );
        }
      } else {
        this.error("only calls to named functions, methods, or function values are supported", expr.callee.span, "E0225");
      }
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }

    // The stated #[requires] contract: a build whose features lack the
    // capability refuses the call here (E0318), naming capability and flag.
    this.requireCapabilities(name, name, expr.callee.span, sig);
    // The async surfaces leave the ordinary argument law before it applies:
    // an async fn's call answers the fn's future, an async extern's call
    // takes the completion closure and answers unit. Inside an await the
    // operand call reaches this path only under the `?` sugar (`await f()?`
    // — the parser nests the `?` inside the await's operand), where the
    // sugar typing answers the delivered type so the `?` unwraps it.
    if (this.awaitSugarCalls.has(expr) && (sig.extern?.async === true || sig.async === true)) {
      // The sugar typing ran first (checkAwait types the call, then hands
      // the operand to checkTryExpr): the recorded answer is the delivered
      // type the `?` unwraps.
      const delivered = this.typeOf.get(expr);
      if (delivered !== undefined) return delivered;
      return { kind: "error" as const };
    }
    if (sig.extern?.async === true) {
      return this.checkAsyncExternCall(expr, name, sig);
    }
    if (sig.async === true) {
      return this.checkAsyncFnCall(expr, name, sig);
    }
    // A variadic function's own call law: the fixed prefix checks like a
    // plain call's, the tail gathers into the rest parameter's array (the
    // trailing spread reads its source's elements), and the element type
    // infers across the tail when the declaration leaves it a parameter.
    if (sig.variadic !== undefined) {
      const decl = this.fnDecls.get(name);
      if (decl === undefined) {
        // Unreachable for a body-carrying function (recovery only): check the
        // arguments context-free and answer the declared return.
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return sig.returnType;
      }
      return this.checkVariadicCall(expr, name, decl, sig);
    }
    // Trailing defaults: a call may omit the callee's defaulted trailing
    // parameters. The missing slots fill with FRESH CLONES of the
    // declaration's default expressions, checked here as the call's own
    // arguments (expectation = the parameter's resolved type, so a literal
    // adapts exactly as it would to a written argument) and recorded in
    // `defaultArgs` for the lowerer, which lowers them right after the
    // written arguments. The default evaluates AT the call site — no hidden
    // thunk, one fresh value per omitting call.
    const decl = this.fnDecls.get(name);
    const required =
      decl !== undefined && decl.params.length === sig.params.length
        ? Checker.requiredArgCount(decl.params)
        : sig.params.length;
    if (expr.args.length < required || expr.args.length > sig.params.length) {
      this.error(this.plainCallArityMessage(name, sig, expr.args.length), expr.span, "E0225");
    }
    let fills: Expr[] | undefined;
    if (
      decl !== undefined &&
      decl.params.length === sig.params.length &&
      expr.args.length >= required &&
      expr.args.length < sig.params.length
    ) {
      fills = Checker.trailingDefaultFills(decl.params, expr.args.length);
      if (fills !== undefined) this.defaultArgs.set(expr, fills);
    }
    const allArgs = fills !== undefined ? [...expr.args, ...fills] : expr.args;
    // A slice-returning call's argument reads are observing reads of the
    // region the returned view borrows: the door takes the owner binding
    // without moving or freeing it, so a binding already rooted at an
    // outer scope's root view may root this call's view too (the record's
    // own voice: a loop body is a scope per iteration). The guard wraps
    // exactly this call's argument checks and never crosses a closure.
    const sliceReturnCall = isSlice(sig.returnType);
    if (sliceReturnCall) this.sliceOwnerReadDepth++;
    const count = Math.min(allArgs.length, sig.params.length);
    try {
      for (let i = 0; i < count; i++) {
        const param = sig.params[i]!;
        const argType = this.checkExpr(allArgs[i]!, param.type);
        this.unify(argType, param.type, allArgs[i]!.span, `argument ${i + 1} of '${name}'`, allArgs[i]!);
      }
      for (let i = count; i < allArgs.length; i++) {
        this.checkExpr(allArgs[i]!, undefined);
      }
    } finally {
      if (sliceReturnCall) this.sliceOwnerReadDepth--;
    }
    // The caller's half of the slice-return law: the result view's
    // owner scope rides the owner arguments, and the owner bindings freeze
    // against mutation while the view lives.
    this.recordSliceCallResult(expr, sig, allArgs);
    // A trap entry's call (the std trap entry's law): the ordinary call law
    // has run in full — arity, types, the slice law — and the site now
    // records as a raise. The lowerer lowers it as the record fill itself,
    // the call site the record's site word; the callee's body exists for
    // this check, never to run.
    if (this.isTrapEntryShape(sig)) {
      this.trapRaises.add(expr);
    }
    return sig.returnType;
  }

  /**
   * Whether the signature is a trap entry's: a `TrapKind` first parameter —
   * the closed kind set the compiler materializes (the TrapKind law) — then
   * exactly three `i32` operand words, answering unit. The shape IS the
   * entry: any function of it raises through the same door with the same
   * record law (the std trap unit's `raise` is the documented spelling a
   * library imports), so the closed set cannot leak a fifth kind and the
   * record cannot lose its site.
   */
  isTrapEntryShape(sig: FnSignature): boolean {
    const kind = sig.params[0]?.type;
    if (
      sig.params.length !== 4 ||
      kind === undefined ||
      kind.kind !== "enum" ||
      kind.def !== this.ctx.getOrCreateTrapKind().def
    ) {
      return false;
    }
    const word = this.ctx.i32;
    return (
      sig.params[1]!.type === word &&
      sig.params[2]!.type === word &&
      sig.params[3]!.type === word &&
      sig.returnType === this.ctx.unit
    );
  }

  /**
   * A receiverless member called through its bound's type parameter
   * (`T.zero()`, `T.load(buffer, i)` inside a generic body): the head is a
   * type parameter of the instance being checked and the member is one the
   * parameter's bounds provide — the trait's own, a supertrait's included.
   * The call resolves to the impl's member for the bound concrete type and
   * records the generic-call surface, so it lowers as one direct call with
   * no receiver argument.
   *
   * undefined answers "not this shape" — the caller's next voice (the
   * FromJson conversion, the enum-constructor probe) keeps its resolution —
   * except for the two shapes this path OWNS: a member the bounds provide
   * that takes a receiver (the call must go through a value), and a member
   * no bound provides (the bound-voice refusal, replacing the enum
   * constructor's `unknown enum 'T'` message for a type parameter's head).
   * A concrete type's head (`i32.zero()`) refuses with the bound spelling
   * when the type implements a trait carrying such a member; every other
   * concrete head keeps its ordinary voices.
   */
  tryCheckReceiverlessMemberCall(expr: CallExpr, path: PathExpr, _expected: RhoType | undefined): RhoType | undefined {
    const head = path.segments[0]!;
    const member = path.segments[1]!;
    const concrete = this.typeBindings?.get(head);
    if (concrete !== undefined && concrete.kind !== "error") {
      return this.checkReceiverlessMemberThroughParam(expr, path, head, member, concrete);
    }
    // `Self.member(...)` inside an impl method's body: the impl's own (and
    // its supertraits') receiverless members through the Self type — the
    // default-body shape (a default computes in its trait's other members)
    // and a written body's same-call spelling. The provider walk reads the
    // active trait's closure when an impl is being checked, else every
    // trait the Self type implements.
    if (head === "Self" && this.currentSelfType !== undefined) {
      const providerTraits: string[] = [];
      if (this.assocTraitContext !== undefined && this.traits.has(this.assocTraitContext)) {
        providerTraits.push(this.assocTraitContext);
        for (const sup of this.supertraitClosure(this.assocTraitContext)) {
          if (this.traits.has(sup) && !providerTraits.includes(sup)) providerTraits.push(sup);
        }
      } else {
        for (const [traitName, traitDecl] of this.traits) {
          const req = traitDecl.methods.find((m) => m.name === member);
          if (req !== undefined && req.params[0]?.isSelf !== true && this.hasTraitImpl(traitName, this.currentSelfType)) {
            providerTraits.push(traitName);
          }
        }
      }
      if (providerTraits.length > 0) {
        return this.checkReceiverlessMemberThroughParam(expr, path, "Self", member, this.currentSelfType, providerTraits);
      }
    }
    // A concrete type's head (`V.zero()`, `i32.zero()`): a receiverless
    // member is not callable on a concrete type in this release — the call
    // resolves through a bounded type parameter. The probe is conservative:
    // a real enum constructor keeps its voice, and the refusal fires only
    // where the type implements a trait whose member of this name takes no
    // receiver; every other concrete head keeps its ordinary voices.
    if (this.enumCtorProbe(head, member)) return undefined;
    const concreteType = this.ctx.lookup(head);
    if (concreteType === undefined || concreteType.kind === "error") return undefined;
    const provider = this.receiverlessMemberProviderInTraits(concreteType, member);
    if (provider !== undefined) {
      this.error(
        `the member '${member}' of trait '${provider.traitName}' is not callable on a concrete type — call it through a bounded type parameter: write 'fn f[T: ${provider.traitName}](...) { T.${member}(...) }'`,
        expr.callee.span,
        "E0231",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    return undefined;
  }

  /**
   * A receiverless member called through a projection chain
   * (`T.Compute.zero()`, the protocol's generic kernel shape): the head is
   * a bound type parameter, the middle segment one of its bounds'
   * associated types, and the tail a receiverless member the associated
   * type's own bound list provides. The hop resolves to the bound concrete
   * Compute type and the resolution reads the impl's member for it — the
   * two-segment call's law, one hop deeper. undefined answers "not this
   * shape" for every other three-segment callee.
   */
  tryCheckProjectionMemberCall(expr: CallExpr, path: PathExpr, expected: RhoType | undefined): RhoType | undefined {
    const head = path.segments[0]!;
    const hopMember = path.segments[1]!;
    const member = path.segments[2]!;
    const bound = this.activeBounds?.find((b) => b.param === head);
    if (bound === undefined) return undefined;
    const closureTraits: string[] = [];
    for (const t of bound.traits) {
      if (!this.traits.has(t.name)) continue;
      closureTraits.push(t.name);
      for (const sup of this.supertraitClosure(t.name)) {
        if (this.traits.has(sup) && !closureTraits.includes(sup)) closureTraits.push(sup);
      }
    }
    const hopTraits = closureTraits.filter(
      (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, hopMember) === "type",
    );
    if (hopTraits.length !== 1) return undefined;
    const concrete = this.typeBindings?.get(head);
    if (concrete === undefined || concrete.kind === "error") return undefined;
    const hopType = this.materializeAssocType(hopTraits[0]!, hopMember, concrete, expr.callee.span);
    if (hopType === undefined || hopType.kind === "error") return { kind: "error" };
    // The hop type's own bounds: the associated type's declaration carries
    // them, supertraits included.
    const hopDecl = this.traits.get(hopTraits[0]!)?.assocTypes?.find((m) => m.name === hopMember);
    const providerTraits: string[] = [];
    for (const b of hopDecl?.bounds ?? []) {
      if (this.traits.has(b.name)) {
        providerTraits.push(b.name);
        for (const sup of this.supertraitClosure(b.name)) {
          if (this.traits.has(sup) && !providerTraits.includes(sup)) providerTraits.push(sup);
        }
      }
    }
    if (providerTraits.length === 0) return undefined;
    const provider = this.memberProviderInTraits(providerTraits, member);
    if (provider === undefined) {
      // The projection names a known associated type whose declared bounds
      // simply do not provide this member: name the missing member and the
      // bounds the declaration carries — never the generic static-path
      // refusal (the record's "a static path through a projection stays
      // refused" pin still holds for an associated type with no bounds).
      const knownProvider = this.receiverlessMemberProviderAnywhere(member);
      const hint =
        knownProvider !== undefined && !providerTraits.includes(knownProvider)
          ? ` — '${member}' is a member of trait '${knownProvider}': the associated type's declaration must carry a bound that provides it`
          : "";
      this.error(
        `no bound of associated type '${hopMember}' provides '${member}'; a member of a projection reads the bounds the associated type's declaration carries${hint}`,
        expr.callee.span,
        "E0231",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const projectionLabel = `${head}.${hopMember}`;
    return this.checkReceiverlessMemberThroughParam(expr, path, projectionLabel, member, hopType, providerTraits);
  }

  /**
   * The resolution walk for a type-parameter head: the member is provided by
   * one of the parameter's bounds — the bound traits first, then their
   * transitive supertraits (the same closure the receiver calls' bound
   * check walks). The answer names the providing trait and the requirement
   * signature, so the resolution below can refuse the shapes the type
   * parameter's spelling cannot carry.
   */
  boundMemberProvider(head: string, member: string): { traitName: string; req: TraitMethodSig } | undefined {
    const bound = this.activeBounds?.find((b) => b.param === head);
    if (bound === undefined) return undefined;
    const ordered: string[] = [];
    for (const t of bound.traits) {
      if (!this.traits.has(t.name)) continue; // reported at the declaration
      ordered.push(t.name);
      for (const sup of this.supertraitClosure(t.name)) ordered.push(sup);
    }
    return this.memberProviderInTraits(ordered, member);
  }

  /**
   * The provider walk over a KNOWN trait list: the first trait of the list
   * (in order) whose requirement of this name exists. The projection-head
   * call (`T.Compute.zero()`) walks the bounds the associated type's
   * declaration carries — the same shape the type parameter's bound walk
   * answers.
   */
  memberProviderInTraits(ordered: string[], member: string): { traitName: string; req: TraitMethodSig } | undefined {
    for (const traitName of ordered) {
      const req = this.traits.get(traitName)?.methods.find((m) => m.name === member);
      if (req !== undefined) return { traitName, req };
    }
    return undefined;
  }

  /**
   * The trait whose receiverless member `member` the concrete type
   * implements: the reverse probe the concrete-type refusal walks. Only the
   * traits the type carries an impl of answer — a member name the type's
   * impls never provide keeps the ordinary voices.
   */
  receiverlessMemberProviderInTraits(concrete: RhoType, member: string): { traitName: string; req: TraitMethodSig } | undefined {
    for (const [traitName, traitDecl] of this.traits) {
      const req = traitDecl.methods.find((m) => m.name === member);
      if (req === undefined || req.params[0]?.isSelf === true) continue;
      if (this.hasTraitImpl(traitName, concrete)) return { traitName, req };
    }
    return undefined;
  }

  /** The resolution half of the receiverless call: argument checks, the
   * generic-call record, the member's answer type. */
  resolveRegisteredReceiverlessCall(
    expr: CallExpr,
    path: PathExpr,
    head: string,
    provider: { traitName: string; req: TraitMethodSig },
    mangled: string,
  ): RhoType {
    const sig = this.functions.get(mangled)!;
    if (expr.args.length !== sig.params.length) {
      this.error(
        `member '${provider.traitName}.${provider.req.name}' takes ${sig.params.length} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0231",
      );
    }
    const count = Math.min(expr.args.length, sig.params.length);
    for (let i = 0; i < count; i++) {
      const param = sig.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of '${provider.req.name}'`, expr.args[i]!);
    }
    for (let i = count; i < expr.args.length; i++) {
      this.checkExpr(expr.args[i]!, undefined);
    }
    this.requireCapabilities(sig.name, `${head}.${provider.req.name}`, expr.callee.span, sig);
    this.genericCalls.set(expr, mangled);
    this.recordSliceCallResult(expr, sig, expr.args);
    return sig.returnType;
  }

  /**
   * The receiverless member call through a type parameter: the provider walk,
   * then the resolution — the concrete registration, the concrete
   * own-parameter template, or the impl template over the instance's base
   * (the candidate gate riding the lookup where the block bounds the type's
   * parameters). The shapes the spelling cannot carry refuse with their own
   * voices; an unprovided member refuses with the bound voice.
   */
  checkReceiverlessMemberThroughParam(
    expr: CallExpr,
    path: PathExpr,
    head: string,
    member: string,
    concrete: RhoType,
    providerTraits?: string[],
  ): RhoType | undefined {
    const provider =
      providerTraits !== undefined
        ? this.memberProviderInTraits(providerTraits, member)
        : this.boundMemberProvider(head, member);
    if (provider === undefined) {
      // The FromJson conversion keeps its own path (its member carries
      // parameters, and the conversion's resolution is the json surface's
      // own registry); every other member answers the bound voice — the
      // honest refusal a type parameter's head earns, never the enum
      // constructor's `unknown enum 'T'`.
      if (member === "fromJson") return undefined;
      const knownProvider = this.receiverlessMemberProviderAnywhere(member);
      const hint =
        knownProvider !== undefined && !this.activeBounds?.some((b) => b.param === head && b.traits.some((t) => t.name === knownProvider))
          ? ` — '${member}' is a member of trait '${knownProvider}': add ': ${knownProvider}' to '${head}'`
          : "";
      this.error(
        providerTraits !== undefined
          ? `no bound of associated type '${providerTraits.length > 0 ? path.segments[1]! : head}' provides '${member}'; a member of a projection reads the bounds the associated type's declaration carries`
          : `type parameter '${head}' has no bound providing '${member}'; a member of a type parameter must come from one of its trait bounds${hint}`,
        expr.callee.span,
        "E0231",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    if (provider.req.params[0]?.isSelf === true) {
      if (member === "fromJson") return undefined;
      this.error(
        `member '${member}' of trait '${provider.traitName}' takes a receiver — spell the call on a value of the type ('v.${member}(...)'), never through the type parameter`,
        expr.callee.span,
        "E0231",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    if ((provider.req.typeParams?.length ?? 0) === 0) {
      // A concrete requirement: the impl's registered member answers — a
      // concrete impl's registration, else the template over the instance's
      // base materialized per instance (the candidate gate rides the
      // lookup, so a bounded block's member resolves only where the
      // instance's argument carries the bounds).
      const tName = typeName(concrete);
      const registered = this.receiverlessMembers.get(tName)?.get(member);
      if (registered !== undefined) {
        return this.resolveRegisteredReceiverlessCall(expr, path, head, provider, registered.mangled);
      }
      const materialized = this.materializeTemplateReceiverlessMember(expr, head, concrete, provider, member);
      if (materialized !== undefined) return materialized;
      // The bound holds (the instantiation's check verified it) but no
      // member registered: the impl side refused its own spelling (the root
      // cause is on the tape) or the provider trait is the compiler's —
      // either way this site stays silent, one report per root cause.
      return undefined;
    }
    // A requirement with its own type parameters: the impl's member joined
    // the per-call-site template table — the concrete impl's registration
    // for a concrete target, else the template over the base. The call
    // infers the own parameters from the arguments, no receiver anywhere.
    const tName = typeName(concrete);
    const ownTemplate = this.traitGenericMethods.get(tName)?.get(member);
    if (ownTemplate !== undefined && ownTemplate.traitName === provider.traitName) {
      return this.materializeReceiverlessMemberCall(
        expr, head, concrete, provider.traitName, ownTemplate.decl, provider.req,
        [], new Map(), [], `impl ${provider.traitName} for ${tName}`,
      );
    }
    const def = concrete.kind === "struct" || concrete.kind === "enum" ? concrete.def : undefined;
    const base = def?.genericBase;
    if (base !== undefined) {
      // Coherence admits several impls of one trait for one head (their
      // Rhs bindings differ); the receiverless member materializes from the
      // first template whose bounds the instance's arguments carry — the
      // same gate hasTraitImpl walks, one candidate per binding.
      const templates = this.genericTraitImpls.get(base)?.get(provider.traitName) ?? [];
      const template = templates.find(
        (t) =>
          t.typeParamBounds === undefined || t.typeParamBounds.length === 0 ||
          this.boundsCarriedByArgs(t.typeParamBounds, def?.typeArgs ?? [], this.genericParamsOf(base)),
      );
      if (
        template !== undefined
      ) {
        const tmplMethod = template.methods.find((m) => m.name === member);
        if (tmplMethod !== undefined && (tmplMethod.typeParams?.length ?? 0) > 0) {
          const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
          const instanceArgs = def?.typeArgs;
          if (genericDecl?.typeParams !== undefined && instanceArgs !== undefined) {
            const ownerBindings = new Map<string, RhoType>();
            genericDecl.typeParams.forEach((param, i) => ownerBindings.set(param, instanceArgs[i]!));
            const ownerMerged = [
              ...(genericDecl.typeParamBounds ?? []),
              ...(template.typeParamBounds ?? []),
            ];
            return this.materializeReceiverlessMemberCall(
              expr, head, concrete, provider.traitName, tmplMethod, provider.req,
              genericDecl.typeParams, ownerBindings, ownerMerged,
              `impl ${provider.traitName} for ${base}[${genericDecl.typeParams.join(", ")}]`,
            );
          }
        }
      }
    }
    return undefined;
  }

  /** The trait whose receiverless member `member` exists anywhere in the
   * trait table — the hint the unprovided-member refusal names. */
  receiverlessMemberProviderAnywhere(member: string): string | undefined {
    const found: string[] = [];
    for (const [traitName, traitDecl] of this.traits) {
      const req = traitDecl.methods.find((m) => m.name === member);
      if (req !== undefined && req.params[0]?.isSelf !== true) found.push(traitName);
    }
    return found.length === 1 ? found[0] : undefined;
  }

  /**
   * Materialize a concrete (no own parameters) receiverless member of a
   * generic trait impl template for the instance, when the template declares
   * it and the instance carries the block's bounds. The member clones under
   * the instance's bindings like every template member, registers under the
   * instance's mangled key, and the call records the generic-call surface.
   */
  materializeTemplateReceiverlessMember(
    expr: CallExpr,
    head: string,
    concrete: RhoType,
    provider: { traitName: string; req: TraitMethodSig },
    member: string,
  ): RhoType | undefined {
    const def = concrete.kind === "struct" || concrete.kind === "enum" ? concrete.def : undefined;
    const base = def?.genericBase;
    if (base === undefined) return undefined;
    const args = def?.typeArgs;
    if (args === undefined) return undefined;
    // Coherence admits several impls of one trait for one head (their Rhs
    // bindings differ); the concrete receiverless member materializes from
    // the first template declaring it whose bounds the instance's
    // arguments carry.
    const candidates = this.genericTraitImpls.get(base)?.get(provider.traitName) ?? [];
    const template = candidates.find((t) => t.methods.some((m) => m.name === member));
    if (template === undefined) return undefined;
    const method = template.methods.find((m) => m.name === member);
    if (method === undefined || (method.typeParams?.length ?? 0) > 0) return undefined;
    // The candidate gate: a bounded template's members resolve only where
    // the instance's type argument carries the block's bounds (the same
    // gate hasTraitImpl walks).
    const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
    if (
      genericDecl === undefined ||
      genericDecl.typeParams === undefined ||
      (template.typeParamBounds !== undefined &&
        template.typeParamBounds.length > 0 &&
        !this.boundsCarriedByArgs(template.typeParamBounds, args, genericDecl.typeParams))
    ) {
      return undefined;
    }
    const ownerBindings = new Map<string, RhoType>();
    genericDecl.typeParams.forEach((param, i) => ownerBindings.set(param, args[i]!));
    const ownerMerged = [
      ...(genericDecl.typeParamBounds ?? []),
      ...(template.typeParamBounds ?? []),
    ];
    return this.materializeReceiverlessMemberCall(
      expr, head, concrete, provider.traitName, method, provider.req,
      genericDecl.typeParams, ownerBindings, ownerMerged,
      `impl ${provider.traitName} for ${base}[${genericDecl.typeParams.join(", ")}]`,
    );
  }

  /**
   * `T.fromJson(v)` — the FromJson conversion spelled through the type
   * parameter it is bound to (`json.parseAs[T]`'s body is the intended
   * writer). undefined unless the head is exactly this instance's type
   * parameter name and the tail is the trait's method: every other
   * two-segment path keeps its enum-constructor resolution. The registered
   * conversion (a user impl, else the compiler-provided form) lowers as a
   * direct call through the generic-call surface.
   */
  tryCheckFromJsonAssocCall(expr: CallExpr, path: PathExpr, _expected: RhoType | undefined): RhoType | undefined {
    const prop = this.fromJsonTraitInfo();
    if (prop === undefined) return undefined;
    const head = path.segments[0]!;
    const concrete = this.typeBindings?.get(head);
    if (concrete === undefined || concrete.kind === "error") return undefined;
    if (path.segments[1] !== "fromJson") return undefined;
    if (expr.args.length !== 1) {
      this.error(
        `the FromJson conversion takes exactly one argument — write '${head}::fromJson(tree)' with the parsed Json value`,
        expr.span,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    let mangled = this.fromJsonImpls.get(typeName(concrete));
    if (mangled === undefined) {
      mangled = this.ensureFromJsonDefault(concrete, expr.callee.span)?.name ?? undefined;
    }
    if (mangled === undefined) {
      this.error(
        `'${typeName(concrete)}' has no FromJson impl to call: write 'impl ${prop.name} for ${typeName(concrete)}' or take the compiler-provided form (every member type must decode)`,
        expr.callee.span,
        "E0231",
      );
      this.checkExpr(expr.args[0]!, undefined);
      return { kind: "error" };
    }
    const sig = this.functions.get(mangled)!;
    const argType = this.checkExpr(expr.args[0]!, sig.params[0]!.type);
    this.unify(argType, sig.params[0]!.type, expr.args[0]!.span, `argument 1 of '${head}::fromJson'`, expr.args[0]!);
    this.genericCalls.set(expr, mangled);
    return sig.returnType;
  }

  /**
   * The plain call's arity message. A callee with trailing defaults accepts
   * a range of argument counts (everything before the first default is
   * required), so the message names the range and the omission law instead
   * of a single expected count.
   */
  plainCallArityMessage(name: string, sig: FnSignature, found: number): string {
    const decl = this.fnDecls.get(name);
    const firstDefault =
      decl !== undefined && decl.params.length === sig.params.length
        ? decl.params.findIndex((p) => p.defaultValue !== undefined)
        : -1;
    if (firstDefault < 0) {
      return `function '${name}' expects ${sig.params.length} argument(s), found ${found}`;
    }
    return `function '${name}' expects between ${firstDefault} and ${sig.params.length} argument(s), found ${found} — the trailing parameters with '= expr' defaults may be omitted`;
  }

};
}
