import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";

/** A formatted FormResult: the printed text plus the invariant it is canonical. */
function formattedText(source: string): string {
  const res = formatResult(source);
  assert.equal(res.diagnostics.length, 0, JSON.stringify(res.diagnostics));
  assert.equal(res.unplacedComments, 0);
  return res.text;
}

/** Compile, run `main`, and assert the result and that no heap object leaked. */
async function runMain(source: string): Promise<{ value: number | bigint; live: number; stdout: string }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  let stdout = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    stdout += t;
  });
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  return { value, live: live(), stdout };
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

/** The two-impl program most positive tests share: each impl answers differently. */
const TWO_IMPLS = `
  trait Shape {
    fn area(self) -> i32;
  }
  struct Circle { r: i32 }
  impl Shape for Circle {
    fn area(self) -> i32 { return 3 * self.r * self.r; }
  }
  struct Square { w: i32 }
  impl Shape for Square {
    fn area(self) -> i32 { return self.w * self.w; }
  }
`;

describe("trait bounds: static dispatch on generic functions", () => {
  it("dispatches a bounded call to the impl of each instantiation", async () => {
    const { value } = await runMain(`
      ${TWO_IMPLS}
      fn draw[T: Shape](s: T) -> i32 {
        return s.area();
      }
      fn main() -> i32 {
        let c: Circle = Circle { r: 2 };
        let s: Square = Square { w: 5 };
        return draw(c) + draw(s);
      }
    `);
    // Circle: 3*2*2 = 12; Square: 5*5 = 25.
    assert.equal(value, 12 + 25);
  });

  it("infers the bound argument from the argument expression", async () => {
    const { value } = await runMain(`
      ${TWO_IMPLS}
      fn draw[T: Shape](s: T) -> i32 {
        return s.area();
      }
      fn main() -> i32 {
        // No annotations: T is inferred per call site from the literals.
        return draw(Circle { r: 3 }) + draw(Square { w: 2 });
      }
    `);
    assert.equal(value, 27 + 4);
  });

  it("checks several bounds and every bound trait must be implemented", async () => {
    const { value } = await runMain(`
      trait Draw { fn draw(self) -> i32; }
      trait Count { fn count(self) -> i32; }
      struct Dot { n: i32 }
      impl Draw for Dot { fn draw(self) -> i32 { return self.n; } }
      impl Count for Dot { fn count(self) -> i32 { return 1; } }
      struct Ring { d: Dot }
      impl Draw for Ring { fn draw(self) -> i32 { return self.d.draw() + 100; } }
      impl Count for Ring { fn count(self) -> i32 { return self.d.count() + 10; } }
      fn render[T: Draw + Count](x: T) -> i32 {
        return x.draw() * 10 + x.count();
      }
      fn main() -> i32 {
        return render(Dot { n: 4 }) + render(Ring { d: Dot { n: 2 } });
      }
    `);
    // Dot: 4*10+1 = 41; Ring: (102)*10+11 = 1031.
    assert.equal(value, 41 + 1031);
  });

  it("rejects an argument whose type misses one of several bounds", () => {
    expectError(
      `
      trait Draw { fn draw(self) -> i32; }
      trait Count { fn count(self) -> i32; }
      struct Dot { n: i32 }
      impl Draw for Dot { fn draw(self) -> i32 { return self.n; } }
      fn render[T: Draw + Count](x: T) -> i32 {
        return x.draw() + x.count();
      }
      fn main() -> i32 { return render(Dot { n: 1 }); }
      `,
      "'Dot' does not implement 'Count'",
    );
  });

  it("re-checks the bound when a bounded value is passed to another generic", async () => {
    const { value } = await runMain(`
      ${TWO_IMPLS}
      fn double[T: Shape](s: T) -> i32 {
        return s.area() + s.area();
      }
      fn wrap[T: Shape](s: T) -> i32 {
        return double(s);
      }
      fn main() -> i32 {
        return wrap(Square { w: 3 });
      }
    `);
    assert.equal(value, 18);
  });

  it("rejects passing a bounded value to a generic with a different bound", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      trait Other { fn other(self) -> i32; }
      struct Circle { r: i32 }
      impl Shape for Circle { fn area(self) -> i32 { return self.r; } }
      fn inner[T: Other](x: T) -> i32 { return x.other(); }
      fn outer[T: Shape](x: T) -> i32 { return inner(x); }
      fn main() -> i32 { return outer(Circle { r: 1 }); }
      `,
      "'Circle' does not implement 'Other'",
    );
  });

  it("checks the bound at every level of a recursive bounded generic", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      enum Tree[T] {
        Leaf(T),
        Fork(Tree[T], Tree[T]),
      }
      fn total[T: Shape](t: Tree[T]) -> i32 {
        match t {
          Tree::Leaf(x) => { return x.area(); }
          Tree::Fork(a, b) => { return total(a) + total(b); }
        }
      }
      fn main() -> i32 {
        let t: Tree[Circle] = Tree::Fork(
          Tree::Leaf(Circle { r: 1 }),
          Tree::Fork(Tree::Leaf(Circle { r: 2 }), Tree::Leaf(Circle { r: 3 })),
        );
        return total(t);
      }
    `);
    // 3*1 + 3*4 + 3*9 = 42.
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("rejects a recursive call whose element misses the bound", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      enum Tree[T] {
        Leaf(T),
        Fork(Tree[T], T),
      }
      fn total[T: Shape](t: Tree[T]) -> i32 {
        match t {
          Tree::Leaf(x) => { return x.area(); }
          Tree::Fork(a, x) => { return total(a) + x.area(); }
        }
      }
      fn main() -> i32 { return total(Tree::Fork(Tree::Leaf(Circle { r: 1 }), 7)); }
      struct Circle { r: i32 }
      impl Shape for Circle { fn area(self) -> i32 { return self.r; } }
      `,
      "'i32' does not implement 'Shape'",
    );
  });

  it("keeps string values alive through a bounded generic path", async () => {
    const { value, live } = await runMain(`
      trait Label { fn label(self) -> string; }
      struct Named { name: string }
      impl Label for Named {
        fn label(self) -> string { return self.name; }
      }
      fn joined[T: Label](a: T, b: T) -> string {
        return a.label() + b.label();
      }
      fn main() -> i32 {
        let x: Named = Named { name: "ab" };
        let y: Named = Named { name: "cde" };
        let s = joined(x, y);
        return s.len();
      }
    `);
    assert.equal(value, 5);
    assert.equal(live, 0);
  });
});

describe("trait bounds: what a type parameter may call", () => {
  it("rejects a trait method call on an unbounded type parameter", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      struct Circle { r: i32 }
      impl Shape for Circle { fn area(self) -> i32 { return self.r; } }
      fn area_of[T](x: T) -> i32 { return x.area(); }
      fn main() -> i32 { return area_of(Circle { r: 1 }); }
      `,
      "type parameter 'T' has no bound requiring 'area'; add ': Shape'",
    );
  });

  it("rejects a method call on a bound that does not provide it", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      trait Hashy { fn hash(self) -> i32; }
      struct Circle { r: i32 }
      impl Shape for Circle { fn area(self) -> i32 { return self.r; } }
      impl Hashy for Circle { fn hash(self) -> i32 { return self.r; } }
      fn mixed[T: Shape](x: T) -> i32 { return x.hash(); }
      fn main() -> i32 { return mixed(Circle { r: 1 }); }
      `,
      "type parameter 'T' has no bound requiring 'hash'; add ': Hashy'",
    );
  });

  it("accepts the method once the missing bound is written", async () => {
    const { value } = await runMain(`
      trait Shape { fn area(self) -> i32; }
      trait Hashy { fn hash(self) -> i32; }
      struct Circle { r: i32 }
      impl Shape for Circle { fn area(self) -> i32 { return self.r; } }
      impl Hashy for Circle { fn hash(self) -> i32 { return self.r * 2; } }
      fn mixed[T: Shape + Hashy](x: T) -> i32 { return x.area() + x.hash(); }
      fn main() -> i32 { return mixed(Circle { r: 2 }); }
    `);
    assert.equal(value, 6);
  });

  it("allows built-in methods of the bound argument's concrete type", async () => {
    const { value, live } = await runMain(`
      trait Label { fn label(self) -> string; }
      struct Named { name: string }
      impl Label for Named {
        fn label(self) -> string { return self.name; }
      }
      fn chars[T: Label](x: T) -> i32 {
        return x.label().len();
      }
      fn main() -> i32 {
        // .len() counts bytes, so the two-byte é makes 6.
        return chars(Named { name: "héllo" });
      }
    `);
    assert.equal(value, 6);
    assert.equal(live, 0);
  });
});

describe("trait bounds: diagnostics at the bound site", () => {
  it("rejects an unknown trait in a bound", () => {
    expectError(
      `
      fn draw[T: Shap](s: T) -> i32 { return s.area(); }
      fn main() -> i32 { return 0; }
      `,
      "unknown trait 'Shap'",
    );
  });

  it("rejects a bound naming a type instead of a trait", () => {
    expectError(
      `
      struct Shape { n: i32 }
      fn draw[T: Shape](s: T) -> i32 { return 0; }
      fn main() -> i32 { return 0; }
      `,
      "unknown trait 'Shape'",
    );
  });

  it("rejects a duplicate trait in one bound", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      fn draw[T: Shape + Shape](s: T) -> i32 { return 0; }
      fn main() -> i32 { return 0; }
      `,
      "duplicate trait 'Shape'",
    );
  });

  it("rejects an instantiation whose argument misses the bound", () => {
    expectError(
      `
      ${TWO_IMPLS}
      fn draw[T: Shape](s: T) -> i32 { return s.area(); }
      fn main() -> i32 { return draw(5); }
      `,
      "'i32' does not implement 'Shape'",
    );
  });

  it("reports the bound failure at the call site without body cascades", () => {
    const res = check(`
      trait Shape { fn area(self) -> i32; }
      fn draw[T: Shape](s: T) -> i32 { return s.area(); }
      fn main() -> i32 { return draw(true); }
    `);
    assert.equal(res.ok, false);
    const messages = res.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
    assert.equal(messages.length, 1, JSON.stringify(messages));
    assert.ok(messages[0]!.includes("'bool' does not implement 'Shape'"), JSON.stringify(messages));
  });
});

