import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, simdSupported } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The operator-impl law's widening to the raw V128 (the record lives in
 * spec/reference/generics.md's operator-overloading section, decision note
 * "operator impls on the raw V128"): the raw vector carries NO builtin
 * operators — the family-typed primitives keep theirs, total and
 * compiler-owned — so an `impl Add for V128` defines the program's operator
 * surface over raw vectors instead of shadowing one, and it lowers through
 * the ordinary static dispatch a struct's operator impl uses (the wrapper
 * carrier `value struct Wrap { v: V128 }` with `impl Add for Wrap` already
 * compiled before the law moved; the ABI is the existing one — a v128
 * parameter and result, nothing re-keyed).
 *
 * The refused half, pinned: the compare pair (`Eq`, `Cmp`) refuses for V128
 * — a SIMD compare answers the family's lane mask, never `bool`, so the
 * compare operators have no impl shape for a vector; the scalar primitives
 * and the family-typed primitives keep the "primitives keep their
 * built-in operators" refusal; the builtin containers keep their refusal
 * with the deferral law named (the record that moves the container case
 * must answer aliasing and the deep-compare question first).
 *
 * std/simd/typed.rho carries the surface migration: the arithmetic wrappers
 * spell the operators in their bodies (`a + b`, the float families' `a / b`)
 * while the operations without an operator spelling (lane min/max, the
 * rounding and classification methods, the compare masks, the narrow
 * families' bit ops — the wasm set has no instructions for them to name)
 * keep the method spellings.
 */

interface Expected {
  message: string;
  code: string;
}

function expectExact(source: string, expected: Expected): Diagnostic[] {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === expected.message);
  assert.ok(
    hit,
    `expected diagnostic not found: ${expected.message}\n Got:\n${result.diagnostics.map((d) => `  ${d.code}: ${d.message}`).join("\n")}`,
  );
  assert.equal(hit.code, expected.code, `code mismatch for: ${expected.message}`);
  return result.diagnostics;
}

function expectClean(source: string): void {
  const result = check(source);
  assert.deepEqual(
    result.diagnostics.map((d) => `${d.code}: ${d.message}`),
    [],
  );
}

function expectCode(source: string, code: string, needle: string): Diagnostic[] {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.code === code && d.message.includes(needle));
  assert.ok(
    hit,
    `expected ${code} containing '${needle}'\n Got:\n${result.diagnostics.map((d) => `  ${d.code}: ${d.message}`).join("\n")}`,
  );
  return result.diagnostics;
}

