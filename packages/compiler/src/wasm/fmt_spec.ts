/**
 * The spec formatters behind `${expr:spec}` string interpolation: width,
 * precision, alignment, sign and radix knobs applied by the runtime, with the
 * same laws the std/fmt `Spec` struct documents (the interpolation
 * mini-grammar is scoped to exactly those knobs). Nothing here re-implements a
 * second formatting law — each helper mirrors one documented std/fmt law:
 *
 * - `rho_fmt_f64_fixed(v, prec)` and the f32 twin are std/fmt.fixed's exact
 *   twins: one rounding of the true m * 2^e expansion at the final decimal
 *   digit (ties away from zero, the rounding run over exact multi-limb
 *   arithmetic like fmt_float's), the emitter's SNAP (a rounded-zero
 *   magnitude loses its minus), nan/inf/-inf bare. No padding — Spec's
 *   padding is `rho_fmt_pad`'s law, and the lowering composes the two.
 * - `rho_fmt_i32_spec` / `rho_fmt_i64_spec` / `rho_fmt_byte_spec` are
 *   std/fmt.i64's law: values print SIGNED in every radix (-255 in hex is
 *   "-ff", never "ffffff01"; `byte` rides the unsigned 0..255 spelling),
 *   '+' exactly when no '-' was written, zeros go AFTER the sign, `upper`
 *   affects only the hex letters, a radix outside {2, 8, 16} behaves as 10,
 *   and the padding honors `<` / `0` exactly like Spec's own.
 * - `rho_fmt_pad(body, width, flags)` is Spec's padding law at the string
 *   level: `<` pads on the right, `0` pads with zeros after the leading sign
 *   (numbers only — the nan/inf bodies keep spaces, Spec's own exception),
 *   and `+` prepends a plus to a finite body that carries no '-'. Width is
 *   counted in characters, so a padded multibyte char still fills the width.
 * - `rho_fmt_str_spec(s, prec, width, flags)` is std/fmt.str: a positive
 *   `prec` truncates from the left edge to that many characters (a truncated
 *   string never splits a code point; an invalid byte counts as one
 *   character), then spaces pad. The number knobs never reach it.
 *
 * Every helper that takes a string consumes it (returns a fresh string), so
 * the RC pass's default call discipline owns the argument unchanged.
 *
 * The helpers are put into a module only when the interpolation lowering
 * calls one (the textHelpers demand law), and the bignum scratch lives in the
 * runtime's low-memory working area next to the shortest-form formatter's,
 * which no helper here calls (see the memory map in ir.ts).
 */

import { body } from "./asm.js";
import { ValType } from "./encoder.js";
import { STRING_TYPE_TAG } from "../types.js";
import type { IndexOf } from "./fmt_float.js";

/**
 * The flag bits the interpolation lowering packs into every spec call's
 * `flags` word. They mirror Spec's bool fields one-to-one: `left` is Spec's
 * `left`, `zero` its `zero`, `plus` its `plus`, and `upper` its `upper` (hex
 * letters only, per Spec's own law). `center` is the `^` alignment (the
 * extra pad character goes on the right, Rust's own reading), `group` the
 * `,` digit-grouping knob, and `prefix` the `#` radix prefix.
 */
export const SPEC_FLAG_LEFT = 1;
export const SPEC_FLAG_ZERO = 2;
export const SPEC_FLAG_PLUS = 4;
export const SPEC_FLAG_UPPER = 8;
export const SPEC_FLAG_CENTER = 16;
export const SPEC_FLAG_GROUP = 32;
export const SPEC_FLAG_PREFIX = 64;

/**
 * The spec formatters' low-memory working area (1084..1932, between the
 * shortest-form formatter's area and the hash-table staging — see the memory
 * map in ir.ts). A bignum is its limb count word, then little-endian limbs,
 * exactly like fmt_float's cells.
 */
const LIMBS = 48;
const BIG_BYTES = 4 * (LIMBS + 1);
/** Digit groups bound: N < 2^1062 has at most 320 digits, so 36 groups. */
const GROUPS = 48;
const SPEC_N = 1084; // the exact integer N = round(|v| * 10^prec)
const SPEC_TMP = SPEC_N + BIG_BYTES; // the round-up one
const SPEC_GROUPS = SPEC_TMP + BIG_BYTES; // i32 per 9-digit group of N
const SPEC_DIGITS = SPEC_GROUPS + 4 * GROUPS; // the integer formatters' digit bytes
/** The exponent form's spare bignum cell (remainder accumulation), in the free gap. */
const SPEC_AUX = 1736;
/**
 * The exponent form's small-scalar addend cell. The group area is written
 * only after the scaling has finished, so the dead scaling scratch shares
 * it — the cells never hold live numbers at the same time.
 */
const SPEC_STAGING = SPEC_GROUPS;

/** Where a string keeps its length and its bytes, after the header and the type tag. */
const STR_LEN = 12;
const STR_CAP = 16;
const STR_DATA = 20;

const I = ValType.I32;
const J = ValType.I64;
const F64T = ValType.F64;
const F32T = ValType.F32;

// ---------------------------------------------------------------------------
// Bignum primitives the fixed path needs beyond fmt_float's set
// ---------------------------------------------------------------------------

/** `rho_big_shr(p: i32, bits: i32)`: divides the number in `p` by 2^bits. */
function bigShrBody(): Uint8Array {
  const b = body({ p: "i32", bits: "i32" }, { len: "i32", ws: "i32", bs: "i32", i: "i32", top: "i32" });
  b.get("p").i32Load().set("len");
  b.get("len").i32Eqz().if_(() => b.ret());
  b.get("bits").i32(5).i32ShrU().set("ws");
  b.get("bits").i32(31).i32And().set("bs");
  // Whole limbs drop off the bottom: everything moves down by `ws` limbs.
  b.get("ws").i32(0).i32GtS().if_(() => {
    // More whole limbs than the number holds: it becomes zero.
    b.get("ws").get("len").i32GeS().if_(() => {
      b.get("p").i32(0).i32Store();
      b.ret();
    });
    b.i32(0).set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").get("len").get("ws").i32Sub().i32GeS().brIf(done);
        // limb[i] = limb[i + ws]
        b.get("p").i32(4).get("i").i32(4).i32Mul().i32Add().i32Add();
        b.get("p").i32(4).get("i").get("ws").i32Add().i32(4).i32Mul().i32Add().i32Add();
        b.i32Load();
        b.i32Store();
        b.get("i").i32(1).i32Add().set("i");
        b.br(again);
      }),
    );
    b.get("len").get("ws").i32Sub().set("len");
  });
  // The bits inside a limb: each limb takes its high bits from the limb above.
  b.get("bs").i32(0).i32GtS().if_(() => {
    b.i32(0).set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").get("len").i32(1).i32Sub().i32GeS().brIf(done);
        // limb[i] = (limb[i] >>> bs) | (limb[i + 1] << (32 - bs)). The store's
        // address goes on the stack first, so the two loads (each of which
        // consumes its own address) leave [addr, value] in the order the
        // store pops.
        b.get("p").i32(4).get("i").i32(4).i32Mul().i32Add().i32Add();
        b.get("p").i32(4).get("i").i32(4).i32Mul().i32Add().i32Add();
        b.i32Load().get("bs").i32ShrU();
        b.get("p").i32(4).get("i").i32(1).i32Add().i32(4).i32Mul().i32Add().i32Add();
        b.i32Load().i32(32).get("bs").i32Sub().i32Shl();
        b.i32Or();
        b.i32Store();
        b.get("i").i32(1).i32Add().set("i");
        b.br(again);
      }),
    );
    // The top limb may have emptied.
    b.get("p").i32(4).get("len").i32(1).i32Sub().i32(4).i32Mul().i32Add().i32Add();
    b.i32Load().get("bs").i32ShrU().set("top");
    b.get("top").i32Eqz().if_(
      () => {
        b.get("len").i32(1).i32Sub().set("len");
      },
      () => {
        b.get("p").i32(4).get("len").i32(1).i32Sub().i32(4).i32Mul().i32Add().i32Add();
        b.get("top");
        b.i32Store();
      },
    );
  });
  b.get("p").get("len").i32Store();
  return b.bytes();
}

/** `rho_big_bit(p: i32, bit: i32) -> i32`: the value of one bit of the number. */
function bigBitBody(): Uint8Array {
  const b = body({ p: "i32", bit: "i32" }, { len: "i32", limb: "i32" });
  b.get("p").i32Load().set("len");
  b.get("bit").i32(5).i32ShrU().set("limb");
  // A bit past the top limb is zero.
  b.get("limb").get("len").i32GeS().if_(() => {
    b.i32(0);
    b.ret();
  });
  b.get("p").i32(4).get("limb").i32(4).i32Mul().i32Add().i32Add();
  b.i32Load();
  b.get("bit").i32(31).i32And().i32ShrU();
  b.i32(1).i32And();
  return b.bytes();
}

/**
 * `rho_big_divmod_small(p: i32, d: i32) -> i32`: divides the number in `p` by
 * `d` (below 2^30) in place and returns the remainder. The running remainder
 * stays below `d`, so every intermediate fits an unsigned i64.
 */
function bigDivModSmallBody(): Uint8Array {
  const b = body({ p: "i32", d: "i32" }, { len: "i32", i: "i32", rem: "i64", cur: "i64" });
  b.get("p").i32Load().set("len");
  b.i64(0).set("rem");
  b.get("len").set("i");
  b.block((done) =>
    b.loop((again) => {
      b.get("i").i32Eqz().brIf(done);
      b.get("i").i32(1).i32Sub().set("i");
      // cur = rem * 2^32 + limb[i]
      b.get("rem").i64(32).i64Shl();
      b.get("p").i32(4).get("i").i32(4).i32Mul().i32Add().i32Add();
      b.i32Load().i64ExtendI32U();
      b.i64Add().set("cur");
      // limb[i] = cur / d  (the quotient is below 2^32)
      b.get("p").i32(4).get("i").i32(4).i32Mul().i32Add().i32Add();
      b.get("cur").get("d").i64ExtendI32U().i64DivU().i32WrapI64();
      b.i32Store();
      // rem = cur % d
      b.get("cur").get("d").i64ExtendI32U().i64RemU().set("rem");
      b.br(again);
    }),
  );
  // Trim limbs the division emptied: stop at the first nonzero top limb.
  b.block((done) =>
    b.loop((again) => {
      b.get("len").i32Eqz().brIf(done);
      b.get("p").i32(4).get("len").i32(1).i32Sub().i32(4).i32Mul().i32Add().i32Add();
      b.i32Load().i32Eqz().i32Eqz().brIf(done);
      b.get("len").i32(1).i32Sub().set("len");
      b.br(again);
    }),
  );
  b.get("p").get("len").i32Store();
  b.get("rem").i32WrapI64();
  return b.bytes();
}

