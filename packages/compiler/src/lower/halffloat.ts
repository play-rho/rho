// The 16-bit float storage types' conversions (item 130), lowered inline:
// the conversion is software, spelled as integer bit math over the i32 lane.
// One law for both widths (f16 = IEEE binary16, bf16 = bfloat16):
// - `toF32` is exact (every 16-bit value is a binary32 value; the NaNs
//   answer the target width's canonical quiet NaN, sign kept);
// - `fromF32` rounds to nearest with ties to even, answers an infinity of
//   the argument's sign on overflow, reaches zero through the subnormals on
//   underflow, and answers the canonical quiet NaN for a NaN input;
// - `toBits`/`fromBits` are the i32 word moves (the pattern rides the lane).

import { I32_TYPE } from "./shared.js";
import type { Lowerer } from "./core.js";
import type { IrLocal, IrInstr } from "../ir.js";

/** One i32 constant into a fresh temp, emitted at the current position. */
function cst(l: Lowerer, v: number): IrLocal {
  const t = l.newTemp(I32_TYPE, "hfK");
  l.emit({ k: "const", dst: t.index, wasm: "i32", value: v });
  return t;
}

/** Emit `dst = a OP b` over two locals (i32). */
function op2(l: Lowerer, dst: IrLocal, op: "and" | "or" | "xor" | "add" | "sub" | "shl" | "shr_u" | "eq" | "ne" | "lt_u" | "ge_u" | "le_u", a: IrLocal, b: IrLocal): void {
  l.emit({ k: "binop", dst: dst.index, op, wasm: "i32", lhs: a.index, rhs: b.index });
}

/** Emit `dst = a OP const` (i32). */
function opConst(l: Lowerer, dst: IrLocal, op: "and" | "or" | "xor" | "shl" | "shr_u" | "add" | "sub" | "eq" | "lt_u" | "ge_u" | "le_u", a: IrLocal, c: number): void {
  op2(l, dst, op, a, cst(l, c));
}

/** Emit `dst = src` (an i32 move — the canonical form every arm ends with). */
function move(l: Lowerer, dst: IrLocal, src: IrLocal): void {
  l.emit({ k: "loadLocal", dst: dst.index, src: src.index, wasm: "i32" });
}

/** Emit `dst = (src != 0)`, the 0/1 normalization (two eqz through one
 * intermediate — never the same local twice, the plan's fold law). */
function toBool(l: Lowerer, dst: IrLocal, src: IrLocal): void {
  const mid = l.newTemp(I32_TYPE, "hfB");
  l.emit({ k: "unop", dst: mid.index, op: "not", wasm: "i32", src: src.index });
  l.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: mid.index });
}

/**
 * `toF32` over the 16-bit pattern `bits` (f16 or bf16), the answer in `dst`
 * (the f32 BIT PATTERN rides the i32 lane; the caller reinterprets it).
 * bf16 widens by a 16-bit left shift — exact at every pattern but the NaNs,
 * which answer the canonical f32 quiet NaN of the argument's sign. f16
 * normals widen in place (exponent re-bias + mantissa shift), the subnormal
 * band normalizes through the count-leading-zeros intrinsic, the infinities
 * widen exactly, and the NaNs answer the canonical quiet NaN.
 */
