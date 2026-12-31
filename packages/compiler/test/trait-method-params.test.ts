import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, format, instantiateRho } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * Type parameters on trait-impl methods: a trait requirement method may
 * declare its own type parameters, and the impl serving the requirement
 * declares the same count of its own — names local to the method, bounds at
 * least the requirement's, and a signature matching the requirement's shape
 * under the positional renaming — so ONE impl serves every call site the
 * requirement's signature admits. The laws live in checker/items.ts (the
 * trait declaration's validation), checker/trait-shape.ts (the conformance
 * verdict both impl collectors share), checker/impls.ts (the collectors),
 * checker/genmethods.ts (the per-call-site materialization) and
 * checker/trait-decls.ts (`canBeTraitObject` — a trait with a generic
 * requirement method has no trait-object form). Each refusal here is pinned
 * with its exact message and code; each positive leg compiles, runs `main`
 * and leak-checks.
 */

interface Expected {
  message: string;
  code: string;
}

function expectDiag(source: string, expected: Expected): Diagnostic[] {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === expected.message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${expected.message}' in: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  assert.equal(hit.code, expected.code, `wrong code for '${expected.message}'`);
  return result.diagnostics;
}

/** Compile, run `main`, and assert the result and that no heap object leaked. */
async function runMain(source: string): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports.main as () => number | bigint;
  const value = main();
  return { value, live: (instance.exports.__rho_live_objects as () => number)() };
}

const TRAIT_AND_IMPL = `
  trait Make {
    fn make[T](self, seed: T) -> T;
  }
  struct Widget { id: i32 }
  impl Make for Widget {
    fn make[U](self, seed: U) -> U {
      let _ = self.id;
      return seed;
    }
  }
`;

