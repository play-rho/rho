// The type checker, the synthesized ToJson/FromJson impls: decode walks and body builders.

import {
  AssignStmt,
  BlockExpr,
  Expr,
  FnDecl,
  ForStmt,
  IndexExpr,
  IntLitExpr,
  InterpStringExpr,
  MatchArm,
  Stmt,
  TupleExpr,
  TypeExpr,
  UnaryExpr,
} from "../ast.js";
import { Span } from "../span.js";
import {
  ArrayType,
  EnumType,
  FnSignature,
  RhoType,
  StructType,
  typeName,
  typesEqual, EnumDef, enumVariantIndex, fieldAt, isVecValue } from "../types.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { tailNameIs } from "./records.js";
import {
  jArm,
  jArrayLit,
  jBin,
  jBlock,
  jCall,
  jCast,
  jErrLit,
  jField,
  jIdent,
  jIdentPat,
  jIf,
  jInt,
  jInterp,
  jJsonCtor,
  jLet,
  jLetMut,
  jMatch,
  jMemberLit,
  jMethod,
  jNeg1,
  jNegInt,
  jPath,
  jReturn,
  jStmt,
  jStr,
  jStructLit,
  jVariantPat,
  jWhile,
  jWildcardPat,
  showZeroSpan,
} from "./synth.js";

