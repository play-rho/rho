// the number-shaped units: fmt, the parse integer and parse float
// oracles held bit-for-bit against parseFloat, math (ulp bounds against
// the host libm), decimal (the money fixed-point against the BigInt
// twin) and checked/simd/bigint. Split out of tools/std.test.mjs
// (todo 54); the shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { gatedDescribe, testsDir, runDriver, driverLines, toNum, toBits, ulpDiff, makeRandom, rhoFloat } from "./std-test-shared.mjs";

// -------------------------------------------------------------- bigint --
//
// std/bigint is the 30-bit-limb engine std/fmt's float rounding runs on.
// The mirror here is JS BigInt over the same decimal values — exact at
// any size — plus a seeded grid of magnitudes past 2^64.

function bigCmpStr(a, b) {
  return a < b ? "-1" : a > b ? "1" : "0";
}

const toBig = (s) => BigInt(s);

gatedDescribe("std/checked", () => {
  it("answers the documented Option at every integer boundary, leak-free", async () => {
    const out = await driverLines("checked_api.rho");
    assert.deepEqual(out.split("\n"), [
      "i32=1111111111,1111 i64=11111111",
      "wrap=-2147483648,2147483647,-2,true,true,true,true",
      "sat=true,true,true,true,true,true,true,true,true",
      "sat-mid=3,-3,-12,3,-3,-12", // in-range saturating answers stay mathematical
      "sat-low=-2147483648,2147483647,9223372036854775807", // the floor/ceiling clamp directions
      "wrap-mid=5,-2147483648,true,true", // in-range identity; MIN*-1 stays MIN; MIN+MIN wraps to 0
      "",
    ]);
  });
});

gatedDescribe("std/simd", () => {
  it("answers every wrapper at its documented boundary, leak-free", async () => {
    const out = await driverLines("simd_api.rho");
    assert.deepEqual(out.split("\n"), [
      "splat=1 f32arith=1 f32minmax=1 f32unary=1",
      "i32arith=1 arrf32=1 arri32=1 bytes=1 lanes=1",
      "",
    ]);
  });
});

gatedDescribe("std/bigint", () => {
  it("covers the pinned decimal, conversion, algebra, division and shift laws", async () => {
    const out = await driverLines("bigint_api.rho");
    const lines = out.split("\n");
    const big = toBig;
    const expected = [];
    // Decimal round-trips (the driver prints toDecimalString directly).
    for (const s of [
      "0",
      "5",
      "18446744073709551615",
      "18446744073709551616",
      "340282366920938463463374607431768211455",
      "1234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789",
      "7", // "007" normalizes
    ]) {
      expected.push(big(s).toString());
    }
    // fromDecimalString rejections.
    for (const s of ["", "12x", "+5", "-5", " 1", "1.5"]) {
      expected.push(/^\d+$/.test(s) && s.length > 0 ? big(s).toString() : "none");
    }
    // fromI64: zero, i64.MAX, negative law (zero magnitude).
    expected.push("0", "9223372036854775807", "0");
    // toI64: the exact boundary.
    expected.push("i64 9223372036854775807", "i64 123456789", "i64 9223372036854775807");
    expected.push("none", "none"); // 2^63, 2^64: out of range
    expected.push("i64 0", "i64 4294967296");
    // compare.
    expected.push(
      "0",
      "-1",
      "1",
      "1", // 2^64 vs 2^64 - 1
      "0",
      "-1",
      "1", // 2^127 vs 2^127 - 1
    );
    // add.
    expected.push(
      (big("18446744073709551615") + 1n).toString(),
      "0",
      (big("99999999999999999999") + 1n).toString(),
      (big("340282366920938463463374607431768211455") * 2n).toString(),
    );
    // sub (a < b clamps to zero, the documented law).
    const subLaw = (a, b) => (a >= b ? a - b : 0n).toString();
    expected.push(
      subLaw(big("18446744073709551616"), 1n),
      "0",
      "0",
      subLaw(big("100000000000000000000000000"), big("99999999999999999999999999")),
    );
    // mul.
    expected.push(
      (2n ** 32n * 2n ** 32n).toString(),
      (2n ** 16n * 2n ** 16n).toString(),
      "0",
      // 5^27: the exact chain fmt's float rounding runs.
      (5n ** 27n).toString(),
      // 5^27 fits i64, so toI64 reads it back.
      `i64 ${5n ** 27n}`,
      // addOne from zero.
      "1",
    );
    // divmodSmall (q:r per case; out of domain is 0:0 — the last three
    // cases are one past the 2^33 divisor bound, then d = 0, d < 0).
    const dm = (a, d) => `${a / d}:${a % d}`;
    expected.push(
      dm(big("18446744073709551621"), 10n),
      dm(big("18446744073709551615"), 1n),
      dm(big("100000000000000000000000000000000000"), 8589934592n),
      "0:0",
      "0:0",
      "0:0",
    );
    // Shifts.
    expected.push(
      (2n ** 63n).toString(),
      (2n ** 100n).toString(),
      (2n ** 30n).toString(),
      (2n ** 67n).toString(),
      `${big("18446744073709551619") >> 32n}:${big("18446744073709551619") & ((1n << 32n) - 1n)}`,
      `1:0`,
      `0:1`,
      `1:7`, // (2^100 + 7) >> 100 = 1, rem 7
      (2n ** 100n + 7n).toString(), // the round-trip back
    );
    assert.equal(lines.length, expected.length + 1, "one line per pinned value plus the trailing artifact");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `bigint line ${i}`);
    }
  });

  it("matches JS BigInt on a seeded grid of magnitudes past 2^64", async () => {
    const rnd = makeRandom(20261223);
    // A random decimal of `digits` digits (no leading zero).
    const dec = (digits) => {
      let s = String(1 + Math.floor(rnd() * 9));
      for (let i = 1; i < digits; i++) s += String(Math.floor(rnd() * 10));
      return s;
    };
    const cases = [];
    for (let i = 0; i < 40; i++) {
      const lenA = 5 + Math.floor(rnd() * 196);
      const lenB = 5 + Math.floor(rnd() * 196);
      cases.push([dec(lenA), dec(lenB), 1n + BigInt(Math.floor(rnd() * 8589934592)), Math.floor(rnd() * 91)]);
    }
    // Boundary magnitudes: 2^64 and 2^64 - 1 exactly, and a 2^128 pair.
    cases.push(["18446744073709551616", "18446744073709551615", 65536n, 30]);
    cases.push(["340282366920938463463374607431768211455", "123456789", 8589934592n, 64]);
    const big = toBig;
    let src = 'import "../bigint";\n\nfn bigOf(s: string) -> Array[i64] {\n  match bigint.fromDecimalString(s) {\n    Some(a) => a,\n    None => bigint.fromI64(0),\n  }\n}\n\nfn showDM(dm: (Array[i64], i64)) -> string {\n  "${bigint.toDecimalString(dm.0)}:${dm.1}"\n}\n\nfn showSR(sr: (Array[i64], Array[i64])) -> string {\n  "${bigint.toDecimalString(sr.0)}:${bigint.toDecimalString(sr.1)}"\n}\n\nfn main() -> i32 {\n';
    const expected = [];
    let n = 0;
    for (const [sa, sb, d, k] of cases) {
      const a = big(sa);
      const b = big(sb);
      src += `  let a${n} = bigOf("${sa}");\n  let b${n} = bigOf("${sb}");\n`;
      src += `  println(bigint.toDecimalString(bigint.add(a${n}, b${n})));\n`;
      expected.push((a + b).toString());
      src += `  println(bigint.toDecimalString(bigint.sub(a${n}, b${n})));\n`;
      expected.push(a >= b ? (a - b).toString() : "0");
      src += `  println(bigint.toDecimalString(bigint.sub(b${n}, a${n})));\n`;
      expected.push(b >= a ? (b - a).toString() : "0");
      src += `  println(bigint.toDecimalString(bigint.mul(a${n}, b${n})));\n`;
      expected.push((a * b).toString());
      src += `  println(bigint.compare(a${n}, b${n}));\n`;
      expected.push(bigCmpStr(a, b));
      src += `  println(showDM(bigint.divmodSmall(a${n}, ${d})));\n`;
      expected.push(`${a / d}:${a % d}`);
      src += `  println(showSR(bigint.shrRem(b${n}, ${k})));\n`;
      expected.push(`${b >> BigInt(k)}:${b & ((1n << BigInt(k)) - 1n)}`);
      src += `  println(bigint.toDecimalString(bigint.shl(b${n}, ${k})));\n`;
      expected.push((b << BigInt(k)).toString());
      n++;
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "bigint_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "nine lines per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 5) console.log(`  bigint grid: line ${i} (case ${Math.floor(i / 9)} op ${i % 9}) rho=${lines[i].slice(0, 50)} js=${expected[i].slice(0, 50)}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${expected.length} grid lines disagree with JS BigInt`);
  });
});

