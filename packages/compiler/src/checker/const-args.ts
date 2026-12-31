// The type checker, the const-generic machinery: the declared scalar family
// of a `const` parameter, the constant-expression fold behind every const
// argument (`Mat[3, 4]`'s `3`, `[f64; SIZE * 2]`'s length), and the
// positional resolution of a written argument list against a declaration's
// parameter list. Checker members in the tree's mixin style.

import {
  BoolLitExpr,
  CharLitExpr,
  ConstParamDecl,
  Expr,
  FloatLitExpr,
  FnDecl,
  IdentExpr,
  IntLitExpr,
  LetStmt,
  PathExpr,
  Stmt,
  TypeExpr,
  UnaryExpr,
  BinaryExpr,
} from "../ast.js";
import { Span, mergeSpans } from "../span.js";
import { constArgText, ConstArgValue, isConstScalarName, PrimType, RhoType, typeName } from "../types.js";
import type { CheckerCtor } from "./core.js";
import {
  BYTE_MAX,
  I16_RANGE_TEXT,
  I32_RANGE_TEXT,
  I64_RANGE_TEXT,
  I8_RANGE_TEXT,
  intFits,
  U16_RANGE_TEXT,
  U32_RANGE_TEXT,
  U64_RANGE_TEXT,
} from "./int-literals.js";
import { ConstDef } from "./records.js";

/**
 * The E0213 family's voice: the const-generic law's refusals, each naming
 * what the slot needed and the shapes that satisfy it. One code per family,
 * the registry row spells the whole set.
 */
const CONST_ARG_LAW =
  "a const argument must be a literal of the parameter's scalar type, a const item, a const parameter of the enclosing declaration, or an arithmetic expression over those (E0213)";

/**
 * The value of a folded constant, as the expression a synthesized binding's
 * initializer spells: the literal of the constant's own family and width.
 * The instance body reads its const parameters through these bindings —
 * `for k in 0..R`, `Array.new(R * C, 0.0)` — so every read is an ordinary
 * immutable local the lowering initializes once at entry.
 */
function constArgValueExpr(v: ConstArgValue, span: Span): Expr {
  if (typeof v.value === "boolean") {
    const e: BoolLitExpr = { kind: "BoolLitExpr", value: v.value, span };
    return e;
  }
  if (v.type.name === "char") {
    const e: CharLitExpr = { kind: "CharLitExpr", value: Number(v.value), span };
    return e;
  }
  const value = typeof v.value === "bigint" ? v.value : BigInt(Math.trunc(v.value));
  const e: IntLitExpr = { kind: "IntLitExpr", raw: String(value), value, span };
  return e;
}

/** The declared domain of one integer family, for the out-of-range refusals. */
function familyRangeText(family: string): string {
  switch (family) {
    case "i32": return I32_RANGE_TEXT;
    case "i64": return I64_RANGE_TEXT;
    case "u32": return U32_RANGE_TEXT;
    case "u64": return U64_RANGE_TEXT;
    case "u16": return U16_RANGE_TEXT;
    case "i8": return I8_RANGE_TEXT;
    case "i16": return I16_RANGE_TEXT;
    case "byte": return `0..${BYTE_MAX}`;
    default: return "-2147483648..2147483647";
  }
}

/** A short human spelling of an expression, for the refusal messages. */
function spellExprText(expr: Expr): string {
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
      return expr.raw;
    case "BoolLitExpr":
      return expr.value ? "true" : "false";
    case "CharLitExpr":
      return `'${String.fromCodePoint(expr.value)}'`;
    case "StringLitExpr":
      return `"${expr.value.length > 12 ? `${expr.value.slice(0, 12)}…` : expr.value}"`;
    case "IdentExpr":
      return expr.name;
    case "PathExpr":
      return expr.segments.join(".");
    case "UnaryExpr":
      return `-${spellExprText(expr.operand)}`;
    case "BinaryExpr":
      return `${spellExprText(expr.left)} ${expr.op} ${spellExprText(expr.right)}`;
    case "CallExpr":
      return "<a call>";
    default:
      return "<a non-constant expression>";
  }
}

/** The written shape a refusal names, for the shapes the grammar rejects. */
function shapeName(expr: Expr): string {
  switch (expr.kind) {
    case "CallExpr":
      return "a call (a call has no compile-time value)";
    case "IdentExpr":
      return `the name '${expr.name}' (it names no constant in scope)`;
    case "PathExpr":
      return `the name '${expr.segments.join(".")}' (it names no constant in scope)`;
    case "StringLitExpr":
      return "a string literal (strings have no compile-time identity)";
    case "FloatLitExpr":
      return `the float literal '${expr.raw}' (floats are not a const-parameter family)`;
    case "ArrayLitExpr":
      return "an array literal (a constant answers one scalar value)";
    default:
      return spellExprText(expr);
  }
}