describe("trait bounds: structs with bounded type parameters", () => {
  it("checks a struct bound at each instantiation and dispatches through it", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      struct Box[T: Shape] { inner: T, tag: string }
      fn describe[T: Shape](b: Box[T]) -> i32 {
        return b.inner.area() + b.tag.len();
      }
      fn wrap[T: Shape](x: T) -> Box[T] {
        return Box { inner: x, tag: "boxed" };
      }
      fn main() -> i32 {
        let bc: Box[Circle] = Box { inner: Circle { r: 2 }, tag: "round" };
        let bs: Box[Square] = Box { inner: Square { w: 4 }, tag: "xy" };
        let made = wrap(Square { w: 3 });
        return describe(bc) + describe(bs) + made.inner.area();
      }
    `);
    // (12 + 5) + (16 + 2) + 9.
    assert.equal(value, 12 + 5 + 16 + 2 + 9);
    assert.equal(live, 0);
  });

  it("rejects a struct instantiation whose argument misses the bound", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      struct Box[T: Shape] { inner: T }
      fn main() -> i32 {
        let b: Box[i32] = Box { inner: 3 };
        return 0;
      }
      `,
      "'i32' does not implement 'Shape' (bound of parameter 'T' in 'Box')",
    );
  });

  it("rejects a bounded struct argument passed to a function requiring the bound", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      struct Box[T: Shape] { inner: T }
      fn main() -> i32 {
        let b: Box[bool] = Box { inner: true };
        return 0;
      }
      `,
      "'bool' does not implement 'Shape'",
    );
  });
});

describe("trait bounds: bounds through a builtin container", () => {
  it("dispatches a bounded element method through Array[T], per instantiation", async () => {
    // The bound rides the generic fn's parameter `Array[T]`: the element type
    // is bounded, so `xs.get(0).area()` inside the body checks for EVERY
    // instantiation — Array[Circle] and Array[Square] each dispatch to their
    // own impl, and the borrowed element read stays leak-free.
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn first[T: Shape](xs: Array[T]) -> i32 {
        return xs.get(0).area();
      }
      fn main() -> i32 {
        let circles: Array[Circle] = [Circle { r: 2 }, Circle { r: 3 }];
        let squares: Array[Square] = [Square { w: 4 }];
        return first(circles) * 100 + first(squares);
      }
    `);
    assert.equal(value, 12 * 100 + 16);
    assert.equal(live, 0);
  });

  it("rejects an Array of a type that misses the element bound", () => {
    expectError(
      `
      ${TWO_IMPLS}
      fn first[T: Shape](xs: Array[T]) -> i32 { return xs.get(0).area(); }
      fn main() -> i32 { return first([5, 6]); }
      `,
      "'i32' does not implement 'Shape'",
    );
  });
});