export function emitHalfToF32(l: Lowerer, bits: IrLocal, dst: IrLocal, bf16: boolean): void {
  if (bf16) {
    // sign = (bits << 16) & 0x80000000; the NaN gate:
    // (bits & 0x7F80) == 0x7F80 and (bits & 0x7F) != 0.
    const sign = l.newTemp(I32_TYPE, "bfSign");
    const shifted = l.newTemp(I32_TYPE, "bfWide");
    const expField = l.newTemp(I32_TYPE, "bfExp");
    const fracField = l.newTemp(I32_TYPE, "bfFrac");
    opConst(l, shifted, "shl", bits, 16);
    opConst(l, sign, "and", shifted, 0x80000000);
    opConst(l, expField, "and", bits, 0x7F80);
    opConst(l, fracField, "and", bits, 0x7F);
    const eqExp = l.newTemp(I32_TYPE, "bfEqExp");
    opConst(l, eqExp, "eq", expField, 0x7F80);
    const nzFrac = l.newTemp(I32_TYPE, "bfNzFrac");
    toBool(l, nzFrac, fracField);
    const isNan = l.newTemp(I32_TYPE, "bfIsNan");
    op2(l, isNan, "and", eqExp, nzFrac);
    // wide = bits << 16; NaN -> canonical quiet NaN (sign | 0x7FC00000).
    const wide = l.newTemp(I32_TYPE, "bfAnswer");
    const thenL: IrInstr[] = [];
    l.intoList(thenL, () => {
      const nanPat = l.newTemp(I32_TYPE, "bfNan");
      op2(l, nanPat, "or", sign, cst(l, 0x7FC00000));
      move(l, wide, nanPat);
    });
    const elseL: IrInstr[] = [];
    l.intoList(elseL, () => {
      move(l, wide, shifted);
    });
    l.emit({ k: "if", cond: isNan.index, then: thenL, else: elseL });
    move(l, dst, wide);
    return;
  }
  // f16: the four bands. sign32 = (bits & 0x8000) << 16.
  const sign32 = l.newTemp(I32_TYPE, "f16Sign");
  opConst(l, sign32, "and", bits, 0x8000);
  opConst(l, sign32, "shl", sign32, 16);
  const exp = l.newTemp(I32_TYPE, "f16Exp");
  const frac = l.newTemp(I32_TYPE, "f16Frac");
  opConst(l, exp, "shr_u", bits, 10);
  opConst(l, exp, "and", exp, 0x1F);
  opConst(l, frac, "and", bits, 0x3FF);
  const answer = l.newTemp(I32_TYPE, "f16Answer");

  // Band 1: exp == 31 — infinity or NaN.
  const is31 = l.newTemp(I32_TYPE, "f16Is31");
  opConst(l, is31, "eq", exp, 31);
  const b1Then: IrInstr[] = [];
  l.intoList(b1Then, () => {
    const fracNz = l.newTemp(I32_TYPE, "f16FracNz");
    toBool(l, fracNz, frac);
    const infPat = l.newTemp(I32_TYPE, "f16Inf");
    const nanPat = l.newTemp(I32_TYPE, "f16Nan");
    op2(l, infPat, "or", sign32, cst(l, 0x7F800000));
    op2(l, nanPat, "or", sign32, cst(l, 0x7FC00000));
    const t2: IrInstr[] = [];
    l.intoList(t2, () => move(l, answer, nanPat));
    const e2: IrInstr[] = [];
    l.intoList(e2, () => move(l, answer, infPat));
    l.emit({ k: "if", cond: fracNz.index, then: t2, else: e2 });
  });

  // Band 2: exp == 0 — zero or the subnormal normalize. The split reads
  // the mantissa: zero answers the sign alone, a subnormal normalizes.
  const is0 = l.newTemp(I32_TYPE, "f16Is0");
  opConst(l, is0, "eq", exp, 0);
  const b2Then: IrInstr[] = [];
  l.intoList(b2Then, () => {
    const fracNz = l.newTemp(I32_TYPE, "f16SubNz");
    toBool(l, fracNz, frac);
    const zThen: IrInstr[] = [];
    l.intoList(zThen, () => {
      // Subnormal: value = frac * 2^-24. p = 31 - clz(frac) (0..9) is the
      // top bit's position; the f32 exponent field is (p + 103) << 23; the
      // mantissa field is (frac << (23 - p)) & 0x7FFFFF (the implicit bit
      // masks out).
      const clzT = l.newTemp(I32_TYPE, "f16Clz");
      l.emit({ k: "unop", dst: clzT.index, op: "clz", wasm: "i32", src: frac.index });
      const p = l.newTemp(I32_TYPE, "f16P");
      op2(l, p, "sub", cst(l, 31), clzT);
      const negP = l.newTemp(I32_TYPE, "f16NegP");
      op2(l, negP, "sub", cst(l, 23), p);
      const mant = l.newTemp(I32_TYPE, "f16Mant");
      op2(l, mant, "shl", frac, negP);
      opConst(l, mant, "and", mant, 0x7FFFFF);
      const expF = l.newTemp(I32_TYPE, "f16SubExp");
      const p103 = l.newTemp(I32_TYPE, "f16PE");
      opConst(l, p103, "add", p, 103);
      opConst(l, expF, "shl", p103, 23);
      const wide = l.newTemp(I32_TYPE, "f16SubWide");
      op2(l, wide, "or", sign32, expF);
      const out = l.newTemp(I32_TYPE, "f16SubOut");
      op2(l, out, "or", wide, mant);
      move(l, answer, out);
    });
    const zElse: IrInstr[] = [];
    l.intoList(zElse, () => move(l, answer, sign32));
    l.emit({ k: "if", cond: fracNz.index, then: zThen, else: zElse });
  });

  // Band 3: the normals — exp in [1, 30]. The f32 pattern is
  // sign32 | ((exp - 15 + 127) << 23) | (frac << 13).
  const b3Else: IrInstr[] = [];
  l.intoList(b3Else, () => {
    const exp16 = l.newTemp(I32_TYPE, "f16NormExp");
    opConst(l, exp16, "sub", exp, 15);
    opConst(l, exp16, "add", exp16, 127);
    opConst(l, exp16, "shl", exp16, 23);
    const mant = l.newTemp(I32_TYPE, "f16NormMant");
    opConst(l, mant, "shl", frac, 13);
    const wide = l.newTemp(I32_TYPE, "f16NormWide");
    op2(l, wide, "or", sign32, exp16);
    const out = l.newTemp(I32_TYPE, "f16NormOut");
    op2(l, out, "or", wide, mant);
    move(l, answer, out);
  });

  // Band 2 vs band 3.
  const b2Else: IrInstr[] = [];
  l.intoList(b2Else, () => {
    l.emit({ k: "if", cond: is31.index, then: b1Then, else: b3Else });
  });
  l.emit({ k: "if", cond: is0.index, then: b2Then, else: b2Else });
  move(l, dst, answer);
}