// ---------------------------------------------------------------------------
// The exact fixed path (std/fmt.fixed's twins)
// ---------------------------------------------------------------------------

/** How one floating-point width is taken apart for the fixed path. */
const F64_BITS = { implicit: 1n << 52n, normalBias: 1075, subnormalE2: -1074, fracMask: (1n << 52n) - 1n };
const F32_BITS = { implicit: 1n << 23n, normalBias: 150, subnormalE2: -149, fracMask: (1n << 23n) - 1n };
const F64_ABS = 0x7fffffffffffffffn;
const F64_SPECIAL = 0x7ff0000000000000n;
const F32_ABS = 0x7fffffffn;
const F32_SPECIAL = 0x7f800000n;

/**
 * Build `rho_fmt_f64_fixed(v, prec)` or the f32 twin: std/fmt.fixed's exact
 * spelling, sign included, no padding.
 */
function fixedFloatBody(indexOf: IndexOf, f64: boolean): Uint8Array {
  const bits = f64 ? F64_BITS : F32_BITS;
  const abs = f64 ? F64_ABS : F32_ABS;
  const special = f64 ? F64_SPECIAL : F32_SPECIAL;
  const b = body(
    { v: f64 ? "f64" : "f32", prec: "i32" },
    {
      all: "i64",
      sign: "i32",
      expField: "i32",
      f: "i64",
      e2: "i32",
      p: "i32",
      t: "i32",
      k: "i32",
      bit: "i32",
      neg: "i32",
      g: "i32",
      td: "i32",
      tmp: "i32",
      count: "i32",
      intN: "i32",
      len: "i32",
      i: "i32",
      gi: "i32",
      pos: "i32",
      gv: "i32",
      pow: "i32",
      ptr: "i32",
      out: "i32",
    },
  );

  /** Call a runtime helper by name on the arguments already pushed. */
  const call = (name: string): void => {
    b.call(indexOf(name));
  };
  const fixedByte = (code: number): void => {
    b.get("ptr").get("out").i32Add();
    b.i32(code);
    b.i32Store8();
    b.get("out").i32(1).i32Add().set("out");
  };
  /** Allocate and return a short literal such as "nan". */
  const returnLiteral = (text: string): void => {
    b.i32(STR_DATA + text.length).i32(STRING_TYPE_TAG);
    b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
    call("rho_alloc");
    b.set("ptr");
    b.get("ptr").i32(text.length).i32Store(STR_LEN);
    b.get("ptr").i32(text.length).i32Store(STR_CAP);
    for (let at = 0; at < text.length; at++) {
      b.get("ptr").i32(text.charCodeAt(at)).i32Store8(STR_DATA + at);
    }
    b.get("ptr");
    b.ret();
  };
  /** Multiply N by 5 exactly `p` times (the 5^prec of the exact scaling). */
  const mulPow5 = (): void => {
    b.get("p").set("t");
    b.block((done) =>
      b.loop((again) => {
        b.get("t").i32Eqz().brIf(done);
        b.i32(SPEC_N);
        b.i32(5);
        call("rho_big_mul_small");
        b.get("t").i32(1).i32Sub().set("t");
        b.br(again);
      }),
    );
  };
  /** Append `tmp` zero bytes. */
  const zeros = (): void => {
    b.block((done) =>
      b.loop((again) => {
        b.get("tmp").i32Eqz().brIf(done);
        fixedByte(48);
        b.get("tmp").i32(1).i32Sub().set("tmp");
        b.br(again);
      }),
    );
  };
  /** Push the digit at index `i` (0 = most significant) of N's digit run. */
  const pushDigit = (): void => {
    // The top group holds `td` digits; every lower group holds exactly 9.
    b.get("i").get("td").i32LtS().ifI32(
      () => b.get("g").i32(1).i32Sub(),
      () => {
        b.get("g").i32(2).i32Sub();
        b.get("i").get("td").i32Sub().i32(9).i32DivS();
        b.i32Sub();
      },
    ).set("gi");
    b.get("i").get("td").i32LtS().ifI32(
      () => b.get("td").i32(1).i32Sub().get("i").i32Sub(),
      () => b.i32(8).get("i").get("td").i32Sub().i32(9).i32RemS().i32Sub(),
    ).set("pos");
    b.i32(SPEC_GROUPS).get("gi").i32(4).i32Mul().i32Add().i32Load().set("gv");
    // digit = (gv / 10^pos) % 10, pos in 0..8
    b.i32(1).set("pow");
    b.i32(0).set("tmp");
    b.block((done) =>
      b.loop((again) => {
        b.get("tmp").get("pos").i32GeS().brIf(done);
        b.get("pow").i32(10).i32Mul().set("pow");
        b.get("tmp").i32(1).i32Add().set("tmp");
        b.br(again);
      }),
    );
    b.get("gv").get("pow").i32DivS().i32(10).i32RemS();
  };
  /** Append the digit at index `i` as its ASCII byte. */
  const writeDigit = (): void => {
    b.get("ptr").get("out").i32Add();
    pushDigit();
    b.i32(48);
    b.i32Add();
    b.i32Store8();
    b.get("out").i32(1).i32Add().set("out");
  };

  // ------------------------------------------------------------- specials
  if (f64) {
    b.get("v").i64ReinterpretF64().set("all");
  } else {
    b.get("v").i32ReinterpretF32().i64ExtendI32U().set("all");
  }
  // NaN: the exponent field full and a fraction bit set.
  b.get("all").i64(abs).i64And();
  b.i64(special);
  b.i64GtU();
  b.if_(() => returnLiteral("nan"));
  // The sign bit.
  if (f64) {
    b.get("all").i64(63).i64ShrU().i32WrapI64().set("sign");
  } else {
    b.get("all").i64(31).i64ShrU().i64(1).i64And().i32WrapI64().set("sign");
  }
  // Infinities: the exponent field full, the fraction empty.
  b.get("all").i64(abs).i64And().i64(special).i64Eq();
  b.if_(() => {
    b.get("sign").if_(() => returnLiteral("-inf"), () => returnLiteral("inf"));
  });

  // ------------------------------------------------- N = round(|v| * 10^p)
  // p clamped into the 0..=27 domain (std/fmt's clampPrec). The parser refuses
  // a precision digit run past 27 (MAX_SPEC_PREC), so an interpolation never
  // reaches here out of range — the clamp stays as the wasm side's own domain
  // guard, and the bignum scratch below is sized exactly for that domain.
  b.get("prec").i32(0).i32LtS().ifI32(() => b.i32(0), () => b.get("prec")).set("p");
  b.get("p").i32(27).i32GtS().if_(() => {
    b.i32(27).set("p");
  });
  // |v| = f * 2^e2 with f the full mantissa (the implicit one included).
  if (f64) {
    b.get("all").i64(52).i64ShrU().i64(0x7ff).i64And().i32WrapI64().set("expField");
  } else {
    b.get("all").i64(23).i64ShrU().i64(0xff).i64And().i32WrapI64().set("expField");
  }
  b.get("all").i64(bits.fracMask).i64And().set("f");
  b.get("expField").i32Eqz().if_(
    () => {
      // Subnormal: no leading one, the raw fraction at its own scale.
      b.i32(bits.subnormalE2).set("e2");
    },
    () => {
      b.get("f").i64(bits.implicit).i64Or().set("f");
      b.get("expField").i32(bits.normalBias).i32Sub().set("e2");
    },
  );
  // N starts as the mantissa...
  b.i32(SPEC_N);
  b.get("f");
  call("rho_big_set_i64");
  // ...gains 5^p...
  mulPow5();
  // ...and 2^(e2 + p): a left shift when the scale is whole, a right shift
  // with the round decision when it is not. The round looks at bit (k-1) of
  // the pre-shift value: the discarded remainder is the low k bits, so
  // remainder >= half (ties included — ties go up, away from zero) is exactly
  // that bit set.
  b.get("e2").get("p").i32Add().set("t");
  b.get("t").i32(0).i32LtS().if_(
    () => {
      b.i32(0).get("t").i32Sub().set("k");
      b.i32(SPEC_N);
      b.get("k").i32(1).i32Sub();
      call("rho_big_bit");
      b.set("bit");
      b.i32(SPEC_N);
      b.get("k");
      call("rho_big_shr");
      b.get("bit").if_(() => {
        b.i32(SPEC_TMP);
        b.i64(1);
        call("rho_big_set_i64");
        b.i32(SPEC_N);
        b.i32(SPEC_TMP);
        call("rho_big_add");
      });
    },
    () => {
      b.i32(SPEC_N);
      b.get("t");
      call("rho_big_shl");
    },
  );

  // --------------------------------------------------- the snap and layout
  // The emitter's snap: a value whose rounded magnitude is zero loses its
  // minus (-0.001 at 2 digits is "0.00"), while -0.0 was never negative (the
  // sign-bit test reads false for it) and -1.5 keeps its "-1.50".
  b.get("sign").if_(() => {
    b.i32(SPEC_N).i32Load().if_(() => {
      b.i32(1).set("neg");
    });
  });

  // The digits of N, nine per group, least significant group first.
  b.i32(0).set("g");
  b.block((collected) =>
    b.loop((more) => {
      b.i32(SPEC_N);
      b.i32(1000000000);
      call("rho_big_divmod_small");
      b.set("tmp"); // the remainder; tmp is dead until the digit walk
      // groups[g] = the remainder
      b.i32(SPEC_GROUPS);
      b.get("g");
      b.i32(4);
      b.i32Mul();
      b.i32Add();
      b.get("tmp");
      b.i32Store();
      b.get("g").i32(1).i32Add().set("g");
      b.i32(SPEC_N).i32Load().i32Eqz().brIf(collected);
      b.br(more);
    }),
  );
  // The top group's true digit count (it carries no leading zeros).
  b.i32(1).set("td");
  b.i32(SPEC_GROUPS).get("g").i32(1).i32Sub().i32(4).i32Mul().i32Add().i32Load();
  b.i32(10).i32DivS().set("tmp");
  b.block((done) =>
    b.loop((again) => {
      b.get("tmp").i32Eqz().brIf(done);
      b.get("td").i32(1).i32Add().set("td");
      b.get("tmp").i32(10).i32DivS().set("tmp");
      b.br(again);
    }),
  );
  b.get("g").i32(1).i32Sub().i32(9).i32Mul().get("td").i32Add().set("count");

  // Allocate the body and write it: the sign, then the digits with the point
  // placed (count > p splits inside the digit run; count <= p is "0." with
  // the under-flow zeros first — std/fmt's placePoint law).
  // The point sits inside the digit run when count > p ("3.14"); otherwise the
  // run moves behind "0." and the under-flow zeros pad out to p ("0.00", "0").
  b.get("neg").set("len");
  b.get("count").get("p").i32GtS().ifI32(
    () =>
      b.get("p").i32(0).i32GtS().ifI32(
        () => b.get("count").i32(1).i32Add(), // the point sits inside the run
        () => b.get("count"), // p == 0: the run is the whole body
      ),
    () => b.get("p").i32(2).i32Add(), // "0." + zeros + the run
  );
  b.get("len").i32Add().set("len");
  b.i32(STR_DATA).get("len").i32Add().i32(STRING_TYPE_TAG);
  b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
    call("rho_alloc");
  b.set("ptr");
  b.get("ptr").get("len").i32Store(STR_LEN);
  b.get("ptr").get("len").i32Store(STR_CAP);
  b.i32(STR_DATA).set("out");
  b.get("neg").if_(() => fixedByte(45));

  b.get("count").get("p").i32GtS().if_(
    () => {
      // The point falls inside the digit run.
      b.get("count").get("p").i32Sub().set("intN");
      b.i32(0).set("i");
      b.block((done) =>
        b.loop((again) => {
          b.get("p").i32(0).i32GtS().if_(() => {
            b.get("i").get("intN").i32Eq().if_(() => fixedByte(46));
          });
          writeDigit();
          b.get("i").i32(1).i32Add().set("i");
          b.get("i").get("count").i32GeS().brIf(done);
          b.br(again);
        }),
      );
    },
    () => {
      // The whole run sits behind the point: "0." + zeros + the run.
      fixedByte(48);
      b.get("p").i32(0).i32GtS().if_(() => {
        fixedByte(46);
        b.get("p").get("count").i32Sub().set("tmp");
        zeros();
        b.i32(0).set("i");
        b.block((done) =>
          b.loop((again) => {
            b.get("i").get("count").i32GeS().brIf(done);
            writeDigit();
            b.get("i").i32(1).i32Add().set("i");
            b.br(again);
          }),
        );
      });
    },
  );

  b.get("ptr");
  return b.bytes();
}

