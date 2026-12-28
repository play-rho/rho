import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, format, formatResult, instantiateRho } from "../src/index.js";

/** Compile, run `main`, and assert the result and that no heap object leaked. */
async function runMain(source: string): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  return { value, live: live() };
}

/** Assert the source fails to compile with a diagnostic containing `needle`. */
function expectError(source: string, needle: string): void {
  const res = check(source);
  assert.equal(res.ok, false, `expected a compile error, got ok`);
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.message.includes(needle)),
    `expected an error containing '${needle}', got: ${JSON.stringify(res.diagnostics.map((d) => d.message))}`,
  );
}

describe("user-defined generics: structs", () => {
  it("monomorphizes a struct with value fields per argument set", async () => {
    const { value, live } = await runMain(`
      struct Pair[A, B] { a: A, b: B }

      fn main() -> i32 {
        let p: Pair[i32, bool] = Pair { a: 21, b: true };
        let q: Pair[i32, byte] = Pair { a: 30, b: 7byte };
        let mut acc = p.a;
        if p.b { acc = acc * 2; }
        if q.b == 7byte { acc = acc + 1; }
        return acc + q.a;
      }
    `);
    assert.equal(value, 73);
    assert.equal(live, 0);
  });

  it("releases heap fields of a generic struct (no leaks)", async () => {
    const { value, live } = await runMain(`
      struct Box[T] { v: T, label: string }

      fn main() -> i32 {
        let b: Box[string] = Box { v: "payload", label: "kept" };
        let mut n = b.label.len();
        let inner: Box[Box[string]] = Box { v: b, label: "outer" };
        n = n + inner.v.v.len() + inner.v.label.len();
        return n;
      }
    `);
    assert.equal(value, 15);
    assert.equal(live, 0);
  });

  it("monomorphizes two-parameter structs and shares one instance per argument set", async () => {
    const { value, live } = await runMain(`
      struct Entry[K, V] { key: K, val: V }

      fn main() -> i32 {
        let a: Entry[string, i32] = Entry { key: "k", val: 3 };
        let b: Entry[string, i32] = Entry { key: "k2", val: 4 };
        let c: Entry[i32, string] = Entry { key: 5, val: "v" };
        return a.val + b.val + c.key;
      }
    `);
    assert.equal(value, 12);
    assert.equal(live, 0);
  });

  it("instantiates through Array[T] and Map[K, V] fields and drops them", async () => {
    const { value, live } = await runMain(`
      struct Log[K, V] {
        items: Array[Entry[K, V]],
        index: Map[K, V],
      }
      struct Entry[K, V] { key: K, val: V }

      fn main() -> i32 {
        let mut log: Log[string, i32] = Log { items: Array.new(), index: Map.new() };
        for i in 0..10 {
          let e: Entry[string, i32] = Entry { key: "e\${i}", val: i };
          log.items.push(e);
          log.index.set("e\${i}", i);
        }
        let mut sum = 0;
        for e in log.items {
          sum = sum + e.val;
        }
        match log.index.get("e3") {
          Some(v) => { sum = sum + v * 100; }
          None => { sum = sum + 9999; }
        }
        return sum + log.items.len();
      }
    `);
    // sum(0..9) = 45, + 3 * 100 from the map lookup, + 10 for the length.
    assert.equal(value, 355);
    assert.equal(live, 0);
  });

  it("errors when a generic struct is used without type arguments", () => {
    expectError(
      `
      struct Pair[A, B] { a: A, b: B }
      fn main() -> i32 {
        let p: Pair = Pair[A, B] { a: 1, b: 2 };
        return 0;
      }
      `,
      "generic type 'Pair' requires type arguments",
    );
  });

  it("errors on the wrong number of type arguments", () => {
    expectError(
      `
      struct Pair[A, B] { a: A, b: B }
      fn main() -> i32 {
        let p: Pair[i32] = Pair[i32] { a: 1, b: 2 };
        return 0;
      }
      `,
      "expects 2 type argument(s), found 1",
    );
  });

  it("errors on a type parameter that shadows a known type name", () => {
    expectError(
      `
      struct P[i32] { v: i32 }
      fn main() -> i32 { return 0; }
      `,
      "type parameter 'i32' shadows a known type name",
    );
  });

  it("errors on a duplicate type parameter", () => {
    expectError(
      `
      struct Q[T, T] { a: T, b: T }
      fn main() -> i32 { return 0; }
      `,
      "duplicate type parameter 'T'",
    );
  });

  it("infers a generic struct literal's arguments from its field values", async () => {
    const { value, live } = await runMain(`
      struct Box[T] { v: T, spare: T }

      fn main() -> i32 {
        let b = Box { v: 1, spare: 2 };
        let s = Box { v: "xy", spare: "z" };
        return b.v + b.spare + s.v.len() + s.spare.len();
      }
    `);
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("rejects a type parameter that appears in no field or payload type", () => {
    expectError(
      `
      struct Unused[T] { v: i32 }
      fn main() -> i32 { return 0; }
      `,
      "type parameter 'T' does not appear in any field type of 'Unused', so it cannot be inferred; name it in at least one field type — a projection counts ('data: Array[T.Store]' names 'T') — or declare it 'phantom T' and spell its type argument at every construction",
    );
    expectError(
      `
      enum Vacant[T] { Empty, Full(i32) }
      fn main() -> i32 { return 0; }
      `,
      "type parameter 'T' does not appear in any variant payload type of 'Vacant', so it cannot be inferred; name it in at least one variant payload type",
    );
  });

  it("runs a struct whose parameter is named only through an associated-type projection", async () => {
    const { value, live } = await runMain(`
      trait Cell {
        type Store;
      }

      struct Scalar {
        n: i32,
      }

      impl Cell for Scalar {
        type Store = i32;
      }

      struct Wide {
        n: i64,
      }

      impl Cell for Wide {
        type Store = i64;
      }

      struct Row[T: Cell] { data: Array[T.Store] }

      fn main() -> i32 {
        let a: Row[Scalar] = Row { data: Array.new(4, 0) };
        let b: Row[Wide] = Row { data: Array.new(2, 0) };
        return a.data.len() + b.data.len();
      }
    `);
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("runs an enum whose payload names its parameter through a projection", async () => {
    const { value, live } = await runMain(`
      trait Cell {
        type Store;
      }

      struct Scalar {
        n: i32,
      }

      impl Cell for Scalar {
        type Store = i32;
      }

      enum Bag[T: Cell] {
        One(T),
        Many(Array[T.Store]),
      }

      fn main() -> i32 {
        let bag: Bag[Scalar] = Bag.Many(Array.new(3, 0));
        return match bag {
          Bag.Many(a) => a.len(),
          Bag.One(_) => 1,
        };
      }
    `);
    assert.equal(value, 3);
    assert.equal(live, 0);
  });

  it("runs a phantom parameter instantiated by the explicit list and by the annotation", async () => {
    const { value, live } = await runMain(`
      struct Tagged[T, phantom M] { v: T }

      fn main() -> i32 {
        let a = Tagged[i32, byte] { v: 5 };
        let b: Tagged[i32, i64] = Tagged { v: 6 };
        return a.v + b.v;
      }
    `);
    assert.equal(value, 11);
    assert.equal(live, 0);
  });

  it("refuses to infer a phantom parameter from a value", () => {
    expectError(
      `
      struct Tagged[T, phantom M] { v: T }
      fn main() -> i32 {
        let a = Tagged { v: 5 };
        return a.v;
      }
      `,
      "cannot infer the type arguments of generic struct 'Tagged' from its fields",
    );
  });

  it("keeps the phantom marker out of the parameter lists that never run the appearance law", () => {
    expectError(
      `
      fn f[phantom T](x: i32) -> i32 { return x; }
      fn main() -> i32 { return f(1); }
      `,
      "the 'phantom' marker belongs to a struct's or an enum's parameter list",
    );
    expectError(
      `
      ext[phantom T] Box[T] { fn peek(self) -> T { self.v } }
      struct Box[T] { v: T }
      fn main() -> i32 { return 0; }
      `,
      "the 'phantom' marker belongs to a struct's or an enum's parameter list",
    );
  });

  it("refuses a static path through a projection", () => {
    expectError(
      `
      struct C { v: i32 }
      impl C { fn m(self) -> i32 { return self.v; } }
      trait CellLike { type Store; }
      impl CellLike for C { type Store = C; }
      fn main() -> i32 {
        let v = C.Store.m();
        return v;
      }
      `,
      "only calls to named functions, methods, or function values are supported",
    );
  });
});

describe("user-defined generics: enums", () => {
  it("monomorphizes a non-recursive generic enum", async () => {
    const { value, live } = await runMain(`
      enum Shape[T] {
        Point(T),
        Tagged(T, T),
      }

      fn area(s: Shape[i32]) -> i32 {
        return match s {
          Shape.Point(_) => 0,
          Shape.Tagged(w, h) => w * h,
        };
      }

      fn main() -> i32 {
        let a: Shape[i32] = Shape.Tagged(3, 4);
        let b: Shape[string] = Shape.Point("origin");
        return area(a) + b_match(b);
      }

      fn b_match(s: Shape[string]) -> i32 {
        return match s {
          Shape.Point(name) => name.len(),
          Shape.Tagged(a, b) => a.len() + b.len(),
        };
      }
    `);
    assert.equal(value, 18);
    assert.equal(live, 0);
  });

  it("monomorphizes the recursive generic enum Tree[T] with heap payloads dropped", async () => {
    const { value, live } = await runMain(`
      enum Tree[T] {
        Leaf(T),
        Node(Tree[T], T, Tree[T]),
      }

      fn count(t: Tree[string]) -> i32 {
        return match t {
          Tree.Leaf(_) => 1,
          Tree.Node(l, _, r) => 1 + count(l) + count(r),
        };
      }

      fn main() -> i32 {
        let t: Tree[string] = Tree.Node(Tree.Leaf("l"), "m", Tree.Node(Tree.Leaf("x"), "y", Tree.Leaf("z")));
        return count(t);
      }
    `);
    // 1 root + 1 left leaf + 1 right node + its 3 leaves = 5 nodes visited.
    assert.equal(value, 5);
    assert.equal(live, 0);
  });

  it("builds and drops a 200-element Array[Tree[i32]] in a loop without leaks", async () => {
    const { value, live } = await runMain(`
      enum Tree[T] {
        Leaf(T),
        Node(Tree[T], T),
      }

      fn pull(t: Tree[i32]) -> i32 {
        return match t {
          Tree.Leaf(v) => v,
          Tree.Node(sub, v) => pull(sub) + v,
        };
      }

      fn main() -> i32 {
        let mut forest: Array[Tree[i32]] = Array.new();
        for i in 0..200 {
          if i % 2 == 0 {
            forest.push(Tree.Leaf(i));
          } else {
            forest.push(Tree.Node(Tree.Leaf(i - 1), i));
          }
        }
        let mut sum = 0;
        for t in forest {
          sum = sum + pull(t);
        }
        return sum + forest.len();
      }
    `);
    // Even i contributes i; odd i contributes (i-1) + i.
    assert.equal(value, 9900 + 19900 + 200);
    assert.equal(live, 0);
  });

  it("errors when a generic enum constructor cannot pick an instantiation", () => {
    expectError(
      `
      enum Tree[T] { Leaf(T), Node(Tree[T], T) }
      fn main() -> i32 {
        let t = Tree.Leaf(5);
        return 0;
      }
      `,
      "cannot infer the type arguments of generic enum 'Tree'",
    );
  });
});

describe("user-defined generics: functions and inference", () => {
  it("infers type parameters from i32 and string arguments", async () => {
    const { value, live } = await runMain(`
      fn id[T](x: T) -> T { return x; }
      fn pick[T](first: T, second: T, takeFirst: bool) -> T {
        if takeFirst { return first; }
        return second;
      }

      fn main() -> i32 {
        let n = id(41);
        let s: string = id("ab");
        let m = pick(1, 2, false);
        let t = pick("xx", "yy", true);
        return n + m + s.len() + t.len();
      }
    `);
    assert.equal(value, 47);
    assert.equal(live, 0);
  });

  it("infers parameters structurally from Array[T] arguments", async () => {
    const { value, live } = await runMain(`
      fn total[T](xs: Array[T], weight: i32) -> i32 {
        let mut acc = 0;
        for x in xs {
          acc = acc + weight;
        }
        return acc;
      }

      fn main() -> i32 {
        let mut words: Array[string] = Array.new();
        words.push("a");
        words.push("b");
        words.push("c");
        let mut nums: Array[i32] = Array.new();
        nums.push(10);
        nums.push(20);
        return total(words, 7) + total(nums, 1);
      }
    `);
    // 3 words * 7 + 2 numbers * 1.
    assert.equal(value, 23);
    assert.equal(live, 0);
  });

  it("infers parameters from Pair[T, T] arguments and rejects mixed bindings", async () => {
    const { value, live } = await runMain(`
      struct Pair[A, B] { a: A, b: B }
      fn clone2[T](p: Pair[T, T]) -> T { return p.a; }

      fn main() -> i32 {
        let p: Pair[i32, i32] = Pair { a: 5, b: 6 };
        return clone2(p);
      }
    `);
    assert.equal(value, 5);
    assert.equal(live, 0);
    expectError(
      `
      struct Pair[A, B] { a: A, b: B }
      fn clone2[T](p: Pair[T, T]) -> T { return p.a; }
      fn main() -> i32 {
        let bad: Pair[bool, i32] = Pair { a: true, b: 1 };
        let x = clone2(bad);
        return 0;
      }
      `,
      "cannot be both 'bool' and 'i32'",
    );
    expectError(
      `
      fn both[T](a: T, b: T) -> T { return a; }
      fn main() -> i32 {
        let x = both(1, "x");
        return 0;
      }
      `,
      "cannot be both 'i32' and 'string'",
    );
  });

  it("a type parameter that no argument reaches is legal; the bare call names the valve", () => {
    // Explicit type arguments made the declaration law's old refusal
    // unnecessary: `make[T]()` declares fine, a bare `make()` call is refused
    // with the cannot-infer voice pointing at the list, and `make[i32]()`
    // compiles (see the typed-call pins below for the run).
    expectError(
      `
      fn make[T]() -> T { return 0; }
      fn main() -> i32 { return make(); }
      `,
      "cannot infer type parameter 'T' at this call; pass it explicitly — write 'make[T](...)' — or annotate the arguments",
    );
    expectError(
      `
      fn wrap[T](x: i32) -> T { return 0; }
      fn main() -> i32 { return wrap(1); }
      `,
      "cannot infer type parameter 'T' at this call",
    );
  });

  it("errors on a wrong argument count at a generic call site", () => {
    expectError(
      `
      fn id[T](x: T) -> T { return x; }
      fn main() -> i32 {
        let x = id();
        return 0;
      }
      `,
      "function 'id' expects 1 argument(s), found 0",
    );
  });

  it("explicit type arguments run the call and pin the parameter", async () => {
    const { value, live } = await runMain(`
      fn pick[T](flag: bool, a: T, b: T) -> T {
        if flag { return a; }
        return b;
      }
      fn main() -> i32 { return pick[i32](true, 21, 7); }
    `);
    assert.equal(value, 21);
    assert.equal(live, 0);
  });

  it("a pinned parameter refuses an argument that infers something else", () => {
    expectError(
      `
      fn pick[T](flag: bool, a: T, b: T) -> T {
        if flag { return a; }
        return b;
      }
      fn main() -> i32 { return pick[i32](true, "x", 2); }
      `,
      "type parameter 'T' is pinned to 'i32' by the explicit type arguments, but argument 2 of 'pick' gives 'string'",
    );
  });

  it("a prefix of the list pins the head and infers the tail", async () => {
    const { value, live } = await runMain(`
      fn store[T, U](t: T, u: U) -> i64 {
        return u as i64 + 1;
      }
      fn main() -> i64 { return store[i64](0i64, 5); }
    `);
    assert.equal(value, 6n);
    assert.equal(live, 0);
  });

  it("returns Option[T] from a generic function", async () => {
    const { value, live } = await runMain(`
      fn find[T](xs: Array[T], at: i32) -> Option[T] {
        if at >= 0 && at < xs.len() {
          return Some(xs.get(at));
        }
        return None;
      }

      fn main() -> i32 {
        let mut words: Array[string] = Array.new();
        words.push("first");
        words.push("second");
        let mut acc = 0;
        match find(words, 1) {
          Some(w) => { acc = acc + w.len(); }
          None => { acc = acc + 1000; }
        }
        match find(words, 9) {
          Some(w) => { acc = acc + 1000; }
          None => { acc = acc + 3; }
        }
        let mut hits: Array[i32] = Array.new();
        hits.push(30);
        match find(hits, 0) {
          Some(v) => { acc = acc + v; }
          None => { acc = acc + 1; }
        }
        return acc;
      }
    `);
    assert.equal(value, 39);
    assert.equal(live, 0);
  });

  it("caches instances: two calls with the same argument types share one body", async () => {
    const { value, live } = await runMain(`
      fn id[T](x: T) -> T { return x; }

      fn main() -> i32 {
        let a = id(1);
        let b = id(2);
        let s: string = id("z");
        return a + b + s.len();
      }
    `);
    assert.equal(value, 4);
    assert.equal(live, 0);
    const res = check(`
      fn id[T](x: T) -> T { return x; }
      fn main() -> i32 {
        let a = id(1);
        let b = id(2);
        let s: string = id("z");
        return a + b + s.len();
      }
    `);
    // id__i32 registered once; the string call uses id__string.
    assert.ok(res.functions.has("id__i32"), "expected an id__i32 instance");
    assert.ok(res.functions.has("id__string"), "expected an id__string instance");
    const i32Instances = res.fnOrder.filter((n) => n === "id__i32");
    assert.equal(i32Instances.length, 1, "instance must be cached, not duplicated");
  });

  it("monomorphizes recursive generic calls up to the runaway guard", () => {
    // The chain doubles its type arguments every level, so the runaway guard
    // must stop it; any diagnostic means the checker terminated.
    const src = `
      struct Pair[A, B] { a: A, b: B }
      fn grow[T](x: T) -> Pair[T, T] {
        return grow(Pair { a: x, b: x });
      }
      fn main() -> i32 {
        let p = grow(1);
        return p.a;
      }
    `;
    const res = check(src);
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("runaway")),
      `expected a runaway diagnostic, got: ${JSON.stringify(res.diagnostics.map((d) => d.message))}`,
    );
  });

  it("allows casts inside generic bodies when the parameter is numeric", async () => {
    const { value, live } = await runMain(`
      fn widen[T](x: T) -> i64 {
        return x as i64;
      }

      fn main() -> i64 {
        let a = widen(10);
        let b = widen(20byte);
        return a + b;
      }
    `);
    assert.equal(value, 30n);
    assert.equal(live, 0);
  });

  it("rejects a cast on an instantiation whose parameter is not castable", () => {
    expectError(
      `
      fn widen[T](x: T) -> i64 { return x as i64; }
      fn main() -> i32 {
        let s = widen("text");
        return 0;
      }
      `,
      "cannot cast 'string' to 'i64': the scalar cast table covers the numeric types",
    );
  });
});

describe("user-defined generics: inherent impls and methods", () => {
  it("instantiates methods per receiver instantiation", async () => {
    const { value, live } = await runMain(`
      struct Pair[A, B] { a: A, b: B }

      impl Pair[A, B] {
        fn first(self) -> A { return self.a; }
        fn second(self) -> B { return self.b; }
        fn flipped(self) -> Pair[B, A] {
          return Pair[B, A] { a: self.b, b: self.a };
        }
        fn sum(self) -> i32 { return self.first() + self.second(); }
      }

      fn main() -> i32 {
        let nums: Pair[i32, i32] = Pair { a: 30, b: 12 };
        let words: Pair[string, string] = Pair { a: "ab", b: "cde" };
        let flippedBack: Pair[i32, i32] = nums.flipped().flipped();
        let mut acc = nums.sum() + flippedBack.first();
        acc = acc + words.first().len() + words.second().len();
        let mixed: Pair[bool, i32] = Pair { a: true, b: 4 };
        if mixed.first() { acc = acc + mixed.second(); }
        return acc;
      }
    `);
    assert.equal(value, 42 + 30 + 2 + 3 + 4);
    assert.equal(live, 0);
  });

  it("errors when a method result is used with the wrong type", () => {
    expectError(
      `
      struct Pair[A, B] { a: A, b: B }
      impl Pair[A, B] {
        fn first(self) -> A { return self.a; }
      }
      fn main() -> i32 {
        let s: Pair[string, string] = Pair { a: "x", b: "y" };
        let n: i32 = s.first();
        return n;
      }
      `,
      "expected 'i32', found 'string'",
    );
  });

  it("calls generic methods on string-typed instantiations", async () => {
    const { value, live } = await runMain(`
      struct Pair[A, B] { a: A, b: B }

      impl Pair[A, B] {
        fn first(self) -> A { return self.a; }
        fn second(self) -> B { return self.b; }
        fn flipped(self) -> Pair[B, A] {
          return Pair[B, A] { a: self.b, b: self.a };
        }
      }

      fn main() -> i32 {
        let p: Pair[i32, string] = Pair { a: 7, b: "hello" };
        let q: Pair[string, i32] = p.flipped();
        let mut acc = p.first() + q.second();
        if q.first() == p.second() { acc = acc + 1; }
        let both: Pair[i32, i32] = Pair { a: 3, b: 4 };
        acc = acc + both.first() * both.second();
        return acc;
      }
    `);
    assert.equal(value, 7 + 7 + 1 + 12);
    assert.equal(live, 0);
  });

  it("calls a concrete type's method that declares its own type parameter", async () => {
    const { value, live } = await runMain(`
      struct Tagged { n: i32 }
      struct Named { name: string }

      impl Show for Named {
        fn show(self) -> string { return self.name; }
      }

      impl Tagged {
        fn first[T](self, x: T, y: T) -> T { return x; }
        fn rendered[T: Show](self, v: T) -> string { return "\${v}"; }
      }

      fn main() -> i32 {
        let t = Tagged { n: 1 };
        let a = t.first(3, 4);
        let s = t.first("x", "y");
        if t.rendered(Named { name: "x" }) != "x" { return 1; }
        if a != 3 { return 2; }
        return 0;
      }
    `);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("a second call on the same concrete method binds its type arguments fresh", async () => {
    const { value, live } = await runMain(`
      struct Id { n: i32 }

      impl Id {
        fn same[T](self, x: T) -> T { return x; }
      }

      fn main() -> i32 {
        let i = Id { n: 7 };
        let a: i32 = i.same(3);
        let s: string = i.same("str");
        let b: i32 = i.same(4);
        return a + b + s.len() as i32;
      }
    `);
    assert.equal(value, 10);
    assert.equal(live, 0);
  });

  it("an ext block on a concrete type carries a method with its own type parameter", async () => {
    const { value, live } = await runMain(`
      struct Meter { n: i32 }

      ext Meter {
        fn dup[T](self, x: T) -> T { return x; }
      }

      fn main() -> i32 {
        let m = Meter { n: 1 };
        if m.dup(2) != 2 { return 1; }
        if m.dup("go") != "go" { return 2; }
        return 0;
      }
    `);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("refuses a concrete type's generic method call whose arguments disagree", () => {
    expectError(
      `
      struct Tagged { n: i32 }

      impl Tagged {
        fn first[T](self, x: T, y: T) -> T { return x; }
      }

      fn main() -> i32 {
        let t = Tagged { n: 1 };
        let v = t.first(3, "x");
        return 0;
      }
      `,
      "type parameter 'T' cannot be both",
    );
  });

  it("gives a generic enum an inherent impl and calls it through the instantiation", async () => {
    const { value, live } = await runMain(`
      enum Tree[T] {
        Leaf(T),
        Node(Tree[T], T),
      }

      impl Tree[T] {
        fn size(self) -> i32 {
          return match self {
            Tree.Leaf(_) => 1,
            Tree.Node(l, _) => 1 + l.size(),
          };
        }
        fn deepest(self) -> Option[T] {
          return match self {
            Tree.Leaf(v) => Some(v),
            Tree.Node(l, _) => l.deepest(),
          };
        }
      }

      fn main() -> i32 {
        let t: Tree[i32] = Tree.Node(Tree.Node(Tree.Leaf(9), 8), 7);
        let mut acc = t.size() * 10;
        match t.deepest() {
          Some(v) => { acc = acc + v; }
          None => { acc = acc + 1000; }
        }
        let leaf: Tree[string] = Tree.Leaf("done");
        match leaf.deepest() {
          Some(s) => { acc = acc + s.len(); }
          None => { acc = acc + 1000; }
        }
        return acc;
      }
    `);
    // size() = 3 -> 30; deepest of t = 9; deepest of leaf = "done" (4).
    assert.equal(value, 30 + 9 + 4);
    assert.equal(live, 0);
  });

  it("accepts a generic trait impl over the bare parameters and a concrete one", async () => {
    const generic = await runMain(`
      struct Pair[A, B] { a: A, b: B }
      trait Render {
        fn render(self) -> string;
      }
      impl Render for Pair[A, B] {
        fn render(self) -> string { return "p"; }
      }
      fn main() -> i32 {
        let p: Pair[i32, string] = Pair { a: 1, b: "xy" };
        return p.render().len();
      }
    `);
    assert.equal(generic.value, 1);
    assert.equal(generic.live, 0);

    const concrete = check(`
      struct Pair[A, B] { a: A, b: B }
      trait Render {
        fn render(self) -> string;
      }
      impl Render for Pair[i32, i32] {
        fn render(self) -> string { return "pair"; }
      }
      fn main() -> i32 {
        let p: Pair[i32, i32] = Pair { a: 1, b: 2 };
        return p.render().len();
      }
    `);
    assert.equal(concrete.ok, true, JSON.stringify(concrete.diagnostics));
  });

  it("compiles a fixed-argument impl beside the parameterized one, and both dispatch", async () => {
    // The impl-ownership law: an inherent impl may fix some of the type's
    // parameters — `impl Box[i32]` is the i32-only surface beside the
    // generic `impl Box[T]`, and a call on `Box[i32]` resolves to the most
    // specific matching impl.
    const { value, live } = await runMain(`
      struct Box[T] { v: T }

      impl Box[T] {
        fn get(self) -> T { return self.v; }
      }

      impl Box[i32] {
        fn double(self) -> i32 { return self.v * 2; }
      }

      fn main() -> i32 {
        let b: Box[i32] = Box { v: 21 };
        let s: Box[string] = Box { v: "ok" };
        return b.double() + b.get() + s.get().len();
      }
    `);
    assert.equal(value, 42 + 21 + 2);
    assert.equal(live, 0);
  });

  it("refuses two equally specific inherent impls of one pattern", () => {
    expectError(
      `
      struct Box[T] { v: T }
      impl Box[T] {
        fn get(self) -> T { return self.v; }
      }
      impl Box[T] {
        fn get2(self) -> T { return self.v; }
      }
      fn main() -> i32 { return 0; }
      `,
      "spell the same pattern",
    );
  });
});

describe("user-defined generics: nesting and built-ins", () => {
  it("instantiates Pair[Pair[i32, string], Tree[i32]] and drops it", async () => {
    const { value, live } = await runMain(`
      struct Pair[A, B] { a: A, b: B }
      enum Tree[T] {
        Leaf(T),
        Node(Tree[T], T),
      }

      fn main() -> i32 {
        let inner: Pair[i32, string] = Pair { a: 5, b: "s" };
        let tree: Tree[i32] = Tree.Leaf(9);
        let outer: Pair[Pair[i32, string], Tree[i32]] = Pair { a: inner, b: tree };
        let mut acc = outer.a.a;
        match outer.b {
          Tree.Leaf(v) => { acc = acc + v; }
          Tree.Node(sub, v) => { acc = acc + v; }
        }
        return acc;
      }
    `);
    assert.equal(value, 14);
    assert.equal(live, 0);
  });

  it("keeps the built-in Option/Result/weak/Map/Set syntax working beside user generics", async () => {
    const { value, live } = await runMain(`
      struct Box[T] { v: T }

      fn parse(n: i32) -> Result[string, i32] {
        if n >= 0 { return Ok("ok"); }
        return Err(n);
      }

      fn main() -> i32 {
        let o: Option[Box[i32]] = Some(Box { v: 5 });
        let mut acc = 0;
        match o {
          Some(b) => { acc = acc + b.v; }
          None => { acc = acc + 100; }
        }
        match parse(3) {
          Ok(s) => { acc = acc + s.len(); }
          Err(_) => { acc = acc + 100; }
        }
        let held: Box[i32] = Box { v: 7 };
        let w: Weak[Box[i32]] = Weak.new(held);
        match w.upgrade() {
          Some(strong) => { acc = acc + strong.v; }
          None => { acc = acc + 100; }
        }
        let mut m: Map[string, i32] = Map.new();
        m.set("k", 4);
        match m.get("k") {
          Some(v) => { acc = acc + v; }
          None => { acc = acc + 100; }
        }
        let mut st: Set[i32] = Set.new();
        st.add(2);
        if st.has(2) { acc = acc + 2; }
        return acc;
      }
    `);
    assert.equal(value, 5 + 2 + 7 + 4 + 2);
    assert.equal(live, 0);
  });

  it("deep-nests user generics inside built-in collections", async () => {
    const { value, live } = await runMain(`
      struct Pair[A, B] { a: A, b: B }

      fn main() -> i32 {
        let mut stack: Array[Pair[i32, Array[string]]] = Array.new();
        let mut words: Array[string] = Array.new();
        words.push("x");
        words.push("yz");
        stack.push(Pair { a: 1, b: words });
        stack.push(Pair { a: 2, b: Array.new() });
        let mut acc = 0;
        for item in stack {
          acc = acc + item.a * 100;
          for w in item.b {
            acc = acc + w.len();
          }
        }
        let mut lookup: Map[i32, Pair[i32, i32]] = Map.new();
        lookup.set(9, Pair { a: 3, b: 4 });
        match lookup.get(9) {
          Some(p) => { acc = acc + p.a + p.b; }
          None => { acc = acc + 1000; }
        }
        return acc;
      }
    `);
    assert.equal(value, 100 + 3 + 200 + 7);
    assert.equal(live, 0);
  });
});

describe("generics and the formatter", () => {
  it("formats generic declarations and uses canonically, round-trip with comments", () => {
    const src = [
      "// A pair of values.",
      "struct  Pair[A,B] { a: A, b: B }",
      "",
      "// Recursive tree.",
      "enum  Tree[T] { Leaf(T), Node(Tree[T], T) }",
      "",
      "fn  id[T] ( x : T ) -> T { return x; } // identity",
      "",
      "impl Pair[A,B] {",
      "  fn first(self) -> A { return self.a; } // first field",
      "}",
      "",
      "fn main() -> i32 {",
      "  // Annotated use site.",
      "  let  p : Pair[i32 , string] = Pair { a: 1, b: \"x\" };",
      "  let q = id( p ); // inferred i32... no: Pair",
      "  return q.first();",
      "}",
    ].join("\n");
    const once = format(src);
    assert.equal(formatResult(src).unplacedComments, 0, "no comment may be dropped");
    for (const needle of [
      "struct Pair[A, B] {",
      "enum Tree[T] {",
      "Node(Tree[T], T)",
      "fn id[T](x: T) -> T {",
      "let p: Pair[i32, string] = Pair { a: 1, b: \"x\" };",
      "impl Pair[A, B] {",
      "return self.a; // first field",
      "// Annotated use site.",
    ]) {
      assert.ok(once.includes(needle), `formatted output should contain '${needle}':\n${once}`);
    }
    const twice = format(once);
    assert.equal(twice, once, "formatting must be idempotent");
  });

  it("formats explicit type arguments on struct literals", () => {
    const src = "struct Box[T] { v: T }\nfn main() -> i32 { let b = Box[T] { v: 1 }; return b.v; }";
    const out = format(src);
    assert.ok(out.includes("Box[T] { v: 1 }"), `expected explicit args kept:\n${out}`);
    assert.equal(format(out), out);
  });
});

describe("explicit type arguments at call sites", () => {
  /** The multi-file helper for a module-path typed call. */
  it("a module path's generic constructor takes the list", async () => {
    const project = compileProject(
      [
        'import "lib";',
        "",
        "fn main() -> i32 {",
        "  let a = lib.make[i32](2);",
        "  let s = lib.make[string](\"hi\");",
        "  return a + s.len() * 100;",
        "}",
        "",
      ].join("\n"),
      {
        resolve: (path) =>
          path === "lib.rho" ? "pub fn make[T](sample: T) -> T { return sample; }\n" : null,
      },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.ok(project.result.wasm, "expected wasm output");
    const instance = await instantiateRho(project.result.wasm.slice());
    const main = instance.exports.main as () => number;
    assert.equal(main(), 202);
  });

  it("a zero-sample constructor runs leak-free", async () => {
    const { value, live } = await runMain(`
      struct Stack[T] {
        items: Array[T],
      }
      fn newStack[T]() -> Stack[T] {
        return Stack { items: Array.new() };
      }
      fn main() -> i32 {
        let mut s = newStack[i32]();
        s.items.push(3);
        s.items.push(4);
        let mut m = Map.new[string, i64]();
        m.set("a", 10i64);
        let mut total = 0;
        for v in s.items {
          total += v;
        }
        match m.get("a") {
          Some(v) => { total += v as i32; }
          None => { total += 1; }
        }
        return total;
      }
    `);
    assert.equal(value, 17);
    assert.equal(live, 0);
  });

  it("a variant constructor resolves nominally from the list, no annotation needed", async () => {
    const { value, live } = await runMain(`
      enum Tree[T] {
        Leaf,
        Node(Tree[T], T),
      }
      fn depth[T](t: Tree[T]) -> i32 {
        return match t {
          Tree.Leaf => 1,
          Tree.Node(left, _) => 1 + depth(left),
        };
      }
      fn main() -> i32 {
        let leaf = Tree.Leaf[i32]();
        let t = Tree.Node[i32](leaf, 5);
        return depth(t) * 10 + 2;
      }
    `);
    assert.equal(value, 22);
    assert.equal(live, 0);
  });

  it("the builtin constructor sugar takes the list and the arg forms keep working", async () => {
    const { value, live } = await runMain(`
      fn main() -> i32 {
        let mut a = Array.new[string](2);
        a.push("xy");
        let mut s = Set.new[i64]();
        s.add(7i64);
        let mut total = a.len() * 100 + a.get(0).len();
        for v in s {
          total += v as i32;
        }
        return total;
      }
    `);
    assert.equal(value, 109);
    assert.equal(live, 0);
  });

  it("refuses a list longer than the callee's type parameters, naming the counts", () => {
    expectError(
      `
      fn id[T](x: T) -> T { return x; }
      fn main() -> i32 { return id[i32, i64](5); }
      `,
      "function 'id' expects 1 type argument(s), found 2",
    );
  });

  it("refuses an unknown type name in the list, naming it", () => {
    expectError(
      `
      fn id[T](x: T) -> T { return x; }
      fn main() -> i32 { return id[Floo](5); }
      `,
      "unknown type 'Floo'",
    );
  });

  it("refuses a trait name in the list with the trait's own guidance", () => {
    expectError(
      `
      trait Shape {
        fn area(self) -> i32;
      }
      fn id[T](x: T) -> T { return x; }
      fn main() -> i32 { return id[Shape](5); }
      `,
      "'Shape' is a trait, not a type",
    );
  });

  it("refuses a non-generic function with the not-generic voice", () => {
    expectError(
      `
      fn double(v: i32) -> i32 { return v * 2; }
      fn main() -> i32 { return double[i32](2); }
      `,
      "function 'double' is not generic and takes no explicit type arguments; its parameter types are already concrete",
    );
  });

  it("refuses an overloaded name with the overload-set voice", () => {
    expectError(
      `
      fn min(a: i32, b: i32) -> i32 { if a < b { return a; } return b; }
      fn min(a: f64, b: f64) -> f64 { if a < b { return a; } return b; }
      fn main() -> i32 { return min[i32](1, 2); }
      `,
      "explicit type arguments cannot pick a member — call with arguments so one resolves",
    );
  });

  it("refuses a typed method call with the receiver's voice", () => {
    expectError(
      `
      fn main() -> i32 {
        let mut a = Array.new[i32]();
        a.push[i32](1);
        return 0;
      }
      `,
      "method calls take no explicit type arguments — the receiver's type fixes them; write 'a.push(...)'",
    );
  });

  it("refuses a bare builtin constructor with the qualified-spelling voice", () => {
    expectError(
      `
      fn main() -> i32 { let s = Some[i32](5); return 0; }
      `,
      "'Some' resolves by the expected type here; explicit type arguments go on the qualified spelling — write 'Option.Some[...](...)'",
    );
  });

  it("refuses a concrete enum's variant with the not-generic voice", () => {
    expectError(
      `
      enum Color {
        Red,
        Green,
      }
      fn main() -> i32 { let c = Color.Red[i32](); return 0; }
      `,
      "enum 'Color' is not generic and takes no type arguments",
    );
  });

  it("refuses a variant list shorter than the enum's parameters, naming the counts", () => {
    expectError(
      `
      fn main() -> i32 { let e = Result.Err[i32]("boom"); return 0; }
      `,
      "type 'Result' expects 2 type argument(s), found 1",
    );
  });

  it("refuses a bare builtin function with the not-generic voice", () => {
    expectError(
      `
      fn main() -> i32 { let n = parse[i32]("5"); return n; }
      `,
      "'parse' is not generic and takes no explicit type arguments; write the call as 'parse(...)'",
    );
  });

  it("refuses Bytes.new with type arguments", () => {
    expectError(
      `
      fn main() -> i32 { let mut b = Bytes.new[i32](); return 0; }
      `,
      "type 'Bytes' takes no type arguments",
    );
  });

  it("a variable's brackets meant an index: the refusal returns the parenthesized spelling", () => {
    expectError(
      `
      fn main() -> i32 {
        let mut fns: Array[(i32) -> i32] = Array.new();
        fns.push(fn(a: i32) -> i32 { return a; });
        let i = 0;
        let x = fns[i](5);
        return x;
      }
      `,
      "'fns' is a variable of type 'Array[(i32) -> i32]', not a generic function — to index it and call the element, write '(fns[i])(...)'",
    );
  });

  it("a type name used as a callee is refused with the construct-it voice", () => {
    expectError(
      `
      struct Pair[T] {
        a: T,
        b: T,
      }
      fn main() -> i32 { let p = Pair[i32](1); return 0; }
      `,
      "type 'Pair' is not callable — construct a value with a struct literal 'Pair[...] { ... }'",
    );
  });

  it("a numeric index before a call stays an index and runs", async () => {
    const { value, live } = await runMain(`
      fn main() -> i32 {
        let mut fns: Array[(i32) -> i32] = Array.new();
        fns.push(fn(a: i32) -> i32 { return a + 1; });
        return fns[0](5);
      }
    `);
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("the formatter prints a typed call back and keeps it idempotent", () => {
    const src = [
      "fn id[T](x: T) -> T {",
      "  return x;",
      "}",
      "fn main() -> i32 {",
      "  let a = id[i64](5);",
      "  return a as i32;",
      "}",
    ].join("\n");
    const once = format(src);
    assert.ok(once.includes("id[i64](5)"), `expected the list kept:\n${once}`);
    assert.equal(format(once), once, "formatting must be idempotent");
    assert.equal(formatResult(src).unplacedComments, 0);
  });

  it("a comment inside the list leaves the source untouched (never lose a comment)", () => {
    const src = [
      "fn id[T](x: T) -> T {",
      "  return x;",
      "}",
      "fn main() -> i32 {",
      "  let a = id[/* mid */ i64](5);",
      "  return a as i32;",
      "}",
    ].join("\n");
    const result = formatResult(src);
    assert.ok(result.unplacedComments > 0, "the comment must block the rewrite");
    assert.equal(result.text, src, "the source must come back untouched");
  });
});
