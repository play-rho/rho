// The lowering pass, Show text, format-spec interpolation pieces, Bytes literals — Lowerer members moved verbatim from lower.ts.

import {
  BytesLitExpr,
  Expr,
  InterpFormatSpec,
  InterpStringExpr,
} from "../ast.js";
import {
  SPEC_FLAG_CENTER,
  SPEC_FLAG_GROUP,
  SPEC_FLAG_LEFT,
  SPEC_FLAG_PLUS,
  SPEC_FLAG_PREFIX,
  SPEC_FLAG_UPPER,
  SPEC_FLAG_ZERO,
} from "../wasm/fmt_spec.js";
import { InterpPieceKind, IrInstr, IrLocal } from "../ir.js";
import {
  BYTES_TYPE,
  FORMATTER_FOR_KIND,
  I32_TYPE,
  STRING_TYPE,
  isStringType,
  textFormatter,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithText<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  /**
   * Evaluate `expr` into a fresh owned string: the value itself when it is a
   * string, its text otherwise.
   */
  evalAsText(expr: Expr, label: string): IrLocal | undefined {
    // A Show site first: the checker resolved this expression to a `show`
    // dispatch (a user impl or a compiler-provided default printer), so the
    // text is the string that call returns — from here it takes the exact
    // path a printed string already takes. `dyn Show` rides the vtable
    // thunk: the box is consumed by the call, the returned string by the
    // consumer of this text.
    const show = this.check.showCalls.get(expr);
    if (show !== undefined) {
      if (show.kind === "fn") {
        const value = this.evalToTemp(expr, `${label}.self`);
        if (value === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, label);
        this.emit({ k: "call", dst: text.index, func: show.name, args: [value.index] });
        return text;
      }
      const recv = this.evalToTemp(expr, `${label}.self`);
      if (recv === undefined) return undefined;
      const text = this.newTemp(STRING_TYPE, label);
      // The box rides the env slot only (the thunk's first parameter is the
      // box itself), exactly like a `.show()` method call on a dyn value.
      this.emitCallIndirect(recv, [], [], STRING_TYPE, text, show.methodIndex);
      return text;
    }
    const type = this.typeOf(expr);
    if (isStringType(type)) return this.evalToTemp(expr, label);
    if (type.kind === "prim" && type.name === "bool") {
      const value = this.evalToTemp(expr, `${label}.bool`);
      if (value === undefined) return undefined;
      const text = this.newTemp(STRING_TYPE, label);
      // Declared before the branches, so that its home is this block and the
      // RC pass does not drop it where a branch ends.
      this.emit({ k: "declareLocal", local: text.index });
      const word = (value: string): IrInstr[] => {
        const entry = this.addString(value);
        return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
      };
      this.emit({ k: "if", cond: value.index, then: word("true"), else: word("false") });
      return text;
    }
    const formatter = textFormatter(type);
    if (formatter === undefined) {
      // Rejected by the checker: evaluate for its side effects only.
      this.evalExpr(expr, undefined);
      return undefined;
    }
    const value = this.evalToTemp(expr, `${label}.value`);
    if (value === undefined) return undefined;
    const text = this.newTemp(STRING_TYPE, label);
    this.emit({ k: "call", dst: text.index, func: formatter, args: [value.index] });
    return text;
  }

  /**
   * Whether a spec changes nothing against the plain interpolation of the
   * same value: every knob at its default. Such a piece takes the plain
   * path, so `"${v:d}"` stays byte-identical to `"${v}"` (and keeps the
   * scalar-append fast path). The checker has already refused the specs that
   * do not apply to the piece's type, so a surviving all-default spec means
   * the same output on every accepted type. A dynamic width or precision is
   * never a no-op — its value is a run-time fact.
   */
  specIsNoop(spec: InterpFormatSpec): boolean {
    return (
      (spec.align === undefined || spec.align === "right") &&
      !spec.zero &&
      !spec.plus &&
      !spec.group &&
      !spec.prefix &&
      spec.width === 0 &&
      spec.widthExpr === undefined &&
      !spec.hasPrec &&
      spec.precExpr === undefined &&
      (spec.type === undefined || spec.type === "d")
    );
  }

  /**
   * `"${expr:spec}"`: the value's text through the spec formatters — the
   * runtime helpers behind the mini-grammar, each a documented std/fmt law
   * (see wasm/fmt_spec.ts). Floats take their shortest form, or with `.N`
   * the exact fixed digits with the snap, or with `e`/`E` the exact
   * scientific digits; integers take the signed radix form with optional
   * grouping and prefix; strings take truncation and alignment; bool and
   * char (width and alignment only, per the checker) ride the string
   * padder. A width or precision spelled `${expr}` evaluates the
   * expression into a temp and hands the word to the same helpers — the
   * piece cannot stay on any compile-time constant path. Returns the
   * formatted string as a fresh owned temp.
   */
  /**
   * The alignment flags a string/bool/char spec piece hands the runtime
   * string helper: no letter written is the plain forms' left default
   * (LEFT), `<` forces the same, `>` right-aligns (no bit — the helper's
   * bare default pads left) and `^` centers.
   */
  plainSpecFlags(spec: InterpFormatSpec): number {
    if (spec.align === "center") return SPEC_FLAG_CENTER;
    if (spec.align === "right") return 0;
    return SPEC_FLAG_LEFT;
  }

  lowerSpecPiece(expr: Expr, spec: InterpFormatSpec): IrLocal | undefined {
    const type = this.typeOf(expr);
    const upper = spec.type === "X" ? SPEC_FLAG_UPPER : 0;
    const flags =
      (spec.align === "left" ? SPEC_FLAG_LEFT : 0) |
      (spec.align === "center" ? SPEC_FLAG_CENTER : 0) |
      (spec.zero ? SPEC_FLAG_ZERO : 0) |
      (spec.plus ? SPEC_FLAG_PLUS : 0) |
      (spec.group ? SPEC_FLAG_GROUP : 0) |
      (spec.prefix ? SPEC_FLAG_PREFIX : 0) |
      upper;
    const widthTemp = (label: string): IrLocal =>
      spec.widthExpr !== undefined ? this.evalToTemp(spec.widthExpr, label)! : this.i32Temp(spec.width, label);
    const precTemp = (label: string): IrLocal =>
      spec.precExpr !== undefined ? this.evalToTemp(spec.precExpr, label)! : this.i32Temp(spec.prec, label);
    const radixCode =
      spec.type === "x" || spec.type === "X" ? 16 : spec.type === "o" ? 8 : spec.type === "b" ? 2 : 10;
    const constTemp = (value: number, label: string): IrLocal => {
      const temp = this.newTemp(I32_TYPE, label);
      this.emit({ k: "const", dst: temp.index, wasm: "i32", value });
      return temp;
    };
    const name = type.kind === "prim" ? type.name : undefined;
    switch (name) {
      case "i32":
      case "byte":
      case "u32":
      case "u64":
      case "u16":
      case "i8":
      case "i16":
      case "i64": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func:
            name === "i64"
              ? "rho_fmt_i64_spec"
              : name === "u64"
                ? "rho_fmt_u64_spec"
                : name === "byte"
                  ? "rho_fmt_byte_spec"
                  : name === "u32"
                    ? "rho_fmt_u32_spec"
                    // The narrow words ride the i32 spec printer: their
                    // canonical value is the decimal (u16's is non-negative).
                    : "rho_fmt_i32_spec",
          args: [
            value.index,
            widthTemp("spec.width").index,
            constTemp(flags, "spec.flags").index,
            constTemp(radixCode, "spec.radix").index,
          ],
        });
        return text;
      }
      case "f64":
      case "f32": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        let text = this.newTemp(STRING_TYPE, "spec.text");
        if (spec.hasPrec && (spec.type === "e" || spec.type === "E")) {
          // The exact scientific digits — std/fmt.f64Exp's law.
          this.emit({
            k: "call",
            dst: text.index,
            func: name === "f64" ? "rho_fmt_f64_exp" : "rho_fmt_f32_exp",
            args: [
              value.index,
              precTemp("spec.prec").index,
              constTemp(spec.type === "E" ? 1 : 0, "spec.upper").index,
            ],
          });
        } else if (spec.hasPrec) {
          // The exact fixed digits with the snap — std/fmt.fixed's law.
          this.emit({
            k: "call",
            dst: text.index,
            func: name === "f64" ? "rho_fmt_f64_fixed" : "rho_fmt_f32_fixed",
            args: [value.index, precTemp("spec.prec").index],
          });
        } else if (spec.type === "e" || spec.type === "E") {
          // The scientific layout of the shortest digits at every magnitude.
          this.emit({
            k: "call",
            dst: text.index,
            func:
              name === "f64"
                ? spec.type === "E"
                  ? "rho_fmt_f64_sci_upper"
                  : "rho_fmt_f64_sci"
                : spec.type === "E"
                  ? "rho_fmt_f32_sci_upper"
                  : "rho_fmt_f32_sci",
            args: [value.index],
          });
        } else {
          // No precision and no exponent type: the piece keeps the plain
          // interpolation's default text; only the padding knobs apply.
          this.emit({
            k: "call",
            dst: text.index,
            func: name === "f64" ? "rho_fmt_f64" : "rho_fmt_f32",
            args: [value.index],
          });
        }
        if (spec.width > 0 || spec.widthExpr !== undefined || flags !== 0) {
          const padded = this.newTemp(STRING_TYPE, "spec.padded");
          this.emit({
            k: "call",
            dst: padded.index,
            func: "rho_fmt_pad",
            args: [text.index, widthTemp("spec.width").index, constTemp(flags, "spec.flags").index],
          });
          text = padded;
        }
        return text;
      }
      case "string": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func: "rho_fmt_str_spec",
          args: [
            value.index,
            spec.precExpr !== undefined ? this.evalToTemp(spec.precExpr, "spec.prec")!.index : constTemp(spec.hasPrec ? spec.prec : 0, "spec.prec").index,
            widthTemp("spec.width").index,
            // Spec's string law absorbs the number knobs; the truncation and
            // the alignment are all that reach the helper. No letter written
            // rides in as LEFT — the plain forms sit left by default.
            constTemp(this.plainSpecFlags(spec), "spec.flags").index,
          ],
        });
        return text;
      }
      case "bool": {
        const word = this.evalAsText(expr, "spec.value");
        if (word === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func: "rho_fmt_str_spec",
          args: [word.index, constTemp(0, "spec.prec").index, widthTemp("spec.width").index, constTemp(this.plainSpecFlags(spec), "spec.flags").index],
        });
        return text;
      }
      case "char": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        const word = this.newTemp(STRING_TYPE, "spec.word");
        this.emit({ k: "call", dst: word.index, func: "rho_fmt_char", args: [value.index] });
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func: "rho_fmt_str_spec",
          args: [word.index, constTemp(0, "spec.prec").index, widthTemp("spec.width").index, constTemp(this.plainSpecFlags(spec), "spec.flags").index],
        });
        return text;
      }
      default:
        // Rejected by the checker: evaluate for its side effects only.
        return this.evalAsText(expr, "spec.value");
    }
  }

  /** A fresh i32 temp holding a constant. */
  i32Temp(value: number, label: string): IrLocal {
    const temp = this.newTemp(I32_TYPE, label);
    this.emit({ k: "const", dst: temp.index, wasm: "i32", value });
    return temp;
  }

  /**
   * A bytes literal `b"\xFF\x00"`: one preallocated Bytes object, then one
   * push per content byte. `Bytes.new(n)` sizes the buffer for the content
   * up front (the runtime's 8-byte starter clamp keeps the growth law), so
   * no push ever regrows. Every mention is a fresh object — a Bytes is
   * mutable and reference-counted, so unlike a string literal it can never
   * share one immortal pool copy. Each push reads the receiver through the
   * loadLocal temp shape the method sugar produces, so the RC pass's
   * borrowed-call rewrite applies exactly as it does to a written
   * `b.push(v)` chain: the object moves once, into the destination.
   */
  lowerBytesLit(expr: BytesLitExpr, dst: IrLocal | undefined): void {
    if (dst === undefined) return;
    const obj = this.newTemp(BYTES_TYPE, "bytes.lit");
    const len = this.emitConstI32(expr.bytes.length, "bytes.litLen");
    this.emit({ k: "call", dst: obj.index, func: "rho_bytes_new_cap", args: [len.index] });
    for (const byte of expr.bytes) {
      const recv = this.readLocal(obj, "bytes.litRecv");
      if (recv === undefined) return;
      const value = this.emitConstI32(byte, "bytes.litByte");
      this.emit({ k: "call", func: "rho_bytes_push", args: [recv.index, value.index] });
    }
    this.emit({ k: "storeLocal", dst: dst.index, src: obj.index, wasm: "i32" });
  }

  /**
   * `"a${x}b"`: evaluate every piece into a temp (text pieces are static
   * immortal strings, so they cost no allocation) and join them with one
   * n-ary concat — one size pass, one allocation, one copy per piece.
   *
   * Integer, byte and char pieces skip the format-to-temp-string round trip:
   * their raw value rides the concat and is written straight into the result
   * buffer, so an interpolation of numbers allocates once, not once per
   * numeric piece. Floats and bools keep the string-piece path (the float
   * formatter needs its bignum scratch; bools are static immortal words).
   */
  lowerInterpString(expr: InterpStringExpr, dst: IrLocal | undefined): void {
    const pieces: IrLocal[] = [];
    const pieceKinds: InterpPieceKind[] = [];
    let allStrings = true;
    for (const part of expr.parts) {
      let piece: IrLocal | undefined;
      let kind: InterpPieceKind = "str";
      if (part.kind === "text") {
        if (dst === undefined) continue;
        const entry = this.addString(part.value);
        if (entry.len === 0) continue;
        piece = this.newTemp(STRING_TYPE, "interp.text");
        this.emit({ k: "loadStaticString", dst: piece.index, dataOffset: entry.offset, len: entry.len });
      } else {
        const spec = "spec" in part ? part.spec : undefined;
        if (spec !== undefined && !this.specIsNoop(spec)) {
          // `${expr:spec}`: the spec formatters produce the piece's text, so
          // the piece rides the concat as a plain string. Without a
          // destination the expression runs for its effects only.
          if (dst === undefined) {
            this.evalExpr(part.expr, undefined);
          } else {
            piece = this.lowerSpecPiece(part.expr, spec);
          }
        } else {
          const scalarKind = this.interpScalarKind(part.expr);
          if (scalarKind !== undefined && dst !== undefined) {
            piece = this.evalToTemp(part.expr, "interp.part");
            kind = scalarKind;
          } else {
            piece = this.evalAsText(part.expr, "interp.part");
          }
        }
      }
      if (piece !== undefined) {
        pieces.push(piece);
        pieceKinds.push(kind);
        if (kind !== "str") allStrings = false;
      }
    }
    if (dst === undefined) return;
    if (pieces.length === 1) {
      // A lone string piece is the result itself. A lone scalar piece has no
      // other piece to ride along with, so format it into a string as before.
      if (allStrings) {
        this.emit({ k: "storeLocal", dst: dst.index, src: pieces[0]!.index, wasm: "i32" });
      } else {
        const text = this.newTemp(STRING_TYPE, "interp.part");
        this.emit({
          k: "call",
          dst: text.index,
          func: FORMATTER_FOR_KIND[pieceKinds[0]!],
          args: [pieces[0]!.index],
        });
        this.emit({ k: "storeLocal", dst: dst.index, src: text.index, wasm: "i32" });
      }
    } else if (pieces.length >= 2) {
      this.emit({
        k: "concatN",
        dst: dst.index,
        pieces: pieces.map((p) => p.index),
        ...(allStrings ? {} : { pieceKinds }),
      });
    }
  }

  /** The concat piece kind that formats `expr` directly, or undefined when the
   * piece keeps the string path (strings, floats, bools, non-primitives). */
  interpScalarKind(expr: Expr): InterpPieceKind | undefined {
    const type = this.typeOf(expr);
    if (type.kind !== "prim") return undefined;
    switch (type.name) {
      case "i32":
      case "u16":
      case "i8":
      case "i16":
        // The narrow words ride the i32 piece: their canonical i32 value IS
        // their decimal (u16's is non-negative, i8/i16 carry the sign).
        return "i32";
      case "byte":
        return "byte";
      case "u32":
        return "u32";
      case "u64":
        return "u64";
      case "i64":
        return "i64";
      case "char":
        return "char";
      default:
        return undefined;
    }
  }

  /**
   * The specialized scalar-append shape: `s += "${expr}"` whose interpolation
   * carries exactly one scalar piece (char/i32/byte/i64) and no other text.
   * Returns the runtime helper that formats the scalar straight into the
   * accumulator's buffer (`rho_str_concat_char` and friends) plus the piece
   * expression, or undefined when the value keeps the generic append path —
   * the generic path formats the scalar into a fresh one-value string first,
   * one allocation and one drop per appended character or digit. The helpers
   * consume the receiver exactly like `rho_str_concat`, so every append site's
   * RC shape is unchanged.
   */
  scalarAppendTarget(value: Expr): { func: string; expr: Expr } | undefined {
    // A bare char expression (`s += c`) is the same scalar append with no
    // interpolation wrapper at all: the helper formats the code point
    // straight into the accumulator's buffer.
    const vt = this.typeOf(value);
    if (vt.kind === "prim" && vt.name === "char") {
      return { func: "rho_str_concat_char", expr: value };
    }
    if (value.kind !== "InterpStringExpr") return undefined;
    let scalar: { func: string; expr: Expr } | undefined;
    for (const part of (value as InterpStringExpr).parts) {
      if (part.kind === "text") {
        if (part.value.length > 0) return undefined;
      } else {
        // A spec'd piece formats through its own helpers, not the raw-scalar
        // append — unless the spec is a no-op, which keeps the fast path.
        if (part.spec !== undefined && !this.specIsNoop(part.spec)) return undefined;
        if (scalar !== undefined) return undefined;
        const kind = this.interpScalarKind(part.expr);
        if (kind === undefined) return undefined;
        const func =
          kind === "char"
            ? "rho_str_concat_char"
            : kind === "i32"
              ? "rho_str_concat_i32"
              : kind === "byte"
                ? "rho_str_concat_byte"
                : kind === "u32"
                  ? "rho_str_concat_u32"
                  : kind === "u64"
                    ? "rho_str_concat_u64"
                    : "rho_str_concat_i64";
        scalar = { func, expr: part.expr };
      }
    }
    return scalar;
  }
};
}