// ------------------------------------------------------------- decimal --
//
// std/decimal is the money fixed-point: an unscaled i128 magnitude (five
// 30-bit limbs, the 2^127 - 1 bound) at a scale of 0..=18. The mirror is
// JS BigInt over the same unscaled/scale pairs — the overflow law's
// truncation, fraction-digit spending and saturation included, both
// rounding modes, and the seeded grid the driver prints, recomputed line
// by line.

const DEC_MAX = (1n << 127n) - 1n;

function decPow10(n) {
  let p = 1n;
  for (let i = 0; i < n; i++) p *= 10n;
  return p;
}

// The strict-grammar parse (the twin only feeds legal spellings).
function decParse(s) {
  const m = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(s);
  if (m === null) throw new Error(`twin fed an illegal spelling: ${s}`);
  const frac = m[3] ?? "";
  return { u: BigInt(m[2] + frac), scale: frac.length, neg: m[1] === "-" };
}

// The overflow law's tail (fitDec): cap the scale at 18, spend fraction
// digits toward zero while the magnitude is past the bound (the value
// keeps its leading digits), saturate at the sign's edge when even scale
// 0 cannot hold it, answer unsigned zero.
function decFit(u, neg, scale) {
  if (scale > 18) {
    u /= decPow10(scale - 18);
    scale = 18;
  }
  while (scale > 0 && u > DEC_MAX) {
    u /= 10n;
    scale -= 1;
  }
  if (u > DEC_MAX) {
    u = DEC_MAX;
    scale = 0;
  }
  if (u === 0n) neg = false;
  return { u, scale, neg };
}

// The plain spelling: sign, integer digits, point, exactly `scale`
// fraction digits, no exponent.
function decShow(d) {
  let digits = d.u.toString();
  let text = d.neg && d.u !== 0n ? "-" : "";
  if (d.scale === 0) {
    text += digits;
  } else {
    while (digits.length < d.scale + 1) digits = "0" + digits;
    text += digits.slice(0, digits.length - d.scale) + "." + digits.slice(digits.length - d.scale);
  }
  return text;
}

function decFromI64(v) {
  return decFit(v < 0n ? -v : v, v < 0n, 0);
}

function decFromI64Scaled(v, scale) {
  const s = Math.min(Math.max(scale, 0), 18);
  return decFit(v < 0n ? -v : v, v < 0n, s);
}

function decAddSub(x, y, flip) {
  const smax = Math.max(x.scale, y.scale);
  const pa = x.u * decPow10(smax - x.scale);
  const pb = y.u * decPow10(smax - y.scale);
  const negA = x.neg && x.u !== 0n;
  let negB = y.neg && y.u !== 0n;
  if (flip) negB = !negB;
  if (negA === negB) return decFit(pa + pb, negA, smax);
  if (pa === pb) return decFit(0n, false, smax);
  if (pa > pb) return decFit(pa - pb, negA, smax);
  return decFit(pb - pa, negB, smax);
}

function decMul(x, y) {
  const neg = (x.neg && x.u !== 0n) !== (y.neg && y.u !== 0n);
  return decFit(x.u * y.u, neg, x.scale + y.scale);
}

function decDiv(x, y, k, banker) {
  if (y.u === 0n) {
    if (x.u === 0n) return decShow(decFit(0n, false, Math.min(Math.max(k, 0), 18)));
    return decShow(decFit(DEC_MAX, x.neg, 0));
  }
  const kk = Math.min(Math.max(k, 0), 18);
  const sh = kk - x.scale + y.scale;
  const N = x.u * (sh >= 0 ? decPow10(sh) : 1n);
  const D = y.u * (sh < 0 ? decPow10(-sh) : 1n);
  let q = N / D;
  const r = N % D;
  let bump;
  if (!banker) bump = r * 2n >= D;
  else if (r * 2n > D) bump = true;
  else if (r * 2n < D) bump = false;
  else bump = q % 2n === 1n;
  if (bump) q += 1n;
  return decShow(decFit(q, (x.neg && x.u !== 0n) !== (y.neg && y.u !== 0n), kk));
}

function decQuantize(x, k, banker) {
  const kk = Math.min(Math.max(k, 0), 18);
  if (kk >= x.scale) {
    return decShow(decFit(x.u * decPow10(kk - x.scale), x.neg && x.u !== 0n, kk));
  }
  const cut = x.scale - kk;
  const p = decPow10(cut);
  const kept = x.u / p;
  const rem = x.u % p;
  const half = decPow10(cut - 1) * 5n;
  let bump;
  if (!banker) bump = rem >= half;
  else if (rem > half) bump = true;
  else if (rem < half) bump = false;
  else bump = kept % 2n === 1n;
  return decShow(decFit(kept + (bump ? 1n : 0n), x.neg && x.u !== 0n, kk));
}

function decTrunc(x) {
  if (x.scale === 0) return decShow(decFit(x.u, x.neg && x.u !== 0n, 0));
  return decShow(decFit(x.u / decPow10(x.scale), x.neg && x.u !== 0n, 0));
}

function decCompare(x, y) {
  const zeroA = x.u === 0n;
  const zeroB = y.u === 0n;
  if (zeroA && zeroB) return 0;
  const negA = x.neg && !zeroA;
  const negB = y.neg && !zeroB;
  if (negA !== negB) return negA ? -1 : 1;
  const smax = Math.max(x.scale, y.scale);
  const pa = x.u * decPow10(smax - x.scale);
  const pb = y.u * decPow10(smax - y.scale);
  const c = pa < pb ? -1 : pa > pb ? 1 : 0;
  return negA ? -c : c;
}

