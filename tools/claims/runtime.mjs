// The runtime contract around the language core: input, Map.getOr, the
// free-list reuse under the RC heap, self-tail-recursion elimination,
// and the legacy guards.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const runtime = [
  // ---- input ----
  ["io/read-line", 'fn main() -> i32 {\n  match readLine() {\n    Option.None => return 0,\n    Option.Some(s) => return s.len(),\n  }\n}\n', "", 0],

  ["match/or-pattern", 'enum E {\n  A(string),\n  B(string),\n  N\n}\nfn pick(e: E) -> string {\n  match e {\n    E.A(s) | E.B(s) => {\n      return s;\n    }\n    E.N => {\n      return "zz";\n    }\n  }\n}\nfn main() -> i32 {\n  let a = pick(E.A("ab"));\n  let b = pick(E.B("cdef"));\n  return a.len() * 10 + b.len() + pick(E.N).len() - 2;\n}\n', "", 24],
  ["match/or-shared-prefix-no-leak", 'enum E {\n  Pair(string, i32),\n  None2\n}\nfn main() -> i32 {\n  let mut total = 0;\n  let e1 = E.Pair("abcd", 2);\n  match e1 {\n    E.Pair(s, 1) | E.Pair(s, 2) => {\n      total += s.len() * 10;\n    }\n    E.Pair(_, _) => {\n      total += 7;\n    }\n    E.None2 => {}\n  }\n  let e2 = E.Pair("zz", 3);\n  match e2 {\n    E.Pair(s, 1) | E.Pair(s, 2) => {\n      total += s.len() * 10;\n    }\n    E.Pair(_, _) => {\n      total += 7;\n    }\n    E.None2 => {}\n  }\n  return total;\n}\n', "", 47],
  ["match/guard-fallthrough", 'fn f(n: i32) -> i32 {\n  match n {\n    x if x > 100 => {\n      return 1;\n    }\n    x if x > 10 => {\n      return 2;\n    }\n    _ => {\n      return 3;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(500) * 100 + f(50) * 10 + f(5);\n}\n', "", 123],
  ["match/guard-heap-binding", 'enum E {\n  S(string),\n  N\n}\nfn f(e: E) -> i32 {\n  match e {\n    E.S(s) if s.len() > 3 => {\n      return 100;\n    }\n    E.S(s) => {\n      return s.len();\n    }\n    E.N => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(E.S("abcdef")) * 10 + f(E.S("ab")) + f(E.N);\n}\n', "", 1002],
  ["match/struct-pattern", 'struct Point {\n  x: i32,\n  y: i32\n}\nfn f(p: Point) -> i32 {\n  match p {\n    Point { x, y: yy } => {\n      return x * 10 + yy;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(Point { x: 3, y: 7 });\n}\n', "", 37],
  ["match/range-pattern", 'fn f(n: i32) -> i32 {\n  match n {\n    1..=5 => {\n      return 1;\n    }\n    6..9 => {\n      return 2;\n    }\n    _ => {\n      return 3;\n    }\n  }\n}\nfn g(c: char) -> i32 {\n  match c {\n    \'a\'..=\'m\' => {\n      return 1;\n    }\n    _ => {\n      return 2;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(3) * 1000 + f(5) * 100 + f(6) * 10 + f(9) + f(20) - 3 + g(\'b\') - 1;\n}\n', "", 1123],
  ["match/float-nan-wildcard", 'fn f(v: f64) -> i32 {\n  match v {\n    1.5 => {\n      return 1;\n    }\n    -2.25 => {\n      return 2;\n    }\n    _ => {\n      return 3;\n    }\n  }\n}\nfn main() -> i32 {\n  let nan = 0.0 / 0.0;\n  return f(1.5) * 1000 + f(-2.25) * 100 + f(nan) * 10 + f(0.1);\n}\n', "", 1233],
  ["match/enum-struct-combo", 'struct Point {\n  x: i32,\n  y: i32\n}\nenum Shape {\n  Pt(Point),\n  Other\n}\nfn area(s: Shape) -> i32 {\n  match s {\n    Shape.Pt(Point { x, y }) => {\n      return x * y;\n    }\n    Shape.Other => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return area(Shape.Pt(Point { x: 4, y: 5 })) * 10 + area(Shape.Other);\n}\n', "", 200],

  ["trait/bound-static", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32,
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return 3 * self.r * self.r;
  }
}
struct Square {
  w: i32,
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn draw[T: Shape](s: T) -> i32 {
  return s.area();
}
fn main() -> i32 {
  let c: Circle = Circle {
    r: 2,
  };
  let s: Square = Square {
    w: 5,
  };
  return draw(c) + draw(s);
}
`, "", 37],
  ["trait/bound-generic-recursion", `trait Shape {
  fn area(self) -> i32;
}
struct Leaf {
  n: i32,
}
impl Shape for Leaf {
  fn area(self) -> i32 {
    return self.n;
  }
}
enum Tree[T] {
  Tip(T),
  Fork(Tree[T], Tree[T]),
}
fn total[T: Shape](t: Tree[T]) -> i32 {
  match t {
    Tree.Tip(x) => {
      return x.area();
    }
    Tree.Fork(a, b) => {
      return total(a) + total(b);
    }
  }
}
fn main() -> i32 {
  let t: Tree[Leaf] = Tree.Fork(Tree.Tip(Leaf {
    n: 4,
  }), Tree.Fork(Tree.Tip(Leaf {
    n: 5,
  }), Tree.Tip(Leaf {
    n: 6,
  })));
  return total(t);
}
`, "", 15],
  ["trait/bound-generic-impl", `trait Draw {
  fn draw(self) -> i32;
}
struct Dot {
  n: i32,
}
impl Draw for Dot {
  fn draw(self) -> i32 {
    return self.n;
  }
}
struct Wrap[T: Draw] {
  inner: T,
}
impl Draw for Wrap[T] {
  fn draw(self) -> i32 {
    return self.inner.draw() + 100;
  }
}
fn render[T: Draw](x: T) -> i32 {
  return x.draw();
}
fn main() -> i32 {
  let w: Wrap[Dot] = Wrap {
    inner: Dot {
      n: 7,
    },
  };
  return render(w);
}
`, "", 107],
  ["trait/bound-missing-impl", `trait Shape {
  fn area(self) -> i32;
}
fn draw[T: Shape](s: T) -> i32 {
  return s.area();
}
fn main() -> i32 {
  return draw(5);
}
`, "COMPILE-REJECT", 0],

  // A trait impl carries exactly the trait's requirements: an extra method
  // is refused at the impl (E0222), never registered on the type, and a
  // call site spelling it reads the ordinary no-method error (E0206). The
  // generic shape is the former checker crash — `instantiateGenericTraitMethod`
  // found the extra method in the impl template but no requirement
  // signature in the trait, and threw on the miss.
  ["trait/impl-extra-method-refused", `struct P {
  x: i32,
}
trait Eq2 {
  fn eq2(self, other: P) -> bool;
}
impl Eq2 for P {
  fn eq2(self, other: P) -> bool {
    return self.x == other.x;
  }
  fn extra(self) -> i32 {
    return self.x * 2;
  }
}
fn main() -> i32 {
  let p: P = P {
    x: 21,
  };
  println(p.extra());
  return 0;
}
`, "DIAG", { message: "method 'extra' is not a requirement of trait 'Eq2'; a trait impl carries exactly its trait's requirements ('eq2') — move 'extra' into an inherent 'impl P'" }],
  ["trait/impl-extra-method-generic-refused", `struct W[T] {
  v: T,
}
trait Tw {
  fn tw(self, other: W[i32]) -> bool;
}
impl Tw for W[T] {
  fn tw(self, other: W[i32]) -> bool {
    return true;
  }
  fn extra(self) -> i32 {
    return 7;
  }
}
fn main() -> i32 {
  let w: W[i32] = W {
    v: 1,
  };
  println(w.extra());
  return 0;
}
`, "DIAG", { message: "method 'extra' is not a requirement of trait 'Tw'; a trait impl carries exactly its trait's requirements ('tw') — move 'extra' into an inherent 'impl W[T]'" }],

  ["iter/set", 'fn main() -> i32 {\n  let mut s: Set[i32] = Set.new();\n  s.add(3);\n  s.add(1);\n  s.add(4);\n  s.add(1);\n  let mut sum = 0;\n  for x in s {\n    sum += x;\n  }\n  return sum;\n}\n', "", 8],
  ["iter/bytes", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(10);\n  b.push(20);\n  b.push(30);\n  b.push(255);\n  b.push(300);\n  let mut sum: i32 = 0;\n  for v in b {\n    sum += v as i32;\n  }\n  return sum;\n}\n', "", 359],
  ["iter/map-keys", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(4, 40);\n  m.set(2, 20);\n  m.set(9, 90);\n  m.set(4, 41);\n  let mut sum = 0;\n  for k in m.keys() {\n    sum += k;\n  }\n  for v in m.values() {\n    sum += v;\n  }\n  return sum;\n}\n', "", 166],
  // The in-place update law: set on an existing key overwrites the entry's
  // value slot and keeps its position in the table's slot order (no remove +
  // reinsert), the replaced heap value is released exactly once, and a pair
  // taken out before the update keeps the OLD value readable. A leak would
  // end this probe with live objects; a double release would corrupt the
  // snapshot pair.
  ["map/set-updates-in-place", 'fn main() -> i32 {\n  let mut m: Map[string, string] = Map.new();\n  m.set("a", "one");\n  m.set("b", "two");\n  m.set("c", "three");\n  m.remove("b");\n  let mut before = 0;\n  for k in m.keys() {\n    before = before * 31 + k.len();\n  }\n  let mut snap: Array[(string, string)] = Array.new();\n  for kv in m {\n    snap.push(kv);\n  }\n  m.set("a", "ONE");\n  m.set("c", "THREE");\n  m.set("a", "uno");\n  let mut after = 0;\n  for k in m.keys() {\n    after = after * 31 + k.len();\n  }\n  if before != after {\n    return 1;\n  }\n  let mut gotA = "";\n  let mut gotC = "";\n  for kv in snap {\n    if kv.0 == "a" {\n      gotA = kv.1;\n    }\n    if kv.0 == "c" {\n      gotC = kv.1;\n    }\n  }\n  if gotA != "one" {\n    return 2;\n  }\n  if gotC != "three" {\n    return 3;\n  }\n  let mut sum = 0;\n  for v in m.values() {\n    sum += v.len();\n  }\n  if sum != 8 {\n    return 4;\n  }\n  return 0;\n}\n', "", 0],
  ["iter/set-string-no-leak", 'fn main() -> i32 {\n  let mut s: Set[string] = Set.new();\n  s.add("alpha");\n  s.add("beta");\n  s.add("alpha");\n  let mut n = 0;\n  for t in s {\n    n += t.len();\n  }\n  return n;\n}\n', "", 9],
  ["iter/map-keys-no-leak", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 5);\n  m.set("bb", 7);\n  m.set("ccc", 9);\n  let mut sum = 0;\n  for k in m.keys() {\n    sum += k.len();\n  }\n  return sum;\n}\n', "", 6],

  // ---- Map.getOr: the presence-tested read ----
  // The hand-rolled `m.get(k).unwrapOr(fb)` shape in one call: the value on
  // a present key, the fallback on an absent one, the receiver keeping its
  // value (both spellings — method and bare builtin — answer the same law).
  ["map/get-or-hit-miss", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  let hit = m.getOr("a", 99);\n  let miss = m.getOr("z", 42);\n  let again = m.getOr("a", -1);\n  let bare = m.getOr("z", 7);\n  if hit != 1 || again != 1 || bare != 7 {\n    return 0 - 1;\n  }\n  return hit + miss + again;\n}\n', "", 44],
  // The fallback is an ORDINARY argument — always evaluated, on a hit
  // included: rho has no lazy arguments. The bump closure runs twice (once
  // for the hit, once for the miss); 122 = hit(1)*100 + miss(2)*10 + count(2).
  ["map/get-or-eager-fallback", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  let mut count = 0;\n  let bump = fn() -> i32 { count += 1; return count; };\n  let hit = m.getOr("a", bump());\n  let miss = m.getOr("z", bump());\n  if count != 2 {\n    return 0 - 1;\n  }\n  return hit * 100 + miss * 10 + count;\n}\n', "", 122],
  // Heap values and heap fallbacks move through the branch with the RC
  // discipline: the temp Option dies on both arms, the map keeps its entry.
  ["map/get-or-str-no-leak", 'fn main() -> i32 {\n  let mut m: Map[string, string] = Map.new();\n  m.set("k", "hello");\n  let hit = m.getOr("k", "fallback");\n  let miss = m.getOr("missing", "fallback2");\n  if hit.charsCount() != 5 || miss != "fallback2" {\n    return 0 - 1;\n  }\n  return hit.charsCount();\n}\n', "", 5],
  // The miss is a READ, never a write: the fallback is not inserted (no
  // setdefault), the zero-length map stays at zero entries, and the same
  // absent key misses again to the new fallback. 41*100 + 0*10 + 7.
  ["map/get-or-miss-no-insert", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  let f1 = m.getOr("gone", 41);\n  let size = m.len();\n  let f2 = m.getOr("gone", 7);\n  return f1 * 100 + size * 10 + f2;\n}\n', "", 4107],
  // Map[Bytes, V] keys read by content, and getOr rides the same lookup
  // get does: a fresh Bytes carrying equal bytes HITS the entry, a
  // different content (the empty buffer) misses. 9*10 + 3.
  ["map/get-or-bytes-key-law", 'fn main() -> i32 {\n  let mut m: Map[Bytes, i32] = Map.new();\n  let mut k = Bytes.new();\n  k.push(1);\n  k.push(2);\n  m.set(k, 9);\n  let mut probe = Bytes.new();\n  probe.push(1);\n  probe.push(2);\n  let hit = m.getOr(probe, 0);\n  let miss = m.getOr(Bytes.new(), 3);\n  return hit * 10 + miss;\n}\n', "", 93],
  // The surface boundary: Set gains no getOr — `has` is its presence test
  // and a set holds no values to default — so the dot call refuses.
  ["map/set-getor-reject", 'fn main() -> i32 {\n  let mut s: Set[i32] = Set.new();\n  let x = s.getOr(1, 0);\n  return x;\n}\n', "COMPILE-REJECT", 0],

  // ---- free-list reuse (size-class recycling under the RC heap) ----
  // 200k struct alloc/drop cycles: every drop recycles the block, so the
  // checksum is computed over freshly reused memory each iteration; peak
  // memory stays at one page instead of ~5 MB of cumulative objects.
  ["freelist/churn-peak-bound", `struct P {
  x: i32,
  y: i32,
}
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < 200_000 {
    let p = P {
      x: i,
      y: i * 7,
    };
    acc += p.x ^ p.y;
    i += 1;
  }
  return acc;
}
`, "", 21809280],
  // Mixed size classes churn together; every cycle re-verifies every value,
  // so aliasing or stale-byte reuse across classes would corrupt the result.
  ["freelist/reuse-correctness", `struct Cell {
  a: i32,
  b: i32,
}
fn cycle(i: i32) -> i32 {
  let c = Cell {
    a: i,
    b: i * 3,
  };
  let mut long = "L";
  let mut k = 0;
  while k < 25 {
    long += "0123456789";
    k += 1;
  }
  let mut a: Array[i32] = Array.new();
  k = 0;
  while k < 20 {
    a.push(i + k);
    k += 1;
  }
  let ok = c.a == i && c.b == i * 3 && a.len() == 20 && a.get(13) == i + 13 && long.len() == 251;
  if ok {
    return a.get(19) + long.len() - 251;
  }
  return 9999;
}
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < 500 {
    acc += cycle(i);
    i += 1;
  }
  return acc;
}
`, "", 134250],
  // Build a 10k map, drop it whole, rebuild — five times over: the slot
  // arrays and key strings recycle, so the checksum over rebuilt values
  // stays exact and the heap stays near one build's footprint.
  ["freelist/map-churn", `fn build(n: i32) -> i32 {
  let mut m: Map[string, i32] = Map.new();
  let mut i = 0;
  while i < n {
    m.set("key_\${i}", i * 2);
    i += 1;
  }
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    sum += match m.get("key_\${i}") { Some(v) => v, None => -1 };
    i += 1;
  }
  return sum + m.len();
}
fn main() -> i32 {
  let mut acc = 0;
  let mut r = 0;
  while r < 5 {
    acc += build(10_000);
    r += 1;
  }
  return acc;
}
`, "", 500000000],



  ["i64coll/array-sum", 'fn main() -> i64 {\n  let mut a: Array[i64] = Array.new();\n  a.push(4294967297i64);\n  a.push(-9223372036854775807i64);\n  a.push(9223372036854775807i64);\n  let mut s: i64 = 0;\n  let mut i = 0;\n  while i < a.len() {\n    s += a.get(i);\n    i += 1;\n  }\n  return s;\n}\n', "", 4294967297n],
  ["i64coll/map-i64-key-roundtrip", 'fn main() -> i64 {\n  let mut m: Map[i64, i64] = Map.new();\n  m.set(1i64, 10i64);\n  m.set(4294967297i64, 20i64);\n  m.set(-9223372036854775807i64, 30i64);\n  let a = match m.get(1i64) { Some(v) => v, None => 0i64 };\n  let b = match m.get(4294967297i64) { Some(v) => v, None => 0i64 };\n  let c = match m.get(-9223372036854775807i64) { Some(v) => v, None => 0i64 };\n  return a + b + c;\n}\n', "", 60n],
  ["i64coll/map-str-i64-values", 'fn main() -> i64 {\n  let mut m: Map[string, i64] = Map.new();\n  m.set("a", 4294967297i64);\n  m.set("bb", 5000000000i64);\n  let vs = m.values();\n  let mut s: i64 = 0;\n  for v in vs {\n    s += v;\n  }\n  return s - (match m.get("bb") { Some(v) => v, None => 0i64 });\n}\n', "", 4294967297n],
  ["i64coll/set-i64", 'fn main() -> i64 {\n  let mut s: Set[i64] = Set.new();\n  s.add(4294967297i64);\n  s.add(4294967297i64);\n  s.add(1i64);\n  let gone = s.remove(1i64);\n  if gone && s.has(4294967297i64) && !s.has(1i64) {\n    return 4294967297i64;\n  }\n  return 0i64;\n}\n', "", 4294967297n],
  ["i64coll/for-array-i64", 'fn main() -> i64 {\n  let mut a: Array[i64] = Array.new();\n  a.push(4000000000i64);\n  a.push(5000000000i64);\n  let mut s: i64 = 0;\n  for x in a {\n    s += x;\n  }\n  return s;\n}\n', "", 9000000000n],

  ["f64coll/array-ops-exact", 'fn main() -> i32 {\n  let mut a: Array[f64] = Array.new();\n  a.push(0.1);\n  a.push(1e300);\n  a.push(5e-324);\n  a.set(2, 2.75);\n  let p = a.pop();\n  let mut ok = a.len() == 2 && p == 2.75 && a.get(0) == 0.1 && a.get(1) == 1e300;\n  a.set(0, -0.0);\n  let nz = 1.0 / a.get(0);\n  let pz = 1.0 / 0.0;\n  if ok && nz != pz && nz < pz && a.get(0) == 0.0 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // The collection NaN/-0.0 membership law (cov7): contains, indexOf and ==
  // over f64 elements run the machine's f64 equality end to end — NaN is
  // found by nothing (contains false, indexOf -1) and -0.0 IS 0.0 (== true,
  // indexOf 0 for either spelling). A bit-equality switch would flip every
  // answer here while every other probe stayed green.
  ["f64coll/nan-negzero-membership", 'fn main() -> i32 {\n  let xs: Array[f64] = [1.0, 2.0];\n  let nan = 0.0 / 0.0;\n  if xs.contains(nan) {\n    return 1;\n  }\n  if xs.indexOf(nan) != -1 {\n    return 2;\n  }\n  let a: Array[f64] = [-0.0, 5.0];\n  let b: Array[f64] = [0.0, 5.0];\n  if !(a == b) {\n    return 3;\n  }\n  let c: Array[f64] = [0.0, 5.0];\n  if c.indexOf(-0.0) != 0 {\n    return 4;\n  }\n  if c.indexOf(0.0) != 0 {\n    return 5;\n  }\n  if !c.contains(-0.0) {\n    return 6;\n  }\n  return 0;\n}\n', "", 0],
  ["f64coll/array-growth-for-sum", 'fn main() -> i32 {\n  let mut a: Array[f64] = Array.new();\n  let mut i = 0;\n  while i < 100 {\n    a.push(0.25 + i as f64);\n    i += 1;\n  }\n  let mut s = 0.0;\n  for x in a {\n    s += x;\n  }\n  if a.len() == 100 && s == 4975.0 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["f64coll/map-str-values-growth", 'fn main() -> i32 {\n  let mut m: Map[string, f64] = Map.new();\n  let mut i = 0;\n  while i < 40 {\n    m.set("key-${i}", 0.5 + i as f64);\n    i += 1;\n  }\n  m.set("key-3", 1000.0);\n  let mut s = 0.0;\n  let mut n = 0;\n  for k in m.keys() {\n    s += match m.get(k) { Some(v) => v, None => 0.0 };\n    n += 1;\n  }\n  if n == 40 && s == 1796.5 && m.len() == 40 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["f64coll/map-i64-keys-nan", 'fn main() -> i32 {\n  let mut m: Map[i64, f64] = Map.new();\n  m.set(4294967297i64, 0.0 / 0.0);\n  m.set(-1i64, -0.0);\n  let nan = match m.get(4294967297i64) { Some(v) => v, None => 1.0 };\n  let nz = 1.0 / match m.get(-1i64) { Some(v) => v, None => 1.0 };\n  let mut hitBig = false;\n  for k in m.keys() {\n    if k == 4294967297i64 {\n      hitBig = true;\n    }\n  }\n  if nan != nan && !(nan == nan) && nz < 0.0 && hitBig && m.len() == 2 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],

  ["restp/subset-heap-unbound", 'struct Triple {\n  a: i32,\n  b: string,\n  c: i32\n}\nfn f(t: Triple) -> i32 {\n  match t {\n    Triple { a, .. } => {\n      return a;\n    }\n  }\n}\nfn main() -> i32 {\n  let x = f(Triple { a: 3, b: "heapy", c: 7 });\n  let y = f(Triple { a: 5, b: "zz", c: 9 });\n  return x * 10 + y;\n}\n', "", 35],
  ["restp/positions", 'struct Triple {\n  a: i32,\n  b: i32,\n  c: i32\n}\nfn mid(t: Triple) -> i32 {\n  match t {\n    Triple { a, .., c } => {\n      return a * 100 + c;\n    }\n  }\n}\nfn lead(t: Triple) -> i32 {\n  match t {\n    Triple { .., c } => {\n      return c;\n    }\n  }\n}\nfn main() -> i32 {\n  return mid(Triple { a: 3, b: 44, c: 7 }) * 10 + lead(Triple { a: 1, b: 2, c: 9 });\n}\n', "", 3079],
  ["restp/nested-or-guard", 'struct Point {\n  x: i32,\n  y: string\n}\nstruct Wrap {\n  p: Point,\n  tag: i32\n}\nfn g(w: Wrap) -> i32 {\n  match w {\n    Wrap { p: Point { x, .. }, tag } if x > 10 => {\n      return x * 10 + tag;\n    }\n    Wrap { p: Point { x: 1, y, .. }, tag } | Wrap { p: Point { y, x: 2, .. }, tag } => {\n      return y.len() + tag;\n    }\n    Wrap { .. } => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return g(Wrap { p: Point { x: 20, y: "heap" }, tag: 1 }) * 100\n    + g(Wrap { p: Point { x: 1, y: "abcd" }, tag: 2 }) * 10\n    + g(Wrap { p: Point { x: 2, y: "vv" }, tag: 3 })\n    + g(Wrap { p: Point { x: 3, y: "zz" }, tag: 4 });\n}\n', "", 20165],

  ["devirt/hot-loop-capture", 'fn main() -> i32 {\n  let k = 7;\n  let f = fn(x: i32) -> i32 {\n    return x + k;\n  };\n  let mut acc = 1;\n  let mut i = 0;\n  while i < 1_000_000 {\n    acc = f(acc);\n    i += 1;\n  }\n  return acc;\n}\n', "", 7000001],
  ["devirt/reassigned-fallback", 'fn main() -> i32 {\n  let mut g = fn() -> i32 {\n    return 10;\n  };\n  let a = g();\n  g = fn() -> i32 {\n    return 3;\n  };\n  let b = g();\n  return a * 100 + b;\n}\n', "", 1003],
  ["devirt/method-value-frame", 'struct Counter {\n  n: i32\n}\nimpl Counter {\n  fn bump(self) -> i32 {\n    return self.n + 1;\n  }\n}\nfn main() -> i32 {\n  let c = Counter {\n    n: 40\n  };\n  let f = c.bump;\n  return f() * 3 + f();\n}\n', "", 164],
  ["devirt/mutcap-cell-loop", 'fn main() -> i32 {\n  let mut x = 0;\n  let inc = fn() -> unit {\n    x += 1;\n  };\n  let mut i = 0;\n  while i < 100_000 {\n    inc();\n    i += 1;\n  }\n  return x;\n}\n', "", 100000],

  ["borrow/pushpop-churn", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 50 {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  while a.len() > 0 {\n    s += a.pop();\n  }\n  return s;\n}\n', "", 1225],
  ["borrow/method-chain", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(40);\n  a.push(2);\n  let first = a.get(0);\n  let n = a.len();\n  let mut s = first + n;\n  if a.get(1) == 2 && a.len() == 2 {\n    s += 100;\n  }\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(7, 70);\n  if m.has(7) {\n    s += 1000;\n  }\n  s += match m.get(7) { Some(v) => v, None => 0 };\n  s += m.len();\n  return s;\n}\n', "", 1213],
  ["borrow/recv-owned-path", 'fn make() -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  a.push(30);\n  return a;\n}\nfn extend(mut v: Array[i32]) -> i32 {\n  v.push(12);\n  return v.len();\n}\nfn main() -> i32 {\n  let mut c = make();\n  c.push(1);\n  let a = make();\n  let n = extend(a);\n  return n * 10 + make().get(0);\n}\n', "", 50],

  // ---- self-tail-recursion elimination ----
  // A tail-recursive run of 1,000,000 iterations must complete in one frame
  // (the recursive call became a loop back-edge; plain recursion overflows).
  ["tco/count-1e6", 'fn count(n: i64, acc: i64) -> i64 {\n  if n == 0i64 { acc } else { count(n - 1i64, acc + 1i64) }\n}\nfn main() -> i64 { count(1000000i64, 0i64) }\n', "", 1000000n],
  // Tail call through a match arm with a heap parameter, leak-free.
  ["tco/match-heap-param", 'enum E {\n  Leaf(i32),\n  Node(i32, E)\n}\nfn walk(e: E, acc: i32) -> i32 {\n  match e {\n    E.Leaf(_) => {\n      return acc;\n    }\n    E.Node(v, rest) => {\n      return walk(rest, acc + v);\n    }\n  }\n}\nfn main() -> i32 {\n  let e = E.Node(1, E.Node(2, E.Node(3, E.Leaf(4))));\n  return walk(e, 0);\n}\n', "", 6],

  // ---- legacy guards ----
  // The legacy map-key refusal became item 8's composite-key law: a struct
  // whose members are key types keys the table (boxed, walked, deep-copied),
  // so the positive run below proves the composite key works end to end and
  // the stale COMPILE-REJECT row is gone. The refusal space lives in the
  // keys/* probes (float members, user impl Eq, self-referential shapes).
  ["keys/value-struct-key-runs", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let mut m: Map[P, i32] = Map.new();\n  m.set(P { x: 3 }, 9);\n  return m.getOr(P { x: 3 }, 0);\n}\n', "", 9],
  ["legacy/import-reject", 'import std.io;\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],

];

