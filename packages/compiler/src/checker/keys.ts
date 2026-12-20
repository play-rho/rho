// The type checker, the synthesized composite-key hash/eq/clone walks — Checker members moved verbatim from checker.ts.

import {
  AssignStmt,
  BinaryExpr,
  BoolLitExpr,
  CallExpr,
  Expr,
  FieldExpr,
  FnDecl,
  ForStmt,
  IdentExpr,
  IfExpr,
  IntLitExpr,
  LetStmt,
  MatchArm,
  Param,
  PathExpr,
  Stmt,
  StructLitExpr,
  TupleExpr,
  TypeExpr,
} from "../ast.js";
import {
  EnumType,
  FnSignature,
  FnType,
  RhoType,
  StructDef,
  StructType,
  groupTypeMembers,
  isSlice,
  typeName,
} from "../types.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { KeyHelperSet } from "./records.js";
import {
  jArm,
  jBlock,
  jCast,
  jIdentPat,
  jLet,
  jLetMut,
  jMatch,
  jMethod,
  jPath,
  jReturn,
  jVariantPat,
  jWhile,
  showZeroSpan,
} from "./synth.js";

export function WithKeys<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Synthesized composite-key walks (the Show precedent, item 8)
  // ------------------------------------------------------------------

  /**
   * One composite key type's synthesized table walks, keyed by the BOXED key
   * type's `typeName` in `Checker.keyHelpers`. `hash`/`eq`/`clone` name the
   * three plain functions the synthesis registers; `boxType` is the heap key
   * type the table stores — the composite itself, or the equivalent anonymous
   * tuple for a `value struct` (every table operation boxes the group into
   * that tuple, so the slot's one key word carries a pointer like every other
   * heap key); `eqFnType` types the fn value the table probe takes for `eq`.
   */
  keyHelpersFor(t: RhoType): KeyHelperSet | undefined {
    const box = this.keyBoxType(t);
    if (box === undefined) return undefined;
    return this.keyHelpersMap.get(typeName(box));
  }

  /**
   * The heap key type a table stores for `t`, or undefined when `t` is a leaf
   * key (primitive or `Bytes`) needing no synthesized walks. A `value struct`
   * (a fixed array included — it is one too) never rides a slot as itself:
   * its group of locals boxes into the equivalent anonymous tuple, which the
   * walks are synthesized over.
   */
  keyBoxType(t: RhoType): StructType | EnumType | undefined {
    if (t.kind === "struct") {
      if (isSlice(t)) return undefined;
      if (t.def.value === true) {
        return this.ctx.tupleType(t.def.fields.map((f) => f.type));
      }
      return t;
    }
    if (t.kind === "enum") {
      // An INLINE enum (EnumDef.inline) is a group of scalar locals, never
      // a heap reference: like a value struct it boxes into the equivalent
      // anonymous tuple the slot stores, and the walks run over that tuple.
      if (t.def.inline === true) {
        return this.ctx.tupleType(groupTypeMembers(t)!.map((m) => m.type));
      }
      return t;
    }
    return undefined;
  }

  /**
   * Materialize the three table walks (`__key_hash`, `__key_eq`, `__key_clone`)
   * for `t` when it is a composite key, registering each member's walks first —
   * a body calls its nested composites' helpers by name, so their declarations
   * must exist before the parent body is queued. Idempotent per boxed type.
   */
  ensureKeyHelpers(t: RhoType): void {
    const box = this.keyBoxType(t);
    if (box === undefined) return;
    const tName = typeName(box);
    if (this.keyHelpersMap.has(tName) || this.keyHelpersMap.has(typeName(t))) {
      // The walks already exist (another type instantiates the same box —
      // `Option[i32]` and a `value struct` both box to `tuple(i32, i32)`);
      // the raw written name may still be unregistered, and the lowerer
      // looks the walks up by whatever spelling named the key.
      const written = typeName(t);
      const set = this.keyHelpersMap.get(tName);
      if (written !== tName && set !== undefined && !this.keyHelpersMap.has(written)) {
        this.keyHelpersMap.set(written, set);
      }
      return;
    }
    // Members first: the parent's bodies reference the nested helpers.
    if (box.kind === "struct") {
      for (const f of box.def.fields) this.ensureKeyHelpers(f.type);
    } else {
      for (const v of box.def.variants) for (const p of v.payloads) this.ensureKeyHelpers(p);
    }
    const hashName = `${tName}__key_hash`;
    const eqName = `${tName}__key_eq`;
    const cloneName = `${tName}__key_clone`;
    if (hashName.length > Checker.MAX_MANGLED_NAME_LENGTH) return;
    this.registerKeyHelper(
      hashName,
      [this.keySelfParam(box)],
      { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
      box.kind === "struct" ? this.buildKeyHashStructDecl(box, hashName) : this.buildKeyHashEnumDecl(box, hashName),
    );
    this.registerKeyHelper(
      eqName,
      [this.keySelfParam(box, "a"), this.keySelfParam(box, "b")],
      { kind: "NamedType", name: "bool", typeArgs: [], span: showZeroSpan() },
      box.kind === "struct" ? this.buildKeyEqStructDecl(box, eqName) : this.buildKeyEqEnumDecl(box, eqName),
    );
    this.registerKeyHelper(
      cloneName,
      [this.keySelfParam(box)],
      this.keyTypeExprFor(box),
      box.kind === "struct" ? this.buildKeyCloneStructDecl(box, cloneName) : this.buildKeyCloneEnumDecl(box, cloneName),
    );
    const eqFnType: FnType = { kind: "fn", params: [box, box], ret: this.ctx.bool };
    const set: KeyHelperSet = { hash: hashName, eq: eqName, clone: cloneName, boxType: box, eqFnType };
    this.keyHelpersMap.set(tName, set);
    // The written key type too, so the lowerer can look the walks up by
    // whatever spelling named the key (a `value struct` boxes into the
    // tuple; both names answer the same set).
    const written = typeName(t);
    if (written !== tName) this.keyHelpersMap.set(written, set);
  }

  /** Register one synthesized key walk as a plain (non-trait) function. */
  registerKeyHelper(name: string, params: Param[], returnType: TypeExpr, decl: FnDecl): void {
    const sig: FnSignature = {
      name,
      nameSpan: decl.nameSpan,
      params: params.map((p) => ({ name: p.name, type: this.resolveTypeExpr(p.type), nameSpan: p.nameSpan })),
      returnType: this.resolveTypeExpr(returnType),
      declSpan: decl.span,
    };
    // Register everywhere a user function registers, BEFORE the body is
    // queued: nested walks (the body's own calls) may need this very
    // declaration back.
    this.functions.set(name, sig);
    this.fnDecls.set(name, decl);
    this.fnOrder.push(name);
    this.pendingInstances.push({
      mangled: name,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
  }

  /** A synthesized walk's `self`-shaped parameter of `box`'s type. */
  keySelfParam(box: RhoType, name = "self"): Param {
    return {
      name,
      nameSpan: showZeroSpan(),
      type: this.keyTypeExprFor(box),
      isSelf: name === "self",
      span: showZeroSpan(),
    };
  }

  /**
   * The writable type expression resolving to a key type — `typeExprFor`'s
   * law with one extension: a monomorphized generic struct spells its base
   * name with the concrete arguments (`Pair[i32, string]`), the way the
   * surface writes it, because the def's own mangled `name` is no surface
   * form a type expression can name.
   */
  keyTypeExprFor(type: RhoType): TypeExpr {
    if (type.kind === "struct" && !type.def.isTuple && type.def.genericBase !== undefined) {
      return {
        kind: "NamedType",
        name: type.def.genericBase,
        typeArgs: (type.def.typeArgs ?? []).map((a) => this.keyTypeExprFor(a)),
        span: showZeroSpan(),
      };
    }
    return this.typeExprFor(type);
  }

  /** A fresh local name one walk body can own (`src`, `src2`, ...). */
  keyFresh(base: string): string {
    const name = this.keyFreshCounter === 0 ? base : `${base}${this.keyFreshCounter}`;
    this.keyFreshCounter += 1;
    return name;
  }

  // The three walks' shapes, one rho program each:
  //
  //   hash(self)  — FNV-1a over the members: `h = (h ^ PIECE) * 16777619`
  //                 per member, strings and Bytes through a byte loop (the
  //                 same content law the table's own text keys follow),
  //                 enums folding a distinct constant per variant first;
  //   eq(a, b)    — member-wise `==` (leaves) and nested walks (composites),
  //                 enums matching both sides variant against variant;
  //   clone(self) — member-wise rebuild: a struct literal, a variant
  //                 reconstruction; every nested composite through its own
  //                 clone, Bytes through a byte copy, strings shared (they
  //                 are immutable, so the table's copy cannot be corrupted).
  //
  // Equal keys fold the same member sequence, so they answer the same hash;
  // distinct keys may fold together, and the probe's eq call settles them.

  /**
   * The `h` accumulator of a hash body: `let mut h = -2128831035;` — FNV-1a's
   * 32-bit offset basis (0x811C9DC5) spelled as the signed i32 value the
   * literal law holds every literal to (the basis is past i32's top, so the
   * wrap window's 2166136261 spelling is gone; the folded value is the same).
   */
  keyHashAcc(): Stmt {
    return {
      kind: "LetStmt",
      isMut: true,
      name: "h",
      nameSpan: showZeroSpan(),
      init: { kind: "IntLitExpr", raw: "-2128831035", value: -2128831035n, span: showZeroSpan() },
      span: showZeroSpan(),
    };
  }

  /** `h = (h ^ PIECE) * 16777619;` — one FNV fold of a hash body. */
  keyHashFold(piece: Expr): Stmt {
    const z = showZeroSpan();
    return {
      kind: "AssignStmt",
      target: { kind: "VarTarget", name: "h", span: z },
      op: "=",
      value: {
        kind: "BinaryExpr",
        op: "*",
        left: {
          kind: "BinaryExpr",
          op: "^",
          left: { kind: "IdentExpr", name: "h", span: z },
          right: piece,
          span: z,
        },
        right: { kind: "IntLitExpr", raw: "16777619", value: 16777619n, span: z },
        span: z,
      },
      span: z,
    };
  }

  /**
   * The hash fold for one member of type `t` whose value reads as `member`
   * (a field expression of the owner, a pattern binding, or — for a `value
   * struct` member — the member's own field expression): scalars fold their
   * value (an i64 in two 32-bit halves, a bool as its 0/1, byte and char
   * through their widening casts), strings and Bytes fold their bytes in a
   * loop, and a nested composite folds its own walk's answer. A `value
   * struct` member expands into its members (read at the containing object's
   * own offset) — the box exists only at the table operations, never inside
   * a walk body.
   */
  keyHashMember(member: Expr, t: RhoType): Stmt[] {
    if (t.kind === "prim" && t.name === "bool") {
      return [
        this.keyHashFold({
          kind: "IfExpr",
          cond: member,
          thenBranch: jBlock([], { kind: "IntLitExpr", raw: "1", value: 1n, span: showZeroSpan() }),
          elseBranch: jBlock([], { kind: "IntLitExpr", raw: "0", value: 0n, span: showZeroSpan() }),
          span: showZeroSpan(),
        }),
      ];
    }
    if (
      t.kind === "prim" &&
      (t.name === "i32" || t.name === "byte" || t.name === "u32" || t.name === "u16" || t.name === "i8" || t.name === "i16" || t.name === "char")
    ) {
      // The narrow words fold their canonical i32 reading exactly like an
      // i32 key — the hash reads the word, the width's signedness is
      // invisible to it. Every non-i32 member rides the (typing) cast into
      // the fold's i32 arithmetic; char's is the identity.
      return [this.keyHashFold(t.name === "i32" ? member : jCast(member, "i32"))];
    }
    if (t.kind === "prim" && (t.name === "i64" || t.name === "u64")) {
      // Two folds: the low half by the truncating cast, the high half shifted
      // down first — equal 64-bit values fold the same two words in order
      // (u64 folds its bit pattern exactly like an i64 key).
      return [
        this.keyHashFold(jCast(member, "i32")),
        this.keyHashFold(
          jCast(
            {
              kind: "BinaryExpr",
              op: ">>",
              left: member,
              right: { kind: "IntLitExpr", raw: "32", value: 32n, span: showZeroSpan() },
              span: showZeroSpan(),
            },
            "i32",
          ),
        ),
      ];
    }
    if (t.kind === "prim" && t.name === "string") {
      return this.keyHashBytesLoop(jMethod(member, "intoBytes", []), true);
    }
    if (t.kind === "bytes") {
      return this.keyHashBytesLoop(member, false);
    }
    if (t.kind === "struct" && t.def.value === true) {
      const stmts: Stmt[] = [];
      for (const f of t.def.fields) {
        stmts.push(...this.keyHashMember(this.keyField(member, f.name), f.type));
      }
      return stmts;
    }
    const box = this.keyBoxType(t);
    if (box === undefined) return [];
    const helpers = this.keyHelpersMap.get(typeName(box))!;
    return [this.keyHashFold(this.keyCall(helpers.hash, [member]))];
  }

  /** `OWNER.FIELD` — the member read one walk step spells. */
  keyField(owner: Expr, field: string): Expr {
    return { kind: "FieldExpr", object: owner, field, fieldSpan: showZeroSpan(), span: showZeroSpan() };
  }

  /**
   * The byte-fold loop one string or Bytes member's hash shares:
   * `for srcByte in SOURCE { h = (h ^ (srcByte as i32)) * 16777619; }` —
   * `let SRC = SOURCE;` first when the source is a call (a string's
   * intoBytes() move), so the buffer evaluates once and the loop borrows the
   * named binding. Locals take fresh names so several members' loops coexist
   * in one body.
   */
  keyHashBytesLoop(source: Expr, isCall: boolean): Stmt[] {
    const z = showZeroSpan();
    const stmts: Stmt[] = [];
    let seq: Expr = source;
    if (isCall) {
      const srcName = this.keyFresh("src");
      stmts.push(jLet(srcName, source));
      seq = { kind: "IdentExpr", name: srcName, span: z };
    }
    stmts.push({
      kind: "ForStmt",
      name: "srcByte",
      nameSpan: z,
      iterable: { kind: "expr", expr: seq },
      body: jBlock([this.keyHashFold(jCast({ kind: "IdentExpr", name: "srcByte", span: z }, "i32"))]),
      span: z,
    });
    return stmts;
  }

  /** The struct hash body: fold every member in declaration order. */
  buildKeyHashStructDecl(box: StructType, name: string): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const stmts: Stmt[] = [this.keyHashAcc()];
    for (const f of box.def.fields) stmts.push(...this.keyHashMember(this.keyField(self, f.name), f.type));
    stmts.push(jReturn({ kind: "IdentExpr", name: "h", span: showZeroSpan() }));
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
      body: jBlock(stmts),
      span: showZeroSpan(),
    };
  }

  /** The enum hash body: a per-variant fold of the tag constant, then payloads. */
  buildKeyHashEnumDecl(box: EnumType, name: string): FnDecl {
    const def = box.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant, vi) => {
      const pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const stmts: Stmt[] = [
        this.keyHashFold({ kind: "IntLitExpr", raw: String(vi), value: BigInt(vi), span: showZeroSpan() }),
      ];
      variant.payloads.forEach((p, pi) => {
        stmts.push(
          ...this.keyHashMember({ kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() }, p),
        );
      });
      // The arm's value is the accumulator: every arm yields i32, so the
      // match itself is the hash.
      return jArm(pattern, jBlock(stmts, { kind: "IdentExpr", name: "h", span: showZeroSpan() }));
    });
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
      body: jBlock([this.keyHashAcc(), jReturn(jMatch({ kind: "IdentExpr", name: "self", span: showZeroSpan() }, arms))]),
      span: showZeroSpan(),
    };
  }

  /**
   * The member-wise equality one `eq` body spells for two members whose
   * values read as `aMember`/`bMember`: leaves compare with `==`, nested
   * composites call their own walk, a `value struct` member expands into its
   * members.
   */
  keyEqMember(aMember: Expr, bMember: Expr, t: RhoType): Expr[] {
    if (t.kind === "struct" && t.def.value === true) {
      const parts: Expr[] = [];
      for (const f of t.def.fields) {
        parts.push(...this.keyEqMember(this.keyField(aMember, f.name), this.keyField(bMember, f.name), f.type));
      }
      return parts;
    }
    const box = this.keyBoxType(t);
    if (box !== undefined) {
      const helpers = this.keyHelpersMap.get(typeName(box))!;
      return [this.keyCall(helpers.eq, [aMember, bMember])];
    }
    return [{ kind: "BinaryExpr", op: "==", left: aMember, right: bMember, span: showZeroSpan() }];
  }

  /** The struct eq body: every member equal, `&&`-joined. */
  buildKeyEqStructDecl(box: StructType, name: string): FnDecl {
    const a: Expr = { kind: "IdentExpr", name: "a", span: showZeroSpan() };
    const b: Expr = { kind: "IdentExpr", name: "b", span: showZeroSpan() };
    let tail: Expr;
    if (box.def.fields.length === 0) {
      tail = { kind: "BoolLitExpr", value: true, span: showZeroSpan() };
    } else {
      let parts: Expr[] = [];
      for (const f of box.def.fields) parts.push(...this.keyEqMember(this.keyField(a, f.name), this.keyField(b, f.name), f.type));
      tail = parts.reduce((l, r) => ({
        kind: "BinaryExpr",
        op: "&&",
        left: l,
        right: r,
        span: showZeroSpan(),
      }));
    }
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box, "a"), this.keySelfParam(box, "b")],
      returnType: { kind: "NamedType", name: "bool", typeArgs: [], span: showZeroSpan() },
      body: jBlock([], tail),
      span: showZeroSpan(),
    };
  }

  /** The enum eq body: match both sides, equal variants compare payloads. */
  buildKeyEqEnumDecl(box: EnumType, name: string): FnDecl {
    const def = box.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const innerArms: MatchArm[] = def.variants.map((inner) => {
        const innerPattern = jVariantPat(
          base,
          inner.name,
          inner.payloads.map((_p, pi) => jIdentPat(`b${pi}`)),
        );
        let body: Expr;
        if (inner.name !== variant.name) {
          body = { kind: "BoolLitExpr", value: false, span: showZeroSpan() };
        } else if (variant.payloads.length === 0) {
          body = { kind: "BoolLitExpr", value: true, span: showZeroSpan() };
        } else {
          const parts = variant.payloads.map((p, pi) => this.keyEqMember(
            { kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() },
            { kind: "IdentExpr", name: `b${pi}`, span: showZeroSpan() },
            p,
          )).flat();
          body = parts.reduce((l, r) => ({
            kind: "BinaryExpr",
            op: "&&",
            left: l,
            right: r,
            span: showZeroSpan(),
          }));
        }
        return jArm(innerPattern, body);
      });
      return jArm(pattern, jMatch({ kind: "IdentExpr", name: "b", span: showZeroSpan() }, innerArms));
    });
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box, "a"), this.keySelfParam(box, "b")],
      returnType: { kind: "NamedType", name: "bool", typeArgs: [], span: showZeroSpan() },
      body: jBlock([], jMatch({ kind: "IdentExpr", name: "a", span: showZeroSpan() }, arms)),
      span: showZeroSpan(),
    };
  }

  /**
   * The member-wise clone one `clone` body spells for a member of type `t`
   * read from `owner`: scalars copy, strings share (immutable), Bytes copy
   * byte-wise through a block, nested composites call their own walk, and a
   * `value struct` member rebuilds through its members.
   */
  keyCloneMember(owner: Expr, t: RhoType): Expr {
    if (t.kind === "bytes") {
      // Deep copy: the only member kind whose content can mutate through
      // another reference, so the table's copy must own its bytes.
      const z = showZeroSpan();
      const srcName = this.keyFresh("src");
      const outName = this.keyFresh("out");
      const iName = this.keyFresh("i");
      const src = { kind: "IdentExpr" as const, name: srcName, span: z };
      const out = { kind: "IdentExpr" as const, name: outName, span: z };
      const i = { kind: "IdentExpr" as const, name: iName, span: z };
      return jBlock([
        jLet(srcName, owner),
        jLetMut(outName, this.keyCall("Bytes.new", [])),
        jLetMut(iName, { kind: "IntLitExpr", raw: "0", value: 0n, span: z }),
        jWhile(
          { kind: "BinaryExpr", op: "<", left: i, right: jMethod(src, "len", []), span: z },
          jBlock([
            { kind: "ExprStmt", expr: jMethod(out, "push", [jMethod(src, "get", [i])]), hasSemi: true, span: z },
            { kind: "AssignStmt", target: { kind: "VarTarget", name: iName, span: z }, op: "+=", value: { kind: "IntLitExpr", raw: "1", value: 1n, span: z }, span: z },
          ]),
        ),
      ], out);
    }
    if (t.kind === "struct" && t.def.value === true) {
      return this.structLitFor(t.def, (f) => this.keyCloneMember({ kind: "FieldExpr", object: owner, field: f.name, fieldSpan: showZeroSpan(), span: showZeroSpan() }, f.type));
    }
    const box = this.keyBoxType(t);
    if (box === undefined) return owner;
    const helpers = this.keyHelpersMap.get(typeName(box))!;
    return this.keyCall(helpers.clone, [owner]);
  }

  /** The struct clone body: rebuild field-wise. */
  buildKeyCloneStructDecl(box: StructType, name: string): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const tail =
      box.def.isTuple === true
        ? { kind: "TupleExpr" as const, elems: box.def.fields.map((f) => this.keyCloneMember(this.keyField(self, f.name), f.type)), span: showZeroSpan() }
        : this.structLitFor(box.def, (f) => this.keyCloneMember(this.keyField(self, f.name), f.type));
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: this.typeExprFor(box),
      body: jBlock([], tail),
      span: showZeroSpan(),
    };
  }

  /** The enum clone body: reconstruct the matched variant's payloads. */
  buildKeyCloneEnumDecl(box: EnumType, name: string): FnDecl {
    const def = box.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const body = this.keyCall(jPath(base, variant.name), variant.payloads.map((_p, pi) => this.keyCloneMember({ kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() }, _p)));
      return jArm(pattern, body);
    });
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: this.typeExprFor(box),
      body: jBlock([], jMatch({ kind: "IdentExpr", name: "self", span: showZeroSpan() }, arms)),
      span: showZeroSpan(),
    };
  }

  /** A plain-name call expression (`T.__key_hash(x)`, `Bytes.new()`). */
  keyCall(callee: string | Expr, args: Expr[]): Expr {
    const calleeExpr = typeof callee === "string"
      ? callee.includes(".")
        ? ({ kind: "PathExpr", segments: callee.split("."), span: showZeroSpan() } as Expr)
        : ({ kind: "IdentExpr", name: callee, span: showZeroSpan() } as Expr)
      : callee;
    return { kind: "CallExpr", callee: calleeExpr, args, span: showZeroSpan() };
  }

  /** A struct literal for `def`, field values built per field. */
  structLitFor(def: StructDef, value: (f: { name: string; type: RhoType }) => Expr): Expr {
    return {
      kind: "StructLitExpr",
      name: def.genericBase ?? def.name,
      nameSpan: showZeroSpan(),
      ...(def.genericBase !== undefined
        ? { typeArgs: (def.typeArgs ?? []).map((a) => this.keyTypeExprFor(a)) }
        : {}),
      fields: def.fields.map((f) => ({ name: f.name, nameSpan: showZeroSpan(), value: value(f), span: showZeroSpan() })),
      span: showZeroSpan(),
    };
  }

};
}
