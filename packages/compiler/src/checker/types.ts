// The type checker, unification, widening records, the redundant-cast pair law and literal adaptation.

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

/**
 * Whether a float literal's spelling names a non-zero number — the fit law's
 * "non-zero literal" half. The MANTISSA digits decide: a suffix, an
 * underscore run, a leading sign and a hex prefix cannot, and neither can a
 * dot or the exponent — `0e999`'s nines are the exponent's, not the value's,
 * so the answer scans only the digits before the exponent marker (`e`/`E`
 * in a decimal spelling, `p`/`P` in a hex one). A hex spelling answers on
 * its mantissa digits too (a-f are digits there).
 */
/** The bit width of a primitive's value word (f32 rides the 32-bit lane). */
function primBitWidth(name: PrimName): number {
  switch (name) {
    case "i8":
    case "byte":
      return 8;
    case "i16":
    case "u16":
      return 16;
    case "i32":
    case "u32":
    case "f32":
      return 32;
    default:
      return 64; // i64, u64, f64
  }
}

function isSignedPrimName(name: PrimName): boolean {
  return name === "i8" || name === "i16" || name === "i32" || name === "i64";
}

function isUnsignedPrimName(name: PrimName): boolean {
  return name === "byte" || name === "u16" || name === "u32" || name === "u64";
}

function isFloatPrimName(name: PrimName): boolean {
  return name === "f32" || name === "f64";
}

/**
 * The composition half of the W0004 redundancy proof (the direct-path guard
 * is the caller's): whether removing the cast leaves every value's bits
 * identical. The removed cast's result type can ride a FURTHER implicit
 * conversion when it is not the slot's own type, and a chain whose first hop
 * truncates or reinterprets answers different bytes than the direct widening
 * — tensors' `count as u32` at an i64 payload is the record's shape: the
 * cast's zero reading is load-bearing, and removing it lets the i32
 * sign-extend to -1 where the pinned answer is 4294967295.
 */
function castRemovalKeepsTheBits(
  inner: PrimType,
  target: PrimType,
  slot: PrimType,
  directIsIdentity: boolean,
): boolean {
  if (typesEqual(target, slot)) {
    // The cast IS the direct conversion (or the identity): an explicit
    // widening on a lattice edge lowers exactly like the inserted one (the
    // equivalence the W0004 pin holds), and an identity cast changes
    // nothing.
    return true;
  }
  const wi = primBitWidth(inner.name);
  const wt = primBitWidth(target.name);
  if (wt < wi) return false; // a narrower target truncates mid-path
  if (wt === wi) {
    // Same width: the cast is a reinterpret (or the identity). Exact only
    // when it reinterprets nothing — the same type — because the slot's
    // conversion then reads the re-read bits.
    return typesEqual(target, inner);
  }
  // A widening cast whose result rides a further implicit conversion.
  if (directIsIdentity) return false; // the direct path is the bare operand; a chain extends it
  if (isFloatPrimName(inner.name) || isFloatPrimName(target.name)) return false;
  if (isUnsignedPrimName(inner.name)) return true; // zero-extend composes into the direct zero-extend
  // A signed operand: exact only under another signed target (the
  // sign-extends compose); an unsigned target re-reads the bits first.
  return isSignedPrimName(target.name);
}

