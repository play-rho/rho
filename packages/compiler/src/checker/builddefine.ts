// The build-time constant override: `const NAME: T = …;` whose value a build
// supplies instead of the source. The host (the CLI's `--set NAME=value`, the
// manifest's `[build.define]`, a bundler plugin's `define`) hands the checker
// a NAME -> raw-text table; this module parses one raw text against the
// constant's declared type and synthesizes the literal expression the checker
// checks in the initializer's place. The value is a literal — an integer, a
// float, a bool or a string — checked against the declared type at compile
// time: a mismatch is an E0211 naming both the constant and the value, and an
// override naming a constant the source does not declare is a W0005 warning.

import {
  BoolLitExpr,
  Expr,
  FloatLitExpr,
  IntLitExpr,
  StringLitExpr,
} from "../ast.js";
import { Span } from "../span.js";
import { PrimType, RhoType } from "../types.js";

/** The E0211 refusal: an override value that does not fit the declared type. */
export const DEFINE_MISMATCH_CODE = "E0211";
/** The W0005 warning: an override naming a constant the source does not declare. */
export const DEFINE_UNKNOWN_CODE = "W0005";

/**
 * The int families a build override accepts, with the signed/unsigned bounds
 * the declared width imposes — the same ranges the literal law range-checks
 * adapted source literals at. The override value is external text, so the
 * check is a range compare over BigInt, never a silent wrap: `--set N=300`
 * against an i8 constant refuses instead of folding to 44.
 */
const INT_RANGES: Partial<Record<string, [bigint, bigint]>> = {
  i8: [-128n, 127n],
  i16: [-32768n, 32767n],
  i32: [-2147483648n, 2147483647n],
  i64: [-9223372036854775808n, 9223372036854775807n],
  byte: [0n, 255n],
  u16: [0n, 65535n],
  u32: [0n, 4294967295n],
  u64: [0n, 18446744073709551615n],
};

/** One int spelling: an optional sign over decimal, hex, octal or binary digits. */
const INT_TEXT = /^[+-]?(0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+|\d+)$/;
/** One float spelling: an optional sign over the decimal forms (no inf/NaN — a build override states a value, not a trap answer). */
const FLOAT_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Parse one override's raw text against the constant's declared type and
 * synthesize the literal expression the initializer becomes. Returns the
 * expression on success, or the refusal message on a mismatch — the caller
 * reports it under E0211 with the constant's name span, naming both the
 * constant and the offending value.
 *
 * The accepted pairs: an int constant (i8..i64, byte, u16, u32, u64) takes an
 * integer in its type's range (decimal, hex, octal or binary — the source
 * literal spellings); a float constant (f32, f64) takes a decimal number; a
 * bool constant takes `true` or `false`; a string constant takes the text
 * verbatim (a `--set` value arrives shell-unquoted, so no quoting law
 * applies). Everything else — a char constant, an array, struct, tuple or
 * enum constant, a generic instantiation — refuses: the Change's value
 * grammar is the scalar literal family, and an aggregate's build identity is
 * the source's own shape.
 */
export function overrideLiteral(
  type: RhoType,
  raw: string,
  span: Span,
): { ok: true; expr: Expr } | { ok: false; message: string } {
  if (type.kind !== "prim") {
    return {
      ok: false,
      message: `the declared type does not accept a build-time override — only int, float, bool and string constants do`,
    };
  }
  const prim = type as PrimType;
  switch (prim.name) {
    case "f32":
    case "f64": {
      if (!FLOAT_TEXT.test(raw)) {
        return {
          ok: false,
          message: `the value must be a decimal number (an optional sign, digits, an optional fraction and exponent)`,
        };
      }
      const value = Number(raw);
      const expr: FloatLitExpr = { kind: "FloatLitExpr", raw, value, span };
      return { ok: true, expr };
    }
    case "bool": {
      if (raw !== "true" && raw !== "false") {
        return { ok: false, message: `the value must be 'true' or 'false'` };
      }
      const expr: BoolLitExpr = { kind: "BoolLitExpr", value: raw === "true", span };
      return { ok: true, expr };
    }
    case "string": {
      // A string constant takes the override text verbatim — no escape
      // processing, no quoting law: the host's grammar is `--set NAME=value`
      // and the value is everything after the first `=`.
      const expr: StringLitExpr = { kind: "StringLitExpr", value: raw, span };
      return { ok: true, expr };
    }
    default: {
      const range = INT_RANGES[prim.name];
      if (range === undefined) {
        return {
          ok: false,
          message: `the declared type does not accept a build-time override — only int, float, bool and string constants do`,
        };
      }
      if (!INT_TEXT.test(raw)) {
        return { ok: false, message: `the value must be an integer literal (decimal, 0x, 0o or 0b, optional sign)` };
      }
      // BigInt reads the radix prefixes natively but takes no sign with them:
      // split the sign off, parse the digits, reapply.
      const negative = raw.startsWith("-");
      const digits = raw.replace(/^[+-]/, "");
      const magnitude = BigInt(digits);
      const value = negative ? -magnitude : magnitude;
      if (value < range[0] || value > range[1]) {
        return {
          ok: false,
          message: `the value does not fit the declared type's range (${range[0]} .. ${range[1]})`,
        };
      }
      const expr: IntLitExpr = { kind: "IntLitExpr", raw, value, span };
      return { ok: true, expr };
    }
  }
}

/**
 * The identity digest's input for the `content` build-id mode: the compiled
 * source with each build-time define joined in sorted-key order, separator
 * framed so no concatenation of (source, key, value) triples can collide with
 * another. The digest rides sha256.ts; this function only fixes WHAT is
 * hashed, so two builds agree on the identity exactly when source and defines
 * agree.
 */
export function contentIdentityInput(source: string, define: Record<string, string> | undefined): string {
  let text = source;
  if (define !== undefined) {
    for (const key of Object.keys(define).sort()) {
      text += "\u0000" + key + "\u0001" + define[key];
    }
  }
  return text;
}
