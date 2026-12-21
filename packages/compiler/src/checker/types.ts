// The type checker, unification, widening records, the redundant-cast pair law and literal adaptation — Checker members moved verbatim from checker.ts.

import {
  BinaryExpr,
  BinaryOp,
  CallExpr,
  CastExpr,
  Expr,
  FieldExpr,
  FloatLitExpr,
  IdentExpr,
  IndexExpr,
  IntLitExpr,
  PathExpr,
  TryExpr,
  UnaryExpr,
} from "../ast.js";
import { Span } from "../span.js";
import {
  PrimName,
  PrimType,
  RhoType,
  typeName,
  typesEqual,
  wideningTarget,
} from "../types.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { I32_MAX, I32_RANGE_TEXT, intFits, intRangeMessage } from "./int-literals.js";

export function WithTypes<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Expression checking
  // ------------------------------------------------------------------

  /** The primitive type by its range-law name (the literal-law helper). */
  primByName(name: string): RhoType {
    return this.ctx.prim(name as PrimName);
  }

  /** Adapt an integer literal to the expected numeric type when representable. */
  checkIntLiteral(lit: IntLitExpr, expected: RhoType | undefined): RhoType {
    const i32 = this.ctx.i32;
    const i64 = this.ctx.i64;
    const f32 = this.ctx.f32;
    const f64 = this.ctx.f64;

    if (lit.suffix === "i32") {
      if (!intFits(lit.value, "i32")) {
        this.error(intRangeMessage(lit.raw, "i32"), lit.span);
        return { kind: "error" };
      }
      return i32;
    }
    if (lit.suffix === "i64") {
      if (!intFits(lit.value, "i64")) {
        this.error(intRangeMessage(lit.raw, "i64"), lit.span);
        return { kind: "error" };
      }
      return i64;
    }
    if (
      lit.suffix === "byte" || lit.suffix === "u32" || lit.suffix === "u64" ||
      lit.suffix === "u16" || lit.suffix === "i8" || lit.suffix === "i16"
    ) {
      const name = lit.suffix;
      if (!intFits(lit.value, name)) {
        this.error(intRangeMessage(lit.raw, name), lit.span);
        return { kind: "error" };
      }
      return this.primByName(name);
    }

    // `f32`/`f64` suffixes never reach here: the lexer turns a suffixed
    // integer spelling into a float literal token, so an IntLitExpr always
    // carries an integer (or no) suffix.

    if (expected !== undefined) {
      if (expected.kind === "prim") {
        if (expected.name === "i32") {
          if (!intFits(lit.value, "i32")) {
            this.error(intRangeMessage(lit.raw, "i32"), lit.span);
            return { kind: "error" };
          }
          return i32;
        }
        if (expected.name === "i64") {
          if (!intFits(lit.value, "i64")) {
            this.error(intRangeMessage(lit.raw, "i64"), lit.span);
            return { kind: "error" };
          }
          return i64;
        }
        if (
          expected.name === "byte" || expected.name === "u32" || expected.name === "u64" ||
          expected.name === "u16" || expected.name === "i8" || expected.name === "i16"
        ) {
          // Hex range-checks like decimals under every type: the range is
          // the type's own numeric domain (the unsigned widths have no
          // bit-pattern window — `0x1FFFFFFFFu32` is an error,
          // `0xFFFFFFFFu32` spells 4294967295 legally,
          // `0xFFFFFFFFFFFFFFFFu64` spells all ones; a signed width checks
          // its signed domain — `0xFFi8` is an error, `0x7Fi8` fits).
          const name = expected.name;
          if (!intFits(lit.value, name)) {
            this.error(intRangeMessage(lit.raw, name), lit.span);
            return { kind: "error" };
          }
          return this.primByName(name);
        }
        if (expected.name === "f32" || expected.name === "f64") {
          return expected.name === "f32" ? f32 : f64;
        }
      }
    }

    // Default: i32 with range check. The signed range is the law — an
    // unannotated literal outside -2147483648..2147483647 is refused (the
    // old wrap window that turned 2147483648 into -2147483648 is gone); a
    // leading '-' folds into the literal, so the minima spell directly.
    // A positive spelling that fits an unsigned width names that width's
    // suffix in the hint — `0xFFFFFFFF` and `0xFFFFFFFFFFFFFFFF` are exactly
    // the spellings the unsigned types exist to carry.
    if (!intFits(lit.value, "i32")) {
      const uHint =
        lit.value > I32_MAX && intFits(lit.value, "u32")
          ? `; '${lit.raw}u32' spells the value as u32`
          : lit.value > I32_MAX && intFits(lit.value, "u64")
            ? `; '${lit.raw}u64' spells the value as u64`
            : "; add an 'i64' suffix or annotate the type";
      this.error(`integer literal ${lit.raw} does not fit in i32 (${I32_RANGE_TEXT})${uHint}`, lit.span);
      return { kind: "error" };
    }
    return i32;
  }

  unify(found: RhoType, expected: RhoType, span: Span, context: string): RhoType;
  unify(found: RhoType, expected: RhoType, span: Span, context: string, expr: Expr | undefined): RhoType;
  unify(
    found: RhoType,
    expected: RhoType,
    span: Span,
    context: string,
    expr: Expr | undefined,
    cause?: { span: Span; message: string },
  ): RhoType;
  unify(
    found: RhoType,
    expected: RhoType,
    span: Span,
    context: string,
    expr?: Expr,
    cause?: { span: Span; message: string },
  ): RhoType {
    if (found.kind === "error" || expected.kind === "error") {
      return found;
    }
    if (typesEqual(found, expected)) {
      if (expr !== undefined) this.noteRedundantWideningCast(expr, expected);
      return found;
    }
    // Implicit lossless widening: a numeric expression flows into a wider
    // slot by an inserted widening. Only the concrete primitive pairs of the
    // lattice widen — a type parameter never widens (generics infer exactly,
    // so a `T` slot keeps its argument's own type), and a narrowing slot
    // keeps today's error.
    if (expr !== undefined) {
      const to = wideningTarget(found, expected);
      if (to !== undefined) {
        this.noteRedundantWideningCast(expr, expected);
        this.recordWidening(expr, found, to);
        return expected;
      }
    }
    const diag = this.error(
      `${context}: expected '${typeName(expected)}', found '${typeName(found)}'`,
      span,
    );
    // When the caller knows which written type created the expectation, the
    // mismatch carries that second place as a note — the reader sees both the
    // value that misfits and the annotation it misfits.
    if (cause !== undefined && diag !== undefined) {
      this.noteOn(diag, cause.span, cause.message);
    }
    return { kind: "error" };
  }

  /**
   * Record one inserted widening at `expr` (from `found` to the wider `to`)
   * and flip the node's recorded type to the target, the same post-hoc flip
   * the dyn upcast applies. Every lowering path that reads `typeOf` — temps,
   * stores, call arguments, binop widths — then sees the wider width, and
   * the lowerer's single evalExpr hook emits the one conversion the map
   * names.
   */
  recordWidening(expr: Expr, found: RhoType, to: PrimType): void {
    if (found.kind !== "prim") return;
    // A literal needs no conversion record: its value is exact in the wider
    // width (every i32 is an i64 value, every f32 an f64), so flipping the
    // node's recorded type alone makes the const emission spell the target
    // width directly — one instruction fewer than const-then-convert.
    if (expr.kind === "IntLitExpr" || expr.kind === "FloatLitExpr") {
      this.typeOf.set(expr, to);
      return;
    }
    this.widenings.set(expr, { from: found, to });
    this.typeOf.set(expr, to);
  }

  /**
   * The W0212 note, fired where the checker PROVES a written cast redundant:
   * `expr` sits in a slot (or under an operator) of type `slot`, and the
   * cast's operand already widens to — or already carries — that type, so
   * removing the cast leaves a program the implicit law types identically.
   * Only the consumption sites the checker decides call this; an overload
   * call's argument never does (the written cast picks the member there), so
   * every note is a true positive by construction.
   */
  noteRedundantWideningCast(expr: Expr, slot: RhoType): void {
    if (expr.kind !== "CastExpr" || slot.kind !== "prim") return;
    const inner = this.typeOf.get(expr.expr);
    if (inner === undefined || inner.kind !== "prim") return;
    const target = expr.targetType;
    if (!typesEqual(inner, slot) && wideningTarget(inner, slot) === undefined) return;
    const targetName = typeName(
      this.resolveTypeExpr(target).kind !== "error" ? this.resolveTypeExpr(target) : slot,
    );
    this.redundantCasts.push({
      cast: expr,
      from: typeName(inner),
      to: targetName,
    });
  }

  /**
   * True when the recording law would flag `expr` at `slot` — the exact
   * guard `noteRedundantWideningCast` records under, asked without
   * recording. The binary-operand sites consult it so a pair of casts can
   * be judged together before either note lands.
   */
  castWouldBeFlagged(expr: Expr | undefined, slot: RhoType): boolean {
    if (expr === undefined || expr.kind !== "CastExpr" || slot.kind !== "prim") return false;
    const inner = this.typeOf.get(expr.expr);
    if (inner === undefined || inner.kind !== "prim") return false;
    return typesEqual(inner, slot) || wideningTarget(inner, slot) !== undefined;
  }

  /** A cast operand's own primitive type, when `expr` is a cast carrying one. */
  castInnerPrim(expr: Expr | undefined): PrimType | undefined {
    if (expr === undefined || expr.kind !== "CastExpr") return undefined;
    const inner = this.typeOf.get(expr.expr);
    return inner !== undefined && inner.kind === "prim" ? inner : undefined;
  }

  /**
   * True when the expression's checked width is its OWN — no unsuffixed
   * numeric literal inside it adapts to the width the surrounding operator
   * sets, so removing a flagged cast on the operator's other side cannot
   * move it. A name, a call, a field or index read, a `try`, and a cast
   * (its result is its own written target) qualify; a binary or unary shape
   * is judged by its left spine, where the adaptation chain starts (the
   * right operand only adapts DOWN to the left's width, never up); blocks,
   * ifs, matches and collection literals stay unproven.
   */
  exprWidthIsOwn(expr: Expr): boolean {
    switch (expr.kind) {
      case "IdentExpr":
      case "PathExpr":
      case "CallExpr":
      case "FieldExpr":
      case "IndexExpr":
      case "TryExpr":
      case "CastExpr":
        return true;
      case "IntLitExpr":
      case "FloatLitExpr":
        return expr.suffix !== undefined; // a suffixed literal owns its width
      case "UnaryExpr":
        return !Checker.isAdaptingNumericLiteral(expr.operand) && this.exprWidthIsOwn(expr.operand);
      case "BinaryExpr":
        return !Checker.isAdaptingNumericLiteral(expr.left) && this.exprWidthIsOwn(expr.left);
      default:
        return false;
    }
  }

  /**
   * The W0212 notes for a binary operator's two operands, both carried at
   * `slot`. The recording's premise — the operand widens to the slot, so
   * removing the cast leaves the operator typed identically — holds on its
   * own only when the operator's width is not the cast's doing alone. A
   * PAIR of flagged casts is jointly load-bearing exactly when removing
   * BOTH moves the operator off `slot` (`a as i64 + b as i64` over i32
   * operands runs in i64 only because both casts are written:
   * checked.rho's overflow forms, font.rho's bounds sum, image.rho's blur
   * differences) — such a pair is not flagged at all: the narrower form
   * the fixes would compile into still type-checks, so the
   * revert-if-not-compiling law would bless a silent semantic change. The
   * same holds for a single left-hand cast whose sibling borrowed the
   * width (`len as i64 * 8`: the literal adapted to i64 only because the
   * cast set the multiply's width) — the left note stands only when the
   * cast's operand owns its width, and the cast is a width identity or the
   * sibling owns its width too. The operator's own law says when the width
   * moves:
   * arithmetic and bitwise run at the exact unification of the bare
   * operand types (a bitwise pair also needs them EQUAL — one
   * representation), a shift runs at its LEFT operand's width (the count
   * never widens it, so the left cast is sound only when the shift still
   * runs at `slot` with every flagged cast here removed), and a comparison
   * is exact at any common width — widening is lossless, so there a pair
   * stands unless the bare pair cannot compile at all.
   */
  noteBinaryOperandCasts(
    op: BinaryOp,
    leftExpr: Expr | undefined,
    rightExpr: Expr | undefined,
    slot: RhoType,
    rightType: RhoType,
  ): void {
    let noteLeft = this.castWouldBeFlagged(leftExpr, slot);
    let noteRight = this.castWouldBeFlagged(rightExpr, slot);
    if (noteLeft || noteRight) {
      const leftInner = this.castInnerPrim(leftExpr);
      const rightInner = this.castInnerPrim(rightExpr);
      const leftCast = leftExpr !== undefined && leftExpr.kind === "CastExpr" ? leftExpr : undefined;
      if (op === "<<" || op === ">>") {
        if (noteLeft && leftCast !== undefined && leftInner !== undefined) {
          // The shift runs at its left operand's width; the count converts
          // and never widens it (its own expected width is pinned, so it
          // cannot borrow). The left cast survives only when its operand
          // owns its width and the shift still runs at `slot` with every
          // flagged cast here removed.
          const countAfter = noteRight && rightInner !== undefined ? rightInner : rightType;
          const widthAfter = typesEqual(leftInner, slot)
            ? slot
            : wideningTarget(leftInner, countAfter);
          if (
            !this.exprWidthIsOwn(leftCast.expr) ||
            widthAfter === undefined ||
            !typesEqual(widthAfter, slot)
          ) {
            noteLeft = false;
          }
        }
        // The count's own removal never moves the shift's width: a right
        // note stands on its own.
      } else if (
        op === "==" ||
        op === "!=" ||
        op === "<" ||
        op === "<=" ||
        op === ">" ||
        op === ">="
      ) {
        if (noteLeft && noteRight && leftInner !== undefined && rightInner !== undefined) {
          if (Checker.exactWideningUnify(leftInner, rightInner) === undefined) {
            noteLeft = false;
            noteRight = false;
          }
        }
      } else {
        // Arithmetic and bitwise.
        if (noteLeft && noteRight && leftInner !== undefined && rightInner !== undefined) {
          // The pair: the operator runs at a width the two bare operand
          // types must reach exactly; a bitwise pair additionally needs
          // them equal (bitwise never widens — one representation).
          const bare =
            op === "&" || op === "|" || op === "^"
              ? typesEqual(leftInner, rightInner)
                ? leftInner
                : undefined
              : Checker.exactWideningUnify(leftInner, rightInner);
          if (bare === undefined || !typesEqual(bare, slot)) {
            noteLeft = false;
            noteRight = false;
          }
        }
        if (noteLeft && !noteRight && leftInner !== undefined && leftExpr !== undefined) {
          // The single left cast: the width survives only when the cast's
          // operand owns its width (an unsuffixed literal would re-adapt to
          // whatever expected the operator is checked under, so the recorded
          // width could be the cast's doing alone), and the cast is a width
          // identity — the sibling then re-derives under the same expected
          // it already had — or the sibling owns its width too, so the
          // operator re-unifies at the same width without the cast.
          const survives =
            leftCast !== undefined &&
            this.exprWidthIsOwn(leftCast.expr) &&
            (typesEqual(leftInner, slot) ||
              (rightExpr !== undefined && this.exprWidthIsOwn(rightExpr)));
          if (!survives) noteLeft = false;
        }
      }
    }
    if (noteLeft) this.noteRedundantWideningCast(leftExpr!, slot);
    if (noteRight) this.noteRedundantWideningCast(rightExpr!, slot);
  }

};
}