// ---------------------------------------------------------------------------
// The integer spec formatters (std/fmt.i64's law)
// ---------------------------------------------------------------------------

/**
 * Build one of `rho_fmt_i32_spec`, `rho_fmt_byte_spec` (the unsigned 0..255
 * spelling) and `rho_fmt_i64_spec`: the radix form with Spec's padding. The
 * digit run mirrors std/fmt's digitsRadix: division truncates toward zero,
 * the digit is the magnitude of the remainder, and the most negative value
 * never needs negating.
 */
function intSpecBody(indexOf: IndexOf, wide: boolean, unsigned: boolean): Uint8Array {
  const word: "i32" | "i64" = wide ? "i64" : "i32";
  const b = body(
    { v: word, width: "i32", flags: "i32", radix: "i32" },
    {
      r: "i32",
      upper: "i32",
      neg: "i32",
      pl: "i32",
      rest: word,
      dv: "i32",
      nd: "i32",
      len: "i32",
      need: "i32",
      i: "i32",
      ptr: "i32",
      out: "i32",
      group: "i32",
      commas: "i32",
      pre: "i32",
      cnt: "i32",
    },
  );

  const fixedByte = (code: number): void => {
    b.get("ptr").get("out").i32Add();
    b.i32(code);
    b.i32Store8();
    b.get("out").i32(1).i32Add().set("out");
  };
  /** The sign, exactly once: '-' wins over '+'. */
  const sign = (): void => {
    b.get("neg").if_(
      () => fixedByte(45),
      () => {
        b.get("pl").if_(() => fixedByte(43));
      },
    );
  };
  /** The digits from the reversed scratch, most significant first, with the
   * `,` group commas the flag asks for (every third digit from the right). */
  const digitsForward = (): void => {
    b.i32(0).set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").get("nd").i32GeS().brIf(done);
        b.get("ptr").get("out").i32Add();
        b.i32(SPEC_DIGITS);
        b.get("nd").get("i").i32Sub().i32(1).i32Sub().i32Add();
        b.i32Load8U();
        b.i32Store8();
        b.get("out").i32(1).i32Add().set("out");
        // A comma follows a digit when exactly two digits complete a group
        // behind it and the digit is not the last one.
        b.get("group").if_(() => {
          b.get("nd").get("i").i32Sub().i32(1).i32Sub().i32(3).i32RemS().i32Eqz();
          b.get("nd").get("i").i32Sub().i32(1).i32Sub().i32Eqz().i32Eqz();
          b.i32And().if_(() => {
            b.get("ptr").get("out").i32Add();
            b.i32(44);
            b.i32Store8();
            b.get("out").i32(1).i32Add().set("out");
          });
        });
        b.get("i").i32(1).i32Add().set("i");
        b.br(again);
      }),
    );
  };
  /** The `#` radix prefix, right after the sign (`0x`, `0X`, `0o`, `0b`).
   * The prefix letter is staged in `dv` so the store reads [address, value]. */
  const prefix = (): void => {
    b.get("pre").if_(() => {
      fixedByte(48);
      b.get("r").i32(16).i32Eq().ifI32(
        () => {
          b.get("upper").ifI32(() => b.i32(88), () => b.i32(120));
        },
        () => {
          b.get("r").i32(8).i32Eq().ifI32(() => b.i32(111), () => b.i32(98));
        },
      ).set("dv");
      b.get("ptr").get("out").i32Add();
      b.get("dv");
      b.i32Store8();
      b.get("out").i32(1).i32Add().set("out");
    });
  };
  /** `need` filler bytes (spaces or zeros). */
  const filler = (code: number): void => {
    b.get("need").set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").i32Eqz().brIf(done);
        fixedByte(code);
        b.get("i").i32(1).i32Sub().set("i");
        b.br(again);
      }),
    );
  };

  // A radix outside {2, 8, 16} behaves as 10 (Spec's radix law).
  b.get("radix").i32(2).i32Eq();
  b.get("radix").i32(8).i32Eq();
  b.i32Or();
  b.get("radix").i32(16).i32Eq();
  b.i32Or();
  b.ifI32(() => b.get("radix"), () => b.i32(10)).set("r");
  b.get("flags").i32(SPEC_FLAG_UPPER).i32And().i32Eqz().i32Eqz().set("upper");
  b.get("v").set("rest");
  if (unsigned) {
    b.i32(0).set("neg");
  } else {
    // The signed spelling: a negative value keeps its '-' in every radix.
    b.get("v");
    if (wide) {
      b.i64(0).i64LtS();
    } else {
      b.i32(0).i32LtS();
    }
    b.set("neg");
  }

  // The digits, least significant first, into the scratch.
  b.get("rest");
  if (wide) {
    b.i64(0).i64Eq();
  } else {
    b.i32(0).i32Eq();
  }
  b.if_(
    () => {
      // Zero is one digit.
      b.i32(SPEC_DIGITS);
      b.i32(48);
      b.i32Store8();
      b.i32(1).set("nd");
    },
    () => {
      b.i32(0).set("nd");
      b.block((done) =>
        b.loop((again) => {
          // d = rest % radix; the signed remainder keeps rest's sign, and the
          // digit is its magnitude. The unsigned widths read the word
          // unsigned in both the remainder and the division (an all-ones u64
          // digit walk is unsigned to the last quotient). The digit fits an
          // i32 either way.
          b.get("rest");
          b.get("r");
          if (wide) {
            b.i64ExtendI32U();
            if (unsigned) {
              b.i64RemU();
            } else {
              b.i64RemS();
            }
            b.i32WrapI64().set("dv");
          } else if (unsigned) {
            b.i32RemU().set("dv");
          } else {
            b.i32RemS().set("dv");
          }
          if (!unsigned) {
            b.get("dv").i32(0).i32LtS().if_(() => {
              b.i32(0).get("dv").i32Sub().set("dv");
            });
          }
          // The digit's byte: 0-9 as '0'+d, hex letters as 'A'/'a' + d - 10
          // (the letter constants already carry the +10 of the digit value).
          b.get("dv").i32(10).i32LtS().ifI32(
            () => b.get("dv").i32(48).i32Add(),
            () => {
              b.get("dv");
              b.get("upper").ifI32(() => b.i32(55), () => b.i32(87)).i32Add();
            },
          ).set("i");
          b.i32(SPEC_DIGITS).get("nd").i32Add();
          b.get("i");
          b.i32Store8();
          b.get("nd").i32(1).i32Add().set("nd");
          // rest = rest / radix (truncating, digitsRadix's own walk)
          b.get("rest");
          b.get("r");
          if (wide) {
            b.i64ExtendI32U();
            if (unsigned) {
              b.i64DivU();
            } else {
              b.i64DivS();
            }
            b.set("rest");
            b.get("rest").i64Eqz().brIf(done);
          } else {
            if (unsigned) {
              b.i32DivU();
            } else {
              b.i32DivS();
            }
            b.set("rest");
            b.get("rest").i32Eqz().brIf(done);
          }
          b.br(again);
        }),
      );
    },
  );

  // '+' exactly when no '-' was written (Spec's plus law; an integer is
  // always finite).
  b.get("flags").i32(SPEC_FLAG_PLUS).i32And().i32Eqz().i32Eqz();
  b.get("neg").i32Eqz();
  b.i32And();
  b.set("pl");

  // The `,` knob: one comma per complete 3-digit group beyond the first.
  b.get("flags").i32(SPEC_FLAG_GROUP).i32And().i32Eqz().i32Eqz().set("group");
  b.get("nd").i32(1).i32Sub().i32(3).i32DivS().set("commas");
  b.get("group").i32Eqz().if_(() => b.i32(0).set("commas"));
  // The `#` knob: a two-byte radix prefix, and only where a radix form
  // exists (the checker refuses `#` on the decimal and non-integer types).
  b.get("flags").i32(SPEC_FLAG_PREFIX).i32And().i32Eqz().i32Eqz();
  b.get("r").i32(10).i32Ne();
  b.i32And().set("pre");

  // The body length, then the padding need.
  b.get("neg").get("nd").i32Add().get("pl").i32Add().set("len");
  b.get("len").get("commas").i32Add().set("len");
  b.get("pre").if_(() => {
    b.get("len").i32(2).i32Add().set("len");
  });
  b.get("width").get("len").i32Sub().set("need");
  b.get("need").i32(0).i32GtS().if_(() => {
    b.get("len").get("need").i32Add().set("len");
  });
  b.i32(STR_DATA).get("len").i32Add().i32(STRING_TYPE_TAG);
  b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
  b.call(indexOf("rho_alloc"));
  b.set("ptr");
  b.get("ptr").get("len").i32Store(STR_LEN);
  b.get("ptr").get("len").i32Store(STR_CAP);
  b.i32(STR_DATA).set("out");

  // The layout: `<` pads right with spaces; `0` pads left with zeros AFTER
  // the sign (and the prefix); `^` centers with the extra pad character on
  // the right; the default pads left with spaces.
  b.get("need").i32(0).i32GtS().if_(
    () => {
      b.get("flags").i32(SPEC_FLAG_LEFT).i32And().if_(
        () => {
          sign();
          prefix();
          digitsForward();
          filler(32);
        },
        () => {
          b.get("flags").i32(SPEC_FLAG_ZERO).i32And().if_(
            () => {
              sign();
              prefix();
              filler(48);
              digitsForward();
            },
            () => {
              b.get("flags").i32(SPEC_FLAG_CENTER).i32And().if_(
                () => {
                  // Centered: half the need on the left, the rest on the
                  // right (the extra pad character on the right). The
                  // counts run through `cnt` — `filler` counts in `i`.
                  b.get("need").i32(2).i32DivS().set("cnt");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("cnt").i32Eqz().brIf(done);
                      fixedByte(32);
                      b.get("cnt").i32(1).i32Sub().set("cnt");
                      b.br(again);
                    }),
                  );
                  sign();
                  prefix();
                  digitsForward();
                  b.get("need").i32(2).i32DivS().set("cnt");
                  b.get("need").get("cnt").i32Sub().set("cnt");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("cnt").i32Eqz().brIf(done);
                      fixedByte(32);
                      b.get("cnt").i32(1).i32Sub().set("cnt");
                      b.br(again);
                    }),
                  );
                },
                () => {
                  filler(32);
                  sign();
                  prefix();
                  digitsForward();
                },
              );
            },
          );
        },
      );
    },
    () => {
      sign();
      prefix();
      digitsForward();
    },
  );

  b.get("ptr");
  return b.bytes();
}

