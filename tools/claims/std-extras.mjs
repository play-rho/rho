// The newer unit laws: decimal/decimal (the money fixed-point), the one
// mutability law, graphics/linalg, collections/lru, std/log and xml/xml.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const stdExtras = [
  // ---- decimal/decimal: the money fixed-point ----
  // The unit's own laws end to end: the money law (0.1 + 0.2 == 0.3
  // exactly, the infix spelling riding impl Eq's value equality), the
  // string round-trip fixed point at the i128 edge spelling, the total
  // overflow law (saturation at the sign's edge, the zero-divisor edges,
  // fraction digits paying toward zero before the bound), the two
  // rounding modes at the exact ties, and the strict parse's positioned
  // refusals. Each probe compiles through the real pipeline and ends
  // leak-free; the exact-answer grids live in tools/std-tests-fmt-parse.test.mjs's
  // JS BigInt twin.
  ["decimal/money-laws-leakfree", "STDDEP " + `import "decimal/decimal";

fn main() -> i32 {
  let a = decimal.fromString("0.1").0;
  let b = decimal.fromString("0.2").0;
  let c = decimal.fromString("0.3").0;
  if a + b != c { return 1; }
  println(decimal.toDecimalString(a + b));
  let d = decimal.fromString("-17014118346046923173168730371588410.5727").0;
  let back = decimal.fromString(decimal.toDecimalString(d)).0;
  if back != d { return 2; }
  println(decimal.toDecimalString(d));
  if decimal.fromString("1.0").0 != decimal.fromString("1.00").0 { return 3; }
  println(decimal.compare(decimal.fromString("1.0").0, decimal.fromString("1.00").0));
  if decimal.toF64(decimal.fromString("0.1").0) != 0.1 { return 4; }
  println(decimal.toF64(decimal.fromString("-12.75").0));
  0
}
`, "0.3\n-17014118346046923173168730371588410.5727\n0\n-12.75\n", 0],
  ["decimal/overflow-law-leakfree", "STDDEP " + `import "decimal/decimal";

fn main() -> i32 {
  let mx = decimal.fromString("170141183460469231731687303715884105727").0;
  let one = decimal.fromI64(1);
  println(decimal.toDecimalString(decimal.add(mx, one)));
  println(decimal.toDecimalString(decimal.sub(one, mx)));
  println(decimal.toDecimalString(decimal.add(decimal.fromString("860000000000000000000000000000000000.00").0, decimal.fromString("860000000000000000000000000000000000.00").0)));
  println(decimal.toDecimalString(decimal.div(mx, decimal.fromI64(0), 2, decimal.Round.HalfAway)));
  println(decimal.toDecimalString(decimal.div(decimal.fromI64(0), decimal.fromI64(0), 2, decimal.Round.HalfAway)));
  println(decimal.toDecimalString(decimal.mul(decimal.fromString("1.000000000000000001").0, decimal.fromString("3.000000000000000002").0)));
  0
}
`, "170141183460469231731687303715884105727\n-170141183460469231731687303715884105726\n1720000000000000000000000000000000000.0\n170141183460469231731687303715884105727\n0.00\n3.000000000000000005\n", 0],
  ["decimal/rounding-modes-leakfree", "STDDEP " + `import "decimal/decimal";

fn main() -> i32 {
  let h = decimal.Round.HalfAway;
  let e = decimal.Round.Banker;
  println(decimal.toDecimalString(decimal.div(decimal.fromI64(1), decimal.fromI64(8), 2, h)));
  println(decimal.toDecimalString(decimal.div(decimal.fromI64(1), decimal.fromI64(8), 2, e)));
  println(decimal.toDecimalString(decimal.quantize(decimal.fromString("2.5").0, 0, e)));
  println(decimal.toDecimalString(decimal.quantize(decimal.fromString("3.5").0, 0, e)));
  println(decimal.toDecimalString(decimal.quantize(decimal.fromString("1.005").0, 2, h)));
  println(decimal.toDecimalString(decimal.trunc(decimal.fromString("-1.9").0)));
  println(decimal.toDecimalString(decimal.round(decimal.fromString("-0.5").0, h)));
  0
}
`, "0.13\n0.12\n2\n4\n1.01\n-1\n-1\n", 0],
  ["decimal/parse-refusals-leakfree", "STDDEP " + `import "decimal/decimal";

fn main() -> i32 {
  let e1 = decimal.fromString("12x3").1.unwrap();
  println("\${e1.msg}@\${e1.pos}");
  let e2 = decimal.fromString("0.1234567890123456789").1.unwrap();
  println("\${e2.msg}@\${e2.pos}");
  let e3 = decimal.fromString("200000000000000000000000000000000000000").1.unwrap();
  println("\${e3.msg}@\${e3.pos}");
  let e4 = decimal.fromString("-.5").1.unwrap();
  println("\${e4.msg}@\${e4.pos}");
  println(decimal.toDecimalString(decimal.fromString("+007.250").0));
  0
}
`, "unexpected character@2\ntoo many fraction digits@20\nvalue out of range@38\nexpected a digit@1\n7.250\n", 0],

  // ---- the one mutability law ----
  // A builtin mutator is a write through the binding: a `let` root refuses
  // with the mut-self voice naming the method, the same program on a `let
  // mut` root compiles and runs. Readers (`get`, `len`, `keys`, the `for`
  // snapshot) stay free on `let`, and a parameter the body writes through
  // spells `mut xs: T` — the caller may hand it a `let` binding, because
  // the write through the shared object is what the parameter's `mut`
  // declares. Each probe compiles and runs leak-free.
  ["mut/push-let-refused", 'fn main() -> i32 {\n  let xs = Array.new[i32]();\n  xs.push(1);\n  return 0;\n}\n', "DIAG", { message: "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut xs'" }],
  ["mut/push-mut-runs", 'fn main() -> i32 {\n  let mut xs = Array.new[i32]();\n  xs.push(41);\n  xs.push(1);\n  return xs.pop() * 10 + xs.len();\n}\n', "", 11],
  ["mut/index-write-let-refused", 'fn main() -> i32 {\n  let xs = [0];\n  xs[0] = 5;\n  return 0;\n}\n', "DIAG", { message: "receiver of an index write must be a mutable place: 'xs' is immutable, and an index write ('xs[i] = v') writes through the caller's object — change its declaration to 'let mut xs'" }],
  ["mut/map-set-let-refused", 'fn main() -> i32 {\n  let m = Map.new[i32, i32]();\n  m.set(1, 2);\n  return 0;\n}\n', "DIAG", { message: "receiver of a mut call must be a mutable place: 'm' is immutable, and 'set' writes through the caller's object — change its declaration to 'let mut m'" }],
  ["mut/set-add-let-refused", 'fn main() -> i32 {\n  let s = Set.new[i32]();\n  s.add(1);\n  return 0;\n}\n', "DIAG", { message: "receiver of a mut call must be a mutable place: 's' is immutable, and 'add' writes through the caller's object — change its declaration to 'let mut s'" }],
  ["mut/bytes-push-let-refused", 'fn main() -> i32 {\n  let b = Bytes.new();\n  b.push(9);\n  return 0;\n}\n', "DIAG", { message: "receiver of a mut call must be a mutable place: 'b' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut b'" }],
  ["mut/mut-param-caller-let-ok", 'fn fill(mut xs: Array[i32], v: i32) -> i32 {\n  xs[0] = v;\n  return xs.get(0);\n}\nfn main() -> i32 {\n  let xs = [0];\n  return fill(xs, 7) + xs.get(0);\n}\n', "", 14],
  ["mut/for-mut-and-readers-let-ok", 'fn build() -> Map[string, i32] {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  return m;\n}\nfn main() -> i32 {\n  let rows = [[0], [0]];\n  let m = build();\n  let mut read = 0;\n  for (k, v) in m {\n    read += v + k.len();\n  }\n  for mut r in rows {\n    r.set(0, 9);\n  }\n  return read * 10 + rows.get(0).get(0) + m.get("a").unwrapOr(0);\n}\n', "", 30],

  // The lint command's voice, through the same pipeline: a WARN-RUN probe
  // compiles with the lint voice on and pins exactly one warning of the
  // named code, whose message carries the fragment, while the program still
  // compiles, runs to its answer and leaks nothing.
  ["lint/missing-doc-warns",
    'pub fn area(w: i32, h: i32) -> i32 { w * h }\nfn main() -> i32 { 0 }\n',
    "WARN-RUN",
    { code: "W0207", message: "carries no doc paragraph", want: 0 }],
  ["lint/manual-index-loop-warns",
    'fn main() -> i32 {\n  let xs: Array[i32] = [3, 1, 4];\n  let mut total = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    total += xs[i];\n    i += 1;\n  }\n  total\n}\n',
    "WARN-RUN",
    { code: "W0209", message: "paces the loop by hand", want: 8 }],
  // ---- graphics/linalg ----
  // The unit compiled as a real multi-file program through the std scope:
  // the acceptance loop's zero-allocation claim (the checksum pins the
  // walk bit-for-bit; the leak check pins the flatness), the exact
  // algebraic inverse's identity law, the quaternion sandwich's exact
  // laws, and the ray-hit table.
  ["linalg/transform-loop-zeroalloc", "STDDEP " + `import "graphics/linalg";
import "std/math";

fn main() -> i32 {
  let rotZ = linalg.mat4FromEulerXYZ(0.0, 0.0, math.pi() / 2.0);
  let m64 = rotZ * linalg.mat4Translate(1.0, 2.0, 3.0);
  let m = linalg.Mat4[f32] {
    m00: m64.m00 as f32, m10: m64.m10 as f32, m20: m64.m20 as f32, m30: m64.m30 as f32,
    m01: m64.m01 as f32, m11: m64.m11 as f32, m21: m64.m21 as f32, m31: m64.m31 as f32,
    m02: m64.m02 as f32, m12: m64.m12 as f32, m22: m64.m22 as f32, m32: m64.m32 as f32,
    m03: m64.m03 as f32, m13: m64.m13 as f32, m23: m64.m23 as f32, m33: m64.m33 as f32,
  };
  let n = 100000;
  let mut pts: Array[f32] = Array.new(n * 3, fn(i: i32) -> f32 {
    ((i % 7) - 3) as f32 * 0.5
  });
  let mut i = 0;
  let mut sum = 0.0;
  while i + 3 <= n * 3 {
    let v = linalg.Vec3[f32] { x: pts[i], y: pts[i + 1], z: pts[i + 2] };
    let t = m.mulPoint3(v);
    pts[i] = t.x;
    pts[i + 1] = t.y;
    pts[i + 2] = t.z;
    sum += t.x as f64;
    sum += t.y as f64;
    sum += t.z as f64;
    i += 3;
  }
  println("loop=\${sum} first=\${pts[0]} \${pts[1]} \${pts[2]} last=\${pts[n * 3 - 3]} \${pts[n * 3 - 2]} \${pts[n * 3 - 1]}");
  0
}
`, "loop=199999.5 first=-1.0 -0.5 2.5 last=-3.5 2.0 1.5\n", 0],
  ["linalg/inverse-identity-bits", "STDDEP " + `import "graphics/linalg";

fn main() -> i32 {
  let m3 = linalg.mat3Scaling(2.0, 4.0, 8.0);
  let i3 = m3.inverseOr(linalg.mat3Identity[f64]());
  if ((i3 * m3) == linalg.mat3Identity[f64]()) != true { return 1; }
  if ((m3 * i3) == linalg.mat3Identity[f64]()) != true { return 2; }
  let row = linalg.Mat3[f64] {
    m00: 1.0, m10: 2.0, m20: 3.0,
    m01: 2.0, m11: 4.0, m21: 6.0,
    m02: 0.5, m12: 1.0, m22: 1.5,
  };
  if row.det() != 0.0 { return 3; }
  if row.inverseOr(m3).m00 != 2.0 { return 4; }
  let t4 = linalg.mat4Translate(2.0, 4.0, 6.0);
  let i4 = t4.inverseOr(linalg.mat4Identity[f64]());
  if ((i4 * t4) == linalg.mat4Identity[f64]()) != true { return 5; }
  if i4.m03 != -2.0 { return 6; }
  let sing = linalg.Mat4[f64] {
    m00: 1.0, m10: 0.0, m20: 0.0, m30: 0.0,
    m01: 0.0, m11: 1.0, m21: 0.0, m31: 0.0,
    m02: 1.0, m12: 2.0, m22: 3.0, m32: 0.0,
    m03: 2.0, m13: 4.0, m23: 6.0, m33: 0.0,
  };
  if sing.det() != 0.0 { return 7; }
  if sing.inverseOr(t4).m03 != 2.0 { return 8; }
  0
}
`, "", 0],
  ["linalg/quat-sandwich-exact", "STDDEP " + `import "graphics/linalg";

fn main() -> i32 {
  let id = linalg.quatIdentity[f64]();
  let p = linalg.Vec3[f64] { x: 1.0, y: -2.0, z: 3.5 };
  let same = id.rotate(p);
  if same.x != 1.0 || same.y != -2.0 || same.z != 3.5 { return 1; }
  // The double cover: -q rotates like q.
  let q = linalg.Quat[f64] { x: 0.5, y: -0.5, z: 0.5, w: 0.5 };
  let a = q.rotate(p);
  let b = (-q).rotate(p);
  if a.x != b.x || a.y != b.y || a.z != b.z { return 2; }
  // The conjugate applied twice is the identity, and q * q^-1 is exactly
  // the identity quaternion for the unit q.
  let cc = q.conjugate().conjugate();
  if cc.x != q.x || cc.w != q.w { return 3; }
  let inv = q.inverseOr(id);
  let unit = q * inv;
  if unit.x != 0.0 || unit.y != 0.0 || unit.z != 0.0 { return 4; }
  if unit.w != 1.0 { return 5; }
  // Hamilton composition applies the right operand first: (q1 * q2).rotate(p)
  // equals q1.rotate(q2.rotate(p)) for these exact halves.
  let q1 = linalg.Quat[f64] { x: 0.5, y: 0.5, z: 0.5, w: 0.5 };
  let q2 = linalg.Quat[f64] { x: -0.5, y: 0.5, z: -0.5, w: 0.5 };
  let lhs = (q1 * q2).rotate(p);
  let rhs = q1.rotate(q2.rotate(p));
  if lhs.x != rhs.x || lhs.y != rhs.y || lhs.z != rhs.z { return 6; }
  // slerp endpoints are bit-exact through the flip law.
  let s0 = id.slerp(q2, 0.0);
  if s0.x != id.x || s0.w != id.w { return 7; }
  let s1 = id.slerp(-q2, 1.0);
  if s1.x != q2.x || s1.w != q2.w { return 8; }
  0
}
`, "", 0],
  ["linalg/ray-hit-table", "STDDEP " + `import "graphics/linalg";

fn main() -> i32 {
  let box3 = linalg.Aabb[f64] {
    min: linalg.Vec3[f64] { x: -1.0, y: -1.0, z: -1.0 },
    max: linalg.Vec3[f64] { x: 1.0, y: 1.0, z: 1.0 },
  };
  let ray = linalg.Ray[f64] {
    origin: linalg.Vec3[f64] { x: 0.0, y: 0.0, z: 5.0 },
    dir: linalg.Vec3[f64] { x: 0.0, y: 0.0, z: -1.0 },
  };
  match linalg.aabbRayHit(ray, box3) {
    Option.Some(t) => {
      if t != 4.0 { return 1; }
    },
    Option.None => { return 2; },
  }
  let side = linalg.Ray[f64] {
    origin: linalg.Vec3[f64] { x: 5.0, y: 0.0, z: 5.0 },
    dir: linalg.Vec3[f64] { x: 0.0, y: 0.0, z: -1.0 },
  };
  match linalg.aabbRayHit(side, box3) {
    Option.None => {},
    Option.Some(_) => { return 3; },
  }
  let inside = linalg.Ray[f64] {
    origin: linalg.Vec3[f64] { x: 0.0, y: 0.0, z: 0.0 },
    dir: linalg.Vec3[f64] { x: 1.0, y: 0.0, z: 0.0 },
  };
  match linalg.aabbRayHit(inside, box3) {
    Option.Some(t) => {
      if t != 0.0 { return 4; }
    },
    Option.None => { return 5; },
  }
  let sph = linalg.Sphere[f64] { center: linalg.Vec3[f64] { x: 0.0, y: 0.0, z: 0.0 }, radius: 2.0 };
  match linalg.sphereRayHit(ray, sph) {
    Option.Some(t) => {
      if t != 3.0 { return 6; }
    },
    Option.None => { return 7; },
  }
  match linalg.sphereRayHit(inside, sph) {
    Option.Some(t) => {
      if t != 2.0 { return 8; }
    },
    Option.None => { return 9; },
  }
  let miss = linalg.Ray[f64] {
    origin: linalg.Vec3[f64] { x: 0.0, y: 5.0, z: 5.0 },
    dir: linalg.Vec3[f64] { x: 0.0, y: 0.0, z: -1.0 },
  };
  match linalg.sphereRayHit(miss, sph) {
    Option.None => {},
    Option.Some(_) => { return 10; },
  }
  if linalg.sphereContains(sph, linalg.Vec3[f64] { x: 2.0, y: 0.0, z: 0.0 }) != true { return 11; }
  if linalg.sphereContains(sph, linalg.Vec3[f64] { x: 2.5, y: 0.0, z: 0.0 }) != false { return 12; }
  let un = linalg.aabbUnion(box3, linalg.Aabb[f64] {
    min: linalg.Vec3[f64] { x: 0.0, y: -3.0, z: 0.0 },
    max: linalg.Vec3[f64] { x: 3.0, y: 2.0, z: 4.0 },
  });
  if un.min.x != -1.0 || un.min.y != -3.0 || un.max.z != 4.0 { return 13; }
  0
}
`, "", 0],

  // Structural Map/Set keys: the composite-key law through the real
  // pipeline. Each probe compiles the synthesized per-type walks (hash, eq,
  // clone) and runs the table operations; the leak check after every run is
  // the live-object law (the staged clones and eq closures all die once).

  // A struct key: insert, hit, member-distinguished miss, overwrite, remove,
  // iterate; then the mutation law — the caller's object changed after the
  // insert leaves the entry findable under its old content.
  ["keys/struct-key-law", 'struct P {\n  x: i32,\n  y: i32,\n}\nfn main() -> i32 {\n  let mut m: Map[P, i32] = Map.new();\n  m.set(P { x: 1, y: 2 }, 10);\n  m.set(P { x: 3, y: 4 }, 20);\n  m.set(P { x: 1, y: 2 }, 11);\n  let hit = m.getOr(P { x: 1, y: 2 }, -1);\n  let miss = m.getOr(P { x: 1, y: 3 }, -1);\n  let mate = m.getOr(P { x: 3, y: 4 }, -1);\n  let had = m.remove(P { x: 1, y: 2 });\n  let mut walked = 0;\n  for kv in m {\n    walked += kv.1;\n  }\n  if hit != 11 || miss != -1 || mate != 20 || !had {\n    return 1;\n  }\n  if walked != 20 || m.len() != 1 {\n    return 2;\n  }\n  let mut p = P { x: 5, y: 6 };\n  m.set(p, 7);\n  p.x = 99;\n  if m.getOr(P { x: 5, y: 6 }, -1) != 7 {\n    return 3;\n  }\n  if m.getOr(p, -1) != -1 {\n    return 4;\n  }\n  0\n}\n', "", 0],

  // Tuple, enum (payload and fieldless variants), Option and Result keys on
  // one map family, wide-value tables included: the probe mixes narrow and
  // i64 values so the composite ops run on both slot layouts.
  ["keys/tuple-enum-option-keys", 'enum Shape {\n  Pt(i32, i32),\n  Ring(i32),\n  Unit,\n}\nfn main() -> i32 {\n  let mut t: Map[(i32, string), i32] = Map.new();\n  t.set((1, "a"), 10);\n  t.set((2, "b"), 20);\n  let tHit = t.getOr((1, "a"), -1);\n  let tMiss = t.getOr((1, "b"), -1);\n  let tHad = t.remove((1, "a"));\n  let mut e: Map[Shape, i32] = Map.new();\n  e.set(Shape.Pt(1, 2), 1);\n  e.set(Shape.Ring(9), 2);\n  e.set(Shape.Unit, 3);\n  let eSum = e.getOr(Shape.Pt(1, 2), 0) + e.getOr(Shape.Ring(9), 0) + e.getOr(Shape.Unit, 0) + e.getOr(Shape.Pt(2, 1), 0) + e.getOr(Shape.Ring(2), 0);\n  let mut o: Map[Option[i32], i32] = Map.new();\n  o.set(Option.None, 1);\n  o.set(Option.Some(5), 2);\n  let oSum = o.getOr(Option.None, 0) + o.getOr(Option.Some(5), 0) + o.getOr(Option.Some(6), 0);\n  let mut w: Map[(i32, i32), i64] = Map.new();\n  w.set((7, 8), 30i64);\n  let wHit = w.getOr((7, 8), 0i64) == 30i64 && w.remove((7, 8));\n  if tHit != 10 || tMiss != -1 || !tHad {\n    return 1;\n  }\n  if eSum != 6 || oSum != 3 || !wHit {\n    return 2;\n  }\n  0\n}\n', "", 0],

  // A Bytes member copies deep: the stored key keeps its pre-mutation
  // content, and the mutated content no longer matches.
  ["keys/bytes-member-deep-copy", 'struct Tag {\n  name: string,\n  blob: Bytes,\n}\nfn main() -> i32 {\n  let mut m: Map[Tag, i32] = Map.new();\n  let mut b = Bytes.new();\n  b.push(1);\n  b.push(2);\n  m.set(Tag { name: "x", blob: b }, 7);\n  b.push(3);\n  let mut probe = Bytes.new();\n  probe.push(1);\n  probe.push(2);\n  let kept = m.getOr(Tag { name: "x", blob: probe }, -1);\n  let stale = m.getOr(Tag { name: "x", blob: b }, -1);\n  if kept == 7 && stale == -1 {\n    0\n  } else {\n    1\n  }\n}\n', "", 0],

  // A value struct keys member-wise: set, getOr, whole-pair and flat pair
  // iteration, remove, and a deduping set. The group boxes into the
  // equivalent tuple at every operation, so the caller's members mutated
  // after insertion miss exactly like a heap struct's do.
  ["keys/value-struct-key", 'value struct V {\n  x: i32,\n  y: i32,\n}\nfn main() -> i32 {\n  let mut m: Map[V, i32] = Map.new();\n  let mut v = V { x: 1, y: 2 };\n  m.set(v, 5);\n  v.x = 77;\n  let got = m.getOr(V { x: 1, y: 2 }, -1);\n  let stale = m.getOr(v, -1);\n  let mut walked = 0;\n  for kv in m {\n    walked += kv.0.x + kv.0.y + kv.1;\n  }\n  let mut flat = 0;\n  for (k, val) in m {\n    flat += k.x + k.y + val;\n  }\n  let had = m.remove(V { x: 1, y: 2 });\n  let mut s: Set[V] = Set.new();\n  s.add(V { x: 1, y: 1 });\n  s.add(V { x: 1, y: 1 });\n  if got != 5 || stale != -1 || walked != 8 || flat != 8 || !had || s.len() != 1 {\n    return 1;\n  }\n  0\n}\n', "", 0],

  // Map and set literals spell composite keys through the same staging.
  ["keys/composite-literals", 'struct P {\n  x: i32,\n  y: i32,\n}\nenum E {\n  A,\n  B(i32),\n}\nfn main() -> i32 {\n  let m: Map[P, i32] = { P { x: 1, y: 2 }: 10, P { x: 3, y: 4 }: 20 };\n  let s: Set[E] = { E.A, E.B(1), E.B(1) };\n  let v = m.getOr(P { x: 3, y: 4 }, 0);\n  if v == 20 && s.len() == 2 && m.len() == 2 {\n    0\n  } else {\n    1\n  }\n}\n', "", 0],
  // ---- collections/lru: the caches ----
  // The LRU laws through the real pipeline: a get re-stamps (so the third
  // put evicts the oldest USE, not the oldest insert), pairs is eviction
  // order victim first, peek/has record no use. Leak-free.
  ["lru/lru-laws-leakfree", "STDDEP " + `import "collections/lru";

fn main() -> i32 {
  let mut c = lru.newLru(2, 0);
  c.put("a", 1);
  c.put("b", 2);
  if c.get("a").unwrapOr(0 - 1) != 1 { return 1; }
  c.put("cc", 3);
  if c.has("b") { return 2; }
  if !c.has("a") { return 3; }
  let ps = c.pairs();
  if ps.len() != 2 { return 4; }
  if ps[0].0 != "a" || ps[0].1 != 1 { return 5; }
  if ps[1].0 != "cc" || ps[1].1 != 3 { return 6; }
  // peek and has recorded no use: "a" still carries the oldest stamp.
  let mut c2 = lru.newLru(2, 0);
  c2.put("a", 1);
  c2.put("b", 2);
  let _ = c2.peek("a");
  let _ = c2.has("a");
  c2.put("cc", 3);
  if c2.has("a") { return 7; }
  if !c2.has("b") { return 8; }
  0
}
`, "", 0],
  // The LFU victim law: hits first, older stamp breaking ties; a replace
  // counts as a use; a fresh entry never falls to its own put.
  ["lru/lfu-victim-law-leakfree", "STDDEP " + `import "collections/lru";

fn main() -> i32 {
  let mut c = lru.newLfu(2, 0);
  c.put("x", 1);
  c.put("y", 2);
  let _ = c.get("x");
  c.put("z", 3);
  // x sat at two uses, y at one: y evicts even though x is older.
  if c.has("y") { return 1; }
  if !c.has("x") || !c.has("z") { return 2; }
  // The tie-break: two entries at one use each, the older stamp evicts.
  let mut c2 = lru.newLfu(2, 0);
  c2.put("p", 1);
  c2.put("q", 2);
  c2.put("r", 3);
  if c2.has("p") || !c2.has("q") { return 3; }
  // A replace counts as a use: m was got once and then replaced (hits 3),
  // n sits at one — n is the next victim, pairs' first slot.
  let mut c3 = lru.newLfu(2, 0);
  c3.put("m", 1);
  c3.put("n", 2);
  let _ = c3.get("m");
  c3.put("m", 9);
  let ps = c3.pairs();
  if ps[0].0 != "n" { return 4; }
  if c3.peek("m").unwrapOr(0 - 1) != 9 { return 5; }
  0
}
`, "", 0],
  // The degenerate cap law: cap 0 and a negative cap hold nothing, answer
  // None everywhere, and never spin the eviction loop.
  ["lru/cap-zero-law-leakfree", "STDDEP " + `import "collections/lru";

fn main() -> i32 {
  let mut c = lru.newLru(0, 0);
  c.put("v", 1);
  if c.len() != 0 { return 1; }
  if !c.get("v").isNone() { return 2; }
  if c.pairs().len() != 0 { return 3; }
  let mut f = lru.newLfu(0 - 3, 0);
  f.put("v", 1);
  f.put("w", 2);
  if f.len() != 0 { return 4; }
  if !f.get("w").isNone() { return 5; }
  println("deg ok");
  0
}
`, "deg ok\n", 0],

  // ---- std/log: levels and the pluggable sink ----
  // The level and gate law table over a rho sink: the rank and name
  // tables, the case-insensitive parse, the default gate at Info, a gate
  // move, and the counters keeping passed and gated writes apart.
  ["log/levels-and-gate-leakfree", "STDDEP " + `import "std/log";

fn main() -> i32 {
  if log.levelRank(log.Level.Trace) != 0 { return 1; }
  if log.levelRank(log.Level.Error) != 4 { return 2; }
  if log.levelName(log.Level.Warn) != "warn" { return 3; }
  match log.levelParse("WARN") {
    Option.Some(l) => {
      if l != log.Level.Warn { return 4; }
    },
    Option.None => { return 5; },
  }
  if !log.levelParse("verbose").isNone() { return 6; }
  if log.levelOf(9) != log.Level.Error { return 7; }
  if log.levelOf(0 - 3) != log.Level.Trace { return 8; }
  let mut seen = "";
  let mut lg = log.newLogger();
  lg.setSink(fn(level: i32, msg: string) -> unit {
    seen += "[\${level}] \${msg};";
  });
  lg.debug("d");
  lg.info("i");
  lg.warn("w");
  if seen != "[2] i;[3] w;" { return 9; }
  if lg.calls() != 2 || lg.gated() != 1 { return 10; }
  lg.setGate(log.Level.Error);
  lg.info("stopped");
  if lg.calls() != 2 || lg.gated() != 2 { return 11; }
  if !lg.atLevel(log.Level.Error) { return 12; }
  if lg.atLevel(log.Level.Warn) { return 13; }
  lg.clearCounts();
  if lg.calls() != 0 || lg.gated() != 0 { return 14; }
  println(log.levelName(lg.gate()));
  0
}
`, "error\n", 0],
  // The host sink through the ABI: the probe host's line collector (the
  // runner's rho_log group) receives exactly the lines that pass the
  // gate, rank first — and the gated writes never reach it.
  ["log/host-sink-through-abi", "STDDEP " + `import "std/log";

fn main() -> i32 {
  let mut lg = log.newHostLogger();
  lg.debug("quiet");
  lg.warn("warm");
  lg.error("boom");
  lg.setGate(log.Level.Error);
  lg.warn("stopped");
  if lg.calls() != 2 || lg.gated() != 2 { return 1; }
  0
}
`, "L3 warm\nL4 boom\n", 0],
  // std/log's tree-shaking law, the shape one namespace over from
  // std/securerandom: a module whose extern names rho_log but never calls
  // it instantiates with an EMPTY import object.
  ["log/uncalled-host-no-import", 'extern "rho_log" fn logWriteHost(level: i32, msg: string);\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { ns: "rho_log", env: {}, expectImports: [], want: undefined }],
  // Calling the extern names the import: the section carries exactly the
  // (namespace, qualified field) pair the unit's declaration produces.
  ["log/called-names-import", 'extern "rho_log" fn logWriteHost(level: i32, msg: string);\nfn main() -> i32 {\n  logWriteHost(3, "warm");\n  logWriteHost(4, "boom");\n  0\n}\n',
    "EXTERN-RUN", { ns: "rho_log", env: { logWriteHost: () => {} }, want: 0, expectImports: ["rho_log.logWriteHost", "wasi_snapshot_preview1.proc_exit"] }],

  // ---- xml/xml: the lenient tokenizer ----
  // The happy path: the whole construct set in one pass, positions as
  // character indices, references riding raw, zero recoveries.
  ["xml/happy-path-leakfree", "STDDEP " + `import "xml/xml";

fn main() -> i32 {
  let mut t = xml.overStr("<p>Hi &amp; bye</p><!-- note --><![CDATA[x]]><!DOCTYPE d><br/><?pi go?>");
  let mut opens = 0;
  let mut closes = 0;
  let mut texts = 0;
  let mut others = 0;
  let mut firstText = "";
  while let Option.Some(tok) = t.next() {
    match tok {
      xml.Tok.Open(p, name, attrs, sc) => {
        opens += 1;
        if opens == 1 && (p != 0 || name != "p" || attrs.len() != 0 || sc) { return 1; }
      },
      xml.Tok.Close(p, name) => {
        closes += 1;
        if p != 15 || name != "p" { return 2; }
      },
      xml.Tok.Text(p, s) => {
        texts += 1;
        if p == 3 { firstText = s; }
      },
      _ => { others += 1; },
    }
  }
  if t.recoveries().len() != 0 { return 3; }
  if opens != 2 { return 4; }
  if closes != 1 { return 5; }
  if texts != 1 { return 6; }
  if others != 5 { return 7; }
  if firstText != "Hi &amp; bye" { return 8; }
  println(firstText);
  0
}
`, "Hi &amp; bye\n", 0],
  // The hostile law: truncation at EVERY position of a construct-complete
  // document and a single-hostile-character corruption at EVERY position
  // never trap; every recovery is positioned inside the input that named
  // it; a clean document recovers nothing.
  ["xml/hostile-never-traps-leakfree", "STDDEP " + `import "std/text";
import "xml/xml";

fn sweep(src: string) -> i32 {
  let mut t = xml.overStr(src);
  let mut ok = 0;
  while let Option.Some(_) = t.next() {
    ok += 1;
  }
  if ok < 1 { return -1; }
  for r in t.recoveries() {
    if r.pos < 0 || r.pos > src.len() { return -2; }
  }
  t.recoveries().len()
}

fn main() -> i32 {
  let doc = "<r a=\\"1\\" b='2'>t &amp; u &amp;<!-- c --><![CDATA[x]]><!DOCTYPE d><?pi p?></r>";
  let mut recPrefices = 0;
  let mut t = 1;
  while t <= doc.len() {
    let r = sweep(text.substring(doc, 0, t));
    if r < 0 { return 1; }
    if r > 0 { recPrefices += 1; }
    t += 1;
  }
  if recPrefices == 0 { return 2; }
  let mut hostile: Array[char] = Array.new();
  hostile.push('&');
  hostile.push('<');
  hostile.push('"');
  let mut h = 0;
  while h < hostile.len() {
    let mut i = 0;
    while i < doc.len() {
      let cs = doc.chars();
      let mut bad = "";
      let mut k = 0;
      while k < doc.len() {
        if k == i {
          bad += "\${hostile[h]}";
        } else {
          bad += "\${cs[k]}";
        }
        k += 1;
      }
      let r = sweep(bad);
      if r < 0 { return 3; }
      i += 1;
    }
    h += 1;
  }
  0
}
`, "", 0],
  // The deep-nesting law: 10,000 nested tags ride one flat loop — the
  // stream completes with exact counts, nothing recurses, nothing traps.
  ["xml/deep-nesting-leakfree", "STDDEP " + `import "std/text";
import "xml/xml";

fn main() -> i32 {
  let deep = text.repeat("<a>", 10000) + text.repeat("</a>", 10000);
  let mut t = xml.overStr(deep);
  let mut opens = 0;
  let mut closes = 0;
  while let Option.Some(tok) = t.next() {
    if let xml.Tok.Open(_, _, _, _) = tok {
      opens += 1;
    }
    if let xml.Tok.Close(_, _) = tok {
      closes += 1;
    }
  }
  if opens != 10000 { return 1; }
  if closes != 10000 { return 2; }
  if t.recoveries().len() != 0 { return 3; }
  let lts = text.repeat("<", 10000);
  let mut t2 = xml.overStr(lts);
  let mut toks = 0;
  while let Option.Some(_) = t2.next() {
    toks += 1;
  }
  if toks != 2 { return 4; }
  if t2.recoveries().len() != 0 { return 5; }
  println("deep ok");
  0
}
`, "deep ok\n", 0],

];

