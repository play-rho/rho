/**
 * `rho_fmt_f64` and `rho_fmt_f32`: the text of a floating-point number.
 *
 * The digits are the shortest decimal that reads back as the same number,
 * which is what Rust's `{}` Display writes: `0.1` is written `0.1`, not
 * `0.10000000000000001`. The layout never uses an exponent: a magnitude is
 * spelled out in full (`1e10` as `10000000000`, `1e-10` as `0.0000000001`),
 * a whole number has no fractional part (`2.0` as `2`, `-0.0` as `-0`), and
 * the specials are `inf`, `-inf` and `nan`. `test/shortest-digits.ts` is the
 * same algorithm written with BigInt; the tests check the two against each
 * other and against a JavaScript oracle.
 *
 * Algorithm: Dragon4 in its shortest form (Steele & White; Burger & Dybvig).
 * A number is `f * 2^e` with `f` one above the mantissa width (53 bits for a
 * double, 24 for a float). The digits come one at a time from the fraction
 * `R / S`, which starts as the value itself. Two margins, `MP` and `MM`, say
 * how far the digits written so far are from the midpoints to the neighbours
 * above and below; the digits stop as soon as they lie between the margins.
 * Both widths run through the same body: only the way the raw bits are read
 * and the mantissa and exponent constants differ.
 *
 * The numbers do not fit in 64 bits (`S` reaches 2^1076), so they are small
 * bignums: at most `LIMBS` little-endian 32-bit limbs in the runtime's
 * scratch memory, kept without leading zero limbs. Every helper here is put
 * into a module only when something in the module calls it.
 */

import { BodyBuilder, body } from "./asm.js";
import { ValType } from "./encoder.js";
import { STRING_TYPE_TAG } from "../types.js";

/** Limbs per number: 1536 bits. The largest number here is below 2^1135. */
const LIMBS = 48;
const BIG_BYTES = 4 * (LIMBS + 1);
/**
 * Scratch addresses, in the runtime's low memory. A number is its limb count
 * (an i32), then its limbs.
 */
const R = 64;
const MP = R + BIG_BYTES;
const MM = MP + BIG_BYTES;
const S = MM + BIG_BYTES;
const T = S + BIG_BYTES;
/** The digits of the result, one byte each. A double never needs more than 17. */
const DIGITS = T + BIG_BYTES;
/** Only a bug can reach it; without it the bug would never end. */
const MAX_DIGITS = 40;

/** Where a string keeps its length and its bytes, after the header and the type tag. */
const STR_LEN = 12;
const STR_CAP = 16;
const STR_DATA = 20;

const I = ValType.I32;
const J = ValType.I64;
const F = ValType.F64;

/** Resolves a runtime function name to its index in the module. */
export type IndexOf = (name: string) => number;

type Any = BodyBuilder<string>;

/** Push the address of limb `i` of the number whose address is in local `p`. */
function limb(b: Any, p: string, i: string): Any {
  return b.get(p).i32(4).get(i).i32(4).i32Mul().i32Add().i32Add();
}

/** Drop the leading zero limbs of the number in `p`, whose count is in local `len`. */
function trim(b: Any, p: string): void {
  b.block((done) =>
    b.loop((again) => {
      b.get("len").i32Eqz().brIf(done);
      b.get("len").i32(1).i32Sub().set("i");
      limb(b, p, "i");
      b.i32Load().i32Eqz().i32Eqz().brIf(done);
      b.get("i").set("len");
      b.br(again);
    }),
  );
  b.get(p).get("len").i32Store();
}

/** `rho_big_set_i64(p: i32, v: i64)`: the number in `p` becomes `v`. */
function bigSetI64(indexOf: IndexOf): Uint8Array {
  const b = body({ p: "i32", v: "i64" }, {});
  // The two low limbs are the 64 bits, little endian.
  b.get("p").get("v").i64Store(4);
  // length = 2, 1 or 0
  b.get("v").i64(32).i64ShrU().i64Eqz().if_(
    () =>
      b.get("v").i64Eqz().if_(
        () => b.get("p").i32(0).i32Store(),
        () => b.get("p").i32(1).i32Store(),
      ),
    () => b.get("p").i32(2).i32Store(),
  );
  return b.bytes();
}

