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

/** The two-impl program the dispatch tests share: each impl answers differently. */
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

describe("dyn trait objects: construction and dispatch", () => {
  it("dispatches a heterogeneous Array through one vtable per element", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let mut shapes: Array[dyn Shape] = Array.new();
        shapes.push( Circle { r: 2 } as dyn Shape);
        shapes.push( Square { w: 5 });
        let mut total = 0;
        for s in shapes {
          total = total + s.area();
        }
        return total;
      }
    `);
    // Circle: 3*2*2 = 12; Square: 5*5 = 25 — the loop must pick per element.
    assert.equal(value, 12 + 25);
    assert.equal(live, 0);
  });

  it("upcasts implicitly on assignment, argument passing and let annotations", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn describe(s: dyn Shape) -> i32 {
        return s.area() + 1;
      }
      fn main() -> i32 {
        let a: dyn Shape = Circle { r: 1 };      // let annotation
        let mut b: dyn Shape = Square { w: 1 };
        b = Circle { r: 2 };                     // assignment
        // argument passing, both explicit and implicit
        return describe(a) + describe(b) + describe(Square { w: 3 } as dyn Shape);
      }
    `);
    // a: 3+1; b reassigned to Circle r=2: 12+1; explicit Square 9+1.
    assert.equal(value, 4 + 13 + 10);
    assert.equal(live, 0);
  });

  it("keeps the receiver alive across a dyn method call, like a static call", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 3 };
        let e = d;               // an RC copy: both names refer to the box
        return d.area() + e.area();
      }
    `);
    assert.equal(value, 27 + 27);
    assert.equal(live, 0);
  });

  it("returns dyn boxes from functions and matches Option[dyn Shape]", async () => {
    const { value, live, stdout } = await runMain(`
      ${TWO_IMPLS}
      fn make(pick: bool) -> dyn Shape {
        if pick { return Circle { r: 4 }; }
        return Square { w: 2 };
      }
      fn maybe(r: i32) -> Option[dyn Shape] {
        if r > 0 { return Some(Circle { r: r }); }
        return None;
      }
      fn main() -> i32 {
        let mut acc = 0;
        let a = make(true);
        let b = make(false);
        acc = acc + a.area() + b.area();   // 48 + 4
        match maybe(3) {
          Some(s) => { acc = acc + s.area(); }   // 27
          None => { acc = acc + 1000; }
        }
        match maybe(-1) {
          Some(s) => { acc = acc + s.area(); }
          None => { acc = acc + 5; }            // None branch
        }
        print(acc);
        return acc;
      }
    `);
    assert.equal(value, 48 + 4 + 27 + 5);
    assert.equal(live, 0);
    assert.ok(stdout.includes(String(value)));
  });

  it("holds dyn boxes in struct fields and dispatches through field access", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      struct Holder { item: dyn Shape, extra: i32 }
      fn main() -> i32 {
        let h = Holder { item: Square { w: 6 }, extra: 1 };
        let g = Holder { item: Circle { r: 1 }, extra: 2 };
        return h.item.area() * g.extra + g.item.area() + h.extra;
      }
    `);
    // 36*2 + 3 + 1 = 76.
    assert.equal(value, 36 * 2 + 3 + 1);
    assert.equal(live, 0);
  });

  it("dispatches trait methods with additional parameters through the vtable", async () => {
    const { value, live } = await runMain(`
      trait Op {
        fn apply(self, k: i32, label: string) -> i32;
      }
      struct Adder { base: i32 }
      impl Op for Adder {
        fn apply(self, k: i32, label: string) -> i32 { return self.base + k + label.len(); }
      }
      struct Muler { base: i32 }
      impl Op for Muler {
        fn apply(self, k: i32, label: string) -> i32 { return self.base * k + label.len(); }
      }
      fn main() -> i32 {
        let mut ops: Array[dyn Op] = Array.new();
        ops.push( Adder { base: 100 });
        ops.push( Muler { base: 100 });
        let mut total = 0;
        for op in ops {
          total = total + op.apply(2, "abc");
        }
        return total;
      }
    `);
    // Adder: 100+2+3 = 105; Muler: 100*2+3 = 203.
    assert.equal(value, 105 + 203);
    assert.equal(live, 0);
  });

  it("satisfies a T: Shape bound with a dyn Shape argument (dispatch stays dynamic)", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn double[T: Shape](s: T) -> i32 {
        return s.area() + s.area();
      }
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 2 };
        // The monomorphized instance double__dyn[Shape] must dispatch through
        // the box's vtable: the same box yields 12 + 12.
        return double(d) + double(Square { w: 3 });
      }
    `);
    assert.equal(value, 24 + 18);
    assert.equal(live, 0);
  });

  it("boxes a value while its variable keeps its own reference (RC dup semantics)", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let c = Circle { r: 1 };
        let d: dyn Shape = c;   // boxes an RC copy
        // The variable survives: rho heap assignment is a reference bump,
        // so c and the box share the Circle until each dies.
        return c.area() + d.area();
      }
    `);
    assert.equal(value, 3 + 3);
    assert.equal(live, 0);
  });

  it("boxes payloads of generic impls (impl Shape for Box[T])", async () => {
    const { value, live } = await runMain(`
      trait Shape {
        fn area(self) -> i32;
      }
      struct Box[T] { v: T }
      impl Shape for Box[string] {
        fn area(self) -> i32 { return self.v.len(); }
      }
      fn main() -> i32 {
        let b: Box[string] = Box { v: "hello" };
        let d: dyn Shape = b;
        return d.area();
      }
    `);
    assert.equal(value, 5);
    assert.equal(live, 0);
  });
});

