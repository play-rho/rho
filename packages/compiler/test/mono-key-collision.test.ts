/**
 * The method-key collision law (covwave10): rho's naming rules are LINTS
 * (W0002, spec/style.md — "never fails a compile — the name works"), so an
 * identifier may legally spell `__`, and the method mangle
 * `${type}__${method}` concatenates two such identifiers. Two distinct
 * legal (type, method) pairs could therefore spell one key:
 *
 *   - across types: `A.f__g` and `A__f.g` both spell `A__f__g`;
 *   - across kinds: a generic method's own-parameter tail joins the key the
 *     same way, so `A.f[i32]` and a plain `A.f__i32` both spell
 *     `A__f__i32` — and the generic call site SILENTLY ADOPTED the plain
 *     body (the recorded program answered 400 where the semantics answer
 *     300, both declaration orders, deterministic).
 *
 * The cure is the ownership claim (`Checker.claimFnKey`): every method
 * identity registers under the natural spelling when it is free and a
 * `$N`-minted key when a foreign identity got there first (`$` cannot
 * appear in an identifier or a type spelling, so a mint can never collide
 * with a natural key or an overload suffix — those suffix type spellings).
 * Same-name members of ONE type keep the shared key the adoption carves
 * ride (the iterator `next` carve, the Index overload join, the synthesized
 * Show/Clone adoption): their identity is the same (type, name) pair.
 *
 * Each pin compiles, runs `main` under the real pipeline, and holds the
 * exact value plus the RC-balance law (zero live objects at exit); the
 * refusal pins carry the code and the message needle.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, run } from "../src/index.js";

/** Compile, run `main`, and hold the exact value and the zero-live law. */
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

/** Assert the source fails to compile with an error carrying code and needle. */
function expectError(source: string, code: string, needle: string): void {
  const res = check(source);
  assert.equal(res.ok, false, "expected a compile error, got ok");
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.code === code && d.message.includes(needle)),
    `expected a ${code} error containing '${needle}', got: ${JSON.stringify(res.diagnostics.map((d) => `${d.code ?? ""}: ${d.message}`))}`,
  );
}