/** `rho_big_shl(p: i32, bits: i32)`: multiplies the number in `p` by 2^bits. */
function bigShl(indexOf: IndexOf): Uint8Array {
  const b = body(
    { p: "i32", bits: "i32" },
    { len: "i32", ws: "i32", bs: "i32", i: "i32", extra: "i32" },
  );
  b.get("p").i32Load().set("len");
  b.get("len").i32Eqz().if_(() => b.ret());
  b.get("bits").i32(5).i32ShrU().set("ws");
  b.get("bits").i32(31).i32And().set("bs");

  // Whole limbs: everything moves up by `ws` limbs, highest first.
  b.get("ws").i32(0).i32GtS().if_(() => {
    b.get("len").set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").i32Eqz().brIf(done);
        b.get("i").i32(1).i32Sub().set("i");
        // limb[i + ws] = limb[i]
        b.get("p").i32(4).get("i").get("ws").i32Add().i32(4).i32Mul().i32Add().i32Add();
        limb(b, "p", "i");
        b.i32Load();
        b.i32Store();
        b.br(again);
      }),
    );
    // The limbs left free at the bottom are zero.
    b.i32(0).set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").get("ws").i32GeS().brIf(done);
        limb(b, "p", "i");
        b.i32(0);
        b.i32Store();
        b.get("i").i32(1).i32Add().set("i");
        b.br(again);
      }),
    );
    b.get("len").get("ws").i32Add().set("len");
  });

  // The bits inside a limb.
  b.get("bs").i32(0).i32GtS().if_(() => {
    // extra = what is shifted out of the highest limb
    b.get("p").i32(4).get("len").i32(1).i32Sub().i32(4).i32Mul().i32Add().i32Add();
    b.i32Load().i32(32).get("bs").i32Sub().i32ShrU().set("extra");
    b.get("len").set("i");
    b.block((done) =>
      b.loop((again) => {
        b.get("i").i32Eqz().brIf(done);
        b.get("i").i32(1).i32Sub().set("i");
        limb(b, "p", "i");
        // limb[i] << bs
        limb(b, "p", "i");
        b.i32Load().get("bs").i32Shl();
        // | (i > 0 ? limb[i - 1] >>> (32 - bs) : 0)
        b.get("i").i32(0).i32GtS().ifI32(
          () => {
            limb(b, "p", "i");
            b.i32(4).i32Sub().i32Load().i32(32).get("bs").i32Sub().i32ShrU();
          },
          () => b.i32(0),
        );
        b.i32Or();
        b.i32Store();
        b.br(again);
      }),
    );
    b.get("extra").i32(0).i32GtS().if_(() => {
      limb(b, "p", "len");
      b.get("extra");
      b.i32Store();
      b.get("len").i32(1).i32Add().set("len");
    });
  });
  b.get("p").get("len").i32Store();
  return b.bytes();
}

/** `rho_big_mul_small(p: i32, m: i32)`: multiplies the number in `p` by `m`, which is below 2^30. */
function bigMulSmall(indexOf: IndexOf): Uint8Array {
  const b = body({ p: "i32", m: "i32" }, { len: "i32", i: "i32", carry: "i64", t: "i64" });
  b.get("p").i32Load().set("len");
  b.i32(0).set("i");
  b.i64(0).set("carry");
  b.block((done) =>
    b.loop((again) => {
      b.get("i").get("len").i32GeS().brIf(done);
      limb(b, "p", "i");
      // t = limb[i] * m + carry, in 64 bits; its low 32 bits are the new limb
      limb(b, "p", "i");
      b.i32Load().i64ExtendI32U().get("m").i64ExtendI32U().i64Mul().get("carry").i64Add().tee("t").i32WrapI64();
      b.i32Store();
      b.get("t").i64(32).i64ShrU().set("carry");
      b.get("i").i32(1).i32Add().set("i");
      b.br(again);
    }),
  );
  b.get("carry").i64(0).i64Ne().if_(() => {
    limb(b, "p", "len");
    b.get("carry").i32WrapI64();
    b.i32Store();
    b.get("len").i32(1).i32Add().set("len");
    b.get("p").get("len").i32Store();
  });
  return b.bytes();
}