describe("dyn trait objects: RC, drop and weak references", () => {
  it("releases the payload when the box dies at scope end (no leaks)", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let mut acc = 0;
        {
          let d: dyn Shape = Circle { r: 3 };
          acc = d.area();
        }
        // The box (and its Circle payload) died with the inner scope.
        return acc;
      }
    `);
    assert.equal(value, 27);
    assert.equal(live, 0);
  });

  it("drops the payload only when its last strong reference dies", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn upgraded(w: Weak[Circle]) -> bool {
        match w.upgrade() {
          Some(_) => { return true; }
          None => { return false; }
        }
      }
      fn main() -> i32 {
        let c = Circle { r: 2 };
        let w = Weak.new(c);
        {
          let d: dyn Shape = c;   // second strong reference via the box
          let e = d;              // third
          if !upgraded(w) {
            return -1;   // still alive while the box lives
          }
        }
        // The box is gone; the variable's own reference remains.
        if !upgraded(w) {
          return -2;
        }
        return 1;
      }
    `);
    assert.equal(value, 1);
    assert.equal(live, 0);
  });

  it("keeps a Weak[dyn Shape] itself and upgrades through it", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let d: dyn Shape = Square { w: 4 };
        let w = Weak.new(d);
        match w.upgrade() {
          Some(s) => { return s.area(); }
          None => { return -1; }
        }
      }
    `);
    assert.equal(value, 16);
    assert.equal(live, 0);
  });

  it("returns boxes through loop iterations without leaking", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..10 {
          let d: dyn Shape = if i % 2 == 0 {
            Circle { r: 1 }
          } else {
            Square { w: 2 }
          };
          acc = acc + d.area();
        }
        return acc;
      }
    `);
    // 5 iterations of Circle r=1 (3) and 5 of Square w=2 (4).
    assert.equal(value, 15 + 20);
    assert.equal(live, 0);
  });

  it("captures a dyn box in a closure and dispatches on call", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 2 };
        let get = fn() -> dyn Shape { return d; };
        let boxed = get();
        return boxed.area();
      }
    `);
    assert.equal(value, 12);
    assert.equal(live, 0);
  });
});

describe("dyn trait objects: errors", () => {
  it("rejects dyn on a name that is not a trait", () => {
    expectError(
      `
      struct S { a: i32 }
      fn main() -> i32 { let d: dyn S = S { a: 1 }; return 0; }
      `,
      "unknown trait 'S'",
    );
  });

  it("rejects a dyn method call outside the trait's method set", () => {
    expectError(
      `
      trait T { fn m(self) -> i32; }
      struct S { a: i32 }
      impl T for S { fn m(self) -> i32 { return self.a; } }
      fn main() -> i32 {
        let d: dyn T = S { a: 1 };
        return d.nope();
      }
      `,
      "trait 'T' has no method 'nope'",
    );
  });

  it("rejects an upcast from a type that does not implement the trait", () => {
    expectError(
      `
      ${TWO_IMPLS}
      struct Triangle { s: i32 }
      fn main() -> i32 {
        let d: dyn Shape = Triangle { s: 1 };
        return 0;
      }
      `,
      "does not implement 'Shape'",
    );
  });

  it("rejects `as` to a concrete type: the downcast match is the form", () => {
    expectError(
      `
      ${TWO_IMPLS}
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 1 };
        let c = d as Circle;
        return c.area();
      }
      `,
      "a trait object's concrete type is tested with the downcast match, not a cast",
    );
  });

  it("pins the dyn-to-concrete cast refusal exactly: the downcast match's spelling, E0208, the cast's span", () => {
    const source = `
      trait Shape {
        fn area(self) -> i32;
      }
      struct Circle { r: i32 }
      impl Shape for Circle {
        fn area(self) -> i32 { return 3 * self.r * self.r; }
      }
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 1 };
        let c = d as Circle;
        return c.area();
      }
    `;
    const message =
      "cannot cast 'dyn Shape' to 'Circle': a trait object's concrete type is tested with the downcast match, not a cast — write 'match obj { c: Circle => ..., _ => ... }'";
    const hit = check(source).diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(check(source).diagnostics)}`);
    assert.equal(hit.code, "E0208");
    const start = source.indexOf("d as Circle");
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + "d as Circle".length);
  });

  it("rejects an upcast between unrelated traits (no supertrait chain)", () => {
    expectError(
      `
      struct A { x: i32 }
      trait Sup { fn s(self) -> i32; }
      trait Narrower { fn t(self) -> i32; }
      impl Sup for A { fn s(self) -> i32 { return self.x; } }
      impl Narrower for A { fn t(self) -> i32 { return self.x; } }
      fn main() -> i32 {
        let d: dyn Narrower = A { x: 1 };
        let e = d as dyn Sup;
        return 0;
      }
      `,
      "an object upcasts only to a trait its own trait requires",
    );
  });

  it("rejects an implicit dyn-to-dyn widening in an annotated let", () => {
    expectError(
      `
      struct A { x: i32 }
      trait Sup { fn s(self) -> i32; }
      trait Narrower { fn t(self) -> i32; }
      impl Sup for A { fn s(self) -> i32 { return self.x; } }
      impl Narrower for A { fn t(self) -> i32 { return self.x; } }
      fn main() -> i32 {
        let d: dyn Narrower = A { x: 1 };
        let e: dyn Sup = d;
        return 0;
      }
      `,
      "expected 'dyn Sup', found 'dyn Narrower'",
    );
  });

  it("rejects a non-heap upcast source (scalars cannot be trait objects)", () => {
    expectError(
      `
      trait T { fn m(self) -> i32; }
      struct S { a: i32 }
      impl T for S { fn m(self) -> i32 { return self.a; } }
      fn main() -> i32 {
        let d: dyn T = 5;
        return 0;
      }
      `,
      "expected 'dyn T', found 'i32'",
    );
  });

  it("downcasts by match on the concrete type and keeps the arm static", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let d: dyn Shape = Square { w: 5 };
        let mut acc = 0;
        match d {
          c: Circle => { acc = c.area() * 100; }
          s: Square => { acc = s.area(); }
          _ => { acc = -1; }
        }
        return acc;
      }
    `);
    // The Square arm matched; `s` is a static Square inside the arm.
    assert.equal(value, 25);
    assert.equal(live, 0);
  });

  it("downcast arms fall through to the catch-all for the other type", async () => {
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 2 };
        match d {
          c: Circle => { return c.area(); }
          _ => { return -1; }
        }
      }
    `);
    assert.equal(value, 12);
    assert.equal(live, 0);
  });

  it("a typed arm requires the written type to implement the scrutinee's trait", () => {
    expectError(
      `
      ${TWO_IMPLS}
      struct Triangle { s: i32 }
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 1 };
        match d {
          t: Triangle => { return t.s; }
          _ => { return 0; }
        }
      }
      `,
      "does not implement 'Shape'",
    );
  });

  it("a typed arm refuses on a non-dyn scrutinee (the form names the downcast)", () => {
    expectError(
      `
      ${TWO_IMPLS}
      fn main() -> i32 {
        let c = Circle { r: 1 };
        match c {
          x: Circle => { return x.area(); }
        }
      }
      `,
      "its scrutinee must be a 'dyn' value",
    );
  });

  it("a typed arm refuses a dyn written type (the arm names the impl type)", () => {
    expectError(
      `
      ${TWO_IMPLS}
      fn main() -> i32 {
        let d: dyn Shape = Circle { r: 1 };
        match d {
          x: dyn Shape => { return 0; }
          _ => { return 1; }
        }
      }
      `,
      "downcasts to a concrete type",
    );
  });

  it("rejects comparing trait objects", () => {
    expectError(
      `
      ${TWO_IMPLS}
      fn main() -> i32 {
        let a: dyn Shape = Circle { r: 1 };
        let b: dyn Shape = Circle { r: 2 };
        return a == b;
      }
      `,
      "cannot compare",
    );
  });
});

