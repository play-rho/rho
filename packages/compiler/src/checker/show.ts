// The type checker, Show resolution and the synthesized Show printer declarations — Checker members moved verbatim from checker.ts.

import {
  BinaryExpr,
  BlockExpr,
  CallExpr,
  DynTypeExpr,
  Expr,
  FieldExpr,
  FnDecl,
  ForStmt,
  IdentExpr,
  IdentPat,
  IfExpr,
  IntLitExpr,
  InterpPart,
  InterpStringExpr,
  LetStmt,
  MatchArm,
  MatchExpr,
  Param,
  Pattern,
  Stmt,
  StringLitExpr,
  TypeExpr,
  VariantPat,
} from "../ast.js";
import { Span } from "../span.js";
import {
  ArrayType,
  EnumType,
  FixArrayType,
  FnSignature,
  MapType,
  RhoType,
  SetType,
  StructType,
  typeName, EnumDef } from "../types.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { resultMainShape } from "./coverage.js";
import { ShowCallSite } from "./records.js";
import {
  SHOW_QUOTE_FN,
  buildQuoteFnDecl,
  hexDigitExpr,
  showAppend,
  showByteAsI32,
  showLetMut,
  showPieceInterp,
  showPrinterFn,
  showPrinterWithBody,
  showZeroSpan,
} from "./synth.js";