/**
 * The scalar value one registered constant carries, when it is a family a
 * const argument accepts (an integer width, `bool`, `char`). The folded
 * family answers from its recorded value; the scalar-literal family (whose
 * mentions re-evaluate the source) re-derives it from the initializer under
 * the declared type — the same reading the const-expression fold applies.
 */
function constScalarValue(cnst: ConstDef): ConstArgValue | undefined {
  const folded = cnst.value;
  if (folded !== undefined) {
    switch (folded.k) {
      case "int":
        return { type: folded.type, value: folded.value };
      case "bool":
        return { type: folded.type, value: folded.value };
      case "char":
        return { type: folded.type, value: folded.value };
      default:
        return undefined; // floats and strings name no const-argument value
    }
  }
  // The source-inlining family: read the literal under the declared type.
  const t = cnst.type;
  if (t.kind !== "prim" || !isConstScalarName(t.name)) return undefined;
  const read = (e: Expr): number | bigint | boolean | undefined => {
    if (e.kind === "UnaryExpr" && e.op === "-") {
      const inner = read(e.operand);
      if (typeof inner === "bigint") return -inner;
      if (typeof inner === "number") return -inner;
      return undefined;
    }
    switch (e.kind) {
      case "IntLitExpr":
        return t.name === "i64" || t.name === "u64" ? e.value : Number(e.value);
      case "BoolLitExpr":
        return t.name === "bool" ? e.value : undefined;
      case "CharLitExpr":
        return t.name === "char" ? e.value : undefined;
      default:
        return undefined;
    }
  };
  const v = read(cnst.init);
  return v === undefined ? undefined : { type: t, value: v };
}