/** `rho_big_add(p: i32, q: i32)`: adds the number in `q` to the number in `p`. */
function bigAdd(indexOf: IndexOf): Uint8Array {
  const b = body(
    { p: "i32", q: "i32" },
    { lenP: "i32", lenQ: "i32", len: "i32", i: "i32", t: "i64" },
  );
  b.get("p").i32Load().set("lenP");
  b.get("q").i32Load().set("lenQ");
  b.get("lenP").get("lenQ").i32GeS().ifI32(() => b.get("lenP"), () => b.get("lenQ")).set("len");
  b.i32(0).set("i");
  b.i64(0).set("t");
  b.block((done) =>
    b.loop((again) => {
      b.get("i").get("len").i32GeS().brIf(done);
      limb(b, "p", "i");
      // t = limbP[i] + limbQ[i] + carry; a limb past the end of a number is 0
      b.get("i").get("lenP").i32LtS().ifI32(
        () => {
          limb(b, "p", "i");
          b.i32Load();
        },
        () => b.i32(0),
      ).i64ExtendI32U();
      b.get("i").get("lenQ").i32LtS().ifI32(
        () => {
          limb(b, "q", "i");
          b.i32Load();
        },
        () => b.i32(0),
      ).i64ExtendI32U();
      b.i64Add().get("t").i64Add().tee("t").i32WrapI64();
      b.i32Store();
      b.get("t").i64(32).i64ShrU().set("t");
      b.get("i").i32(1).i32Add().set("i");
      b.br(again);
    }),
  );
  b.get("t").i64(0).i64Ne().if_(() => {
    limb(b, "p", "len");
    b.i32(1);
    b.i32Store();
    b.get("len").i32(1).i32Add().set("len");
  });
  b.get("p").get("len").i32Store();
  return b.bytes();
}

/**
 * `rho_big_sub(p: i32, q: i32)`: subtracts the number in `q` from the number
 * in `p`, which must not be smaller.
 */
function bigSub(indexOf: IndexOf): Uint8Array {
  const b = body(
    { p: "i32", q: "i32" },
    { lenP: "i32", lenQ: "i32", len: "i32", i: "i32", t: "i64", borrow: "i64" },
  );
  b.get("p").i32Load().set("lenP");
  b.get("q").i32Load().set("lenQ");
  b.i32(0).set("i");
  b.i64(0).set("borrow");
  b.block((done) =>
    b.loop((again) => {
      b.get("i").get("lenP").i32GeS().brIf(done);
      limb(b, "p", "i");
      // t = limbP[i] - limbQ[i] - borrow
      limb(b, "p", "i");
      b.i32Load().i64ExtendI32U();
      b.get("i").get("lenQ").i32LtS().ifI32(
        () => {
          limb(b, "q", "i");
          b.i32Load();
        },
        () => b.i32(0),
      ).i64ExtendI32U();
      b.i64Sub().get("borrow").i64Sub().set("t");
      // Negative: borrow 2^32 from the next limb.
      b.get("t").i64(0).i64LtS().if_(
        () => {
          b.get("t").i64(0x100000000n).i64Add().set("t");
          b.i64(1).set("borrow");
        },
        () => b.i64(0).set("borrow"),
      );
      b.get("t").i32WrapI64();
      b.i32Store();
      b.get("i").i32(1).i32Add().set("i");
      b.br(again);
    }),
  );
  b.get("lenP").set("len");
  trim(b, "p");
  return b.bytes();
}

/** `rho_big_cmp(p: i32, q: i32) -> i32`: -1, 0 or 1. */
function bigCmp(indexOf: IndexOf): Uint8Array {
  const b = body({ p: "i32", q: "i32" }, { lenP: "i32", lenQ: "i32", i: "i32", a: "i32", c: "i32" });
  b.get("p").i32Load().set("lenP");
  b.get("q").i32Load().set("lenQ");
  // Neither number has leading zero limbs, so the longer one is the larger.
  b.get("lenP").get("lenQ").i32Ne().if_(() => {
    b.get("lenP").get("lenQ").i32LtS().ifI32(() => b.i32(-1), () => b.i32(1));
    b.ret();
  });
  // From the top down to the first limb that differs.
  b.get("lenP").set("i");
  b.block((done) =>
    b.loop((again) => {
      b.get("i").i32Eqz().brIf(done);
      b.get("i").i32(1).i32Sub().set("i");
      limb(b, "p", "i");
      b.i32Load().set("a");
      limb(b, "q", "i");
      b.i32Load().set("c");
      b.get("a").get("c").i32Ne().if_(() => {
        b.get("a").get("c").i32LtU().ifI32(() => b.i32(-1), () => b.i32(1));
        b.ret();
      });
      b.br(again);
    }),
  );
  b.i32(0);
  return b.bytes();
}

