// The typed SIMD surface's claims: the six lane-typed family primitives
// (F32x4, I32x4, F64x2, I64x2, I16x8, I8x16) whose TYPE carries the family —
// the associated splat constructors (`F32x4.splat(x)`), the per-family
// builtin operators (`a * b + c` lowering to the same 0xFD instructions the
// raw spelling emits), the bare method names (`lane`, `withLane`, `select`,
// the signedness-suffixed compares and narrow extracts), the conversions as
// the RESULT family's associated functions with the two-source narrow law,
// the bitcast bridges (`bits()` / `asXxx()` — pure typing, no instruction),
// and the Array/Bytes/Slice windows answering family types.
//
// Every arithmetic pin here is hand-computed and stated in the probe's
// comment; the default build carries the surface, and every probe ends at
// zero live objects (a family value never allocates, like its raw twin).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const simdtyped = [
  // The headline chain: splat -> a * b + c -> extract. 1.5 * 2.5 + 0.5 =
  // 3.75 + 0.5 = 4.25, exactly representable in f32, so all four lanes pin
  // the same exact value through the operator chain (the lowering is the
  // f32x4Mul + f32x4Add pair the raw spelling emits).
  ["typed/f32x4-opchain", `fn main() -> i32 {
  let a = F32x4.splat(1.5);
  let b = F32x4.splat(2.5);
  let c = F32x4.splat(0.5);
  let r = a * b + c;
  if r.lane(0) == 4.25 && r.lane(1) == 4.25 && r.lane(2) == 4.25 && r.lane(3) == 4.25 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The float div law: per-lane IEEE division, the one family carry-divide —
  // 1.0 / 4.0 = 0.25 exact; 1.0 / 0.0 = +infinity; -1.0 / 0.0 = -infinity.
  // The integer families refuse `/` (pinned below); the float law is IEEE's,
  // never a refusal.
  ["typed/f32x4-div-law", `fn main() -> i32 {
  let q = F32x4.splat(1.0) / F32x4.splat(4.0);
  let pinf = F32x4.splat(1.0) / F32x4.splat(0.0);
  let ninf = F32x4.splat(-1.0) / F32x4.splat(0.0);
  if q.lane(0) == 0.25 && pinf.lane(0) > 1000000.0 && ninf.lane(0) < -1000000.0 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The shift signedness law: `>>` is the ARITHMETIC shift (i32x4ShrS) — a
  // negative lane sign-extends (-8 >> 1 = -4) — and `shrU` is the method
  // spelling of the logical one (-8 as 0xFFFFFFF8 >> 1 = 0x7FFFFFFC =
  // 2147483644). The count is an i32 operand wrapping modulo the lane width,
  // exactly the scalar shifts' own law.
  ["typed/i32x4-shift-signedness", `fn main() -> i32 {
  let v = I32x4.splat(-8);
  let arith = v >> 1;
  let logic = v.shrU(1);
  let pos = I32x4.splat(32) << 2;
  if arith.lane(0) == -4 && logic.lane(0) == 2147483644 && pos.lane(3) == 128 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The wide integer family: wrapping lane arithmetic at i64 width and the
  // i64 lane extract — 3 * 3 + 3 = 12 per lane, the answer read as the i64
  // the family's lanes are.
  ["typed/i64x2-ops", `fn main() -> i64 {
  let v = I64x2.splat(3);
  let w = v * v + v;
  return w.lane(0);
}
`, "", 12n],

  // The narrow byte family wraps at 8 bits where the wide families wrap at
  // 32/64: 127 + 1 wraps to -128 (bit 0x80) — laneU zero-extends the byte
  // (128), laneS reads two's complement (-128); 0 - 1 wraps to 255/-1. The
  // family carries + - and both shifts, no lane multiply and no bit ops
  // (the refusals pin those).
  ["typed/i8x16-wrap-extract", `fn main() -> i32 {
  let s = I8x16.splat(127) + I8x16.splat(1);
  let d = I8x16.splat(0) - I8x16.splat(1);
  if s.laneU(0) == 128 && s.laneS(0) == -128 && d.laneU(5) == 255 && d.laneS(5) == -1 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The narrow halfword family: wrapping add (30000 + 30000 = 60000 mod
  // 65536 — laneU reads 60000, laneS reads the same word as -5536) beside
  // the SATURATING pair the wide families lack: addSatS clamps the signed
  // overflow at 32767, addSatU treats the lanes unsigned (0xFFFF + 1 clamps
  // at 65535), subSatS floors -30000 - 30000 at -32768.
  ["typed/i16x8-wrap-and-sat", `fn main() -> i32 {
  let a = I16x8.splat(30000);
  let s = a + a;
  let sat = a.addSatS(a);
  let satu = I16x8.splat(-1).addSatU(I16x8.splat(1));
  let subs = I16x8.splat(-30000).subSatS(a);
  if s.laneU(0) == 60000 && s.laneS(0) == -5536 && sat.laneS(0) == 32767 && satu.laneU(0) == 65535 && subs.laneS(0) == -32768 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The narrow extracts' signedness law on both narrow families: the byte
  // 0xFE (splat takes the i32's low 8 bits) reads -2 through laneS and 254
  // through laneU; the halfword 0xFFFE reads -2 and 65534 the same way.
  ["typed/narrow-extract-signedness", `fn main() -> i32 {
  let b = I8x16.splat(254);
  let h = I16x8.splat(65534);
  if b.laneS(2) == -2 && b.laneU(2) == 254 && h.laneS(3) == -2 && h.laneU(3) == 65534 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The conversions: family-named associated functions on the RESULT family
  // (the direction rides the name). convertI32x4S round-trips through
  // truncSatF32x4S (7 -> 7.0 -> 7); truncSat saturates the out-of-range
  // f32 2^31 (exactly representable) at i32's max; convertLowI32x4S widens
  // the low i32x4 half into f64x2 lanes (5 -> 5.0); convertI32x4U reads the
  // word unsigned (-1 -> 4294967295.0, pinned > 4e9).
  ["typed/conversions", `fn main() -> i32 {
  let iv = I32x4.splat(7);
  let fv = F32x4.convertI32x4S(iv);
  let back = I32x4.truncSatF32x4S(fv);
  let sat = I32x4.truncSatF32x4S(F32x4.splat(2147483648.0));
  let wide = F64x2.convertLowI32x4S(I32x4.splat(5));
  let up = F32x4.convertI32x4U(I32x4.splat(-1));
  if back.lane(0) == 7 && sat.lane(0) == 2147483647 && wide.lane(0) == 5.0 && wide.lane(1) == 5.0 && up.lane(0) > 4000000000.0 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The two-source narrow law: the result's LOW half narrows the first
  // argument's lanes, the HIGH half the second's — 100s fill lanes 0..3,
  // 200s fill lanes 4..7 (signed saturating at i16 width, far from the
  // bound here).
  ["typed/narrow-two-source", `fn main() -> i32 {
  let n = I16x8.narrowI32x4S(I32x4.splat(100), I32x4.splat(200));
  if n.laneS(0) == 100 && n.laneS(3) == 100 && n.laneS(4) == 200 && n.laneS(7) == 200 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The bitcast bridges' bit identity: bits() on a family value answers the
  // raw V128 (no instruction), asXxx() re-types it. 1.5f32 is 0x3FC00000 =
  // 1069547520 — the i32 word read, the little-endian byte lanes (0, 0,
  // 192, 63), the round-trip back to 1.5, and a bridge chain through i64x2
  // (bits().asI64x2().bits()) all read the same bits.
  ["typed/bitcast-bridge-identity", `fn main() -> i32 {
  let raw = F32x4.splat(1.5).bits();
  let word = raw.asI32x4().lane(0);
  let bytes = raw.asI8x16();
  let back = raw.asF32x4().lane(0);
  let through = raw.asI64x2().bits().asF32x4().lane(0);
  if word == 1069547520 && bytes.laneU(0) == 0 && bytes.laneU(1) == 0 && bytes.laneU(2) == 192 && bytes.laneU(3) == 63 && back == 1.5 && through == 1.5 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The compare masks stay methods (rho's `==` answers bool, a mask is not
  // one) and `select` pins all three operands to the receiver's family: the
  // mask is all-ones where the compare holds (-1 through the i32 lane) and
  // select answers the RECEIVER where the mask bits are set, the argument
  // where they are clear — lane0 (5 > 3) keeps the receiver's 5, lanes 1..3
  // take the argument's 9.
  ["typed/compare-mask-select", `fn main() -> i32 {
  let v = I32x4.splat(1).withLane(0, 5);
  let m = v.gtS(I32x4.splat(3));
  let picked = v.select(I32x4.splat(9), m);
  if m.lane(0) == -1 && m.lane(1) == 0 && picked.lane(0) == 5 && picked.lane(1) == 9 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The float family's method set: the signedness-free compares (lt/ge/eq/ne
  // — no S/U suffix where the integer families need one), the IEEE min/max,
  // sqrt, abs, and the rounding family with nearest's round-half-even law
  // (2.5 -> 2.0). A float mask is the all-ones / all-zeros BIT pattern, so
  // the pin reads it through the bits bridge into i32 lanes (-1 / 0) — the
  // f32 lane read of those bits would be the NaN the exponent bits spell.
  ["typed/float-mask-and-math", `fn main() -> i32 {
  let one = F32x4.splat(1.0);
  let two = F32x4.splat(2.0);
  if one.lt(two).bits().asI32x4().lane(0) == -1
    && two.ge(one).bits().asI32x4().lane(1) == -1
    && one.eq(one).bits().asI32x4().lane(2) == -1
    && one.ne(two).bits().asI32x4().lane(3) == -1
    && one.min(two).lane(0) == 1.0
    && two.max(one).lane(0) == 2.0
    && F32x4.splat(4.0).sqrt().lane(0) == 2.0
    && F32x4.splat(-3.0).abs().lane(0) == 3.0
    && F32x4.splat(1.25).ceil().lane(0) == 2.0
    && F32x4.splat(1.75).floor().lane(0) == 1.0
    && F32x4.splat(2.5).nearest().lane(0) == 2.0
  {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The lane-immediate replace: withLane writes one lane, every other lane
  // keeps the splat's value — i32x4 [1,1,7,1], i64x2 [3,9], f32x4 [0.5, 0.5,
  // 0.5, 4.5].
  ["typed/withlane-replace", `fn main() -> i64 {
  let a = I32x4.splat(1).withLane(2, 7);
  let b = I64x2.splat(3).withLane(1, 9);
  let c = F32x4.splat(0.5).withLane(3, 4.5);
  if a.lane(0) == 1 && a.lane(1) == 1 && a.lane(2) == 7 && a.lane(3) == 1 && c.lane(2) == 0.5 && c.lane(3) == 4.5 {
    return b.lane(0) + b.lane(1);
  }
  return 1;
}
`, "", 12n],

  // The dot product (two same-family sources) and the extends: the i16x8
  // dot pairs lanes into i32 — every lane of splat(2) times splat(3) sums
  // 2*3 + 2*3 = 12; the byte -3 extends to the halfword -3 signed
  // (extendLow's and extendHigh's halves agree on a splat) and 253 zero-
  // extended.
  ["typed/dot-and-extends", `fn main() -> i32 {
  let d = I32x4.dotI16x8S(I16x8.splat(2), I16x8.splat(3));
  let b = I8x16.splat(-3);
  let lo = I16x8.extendLowI8x16S(b);
  let lou = I16x8.extendLowI8x16U(b);
  let hi = I16x8.extendHighI8x16S(b);
  if d.lane(0) == 12 && d.lane(3) == 12 && lo.laneS(7) == -3 && lou.laneU(0) == 253 && hi.laneS(0) == -3 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The array windows answer family types: a load's value carries the
  // family, so the bare operators and methods ride the window result with
  // no bits() bridge — the f32 window doubles itself back through the
  // typed store (lane 3: 4.0 + 4.0 = 8.0), the i32 window reads lane 1
  // (20), the f64 window lane 1 (2.5).
  ["typed/windows-array-family", `fn main() -> i32 {
  let mut fs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 4 {
    fs.push((i + 1) as f32);
    i += 1;
  }
  fs.storeF32x4(0, fs.loadF32x4(0) + fs.loadF32x4(0));
  let mut is: Array[i32] = Array.new();
  is.push(10);
  is.push(20);
  is.push(30);
  is.push(40);
  let mut ds: Array[f64] = Array.new();
  ds.push(1.5);
  ds.push(2.5);
  if fs.get(3) == 8.0 && is.loadI32x4(0).lane(1) == 20 && ds.loadF64x2(0).lane(1) == 2.5 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The Bytes windows: every family reinterprets the same sixteen bytes —
  // the i8x16 store of 65s fills byte lanes, the later i32x4 store at byte
  // index 4 rewrites the word lanes (16909060 = 0x01020304, one word per
  // lane), and each family's load reads its own view of the shared region
  // (laneU(3) keeps the byte 65 the i32 store did not touch).
  ["typed/windows-bytes-family", `fn main() -> i32 {
  let mut bs = Bytes.new();
  let mut i = 0;
  while i < 24 {
    bs.push(0);
    i += 1;
  }
  bs.storeI8x16(0, I8x16.splat(65));
  bs.storeI32x4(4, I32x4.splat(16909060));
  if bs.loadI8x16(0).laneU(3) == 65 && bs.loadI32x4(4).lane(0) == 16909060 {
    return 9;
  }
  return 1;
}
`, "", 9],

  // The slice-view windows: the element view carries its own window surface
  // beside the array's — a row view of a 2x4 f32 grid loads its four
  // elements as one F32x4 (view element index 0 = root elements 2..5:
  // 20.0 + 50.0 = 70.0) and the mutable view's typed store writes back into
  // the root the caller still reads (the whole-window store at index 0
  // fills view elements 0..3, root element 0 reads 9.0).
  ["typed/slice-view-window", `fn rowSum(xs: Array[f32], start: i32, end: i32) -> f32 {
  let view = xs[start..end];
  let w = view.loadF32x4(0);
  return w.lane(0) + w.lane(3);
}
fn rowWrite(xs: Array[f32]) -> f32 {
  let mut view = xs[0..4];
  view.storeF32x4(0, F32x4.splat(9.0));
  return xs.get(0);
}
fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push((i * 10) as f32);
    i += 1;
  }
  let read = rowSum(xs, 2, 6) as i32;
  if rowWrite(xs) != 9.0 {
    return 1;
  }
  return read + 70;
}
`, "", 140],

  // ---- the op-set refusals: the wasm SIMD set's honest shape, named ----
  // The narrow families shift and add without the bit ops: the lane-blind
  // `& | ^` are the wide integer families' spellings (the wasm set spells
  // no i16x8/i8x16 and/or/xor).
  ["typed/i16x8-bitop-reject", `fn main() -> i32 {
  let a = I16x8.splat(1);
  let b = I16x8.splat(2);
  let c = a & b;
  return c.laneS(0);
}
`, "DIAG", { message: "operator '&' is not defined for 'I16x8'" }],

  // i8x16 has no lane multiply either — the message names the whole set so
  // the cure is readable at the site.
  ["typed/i8x16-mul-reject", `fn main() -> i32 {
  let a = I8x16.splat(3);
  let c = a * a;
  return c.laneU(0);
}
`, "DIAG", { message: "operator '*' is not defined for 'I8x16'" }],

  // Nothing carries an integer lane divide or `%`: extract, divide as
  // scalars, re-pack is the spelled cure.
  ["typed/i32x4-div-reject", `fn main() -> i32 {
  let a = I32x4.splat(6);
  let b = I32x4.splat(2);
  let c = a / b;
  return c.lane(0);
}
`, "DIAG", { message: "operator '/' is not defined for 'I32x4'" }],

  // The integer families have no unary minus — the message names the splat
  // spelling of the zero-subtract idiom.
  ["typed/i32x4-neg-reject", `fn main() -> i32 {
  let a = I32x4.splat(6);
  let c = -a;
  return c.lane(0);
}
`, "DIAG", { message: "cannot negate 'I32x4'" }],

  // A SIMD operator's operands unify against the RECEIVER's family: the
  // mixed-family `+` is the ordinary type error naming both families, never
  // a silent reinterpret.
  ["typed/cross-family-op-reject", `fn main() -> i32 {
  let a = I32x4.splat(6);
  let f = F32x4.splat(2.0);
  let c = a + f;
  return c.lane(0);
}
`, "DIAG", { message: "a SIMD operator's operands are one family" }],

  // The method argument law answers the same way with the expected family
  // named first.
  ["typed/cross-family-method-reject", `fn main() -> i32 {
  let a = I32x4.splat(6);
  let f = F32x4.splat(2.0);
  let c = a.add(f);
  return c.lane(0);
}
`, "DIAG", { message: "expected 'I32x4', found 'F32x4'" }],

  // The lane index is a compile-time immediate within the family's lane
  // count: F32x4's lanes are 0..3, a runtime value or a 4 refuses at the
  // same message.
  ["typed/lane-index-reject", `fn main() -> i32 {
  let a = F32x4.splat(1.0);
  return a.lane(4) as i32;
}
`, "DIAG", { message: "needs a compile-time lane index literal in 0..3" }],

  // The window's element law: loadF32x4 is Array[f32]'s spelling — the
  // wrong element type refuses at the method's own name.
  ["typed/window-elem-reject", `fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(1);
  let w = xs.loadF32x4(0);
  return 0;
}
`, "DIAG", { message: "only defined on Array[f32], found 'Array[i32]'" }],
];