gatedDescribe("std/decimal", () => {
  it("pins the money laws, the constructors and the mixed-scale ops", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    const P = (s) => decParse(s);
    const expected = [];
    // The money laws: 0.1 + 0.2 IS 0.3, and the round trip is a fixed point.
    const tenth = P("0.1");
    const two = P("0.2");
    const three = P("0.3");
    expected.push(`law01=${decShow(decAddSub(tenth, two, false))}`);
    expected.push(`law02=${decCompare(decAddSub(tenth, two, false), three) === 0}`);
    const spellings = [
      "0.10", "-0.010", "12.5", "7", "0.000000000000000001",
      "-17014118346046923173168730371588410.5727", "0.00", "12345678901234567890.123456789",
    ];
    let rtAll = true;
    for (const s of spellings) {
      const d = P(s);
      const back = P(decShow(d));
      if (decCompare(back, d) !== 0 || decShow(back) !== s) rtAll = false;
    }
    expected.push(`law03=${rtAll}`);
    expected.push(`law04=${decShow(P("0.10"))}`);
    // The constructors at i64's corners.
    expected.push("ctor01=0");
    expected.push(`ctor02=${decShow(decFromI64(-9223372036854775808n))}`);
    expected.push(`ctor03=${decShow(decFromI64(9223372036854775807n))}`);
    expected.push(`ctor04=${decShow(decFromI64Scaled(12345n, 2))}`);
    expected.push(`ctor05=${decShow(decFromI64Scaled(-1n, 18))}`);
    expected.push(`ctor06=${decShow(decFromI64Scaled(5n, 25))}`); // the scale clamps to 18
    expected.push(`ctor07=${decShow(decFromI64Scaled(9223372036854775807n, 18))}`);
    // Mixed-scale arithmetic.
    expected.push(`op01=${decShow(decAddSub(P("1.10"), P("0.3"), false))}`);
    expected.push(`op02=${decShow(decAddSub(P("1.10"), P("0.3"), true))}`);
    expected.push(`op03=${decShow(decAddSub(P("0.3"), P("1.10"), true))}`);
    expected.push(`op04=${decShow(decAddSub(P("1.5"), P("-1.5"), false))}`);
    expected.push(`op05=${decShow(decMul(P("19.99"), P("1.0825")))}`);
    expected.push(`op06=${decShow(decMul(P("-2.50"), P("4")))}`);
    expected.push(`op07=${decShow(decMul(P("-2.50"), P("-4")))}`);
    expected.push(`op08=${decShow(decMul(decFromI64Scaled(105n, 2), decFromI64(3n)))}`);
    expected.push(`op09=${decShow(decAddSub(P("0.000000000000000001"), P("99999999999999999999999999999999999999"), false))}`);
    expected.push(`op10=${decShow(decAddSub(P("170141183460469231731687303715884105727"), P("0.5"), true))}`);
    assert.deepEqual(lines.slice(0, expected.length), expected, "the fixed law/ctor/op lines");
  });

  it("pins both rounding modes at the exact ties, quantize, trunc and round", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    const P = (s) => decParse(s);
    const expected = [];
    const D = (x, y, k, banker) => decDiv(P(x), P(y), k, banker);
    expected.push(`tie01=${D("10", "4", 0, false)}`);
    expected.push(`tie02=${D("10", "4", 0, true)}`);
    expected.push(`tie03=${D("1", "8", 2, false)}`);
    expected.push(`tie04=${D("1", "8", 2, true)}`);
    expected.push(`tie05=${D("1", "4", 1, false)}`);
    expected.push(`tie06=${D("1", "4", 1, true)}`);
    expected.push(`tie07=${D("-1.5", "1", 0, false)}`);
    expected.push(`tie08=${D("-1.5", "1", 0, true)}`);
    expected.push(`tie09=${D("1.005", "1000", 6, false)}`);
    expected.push(`tie10=${decQuantize(P("2.5"), 0, true)}`);
    expected.push(`tie11=${decQuantize(P("3.5"), 0, true)}`);
    expected.push(`tie12=${decQuantize(P("-2.5"), 0, true)}`);
    expected.push(`tie13=${decQuantize(P("0.0005"), 3, true)}`);
    expected.push(`tie14=${decQuantize(P("0.0015"), 3, true)}`);
    expected.push(`qt01=${decQuantize(decFromI64(3n), 2, false)}`);
    expected.push(`qt02=${decQuantize(P("1.23456"), 2, false)}`);
    expected.push(`qt03=${decQuantize(P("1.235"), 2, true)}`);
    expected.push(`qt04=${decQuantize(P("-1.23456"), 2, false)}`);
    expected.push(`qt05=${decQuantize(P("12.345678901234567890"), 18, false)}`);
    expected.push(`tr01=${decTrunc(P("-1.9"))}`);
    expected.push(`tr02=${decTrunc(P("1.9"))}`);
    expected.push(`tr03=${decTrunc(P("0.99"))}`);
    expected.push(`tr04=${decTrunc(P("-0.99"))}`);
    expected.push(`tr05=${decTrunc(P("12"))}`);
    expected.push(`rd01=${decQuantize(P("0.5"), 0, false)}`);
    expected.push(`rd02=${decQuantize(P("0.5"), 0, true)}`);
    expected.push(`rd03=${decQuantize(P("1.5"), 0, true)}`);
    expected.push(`rd04=${decQuantize(P("-0.5"), 0, false)}`);
    expected.push(`rd05=${decQuantize(P("-0.5"), 0, true)}`);
    // The compare law and the Eq spelling.
    const C = (x, y) => decCompare(P(x), P(y));
    expected.push(`cmp01=${C("0.10", "0.1")}`);
    expected.push(`cmp02=${C("0.1", "0.2")}`);
    expected.push(`cmp03=${C("-0.2", "0.1")}`);
    expected.push(`cmp04=${C("-2", "-1")}`);
    expected.push(`cmp05=${C("1", "0.999999999999999999999999999999999999999")}`);
    expected.push(`cmp06=${C("0", "-0.00")}`);
    expected.push(`cmp07=${C("2", "1.999999999999999999999999999999999999999")}`);
    expected.push(`cmp08=${decCompare(P("1.0"), P("1.00")) === 0}`);
    assert.deepEqual(lines.slice(21, 21 + expected.length), expected, "the tie/quantize/trunc/round/compare lines");
  });

  it("pins fmtParts, toF64's exact conversion and every parse refusal", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    const P = (s) => decParse(s);
    const expected = [];
    // fmtParts: (sign, grouped integer, fraction).
    const parts = (s, group) => {
      const d = P(s);
      let digits = d.u.toString();
      while (digits.length < d.scale + 1) digits = "0" + digits;
      const sign = d.neg && d.u !== 0n ? "-" : "";
      let int = "";
      for (let i = 0; i < digits.length - d.scale; i++) {
        int += digits[i];
        const fromLow = digits.length - d.scale - 1 - i;
        if (group && fromLow % 3 === 0 && fromLow > 0) int += ",";
      }
      const frac = d.scale > 0 ? digits.slice(digits.length - d.scale) : "";
      return `${sign}|${int}|${frac}`;
    };
    expected.push(`fp01=${parts("-1234567.50", true)}`);
    expected.push(`fp02=${parts("42.00", true)}`);
    expected.push(`fp03=${parts("1234567.5", false)}`);
    expected.push(`fp04=${parts("0.00", true)}`);
    expected.push(`fp05=${parts("-5", true)}`);
    // toF64: the correctly rounded conversion (the same nearest Number()
    // answers), spelled in rho's float layout.
    expected.push(`f6401=${rhoFloat(Number("0.1"))}`);
    expected.push(`f6402=${rhoFloat(Number("0.2"))}`);
    expected.push(`f6403=${rhoFloat(Number("-12.75"))}`);
    expected.push(`f6404=${rhoFloat(Number("1000000000000000000000000000000"))}`);
    expected.push(`f6405=${rhoFloat(Number("0.000000000000000001"))}`);
    expected.push(`f6406=${rhoFloat(Number("170141183460469231731687303715884105727"))}`);
    expected.push(`f6407=${Number("1.5") === 1.5}`);
    expected.push(`f6408=${Number("0.3") === Number("0.1") + Number("0.2")}`);
    // The refusals: exact wording, exact byte.
    expected.push("err01=expected a digit@0");
    expected.push("err02=expected a digit@1");
    expected.push("err03=unexpected character@2");
    expected.push("err04=expected a digit after '.'@2");
    expected.push("err05=expected a digit@0");
    expected.push("err06=expected a digit@0");
    expected.push("err07=unexpected character@3");
    expected.push("err08=expected a digit@1");
    expected.push("err09=too many fraction digits@20"); // the 19th digit's byte
    expected.push("err10=value out of range@38"); // the 39th digit's byte
    expected.push("err11=value out of range@38");
    expected.push("err12=too many fraction digits@20");
    // Accepts the strict grammar spelled every legal way.
    expected.push("ok01=7.25");
    expected.push("ok02=7");
    expected.push("ok03=-0.030");
    expected.push("ok04=0.000000000000000000");
    expected.push(`ok05=${decShow(P("100000000000000000000000000000000000009"))}`);
    // The overflow corners: saturation, the zero-divisor law, the strip
    // path, and mul's sub-resolution truncation.
    const mx = P("170141183460469231731687303715884105727");
    const one = decFromI64(1n);
    expected.push(`sat01=${decShow(decAddSub(mx, one, false))}`);
    expected.push(`sat02=${decShow(decAddSub(one, mx, true))}`);
    expected.push(`sat03=${decShow(decAddSub(decAddSub(decFromI64(0n), mx, true), one, false))}`);
    expected.push(`sat04=${decDiv(mx, { u: 0n, scale: 0, neg: false }, 2, false)}`);
    expected.push(`sat05=${decDiv({ u: 0n, scale: 0, neg: false }, { u: 0n, scale: 0, neg: false }, 2, false)}`);
    expected.push(`sat06=${decDiv({ u: mx.u, scale: 0, neg: true }, { u: 0n, scale: 0, neg: false }, 0, false)}`);
    expected.push(`sat07=${decShow(decAddSub(P("860000000000000000000000000000000000.00"), P("860000000000000000000000000000000000.00"), false))}`);
    expected.push(`sat08=${decShow(decMul(P("1.000000000000000001"), P("3.000000000000000002")))}`);
    expected.push(`sat09=${decShow(decMul(P("99999999999999999999.999999999999999999"), P("99999999999999999999.999999999999999999")))}`);
    expected.push(`sat10=${decShow(decMul(P("0.999999999999999999"), P("0.999999999999999999")))}`);
    const start = 58; // law 4 + ctor 7 + op 10 + ties/qt/tr/rd/cmp 37
    assert.deepEqual(lines.slice(start, start + expected.length), expected, "the fmtParts/toF64/refusal/saturation lines");
  });

  it("recomputes the 40-case seeded grid with the BigInt twin", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    // The driver's LCG and pick, mirrored exactly.
    const next = (seed) => (Math.imul(seed, 1103515245) + 12345) | 0;
    const pick = (draw, n) => ((draw >> 16) & 32767) % n;
    const state = { s: 20261220 };
    const randDec = () => {
      let s = state.s;
      const d1 = next(s);
      s = d1;
      const near = pick(d1, 4) === 0;
      let digits;
      let total;
      if (near) {
        digits = "170141183460469231731687303715884105727";
        total = 39;
      } else {
        const d2 = next(s);
        s = d2;
        total = 1 + pick(d2, 38);
        const d3 = next(s);
        s = d3;
        digits = String(1 + pick(d3, 9));
        for (let k = 1; k < total; k++) {
          const d4 = next(s);
          s = d4;
          digits += String(pick(d4, 10));
        }
      }
      const d5 = next(s);
      s = d5;
      const scale = pick(d5, 19);
      let text;
      if (scale === 0) text = digits;
      else if (scale >= digits.length) text = `0.${"0".repeat(scale - digits.length)}${digits}`;
      else text = `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
      state.s = s;
      return decParse(text);
    };
    const expected = [];
    for (let at = 0; at < 40; at++) {
      const av = randDec();
      const bv = randDec();
      expected.push(`g${at}a=${decShow(decAddSub(av, bv, false))}`);
      expected.push(`g${at}s=${decShow(decAddSub(av, bv, true))}`);
      expected.push(`g${at}m=${decShow(decMul(av, bv))}`);
      expected.push(`g${at}c=${decCompare(av, bv)}`);
      const d1 = next(state.s);
      state.s = d1;
      const dk = pick(d1, 7);
      expected.push(`g${at}dh=${decDiv(av, bv, dk, false)}`);
      expected.push(`g${at}db=${decDiv(av, bv, dk, true)}`);
      const d2 = next(state.s);
      state.s = d2;
      const qk = pick(d2, 19);
      expected.push(`g${at}qh=${decQuantize(av, qk, false)}`);
      expected.push(`g${at}qb=${decQuantize(av, qk, true)}`);
      expected.push(`g${at}t=${decTrunc(av)}`);
      const d3 = next(state.s);
      state.s = d3;
      const banker = pick(d3, 2) % 2 === 1;
      expected.push(`g${at}r=${decQuantize(bv, 0, banker)}`);
      const back = decParse(decShow(av));
      expected.push(`g${at}rt=${decCompare(back, av) === 0 && decShow(back) === decShow(av)}`);
    }
    expected.push("done");
    const startG = 98; // the fixed lines: 58 + fmtParts 5 + f64 8 + err 12 + ok 5 + sat 10
    const got = lines.slice(startG, startG + expected.length);
    assert.equal(got.length, expected.length, "the grid's line count");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (got[i] !== expected[i]) {
        if (bad < 5) console.log(`  decimal grid: line ${i} rho=${got[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${expected.length} grid lines disagree with the JS BigInt twin`);
  });
});

// ---------------------------------------------------------- parse: ints --

gatedDescribe("std/parse integers", () => {
  it("covers signs, bounds, overflow, radix, prefixes and error positions", async () => {
    const out = await driverLines("parse_int.rho");
    assert.deepEqual(out.split("\n"), [
      "ok 0",
      "ok -2147483648", // exactly i32.MIN
      "ok 2147483647",
      "err integer out of range@9", // i32.MAX + 1: the last '8' crossed
      "err integer out of range@10", // i32.MIN - 1: the '9' crossed
      "ok 42",
      "ok 7", // leading zeros accepted
      "err invalid digit@0", // leading whitespace rejected
      "err invalid digit@2", // trailing whitespace
      "err empty string@0",
      "err no digits@1", // bare "+"
      "err no digits@1", // bare "-"
      "err invalid digit@2", // junk after digits
      "err invalid digit@1", // '_' is not a digit
      "err invalid digit@2", // '.' is not a digit
      "ok 2147483647", // hex i32.MAX
      "ok -2147483648", // hex i32.MIN via the sign
      "err integer out of range@7", // unsigned wrap must NOT pass: the final 0 crossed
      "ok 16", // 0x prefix
      "ok 255", // 0X prefix, case mixing
      "ok 255",
      "ok 16", // "10" in radix 16
      "err unsupported radix (use 10 or 16)@0", // radix 8 refused
      "err no digits@2", // bare "0x"
      "err invalid digit@2", // 'g' past 'f'
      "ok 9223372036854775807", // i64.MAX
      "ok -9223372036854775808", // exactly i64.MIN
      "err integer out of range@18", // i64.MAX + 1: the 19th digit crossed
      "err integer out of range@19", // i64.MIN - 1: the '9' after the sign crossed
      "ok -9223372036854775807",
      "ok 9223372036854775807", // hex i64.MAX
      "ok -9223372036854775808", // hex i64.MIN
      "ok 0",
      // The position law for range errors: the digit that crossed the
      // limit — the first digit whose consumption left no representable
      // value.
      "err integer out of range@9", // i32 overflow on the last digit
      "err integer out of range@10", // i32 overflow via negative accumulation
      "err integer out of range@8", // hex i32 underflow "-80000001", final digit
      "err integer out of range@18", // i64 overflow on the last digit
      "err integer out of range@19", // i64 overflow via negative accumulation
      "err integer out of range@15", // hex u64 wrap "ffffffffffffffff", 16th f
      // Mid-run overflow: the scan stops at the crossing digit; the digits
      // after it, and any junk following them, are never examined.
      "err integer out of range@18", // 20 nines: the 19th crossed, 20th unexamined
      "err integer out of range@18", // 20 nines + 'x': range error before the junk
      "err integer out of range@9", // "21474836480": the trailing 0 never scanned
      "",
    ]);
  });
});

// -------------------------------------------------------- parse: float --

const PARSE_F64_CASES = [
  "0", "-0", "0.0", "-0.0", "0.1", "1e-3", "0.5", "0.49999999999999994",
  "123.456", "-3.141592653589793", "9007199254740992", "9007199254740993",
  "1e23", "9.999999999999999e22", "1e22", "1e-22", "1e-23", "1e308",
  "1.7976931348623157e308", "1.7976931348623159e308", "1e309", "-1e309",
  "1e999", "1e-308", "2.2250738585072014e-308", "2.2250738585072011e-308",
  "5e-324", "4.9406564584124654e-324", "1e-325", "2.4703282292062327e-324",
  "-5e-324", "1.0000000000000002", "0.30000000000000004", "6.7e-308",
  "6.6e-308", ".25", "5.", "+3.5", "-.5", "e3", "1e", "1e+", "1.2.3",
  " 1", "1 ", "abc", "1x", "", "-", "123456789012345678901234567890.1234567890123456789e-50",
  "3.141592653589793238462643383279502884197169399375105820974944592307816406286",
  "100000e5",
];
// Cases where JS parseFloat would parse a PREFIX but std/parse is strict
// (the whole string must be the literal): the driver must report an error.
const PARSE_F64_STRICT_ERRORS = new Set([
  "1e", "1e+", "1.2.3", " 1", "1 ", "1x",
]);

gatedDescribe("std/parse float", () => {
  it("matches parseFloat bit-for-bit on the hand-picked hard cases", async () => {
    const out = await driverLines("parse_f64.rho");
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, PARSE_F64_CASES.length, "one line per case");
    let checked = 0;
    for (let i = 0; i < PARSE_F64_CASES.length; i++) {
      const c = PARSE_F64_CASES[i];
      if (PARSE_F64_STRICT_ERRORS.has(c)) {
        assert.ok(lines[i].startsWith("err"), `case ${JSON.stringify(c)}: ${lines[i]}`);
        continue;
      }
      const expected = parseFloat(c);
      const got = toNum(lines[i]);
      const ok = Object.is(got, expected);
      assert.ok(ok, `case ${JSON.stringify(c)}: rho=${lines[i]} (${got}), js=${expected}`);
      if (ok) checked += 1;
    }
    assert.equal(checked, PARSE_F64_CASES.length - PARSE_F64_STRICT_ERRORS.size);
  });

  it("matches parseFloat bit-for-bit on a seeded 300-case grid", async () => {
    const rnd = makeRandom(20261212);
    const digitChar = (r) => "0123456789"[Math.floor(r * 10)];
    const cases = [];
    // Fast-path region: 1..17 mantissa digits, exponent -22..22.
    for (let i = 0; i < 80; i++) {
      const len = 1 + Math.floor(rnd() * 17);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 45) - 22;
      cases.push(rnd() < 0.5 ? `${d}.${d}e${e}` : `${d}e${e}`);
    }
    // Wide exponents: the exact bignum path.
    for (let i = 0; i < 80; i++) {
      const len = 1 + Math.floor(rnd() * 17);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 630) - 325;
      cases.push(`${d}.${d}e${e}`);
    }
    // Subnormal cluster.
    for (let i = 0; i < 50; i++) {
      let d = "";
      const len = 1 + Math.floor(rnd() * 8);
      for (let k = 0; k < len; k++) d += digitChar(rnd());
      cases.push(`0.${d}e-${323 + Math.floor(rnd() * 4)}`);
    }
    // Long mantissas with a sticky tail.
    for (let i = 0; i < 30; i++) {
      const len = 60 + Math.floor(rnd() * 20);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 640) - 320;
      cases.push(`${d}e${e}`);
    }
    // Signed spread.
    const signed = [];
    for (const c of cases) if (rnd() < 0.3) signed.push("-" + c);
    cases.push(...signed);
    cases.push("-0", "+0.5", ".25", "5.", "0.0");

    let src =
      'import "../parse";\n\nfn showF(r: Result[f64, parse.ParseErr]) -> string {\n  match r {\n    Result.Ok(v) => {\n      let out = "${v}";\n      out\n    },\n    Result.Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n';
    for (const c of cases) src += `  println(showF(parse.parseF64("${c}")));\n`;
    src += "  0\n}";

    const out = await runDriver(src, join(testsDir, "parse_f64_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, cases.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < cases.length; i++) {
      const expected = parseFloat(cases[i]);
      const got = toNum(lines[i]);
      if (!Object.is(got, expected)) {
        if (bad < 8) {
          console.log(`  parse grid: ${JSON.stringify(cases[i])} rho=${lines[i].slice(0, 40)} js=${expected}`);
        }
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${cases.length} grid cases off from parseFloat`);
  });

  it("float overflow is a value, not an error — ParseErr.pos never fires", async () => {
    const out = await driverLines("parse_f64.rho");
    const lines = out.split("\n").filter((s) => s !== "");
    const at = (c) => lines[PARSE_F64_CASES.indexOf(c)];
    assert.equal(at("1e309"), "inf");
    assert.equal(at("-1e309"), "-inf");
    assert.equal(at("1e999"), "inf");
    assert.equal(at("1e-325"), "0.0");
  });
});