export function WithConstArgs<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /** The declaration's `const` parameter of this name, if it declares one. */
  constParamDeclOf(
    decl: { typeParams?: string[]; constParams?: ConstParamDecl[] },
    paramName: string,
  ): ConstParamDecl | undefined {
    return decl.constParams?.find((c) => c.name === paramName);
  }

  /** The declaration's const-parameter names as a set (the positional test). */
  constParamNameSet(decl: { typeParams?: string[]; constParams?: ConstParamDecl[] }): Set<string> {
    return new Set((decl.constParams ?? []).map((c) => c.name));
  }

  /**
   * The declared scalar family of a `const` parameter, checked at the
   * declaration: the integer widths, `bool` and `char` — the families whose
   * values have compile-time identities. A float refuses (a float's bit
   * pattern is not its value), a string refuses (a heap reference), a
   * composite refuses (no single value to pin), an unknown type keeps the
   * resolver's own refusal.
   */
  constParamScalarType(declType: TypeExpr, span: Span, declName: string): PrimType | undefined {
    if (declType.kind === "ErrorType") return undefined;
    const t = this.resolveTypeExpr(declType);
    if (t.kind === "error") return undefined;
    if (t.kind !== "prim" || !isConstScalarName(t.name)) {
      this.error(
        `the const parameter of '${declName}' declares '${typeName(t)}' — a const parameter takes an integer type, bool or char: its argument compares by value, and a float's bit pattern (or a string's heap reference) has none (E0213)`,
        span,
        "E0213",
      );
      return undefined;
    }
    return t;
  }

  /**
   * Fold one constant expression to its value under the parameter's scalar
   * family. The accepted shapes: the literals of the family, a `const` item
   * (bare or module-qualified), a `const` parameter of the enclosing
   * instantiation (through `constBindings`), the leading `-`, and the
   * arithmetic/bitwise operators over integer leaves. Computed in exact
   * integers, range-checked into the declared type at the end — a constant
   * has one value, and no intermediate width wraps it. Division and
   * remainder by a folded zero report their own diagnostic; anything with a
   * runtime answer (a call, a mutable binding, a string) is refused by
   * name.
   */
  foldConstArgExpr(expr: Expr, paramType: PrimType, span: Span, what: string): ConstArgValue | undefined {
    const family = paramType.name;
    const fold = (e: Expr): { raw: bigint | boolean } | undefined => {
      switch (e.kind) {
        case "IntLitExpr": {
          if (family === "bool" || family === "char") {
            this.error(
              `${what}: expected a ${family === "bool" ? "'true' or 'false'" : "a character literal"}, found the integer '${(e as IntLitExpr).raw}' (E0213)`,
              e.span,
              "E0213",
            );
            return undefined;
          }
          return { raw: (e as IntLitExpr).value };
        }
        case "BoolLitExpr": {
          if (family !== "bool") {
            this.error(
              `${what}: expected a ${typeName(paramType)} constant, found '${e.value ? "true" : "false"}' (E0213)`,
              e.span,
              "E0213",
            );
            return undefined;
          }
          return { raw: e.value };
        }
        case "CharLitExpr": {
          if (family !== "char") {
            this.error(
              `${what}: expected a ${typeName(paramType)} constant, found the character literal (E0213)`,
              e.span,
              "E0213",
            );
            return undefined;
          }
          return { raw: BigInt(e.value) };
        }
        case "UnaryExpr": {
          if (e.op !== "-") {
            this.error(`${what}: '!' is not a constant form — ${CONST_ARG_LAW}`, e.span, "E0213");
            return undefined;
          }
          const inner = fold(e.operand);
          if (inner === undefined) return undefined;
          if (typeof inner.raw !== "bigint") {
            this.error(`${what}: '-' negates an integer constant, not '${inner.raw ? "true" : "false"}' (E0213)`, e.span, "E0213");
            return undefined;
          }
          return { raw: -inner.raw };
        }
        case "BinaryExpr": {
          const left = fold(e.left);
          if (left === undefined) return undefined;
          const right = fold(e.right);
          if (right === undefined) return undefined;
          if (typeof left.raw !== "bigint" || typeof right.raw !== "bigint") {
            this.error(`${what}: '${e.op}' is an integer form, and a bool is not an integer (E0213)`, e.span, "E0213");
            return undefined;
          }
          const a = left.raw;
          const b = right.raw;
          switch (e.op) {
            case "+": return { raw: a + b };
            case "-": return { raw: a - b };
            case "*": return { raw: a * b };
            case "/":
            case "%": {
              if (b === 0n) {
                this.error(
                  `${what}: '${e.op}' divides by zero — the constant must be computable at compile time, and there is no runtime to trap in (E0213)`,
                  e.span,
                  "E0213",
                );
                return undefined;
              }
              return { raw: e.op === "/" ? a / b : a % b };
            }
            case "<<": return { raw: a << (b & 63n) };
            case ">>": return { raw: a >> (b & 63n) };
            case "&": return { raw: a & b };
            case "|": return { raw: a | b };
            case "^": return { raw: a ^ b };
            default:
              this.error(
                `${what}: '${e.op}' is a comparison or short-circuit form — a constant answers a value, not a condition (E0213)`,
                e.span,
                "E0213",
              );
              return undefined;
          }
        }
        case "CallExpr": {
          // A layout constant (`sizeOf(T)` and friends): the same law the
          // expression path answers — a type's compile-time layout number,
          // folded into the integer arithmetic here. A length expression
          // never reaches the expression checker, so the fold evaluates the
          // call itself through the shared evaluator.
          const callee = e.callee.kind === "IdentExpr" ? (e.callee as IdentExpr).name : undefined;
          if (callee === "sizeOf" || callee === "alignOf" || callee === "offsetOf") {
            if (!(this.functions.has(callee) || this.genericFns.has(callee))) {
              const cv = this.layoutConstAnswer(e);
              if (cv !== undefined) return { raw: BigInt(cv) };
              return undefined; // the evaluator reported
            }
          }
          this.error(`${what}: a call has a runtime answer — ${CONST_ARG_LAW}`, e.span, "E0213");
          return undefined;
        }
        case "IdentExpr":
        case "PathExpr": {
          const name = e.kind === "IdentExpr" ? (e as IdentExpr).name : (e as PathExpr).segments.join(".");
          // A const parameter of the instantiation currently being resolved
          // (`fn mul[R, C, K](a: Mat[R, C])` at a call `mul[R, C, K2]`,
          // or a length expression naming the enclosing fn's const): the
          // active bindings answer first.
          const bound = this.constBindings?.get(name);
          if (bound !== undefined) {
            if (!this.constArgFamilyMatches(bound.type, paramType)) {
              this.error(
                `${what}: the const parameter '${name}' carries ${constArgText(bound)} of type '${typeName(bound.type)}', but this slot takes a ${typeName(paramType)} (E0213)`,
                e.span,
                "E0213",
              );
              return undefined;
            }
            return { raw: typeof bound.value === "boolean" ? bound.value : BigInt(bound.value as number | bigint) };
          }
          const cnst = this.consts.get(name);
          if (cnst !== undefined) {
            const scalar = constScalarValue(cnst);
            if (scalar === undefined) {
              this.error(
                `${what}: the constant '${name}' is a ${typeName(cnst.type)} — a const argument reads the integer, bool and char constants only (E0213)`,
                e.span,
                "E0213",
              );
              return undefined;
            }
            if (!this.constArgFamilyMatches(scalar.type, paramType)) {
              this.error(
                `${what}: the constant '${name}' is a ${typeName(scalar.type)}, but this slot takes a ${typeName(paramType)} (E0213)`,
                e.span,
                "E0213",
              );
              return undefined;
            }
            return { raw: typeof scalar.value === "boolean" ? scalar.value : BigInt(scalar.value as number | bigint) };
          }
          this.error(
            `${what}: ${shapeName(e)} — ${CONST_ARG_LAW}`,
            e.span,
            "E0213",
          );
          return undefined;
        }
        default:
          this.error(`${what}: ${shapeName(e)} — ${CONST_ARG_LAW}`, e.span, "E0213");
          return undefined;
      }
    };
    const raw = fold(expr);
    if (raw === undefined) return undefined;
    if (typeof raw.raw === "boolean") {
      return { type: paramType, value: raw.raw };
    }
    // Range law: a char must spell a code point, every integer width its
    // own domain — the constant has one value and never wraps.
    if (family === "char") {
      const v = raw.raw;
      if (v < 0n || v > 0x10ffffn) {
        this.error(`${what}: ${v} is no character code point (E0213)`, expr.span, "E0213");
        return undefined;
      }
      return { type: paramType, value: Number(v) };
    }
    if (!intFits(raw.raw, family)) {
      this.error(
        `${what}: the constant ${raw.raw} does not fit in ${family} (${familyRangeText(family)}) (E0213)`,
        expr.span,
        "E0213",
      );
      return undefined;
    }
    const value = family === "i64" || family === "u64" ? raw.raw : Number(raw.raw);
    return { type: paramType, value };
  }

  /** Whether a folded constant's family fills a slot of `slotType`. */
  constArgFamilyMatches(folded: PrimType, slotType: PrimType): boolean {
    return folded.name === slotType.name;
  }

  /**
   * The constant one bare name spells at a const-argument slot: a `const`
   * parameter of the instantiation being resolved, a registered `const`
   * item (bare or module-qualified — the name arrives merged), or the
   * tag-dispatch law's projection shape — a bound type parameter naming one
   * of its bound traits' associated consts (`T.TAG`), resolved per
   * instantiation through the head's bounds. Undefined (nothing reported)
   * when the name is neither; the caller owns the refusal, so the
   * resolution sites can keep their own voices.
   */
  constArgSpellable(name: string, span: Span, _what: string): ConstArgValue | undefined {
    const bound = this.constBindings?.get(name);
    if (bound !== undefined) return bound;
    const cnst = this.consts.get(name);
    if (cnst !== undefined) return constScalarValue(cnst) ?? undefined;
    const dot = name.indexOf(".");
    if (dot > 0 && dot < name.length - 1 && name.indexOf(".", dot + 1) === -1) {
      const head = name.slice(0, dot);
      const member = name.slice(dot + 1);
      const spellable = this.assocConstConstArg(head, member, span);
      if (spellable !== undefined) return spellable;
    }
    return undefined;
  }

  /**
   * The instance body reads its declaration's const parameters as ordinary
   * immutable locals: one synthesized `let N = <value>;` per const
   * parameter, prepended to the instance CLONE (the declaration itself
   * stays clean), annotated with the constant's own scalar type. The clone
   * is then exactly a plain fn body — the let machinery declares the
   * locals, initializes the constants, and every pass after the checker
   * sees nothing new.
   */
  prependConstParamLets(
    clone: FnDecl,
    constBindings: Map<string, ConstArgValue> | undefined,
    constParams?: ConstParamDecl[],
  ): void {
    // A method clone carries no const params of its own: the ones it reads
    // are its OWNER's (the impl's or ext block's target type), passed in.
    const heads = constParams ?? clone.constParams;
    if (heads === undefined || constBindings === undefined || constBindings.size === 0) return;
    const lets: Stmt[] = [];
    for (const c of heads) {
      const v = constBindings.get(c.name);
      if (v === undefined) continue;
      const stmt: LetStmt = {
        kind: "LetStmt",
        isMut: false,
        name: c.name,
        nameSpan: c.nameSpan,
        type: { kind: "NamedType", name: typeName(v.type), typeArgs: [], span: c.type.span },
        init: constArgValueExpr(v, c.nameSpan),
        span: mergeSpans(c.nameSpan, c.type.span),
      };
      lets.push(stmt);
    }
    if (lets.length > 0) clone.body.stmts.unshift(...lets);
  }

  /**
   * Resolve a written argument list positionally against a declaration's
   * parameter list — the law every const-generic slot follows. The list
   * maps onto the parameters IN WRITTEN ORDER and may be a prefix: each
   * written slot is judged by its parameter's kind, a `const` parameter
   * taking a constant expression (folded under the const-argument law) and
   * a type parameter a type. A bare name at a const slot reads the
   * constant it names (a `const` parameter of the enclosing instantiation,
   * or a registered `const` item); a constant expression at a type slot
   * refuses, and so does a type at a const slot — the two families stay
   * nameable apart. The returned arrays parallel the WRITTEN prefix (the
   * caller decides what an unpinned tail means: a type the call infers, a
   * const the refusal names). Undefined after reporting.
   */
  resolveTypeArgSlots(
    decl: { name: string; nameSpan: Span; typeParams?: string[]; constParams?: ConstParamDecl[] },
    written: readonly TypeExpr[],
    span: Span,
    what: string,
  ): { args: RhoType[]; constArgs: (ConstArgValue | undefined)[] } | undefined {
    const params = decl.typeParams ?? [];
    const constNames = this.constParamNameSet(decl);
    const constParamTypes = new Map<string, PrimType>();
    for (const c of decl.constParams ?? []) {
      const t = this.constParamScalarType(c.type, c.type.span, decl.name);
      if (t !== undefined) constParamTypes.set(c.name, t);
    }
    const args: RhoType[] = [];
    const constArgs: (ConstArgValue | undefined)[] = [];
    let ok = true;
    for (let i = 0; i < written.length && i < params.length; i++) {
      const slot = written[i]!;
      const paramName = params[i]!;
      if (constNames.has(paramName)) {
        const paramType = constParamTypes.get(paramName);
        if (paramType === undefined) {
          // The declaration's own scalar refusal already reported.
          args.push({ kind: "error" });
          constArgs.push(undefined);
          ok = false;
          continue;
        }
        if (slot.kind === "ConstArgTypeExpr") {
          const folded = this.foldConstArgExpr(slot.expr, paramType, slot.span, what);
          if (folded === undefined) {
            ok = false;
            args.push({ kind: "error" });
            constArgs.push(undefined);
            continue;
          }
          args.push(paramType);
          constArgs.push(folded);
          continue;
        }
        if (slot.kind === "NamedType" && slot.typeArgs.length === 0) {
          const spelled = this.constArgSpellable(slot.name, slot.span, what);
          if (spelled !== undefined && this.constArgFamilyMatches(spelled.type, paramType)) {
            args.push(paramType);
            constArgs.push(spelled);
            continue;
          }
          if (spelled !== undefined) {
            this.error(
              `${what}: '${slot.name}' is a ${typeName(spelled.type)} constant, but '${paramName}' takes a ${typeName(paramType)} (E0213)`,
              slot.span,
              "E0213",
            );
          } else {
            this.error(
              `${what}: '${slot.name}' names no constant here — the slot fills '${paramName}', a const parameter of '${decl.name}', and takes a constant expression: a literal, a const item, or arithmetic over those (E0213)`,
              slot.span,
              "E0213",
            );
          }
          ok = false;
          args.push({ kind: "error" });
          constArgs.push(undefined);
          continue;
        }
        this.error(
          `${what}: the slot fills '${paramName}', a const parameter of '${decl.name}', and takes a constant expression of type '${typeName(paramType)}' — a type names nothing there (E0213)`,
          slot.span,
          "E0213",
        );
        ok = false;
        args.push({ kind: "error" });
        constArgs.push(undefined);
        continue;
      }
      // A plain type-parameter slot.
      if (slot.kind === "ConstArgTypeExpr") {
        this.error(
          `${what}: the slot fills '${paramName}', a type parameter of '${decl.name}', and takes a type — a constant expression names a value, not a type (E0213)`,
          slot.span,
          "E0213",
        );
        ok = false;
        args.push({ kind: "error" });
        constArgs.push(undefined);
        continue;
      }
      const t = this.resolveTypeExpr(slot);
      args.push(t);
      constArgs.push(undefined);
      if (t.kind === "error") ok = false;
    }
    if (!ok) return undefined;
    return { args, constArgs };
  }
};

}