/** `rho_big_copy(dst: i32, src: i32)`: the number in `dst` becomes the one in `src`. */
function bigCopy(indexOf: IndexOf): Uint8Array {
  const b = body({ dst: "i32", src: "i32" }, { len: "i32", i: "i32" });
  b.get("src").i32Load().set("len");
  b.get("dst").get("len").i32Store();
  b.i32(0).set("i");
  b.block((done) =>
    b.loop((again) => {
      b.get("i").get("len").i32GeS().brIf(done);
      limb(b, "dst", "i");
      limb(b, "src", "i");
      b.i32Load();
      b.i32Store();
      b.get("i").i32(1).i32Add().set("i");
      b.br(again);
    }),
  );
  return b.bytes();
}

/** Multiply the number at address `p` by 10^k. `k` is a non-negative i32 local that is used up. */
function mulPow10(b: Any, indexOf: IndexOf, p: number, k: string): void {
  // 10^9 at a time: the largest power of ten whose product with a limb fits in 64 bits.
  b.block((done) =>
    b.loop((again) => {
      b.get(k).i32(9).i32LtS().brIf(done);
      b.i32(p).i32(1000000000);
      b.call(indexOf("rho_big_mul_small"));
      b.get(k).i32(9).i32Sub().set(k);
      b.br(again);
    }),
  );
  // What is left, one ten at a time.
  b.block((done) => {
    b.get(k).i32(0).i32LeS().brIf(done);
    b.i32(1).set("d");
    // The exit from this loop jumps past the loop, not past the multiply.
    b.block((over) =>
      b.loop((again) => {
        b.get(k).i32(0).i32LeS().brIf(over);
        b.get("d").i32(10).i32Mul().set("d");
        b.get(k).i32(1).i32Sub().set(k);
        b.br(again);
      }),
    );
    b.i32(p).get("d");
    b.call(indexOf("rho_big_mul_small"));
  });
}

/**
 * How one floating-point width is taken apart. Both widths share the whole
 * Dragon4 body; only the way the bits are read and the layout constants
 * differ.
 */
interface FloatSpec {
  /** Pushes the raw bit pattern of `v` (local 0) as an i64. */
  loadBits: (b: Any) => void;
  /** Position of the exponent field in the bits, and its width. */
  expShift: number;
  expMask: number;
  /** e = expField - normalBias for a normal number. */
  normalBias: number;
  /** e for a subnormal, where the mantissa has no implicit 1. */
  subnormalE: number;
  /** The exponent field with every bit set. */
  specialMask: bigint;
  /** Every bit except the sign: the mask the special cases read the value through. */
  absMask: bigint;
  /** Bits of mantissa below the implicit 1. */
  mantBits: number;
  /** The smallest mantissa of a binade, 2^mantBits. */
  lowest: bigint;
}

const F64_SPEC: FloatSpec = {
  loadBits: (b) => b.get("v").i64ReinterpretF64(),
  expShift: 52,
  expMask: 0x7ff,
  normalBias: 1075,
  subnormalE: -1074,
  specialMask: 0x7ff0000000000000n,
  absMask: 0x7fffffffffffffffn,
  mantBits: 52,
  lowest: 1n << 52n,
};

const F32_SPEC: FloatSpec = {
  loadBits: (b) => b.get("v").i32ReinterpretF32().i64ExtendI32U(),
  expShift: 23,
  expMask: 0xff,
  normalBias: 150,
  subnormalE: -149,
  specialMask: 0x7f800000n,
  absMask: 0x7fffffffn,
  mantBits: 23,
  lowest: 1n << 23n,
};