// ---------------------------------------------------------------------------
// The exact exponent path (`e` / `E` with a precision: std/fmt.f64Exp's twin)
// ---------------------------------------------------------------------------

/**
 * Build `rho_fmt_f64_exp(v, prec)` or the f32 twin: std/fmt.f64Exp's exact
 * spelling — `d.ddde` with exactly `prec` digits after the point, the
 * exponent letter carrying no `+` on positive exponents and no zero padding
 * (`1e21`, `1.5e-7`), sign included, no padding here (the lowering composes
 * `rho_fmt_pad` when the width or flag knobs apply). The digits are
 * round(|v| / 10^g * 10^prec) over the true m * 2^e expansion — one rounding
 * at the final decimal digit, ties away from zero, over multi-limb exact
 * arithmetic; a carry at the top moves the exponent up and drops the last
 * digit. Zero (either sign) prints `0[.prec zeros]e0` unsigned (IEEE -0.0
 * is not negative); nan and the infinities print bare.
 */
function expFloatBody(indexOf: IndexOf, f64: boolean): Uint8Array {
  const bits = f64 ? F64_BITS : F32_BITS;
  const abs = f64 ? F64_ABS : F32_ABS;
  const special = f64 ? F64_SPECIAL : F32_SPECIAL;
  const mantHigh = f64 ? 52 : 23; // position of the implicit one
  const b = body(
    { v: f64 ? "f64" : "f32", prec: "i32", upper: "i32" },
    {
      all: "i64",
      sign: "i32",
      expField: "i32",
      f: "i64",
      e2: "i32",
      p: "i32",
      t: "i32",
      k: "i32",
      bit: "i32",
      g: "i32",
      q: "i32",
      d: "i32",
      s: "i32",
      quo: "i64",
      rem: "i64",
      r5: "i32",
      den: "i64",
      count: "i32",
      gc: "i32",
      gN: "i32",
      td: "i32",
      len: "i32",
      i: "i32",
      gi: "i32",
      pos: "i32",
      gv: "i32",
      pow: "i32",
      tmp: "i32",
      ptr: "i32",
      out: "i32",
    },
  );

  const call = (name: string): void => {
    b.call(indexOf(name));
  };
  const fixedByte = (code: number): void => {
    b.get("ptr").get("out").i32Add();
    b.i32(code);
    b.i32Store8();
    b.get("out").i32(1).i32Add().set("out");
  };
  /** Multiply the number in `p` by 5 exactly `t` times (`t` is used up). */
  const mulPow5At = (cell: number): void => {
    b.block((done) =>
      b.loop((again) => {
        b.get("t").i32Eqz().brIf(done);
        b.i32(cell);
        b.i32(5);
        call("rho_big_mul_small");
        b.get("t").i32(1).i32Sub().set("t");
        b.br(again);
      }),
    );
  };
  /** Append the digit at index `i` (0 = most significant) of N's group run. */
  const writeDigit = (): void => {
    b.get("ptr").get("out").i32Add();
    // The top group holds `td` digits; every lower group holds exactly 9.
    b.get("i").get("td").i32LtS().ifI32(
      () => b.get("gN").i32(1).i32Sub(),
      () => {
        b.get("gN").i32(2).i32Sub();
        b.get("i").get("td").i32Sub().i32(9).i32DivS();
        b.i32Sub();
      },
    ).set("gi");
    b.get("i").get("td").i32LtS().ifI32(
      () => b.get("td").i32(1).i32Sub().get("i").i32Sub(),
      () => b.i32(8).get("i").get("td").i32Sub().i32(9).i32RemS().i32Sub(),
    ).set("pos");
    b.i32(SPEC_GROUPS).get("gi").i32(4).i32Mul().i32Add().i32Load().set("gv");
    b.i32(1).set("pow");
    b.i32(0).set("tmp");
    b.block((done) =>
      b.loop((again) => {
        b.get("tmp").get("pos").i32GeS().brIf(done);
        b.get("pow").i32(10).i32Mul().set("pow");
        b.get("tmp").i32(1).i32Add().set("tmp");
        b.br(again);
      }),
    );
    b.get("gv").get("pow").i32DivS().i32(10).i32RemS();
    b.i32(48);
    b.i32Add();
    b.i32Store8();
    b.get("out").i32(1).i32Add().set("out");
  };

  /** `t` holds G: is |v| = f * 2^e2 >= 10^G? Exact, by cross-multiplying
   * the powers that make the comparison whole-integer (std/fmt.gePow10).
   * Leaves the answer on the stack. */
  function gePow10(): void {
    b.get("t").i32(0).i32GeS().ifI32(
      () => {
        // f * 5^G * 2^e2 >= 5^(2G) * 2^G
        b.get("t").set("k");
        b.i32(SPEC_N).get("f");
        call("rho_big_set_i64");
        b.get("k").set("t");
        mulPow5At(SPEC_N); // N = f * 5^G
        b.i32(SPEC_TMP);
        b.i64(1);
        call("rho_big_set_i64");
        b.get("k").i32(2).i32Mul().set("t");
        mulPow5At(SPEC_TMP); // TMP = 5^(2G)
        b.get("e2").get("k").i32Sub().set("s");
        b.get("s").i32(0).i32GeS().ifI32(
          () => {
            b.i32(SPEC_N);
            b.get("s");
            call("rho_big_shl");
            b.i32(SPEC_N);
            b.i32(SPEC_TMP);
            call("rho_big_cmp");
          },
          () => {
            b.i32(SPEC_TMP);
            b.get("s").i32(-1).i32Mul();
            call("rho_big_shl");
            b.i32(SPEC_N);
            b.i32(SPEC_TMP);
            call("rho_big_cmp");
          },
        );
        b.i32(0).i32GeS();
      },
      () => {
        // G < 0: f * 5^-G * 2^(e2 + -G) >= 1
        b.get("t").i32(-1).i32Mul().set("k");
        b.i32(SPEC_N).get("f");
        call("rho_big_set_i64");
        b.get("k").set("t");
        mulPow5At(SPEC_N); // N = f * 5^-G
        b.get("e2").get("k").i32Add().set("s");
        b.get("s").i32(0).i32GeS().ifI32(
          () => b.i32(1),
          () => {
            b.i32(SPEC_TMP);
            b.i64(1);
            call("rho_big_set_i64");
            b.i32(SPEC_TMP);
            b.get("s").i32(-1).i32Mul();
            call("rho_big_shl");
            b.i32(SPEC_N);
            b.i32(SPEC_TMP);
            call("rho_big_cmp");
            b.i32(0).i32GeS();
          },
        );
      },
    );
  }

  // ------------------------------------------------------------- specials
  if (f64) {
    b.get("v").i64ReinterpretF64().set("all");
  } else {
    b.get("v").i32ReinterpretF32().i64ExtendI32U().set("all");
  }
  b.get("all").i64(abs).i64And();
  b.i64(special);
  b.i64GtU();
  b.if_(() => {
    b.i32(STR_DATA + 3).i32(STRING_TYPE_TAG);
    b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
    call("rho_alloc");
    b.set("ptr");
    b.get("ptr").i32(3).i32Store(STR_LEN);
    b.get("ptr").i32(3).i32Store(STR_CAP);
    b.get("ptr").i32(110).i32Store8(STR_DATA);
    b.get("ptr").i32(97).i32Store8(STR_DATA + 1);
    b.get("ptr").i32(110).i32Store8(STR_DATA + 2);
    b.get("ptr");
    b.ret();
  });
  if (f64) {
    b.get("all").i64(63).i64ShrU().i32WrapI64().set("sign");
  } else {
    b.get("all").i64(31).i64ShrU().i64(1).i64And().i32WrapI64().set("sign");
  }
  b.get("all").i64(abs).i64And().i64(special).i64Eq();
  b.if_(() => {
    b.get("sign").if_(
      () => {
        b.i32(STR_DATA + 4).i32(STRING_TYPE_TAG);
        b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
    call("rho_alloc");
        b.set("ptr");
        b.get("ptr").i32(4).i32Store(STR_LEN);
        b.get("ptr").i32(4).i32Store(STR_CAP);
        b.get("ptr").i32(45).i32Store8(STR_DATA);
        b.get("ptr").i32(105).i32Store8(STR_DATA + 1);
        b.get("ptr").i32(110).i32Store8(STR_DATA + 2);
        b.get("ptr").i32(102).i32Store8(STR_DATA + 3);
      },
      () => {
        b.i32(STR_DATA + 3).i32(STRING_TYPE_TAG);
        b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
    call("rho_alloc");
        b.set("ptr");
        b.get("ptr").i32(3).i32Store(STR_LEN);
        b.get("ptr").i32(3).i32Store(STR_CAP);
        b.get("ptr").i32(105).i32Store8(STR_DATA);
        b.get("ptr").i32(110).i32Store8(STR_DATA + 1);
        b.get("ptr").i32(102).i32Store8(STR_DATA + 2);
      },
    );
    b.get("ptr");
    b.ret();
  });
  // Zero (either sign) prints unsigned, like std/fmt.f64Exp's law.
  b.get("all").i64(abs).i64And().i64Eqz();
  b.if_(() => {
    b.get("prec").i32(0).i32LtS().ifI32(() => b.i32(0), () => b.get("prec")).set("p");
    b.get("p").i32(27).i32GtS().if_(() => b.i32(27).set("p"));
    b.i32(3).set("len");
    b.get("p").i32(0).i32GtS().if_(() => b.get("len").get("p").i32Add().set("len"));
    b.i32(STR_DATA).get("len").i32Add().i32(STRING_TYPE_TAG);
    b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
    call("rho_alloc");
    b.set("ptr");
    b.get("ptr").get("len").i32Store(STR_LEN);
    b.get("ptr").get("len").i32Store(STR_CAP);
    b.i32(STR_DATA).set("out");
    fixedByte(48);
    b.get("p").i32(0).i32GtS().if_(() => {
      fixedByte(46);
      b.get("p").set("t");
      b.block((done) =>
        b.loop((again) => {
          b.get("t").i32Eqz().brIf(done);
          fixedByte(48);
          b.get("t").i32(1).i32Sub().set("t");
          b.br(again);
        }),
      );
    });
    fixedByte(101);
    fixedByte(48);
    b.get("ptr");
    b.ret();
  });

  // ------------------------------------------------ p clamped, |v| = f*2^e2
  b.get("prec").i32(0).i32LtS().ifI32(() => b.i32(0), () => b.get("prec")).set("p");
  b.get("p").i32(27).i32GtS().if_(() => b.i32(27).set("p"));
  if (f64) {
    b.get("all").i64(52).i64ShrU().i64(0x7ff).i64And().i32WrapI64().set("expField");
  } else {
    b.get("all").i64(23).i64ShrU().i64(0xff).i64And().i32WrapI64().set("expField");
  }
  b.get("all").i64(bits.fracMask).i64And().set("f");
  b.get("expField").i32Eqz().if_(
    () => b.i32(bits.subnormalE2).set("e2"),
    () => {
      b.get("f").i64(bits.implicit).i64Or().set("f");
      b.get("expField").i32(bits.normalBias).i32Sub().set("e2");
    },
  );

  // --------------------------------- g: the exact decimal exponent of |v|
  // 10^g <= |v| < 10^(g+1), decided by exact bignum comparisons against
  // powers of ten (std/fmt.decimalExp's law), never by the float estimate.
  b.get("e2").i32(mantHigh).i32Add().i32(30103).i32Mul().set("t");
  b.get("t").i32(100000).i32DivS().set("g");
  b.get("t").i32(100000).i32RemS().i32(0).i32Ne().get("t").i32(0).i32LtS().i32And().if_(() => {
    b.get("g").i32(1).i32Sub().set("g");
  });
  b.get("g").i32(1).i32Sub().set("g");
  // while |v| >= 10^(g+1): g++
  b.block((done) =>
    b.loop((again) => {
      b.get("g").i32(1).i32Add().set("t");
      gePow10();
      b.if_(
        () => {
          b.get("g").i32(1).i32Add().set("g");
          b.br(again);
        },
        () => b.br(done),
      );
    }),
  );
  // while |v| < 10^g: g--
  b.block((done) =>
    b.loop((again) => {
      b.get("g").set("t");
      gePow10();
      b.if_(
        () => b.br(done),
        () => {
          b.get("g").i32(1).i32Sub().set("g");
          b.br(again);
        },
      );
    }),
  );

  // ---------------------------------------- N = round(|v| / 10^g * 10^p)
  // |v| * 10^(p - g) = f * 2^e2 * 5^q * 2^q with q = p - g. q >= 0 scales
  // up (exact multiply, then a whole shift or a round-at-the-cut right
  // shift); q < 0 divides by 5^d and 2^d — by the whole power when the
  // two-power side is nonnegative, and in plain i64 arithmetic when the
  // whole denominator fits (the rounded quotient is 10^p or more there,
  // so the denominator is below 2^55).
  b.get("p").get("g").i32Sub().set("q");
  b.get("q").i32(0).i32LtS().if_(
    () => {
      b.get("g").get("p").i32Sub().set("d");
      b.get("e2").get("d").i32Sub().set("s");
      b.get("s").i32(0).i32LtS().if_(
        () => {
          // The two-power side of the denominator is 2^(d - e2) here (`s`
          // below is e2 - d, negative): the whole denominator fits an i64
          // because the rounded quotient is 10^p or more.
          b.i64(1).set("den");
          b.get("s").i32(-1).i32Mul().set("k"); // k = d - e2 > 0
          b.get("d").get("k").i32LtS().ifI32(() => b.get("d"), () => b.get("k")).set("k");
          b.block((done) =>
            b.loop((again) => {
              b.get("k").i32Eqz().brIf(done);
              b.get("den").i64(10).i64Mul().set("den");
              b.get("k").i32(1).i32Sub().set("k");
              b.br(again);
            }),
          );
          b.get("d").get("s").i32(-1).i32Mul().i32GtS().if_(() => {
            b.get("d").get("s").i32Add().set("t");
            b.block((done) =>
              b.loop((again) => {
                b.get("t").i32Eqz().brIf(done);
                b.get("den").i64(5).i64Mul().set("den");
                b.get("t").i32(1).i32Sub().set("t");
                b.br(again);
              }),
            );
          });
          b.get("s").i32(-1).i32Mul().get("d").i32GtS().if_(() => {
            b.get("s").i32(-1).i32Mul().get("d").i32Sub().set("t");
            b.block((done) =>
              b.loop((again) => {
                b.get("t").i32Eqz().brIf(done);
                b.get("den").i64(2).i64Mul().set("den");
                b.get("t").i32(1).i32Sub().set("t");
                b.br(again);
              }),
            );
          });
          b.get("f").get("den").i64DivS().set("quo");
          b.get("f").get("den").i64RemS().set("rem");
          b.get("rem").i64(2).i64Mul().get("den").i64GeU().if_(() => {
            b.get("quo").i64(1).i64Add().set("quo");
          });
          b.i32(SPEC_N).get("quo");
          call("rho_big_set_i64");
        },
        () => {
          // A = f * 2^(e2 - d) divided by 5^d, the remainder kept whole:
          // the round-up decision is 2*remainder >= 5^d, ties away.
          b.i32(SPEC_N).get("f");
          call("rho_big_set_i64");
          b.i32(SPEC_N).get("s");
          call("rho_big_shl");
          b.i32(SPEC_TMP);
          b.i64(1);
          call("rho_big_set_i64");
          b.get("d").set("t");
          mulPow5At(SPEC_TMP);
          b.i32(SPEC_AUX);
          b.i64(0);
          call("rho_big_set_i64");
          b.block((done) =>
            b.loop((again) => {
              b.get("d").i32Eqz().brIf(done);
              b.i32(SPEC_N);
              b.i32(5);
              call("rho_big_divmod_small");
              b.set("r5");
              // T = T * 5 + remainder
              b.i32(SPEC_AUX);
              b.i32(5);
              call("rho_big_mul_small");
              b.i32(SPEC_STAGING);
              b.get("r5").i64ExtendI32U();
              call("rho_big_set_i64");
              b.i32(SPEC_AUX);
              b.i32(SPEC_STAGING);
              call("rho_big_add");
              b.get("d").i32(1).i32Sub().set("d");
              b.br(again);
            }),
          );
          b.i32(SPEC_AUX);
          b.i32(2);
          call("rho_big_mul_small");
          b.i32(SPEC_AUX);
          b.i32(SPEC_TMP);
          call("rho_big_cmp");
          b.i32(0).i32GeS().if_(() => {
            b.i32(SPEC_STAGING);
            b.i64(1);
            call("rho_big_set_i64");
            b.i32(SPEC_N);
            b.i32(SPEC_STAGING);
            call("rho_big_add");
          });
        },
      );
    },
    () => {
      // N = f * 5^q scaled by 2^(e2 + q), the fixed path's exact walk.
      b.i32(SPEC_N).get("f");
      call("rho_big_set_i64");
      b.get("q").set("t");
      mulPow5At(SPEC_N);
      b.get("e2").get("q").i32Add().set("t");
      b.get("t").i32(0).i32LtS().if_(
        () => {
          b.i32(0).get("t").i32Sub().set("k");
          b.i32(SPEC_N);
          b.get("k").i32(1).i32Sub();
          call("rho_big_bit");
          b.set("bit");
          b.i32(SPEC_N);
          b.get("k");
          call("rho_big_shr");
          b.get("bit").if_(() => {
            b.i32(SPEC_STAGING);
            b.i64(1);
            call("rho_big_set_i64");
            b.i32(SPEC_N);
            b.i32(SPEC_STAGING);
            call("rho_big_add");
          });
        },
        () => {
          b.i32(SPEC_N);
          b.get("t");
          call("rho_big_shl");
        },
      );
    },
  );

  // --------------------------------------------------- the digits of N
  b.i32(0).set("gN");
  b.block((collected) =>
    b.loop((more) => {
      b.i32(SPEC_N);
      b.i32(1000000000);
      call("rho_big_divmod_small");
      b.set("t");
      b.i32(SPEC_GROUPS);
      b.get("gN");
      b.i32(4);
      b.i32Mul();
      b.i32Add();
      b.get("t");
      b.i32Store();
      b.get("gN").i32(1).i32Add().set("gN");
      b.i32(SPEC_N).i32Load().i32Eqz().brIf(collected);
      b.br(more);
    }),
  );
  b.i32(1).set("td");
  b.i32(SPEC_GROUPS).get("gN").i32(1).i32Sub().i32(4).i32Mul().i32Add().i32Load();
  b.i32(10).i32DivS().set("t");
  b.block((done) =>
    b.loop((again) => {
      b.get("t").i32Eqz().brIf(done);
      b.get("td").i32(1).i32Add().set("td");
      b.get("t").i32(10).i32DivS().set("t");
      b.br(again);
    }),
  );
  b.get("gN").i32(1).i32Sub().i32(9).i32Mul().get("td").i32Add().set("count");
  // A carry at the top (N rounded to 10^(g+1)) moves the exponent up and
  // drops the last digit. N >= 10^p, so the digit count is p+1 or p+2.
  b.get("g").set("gc");
  b.get("count").get("p").i32(2).i32Add().i32Eq().if_(() => {
    b.get("td").i32(1).i32Eq().if_(
      () => {
        b.get("gN").i32(1).i32Sub().set("gN");
        b.i32(9).set("td");
      },
      () => b.get("td").i32(1).i32Sub().set("td"),
    );
    b.get("gc").i32(1).i32Add().set("gc");
  });

  // ------------------------------------------------------------ the layout
  // sign, one digit, (point + p digits), 'e', (sign), |gc| — no '+', no pad.
  b.i32(1).set("len");
  b.get("p").i32(0).i32GtS().if_(() => b.get("len").get("p").i32(1).i32Add().i32Add().set("len"));
  b.get("len").i32(1).i32Add().set("len"); // the 'e'
  b.get("gc").i32(0).i32LtS().if_(() => b.get("len").i32(1).i32Add().set("len"));
  // |gc|'s digit count, |gc| staged in `t`.
  b.get("gc").i32(0).i32LtS().if_(() => b.get("gc").i32(-1).i32Mul().set("t"));
  b.get("gc").i32(0).i32GeS().if_(() => b.get("gc").set("t"));
  b.i32(1).set("i");
  b.block((done) =>
    b.loop((again) => {
      b.get("t").i32(10).i32DivS().i32Eqz().brIf(done);
      b.get("t").i32(10).i32DivS().set("t");
      b.get("i").i32(1).i32Add().set("i");
      b.br(again);
    }),
  );
  b.get("len").get("i").i32Add().set("len");
  b.get("sign").if_(() => b.get("len").i32(1).i32Add().set("len"));

  b.i32(STR_DATA).get("len").i32Add().i32(STRING_TYPE_TAG);
  b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
    call("rho_alloc");
  b.set("ptr");
  b.get("ptr").get("len").i32Store(STR_LEN);
  b.get("ptr").get("len").i32Store(STR_CAP);
  b.i32(STR_DATA).set("out");
  b.get("sign").if_(() => fixedByte(45));

  b.i32(0).set("i");
  writeDigit();
  b.get("p").i32(0).i32GtS().if_(() => {
    fixedByte(46);
    b.i32(1).set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").get("p").i32(1).i32Add().i32GeS().brIf(done);
        writeDigit();
        b.get("i").i32(1).i32Add().set("i");
        b.br(again);
      }),
    );
  });
  b.get("upper").i32Eqz().i32Eqz().if_(() => fixedByte(69), () => fixedByte(101));
  b.get("gc").i32(0).i32LtS().if_(() => {
    fixedByte(45);
    b.get("gc").i32(-1).i32Mul().set("gc");
  });
  // |gc| in decimal, most significant first.
  b.i32(1).set("i");
  b.i32(1).set("t");
  b.block((done) =>
    b.loop((again) => {
      b.get("gc").get("t").i32DivS().i32(10).i32DivS().i32Eqz().brIf(done);
      b.get("t").i32(10).i32Mul().set("t");
      b.get("i").i32(1).i32Add().set("i");
      b.br(again);
    }),
  );
  b.block((done) =>
    b.loop((again) => {
      b.get("i").i32Eqz().brIf(done);
      b.get("ptr").get("out").i32Add();
      b.get("gc").get("t").i32DivS().i32(10).i32RemS().i32(48).i32Add();
      b.i32Store8();
      b.get("out").i32(1).i32Add().set("out");
      b.get("t").i32(10).i32DivS().set("t");
      b.get("i").i32(1).i32Sub().set("i");
      b.br(again);
    }),
  );

  b.get("ptr");
  return b.bytes();
}

