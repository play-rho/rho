// the number-shaped units: fmt, the parse integer and parse float
// oracles held bit-for-bit against parseFloat, math (ulp bounds against
// the host libm), decimal (the money fixed-point against the BigInt
// twin) and checked/simd/bigint. The shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { gatedDescribe, testsDir, runDriver, driverLines, suiteDriver, toNum, toBits, ulpDiff, makeRandom, rhoFloat } from "./std-test-shared.mjs";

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

gatedDescribe("std/simd/raw", () => {
  it("answers every raw wrapper at its documented boundary, leak-free", async () => {
    const out = await driverLines("simd_raw_api.rho");
    assert.deepEqual(out.split("\n"), [
      "splat=1 f32arith=1 f32minmax=1 f32unary=1",
      "i32arith=1 arrf32=1 arri32=1 bytes=1 lanes=1",
      "",
    ]);
  });
});

gatedDescribe("std/simd/typed", () => {
  it("answers the typed mirror's wrappers at the same boundaries, leak-free", async () => {
    const out = await driverLines("simd_typed_api.rho");
    assert.deepEqual(out.split("\n"), [
      "splat=1 f32arith=1 f32minmax=1 f32unary=1",
      "i32arith=1 mask=1 lanes=1 conv=1 win=1",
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
    // fromDigits / toDigits: chunk padding (10^36 + 1), a full 39-digit
    // magnitude, zero, leading zeros, and the rejection law.
    expected.push(
      `digits=${(10n ** 36n + 1n).toString()}`,
      `digits2=${big("123456789012345678901234567890123456789").toString()}`,
      "digitszero=0",
      "digitlead=12",
      "none",
      "none",
    );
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
    // bitLen (zero, one, the limb boundary, an unaligned top limb, and
    // 2^64 - 1's 64 bits over three limbs).
    expected.push("bl=0 1 31 101 64");
    // divmodBig (q:r per case; a zero-magnitude divisor is out of
    // domain: 0:0, the divmodSmall law).
    const dmb = (a, b) => `${a / b}:${a % b}`;
    expected.push(
      `dv1=${dmb(big("18446744073709551621"), big("100000"))}`,
      `dv2=${dmb(big("18446744073709551615"), big("18446744073709551615"))}`,
      `dv3=${dmb(big("5"), big("7"))}`,
      `dv4=${dmb(big("18446744073709551616"), 1n)}`,
      "dv0=0:0",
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
    let src = 'import "std/bigint";\n\nfn bigOf(s: string) -> Array[i64] {\n  match bigint.fromDecimalString(s) {\n    Some(a) => a,\n    None => bigint.fromI64(0),\n  }\n}\n\nfn showDM(dm: (Array[i64], i64)) -> string {\n  "${bigint.toDecimalString(dm.0)}:${dm.1}"\n}\n\nfn showSR(sr: (Array[i64], Array[i64])) -> string {\n  "${bigint.toDecimalString(sr.0)}:${bigint.toDecimalString(sr.1)}"\n}\n\nfn main() -> i32 {\n';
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
      // The radix-16 prefix rides a sign; radix 10 never takes one (the
      // 'x' is an invalid digit there).
      "ok 255", // "+0xff": sign, prefix, digits
      "ok -16", // "-0x10"
      "err no digits@3", // "-0x": the prefix consumed, nothing behind it
      "err invalid digit@1", // "0x10" in radix 10: the 'x' is junk
      // One past each hex boundary through the sign: the crossing digit
      // is named, and the digit(s) after it are never examined (both
      // 2^63 spellings stop at their 16th digit, the trailing '1' unread).
      "err integer out of range@16", // "+8000000000000000": the 16th digit
      "err integer out of range@16", // "+8000000000000001": the 16th digit
      "err integer out of range@16", // "-8000000000000001": the '1' crossed
      "ok 2147483647", // "+7fffffff": hex i32.MAX via the sign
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
  // The exponent's case and explicit-sign spellings, the all-zeros
  // fraction with its sign, and the huge-exponent clamp.
  "1E5", "-1.5E-3", "1e+5", "0E0", ".0", "-.0",
  "1e12345678", "-1e12345678", "1e-12345678", "1e-999999999",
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
      'import "std/parse";\n\nfn showF(r: Result[f64, parse.ParseErr]) -> string {\n  match r {\n    Ok(v) => {\n      let out = "${v}";\n      out\n    },\n    Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n';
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

// A rho float literal for any double: 17 roundtrip digits always, a
// decimal point always (a bare integer literal would type as i32), and
// the non-finites spelled the language's own way.
const argOf = (x) => {
  if (Object.is(x, -0)) return "-0.0";
  if (Number.isNaN(x)) return "0.0 / 0.0";
  if (x === Infinity) return "1.0 / 0.0";
  if (x === -Infinity) return "-1.0 / 0.0";
  let t = x.toPrecision(17);
  if (!/[.eE]/.test(t)) t += ".0";
  return t.replace("e+", "e");
};

const MATH_ULP_BOUNDS = {
  sqrt: 1, exp: 1, ln: 0, log10: 1, log2: 0, asin: 0, acos: 0, atan: 0,
  atan2: 0, sin: 1, cos: 1, tan: 1, pow: 3,
  // The hyperbolic family rides exp; the measured maxima are the Horner
  // rounding of expm1's Taylor sum (sinh/tanh) and one final rounding in
  // cosh's 0.5*t + 0.5/t shape. fmod is exact by construction.
  sinh: 2, cosh: 2, tanh: 2, expm1: 2, fmod: 0,
  // The mathsimd arm's scalar additions (2026-12): log1p's two-part sum
  // rides ln (bound 1, exact on the small rows the sum exists for),
  // cbrt is correctly rounded by its Markstein correction — bound 1
  // because the HOST's own cbrt can miss the correctly rounded value by
  // one ulp (V8 at -5.8672618865966796e52), and the committed mathsimd
  // tables, not the host, are the accuracy authority (bound 0 there) —
  // and hypot's exact scaling keeps the final sqrt single-rounded (the
  // rare 1-ulp row rides the reference, not the host).
  log1p: 1, cbrt: 1, hypot: 1,
};

gatedDescribe("std/math", () => {
  it("prints the IEEE specials exactly as the host would spell them", async () => {
    const out = await driverLines("math_edge.rho");
    const expected = [
      "nan", // sqrt(-1): the domain law
      "inf", // sqrt(inf): the guard that also ends the rescale recursion
      "nan", "nan", "nan", // ln/log10/log2 of negatives
      "nan", "nan", "nan", "nan", // asin/acos past 1, atan2 NaN, NaN*s
      "-inf", "-inf", // ln(±0)
      "inf", "0.0", // exp overflow / underflow
      "inf", "-inf", "inf", "0.0", "-0.0", "0.0", // pow signed-zero laws incl. ±0 bases
      // pow(+0, -1) is +inf per IEEE 754 (sign follows the zero base:
      // pow(-0, negative odd) is the -inf). The golden pins the -inf.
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
      // The scalar family (since 1.3): abs at both widths, the generic
      // min/max/clamp walked at i32, i64 and f64 (the wide and float rows
      // through the one Cmp bound), and the method-sugar seam.
      "7", "7", "0", // abs: magnitude, zero
      "-2147483648", // abs(i32 MIN) wraps to itself — the negative corner
      "-9223372036854775808", "3000000000", // abs, the i64 spelling: MIN corner, wide magnitude
      "3", "3", "-4", // min: first-arg wins ties, negatives
      "9", "9", "5", // max: mirrored, tie answers the first argument
      "-3000000000", "5", "7", // min/max at the i64 instantiation: the wide rows, wide tie
      "0", "0", "255", "255", "200", // clamp: under, both edges, over, inside
      "2", "5", "-2", // inverted ranges answer by the same two tests in order
      "0", "3000000000", // clamp at the i64 instantiation: under, wide inside
      "-0.5", "1.0", "-1.0", "nan", "-0.0", "-1.0", "1.0", // clamp at the f64 instantiation: NaN passes, -0 passes, ±inf clamp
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
      // pow10: the exact-table laws (product, division, literal entries)
      // hold element for element through 0..=22, and 10^9 / 10^18 are the
      // exact integers.
      "true",
      "true true",
      // log1p: the precision law the naive ln(1+x) loses (1e-17, where
      // 1+x rounds to 1, still answers 1e-17), the domain edges (-1 is
      // -inf, below it NaN), and the signed zeros passing through.
      "1e-17", // JS Math.log1p(1e-17) agrees
      "-inf", "nan", "0.0", "-0.0",
      // cbrt: the exact cubes, the oddness law, and the seed binade's
      // non-cube against the host libm's spelling.
      "3.0", "-2.0", "1.2599210498948732", // JS Math.cbrt(2) agrees
      // hypot: the exact triple, the rescale that survives 1e300 without
      // overflowing (JS Math.hypot agrees), the infinite argument that
      // beats a NaN, and the signed zeros' +0.
      "5.0", "1.4142135623730952e300", "inf", "0.0",
      // erf: the doc's committed values, the oddness law around them, the
      // even 1 at the infinities, the signed zero, NaN.
      "0.8427007929497149", "-0.8427007929497149",
      "0.5204998778130465", "-0.5204998778130465",
      "0.9953222650189527", "-0.9953222650189527",
      "1.0", "-1.0", "-0.0", "nan",
      // pow2: the exact window's edges — 2^1023 the largest exact answer,
      // 2^1024 (and beyond) the first overflow to inf, 2^-1074 the
      // smallest subnormal, 2^-1075 the exact half rounding (even) to
      // zero, 2^53 exact against its integer (JS: 2 ** 53).
      "1.0", "8.98846567431158e307", "inf", "inf",
      "5e-324", "0.0", "0.0", "true",
      // sigmoid: the 0.5 anchor, the infinities' 1 and 0, NaN never
      // answering itself, the deep negative tail exp's underflow answers
      // as a clean zero, the saturated 700, the midpoint, and the
      // symmetry law's exact 1 (JS: 1 / (1 + Math.exp(-x)) twins).
      "0.5", "1.0", "0.0", "true",
      "9.85967654375977e-305", "1.0", "0.8807970779778823", "1.0",
      "",
    ];
    assert.deepEqual(out.split("\n"), expected);
  });

  it("stays within the documented ulp bounds on a seeded grid vs the host libm", async () => {
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const rnd = makeRandom(20261213);
    // A rho float literal: 17 significant digits always round-trips; the
    // "e+" spelling is normalized and a decimal point is always present.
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

    let src = 'import "std/math";\n\nfn main() -> i32 {\n';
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
    // log1p: the small rows the two-part sum exists for (subnormal
    // through 1e-8, where ln(1+x) would cancel), the -1 cliff, and the
    // wide positive/negative range.
    const gridL1 = [];
    for (let i = 0; i < 30; i++) gridL1.push(lit((rnd() * 0.9 + 0.1) * Math.pow(10, Math.floor(rnd() * 24) - 20)));
    for (let i = 0; i < 30; i++) gridL1.push(lit(-(rnd() * 0.9 + 0.1) * Math.pow(10, Math.floor(rnd() * 24) - 20)));
    for (let i = 0; i < 30; i++) gridL1.push(lit(rnd() * 1e18));
    for (let i = 0; i < 30; i++) gridL1.push(lit(-0.9999999999 + rnd() * 1e-9));
    gridL1.push("5.0e-324", "-5.0e-324", "-1.0", "-0.9999999999999999", "1.0e-10", "-1.0e-10");
    for (const v of gridL1) {
      src += `  println(math.log1p(${v}));\n`;
      expected.push(["log1p", v, Math.log1p(+v)]);
    }
    // cbrt: every binade both signs, the signed corners, the exact cubes.
    const gridCB = [];
    for (let i = 0; i < 60; i++) gridCB.push(lit((rnd() * 2 - 1) * Math.pow(10, Math.floor(rnd() * 616) - 308)));
    gridCB.push("8.0", "-8.0", "27.0", "-27.0", "0.001", "1.0e300", "1.0e-300", "-0.0", "0.0");
    for (const v of gridCB) {
      src += `  println(math.cbrt(${v}));\n`;
      expected.push(["cbrt", v, Math.cbrt(+v)]);
    }
    // hypot: the scaled shape across binades, the zero and inf corners.
    const gridHY = [];
    for (let i = 0; i < 50; i++) {
      gridHY.push([lit((rnd() * 2 - 1) * Math.pow(10, Math.floor(rnd() * 616) - 308)), lit((rnd() * 2 - 1) * Math.pow(10, Math.floor(rnd() * 616) - 308))]);
    }
    for (let i = 0; i < 20; i++) {
      const a = (0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300);
      gridHY.push([lit(a), lit(a * (rnd() * 2 - 1))]);
    }
    gridHY.push(
      ["3.0", "4.0"], ["5.0e-324", "5.0e-324"], ["0.0", "0.0"], ["-0.0", "3.0"],
      ["1.0e308", "1.0e308"], ["1.0e300", "1.0e300"], ["-3.0", "-4.0"],
    );
    for (const [x, y] of gridHY) {
      src += `  println(math.hypot(${x}, ${y}));\n`;
      expected.push(["hypot", `${x} ${y}`, Math.hypot(+x, +y)]);
    }
    // The special-value sweep: the deterministic edge inputs the seeded
    // grids can miss — the subnormal band (true subnormals through the
    // max subnormal and the min normal, where a naive square or a
    // sloppy promote/demote underflows or double-rounds), and the exact
    // points where the algorithms' branches turn (exp's overflow and
    // underflow cliffs, pow's exponent boundary, sinh/cosh's overflow
    // edge, tan's asymptote band, asin/acos's ±1 ends, atan's and
    // expm1's tiny-band identity, atan2's subnormal pair). The ±0 / ±inf
    // / NaN rows of the mathsimd-contract functions ride the committed
    // tables (tools/std-tests-mathsimd.test.mjs sweeps every row through
    // both arms); this grid holds the scalar face at the edges those
    // tables do not name. Every point is compared against the host libm
    // under the same documented ulp bounds as the seeded grids above.
    const SUBNORMALS = [
      "4.9406564584124654e-324", // the min subnormal, 2^-1074
      "1.0e-320",
      "7.4e-323",
      "2.2250738585072009e-308", // the max subnormal
      "2.2250738585072014e-308", // the min normal
    ];
    // sin/cos/tan: the subnormal band (sin(x) and tan(x) must answer x,
    // cos(x) must answer 1, no double rounding on the demote path) and
    // tan's asymptote band at two depths (the reduction's amplified
    // residual lives here; 1e-5 is the safe depth, 1e-8 the exposed one).
    for (const v of SUBNORMALS) {
      src += `  println(math.sin(${v}));\n  println(math.cos(${v}));\n  println(math.tan(${v}));\n`;
      expected.push(["sin", v, Math.sin(+v)], ["cos", v, Math.cos(+v)], ["tan", v, Math.tan(+v)]);
    }
    const TAN_ASYM = [lit(Math.PI / 2 - 1e-5), lit(Math.PI / 2 - 1e-8), lit(-Math.PI / 2 + 1e-5)];
    for (const v of TAN_ASYM) {
      src += `  println(math.tan(${v}));\n`;
      expected.push(["tan", v, Math.tan(+v)]);
    }
    // tan's half-integer-adjacent degradation zone (the module header's
    // own statement): arguments whose x*2/pi lies within ~1e-12 of a
    // half-integer can reduce with n off by one — the two reduction
    // branches meet at tan = ±1, so the documented bound for the zone is
    // the ABSOLUTE error (~3e-12), not an ulp count. Pinned at two depths
    // of that band: the exact half-integer spellings (the deepest, where
    // the n = floor(y + 0.5) selection genuinely rides the boundary) and
    // the band's ~1e-12 edge, both signs, spread over the validated
    // range's asymptote ladder (1.5 through 63.5; the 0.5 spelling sits
    // below tan's reduction threshold and exercises the fast path).
    const TAN_HALFINT = [];
    for (const h of [1.5, 2.5, 3.5, 31.5, 63.5]) {
      TAN_HALFINT.push(h * (Math.PI / 2));
      TAN_HALFINT.push(-(h) * (Math.PI / 2));
    }
    for (const h of [1.5, 63.5]) {
      for (const eps of [-1e-12, 1e-12]) {
        TAN_HALFINT.push((h + eps) * (Math.PI / 2));
      }
    }
    for (const v of TAN_HALFINT) {
      const spelled = lit(v);
      src += `  println(math.tan(${spelled}));\n`;
      expected.push(["tan half-integer zone (abs bound)", spelled, Math.tan(+v), 3e-12]);
    }
    // asin/acos: the subnormal band and the ±1 ends (the exact ±pi/2 and
    // the 0.0/+pi answers, bound 0 by the doc's bit-identity).
    for (const v of SUBNORMALS) {
      src += `  println(math.asin(${v}));\n  println(math.acos(${v}));\n`;
      expected.push(["asin", v, Math.asin(+v)], ["acos", v, Math.acos(+v)]);
    }
    for (const v of ["1.0", "-1.0"]) {
      src += `  println(math.asin(${v}));\n  println(math.acos(${v}));\n`;
      expected.push(["asin", v, Math.asin(+v)], ["acos", v, Math.acos(+v)]);
    }
    // atan: the subnormal identity band and the max-finite flat end.
    for (const v of [...SUBNORMALS, "1.7976931348623157e308"]) {
      src += `  println(math.atan(${v}));\n`;
      expected.push(["atan", v, Math.atan(+v)]);
    }
    // exp: the overflow cliff (709.7827128933841 is the last finite
    // double's log), the underflow cliff's band where the answer is a
    // subnormal or the exact zero, and the subnormal inputs.
    const EXP_CLIFFS = [
      "709.0", "709.5", "709.78", "709.7827128933841",
      "-744.4", "-744.9", "-745.0", "-745.13", "-745.5", "-746.0",
    ];
    for (const v of EXP_CLIFFS) {
      src += `  println(math.exp(${v}));\n`;
      expected.push(["exp", v, Math.exp(+v)]);
    }
    for (const v of SUBNORMALS) {
      src += `  println(math.exp(${v}));\n`;
      expected.push(["exp", v, Math.exp(+v)]);
    }
    // ln/log2/log10: the subnormal band, where the exponent walk's
    // subnormal reading must keep the host's bits (the doc's
    // bit-identity law for ln and log2).
    for (const v of SUBNORMALS) {
      src += `  println(math.ln(${v}));\n  println(math.log2(${v}));\n  println(math.log10(${v}));\n`;
      expected.push(["ln", v, Math.log(+v)], ["log2", v, Math.log2(+v)], ["log10", v, Math.log10(+v)]);
    }
    // sqrt: the subnormal band, correctly rounded (the ISA's own sqrt).
    for (const v of SUBNORMALS) {
      src += `  println(math.sqrt(${v}));\n`;
      expected.push(["sqrt", v, Math.sqrt(+v)]);
    }
    // sinh/cosh: the subnormal identity band and the overflow edge
    // (710.4 is finite, 711.0 is inf — the cliff's own band).
    for (const v of SUBNORMALS) {
      src += `  println(math.sinh(${v}));\n  println(math.cosh(${v}));\n`;
      expected.push(["sinh", v, Math.sinh(+v)], ["cosh", v, Math.cosh(+v)]);
    }
    for (const v of ["710.0", "710.4", "710.5"]) {
      src += `  println(math.sinh(${v}));\n  println(math.cosh(${v}));\n`;
      expected.push(["sinh", v, Math.sinh(+v)], ["cosh", v, Math.cosh(+v)]);
    }
    // tanh: the subnormal identity band.
    for (const v of SUBNORMALS) {
      src += `  println(math.tanh(${v}));\n`;
      expected.push(["tanh", v, Math.tanh(+v)]);
    }
    // expm1: the subnormal precision law (expm1(x) = x exactly, where
    // exp(x) would round to 1).
    for (const v of SUBNORMALS) {
      src += `  println(math.expm1(${v}));\n`;
      expected.push(["expm1", v, Math.expm1(+v)]);
    }
    // pow: the exponent boundary's integer path (2^±1023/1024, the
    // reciprocal's underflow band) and the subnormal-base rows (an
    // exponent of 1 must carry the base whole, 2 must underflow to the
    // exact zero).
    const POW_EDGES = [
      ["2.0", "1023.0"], ["2.0", "1024.0"], ["2.0", "-1023.0"], ["2.0", "-1074.0"],
      ["0.5", "1074.0"], ["0.5", "1075.0"], ["1.0e-300", "2.0"], ["1.0e-300", "3.0"],
      ["4.9406564584124654e-324", "1.0"], ["4.9406564584124654e-324", "2.0"],
    ];
    for (const [x, y] of POW_EDGES) {
      src += `  println(math.pow(${x}, ${y}));\n`;
      expected.push(["pow", `${x} ${y}`, Math.pow(+x, +y)]);
    }
    // atan2: the subnormal pairs and the mixed pair against the axis.
    const ATAN2_EDGES = [
      ["4.9406564584124654e-324", "4.9406564584124654e-324"],
      ["1.0e-320", "1.0e-320"],
      ["4.9406564584124654e-324", "1.0"], ["1.0", "4.9406564584124654e-324"],
      ["4.9406564584124654e-324", "-1.0"], ["-4.9406564584124654e-324", "-1.0"],
      ["1.7976931348623157e308", "-1.7976931348623157e308"],
    ];
    for (const [x, y] of ATAN2_EDGES) {
      src += `  println(math.atan2(${x}, ${y}));\n`;
      expected.push(["atan2", `${x} ${y}`, Math.atan2(+x, +y)]);
    }
    // hypot: the subnormal pairs (the scaled walk's own band) and the
    // max-finite pair (the scaled walk must overflow where the truth
    // does).
    const HYPOT_EDGES = [
      ["4.9406564584124654e-324", "4.9406564584124654e-324"],
      ["1.0e-320", "1.0e-320"],
      ["2.2250738585072014e-308", "2.2250738585072014e-308"],
      ["1.7976931348623157e308", "1.7976931348623157e308"],
    ];
    for (const [x, y] of HYPOT_EDGES) {
      src += `  println(math.hypot(${x}, ${y}));\n`;
      expected.push(["hypot", `${x} ${y}`, Math.hypot(+x, +y)]);
    }
    // cbrt: the subnormal band, where the seed's exponent walk must not
    // lose the magnitude.
    for (const v of SUBNORMALS) {
      src += `  println(math.cbrt(${v}));\n`;
      expected.push(["cbrt", v, Math.cbrt(+v)]);
    }
    src += "  0\n}";

    const out = await runDriver(src, join(testsDir, "math_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per grid point");
    const stats = {};
    // The tolerance rows (a 4th element names an ABSOLUTE bound): judged
    // by that bound, never by the ulp metric — the zone's documented law
    // is an absolute error, not an ulp count.
    const tolStats = {};
    let oi = 0;
    for (const [fn, input, exp, absTol] of expected) {
      const got = toNum(lines[oi]);
      oi++;
      if (absTol !== undefined) {
        if (!tolStats[fn]) tolStats[fn] = { n: 0, bound: absTol, max: 0, worst: "" };
        tolStats[fn].n += 1;
        const err = Math.abs(got - exp);
        if (err > tolStats[fn].max) {
          tolStats[fn].max = err;
          tolStats[fn].worst = `${input}: rho=${got}, js=${exp}`;
        }
        continue;
      }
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
    for (const [fn, s] of Object.entries(tolStats)) {
      report += `  ${fn}: n=${s.n} maxAbsErr=${s.max} (bound ${s.bound})\n`;
      assert.ok(
        s.max <= s.bound,
        `${fn} exceeded its documented absolute bound (${s.max} > ${s.bound}) at ${s.worst}`,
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
    const src = `import "std/math";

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

  // ------------------------------------------------ the exact-op family --

  // The exact JS references the family's pins are judged by: every value
  // lives in a BigInt, every rounding is one deliberate decision, and the
  // answers come back as bit patterns the driver prints with toBits().
  const U64 = new BigUint64Array(new Float64Array(1).buffer);
  const F64 = new Float64Array(U64.buffer);
  const bitsOf = (x) => {
    F64[0] = x;
    return U64[0];
  };
  const ofBits = (b) => {
    U64[0] = b;
    return F64[0];
  };
  // Exact decode: value = sig * 2^(e - 52), sig a 53-bit integer (smaller
  // for a subnormal, whose e is -1074); sign 0/1.
  function decode(x) {
    const b = bitsOf(x);
    const sign = b >> 63n;
    const ef = Number((b >> 52n) & 0x7FFn);
    const frac = b & ((1n << 52n) - 1n);
    if (ef === 0) return { sign, e: -1074, sig: frac };
    return { sign, e: ef - 1023, sig: frac | (1n << 52n) };
  }
  function isqrtBig(x) {
    if (x === 0n) return 0n;
    let z = 1n << BigInt(Math.ceil((x.toString(2).length + 1) / 2));
    while (true) {
      const y = (z + x / z) >> 1n;
      if (y >= z) break;
      z = y;
    }
    while (z * z > x) z -= 1n;
    while ((z + 1n) * (z + 1n) <= x) z += 1n;
    return z;
  }
  const MODE_ZERO = 2;
  const OVERFLOW_BOUNDARY = 0x7fefffffffffffn; // top 52 bits of the max finite
  // The mode's bump decision on (guard, sticky) for magnitude Q, sign.
  function bumpOf(guard, sticky, odd, sign, mode) {
    if (mode === 0) return guard === 1n && (sticky === 1n || odd);
    if (mode === 1) return guard === 1n;
    if (mode === 2) return false;
    if (mode === 3) return sign === 1n && (guard === 1n || sticky === 1n);
    return sign === 0n && (guard === 1n || sticky === 1n);
  }
  // The reference's shared tail: round (Q + guard/2 + sticky) * 2^(E-52)
  // under the mode and encode, the subnormal grid included.
  function roundPack(sign, qIn, guard, sticky, eIn, mode) {
    let q = qIn;
    let e = eIn;
    if (q > 0n) {
      const t = q.toString(2).length - 1;
      if (t < 52) {
        q = q << BigInt(52 - t);
        e -= 52 - t;
      }
    }
    const boundary = (s) => (s << 63n) | 0x7fefffffffffffn;
    if (e > 1023) {
      if (mode === 2 || (mode === 3 && sign === 0n) || (mode === 4 && sign === 1n)) return boundary(sign);
      return (sign << 63n) | 0x7ff0000000000000n;
    }
    if (e >= -1022) {
      let bump = 0n;
      if (q > 0n && bumpOf(guard, sticky, (q & 1n) === 1n, sign, mode)) bump = 1n;
      const q2 = q + bump;
      if (q2 === 1n << 53n) {
        if (e + 1 > 1023) {
          if (mode === 2 || (mode === 3 && sign === 0n) || (mode === 4 && sign === 1n)) return boundary(sign);
          return (sign << 63n) | 0x7ff0000000000000n;
        }
        return (sign << 63n) | BigInt(e + 1 + 1023) << 52n;
      }
      return (sign << 63n) | BigInt(e + 1023) << 52n | (q2 & ((1n << 52n) - 1n));
    }
    const k = -1022 - e;
    let j = 0n;
    let g = 0n;
    let st = sticky;
    if (q > 0n && k >= 1) {
      if (k >= 64) {
        st = 1n;
      } else {
        if (k >= 2 && (q & ((1n << BigInt(k - 1)) - 1n)) !== 0n) st = 1n;
        g = (q >> BigInt(k - 1)) & 1n;
        j = q >> BigInt(k);
      }
    }
    let bump = 0n;
    if (bumpOf(g, st, (j & 1n) === 1n, sign, mode)) bump = 1n;
    const j2 = j + bump;
    if (j2 === 0n) return sign << 63n;
    if (j2 >= 1n << 52n) return (sign << 63n) | (1n << 52n) | (j2 & ((1n << 52n) - 1n));
    return (sign << 63n) | j2;
  }
  // refFma: the exact a*b + c rounded once, nearest-even.
  function refFma(a, b, c) {
    const da = decode(a);
    const db = decode(b);
    const dc = decode(c);
    // Subnormal decodes rebase onto the value law's own convention
    // (sig * 2^(e - 52)) before the frames take their exponents — the
    // raw -1074 once misaligned the product and addend arms against each
    // other (the product of two subnormals by 104 scales, the addend by
    // 52), so the sum's exact frame was wrong whenever a subnormal
    // operand joined.
    if (da.e === -1074) da.e = -1022;
    if (db.e === -1074) db.e = -1022;
    if (dc.e === -1074) dc.e = -1022;
    const negP = da.sign ^ db.sign;
    const aNaN = a !== a, bNaN = b !== b, cNaN = c !== c;
    const aInf = !aNaN && !Number.isFinite(a);
    const bInf = !bNaN && !Number.isFinite(b);
    const cInf = !cNaN && !Number.isFinite(c);
    if (aNaN || bNaN || cNaN) return 0x7ff8000000000000n;
    if (aInf || bInf) {
      if (a === 0 || b === 0) return 0x7ff8000000000000n;
      if (cInf && dc.sign !== negP) return 0x7ff8000000000000n;
      return (negP << 63n) | 0x7ff0000000000000n;
    }
    if (cInf) return bitsOf(c);
    if (a === 0 || b === 0) {
      if (c === 0) {
        if (negP === dc.sign && negP === 1n) return 1n << 63n;
        return 0n;
      }
      return bitsOf(c);
    }
    if (c === 0) return bitsOf(a * b);
    // exact sum: A * 2^pe + C * 2^ce, signed
    const A = (negP === 1n ? -1n : 1n) * da.sig * db.sig;
    const C = (dc.sign === 1n ? -1n : 1n) * dc.sig;
    const pe = da.e + db.e - 104;
    const ce = dc.e - 52;
    const m = pe < ce ? pe : ce;
    const scaled = (pe >= m ? A << BigInt(pe - m) : A >> BigInt(m - pe)) + (ce >= m ? C << BigInt(ce - m) : C >> BigInt(m - ce));
    if (scaled === 0n) return ofBits(0n);
    const sign = scaled < 0n ? 1n : 0n;
    const mag = sign === 1n ? -scaled : scaled;
    const bl = BigInt(mag.toString(2).length);
    // roundPack's law is value = q * 2^(e - 52). The cut path hands it a
    // pre-shifted 53-bit q, so its scale is the msb exponent; the short
    // path hands it the raw magnitude and lets the internal normalize
    // re-cut q, riding the whole scale on e.
    if (bl > 53n) {
      const sh = bl - 53n;
      const q = mag >> sh;
      const guard = (mag >> (sh - 1n)) & 1n;
      const sticky = (mag & ((1n << (sh - 1n)) - 1n)) !== 0n ? 1n : 0n;
      return roundPack(sign, q, guard, sticky, m + Number(bl) - 1, 0);
    }
    return roundPack(sign, mag, 0n, 0n, m + 52, 0);
  }
  function nextAfterAbs(x, dir) {
    const b = bitsOf(x);
    const inc = x >= 0 ? dir : -dir;
    return ofBits(inc > 0 ? b + 1n : b - 1n);
  }
  // The normal-range quotient under a mode: the exact magnitude sits in
  // one of f0's two halves (f0 = the hardware CR); the candidates are f0
  // and the neighbor on that side, decided against that side's midpoint.
  function refDivNormal(sa, sb, scale, sign, f0, mode) {
    // Magnitudes in exact 2^-1074 grid units: sig * 2^(e - 52), every
    // exponent non-negative, every comparison exact. Subnormals carry no
    // implicit bit: their grid value is the fraction itself.
    const magOf = (x) => {
      const d = decode(x);
      return d.e === -1074 ? d.sig : d.sig << BigInt(d.e + 1022);
    };
    const exactNum = sa << BigInt(Math.max(0, scale)) << 1074n;
    const exactDen = sb << BigInt(Math.max(0, -scale));
    const mag0 = magOf(f0);
    const upB = nextAfterAbs(f0, 1);
    const downB = nextAfterAbs(f0, -1);
    const magU = magOf(upB);
    const magD = magOf(downB);
    const small = magU < magD ? upB : downB; // the toward-zero neighbor
    const large = magU < magD ? downB : upB;
    const magS = magU < magD ? magU : magD;
    const magL = magU < magD ? magD : magU;
    if (exactNum === mag0 * exactDen) {
      // The quotient is exact: every mode answers it.
      return bitsOf(f0);
    }
    const below = exactNum < mag0 * exactDen;
    const tieLaw = (toward, away) => {
      // A tie at a half-ulp cut: NearEven takes the even significand;
      // NearAway, Zero, Floor, Ceil take by direction (toward/away from
      // zero, Floor/Ceil by numeric direction in either sign).
      if (mode === 0) {
        const evenToward = (decode(toward).sig & 1n) === 0n;
        return bitsOf(evenToward ? toward : away);
      }
      if (mode === 1) return bitsOf(away);
      if (mode === 2) return bitsOf(toward);
      if (mode === 3) return bitsOf(sign === 0n ? toward : away);
      return bitsOf(sign === 0n ? away : toward);
    };
    if (below) {
      // |v| in (small, f0): candidates small and f0.
      const cmpS = exactNum * 2n - (mag0 + magS) * exactDen;
      if (cmpS === 0n) return tieLaw(small, f0);
      const nearerSmall = cmpS > 0n;
      if (mode === 0 || mode === 1) return bitsOf(nearerSmall ? f0 : small);
      if (mode === 2) return bitsOf(small);
      if (mode === 3) return bitsOf(sign === 0n ? small : f0);
      return bitsOf(sign === 0n ? f0 : small);
    }
    // |v| in (f0, large): candidates f0 and large.
    const cmpL = exactNum * 2n - (mag0 + magL) * exactDen;
    if (cmpL === 0n) return tieLaw(f0, large);
    const nearerLarge = cmpL > 0n;
    if (mode === 0 || mode === 1) return bitsOf(nearerLarge ? large : f0);
    if (mode === 2) return bitsOf(f0);
    if (mode === 3) return bitsOf(sign === 0n ? f0 : large);
    return bitsOf(sign === 0n ? large : f0);
  }
  // refDivRound: the exact quotient under a mode (0..4 = NearEven..Ceil).
  function refDivRound(a, b, mode) {
    const da = decode(a);
    const db = decode(b);
    const sign = da.sign ^ db.sign;
    const aNaN = a !== a, bNaN = b !== b;
    const aInf = !aNaN && !Number.isFinite(a);
    const bInf = !bNaN && !Number.isFinite(b);
    if (aNaN || bNaN) return 0x7ff8000000000000n;
    if (aInf && bInf) return 0x7ff8000000000000n;
    const zero = (s) => s << 63n;
    const inf = (s) => (s << 63n) | 0x7ff0000000000000n;
    if (aInf) return inf(sign);
    if (bInf || a === 0) return zero(sign);
    if (b === 0) return inf(sign);
    // Subnormal decodes carry e = -1074 with the raw fraction; the value
    // law below reads sig * 2^(e - 52), so rebase them onto the normal
    // convention BEFORE any scale is taken (the same value, exponent
    // shifted by 52). A scale computed off the raw -1074 once misframed
    // every subnormal-operand quotient 52 binary scales small — the deep
    // grid cut then destroyed exact quotients and hid the half-quantum
    // ties, and the reference agreed with the bug it was judging.
    if (da.e === -1074) da.e = -1022;
    if (db.e === -1074) db.e = -1022;
    const scale = da.e - db.e;
    const f0 = a / b;
    if (!Number.isFinite(f0)) {
      // Overflow past the format: the exact magnitude sits at or above
      // max-finite's upper rounding boundary. The nearest modes answer
      // the infinity; the directed modes saturate at the finite boundary
      // in their own numeric direction.
      const maxFin = (s) => (s === 0n ? 9218868437227405311n : 18442240474082181119n);
      const infB = (s) => (s === 0n ? 9218868437227405312n : 18442240474082181120n);
      if (mode === 0 || mode === 1) return infB(sign);
      if (mode === 2) return maxFin(sign);
      if (mode === 3) return sign === 0n ? maxFin(0n) : infB(1n);
      return sign === 0n ? infB(0n) : maxFin(1n);
    }
    if (Number.isFinite(f0) && Math.abs(f0) >= 2.2250738585072014e-308) {
      return refDivNormal(da.sig, db.sig, scale, sign, f0, mode);
    }
    // grid path: |value| * 2^1074 = (sa / sb) * 2^(scale + 1074) = num/den
    const sh = scale + 1074;
    const num = sh >= 0 ? da.sig << BigInt(sh) : da.sig;
    const den = sh >= 0 ? db.sig : db.sig << BigInt(-sh);
    const j0 = num / den;
    const rem = num % den;
    const tie = rem * 2n === den && rem > 0n;
    const s = sign;
    let j = j0;
    if (tie) {
      if (mode === 0) j = (j0 & 1n) === 0n ? j0 : j0 + 1n;
      else if (mode === 1) j = j0 + 1n;
      else if (mode === 2) j = j0;
      else if (mode === 3) j = s === 1n ? j0 + 1n : j0;
      else j = s === 0n ? j0 + 1n : j0;
    } else if (rem > 0n) {
      const up = rem * 2n > den;
      if (mode === 0 || mode === 1) j = up ? j0 + 1n : j0;
      else if (mode === 2) j = j0;
      else if (mode === 3) j = s === 1n ? j0 + 1n : j0;
      else j = s === 0n ? j0 + 1n : j0;
    }
    if (j === 0n) return zero(s);
    if (j >= 1n << 52n) return (s << 63n) | (1n << 52n) | (j & ((1n << 52n) - 1n));
    return (s << 63n) | j;
  }
  // refSqrtRound: the exact sqrt under a mode.
  function refSqrtRound(x, mode) {
    if (x !== x || x < 0) return 0x7ff8000000000000n;
    if (x === 0) return bitsOf(x);
    if (!Number.isFinite(x)) return 0x7ff0000000000000n;
    const d = decode(x);
    let sig = d.sig;
    let e = d.e;
    // Subnormal decodes rebase onto the value law's own convention
    // (sig * 2^(e - 52)) before the frame takes its half exponent — the
    // raw -1074 once put every subnormal root 2^26 scales small.
    if (e === -1074) e = -1022;
    // The walk reads the root to 54 significant bits, so the
    // significand sits at full width [2^52, 2^53) first — a small k
    // would starve the cut's precision (the same frame shift the
    // implementation makes; an exact power of two, so the value is
    // unchanged).
    const bl = sig.toString(2).length;
    if (bl < 53) {
      sig <<= BigInt(53 - bl);
      e -= 53 - bl;
    }
    if (Number(e - 52) % 2 !== 0) {
      sig <<= 1n;
      e -= 1;
    }
    const h = (e - 52) / 2;
    const y2 = isqrtBig(sig << 54n);
    const rem = (sig << 54n) - y2 * y2;
    const guard = y2 & 1n;
    const sticky = rem !== 0n ? 1n : 0n;
    return roundPack(0n, y2 >> 1n, guard, sticky, h + 26, mode);
  }
  // The conversion law: round |x|'s integer part under the mode, then
  // apply the sign per the direction; saturate exactly like the cast's
  // trunc_sat; NaN answers 0.
  function refConvLaw(x, mode) {
    if (x !== x) return "0";
    if (x >= 9223372036854775808) return "9223372036854775807";
    if (x <= -9223372036854775808) return "-9223372036854775808";
    const d = decode(x);
    const neg = d.sign === 1n;
    let intPart;
    let fracNum;
    let fracDen;
    if (d.e >= 52) {
      intPart = d.sig << BigInt(d.e - 52);
      fracNum = 0n;
      fracDen = 1n;
    } else {
      const sh = BigInt(52 - d.e);
      intPart = d.sig >> sh;
      fracNum = d.sig & ((1n << sh) - 1n);
      fracDen = 1n << sh;
    }
    let mag = intPart;
    if (mode === 1) {
      // NearAway: half or beyond rounds away from zero
      if (fracNum * 2n >= fracDen && fracNum > 0n) mag += 1n;
    } else if (mode === 0) {
      // NearEven: past the half, or the tie onto the even neighbor
      const tie = fracNum * 2n === fracDen;
      if (fracNum * 2n > fracDen || (tie && (intPart & 1n) === 1n)) mag += 1n;
    } else if (mode === 3) {
      // Floor: a negative value's remainder rounds away
      if (neg && fracNum > 0n) mag += 1n;
    } else if (mode === 4) {
      // Ceil: a positive value's remainder rounds up
      if (!neg && fracNum > 0n) mag += 1n;
    }
    // mode 2 (Zero): trunc, no bump
    let out = neg ? -mag : mag;
    if (out > 9223372036854775807n) out = 9223372036854775807n;
    if (out < -9223372036854775808n) out = -9223372036854775808n;
    return out.toString();
  }

  it("fma matches the exact reference bit for bit on corners and a seeded grid", async () => {
    const corners = [
      [1.0, 1.0, 0.0], [1.0, 1.0, -0.0], [-0.0, 5.0, -0.0], [-0.0, 5.0, 0.0],
      [0.0, 0.0, 0.0], [Infinity, 1.0, 1.0], [Infinity, 1.0, -Infinity],
      [-Infinity, 0.0, 1.0], [1.0, 2.0, NaN],
      [1.0000000000000002, 1.0e16, -1.0e16], [0.5, 3.0, 1.0], [2.0, 3.0, 4.0],
      [1.0000000000000002, 0.5, 0.5], // the exact tie 1 + 2^-53
      [9.9792015476736e291, 1.0e-292, -9.9792015476736e291],
      [1e308, 1e308, -1e308], // overflow to inf
      [1e-308, 1e-308, 1e-320], // subnormal-frame sum
      [5e-324, 5e-324, 5e-324],
      [5e-324, 2.0, 1.5e-323], // exact subnormal sum: 2 quanta + 3 quanta
      [3e-323, 2.0, -3e-323], // exact cancellation, subnormal product arm
      [1e-320, 1e-320, 1e-300], // subnormal product into a normal addend
      [2e-323, 4.0, 5e-324], // exact product 1 quantum + 1 quantum
      [2.2250738585072014e-308, 0.5, 5e-324],
      [1.7976931348623157e308, 2.0, -1.7976931348623157e308],
      [-1.0000000000000002, 0.5, -0.5],
      [3.0, 3.0, -9.0], // exact cancellation -> +0
      [-3.0, 3.0, 9.0],
      [12345.678, 0.001, -12.345678],
    ];
    const rnd = makeRandom(20261223);
        const grid = [];
    for (let i = 0; i < 300; i++) {
      const mag = Math.pow(10, Math.floor(rnd() * 600) - 300);
      grid.push([(0.1 + rnd() * 0.9) * mag * (rnd() < 0.5 ? -1 : 1), (0.1 + rnd() * 0.9) * mag * (rnd() < 0.5 ? -1 : 1), (0.1 + rnd() * 0.9) * mag * (rnd() < 0.5 ? -1 : 1)]);
    }
    for (let i = 0; i < 200; i++) {
      grid.push([rnd() * 4 - 2, rnd() * 4 - 2, rnd() * 4 - 2]);
    }
    let src = 'import "std/math";\n\nfn main() -> i32 {\n';
    const expected = [];
    const all = [...corners, ...grid];
    for (const [a, b, c] of all) {
      src += `  println(math.fma(${argOf(a)}, ${argOf(b)}, ${argOf(c)}).toBits());\n`;
      expected.push(refFma(a, b, c).toString());
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "math_fma_gen.rho"));
    const lines = out.split("\n").filter((l) => l !== "").map((l) => (BigInt(l) & ((1n << 64n) - 1n)).toString());
    assert.equal(lines.length, expected.length, "one line per fma point");
    // The NaN corners (a NaN operand, or infinity minus infinity) hold the
    // NaN class, not the sign bit: IEEE leaves which sign a fused path
    // propagates or synthesizes implementation-defined, and it answers
    // machine-dependently — the engine-matrix workflow's first CI run red
    // point 6 (inf - inf) with -qNaN where this twin answers +qNaN on the
    // same bytes (run 51914150299). An expected NaN accepts any quiet NaN;
    // every non-NaN value still compares exactly.
    const isNan64 = (v) => ((v >> 52n) & 0x7ffn) === 0x7ffn && (v & ((1n << 52n) - 1n)) !== 0n;
    const isQuiet64 = (v) => (v & (1n << 51n)) !== 0n;
    for (let i = 0; i < expected.length; i++) {
      const got = BigInt(lines[i]);
      const want = BigInt(expected[i]);
      if (isNan64(want)) {
        assert.ok(
          isNan64(got) && isQuiet64(got),
          `fma point ${i} (${JSON.stringify(all[i])}): expected a quiet NaN, rho answered ${lines[i]}`,
        );
      } else {
        assert.equal(got, want, `fma point ${i} (${JSON.stringify(all[i])}): rho ${lines[i]} vs ref ${expected[i]}`);
      }
    }
  });

  it("divRound matches the exact reference under all five modes, NearEven on the hardware's bits", async () => {
    const rnd = makeRandom(20261224);
    const modes = ["NearEven", "NearAway", "Zero", "Floor", "Ceil"];
    const pairs = [];
    for (let i = 0; i < 120; i++) {
      const magA = Math.pow(10, Math.floor(rnd() * 600) - 300);
      const magB = Math.pow(10, Math.floor(rnd() * 600) - 300);
      pairs.push([(0.1 + rnd() * 0.9) * magA * (rnd() < 0.5 ? -1 : 1), (0.1 + rnd() * 0.9) * magB * (rnd() < 0.5 ? -1 : 1)]);
    }
    for (let i = 0; i < 80; i++) pairs.push([rnd() * 100 - 50, rnd() * 100 - 50]);
    // corners: overflow, subnormal quotients (the exact representable
    // one, the half-quantum tie at odd and even parity, the mixed
    // sub/normal operand pair whose quotient is normal), the exact grid
    // tie, zeros
    pairs.push([1e308, 1e-308], [-1e308, 1e-300], [5e-324, 2.0], [2e-323, 4.0], [4e-323, 2.0],
      [1.5e-323, 2.0], [3e-323, 2.0], [1e-323, 2.0], [5e-324, 2.2250738585072014e-308],
      [0.0, 5.0], [-0.0, 5.0], [5.0, 0.0], [5.0, -0.0], [0.0, 0.0], [1e308, 1e308], [-3.0, 2.0], [7.0, -3.0]);
    let src = 'import "std/math";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [a, b] of pairs) {
      for (let mi = 0; mi < 5; mi++) {
        src += `  println(math.divRound(${argOf(a)}, ${argOf(b)}, math.RoundMode.${modes[mi]}).toBits());\n`;
        expected.push(refDivRound(a, b, mi).toString());
      }
      src += `  println(((${argOf(a)}) / (${argOf(b)})).toBits());\n`;
      expected.push(bitsOf(a / b).toString());
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "math_divround_gen.rho"));
    const lines = out.split("\n").filter((l) => l !== "").map((l) => (BigInt(l) & ((1n << 64n) - 1n)).toString());
    assert.equal(lines.length, expected.length, "one line per div point");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `div point ${i} (${JSON.stringify(pairs[(i - (i % 6)) / 6])}): rho ${lines[i]} vs ref ${expected[i]}`);
    }
  });

  it("sqrtRound matches the exact reference under all five modes, NearEven on the hardware's bits", async () => {
    const rnd = makeRandom(20261225);
    const modes = ["NearEven", "NearAway", "Zero", "Floor", "Ceil"];
    const xs = [];
    for (let i = 0; i < 100; i++) {
      const mag = Math.pow(10, Math.floor(rnd() * 600) - 300);
      xs.push((0.1 + rnd() * 0.9) * mag);
    }
    for (let i = 0; i < 60; i++) xs.push(rnd() * 100);
    xs.push(5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, 2.0, 4.0, 9.0, 1e-300, 1e300, 0.25,
      // the subnormal-operand frame discriminators: 5e-324's exact root
      // is 2^-537, 1e-320's root must land on Math.sqrt's own bits
      1e-320, 2e-323);
    let src = 'import "std/math";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const x of xs) {
      for (let mi = 0; mi < 5; mi++) {
        src += `  println(math.sqrtRound(${argOf(x)}, math.RoundMode.${modes[mi]}).toBits());\n`;
        expected.push(refSqrtRound(x, mi).toString());
      }
      src += `  println(math.sqrt(${argOf(x)}).toBits());\n`;
      expected.push(bitsOf(Math.sqrt(x)).toString());
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "math_sqrtround_gen.rho"));
    const lines = out.split("\n").filter((l) => l !== "").map((l) => (BigInt(l) & ((1n << 64n) - 1n)).toString());
    assert.equal(lines.length, expected.length, "one line per sqrt point");
    for (let i = 0; i < expected.length; i++) {
      const row = i % 6;
      if (row === 5 && xs[(i - row) / 6] === 1.7976931348623157e308) {
        // The pre-existing math.sqrt carries the family's documented
        // 1-ulp bound against the host libm and spends it exactly at
        // maxdouble; the five sqrtRound rows above are bit-exact.
        const got = BigInt(lines[i]);
        const want = BigInt(expected[i]);
        const diff = got > want ? got - want : want - got;
        assert.ok(diff === 0n || diff === 1n, `sqrt at maxdouble exceeds the documented 1-ulp bound: ${diff}`);
        continue;
      }
      assert.equal(lines[i], expected[i], `sqrt point ${i} (x=${xs[(i - (i % 6)) / 6]}, mode ${modes[i % 6 === 5 ? 5 : i % 6]}): rho ${lines[i]} vs ref ${expected[i]}`);
    }
  });

  it("the mode conversions match the law: Zero on the cast's bits, the modes on the exact walk", async () => {
    const rnd = makeRandom(20261226);
        const xs = [];
    for (let i = 0; i < 150; i++) {
      const mag = Math.pow(10, Math.floor(rnd() * 19) - 9);
      xs.push((0.1 + rnd() * 0.9) * mag * (rnd() < 0.5 ? -1 : 1));
    }
    xs.push(2.5, -2.5, 3.5, -3.5, 0.5, -0.5, 2147483647.5, -2147483648.5, 4294967295.9,
      9223372036854774784.0, -9223372036854775808.0, 1e300, -1e300, NaN, Infinity, -Infinity, 0.9999999999, -0.9999999999);
    let src = 'import "std/math";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const x of xs) {
      src += `  println(math.toI64Round(${argOf(x)}, math.RoundMode.Zero));\n`;
      src += `  println((${argOf(x)}) as i64);\n`;
      for (const m of ["NearEven", "NearAway", "Floor", "Ceil"]) {
        src += `  println(math.toI64Round(${argOf(x)}, math.RoundMode.${m}));\n`;
      }
      expected.push(refConvLaw(x, 2), refConvLaw(x, 2), refConvLaw(x, 0), refConvLaw(x, 1), refConvLaw(x, 3), refConvLaw(x, 4));
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "math_convround_gen.rho"));
    const lines = out.split("\n").filter((l) => l !== "");
    assert.equal(lines.length, expected.length, "one line per conversion point");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `conv point ${i}: rho ${lines[i]} vs law ${expected[i]}`);
    }
  });

  it("the exact-op family's law table prints the documented forms", async () => {
    const out = await driverLines("math_round.rho");
    // The integer conversions and divFloor recomputed here exactly: the
    // trunc/fract walk on Numbers is exact for every input the table
    // drives, so the pins cannot drift from the law they state.
    const conv = (x, mode, w) => {
      if (x !== x) return "0";
      const hi = w === 64 ? 9223372036854775807n : 2147483647n;
      const lo = w === 64 ? -9223372036854775808n : -2147483648n;
      const bound = w === 64 ? 9223372036854775808n : 2147483648n;
      if (x >= Number(bound)) return hi.toString();
      if (x <= Number(-bound)) return lo.toString();
      const t0 = BigInt(Math.trunc(x));
      const frac = x - Math.trunc(x);
      let bump = 0n;
      if (mode === "Zero") bump = 0n;
      else if (mode === "Floor") bump = frac < 0 ? -1n : 0n;
      else if (mode === "Ceil") bump = frac > 0 ? 1n : 0n;
      else if (frac === 0.5) bump = mode === "NearAway" ? 1n : (t0 % 2n === 0n ? 0n : 1n);
      else if (frac === -0.5) bump = mode === "NearAway" ? -1n : (t0 % 2n === 0n ? 0n : -1n);
      else if (Math.abs(frac) > 0.5) bump = frac > 0 ? 1n : -1n;
      let v = t0 + bump;
      if (v > hi) v = hi;
      if (v < lo) v = lo;
      return v.toString();
    };
    const divFloor = (a, b) => {
      const q = a / b;
      if (a % b !== 0n && (a < 0) !== (b < 0)) return q - 1n;
      return q;
    };
    const modes = ["Zero", "NearEven", "NearAway", "Floor", "Ceil"];
    const expected = [
      "d1=0.3333333333333333",
      "d2=0.3333333333333333",
      "d3=0.3333333333333333",
      "d4=0.3333333333333333",
      "d5=0.33333333333333337",
      "dn4=-0.33333333333333337",
      "dn5=-0.3333333333333333",
      "dx=0.125 0.125 -0.125",
      // 3e-323 is 6 quanta of 2^-1074: the quotient 3 quanta is exactly
      // representable, so every direction answers it (the frame's
      // subnormal reading once folded this to zero).
      "dq=1.5e-323 1.5e-323 1.5e-323",
      "tt=0.25000000000000006 0.25000000000000006 0.25000000000000006",
      // The half-quantum ties: parity decides the nearest rows, direction
      // the rest.
      `su=0.0 5e-324 0.0 0.0 5e-324`,
      "su2=1e-323 1e-323 5e-324 1e-323",
      "sun=-0.0 -0.0 -5e-324",
      // A mixed sub/normal operand pair: exact powers of two both ways.
      "mx=2.220446049250313e-16 4503599627370496.0",
      "o1=inf",
      "o3=1.7976931348623157e308 1.7976931348623157e308 inf",
      "on=-1.7976931348623157e308 -inf -1.7976931348623157e308",
      "z1=-0.0",
      "z2=-0.0 0.0",
      "sp=nan inf -inf 0.0 -0.0 nan",
      "s1=1.4142135623730951",
      "s3=1.414213562373095 1.4142135623730951 1.4142135623730951",
      "sx=2.0 1.5 2.0",
      // 5e-324's exact root is 2^-537; 1e-320's root must be Math.sqrt's
      // own bits (the walk's significand-width law on the subnormal
      // frame).
      `sb=${bitsOf(Math.sqrt(5e-324)).toString()} ${bitsOf(Math.sqrt(1e-320)).toString()}`,
      `sb2=${(bitsOf(Math.sqrt(1e-320)) - 1n).toString()} ${bitsOf(Math.sqrt(2.2250738585072014e-308)).toString()}`,
      "sz=0.0 -0.0 nan inf",
      `w1=${[2.5].flatMap((x) => modes.map((m) => conv(x, m, 64))).join(" ")}`,
      `w2=${[-2.5].flatMap((x) => modes.map((m) => conv(x, m, 64))).join(" ")}`,
      `w3=${[0.5, 1.5, -0.5, -1.5, -2.5].map((x) => conv(x, "NearEven", 64)).join(" ")}`,
      "w4=9223372036854775807 9223372036854775807 -9223372036854775808 0",
      "w5=9223372036854775807 -9223372036854775808",
      "w6=-9223372036854775808 9223372036854775807",
      "w7=1 -1 0",
      "v1=2147483647",
      "v2=2147483647",
      "v3=-2147483648",
      `v4=${[2147483646.5].flatMap((x) => [conv(x, "NearEven", 32), conv(x, "NearAway", 32)]).join(" ")}`,
      `v5=${[-0.5, -0.5, 0.5].map((x, i) => conv(x, ["NearAway", "NearEven", "NearEven"][i], 32)).join(" ")}`,
      "v6=2147483647 -2147483648 0",
      "f1=2.220446049250313",
      "f2=2.5",
      "f3=-1.6653345369377347e-18",
      // The subnormal frame's exact sums: 2 + 3 quanta and 16 + 1 quanta.
      `f6=5 17`,
      "f4=nan nan nan inf -inf inf -inf",
      "f5=0.0 0.0 -0.0 0.0 7.0 25.0",
      `g1=${[[7n, 2n], [-7n, 2n], [7n, -2n], [-7n, -2n]].map(([a, b]) => divFloor(a, b).toString()).join(" ")}`,
      `g2=${[[6n, 2n], [-8n, 2n], [1n, 3n], [-1n, 3n]].map(([a, b]) => divFloor(a, b).toString()).join(" ")}`,
      `g3=${divFloor(9223372036854775807n, 2n).toString()} ${divFloor(-9223372036854775808n, 2n).toString()}`,
      "i1=0 1 1 -1 -1",
      "i2=-1074 -1022 1023 1023",
      "n1=false false false",
      "n2=true true true true true",
      "",
    ];
    assert.deepEqual(out.split("\n"), expected);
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

// ------------------------------------------------------------ complex --
//
// std/complex is the numeric stack's complex rows' scalar surface: the
// value structs, the operator traits, conjugate/magnitude/argument, Eq
// and the polar pair. The suite driver holds every law in code (the
// four-product identity products, Smith's branch both ways, the NaN
// refusal, the signed-zero conjugate, the polar round trip, both rows);
// this leg runs it once and judges it by the suite's exit status, with
// the leak census and the empty failure report pinned beside it.
gatedDescribe("std/complex", () => {
  it("holds the value structs' laws, leak-free (complex_api.rho)", async () => {
    const run = await suiteDriver("complex_api.rho");
    assert.equal(run.rc, 0, `the complex suite failed:\n${run.stdout}`);
    assert.equal(run.live, 0, "__rho_live_objects() must be 0 after main()");
    assert.equal(run.stdout, "\n", "a green suite's report is the empty string");
  });

  // The specials driver holds the laws the integer-corner values cannot
  // reach: NaN poisoning through every operator, the ±inf components'
  // walk through the four-product form and Smith's branch, the scaling
  // bands the module doc commits to, the signed zeros, the unordered
  // equality, the argument's atan2 corners, and the Complex64 band.
  // Judged by the suite's exit status like the basic driver above; the
  // both-build-axes run (default and features = []) lives beside the
  // twins' own in tools/std-tests-portable.test.mjs.
  it("holds the special-value laws, leak-free (complex_specials.rho)", async () => {
    const run = await suiteDriver("complex_specials.rho");
    assert.equal(run.rc, 0, `the complex specials suite failed:\n${run.stdout}`);
    assert.equal(run.live, 0, "__rho_live_objects() must be 0 after main()");
    assert.equal(run.stdout, "\n", "a green suite's report is the empty string");
  });
});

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
      // text: the whole-string twin — prec ignored (no six-character cut
      // under the default spec), the width in CODE POINTS (the emoji is
      // one, so 7 chars over width 12 pad 5 spaces), zero-flag strings
      // pad with spaces, width 0 passes whole.
      "[glyphs!]",
      "[     héllo 😀]",
      "[héllo 😀     ]",
      "[    +5]",
      "[abc]",
      // decimalToF64: the correctly-rounded seam — every spelling is the
      // shortest form of the double nearest the decimal (the leg's
      // oracles: Number("9007199254740993") is the tie's even round-down,
      // the denormal pair lands apart, below half an ulp of the smallest
      // subnormal rounds to zero, overflow inf, signed zeros keep sign).
      "9007199254740992.0",
      "2.225073858507201e-308",
      "2.2250738585072014e-308",
      "1e23",
      "5e-324",
      "0.0",
      "inf",
      "inf",
      "-0.0",
      "-0.0",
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
    let src = 'import "std/fmt";\n\nfn main() -> i32 {\n';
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
        const grid = buildToFixedGrid(makeRandom(20261218));
    let src = 'import "std/fmt";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of grid) {
      src += `  let mut s = fmt.spec();\n  s.prec = ${p};\n  println(fmt.f64(${argOf(x)}, s));\n`;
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
        const grid = buildToFixedGrid(makeRandom(20261218));
    let src = 'import "std/fmt";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of grid) {
      src += `  println(fmt.fixed(${argOf(x)}, ${p}));\n`;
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

    let src = 'import "std/fmt";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of cases) {
      src += `  let mut s = fmt.spec();\n  s.prec = ${p};\n  println(fmt.f64Exp(${argOf(x)}, s));\n`;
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


