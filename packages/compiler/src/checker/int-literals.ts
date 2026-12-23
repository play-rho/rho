// Integer literal bounds and tuple-equality element checks used by unification and operator walks — moved verbatim from checker.ts.

import {
  RhoType,
  StructDef,
  inlineEnumMembers,
  isFloatLike,
  isIntLike,
  valueStructMembers,
} from "../types.js";

// ----------------------------------------------------------------------
// Tuple equality support
// ----------------------------------------------------------------------

/**
 * The first element type of `def` that does not support `==` through the
 * BUILTIN tuple walk, or undefined when every element does. Equality is
 * defined for non-unit primitives and, recursively, for tuples whose
 * elements all support it; a struct/enum element is not answerable here —
 * the operator law falls to the structural impl walk (each element
 * dispatching through its own `Eq`, user or synthesized) and refuses with
 * this element named when that walk cannot carry the tuple either.
 */
export function firstUnsupportedTupleElem(def: StructDef): RhoType | undefined {
  for (const field of def.fields) {
    const t = field.type;
    if (t.kind === "prim" && t.name !== "unit") continue;
    if (t.kind === "struct" && t.def.isTuple && firstUnsupportedTupleElem(t.def) === undefined) {
      continue;
    }
    return t;
  }
  return undefined;
}

/**
 * The first element type of `t` that does not support the builtin structural
 * equality the `==`/`!=` operators answer for the collections, or undefined
 * when every element does. The law is the tuple comparison's own, spelled
 * once for every structural carrier: non-unit primitives (string included),
 * `Bytes`, and recursively tuples, `Array[T]` and `[T; N]` whose elements all
 * support it. Boxed enum elements are refused even when an `impl Eq` exists
 * — the collection walk compares elements inline with no per-element impl
 * dispatch (the tuple takes the impl walk instead; arrays and fixed arrays
 * keep the builtin-only law). An INLINE enum element joins the structural
 * law member-wise: its tag word plus payload words are scalars or nested
 * groups by the eligibility rule, exactly a value struct's members.
 */
/**
 * The integer literal range law: the signed ranges, with no wrap window. A
 * literal — a leading '-' folded in by the parser — must fit its type's
 * signed domain: i32 -2147483648..2147483647, i64's full domain, byte
 * 0..255. The unsigned domain is its own row: a `u32` literal ranges
 * 0..4294967295 — so `0xFFFFFFFF` spells legally as a u32 (hex and decimal
 * range-check identically; there is no bit-pattern window under a signed
 * type). The old i32 window that accepted 0..4294967295 and wrapped
 * `2147483648` into `-2147483648` silently is gone.
 */
export const I32_MIN = -2147483648n;
export const I32_MAX = 2147483647n;
export const I64_MIN = -9223372036854775808n;
export const I64_MAX = 9223372036854775807n;
export const BYTE_MAX = 255n;
export const U32_MAX = 4294967295n;
export const U16_MAX = 65535n;
export const I8_MIN = -128n;
export const I8_MAX = 127n;
export const I16_MIN = -32768n;
export const I16_MAX = 32767n;
export const U64_MAX = 18446744073709551615n;
export const I32_RANGE_TEXT = "-2147483648..2147483647";
export const I64_RANGE_TEXT = "-9223372036854775808..9223372036854775807";
export const U32_RANGE_TEXT = "0..4294967295";
export const U64_RANGE_TEXT = "0..18446744073709551615";
export const U16_RANGE_TEXT = "0..65535";
export const I8_RANGE_TEXT = "-128..127";
export const I16_RANGE_TEXT = "-32768..32767";

/** True when `value` (a unary minus folded in, so possibly negative) fits `name`'s range. */
export function intFits(value: bigint, name: string): boolean {
  switch (name) {
    case "i32":
      return value >= I32_MIN && value <= I32_MAX;
    case "i64":
      return value >= I64_MIN && value <= I64_MAX;
    case "byte":
      return value >= 0n && value <= BYTE_MAX;
    case "u32":
      return value >= 0n && value <= U32_MAX;
    case "u64":
      return value >= 0n && value <= U64_MAX;
    case "u16":
      return value >= 0n && value <= U16_MAX;
    case "i8":
      return value >= I8_MIN && value <= I8_MAX;
    case "i16":
      return value >= I16_MIN && value <= I16_MAX;
    case "f32":
    case "f64":
      return true; // the expectation-driven check accepts any integer spelling
    default:
      return false;
  }
}

/** The out-of-range message for `name`: it names the range the code refuses. */
export function intRangeMessage(raw: string, name: string): string {
  const range =
    name === "i32"
      ? I32_RANGE_TEXT
      : name === "i64"
        ? I64_RANGE_TEXT
        : name === "u32"
          ? U32_RANGE_TEXT
          : name === "u64"
            ? U64_RANGE_TEXT
            : name === "u16"
              ? U16_RANGE_TEXT
              : name === "i8"
                ? I8_RANGE_TEXT
                : name === "i16"
                  ? I16_RANGE_TEXT
                  : "0..255";
  return `integer literal ${raw} is out of range for ${name} (${range})`;
}

/**
 * The clause the mismatched-operand error appends when the pair is an
 * integer with a float: no widening edge crosses the int/float line, so the
 * refusal names the explicit spellings instead of leaving the newcomer at
 * the cast's door unhinted.
 */
export function intFloatMixHint(left: RhoType, right: RhoType): string {
  const mixed = (isIntLike(left) && isFloatLike(right)) || (isFloatLike(left) && isIntLike(right));
  return mixed
    ? " — integers and floats never mix implicitly; cast one side with 'as' first"
    : "";
}

export function firstUnsupportedEqElem(t: RhoType): RhoType | undefined {
  switch (t.kind) {
    case "prim":
      return t.name === "unit" ? t : undefined;
    case "bytes":
      return undefined;
    case "array":
      return firstUnsupportedEqElem(t.elem);
    case "enum":
      // An INLINE enum element (or the compared value itself) supports the
      // structural law member-wise: the tag word plus the payload words —
      // every member is a scalar or another group by the inline
      // eligibility rule, so the walk recurses and answers clean. A boxed
      // enum keeps the element refusal: its payload slots live behind a
      // pointer, and the builtin walk never dereferences.
      if (t.def.inline === true) {
        for (const m of inlineEnumMembers(t.def)) {
          const bad = firstUnsupportedEqElem(m.type);
          if (bad !== undefined) return bad;
        }
        return undefined;
      }
      return t;
    case "struct": {
      const fa = t.def.fixArray;
      if (fa !== undefined) return firstUnsupportedEqElem(fa.elem);
      // A slice compares through its element: Slice[T] == needs T ==, the
      // same law Array[T] == spells.
      if (t.def.slice !== undefined) return firstUnsupportedEqElem(t.def.slice.elem);
      // A value struct (an inline group element, or the compared value
      // itself in a nested carrier) supports the structural law member-wise
      // — its fields are non-heap by the eligibility rule, so every member
      // is a scalar or another group and recurses here.
      if (t.def.value === true) {
        for (const m of valueStructMembers(t.def)) {
          const bad = firstUnsupportedEqElem(m.type);
          if (bad !== undefined) return bad;
        }
        return undefined;
      }
      if (!t.def.isTuple) return t;
      return firstUnsupportedTupleElem(t.def);
    }
    default:
      return t;
  }
}