// ----------------------------------------------------------------- math --

const MATH_ULP_BOUNDS = {
  sqrt: 1, exp: 1, ln: 0, log10: 1, log2: 0, asin: 0, acos: 0, atan: 0,
  atan2: 0, sin: 1, cos: 1, tan: 1, pow: 3,
  // The hyperbolic family rides exp; the measured maxima are the Horner
  // rounding of expm1's Taylor sum (sinh/tanh) and one final rounding in
  // cosh's 0.5*t + 0.5/t shape. fmod is exact by construction.
  sinh: 2, cosh: 2, tanh: 2, expm1: 2, fmod: 0,
};

gatedDescribe("std/math", () => {
  it("prints the IEEE specials exactly as the host would spell them", async () => {
    const out = await driverLines("math_edge.rho");
    const expected = [
      "nan", "nan", "nan", "nan", // sqrt/ln/log10/log2 of negatives
      "nan", "nan", "nan", "nan", // asin/acos past 1, atan2 NaN, NaN*s
      "-inf", "-inf", // ln(±0)
      "inf", "0.0", // exp overflow / underflow
      "inf", "-inf", "inf", "0.0", "-0.0", "0.0", // pow signed-zero laws incl. ±0 bases
      // pow(+0, -1) is +inf per IEEE 754 (sign follows the zero base:
      // pow(-0, negative odd) is the -inf). The golden previously pinned
      // -inf there, which was a bug in std/math's pow, fixed 2026-12-13.
      "inf", "-inf", // 2^1024, (-2)^1025
      "-1.546132562196034e48", // pow(-3, 101)
      "1.0", "1.0", "-1.0", // pow(±1, huge) / (-1)^odd
      "nan", "0.0", "0.0", // pow(-2, 0.5), pow(5, -huge), pow(0.5, huge)
      "1.5707963267948966", "-1.5707963267948966", // atan2(±1, ±0)
      "1.5707963267948966", "3.141592653589793", "-3.141592653589793", // atan2(1,-0), atan2(±0,-1)
      "0.0", "-0.0", // atan2(±0, +0)
      "1.5707963267948966", "-1.5707963267948966", // 1e308 vs tiny / -tiny: folded quadrant
      "2.356194490192345", "-0.7853981633974483", // quadrant II and IV
      "-0.0", "-0.0", "-0.0", "-0.0", // signed zeros from sin/tan/atan/asin
      "2.0", "1.0", "1.0", "-7.5", // identity anchors
      "0.0", "0.0", "0.0", "0.0", "1.0", // ln/log10/log2(1), sin(0), cos(0)
      // Hyperbolic specials: signed zeros pass through, tanh saturates to
      // ±1 past 22, sinh overflows to inf at 711, and the half-exponent
      // large path agrees with the host bit for bit at 710 / 709.9.
      "-0.0", "-0.0", "1.0", "0.0", "0.0",
      "-0.7615941559557649", // tanh(-1): host-exact; sinh(-1) rides the ulp grid
      "-1.0", "-1.0", // tanh saturation
      "1.1169973830808557e308",
      "1.0107010280597818e308",
      "inf", "inf", // sinh(711), cosh(711): overflow exactly where the host's does
      "-1.0", // tanh(-1e308)
      // expm1: signed zeros, the -inf cliff at -1, and a value exp(1.0)-1
      // prints differently from the host (0.64872127070012818 vs ...82).
      "-0.0", "0.0", "-1.0", "0.6487212707001282",
      // fmod: the IEEE special table, then exact integer remainders
      // (checked against JS % bit for bit).
      "nan", "nan", "nan", "nan", "nan", // NaN operands, inf x, zero y
      "5.0", "-5.0", "-0.0", // x over ±inf answers x; ±0 answers ±0
      "0.0", "-0.0", "0.0", // equal magnitudes: signed zero of x
      "1.5", "-1.5", "1.0", "2.0", "2.0", "1.0", "7.0",
      // fmod: |x| < |y| passes through signed; the result's sign follows the
      // dividend regardless of the divisor's sign; 1e308 wraps to a small +2.
      "2.0", "-2.0", "0.0", "-0.0", "2.0", "-2.0", "2.0",
      // The scalar-integer family (since 1.3): abs/min/max/clamp over the
      // widths, the f64 clamp's float corners, and the method-sugar seam.
      "7", "7", "0", // abs: magnitude, zero
      "-2147483648", // abs(i32 MIN) wraps to itself — the negative corner
      "-9223372036854775808", "3000000000", // absI64: MIN corner, wide magnitude
      "3", "3", "-4", // min: first-arg wins ties, negatives
      "9", "9", "5", // max: mirrored, tie answers the first argument
      "-3000000000", "5", "7", // minI64/maxI64: the wide twins, wide tie
      "0", "0", "255", "255", "200", // clamp: under, both edges, over, inside
      "2", "5", "-2", // inverted ranges answer by the same two tests in order
      "0", "3000000000", // clampI64: under, wide inside
      "-0.5", "1.0", "-1.0", "nan", "-0.0", "-1.0", "1.0", // clampF64: NaN passes, -0 passes, ±inf clamp
      "12", "-5", "2", "-5", // the sugar seam: x.abs(), x.clamp, i32 max/min
      // round (since 1.3): exact halves AWAY from zero, the sub-half
      // 0.49999999999999994 corner toward zero, the builtin nearest()'s
      // OTHER tie law for contrast (ties-to-even lands 2.5 on 2), the
      // specials passing through, the 2^52 / 1e300 passthroughs, and the
      // zero-sign law (a rounded-to-zero answer is the positive zero).
      "3.0", "-3.0", "1.0", "-1.0", // ±2.5, ±0.5: halves away from zero
      "2.0", "0.0", // 2.4, the 0.49999999999999994 corner
      "2.0", // nearest(2.5): ties-to-even, not round's law
      "nan", "inf", "-inf",
      "true", "true", // 2^52 and 1e300 pass through bit for bit
      "0.0", "0.0", // round(±0.3): the zero sign is not observed
      "",
    ];
    assert.deepEqual(out.split("\n"), expected);
  });

  it("stays within the documented ulp bounds on a seeded grid vs the host libm", async () => {
    const rnd = makeRandom(20261213);
    // A rho float literal: 17 significant digits always round-trips; the
    // "e+" spelling is normalized and a decimal point is always present.
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const grid1 = [];
    for (let i = 0; i < 60; i++) grid1.push(lit(rnd() * 16 - 8));
    const grid2 = [];
    for (let i = 0; i < 60; i++) grid2.push(lit(rnd() * 202 - 101));
    for (const k of [0.5, 1, 1.5, Math.PI, 2 * Math.PI, 4 * Math.PI, 8 * Math.PI, 16 * Math.PI, 32 * Math.PI]) {
      grid2.push(lit(k), lit(-k));
    }
    const grid3 = [];
    for (let i = 0; i < 60; i++) grid3.push(lit(rnd() * 1454 - 745));
    // Anchor points the seeded grid can miss: exp(1.0) measures 0.74 ulp
    // off the correctly-rounded value (2026-12-14 dense probe), so the
    // documented bound is 1, not 0.
    for (const a of [1.0, 2.0, 0.5, 0.25, 3.0, 5.0, 10.0, 20.0, -1.0, -2.0, -0.5]) {
      grid3.push(lit(a));
    }
    const grid4 = [];
    for (let i = 0; i < 60; i++) {
      grid4.push(lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300)));
    }
    const grid5 = [];
    for (let i = 0; i < 60; i++) {
      grid5.push(lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 620) - 320)));
    }
    grid5.push("5.0e-324", "2.2250738585072014e-308", "1.0e308", "1.7976931348623157e308");
    const grid6 = [];
    for (let i = 0; i < 40; i++) {
      const x = rnd() * 10 - 5;
      const y = Math.floor(rnd() * 30) - 15; // integer exponents: exactness law
      grid6.push([lit(x), `${y}.0`]);
    }
    for (let i = 0; i < 40; i++) {
      grid6.push([lit(0.1 + rnd() * 9.9), lit(rnd() * 4 - 2)]);
    }
    const grid7 = [];
    for (let i = 0; i < 40; i++) grid7.push(lit(rnd() * 2 - 1));
    const grid8 = [];
    for (let i = 0; i < 40; i++) grid8.push(lit(rnd() * 20 - 10));
    grid8.push("0.0", "-0.0", "1.0e18", "-1.0e18", "1.0e300");
    const grid9 = [];
    for (let i = 0; i < 30; i++) grid9.push([lit(rnd() * 10 - 5), lit(rnd() * 10 - 5)]);
    grid9.push(
      ["0.0", "0.0"], ["0.0", "-1.0"], ["-1.0", "0.0"], ["1.0", "1.0"],
      ["-1.0", "-1.0"], ["0.0", "1.0"], ["1.0", "0.0"], ["1.0e300", "1.0e300"],
      ["0.5", "0.5"],
    );

    let src = 'import "../math";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const v of grid1) {
      src += `  println(math.sin(${v}));\n  println(math.cos(${v}));\n`;
      expected.push(["sin", +v, Math.sin(+v)], ["cos", +v, Math.cos(+v)]);
    }
    for (const v of grid2) {
      src += `  println(math.sin(${v}));\n  println(math.tan(${v}));\n`;
      expected.push(["sin", +v, Math.sin(+v)], ["tan", +v, Math.tan(+v)]);
    }
    for (const v of grid3) {
      src += `  println(math.exp(${v}));\n`;
      expected.push(["exp", +v, Math.exp(+v)]);
    }
    for (const v of grid4) {
      src += `  println(math.ln(${v}));\n  println(math.log10(${v}));\n  println(math.log2(${v}));\n`;
      expected.push(["ln", +v, Math.log(+v)], ["log10", +v, Math.log10(+v)], ["log2", +v, Math.log2(+v)]);
    }
    for (const v of grid5) {
      src += `  println(math.sqrt(${v}));\n`;
      expected.push(["sqrt", +v, Math.sqrt(+v)]);
    }
    for (const [x, y] of grid6) {
      src += `  println(math.pow(${x}, ${y}));\n`;
      expected.push(["pow", `${x} ${y}`, Math.pow(+x, +y)]);
    }
    for (const v of grid7) {
      src += `  println(math.asin(${v}));\n  println(math.acos(${v}));\n`;
      expected.push(["asin", +v, Math.asin(+v)], ["acos", +v, Math.acos(+v)]);
    }
    for (const v of grid8) {
      src += `  println(math.atan(${v}));\n`;
      expected.push(["atan", +v, Math.atan(+v)]);
    }
    for (const [x, y] of grid9) {
      src += `  println(math.atan2(${x}, ${y}));\n`;
      expected.push(["atan2", `${x} ${y}`, Math.atan2(+x, +y)]);
    }
    // Hyperbolic family on the same [-8, 8) grid, plus expm1's small range
    // where exp(x)-1 would cancel.
    for (const v of grid1) {
      src += `  println(math.sinh(${v}));\n  println(math.cosh(${v}));\n  println(math.tanh(${v}));\n`;
      expected.push(
        ["sinh", +v, Math.sinh(+v)],
        ["cosh", +v, Math.cosh(+v)],
        ["tanh", +v, Math.tanh(+v)],
      );
    }
    const grid10 = [];
    for (let i = 0; i < 50; i++) grid10.push(lit(rnd() * 1.4 - 0.7));
    for (let i = 0; i < 20; i++) grid10.push(lit(rnd() * 40 - 20));
    for (const v of grid10) {
      src += `  println(math.expm1(${v}));\n`;
      expected.push(["expm1", +v, Math.expm1(+v)]);
    }
    // fmod is exact: every grid point must match JS % bit for bit. Pairs
    // span the exponent range, including subnormals, equal magnitudes, and
    // the |x| < |y| shape.
    const gridFM = [];
    for (let i = 0; i < 60; i++) {
      gridFM.push([lit(rnd() * 200 - 100), lit(rnd() * 40 - 20)]);
    }
    for (let i = 0; i < 20; i++) {
      gridFM.push([
        lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300)),
        lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300)),
      ]);
    }
    gridFM.push(
      ["5.0", "5.0"], ["-5.0", "5.0"], ["5.0", "-5.0"], ["10.0", "3.0"],
      ["-10.5", "3.0"], ["1.0", "2.0"], ["7.0", "7.5"], ["1e308", "3.0"],
      ["1e308", "1e308"], ["2.2250738585072014e-308", "3.0"],
      ["5.0e-324", "5.0e-324"], ["1.0", "5.0e-324"], ["3.0", "1.7976931348623157e308"],
      ["1.7976931348623157e308", "9.999999999999999e307"],
      ["-0.0", "3.0"], ["3.0", "-0.0"],
    );
    for (const [x, y] of gridFM) {
      src += `  println(math.fmod(${x}, ${y}));\n`;
      expected.push(["fmod", `${x} ${y}`, +x % +y]);
    }
    src += "  0\n}";

    const out = await runDriver(src, join(testsDir, "math_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per grid point");
    const stats = {};
    let oi = 0;
    for (const [fn, input, exp] of expected) {
      const got = toNum(lines[oi]);
      oi++;
      const ulp = ulpDiff(got, exp);
      if (!stats[fn]) stats[fn] = { n: 0, exact: 0, max: 0, worst: "" };
      stats[fn].n += 1;
      if (ulp === 0) stats[fn].exact += 1;
      if (ulp > stats[fn].max) {
        stats[fn].max = ulp;
        stats[fn].worst = `${input}: rho=${got}, js=${exp}`;
      }
    }
    let report = "";
    for (const [fn, s] of Object.entries(stats)) {
      const bound = MATH_ULP_BOUNDS[fn];
      report += `  ${fn}: n=${s.n} bit-exact=${s.exact} maxUlp=${s.max} (bound ${bound})\n`;
      assert.ok(
        s.max <= bound,
        `${fn} exceeded its documented ulp bound (${s.max} > ${bound}) at ${s.worst}`,
      );
    }
    console.log("---- std/math grid vs host libm ----\n" + report);
  });

  it("pins the named constants bit-for-bit, with the header's identity laws", async () => {
    // std/math's header states the laws: pi is the correctly rounded double
    // (bit-equal to acos(-1.0), which the module computes itself) and e is
    // its own exact decimal literal. Until now the only pins lived in
    // tools/claimcheck.mjs — a drifted literal would pass every suite.
    // The f32 narrowing of the pi double is the nearest f32 (0x40490FDB).
    const src = `import "../math";

fn main() -> i32 {
  println(math.pi().toBits());
  println(math.acos(-1.0).toBits());
  println(math.e().toBits());
  println((math.pi() as f32).toBits());
  0
}
`;
    const out = await runDriver(src, join(testsDir, "math_constants.rho"));
    assert.deepEqual(out.split("\n").filter((l) => l !== ""), [
      "4614256656552045848", // pi: 0x400921FB54442D18
      "4614256656552045848", // acos(-1.0): bit-identical, the header's identity
      "4613303445314885481", // e: 0x4005BF0A8B145769
      "1078530011", // pi narrowed to f32: 0x40490FDB
    ]);
  });
});

