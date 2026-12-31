// Traits, drops and the type laws: the adversarial audits (lexer and
// literal laws, weak cycles and drop timing, deep disposal, ranges,
// checker laws), dyn trait objects, the drop hook, tuples, operator
// traits and Cmp, compound assignment through traits, for over Map,
// Show, the std library's load-bearing laws, bounds-checked element
// access, slice usability, interval analysis, and the std second batch.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

const SHOW_LOOP_OUT = Array.from({ length: 100 }, (_, i) => `P { x: ${i} }`).join("\n") + "\n";

export const traits = [
  // ---- adversarial audit: lexer & literal laws ----
  ["lex/char-escape-reject", "fn main() -> i32 {\n  let c = '\\q';\n  return c as i32;\n}\n", "COMPILE-REJECT", 0],
  ["lex/char-escape-set", "fn main() -> i64 {\n  let a = '\\0';\n  let b = '\\x41';\n  let c = '\\'';\n  let d = '\\\\';\n  let bi = (b as i32) as i64 * 10;\n  let ci = (c as i32) as i64;\n  let di = (d as i32) as i64;\n  return (a as i32) as i64 * 1000 + bi + ci + di;\n}\n", "", 781n],
  ["lex/separator-law", 'fn main() -> i32 {\n  return 1__2 + 1_ + 0x_FF;\n}\n', "", 268],
  ["lex/nul-string-len", 'fn main() -> i32 {\n  let s = "a\\x00b";\n  return s.len();\n}\n', "", 3],
  // The Object.prototype class: identifier classification answers only the
  // keyword table's literal own keys, so a name inherited from
  // Object.prototype (`toString`, `__proto__`, ...) is a legal identifier
  // everywhere — a top-level fn, a local, a struct field, a trait method.
  ["proto/fn-decl-call", 'fn toString() -> i32 { 10 }\nfn valueOf() -> i32 { 20 }\nfn constructor() -> i32 { 30 }\nfn hasOwnProperty() -> i32 { 40 }\nfn __proto__() -> i32 { 50 }\nfn main() -> i32 {\n  let mut sum = toString();\n  sum += valueOf();\n  sum += constructor();\n  sum += hasOwnProperty();\n  sum += __proto__();\n  sum\n}\n', "", 150],
  ["proto/var-name-proto-key", 'struct ProtoBox {\n  toString: i32,\n  valueOf: i32,\n  constructor: i32,\n  hasOwnProperty: i32,\n  protoField: i32,\n}\ntrait ProtoShape {\n  fn toString(self) -> i32;\n  fn valueOf(self) -> i32;\n}\nimpl ProtoShape for ProtoBox {\n  fn toString(self) -> i32 { self.toString + self.valueOf }\n  fn valueOf(self) -> i32 { self.constructor + self.hasOwnProperty + self.protoField }\n}\nfn main() -> i32 {\n  let mut __proto__ = 1;\n  __proto__ += 4;\n  let b = ProtoBox { toString: 10, valueOf: 20, constructor: 30, hasOwnProperty: 40, protoField: 50 };\n  __proto__ + b.toString() + b.valueOf()\n}\n', "", 155],
  // The audit's literal-law fixes: the wrap window is gone (the literal is
  // an out-of-range error naming the signed range), and each type's minimum
  // spells directly because unary minus folds into the literal.
  ["lit/i32-wrap-window-reject", 'fn main() -> i32 {\n  let x: i32 = 2147483648;\n  return x;\n}\n', "DIAG", { message: "integer literal 2147483648 is out of range for i32 (-2147483648..2147483647)" }],
  ["lit/i32-min-spells-directly", 'fn main() -> i32 {\n  let m = -2147483648;\n  return m;\n}\n', "", -2147483648],
  ["lit/i64-min-spells-directly", 'fn main() -> i64 {\n  return -9223372036854775808i64;\n}\n', "", -9223372036854775808n],
  // The lossless widening: the mixes std's `as` casts spell compile
  // bare, at the wider width; narrowing still refuses without `as`.
  ["widen/len-i64-mix", 'fn main() -> i64 {\n  let s = "widening";\n  return s.len() + 5000000000i64;\n}\n', "", 5000000008n],
  ["widen/byte-i32-unmasked", 'fn main() -> i32 {\n  let b: byte = 200;\n  let w: i32 = 1100;\n  return b + w;\n}\n', "", 1300],
  ["widen/i32-i64-compare", 'fn main() -> i32 {\n  let n: i32 = 5;\n  if n < 3000000000i64 { return 1; }\n  return 0;\n}\n', "", 1],
  ["widen/bytes-get-i32-slot", 'fn main() -> i32 {\n  let mut buf = Bytes.new();\n  buf.push(200);\n  let v: i32 = buf.get(0);\n  return v;\n}\n', "", 200],
  ["widen/bytes-get-byte-kind", 'fn main() -> i32 {\n  let mut buf = Bytes.new();\n  buf.push(200);\n  let b = buf.get(0);\n  return b as i32;\n}\n', "", 200],
  // A Bytes -> Array[i32] build reads without an `as` chain: the byte rides
  // the widening into every element position.
  ["widen/bytes-into-array-i32", 'fn main() -> i32 {\n  let mut buf = Bytes.new();\n  buf.push(200);\n  buf.push(100);\n  let mut xs: Array[i32] = Array.new[i32]();\n  for byte in buf {\n    xs.push(byte);\n  }\n  let mut total = 0;\n  for v in xs {\n    total += v;\n  }\n  return total;\n}\n', "", 300],
  ["widen/shift-left-lifts", 'fn main() -> i32 {\n  let b: byte = 200;\n  return b << 1;\n}\n', "", 400],
  ["widen/narrowing-still-reject", 'fn main() -> i32 {\n  let n: i64 = 5;\n  let v: i32 = n;\n  return v;\n}\n', "DIAG", { message: "expected 'i32', found 'i64'" }],
  // The widening join: generic argument positions join through the lossless
  // lattice (the wider type pins `T`, the narrower argument converts — the
  // same widening a plain call boundary applies), collection element
  // positions and `push` widen like any call boundary, and everything the
  // lattice does not join (narrowing, unrelated types) still refuses.
  ["widen/generic-join-lifts-T", 'fn pair[T](v: T, xs: Array[T]) -> i32 { xs.len() * 100 + v }\nfn main() -> i32 {\n  let b: byte = 1;\n  return pair(b, [1, 2]);\n}\n', "", 201],
  ["widen/generic-join-both-orders", 'fn total[T](xs: Array[T], v: T) -> i32 { let mut t = 0; for x in xs { t += x; } return t + v; }\nfn main() -> i32 {\n  let b: byte = 200;\n  return total([1, 2], b);\n}\n', "", 203],
  ["widen/push-byte-widens", 'fn main() -> i32 {\n  let mut xs: Array[i32] = [1];\n  let b: byte = 200;\n  xs.push(b);\n  return xs.get(1);\n}\n', "", 200],
  ["widen/collection-element-exact-reject", 'fn main() -> i32 {\n  let mut xs: Array[i32] = [1];\n  xs.push("s");\n  return 0;\n}\n', "DIAG", { message: "Array.push value: expected 'i32', found 'string'" }],
  ["widen/generic-unrelated-reject", 'fn pair[T](v: T, xs: Array[T]) -> i32 { xs.len() }\nfn main() -> i32 {\n  return pair(1, ["s"]);\n}\n', "DIAG", { message: "type parameter 'T' cannot be both 'i32' and 'string'" }],
  ["widen/generic-structural-narrow-reject", 'fn pair[T](v: T, xs: Array[T]) -> i32 { xs.len() }\nfn main() -> i32 {\n  let arr: Array[byte] = Array.new[byte]();\n  return pair(1, arr);\n}\n', "DIAG", { message: "type parameter 'T' cannot be both 'i32' and 'byte'" }],
  ["widen/overload-exact-beats-widening", 'fn f(v: i32) -> i32 { 10 }\nfn f(v: i64) -> i32 { 20 }\nfn main() -> i32 {\n  let n: i32 = 5;\n  return f(n);\n}\n', "", 10],
  ["widen/overload-widening-only", 'fn only(v: i64) -> i64 { v + 1i64 }\nfn main() -> i64 {\n  let n: i32 = 5;\n  return only(n);\n}\n', "", 6n],
  ["widen/overload-two-widening-reject", 'fn f(v: i32) -> i32 { 1 }\nfn f(v: i64) -> i32 { 2 }\nfn main() -> i32 {\n  let b: byte = 200;\n  return f(b);\n}\n', "DIAG", { message: "ambiguous between 'f(i32) -> i32' and 'f(i64) -> i32'" }],
  // The audit's lint: an explicit `as T` the widening already does is the
  // W0004 warning, and the program still runs clean.
  ["lint/redundant-widening-cast", 'fn take(v: i64) -> i64 {\n  v\n}\nfn main() -> i32 {\n  let x = 7;\n  let _ = take(x as i64);\n  return 0;\n}\n', "WARN-RUN", { code: "W0004", message: "cast to 'i64' is redundant", want: 0 }],
  ["byte/edge-wrap", 'fn main() -> i32 {\n  let mut b: byte = 255;\n  b += 1;\n  let up = b as i32;\n  b = 0;\n  b -= 1;\n  let down = b as i32;\n  return up * 1000 + down;\n}\n', "", 255],

  // ---- adversarial audit: weak cycles & drop timing ----
  ["weak/self-cycle-collected", 'struct N {\n  s: Option[Weak[N]]\n}\nfn main() -> i32 {\n  let mut n = N { s: None };\n  n.s = Some(Weak.new(n));\n  n = N { s: None };\n  return 0;\n}\n', "", 0],
  ["weak/mutual-cycle-none", 'struct A {\n  b: Option[Weak[B]]\n}\nstruct B {\n  a: Option[Weak[A]]\n}\nfn main() -> i32 {\n  let mut a = A { b: None };\n  let mut b = B { a: Some(Weak.new(a)) };\n  a.b = Some(Weak.new(b));\n  let w = match b.a { Some(w2) => w2, None => Weak.new(A { b: None }) };\n  a = A { b: None };\n  b = B { a: None };\n  return match w.upgrade() { Some(v) => 1, None => 0 };\n}\n', "", 0],
  ["weak/read-then-reassign-none", 'struct S {\n  x: i32\n}\nfn main() -> i32 {\n  let mut s = S { x: 5 };\n  let w = Weak.new(s);\n  let r = s.x + 1;\n  s = S { x: 6 };\n  let up = match w.upgrade() { Some(v) => v.x, None => 0 };\n  return up * 100 + r;\n}\n', "", 6],
  // The cycle lint's exemption holds at runtime: a self-referential ENUM
  // (the standard cons spine) is the data shape — the struct-graph lint
  // (W0003) stays silent, the program compiles warning-free, and the list
  // builds and drops leak-free.
  ["lint/enum-spine-silent", 'enum List { Cons(i32, List), Nil }\nfn sum(xs: List) -> i32 {\n  match xs {\n    Cons(v, rest) => v + sum(rest),\n    Nil => 0\n  }\n}\nfn main() -> i32 {\n  let l = List.Cons(1, List.Cons(2, List.Cons(3, List.Nil)));\n  return sum(l);\n}\n', "", 6],
  // The alloc-log side table (the leak report's data): a leaking mutual
  // cycle's live entries carry exactly the allocation sites the struct
  // literals sit at — the offsets the report resolves to main.rho:lines.
  // The nullable-pointer Option repr (the niche) allocates no Some wrapper,
  // so the cycle strands the two Nodes alone (live 2, two struct sites; the
  // pre-niche record was live 4 with the two Some sites 135/155).
  ["alloclog/cycle-leak-shape", 'struct Node { next: Option[Node] }\nfn main() -> i32 {\n  let mut a = Node { next: None };\n  let mut b = Node { next: None };\n  a.next = Some(b);\n  b.next = Some(a);\n  0\n}\n', "ALLOCLOG", { want: 0, live: 2, sites: [68, 103] }],
  // A clean run files and removes its entries: zero live, zero table entries,
  // and the zero-cost-when-off law — a build without the flag is
  // byte-identical to the default and leaves the state cells zeroed. The
  // item escapes through an array store so the allocation survives escape
  // promotion and the table has a site to reserve, then dies with the array
  // at main's scope end (the escape widening dissolves a constructor
  // consumed only by a by-value call argument into frame slots in both
  // builds — the bare `sink(i)` shape allocates nothing and reserves no
  // table; the widening's own law is pinned in
  // packages/compiler/test/alloc-log.test.ts).
  ["alloclog/clean-exit-empty", 'struct Item { v: i32 }\nfn main() -> i32 {\n  let mut xs: Array[Item] = Array.new();\n  let i = Item { v: 1 };\n  xs.push(i);\n  if xs.get(0).v != 1 {\n    return 1;\n  }\n  0\n}\n', "ALLOCLOG", { want: 0, live: 0, sites: [], plainBytesEqual: true }],
  // A weak carried inside an Option inside an enum payload, moved out through
  // a match: the move must keep the weak count honest, and the upgrade must
  // fail once the pointee's last strong is gone.
  ["weak/enum-payload-move", 'struct S {\n  x: i32\n}\nenum Box {\n  Held(Option[Weak[S]])\n}\nfn main() -> i32 {\n  let mut s = S { x: 5 };\n  let b = Box.Held(Some(Weak.new(s)));\n  let w = match b { Box.Held(o) => match o { Some(x) => x, None => Weak.new(S { x: 0 }) } };\n  s = S { x: 6 };\n  return match w.upgrade() { Some(v) => v.x, None => 0 };\n}\n', "", 0],
  // A closure env holding a `Weak[S]`: each loop iteration allocates a struct,
  // takes the weak, and captures it; the strong dies with the iteration. The
  // second loop calls every closure — every upgrade must answer None (the
  // weak-aware last-use veto keeps `s`'s copy honest, the env drop runs the
  // weak dropField path) — and the program ends leak-free.
  ["weak/closure-env-none", 'struct S {\n  x: i32\n}\nfn main() -> i32 {\n  let mut fns: Array[() -> i32] = Array.new();\n  let mut i = 0;\n  while i < 10 {\n    let s = S { x: i + 1 };\n    let w = Weak.new(s);\n    fns.push(fn() -> i32 {\n      match w.upgrade() { Some(v) => v.x, None => -1 }\n    });\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < 10 {\n    total += fns.get(j)();\n    j += 1;\n  }\n  return total;\n}\n', "", -10],

  // ---- dyn trait objects: runtime dispatch through vtables ----
  // One Array[dyn Shape] holds two different impls; the loop must pick per
  // element through the box's vtable (Circle 3*3*3 = 27, Square 4*4 = 16).
  ["dyn/heterogeneous-array-dispatch", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32
}
struct Square {
  w: i32
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return 3 * self.r * self.r;
  }
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn main() -> i32 {
  let mut shapes: Array[dyn Shape] = Array.new();
  shapes.push(Circle { r: 3 } as dyn Shape);
  shapes.push(Square { w: 4 });
  let mut total = 0;
  for s in shapes {
    total += s.area();
  }
  return total;
}
`, "", 43],
  // A box built in an inner scope must release its payload when it dies:
  // the weak witness still upgrades while the box lives and finds the
  // Circle dead once only the variable's own reference remains.
  ["dyn/drop-scope-payload-freed", `trait T {
  fn v(self) -> i32;
}
struct P {
  a: i32
}
impl T for P {
  fn v(self) -> i32 {
    return self.a;
  }
}
fn alive(w: Weak[P]) -> i32 {
  match w.upgrade() {
    Some(_) => {
      return 1;
    }
    None => {
      return 0;
    }
  }
}
fn box_holds_payload(p: P) -> i32 {
  let w = Weak.new(p);
  let d: dyn T = p;
  let mut checks = alive(w);
  checks += d.v();
  return checks;
}
fn make_dying_witness() -> Weak[P] {
  let p = P { a: 9 };
  let w = Weak.new(p);
  let d: dyn T = p;
  return w;
}
fn main() -> i32 {
  // 1 (the box keeps the payload) + 9, then the box dies with the frame.
  let mut checks = box_holds_payload(P { a: 9 });
  // The witness's P died inside the helper: the box's payload slot was the
  // payload's last strong reference, and the box is gone there too.
  let w = make_dying_witness();
  checks += alive(w);
  return checks;
}
`, "", 10],
  // A dyn box carried ACROSS while-loop iterations with reassignment: the
  // loop-carried shape hits the loop-entry dup plus the per-iteration drop
  // of the reassigned box, a path the for-in desugar may bypass. pick(i)
  // alternates Circle (area 3r^2) and Square (area w^2); total accumulates
  // the initial Circle(1) -> 3 plus area(pick(i)) for i in 0..=998 (the last
  // pick is never summed: the reassignment lands after the final iteration).
  ["dyn/while-carried-reassign", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32
}
struct Square {
  w: i32
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return 3 * self.r * self.r;
  }
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn pick(i: i32) -> dyn Shape {
  if i % 2 == 0 {
    return Circle { r: i } as dyn Shape;
  }
  return Square { w: i } as dyn Shape;
}
fn main() -> i32 {
  let mut s = Circle { r: 1 } as dyn Shape;
  let mut total = 0;
  let mut i = 0;
  while i < 1000 {
    total += s.area();
    s = pick(i);
    i += 1;
  }
  return total;
}
`, "", 664169502],
  // A dyn argument satisfies the bound of a generic: the monomorphized
  // instance body dispatches through the box's vtable.
  ["dyn/through-generic-bound", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32
}
struct Square {
  w: i32
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return self.r;
  }
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * 100;
  }
}
fn twice[T: Shape](s: T) -> i32 {
  return s.area() + s.area();
}
fn main() -> i32 {
  let mut acc = 0;
  acc += twice(Circle { r: 7 });
  let d: dyn Shape = Square { w: 3 };
  acc += twice(d);
  return acc;
}
`, "", 614],
  // Upcasts compose with Option payloads and dyn-typed parameters, and a
  // method with extra parameters dispatches with its arguments.
  ["dyn/option-and-params", `trait Op {
  fn apply(self, k: i32, tag: string) -> i32;
}
struct Adder {
  base: i32
}
struct Muler {
  base: i32
}
impl Op for Adder {
  fn apply(self, k: i32, tag: string) -> i32 {
    return self.base + k + tag.len();
  }
}
impl Op for Muler {
  fn apply(self, k: i32, tag: string) -> i32 {
    return self.base * k + tag.len();
  }
}
fn run(op: dyn Op, k: i32) -> i32 {
  return op.apply(k, "ab");
}
fn main() -> i32 {
  let mut acc = 0;
  let opt: Option[dyn Op] = Some(Adder { base: 10 } as dyn Op);
  match opt {
    Some(op) => {
      acc += run(op, 5);
    }
    None => {
      acc += 1000;
    }
  }
  let m = Muler { base: 10 };
  acc += run(m, 5);
  return acc;
}
`, "", 69],
  // A Weak[dyn Shape] upgrades to Option[dyn Shape] and dispatches.
  ["dyn/weak-of-dyn", `trait Shape {
  fn area(self) -> i32;
}
struct Square {
  w: i32
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn main() -> i32 {
  let d: dyn Shape = Square { w: 6 };
  let w = Weak.new(d);
  match w.upgrade() {
    Some(s) => {
      return s.area();
    }
    None => {
      return -1;
    }
  }
}
`, "", 36],
  // Downcasting is rejected: no runtime type test exists in 0.1.
  ["dyn/downcast-rejected", `trait T {
  fn m(self) -> i32;
}
struct S {
  a: i32
}
impl T for S {
  fn m(self) -> i32 {
    return self.a;
  }
}
fn main() -> i32 {
  let d: dyn T = S { a: 1 };
  let back = d as S;
  return back.m();
}
`, "COMPILE-REJECT", 0],

  // ---- adversarial audit: deep disposal ----
  // A 10k-deep Cons chain built in a plain loop, dropped once at scope end:
  // the disposal walk is iterative, so depth is bounded by memory, not the
  // Wasm call stack (the recursive walk crashed near 7,800).
  ["drop/deep-10k-cons-no-trap", 'enum List {\n  Nil,\n  Cons(i32, List),\n}\nfn main() -> i32 {\n  let mut list: List = List.Nil;\n  for i in 0..10000 {\n    list = List.Cons(i, list);\n  }\n  return 0;\n}\n', "", 0],

  // ---- the drop hook (`impl Drop`) ----
  // A struct's hook (`fn drop(mut self)`) runs when the strong count reaches
  // zero, before the memory returns to the free list: the body reads its own
  // fields (reads-own-fields prints from the dying object) and the hooks
  // fire in reverse declaration order at the scope's end (scope-once-order),
  // through `?` early returns (question-early-return: the inner frame's pair
  // dies, reverse order, as the failure crosses) and `break` (break-loop:
  // iteration 0's hook at the iteration's end, iteration 1's at the break).
  // The 20k chain rides the iterative walk — 20,000 hooks at constant Wasm
  // call depth, the shared ledger proving every hook fired. The cycle probe
  // pins the strand: counts that never reach zero never run their hooks, and
  // the leak report's side table holds the four objects for the host to
  // name `[Drop]`.
  ["drop/scope-once-order", 'struct Log {\n  lines: Array[string],\n}\nimpl Log {\n  fn record(mut self, line: string) {\n    self.lines.push(line);\n  }\n  fn joined(self) -> string {\n    let mut s = "";\n    let mut i = 0;\n    while i < self.lines.len() {\n      if i > 0 {\n        s += ",";\n      }\n      s += self.lines[i];\n      i += 1;\n    }\n    s\n  }\n}\nstruct Gate {\n  name: string,\n  log: Log,\n}\nimpl Drop for Gate {\n  fn drop(mut self) {\n    self.log.record("drop " + self.name);\n  }\n}\nfn scoped(log: Log) {\n  let a = Gate { name: "a", log: log };\n  let b = Gate { name: "b", log: log };\n}\nfn main() -> i32 {\n  let log = Log { lines: Array.new() };\n  scoped(log);\n  println(log.joined());\n  0\n}\n', "drop b,drop a\n", 0],
  ["drop/reads-own-fields", 'struct Kept {\n  n: i32,\n}\nimpl Drop for Kept {\n  fn drop(mut self) {\n    println("kept=${self.n}");\n  }\n}\nfn make() -> i32 {\n  let k = Kept { n: 41 };\n  k.n + 1\n}\nfn main() -> i32 {\n  let v = make();\n  println("${v}");\n  0\n}\n', "kept=41\n42\n", 0],
  ["drop/question-early-return", 'struct Log {\n  lines: Array[string],\n}\nimpl Log {\n  fn record(mut self, line: string) {\n    self.lines.push(line);\n  }\n  fn joined(self) -> string {\n    let mut s = "";\n    let mut i = 0;\n    while i < self.lines.len() {\n      if i > 0 {\n        s += ",";\n      }\n      s += self.lines[i];\n      i += 1;\n    }\n    s\n  }\n}\nstruct Gate {\n  name: string,\n  log: Log,\n}\nimpl Drop for Gate {\n  fn drop(mut self) {\n    self.log.record("drop " + self.name);\n  }\n}\nfn inner(log: Log) -> Result[i32, string] {\n  let t1 = Gate { name: "t1", log: log };\n  let t2 = Gate { name: "t2", log: log };\n  let boom: Result[i32, string] = Err("boom");\n  let _ = boom?;\n  Ok(0)\n}\nfn main() -> i32 {\n  let log = Log { lines: Array.new() };\n  let outer = Gate { name: "outer", log: log };\n  match inner(log) {\n    Ok(_) => {\n      println("ok");\n    },\n    Err(e) => {\n      println("err=" + e);\n    },\n  }\n  println(log.joined());\n  0\n}\n', "err=boom\ndrop t2,drop t1\n", 0],
  ["drop/break-loop", 'struct Log {\n  lines: Array[string],\n}\nimpl Log {\n  fn record(mut self, line: string) {\n    self.lines.push(line);\n  }\n  fn joined(self) -> string {\n    let mut s = "";\n    let mut i = 0;\n    while i < self.lines.len() {\n      if i > 0 {\n        s += ",";\n      }\n      s += self.lines[i];\n      i += 1;\n    }\n    s\n  }\n}\nstruct Gate {\n  name: string,\n  log: Log,\n}\nimpl Drop for Gate {\n  fn drop(mut self) {\n    self.log.record("drop " + self.name);\n  }\n}\nfn main() -> i32 {\n  let log = Log { lines: Array.new() };\n  let mut i = 0;\n  while i < 5 {\n    let g = Gate { name: "${i}", log: log };\n    if i >= 1 {\n      break;\n    }\n    i += 1;\n  }\n  println(log.joined());\n  0\n}\n', "drop 0,drop 1\n", 0],
  ["drop/deep-20k-hook-chain", 'struct Ledger {\n  total: i32,\n}\nimpl Ledger {\n  fn bump(mut self, d: i32) {\n    self.total = self.total + d;\n  }\n}\nstruct Node {\n  next: Option[Node],\n  ledger: Ledger,\n}\nimpl Drop for Node {\n  fn drop(mut self) {\n    self.ledger.bump(1);\n  }\n}\nfn main() -> i32 {\n  let ledger = Ledger { total: 0 };\n  let mut node: Option[Node] = None;\n  let mut i = 0;\n  while i < 20000 {\n    node = Some(Node { next: node, ledger: ledger });\n    i += 1;\n  }\n  node = None;\n  if ledger.total != 20000 {\n    return 1;\n  }\n  0\n}\n', "", 0],
  ["drop/cycle-stranded", 'struct Node {\n  peer: Option[Node],\n  name: string,\n}\nimpl Drop for Node {\n  fn drop(mut self) {\n    println("never");\n  }\n}\nfn main() -> i32 {\n  let mut a = Node { peer: None, name: "a" };\n  let mut b = Node { peer: None, name: "b" };\n  a.peer = Some(b);\n  b.peer = Some(a);\n  0\n}\n', "ALLOCLOG", { want: 0, out: "", live: 2, sites: [158, 204] }],

  // The E0233 refusals: the hook's header law, one probe per pointed carrier.
  ["drop/value-struct-refused", 'value struct P { x: i32 }\nimpl Drop for P {\n  fn drop(mut self) {\n    println("gone");\n  }\n}\nfn main() -> i32 {\n  0\n}\n', "DIAG", { message: "cannot impl 'Drop' for value struct 'P': a value struct is an inline group of scalars — it is never on the heap, so its strong count never reaches zero and no hook can run" }],
  ["drop/enum-refused", 'enum E {\n  A,\n  B,\n}\nimpl Drop for E {\n  fn drop(mut self) {\n    println("gone");\n  }\n}\nfn main() -> i32 {\n  0\n}\n', "DIAG", { message: "cannot impl 'Drop' for 'E': the drop hook rides a heap struct's release — a struct's 'fn drop(mut self)' runs when its strong count reaches zero, and 'E' has no such death to hook" }],
  ["drop/plain-self-refused", 'struct S { n: i32 }\nimpl Drop for S {\n  fn drop(self) {\n    println("gone");\n  }\n}\nfn main() -> i32 {\n  0\n}\n', "DIAG", { message: "the drop hook's receiver must be mutable: write 'fn drop(mut self)' — the plain 'self' spelling would hand the hook an owned reference and release the object the disposal walk still owns" }],

  // ---- defer: the block-scoped deferred actions ----
  // Reverse order at the natural end, and the assignment form restoring a
  // field on the way out while the return value answers first.
  ["defer/reverse-order", 'struct Log {\n  lines: Array[string],\n}\nstruct Box {\n  n: i32,\n}\nfn natural(mut log: Log) {\n  log.lines.push("a");\n  defer log.lines.push("one");\n  defer log.lines.push("two");\n}\nfn rollBack(mut box: Box) -> i32 {\n  let saved = box.n;\n  defer box.n = saved;\n  box.n += 40;\n  box.n + 1\n}\nfn main() -> i32 {\n  let mut log = Log { lines: Array.new() };\n  natural(log);\n  let mut score = 0;\n  if log.lines.len() == 3 && log.lines.get(0) == "a" && log.lines.get(1) == "two" && log.lines.get(2) == "one" {\n    score += 1;\n  }\n  let box = Box { n: 2 };\n  if rollBack(box) == 43 && box.n == 2 {\n    score += 2;\n  }\n  return score;\n}\n', "", 3],
  // Every exit kind: a return (the value answers before the actions), a
  // break, a continue, and a `?` carrying a failure out — the loop body's
  // registration rides the iteration, so the trail reads i1;i2;i3.
  ["defer/exit-kinds", 'struct Log {\n  lines: Array[string],\n}\nfn loopExits(mut log: Log) -> i32 {\n  let mut i = 0;\n  let mut hits = 0;\n  while i < 4 {\n    i += 1;\n    defer log.lines.push("i${i}");\n    if i == 2 {\n      continue;\n    }\n    if i == 3 {\n      break;\n    }\n    hits += 1;\n  }\n  return hits;\n}\nfn tryExit(mut log: Log) -> Result[i32, string] {\n  defer log.lines.push("t1");\n  let bad: Result[i32, string] = Err("x");\n  let _ = bad?;\n  Ok(1)\n}\nfn main() -> i32 {\n  let mut log = Log { lines: Array.new() };\n  let mut score = 0;\n  if loopExits(log) == 1 && log.lines.len() == 3 && log.lines.get(0) == "i1" && log.lines.get(1) == "i2" && log.lines.get(2) == "i3" {\n    score += 1;\n  }\n  log.lines.clear();\n  let mut got = 0;\n  match tryExit(log) {\n    Ok(_) => {\n      got = 1;\n    }\n    Err(e) => {\n      got = if e == "x" { -1 } else { -2 };\n    }\n  }\n  if got == -1 && log.lines.len() == 1 && log.lines.get(0) == "t1" {\n    score += 2;\n  }\n  return score;\n}\n', "", 3],
  // Per-iteration: the loop body's defer registers again each pass and the
  // replay carries that pass's captured value; the binding stays usable.
  ["defer/per-iteration", 'struct Log {\n  lines: Array[string],\n}\nfn eachPass(mut log: Log) -> i32 {\n  let mut sum = 0;\n  for n in [10, 20, 30] {\n    defer log.lines.push("pass${n}");\n    sum += n;\n  }\n  return sum;\n}\nfn main() -> i32 {\n  let mut log = Log { lines: Array.new() };\n  let sum = eachPass(log);\n  if sum != 60 {\n    return 0;\n  }\n  if log.lines.len() != 3 || log.lines.get(0) != "pass10" || log.lines.get(1) != "pass20" || log.lines.get(2) != "pass30" {\n    return 0;\n  }\n  7\n}\n', "", 7],
  // Eval at the defer (Go's law): the replay carries the captured value even
  // though the binding moved on, and the binding itself stays fully usable.
  // A trap runs no defers: the registered action neither swallows the trap
  // nor turns it into an exit — the record stays the bounds check's own.
  ["defer/trap-still-traps", 'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  defer xs.push(99);\n  let mut i = 0;\n  while i < 5 {\n    xs.get(i);\n    i += 1;\n  }\n  return 0;\n}\n', "TRAP-OOB", [1, 1]],
  ["defer/eval-at-defer", 'struct Log {\n  lines: Array[string],\n}\nfn captured(mut log: Log) -> i32 {\n  let mut word = "kept";\n  defer log.lines.push(word);\n  word = "changed";\n  word.len()\n}\nfn main() -> i32 {\n  let mut log = Log { lines: Array.new() };\n  let len = captured(log);\n  if len != 7 {\n    return 0;\n  }\n  if log.lines.len() != 1 || log.lines.get(0) != "kept" {\n    return 0;\n  }\n  9\n}\n', "", 9],
  // The form refusal: only a call and an assignment are actions the
  // block's exits can replay — a `let` (or any non-call statement) has
  // nothing to replay and refuses with the form law's voice.
  ["defer/let-stmt-reject", 'fn main() -> i32 {\n  defer let x = 1;\n  return 0;\n}\n', "DIAG", { message: "a defer carries a call or an assignment — its action runs at every exit of the enclosing block; a bare expression has nothing to replay" }],
  // The defaults refusal: a call whose trailing parameters come from
  // defaults would evaluate those defaults at the exits, not at the
  // defer — write them out at the defer.
  ["defer/default-args-reject", 'fn g(a: i32, b: i32 = 5) -> i32 {\n  a + b\n}\nfn main() -> i32 {\n  defer g(1);\n  return 0;\n}\n', "DIAG", { message: "a deferred call carries every argument explicitly — trailing parameters answered by defaults would evaluate those defaults at the exits, not at the defer" }],
  // The shadow refusal: a later binding in the same block may not shadow
  // the name a deferred assignment writes — the write lands at the
  // exits, where the shadow would swallow it.
  ["defer/shadow-assign-reject", 'fn main() -> i32 {\n  let mut count = 0;\n  defer count = 9;\n  let count = 5;\n  return 0;\n}\n', "DIAG", { message: "which a deferred assignment in this block writes — the defer's write lands at the block's exits, where this shadow would swallow it" }],
  // The unit-operand capture law: a unit-typed operand has nothing the
  // frame can hold, so the exits would re-run the computation instead of
  // replaying a capture — hoist it into a binding first.
  ["defer/unit-operand-reject", 'fn g() {}\nfn take(u: unit) -> i32 {\n  0\n}\nfn main() -> i32 {\n  defer take(g());\n  return 0;\n}\n', "DIAG", { message: "a defer's operands are captured at the defer and replayed at every exit — a unit-typed operand has nothing to capture, so the call would run twice" }],
  // The callee shadow law: a later binding may not shadow the plain name a
  // deferred call calls through — the exits would replay it against the
  // shadow, not the function the defer checked.
  ["defer/shadow-callee-reject", 'fn helper() -> i32 {\n  1\n}\nfn main() -> i32 {\n  defer helper();\n  let helper = 5;\n  return helper;\n}\n', "DIAG", { message: "which a deferred call in this block calls through — the exits would replay it against this shadow, not the function the defer checked" }],
  ["drop/redeclare-refused", 'trait Drop {\n  fn drop(mut self);\n}\nfn main() -> i32 {\n  0\n}\n', "DIAG", { message: "trait 'Drop' is the compiler's destructor trait — write 'impl Drop for S { fn drop(mut self) { ... } }' to hook a struct's release; the trait itself cannot be re-declared" }],
  // A mutating requirement keeps the trait-object form: the vtable's thunk
  // takes the box as a borrowed view, the drop hook runs at the box's own
  // disposal, and the printed line is the hook's proof it ran exactly once.
  ["drop/dyn-drop-borrowed-dispatch", 'struct S { n: i32 }\nimpl Drop for S {\n  fn drop(mut self) {\n    println("${self.n}");\n  }\n}\nfn main() -> i32 {\n  let d: dyn Drop = S { n: 1 } as dyn Drop;\n  0\n}\n', "1\n", 0],

  // ---- adversarial audit: ranges ----
  ["range/i64-bottom-edge", 'fn main() -> i64 {\n  let min = -9223372036854775807i64 - 1;\n  let mut count: i64 = 0;\n  for i in min..=(min + 2) {\n    count += 1;\n  }\n  return count;\n}\n', "", 3n],
  ["range/reversed-inclusive-empty", 'fn main() -> i32 {\n  let mut count = 0;\n  for i in 5..=3 {\n    count += 1;\n  }\n  return count;\n}\n', "", 0],

  // ---- adversarial audit: checker laws ----
  ["option/bare-none-with-option-field", 'struct P {\n  s: Option[i32]\n}\nfn main() -> i32 {\n  let p = P { s: None };\n  let o: Option[i32] = None;\n  return match p.s { Some(v) => v, None => 9 } + match o { Some(v) => v, None => 3 };\n}\n', "", 12],
  // The sibling-arm law holds inside a generic body: the None arm resolves
  // once against the body's type parameter, and every instantiation
  // (i32 and string) answers with ITS payload — no Option[i32] default
  // leaks between instantiations, and the string instantiation's None path
  // moves no payload it never had (the churn stays leak-free). Per
  // iteration i: i + 1 + 2 + (3 on even i, 2 on odd) — i + 6 or i + 5.
  ["bare-none/generic-body-per-instantiation", 'fn pick[T](o: Option[T], fb: T) -> T {\n  match o {\n    Some(v) => v,\n    None => fb,\n  }\n}\nfn main() -> i32 {\n  let mut acc = 0;\n  let mut i = 0;\n  while i < 100 {\n    acc += pick(Some(i), -1);\n    acc += pick(None, 1);\n    let s: Option[string] = None;\n    acc += pick(s, "ab").len();\n    acc += pick(if i % 2 == 0 { Some("abc") } else { None }, "zz").len();\n    i += 1;\n  }\n  return acc;\n}\n', "", 5500],

  // ---- type laws: there is no usize ----
  // The integer types are i32, i64 and byte only; spec/overview.md once
  // advertised a `usize` that never existed. Both spellings must be rejected
  // with a clean unknown-type diagnostic.
  ["type/usize-annotation-reject", 'fn main() -> i32 {\n  let u: usize = 0;\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["type/usize-cast-reject", 'fn main() -> i32 {\n  let u = 0usize;\n  return u;\n}\n', "COMPILE-REJECT", 0],
  ["type/usize-as-cast-reject", 'fn main() -> i32 {\n  let u = 0 as usize;\n  return u;\n}\n', "COMPILE-REJECT", 0],
  // ---- tuples: build, access, types, destructure, equality, patterns ----
  // A tuple is an anonymous struct: heap object, RC-managed, dropped through
  // the ordinary struct walk. Every probe here ends at zero live objects.
  ["tuple/build-access", 'fn main() -> i32 {\n  let t = (10, "abc");\n  return t.0 + t.1.len();\n}\n', "", 13],
  ["tuple/nested-chain", 'fn main() -> i32 {\n  let t = (1, (2, 3));\n  return t.0 + t.1.0 + t.1.1;\n}\n', "", 6],
  ["tuple/type-positions", 'fn swap(t: (i32, string)) -> (string, i32) {\n  return (t.1, t.0);\n}\nfn main() -> i32 {\n  let s = swap((7, "hey"));\n  return s.1 * 10 + s.0.len();\n}\n', "", 73],
  ["tuple/annotation-adapt", 'fn main() -> i64 {\n  let p: (i64, f64) = (1, 2);\n  let q = (3i64, 4);\n  return p.0 * 100 + (p.1 as i64) * 10 + q.0;\n}\n', "", 123n],
  ["tuple/destructure-leak", 'fn main() -> i32 {\n  let t = (5, "abcdef");\n  let (n, _) = t;\n  let (x, s) = (2, "hey");\n  return n * 100 + x * 10 + s.len();\n}\n', "", 523],
  ["tuple/destructure-nested", 'fn main() -> i32 {\n  let (a, (b, c)) = (1, (2, 3));\n  return a * 100 + b * 10 + c;\n}\n', "", 123],
  ["tuple/eq-and-neq", 'fn main() -> i32 {\n  let a = (1, "x", 3.0);\n  let b = (1, "x", 3.0);\n  let c = (1, "y", 3.0);\n  if a == b && a != c && !(a == c) {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["tuple/match-pattern", 'fn classify(t: (i32, string)) -> i32 {\n  match t {\n    (0, s) => {\n      return s.len();\n    }\n    (n, _) => {\n      return n;\n    }\n  }\n}\nfn main() -> i32 {\n  return classify((0, "abcd")) * 100 + classify((7, "y"));\n}\n', "", 407],
  ["tuple/in-aggregates", 'struct Holder {\n  pair: (i32, string)\n}\nenum Shape {\n  Pt((i32, i32)),\n  Origin\n}\nfn main() -> i32 {\n  let h = Holder {\n    pair: (4, "xy")\n  };\n  let mut arr: Array[(i32, i32)] = Array.new();\n  arr.push((1, 2));\n  arr.push((3, 4));\n  let mut sum = 0;\n  for t in arr {\n    sum += t.0 + t.1;\n  }\n  match Shape.Pt((8, 9)) {\n    Shape.Pt(pt) => {\n      sum += pt.0 * pt.1;\n    }\n    Shape.Origin => {}\n  }\n  return h.pair.0 + h.pair.1.len() + sum;\n}\n', "", 88],
  ["tuple/loop-10k-no-leak", 'fn main() -> i64 {\n  let mut acc: i64 = 0;\n  for i in 0..10000 {\n    let (a, b) = (i, i as i64);\n    acc += a as i64 + b;\n  }\n  return acc;\n}\n', "", 99990000n],
  ["tuple/in-option-payload", 'fn main() -> i32 {\n  let mut m: Map[i32, (i32, i32)] = Map.new();\n  m.set(1, (10, 2));\n  match m.get(1) {\n    Some((a, b)) => {\n      return a * b;\n    }\n    None => {\n      return 0;\n    }\n  }\n}\n', "", 20],
  ["tuple/field-oob-reject", 'fn main() -> i32 {\n  let t = (1, 2);\n  return t.9;\n}\n', "COMPILE-REJECT", 0],
  ["tuple/single-element-reject", 'fn main() -> i32 {\n  let x = (1,);\n  return x;\n}\n', "COMPILE-REJECT", 0],
  ["tuple/assign-field-reject", 'fn main() -> i32 {\n  let mut t = (1, 2);\n  t.0 = 5;\n  return t.0;\n}\n', "COMPILE-REJECT", 0],

  // ---- operator traits: compile-time dispatch through impl blocks ----
  ["op/add-vec2", 'struct Vec2 {\n  x: i32,\n  y: i32\n}\nimpl Add for Vec2 {\n  fn add(self, other: Vec2) -> Vec2 {\n    return Vec2 {\n      x: self.x + other.x,\n      y: self.y + other.y\n    };\n  }\n}\nfn main() -> i32 {\n  let c = Vec2 {\n    x: 1,\n    y: 2\n  } + Vec2 {\n    x: 10,\n    y: 20\n  };\n  return c.x * 100 + c.y;\n}\n', "", 1122],
  ["op/arith-traits", 'struct N {\n  v: i32\n}\nimpl Sub for N {\n  fn sub(self, other: N) -> N {\n    return N { v: self.v - other.v };\n  }\n}\nimpl Mul for N {\n  fn mul(self, other: N) -> N {\n    return N { v: self.v * other.v };\n  }\n}\nimpl Div for N {\n  fn div(self, other: N) -> N {\n    return N { v: self.v / other.v };\n  }\n}\nimpl Rem for N {\n  fn rem(self, other: N) -> N {\n    return N { v: self.v % other.v };\n  }\n}\nfn main() -> i32 {\n  let a = N { v: 103 };\n  let b = N { v: 10 };\n  let d = (a - b) / b;\n  let r = (a - b) % b;\n  return d.v * 100 + r.v * 10 + (b * b).v;\n}\n', "", 1030],
  ["op/neg", 'struct Balance {\n  cents: i32\n}\nimpl Neg for Balance {\n  fn neg(self) -> Balance {\n    return Balance { cents: -self.cents };\n  }\n}\nfn main() -> i32 {\n  return -Balance { cents: 42 }.cents + 100;\n}\n', "", 58],
  ["op/bitwise-traits", 'struct Flags {\n  bits: i32\n}\nimpl BitAnd for Flags {\n  fn bitand(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits & other.bits };\n  }\n}\nimpl BitOr for Flags {\n  fn bitor(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits | other.bits };\n  }\n}\nimpl BitXor for Flags {\n  fn bxor(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits ^ other.bits };\n  }\n}\nimpl Shl for Flags {\n  fn shl(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits << other.bits };\n  }\n}\nimpl Shr for Flags {\n  fn shr(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits >> other.bits };\n  }\n}\nfn main() -> i32 {\n  let a = Flags { bits: 12 };\n  let b = Flags { bits: 10 };\n  return (a & b).bits * 10000 + (a | b).bits * 100 + (a ^ b).bits + (a >> b).bits * 0 + 1;\n}\n', "", 81407],
  ["op/eq-neq", 'struct Tag {\n  name: string\n}\nimpl Eq for Tag {\n  fn eq(self, other: Tag) -> bool {\n    return self.name == other.name;\n  }\n}\nfn main() -> i32 {\n  let a = Tag { name: "alpha" };\n  let b = Tag { name: "alpha" };\n  let c = Tag { name: "beta" };\n  let mut hits = 0;\n  if a == b {\n    hits += 1;\n  }\n  if a != c {\n    hits += 10;\n  }\n  if a == c {\n    hits = 99;\n  }\n  return hits;\n}\n', "", 11],
  ["op/enum-receiver", 'enum Amount {\n  Val(i32),\n  Zero\n}\nimpl Add for Amount {\n  fn add(self, other: Amount) -> Amount {\n    match self {\n      Amount.Val(v) => {\n        match other {\n          Amount.Val(w) => {\n            return Amount.Val(v + w);\n          }\n          Amount.Zero => {\n            return Amount.Val(v);\n          }\n        }\n      }\n      Amount.Zero => {\n        return other;\n      }\n    }\n  }\n}\nfn total(a: Amount) -> i32 {\n  match a {\n    Amount.Val(v) => {\n      return v;\n    }\n    Amount.Zero => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return total(Amount.Val(4) + Amount.Zero) * 10 + total(Amount.Zero + Amount.Val(3));\n}\n', "", 43],
  ["op/generic-bound", 'struct Vec {\n  x: i32,\n  y: i32\n}\nimpl Add for Vec {\n  fn add(self, other: Vec) -> Vec {\n    return Vec {\n      x: self.x + other.x,\n      y: self.y + other.y\n    };\n  }\n}\nfn twice[T: Add](v: T) -> T {\n  return v + v;\n}\nfn main() -> i32 {\n  let w = twice(Vec { x: 3, y: 4 });\n  return w.x * 10 + w.y;\n}\n', "", 68],
  ["op/generic-trait-impl", 'struct Box[T] {\n  v: T\n}\nimpl Add for Box[T] {\n  fn add(self, other: Box[T]) -> Box[T] {\n    return Box { v: self.v + other.v };\n  }\n}\nfn main() -> i32 {\n  let a: Box[i32] = Box { v: 20 };\n  let b: Box[i32] = Box { v: 22 };\n  return (a + b).v;\n}\n', "", 42],
  ["op/string-result-no-leak", 'struct Name {\n  first: string,\n  last: string\n}\nimpl Add for Name {\n  fn add(self, other: Name) -> Name {\n    return Name {\n      first: self.first + other.first,\n      last: self.last + other.last\n    };\n  }\n}\nfn main() -> i32 {\n  let c = Name {\n    first: "ada",\n    last: "lovelace"\n  } + Name {\n    first: "grace",\n    last: "hopper"\n  };\n  return c.first.len() * 100 + c.last.len();\n}\n', "", 814],
  ["op/primitive-reject", 'impl Add for i32 {\n  fn add(self, other: i32) -> i32 {\n    return self + other;\n  }\n}\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- the checked trait family (std/checked): the wrap/saturate bounds' ----
  // ---- exactness law. Satisfaction is impl-keyed, so the builtin machine ----
  // ---- ops never answer a checked bound; the bound-driven dispatch is    ----
  // ---- bit-exact two's complement; the refusal laws stay intact beside   ----
  // ---- the family (the E0231/E0208/E0236 refusals pin in the runner's    ----
  // ---- inline probes, which carry the diagnostic codes).                 ----
  // The bound-driven wrap accumulator: one generic body, dispatched through
  // std/checked's registered impl, answering the exact two's-complement wrap
  // of 2147483647 + 5 + 5 — the bound means the wrap law and delivers it.
  ["checked/trait-satisfaction-run", `STDDEP import "std/checked";

fn sumWrap[T: checked.WrappingAdd](xs: Array[T]) -> T {
  let mut acc = xs.get(0);
  let mut i = 1;
  while i < xs.len() {
    acc = acc.wrappingAdd(xs.get(i));
    i += 1;
  }
  acc
}

fn main() -> i32 {
  let xs: Array[i32] = [2147483647, 5, 5];
  println(sumWrap(xs));
  0
}
`, "-2147483639\n", 0],

  // ---- Cmp: ordering operators through impl Cmp (cmp returns i32; the ----
  // ---- operators read only its sign), plus the rejections of the law. ----
  // All four ordering operators from one cmp method, leak-checked.
  ["op/cmp-all-four", 'struct V {\n  n: i32\n}\nimpl Cmp for V {\n  fn cmp(self, other: V) -> i32 {\n    if self.n < other.n {\n      return -1;\n    }\n    if self.n > other.n {\n      return 1;\n    }\n    return 0;\n  }\n}\nfn main() -> i32 {\n  let a = V { n: 5 };\n  let b = V { n: 7 };\n  let c = V { n: 5 };\n  let mut acc = 0;\n  if a < b {\n    acc += 1;\n  }\n  if b > a {\n    acc += 10;\n  }\n  if a <= c {\n    acc += 100;\n  }\n  if b >= a {\n    acc += 1000;\n  }\n  if a > b {\n    acc = 99;\n  }\n  return acc;\n}\n', "", 1111],
  // The cmp result may be any negative/zero/positive i32 (here a subtraction).
  ["op/cmp-sign-only", 'struct Temp {\n  tenths: i32\n}\nimpl Cmp for Temp {\n  fn cmp(self, other: Temp) -> i32 {\n    return self.tenths - other.tenths;\n  }\n}\nfn main() -> i32 {\n  let cold = Temp { tenths: -50 };\n  let hot = Temp { tenths: 300 };\n  let mut hits = 0;\n  if cold < hot {\n    hits += 1;\n  }\n  if hot >= hot && cold <= cold {\n    hits += 10;\n  }\n  return hits;\n}\n', "", 11],
  // Ordering with string fields: the impl builds and drops strings, the
  // operator sites stay leak-free.
  ["op/cmp-string-no-leak", 'struct S {\n  name: string\n}\nimpl Cmp for S {\n  fn cmp(self, other: S) -> i32 {\n    if self.name.len() < other.name.len() {\n      return -1;\n    }\n    if self.name.len() > other.name.len() {\n      return 1;\n    }\n    return 0;\n  }\n}\nfn main() -> i32 {\n  let a = S { name: "ab" };\n  let b = S { name: "abcd" };\n  if a < b && b > a && a <= a {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // A Cmp bound admits the ordering operators on the type parameter.
  ["op/cmp-generic-bound", 'struct V {\n  n: i32\n}\nimpl Cmp for V {\n  fn cmp(self, other: V) -> i32 {\n    if self.n < other.n {\n      return -1;\n    }\n    if self.n > other.n {\n      return 1;\n    }\n    return 0;\n  }\n}\nfn bigger[T: Cmp](x: T, y: T) -> T {\n  if y > x {\n    return y;\n  }\n  return x;\n}\nfn main() -> i32 {\n  let r = bigger(V { n: 4 }, V { n: 9 });\n  return r.n;\n}\n', "", 9],
  // Tuples order through the synthesized structural walk since eqcmp60
  // (the former equality-only refusal is retired with that landing): the
  // walk is lexicographic in member order — the first member decides, the
  // second breaks a tie — and a false comparison takes no branch.
  ["op/tuple-ordering-runs", 'fn main() -> i32 {\n  let a = (1, 2);\n  let b = (3, 4);\n  let c = (1, 9);\n  let d = (2, 0);\n  let mut acc = 0;\n  if a < b {\n    acc += 1;\n  }\n  if c < d {\n    acc += 10;\n  }\n  if b < a {\n    acc = 99;\n  }\n  return acc;\n}\n', "", 11],
  // Tuples order lexicographically (the synthesized walk: members in
  // declaration order), equality included — the old equality-only law
  // flipped when the Eq/Cmp synthesis landed.
  ["op/tuple-ordering", 'fn main() -> i32 {\n  let a = (1, 2);\n  let b = (3, 4);\n  if a < b && b > a && a <= b && !(b < a) {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["op/tuple-equality", 'fn main() -> i32 {\n  let a = (1, 2);\n  let b = (1, 2);\n  let c = (1, 3);\n  if a == b && a != c && c >= a {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // Primitives keep their built-in comparisons: impl Cmp for i32 is rejected.
  ["op/cmp-primitive-reject", 'impl Cmp for i32 {\n  fn cmp(self, other: i32) -> i32 {\n    return self - other;\n  }\n}\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  // The Cmp contract is cmp(self, other: T) -> i32; another return type is
  // rejected by the ordinary trait-completeness check.
  ["op/cmp-return-non-i32-reject", 'struct V {\n  n: i32\n}\nimpl Cmp for V {\n  fn cmp(self, other: V) -> bool {\n    return true;\n  }\n}\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  // std/math's scalar trio (min/max/clamp, the one T: Cmp walk per name):
  // the positive face rides the std package end to end — the bare i32
  // literals default the parameter, the suffix spellings instantiate it,
  // the tie answers the first argument, char orders by code point.
  ["op/math-scalar-generic-widths", "STDDEP import \"std/math\";\nfn main() -> i64 {\n  let wide = math.max(-3000000000i64, 5i64);\n  let mut acc: i64 = wide;\n  acc += math.min(3, 9) * 10;\n  acc += math.max(3, 9) * 100;\n  acc += math.clamp(-4, 0, 255);\n  acc += math.clamp(300i64, 0i64, 255i64) * 1000;\n  acc += math.min(2.5f32, 1.5f32) as i64 * 10000;\n  acc += math.min('m', 'a') as i32 as i64 * 100000;\n  acc += math.max(7i64, 7i64) * 1000000;\n  acc\n}\n", "", 16965935n],
  // ...and the negative faces. The bound refuses the types the ordering law does
  // not reach — bool and string carry no Cmp on any spelling — and a
  // struct whose field the structural walk cannot order refuses too; each
  // refusal names the trait, the bound parameter and the generic.
  ["op/math-min-bool-reject", "STDDEP import \"std/math\";\nfn main() -> i32 {\n  let a = math.min(true, false);\n  return a as i32;\n}\n", "COMPILE-REJECT 'bool' does not implement 'Cmp' (bound of parameter 'T' in 'math.min')", 0],
  ["op/math-max-string-reject", "STDDEP import \"std/math\";\nfn main() -> i32 {\n  let b = math.max(\"x\", \"y\");\n  return b.len();\n}\n", "COMPILE-REJECT 'string' does not implement 'Cmp' (bound of parameter 'T' in 'math.max')", 0],
  ["op/math-clamp-unorderable-struct-reject", "STDDEP import \"std/math\";\nstruct S {\n  name: string,\n}\nfn main() -> i32 {\n  let c = math.clamp(S { name: \"a\" }, S { name: \"b\" }, S { name: \"c\" });\n  return c.name.len();\n}\n", "COMPILE-REJECT 'S' does not implement 'Cmp' (bound of parameter 'T' in 'math.clamp')", 0],

  // ---- Compound assignment on overloaded operator types: x += y lowers ----
  // ---- to the trait call with the result stored back (same RC law as   ----
  // ---- x = x + y); primitives and strings keep their fast paths.       ----
  ["op/compound-add-local", 'struct Name {\n  first: string,\n  last: string\n}\nimpl Add for Name {\n  fn add(self, other: Name) -> Name {\n    return Name {\n      first: self.first + other.first,\n      last: self.last + other.last\n    };\n  }\n}\nfn main() -> i32 {\n  let mut a = Name {\n    first: "ada",\n    last: "lovelace"\n  };\n  let b = Name {\n    first: "grace",\n    last: "hopper"\n  };\n  a += b;\n  return a.first.len() * 100 + a.last.len();\n}\n', "", 814],
  // The old value drops each iteration: 100 appends stay leak-free.
  ["op/compound-add-loop", 'struct Name {\n  first: string\n}\nimpl Add for Name {\n  fn add(self, other: Name) -> Name {\n    return Name { first: self.first + other.first };\n  }\n}\nfn main() -> i32 {\n  let mut a = Name { first: "x" };\n  for i in 0..100 {\n    a += Name { first: "y" };\n  }\n  return a.first.len();\n}\n', "", 101],
  // Compound assignment on a struct field routes through the impl too.
  ["op/compound-add-field", 'struct Acc {\n  n: i32\n}\nimpl Add for Acc {\n  fn add(self, other: Acc) -> Acc {\n    return Acc { n: self.n + other.n };\n  }\n}\nstruct Holder {\n  acc: Acc\n}\nfn main() -> i32 {\n  let mut h = Holder { acc: Acc { n: 10 } };\n  h.acc += Acc { n: 32 };\n  return h.acc.n;\n}\n', "", 42],
  // ...and on a captured 'let mut' variable, whose write goes through the
  // shared cell.
  ["op/compound-add-cell", 'struct Acc {\n  n: i32\n}\nimpl Add for Acc {\n  fn add(self, other: Acc) -> Acc {\n    return Acc { n: self.n + other.n };\n  }\n}\nfn main() -> i32 {\n  let mut x = Acc { n: 10 };\n  let bump = fn() -> unit {\n    x += Acc { n: 32 };\n  };\n  bump();\n  return x.n;\n}\n', "", 42],
  // Shift compound forms route through Shl/Shr like the binary operators.
  ["op/compound-shl-trait", 'struct Flags {\n  bits: i32\n}\nimpl Shl for Flags {\n  fn shl(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits << other.bits };\n  }\n}\nimpl Shr for Flags {\n  fn shr(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits >> other.bits };\n  }\n}\nfn main() -> i32 {\n  let mut f = Flags { bits: 12 };\n  f <<= Flags { bits: 10 };\n  f >>= Flags { bits: 0 };\n  return f.bits;\n}\n', "", 12288],
  // Plain string += keeps its in-place fold: no trait routing for strings.
  ["op/compound-string-fast-path", 'struct Wrap {\n  s: string\n}\nimpl Add for Wrap {\n  fn add(self, other: Wrap) -> Wrap {\n    return Wrap { s: self.s + other.s };\n  }\n}\nfn main() -> i32 {\n  let mut w = Wrap { s: "a" };\n  w += Wrap { s: "b" };\n  let mut s = "x";\n  s += "y";\n  s += "z";\n  return w.s.len() * 10 + s.len();\n}\n', "", 23],
  // No impl, no compound form: the diagnostic names the missing trait.
  ["op/compound-no-impl-reject", 'struct V {\n  n: i32\n}\nfn main() -> i32 {\n  let mut a = V { n: 1 };\n  let b = V { n: 2 };\n  a += b;\n  return a.n;\n}\n', "COMPILE-REJECT", 0],

  // ---- for over Map[K, V]: the live table, the fail-fast modification rule ----
  // The loop walks the table's own slots in slot order (hash-table order,
  // deliberately unspecified); a set/add/remove on the SAME table bumps its
  // modification counter and the next iteration check traps (TRAP-KIND
  // probes below). An add of a held element, an absent remove and another
  // table's writes change nothing and never trip the walk.
  ["formap/pairs-sum", 'fn main() -> i64 {\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(4, 40);\n  m.set(2, 20);\n  m.set(9, 90);\n  m.set(4, 40);\n  let mut acc: i64 = 0;\n  for (k, v) in m {\n    acc += k as i64 * v as i64;\n  }\n  return acc;\n}\n', "", 1010n],
  ["formap/kv-whole-pair", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 3);\n  m.set("bb", 7);\n  let mut total = 0;\n  for kv in m {\n    total += kv.1 * kv.0.len();\n  }\n  return total;\n}\n', "", 17],
  ["formap/string-keys-leak", 'fn main() -> i32 {\n  let mut m: Map[string, string] = Map.new();\n  m.set("alpha", "aa");\n  m.set("beta", "bbb");\n  m.set("alpha", "cc");\n  let mut n = 0;\n  for (k, v) in m {\n    n += k.len() + v.len();\n  }\n  return n;\n}\n', "", 14],
  ["formap/wide-value", 'fn main() -> i64 {\n  let mut m: Map[string, i64] = Map.new();\n  m.set("x", 100);\n  m.set("yy", 20);\n  let mut acc: i64 = 0;\n  for (k, v) in m {\n    acc += k.len() as i64 * v;\n  }\n  return acc;\n}\n', "", 140n],
  ["formap/i64-key", 'fn main() -> i64 {\n  let mut m: Map[i64, i32] = Map.new();\n  m.set(10, 4);\n  m.set(20, 5);\n  let mut acc: i64 = 0;\n  for (k, v) in m {\n    acc += k / 10 + v as i64;\n  }\n  return acc;\n}\n', "", 12n],
  ["formap/f64-value", 'fn main() -> i32 {\n  let mut m: Map[i32, f64] = Map.new();\n  m.set(1, 2.5);\n  m.set(2, 3.5);\n  let mut acc = 0;\n  for (_, v) in m {\n    acc += v as i32;\n  }\n  return acc;\n}\n', "", 5],
  // The mutation the loop discovers: the record carries both generations
  // (2 at entry, 3 after the body's set) and the fixed message.
  ["formap/mutation-trap", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(1, 10);\n  m.set(2, 20);\n  let mut count = 0;\n  for (k, v) in m {\n    count += k + v;\n    m.set(100 + count, count);\n  }\n  return count;\n}\n',
    "TRAP-KIND", { kind: 11, index: 2, length: 3, msg: "map changed during iteration" }],
  // The other-table writes ride along: the walk completes, the other map grows.
  ["formap/other-map-writes", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(1, 10);\n  m.set(2, 20);\n  let mut other: Map[i32, i32] = Map.new();\n  let mut count = 0;\n  for (k, v) in m {\n    count += k + v;\n    other.set(100 + count, count);\n  }\n  return count * 10 + other.len();\n}\n', "", 332],
  // No-op shapes never trip: a held element's re-add and an absent remove.
  ["formap/noop-shapes-clean", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(1, 10);\n  m.set(2, 20);\n  let mut count = 0;\n  for (k, v) in m {\n    count += 1;\n    m.remove(99);\n  }\n  let mut s: Set[i32] = Set.new();\n  s.add(5);\n  let mut seen = 0;\n  for x in s {\n    s.add(x);\n    seen += 1;\n  }\n  return count * 10 + m.len() + seen;\n}\n', "", 23],
  // Removing a PRESENT key under the loop trips the same trap; the array
  // snapshot keys() returns stays the legal drain shape.
  ["formap/removal-trap", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  for i in 0..20 {\n    m.set(i, i * 2);\n  }\n  let mut seen = 0;\n  for (k, v) in m {\n    seen += 1;\n    m.remove(k);\n  }\n  return seen;\n}\n',
    "TRAP-KIND", { kind: 11, index: 20, length: 21, msg: "map changed during iteration" }],
  ["formap/drain-via-keys-array", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  for i in 0..20 {\n    m.set(i, i * 2);\n  }\n  let mut seen = 0;\n  for k in m.keys() {\n    seen += 1;\n    m.remove(k);\n  }\n  return seen * 100 + m.len();\n}\n', "", 2000],
  ["formap/empty", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  let mut n = 7;\n  for (k, v) in m {\n    n = 99;\n  }\n  for kv in m {\n    n = 99;\n  }\n  return n;\n}\n', "", 7],
  // The whole-pair form checks the same counter the flat form does.
  ["formap/kv-mutation-trap", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  for kv in m {\n    m.set("b", kv.1);\n  }\n  return 0;\n}\n',
    "TRAP-KIND", { kind: 11, index: 1, length: 2, msg: "map changed during iteration" }],
  // The mutation inside a CALLED function reports that call's own site (the
  // compiler test pins the exact line; this pins the record's shape).
  ["formap/callee-mutation-trap", 'fn bump(mut m: Map[string, i32]) {\n  m.set("z", 9);\n}\nfn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  for (k, v) in m {\n    bump(m);\n  }\n  return 0;\n}\n',
    "TRAP-KIND", { kind: 11, index: 1, length: 2, msg: "map changed during iteration" }],
  // Re-entry after the trap: the second main() call on the same instance
  // traps with the identical record — a trapped iteration poisons nothing.
  ["formap/mutation-trap-reentry", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(1, 1);\n  for (k, v) in m {\n    m.set(2, 2);\n  }\n  return 0;\n}\n',
    "TRAP-KIND", { kind: 11, index: 1, length: 2, msg: "map changed during iteration", reentry: true }],
  // The no-snapshot law, white-box: the loop allocates NOTHING — main's
  // call sites carry no rho_alloc (the table object allocates inside
  // rho_map_new), no snapshot helper, no pair builder; the walkers borrow
  // the receiver, and the single rho_dup site is the RC pass's loop-entry
  // read pair for the table local (2 ops per LOOP, never per iteration).
  ["iter/map-loop-alloc-free", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  m.set("bb", 2);\n  m.set("c", 3);\n  let mut t = 0;\n  for (k, v) in m {\n    t += v * k.len();\n  }\n  return t;\n}\n',
    "RCCOUNT", { want: 8, counts: { "rho_alloc": 0, "rho_dup": 1, "rho_set_elems": 0, "rho_map_pairs": 0, "rho_ht_live_b": 1, "rho_ht_key_b": 1, "rho_ht_val_b": 1 } }],
  ["iter/set-loop-alloc-free", 'fn main() -> i32 {\n  let mut s: Set[string] = Set.new();\n  s.add("alpha");\n  s.add("beta");\n  s.add("alpha");\n  let mut n = 0;\n  for e in s {\n    n += e.len();\n  }\n  return n;\n}\n',
    "RCCOUNT", { want: 9, counts: { "rho_alloc": 0, "rho_dup": 1, "rho_set_elems": 0, "rho_ht_live_b": 1, "rho_ht_key_b": 1 } }],
  // The string loop decodes in place: zero allocations, zero RC ops beyond
  // the immortal literal's frame-end drop, no Array[char] snapshot, one
  // decode call site — the borrowed twin, since the loop owns the string.
  ["iter/string-loop-alloc-free", 'fn main() -> i32 {\n  let mut n = 0;\n  for c in "h\u00e9llo w\u00f6rld" {\n    n += 1;\n  }\n  return n;\n}\n',
    "RCCOUNT", { want: 11, counts: { "rho_alloc": 0, "rho_dup": 0, "rho_str_chars": 0, "rho_str_decode_at_b": 1 } }],
  // The decode law is chars()' law: the loop and chars() agree element by
  // element, byte count and character count included (multibyte text).
  ["iter/string-decode-matches-chars", 'fn main() -> i32 {\n  let s = "h\u00e9llo w\u00f6rld! \u00fcn\u00efcode";\n  let mut a = 0;\n  let mut i = 0;\n  for c in s {\n    a += c as i32 * (i + 1);\n    i += 1;\n  }\n  let mut b = 0;\n  let mut j = 0;\n  for c in s.chars() {\n    b += c as i32 * (j + 1);\n    j += 1;\n  }\n  let mut k = 0;\n  for cc in s {\n    k += 1;\n  }\n  if a != b || i != j || k != j {\n    return 0 - 1;\n  }\n  return i * 10 + j;\n}\n', "", 220],
  ["formap/nested-destructure", 'fn main() -> i32 {\n  let mut m: Map[i32, (i32, i32)] = Map.new();\n  m.set(1, (10, 2));\n  m.set(2, (20, 3));\n  let mut acc = 0;\n  for (k, (a, _)) in m {\n    acc += k * a;\n  }\n  return acc;\n}\n', "", 50],
  ["formap/10k-no-leak", 'fn main() -> i64 {\n  let mut m: Map[i32, i32] = Map.new();\n  for i in 0..10000 {\n    m.set(i, 1);\n  }\n  let mut count: i64 = 0;\n  for (k, v) in m {\n    count += v as i64;\n  }\n  return count;\n}\n', "", 10000n],
  ["formap/map-type-reject", 'fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  for (k, v, extra) in m {\n    0;\n  }\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- Show: the one printing contract over user types ----
  // println over every compiler-provided default printer, each probe
  // leak-checked (the printers allocate; the program must end at zero).
  // Struct in source shape, nested string quoted.
  ["show/struct-source-shape", 'struct P {\n  x: i32,\n  tag: string\n}\nfn main() -> i32 {\n  println(P { x: 1, tag: "two" });\n  return 0;\n}\n', 'P { x: 1, tag: "two" }\n', 0],
  // Enum variants: payloadless bare, payload ones parenthesized.
  ["show/enum-source-shape", 'enum Tree {\n  Tip,\n  Fork(Tree, i32, Tree)\n}\nfn main() -> i32 {\n  println(Tree.Fork(Tree.Tip, 20, Tree.Tip));\n  println(Tree.Tip);\n  return 0;\n}\n', "Fork(Tip, 20, Tip)\nTip\n", 0],
  // Tuples and Option/Result render in their constructor shapes.
  ["show/tuple-shape", 'fn main() -> i32 {\n  println((3, "wasm"));\n  return 0;\n}\n', '(3, "wasm")\n', 0],
  ["show/option-result", 'fn main() -> i32 {\n  println(Some(3));\n  println(None);\n  println(Ok(1));\n  println(Err("bad"));\n  return 0;\n}\n', 'Some(3)\nNone\nOk(1)\nErr("bad")\n', 0],
  // Containers: nested arrays, quoted strings (the unambiguity law).
  ["show/array-nested-quoted", 'fn main() -> i32 {\n  println([[1, 2], [3]]);\n  println(["a", "b"]);\n  return 0;\n}\n', '[[1, 2], [3]]\n["a", "b"]\n', 0],
  // Map and Set print in LOOP ORDER (the keys() snapshot order), stated,
  // not sorted: the pins below are the deterministic slot order for these
  // exact tables, not a sorted rendering.
  ["show/map-loop-order", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("rho", 4);\n  m.set("b", 2);\n  println(m);\n  return 0;\n}\n', '{"rho": 4, "b": 2}\n', 0],
  ["show/set-loop-order", 'fn main() -> i32 {\n  let mut s: Set[string] = Set.new();\n  s.add("x");\n  s.add("a");\n  println(s);\n  return 0;\n}\n', '{"x", "a"}\n', 0],
  // Bytes as 0x-prefixed lowercase hex; the empty buffer prints 0x.
  ["show/bytes-hex", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(0xde);\n  b.push(0xad);\n  b.push(0xbe);\n  b.push(0xef);\n  println(b);\n  println(Bytes.new());\n  return 0;\n}\n', "0xdeadbeef\n0x\n", 0],
  // The quoting law escapes with the lexer's spellings; control bytes go
  // out as \xNN, so the quoted rendering round-trips through the lexer.
  ["show/quote-escapes", 'fn main() -> i32 {\n  let a = ["a\\u{1}b\\u{7f}c\\nd"];\n  println(a);\n  return 0;\n}\n', '["a\\x01b\\x7fc\\nd"]\n', 0],
  // Interpolation renders composites inline (raw, unquoted).
  ["show/interp-composite", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let p = P { x: 7 };\n  let s = "p is ${p}!";\n  println(s);\n  return 0;\n}\n', "p is P { x: 7 }!\n", 0],
  // A user impl replaces the default at the print site.
  ["show/user-impl-wins", 'struct P {\n  x: i32\n}\nimpl Show for P {\n  fn show(self) -> string {\n    return "custom";\n  }\n}\nfn main() -> i32 {\n  println(P { x: 1 });\n  return 0;\n}\n', "custom\n", 0],
  // dyn Show: the vtable dispatch, two concrete types, leak-checked.
  ["show/dyn-print", 'struct P {\n  x: i32\n}\nimpl Show for P {\n  fn show(self) -> string {\n    return "P";\n  }\n}\nstruct Q {\n  y: i32\n}\nimpl Show for Q {\n  fn show(self) -> string {\n    return "Q";\n  }\n}\nfn main() -> i32 {\n  let a: dyn Show = P { x: 1 };\n  println(a);\n  let b: dyn Show = Q { y: 2 };\n  println(b);\n  return 0;\n}\n', "P\nQ\n", 0],
  // A T: Show bound materializes the printer at the generic call.
  ["show/bound-generic", 'struct P {\n  x: i32\n}\nfn dump[T: Show](v: T) -> i32 {\n  println(v);\n  return 0;\n}\nfn main() -> i32 {\n  return dump(P { x: 5 });\n}\n', "P { x: 5 }\n", 0],
  // Repeated prints in a loop: the printers compose with RC and stay at
  // zero live objects. The expected stdout is generated (100 lines).
  ["show/loop-no-leak", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let mut i = 0;\n  while i < 100 {\n    println(P { x: i });\n    i += 1;\n  }\n  return 0;\n}\n', SHOW_LOOP_OUT, 0],
  // A self-referential enum prints its spine; a true runtime cycle is the
  // stack-budget trap's business (the leak check stays the cycle detector).
  ["show/self-referential-enum", 'enum List {\n  Nil,\n  Cons(i32, List)\n}\nfn main() -> i32 {\n  let l = List.Cons(1, List.Cons(2, List.Nil));\n  println(l);\n  return 0;\n}\n', "Cons(1, Cons(2, Nil))\n", 0],
  // The refusals: a shape whose default cannot exist (a weak member has no
  // object to print) is refused with the Show voice at both sites.
  ["show/weak-member-reject", 'struct Other {\n  n: i32\n}\nstruct Holder {\n  w: Weak[Other]\n}\nfn main() -> i32 {\n  let o = Other { n: 1 };\n  let h = Holder { w: Weak.new(o) };\n  println(h);\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["show/no-show-interp-reject", 'struct Other {\n  n: i32\n}\nstruct Holder {\n  w: Weak[Other]\n}\nfn main() -> i32 {\n  let o = Other { n: 1 };\n  let h = Holder { w: Weak.new(o) };\n  let s = "${h}";\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- std library load-bearing laws ----
  // std/hash and std/math's whole bit layer rebuilds logical shifts from
  // the arithmetic `>>` with an explicit mask, and i64 halves feed i32
  // fields (`(n >> 32) & 0xFFFFF`). If the mask law breaks, every digest
  // and every IEEE bit reconstruction in std breaks with it.
  ["std-law/shift-mask-logical", 'fn main() -> i32 {\n  let v: i32 = -16777216;\n  return v >> 8 & 0xFFFFFF;\n}\n', "", 16711680],
  // The parse/math test methodology reads floats back through rho's
  // printer: signed zeros, infinities and NaN have exact spellings, and
  // 0.1 must round-trip through the shortest form.
  ["std-law/float-print-shapes", 'fn main() -> i32 {\n  println(-0.0);\n  println(1.0 / 0.0);\n  println(-1.0 / 0.0);\n  println(0.0 / 0.0);\n  println(0.1);\n  return 0;\n}\n', "-0.0\ninf\n-inf\nnan\n0.1\n", 0],
  // std/parse's grid compares `"${v}"` strings, so interpolation must
  // produce the identical shortest round-trip spelling as println.
["std-law/interp-f64-roundtrip", 'fn main() -> i32 {\n  let v = 0.1 + 0.2;\n  if "${v}" == "0.30000000000000004" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // std/text's ASCII case mapping and whitespace law run on `c as i32`
  // code-point arithmetic and the `(v - 32) as byte as char` chain.
  ["std-law/byte-char-cast-chain", 'fn main() -> i32 {\n  let c = \'d\';\n  let n = c as i32;\n  let up = (n - 32) as byte as char;\n  if up == \'D\' && (\' \' as i32) == 32 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],

  // ---- bounds-checked element access ----
  // Out-of-bounds is a checked runtime failure: the access fills the fixed
  // trap record (kind, index, length, source offset — see ir.ts) and traps.
  // The TRAP-OOB sentinel below expects the trap and reads the record; its
  // wantRet carries the expected [index, length]. The record's offset is the
  // failing access's byte offset in the source, which the CLI turns into
  // file:line:col — covered by the CLI tests, not duplicated here.
  // index == length is out of bounds too.
  ["bounds/oob-get-record", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.push(2);\n  a.push(3);\n  a.get(12)\n}\n', "TRAP-OOB", [12, 3]],
  // A negative index wraps to a huge unsigned value under the i32.ge_u check
  // and reports the negative value the program computed.
  ["bounds/negative-index-record", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  let i = 0 - 2;\n  a.get(i)\n}\n', "TRAP-OOB", [-2, 1]],
  // Popping an empty array is out of bounds (len - 1 wraps), with the record
  // naming index -1 against length 0.
  ["bounds/pop-empty-record", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.pop();\n  return 0;\n}\n', "TRAP-OOB", [-1, 0]],
  // The canonical loop elides its checks (range analysis) and still reads and
  // writes every element correctly, leak-free.
  ["bounds/elided-loop-sum", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 10 {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  for j in 0..a.len() {\n    s += a.get(j);\n    a.set(j, s);\n  }\n  let mut t = 0;\n  for j in 0..a.len() {\n    t += a.get(j);\n  }\n  return t;\n}\n', "", 165],
  // The Bytes element write checks like every other access: the record names
  // the whole `b[i]` write site's index against the length.
  ["bounds/bytes-write-oob-record", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(1);\n  b[1] = 2;\n  return b[0];\n}\n', "TRAP-OOB", [1, 1]],
  // A negative Bytes write index wraps unsigned under the check and reports
  // the value the program computed.
  ["bounds/bytes-write-negative-record", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(1);\n  let i = 0 - 3;\n  b[i] = 9;\n  return b[0];\n}\n', "TRAP-OOB", [-3, 1]],
  // getUnchecked is the proof-carried read: in-bounds it answers exactly
  // what get answers (here: the squares 0..25 and the pushed bytes), with
  // the bounds check elided at the site.
  ["bounds/array-get-unchecked", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 6 {\n    a.push(i * i);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    total += a.getUnchecked(j);\n    j += 1;\n  }\n  return total;\n}\n', "", 55],
  ["bounds/bytes-get-unchecked", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(10);\n  b.push(200);\n  b.push(3);\n  let mut total = 0;\n  let mut i = 0;\n  while i < b.len() {\n    total += b.getUnchecked(i);\n    i += 1;\n  }\n  return total;\n}\n', "", 213],
  // The slice law (bounds elision over slice receivers): the view's len word
  // is a value-struct member no alias can reach, so the counting proof
  // accepts it as a bound and DELETES the inline check group each s[i]
  // lowers to. The for-in shape elides its implicit element check and stays
  // leak-free (the window borrows the owner's storage; the view words are
  // copies).
  ["bounds/slice-forin-elided", 'fn windowSum(v: Slice[i32]) -> i32 {\n  let mut s = 0;\n  for x in v { s += x; }\n  s\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 6 { a.push(k * k); k += 1; }\n  windowSum(a[1..5])\n}\n', "", 30],
  // The slice law's interval half: the CONDITION-spelled bound (`while i <
  // v.len()`) is the same proof — the len word is a condition snapshot whose
  // re-derivation the body walk protects (a view's words can only change by
  // a rebind, refused) — so the condition-spelled walk computes the same
  // values with its inline check group deleted, and the window stays
  // leak-free. The counting-law twin above pins the pre-loaded spelling;
  // this probe pins the condition-spelled bound getting the same
  // elision.
  ["bounds/slice-condlen-elided", 'fn windowSum(v: Slice[i32]) -> i32 {\n  let mut s = 0;\n  let mut i = 0;\n  while i < v.len() { s += v[i] * 2; i += 1; }\n  s\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 6 { a.push(k * k); k += 1; }\n  windowSum(a[1..5])\n}\n', "", 60],
  // The slice law's pre-step gate: the step may have run before the second
  // s[i], whose observed value reaches the window's own length — the kept
  // check must fire there with the record naming both (the pre-step first
  // site still elides, pinned by the IR-shape probe below).
  ["bounds/slice-poststep-traps", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(3); a.push(1); a.push(4); a.push(1);\n  let s = a[0..4];\n  let n = s.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += s[i];\n    i += 1;\n    acc += s[i];\n  }\n  acc\n}\n', "TRAP-OOB", [4, 4]],
  // The field-path twin of the kept-check gate above: the view comes off a
  // struct field (`img.data[..]`), the loop is the same post-step shape,
  // and the kept check must fire with the same record. A red means the
  // elision started deleting checks it cannot prove for field-path views —
  // the security review's field-path elision probe.
  ["bounds/slice-fieldpath-poststep-traps", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let v = img.data[0..4];\n  let n = v.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += v[i];\n    i += 1;\n    acc += v[i];\n  }\n  acc\n}\n', "TRAP-OOB", [4, 4]],
  // The compound element spelling through a view (`s[j] *= 2`, `v[i] += b`)
  // is the read-modify-write of the slice law: the read carries the element's
  // heap flag (the same three-arg shape `s[i]` and the for-in loop variable
  // read through), the write-back is the plain form's unchecked set, and the
  // counting proof elides both in-loop checks. Root and re-slice legs, the
  // leak counter stays at zero (the read dups, the write releases the slot).
  ["bounds/slice-compound-assign", 'fn bump(mut v: Slice[i32], by: i32) -> i32 {\n  let mut i = 0;\n  while i < v.len() {\n    v[i] += by;\n    i += 1;\n  }\n  let mut total = 0;\n  for x in v { total += x; }\n  total\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 6 { a.push(k * k); k += 1; }\n  let mut s = a[1..5];\n  let mut j = 0;\n  while j < s.len() {\n    s[j] *= 2;\n    j += 1;\n  }\n  let t = s[1..4];\n  bump(t, 3) + s[0]\n}\n', "", 69],

  // ---- slice usability: field-path views, root reads, builtin == ----
  // The field-path view: `img.data[a..b]` roots at the OWNER object — the
  // view's owner word is a borrowed read of the field's reference, the path
  // freezes against writes while the view lives, and the region dies with
  // the binding's scope. The pixel-walk shape (image rows over a struct
  // field), leak-checked.
  ["slice/fieldpath-view", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  let mut sum = 0;\n  for v in view { sum += v; }\n  return sum;\n}\n', "", 50],
  // The freeze is scoped: a per-iteration view of an outer root is legal
  // (the loop rule belongs to the binding move, whose silence is permanent;
  // the field-path freeze ends at the view's scope). The row-walk idiom.
  ["slice/fieldpath-per-iteration", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 4, h: 2, data: [1, 2, 3, 4, 5, 6, 7, 8] };\n  let mut total = 0;\n  for row in 0..img.h {\n    let v = img.data[row * img.w..row * img.w + img.w];\n    for px in v { total += px; }\n  }\n  return total;\n}\n', "", 36],
  // Reads observe under a live view: `img.data.len()`, `img.data[i]`, and
  // sibling-slot writes pass; the leak counter stays at zero.
  ["slice/fieldpath-reads-under-view", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  img.w = 3;\n  img.h = img.data.len() + view.len();\n  return img.w + img.h + img.data[0] / 10 + view[0];\n}\n', "", 30],
  // A view through `self.glyphs` in a const method and a mut method; the
  // sibling field write under the view is the freeze's precision.
  ["slice/fieldpath-self-view", 'struct Font { size: i32, glyphs: Array[i32] }\nimpl Font {\n  fn glyphSum(self) -> i32 {\n    let g = self.glyphs[1..3];\n    let mut s = 0;\n    for v in g { s += v; }\n    return s * self.size;\n  }\n  fn bumpSize(mut self) -> i32 {\n    let view = self.glyphs[0..2];\n    self.size = self.size + view.len();\n    return self.size + view[0];\n  }\n}\nfn main() -> i32 {\n  let f = Font { size: 5, glyphs: [10, 20, 30, 40] };\n  let mut f2 = Font { size: 100, glyphs: [11, 22, 33] };\n  return f.glyphSum() + f2.bumpSize();\n}\n', "", 363],
  // The freeze ends at the view's scope: rewriting the struct after the
  // view's block passes, and the new object hosts a fresh view.
  ["slice/fieldpath-scope-pop", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let mut n = 0;\n  if true {\n    let view = img.data[1..3];\n    n = view.len();\n  }\n  img = Image { w: 1, h: 1, data: [7, 8, 9] };\n  let v2 = img.data[0..3];\n  return n * 10 + v2.len();\n}\n', "", 23],
  // The root's observing reads: after `let s = xs[a..b]`, `xs.len()` and
  // `xs[i]` read the header and one element through the binding's own slot
  // (they extend nothing); push, set and reassignment still refuse (the
  // refusal probes pin those below, at the checker law section).
  ["slice/root-reads-after-slice", 'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2); xs.push(3);\n  let s = xs[0..2];\n  return xs.len() * 100 + xs[2] * 10 + s.len();\n}\n', "", 332],
  // Builtin `==` on Slice[T] over an Eq element: length gate, then the
  // element walk through each view's own bounds check; `!=` negates the
  // shared expansion. Leak-checked (the views hold no reference).
  // One binding yields one root view, so each comparison pairs fresh roots
  // (or re-slices one root view — `sa[2..4] == sb[2..4]` — the idiom the
  // probe pins at slice/eq-regions-roots).
  ["slice/eq-regions", 'fn main() -> i32 {\n  let a1 = [1, 2, 3, 4, 5]; let b1 = [7, 8, 3, 4, 5];\n  let a2 = [1, 2, 3, 4, 5]; let b2 = [7, 8, 3, 4, 9];\n  let a3 = [1, 2, 3, 4, 5]; let b3 = [7, 8, 3, 4, 9];\n  let mut n = 0;\n  if a1[2..4] == b1[2..4] { n += 1; }\n  if a2[2..5] != b2[2..5] { n += 1; }\n  if a3[3..4] == b3[3..4] { n += 1; }\n  return n;\n}\n', "", 3],
  ["slice/eq-regions-roots", 'fn main() -> i32 {\n  let a = [1, 2, 3, 4, 5];\n  let b = [7, 8, 3, 4, 9];\n  let sa = a[0..a.len()];\n  let sb = b[0..b.len()];\n  let mut n = 0;\n  if sa[2..4] == sb[2..4] { n += 1; }\n  if sa[2..5] != sb[2..5] { n += 1; }\n  return n;\n}\n', "", 2],
  // Byte views compare bytewise through the bytes helper; slice parameters
  // compare at the call (the view is a plain three-word value).
  ["slice/eq-bytes-and-params", 'fn sameRegion(a: Slice[i32], b: Slice[i32]) -> bool {\n  a == b\n}\nfn main() -> i32 {\n  let mut x = Bytes.new();\n  x.push(65); x.push(66); x.push(67);\n  let mut y = Bytes.new();\n  y.push(88); y.push(66); y.push(67);\n  let mut n = 0;\n  if x[1..3] == y[1..3] { n += 1; }\n  let p = [1, 2, 3];\n  let q = [9, 2, 3];\n  if sameRegion(p[1..3], q[1..3]) { n += 1; }\n  return n;\n}\n', "", 2],
  // The refusals stay: a slice creation over a literal, a second root view
  // over the same field path, an element write through the viewed chain
  // while a view is live, and `==` over a slice of non-Eq elements.
  ["slice/literal-reject", 'fn main() -> i32 {\n  let s = [1, 2][0..1];\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["slice/fieldpath-secondview-reject", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let v1 = img.data[0..2];\n  let v2 = img.data[2..4];\n  return v1.len() + v2.len();\n}\n', "COMPILE-REJECT", 0],
  ["slice/fieldpath-write-reject", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  img.data = [0, 0, 0, 0];\n  return view.len();\n}\n', "COMPILE-REJECT", 0],
  ["slice/eq-noneq-elem-reject", 'struct Point { x: i32, y: i32 }\nfn main() -> i32 {\n  let a = [Point { x: 1, y: 2 }];\n  let b = [Point { x: 1, y: 2 }];\n  if a[0..1] == b[0..1] { return 1; }\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  // The counting law's own post-step twin (the gap-spelled bound): the law
  // renaming by index identity alone reads a[n] unchecked where the
  // contract — and the interval path's twin above in this file — traps;
  // the rename gate refuses any site a step write may have executed before.
  ["bounds/counting-poststep-traps", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 3 { a.push(k * 10); k += 1; }\n  let n = a.len();\n  let mut s = 0;\n  let mut i = 0;\n  while i < n {\n    s += a.get(i);\n    i += 1;\n    s += a.get(i);\n  }\n  s\n}\n', "TRAP-OOB", [3, 3]],
  // The counting law's nested-step twin: a +1 write at nested-while depth
  // runs several times per outer iteration, so the counter passes the bound
  // while sites still see the loop's proof. The law now refuses the loop
  // outright and the fourth visit traps through the live checked helper.
  ["bounds/counting-nested-step-traps", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 3 { a.push(k * 10); k += 1; }\n  let n = a.len();\n  let mut s = 0;\n  let mut i = 0;\n  let mut j = 0;\n  while i < n {\n    while j < 5 {\n      s += a.get(i);\n      i += 1;\n      j += 1;\n    }\n  }\n  s\n}\n', "TRAP-OOB", [3, 3]],

  // ---- interval analysis (plain-local bounds, build-law lengths) ----
  // The fir-shaped loop: plain-local bounds (taps, total), the receiver
  // lengths pinned by build loops, and the hot indexes `cs.get(k2)` and
  // `xs.get(idx - k2)` over two nested inductions. The interval analysis
  // renames both sites; the checksum must be exact and the loop leak-free.
  // Values are dyadic f32s with small magnitudes, so f32 arithmetic is exact
  // and the checksum is a fixed integer.
  ["bounds/int-fir-elided", 'fn main() -> i64 {\n  let taps = 8;\n  let total = 40;\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < total {\n    xs.push(i as f32 * 0.25 - 2.0);\n    i += 1;\n  }\n  let mut cs: Array[f32] = Array.new();\n  let mut k = 0;\n  while k < taps {\n    cs.push(k as f32 * 0.5 + 1.0);\n    k += 1;\n  }\n  let mut acc: f32 = 0.0;\n  let mut idx = taps - 1;\n  while idx < total {\n    let mut k2 = 0;\n    while k2 < taps {\n      acc = acc + cs.get(k2) * xs.get(idx - k2);\n      k2 += 1;\n    }\n    idx += 1;\n  }\n  (acc * 100.0) as f64 as i64\n}\n', "", 191400n],
  // The checked twin: the same loop with the indexes made non-affine through
  // an identity `| 0`, a shape the interval analysis refuses. No force-checks
  // flag exists, so the twin source is the way to compare outputs — the two
  // probes must return the identical checksum (the elision changed nothing).
  ["bounds/int-fir-checked", 'fn main() -> i64 {\n  let taps = 8;\n  let total = 40;\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < total {\n    xs.push(i as f32 * 0.25 - 2.0);\n    i += 1;\n  }\n  let mut cs: Array[f32] = Array.new();\n  let mut k = 0;\n  while k < taps {\n    cs.push(k as f32 * 0.5 + 1.0);\n    k += 1;\n  }\n  let mut acc: f32 = 0.0;\n  let mut idx = taps - 1;\n  while idx < total {\n    let mut k2 = 0;\n    while k2 < taps {\n      acc = acc + cs.get(k2 | 0) * xs.get((idx - k2) | 0);\n      k2 += 1;\n    }\n    idx += 1;\n  }\n  (acc * 100.0) as f64 as i64\n}\n', "", 191400n],
  // The build law end to end: a build loop whose plain-local bound the pass
  // names exactly, then a read loop over the same bound — renamed and
  // leak-free.
  ["bounds/int-build-read", 'fn main() -> i32 {\n  let n = 100;\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  let mut j = 0;\n  while j < n {\n    s += a.get(j);\n    j += 1;\n  }\n  return s;\n}\n', "", 4950],
  // Adversarial, at the interval's edge: the step runs BEFORE the get, so the
  // observed value is one past the body-entry law (entry 0..2, observed
  // 1..3). A proof that ignored the step position would rename this loop and
  // silently read out of bounds; the check must still fire with kind 1.
  ["bounds/int-edge-step-before-site", 'fn main() -> i32 {\n  let n = 3;\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  let mut j = 0;\n  while j < n {\n    j += 1;\n    s += a.get(j);\n  }\n  return s;\n}\n', "TRAP-OOB", [3, 3]],
  // Adversarial, at the interval's edge: the index j * 2 reaches exactly the
  // length (j takes 0..4, so the last visit indexes 8 into 8 elements). The
  // length-minus-index-high difference is 0 — below the required slack — so
  // the site keeps its check and the trap fires with the record naming both.
  ["bounds/int-edge-mul2", 'fn main() -> i32 {\n  let n = 8;\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  let mut j = 0;\n  while j < 5 {\n    s += a.get(j * 2);\n    j += 1;\n  }\n  return s;\n}\n', "TRAP-OOB", [8, 8]],

  // ---- the counting law's compound condition (the lever's user-facing half) ----
  // The short-circuit spine `counter < end && REST` carries the same
  // evidence the simple form does, so its element reads elide. The
  // user-visible half: the elided loop runs exactly what the checked
  // spelling runs — the search finds its target at index 2, walks to the
  // bound on a miss (the proof's own edge — no read at the bound), and
  // the digit-classifier spine (a scalar-argument call over the read)
  // stops at the first non-digit. Leak-free: the elision changed nothing.
  ["bounds/compound-elided-in-range", 'fn find(a: Array[i32], t: i32) -> i32 {\n  let n = a.len();\n  let mut i = 0;\n  while i < n && a.get(i) != t {\n    i += 1;\n  }\n  i\n}\nfn classify(c: i32, radix: i32) -> i32 {\n  if c >= 48 && c < 48 + radix {\n    c - 48\n  } else {\n    -1\n  }\n}\nfn digitRun(cs: Array[i32]) -> i32 {\n  let n = cs.len();\n  let mut i = 0;\n  while i < n && classify(cs.get(i), 10) >= 0 {\n    i += 1;\n  }\n  i\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(7);\n  a.push(8);\n  a.push(9);\n  let at = find(a, 9);\n  let missing = find(a, 42);\n  let mut cs: Array[i32] = Array.new();\n  cs.push(53);\n  cs.push(51);\n  cs.push(75);\n  cs.push(57);\n  let digits = digitRun(cs);\n  if at != 2 { return 1; }\n  if missing != 3 { return 2; }\n  if digits != 2 { return 3; }\n  0\n}\n', "", 0],
  // The refusal keeps the check, user-visibly: the condition calls a fat
  // function (39 churn rounds — past the inline budget, so the call this
  // clause prices is real) WITH the array as an argument, so the compound
  // proof refuses the loop — a callee could reach the array through any
  // chain the pass does not track. This callee pops one element per call,
  // so the bound the proof saw is stale from the first iteration on: the
  // second body read runs at index 1 into a zero-length array, and the
  // kept check fires. A lever that elided here would read freed storage
  // silently — the probe reds instead.
  ["bounds/compound-fat-heap-arg-check-fires", 'fn shrinkProbe(mut xs: Array[i32], seed: i32) -> i32 {\n  let mut acc = seed;\n  acc = acc * 3 + 1 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 2 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 3 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 4 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 5 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 6 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 7 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 8 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 9 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 10 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 11 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 12 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 13 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 14 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 15 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 16 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 17 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 18 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 19 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 20 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 21 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 22 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 23 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 24 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 25 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 26 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 27 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 28 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 29 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 30 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 31 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 32 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 33 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 34 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 35 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 36 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 37 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 38 - acc / 7 + (acc % 97);\n  acc = acc * 3 + 39 - acc / 7 + (acc % 97);\n  xs.pop();\n  if acc >= 0 {\n    return 1;\n  }\n  0\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(10);\n  a.push(20);\n  let n = a.len();\n  let mut s = 0;\n  let mut i = 0;\n  while i < n && shrinkProbe(a, i) >= 0 {\n    s += a.get(i);\n    i += 1;\n  }\n  s\n}\n', "TRAP-OOB", [1, 0]],
  // The panic fires on an out-of-range path the compound shape does NOT
  // cover: the `<=` spelling is no `counter < end` proof, so the loop's
  // reads keep their checks — walking to the bound's end and reading AT
  // the length (the walk a miss drives past the last element) is caught,
  // with the record naming index == length.
  ["bounds/compound-uncovered-spelling-panics", 'fn firstMiss(a: Array[i32]) -> i32 {\n  let n = a.len();\n  let mut i = 0;\n  while i <= n && a.get(i) != 42 {\n    i += 1;\n  }\n  i\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.push(2);\n  firstMiss(a)\n}\n', "TRAP-OOB", [2, 2]],

  // ---- std second batch: laws the new units are built on ----
  // The return-struct mutation pattern (deque/pqueue/bitset): a struct
  // field of Array aliases one backing array, so a helper that mutates via
  // `set` and returns a fresh struct value advances one shared storage.
  ["std2/aliasing-return-struct", 'struct D {\n  a: Array[i32],\n  n: i32,\n}\nfn pushB(mut d: D, v: i32) -> D {\n  d.a.set(d.n, v);\n  let out = D { a: d.a, n: d.n + 1 };\n  out\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(0);\n  a.push(0);\n  let d0 = D { a: a, n: 0 };\n  let d1 = pushB(d0, 42);\n  let d2 = pushB(d1, 7);\n  d2.a.get(0) + d2.a.get(1) + d2.n\n}\n', "", 51],
  // Byte reassembly into an i64 by shift-and-or (bytesio/bits reads): the
  // big-endian assembly of 08 07 06 05 04 03 02 01 splits exactly into the
  // two expected 32-bit halves.
  ["std2/i64-byte-reassembly", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(8);\n  b.push(7);\n  b.push(6);\n  b.push(5);\n  b.push(4);\n  b.push(3);\n  b.push(2);\n  b.push(1);\n  let mut v: i64 = 0;\n  let mut i = 0;\n  while i < 8 {\n    v = v << 8 | b.get(i) as i64;\n    i += 1;\n  }\n  let hi = v >> 32 & 0xFFFFFFFFi64;\n  let lo = v & 0xFFFFFFFFi64;\n  if hi != 134678021 {\n    return 0;\n  }\n  if lo != 67305985 {\n    return 0;\n  }\n  1\n}\n', "", 1],
  // Amortized string += (base64/hex/fmt output building): 1 MiB assembled
  // from 262144 four-char appends stays fast, exact in length, leak-free.
  ["std2/string-append-1mib", 'fn main() -> i32 {\n  let mut out = "";\n  let mut i = 0;\n  while i < 262144 {\n    out += "ABCD";\n    i += 1;\n  }\n  out.len() % 2000000\n}\n', "", 1048576],

];