describe("dyn trait objects: formatter", () => {
  it("round-trips dyn types and explicit upcasts canonically", () => {
    const source = `struct Circle {\n  r: i32,\n}\n\ntrait Shape {\n  fn area(self) -> i32;\n}\n\nimpl Shape for Circle {\n  fn area(self) -> i32 {\n    return 3 * self.r;\n  }\n}\n\nfn pick(flag: bool) -> dyn Shape {\n  if flag {\n    return Circle { r: 1 } as dyn Shape;\n  }\n  let d: Array[dyn Shape] = Array.new();\n  let h: Option[dyn Shape] = None;\n  let _ = h;\n  let _ = d;\n  return Circle { r: 2 };\n}\n`;
    const once = formattedText(source);
    assert.ok(once.includes("dyn Shape"), "formatted text should keep dyn types");
    const twice = formattedText(once);
    assert.equal(twice, once, "formatting dyn source is idempotent");
    assert.equal(once, source, "already-canonical dyn source is untouched");
  });

  it("never loses a comment around an upcast", () => {
    const source = [
      "trait T { fn m(self) -> i32; }",
      "struct S { a: i32 }",
      "impl T for S { fn m(self) -> i32 { return self.a; } }",
      "fn main() -> i32 {",
      "  let d: dyn T = S { a: 1 };",
      "  // keep me",
      "  return d.m();",
      "}",
    ].join("\n");
    const res = formatResult(source);
    assert.equal(res.unplacedComments, 0);
    assert.ok(res.text.includes("// keep me"));
  });
});

