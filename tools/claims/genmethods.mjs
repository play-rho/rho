// The generic-method claims: a method with type parameters of its own (the
// instance binds the impl's parameters, the call's arguments or an explicit
// list bind the method's own, the instance materializes per call site), the
// most-specific law over partial inherent impls (`impl Box[T]` beside `impl
// Box[i32]`, the fixed impl's method answering on its instances), the ext
// blocks (methods added to a type from another module, the header taking the
// type's parameter form whole), and the generic functions as values
// (`id[i32]` as a fn value, the expected fn type inferring the
// instantiation).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order. The ownership
// REFUSALS (an inherent impl in a third module, an ext of a parameterized
// instance, two overlapping trait impls) live in the multi-file compiler
// pins — they need a project's module map, which the single-file probe
// shape cannot carry — so this file claims the positive surface, every
// probe compiled, run and leak-checked through the real pipeline.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return.

export const genmethods = [
  // ---- the generic method: own parameters inferred and pinned ----
  ["genmethod/map-infer", `struct View[T, U] {
  data: Array[T],
  f: (T) -> U,
}
impl View[T, U] {
  fn project[V](self, g: (U) -> V) -> View[T, V] {
    let old = self.f;
    View[T, V] { data: self.data, f: fn(x: T) -> V { g(old(x)) } }
  }
  fn last(self) -> Option[U] {
    let n = self.data.len();
    if n > 0 {
      Option.Some(self.f(self.data[n - 1]))
    } else {
      Option.None
    }
  }
}
fn main() -> i32 {
  let ints = View[i32, i32] { data: [1, 2, 3], f: fn(x: i32) -> i32 { x } };
  let texts = ints.project(fn(v: i32) -> string { "\${v}" });
  println(texts.last().unwrapOr("?"));
  let pinned = ints.project[string](fn(v: i32) -> string { "\${v}?" });
  println(pinned.last().unwrapOr("?"));
  0
}
`, "3\n3?\n", 0],
  // Two calls on the same receiver binding different type arguments
  // materialize two distinct instances; each answers its own element type.
  ["genmethod/two-bindings-two-instances", `struct Id[T] {
  v: T,
}
impl Id[T] {
  fn mapTo[W](self, g: (T) -> W) -> Id[W] {
    Id[W] { v: g(self.v) }
  }
  fn read(self) -> T {
    self.v
  }
}
fn main() -> i32 {
  let base = Id[i32] { v: 7 };
  let wide = base.mapTo(fn(v: i32) -> i64 { v * 1000000i64 });
  let text = base.mapTo(fn(v: i32) -> string { "v=\${v}" });
  println(wide.read() + 1i64);
  println(text.read());
  println(base.read());
  0
}
`, "7000001\nv=7\n7\n", 0],
  // A method with a bound on its own parameter re-checks per call: the
  // answer type must carry the trait the method names, satisfied by the
  // impl registered for it.
  ["genmethod/own-bound", `trait Tag {
  fn tag(self) -> i32;
}
struct Unit1 {
  n: i32,
}
impl Tag for Unit1 {
  fn tag(self) -> i32 {
    self.n
  }
}
struct Box1[T] {
  v: T,
}
impl Box1[T] {
  fn into[S: Tag](self, g: (T) -> S) -> i32 {
    g(self.v).tag()
  }
}
fn main() -> i32 {
  let b = Box1[i32] { v: 5 };
  println(b.into(fn(v: i32) -> Unit1 { Unit1 { n: v * 3 } }));
  0
}
`, "15\n", 0],

  // ---- the partial impls: the fixed impl answers on its instances ----
  ["genmethod/partial-impls", `struct Box2[T] {
  v: T,
}
impl Box2[T] {
  fn get(self) -> T {
    self.v
  }
}
impl Box2[i32] {
  fn double(self) -> i32 {
    self.v * 2
  }
}
impl Box2[string] {
  fn shout(self) -> string {
    self.v + self.v
  }
}
fn main() -> i32 {
  let b = Box2[i32] { v: 21 };
  let s = Box2[string] { v: "ab" };
  let w = Box2[f64] { v: 1.5 };
  println(b.double());
  println(b.get());
  println(s.shout());
  println(s.get().len());
  println(w.get() * 2.0);
  0
}
`, "42\n21\nabab\n2\n3.0\n", 0],
  // The multi-parameter form: one parameter fixed, one free.
  ["genmethod/one-of-two-fixed", `struct Pair3[A, B] {
  a: A,
  b: B,
}
impl Pair3[A, B] {
  fn swap(self) -> Pair3[B, A] {
    Pair3[B, A] { a: self.b, b: self.a }
  }
}
impl Pair3[A, i32] {
  fn secondPlus(self, add: i32) -> i32 {
    self.b + add
  }
}
fn main() -> i32 {
  let p = Pair3[string, i32] { a: "x", b: 10 };
  println(p.secondPlus(5));
  let q = p.swap();
  println(q.a + 1);
  0
}
`, "15\n11\n", 0],

  // ---- the ext blocks: methods on a type another module "owns" ----
  // The single-file probe: the ext sits beside the impl it does not own —
  // the same surface law the cross-module pins carry.
  ["genmethod/ext-generic-target", `struct Seq[T] {
  items: Array[T],
}
impl Seq[T] {
  fn len2(self) -> i32 {
    self.items.len() * 2
  }
}
ext[T] Seq[T] {
  fn total(self) -> i32 {
    let mut acc = 0;
    for v in self.items {
      acc += v;
    }
    acc
  }
  fn pairWith[U](self, other: Seq[U]) -> i32 {
    self.len2() * 100 + other.len2()
  }
}
fn main() -> i32 {
  let xs = Seq[i32] { items: [1, 2, 3] };
  let ys = Seq[string] { items: ["a"] };
  println(xs.len2());
  println(xs.total());
  println(xs.pairWith(ys));
  0
}
`, "6\n6\n602\n", 0],
  ["genmethod/ext-concrete-target", `struct Meter {
  steps: i32,
}
impl Meter {
  fn half(self) -> i32 {
    self.steps / 2
  }
}
ext Meter {
  fn doubled(self) -> i32 {
    self.steps * 2
  }
}
fn main() -> i32 {
  let m = Meter { steps: 9 };
  println(m.half() + m.doubled());
  0
}
`, "22\n", 0],

  // ---- the generic functions as values ----
  ["genmethod/fn-value-typed", `fn idOf[T](x: T) -> T {
  x
}
fn applyTwice(f: (i32) -> i32, v: i32) -> i32 {
  f(f(v))
}
fn main() -> i32 {
  let f = idOf[i32];
  println(f(7));
  println(applyTwice(idOf[i32], 4));
  let g: (string) -> string = idOf;
  println(g("ok").len());
  0
}
`, "7\n4\n2\n", 0],
  // The expected fn type at a generic call's fn-typed parameter picks the
  // value spelling the argument carries (a light closure; the same
  // expectation law a typed fn value lives by).
  ["genmethod/fn-value-through-generic", `fn idOf[T](x: T) -> T {
  x
}
fn runWith[R](f: (R) -> R, v: R) -> R {
  f(v)
}
fn main() -> i32 {
  let k = runWith(fn(v: i32) -> i32 { v * 3 }, 5);
  let g: (i64) -> i64 = idOf;
  println(k);
  println(g(2i64) + 1i64);
  0
}
`, "15\n3\n", 0],
];