function compileOk(source: string): Uint8Array {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

describe("operator impls on the raw V128: the widened law", () => {
  it("an impl-defined operator surface over raw vectors runs (add, sub, neg, compound)", async () => {
    if (!simdSupported()) return; // the host carries no v128: skip the run
    const source = `
      impl Add for V128 {
        fn add(self, rhs: V128) -> V128 {
          return self.i32x4Add(rhs);
        }
      }
      impl Sub for V128 {
        fn sub(self, rhs: V128) -> V128 {
          return self.i32x4Sub(rhs);
        }
      }
      impl Neg for V128 {
        fn neg(self) -> V128 {
          return I32x4.splat(0).sub(self.asI32x4()).bits();
        }
      }
      fn main() -> i32 {
        let a = I32x4.splat(2).bits();
        let b = I32x4.splat(3).bits();
        let sum = a + b;
        let diff = sum - I32x4.splat(4).bits();
        let negated = -diff;
        let mut acc = a;
        acc += b;
        return sum.asI32x4().lane(0) + negated.asI32x4().lane(0) + acc.asI32x4().lane(0);
      }
      `;
    let live = -1;
    let value = 0;
    const instance = await instantiateRho(compileOk(source).slice());
    const mainFn = instance.exports.main as () => number;
    value = mainFn();
    live = (instance.exports.__rho_live_objects as () => number)();
    assert.equal(value, 9); // 5 (sum) + -1 (negated diff lane) + 5 (compound acc)
    assert.equal(live, 0);
  });

  it("a V128 operator impl sits beside a struct's own: both dispatch independently", () => {
    expectClean(
      `value struct Wrap {
        v: V128,
      }
      impl Add for Wrap {
        fn add(self, rhs: Wrap) -> Wrap {
          return Wrap { v: self.v.i32x4Add(rhs.v) };
        }
      }
      impl Add for V128 {
        fn add(self, rhs: V128) -> V128 {
          return self.i32x4Add(rhs);
        }
      }
      fn main() -> i32 {
        let a = Wrap { v: I32x4.splat(1).bits() };
        let b = Wrap { v: I32x4.splat(2).bits() };
        let w = a + b;
        let r = a.v + b.v;
        return w.v.asI32x4().lane(0) + r.asI32x4().lane(0);
      }
      `,
    );
  });

  it("the impl's trait method and the family-prefixed raw methods answer in one program", () => {
    expectClean(
      `impl Add for V128 {
        fn add(self, rhs: V128) -> V128 {
          return self.i32x4Add(rhs);
        }
      }
      fn main() -> i32 {
        let a = I32x4.splat(1).bits();
        let b = I32x4.splat(2).bits();
        let viaOperator = a + b;
        let viaTraitMethod = a.add(b);
        let viaFamilyMethod = a.i32x4Add(b);
        return viaOperator.asI32x4().lane(0) + viaTraitMethod.asI32x4().lane(1) + viaFamilyMethod.asI32x4().lane(2);
      }
      `,
    );
  });

  it("user-defined semantics are the impl's own: a per-lane remainder `%` over raw vectors checks", () => {
    expectClean(
      `impl Rem for V128 {
        fn rem(self, rhs: V128) -> V128 {
          let a = self.asI32x4();
          let b = rhs.asI32x4();
          let l0 = a.lane(0) % b.lane(0);
          let l1 = a.lane(1) % b.lane(1);
          let l2 = a.lane(2) % b.lane(2);
          let l3 = a.lane(3) % b.lane(3);
          return I32x4.splat(l0).withLane(1, l1).withLane(2, l2).withLane(3, l3).bits();
        }
      }
      fn main() -> i32 {
        let a = I32x4.splat(7).bits();
        let b = I32x4.splat(3).bits();
        let r = a % b;
        return r.asI32x4().lane(0);
      }
      `,
    );
  });
});

describe("the refusals that must stay, and the new ones the law names", () => {
  it("the scalar primitives keep their refusal (E0231, byte-identical)", () => {
    expectExact(
      `impl Add for i32 {
        fn add(self, rhs: i32) -> i32 {
          return self + rhs;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message: "cannot impl 'Add' for 'i32': primitives keep their built-in operators",
        code: "E0231",
      },
    );
    expectExact(
      `impl Add for f64 {
        fn add(self, rhs: f64) -> f64 {
          return self + rhs;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message: "cannot impl 'Add' for 'f64': primitives keep their built-in operators",
        code: "E0231",
      },
    );
  });

  it("the family-typed primitives keep their refusal — their operators are builtin and total", () => {
    expectExact(
      `impl Add for F32x4 {
        fn add(self, rhs: F32x4) -> F32x4 {
          return self.add(rhs);
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message: "cannot impl 'Add' for 'F32x4': primitives keep their built-in operators",
        code: "E0231",
      },
    );
  });

  it("the builtin containers keep their refusal, the deferral law named (E0231)", () => {
    expectExact(
      `impl Add for Array[i32] {
        fn add(self, rhs: Array[i32]) -> Array[i32] {
          return self;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message:
          "cannot impl 'Add' for 'Array[i32]': the builtin containers keep the compiler's own operator surface — '==' and the arithmetic on a container answer by the language's law, and an impl would promise a shadow the dispatcher never honors (the record that moves this law must answer aliasing and the deep-compare question first: '==' on a Map must not deep-compare invisibly)",
        code: "E0231",
      },
    );
    expectCode(
      `impl Eq for Map[string, i32] {
        fn eq(self, rhs: Map[string, i32]) -> bool {
          return false;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0231",
      "the builtin containers keep the compiler's own operator surface",
    );
  });

  it("the compare pair refuses for V128 — the lane mask is not bool (E0231)", () => {
    const message =
      "cannot impl 'Eq' for 'V128': a SIMD compare answers the family's lane mask, not bool — the masks are the methods ('a.eq(b)', 'a.ltS(b)'/'a.ltU(b)' on the integer families, 'a.lt(b)' on the floats), and 'a.select(b, mask)' blends through one, so the compare operators have no impl shape for a vector";
    expectExact(
      `impl Eq for V128 {
        fn eq(self, rhs: V128) -> bool {
          return true;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      { message, code: "E0231" },
    );
    expectCode(
      `impl Cmp for V128 {
        fn cmp(self, rhs: V128) -> i32 {
          return 0;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0231",
      "a SIMD compare answers the family's lane mask, not bool",
    );
  });

  it("the compare SITES keep the mask refusal with and without any impl in the program", () => {
    expectCode(
      `fn main() -> i32 {
        let a = I32x4.splat(1);
        let b = I32x4.splat(1);
        if a == b {
          println("eq");
        }
        return 0;
      }
      `,
      "E0231",
      "a SIMD compare answers the family's lane mask, not bool",
    );
    expectCode(
      `fn main() -> i32 {
        let a = I32x4.splat(1);
        let b = I32x4.splat(1);
        if a < b {
          println("lt");
        }
        return 0;
      }
      `,
      "E0231",
      "a SIMD compare answers the family's lane mask, not bool",
    );
  });

  it("an operator on V128 with no impl refuses naming the impl spelling (E0231)", () => {
    expectCode(
      `fn main() -> i32 {
        let a = I32x4.splat(1).bits();
        let b = I32x4.splat(2).bits();
        let s = a + b;
        return s.asI32x4().lane(0);
      }
      `,
      "E0231",
      "operator '+' is not defined for 'V128'; write 'impl Add for V128'",
    );
    expectCode(
      `fn main() -> i32 {
        let a = I32x4.splat(1).bits();
        let n = -a;
        return n.asI32x4().lane(0);
      }
      `,
      "E0231",
      "cannot negate 'V128'; write 'impl Neg for V128' to use unary '-'",
    );
  });

  it("an operator impl refuses a mut self receiver (E0217, the purity law)", () => {
    expectExact(
      `impl Add for V128 {
        fn add(mut self, rhs: V128) -> V128 {
          return self;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message:
          "method 'add' cannot declare 'mut self' in an impl of operator trait 'Add': the operator laws pin by-value 'self' (the dispatcher owns the operands it forwards) — implement 'add' with the plain 'self'",
        code: "E0217",
      },
    );
  });
});