/** Build `rho_fmt_f64(v: f64) -> i32` or `rho_fmt_f32(v: f32) -> i32`. */
function fmtFloat(indexOf: IndexOf, spec: FloatSpec): Uint8Array {
  const b = body(
    { v: spec === F64_SPEC ? "f64" : "f32" },
    {
      bits: "i64",
      f: "i64",
      sign: "i32",
      e: "i32",
      expField: "i32",
      top: "i32",
      strict: "i32",
      kappa: "i32",
      i: "i32",
      d: "i32",
      q: "i32",
      tc1: "i32",
      tc2: "i32",
      n: "i32",
      ptr: "i32",
      len: "i32",
      pos: "i32",
      m: "i32",
      rule: "i32",
    },
  );

  /** Call a bignum helper on the numbers at these addresses. */
  const big = (name: string, ...addresses: number[]) => {
    for (const a of addresses) b.i32(a);
    b.call(indexOf(name));
  };

  /** Append a byte to the result. */
  const byte = (write: () => void) => {
    b.get("ptr").get("pos").i32Add();
    write();
    b.i32Store8();
    b.get("pos").i32(1).i32Add().set("pos");
  };
  const fixed = (code: number) => () => byte(() => b.i32(code));
  /** Append the digit `i` of DIGITS. */
  const digit = () => byte(() => b.i32(DIGITS).get("i").i32Add().i32Load8U());
  /** `for (i = start; not stop; i++) step()`. `stop` leaves 1 to end the run. */
  const run = (start: () => void, stop: () => void, step: () => void) => {
    start();
    b.block((done) =>
      b.loop((again) => {
        stop();
        b.brIf(done);
        step();
        b.get("i").i32(1).i32Add().set("i");
        b.br(again);
      }),
    );
  };
  /** Allocate a short fixed text such as "nan" into `ptr`. */
  const makeLiteral = (text: string) => {
    b.i32(STR_DATA + text.length).i32(STRING_TYPE_TAG);
    b.call(indexOf("rho_alloc"));
    b.set("ptr");
    b.get("ptr").i32(text.length).i32Store(STR_LEN);
    b.get("ptr").i32(text.length).i32Store(STR_CAP);
    for (let at = 0; at < text.length; at++) {
      b.get("ptr").i32(text.charCodeAt(at)).i32Store8(STR_DATA + at);
    }
  };
  /** Return a short fixed text such as "nan". */
  const returnLiteral = (text: string) => {
    makeLiteral(text);
    b.get("ptr");
    b.ret();
  };
  const isLowest = () => b.get("f").i64(spec.lowest).i64Eq();
  /** The number at `p` becomes f * 2^shift; `pushShift` pushes the shift count. */
  const fromF = (p: number, pushShift: () => void) => {
    b.i32(p).get("f");
    b.call(indexOf("rho_big_set_i64"));
    b.i32(p);
    pushShift();
    b.call(indexOf("rho_big_shl"));
  };
  /**
   * The number at `p` becomes 2^(flip * e + extra), where `flip` is 1 or -1:
   * for a negative `e` the shift count has to be positive.
   */
  const powOfTwo = (p: number, extra: number, flip = 1) => {
    b.i32(p).i64(1);
    b.call(indexOf("rho_big_set_i64"));
    b.i32(p).get("e").i32(flip).i32Mul().i32(extra).i32Add();
    b.call(indexOf("rho_big_shl"));
  };
  const constant = (p: number, value: number) => {
    b.i32(p).i64(value);
    b.call(indexOf("rho_big_set_i64"));
  };

  // ------------------------------------------------------------------
  // Special values
  // ------------------------------------------------------------------

  spec.loadBits(b);
  b.set("bits");
  // NaN: every bit of the exponent set, and a nonzero fraction.
  b.get("bits").i64(spec.absMask).i64And().i64(spec.specialMask).i64GtU().if_(() => {
    returnLiteral("nan");
  });
  b.get("bits").i64(spec === F64_SPEC ? 63 : 31).i64ShrU().i32WrapI64().set("sign");
  b.get("bits").i64(spec.absMask).i64And().i64(spec.specialMask).i64Eq().if_(() => {
    b.get("sign").if_(() => makeLiteral("-inf"), () => makeLiteral("inf"));
    b.get("ptr");
    b.ret();
  });
  b.get("bits").i64(spec.absMask).i64And().i64Eqz().if_(() => {
    // Zero keeps its sign: -0.0 reads "-0".
    b.get("sign").if_(() => returnLiteral("-0"), () => returnLiteral("0"));
  });

  // ------------------------------------------------------------------
  // |v| = f * 2^e
  // ------------------------------------------------------------------

  b.get("bits").i64(spec.expShift).i64ShrU().i32WrapI64().i32(spec.expMask).i32And().set("expField");
  b.get("bits").i64((1n << BigInt(spec.mantBits)) - 1n).i64And().set("f");
  b.get("expField").i32Eqz().if_(
    // Subnormal: no leading 1 in the mantissa.
    () => b.i32(spec.subnormalE).set("e"),
    () => {
      b.get("f").i64(spec.lowest).i64Or().set("f");
      b.get("expField").i32(spec.normalBias).i32Sub().set("e");
    },
  );
  // A decimal exactly on a midpoint reads back as v only when f is even,
  // because ties round to even. For an odd f the margins stop short of equality.
  b.get("f").i64(1).i64And().i32WrapI64().set("strict");

  // top = position of the highest set bit of f
  b.get("f").i64(32).i64ShrU().set("bits");
  b.i32(0).set("top");
  b.get("bits").i64Eqz().if_(() => b.get("f").set("bits"), () => b.i32(32).set("top"));
  b.block((done) =>
    b.loop((again) => {
      b.get("bits").i64(1).i64ShrU().i64Eqz().brIf(done);
      b.get("bits").i64(1).i64ShrU().set("bits");
      b.get("top").i32(1).i32Add().set("top");
      b.br(again);
    }),
  );

  // R / S is |v|. The margins are half the distance to the neighbour above (MP)
  // and below (MM). When f is the smallest mantissa of its binade, the double
  // below belongs to the binade under it and is only half as far away.
  b.get("e").i32(0).i32GeS().if_(
    () => {
      isLowest().if_(
        () => {
          fromF(R, () => b.get("e").i32(2).i32Add());
          powOfTwo(MP, 1);
          powOfTwo(MM, 0);
          constant(S, 4);
        },
        () => {
          fromF(R, () => b.get("e").i32(1).i32Add());
          powOfTwo(MP, 0);
          powOfTwo(MM, 0);
          constant(S, 2);
        },
      );
    },
    () => {
      // A subnormal never has the smallest mantissa, so here it means: the neighbour below is nearer.
      isLowest().if_(
        () => {
          fromF(R, () => b.i32(2));
          constant(MP, 2);
          constant(MM, 1);
          powOfTwo(S, 2, -1);
        },
        () => {
          fromF(R, () => b.i32(1));
          constant(MP, 1);
          constant(MM, 1);
          powOfTwo(S, 1, -1);
        },
      );
    },
  );

  // ------------------------------------------------------------------
  // Scale so that R / S is in [0.1, 1)
  // ------------------------------------------------------------------

  // kappa is the number of digits in front of the decimal point of |v|:
  // floor(log10(|v|)) + 1. With f in [2^top, 2^(top + 1)), that is near
  // (top + e) * log10(2), with log10(2) taken as 0.30103.
  b.get("top").get("e").i32Add().i32(30103).i32Mul().set("m");
  b.get("m").i32(100000).i32DivS().set("kappa");
  // Division cuts off toward zero: for a negative product with a rest, go one lower.
  b.get("m").i32(100000).i32RemS().i32(0).i32Ne().get("m").i32(0).i32LtS().i32And().if_(() => {
    b.get("kappa").i32(1).i32Sub().set("kappa");
  });
  b.get("kappa").i32(1).i32Add().set("kappa");
  b.get("kappa").i32(0).i32GeS().if_(
    () => {
      b.get("kappa").set("m");
      mulPow10(b, indexOf, S, "m");
    },
    () => {
      // Dividing by 10^kappa is the same as multiplying everything else by 10^-kappa.
      for (const p of [R, MP, MM]) {
        b.get("kappa").i32(-1).i32Mul().set("m");
        mulPow10(b, indexOf, p, "m");
      }
    },
  );
  // The estimate can be one too small, never too large: then |v| is not below 10^kappa.
  big("rho_big_cmp", R, S);
  b.i32(0).i32GeS().if_(() => {
    b.get("kappa").i32(1).i32Add().set("kappa");
    b.i32(S).i32(10);
    b.call(indexOf("rho_big_mul_small"));
  });


  // ------------------------------------------------------------------
  // Digits, as ASCII: the byte for digit q is '0' + q.
  // ------------------------------------------------------------------

  b.i32(0).set("i");
  b.i32(0).set("n");
  b.block((stop) =>
    b.loop((again) => {
      // One more digit: everything is ten times as fine.
      for (const p of [R, MP, MM]) {
        b.i32(p).i32(10);
        b.call(indexOf("rho_big_mul_small"));
      }

      // q = R / S, found by taking S away as often as it fits; R keeps the rest.
      b.i32(0).set("q");
      b.block((enough) =>
        b.loop((take) => {
          big("rho_big_cmp", R, S);
          b.i32(0).i32LtS().brIf(enough);
          big("rho_big_sub", R, S);
          b.get("q").i32(1).i32Add().set("q");
          b.br(take);
        }),
      );

      // tc1: the digits so far are within the lower margin.
      // tc2: the digits with the last one raised are within the upper margin.
      // An odd f leaves the margin out at equality, so the bar moves by one.
      big("rho_big_cmp", R, MM);
      b.i32(1).get("strict").i32Sub().i32LtS().set("tc1");
      big("rho_big_copy", T, R);
      big("rho_big_add", T, MP);
      big("rho_big_cmp", T, S);
      b.get("strict").i32(1).i32Sub().i32GtS().set("tc2");

      b.get("tc1").get("tc2").i32Or().i32Eqz().if_(
        () => {
          // Neither margin reached: the digit is settled.
          b.i32(DIGITS).get("n").i32Add().get("q").i32(48).i32Add().i32Store8();
          b.get("n").i32(1).i32Add().set("n");
          b.get("i").i32(1).i32Add().set("i");
          b.get("i").i32(MAX_DIGITS).i32LtS().brIf(again);
        },
        () => {
          // The last digit. Within the upper margin only, it is one higher.
          b.get("tc1").i32Eqz().get("tc2").i32And().if_(() => b.get("q").i32(1).i32Add().set("q"));
          // Within both, which are then equidistant: take the one with an even
          // digit — raise only when 2*R is past S, or exactly on it with q odd.
          b.get("tc1").get("tc2").i32And().if_(() => {
            big("rho_big_copy", T, R);
            b.i32(T).i32(2);
            b.call(indexOf("rho_big_mul_small"));
            big("rho_big_cmp", T, S);
            b.set("d");
            b.get("d").i32(0).i32GtS().if_(() => b.get("q").i32(1).i32Add().set("q"));
            b.get("d").i32Eqz().get("q").i32(1).i32And().i32And().if_(() => {
              b.get("q").i32(1).i32Add().set("q");
            });
          });
          b.i32(DIGITS).get("n").i32Add().get("q").i32(48).i32Add().i32Store8();
          b.get("n").i32(1).i32Add().set("n");
          b.br(stop);
        },
      );
      // Reached only at the limit.
      b.get("i").i32(MAX_DIGITS).i32GeS().brIf(stop);
    }),
  );

  // A digit raised to 10 carries into the one before it. Out of the first
  // digit, the number is the next power of ten.
  b.get("n").i32(1).i32Sub().set("i");
  b.block((done) =>
    b.loop((again) => {
      b.i32(DIGITS).get("i").i32Add().i32Load8U().i32(58).i32Ne().brIf(done);
      b.i32(DIGITS).get("i").i32Add().i32(48).i32Store8();
      b.get("i").i32Eqz().if_(
        () => {
          b.i32(DIGITS).i32(49).i32Store8();
          b.get("kappa").i32(1).i32Add().set("kappa");
          b.br(done);
        },
        () => {
          b.get("i").i32(1).i32Sub().set("i");
          b.i32(DIGITS).get("i").i32Add();
          b.i32(DIGITS).get("i").i32Add().i32Load8U().i32(1).i32Add();
          b.i32Store8();
        },
      );
      b.br(again);
    }),
  );
  // The zeros a carry leaves at the end are not digits.
  b.block((done) =>
    b.loop((again) => {
      b.get("n").i32(1).i32LeS().brIf(done);
      b.i32(DIGITS).get("n").i32Add().i32(1).i32Sub().i32Load8U().i32(48).i32Ne().brIf(done);
      b.get("n").i32(1).i32Sub().set("n");
      b.br(again);
    }),
  );

  // ------------------------------------------------------------------
  // Layout, the way Rust's Display writes it: never an exponent. With n
  // digits and the point after the kappa-th digit:
  //   1. kappa >= n:   the digits, then zeros up to the point
  //   2. 0 < kappa < n: the point inside the digits
  //   3. kappa <= 0:   "0.", zeros, the digits
  // ------------------------------------------------------------------

  b.i32(1).set("rule");
  b.get("kappa").i32(0).i32GtS().get("kappa").get("n").i32LtS().i32And().if_(() => b.i32(2).set("rule"));
  b.get("kappa").i32(0).i32LeS().if_(() => b.i32(3).set("rule"));

  // The sign and the point take their room; there is no "e".
  b.get("rule").i32(1).i32Eq().if_(() => b.get("kappa").set("len"));
  b.get("rule").i32(2).i32Eq().if_(() => b.get("n").i32(1).i32Add().set("len"));
  b.get("rule").i32(3).i32Eq().if_(() => b.i32(2).get("kappa").i32Sub().get("n").i32Add().set("len"));
  b.get("sign").get("len").i32Add().set("len");

  b.i32(STR_DATA).get("len").i32Add().i32(STRING_TYPE_TAG);
  b.call(indexOf("rho_alloc"));
  b.set("ptr");
  b.get("ptr").get("len").i32Store(STR_LEN);
  b.get("ptr").get("len").i32Store(STR_CAP);
  b.i32(STR_DATA).set("pos");
  b.get("sign").if_(fixed(45));

  b.get("rule").i32(1).i32Eq().if_(() => {
    run(() => b.i32(0).set("i"), () => b.get("i").get("n").i32GeS(), digit);
    run(() => b.get("n").set("i"), () => b.get("i").get("kappa").i32GeS(), fixed(48));
  });
  b.get("rule").i32(2).i32Eq().if_(() => {
    run(() => b.i32(0).set("i"), () => b.get("i").get("kappa").i32GeS(), digit);
    fixed(46)();
    run(() => b.get("kappa").set("i"), () => b.get("i").get("n").i32GeS(), digit);
  });
  b.get("rule").i32(3).i32Eq().if_(() => {
    fixed(48)();
    fixed(46)();
    // -kappa zeros between the point and the first digit.
    run(() => b.i32(0).set("i"), () => b.get("i").get("kappa").i32Add().i32(0).i32GeS(), fixed(48));
    run(() => b.i32(0).set("i"), () => b.get("i").get("n").i32GeS(), digit);
  });

  b.get("ptr");
  return b.bytes();
}