// ------------------------------------------------------------------ fmt --

// The integer mirror of fmt's documented law: signed digits in the radix
// (BigInt exact), sign by negativity or plus, zero padding after the
// sign, width padding on the chosen side.
function jsFmtInt(v, radix, width, zero, plus, upper, left) {
  const neg = v < 0n;
  const mag = neg ? -v : v;
  let digits = mag.toString(radix);
  if (upper) digits = digits.toUpperCase();
  let body = (neg ? "-" : plus ? "+" : "") + digits;
  const need = width - body.length;
  if (need <= 0) return body;
  if (left) return body + " ".repeat(need);
  if (zero) return body.slice(0, neg || plus ? 1 : 0) + "0".repeat(need) + body.slice(neg || plus ? 1 : 0);
  return " ".repeat(need) + body;
}

/**
 * The shared toFixed grid: the decades spread, the small-magnitude
 * cluster, the exact dyadic ties, the known hard boundaries — filtered
 * below 1e21 where toFixed's exponential spelling starts. The f64 fixed
 * test and the `fixed` snap test both drive it (fixed is the SAME digits
 * with the -0 snap, so one grid backs both laws).
 */
function buildToFixedGrid(rnd) {
  const cases = [];
  // Spread over decades below 1e21 (toFixed's exponential cutoff).
  for (let i = 0; i < 110; i++) {
    const mag = 10 ** (Math.floor(rnd() * 42) - 20); // 1e-20 .. 1e21
    const x = (0.1 + rnd() * 0.9) * mag * (rnd() < 0.5 ? -1 : 1);
    cases.push([x, Math.floor(rnd() * 28)]);
  }
  // Small-magnitude cluster (the interesting rounding lives here).
  for (let i = 0; i < 60; i++) {
    const x = (rnd() * 2 - 1) / (1 + Math.floor(rnd() * 1000));
    cases.push([x, Math.floor(rnd() * 10)]);
  }
  // Exact dyadic ties: x = j / 2^K with x * 10^p landing exactly on a
  // half — the case where the away-from-zero law is visible at all.
  let ties = 0;
  for (let attempt = 0; attempt < 4000 && ties < 40; attempt++) {
    const K = 1 + Math.floor(rnd() * 30);
    const j = 1 + Math.floor(rnd() * 4096);
    const p = Math.floor(rnd() * 8);
    const num = BigInt(j) * 10n ** BigInt(p) * 2n;
    const den = 1n << BigInt(K);
    if (num % den === 0n && ((num / den) & 1n) === 1n) {
      const x = j / 2 ** K;
      if (Math.abs(x * 10 ** p) < 1e21 && Number.isFinite(x)) {
        cases.push([x, p]);
        if (rnd() < 0.5) cases.push([-x, p]);
        ties++;
      }
    }
  }
  assert.ok(ties >= 25, `expected plenty of exact ties, got ${ties}`);
  // Known hard boundaries.
  for (const [x, p] of [[2.675, 2], [1.005, 2], [0.5, 0], [2.5, 0], [-2.5, 0], [8.5, 0], [-8.5, 0], [0.3, 2], [1e20, 2], [999999999999999999999, 1]]) {
    cases.push([x, p]);
  }
  // toFixed switches to exponential spelling at |x| >= 1e21 (the one
  // documented divergence); keep them out of the grid.
  const grid = cases.filter(([x]) => Math.abs(x) < 1e21);
  assert.ok(grid.length >= 180, `grid too small: ${grid.length}`);
  return grid;
}