describe("trait bounds: trait impls for generic types", () => {
  it("satisfies a bound for every instantiation of a generic trait impl", async () => {
    const { value, live } = await runMain(`
      trait Draw { fn draw(self) -> i32; }
      struct Circle { r: i32 }
      impl Draw for Circle { fn draw(self) -> i32 { return self.r; } }
      struct Ring { c: Circle }
      impl Draw for Ring { fn draw(self) -> i32 { return self.c.draw() + 100; } }
      struct Wrap[T: Draw] { inner: T }
      impl Draw for Wrap[T] {
        fn draw(self) -> i32 { return self.inner.draw() + 1000; }
      }
      fn render[T: Draw](x: T) -> i32 { return x.draw(); }
      fn main() -> i32 {
        let w: Wrap[Circle] = Wrap { inner: Circle { r: 3 } };
        let v: Wrap[Ring] = Wrap { inner: Ring { c: Circle { r: 1 } } };
        return render(w) + render(v);
      }
    `);
    // Wrap[Circle]: 1003; Wrap[Ring]: 1+100+1000 = 1101.
    assert.equal(value, 1003 + 1101);
    assert.equal(live, 0);
  });

  it("rejects a generic trait impl missing a trait method or with a wrong return type", () => {
    expectError(
      `
      trait Render { fn render(self) -> string; }
      struct Box[T] { v: T }
      impl Render for Box[T] {}
      fn main() -> i32 { return 0; }
      `,
      "missing method 'render'",
    );
    // The return type is agreed when the method materializes at its first call.
    expectError(
      `
      trait Render { fn render(self) -> string; }
      struct Box[T] { v: T }
      impl Render for Box[T] {
        fn render(self) -> i32 { return 1; }
      }
      fn main() -> i32 {
        let b: Box[i32] = Box { v: 1 };
        return b.render();
      }
      `,
      "returns 'i32', but trait 'Render' expects 'string'",
    );
  });

  it("rejects the same method declared by two impl blocks of one generic type", () => {
    expectError(
      `
      trait Render { fn render(self) -> string; }
      struct Box[T] { v: T }
      impl Box[T] {
        fn size(self) -> i32 { return 1; }
      }
      impl Render for Box[T] {
        fn render(self) -> string { return "b"; }
        fn size(self) -> i32 { return 2; }
      }
      fn main() -> i32 { return 0; }
      `,
      "method 'size' is already defined on 'Box'",
    );
  });
});

