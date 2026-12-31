import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, format, instantiateRho } from "../src/index.js";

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

/** Assert the source fails to compile with one diagnostic carrying `code` and a message containing `needle`. */
function expectError(source: string, code: string, needle: string): void {
  const res = check(source);
  assert.equal(res.ok, false, `expected a compile error, got ok`);
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.code === code && d.message.includes(needle)),
    `expected an ${code} error containing '${needle}', got: ${JSON.stringify(res.diagnostics.map((d) => `${d.code ?? ""}: ${d.message}`))}`,
  );
}

describe("impl block bounds", () => {
  it("runs a bounded inherent block's method per carrying instance", async () => {
    const { value, live } = await runMain(`
      trait Fold {
        fn twice(self) -> i32;
      }

      impl Fold for i32 {
        fn twice(self) -> i32 { return self * 2; }
      }

      impl Fold for f64 {
        fn twice(self) -> i32 { return 200; }
      }

      struct Grid[T] { v: T }

      impl[T: Fold] Grid[T] {
        fn cell(self) -> i32 { return self.v.twice(); }
      }

      fn main() -> i32 {
        let a: Grid[i32] = Grid { v: 21 };
        let b: Grid[f64] = Grid { v: 1.5 };
        return a.cell() + b.cell();
      }
    `);
    assert.equal(value, 242);
    assert.equal(live, 0);
  });

  it("resolves a projection through the block's bound inside the block's body", async () => {
    const { value, live } = await runMain(`
      trait Cell {
        type Store;
      }

      impl Cell for i32 {
        type Store = i32;
      }

      struct W[T] { v: T }

      impl[T: Cell] W[T] {
        fn fill(self) -> i32 {
          let cells: Array[T.Store] = Array.new(3, self.v);
          return cells.len();
        }
      }

      fn main() -> i32 {
        return W[i32] { v: 5 }.fill();
      }
    `);
    assert.equal(value, 3);
    assert.equal(live, 0);
  });

  it("consumes a bounded trait impl from generic code bounded by the trait", async () => {
    const { value, live } = await runMain(`
      trait Fold {
        fn twice(self) -> i32;
      }

      impl Fold for i32 {
        fn twice(self) -> i32 { return self * 2; }
      }

      struct Box[T] { v: T }

      trait Wrap {
        type Inner;
        fn unwrap(self) -> Self.Inner;
      }

      impl[T: Fold] Wrap for Box[T] {
        type Inner = T;
        fn unwrap(self) -> T { return self.v; }
      }

      fn unwrapTwice[T: Fold](b: Box[T]) -> i32 {
        return b.unwrap().twice();
      }

      fn main() -> i32 {
        return unwrapTwice(Box[i32] { v: 10 });
      }
    `);
    assert.equal(value, 20);
    assert.equal(live, 0);
  });

  it("admits an operator through a bounded block and refuses it without the bound", () => {
    expectError(
      `
      struct Acc[T] { v: T }

      trait Plus {
        fn plusOne(self) -> i32;
      }

      impl Plus for i32 {
        fn plusOne(self) -> i32 { return self + 1; }
      }

      struct Cell2 {}

      impl[T: Plus] Add for Acc[T] {
        fn add(self, other: Acc[T]) -> Acc[T] { return Acc { v: self.v }; }
      }

      fn main() -> i32 {
        let a = Acc[Cell2] { v: Cell2 {} };
        let b = a + a;
        return b.v.plusOne();
      }
      `,
      "E0231",
      "is not defined for 'Acc[Cell2]'",
    );
  });

  it("refuses a non-carrying instance's call naming the missing bound and the block (E0237)", () => {
    expectError(
      `
      trait Dtype {
        fn tag(self) -> i32;
      }

      impl Dtype for i32 {
        fn tag(self) -> i32 { return 1; }
      }

      struct Cell2 {}

      struct NdArray[T] { v: T }

      impl[T: Dtype] NdArray[T] {
        fn tag(self) -> i32 { return self.v.tag(); }
      }

      fn main() -> i32 {
        let a = NdArray[Cell2] { v: Cell2 {} };
        return a.tag();
      }
      `,
      "E0237",
      "'Cell2' does not implement 'Dtype', so 'impl[T: Dtype] NdArray[T]' — which declares 'tag' — is no candidate for this instance",
    );
    expectError(
      `
      trait Dtype {
        fn tag(self) -> i32;
      }

      impl Dtype for i32 {
        fn tag(self) -> i32 { return 1; }
      }

      struct Cell2 {}

      struct NdArray[T] { v: T }

      impl[T: Dtype] Show2 for NdArray[T] {
        fn tag(self) -> i32 { return self.v.tag(); }
      }

      trait Show2 {
        fn tag(self) -> i32;
      }

      fn main() -> i32 {
        let a = NdArray[Cell2] { v: Cell2 {} };
        return a.tag();
      }
      `,
      "E0237",
      "'Cell2' does not implement 'Dtype', so 'impl[T: Dtype] Show2 for NdArray[T]' — which declares 'tag' — is no candidate for this instance",
    );
  });

  it("refuses E0237 through a generic instantiation at the call inside the generic", () => {
    const decls = `
      trait Dtype { fn tag(self) -> i32; }
      impl Dtype for i32 { fn tag(self) -> i32 { return 1; } }
      trait Tag { fn mark(self) -> i32; }
      struct OnlyTag { n: i32 }
      impl Tag for OnlyTag { fn mark(self) -> i32 { return 7; } }
      struct NdArray[T] { v: T }
      impl[T: Dtype] NdArray[T] {
        fn tag(self) -> i32 { return self.v.tag(); }
      }
`;
    const genericBody = check(`${decls}
      fn pick[T: Tag](a: NdArray[T]) -> i32 { return a.tag(); }
      fn main() -> i32 { return 0; }`);
    assert.equal(genericBody.ok, true, `the generic body compiles against the bound: ${JSON.stringify(genericBody.diagnostics)}`);
    const source = `${decls}
      fn pick[T: Tag](a: NdArray[T]) -> i32 { return a.tag(); }
      fn main() -> i32 {
        let a = NdArray[OnlyTag] { v: OnlyTag { n: 1 } };
        return pick(a);
      }`;
    const res = check(source);
    assert.equal(res.ok, false, "the instantiation's call inside the generic must refuse");
    const hit = res.diagnostics.find((d) => d.code === "E0237");
    assert.ok(
      hit !== undefined,
      `expected an E0237 diagnostic, got: ${JSON.stringify(res.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
    );
    assert.equal(
      hit.message,
      "the call's instance does not carry the bound the block needs: 'OnlyTag' does not implement 'Dtype', so 'impl[T: Dtype] NdArray[T]' — which declares 'tag' — is no candidate for this instance (its members resolve only where the type argument carries the block's bound); implement 'Dtype' for 'OnlyTag' beside the block, or call a method of a block whose bound holds",
    );
    assert.equal(source.slice(hit.start, hit.end), "tag", "the refusal lands on the member call inside the generic");
    assert.ok(
      hit.start > source.indexOf("fn pick") && hit.end < source.indexOf("fn main"),
      "the refusal names the call inside the generic, not the call site in main",
    );
  });

  it("keeps the E0237 voice one diagnostic per call site", () => {
    const res = check(`
      trait Dtype {
        fn tag(self) -> i32;
      }

      impl Dtype for i32 {
        fn tag(self) -> i32 { return 1; }
      }

      struct Cell2 {}

      struct NdArray[T] { v: T }

      impl[T: Dtype] NdArray[T] {
        fn tag(self) -> i32 { return self.v.tag(); }
      }

      fn main() -> i32 {
        let a = NdArray[Cell2] { v: Cell2 {} };
        return a.tag();
      }
    `);
    const e0253 = res.diagnostics.filter((d) => d.code === "E0237");
    assert.equal(e0253.length, 1, `expected exactly one E0237, got ${e0253.length}`);
  });

  it("refuses a bounded and an unbounded trait impl of one head (E0208, naming both)", () => {
    expectError(
      `
      trait Fold { }
      struct Box[T] { v: T }
      impl Show2 for Box[T] { fn tag(self) -> i32 { return 1; } }
      impl[T: Fold] Show2 for Box[T] { fn tag(self) -> i32 { return 2; } }
      trait Show2 { fn tag(self) -> i32; }
      fn main() -> i32 { return 0; }
      `,
      "E0208",
      "two impls of trait 'Show2' for 'Box[T]' overlap",
    );
  });

  it("refuses two bounded impls whose bounds coincide (E0208)", () => {
    expectError(
      `
      trait Fold { }
      struct Box[T] { v: T }
      impl[T: Fold] Box[T] { fn a(self) -> i32 { return 1; } }
      impl[T: Fold] Box[T] { fn b(self) -> i32 { return 2; } }
      fn main() -> i32 { return 0; }
      `,
      "E0208",
      "spell the same pattern",
    );
  });

  it("runs two bounded blocks of one type with disjoint bounds and disjoint names", async () => {
    const { value, live } = await runMain(`
      trait Fold {
        fn twice(self) -> i32;
      }

      impl Fold for i32 {
        fn twice(self) -> i32 { return self * 2; }
      }

      trait Tag {
        fn tag(self) -> i32;
      }

      impl Tag for i32 {
        fn tag(self) -> i32 { return 1; }
      }

      struct Box[T] { v: T }

      impl[T: Fold] Box[T] {
        fn a(self) -> i32 { return self.v.twice(); }
      }

      impl[T: Tag] Box[T] {
        fn b(self) -> i32 { return self.v.tag(); }
      }

      fn main() -> i32 {
        let x: Box[i32] = Box { v: 5 };
        return x.a() + x.b();
      }
    `);
    assert.equal(value, 11);
    assert.equal(live, 0);
  });

  it("refuses the same method name on two blocks whose bounds differ (E0231, blocks do not overload)", () => {
    expectError(
      `
      trait Fold { }
      trait Tag { }
      struct Box[T] { v: T }
      impl[T: Fold] Box[T] { fn a(self) -> i32 { return 1; } }
      impl[T: Tag] Box[T] { fn a(self) -> i32 { return 2; } }
      fn main() -> i32 { return 0; }
      `,
      "E0231",
      "method 'a' is declared by two impl blocks of 'Box' whose bounds differ",
    );
  });

  it("refuses a block whose parameter list renames or fixes the type's parameters", () => {
    expectError(
      `
      trait Fold { }
      struct Box[T] { v: T }
      impl[X: Fold] Box[X] { fn a(self) -> i32 { return 1; } }
      fn main() -> i32 { return 0; }
      `,
      "E0231",
      "the impl block's parameter list binds the type's parameters",
    );
    expectError(
      `
      trait Fold { }
      struct Box[T] { v: T }
      impl[T: Fold] Box[i32] { fn a(self) -> i32 { return 1; } }
      fn main() -> i32 { return 0; }
      `,
      "E0231",
      "the impl block's parameter list binds a generic type's parameters",
    );
    expectError(
      `
      trait Fold { }
      struct Plain { v: i32 }
      impl[T: Fold] Plain { fn a(self) -> i32 { return 1; } }
      fn main() -> i32 { return 0; }
      `,
      "E0231",
      "the impl block's parameter list binds a generic type's parameters",
    );
  });

  it("teaches the fixed-array near-miss at the parse, never a late shadow error", () => {
    expectError(
      `
      struct Box[T] { v: T }
      impl [i32] Box[i32] { fn a(self) -> i32 { return 1; } }
      fn main() -> i32 { return 0; }
      `,
      "E0100",
      "type parameter 'i32' of the impl block shadows the type 'i32' — 'impl [' always begins the block's parameter list",
    );
  });

  it("keeps the declaration's own bound law at the instantiation (E0231)", () => {
    expectError(
      `
      trait Fold { }
      struct Cell2 {}
      struct Box[T: Fold] { v: T }
      fn main() -> i32 {
        let a = Box[Cell2] { v: Cell2 {} };
        return 0;
      }
      `,
      "E0231",
      "'Cell2' does not implement 'Fold' (bound of parameter 'T' in 'Box')",
    );
  });

  it("compiles a bounded block's methods per instantiation with no runtime bound test", async () => {
    // The bounded block's method materializes once per distinct argument
    // tuple — two calls on the same instance share the one body (the cache
    // key already includes the arguments) — and the leak check holds.
    const { value, live } = await runMain(`
      trait Fold {
        fn twice(self) -> i32;
      }

      impl Fold for i32 {
        fn twice(self) -> i32 { return self * 2; }
      }

      impl Fold for f64 {
        fn twice(self) -> i32 { return 200; }
      }

      struct Grid[T] { v: T }

      impl[T: Fold] Grid[T] {
        fn cell(self) -> i32 { return self.v.twice(); }
      }

      fn main() -> i32 {
        let a: Grid[i32] = Grid { v: 1 };
        let b = a.cell();
        let c = a.cell();
        let d: Grid[f64] = Grid { v: 2.0 };
        return b + c + d.cell();
      }
    `);
    assert.equal(value, 204);
    assert.equal(live, 0);
  });

  it("formats the bounded-impl spelling idempotently", () => {
    const src = `trait Fold {}

struct Grid[T] {
  v: T,
}

// a comment above the bounded block
impl[T: Fold] Grid[T] {
  fn cell(self) -> i32 {
    return 1;
  }
}
`;
    const s1 = format(src);
    assert.ok(s1.includes("impl[T: Fold] Grid[T]"), `the header keeps the block's bounds: ${s1}`);
    const s2 = format(s1);
    assert.equal(s2, s1, "fmt is idempotent over the bounded-impl spelling");
    assert.ok(s1.includes("// a comment above the bounded block"), "the formatter never loses a comment");
  });
});