export function WithJson<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Synthesized ToJson / FromJson impls (the Show precedent)
  // ------------------------------------------------------------------

  /**
   * The declared ToJson trait this program carries, with the tree type its
   * signature names: a trait whose name ends in `ToJson` and whose one
   * method is `toJson(self) -> T` with T the module's Json shape enum (see
   * `jsonShapeEnum`). The trait lives with the Json type — std/json
   * declares it — and the compiler-provided impls register under exactly
   * this (flattened) trait name, so a `T: ToJson` bound, a `dyn ToJson`
   * cast and a `.toJson()` call all see them like user impls. undefined
   * when no such trait is declared: the synthesis hooks no-op and every
   * call site keeps its ordinary no-method voice.
   */
  toJsonTraitInfo(): { name: string; jsonType: RhoType } | undefined {
    for (const [name, decl] of this.traits) {
      if (!tailNameIs(name, "ToJson")) continue;
      if (decl.methods.length !== 1 || decl.methods[0]!.name !== "toJson") continue;
      const ret = decl.methods[0]!.returnType;
      if (ret === undefined || ret.kind !== "NamedType") continue;
      const resolved = this.resolveTypeExpr(ret);
      if (resolved.kind === "error") continue;
      if (this.jsonShapeEnum(resolved) === undefined) continue;
      return { name, jsonType: resolved };
    }
    return undefined;
  }

  /**
   * The declared FromJson trait, with the two types its signature names:
   * `fromJson(v: JSON) -> Result[_, JERR]`, the one trait form whose method
   * may take no `self` (the From conversion's law — the impl header names
   * the target type, the method is a conversion function). The error shape
   * is validated (`jerrShape`), so the synthesized decode arms can build
   * `JErr { msg, pos }` values the trait itself promises.
   */
  fromJsonTraitInfo(): { name: string; jsonType: RhoType; jerrType: RhoType } | undefined {
    for (const [name, decl] of this.traits) {
      if (!tailNameIs(name, "FromJson")) continue;
      const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
      if (method === undefined || method.name !== "fromJson") continue;
      if (method.params[0]?.isSelf === true || method.params.length !== 1) continue;
      if (method.params[0]!.type.kind !== "NamedType") continue;
      const jsonType = this.resolveTypeExpr(method.params[0]!.type);
      if (jsonType.kind === "error") continue;
      if (this.jsonShapeEnum(jsonType) === undefined) continue;
      const ret = method.returnType;
      if (ret === undefined || ret.kind !== "NamedType" || ret.name !== "Result" || ret.typeArgs.length !== 2) {
        continue;
      }
      const jerrType = this.resolveTypeExpr(ret.typeArgs[1]!);
      if (jerrType.kind === "error") continue;
      if (this.jerrShape(jerrType) === undefined) continue;
      return { name, jsonType, jerrType };
    }
    return undefined;
  }

  /**
   * Whether `type` is the Json shape enum the synthesized tree bodies
   * construct: the seven variants with the expected payloads (Str carries
   * `Bytes`, Int `i64`, Arr an array of the same enum, Obj an array of the
   * `{ key: Bytes, val: Json }` member struct). The synthesized impls are
   * written against this construction surface and nothing else, so a trait
   * that names any other type never arms them.
   */
  jsonShapeEnum(type: RhoType): EnumType | undefined {
    if (type.kind !== "enum") return undefined;
    const def = type.def;
    const byName = new Map(def.variants.map((v) => [v.name, v] as const));
    if (byName.size !== 7) return undefined;
    for (const bare of ["Null", "Bool", "Int", "Float", "Str", "Arr", "Obj"]) {
      if (!byName.has(bare)) return undefined;
    }
    const payload = (variant: string): RhoType | undefined => byName.get(variant)!.payloads[0];
    const boolP = payload("Bool");
    const intP = payload("Int");
    const floatP = payload("Float");
    const strP = payload("Str");
    const arrP = payload("Arr");
    const objP = payload("Obj");
    if (
      byName.get("Null")!.payloads.length !== 0 ||
      boolP?.kind !== "prim" ||
      boolP.name !== "bool" ||
      intP?.kind !== "prim" ||
      intP.name !== "i64" ||
      floatP?.kind !== "prim" ||
      floatP.name !== "f64" ||
      strP?.kind !== "bytes" ||
      arrP?.kind !== "array" ||
      !typesEqual(arrP.elem, type) ||
      objP?.kind !== "array"
    ) {
      return undefined;
    }
    const member = objP.elem;
    if (member.kind !== "struct" || member.def.fixArray !== undefined) return undefined;
    const key = fieldAt(member.def, "key");
    const val = fieldAt(member.def, "val");
    if (key?.type.kind !== "bytes" || val === undefined || !typesEqual(val.type, type)) return undefined;
    return type;
  }

  /** The JErr shape the decode arms construct: `{ msg: string, pos: i32 }`. */
  jerrShape(type: RhoType): StructType | undefined {
    if (type.kind !== "struct" || type.def.fixArray !== undefined) return undefined;
    if (type.def.fields.length !== 2) return undefined;
    const msg = fieldAt(type.def, "msg");
    const pos = fieldAt(type.def, "pos");
    if (msg?.type.kind !== "prim" || msg.type.name !== "string") return undefined;
    if (pos?.type.kind !== "prim" || pos.type.name !== "i32") return undefined;
    return type;
  }

  /**
   * Whether `type` can carry a compiler-provided ToJson impl: every field
   * (or payload, or element) convertible, recursing through composites. The
   * `visiting` set breaks self-referential shapes (`struct Node { next:
   * Option[Node] }`): a type already being decided counts as convertible,
   * and the impl synthesized for it resolves its nested needs by name.
   * A Map/Set member (a hash table's member order is the table's history,
   * not a document law), a `weak`, a function value, a fixed array, `unit`
   * or `v128` member has no default. An existing `toJson` method — a user
   * impl of any trait — makes the member convertible without synthesis.
   */
  canJson(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return type.name !== "unit" && !isVecValue(type);
    if (type.kind === "bytes") return true;
    if (type.kind === "array") return this.canJson(type.elem, visiting);
    if (
      type.kind === "map" ||
      type.kind === "set" ||
      type.kind === "weak" ||
      type.kind === "fn" ||
      type.kind === "dyn" ||
      type.kind === "error" ||
      type.kind === "handle"
    ) {
      // A handle converts no tree: the host object's shape lives
      // on the host side, and the id is not a document value.
      return false;
    }
    const toJson = this.methods.get(typeName(type))?.get("toJson");
    if (toJson !== undefined && this.toJsonTraitInfo() !== undefined && typesEqual(toJson.returnType, this.toJsonTraitInfo()!.jsonType)) {
      return true;
    }
    const tName = typeName(type);
    if (visiting.has(tName)) return true; // break the recursion; bodies resolve by name
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined) {
        ok = false; // a fixed array has no tree shape; not wired
      } else {
        ok = type.def.fields.every((f) => this.canJson(f.type, visiting));
      }
    } else {
      ok = (type.def as EnumDef).variants.every((v) => v.payloads.every((p) => this.canJson(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The FromJson twin of `canJson`: every member decodable. The difference
   * from the toJson side is the impl surface: FromJson impls are conversion
   * registrations (`fromJsonImpls`), not method-table entries — there is no
   * receiver to hang a method on.
   */
  canFromJson(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return type.name !== "unit" && !isVecValue(type);
    if (type.kind === "bytes") return true;
    if (type.kind === "array") return this.canFromJson(type.elem, visiting);
    if (
      type.kind === "map" ||
      type.kind === "set" ||
      type.kind === "weak" ||
      type.kind === "fn" ||
      type.kind === "dyn" ||
      type.kind === "error" ||
      type.kind === "handle"
    ) {
      // A handle converts no tree: the host object's shape lives
      // on the host side, and the id is not a document value.
      return false;
    }
    if (this.fromJsonImpls.has(typeName(type))) return true;
    const tName = typeName(type);
    if (visiting.has(tName)) return true;
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined) {
        ok = false;
      } else {
        ok = type.def.fields.every((f) => this.canFromJson(f.type, visiting));
      }
    } else {
      ok = (type.def as EnumDef).variants.every((v) => v.payloads.every((p) => this.canFromJson(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The first member of `type` with no tree form, as the refusal names it —
   * the diagnostic twin of `canJson`, run only when the synthesis declined:
   * a Map/Set member (a table's member order is its history, not a
   * document law), a `weak`, a function value, `unit`/`V128`, a fixed
   * array. undefined when every member is convertible (the decline was the
   * runaway-name guard) or a user impl already serves the member.
   */
  jsonBlocker(type: RhoType, visiting: Set<string>): string | undefined {
    if (type.kind === "prim") {
      if (type.name === "unit") return "a 'unit' member has no tree form";
      if (isVecValue(type)) return `a '${typeName(type)}' member has no tree form`;
      return undefined;
    }
    if (type.kind === "bytes") return undefined;
    if (type.kind === "array") return this.jsonBlocker(type.elem, visiting);
    if (type.kind === "map" || type.kind === "set") {
      return `a '${typeName(type)}' member has no document order (the table's member order is its history, not a law)`;
    }
    if (type.kind === "weak") return `a '${typeName(type)}' member has no tree form`;
    if (type.kind === "fn") return "a function-value member has no tree form";
    if (type.kind === "dyn") return `a 'dyn ${type.traitName}' member has no tree form`;
    if (type.kind === "error") return undefined;
    const toJson = this.methods.get(typeName(type))?.get("toJson");
    if (toJson !== undefined && this.toJsonTraitInfo() !== undefined && typesEqual(toJson.returnType, this.toJsonTraitInfo()!.jsonType)) {
      return undefined;
    }
    const tName = typeName(type);
    if (visiting.has(tName)) return undefined;
    visiting.add(tName);
    let blocker: string | undefined;
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined) {
        blocker = "a fixed-array member is not wired for the tree";
      } else {
        for (const f of type.def.fields) {
          blocker = this.jsonBlocker(f.type, visiting);
          if (blocker !== undefined) break;
        }
      }
    } else {
      for (const v of (type.def as EnumDef).variants) {
        for (const p of v.payloads) {
          blocker = this.jsonBlocker(p, visiting);
          if (blocker !== undefined) break;
        }
        if (blocker !== undefined) break;
      }
    }
    visiting.delete(tName);
    return blocker;
  }

  /**
   * The compiler-provided ToJson impl for `type`, synthesized on demand:
   * the impl exists only once the program needs it (a `.toJson()` call, a
   * `T: ToJson` bound, a `dyn ToJson` cast), so a module that never writes
   * a tree pays nothing for it (the size law). The synthesized `T__toJson`
   * registers exactly where a user impl registers — the method table, the
   * trait-impl registry, the function order — so a user `impl ToJson for T`
   * declared anywhere simply wins (the method lookup answers before the
   * synthesis hook fires), and the impl composes with `dyn ToJson` and
   * bounds like any registered impl. Returns undefined (no default) for
   * every shape `canJson` refuses and past the runaway name guard.
   */
  ensureToJsonDefault(type: RhoType, span: Span): FnSignature | undefined {
    const prop = this.toJsonTraitInfo();
    if (prop === undefined) return undefined;
    if (
      type.kind !== "struct" &&
      type.kind !== "enum" &&
      type.kind !== "array" &&
      type.kind !== "bytes"
    ) {
      return undefined;
    }
    const tName = typeName(type);
    const mangled = `${tName}__toJson`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canJson(type, new Set())) return undefined;

    const decl = this.buildToJsonDecl(type, prop.jsonType);
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params: [{ name: "self", type, nameSpan: decl.nameSpan }],
      returnType: prop.jsonType,
      declSpan: decl.span,
    };
    sig.traitName = prop.name;
    // Register everywhere a user impl registers, BEFORE the body is queued:
    // the body's own pieces may need this very impl back (recursion).
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("toJson", sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get(prop.name) ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set(prop.name, byType);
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
   * The compiler-provided FromJson impl for `type`, synthesized on demand
   * (`T.fromJson(v)` inside `json.parseAs[T]` being the reachable site).
   * The synthesized `T__fromJson` is a plain mangled conversion — it takes
   * the tree by value and answers `Result[T, JErr]` — registered in the
   * function order like a user conversion (which mangles to the same name
   * and always wins: `fromJsonImpls` is consulted before this runs). The
   * decode arms name every failing field, and a shape that cannot decode
   * (`canFromJson`) keeps the bound's ordinary refusal.
   */
  ensureFromJsonDefault(type: RhoType, span: Span): FnSignature | undefined {
    const prop = this.fromJsonTraitInfo();
    if (prop === undefined) return undefined;
    if (
      type.kind !== "struct" &&
      type.kind !== "enum" &&
      type.kind !== "array" &&
      type.kind !== "bytes"
    ) {
      return undefined;
    }
    const tName = typeName(type);
    const mangled = `${tName}__fromJson`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canFromJson(type, new Set())) return undefined;

    // The signature registers BEFORE the body is built: a recursive shape
    // (`struct Node { next: Option[Node] }`) needs its own name back while
    // the nested decode expressions materialize, and the nested impls' own
    // registration must be settled by the time this body is checked.
    const sig: FnSignature = {
      name: mangled,
      nameSpan: showZeroSpan(),
      params: [{ name: "v", type: prop.jsonType, nameSpan: showZeroSpan() }],
      returnType: this.ctx.getOrCreateResult(type, prop.jerrType),
      declSpan: showZeroSpan(),
    };
    sig.traitName = prop.name;
    this.functions.set(mangled, sig);
    const decl = this.buildFromJsonDecl(type, prop);
    sig.nameSpan = decl.nameSpan;
    sig.declSpan = decl.span;
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const byType = this.traitImpls.get(prop.name) ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set(prop.name, byType);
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

  /** The synthesized ToJson impl declaration for one convertible shape. */
  buildToJsonDecl(type: RhoType, jsonType: RhoType): FnDecl {
    const jsonName = typeName(jsonType);
    const memberName = this.jsonMemberName(jsonType);
    let body: BlockExpr;
    switch (type.kind) {
      case "bytes":
        body = jBlock([], jJsonCtor(jsonName, "Str", [jIdent("self")]));
        break;
      case "array":
        body = this.buildArrayToJsonBody(type, jsonName);
        break;
      case "struct":
        body = type.def.isTuple
          ? jBlock(
              [],
              jJsonCtor(
                jsonName,
                "Arr",
                [jArrayLit(type.def.fields.map((f) => this.toJsonPiece(jField(jIdent("self"), f.name), f.type, jsonName)))],
              ),
            )
          : jBlock(
              [],
              jJsonCtor(
                jsonName,
                "Obj",
                [
                  jArrayLit(
                    [...type.def.fields]
                      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
                      .map((f) => jMemberLit(memberName, f.name, this.toJsonPiece(jField(jIdent("self"), f.name), f.type, jsonName))),
                  ),
                ],
              ),
            );
        break;
      case "enum":
        body = this.buildEnumToJsonBody(type, jsonName, memberName);
        break;
      default:
        body = jBlock([], jJsonCtor(jsonName, "Null", []));
    }
    return {
      kind: "FnDecl",
      isPub: false,
      name: `${typeName(type)}__toJson`,
      nameSpan: showZeroSpan(),
      params: [this.showSelfParam(type)],
      returnType: { kind: "NamedType", name: jsonName, typeArgs: [], span: showZeroSpan() },
      body,
      span: showZeroSpan(),
    };
  }

  /** The member struct of the Json shape's Obj payload (`json.Member`). */
  jsonMemberName(jsonType: RhoType): string {
    const enumType = jsonType as EnumType;
    const obj = enumType.def.variants[enumVariantIndex(enumType.def, "Obj")]!;
    const arr = obj.payloads[0]! as ArrayType;
    return (arr.elem as StructType).def.name;
  }

  /** One field's tree piece: scalars construct their variant directly,
   * composites ride the `.toJson()` method (user impl or synthesized). */
  toJsonPiece(expr: Expr, type: RhoType, jsonName: string): Expr {
    if (type.kind === "prim") {
      if (type.name === "string") {
        return jJsonCtor(jsonName, "Str", [jMethod(expr, "intoBytes", [])]);
      }
      if (type.name === "i64") return jJsonCtor(jsonName, "Int", [expr]);
      if (type.name === "i32") return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      if (type.name === "byte") return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      if (type.name === "u64") {
        // The tree's Int is an i64, so a u64 above i64's maximum has no
        // unsigned spelling to ride: the WORD crosses instead (the same law
        // an i64 field spells). Values below 2^63 carry themselves exactly;
        // the top half carries its two's-complement negative reading, which
        // the decode gate refuses — a document round-trips a u64 field
        // exactly when its values fit the tree's own integer domain.
        return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      }
      if (type.name === "u32" || type.name === "u16") {
        // The value's unsigned decimal is the JSON number: the widen to i64
        // is lossless (0..2^32-1 / 0..65535), so the Int carries the exact
        // value (4294967295 stays 4294967295, never the signed -1 reading).
        return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      }
      if (type.name === "i8" || type.name === "i16") {
        return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      }
      if (type.name === "f64") return jJsonCtor(jsonName, "Float", [expr]);
      if (type.name === "f32") return jJsonCtor(jsonName, "Float", [jCast(expr, "f64")]);
      if (type.name === "bool") return jJsonCtor(jsonName, "Bool", [expr]);
      if (type.name === "char") {
        // One scalar as a one-character JSON string (UTF-8; the serializer
        // escapes it). The interpolation is the spelling that renders a
        // scalar as text; intoBytes moves the text's bytes into the tree.
        return jJsonCtor(jsonName, "Str", [
          jMethod({ kind: "InterpStringExpr", parts: [{ kind: "expr", expr }], span: showZeroSpan() }, "intoBytes", []),
        ]);
      }
      return expr;
    }
    if (type.kind === "bytes") return jJsonCtor(jsonName, "Str", [expr]);
    return jMethod(expr, "toJson", []);
  }

  /** The array body: one element per push, the array's own order. */
  buildArrayToJsonBody(type: ArrayType, jsonName: string): BlockExpr {
    const outType: TypeExpr = {
      kind: "NamedType",
      name: "Array",
      typeArgs: [{ kind: "NamedType", name: jsonName, typeArgs: [], span: showZeroSpan() }],
      span: showZeroSpan(),
    };
    return jBlock(
      [
        jLetMut("out", jMethod(jIdent("Array"), "new", []), outType),
        {
          kind: "ForStmt",
          name: "v",
          nameSpan: showZeroSpan(),
          iterable: { kind: "expr", expr: jIdent("self") },
          body: jBlock([jStmt(jMethod(jIdent("out"), "push", [this.toJsonPiece(jIdent("v"), type.elem, jsonName)]))], undefined),
          span: showZeroSpan(),
        },
      ],
      jJsonCtor(jsonName, "Arr", [jIdent("out")]),
    );
  }

  /** The enum body: Option is nullable, Result a one-member object, the
   * Json tree itself rides through, and a user enum's payload-less variants
   * are strings while payload ones are `{"tag": name, "values": [...]}`. */
  buildEnumToJsonBody(type: EnumType, jsonName: string, memberName: string): BlockExpr {
    const base = type.def.genericBase ?? type.def.name;
    if (base === "Option" && type.def.typeArgs?.length === 1) {
      const elem = type.def.typeArgs[0]!;
      return jBlock(
        [],
        jMatch(jIdent("self"), [
          jArm(jVariantPat("Option", "None", []), jJsonCtor(jsonName, "Null", [])),
          jArm(jVariantPat("Option", "Some", [jIdentPat("v")]), this.toJsonPiece(jIdent("v"), elem, jsonName)),
        ]),
      );
    }
    if (base === "Result" && type.def.typeArgs?.length === 2) {
      const okT = type.def.typeArgs[0]!;
      const errT = type.def.typeArgs[1]!;
      return jBlock(
        [],
        jMatch(jIdent("self"), [
          jArm(
            jVariantPat("Result", "Ok", [jIdentPat("t")]),
            jJsonCtor(jsonName, "Obj", [jArrayLit([jMemberLit(memberName, "ok", this.toJsonPiece(jIdent("t"), okT, jsonName))])]),
          ),
          jArm(
            jVariantPat("Result", "Err", [jIdentPat("e")]),
            jJsonCtor(jsonName, "Obj", [jArrayLit([jMemberLit(memberName, "err", this.toJsonPiece(jIdent("e"), errT, jsonName))])]),
          ),
        ]),
      );
    }
    const arms: MatchArm[] = type.def.variants.map((variant) => {
      if (variant.payloads.length === 0) {
        return jArm(
          jVariantPat(base, variant.name, []),
          jJsonCtor(jsonName, "Str", [jMethod(jStr(variant.name), "intoBytes", [])]),
        );
      }
      const payloadExprs = variant.payloads.map((p, pi) => this.toJsonPiece(jIdent(`a${pi}`), p, jsonName));
      return jArm(
        jVariantPat(base, variant.name, variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`))),
        jJsonCtor(jsonName, "Obj", [
          jArrayLit([
            jMemberLit(memberName, "tag", jJsonCtor(jsonName, "Str", [jMethod(jStr(variant.name), "intoBytes", [])])),
            jMemberLit(memberName, "values", jJsonCtor(jsonName, "Arr", [jArrayLit(payloadExprs)])),
          ]),
        ]),
      );
    });
    return jBlock([], jMatch(jIdent("self"), arms));
  }

  /**
   * The synthesized FromJson impl declaration for one decodable shape. The
   * decode law: every failure is the trait's own `JErr { msg, pos }` with
   * `pos` at -1 (a tree carries no document offsets — only `parse`'s own
   * failures do) and a message that names the failing member, wrapped once
   * per path step (`field 'p': field 'x': missing`).
   */
  buildFromJsonDecl(type: RhoType, prop: { name: string; jsonType: RhoType; jerrType: RhoType }): FnDecl {
    const jsonName = typeName(prop.jsonType);
    const errName = typeName(prop.jerrType);
    const body = this.fromJsonBody(type, jsonName, errName, "v");
    return {
      kind: "FnDecl",
      isPub: false,
      name: `${typeName(type)}__fromJson`,
      nameSpan: showZeroSpan(),
      params: [
        {
          name: "v",
          nameSpan: showZeroSpan(),
          type: { kind: "NamedType", name: jsonName, typeArgs: [], span: showZeroSpan() },
          isSelf: false,
          span: showZeroSpan(),
        },
      ],
      returnType: {
        kind: "NamedType",
        name: "Result",
        typeArgs: [this.typeExprFor(type), { kind: "NamedType", name: errName, typeArgs: [], span: showZeroSpan() }],
        span: showZeroSpan(),
      },
      body,
      span: showZeroSpan(),
    };
  }

  /** `Result.Ok(x)` / `Result.Err(e)` — the builtin ctors resolve by the
   * expected type every arm carries. */
  resultOk(value: Expr): Expr {
    return jCall(jPath("Result", "Ok"), [value]);
  }

  resultErr(value: Expr): Expr {
    return jCall(jPath("Result", "Err"), [value]);
  }

  optionSome(value: Expr): Expr {
    return jCall(jPath("Option", "Some"), [value]);
  }

  /** The arm body that gives up: `return Result.Err(JErr { msg, pos: -1 })`.
   * `pathParts` is the member path the message names — a compile-time
   * spelling (`field 'x'`) or one carrying runtime pieces (an array
   * element's index); the empty path is the top of a synthesized body,
   * where the shape itself is the subject. */
  bailArm(pathParts: (Expr | string)[], textParts: (Expr | string)[], errName: string): Expr {
    return jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, textParts), jNeg1())))], undefined);
  }

  /** The message with the path step prefixed: `field 'x': expected a number`. */
  pathFail(pathParts: (Expr | string)[], textParts: (Expr | string)[]): Expr {
    return jInterp(pathParts.length === 0 ? textParts : [...pathParts, ": ", ...textParts]);
  }

  /** The failure wrap for a nested conversion: the inner error rides with
   * its position, the message gains this decode's path step. */
  wrapInner(pathParts: (Expr | string)[], innerIdent: string, errName: string): Expr {
    const innerMsg: Expr = pathParts.length === 0
      ? jField(jIdent(innerIdent), "msg")
      : jInterp([...pathParts, ": ", jField(jIdent(innerIdent), "msg")]);
    return this.resultErr(jErrLit(errName, innerMsg, jField(jIdent(innerIdent), "pos")));
  }

  /** A compile-time member path (`field 'x'`, `values[1]`). */
  litPath(text: string): (Expr | string)[] {
    return [text];
  }

  /** The element path of an array at runtime: `field 'xs'[i]`, or the bare
   * `element i` at the top of a body. */
  elemPath(pathParts: (Expr | string)[], indexIdent: string): (Expr | string)[] {
    return pathParts.length === 0 ? ["element ", jIdent(indexIdent)] : [...pathParts, "[", jIdent(indexIdent), "]"];
  }

  /**
   * The decode expression: answers `type` out of the tree value `expr`
   * (whose checked type is the Json tree), `return`ing the trait's error on
   * every failure. Nested conversions materialize their impl first —
   * registration precedes the body check — so the direct `X__fromJson`
   * call resolves like any plain call, user impl and synthesized default
   * alike.
   */
  decodeExpr(expr: Expr, type: RhoType, jsonName: string, errName: string, pathParts: (Expr | string)[]): Expr {
    // The tree value under a member lookup (the member prelude keeps every
    // decode's subject a binding, so re-reads are free).
    const asIntMatch = (okArms: MatchArm[]): Expr =>
      jMatch(jMethod(expr, "asInt", []), [
        ...okArms,
        jArm(
          jVariantPat("Option", "None", []),
          this.bailArm(pathParts, ["expected an integer"], errName),
        ),
      ]);
    switch (type.kind) {
      case "prim": {
        switch (type.name) {
          case "i64":
            return jMatch(expr, [
              jArm(jVariantPat(jsonName, "Int", [jIdentPat("n")]), jIdent("n")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected an integer"], errName)),
            ]);
          case "i32": {
            const low: Expr = { kind: "UnaryExpr", op: "-", operand: jInt(2147483648), span: showZeroSpan() };
            const high = jInt(2147483647);
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), low), jBin("<=", jIdent("n"), high)),
                  jBlock([], jCast(jIdent("n"), "i32")),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["value out of range for i32"]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "byte":
          case "u16":
          case "i8":
          case "i16": {
            // The same gate law byte spells, one row per narrow domain: the
            // Int must carry the value in range BEFORE the wrapping cast.
            const [lo, hi, label]: [Expr, Expr, string] =
              type.name === "byte"
                ? [jInt(0), jInt(255), "byte"]
                : type.name === "u16"
                  ? [jInt(0), jInt(65535), "u16"]
                  : type.name === "i8"
                    ? [jNegInt(128), jInt(127), "i8"]
                    : [jNegInt(32768), jInt(32767), "i16"];
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), lo), jBin("<=", jIdent("n"), hi)),
                  jBlock([], jCast(jIdent("n"), type.name)),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, [`value out of range for ${label}`]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "u32": {
            // The Int must carry the value's unsigned reading: 0..4294967295.
            // The `as u32` from i64 wraps, so the range gate has to hold
            // BEFORE the cast — the same law the i32 and byte arms spell.
            // The bound is an i64 literal directly (4294967295 does not fit
            // the default i32 spelling the unadorned literal carries).
            const u32High: Expr = {
              kind: "IntLitExpr",
              raw: "4294967295i64",
              value: 4294967295n,
              suffix: "i64",
              span: showZeroSpan(),
            };
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), jInt(0)), jBin("<=", jIdent("n"), u32High)),
                  jBlock([], jCast(jIdent("n"), "u32")),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["value out of range for u32"]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "u64": {
            // The Int must carry the value's unsigned reading, which within
            // the tree's i64 domain is 0..2^63-1 (the top half of u64's
            // range has no positive i64 spelling to arrive in — the encode
            // side documents the same limit). The `as u64` from i64 wraps,
            // so the range gate has to hold BEFORE the cast — the same law
            // the u32 arm spells.
            const u64High: Expr = {
              kind: "IntLitExpr",
              raw: "9223372036854775807i64",
              value: 9223372036854775807n,
              suffix: "i64",
              span: showZeroSpan(),
            };
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), jInt(0)), jBin("<=", jIdent("n"), u64High)),
                  jBlock([], jCast(jIdent("n"), "u64")),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["value out of range for u64"]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "bool":
            return jMatch(jMethod(expr, "asBool", []), [
              jArm(jVariantPat("Option", "Some", [jIdentPat("b")]), jIdent("b")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a bool"], errName)),
            ]);
          case "f64":
            return jMatch(expr, [
              jArm(jVariantPat(jsonName, "Int", [jIdentPat("n")]), jCast(jIdent("n"), "f64")),
              jArm(jVariantPat(jsonName, "Float", [jIdentPat("x")]), jIdent("x")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a number"], errName)),
            ]);
          case "f32":
            return jMatch(expr, [
              jArm(jVariantPat(jsonName, "Int", [jIdentPat("n")]), jCast(jCast(jIdent("n"), "f64"), "f32")),
              jArm(jVariantPat(jsonName, "Float", [jIdentPat("x")]), jCast(jIdent("x"), "f32")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a number"], errName)),
            ]);
          case "string":
            return jMatch(jMethod(expr, "asText", []), [
              jArm(jVariantPat("Option", "Some", [jIdentPat("s")]), jIdent("s")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a string (valid utf-8)"], errName)),
            ]);
          case "char":
            return jMatch(jMethod(expr, "asText", []), [
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("s")]),
                jBlock(
                  [
                    jLet("cs", jMethod(jIdent("s"), "chars", [])),
                    jStmt(
                      jIf(
                        jBin("!=", jMethod(jIdent("cs"), "len", []), jInt(1)),
                        jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["expected exactly one character"]), jNeg1())))], undefined),
                      ),
                    ),
                  ],
                  { kind: "IndexExpr", object: jIdent("cs"), indices: [jInt(0)], span: showZeroSpan() },
                ),
              ),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a character"], errName)),
            ]);
          default:
            // unit and v128 never pass canJson/canFromJson; the rest of the
            // primitive surface is i32/i64/byte/f32/f64/bool/string/char.
            return expr;
        }
      }
      case "bytes":
        return jMatch(jMethod(expr, "asStr", []), [
          jArm(jVariantPat("Option", "Some", [jIdentPat("b")]), jIdent("b")),
          jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a string"], errName)),
        ]);
      default: {
        break;
      }
    }
    // The Json tree itself rides through unchanged: identity is the fixed
    // point the round-trip law needs of every member shape.
    if (typeName(type) === jsonName) {
      return expr;
    }
    // Every named or container shape decodes through its own impl — a
    // user conversion, else the compiler-provided form — materialized
    // BEFORE the parent's body checks, so the direct call resolves like
    // any plain call and a recursive shape terminates by name (the
    // registration the signature made before its body was built).
    const mangled = this.ensureFromJsonDefault(type, showZeroSpan())?.name ?? `${typeName(type)}__fromJson`;
    return jMatch(jCall(jIdent(mangled), [expr]), [
      jArm(jVariantPat("Result", "Ok", [jIdentPat("x")]), jIdent("x")),
      jArm(jVariantPat("Result", "Err", [jIdentPat("e")]), jBlock([jReturn(this.wrapInner(pathParts, "e", errName))], undefined)),
    ]);
  }

  /** One member step deeper: `field 'ok'`, nested after the caller's path. */
  memberPath(pathParts: (Expr | string)[], field: string): (Expr | string)[] {
    return [...pathParts, "field '", field, "'"];
  }

  /** `(A, B, ...)` out of `[a0, a1, ...]` — the fixed element count is the
   * length law, each element named `path[i]`. Answers the decoded tuple
   * itself; the top-of-tree body wraps with Result.Ok. */
  decodeTupleExpr(
    expr: Expr,
    type: StructType,
    jsonName: string,
    errName: string,
    pathParts: (Expr | string)[],
  ): Expr {
    const fields = type.def.fields;
    const stmts: Stmt[] = [
      {
        kind: "ExprStmt",
        expr: jIf(
          jBin("!=", jMethod(jIdent("items"), "len", []), jInt(fields.length)),
          jBlock(
            [
              jReturn(
                this.resultErr(
                  jErrLit(
                    errName,
                    this.pathFail(pathParts, ["expected ", jInt(fields.length), " elements, found ", jMethod(jIdent("items"), "len", [])]),
                    jNeg1(),
                  ),
                ),
              ),
            ],
            undefined,
          ),
        ),
        hasSemi: true,
        span: showZeroSpan(),
      },
    ];
    const elems: Expr[] = [];
    fields.forEach((f, i) => {
      const jsonBinding = `t${i}j`;
      stmts.push(jLet(jsonBinding, { kind: "IndexExpr", object: jIdent("items"), indices: [jInt(i)], span: showZeroSpan() }));
      stmts.push(jLet(`t${i}`, this.decodeExpr(jIdent(jsonBinding), f.type, jsonName, errName, [...pathParts, "[", jInt(i), "]"])));
      elems.push(jIdent(`t${i}`));
    });
    return jMatch(expr, [
      jArm(
        jVariantPat(jsonName, "Arr", [jIdentPat("items")]),
        jBlock(stmts, { kind: "TupleExpr", elems, span: showZeroSpan() }),
      ),
      jArm(jWildcardPat(), this.bailArm(pathParts, ["expected an array"], errName)),
    ]);
  }

  /**
   * A user enum's decode: a payload-less variant is a string equal to its
   * name; a payload variant is the `{"tag": name, "values": [...]}` object
   * the ToJson side writes. The tag names the variant, `values` carries the
   * payloads in declaration order, and a tag nothing answers is the error.
   */
  decodeUserEnumExpr(
    expr: Expr,
    type: EnumType,
    jsonName: string,
    errName: string,
    pathParts: (Expr | string)[],
  ): Expr {
    const base = type.def.genericBase ?? type.def.name;
    const bare = type.def.variants.filter((v) => v.payloads.length === 0);
    const payloaded = type.def.variants.filter((v) => v.payloads.length > 0);
    const unknown = (): Expr => this.bailArm(pathParts, [`unknown variant of '${typeName(type)}'`], errName);

    // The string arm: one `==` per bare variant, right-nested through the
    // else branches; the last else refuses.
    const buildStrChain = (idx: number): Expr => {
      if (idx >= bare.length) {
        return unknown();
      }
      const variant = bare[idx]!;
      return jIf(
        jBin("==", jIdent("s"), jMethod(jStr(variant.name), "intoBytes", [])),
        jBlock([], this.resultOk(jCall(jPath(base, variant.name), []))),
        jBlock([jReturn(buildStrChain(idx + 1))], undefined),
      );
    };

    // The object arm: read `tag` as text, then one branch per payload
    // variant (the `values` array decoded element-wise), the last else
    // refusing the tag nothing answered.
    const buildObjChain = (idx: number): Expr => {
      if (idx >= payloaded.length) {
        return unknown();
      }
      const variant = payloaded[idx]!;
      const stmts: Stmt[] = [
        jLet(
          "vals",
          jMatch(jMethod(expr, "get", [jStr("values")]), [
            jArm(
              jVariantPat("Option", "Some", [jVariantPat(jsonName, "Arr", [jIdentPat("items")])]),
              jIdent("items"),
            ),
            jArm(jWildcardPat(), this.bailArm(pathParts, ["values: expected an array"], errName)),
          ]),
        ),
        {
          kind: "ExprStmt",
          expr: jIf(
            jBin("!=", jMethod(jIdent("vals"), "len", []), jInt(variant.payloads.length)),
            jBlock(
              [
                jReturn(
                  this.resultErr(
                    jErrLit(
                      errName,
                      this.pathFail(pathParts, ["values: expected ", jInt(variant.payloads.length), " payloads, found ", jMethod(jIdent("vals"), "len", [])]),
                      jNeg1(),
                    ),
                  ),
                ),
              ],
              undefined,
            ),
          ),
          hasSemi: true,
          span: showZeroSpan(),
        },
      ];
      const payloadIdents: string[] = [];
      variant.payloads.forEach((p, pi) => {
        const jsonBinding = `p${pi}j`;
        const valBinding = `p${pi}`;
        payloadIdents.push(valBinding);
        stmts.push(jLet(jsonBinding, { kind: "IndexExpr", object: jIdent("vals"), indices: [jInt(pi)], span: showZeroSpan() }));
        stmts.push(jLet(valBinding, this.decodeExpr(jIdent(jsonBinding), p, jsonName, errName, [...pathParts, "values[", jInt(pi), "]"])));
      });
      return jIf(
        jBin("==", jIdent("tag"), jStr(variant.name)),
        jBlock(stmts, this.resultOk(jCall(jPath(base, variant.name), payloadIdents.map(jIdent)))),
        jBlock([jReturn(buildObjChain(idx + 1))], undefined),
      );
    };
    const tagRead: Stmt = jLet(
      "tag",
      jMatch(jMethod(expr, "get", [jStr("tag")]), [
        jArm(
          jVariantPat("Option", "Some", [jIdentPat("t")]),
          jMatch(jMethod(jIdent("t"), "asText", []), [
            jArm(jVariantPat("Option", "Some", [jIdentPat("name")]), jIdent("name")),
            jArm(jWildcardPat(), this.bailArm(pathParts, ["tag: expected a string"], errName)),
          ]),
        ),
        jArm(jWildcardPat(), this.bailArm(pathParts, ["tag: missing"], errName)),
      ]),
    );
    const objArmBody = jBlock([tagRead], buildObjChain(0));

    const arms: MatchArm[] = [];
    if (bare.length > 0) {
      arms.push(jArm(jVariantPat(jsonName, "Str", [jIdentPat("s")]), buildStrChain(0)));
    }
    if (payloaded.length > 0) {
      arms.push(jArm(jVariantPat(jsonName, "Obj", [jWildcardPat()]), objArmBody));
    }
    if (arms.length === 2) {
      arms.push(jArm(jWildcardPat(), this.bailArm(pathParts, [`expected a string or object for '${typeName(type)}'`], errName)));
    } else {
      arms.push(jArm(jWildcardPat(), this.bailArm(pathParts, [bare.length > 0 ? `expected a string for '${typeName(type)}'` : `expected an object for '${typeName(type)}'`], errName)));
    }
    return jMatch(expr, arms);
  }

  /** The whole `fromJson` body for one shape: the top-of-tree decode with
   * its shape gate (`expected an object for 'P'`), answering Result. */
  fromJsonBody(
    type: RhoType,
    jsonName: string,
    errName: string,
    src: string,
  ): BlockExpr {
    const subject = jIdent(src);
    // The Json tree itself: identity (the tree rides through unchanged).
    if (typeName(type) === jsonName) {
      return jBlock([], this.resultOk(subject));
    }
    // Bytes decodes through the same `asStr` gate a nested Bytes member uses:
    // the tree's Str payload owns the bytes, and anything else is the usual
    // "expected a string" failure — never the tree itself wrapped as Ok.
    if (type.kind === "bytes") {
      return jBlock([], this.resultOk(this.decodeExpr(subject, type, jsonName, errName, [])));
    }
    if (type.kind === "array") {
      const elem = type.elem;
      const outType: TypeExpr = { kind: "NamedType", name: "Array", typeArgs: [this.typeExprFor(elem)], span: showZeroSpan() };
      return jBlock(
        [],
        jMatch(subject, [
          jArm(
            jVariantPat(jsonName, "Arr", [jIdentPat("items")]),
            jBlock(
              [
                jLetMut("out", jMethod(jIdent("Array"), "new", []), outType),
                jLetMut("i", jInt(0)),
                jWhile(
                  jBin("<", jIdent("i"), jMethod(jIdent("items"), "len", [])),
                  jBlock([
                    jLet("ej", { kind: "IndexExpr", object: jIdent("items"), indices: [jIdent("i")], span: showZeroSpan() }),
                    jLet("e", this.decodeExpr(jIdent("ej"), elem, jsonName, errName, this.elemPath([], "i"))),
                    jStmt(jMethod(jIdent("out"), "push", [jIdent("e")])),
                    {
                      kind: "AssignStmt",
                      target: { kind: "VarTarget", name: "i", span: showZeroSpan() },
                      op: "=",
                      value: jBin("+", jIdent("i"), jInt(1)),
                      span: showZeroSpan(),
                    },
                  ]),
                ),
              ],
              this.resultOk(jIdent("out")),
            ),
          ),
          jArm(jWildcardPat(), this.bailArm([], ["expected an array"], errName)),
        ]),
      );
    }
    if (type.kind === "struct") {
      if (type.def.isTuple) {
        return jBlock([], this.resultOk(this.decodeTupleExpr(subject, type, jsonName, errName, [])));
      }
      // The bindings are sequence-named, never field-named: a synthesized
      // body must read like compiler output, and a snake_case field would
      // otherwise name a local the style lint speaks against.
      const stmts: Stmt[] = [];
      const fieldIdents: [string, Expr][] = [];
      for (const field of type.def.fields) {
        const jsonBinding = `f${this.decodeNameSeq}j`;
        const valBinding = `f${this.decodeNameSeq}`;
        this.decodeNameSeq += 1;
        stmts.push(
          jLet(
            jsonBinding,
            jMatch(jMethod(subject, "get", [jStr(field.name)]), [
              jArm(jVariantPat("Option", "Some", [jIdentPat(jsonBinding)]), jIdent(jsonBinding)),
              jArm(jWildcardPat(), this.bailArm([], [`field '${field.name}': missing`], errName)),
            ]),
          ),
        );
        stmts.push(
          jLet(valBinding, this.decodeExpr(jIdent(jsonBinding), field.type, jsonName, errName, this.litPath(`field '${field.name}'`))),
        );
        fieldIdents.push([field.name, jIdent(valBinding)]);
      }
      return jBlock(
        [],
        jMatch(subject, [
          jArm(
            jVariantPat(jsonName, "Obj", [jWildcardPat()]),
            jBlock(stmts, this.resultOk(jStructLit(type.def.name, fieldIdents))),
          ),
          jArm(jWildcardPat(), this.bailArm([], [`expected an object for '${typeName(type)}'`], errName)),
        ]),
      );
    }
    if (type.kind === "enum") {
      const base = type.def.genericBase ?? type.def.name;
      if (base === "Option" && type.def.typeArgs?.length === 1) {
        const elem = type.def.typeArgs[0]!;
        return jBlock(
          [],
          jMatch(subject, [
            jArm(jVariantPat(jsonName, "Null", []), this.resultOk(jCall(jPath("Option", "None"), []))),
            jArm(
              jWildcardPat(),
              this.resultOk(this.optionSome(this.decodeExpr(subject, elem, jsonName, errName, []))),
            ),
          ]),
        );
      }
      if (base === "Result" && type.def.typeArgs?.length === 2) {
        const okT = type.def.typeArgs[0]!;
        const errT = type.def.typeArgs[1]!;
        return jBlock(
          [],
          jMatch(subject, [
            jArm(
              jVariantPat(jsonName, "Obj", [jWildcardPat()]),
              jMatch(jMethod(subject, "get", [jStr("ok")]), [
                jArm(
                  jVariantPat("Option", "Some", [jIdentPat("tj")]),
                  this.resultOk(this.resultOk(this.decodeExpr(jIdent("tj"), okT, jsonName, errName, this.litPath("field 'ok'")))),
                ),
                jArm(
                  jVariantPat("Option", "None", []),
                  jMatch(jMethod(subject, "get", [jStr("err")]), [
                    jArm(
                      jVariantPat("Option", "Some", [jIdentPat("ej")]),
                      this.resultOk(this.resultErr(this.decodeExpr(jIdent("ej"), errT, jsonName, errName, this.litPath("field 'err'")))),
                    ),
                    jArm(jWildcardPat(), this.bailArm([], ["expected an 'ok' or 'err' member"], errName)),
                  ]),
                ),
              ]),
            ),
            jArm(jWildcardPat(), this.bailArm([], ["expected an object"], errName)),
          ]),
        );
      }
      return jBlock([], this.decodeUserEnumExpr(subject, type, jsonName, errName, []));
    }
    return jBlock([], this.resultOk(subject));
  }

};
}