describe("trait method type parameters: the positive law", () => {
  it("one impl serves every call site the requirement's signature admits", async () => {
    const { value, live } = await runMain(`
      ${TRAIT_AND_IMPL}
      fn main() -> i32 {
        let w = Widget { id: 7 };
        let a = w.make(42);
        let b = w.make("hi");
        let c = w.make[bool](true);
        println(a);
        println(b);
        if c { return a; }
        return 0;
      }
    `);
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("the requirement's bounds re-check at every call through the impl", async () => {
    const { value, live } = await runMain(`
      trait Pick {
        fn pick[T: Cmp](self, a: T, b: T) -> T;
      }
      struct Scale { zero: i32 }
      impl Pick for Scale {
        fn pick[U: Cmp](self, a: U, b: U) -> U {
          let _ = self.zero;
          if a < b { return a; }
          return b;
        }
      }
      fn main() -> i32 {
        let s = Scale { zero: 0 };
        let i = s.pick(9, 4);
        let f = s.pick(2.5, 7.5);
        println(f);
        return i;
      }
    `);
    assert.equal(value, 4);
    assert.equal(live, 0);
  });

  it("a bound-based call dispatches through the impl, the trait name riding the signature", async () => {
    const { value, live } = await runMain(`
      ${TRAIT_AND_IMPL}
      fn drive[X: Make](x: X) -> i32 {
        let v = x.make(11);
        return v;
      }
      fn main() -> i32 {
        let w = Widget { id: 1 };
        let r = drive(w);
        println(r);
        return r;
      }
    `);
    assert.equal(value, 11);
    assert.equal(live, 0);
  });

  it("a generic trait impl template serves the generic requirement per instantiation", async () => {
    const { value, live } = await runMain(`
      trait Make {
        fn make[T](self, seed: T) -> T;
      }
      struct Holder[V] { v: V }
      impl Make for Holder[V] {
        fn make[U](self, seed: U) -> U {
          let _ = self.v;
          return seed;
        }
      }
      fn main() -> i32 {
        let h = Holder[i32] { v: 5 };
        let a = h.make("x");
        let b = h.make(21);
        println(a);
        return b;
      }
    `);
    assert.equal(value, 21);
    assert.equal(live, 0);
  });

  it("a concrete-instantiation trait impl serves it the same way", async () => {
    const { value, live } = await runMain(`
      trait Make {
        fn make[T](self, seed: T) -> T;
      }
      struct Holder[V] { v: V }
      impl Make for Holder[i32] {
        fn make[U](self, seed: U) -> U {
          let _ = self.v;
          return seed;
        }
      }
      fn main() -> i32 {
        let h = Holder[i32] { v: 5 };
        let a = h.make("ok");
        let b = h.make(9);
        println(a);
        return b;
      }
    `);
    assert.equal(value, 9);
    assert.equal(live, 0);
  });

  it("an inherited generic default body serves like a written one", async () => {
    const { value, live } = await runMain(`
      trait Make {
        fn make[T](self, seed: T) -> T { return seed; }
      }
      struct Rock { w: i32 }
      impl Make for Rock { }
      fn main() -> i32 {
        let r = Rock { w: 2 };
        let a = r.make(99);
        println(a);
        return a - 99;
      }
    `);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("the impl's own parameter names are local — a rename still conforms", async () => {
    const { value, live } = await runMain(`
      trait Make {
        fn make[T](self, seed: T) -> T;
      }
      struct Widget { id: i32 }
      impl Make for Widget {
        fn make[Seed](self, alt: Seed) -> Seed {
          let _ = self.id;
          return alt;
        }
      }
      fn main() -> i32 {
        let w = Widget { id: 3 };
        let r = w.make("zz");
        println(r);
        return 0;
      }
    `);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("the requirement's associated members read through the impl's bindings", async () => {
    const { value, live } = await runMain(`
      trait Take2 {
        type Item;
        fn take[T](self, t: T) -> Item;
      }
      struct Bag { }
      impl Take2 for Bag {
        type Item = i32;
        fn take[U](self, t: U) -> i32 {
          let _ = t;
          return 41;
        }
      }
      fn main() -> i32 {
        let b = Bag { };
        let r = b.take("x");
        println(r);
        return r + 1;
      }
    `);
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("a `mut self` generic requirement dispatches through the borrowed receiver", async () => {
    const { value, live } = await runMain(`
      trait Put {
        fn put[T](mut self, v: T);
      }
      struct Acc { n: i32 }
      impl Put for Acc {
        fn put[U](mut self, v: U) {
          let _ = v;
          self.n = self.n + 1;
        }
      }
      fn main() -> i32 {
        let mut a = Acc { n: 0 };
        a.put(1);
        a.put("s");
        return a.n;
      }
    `);
    assert.equal(value, 2);
    assert.equal(live, 0);
  });

  it("a supertrait's plain requirement sits beside the generic one", async () => {
    const { value, live } = await runMain(`
      trait Base2 { fn base(self) -> i32; }
      trait Sup: Base2 {
        fn sup[T](self, t: T) -> T;
      }
      struct S2 { }
      impl Base2 for S2 {
        fn base(self) -> i32 { return 3; }
      }
      impl Sup for S2 {
        fn sup[U](self, t: U) -> U {
          let _ = self.base();
          return t;
        }
      }
      fn main() -> i32 {
        let s = S2 { };
        let r = s.sup(9);
        println(r);
        return r;
      }
    `);
    assert.equal(value, 9);
    assert.equal(live, 0);
  });

  it("a stronger bound on the impl's parameter is legal; its calls re-check it", async () => {
    const { value, live } = await runMain(`
      trait Make {
        fn make[T](self, seed: T) -> T;
      }
      struct Widget { id: i32 }
      impl Make for Widget {
        fn make[U: Cmp](self, seed: U) -> U {
          let _ = self.id;
          return seed;
        }
      }
      fn main() -> i32 {
        let w = Widget { id: 7 };
        let a = w.make(3);
        println(a);
        return a;
      }
    `);
    assert.equal(value, 3);
    assert.equal(live, 0);
  });
});

describe("trait method type parameters: the refusal laws", () => {
  it("own parameters against a concrete requirement refuse (E0228)", () => {
    expectDiag(
      `
      trait Plain { fn hit(self) -> i32; }
      struct W { v: i32 }
      impl Plain for W {
        fn hit[T](self) -> i32 { return self.v; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'hit' of a trait impl cannot declare its own type parameters — the requirement signature of 'Plain.hit' is concrete, and the impl must match it exactly; the own-parameter form belongs to an inherent 'impl W' method or an 'ext' block",
        code: "E0228",
      },
    );
  });

  it("a generic requirement demands the impl's own parameters (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T](self, seed: T) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make(self, seed: i32) -> i32 { let _ = self.v; return seed; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' must declare its own type parameters: trait 'Make' spells the generic requirement 'fn make[T](...)' — the impl's method declares one parameter per requirement parameter (its own local names), and the call infers them from its arguments",
        code: "E0231",
      },
    );
  });

  it("a parameter-count mismatch between the two lists refuses (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T, S](self, seed: T, alt: S) -> S; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U](self, seed: U, alt: U) -> U { let _ = self.v; return alt; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' declares 1 own type parameter(s), but trait 'Make' spells 2 on its requirement 'fn make[T, S](...)' — the impl's list maps onto the requirement's positionally",
        code: "E0231",
      },
    );
  });

  it("a bound the requirement spells that the impl drops refuses (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T: Show](self, seed: T) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U](self, seed: U) -> U { let _ = self.v; return seed; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' declares parameter 'U' without the bound 'Show' the requirement spells: trait 'Make' bounds 'T' with 'Show', and the impl must satisfy the requirement's bounds at the impl site — write 'fn make[U: Show](...)'",
        code: "E0231",
      },
    );
  });

  it("a parameter type off the requirement's shape refuses (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T](self, seed: T) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U](self, seed: Array[U]) -> U { let _ = self.v; return self.v; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' parameter 'seed' does not match the requirement's shape: trait 'Make' spells 'fn make[T]' with parameter 'seed', and the impl's signature must match it (each requirement parameter reads the impl method's corresponding own parameter) — align the signature of 'make' on 'W' with the trait's",
        code: "E0231",
      },
    );
  });

  it("a return type off the requirement's shape refuses (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T](self, seed: T) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U](self, seed: U) -> Array[U] { return [seed]; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' return type does not match the requirement's shape: trait 'Make' spells 'fn make[T]' answering under its own parameters, and the impl's answer must read the same with its own parameters in the requirement's positions",
        code: "E0231",
      },
    );
  });

  it("the value-parameter count still reads the trait's shape (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T](self, seed: T) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U](self) -> U { let _ = self.v; return self.v; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message: "method 'make' has 1 parameter(s), but trait 'Make' expects 2",
        code: "E0231",
      },
    );
  });

  it("the receiver-mutability agreement runs through the shape law (E0217)", () => {
    expectDiag(
      `
      trait Make { fn make[T](mut self, seed: T) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U](self, seed: U) -> U { let _ = self.v; return seed; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' must declare 'mut self': trait 'Make' spells the mutating receiver, and every dispatch through the bound hands the impl the borrowed place — write 'fn make[U](mut self)'",
        code: "E0217",
      },
    );
  });

  it("a duplicate type parameter on the trait's requirement refuses (E0228)", () => {
    expectDiag(
      `
      trait Make { fn make[T, T](self, a: T, b: T) -> T; }
      fn main() -> i32 { return 0; }
    `,
      {
        message: "duplicate type parameter 'T' on trait method 'Make.make'",
        code: "E0228",
      },
    );
  });

  it("a const parameter on the trait's requirement refuses (E0213)", () => {
    expectDiag(
      `
      trait Make { fn make[const N: i32](self) -> i32; }
      struct W { v: i32 }
      impl Make for W {
        fn make(self) -> i32 { return self.v; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "trait method 'make' cannot declare its own const parameter 'N' — a method's own parameters infer from the call's arguments, and a constant is a value no runtime argument carries (E0213); spell the parameter as a type parameter",
        code: "E0213",
      },
    );
  });

  it("a trait with a generic requirement method has no trait-object form (E0231)", () => {
    expectDiag(
      `
      ${TRAIT_AND_IMPL}
      fn main() -> i32 {
        let w: dyn Make = Widget { id: 1 } as dyn Make;
        return 0;
      }
    `,
      {
        message:
          "'dyn Make' has no trait-object form: its method 'make' declares type parameters of its own ([T]), and a flat vtable cannot spell a generic signature — one slot would have to serve every call's binding, and dispatch pins nothing at run time; bound a type parameter with '[T: Make]' instead — 'dyn' is for traits whose signatures stay concrete",
        code: "E0231",
      },
    );
  });

  it("an unknown type in the requirement's generic signature refuses at the declaration (E0208)", () => {
    expectDiag(
      `
      trait Make { fn make[T](self, seed: Bogus) -> T; }
      fn main() -> i32 { return 0; }
    `,
      {
        message: "unknown type 'Bogus' in parameter 'seed' of trait method 'Make.make'",
        code: "E0208",
      },
    );
  });

  it("a method with its own parameters has no value form until they are named (E0227)", () => {
    expectDiag(
      `
      ${TRAIT_AND_IMPL}
      fn main() -> i32 {
        let w = Widget { id: 1 };
        let f = w.make;
        return 0;
      }
    `,
      {
        message:
          "method 'make' declares its own type parameters, so it has no value form until they are named — call it ('recv.make[U](...)') or bind it at a call site",
        code: "E0227",
      },
    );
  });

  it("an own parameter nothing binds refuses at the call naming the valve (E0226)", () => {
    expectDiag(
      `
      trait Make { fn make[T](self) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U](self) -> U { let _ = self.v; return self.v; }
      }
      fn main() -> i32 {
        let w = W { v: 1 };
        let x = w.make();
        println(x);
        return 0;
      }
    `,
      {
        message:
          "cannot infer type parameter 'U' at this call; pass it explicitly — write 'w.make[U](...)' — or annotate the arguments",
        code: "E0226",
      },
    );
  });

  it("an explicit list longer than the declaration refuses (E0227)", () => {
    expectDiag(
      `
      ${TRAIT_AND_IMPL}
      fn main() -> i32 {
        let w = Widget { id: 1 };
        let x = w.make[i32, string](1, "a");
        println(x);
        return 0;
      }
    `,
      {
        message:
          "method 'Widget.make' declares 1 type parameter(s), found 2 explicit type argument(s)",
        code: "E0227",
      },
    );
  });

  it("a call violating the impl's stronger bound refuses at the call site (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T](self, seed: T) -> T; }
      struct W { v: i32 }
      impl Make for W {
        fn make[U: Cmp](self, seed: U) -> U { let _ = self.v; return seed; }
      }
      struct Weird { f: (i32) -> i32 }
      fn main() -> i32 {
        let w = W { v: 7 };
        let a = w.make(Weird { f: fn(x: i32) -> i32 { return x; } });
        return 0;
      }
    `,
      {
        message:
          "'Weird' does not implement 'Cmp' (bound of parameter 'U' in 'make')",
        code: "E0231",
      },
    );
  });

  it("the template collector enforces the same laws on `impl Trait for Box[T]` (E0231)", () => {
    expectDiag(
      `
      trait Make { fn make[T: Show](self, seed: T) -> T; }
      struct Holder[V] { v: V }
      impl Make for Holder[V] {
        fn make[U](self, seed: U) -> U { let _ = self.v; return seed; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' declares parameter 'U' without the bound 'Show' the requirement spells: trait 'Make' bounds 'T' with 'Show', and the impl must satisfy the requirement's bounds at the impl site — write 'fn make[U: Show](...)'",
        code: "E0231",
      },
    );
  });

  it("the inherited default's own parameters stay nameable apart from the impl's (E0228)", () => {
    expectDiag(
      `
      trait Make {
        fn make[T](self, seed: T) -> T { return seed; }
      }
      struct Box2[T] { v: T }
      impl Make for Box2[T] { }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' declares type parameter 'T', shadowing the impl's own parameter of the same name — the two families must stay nameable apart; rename the method's parameter",
        code: "E0228",
      },
    );
  });

  it("an ext method naming a trait impl's generic method refuses (E0236)", () => {
    expectDiag(
      `
      ${TRAIT_AND_IMPL}
      ext Widget {
        pub fn make[V](self, v: V) -> V { return v; }
      }
      fn main() -> i32 { return 0; }
    `,
      {
        message:
          "method 'make' of this ext block is already defined on 'Widget' by the type's own impl — a method name is unique per type across its impls and exts, and the inherent method wins the lookup; rename the ext method",
        code: "E0236",
      },
    );
  });
});

describe("trait method type parameters: the formatting law", () => {
  it("the requirement's list prints back with its bounds, idempotently", () => {
    const src = `trait Make {\n  // a generic requirement\n  fn make[T: Cmp + Show](self, seed: T) -> T;\n}\n`;
    const once = format(src);
    assert.ok(
      once.includes("fn make[T: Cmp + Show](self, seed: T) -> T;"),
      `the type parameters must print: ${JSON.stringify(once)}`,
    );
    assert.ok(once.includes("// a generic requirement"), "the comment must survive");
    assert.equal(format(once), once, "formatting must be idempotent");
  });
});