describe("dyn trait objects: compile pipeline invariants", () => {
  it("passes the RC balance verifier on a dispatch-heavy program", () => {
    const result = compile(`
      ${TWO_IMPLS}
      fn feed[T: Shape](s: T) -> i32 {
        return s.area();
      }
      fn main() -> i32 {
        let mut arr: Array[dyn Shape] = Array.new();
        for i in 0..6 {
          if i % 2 == 0 {
            arr.push( Circle { r: i + 1 } as dyn Shape);
          } else {
            arr.push( Square { w: i + 1 });
          }
        }
        let mut acc = 0;
        for s in arr {
          acc = acc + feed(s);
        }
        return acc;
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
  });

  it("compiles a program whose only dyn use is in a generic instance body", async () => {
    // A generic whose body dispatches dynamically is only discoverable
    // through its dyn instantiation; the devirtualized instances of the same
    // generic must keep working in the same program.
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn area_twice[T: Shape](s: T) -> i32 {
        return s.area() + s.area();
      }
      fn main() -> i32 {
        let c = Circle { r: 2 };
        let d: dyn Shape = Square { w: 1 };
        return area_twice(c) + area_twice(d);
      }
    `);
    // Static instance: 12+12; dyn instance: 1+1.
    assert.equal(value, 24 + 2);
    assert.equal(live, 0);
  });
});

