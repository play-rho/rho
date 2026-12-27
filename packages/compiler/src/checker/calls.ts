// The type checker, the plain-call dispatcher and overload-independent call resolution.

import {
  ConstArgTypeExpr,
  IndexExpr,
  TypeExpr, CallExpr, Expr, FieldExpr, IdentExpr, PathExpr } from "../ast.js";
import { mergeSpans, closestName, MAX_DIAGNOSTICS } from "../span.js";
import { statedRequires } from "../capabilities.js";
import { FnSignature, RhoType, typeName } from "../types.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { twoSegmentPathSpan } from "./naming-lints.js";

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
        // instantiation (E0300 before the instance is even queued). The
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
            "E0300",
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
          "E0224",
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
            "E0224",
          );
        } else if (this.consts.get(name) !== undefined) {
          this.error(
            `'${name}' is a constant, not a function — a constant is an inlined value and cannot be called`,
            expr.callee.span,
            "E0224",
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
          // instantiations, under their `__`-mangled names): E0303 names the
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
            "E0224",
            suggestion !== undefined
              ? { suggestion, data: { fix: "rename", name } }
              : { data: { fix: "rename", name } },
          );
        }
      } else {
        this.error("only calls to named functions, methods, or function values are supported", expr.callee.span, "E0224");
      }
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }

    // The stated #[requires] contract: a build whose features lack the
    // capability refuses the call here (E0300), naming capability and flag.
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
      this.error(this.plainCallArityMessage(name, sig, expr.args.length), expr.span, "E0224");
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
    const count = Math.min(allArgs.length, sig.params.length);
    for (let i = 0; i < count; i++) {
      const param = sig.params[i]!;
      const argType = this.checkExpr(allArgs[i]!, param.type);
      this.unify(argType, param.type, allArgs[i]!.span, `argument ${i + 1} of '${name}'`, allArgs[i]!);
    }
    for (let i = count; i < allArgs.length; i++) {
      this.checkExpr(allArgs[i]!, undefined);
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
        "E0224",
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
        "E0230",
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
