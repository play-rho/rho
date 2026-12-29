// The wasm numeric instruction laws: float intrinsics and bit casts,
// the checked arithmetic surface at width, u32/u64, the narrowing and
// widening conversions, and the literal typing laws.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const numeric = [
  // ---- float intrinsics & bit casts: the wasm instruction laws ----
  // sqrt is correctly rounded (sqrt(2.25) = 1.5, bits 0x3FF8...). Sqrt of a
  // negative is an ARITHMETIC NaN, and the wasm spec leaves its payload and
  // sign to the hardware: x86's sqrtsd answers the negative default QNaN
  // (0xFFF8_0000_0000_0000), ARM's fsqrt the canonical one (0x7FF8...) —
  // the release gate's first x86_64-linux runner run red this probe (run
  // 51948942760's gate, fmath/sqrt-and-canonical-nan) because the exact
  // bits are NOT a wasm guarantee. The portable law the probe pins: the
  // answer is a NaN (isNaN holds), its bits carry the NaN exponent shape
  // (the top two bits never read zero through toBits), and the bits
  // round-trip never touches a bit.
  ["fmath/sqrt-and-nan-law", 'fn main() -> i64 {\n  let a = 2.25.sqrt().toBits();\n  let nan = (-1.0).sqrt();\n  let round = f64.fromBits(9223372036854775807i64).toBits();\n  return (if a != 4609434218613702656i64 { 1i64 } else { 0i64 })\n    + (if nan.isNaN() { 0i64 } else { 10i64 })\n    + (if (nan.toBits() >> 62) == 0i64 { 10i64 } else { 0i64 })\n    + (if round == 9223372036854775807i64 { 0i64 } else { 100i64 });\n}\n', "", 0n],
  // min/max NaN propagation (either side) and the wasm zero law:
  // min(+0,-0) = -0 (bits 0x8000... = i64 MIN), max(+0,-0) = +0.
  ["fmath/min-max-zero-nan-law", 'fn main() -> i32 {\n  let pz = 0.0;\n  let nz = -0.0;\n  if pz.min(nz).toBits() != -9223372036854775807i64 - 1 {\n    return 1;\n  }\n  if pz.max(nz).toBits() != 0i64 {\n    return 2;\n  }\n  let nan = 0.0 / 0.0;\n  let m = nan.min(2.5);\n  let mx = 2.5.max(nan);\n  if m == m || mx == mx {\n    return 3;\n  }\n  0\n}\n', "", 0],
  // nearest is round-half-to-even (2.5 -> 2, 3.5 -> 4, -2.5 -> -2 — NOT
  // Math.round), -0.5 -> -0 with the sign kept; abs clears only the sign bit
  // (abs(-0) = +0); floor rounds toward -inf.
  ["fmath/nearest-ties-even", 'fn main() -> i32 {\n  let a = 2.5.nearest() as i32;\n  let b = 3.5.nearest() as i32;\n  let c = -2.5.nearest() as i32;\n  if a * 1000 + b * 100 + c * 10 != 2380 {\n    return 1;\n  }\n  if (-0.5).nearest().toBits() != -9223372036854775807i64 - 1 {\n    return 2;\n  }\n  if (-0.0).abs().toBits() != 0i64 {\n    return 3;\n  }\n  if (-1.5).floor() != -2.0 {\n    return 4;\n  }\n  0\n}\n', "", 0],
  // The f32 narrower path: subnormals and the full i32 range survive the bits
  // round-trip exactly, and f32 min carries the same zero law.
  // Classification: the IEEE categories via the four bool methods. NaN fails
  // every comparison; the infinities are their own category (isNormal false);
  // \u00b10 and subnormals fail isNormal; every other finite value passes.
  ["fclass/f64-edges", 'fn main() -> i64 {\n  let nan = 0.0 / 0.0;\n  let inf = 1.0 / 0.0;\n  let ninf = -1.0 / 0.0;\n  let nz = -0.0;\n  let sub = f64.fromBits(1i64);\n  let one = 1.0;\n  return (if nan.isNaN() { 1i64 } else { 0i64 })\n    + (if nan.isFinite() { 10i64 } else { 0i64 })\n    + (if inf.isInfinite() { 100i64 } else { 0i64 })\n    + (if ninf.isInfinite() { 1000i64 } else { 0i64 })\n    + (if ninf.isNormal() { 10000i64 } else { 0i64 })\n    + (if sub.isNormal() { 100000i64 } else { 0i64 })\n    + (if sub.isFinite() { 1000000i64 } else { 0i64 })\n    + (if nz.isNormal() { 10000000i64 } else { 0i64 })\n    + (if nz.isFinite() { 100000000i64 } else { 0i64 })\n    + (if one.isNormal() { 1000000000i64 } else { 0i64 });\n}\n', "", 1101001101],
  ["fclass/f32-edges", 'fn main() -> i32 {\n  let nan = 0.0f32 / 0.0f32;\n  let inf = 1.0f32 / 0.0f32;\n  let sub = f32.fromBits(1i32);\n  let big = f32.fromBits(2139095039i32);\n  return (if nan.isNaN() { 1 } else { 0 })\n    + (if nan.isInfinite() { 10 } else { 0 })\n    + (if inf.isInfinite() { 100 } else { 0 })\n    + (if inf.isFinite() { 1000 } else { 0 })\n    + (if sub.isNormal() { 10000 } else { 0 })\n    + (if sub.isFinite() { 100000 } else { 0 })\n    + (if big.isNormal() { 1000000 } else { 0 });\n}\n', "", 1100101],
  // Checked arithmetic (the std/checked unit, compiled as a real multi-file
  // project through compileProject + the on-disk import resolver): the
  // driver sums 22 boundary flags — 1 = every call answered the documented
  // Option (None on i32/i64 MAX+1, MIN-1, MIN*-1, MIN/-1 and the zero
  // divisors; Some of the exact result everywhere else, including
  // MIN % -1 == Some(0)) — so the only green values are all-ones. The
  // wrap= line pins the wrapping ops to the two wrap points plus the
  // exact wrap-back results (MIN, MAX, MIN*-1 == MIN, and the 64-bit
  // pairs hold), and sat= pins every saturating op to the documented
  // edge (true = clamped/satisfied as documented). sat-mid=/sat-low=/
  // wrap-mid= pin the in-range twins (the mathematical result passes
  // through untouched) and the remaining corners: MIN-1 and MAX--1 clamp
  // to floor/ceiling, MAX^2 clamps, MIN*-1 stays MIN at both widths, and
  // MIN+MIN wraps to 0.
  ["checked/i32-edges", "PROJECT checked", "i32=1111111111,1111 i64=11111111\nwrap=-2147483648,2147483647,-2,true,true,true,true\nsat=true,true,true,true,true,true,true,true,true\nsat-mid=3,-3,-12,3,-3,-12\nsat-low=-2147483648,2147483647,9223372036854775807\nwrap-mid=5,-2147483648,true,true\n", 0],
  ["checked/i64-some", "PROJECT checked", "i32=1111111111,1111 i64=11111111\nwrap=-2147483648,2147483647,-2,true,true,true,true\nsat=true,true,true,true,true,true,true,true,true\nsat-mid=3,-3,-12,3,-3,-12\nsat-low=-2147483648,2147483647,9223372036854775807\nwrap-mid=5,-2147483648,true,true\n", 0],

  // The integer bit intrinsics and unsigned views (one probe per intrinsic
  // per width): each runs through the real pipeline and returns the exact
  // wasm-level answer, leak-free. The laws the doc tables pin — rotate and
  // shift counts masked by the width, clz/ctz answering the width for zero,
  // the unsigned div/rem reading both operands as bit patterns — carry the
  // dedicated law probes at the end of the group.
  ["bits/i32-rotl", 'fn main() -> i32 { return (-2147483647i32).rotl(1); }\n', "", 3],
  ["bits/i32-rotr", 'fn main() -> i32 { return (-2147483647i32).rotr(1); }\n', "", -1073741824],
  ["bits/i32-clz", 'fn main() -> i32 { return 1i32.clz(); }\n', "", 31],
  ["bits/i32-ctz", 'fn main() -> i32 { return (-2147483648i32).ctz(); }\n', "", 31],
  ["bits/i32-popcount", 'fn main() -> i32 { return (-1i32).popcount(); }\n', "", 32],
  ["bits/i32-byteswap", 'fn main() -> i32 { return 0x12345678i32.byteswap(); }\n', "", 2018915346],
  ["bits/i32-udiv", 'fn main() -> i32 { return ((0 - 1) as u32 / 2u32) as i32; }\n', "", 2147483647],
  ["bits/i32-urem", 'fn main() -> i32 { return ((0 - 1) as u32 % 10u32) as i32; }\n', "", 5],
  ["bits/i32-shr_u", 'fn main() -> i32 { return ((-2147483648i32) as u32 >> 31) as i32; }\n', "", 1],
  ["bits/i64-rotl", 'fn main() -> i64 { return (-9223372036854775807i64 - 1).rotl(1); }\n', "", 1],
  ["bits/i64-rotr", 'fn main() -> i64 { return (-9223372036854775807i64 - 1).rotr(1); }\n', "", 4611686018427387904],
  ["bits/i64-clz", 'fn main() -> i64 { return 1i64.clz(); }\n', "", 63],
  ["bits/i64-ctz", 'fn main() -> i64 { return (-9223372036854775807i64 - 1).ctz(); }\n', "", 63],
  ["bits/i64-popcount", 'fn main() -> i64 { return (-1i64).popcount(); }\n', "", 64],
  ["bits/i64-byteswap", 'fn main() -> i64 { return 0x0001020304050607i64.byteswap(); }\n', "", 506097522914230528],
  ["bits/i64-udiv", 'fn main() -> i64 { return ((-1i64) as u64 / 2u64) as i64; }\n', "", 9223372036854775807n],
  ["bits/i64-urem", 'fn main() -> i64 { return ((-1i64) as u64 % 10u64) as i64; }\n', "", 5],
  ["bits/i64-shr_u", 'fn main() -> i64 { return ((-9223372036854775807i64 - 1) as u64 >> 63) as i64; }\n', "", 1],
  // The count-masking law (wasm masks rotate and shift counts by the width —
  // x.shr_u(32) IS x, never 0) and the negative-count residue, both widths.
  ["bits/i32-count-mask", 'fn main() -> i32 {\n  let x = 0x12345678i32;\n  if x.rotl(32) != x { return 1; }\n  if x.rotr(32) != x { return 2; }\n  if (x as u32 >> 32) as i32 != x { return 3; }\n  if x.rotl(33) != x.rotl(1) { return 4; }\n  if (x as u32 >> 33) as i32 != (x as u32 >> 1) as i32 { return 5; }\n  if x.rotl(0 - 1) != x.rotl(31) { return 6; }\n  if (x as u32 >> (0 - 1)) as i32 != (x as u32 >> 31) as i32 { return 7; }\n  return 0;\n}\n', "", 0],
  ["bits/i64-count-mask", 'fn main() -> i64 {\n  let x = 0x123456789abcdefi64;\n  if x.rotl(64) != x { return 1; }\n  if x.rotr(64) != x { return 2; }\n  if (x as u64 >> 64) as i64 != x { return 3; }\n  if x.rotl(65) != x.rotl(1) { return 4; }\n  if (x as u64 >> 65) as i64 != (x as u64 >> 1) as i64 { return 5; }\n  if x.rotl(0 - 1i64) != x.rotl(63) { return 6; }\n  if (x as u64 >> (0 - 1i64)) as i64 != (x as u64 >> 63) as i64 { return 7; }\n  return 0;\n}\n', "", 0],
  // The zero laws (clz/ctz answer the width, popcount answers 0) and the
  // byteswap involution, both widths in one probe.
  ["bits/zero-and-involution", 'fn main() -> i32 {\n  if 0i32.clz() != 32 { return 1; }\n  if 0i32.ctz() != 32 { return 2; }\n  if 0i32.popcount() != 0 { return 3; }\n  if 0i64.clz() != 64 { return 4; }\n  if 0i64.ctz() != 64 { return 5; }\n  if 0i64.popcount() != 0 { return 6; }\n  if 0x12345678i32.byteswap().byteswap() != 0x12345678i32 { return 7; }\n  if 0x0001020304050607i64.byteswap().byteswap() != 0x0001020304050607i64 { return 8; }\n  return 0;\n}\n', "", 0],
  // The unsigned word types' wrap laws: u32/u64 arithmetic wraps modulo the
  // width (all ones + 1 is 0), the word prints and hex-specs as its
  // UNSIGNED decimal, and the u64 boundary word spells its maximum
  // directly.
  ["u32/wrap-and-fmt", 'fn main() -> i32 {\n  let mut x: u32 = 4294967295u32;\n  x += 1;\n  if x != 0 { return 1; }\n  let mut y: u32 = 2147483647u32;\n  y += 1u32;\n  if y != 2147483648u32 { return 2; }\n  print("${y}");\n  print(" ");\n  print("${(4294967295u32):x}");\n  return 0;\n}\n', "2147483648 ffffffff", 0],
  ["u64/wrap-and-fmt", 'fn main() -> i32 {\n  let mut x: u64 = 18446744073709551615u64;\n  x += 1;\n  if x != 0 { return 1; }\n  print("${18446744073709551615u64}");\n  print(" ");\n  print("${(0 - 1i64) as u64}");\n  print(" ");\n  print("${(18446744073709551615u64):x}");\n  return 0;\n}\n', "18446744073709551615 18446744073709551615 ffffffffffffffff", 0],
  ["u64/crossings", 'fn main() -> i32 {\n  let a: u64 = 18446744073709551615u64;\n  if (a / 3u64) != 6148914691236517205u64 { return 1; }\n  if (a % 7u64) != 1u64 { return 2; }\n  if (a >> 60) != 15u64 { return 3; }\n  if !(a > 1u64) { return 4; }\n  let f: f64 = a as f64;\n  if f != 18446744073709551616.0 { return 5; }\n  let low: u32 = a as u32;\n  if low != 4294967295u32 { return 6; }\n  let n: i32 = 0 - 5;\n  if (n as u64) != 18446744073709551611u64 { return 7; }\n  if (a as i64) != 0 - 1i64 { return 8; }\n  return 0;\n}\n', "", 0],
  // The constant f32 add computes the EXACT f32 result: the literals adapt
  // to the f32 annotation, and whether the add folds at compile time or the
  // hardware answers it, the word is the f32-rounded sum. The pair is
  // chosen so the wrong rounding is visible in the last bit: evaluating the
  // sum in f64 doubles and rounding once answers 0x4058CCCD (1079194419),
  // while the f32 law — round each operand, add, round to f32, resolving
  // the exact tie ties-to-even — answers 0x4058CCCC (1079194420). A red
  // means a constant fold computed the word in the wrong precision (the
  // fold's constVal must read f32 consts through Math.fround).
  ["f32/fold-exact-word", 'fn main() -> i32 {\n  let s: f32 = 1.1 + 2.2;\n  let bits = s.toBits();\n  let mut b: i64 = bits as i64;\n  if bits < 0 {\n    b += 4294967296;\n  }\n  if b != 1079194420 {\n    return 1;\n  }\n  return 0;\n}\n', "", 0],
  // The narrow types (u16/i8/i16) live in i32 locals and reduce every
  // result to their own width: the unsigned pair masks, the signed pair
  // sign-extends — wrap, negation and shift included.
  ["narrow/wrap-law", 'fn main() -> i32 {\n  let mut a: u16 = 65535u16;\n  a += 1;\n  if a != 0 { return 1; }\n  let mut b: i8 = 127i8;\n  b += 1;\n  if b != -128i8 { return 2; }\n  let mut c: i16 = 32767i16;\n  c += 1;\n  if c != -32768i16 { return 3; }\n  let d: i8 = -128i8;\n  if -d != -128i8 { return 4; }\n  return 0;\n}\n', "", 0],
  ["narrow/shift-and-sign", 'fn main() -> i32 {\n  let s: i8 = 0 - 1i8;\n  if (s >> 1) != -1i8 { return 1; }\n  let t: i16 = -32768i16;\n  if (t >> 8) != -128i16 { return 2; }\n  let u: u16 = 32768u16;\n  if (u >> 8) != 128u16 { return 3; }\n  if !(u > 0u16) { return 4; }\n  return 0;\n}\n', "", 0],
  ["narrow/converts", 'fn main() -> i32 {\n  let s: i8 = 0 - 1i8;\n  if (s as byte) != 255 { return 1; }\n  if (s as i64) != 0 - 1i64 { return 2; }\n  if (s as f64) != -1.0 { return 3; }\n  let w: u16 = 40000u16;\n  if (w as i16) != -25536i16 { return 4; }\n  let n: i16 = 0 - 1i16;\n  if (n as u16) != 65535u16 { return 5; }\n  if (n as i64) != 0 - 1i64 { return 6; }\n  let big: u16 = 65535u16;\n  if (big as i64) != 65535i64 { return 7; }\n  return 0;\n}\n', "", 0],
  // The widening lattice: the lossless edges ride implicitly (u16 -> i32,
  // u32 -> i64, byte -> u16, i8 -> i16 -> i32), and the same-width
  // crossings refuse — i32 with u32, i32 into u64 — naming the explicit
  // `as` law.
  ["widen/narrow-edges", 'fn widenU16(v: u16) -> i32 {\n  v\n}\nfn widenU32(v: u32) -> i64 {\n  v\n}\nfn widenByte(v: byte) -> u16 {\n  v\n}\nfn widenI8(v: i8) -> i64 {\n  v\n}\nfn main() -> i32 {\n  if widenU16(65535u16) != 65535 { return 1; }\n  if widenU32(4294967295u32) != 4294967295i64 { return 2; }\n  if widenByte(255) != 255u16 { return 3; }\n  if widenI8(-1i8) != 0 - 1i64 { return 4; }\n  let mixed: i64 = 200byte + 100u16 + 5u32;\n  if mixed != 305i64 { return 5; }\n  return 0;\n}\n', "", 0],
  ["widen/i32-u32-reject", 'fn main() -> i32 {\n  let a: i32 = 5;\n  let b: u32 = 6u32;\n  let c = a + b;\n  return c;\n}\n', "DIAG", { message: "mismatched operand types for '+': 'i32' and 'u32'" }],
  ["widen/i32-u64-reject", 'fn main() -> i32 {\n  let n: i32 = 5;\n  let u: u64 = n;\n  return 0;\n}\n', "DIAG", { message: "expected 'u64', found 'i32'" }],
  // Hex literals range-check like decimals under every type: the signed
  // widths check their signed domain (0xFF does not fit i8, 0x7F does),
  // the unsigned widths have no bit-pattern window (the full u64 pattern
  // spells directly).
  ["lit/u64-max-spells", 'fn main() -> i32 {\n  let u: u64 = 18446744073709551615u64;\n  let h: u64 = 0xFFFFFFFFFFFFFFFFu64;\n  if u != h { return 1; }\n  print("${u}");\n  return 0;\n}\n', "18446744073709551615", 0],
  ["lit/hex-i8-range-reject", 'fn main() -> i32 {\n  let x: i8 = 0xFFi8;\n  return x;\n}\n', "DIAG", { message: "integer literal 0xFFi8 is out of range for i8 (-128..127)" }],
  ["lit/hex-i8-fits", 'fn main() -> i32 {\n  let x: i8 = 0x7Fi8;\n  return x;\n}\n', "", 127],
  // The unsigned word types order their bit patterns with the plain
  // operators (one wasm comparison instruction each): both operands read
  // as bit patterns, so -1 is ABOVE zero and MIN is above MAX — the two
  // answers the signed operators get backwards, both widths. The
  // three-way -1/0/1 form spells through the same comparisons (the Cmp
  // sign convention), and the retired u-methods are the pointed error
  // naming the unsigned word.
  ["bits/unsigned-order", 'fn cmp3u32(a: i32, b: i32) -> i32 {\n  let ua = a as u32;\n  let ub = b as u32;\n  if ua < ub { 0 - 1 } else if ua > ub { 1 } else { 0 }\n}\nfn cmp3u64(a: i64, b: i64) -> i32 {\n  let ua = a as u64;\n  let ub = b as u64;\n  if ua < ub { 0 - 1 } else if ua > ub { 1 } else { 0 }\n}\nfn main() -> i32 {\n  let m = 0 - 1;\n  let mu = m as u32;\n  if mu < 0u32 { return 1; }\n  if !(mu > 0u32) { return 2; }\n  if !(mu <= (m as u32)) { return 3; }\n  if !(mu >= (m as u32)) { return 4; }\n  if cmp3u32(m, 0) != 1 { return 5; }\n  if cmp3u32(0, m) != 0 - 1 { return 6; }\n  if cmp3u32(m, m) != 0 { return 7; }\n  if ((-2147483648i32) as u32 > 1u32) == false { return 8; }\n  let m64 = -1i64;\n  let w64 = m64 as u64;\n  if w64 < 0u64 { return 9; }\n  if !(w64 > 0u64) { return 10; }\n  if cmp3u64(m64, 0i64) != 1 { return 11; }\n  if cmp3u64(-9223372036854775807i64 - 1, 9223372036854775807i64) != 1 { return 12; }\n  if !(cmp3u64(-9223372036854775807i64 - 1, m64) <= 0) { return 13; }\n  return 0;\n}\n', "", 0],
  // x.ult(y) and the whole u-family are retired: the pointed refusal names
  // the unsigned word type the operator now lives on (u32 for the i32
  // width, u64 for the i64 one), never a bare no-method line.
  ["lint/retired-unsigned-ult", 'fn main() -> i32 { let x = (0 - 1).ult(0); return 0; }\n', "DIAG", { message: "type 'i32' has no method 'ult' — the unsigned method family retired with the unsigned types: the unsigned order is '<' on u32 (or u64) — cast the words with 'as' first" }],
  // graphics/image (the unit compiled as a real multi-file project): every
  // probe drives std/tests/image_api.rho — the differential PNG fixtures
  // (real zlib streams, one row per filter, every color type, multi-IDAT),
  // the hand-built defilter fixtures and the Paeth known answer, the
  // round-trip and PPM laws, every operation's exact output, and the
  // positioned error class of every failure path. Each pin also requires
  // the driver to end at zero live objects (__rho_live_objects() == 0),
  // so a decode, an encode or an op that leaks goes red here as well.
];