/** fixed's host twin: toFixed's spelling with the -0 snap applied. */
function snapToFixed(x, p) {
  const t = x.toFixed(p);
  return t[0] === "-" && !/[1-9]/.test(t.slice(1)) ? t.slice(1) : t;
}

gatedDescribe("std/fmt", () => {
  it("pins the integer laws, the toFixed tie/sign laws, and the specials", async () => {
    const out = await driverLines("fmt_api.rho");
    assert.deepEqual(out.split("\n"), [
      "42",
      "0",
      "-42",
      "9223372036854775807",
      "-9223372036854775808",
      "-ff",
      "-21524111",
      "BEEF",
      "101",
      "-101",
      "10",
      "8",
      "+7",
      "-7",
      "[    42]",
      "[   -42]",
      "[1234567]",
      "[000042]",
      "[-00042]",
      "[42    ]",
      "[-42   ]",
      "3.141593",
      "3.14",
      "2.50",
      "-2.50",
      "0.50",
      "0.13",
      "-0.13",
      "0.19",
      "-0.19",
      "2.67",
      "1.00",
      "-1.00",
      "1000000000000000000000.00",
      "1000000000000000000000.000000",
      "0.00",
      "-0.00",
      "0.00",
      "9",
      "-9",
      "123456789",
      "123456789.122999995946884155273437500",
      "0.100000000000000005551115123",
      "0.500000000000000000000000000",
      "3",
      "[        3.50]",
      "[000000003.50]",
      "[-00000003.50]",
      "[+00000003.50]",
      "[+3.50       ]",
      "         nan",
      "         inf",
      "        -inf",
      "[     inf]",
      "[     inf]",
      "inf",
      "[abc]",
      "[   abc]",
      "[abc   ]",
      "[    ab]",
      "[    hé]",
      "[    hé]",
      "[    hi]",
      "[    ab]",
      // f64Exp: Node toExponential spellings (ties away from zero, the
      // carry, the subnormal, unsigned zeros, always-signed exponents).
      "1.062500e+0",
      "1.063e+0",
      "-1.063e+0",
      "9.990e+0",
      "1.25e-1",
      "1.50e-320",
      "3.00e-1",
      "1.0e+1",
      "9.0e-3",
      "1e+1",
      "3e+0",
      "-3e+0",
      "5e-324",
      "1e+100",
      "1e+21",
      "0e+0",
      "0e+0",
      "0.00e+0",
      "-1.00e-7",
      "nan",
      "inf",
      "-inf",
      "5.000000000000000000000000000e-1",
      "3.141592653589793115997963469e+0",
      "[     1.50e+0]",
      "[000001.50e+0]",
      "[-00001.50e+0]",
      "[+00001.50e+0]",
      "[+1.50e+0    ]",
      "     1.50E+0",
      "    1.00E+21",
      "[     inf]",
      "[     nan]",
      "6.020000e+23",
      // fixed: the emitter's fixed-decimal form — toFixed's exact digits
      // with the -0 snap (a rounded-zero magnitude loses its minus; the
      // tie at the cut rounds away first, so -0.5 at 0 decimals is "-1"),
      // -0.0 unsigned, nan/inf bare, and no exponential cutoff at 1e21.
      "0.00",
      "-1.50",
      "2.67",
      "0.13",
      "-0.13",
      "-1",
      "0",
      "0.00",
      "0.00",
      "1234.57",
      "1000000000000000000000.00",
      "3",
      "0.500000000000000000000000000",
      "nan",
      "inf",
      "-inf",
      // roundHalfAway: the decimal reading — the shortest round-trip
      // decimal rounds at the digit, half away from zero, and the answer
      // is the f64 nearest to it (2.68 where the template shows 2.67).
      "2.68",
      "-2.68",
      "0.13",
      "101.0",
      "123456789.9877",
      "0.000123457",
      "1e21",
      "-1.0",
      "-0.0",
      "-0.0",
      "3.0",
      "nan",
      "inf",
      "-inf",
      "3.14159",
      "",
    ]);
  });

  it("matches BigInt.toString(radix) plus the padding law on a seeded integer grid", async () => {
    const rnd = makeRandom(20261217);
    const cases = [];
    for (let i = 0; i < 150; i++) {
      const which = Math.floor(rnd() * 4);
      let v;
      if (which === 0) v = BigInt(Math.floor(rnd() * 4294967296) - 2147483648) | 0n;
      else if (which === 1) v = BigInt(Math.floor(rnd() * 10 ** 18) - 10 ** 17);
      else if (which === 2) v = BigInt(Math.floor(rnd() * 2 ** 31) - 2 ** 30);
      else v = [0n, 1n, -1n, 9223372036854775807n, -9223372036854775807n, 255n, -255n][Math.floor(rnd() * 7)];
      const radix = [2, 8, 10, 16, 16, 10, 10][Math.floor(rnd() * 7)];
      const width = [0, 0, 1, 5, 8, 12][Math.floor(rnd() * 6)];
      const spec = {
        radix,
        width,
        zero: rnd() < 0.4 && width > 0,
        plus: rnd() < 0.3,
        upper: rnd() < 0.4,
        left: rnd() < 0.3,
      };
      cases.push([v, spec]);
    }
    let src = 'import "../fmt";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [v, s] of cases) {
      const lines = [
        `  let mut s = fmt.spec();`,
        `  s.radix = ${s.radix};`,
        `  s.width = ${s.width};`,
        `  s.zero = ${s.zero};`,
        `  s.plus = ${s.plus};`,
        `  s.upper = ${s.upper};`,
        `  s.left = ${s.left};`,
      ];
      const isI64 = v > 2147483647n || v < -2147483648n;
      if (isI64) lines.push(`  println(fmt.i64(${v}, s));`);
      else lines.push(`  println(fmt.i32(${v}, s));`);
      src += lines.join("\n") + "\n";
      expected.push(jsFmtInt(v, s.radix, s.width, s.zero, s.plus, s.upper, s.left));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_int_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `int case ${i} (${cases[i][0]} radix ${cases[i][1].radix})`);
    }
  });

  it("matches Node toFixed bit-for-bit on a seeded grid including exact dyadic ties", async () => {
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const grid = buildToFixedGrid(makeRandom(20261218));
    let src = 'import "../fmt";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of grid) {
      src += `  let mut s = fmt.spec();\n  s.prec = ${p};\n  println(fmt.f64(${lit(x)}, s));\n`;
      expected.push(x.toFixed(p));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_f64_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 8) console.log(`  fmt grid: case ${i} (${grid[i][0]}, prec ${grid[i][1]}) rho=${lines[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${grid.length} fixed-format cases disagree with toFixed`);
  });

  it("fixed matches snapped toFixed on the same seeded grid (the -0 snap law)", async () => {
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const grid = buildToFixedGrid(makeRandom(20261218));
    let src = 'import "../fmt";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of grid) {
      src += `  println(fmt.fixed(${lit(x)}, ${p}));\n`;
      expected.push(snapToFixed(x, p));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_fixed_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let snapped = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        console.log(`  fixed grid: case ${i} (${grid[i][0]}, prec ${grid[i][1]}) rho=${lines[i]} js=${expected[i]}`);
      }
      // The grid must actually exercise the snap: count the cases whose
      // toFixed spelling carried a minus over a rounded zero.
      const raw = grid[i][0].toFixed(grid[i][1]);
      if (raw[0] === "-" && !/[1-9]/.test(raw.slice(1))) snapped++;
    }
    assert.ok(snapped >= 5, `expected the grid to exercise the snap, got ${snapped} snapped cases`);
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) bad++;
    }
    assert.equal(bad, 0, `${bad} of ${grid.length} fixed cases disagree with snapped toFixed`);
  });

  it("matches Node toExponential bit-for-bit on a seeded grid across the whole double range", async () => {
    const rnd = makeRandom(20261219);
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const cases = [];
    // Magnitude classes mirror the exponent form's interesting scale: the
    // deep-subnormal end, the small decades, around 1, the large decades,
    // subnormal integers, exact integers (ties at prec <= 15), the huge end.
    const mag = () => {
      const c = rnd();
      if (c < 0.1) return 10 ** (-324 + rnd() * 40);
      if (c < 0.3) return 10 ** (-300 + rnd() * 250);
      if (c < 0.55) return 10 ** (-2 + rnd() * 5);
      if (c < 0.75) return 10 ** (3 + rnd() * 250);
      if (c < 0.85) return 5e-324 * (1 + Math.floor(rnd() * 1e6));
      if (c < 0.95) return Math.floor(rnd() * 1e15);
      return 10 ** (20 + rnd() * 288);
    };
    for (let i = 0; i < 300; i++) {
      const x = (rnd() < 0.3 ? -1 : 1) * mag();
      if (!Number.isFinite(x) || x === 0) continue;
      cases.push([x, Math.floor(rnd() * 28)]);
    }
    // Exact dyadic ties at the cut digit, both signs: x * 10^P landing on
    // an exact half is where the away-from-zero law of the exponent form
    // is visible at all (1.0625 -> 1.063e+0, -1.0625 -> -1.063e+0).
    let ties = 0;
    for (let attempt = 0; attempt < 4000 && ties < 40; attempt++) {
      const K = 1 + Math.floor(rnd() * 30);
      const j = 1 + Math.floor(rnd() * 4096);
      const P = Math.floor(rnd() * 8);
      const num = BigInt(j) * 10n ** BigInt(P) * 2n;
      const den = 1n << BigInt(K);
      if (num % den === 0n && ((num / den) & 1n) === 1n) {
        const x = j / 2 ** K;
        if (Number.isFinite(x) && x !== 0) {
          cases.push([x, P]);
          if (rnd() < 0.5) cases.push([-x, P]);
          ties++;
        }
      }
    }
    // The hand-picked hard laws: ties, the carry at the top, the carry at
    // prec 0, the smallest subnormal, the unsigned zero, pi at prec 27.
    for (const [x, p] of [
      [1.0625, 3], [-1.0625, 3], [9.99, 1], [9.95, 0], [0.009, 1],
      [5e-324, 0], [5e-324, 3], [0.0, 2], [0.3, 20], [1.1, 17],
      [Math.PI, 27], [1.7976931348623157e308, 17], [2.2250738585072014e-308, 17],
      [9.999999999999999e22, 1], [1e23, 0],
    ]) {
      cases.push([x, p]);
    }
    assert.ok(ties >= 25, `expected plenty of exponent-form ties, got ${ties}`);

    let src = 'import "../fmt";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of cases) {
      src += `  let mut s = fmt.spec();\n  s.prec = ${p};\n  println(fmt.f64Exp(${lit(x)}, s));\n`;
      expected.push(x.toExponential(p));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_f64exp_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 8) console.log(`  fmt exp grid: case ${i} (${cases[i][0]}, prec ${cases[i][1]}) rho=${lines[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${cases.length} exponent-format cases disagree with toExponential`);
  });
});


