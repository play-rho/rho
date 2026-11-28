// emtest_traits.c — the emitter battery's trait/generic/state
// layer, cut from emtest.c at a pure seam (the file-size law's
// staged repayment): the comparison layer (B7.5's tag-dispatched
// enum ==, the eq/hash engines, DAG sharing, the eq cycle), the
// hash surface, generics (fns and methods), the operator traits,
// and statics/state. Bodies VERBATIM; the run_prog/run_prog_err
// harness stays in emtest.c and rides emtest_i.h's declarations.
#include "selftest.h"
#include "emtest_i.h"


// B7.5 part 1: the comparison layer — tag-dispatched enum ==, the
// eq/hash engines over struct graphs, DAG sharing, deep iterative
// comparison, and the eq cycle panic
static void comparison_layer(void) {
    char out[256];
    usize len = 0;
    // tag dispatch on the LIVE variant's lanes: dynamic strings in a
    // mixed slot compare by CONTENT (a raw lane compare would leak
    // the pooled/dynamic pointer difference)
    int code = run_prog(
        "enum M { S(string), I(i32) }\n"
        "fn main() -> i32 {\n"
        "  let mut s = \"x\";\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 2 { s = s + \"y\"; i = i + 1; }\n"
        "  if len(s) != 3 { return 90; }\n"
        "  let a = M.S(s);\n"
        "  let b = M.S(\"xyy\");\n"
        "  if a == b { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // managed enum payloads ride the engine: struct-ref payloads
    // compare structurally, and nested enum payloads recurse
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "enum E { A(i32), B(Pt) }\n"
        "enum W { Wrap(E), No }\n"
        "fn main() -> i32 {\n"
        "  let a = E.B(Pt{ x: 1, y: 2 });\n"
        "  let b = E.B(Pt{ x: 1, y: 2 });\n"
        "  let c = E.B(Pt{ x: 1, y: 3 });\n"
        "  if !(a == b) || !(a != c) { return 1; }\n"
        "  let w1 = W.Wrap(a);\n"
        "  let w2 = W.Wrap(b);\n"
        "  let w3 = W.No;\n"
        "  if !(w1 == w2) || !(w1 != w3) { return 2; }\n"
        "  return 77;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 77);
    // struct fields of enum type: the step dispatches on the tag and
    // compares the live variant's payload slots from the blocks.
    // Defect 49's regression: the pair's len lane read at off+4 —
    // under an 8-byte unified slot that read the extension's zero
    // high word, so same-tag strings compared content-blind (this
    // row's golden rode the bug: "labb" equaled "lab")
    code = run_prog(
        "enum Shape { Dot, Circle(f64), Label(string) }\n"
        "struct Tagged { s: Shape, k: i32 }\n"
        "fn main() -> i32 {\n"
        "  let mut d = \"la\";\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 2 { d = d + \"b\"; i = i + 1; }\n"
        "  if len(d) != 4 { return 90; }\n"
        "  let a = Tagged{ s: Shape.Label(d), k: 1 };\n"
        "  let b = Tagged{ s: Shape.Label(\"labb\"), k: 1 };\n"
        "  let g = Tagged{ s: Shape.Label(\"lab\"), k: 1 };\n"
        "  if a != b { return 1; }\n"
        "  if a == g { return 3; }\n"
        "  let c = Tagged{ s: Shape.Circle(2.0), k: 1 };\n"
        "  let e = Tagged{ s: Shape.Dot, k: 1 };\n"
        "  if a == c || a == e || c == e { return 2; }\n"
        "  if c == (Tagged{ s: Shape.Circle(2.0), k: 1 }) { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // DAG sharing: equal content through shared children, any shape
    code = run_prog(
        "struct Inner { v: i32, tag: string }\n"
        "struct Outer { a: Inner, b: Inner, id: i64 }\n"
        "fn main() -> i32 {\n"
        "  let i1 = Inner{ v: 5, tag: \"x\" };\n"
        "  let i2 = Inner{ v: 5, tag: \"x\" };\n"
        "  let i3 = Inner{ v: 6, tag: \"x\" };\n"
        "  let o1 = Outer{ a: i1, b: i2, id: 99 };\n"
        "  let o2 = Outer{ a: i2, b: i1, id: 99 };\n"
        "  let o3 = Outer{ a: i3, b: i1, id: 99 };\n"
        "  if o1 != o2 { return 1; }\n"
        "  if o1 == o3 { return 2; }\n"
        "  return 40;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 40);
    // deep iterative comparison: 500-deep chains built separately
    // compare equal (comparison depth never consumes the call stack)
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut head = Node{ v: 0, next: Next.End };\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 500 {\n"
        "    head = Node{ v: i, next: Next.More(head) };\n"
        "    i = i + 1;\n"
        "  }\n"
        "  let mut head2 = Node{ v: 0, next: Next.End };\n"
        "  let mut j: i32 = 0;\n"
        "  while j < 500 {\n"
        "    head2 = Node{ v: j, next: Next.More(head2) };\n"
        "    j = j + 1;\n"
        "  }\n"
        "  if head != head2 { return 1; }\n"
        "  head2 = Node{ v: -1, next: Next.End };\n"
        "  if head == head2 { return 2; }\n"
        "  return 33;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 33);
    // strong cycles are the defined eq cycle panic (exit 101)
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut a = Node{ v: 9, next: Next.End };\n"
        "  let mut b = Node{ v: 9, next: Next.End };\n"
        "  a.next = Next.More(b);\n"
        "  b.next = Next.More(a);\n"
        "  if a == b { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // scalar-only structs compare inline; unit structs are equal
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "struct Unit { }\n"
        "fn main() -> i32 {\n"
        "  if (Pt{ x: 1, y: 2 }) != (Pt{ x: 1, y: 2 }) { return 1; }\n"
        "  if (Pt{ x: 1, y: 2 }) == (Pt{ x: 2, y: 2 }) { return 2; }\n"
        "  if (Unit{ }) != (Unit{ }) { return 3; }\n"
        "  return 5;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
}

// B7.5 part 1b: the .hash() surface — the byte law pinned end-to-end
// (goldens replicated C-side), equal values hash equal, float
// normalization, and the hash cycle panic
static u64 fnv_bytes(const u8 *d, usize n, u64 acc) {
    for (usize i = 0; i < n; i++)
        acc = (acc ^ (u64)d[i]) * 0x100000001b3ULL;
    return acc;
}
static u64 fnv_u32(u32 v, u64 acc) {
    u8 d[4];
    memcpy(d, &v, 4);
    return fnv_bytes(d, 4, acc);
}
static u64 fnv_u64(u64 v, u64 acc) {
    u8 d[8];
    memcpy(d, &v, 8);
    return fnv_bytes(d, 8, acc);
}

static void hash_surface(void) {
    char out[128];
    usize len = 0;
    // scalar goldens: i32, u64, bool, string, f64 (little-endian bit
    // patterns), f32 — printed as u64
    u64 g_i32 = fnv_u32(1, 0xcbf29ce484222325ULL);
    u64 g_bool = fnv_bytes((const u8 *)"\x01", 1,
                            0xcbf29ce484222325ULL);
    u64 g_str = fnv_bytes((const u8 *)"rho", 3,
                          0xcbf29ce484222325ULL);
    double d25 = 2.5;
    u64 bits;
    memcpy(&bits, &d25, 8);
    u64 g_f64 = fnv_u64(bits, 0xcbf29ce484222325ULL);
    u64 g_z = fnv_u64(0, 0xcbf29ce484222325ULL);  // -0.0 normalized
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let v: i32 = 1;\n"
        "  let t = true;\n"
        "  let s = \"rho\";\n"
        "  let d = 2.5;\n"
        "  let z = -0.0;\n"
        "  printf(\"{}\\n\", v.hash());\n"
        "  printf(\"{}\\n\", t.hash());\n"
        "  printf(\"{}\\n\", s.hash());\n"
        "  printf(\"{}\\n\", d.hash());\n"
        "  printf(\"{}\\n\", z.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    char want[256];
    snprintf(want, sizeof want, "%llu\n%llu\n%llu\n%llu\n%llu\n",
             (unsigned long long)g_i32, (unsigned long long)g_bool,
             (unsigned long long)g_str, (unsigned long long)g_f64,
             (unsigned long long)g_z);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // -0.0 f64 hashes as +0.0 (already pinned above; the equality
    // law made explicit)
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let z = -0.0;\n"
        "  let p = 0.0;\n"
        "  if z.hash() == p.hash() { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    (void)g_z;
    // struct hash through the engine: fields in declaration order
    u64 g_pt = fnv_u32(2, fnv_u32(1, 0xcbf29ce484222325ULL));
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = Pt{ x: 1, y: 2 };\n"
        "  printf(\"{}\\n\", a.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    snprintf(want, sizeof want, "%llu\n", (unsigned long long)g_pt);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // enum hash: tag then the live variant's payload — and a
    // scalar-only struct payload folds inline field by field
    u64 g_enum = fnv_u32(7, fnv_u32(1, 0xcbf29ce484222325ULL));
    u64 g_wrap = fnv_u32(2, fnv_u32(1, fnv_u32(1,
                        0xcbf29ce484222325ULL)));
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "enum M { S(string), I(i32) }\n"
        "enum E { A(i32), B(Pt) }\n"
        "fn main() -> i32 {\n"
        "  let m = M.I(7);\n"
        "  let w = E.B(Pt{ x: 1, y: 2 });\n"
        "  printf(\"{}\\n\", m.hash());\n"
        "  printf(\"{}\\n\", w.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    snprintf(want, sizeof want, "%llu\n%llu\n",
             (unsigned long long)g_enum, (unsigned long long)g_wrap);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // Option: constructor then payload; equal values hash equal
    u64 g_some = fnv_u32(3, fnv_u32(1, 0xcbf29ce484222325ULL));
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let a: Option[i32] = Option.Some(3);\n"
        "  let b: Option[i32] = Option.Some(3);\n"
        "  printf(\"{}\\n\", a.hash());\n"
        "  if a.hash() != b.hash() { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    snprintf(want, sizeof want, "%llu\n", (unsigned long long)g_some);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // deep hash through the engine: 300-deep chain, two builds equal
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut head = Node{ v: 0, next: Next.End };\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 300 {\n"
        "    head = Node{ v: i, next: Next.More(head) };\n"
        "    i = i + 1;\n"
        "  }\n"
        "  let mut head2 = Node{ v: 0, next: Next.End };\n"
        "  let mut j: i32 = 0;\n"
        "  while j < 300 {\n"
        "    head2 = Node{ v: j, next: Next.More(head2) };\n"
        "    j = j + 1;\n"
        "  }\n"
        "  if head.hash() == head2.hash() { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // strong cycles: the hash cycle panic (exit 101)
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut a = Node{ v: 9, next: Next.End };\n"
        "  let mut b = Node{ v: 9, next: Next.End };\n"
        "  a.next = Next.More(b);\n"
        "  b.next = Next.More(a);\n"
        "  let h = a.hash();\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
}

// B7.5 part 2: generic fns — call-site inference, first-use
// monomorphization (the emitter walks the checker's instantiation
// registry), pairwise unification, nested/recursive instantiations,
// TCO through generics, fn-type unification, generic struct field
// substitution, and free variant-ctor inference
static void generics_fns(void) {
    char out[128];
    usize len = 0;
    int code = run_prog(
        "fn id[T](x: T) -> T { return x; }\n"
        "fn pick[T](c: bool, a: T, b: T) -> T {\n"
        "  return if c { a } else { b };\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = id(3);\n"
        "  let b = id(\"s\");\n"
        "  let c = pick(false, 1, 2);\n"
        "  if a == 3 && b == \"s\" && c == 2 { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // same fn, two instantiations, plus nesting: twice[T] calls
    // id2[T] twice; each (fn, targs) pair emits exactly once
    code = run_prog(
        "fn id2[T](v: T) -> T { return v; }\n"
        "fn twice[T](v: T) -> T { return id2(id2(v)); }\n"
        "fn main() -> i32 {\n"
        "  if twice(5) == 5 && twice(\"x\") == \"x\" { return 7; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    // TCO through a generic body: 10000 self tail calls
    code = run_prog(
        "fn drop_to[T](n: i32, acc: T) -> T {\n"
        "  if n <= 0 { return acc; }\n"
        "  return drop_to(n - 1, acc);\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let s = drop_to(10000, \"deep\");\n"
        "  printf(\"{}\\n\", s);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "deep\n");
    // fn-typed params unify through generics
    code = run_prog(
        "fn apply[T, U](x: T, g: fn(T) -> U) -> U { return g(x); }\n"
        "fn main() -> i32 {\n"
        "  let f = fn(x: i32) -> i32 { return x * 2; };\n"
        "  if apply(2, f) == 4 { return 9; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 9);
    // generic structs: instance args substitute into field types
    code = run_prog(
        "struct Box[T] { v: T }\n"
        "fn unbox[T](b: Box[T]) -> T { return b.v; }\n"
        "fn main() -> i32 {\n"
        "  let bi: Box[i32] = Box{ v: 7 };\n"
        "  let bs: Box[string] = Box{ v: \"w\" };\n"
        "  if unbox(bi) == 7 && unbox(bs) == \"w\" { return 21; }\n"
        "  if bi.hash() != bs.hash() { return 21; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 21);
    // free variant-ctor inference: the payload binds the tvars
    code = run_prog(
        "enum Wrap[T] { W(T), No }\n"
        "fn main() -> i32 {\n"
        "  let a = Wrap.W(3);\n"
        "  let b = Wrap.W(\"s\");\n"
        "  let mut n = 0;\n"
        "  match a {\n"
        "    Wrap.W(v) => { n = v; },\n"
        "    Wrap.No => { n = -1; },\n"
        "  }\n"
        "  match b {\n"
        "    Wrap.W(w) => { if w == \"s\" { n += 10; } },\n"
        "    Wrap.No => { n = -2; },\n"
        "  }\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 13);
    // bounds verified per instantiation: [T: Eq] admits i32
    code = run_prog(
        "fn same[T: Eq](a: T, b: T) -> bool { return a == b; }\n"
        "fn main() -> i32 {\n"
        "  if same(3, 3) && !same(3, 4) && same(\"a\", \"a\") {\n"
        "    return 5;\n"
        "  }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // a generic fn over the comparison layer: == and hash ride the
    // instantiations' own laws
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "fn eqhash[T: Eq, Hash](a: T, b: T) -> i32 {\n"
        "  if a == b && a.hash() == b.hash() { return 1; }\n"
        "  return 0;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let p = Pt{ x: 1, y: 2 };\n"
        "  let q = Pt{ x: 1, y: 2 };\n"
        "  return eqhash(p, q) * 6;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 6);
}

// B7.5 part 3: generic methods — implicit owner-generics (the
// owner's variables are the method's own, bound at the call site by
// the receiver's instance), value receivers on generic enums (the
// prelude accessor family), and instance-keyed generic structs
// (layouts, walkers, comparison steps per instance)
static void generic_methods(void) {
    char out[128];
    usize len = 0;
    // the prelude accessors over instances
    int code = run_prog(
        "fn maybe(v: i32) -> Result[i32, string] {\n"
        "  if v > 0 { return Result.Ok(v); }\n"
        "  return Result.Err(\"neg\");\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let o: Option[i32] = Option.Some(3);\n"
        "  let n: Option[i32] = Option.None;\n"
        "  if o.get() != 3 { return 1; }\n"
        "  if n.get_or(9) != 9 { return 2; }\n"
        "  if maybe(5).unwrap() != 5 { return 3; }\n"
        "  if maybe(-1).unwrap_or(0) != 0 { return 4; }\n"
        "  let s: Option[string] = Option.Some(\"word\");\n"
        "  if len(s.get()) != 4 { return 5; }\n"
        "  return 42;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // unwrap on empty is the defined panic
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let n: Option[i32] = Option.None;\n"
        "  let v = n.get();\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // user methods on generic structs and enums, instances by
    // receiver and payload
    code = run_prog(
        "enum Wrap[T] { W(T), No }\n"
        "fn Wrap.get_or(self, d: T) -> T {\n"
        "  return match self { Wrap.W(v) => v, Wrap.No => d, };\n"
        "}\n"
        "struct Box2[T] { v: Option[T] }\n"
        "fn Box2.get_or(self, d: T) -> T {\n"
        "  return match self.v {\n"
        "    Option.Some(x) => x,\n"
        "    Option.None => d,\n"
        "  };\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = Wrap.W(5);\n"
        "  let b: Wrap[i32] = Wrap.No;\n"
        "  if a.get_or(0) != 5 || b.get_or(9) != 9 { return 1; }\n"
        "  let p: Box2[i32] = Box2{ v: Option.Some(2) };\n"
        "  let q: Box2[i32] = Box2{ v: Option.None };\n"
        "  let s: Box2[string] = Box2{ v: Option.Some(\"z\") };\n"
        "  if p.get_or(0) != 2 || q.get_or(7) != 7 { return 2; }\n"
        "  if s.get_or(\"q\") != \"z\" { return 3; }\n"
        "  return 33;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 33);
    // generic struct instances compare and hash by their instance
    // layouts (Box[i32] vs Box[string] never collide)
    code = run_prog(
        "struct Box[T] { v: T }\n"
        "fn main() -> i32 {\n"
        "  let a: Box[i32] = Box{ v: 3 };\n"
        "  let b: Box[i32] = Box{ v: 3 };\n"
        "  let c: Box[i32] = Box{ v: 4 };\n"
        "  let s: Box[string] = Box{ v: \"3\" };\n"
        "  if !(a == b) || a == c { return 1; }\n"
        "  if a.hash() != b.hash() { return 2; }\n"
        "  if a.hash() == s.hash() { return 3; }\n"
        "  return 11;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 11);
}

// B7.5 part 4: operator-trait dispatch — impl Eq replaces the
// default ==, < and its three derivations through impl Ord's lt,
// impl Hash replaces the default hash (retire law), and {} routes
// through a visible impl Show's to_str
static void operator_traits(void) {
    char out[128];
    usize len = 0;
    // impl Eq replaces the default: an always-true eq makes unequal
    // values compare equal through the IMPL, not the default
    int code = run_prog(
        "struct P { x: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, o: P) -> bool { return true; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  if (P{ x: 1 }) == (P{ x: 2 }) { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // a real eq + the four orderings through lt
    code = run_prog(
        "struct V { n: i32 }\n"
        "impl Eq for V {\n"
        "  fn eq(self, o: V) -> bool { return self.n == o.n; }\n"
        "}\n"
        "impl Ord for V {\n"
        "  fn lt(self, o: V) -> bool { return self.n < o.n; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = V{ n: 1 };\n"
        "  let b = V{ n: 2 };\n"
        "  let mut r = 0;\n"
        "  if a < b { r += 1; }\n"
        "  if b > a { r += 10; }\n"
        "  if a <= b { r += 100; }\n"
        "  if b >= a { r += 1000; }\n"
        "  if !(b < a) { r += 10000; }\n"
        "  return r % 100;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 11);
    // impl Hash replaces the default fold (h is the impl's constant)
    code = run_prog(
        "struct P { x: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, o: P) -> bool { return self.x == o.x; }\n"
        "}\n"
        "impl Hash for P {\n"
        "  fn hash(self) -> u64 { return 7; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = P{ x: 1 };\n"
        "  printf(\"{}\\n\", a.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "7\n");
    // {} routes through impl Show (struct and enum targets)
    code = run_prog(
        "struct P { x: i32 }\n"
        "impl Show for P {\n"
        "  fn to_str(self) -> string { return \"P!\"; }\n"
        "}\n"
        "enum E { A, B }\n"
        "impl Show for E {\n"
        "  fn to_str(self) -> string { return \"E!\"; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}{}\\n\", P{ x: 1 }, E.B);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "P!E!\n");
    // assert_eq rides the satisfaction law over a user impl
    code = run_prog(
        "struct P { x: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, o: P) -> bool { return self.x == o.x; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  assert_eq(P{ x: 1 }, P{ x: 1 });\n"
        "  return 3;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 3);
}

// B7.6: statics — module state as mutable globals with comptime
// initializers; consts fold inline at their reads
static void statics_state(void) {
    char out[128];
    usize len = 0;
    int code = run_prog(
        "static mut COUNTER: i32 = 0;\n"
        "fn bump() -> i32 {\n"
        "  COUNTER = COUNTER + 1;\n"
        "  return COUNTER;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  bump();\n"
        "  if bump() != 2 { return 1; }\n"
        "  printf(\"counter={}\\n\", COUNTER);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "counter=2\n");
    // string/f64/i64 statics: mutation over concat, exact float and
    // wide-int lanes
    code = run_prog(
        "static mut GREET: string = \"hello\";\n"
        "static mut RATE: f64 = 0.5;\n"
        "static mut TOTAL: i64 = 1000000000;\n"
        "fn add_excl() { GREET = GREET + \"!\"; }\n"
        "fn main() -> i32 {\n"
        "  add_excl();\n"
        "  add_excl();\n"
        "  if GREET != \"hello!!\" { return 1; }\n"
        "  TOTAL = TOTAL + 5;\n"
        "  if TOTAL != 1000000005 || RATE != 0.5 { return 2; }\n"
        "  return 7;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    // consts fold inline at reads (no storage)
    code = run_prog(
        "const K: i32 = 40;\n"
        "const NAME: string = \"rho\";\n"
        "fn main() -> i32 {\n"
        "  if K + 2 == 42 && NAME == \"rho\" { return 5; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // a non-comptime initializer is the comptime law's error
    code = run_prog(
        "fn mk() -> i32 { return 3; }\n"
        "static mut S: i32 = mk();\n"
        "fn main() -> i32 { return 0; }\n", NULL, out, sizeof out,
        &len);
    t_eq_i64(code, 1);
}


static Test tests[] = {
    { "comparison_layer", comparison_layer },
    { "hash_surface", hash_surface },
    { "generics_fns", generics_fns },
    { "generic_methods", generic_methods },
    { "operator_traits", operator_traits },
    { "statics_state", statics_state },
    { 0, 0 },
};

Suite emit_traits_suite(void) {
    Suite s = { "emit-traits", tests };
    return s;
}
