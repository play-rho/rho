/**
 * Trait resolution under pressure (covwave10): impl selection, associated
 * projections and the coherence law at the shapes no earlier pin spelled.
 *
 * - PROJECTIONS: a projection through TWO supertrait hops (`trait Top: Mid`,
 *   `trait Mid: Base`, the projection read under a `T: Top` bound) resolves
 *   the base impl's binding; one generic body over two instantiations binds
 *   each type's own associated type and its own associated const.
 * - COHERENCE ORDER: the concrete-under-template refusal holds in BOTH
 *   registration orders — the template-first face was already pinned; the
 *   concrete-first face refuses with the same E0208 voice at the second
 *   block, naming the template.
 * - SPECIFICITY: a fixed-instantiation impl block and the generic template
 *   block of one type with DISJOINT method names both dispatch; a bounded
 *   trait template serves the carrying instantiation beside a concrete impl
 *   of the element type.
 * - MODULES: an impl written in the implementing type's module for another
 *   module's trait (the orphan rule's second seat) dispatches from a third
 *   module, both through the bounded call and the dot call; a template impl
 *   in the type's module serves the root module's call.
 * - DYN: a default body on dyn dispatches the override per boxed payload,
 *   and a dyn cast inside a generic body answers per instantiation.
 * - THE ONE-NAME LAW ACROSS TRAITS: two traits declaring one method name,
 *   both implemented for one type, refuse at the impl collection (E0231) —
 *   a method name is unique per type regardless of how many traits want it,
 *   and the bounded-call voice names the bound that no longer exists.
 *
 * Every compiled pin holds the exact value and the zero-live RC law; the
 * refusal pins carry code and needle.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, run } from "../src/index.js";

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const ran = await run(source);
  assert.equal(ran.ok, true, `run failed: ${ran.error ?? "?"}`);
  assert.equal(ran.value, expected, `main answered ${ran.value}, expected ${expected}`);
  const live = (ran.instance?.exports as Record<string, () => number>).__rho_live_objects?.() ?? -1;
  assert.equal(live, 0, "program must end with zero live objects");
}

function expectError(source: string, code: string, needle: string): void {
  const res = check(source);
  assert.equal(res.ok, false, "expected a compile error, got ok");
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.code === code && d.message.includes(needle)),
    `expected a ${code} error containing '${needle}', got: ${JSON.stringify(res.diagnostics.map((d) => `${d.code ?? ""}: ${d.message}`))}`,
  );
}

describe("associated projections through supertrait chains", () => {
  it("a projection through TWO supertrait hops resolves the base impl's binding", async () => {
    await runMain(
      `
      trait Base { type Item; }
      trait Mid: Base {}
      trait Top: Mid {}

      struct Store { v: i32 }

      impl Base for Store { type Item = i64; }
      impl Mid for Store {}
      impl Top for Store {}

      fn head[T: Top](x: T) -> i64 {
        let probe: T.Item = 7;
        return probe;
      }

      fn main() -> i32 {
        let s = Store { v: 1 };
        let v = head(s);
        return v as i32;
      }
    `,
      7,
    );
  });

  it("one generic body over two instantiations binds each type's own associated type AND const", async () => {
    await runMain(
      `
      trait Unit { type Step; const BASE: i32; }

      struct Meters { v: i32 }
      struct Seconds { v: i32 }

      impl Unit for Meters { type Step = i32; const BASE: i32 = 100; }
      impl Unit for Seconds { type Step = i64; const BASE: i32 = 200; }

      fn score[T: Unit](x: T) -> i64 {
        let s: T.Step = 1;
        return T.BASE as i64 + s as i64;
      }

      fn main() -> i32 {
        let m = Meters { v: 1 };
        let s = Seconds { v: 1 };
        return (score(m) + score(s)) as i32;
      }
    `,
      302,
    );
  });
});

describe("coherence: the concrete-under-template refusal in both orders", () => {
  it("a concrete trait impl registered AFTER the template refuses, naming the template (the second order)", () => {
    expectError(
      `
      trait Shape { fn area(self) -> i32; }
      struct Box2[T] { v: T }

      impl Shape for Box2[i32] { fn area(self) -> i32 { return 1; } }
      impl Shape for Box2[T] { fn area(self) -> i32 { return 2; } }

      fn draw[T: Shape](x: T) -> i32 { return x.area(); }

      fn main() -> i32 {
        let b: Box2[i32] = Box2 { v: 5 };
        return draw(b);
      }
    `,
      "E0208",
      "already makes every instantiation of 'Box2' satisfy the trait",
    );
  });

  it("a fixed-instantiation inherent block and the generic template block with DISJOINT methods both dispatch", async () => {
    await runMain(
      `
      struct Slot[T] { v: T }

      impl Slot[i32] {
        fn fixedOnly(self) -> i32 { return self.v + 1; }
      }
      impl Slot[T] {
        fn genericOnly(self) -> i32 { return self.v + 2; }
      }

      fn main() -> i32 {
        let s: Slot[i32] = Slot { v: 10 };
        return s.fixedOnly() + s.genericOnly();
      }
    `,
      23,
    );
  });

  it("a bounded trait template serves its carrying instantiation beside a concrete impl of the element type", async () => {
    await runMain(
      `
      trait Tr { fn id(self) -> i32; }
      struct Only { v: i32 }
      struct Box[T] { v: T }

      impl Tr for Only { fn id(self) -> i32 { return 1; } }
      impl[T: Tr] Tr for Box[T] { fn id(self) -> i32 { return self.v.id() + 100; } }

      fn main() -> i32 {
        let b: Box[Only] = Box { v: Only { v: 5 } };
        return b.id() + b.v.id();
      }
    `,
      102,
    );
  });
});

describe("trait impls across modules", () => {
  it("an impl in the implementing type's module for another module's trait dispatches from a third module (bounded call and dot call)", async () => {
    const files: Record<string, string> = {
      "main.rho": `
        import "shape" as shape;
        import "store" as store;

        fn main() -> i32 {
          let s = store.Store { v: 6 };
          return shape.draw(s) + s.area();
        }
      `,
      "shape.rho":
        "pub trait Shape { fn area(self) -> i32; }\npub fn draw[T: Shape](x: T) -> i32 { return x.area(); }\n",
      "store.rho":
        'import "shape" as shape;\npub struct Store { v: i32 }\nimpl shape.Shape for Store { fn area(self) -> i32 { return self.v * 10; } }\n',
    };
    const main = files["main.rho"]!;
    const resolve = (path: string): string | null => {
      const name = path.replace(/^\.\//, "");
      return files[name] ?? null;
    };
    const project = compileProject(main, { path: "/p/src/main.rho", resolve });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    const ran = await run(main, { path: "/p/src/main.rho", resolve });
    assert.equal(ran.ok, true, `run failed: ${ran.error ?? "?"}`);
    assert.equal(ran.value, 120);
    const live = (ran.instance?.exports as Record<string, () => number>).__rho_live_objects?.() ?? -1;
    assert.equal(live, 0, "program must end with zero live objects");
  });

  it("an impl of a trait from module A for a type from module B, written in a THIRD module, refuses E0236 naming both seats", async () => {
    // The orphan rule's trait face: the impl belongs to the trait's module
    // or the implementing type's module — a third module writes no impl
    // (its `ext` blocks may still add methods). No earlier pin held this
    // face; the multi-file pins carry only the inherent-impl seat.
    const files: Record<string, string> = {
      "main.rho": `
        import "shape" as shape;
        import "store" as store;
        import "middle" as middle;

        fn main() -> i32 {
          let s = store.Store { v: 6 };
          return middle.wire(s);
        }
      `,
      "shape.rho": "pub trait Shape { fn area(self) -> i32; }\n",
      "store.rho": "pub struct Store { v: i32 }\n",
      // The third module: neither the trait's nor the type's home.
      "middle.rho": `
        import "shape" as shape;
        import "store" as store;
        pub fn wire[T](x: T) -> i32 { return 0; }
        impl shape.Shape for store.Store {
          fn area(self) -> i32 { return 1; }
        }
      `,
    };
    const main = files["main.rho"]!;
    const resolve = (path: string): string | null => {
      const name = path.replace(/^\.\//, "");
      return files[name] ?? null;
    };
    const project = compileProject(main, { path: "/p/src/main.rho", resolve });
    assert.equal(project.result.ok, false, "the third-module impl must refuse");
    assert.ok(
      project.result.diagnostics.some(
        (d) =>
          d.severity === "error" &&
          d.code === "E0236" &&
          d.message.includes("the impl of trait 'shape.Shape' for 'store.Store'") &&
          d.message.includes("the trait's module ('shape')") &&
          d.message.includes("the type's ('store')"),
      ),
      `expected the E0236 orphan voice, got: ${JSON.stringify(project.result.diagnostics.map((d) => `${d.code ?? ""}: ${d.message}`))}`,
    );
  });

  it("a trait template impl in the type's own module serves the root module's call on the instantiation", async () => {
    const files: Record<string, string> = {
      "main.rho": `
        import "shape" as shape;
        import "lib" as lib;

        fn main() -> i32 {
          let b = lib.Box2[i32] { v: 5 };
          return shape.draw(b);
        }
      `,
      "shape.rho":
        "pub trait Shape { fn area(self) -> i32; }\npub fn draw[T: Shape](x: T) -> i32 { return x.area(); }\n",
      "lib.rho":
        'import "shape" as shape;\npub struct Box2[T] { v: T }\nimpl shape.Shape for Box2[T] { fn area(self) -> i32 { return 100; } }\n',
    };
    const main = files["main.rho"]!;
    const resolve = (path: string): string | null => {
      const name = path.replace(/^\.\//, "");
      return files[name] ?? null;
    };
    const project = compileProject(main, { path: "/p/src/main.rho", resolve });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    const ran = await run(main, { path: "/p/src/main.rho", resolve });
    assert.equal(ran.ok, true, `run failed: ${ran.error ?? "?"}`);
    assert.equal(ran.value, 100);
    const live = (ran.instance?.exports as Record<string, () => number>).__rho_live_objects?.() ?? -1;
    assert.equal(live, 0, "program must end with zero live objects");
  });
});

describe("dyn dispatch edges", () => {
  it("a default body on dyn dispatches the override per boxed payload", async () => {
    await runMain(
      `
      trait Greeter {
        fn greet(self) -> i32;
        fn hello(self) -> i32 { return self.greet() * 2; }
      }

      struct En { v: i32 }
      struct Fr { v: i32 }

      impl Greeter for En { fn greet(self) -> i32 { return self.v + 1; } }
      impl Greeter for Fr { fn greet(self) -> i32 { return self.v + 2; } }

      fn main() -> i32 {
        let a: dyn Greeter = En { v: 10 };
        let b: dyn Greeter = Fr { v: 10 };
        return a.hello() + b.hello();
      }
    `,
      46,
    );
  });

  it("a dyn cast inside a generic body answers per instantiation", async () => {
    await runMain(
      `
      trait Speak { fn word(self) -> i32; }
      struct A2 { v: i32 }
      struct B2 { v: i32 }
      impl Speak for A2 { fn word(self) -> i32 { return self.v + 1; } }
      impl Speak for B2 { fn word(self) -> i32 { return self.v + 2; } }

      fn loudest[T: Speak](xs: Array[T]) -> i32 {
        let mut best = 0;
        for x in xs {
          let d: dyn Speak = x;
          if d.word() > best { best = d.word(); }
        }
        return best;
      }
      fn main() -> i32 {
        let a: Array[A2] = [A2 { v: 10 }, A2 { v: 20 }];
        let b: Array[B2] = [B2 { v: 30 }];
        return loudest(a) + loudest(b);
      }
    `,
      53,
    );
  });
});

describe("the one-name law across traits", () => {
  it("two traits declaring one method name, both implemented for one type, refuse the impl collection", () => {
    expectError(
      `
      trait A { fn len(self) -> i32; }
      trait B { fn len(self) -> i32; }

      struct S { v: i32 }

      impl A for S { fn len(self) -> i32 { return self.v + 1; } }
      impl B for S { fn len(self) -> i32 { return self.v + 2; } }

      fn main() -> i32 { 0 }
    `,
      "E0231",
      "method 'len' is already defined on 'S'",
    );
  });
});
