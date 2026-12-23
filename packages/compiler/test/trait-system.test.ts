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

describe("trait system: object upcasts over a supertrait chain", () => {
  const SHAPES = `
    trait Described { fn describe(self) -> string; }
    trait Shape: Described {
      fn area(self) -> i32;
    }
    struct Circle { r: i32 }
    struct Square { w: i32 }
    impl Described for Circle { fn describe(self) -> string { return "circle"; } }
    impl Described for Square { fn describe(self) -> string { return "square"; } }
    impl Shape for Circle { fn area(self) -> i32 { return 3 * self.r; } }
    impl Shape for Square { fn area(self) -> i32 { return self.w; } }
  `;

  it("upcasts dyn Sub to dyn Super and dispatches the supertrait's method", async () => {
    const { value, live } = await runMain(`
      ${SHAPES}
      fn main() -> i32 {
        let s: dyn Shape = Circle { r: 2 };
        let up = s as dyn Described;
        return up.describe().len();
      }
    `);
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("the re-boxed object keeps the concrete payload: a downcast match finds it", async () => {
    const { value, live } = await runMain(`
      ${SHAPES}
      fn main() -> i32 {
        let s: dyn Shape = Square { w: 5 };
        let up = s as dyn Described;
        let mut acc = up.describe().len();
        match up {
          c: Circle => { acc = acc + c.area(); }
          sq: Square => { acc = acc + sq.area(); }
          _ => { acc = acc + 1000; }
        }
        return acc;
      }
    `);
    // "square" is 6; the downcast match answers the Square payload: 6 + 5.
    assert.equal(value, 11);
    assert.equal(live, 0);
  });

  it("upcasts through a two-trait chain in one expression", async () => {
    const { value, live } = await runMain(`
      trait Base { fn tag(self) -> i32; }
      trait Mid: Base { fn mid(self) -> i32; }
      trait Top: Mid { fn top(self) -> i32; }
      struct Leaf { n: i32 }
      impl Base for Leaf { fn tag(self) -> i32 { return self.n; } }
      impl Mid for Leaf { fn mid(self) -> i32 { return self.n * 2; } }
      impl Top for Leaf { fn top(self) -> i32 { return self.n * 3; } }
      fn main() -> i32 {
        let d: dyn Top = Leaf { n: 5 };
        let b = d as dyn Base;
        return b.tag() + 1;
      }
    `);
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("keeps the source box alive beside the upcast (an RC copy, both usable)", async () => {
    const { value, live } = await runMain(`
      ${SHAPES}
      fn main() -> i32 {
        let s: dyn Shape = Square { w: 4 };
        let up = s as dyn Described;
        return s.area() + up.describe().len();
      }
    `);
    assert.equal(value, 10);
    assert.equal(live, 0);
  });

  it("refuses an upcast between unrelated traits", () => {
    expectError(
      `
      struct A { x: i32 }
      trait P { fn p(self) -> i32; }
      trait Q { fn q(self) -> i32; }
      impl P for A { fn p(self) -> i32 { return self.x; } }
      impl Q for A { fn q(self) -> i32 { return self.x; } }
      fn main() -> i32 {
        let d: dyn P = A { x: 1 };
        let e = d as dyn Q;
        return 0;
      }
      `,
      "an object upcasts only to a trait its own trait requires",
    );
  });

  it("refuses an implicit dyn-to-dyn widening (the explicit form re-boxes)", () => {
    expectError(
      `
      trait Base { fn b(self) -> i32; }
      trait Narrow: Base { fn n(self) -> i32; }
      struct A { x: i32 }
      impl Base for A { fn b(self) -> i32 { return self.x; } }
      impl Narrow for A { fn n(self) -> i32 { return self.x; } }
      fn main() -> i32 {
        let d: dyn Narrow = A { x: 1 };
        let e: dyn Base = d;
        return 0;
      }
      `,
      "expected 'dyn Base', found 'dyn Narrow'",
    );
  });

  it("refuses the upcast when the source trait's impls are a generic template", () => {
    expectError(
      `
      trait Described { fn describe(self) -> string; }
      trait Shape: Described { fn area(self) -> i32; }
      struct Box[T] { v: T }
      impl Described for Box[T] { fn describe(self) -> string { return "boxed"; } }
      impl Shape for Box[T] { fn area(self) -> i32 { return 7; } }
      fn main() -> i32 {
        let b: Box[string] = Box { v: "hi" };
        let d: dyn Shape = b;
        let up = d as dyn Described;
        return 0;
      }
      `,
      "the concrete types a box may carry are not enumerable",
    );
  });
});

describe("trait system: Self in trait objects (the boxed-result object form)", () => {
  it("dispatches a Self-returning method and boxes the answer", async () => {
    const { value, live } = await runMain(`
      struct P { v: i32 }
      impl Clone for P {
        fn clone(self) -> Self {
          return P { v: self.v + 1 };
        }
      }
      fn main() -> i32 {
        let d: dyn Clone = P { v: 1 };
        let e = d.clone();
        let f = e.clone();
        let mut acc = 0;
        match f {
          p: P => { acc = p.v; }
          _ => { acc = -1; }
        }
        match e {
          p: P => { acc = acc * 10 + p.v; }
          _ => { acc = -2; }
        }
        return acc;
      }
    `);
    // d.v=1, e=clone(d).v=2, f=clone(e).v=3: acc = 3*10+2.
    assert.equal(value, 32);
    assert.equal(live, 0);
  });

  it("upcasts a dyn of a Clone-supertrait trait and clones through the boxed form", async () => {
    const { value, live } = await runMain(`
      trait Persistent: Clone {
        fn stamp(self) -> i32;
      }
      struct Seal { n: i32 }
      impl Clone for Seal {
        fn clone(self) -> Self {
          return Seal { n: self.n + 1 };
        }
      }
      impl Persistent for Seal {
        fn stamp(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let d: dyn Persistent = Seal { n: 10 };
        let c = (d as dyn Clone).clone();
        let mut acc = d.stamp();
        match c {
          s: Seal => { acc = acc * 10 + s.n; }
          _ => { acc = -1; }
        }
        return acc;
      }
    `);
    assert.equal(value, 111);
    assert.equal(live, 0);
  });

  it("keeps the operator traits static-only (the `other: Self` parameter)", () => {
    expectError(
      `
      struct V { x: i32 }
      impl Add for V { fn add(self, other: V) -> V { return V { x: self.x + other.x }; } }
      fn main() -> i32 {
        let d: dyn Add = V { x: 1 };
        return 0;
      }
      `,
      "the operator traits declare their methods over 'Self'",
    );
  });

  it("refuses a nested Self result shape (`Array[Self]`) with the parameter cousins", () => {
    expectError(
      `
      trait Bag {
        fn put(self, it: i32);
        fn take(self) -> Array[Self];
      }
      fn main() -> i32 {
        let d: dyn Bag = unreachable("x");
        return 0;
      }
      `,
      "'dyn Bag' has no trait-object form",
    );
  });
});

describe("trait system: default method bodies", () => {
  const GARDEN = `
    trait Garden {
      fn seed(self) -> i32;
      fn harvest(self) -> i32 {
        return self.seed() * 2 + 1;
      }
      fn bundle(self) -> i32 {
        return self.harvest() + self.seed();
      }
    }
    struct Plot { n: i32 }
    struct Row { n: i32 }
    impl Garden for Plot {
      fn seed(self) -> i32 { return self.n; }
    }
    impl Garden for Row {
      fn seed(self) -> i32 { return self.n * 10; }
      fn harvest(self) -> i32 { return self.seed() + 5; }
    }
  `;

  it("an impl that omits the method inherits the default, statically and on dyn", async () => {
    const { value, live } = await runMain(`
      ${GARDEN}
      fn main() -> i32 {
        let p = Plot { n: 4 };
        let g: dyn Garden = p;
        let mut acc = p.harvest() * 100;
        acc = (acc + p.bundle()) * 100;
        acc = (acc + g.harvest()) * 100;
        acc = acc + g.bundle();
        return acc;
      }
    `);
    // Plot n=4: harvest = 9, bundle = 9 + 4 = 13 — the same answers static
    // and through the box's vtable: 0913 0913 packed.
    assert.equal(value, ((9 * 100 + 13) * 100 + 9) * 100 + 13);
    assert.equal(live, 0);
  });

  it("an override wins, and a default calling another default dispatches the override", async () => {
    const { value, live } = await runMain(`
      ${GARDEN}
      fn main() -> i32 {
        let r = Row { n: 3 };
        let h: dyn Garden = r;
        let mut acc = r.harvest() * 100;
        acc = (acc + r.bundle()) * 100;
        acc = (acc + h.harvest()) * 100;
        acc = acc + h.bundle();
        return acc;
      }
    `);
    // Row n=3: seed = 30, harvest OVERRIDDEN = 35, bundle default = 35 + 30 = 65.
    assert.equal(value, ((35 * 100 + 65) * 100 + 35) * 100 + 65);
    assert.equal(live, 0);
  });

  it("the default body sees the trait's other methods through self, per impl", async () => {
    const { value, live } = await runMain(`
      trait Window {
        fn pane(self) -> i32;
        fn frame(self) -> i32 {
          return self.pane() + 1;
        }
      }
      struct Wide { w: i32 }
      struct Tall { t: i32 }
      impl Window for Wide { fn pane(self) -> i32 { return self.w; } }
      impl Window for Tall { fn pane(self) -> i32 { return self.t * 10; } }
      fn main() -> i32 {
        let a: dyn Window = Wide { w: 4 };
        let b: dyn Window = Tall { t: 2 };
        return a.frame() * 100 + b.frame();
      }
    `);
    // Wide: 4+1 = 5; Tall: 20+1 = 21 — the one default, two impl answers.
    assert.equal(value, 521);
    assert.equal(live, 0);
  });

  it("a generic impl inherits the default too", async () => {
    const { value, live } = await runMain(`
      trait Label {
        fn raw(self) -> i32;
        fn shown(self) -> i32 {
          return self.raw() + 1;
        }
      }
      struct Box[T] { v: T }
      impl Label for Box[i32] {
        fn raw(self) -> i32 { return self.v; }
      }
      fn main() -> i32 {
        let b: Box[i32] = Box { v: 9 };
        let l: dyn Label = b;
        return l.shown();
      }
    `);
    assert.equal(value, 10);
    assert.equal(live, 0);
  });

  it("round-trips a trait with default bodies canonically", () => {
    const source = `trait Garden {\n  fn seed(self) -> i32;\n\n  fn harvest(self) -> i32 {\n    return self.seed() * 2 + 1;\n  }\n}\n`;
    const once = formattedText(source);
    const twice = formattedText(once);
    assert.equal(twice, once, "formatting trait defaults is idempotent");
  });

  it("the missing-supertrait impl refuses at the impl, naming the supertrait", () => {
    expectError(
      `
      trait Described { fn describe(self) -> string; }
      trait Shape: Described {
        fn area(self) -> i32;
      }
      struct Circle { r: i32 }
      impl Shape for Circle { fn area(self) -> i32 { return 3 * self.r; } }
      fn main() -> i32 { return 0; }
      `,
      "requires an impl of 'Described' for the same type",
    );
  });

  it("refuses a supertrait cycle at the declaration", () => {
    expectError(
      `
      trait A: B { fn a(self) -> i32; }
      trait B: A { fn b(self) -> i32; }
      fn main() -> i32 { return 0; }
      `,
      "closes a cycle",
    );
  });

  it("the generic template's supertrait law wants the matching template", () => {
    expectError(
      `
      trait Described { fn describe(self) -> string; }
      trait Shape: Described { fn area(self) -> i32; }
      struct Box[T] { v: T }
      impl Shape for Box[T] { fn area(self) -> i32 { return 7; } }
      fn main() -> i32 { return 0; }
      `,
      "requires an impl of 'Described' for the same parameterized form",
    );
  });
});