/** The calls every fmt helper makes: the bignums and the allocator. */
const FMT_CALLS = [
  "rho_alloc",
  "rho_big_set_i64",
  "rho_big_shl",
  "rho_big_mul_small",
  "rho_big_copy",
  "rho_big_add",
  "rho_big_cmp",
  "rho_big_sub",
];

/**
 * The helpers behind `rho_fmt_f64` and `rho_fmt_f32`, in call order. `calls`
 * names the runtime functions each one calls, so that a module that uses one
 * gets the others.
 */
export function floatHelpers(): {
  name: string;
  params: number[];
  results: number[];
  calls: string[];
  body: (indexOf: IndexOf) => Uint8Array;
}[] {
  return [
    { name: "rho_big_set_i64", params: [I, J], results: [], calls: [], body: bigSetI64 },
    { name: "rho_big_shl", params: [I, I], results: [], calls: [], body: bigShl },
    { name: "rho_big_mul_small", params: [I, I], results: [], calls: [], body: bigMulSmall },
    { name: "rho_big_add", params: [I, I], results: [], calls: [], body: bigAdd },
    { name: "rho_big_sub", params: [I, I], results: [], calls: [], body: bigSub },
    { name: "rho_big_cmp", params: [I, I], results: [I], calls: [], body: bigCmp },
    { name: "rho_big_copy", params: [I, I], results: [], calls: [], body: bigCopy },
    {
      name: "rho_fmt_f64",
      params: [ValType.F64],
      results: [I],
      calls: FMT_CALLS,
      body: (indexOf) => fmtFloat(indexOf, F64_SPEC),
    },
    {
      name: "rho_fmt_f32",
      params: [ValType.F32],
      results: [I],
      calls: FMT_CALLS,
      body: (indexOf) => fmtFloat(indexOf, F32_SPEC),
    },
  ];
}