function floatLiteralSpellsNonZero(raw: string): boolean {
  let s = raw;
  for (const suffix of ["f32", "f64"]) {
    if (s.endsWith(suffix)) {
      s = s.slice(0, s.length - suffix.length);
      break;
    }
  }
  s = s.replaceAll("_", "");
  if (s.startsWith("-")) s = s.slice(1);
  const hex = /^0[xX]/.test(s);
  if (hex) s = s.slice(2);
  const marker = s.search(hex ? /[pP]/ : /[eE]/);
  if (marker >= 0) s = s.slice(0, marker);
  for (const ch of s) {
    if (ch >= "1" && ch <= "9") return true;
    if (hex && ((ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F"))) return true;
  }
  return false;
}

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

  /**
   * A float literal's type with the fit law applied: the suffix decides the
   * width (`1.5f32` is f32), an expected `f32`/`f64` types an unsuffixed
   * literal, and without either the literal is f64 — the same answer the
   * float case of checkExprInner spells. The fit
   * law (E0209): the digits must round — IEEE round-to-nearest, ties to
   * even — to a value the width can represent; a literal that rounds to
   * infinity, or a non-zero literal that rounds to zero, refuses instead of
   * silently carrying `inf` or `0.0`.
   */
  checkFloatLiteral(lit: FloatLitExpr, expected: RhoType | undefined): RhoType {
    const width =
      lit.suffix === "f32" || lit.suffix === "f64"
        ? lit.suffix
        : expected !== undefined &&
            expected.kind === "prim" &&
            (expected.name === "f32" || expected.name === "f64")
          ? expected.name
          : "f64";
    this.refuseFloatLiteralFit(lit, width);
    return width === "f32" ? this.ctx.f32 : this.ctx.f64;
  }

  /**
   * The fit refusal itself, shared by the expression path (the literal's
   * own width) and the pattern path (the scrutinee's width) and the
   * overload adaptation (the chosen parameter's width — an overload can
   * pick `f32` for a literal the first pass typed as f64). Keyed by span
   * start and width, so a site re-checked under a different width reports
   * once per width while the checker's replays stay single-report.
   */
  refuseFloatLiteralFit(lit: FloatLitExpr, width: "f32" | "f64"): void {
    const key = `${lit.span.start}:${width}`;
    if (this.floatFitRefused.has(key)) return;
    // f64 arithmetic IS the double rounding: the AST's `value` already is
    // the digits' round-to-nearest f64, so an unsuffixed (f64) literal fits
    // exactly when that value is finite-and-nonzero as spelled; an f32
    // literal rounds once more, with Math.fround.
    const rounded = width === "f32" ? Math.fround(lit.value) : lit.value;
    const neighbors: readonly [string, string] | undefined =
      rounded === Infinity || rounded === -Infinity
        ? width === "f32"
          ? (["3.4028234663852886e38", "inf"] as const)
          : (["1.7976931348623157e308", "inf"] as const)
        : rounded === 0 && floatLiteralSpellsNonZero(lit.raw)
          ? width === "f32"
            ? (["0.0", "1.401298464324817e-45"] as const)
            : (["0.0", "5e-324"] as const)
          : undefined;
    if (neighbors === undefined) return;
    this.floatFitRefused.add(key);
    const fate =
      Object.is(rounded, -0)
        ? "negative zero"
        : rounded === 0
          ? "zero"
          : rounded < 0
            ? "-infinity"
            : "infinity";
    this.error(
      `float literal '${lit.raw}' rounds to ${fate} in ${width} — the nearest representable neighbors are '${neighbors[0]}' and '${neighbors[1]}'`,
      lit.span,
      "E0209",
    );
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
    // keeps the ordinary type-mismatch error.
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
   * The W0004 note, fired where the checker PROVES a written cast redundant:
   * `expr` sits in a slot (or under an operator) of type `slot`, and the
   * cast's operand already widens to — or already carries — that type, so
   * removing the cast leaves a program the implicit law types identically.
   * Only the consumption sites the checker decides call this; an overload
   * call's argument never does (the written cast picks the member there), so
   * every note is a true positive by construction.
   */
  noteRedundantWideningCast(expr: Expr, slot: RhoType): void {
    if (expr.kind !== "CastExpr" || slot.kind !== "prim") return;
    // A synthetic cast carries a zero-width span (the range walk's i64
    // widening and the show printers' conversions are built, not written):
    // it is no source spelling to warn about, and its offset 0 would fall
    // inside the root module's span.
    if (expr.span.start === expr.span.end) return;
    const inner = this.typeOf.get(expr.expr);
    if (inner === undefined || inner.kind !== "prim") return;
    const resolved = this.resolveTypeExpr(expr.targetType);
    if (resolved.kind !== "prim") return;
    if (!this.castRemovalProofHolds(inner, resolved, slot)) return;
    this.redundantCasts.push({
      cast: expr,
      from: typeName(inner),
      to: typeName(resolved),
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
    const resolved = this.resolveTypeExpr(expr.targetType);
    return resolved.kind === "prim" && this.castRemovalProofHolds(inner, resolved, slot);
  }

  /**
   * The redundancy proof for one written cast: operand type `inner`, written
   * target `target`, consumption slot `slot`. Removal is provable only when
   * a direct implicit path exists (`inner` carries `slot`, or a lattice edge
   * widens it there) AND the composed path keeps every value's bits — see
   * `castRemovalKeepsTheBits`.
   */
  castRemovalProofHolds(inner: PrimType, target: PrimType, slot: PrimType): boolean {
    const directIsIdentity = typesEqual(inner, slot);
    if (!directIsIdentity && wideningTarget(inner, slot) === undefined) return false;
    return castRemovalKeepsTheBits(inner, target, slot, directIsIdentity);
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
   * The W0004 notes for a binary operator's two operands, both carried at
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