// ---------------------------------------------------------------------------
// The string-level pad and truncation (Spec's pad / std/fmt.str laws)
// ---------------------------------------------------------------------------

/**
 * Build `rho_fmt_pad(body, width, flags)`: consume the `body` string and
 * return it with Spec's padding applied. `nan`/`inf`/`-inf` bodies keep
 * spaces and never a plus (Spec's own exception); every other body takes the
 * `+` (exactly when it carries no '-'), `<` pads right, `0` pads left with
 * zeros after the leading sign. The width counts characters, so a multibyte
 * character fills the width like any other.
 */
function padBody(indexOf: IndexOf): Uint8Array {
  const b = body(
    { s: "i32", width: "i32", flags: "i32" },
    {
      len: "i32",
      n: "i32",
      i: "i32",
      special: "i32",
      first: "i32",
      pl: "i32",
      zero: "i32",
      need: "i32",
      outLen: "i32",
      ptr: "i32",
      out: "i32",
      group: "i32",
      j: "i32",
      o: "i32",
      commas: "i32",
      digits: "i32",
      start: "i32",
      left: "i32",
    },
  );

  /** Push the byte of `s` at local `i`. */
  const byteAt = (): void => {
    b.get("s").i32(STR_DATA).i32Add();
    b.get("i");
    b.i32Add();
    b.i32Load8U();
  };
  /** Push the byte of `s` at local `j`. */
  const byteAtJ = (): void => {
    b.get("s").i32(STR_DATA).i32Add();
    b.get("j");
    b.i32Add();
    b.i32Load8U();
  };
  /** Push `(byte of s at i) == code`. */
  const byteIs = (code: number): void => {
    byteAt();
    b.i32(code);
    b.i32Eq();
  };
  /** Copy one byte of `s` at `i` to the output. */
  const copyByte = (): void => {
    b.get("ptr").get("out").i32Add();
    byteAt();
    b.i32Store8();
    b.get("out").i32(1).i32Add().set("out");
  };
  /** Count one character at `i`, advancing it past the character's bytes. */
  const stepChar = (): void => {
    byteAt();
    b.i32(0xc0).i32And().i32(0x80).i32Eq();
    b.if_(
      () => {
        // A stray continuation byte is one character (one U+FFFD's width).
        b.get("i").i32(1).i32Add().set("i");
      },
      () => {
        b.get("i").i32(1).i32Add().set("i");
        b.block((done) =>
          b.loop((again) => {
            b.get("i").get("len").i32GeS().brIf(done);
            byteAt();
            b.i32(0xc0).i32And().i32(0x80).i32Ne();
            b.brIf(done);
            b.get("i").i32(1).i32Add().set("i");
            b.br(again);
          }),
        );
      },
    );
    b.get("n").i32(1).i32Add().set("n");
  };

  b.get("s").i32Load(STR_LEN).set("len");

  // The nan/inf bodies: the only bodies Spec pads with spaces alone.
  b.i32(0).set("special");
  b.get("len").i32(3).i32Eq().if_(() => {
    // "nan"
    b.i32(0).set("i");
    byteIs(110);
    b.i32(1).set("i");
    byteIs(97);
    b.i32And();
    b.i32(2).set("i");
    byteIs(110);
    b.i32And();
    b.if_(() => b.i32(1).set("special"));
    // "inf"
    b.i32(0).set("i");
    byteIs(105);
    b.i32(1).set("i");
    byteIs(110);
    b.i32And();
    b.i32(2).set("i");
    byteIs(102);
    b.i32And();
    b.if_(() => b.i32(1).set("special"));
  });
  b.get("len").i32(4).i32Eq().if_(() => {
    // "-inf"
    b.i32(0).set("i");
    byteIs(45);
    b.i32(1).set("i");
    byteIs(105);
    b.i32And();
    b.i32(2).set("i");
    byteIs(110);
    b.i32And();
    b.i32(3).set("i");
    byteIs(102);
    b.i32And();
    b.if_(() => b.i32(1).set("special"));
  });

  // The `,` knob: regroup the integer part of a numeric body, one comma per
  // complete three-digit group beyond the first (`1234567.5` becomes
  // `1,234,567.5`). Only a number body is regrouped — the nan/inf bodies and
  // anything not starting with a digit or sign never move. The regrouped
  // body replaces `s` (the old one is released); every law below reads it
  // fresh.
  b.get("flags").i32(SPEC_FLAG_GROUP).i32And().i32Eqz().i32Eqz().set("group");
  b.get("group").get("special").i32Eqz().i32And().get("len").i32(0).i32GtS().i32And().if_(() => {
    // Where the digit run starts (after an optional sign) and ends.
    b.i32(0).set("i");
    byteIs(45);
    b.i32(0).set("i");
    byteIs(43);
    b.i32Or().if_(() => b.i32(1).set("i"));
    b.get("i").set("start");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").get("len").i32GeS().brIf(done);
        byteAt();
        b.i32(48).i32LtS().brIf(done);
        byteAt();
        b.i32(57).i32GtS().brIf(done);
        b.get("i").i32(1).i32Add().set("i");
        b.br(again);
      }),
    );
    b.get("i").get("start").i32Sub().set("digits");
    b.get("digits").i32(1).i32Sub().i32(3).i32DivS().set("commas");
    b.get("commas").i32(0).i32GtS().if_(() => {
      b.get("len").get("commas").i32Add().i32(STR_DATA).i32Add().i32(STRING_TYPE_TAG);
      b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
  b.call(indexOf("rho_alloc"));
      b.set("ptr");
      b.get("ptr").get("len").get("commas").i32Add().i32Store(STR_LEN);
      b.get("ptr").get("len").get("commas").i32Add().i32Store(STR_CAP);
      b.i32(STR_DATA).set("o");
      b.i32(0).set("j");
      b.block((done) =>
        b.loop((again) => {
          b.get("j").get("len").i32GeS().brIf(done);
          // Copy the byte; inside the digit run a comma follows a digit when
          // exactly two digits complete a group behind it and the digit is
          // not the run's last one.
          b.get("ptr").get("o").i32Add();
          byteAtJ();
          b.i32Store8();
          b.get("o").i32(1).i32Add().set("o");
          b.get("j").get("start").i32GeS().if_(() => {
            b.get("j");
            b.get("start").get("digits").i32Add().i32(1).i32Sub();
            b.i32LtS().if_(() => {
              b.get("start").get("digits").i32Add().i32(1).i32Sub().get("j").i32Sub().i32(3).i32RemS().i32Eqz().if_(() => {
                b.get("ptr").get("o").i32Add();
                b.i32(44);
                b.i32Store8();
                b.get("o").i32(1).i32Add().set("o");
              });
            });
          });
          b.get("j").i32(1).i32Add().set("j");
          b.br(again);
        }),
      );
      b.get("s");
      b.call(indexOf("rho_drop"));
      b.get("ptr").set("s");
      b.get("s").i32Load(STR_LEN).set("len");
    });
  });

  // The character count of the body.
  b.i32(0).set("n");
  b.i32(0).set("i");
  b.block((done) =>
    b.loop((again) => {
      b.get("i").get("len").i32GeS().brIf(done);
      stepChar();
      b.br(again);
    }),
  );

  // The body's first byte (0 when the body is empty).
  b.get("len").if_(() => {
    b.i32(0).set("i");
    byteAt();
    b.set("first");
  });

  // '+' exactly when the body is a finite number carrying no '-'.
  b.get("flags").i32(SPEC_FLAG_PLUS).i32And().i32Eqz().i32Eqz();
  b.get("special").i32Eqz();
  b.i32And();
  b.get("first").i32(45).i32Eq();
  b.i32Eqz();
  b.i32And();
  b.set("pl");

  // need = width - chars - plus; nothing to do when no plus and no padding.
  b.get("width").get("n").i32Sub().get("pl").i32Sub().set("need");
  b.get("need").i32(0).i32LeS();
  b.get("pl").i32Eqz();
  b.i32And();
  b.if_(() => {
    b.get("s");
    b.ret();
  });

  // `0` only pads a number body, and only on the right-aligned form.
  b.get("flags").i32(SPEC_FLAG_ZERO).i32And().i32Eqz().i32Eqz();
  b.get("flags").i32(SPEC_FLAG_LEFT).i32And().i32Eqz();
  b.i32And();
  b.get("special").i32Eqz();
  b.i32And();
  b.set("zero");

  b.get("len").set("outLen");
  b.get("pl").if_(() => {
    b.get("outLen").i32(1).i32Add().set("outLen");
  });
  b.get("need").i32(0).i32GtS().if_(() => {
    b.get("outLen").get("need").i32Add().set("outLen");
  });
  b.i32(STR_DATA).get("outLen").i32Add().i32(STRING_TYPE_TAG);
  b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
  b.call(indexOf("rho_alloc"));
  b.set("ptr");
  b.get("ptr").get("outLen").i32Store(STR_LEN);
  b.get("ptr").get("outLen").i32Store(STR_CAP);
  b.i32(STR_DATA).set("out");

  // The layouts, Spec's pad law byte for byte.
  b.get("need").i32(0).i32GtS().if_(
    () => {
      b.get("flags").i32(SPEC_FLAG_LEFT).i32And().if_(
        () => {
          // Left: the body (+ its plus), then spaces.
          b.get("pl").if_(() => {
            b.get("ptr").get("out").i32Add();
            b.i32(43);
            b.i32Store8();
            b.get("out").i32(1).i32Add().set("out");
          });
          b.i32(0).set("i");
          b.block((done) =>
            b.loop((again) => {
              b.get("i").get("len").i32GeS().brIf(done);
              copyByte();
              b.get("i").i32(1).i32Add().set("i");
              b.br(again);
            }),
          );
          b.get("need").set("i");
          b.block((done) =>
            b.loop((again) => {
              b.get("i").i32Eqz().brIf(done);
              b.get("ptr").get("out").i32Add();
              b.i32(32);
              b.i32Store8();
              b.get("out").i32(1).i32Add().set("out");
              b.get("i").i32(1).i32Sub().set("i");
              b.br(again);
            }),
          );
        },
        () => {
          b.get("zero").if_(
            () => {
              // Zeros go after the sign: an existing sign byte moves to the
              // front, then the zeros, then the rest of the body.
              b.get("first").i32(45).i32Eq();
              b.get("first").i32(43).i32Eq();
              b.i32Or();
              b.if_(
                () => {
                  b.i32(0).set("i");
                  copyByte();
                  b.get("need").set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").i32Eqz().brIf(done);
                      b.get("ptr").get("out").i32Add();
                      b.i32(48);
                      b.i32Store8();
                      b.get("out").i32(1).i32Add().set("out");
                      b.get("i").i32(1).i32Sub().set("i");
                      b.br(again);
                    }),
                  );
                  b.i32(1).set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").get("len").i32GeS().brIf(done);
                      copyByte();
                      b.get("i").i32(1).i32Add().set("i");
                      b.br(again);
                    }),
                  );
                },
                () => {
                  b.get("pl").if_(() => {
                    b.get("ptr").get("out").i32Add();
                    b.i32(43);
                    b.i32Store8();
                    b.get("out").i32(1).i32Add().set("out");
                  });
                  b.get("need").set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").i32Eqz().brIf(done);
                      b.get("ptr").get("out").i32Add();
                      b.i32(48);
                      b.i32Store8();
                      b.get("out").i32(1).i32Add().set("out");
                      b.get("i").i32(1).i32Sub().set("i");
                      b.br(again);
                    }),
                  );
                  b.i32(0).set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").get("len").i32GeS().brIf(done);
                      copyByte();
                      b.get("i").i32(1).i32Add().set("i");
                      b.br(again);
                    }),
                  );
                },
              );
            },
            () => {
              b.get("flags").i32(SPEC_FLAG_CENTER).i32And().if_(
                () => {
                  // Centered: the left pad is half the need and the extra pad
                  // character goes on the right (Rust's own reading); the plus
                  // stays adjacent to the body.
                  b.get("need").i32(2).i32DivS().set("left");
                  b.get("left").set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").i32Eqz().brIf(done);
                      b.get("ptr").get("out").i32Add();
                      b.i32(32);
                      b.i32Store8();
                      b.get("out").i32(1).i32Add().set("out");
                      b.get("i").i32(1).i32Sub().set("i");
                      b.br(again);
                    }),
                  );
                  b.get("pl").if_(() => {
                    b.get("ptr").get("out").i32Add();
                    b.i32(43);
                    b.i32Store8();
                    b.get("out").i32(1).i32Add().set("out");
                  });
                  b.i32(0).set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").get("len").i32GeS().brIf(done);
                      copyByte();
                      b.get("i").i32(1).i32Add().set("i");
                      b.br(again);
                    }),
                  );
                  b.get("need").get("left").i32Sub().set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").i32Eqz().brIf(done);
                      b.get("ptr").get("out").i32Add();
                      b.i32(32);
                      b.i32Store8();
                      b.get("out").i32(1).i32Add().set("out");
                      b.get("i").i32(1).i32Sub().set("i");
                      b.br(again);
                    }),
                  );
                },
                () => {
                  // Spaces before the body (+ its plus).
                  b.get("need").set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").i32Eqz().brIf(done);
                      b.get("ptr").get("out").i32Add();
                      b.i32(32);
                      b.i32Store8();
                      b.get("out").i32(1).i32Add().set("out");
                      b.get("i").i32(1).i32Sub().set("i");
                      b.br(again);
                    }),
                  );
                  b.get("pl").if_(() => {
                    b.get("ptr").get("out").i32Add();
                    b.i32(43);
                    b.i32Store8();
                    b.get("out").i32(1).i32Add().set("out");
                  });
                  b.i32(0).set("i");
                  b.block((done) =>
                    b.loop((again) => {
                      b.get("i").get("len").i32GeS().brIf(done);
                      copyByte();
                      b.get("i").i32(1).i32Add().set("i");
                      b.br(again);
                    }),
                  );
                },
              );
            },
          );
        },
      );
    },
    () => {
      // No padding, maybe a plus.
      b.get("pl").if_(() => {
        b.get("ptr").get("out").i32Add();
        b.i32(43);
        b.i32Store8();
        b.get("out").i32(1).i32Add().set("out");
      });
      b.i32(0).set("i");
      b.block((done) =>
        b.loop((again) => {
          b.get("i").get("len").i32GeS().brIf(done);
          copyByte();
          b.get("i").i32(1).i32Add().set("i");
          b.br(again);
        }),
      );
    },
  );
  // The input's ownership moved into this call, so the padded copy replaces
  // it in the caller's hands: release the body string (a literal passes
  // through rho_drop untouched).
  b.get("s");
  b.call(indexOf("rho_drop"));
  b.get("ptr");
  return b.bytes();
}