describe("method-key collisions: the ownership law", () => {
  it("a generic own-parameter method and a plain method whose name spells its key keep BOTH bodies (the wrong-code face, cured)", async () => {
    // The recorded bug: the plain `f__i32` registered first (collection
    // precedes every body check), the generic call site's materialization
    // found the key taken and answered the plain body — 400 where the
    // parameters' own semantics answer 300.
    await runMain(
      `
      struct A { v: i32 }

      impl A {
        fn f[U](self, u: U) -> i64 { return 100; }
        fn f__i32(self, u: i32) -> i64 { return 200; }
      }

      fn main() -> i32 {
        let a = A { v: 1 };
        let genericAnswer = a.f[i32](5);
        let plainAnswer = a.f__i32(5);
        return (genericAnswer + plainAnswer) as i32;
      }
    `,
      300,
    );
  });

  it("the same pair in the reverse call order keeps both bodies too", async () => {
    await runMain(
      `
      struct B { v: i32 }

      impl B {
        fn f[U](self, u: U) -> i64 { return 100; }
        fn f__i32(self, u: i32) -> i64 { return 200; }
      }

      fn main() -> i32 {
        let b = B { v: 1 };
        let plainAnswer = b.f__i32(5);
        let genericAnswer = b.f[i32](5);
        return (genericAnswer + plainAnswer) as i32;
      }
    `,
      300,
    );
  });

  it("each spelling answers its own body at three own-argument widths", async () => {
    await runMain(
      `
      struct W { v: i32 }

      impl W {
        fn g[U](self, u: U) -> i64 { return 1000; }
        fn g__i32(self, u: i32) -> i64 { return 1; }
        fn g__i64(self, u: i64) -> i64 { return 2; }
        fn g__string(self, u: string) -> i64 { return 3; }
      }

      fn main() -> i64 {
        let w = W { v: 0 };
        return w.g[i32](0) + w.g__i32(0) + w.g[i64](0) + w.g__i64(0) + w.g[string]("x") + w.g__string("x");
      }
    `,
      3006n,
    );
  });

  it("two types whose spellings collide through `__` keep both methods (A.f__g vs A__f.g)", async () => {
    // The recorded false refusal: the second block was refused E0231
    // "method 'g' is already defined on 'A__f'" — a message about a
    // duplicate that never existed, caused by the foreign key. Both methods
    // now register and dispatch their own bodies.
    await runMain(
      `
      struct A { v: i32 }
      struct A__f { v: i32 }

      impl A {
        fn f__g(self) -> i32 { return self.v + 10; }
      }
      impl A__f {
        fn g(self) -> i32 { return self.v + 20; }
      }

      fn main() -> i32 {
        let a: A = A { v: 1 };
        let b: A__f = A__f { v: 2 };
        return a.f__g() + b.g();
      }
    `,
      33,
    );
  });

  it("a bracketed instance key never meets a `__`-spelled method name", async () => {
    // `Box[i32]__area` (the generic instance's key) and `BoxH__i32__area`
    // (the plain method's key) differ in characters no identifier can
    // confuse — the pin holds the old safety alongside the mint cure.
    await runMain(
      `
      struct Box[T] { v: T }
      struct BoxH { v: i32 }

      impl Box[T] {
        fn area(self) -> i32 { return 7; }
      }
      impl BoxH {
        fn i32__area(self) -> i32 { return 9; }
      }

      fn main() -> i32 {
        let b: Box[i32] = Box { v: 1 };
        let h: BoxH = BoxH { v: 2 };
        return b.area() + h.i32__area();
      }
    `,
      16,
    );
  });

  it("a user method named `from__S` and the From[S] bridge for T both register; the `as` conversion and the method each answer their own body", async () => {
    // The From bridge's key spells `T__from__i32` — the same string a plain
    // method named `from__i32` (a self-taking member — every inherent impl
    // method takes the receiver) registers under. The second identity mints
    // its own key; `fromImpls` answers the bridge's name and the `as` site
    // converts, while the dot call reads the method row.
    await runMain(
      `
      struct Meters { v: i32 }
      struct Meters2 { v: i32 }

      impl From[i32] for Meters {
        fn from(e: i32) -> Meters { return Meters { v: e }; }
      }

      impl Meters2 {
        fn from__i32(self, e: i32) -> i64 { return 500; }
      }

      fn main() -> i32 {
        let m = 21 as Meters;
        let m2 = Meters2 { v: 0 };
        return m.v + m2.from__i32(1) as i32;
      }
    `,
      521,
    );
  });
});

describe("method-key collisions: the one-name law the cure keeps", () => {
  it("the same-name twin on the SAME type still refuses (the true duplicate)", () => {
    expectError(
      `
      struct S { v: i32 }

      impl S {
        fn hit(self) -> i32 { return self.v; }
        fn hit(self) -> i64 { return 2; }
      }
      fn main() -> i32 { 0 }
    `,
      "E0231",
      "method 'hit' is already defined on 'S'",
    );
  });

  it("a trait impl member beside an inherent method of the same name on one type still refuses", () => {
    expectError(
      `
      trait Mark { fn tag(self) -> i32; }
      struct S { v: i32 }

      impl S {
        fn tag(self) -> i32 { return self.v; }
      }
      impl Mark for S {
        fn tag(self) -> i32 { return self.v; }
      }
      fn main() -> i32 { 0 }
    `,
      "E0231",
      "already defined",
    );
  });

  it("two generic free functions of one name refuse at the declaration — the fn-instance mangle never collides", () => {
    expectError(
      `
      struct Wrap[T] { v: T }
      struct Holder[T] { v: T }

      fn f[T](x: Wrap[T]) -> i32 { return 1; }
      fn f[T](x: Holder[T]) -> i32 { return 2; }
      fn main() -> i32 { 0 }
    `,
      "E0208",
      "function 'f' is already defined",
    );
  });
});
