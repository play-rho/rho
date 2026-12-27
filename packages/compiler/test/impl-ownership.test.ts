import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * Impl ownership and coherence: the duplicate-impl conflicts, each pinned
 * to its exact message, code and span. A second impl of one pair never
 * dispatches — the collection laws refuse it where it is written, and the
 * call-site law refuses the instance a pair of equally specific impls
 * cannot resolve. checker.test.ts pins the concrete-vs-concrete trait
 * overlap ("two impls of trait 'T' for 'S' overlap — coherence: one trait
 * has one impl per type") and the duplicate inherent method
 * ("duplicate method 'get' in impl of 'Box'"); this file pins the shapes
 * those pins leave out: the generic inherent pair, the equally specific
 * call, the template-vs-concrete twin, the slice and primitive targets,
 * and the ext blocks' second method.
 */

interface Expected {
  message: string;
  code: string;
  start?: number;
  end?: number;
}

function expectExact(source: string, expected: Expected): Diagnostic[] {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === expected.message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${expected.message}' in: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  assert.equal(hit.code, expected.code, `wrong code for '${expected.message}'`);
  if (expected.start !== undefined) {
    assert.equal(hit.start, expected.start, `wrong span start for '${expected.message}'`);
  }
  if (expected.end !== undefined) {
    assert.equal(hit.end, expected.end, `wrong span end for '${expected.message}'`);
  }
  return result.diagnostics;
}

describe("impl ownership: the duplicate-impl conflicts", () => {
  it("two inherent impls of one pattern refuse the second block, naming the pattern", () => {
    const secondBlock = "impl Pair[T, U] { fn get2(self) -> T { return self.a; } }";
    const src = [
      "struct Pair[T, U] { a: T, b: U }",
      "impl Pair[T, U] { fn get(self) -> T { return self.a; } }",
      secondBlock,
      "fn main() -> i32 { return 0; }",
    ].join("\n");
    const start = src.indexOf(secondBlock);
    expectExact(src, {
      message:
        "two inherent impls of 'Pair' spell the same pattern ('impl Pair[T, U]') — the call on a matching instance cannot pick between them (equally specific); the second block never dispatches — merge the blocks or fix a different subset of the parameters in one",
      code: "E0207",
      start,
      end: start + secondBlock.length,
    });
  });

  it("a call matching two equally specific inherent impls refuses once, at the method name", () => {
    const src = [
      "struct Pair[T, U] { a: T, b: U }",
      "impl Pair[i32, U] { fn get(self) -> i32 { return self.a; } }",
      "impl Pair[T, i32] { fn get(self) -> T { return self.a; } }",
      "fn main() -> i32 { let p: Pair[i32, i32] = Pair { a: 1, b: 2 }; return p.get(); }",
    ].join("\n");
    const diagnostics = expectExact(src, {
      message:
        "the call on this instance matches two equally specific inherent impls of 'Pair' that both declare 'get' — 'impl Pair[i32, U]' and 'impl Pair[T, i32]' — and neither outranks the other; fix another subset of the parameters in one of them, or rename one method",
      code: "E0207",
      // The method name's own span ('get' inside 'p.get()').
      start: src.indexOf("p.get()") + 2,
      end: src.indexOf("p.get()") + 5,
    });
    // One diagnostic per root cause: the call site resolves through two
    // independent probes (the method-template lookup, then the eager
    // per-site materialization) and both consult the same registry — the
    // ambiguity reports once, and the report's remainder is the honest
    // no-method follow-up, nothing else.
    assert.deepEqual(
      diagnostics.map((d) => d.message),
      [
        "the call on this instance matches two equally specific inherent impls of 'Pair' that both declare 'get' — 'impl Pair[i32, U]' and 'impl Pair[T, i32]' — and neither outranks the other; fix another subset of the parameters in one of them, or rename one method",
        "type 'Pair[i32, i32]' has no method 'get'",
      ],
    );
  });

  it("a second call site on the same ambiguous pair reports again — the law is per site", () => {
    const src = [
      "struct Pair[T, U] { a: T, b: U }",
      "impl Pair[i32, U] { fn get(self) -> i32 { return self.a; } }",
      "impl Pair[T, i32] { fn get(self) -> T { return self.a; } }",
      "fn main() -> i32 {",
      "  let p: Pair[i32, i32] = Pair { a: 1, b: 2 };",
      "  let q: Pair[i32, i32] = Pair { a: 3, b: 4 };",
      "  let x = p.get();",
      "  let y = q.get();",
      "  return 0;",
      "}",
    ].join("\n");
    const diagnostics = check(src).diagnostics;
    const ambiguity = diagnostics.filter((d) =>
      d.message.startsWith("the call on this instance matches two equally specific inherent impls of 'Pair'"),
    );
    assert.equal(ambiguity.length, 2, `one report per site: ${JSON.stringify(diagnostics.map((d) => d.message))}`);
    assert.notEqual(ambiguity[0]!.start, ambiguity[1]!.start, "each site's report carries its own span");
  });

  it("a method value on the ambiguous pair refuses once, at the name", () => {
    const src = [
      "struct Pair[T, U] { a: T, b: U }",
      "impl Pair[i32, U] { fn get(self) -> i32 { return self.a; } }",
      "impl Pair[T, i32] { fn get(self) -> T { return self.a; } }",
      "fn main() -> i32 { let p: Pair[i32, i32] = Pair { a: 1, b: 2 }; let g = p.get; return 0; }",
    ].join("\n");
    const diagnostics = expectExact(src, {
      message:
        "the call on this instance matches two equally specific inherent impls of 'Pair' that both declare 'get' — 'impl Pair[i32, U]' and 'impl Pair[T, i32]' — and neither outranks the other; fix another subset of the parameters in one of them, or rename one method",
      code: "E0207",
      start: src.indexOf("p.get;") + 2,
      end: src.indexOf("p.get;") + 5,
    });
    assert.deepEqual(
      diagnostics.map((d) => d.message),
      [
        "the call on this instance matches two equally specific inherent impls of 'Pair' that both declare 'get' — 'impl Pair[i32, U]' and 'impl Pair[T, i32]' — and neither outranks the other; fix another subset of the parameters in one of them, or rename one method",
        "struct 'Pair[i32, i32]' has no field 'get'",
      ],
    );
  });

  it("a concrete trait impl under an existing generic template refuses — the template covers every instantiation", () => {
    const concreteBlock = "impl Draw for Box[i32] { fn draw(self) -> i32 { return 2; } }";
    const src = [
      "trait Draw { fn draw(self) -> i32; }",
      "struct Box[T] { v: T }",
      "impl Draw for Box[T] { fn draw(self) -> i32 { return 1; } }",
      concreteBlock,
      "fn main() -> i32 { return 0; }",
    ].join("\n");
    const start = src.indexOf(concreteBlock);
    expectExact(src, {
      message:
        "two impls of trait 'Draw' for 'Box[i32]' overlap — coherence: the template 'impl Draw for Box[T]' already makes every instantiation of 'Box' satisfy the trait, and this concrete impl names one of them twice",
      code: "E0207",
      start,
      end: start + concreteBlock.length,
    });
  });

  it("an inherent impl of a slice view refuses — the view's spellings are the compiler's", () => {
    const src = "impl Slice[i32] { fn len(self) -> i32 { return 0; } }\nfn main() -> i32 { return 0; }";
    expectExact(src, {
      message:
        "cannot impl for 'Slice[i32]': a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own",
      code: "E0221",
      start: src.indexOf("Slice[i32]"),
      end: src.indexOf("Slice[i32]") + "Slice[i32]".length,
    });
  });

  it("an operator trait impl for a primitive refuses — primitives keep their built-in operators", () => {
    const src =
      "impl Add for i32 { fn add(self, other: i32) -> i32 { return self + other; } }\nfn main() -> i32 { return 0; }";
    expectExact(src, {
      message: "cannot impl 'Add' for 'i32': primitives keep their built-in operators",
      code: "E0230",
      start: src.indexOf("Add for"),
      end: src.indexOf("Add for") + "Add".length,
    });
  });

  it("two ext blocks adding the same method refuse the second at collection", () => {
    const src = [
      "struct Pair[T, U] { a: T, b: U }",
      "ext[T, U] Pair[T, U] { fn get2(self) -> T { return self.a; } }",
      "ext[T, U] Pair[T, U] { fn get2(self) -> U { return self.b; } }",
      "fn main() -> i32 { return 0; }",
    ].join("\n");
    expectExact(src, {
      message:
        "two ext blocks add 'get2' to 'Pair' — the call would not resolve (both sit equally close), so the second never dispatches; merge the blocks or rename one method",
      code: "E0207",
      // The second ext's method name is the report's span.
      start: src.lastIndexOf("get2"),
      end: src.lastIndexOf("get2") + "get2".length,
    });
  });
});