/**
 * Build `rho_fmt_str_spec(s, prec, width, flags)`: consume `s` and return it
 * truncated to `prec` characters (a positive `prec` only; a truncated string
 * never splits a code point, and an invalid byte counts as one character),
 * then space-padded to `width` by the flag's alignment — `LEFT` pads right
 * (the plain forms' left default; the lowering hands it when no letter was
 * written), `^` centers with the extra character on the right, and the
 * bare default pads left (an explicit `>`). `zero` and the number signs
 * do not apply to strings and the lowering never passes them.
 */
function strSpecBody(indexOf: IndexOf): Uint8Array {
  const b = body(
    { s: "i32", prec: "i32", width: "i32", flags: "i32" },
    {
      len: "i32",
      cut: "i32",
      n: "i32",
      i: "i32",
      need: "i32",
      outLen: "i32",
      ptr: "i32",
      out: "i32",
      left: "i32",
    },
  );

  /** Push the byte of `s` at local `i`. */
  const byteAt = (): void => {
    b.get("s").i32(STR_DATA).i32Add();
    b.get("i");
    b.i32Add();
    b.i32Load8U();
  };
  /** Copy one byte of `s` at `i` to the output. */
  const copyByte = (): void => {
    b.get("ptr").get("out").i32Add();
    byteAt();
    b.i32Store8();
    b.get("out").i32(1).i32Add().set("out");
  };

  b.get("s").i32Load(STR_LEN).set("len");
  b.i32(0).set("n");
  b.i32(0).set("i");
  // Walk the characters: a positive prec stops after prec of them (the
  // truncation law), the full walk counts them for the width. A stray
  // continuation byte counts as one character.
  b.block((done) =>
    b.loop((again) => {
      b.get("i").get("len").i32GeS().brIf(done);
      b.get("prec").i32(0).i32GtS().if_(() => {
        b.get("n").get("prec").i32GeS().brIf(done);
      });
      byteAt();
      b.i32(0xc0).i32And().i32(0x80).i32Eq();
      b.if_(
        () => {
          b.get("i").i32(1).i32Add().set("i");
        },
        () => {
          b.get("i").i32(1).i32Add().set("i");
          b.block((inner) =>
            b.loop((again) => {
              b.get("i").get("len").i32GeS().brIf(inner);
              byteAt();
              b.i32(0xc0).i32And().i32(0x80).i32Ne();
              b.brIf(inner);
              b.get("i").i32(1).i32Add().set("i");
              b.br(again);
            }),
          );
        },
      );
      b.get("n").i32(1).i32Add().set("n");
      b.br(again);
    }),
  );
  b.get("i").set("cut");

  // The truncation kept the whole string and the width needs nothing.
  b.get("width").get("n").i32Sub().set("need");
  b.get("need").i32(0).i32LeS();
  b.get("cut").get("len").i32Eq();
  b.i32And();
  b.if_(() => {
    b.get("s");
    b.ret();
  });

  b.get("cut").set("outLen");
  b.get("need").i32(0).i32GtS().if_(() => {
    b.get("outLen").get("need").i32Add().set("outLen");
  });
  b.i32(STR_DATA).get("outLen").i32Add().i32(STRING_TYPE_TAG);
  b.i32(0); // the allocation-site argument: a shared runtime helper has no source site
  b.call(indexOf("rho_alloc"));
  b.set("ptr");
  b.get("ptr").get("outLen").i32Store(STR_LEN);
  b.get("ptr").get("outLen").i32Store(STR_CAP);
  b.i32(STR_DATA).set("out");

  // The body with its alignment: LEFT pads right (the plain forms' default
  // rides in as this flag), `^` centers (the extra pad character on the
  // right), and the bare default pads left (the explicit `>`). Strings
  // (and the bool/char plain forms the lowering routes through here) never
  // zero-pad and never take a sign, so only the alignment reaches here.
  b.get("flags").i32(SPEC_FLAG_CENTER).i32And().if_(
    () => {
      b.get("need").i32(2).i32DivS().set("left");
      b.get("left").set("i");
      b.block((done) =>
        b.loop((again) => {
          b.get("i").i32Eqz().brIf(done);
          b.get("ptr").get("out").i32Add();
          b.i32(32);
          b.i32Store8();
          b.get("out").i32(1).i32Add().set("out");
          b.get("i").i32(1).i32Sub().set("i");
          b.br(again);
        }),
      );
      b.i32(0).set("i");
      b.block((done) =>
        b.loop((again) => {
          b.get("i").get("cut").i32GeS().brIf(done);
          copyByte();
          b.get("i").i32(1).i32Add().set("i");
          b.br(again);
        }),
      );
      b.get("need").get("left").i32Sub().set("i");
      b.block((done) =>
        b.loop((again) => {
          b.get("i").i32Eqz().brIf(done);
          b.get("ptr").get("out").i32Add();
          b.i32(32);
          b.i32Store8();
          b.get("out").i32(1).i32Add().set("out");
          b.get("i").i32(1).i32Sub().set("i");
          b.br(again);
        }),
      );
    },
    () => {
      b.get("flags").i32(SPEC_FLAG_LEFT).i32And().if_(
        () => {
          // Left: the body, then the pad spaces.
          b.i32(0).set("i");
          b.block((done) =>
            b.loop((again) => {
              b.get("i").get("cut").i32GeS().brIf(done);
              copyByte();
              b.get("i").i32(1).i32Add().set("i");
              b.br(again);
            }),
          );
          b.get("need").i32(0).i32GtS().if_(() => {
            b.get("need").set("i");
            b.block((done) =>
              b.loop((again) => {
                b.get("i").i32Eqz().brIf(done);
                b.get("ptr").get("out").i32Add();
                b.i32(32);
                b.i32Store8();
                b.get("out").i32(1).i32Add().set("out");
                b.get("i").i32(1).i32Sub().set("i");
                b.br(again);
              }),
            );
          });
        },
        () => {
          // Right (the default here — the lowering hands the plain forms'
          // left default a LEFT flag instead): the pad spaces, then the body.
          b.get("need").i32(0).i32GtS().if_(() => {
            b.get("need").set("i");
            b.block((done) =>
              b.loop((again) => {
                b.get("i").i32Eqz().brIf(done);
                b.get("ptr").get("out").i32Add();
                b.i32(32);
                b.i32Store8();
                b.get("out").i32(1).i32Add().set("out");
                b.get("i").i32(1).i32Sub().set("i");
                b.br(again);
              }),
            );
          });
          b.i32(0).set("i");
          b.block((done) =>
            b.loop((again) => {
              b.get("i").get("cut").i32GeS().brIf(done);
              copyByte();
              b.get("i").i32(1).i32Add().set("i");
              b.br(again);
            }),
          );
        },
      );
    },
  );

  // The input's ownership moved into this call: release it (a literal passes
  // through rho_drop untouched; the pass-through early return above already
  // handed it back owned).
  b.get("s");
  b.call(indexOf("rho_drop"));
  b.get("ptr");
  return b.bytes();
}

