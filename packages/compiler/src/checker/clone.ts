// The type checker, the synthesized deep-copy Clone impls — Checker members on the Show/EqCmp precedent.

import { Expr, FnDecl, MatchArm, Pattern, Stmt, TypeExpr } from "../ast.js";
import { Span } from "../span.js";
import { DynType, EnumType, FnSignature, RhoType, StructDef, StructType, isSlice, typeName, EnumDef } from "../types.js";
import { Checker, CheckerCtor } from "./core.js";
import {
  jArm,
  jBlock,
  jField,
  jIdent,
  jIdentPat,
  jLetMut,
  jMatch,
  jMethod,
  jPath,
  jStmt,
  jVariantPat,
  showZeroSpan,
} from "./synth.js";

export function WithClone<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * Whether `type` carries the deep-copy law a `.clone()` call can
   * synthesize: a user `impl Clone` (registered, or — for a generic type —
   * declared over the generic base), or — with none — the member law itself,
   * every member copy-carrying in turn. The member law: every primitive
   * copies (a string's pointer moves with its retain — immutable, so
   * sharing IS a deep copy); `Bytes`, `Array`, `Map` and `Set` copy when
   * their contents do (a fresh container, the elements cloned); a heap
   * struct or enum copies when every field (or payload) does; a value
   * struct, fixed array or inline enum is an inline group of non-heap
   * members, so its member-wise copy is already deep; `Weak`, function
   * values, trait objects and slices never copy — the refusals name which.
   * The `visiting` set breaks self-referential shapes (`struct Node { next:
   * Option[Node] }`) exactly as `canEq`'s does: a type already being decided
   * counts as carrying the impl, and the body synthesized for it resolves
   * its nested needs by name — a runtime reference cycle needs a `Weak`
   * member, and `Weak` members refuse the walk outright, so a type this
   * walk accepts can never hold a value whose clone fails to terminate.
   */
  canClone(type: RhoType, visiting: Set<string>): boolean {
    switch (type.kind) {
      case "prim":
        return true;
      case "bytes":
        return true;
      case "array":
        return this.canClone(type.elem, visiting);
      case "map":
        return this.canClone(type.key, visiting) && this.canClone(type.val, visiting);
      case "set":
        return this.canClone(type.elem, visiting);
      case "weak":
      case "fn":
      case "dyn":
      case "error":
        return false;
      case "handle":
        // A handle is a capability (item 80): one id names one host object,
        // and a copy would name it twice — the Clone walk refuses, the
        // call site's wording says so.
        return false;
      case "struct":
      case "enum":
        break;
    }
    const tName = typeName(type);
    const impl = this.methods.get(tName)?.get("clone");
    if (impl !== undefined && impl.traitName === "Clone" && !this.cloneDefaults.has(tName)) return true;
    const base = (type.def as StructDef | EnumDef).genericBase;
    if (base !== undefined && this.genericTraitImpls.get(base)?.has("Clone")) return true;
    if (visiting.has(tName)) return true; // break the recursion; bodies resolve by name
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      if (type.def.slice !== undefined) {
        ok = false; // the view borrows a region it does not own; it has no copy
      } else if (type.def.fixArray !== undefined) {
        // A fixed array's elements are non-heap by the element law, so the
        // inline group's member-wise copy shares nothing.
        ok = true;
      } else {
        ok = type.def.fields.every((f) => this.canClone(f.type, visiting));
      }
    } else {
      ok = (type.def as EnumDef).variants.every((v) =>
        (v.payloads as RhoType[]).every((p) => this.canClone(p, visiting)),
      );
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The first member of `type` (a struct or enum the caller already knows is
   * not copy-carrying) whose type refuses the walk — the member a diagnostic
   * names. `member` is the field's name; for an enum payload it is the
   * owning variant's name (payloads have no names of their own). Fixed
   * arrays and slices are not member-named shapes: a fixed array's copy is
   * deep by the element law and a slice's placement law keeps both out of
   * every field list that reaches here.
   */
  firstCloneRefusal(
    type: StructType | EnumType,
  ): { member: string; memberType: RhoType; variant: boolean } | undefined {
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined || type.def.slice !== undefined) return undefined;
      for (const f of type.def.fields) {
        if (!this.canClone(f.type, new Set())) {
          return { member: f.name, memberType: f.type, variant: false };
        }
      }
      return undefined;
    }
    for (const v of type.def.variants) {
      for (const p of v.payloads) {
        if (!this.canClone(p, new Set())) {
          return { member: v.name, memberType: p, variant: true };
        }
      }
    }
    return undefined;
  }

  /**
   * The immediate law a refusing member type breaks — the parenthetical the
   * owner's refusal quotes after the member and its type.
   */
  cloneMemberLaw(t: RhoType): string {
    switch (t.kind) {
      case "fn":
        return "closures and function values never copy";
      case "weak":
        return "a weak reference never copies";
      case "dyn":
        return "a trait object is Clone only through a Clone supertrait, and no supertrait form exists yet";
      case "array":
      case "map":
      case "set":
        return "its elements do not all copy";
      default:
        return "its members do not all copy";
    }
  }

  /**
   * The pointed wording for a receiver whose type NEVER carries Clone — the
   * two the walk cannot even be attempted for and whose law is the value's
   * own, not a member's: a function value (the closure IS its environment,
   * shared by assignment) and a weak reference (a borrow count, not a
   * value). Slices answer here too: the view borrows a region it does not
   * own. Undefined for every other receiver — the synthesis path (or its
   * member-naming refusal) speaks for those.
   */
  cloneReceiverNote(recvType: RhoType): string | undefined {
    // The handle's own voice (item 084's sibling law): a handle is a
    // capability — the E0248 code, the wording naming the one-object law.
    if (recvType.kind === "handle") {
      return `an extern handle is a capability (E0248): the value names ONE host object (the host table releases its id when the last reference drops), so a copy would name it twice; pass the handle as-is, or copy the fields you need through the class's declared members`;
    }
    if (recvType.kind === "fn") {
      return "closures and function values never copy — the value is its environment, and assignment already shares it; write the closure you mean at the use site";
    }
    if (recvType.kind === "weak") {
      return "a weak reference never copies — it is a borrow count, not a value; 'upgrade()' to the strong Option and clone that";
    }
    if (isSlice(recvType)) {
      return "a slice is a borrowed view — three words over a region it does not own, never a copy; clone the owning Array/Bytes the view was sliced from";
    }
    return undefined;
  }

  /**
   * The refusal when the receiver's shape could synthesize a deep copy but a
   * member refuses the walk: the member named (the `firstCloneRefusal`
   * walk), its law quoted, and the item's two ways out — a user `impl Clone`
   * taking over the copy, or a different member type. A user impl remains
   * the fix in every case: the impl defines what copying the type means,
   * and may share whatever it likes. The builtin collections have no impl
   * route (their names name no declaration), so their refusals point at the
   * element type alone.
   */
  cloneRefusalMessage(recvType: RhoType, tName: string): string {
    if (recvType.kind === "struct" || recvType.kind === "enum") {
      const refusal = this.firstCloneRefusal(recvType);
      if (refusal === undefined) {
        return `type '${tName}' has no compiler-provided Clone impl — write a user 'impl Clone for ${tName}' to define the copy`;
      }
      const memberDesc = refusal.variant
        ? `the payload of variant '${refusal.member}' of type '${typeName(refusal.memberType)}'`
        : `field '${refusal.member}' of type '${typeName(refusal.memberType)}'`;
      const secondWay = refusal.variant ? "change the payload's type" : "change the field's type";
      return `type '${tName}' has no compiler-provided Clone impl: ${memberDesc} does not carry the copy law (${this.cloneMemberLaw(refusal.memberType)}) — write a user 'impl Clone for ${tName}' to define the copy yourself, or ${secondWay}`;
    }
    if (recvType.kind === "array" || recvType.kind === "set") {
      const elemDesc = `element type '${typeName(recvType.elem)}' does not carry the copy law (${this.cloneMemberLaw(recvType.elem)})`;
      return `type '${tName}' has no compiler-provided Clone impl: ${elemDesc} — give the element's type a user 'impl Clone', or store an element type that copies`;
    }
    if (recvType.kind === "map") {
      const side = this.canClone(recvType.key, new Set()) ? recvType.val : recvType.key;
      const role = this.canClone(recvType.key, new Set()) ? "value" : "key";
      return `type '${tName}' has no compiler-provided Clone impl: ${role} type '${typeName(side)}' does not carry the copy law (${this.cloneMemberLaw(side)}) — give it a user 'impl Clone', or store a type that copies`;
    }
    return `type '${tName}' has no compiler-provided Clone impl — write a user 'impl Clone for ${tName}' to define the copy`;
  }

  /**
   * The `.clone()` resolution at a method call whose receiver has no user
   * impl (the interception point lives in the method-call path beside
   * `show` and `toJson`): materialize the compiler-provided deep copy, or —
   * after emitting the pointed refusal — answer undefined. The receivers
   * that never copy answer first with their own wordings (a closure, a
   * `Weak`, a slice); a shape the walk refuses answers with the
   * member-naming diagnostic and the item's two ways out; everything else
   * synthesizes here. The caller returns `{ kind: "error" }` on undefined
   * (the diagnostics are already emitted, the arguments already checked).
   */
  resolveCloneCall(recvType: RhoType, tName: string, span: Span, args: Expr[]): FnSignature | undefined {
    const neverCopies = this.cloneReceiverNote(recvType);
    if (neverCopies !== undefined) {
      this.error(`type '${tName}' has no '.clone()': ${neverCopies}`, span, "E0206");
      for (const a of args) this.checkExpr(a, undefined);
      return undefined;
    }
    const sig = this.ensureCloneDefault(recvType, span);
    if (sig === undefined) {
      this.error(this.cloneRefusalMessage(recvType, tName), span, "E0206");
      for (const a of args) this.checkExpr(a, undefined);
      return undefined;
    }
    return sig;
  }

  /**
   * The `.clone()` wording for a `dyn Trait` receiver whose trait does not
   * itself declare a method of the name. With supertraits the object can be
   * upcast to a `dyn Clone` when Clone is (transitively) required, so the
   * wall names that form: upcast first, then clone through the boxed-result
   * vtable. A trait that declares its own `clone` keeps the ordinary vtable
   * surface (the caller falls through), so this only refuses — answering
   * true — when the trait names no `clone`. Diagnostics are emitted and
   * arguments checked here; the caller returns `{ kind: "error" }` on true.
   */
  refuseDynClone(recvType: DynType, tName: string, span: Span, args: Expr[]): boolean {
    const traitDecl = this.traits.get(recvType.traitName);
    if (traitDecl !== undefined && traitDecl.methods.some((m) => m.name === "clone")) return false;
    const upcast = traitDecl !== undefined && this.isSupertraitOf("Clone", recvType.traitName);
    this.error(
      upcast
        ? `type '${tName}' has no '.clone()' of its own — clone through the object form: the trait requires Clone as a supertrait, so write '(d as dyn Clone).clone()' and the vtable's boxed-result entry answers a fresh 'dyn Clone'`
        : `type '${tName}' has no '.clone()' — a trait object is Clone only when its trait declares Clone as a supertrait ('trait ${recvType.traitName}: Clone'), so the upcast '(d as dyn Clone).clone()' has an impl to dispatch to; clone the concrete value before the 'as dyn' cast`,
      span,
      "E0206",
    );
    for (const a of args) this.checkExpr(a, undefined);
    return true;
  }

  /**
   * The `.clone()` wording for a fixed-array receiver: the inline group's
   * member-wise copy is what every assignment and binding already makes
   * (the elements are non-heap by the element law), so there is nothing
   * heap-shared for a deep copy to answer; `toArray()` is the explicit copy
   * to a heap `Array[T]`. Diagnostics are emitted and arguments checked
   * here; the caller returns `{ kind: "error" }` on true.
   */
  refuseFixArrayClone(tName: string, elemName: string, span: Span, args: Expr[]): boolean {
    this.error(
      `type '${tName}' has no '.clone()' — a fixed array is an inline group of non-heap members, and the member-wise copy every assignment and binding makes already shares nothing; 'toArray()' is the explicit copy to a heap 'Array[${elemName}]'`,
      span,
      "E0206",
    );
    for (const a of args) this.checkExpr(a, undefined);
    return true;
  }

  /**
   * The compiler-provided `Clone` impl for `type`, synthesized on demand:
   * the deep copy exists only once the program asks for one (a `.clone()`
   * site), so a module that never clones a type pays nothing (the size law,
   * the Show precedent). The synthesized `T__clone` registers exactly where
   * a user impl registers — the method table, the trait-impl registry (so a
   * `T: Clone` bound sees it), the function order — and its body is ordinary
   * checked rho, so a user impl declared anywhere in the module simply wins
   * (impls register before any body checks; the synthesis only fills a gap).
   * The synthesized walk's body spells member-wise copies, so nested
   * composites dispatch through their own impls (user first, synthesized
   * materialized on demand during this body's check).
   *
   * Returns undefined (no default) past the runaway name guard or when a
   * member refuses the walk — the caller turns the refusal into the
   * member-naming diagnostic.
   */
  ensureCloneDefault(type: RhoType, span: Span): FnSignature | undefined {
    switch (type.kind) {
      case "prim":
      case "bytes":
      case "array":
      case "map":
      case "set":
      case "struct":
      case "enum":
        break;
      default:
        return undefined;
    }
    const tName = typeName(type);
    const mangled = `${tName}__clone`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canClone(type, new Set())) return undefined;
    const decl = this.buildCloneDecl(type, mangled);
    if (decl === undefined) return undefined;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params: [{ name: "self", type, nameSpan: decl.nameSpan }],
      returnType: type,
      declSpan: decl.span,
    };
    sig.traitName = "Clone";
    // Register everywhere a user impl registers, BEFORE the body is queued:
    // the body's own member copies may need this very impl back (recursion).
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("clone", sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get("Clone") ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set("Clone", byType);
    this.cloneDefaults.add(tName);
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
   * One member's copy in a synthesized walk body: every leaf moves (the
   * flat word; a string's pointer with its retain — immutable, so the
   * sharing IS the deep copy), an inline group moves (a value struct, a
   * fixed array, an inline enum — non-heap members, so the member-wise copy
   * shares nothing), and every heap composite dispatches `.clone()` through
   * the member's own impl — user first, synthesized materialized on demand
   * during this body's check (the nested-printer law, the Show precedent).
   */
  clonePiece(expr: Expr, type: RhoType): Expr {
    switch (type.kind) {
      case "prim":
      case "error":
        return expr;
      case "struct":
        if (type.def.value === true) return expr;
        break;
      case "enum":
        if (type.def.inline === true) return expr;
        break;
      default:
        break;
    }
    return jMethod(expr, "clone", []);
  }

  /** The synthesized deep-copy declaration for one clone-carrying type. */
  buildCloneDecl(type: RhoType, mangled: string): FnDecl | undefined {
    const self = jIdent("self");
    switch (type.kind) {
      case "prim":
        // A scalar's copy is the value: `T__clone(self: T) -> T { self }`.
        return this.cloneDeclShell(mangled, type, [], self);
      case "bytes":
      case "array":
      case "map":
      case "set": {
        const built = this.cloneCollectionBody(type);
        return this.cloneDeclShell(mangled, type, built.stmts, built.tail);
      }
      case "struct": {
        const def = type.def;
        if (def.isTuple) {
          const tail: Expr = {
            kind: "TupleExpr",
            elems: def.fields.map((f) => this.clonePiece(jField(self, f.name), f.type)),
            span: showZeroSpan(),
          };
          return this.cloneDeclShell(mangled, type, [], tail);
        }
        const tail = this.cloneStructLit(def, (f) => this.clonePiece(jField(self, f.name), f.type));
        return this.cloneDeclShell(mangled, type, [], tail);
      }
      case "enum":
        return this.cloneDeclShell(mangled, type, [], this.cloneEnumTail(type, self));
      default:
        return undefined;
    }
  }

  /** `fn NAME(self: T) -> T { STMTS; TAIL }` — the deep-copy declaration shell. */
  cloneDeclShell(name: string, type: RhoType, stmts: Stmt[], tail: Expr): FnDecl {
    const z = showZeroSpan();
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: z,
      params: [
        {
          name: "self",
          nameSpan: z,
          type: this.eqTypeExprFor(type),
          isSelf: true,
          span: z,
        },
      ],
      returnType: this.eqTypeExprFor(type),
      body: jBlock(stmts, tail),
      span: z,
    };
  }

  /**
   * The builtin collections' deep-copy bodies, one rho program each: a
   * presized fresh container (`Bytes.new(self.len())` and friends — the
   * capacity hint keeps one buffer allocation on the copy), a loop binding
   * each element, and the element cloned member-wise into it. A Map's
   * entries arrive as `(K, V)` pairs in the table's slot order, and the
   * copy re-inserts in that order — the fresh table answers the same
   * iteration order for the same content, and a Map/Set never promises
   * more (the printer's law).
   */
  cloneCollectionBody(type: RhoType): { stmts: Stmt[]; tail: Expr } {
    const self = jIdent("self");
    const out = jIdent("out");
    const fresh = jMethod(
      { kind: "IdentExpr", name: type.kind === "bytes" ? "Bytes" : type.kind === "array" ? "Array" : type.kind === "map" ? "Map" : "Set", span: showZeroSpan() },
      "new",
      [jMethod(self, "len", [])],
    );
    const init: Stmt = jLetMut("out", fresh, this.eqTypeExprFor(type));
    const loop = (value: string, body: Stmt[]): Stmt => ({
      kind: "ForStmt",
      name: value,
      nameSpan: showZeroSpan(),
      iterable: { kind: "expr", expr: self },
      body: jBlock(body),
      span: showZeroSpan(),
    });
    switch (type.kind) {
      case "bytes":
        return {
          stmts: [init, loop("b", [jStmt(jMethod(out, "push", [jIdent("b")]))])],
          tail: out,
        };
      case "array":
        return {
          stmts: [
            init,
            loop("v", [jStmt(jMethod(out, "push", [this.clonePiece(jIdent("v"), type.elem)]))]),
          ],
          tail: out,
        };
      case "map":
        return {
          stmts: [
            init,
            loop("kv", [
              jStmt(
                jMethod(out, "set", [
                  this.clonePiece(jField(jIdent("kv"), "0"), type.key),
                  this.clonePiece(jField(jIdent("kv"), "1"), type.val),
                ]),
              ),
            ]),
          ],
          tail: out,
        };
      case "set":
        return {
          stmts: [
            init,
            loop("v", [jStmt(jMethod(out, "add", [this.clonePiece(jIdent("v"), type.elem)]))]),
          ],
          tail: out,
        };
      default:
        return { stmts: [], tail: self };
    }
  }

  /**
   * A struct (tuple included) literal rebuilding the copy field-wise, in
   * declaration order — the `keyClone` shape: the generic instance spells
   * its base name with the concrete arguments, the way the surface writes
   * it (`Pair[i32, string] { ... }`).
   */
  cloneStructLit(def: StructDef, piece: (f: { name: string; type: RhoType }) => Expr): Expr {
    return {
      kind: "StructLitExpr",
      name: def.genericBase ?? def.name,
      nameSpan: showZeroSpan(),
      ...(def.genericBase !== undefined
        ? { typeArgs: (def.typeArgs ?? []).map((a) => this.eqTypeExprFor(a)) }
        : {}),
      fields: def.fields.map((f) => ({ name: f.name, nameSpan: showZeroSpan(), value: piece(f), span: showZeroSpan() })),
      span: showZeroSpan(),
    };
  }

  /**
   * The enum deep-copy walk's tail: `self` matched variant against variant,
   * each arm rebuilding its own variant through the constructor — payload
   * members cloned member-wise, payload-less variants answering the bare
   * constructor path (`Flag.On`), the tag carried by the construction
   * itself. The generic instance's constructors spell the base name
   * (`Option.Some`), the way the surface writes them.
   */
  cloneEnumTail(type: EnumType, self: Expr): Expr {
    const def = type.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern: Pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      let body: Expr;
      if (variant.payloads.length === 0) {
        body = jPath(base, variant.name);
      } else {
        body = {
          kind: "CallExpr",
          callee: jPath(base, variant.name),
          args: variant.payloads.map((p, pi) => this.clonePiece(jIdent(`a${pi}`), p)),
          span: showZeroSpan(),
        };
      }
      return jArm(pattern, body);
    });
    return jMatch(self, arms);
  }
};
}