describe("a trait's bare name is not a type", () => {
  const BOTH_WAYS =
    "'Shape' is a trait, not a type: write 'dyn Shape' to take any value implementing " +
    "it, or bound a type parameter with '[T: Shape]'";

  it("says so wherever a type is written, naming both ways to write it", () => {
    for (const source of [
      `${TWO_IMPLS} fn area(s: Shape) -> i32 { return 0; }`,
      `${TWO_IMPLS} fn make() -> Shape { return Circle { r: 1 }; }`,
      `${TWO_IMPLS} fn main() -> i32 { let s: Shape = Circle { r: 1 }; return 0; }`,
      `${TWO_IMPLS} fn main() -> i32 { let shapes: Array[Shape] = Array.new(); return 0; }`,
      `${TWO_IMPLS} fn main() -> i32 { let pair: (i32, Shape) = (1, Circle { r: 1 }); return 0; }`,
      `struct Holder { inner: Shape }\n${TWO_IMPLS}`,
    ]) {
      expectError(source, BOTH_WAYS);
    }
  });

  it("names the declaration the type sits in inside a generic", () => {
    expectError(
      `${TWO_IMPLS} struct Tagged[T] {\n  inner: Shape,\n}`,
      "'Shape' is a trait, not a type in field 'inner' of struct 'Tagged': write 'dyn Shape'",
    );
    expectError(
      `${TWO_IMPLS} fn tag[T](s: Shape) -> i32 { return 0; }`,
      "'Shape' is a trait, not a type in parameter 's' of function 'tag': write 'dyn Shape'",
    );
  });

  it("offers only the bound for a trait that has no trait-object form", () => {
    // The predefined operator traits name Self in their signatures, and so
    // may a declared trait: `dyn` of either is not a type this release has.
    expectError(
      `fn main() -> i32 { let x: Add = 1; return x; }`,
      "'Add' is a trait, not a type: bound a type parameter with '[T: Add]'",
    );
    const join = `
      struct Money { cents: i32 }
      trait Join {
        fn join(self, other: Self) -> Self;
      }
    `;
    expectError(
      `${join} fn both(p: Join) -> i64 { return 0; }`,
      "'Join' is a trait, not a type: bound a type parameter with '[T: Join]'",
    );
  });

  it("leaves a name that is nothing at all an unknown type", () => {
    expectError(`fn main() -> i32 { let x: Nope = 1; return x; }`, "unknown type 'Nope'");
  });

  it("refuses dyn over a Self-naming trait at the dyn site, not the declaration", () => {
    // Without resolveDynType's guard this leaked the misleading
    // `unknown type 'Self'` at the trait's declaration span: the signature's
    // Self resolved outside any impl. The diagnostic belongs where dyn is
    // written, naming the bound that does work.
    const join = `
      struct Money { cents: i32 }
      trait Join {
        fn join(self, other: Self) -> Self;
      }
    `;
    expectError(
      `${join} fn main() -> i32 { let m = Money { cents: 1 } as dyn Join; return 0; }`,
      "'dyn Join' has no trait-object form: a method takes a 'Self' parameter (or returns a shape carrying it, like 'Array[Self]'), and a parameter's concrete type is only the implementing type's to give; bound a type parameter with '[T: Join]' instead — 'dyn' is for traits whose signatures stay concrete",
    );
    expectError(
      `${join} fn take(j: dyn Join) -> i32 { return 0; }`,
      "'dyn Join' has no trait-object form: a method takes a 'Self' parameter (or returns a shape carrying it, like 'Array[Self]'), and a parameter's concrete type is only the implementing type's to give; bound a type parameter with '[T: Join]' instead — 'dyn' is for traits whose signatures stay concrete",
    );
    expectError(
      `${join} fn main() -> i32 { let x: dyn Join = unreachable("x"); return 0; }`,
      "'dyn Join' has no trait-object form: a method takes a 'Self' parameter (or returns a shape carrying it, like 'Array[Self]'), and a parameter's concrete type is only the implementing type's to give; bound a type parameter with '[T: Join]' instead — 'dyn' is for traits whose signatures stay concrete",
    );
  });

  it("refuses dyn over the operator traits the same way", () => {
    expectError(
      `fn main() -> i32 { let x = 1 as dyn Add; return x.add(2); }`,
      "the operator traits declare their methods over 'Self', which only the implementing type resolves — they keep their static-only form; bound a type parameter with '[T: Add]' instead — 'dyn' is for traits whose signatures stay concrete",
    );
  });

  it("never reports 'unknown type Self' for a dyn over a Self-naming trait", () => {
    // The old misleading message — the Self resolving at the trait's
    // declaration instead of the dyn use site — is gone for good: every
    // rejected shape reports AT the dyn spelling, and none mentions an
    // unknown Self anywhere.
    const join = `
      struct Money { cents: i32 }
      trait Join {
        fn join(self, other: Self) -> Self;
      }
    `;
    const shapes = [
      `${join} fn main() -> i32 { let m = Money { cents: 1 } as dyn Join; return 0; }`,
      `${join} fn take(j: dyn Join) -> i32 { return 0; }`,
      `${join} fn main() -> i32 { let x: dyn Join = unreachable("x"); return 0; }`,
      `fn main() -> i32 { let x = 1 as dyn Add; return 0; }`,
      `${join} fn main() -> i32 { let x: Array[dyn Join] = Array.new(); return 0; }`,
    ];
    for (const shape of shapes) {
      const res = check(shape);
      assert.equal(res.ok, false, `expected a compile error: ${shape}`);
      for (const d of res.diagnostics) {
        assert.ok(
          !d.message.includes("unknown type 'Self'"),
          `the old misleading message leaked: [${d.code}] ${d.message}`,
        );
      }
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("has no trait-object form")),
        `expected the pointed dyn diagnostic: ${JSON.stringify(res.diagnostics)}`,
      );
    }
  });

  it("a Self-naming trait still works as a bound next to the refused dyn", async () => {
    // The suggested form compiles and dispatches statically.
    const { value, live } = await runMain(`
      struct Money { cents: i32 }
      trait Join {
        fn join(self, other: Self) -> Self;
      }
      impl Join for Money {
        fn join(self, other: Self) -> Self {
          return Money { cents: self.cents + other.cents };
        }
      }
      fn both[T: Join](a: T, b: T) -> T {
        return a.join(b);
      }
      fn main() -> i32 {
        return both(Money { cents: 20 }, Money { cents: 22 }).cents;
      }
    `);
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("keeps every spelling it suggests working", async () => {
    // The two forms the diagnostic names both compile and run: the trait
    // object dispatches at run time, the bound monomorphizes.
    const { value, live } = await runMain(`
      ${TWO_IMPLS}
      fn as_object(s: dyn Shape) -> i32 { return s.area(); }
      fn as_bound[T: Shape](s: T) -> i32 { return s.area(); }
      fn main() -> i32 {
        return as_object(Circle { r: 2 }) + as_bound(Square { w: 3 });
      }
    `);
    assert.equal(value, 12 + 9);
    assert.equal(live, 0);
  });
});