/** The helper descriptors, in registration order (a helper may call the ones before it). */
export function specHelpers(): {
  name: string;
  params: number[];
  results: number[];
  calls: string[];
  body: (indexOf: IndexOf) => Uint8Array;
}[] {
  void LIMBS;
  return [
    { name: "rho_big_shr", params: [I, I], results: [], calls: [], body: () => bigShrBody() },
    { name: "rho_big_bit", params: [I, I], results: [I], calls: [], body: () => bigBitBody() },
    { name: "rho_big_divmod_small", params: [I, I], results: [I], calls: [], body: () => bigDivModSmallBody() },
    {
      name: "rho_fmt_f64_fixed",
      params: [F64T, I],
      results: [I],
      calls: [
        "rho_alloc",
        "rho_big_set_i64",
        "rho_big_mul_small",
        "rho_big_shl",
        "rho_big_shr",
        "rho_big_bit",
        "rho_big_add",
        "rho_big_divmod_small",
      ],
      body: (indexOf) => fixedFloatBody(indexOf, true),
    },
    {
      name: "rho_fmt_f32_fixed",
      params: [F32T, I],
      results: [I],
      calls: [
        "rho_alloc",
        "rho_big_set_i64",
        "rho_big_mul_small",
        "rho_big_shl",
        "rho_big_shr",
        "rho_big_bit",
        "rho_big_add",
        "rho_big_divmod_small",
      ],
      body: (indexOf) => fixedFloatBody(indexOf, false),
    },
    {
      name: "rho_fmt_f64_exp",
      params: [F64T, I, I],
      results: [I],
      calls: [
        "rho_alloc",
        "rho_big_set_i64",
        "rho_big_mul_small",
        "rho_big_shl",
        "rho_big_shr",
        "rho_big_bit",
        "rho_big_add",
        "rho_big_cmp",
        "rho_big_divmod_small",
      ],
      body: (indexOf) => expFloatBody(indexOf, true),
    },
    {
      name: "rho_fmt_f32_exp",
      params: [F32T, I, I],
      results: [I],
      calls: [
        "rho_alloc",
        "rho_big_set_i64",
        "rho_big_mul_small",
        "rho_big_shl",
        "rho_big_shr",
        "rho_big_bit",
        "rho_big_add",
        "rho_big_cmp",
        "rho_big_divmod_small",
      ],
      body: (indexOf) => expFloatBody(indexOf, false),
    },
    {
      name: "rho_fmt_i32_spec",
      params: [I, I, I, I],
      results: [I],
      calls: ["rho_alloc"],
      body: (indexOf) => intSpecBody(indexOf, false, false),
    },
    {
      name: "rho_fmt_byte_spec",
      params: [I, I, I, I],
      results: [I],
      calls: ["rho_alloc"],
      body: (indexOf) => intSpecBody(indexOf, false, true),
    },
    {
      name: "rho_fmt_u32_spec",
      params: [I, I, I, I],
      results: [I],
      calls: ["rho_alloc"],
      // The u32 row of the same body: the digits of the UNSIGNED 32-bit
      // pattern (4294967295 prints itself, never a sign).
      body: (indexOf) => intSpecBody(indexOf, false, true),
    },
    {
      name: "rho_fmt_i64_spec",
      params: [J, I, I, I],
      results: [I],
      calls: ["rho_alloc"],
      body: (indexOf) => intSpecBody(indexOf, true, false),
    },
    {
      name: "rho_fmt_u64_spec",
      params: [J, I, I, I],
      results: [I],
      calls: ["rho_alloc"],
      // The u64 row of the same body: the digits of the UNSIGNED 64-bit
      // pattern (all ones prints 18446744073709551615, never a sign).
      body: (indexOf) => intSpecBody(indexOf, true, true),
    },
    {
      name: "rho_fmt_pad",
      params: [I, I, I],
      results: [I],
      calls: ["rho_alloc"],
      body: padBody,
    },
    {
      name: "rho_fmt_str_spec",
      params: [I, I, I, I],
      results: [I],
      calls: ["rho_alloc"],
      body: strSpecBody,
    },
  ];
}