/**
 * `fromF32` over the f32 bit pattern `x` (f16 or bf16), RNE, the answer in
 * `dst` (the 16-bit BIT PATTERN rides the i32 lane; the caller reinterprets
 * it). bf16 rounds the whole word's low half through the add-trick (the
 * exponent range matches, so overflow folds into the infinity naturally);
 * f16 runs the five bands: the underflow to zero (exponent below the
 * subnormal band), the specials, the normals (the 13 dropped mantissa bits
 * round through the add-trick, a mantissa carry stepping the exponent into
 * the overflow infinity), the subnormal band (the value's 24-bit significand
 * right-shifts 14..24 places through the same trick), and the overflow
 * infinity (exponent above the normal band).
 */
export function emitHalfFromF32(l: Lowerer, x: IrLocal, dst: IrLocal, bf16: boolean): void {
  if (bf16) {
    // special: (x & 0x7FFFFFFF) >= 0x7F800000 — the infinities and NaNs.
    const abs = l.newTemp(I32_TYPE, "bfAbs");
    opConst(l, abs, "and", x, 0x7FFFFFFF);
    const isInfOrMore = l.newTemp(I32_TYPE, "bfGeInf");
    opConst(l, isInfOrMore, "ge_u", abs, 0x7F800000);
    const answer = l.newTemp(I32_TYPE, "bfAnswer");
    const sThen: IrInstr[] = [];
    l.intoList(sThen, () => {
      // The true infinity passes through the shift whole; EVERY other
      // special is a NaN — including the f32 NaN whose payload sits only in
      // the low half (its bf16 mantissa field reads zero, but the value is
      // still not an infinity) — and answers the canonical quiet NaN of the
      // sign.
      const shifted = l.newTemp(I32_TYPE, "bfShift");
      opConst(l, shifted, "shr_u", x, 16);
      const sign16 = l.newTemp(I32_TYPE, "bfSign16");
      opConst(l, sign16, "and", shifted, 0x8000);
      const nanPat = l.newTemp(I32_TYPE, "bfNanPat");
      op2(l, nanPat, "or", sign16, cst(l, 0x7FC0));
      const isTrueInf = l.newTemp(I32_TYPE, "bfIsInf");
      const tInf = cst(l, 0x7F800000);
      op2(l, isTrueInf, "eq", abs, tInf);
      const lowHalf = l.newTemp(I32_TYPE, "bfLow");
      opConst(l, lowHalf, "and", x, 0x7FFF);
      // Zero the gate the one eqz way: the true infinity's dropped half is
      // all zeros; ANY payload there (or above) makes it a NaN.
      const lowZero = l.newTemp(I32_TYPE, "bfLowZ");
      l.emit({ k: "unop", dst: lowZero.index, op: "not", wasm: "i32", src: lowHalf.index });
      op2(l, isTrueInf, "and", isTrueInf, lowZero);
      const t2: IrInstr[] = [];
      l.intoList(t2, () => move(l, answer, shifted));
      const e2: IrInstr[] = [];
      l.intoList(e2, () => move(l, answer, nanPat));
      l.emit({ k: "if", cond: isTrueInf.index, then: t2, else: e2 });
    });
    const sElse: IrInstr[] = [];
    l.intoList(sElse, () => {
      // The RNE add-trick over the whole word: x + 0x7FFF + lsb(x >> 16),
      // the answer the top 16 bits. Overflow folds into the infinity; the
      // f32 subnormals round into bf16's own subnormal band by the same
      // shift; true underflow answers zero.
      const lsb = l.newTemp(I32_TYPE, "bfLsb");
      const shifted = l.newTemp(I32_TYPE, "bfShift2");
      opConst(l, shifted, "shr_u", x, 16);
      opConst(l, lsb, "and", shifted, 1);
      const add1 = l.newTemp(I32_TYPE, "bfAdd");
      opConst(l, add1, "add", x, 0x7FFF);
      const rounded = l.newTemp(I32_TYPE, "bfRounded");
      op2(l, rounded, "add", add1, lsb);
      const out = l.newTemp(I32_TYPE, "bfOut");
      opConst(l, out, "shr_u", rounded, 16);
      move(l, answer, out);
    });
    l.emit({ k: "if", cond: isInfOrMore.index, then: sThen, else: sElse });
    move(l, dst, answer);
    return;
  }
  // f16: sign16 = (x >> 16) & 0x8000.
  const sign16 = l.newTemp(I32_TYPE, "f16Sign");
  const abs = l.newTemp(I32_TYPE, "f16Abs");
  const exp = l.newTemp(I32_TYPE, "f16Exp");
  const mant = l.newTemp(I32_TYPE, "f16Mant");
  opConst(l, sign16, "shr_u", x, 16);
  opConst(l, sign16, "and", sign16, 0x8000);
  opConst(l, abs, "and", x, 0x7FFFFFFF);
  opConst(l, exp, "shr_u", abs, 23);
  opConst(l, mant, "and", abs, 0x7FFFFF);
  const answer = l.newTemp(I32_TYPE, "f16Answer");

  // Band: exp == 255 — Inf or NaN.
  const is255 = l.newTemp(I32_TYPE, "f16Is255");
  opConst(l, is255, "eq", exp, 255);
  const b1Then: IrInstr[] = [];
  l.intoList(b1Then, () => {
    const mantNz = l.newTemp(I32_TYPE, "f16MNz");
    toBool(l, mantNz, mant);
    const infPat = l.newTemp(I32_TYPE, "f16Inf");
    const nanPat = l.newTemp(I32_TYPE, "f16Nan");
    op2(l, infPat, "or", sign16, cst(l, 0x7C00));
    op2(l, nanPat, "or", sign16, cst(l, 0x7E00));
    const t2: IrInstr[] = [];
    l.intoList(t2, () => move(l, answer, nanPat));
    const e2: IrInstr[] = [];
    l.intoList(e2, () => move(l, answer, infPat));
    l.emit({ k: "if", cond: mantNz.index, then: t2, else: e2 });
  });

  // Band: the normals, exp in [113, 142] (f16 exponent 1..30). exp16 starts
  // as the f16 biased exponent; the RNE add-trick over the 13 dropped
  // mantissa bits, a full mantissa (0x800) carrying into the exponent — the
  // rounding edge at the band's top lands on the infinity, the honest
  // answer.
  const normThen: IrInstr[] = [];
  l.intoList(normThen, () => {
    const exp16 = l.newTemp(I32_TYPE, "f16E16");
    opConst(l, exp16, "sub", exp, 112);
    const m = l.newTemp(I32_TYPE, "f16M");
    op2(l, m, "or", mant, cst(l, 0x800000));
    const sh13 = l.newTemp(I32_TYPE, "f16S13");
    opConst(l, sh13, "shr_u", m, 13);
    const lsb = l.newTemp(I32_TYPE, "f16Lsb");
    opConst(l, lsb, "and", sh13, 1);
    const add1 = l.newTemp(I32_TYPE, "f16A1");
    opConst(l, add1, "add", m, 0x0FFF);
    const m2 = l.newTemp(I32_TYPE, "f16M2");
    op2(l, m2, "add", add1, lsb);
    const mant16 = l.newTemp(I32_TYPE, "f16Mant16");
    opConst(l, mant16, "shr_u", m2, 13);
    // The carry is bit 11 — the ROUNDED 11-bit field's overflow past the
    // implicit bit (0x800); bit 10 itself is the implicit bit every normal
    // carries, not an overflow.
    const carry = l.newTemp(I32_TYPE, "f16Carry");
    opConst(l, carry, "shr_u", mant16, 11);
    op2(l, exp16, "add", exp16, carry);
    opConst(l, mant16, "and", mant16, 0x3FF);
    const wide = l.newTemp(I32_TYPE, "f16Wide");
    opConst(l, wide, "shl", exp16, 10);
    const out = l.newTemp(I32_TYPE, "f16Out");
    op2(l, out, "or", sign16, wide);
    op2(l, out, "or", out, mant16);
    move(l, answer, out);
  });

  // Band: the subnormals, exp in [102, 112] (e in [-25, -15]). The value's
  // 24-bit significand m rounds at the variable cut s = 126 - exp: frac16 =
  // round(m >> s), the RNE trick generalized to the variable shift. A full
  // subnormal (0x400) carries into the smallest normal: the value rounded up
  // to 2^-14 exactly — the pattern 0x0400 (exp 1, mantissa 0), which the
  // plain or produces without a special case.
  const subThen: IrInstr[] = [];
  l.intoList(subThen, () => {
    const m = l.newTemp(I32_TYPE, "f16SubM");
    op2(l, m, "or", mant, cst(l, 0x800000));
    const s = l.newTemp(I32_TYPE, "f16S");
    op2(l, s, "sub", cst(l, 126), exp);
    const s1 = l.newTemp(I32_TYPE, "f16S1");
    opConst(l, s1, "sub", s, 1);
    const halfBit = l.newTemp(I32_TYPE, "f16HB");
    op2(l, halfBit, "shl", cst(l, 1), s1);
    const add1 = l.newTemp(I32_TYPE, "f16SubA");
    opConst(l, add1, "sub", halfBit, 1);
    const shS = l.newTemp(I32_TYPE, "f16ShS");
    op2(l, shS, "shr_u", m, s);
    const lsb = l.newTemp(I32_TYPE, "f16SubL");
    opConst(l, lsb, "and", shS, 1);
    const m2 = l.newTemp(I32_TYPE, "f16SubM2");
    op2(l, m2, "add", m, add1);
    op2(l, m2, "add", m2, lsb);
    const frac16 = l.newTemp(I32_TYPE, "f16Frac16");
    op2(l, frac16, "shr_u", m2, s);
    const wide = l.newTemp(I32_TYPE, "f16SubW");
    op2(l, wide, "or", sign16, frac16);
    move(l, answer, wide);
  });

  // Band: the overflow infinity, exp in [143, 254] — every value from 2^16
  // upward rounds (RNE, unbounded exponent first) past the largest normal.
  const isOvf = l.newTemp(I32_TYPE, "f16IsOvf");
  opConst(l, isOvf, "ge_u", exp, 143);
  const not255 = l.newTemp(I32_TYPE, "f16Not255");
  opConst(l, not255, "le_u", exp, 254);
  op2(l, isOvf, "and", isOvf, not255);
  const ovfThen: IrInstr[] = [];
  l.intoList(ovfThen, () => {
    const infPat = l.newTemp(I32_TYPE, "f16OvfInf");
    op2(l, infPat, "or", sign16, cst(l, 0x7C00));
    move(l, answer, infPat);
  });

  // The band conditions: normals exp in [113, 142], subnormals exp in
  // [102, 112] — unsigned compares over the 0..255 exponent field.
  const isSubCond = l.newTemp(I32_TYPE, "f16IsSub");
  opConst(l, isSubCond, "ge_u", exp, 102);
  const le112 = l.newTemp(I32_TYPE, "f16Le112");
  opConst(l, le112, "le_u", exp, 112);
  op2(l, isSubCond, "and", isSubCond, le112);
  const isNormCond = l.newTemp(I32_TYPE, "f16IsNorm");
  opConst(l, isNormCond, "ge_u", exp, 113);
  const le142 = l.newTemp(I32_TYPE, "f16Le142");
  opConst(l, le142, "le_u", exp, 142);
  op2(l, isNormCond, "and", isNormCond, le142);

  // The underflow to zero: everything below the subnormal band (the sign
  // alone). The chain: normals, subnormals, overflow, the specials, zero.
  const zeroThen: IrInstr[] = [];
  l.intoList(zeroThen, () => move(l, answer, sign16));

  const spElse: IrInstr[] = [];
  l.intoList(spElse, () => {
    l.emit({ k: "if", cond: isOvf.index, then: ovfThen, else: zeroThen });
  });
  const subElse: IrInstr[] = [];
  l.intoList(subElse, () => {
    l.emit({ k: "if", cond: is255.index, then: b1Then, else: spElse });
  });
  const normElse: IrInstr[] = [];
  l.intoList(normElse, () => {
    l.emit({ k: "if", cond: isSubCond.index, then: subThen, else: subElse });
  });
  l.emit({ k: "if", cond: isNormCond.index, then: normThen, else: normElse });
  move(l, dst, answer);
}