export function WithShow<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The type's Show-eligibility, as the name a diagnostic quotes it by —
   * or undefined when implementing `Show` for it is not a thing. The
   * eligible set: every named or container type (struct, enum, tuple,
   * Array, Map, Set, Bytes — an Option/Result instance is an enum).
   * `unit`, `V128`, `Weak[...]`, function types and trait objects keep
   * their own wording: a weak reference has no object to print, V128 is the
   * SIMD primitive, and a trait object of another trait carries that
   * trait's contract, not Show's.
   */
  showableTypeName(type: RhoType): string | undefined {
    switch (type.kind) {
      case "struct":
      case "enum":
      case "array":
      case "map":
      case "set":
      case "bytes":
        return typeName(type);
      default:
        return undefined;
    }
  }

  /**
   * Resolve the Show dispatch that renders `type` as text, or undefined when
   * the type carries no Show. The lookup mirrors `resolveOperatorImpl`:
   * concrete impls through the method table (a user `impl Show for P`, or a
   * printer materialized here earlier), generic impls instantiated per
   * instantiation, and a `dyn Show` receiver dispatched through its vtable.
   * The method must belong to the trait — an inherent `fn show` without
   * `impl Show for T` satisfies a `.show()` call but not the print gates,
   * because the printing contract is the trait (the operator traits'
   * precedent).
   */
  resolveShow(type: RhoType, span: Span): ShowCallSite | undefined {
    if (type.kind === "dyn") {
      if (type.traitName !== "Show") return undefined;
      const traitDecl = this.traits.get("Show");
      if (traitDecl === undefined) return undefined;
      return { kind: "dyn", methodIndex: traitDecl.methods.findIndex((m) => m.name === "show") };
    }
    const tName = typeName(type);
    let sig = this.methods.get(tName)?.get("show");
    if (
      sig === undefined &&
      (type.kind === "struct" ||
        type.kind === "enum" ||
        type.kind === "array" ||
        type.kind === "map" ||
        type.kind === "set" ||
        type.kind === "bytes" ||
        (type.kind === "handle" && type.def.dynamic === true))
    ) {
      if (type.kind === "struct" || type.kind === "enum") {
        sig = this.instantiateGenericTraitMethod(type, "show", span, "Show");
      }
      // No user impl anywhere: the compiler-provided default printer is the
      // impl, synthesized on demand (reachability — see ensureShowDefault).
      if (sig === undefined) {
        sig = this.ensureShowDefault(type, span);
      }
    }
    if (sig === undefined || sig.traitName !== "Show") return undefined;
    return { kind: "fn", name: sig.name };
  }

  /**
   * Whether `type` can carry a compiler-provided Show printer: every field
   * (or payload, or element) printable, recursing through composites. The
   * `visiting` set breaks self-referential shapes (`struct Node { next:
   * Option[Node] }`): a type already being decided counts as printable, and
   * the printer synthesized for it resolves its nested needs by name —
   * runtime cycles are the call-depth trap's business, not the checker's.
   * A type with no impl and an unprintable member (`weak`, `V128`, `unit`,
   * a function value, a foreign trait object) has no default: the print
   * gates refuse it and name Show.
   */
  canShow(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return type.name !== "unit" && type.name !== "v128";
    if (type.kind === "dyn") return type.traitName === "Show";
    if (type.kind === "weak" || type.kind === "fn" || type.kind === "error") return false;
    // An opaque handle prints no tree (item 80): the id is the host's, not
    // the value's face — the print gates refuse and name Show. The ONE
    // exception is the builtin `dynamic` (item 132): its Show face is the
    // value's JSON form (the `json()` door's spelling), so a dynamic
    // prints where every declared handle stays refused.
    if (type.kind === "handle") return type.def.dynamic === true;
    if (type.kind === "bytes") return true; // the hex printer needs no condition
    if (type.kind === "array") return this.canShow(type.elem, visiting);
    if (type.kind === "map") return this.canShow(type.key, visiting) && this.canShow(type.val, visiting);
    if (type.kind === "set") return this.canShow(type.elem, visiting);
    const impl = this.methods.get(typeName(type))?.get("show");
    if (impl !== undefined && impl.traitName === "Show") return true;
    const base = (type.def as { genericBase?: string }).genericBase;
    if (base !== undefined && this.genericTraitImpls.get(base)?.has("Show")) return true;
    const tName = typeName(type);
    if (visiting.has(tName)) return true; // break the recursion; bodies resolve by name
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      // A fixed array prints when its element does (the recursion rides the
      // element's own printer, synthesized on demand like any other).
      if (type.def.fixArray !== undefined) {
        ok = this.canShow(type.def.fixArray.elem, visiting);
      } else {
        ok = type.def.fields.every((f) => this.canShow(f.type, visiting));
      }
    } else {
      ok = (type.def as EnumDef).variants.every((v) => v.payloads.every((p) => this.canShow(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The compiler-provided Show impl for `type`, synthesized on demand: the
   * printer exists only once the program needs it (a print/interpolation
   * site, a `T: Show` bound, a `dyn Show` cast, a `.show()` call), so a
   * module that never prints a type pays nothing for it (the size law). The
   * synthesized `T__show` registers exactly where a user impl registers —
   * the method table, the trait-impl registry (so `T: Show` bounds and
   * `dyn Show` casts see it), the function order (the lowerer lowers it
   * like any user fn) — and its body is ordinary checked rho, so a user
   * impl declared before the site simply wins (the registration is
   * idempotent and the user impl gets there first). A generic type's
   * printer is synthesized per concrete instantiation, its body written in
   * the instantiation's own types — the monomorphization pass's shape.
   *
   * Returns undefined (no default) for every non-named shape, for shapes
   * with an unprintable member, and past the runaway name guard.
   */
  ensureShowDefault(type: RhoType, span: Span): FnSignature | undefined {
    if (
      type.kind !== "struct" &&
      type.kind !== "enum" &&
      type.kind !== "array" &&
      type.kind !== "map" &&
      type.kind !== "set" &&
      type.kind !== "bytes" &&
      !(type.kind === "handle" && type.def.dynamic === true)
    ) {
      return undefined;
    }
    const tName = typeName(type);
    const mangled = `${tName}__show`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canShow(type, new Set())) return undefined;

    const decl = this.buildShowDecl(type);
    if (decl === undefined) return undefined;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params: [{ name: "self", type, nameSpan: decl.nameSpan }],
      returnType: this.ctx.string,
      declSpan: decl.span,
    };
    sig.traitName = "Show";
    // Register everywhere a user impl registers, BEFORE the body is queued:
    // the body's own pieces may need this very printer back (recursion).
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("show", sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get("Show") ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set("Show", byType);
    this.showDefaults.add(tName);
    this.pendingInstances.push({
      mangled,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * The fixed-array `.show()` call, resolved where a method call resolves.
   * A user `impl Show for [T; N]` cannot exist — the printed spelling
   * reaches no impl header — so the compiler-provided printer is the only
   * impl, synthesized on demand when the element carries Show (the
   * eligibility law refuses heap elements, so the printer's recursion
   * terminates). The call registers in `methodCalls` exactly where a user
   * method call registers: the receiver is the array value itself (the
   * flattened members), the printer's `self` parameter exactly.
   */
  fixArrayShowCall(recvType: RhoType, expr: CallExpr, callee: FieldExpr): RhoType {
    const sig = this.ensureShowDefault(recvType, callee.fieldSpan);
    if (sig === undefined) {
      this.error(
        `cannot put a value of type '${typeName(recvType)}' in a string; implement 'Show' (fn show(self) -> string) to print it`,
        callee.fieldSpan,
      );
      return { kind: "error" };
    }
    this.methodCalls.set(expr, sig.name);
    return this.ctx.string;
  }

  /**
   * The Result-main epilogue's Show reachability: when `main` returns a
   * `Result[T, E]` whose error type carries a Show printer, resolve (or
   * materialize) it and record the function's name in `mainErrShow`, so the
   * failure line renders the payload exactly the way `print` renders the
   * same value. Resolution mirrors a `.show()` call on E — a user impl wins,
   * a generic trait impl materializes per the concrete type, and only then
   * does the compiler-provided default synthesize — run at the end of
   * checking, after every user impl has registered, so declaration order
   * never matters. Scalar/string error types need no printer, and an enum
   * whose members cannot render (no default, no impl) keeps `mainErrShow`
   * unset: the epilogue falls back to the matched variant's name. Called by
   * `checkModule` after the body checks, like `processPendingInstances`.
   */
  ensureMainErrShow(): void {
    const sig = this.functions.get("main");
    if (sig === undefined) return;
    const shape = resultMainShape(sig.returnType);
    if (shape === undefined) return;
    const errType = shape[1]!;
    if (
      errType.kind !== "enum" &&
      errType.kind !== "struct" &&
      errType.kind !== "array" &&
      errType.kind !== "map" &&
      errType.kind !== "set" &&
      errType.kind !== "bytes"
    ) {
      return;
    }
    const tName = typeName(errType);
    let show = this.methods.get(tName)?.get("show");
    if (show === undefined && (errType.kind === "struct" || errType.kind === "enum")) {
      show =
        this.instantiateGenericMethod(errType, "show", sig.nameSpan) ??
        this.instantiateGenericTraitMethod(errType, "show", sig.nameSpan, "Show");
    }
    if (show === undefined) show = this.ensureShowDefault(errType, sig.nameSpan);
    this.mainErrShow = show?.name;
  }

  /** The `self: T` parameter expression of a synthesized printer. */
  showSelfParam(type: RhoType): Param {
    return {
      name: "self",
      nameSpan: showZeroSpan(),
      type: this.typeExprFor(type),
      isSelf: true,
      span: showZeroSpan(),
    };
  }

  /**
   * The writable type expression that resolves to `type`. Only the shapes a
   * printer's parameter may carry appear here (primitives, named types,
   * their builtin containers, tuples, `dyn Show`); anything else never
   * reaches a synthesized signature.
   */
  typeExprFor(type: RhoType): TypeExpr {
    const z = showZeroSpan();
    switch (type.kind) {
      case "prim":
        return { kind: "NamedType", name: type.name === "v128" ? "V128" : type.name, typeArgs: [], span: z };
      case "bytes":
        return { kind: "NamedType", name: "Bytes", typeArgs: [], span: z };
      case "struct": {
        // A fixed array spells the [T; N] type syntax itself — the
        // parameter's writable type expression (the length is part of the
        // type, exactly as the source spells it).
        if (type.def.fixArray !== undefined) {
          const fa = type.def.fixArray;
          return { kind: "ArrayTypeExpr", elem: this.typeExprFor(fa.elem), lengthText: String(fa.n), length: fa.n, span: z };
        }
        // A tuple has no writable name: its parameter spells the tuple type
        // itself, element expressions in field order.
        if (type.def.isTuple) {
          return { kind: "TupleTypeExpr", elems: type.def.fields.map((f) => this.typeExprFor(f.type)), span: z };
        }
        return { kind: "NamedType", name: type.def.name, typeArgs: [], span: z };
      }
      case "enum": {
        const base = type.def.genericBase;
        if (base !== undefined) {
          return {
            kind: "NamedType",
            name: base,
            typeArgs: (type.def.typeArgs ?? []).map((a) => this.typeExprFor(a)),
            span: z,
          };
        }
        return { kind: "NamedType", name: type.def.name, typeArgs: [], span: z };
      }
      case "array":
        return { kind: "NamedType", name: "Array", typeArgs: [this.typeExprFor(type.elem)], span: z };
      case "map":
        return {
          kind: "NamedType",
          name: "Map",
          typeArgs: [this.typeExprFor(type.key), this.typeExprFor(type.val)],
          span: z,
        };
      case "set":
        return { kind: "NamedType", name: "Set", typeArgs: [this.typeExprFor(type.elem)], span: z };
      case "weak":
        return { kind: "NamedType", name: "Weak", typeArgs: [this.typeExprFor(type.inner)], span: z };
      case "dyn":
        return { kind: "DynTypeExpr", name: type.traitName, span: z };
      default:
        return { kind: "ErrorType", span: z };
    }
  }

  /**
   * The name of the shared string-quoting helper, registering it on first
   * use: `show$quote` takes a string and returns its QUOTED rendering — the
   * lexer's escapes — so a string nested inside a printed composite is
   * unambiguous against the string printed directly (the raw-direct vs
   * quoted-nested law). The name is unspellable in rho source (`$` is not
   * an identifier character), so the helper is reachable only from
   * synthesized bodies and stays compiler-internal.
   */
  ensureQuoteFnName(): string {
    const existing = this.functions.get(SHOW_QUOTE_FN);
    if (existing !== undefined) return SHOW_QUOTE_FN;
    const decl = buildQuoteFnDecl();
    const sig: FnSignature = {
      name: SHOW_QUOTE_FN,
      nameSpan: decl.nameSpan,
      params: [{ name: "s", type: this.ctx.string, nameSpan: decl.nameSpan }],
      returnType: this.ctx.string,
      declSpan: decl.span,
    };
    this.functions.set(SHOW_QUOTE_FN, sig);
    this.fnDecls.set(SHOW_QUOTE_FN, decl);
    this.fnOrder.push(SHOW_QUOTE_FN);
    this.pendingInstances.push({
      mangled: SHOW_QUOTE_FN,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return SHOW_QUOTE_FN;
  }

  /**
   * The rendering of one member piece inside a synthesized printer: a
   * string rides the quoting helper (the nested law), a scalar rides the
   * interpolation's own fast path (raw), a `dyn Show` field rides the gate's
   * recorded vtable dispatch (raw piece, resolved later), and every other
   * composite renders through its `show` — resolved by the ordinary
   * method-call path once the body is checked (which materializes the
   * nested printer on demand).
   */
  showRenderPiece(expr: Expr, type: RhoType): Expr {
    if (type.kind === "prim" && type.name === "string") {
      return { kind: "CallExpr", callee: { kind: "IdentExpr", name: this.ensureQuoteFnName(), span: showZeroSpan() }, args: [expr], span: showZeroSpan() };
    }
    if (type.kind === "prim") return expr;
    if (type.kind === "dyn") return expr;
    return {
      kind: "CallExpr",
      callee: { kind: "FieldExpr", object: expr, field: "show", fieldSpan: showZeroSpan(), span: showZeroSpan() },
      args: [],
      span: showZeroSpan(),
    };
  }

  /**
   * The dynamic printer (item 132): one door call — the value's JSON form
   * is exactly what `json()` answers, so the printer is the thinnest body
   * the machinery synthesizes. The body is ordinary checked rho: the tail
   * call resolves through the dynamic surface and mints the door import
   * the first print site needs. The spelling's edges live host-side (the
   * declined values' bounded typeof form, the cycle's uncaptured
   * TypeError) — the printer sees one string or the raise.
   */
  buildDynamicShowDecl(selfType: RhoType): FnDecl {
    const z = showZeroSpan();
    const call: Expr = {
      kind: "CallExpr",
      callee: { kind: "FieldExpr", object: { kind: "IdentExpr", name: "self", span: z }, field: "json", fieldSpan: z, span: z },
      args: [],
      span: z,
    };
    return {
      kind: "FnDecl",
      isPub: false,
      name: "dynamic__show",
      nameSpan: z,
      params: [this.showSelfParam(selfType)],
      returnType: { kind: "NamedType", name: "string", typeArgs: [], span: z },
      body: { kind: "BlockExpr", stmts: [], tail: call, span: z },
      span: z,
    };
  }

  /** The synthesized printer declaration for one struct or enum type. */
  buildShowDecl(type: RhoType): FnDecl | undefined {
    switch (type.kind) {
      case "enum":
        return this.buildEnumShowDecl(type);
      case "handle":
        return type.def.dynamic === true ? this.buildDynamicShowDecl(type) : undefined;
      case "struct": {
        if (type.def.fixArray !== undefined) {
          return this.buildFixArrayShowDecl(type as FixArrayType);
        }
        return this.buildStructShowDecl(type);
      }
      case "array":
        return this.buildArrayShowDecl(type);
      case "map":
        return this.buildMapShowDecl(type);
      case "set":
        return this.buildSetShowDecl(type);
      case "bytes":
        return this.buildBytesShowDecl(type);
      default:
        return undefined;
    }
  }

  /**
   * A fixed-array printer: `[1, 2, 3]` — elements in array order, `", "`
   * between, each rendered by the member piece rules (scalars raw, composites
   * through their own printers). The loop is the by-index `for i, v in self`
   * lowering — the printer's parameter is the array value itself, so the
   * dispatch (or the snapshot read, past the dispatch budget) rides the same
   * machinery any user loop over a fixed array rides; the empty bracket pair
   * cannot occur (`[T; 0]` is refused at the type law).
   */
  buildFixArrayShowDecl(type: FixArrayType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const loop = this.showSeparatorLoop(self, "i", "v", () =>
      this.showRenderPiece({ kind: "IdentExpr", name: "v", span: showZeroSpan() }, type.def.fixArray.elem),
    );
    return showPrinterWithBody(`${typeName(type)}__show`, this.showSelfParam(type), [
      showLetMut("out", "["),
      loop,
      showAppend("out", "]"),
    ]);
  }

  /**
   * An Array printer: `[1, 2, 3]` — elements in array order, `", "` between,
   * each rendered by the member piece rules (strings quoted, composites
   * through their own printers). The loop rides the ordinary `for i, v in`
   * lowering; the empty array's zero iterations leave `[]`.
   */
  buildArrayShowDecl(type: ArrayType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const loop = this.showSeparatorLoop(self, "i", "v", () =>
      this.showRenderPiece({ kind: "IdentExpr", name: "v", span: showZeroSpan() }, type.elem),
    );
    return showPrinterWithBody(`${typeName(type)}__show`, this.showSelfParam(type), [
      showLetMut("out", "["),
      loop,
      showAppend("out", "]"),
    ]);
  }

  /**
   * A Map printer: `{"rho": 4, "b": 2}` — one `k: v` pair per entry, `","`
   * between, in LOOP ORDER: the hash-table slot order the `for kv in map`
   * lowering materializes (the same snapshot order `keys()` has). Stated,
   * not sorted — the print of a map reflects the table's history, and the
   * law is the documentation, not a reordering.
   */
  buildMapShowDecl(type: MapType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const kv: Expr = { kind: "IdentExpr", name: "kv", span: showZeroSpan() };
    const keyPiece = this.showRenderPiece(
      { kind: "FieldExpr", object: kv, field: "0", fieldSpan: showZeroSpan(), span: showZeroSpan() },
      type.key,
    );
    const valPiece = this.showRenderPiece(
      { kind: "FieldExpr", object: kv, field: "1", fieldSpan: showZeroSpan(), span: showZeroSpan() },
      type.val,
    );
    const loop: Stmt = {
      kind: "ForStmt",
      name: "kv",
      nameSpan: showZeroSpan(),
      indexName: "i",
      indexNameSpan: showZeroSpan(),
      iterable: { kind: "expr", expr: self },
      body: {
        kind: "BlockExpr",
        stmts: [
          this.showSeparatorGuard(),
          showAppend("out", showPieceInterp(keyPiece)),
          showAppend("out", ": "),
          showAppend("out", showPieceInterp(valPiece)),
        ],
        span: showZeroSpan(),
      },
      span: showZeroSpan(),
    };
    return showPrinterWithBody(`${typeName(type)}__show`, this.showSelfParam(type), [
      showLetMut("out", "{"),
      loop,
      showAppend("out", "}"),
    ]);
  }

  /**
   * A Set printer: `{1, 2, 3}` — elements in loop order (the snapshot the
   * `for v in set` lowering materializes at loop entry), `", "` between.
   * An empty set prints `{}` — the same braces a map literal spells, and
   * faithful to the set literal's own shape.
   */
  buildSetShowDecl(type: SetType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const loop = this.showSeparatorLoop(self, "i", "v", () =>
      this.showRenderPiece({ kind: "IdentExpr", name: "v", span: showZeroSpan() }, type.elem),
    );
    return showPrinterWithBody(`${typeName(type)}__show`, this.showSelfParam(type), [
      showLetMut("out", "{"),
      loop,
      showAppend("out", "}"),
    ]);
  }

  /**
   * The Bytes printer: `0x` plus lowercase hex, two digits per byte. A
   * buffer is its bytes — there is no payload shape to disguise, so the
   * rendering is the hex itself, self-identifying by the prefix (an empty
   * buffer prints `0x`).
   */
  buildBytesShowDecl(type: RhoType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const loop: Stmt = {
      kind: "ForStmt",
      name: "b",
      nameSpan: showZeroSpan(),
      iterable: { kind: "expr", expr: self },
      body: {
        kind: "BlockExpr",
        stmts: [
          { kind: "LetStmt", isMut: false, name: "c", nameSpan: showZeroSpan(), init: showByteAsI32({ kind: "IdentExpr", name: "b", span: showZeroSpan() }), span: showZeroSpan() },
          showAppend("out", hexDigitExpr({ kind: "IdentExpr", name: "c", span: showZeroSpan() }, 4)),
          showAppend("out", hexDigitExpr({ kind: "IdentExpr", name: "c", span: showZeroSpan() }, 0)),
        ],
        span: showZeroSpan(),
      },
      span: showZeroSpan(),
    };
    return showPrinterWithBody("Bytes__show", this.showSelfParam(type), [
      showLetMut("out", "0x"),
      loop,
    ]);
  }

  /**
   * Shared loop of the array/set printers: `for i, v in self { if i > 0 {
   * out += ", "; } out += PIECE; }` — the index drives the separator.
   */
  showSeparatorLoop(
    self: Expr,
    index: string,
    value: string,
    piece: () => Expr,
  ): Stmt {
    return {
      kind: "ForStmt",
      name: value,
      nameSpan: showZeroSpan(),
      indexName: index,
      indexNameSpan: showZeroSpan(),
      iterable: { kind: "expr", expr: self },
      body: {
        kind: "BlockExpr",
        stmts: [
          this.showSeparatorGuard(),
          showAppend("out", showPieceInterp(piece())),
        ],
        span: showZeroSpan(),
      },
      span: showZeroSpan(),
    };
  }

  /** The `if i > 0 { out += ", "; }` statement the container loops share. */
  showSeparatorGuard(): Stmt {
    const z = showZeroSpan();
    const i: Expr = { kind: "IdentExpr", name: "i", span: z };
    return {
      kind: "ExprStmt",
      expr: {
        kind: "IfExpr",
        cond: { kind: "BinaryExpr", op: ">", left: i, right: { kind: "IntLitExpr", raw: "0", value: 0n, span: z }, span: z },
        thenBranch: {
          kind: "BlockExpr",
          stmts: [showAppend("out", ", ")],
          span: z,
        },
        span: z,
      },
      hasSemi: false,
      span: z,
    };
  }

  /**
   * A struct (or tuple) printer, in source shape: `P { x: 1, y: 2 }` —
   * declaration field order, `", "` between members, `": "` after each
   * field name; tuples spell `("wasm", 3)`; an empty struct spells `P {}`.
   */
  buildStructShowDecl(type: StructType): FnDecl {
    const fields = type.def.fields;
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    let tail: Expr;
    if (fields.length === 0) {
      tail = { kind: "StringLitExpr", value: `${type.def.isTuple ? "()" : `${type.def.name} {}`}`, span: showZeroSpan() };
    } else {
      const parts: InterpPart[] = [];
      parts.push({ kind: "text", value: type.def.isTuple ? "(" : `${type.def.name} { ` });
      fields.forEach((field, i) => {
        if (i > 0) parts.push({ kind: "text", value: ", " });
        if (!type.def.isTuple) parts.push({ kind: "text", value: `${field.name}: ` });
        parts.push({ kind: "expr", expr: this.showRenderPiece({ kind: "FieldExpr", object: self, field: field.name, fieldSpan: showZeroSpan(), span: showZeroSpan() }, field.type) });
      });
      parts.push({ kind: "text", value: type.def.isTuple ? ")" : " }" });
      tail = { kind: "InterpStringExpr", parts, span: showZeroSpan() };
    }
    return showPrinterFn(`${type.def.name}__show`, this.showSelfParam(type), tail);
  }

  /**
   * An enum printer, in source shape: each variant spells its constructor —
   * payloadless variants bare (`Tip`), payload ones parenthesized
   * (`Fork(Tip, 20, Tip)`) — dispatched by a match over `self`.
   */
  buildEnumShowDecl(type: EnumType): FnDecl {
    const def = type.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern: Pattern = {
        kind: "VariantPat",
        enumName: base,
        variantName: variant.name,
        fields: variant.payloads.map((_p, pi) => ({ kind: "IdentPat", name: `a${pi}`, span: showZeroSpan() }) as Pattern),
        hasParens: variant.payloads.length > 0,
        span: showZeroSpan(),
      };
      let body: Expr;
      if (variant.payloads.length === 0) {
        body = { kind: "StringLitExpr", value: variant.name, span: showZeroSpan() };
      } else {
        const parts: InterpPart[] = [{ kind: "text", value: `${variant.name}(` }];
        variant.payloads.forEach((p, pi) => {
          if (pi > 0) parts.push({ kind: "text", value: ", " });
          parts.push({ kind: "expr", expr: this.showRenderPiece({ kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() }, p) });
        });
        parts.push({ kind: "text", value: ")" });
        body = { kind: "InterpStringExpr", parts, span: showZeroSpan() };
      }
      return { pattern, body, span: showZeroSpan() };
    });
    const tail: Expr = {
      kind: "MatchExpr",
      scrutinee: { kind: "IdentExpr", name: "self", span: showZeroSpan() },
      arms,
      span: showZeroSpan(),
    };
    return showPrinterFn(`${def.name}__show`, this.showSelfParam(type), tail);
  }

};
}