describe("trait bounds: an impl carries exactly the trait's requirements (E0222)", () => {
  /** Pin the extra-method refusal's exact code and message. */
  function expectExtraMethodRefused(source: string, message: string): void {
    const res = check(source);
    assert.equal(res.ok, false, `expected a compile error, got ok`);
    const hit = res.diagnostics.find((d) => d.code === "E0222");
    assert.ok(hit !== undefined, `expected an E0222, got: ${JSON.stringify(res.diagnostics.map((d) => `${d.code}: ${d.message}`))}`);
    assert.equal(hit.message, message);
  }

  it("refuses an extra method on a generic trait impl at the declaration, and the call reads the ordinary no-method error", () => {
    // The former crash shape: `instantiateGenericTraitMethod` found the
    // extra method in the impl template but no requirement signature in
    // the trait, and dereferenced the miss. The refusal now fires at the
    // declaration and the call site answers E0206 like any unknown method.
    expectExtraMethodRefused(
      `
      struct W[T] { v: T }
      trait Tw { fn tw(self, other: W[i32]) -> bool; }
      impl Tw for W[T] {
        fn tw(self, other: W[i32]) -> bool { return true; }
        fn extra(self) -> i32 { return 7; }
      }
      fn main() -> i32 {
        let w: W[i32] = W { v: 1 };
        println(w.extra());
        return 0;
      }
      `,
      "method 'extra' is not a requirement of trait 'Tw'; a trait impl carries exactly its trait's requirements ('tw') — move 'extra' into an inherent 'impl W[T]'",
    );
    const res = check(`
      struct W[T] { v: T }
      trait Tw { fn tw(self, other: W[i32]) -> bool; }
      impl Tw for W[T] {
        fn tw(self, other: W[i32]) -> bool { return true; }
        fn extra(self) -> i32 { return 7; }
      }
      fn main() -> i32 {
        let w: W[i32] = W { v: 1 };
        return w.extra();
      }
    `);
    assert.ok(
      res.diagnostics.some((d) => d.code === "E0206" && d.message === "type 'W[i32]' has no method 'extra'"),
      JSON.stringify(res.diagnostics.map((d) => `${d.code}: ${d.message}`)),
    );
  });

  it("refuses an extra method on a concrete trait impl the same way (no crash, no method surface)", () => {
    expectExtraMethodRefused(
      `
      struct P { x: i32 }
      trait Eq2 { fn eq2(self, other: P) -> bool; }
      impl Eq2 for P {
        fn eq2(self, other: P) -> bool { return self.x == other.x; }
        fn extra(self) -> i32 { return self.x * 2; }
      }
      fn main() -> i32 {
        let p: P = P { x: 21 };
        println(p.extra());
        return 0;
      }
      `,
      "method 'extra' is not a requirement of trait 'Eq2'; a trait impl carries exactly its trait's requirements ('eq2') — move 'extra' into an inherent 'impl P'",
    );
    const res = check(`
      struct P { x: i32 }
      trait Eq2 { fn eq2(self, other: P) -> bool; }
      impl Eq2 for P {
        fn eq2(self, other: P) -> bool { return self.x == other.x; }
        fn extra(self) -> i32 { return self.x * 2; }
      }
      fn main() -> i32 {
        let p: P = P { x: 21 };
        return p.extra();
      }
    `);
    assert.ok(
      res.diagnostics.some((d) => d.code === "E0206" && d.message === "type 'P' has no method 'extra'"),
      JSON.stringify(res.diagnostics.map((d) => `${d.code}: ${d.message}`)),
    );
  });

  it("refuses an extra method in an operator trait impl (the trait's one method is the law)", () => {
    expectExtraMethodRefused(
      `
      struct V { x: i32 }
      impl Add for V {
        fn add(self, other: V) -> V { return V { x: self.x + other.x }; }
        fn scale(self, k: i32) -> V { return V { x: self.x * k }; }
      }
      fn main() -> i32 { return 0; }
      `,
      "method 'scale' is not a requirement of trait 'Add'; a trait impl carries exactly its trait's requirements ('add') — move 'scale' into an inherent 'impl V'",
    );
  });

  it("a trait's completeness check still fires beside the extra-method refusal", () => {
    const res = check(`
      trait Two { fn one(self) -> i32; fn two(self) -> i32; }
      struct S { n: i32 }
      impl Two for S {
        fn spare(self) -> i32 { return 0; }
      }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.code === "E0222" && d.message.includes("method 'spare' is not a requirement of trait 'Two'")),
      JSON.stringify(res.diagnostics.map((d) => `${d.code}: ${d.message}`)),
    );
    assert.ok(
      res.diagnostics.some((d) => d.code === "E0206" && d.message.includes("missing method 'one'")),
      JSON.stringify(res.diagnostics.map((d) => `${d.code}: ${d.message}`)),
    );
    assert.ok(
      res.diagnostics.some((d) => d.code === "E0206" && d.message.includes("missing method 'two'")),
      JSON.stringify(res.diagnostics.map((d) => `${d.code}: ${d.message}`)),
    );
  });

  it("the refusal's own fix compiles: the method moves into an inherent impl (concrete and generic)", async () => {
    const concrete = await runMain(`
      struct P { x: i32 }
      trait Eq2 { fn eq2(self, other: P) -> bool; }
      impl Eq2 for P {
        fn eq2(self, other: P) -> bool { return self.x == other.x; }
      }
      impl P {
        fn extra(self) -> i32 { return self.x * 2; }
      }
      fn main() -> i32 {
        let p: P = P { x: 21 };
        println(p.extra());
        return 0;
      }
    `);
    assert.equal(concrete.value, 0);
    assert.equal(concrete.stdout, "42\n");
    assert.equal(concrete.live, 0);
    const generic = await runMain(`
      struct W[T] { v: T }
      trait Tw { fn tw(self, other: W[i32]) -> bool; }
      impl Tw for W[T] {
        fn tw(self, other: W[i32]) -> bool { return true; }
      }
      impl W[T] {
        fn extra(self) -> i32 { return 7; }
      }
      fn main() -> i32 {
        let w: W[i32] = W { v: 1 };
        return w.extra();
      }
    `);
    assert.equal(generic.value, 7);
    assert.equal(generic.live, 0);
  });
});

describe("trait bounds: formatter", () => {
  it("keeps bounds when formatting (rho fmt must not drop them)", () => {
    const src = [
      "trait Shape {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "fn draw[T: Shape](s: T) -> i32 {",
      "  return s.area();",
      "}",
      "",
      "fn two[T: Shape + Other](s: T) -> i32 {",
      "  return 0;",
      "}",
      "",
    ].join("\n");
    const out = formattedText(src);
    assert.equal(out, src, JSON.stringify(out));
  });
});
