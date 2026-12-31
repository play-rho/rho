import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The associated types and consts surface: a trait declares its members
 * (`type Item;`, `const CAP: i32;`), an impl binds each one, a projection
 * reads a binding through a bounded parameter or through `Self`, and a
 * bound constraint pins the binding at the use sites. Each refusal here is
 * pinned with its exact message, code and span — the checker's associated
 * member laws live in checker/assoc.ts (and the projection-time twins in
 * checker/items.ts), and a refactor that rewords or drops any of these
 * answers breaks its pin instead of silently changing what the programmer
 * is told. The positive legs pin the fold: a fixed-array length reads an
 * impl's associated const, per impl, concrete or generic.
 */

interface Expected {
  /** Exact diagnostic message. */
  message: string;
  /** Exact diagnostic code. */
  code: string;
  severity?: "error" | "warning";
  /** Exact span. */
  start?: number;
  end?: number;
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
  if (expected.severity !== undefined) {
    assert.equal(hit.severity, expected.severity, `wrong severity for '${expected.message}'`);
  }
  if (expected.start !== undefined) {
    assert.equal(hit.start, expected.start, `wrong span start for '${expected.message}'`);
  }
  if (expected.end !== undefined) {
    assert.equal(hit.end, expected.end, `wrong span end for '${expected.message}'`);
  }
  return result.diagnostics;
}

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice(), () => {});
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(BigInt(value), BigInt(expected));
  assert.equal(live(), 0, "program must end with zero live objects");
}

describe("assocConstNonIntegerTypeRefuses", () => {
  it("assocConstNonIntegerTypeRefuses: an associated const must declare an integer type", () => {
    expectDiag("trait Buf { const CAP: string; }\nfn main() -> i32 { 0 }", {
      message:
        "associated const 'CAP' must declare an integer type — i32, i64, byte, u32, u64, u16, i8 or i16: its value inlines into every type position that reads it (a fixed-array length needs an integer), so 'string' has no law to answer",
      code: "E0235",
      start: 23,
      end: 29,
    });
  });
});

describe("assocConstBindingTypeMismatchNamesBoth", () => {
  it("assocConstBindingTypeMismatchNamesBoth: the impl's const annotation must spell the trait's type", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct S { n: i32 }\nimpl Buf for S { const CAP: i64 = 8; }\nfn main() -> i32 { 0 }",
      {
        message:
          "the binding of associated const 'CAP' declares 'i64', but trait 'Buf' declares 'i32' — the impl must spell the trait's type",
        code: "E0235",
        start: 78,
        end: 81,
      },
    );
  });
});

describe("assocConstInitTypeRefuses", () => {
  it("assocConstInitTypeRefuses: the initializer checks against the binding's declared type", () => {
    expectDiag(
      'trait Buf { const CAP: i32; }\nstruct S { n: i32 }\nimpl Buf for S { const CAP: i32 = "x"; }\nfn main() -> i32 { 0 }',
      {
        message: "associated const 'CAP': expected 'i32', found 'string'",
        code: "E0208",
        start: 84,
        end: 87,
      },
    );
  });
});

describe("unboundAssociatedConstNamesTrait", () => {
  it("unboundAssociatedConstNamesTrait: an impl that omits a const binding refuses at the impl, on the trait name", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct S { n: i32 }\nimpl Buf for S { }\nfn main() -> i32 { 0 }",
      {
        message:
          "unbound associated const 'CAP' in impl 'Buf' — the trait requires it, so every impl binds it: write 'const CAP: <type> = <value>;' in this impl",
        code: "E0235",
        start: 55,
        end: 58,
      },
    );
  });
});

describe("unboundAssociatedTypeRefuses", () => {
  it("unboundAssociatedTypeRefuses: an impl that omits a type binding refuses at the impl, on the trait name", () => {
    expectDiag(
      "trait Iter { type Item; }\nstruct Counter { n: i32 }\nimpl Iter for Counter { }\nfn main() -> i32 { 0 }",
      {
        message:
          "unbound associated type 'Item' in impl 'Iter' — the trait requires it, so every impl binds it: write 'type Item = <the type>;' in this impl",
        code: "E0235",
        start: 57,
        end: 61,
      },
    );
  });
});

describe("projectionWithoutBoundRefuses", () => {
  it("projectionWithoutBoundRefuses: a length projection over an unbound name names the length grammar", () => {
    expectDiag("fn f() -> i32 { let a: [i32; T.CAP] = [1; 1]; 0 }", {
      message:
        "'T.CAP' reads no associated const here — a fixed-array length takes a plain integer literal, or a bound trait's const through a type parameter of the generic declaration ('T.CAP' with 'T: <the trait>' on the declaration)",
      code: "E0231",
      start: 31,
      end: 34,
    });
  });

  it("projectionWithoutBoundRefuses: a type projection over an unbound parameter demands the bound", () => {
    expectDiag("fn f[T](x: T) -> i32 { let p: T.Item = 1; p }\nfn main() -> i32 { 0 }", {
      message:
        "the projection 'T.Item' needs a bound: type parameter 'T' names no trait, and a projection reads a bound trait's associated type — add ': <the trait>' to 'T' on the declaration",
      code: "E0208",
      start: 30,
      end: 36,
    });
  });

  it("projectionWithoutBoundRefuses: a bound trait that declares no such member refuses at the declaration and again at the instantiation", () => {
    const diagnostics = expectDiag(
      "trait A { fn m(self) -> i32; }\nstruct S { n: i32 }\nimpl A for S { fn m(self) -> i32 { self.n } }\nfn f[T: A](x: T) -> i32 { let p: T.Item = 1; p }\nfn main() -> i32 { f(S { n: 1 }) }",
      {
        message:
          "no bound of 'T' declares an associated type 'Item' — the bound traits ('A') declare theirs on the trait body, and a projection reads one of those",
        code: "E0208",
        start: 130,
        end: 136,
      },
    );
    // The instantiation re-resolution carries the same law in its own voice.
    assert.ok(
      diagnostics.some(
        (d) =>
          d.code === "E0231" &&
          d.start === 130 &&
          d.end === 136 &&
          d.message ===
            "no bound of 'T' declares an associated type 'Item' — the bound traits ('A') declare their associated types on the trait body, and a projection reads one of those",
      ),
      `expected the instantiation-time twin: ${JSON.stringify(diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
    );
  });

  it("projectionWithoutBoundRefuses: the const twin — no bound trait declares the length's const", () => {
    expectDiag(
      "trait A { fn m(self) -> i32; }\nstruct S { n: i32 }\nimpl A for S { fn m(self) -> i32 { self.n } }\nfn f[T: A](x: T) -> i32 { let a: [i32; T.CAP] = [1; 1]; 0 }\nfn main() -> i32 { f(S { n: 1 }) }",
      {
        message:
          "no bound of 'T' declares an associated const 'CAP' — a fixed-array length reads a bound trait's const (a supertrait's included), and none of ('A') declares it",
        code: "E0231",
        start: 138,
        end: 141,
      },
    );
  });
});

describe("assocMemberViaDynRefuses", () => {
  it("assocMemberViaDynRefuses: a trait with an associated const has no trait-object form", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct S { n: i32 }\nimpl Buf for S { const CAP: i32 = 4; }\nfn f(d: dyn Buf) -> i32 { let a: [i32; d.CAP] = [1; 1]; 0 }\nfn main() -> i32 { 0 }",
      {
        message:
          "'dyn Buf' has no trait-object form: its associated members (const CAP) are names only the implementing type's impl resolves, and a flat vtable needs every signature concrete; bound a type parameter with '[T: Buf]' instead — 'dyn' is for traits whose signatures stay concrete",
        code: "E0231",
        start: 97,
        end: 104,
      },
    );
  });

  it("assocMemberViaDynRefuses: a trait with an associated type has no trait-object form", () => {
    expectDiag(
      "trait Iter { type Item; }\nstruct S { n: i32 }\nimpl Iter for S { type Item = i32; }\nfn f(d: dyn Iter) -> i32 { let p: d.Item = 1; p }\nfn main() -> i32 { 0 }",
      {
        message:
          "'dyn Iter' has no trait-object form: its associated members (type Item) are names only the implementing type's impl resolves, and a flat vtable needs every signature concrete; bound a type parameter with '[T: Iter]' instead — 'dyn' is for traits whose signatures stay concrete",
        code: "E0231",
        start: 91,
        end: 99,
      },
    );
  });
});

describe("assocConstNonConstPositionRefuses", () => {
  it("assocConstNonConstPositionRefuses: a runtime-computed initializer folds to nothing at the projection", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct S { n: i32 }\nimpl Buf for S { const CAP: i32 = mk(); }\nfn mk() -> i32 { 1 }\nfn useBuf[T: Buf](x: T) -> i32 { let a: [i32; T.CAP] = [1; T.CAP]; 0 }\nfn main() -> i32 { useBuf(S { n: 1 }) }",
      {
        message:
          "the binding of associated const 'CAP' must fold to a compile-time value — a literal of the declared type, or a constant expression over constants of scalar type",
        code: "E0235",
        start: 84,
        end: 88,
      },
    );
  });

  it("assocConstNonConstPositionRefuses: a folded aggregate is no scalar for a type position", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct S { n: i32 }\nimpl Buf for S { const CAP: i32 = [1, 2]; }\nfn useBuf[T: Buf](x: T) -> i32 { let a: [i32; T.CAP] = [1; T.CAP]; 0 }\nfn main() -> i32 { useBuf(S { n: 1 }) }",
      {
        message:
          "the binding of associated const 'CAP' must fold to a scalar — its type declares an integer, and every projection reads the value into a type position",
        code: "E0235",
        start: 84,
        end: 90,
      },
    );
  });

  it("assocConstNonConstPositionRefuses: a legal fold to zero is no fixed-array length", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct S { n: i32 }\nimpl Buf for S { const CAP: i32 = 0; }\nfn useBuf[T: Buf](x: T) -> i32 { let a: [i32; T.CAP] = [1; T.CAP]; 0 }\nfn main() -> i32 { useBuf(S { n: 1 }) }",
      {
        message:
          "the associated const 'CAP' answers 0, which is not a legal fixed-array length — a length is a positive integer the machine's memory can lay out",
        code: "E0235",
        start: 137,
        end: 140,
      },
    );
  });
});

describe("the trait's own declaration refusals", () => {
  it("rejects a member name the trait declares twice", () => {
    expectDiag("trait T { type Item; type Item; }\nfn main() -> i32 { 0 }", {
      message: "associated member 'Item' is already declared in trait 'T' — one name, one member",
      code: "E0235",
      start: 26,
      end: 30,
    });
  });

  it("rejects one name across the two member families", () => {
    expectDiag("trait T { type Item; const Item: i32; }\nfn main() -> i32 { 0 }", {
      message: "associated member 'Item' is already declared in trait 'T' — one name, one member",
      code: "E0235",
      start: 27,
      end: 31,
    });
  });
});

describe("the impl's binding-shape refusals", () => {
  it("rejects a binding that names no member of the trait, listing what the trait declares", () => {
    expectDiag(
      "trait Iter { type Item; }\nstruct Counter { n: i32 }\nimpl Iter for Counter { type Item = i32; type Nope = i32; }\nfn main() -> i32 { 0 }",
      {
        message:
          "'Nope' is not an associated member of trait 'Iter' — the trait declares (type Item); an impl binds exactly its trait's members",
        code: "E0235",
        start: 98,
        end: 102,
      },
    );
  });

  it("rejects a member bound twice in one impl", () => {
    expectDiag(
      "trait Iter { type Item; }\nstruct Counter { n: i32 }\nimpl Iter for Counter { type Item = i32; type Item = i64; }\nfn main() -> i32 { 0 }",
      {
        message: "associated member 'Item' is already bound in this impl — one binding per member",
        code: "E0235",
        start: 98,
        end: 102,
      },
    );
  });

  it("rejects an associated type binding on an impl that declares no trait", () => {
    expectDiag("struct S { x: i32 }\nimpl S { type Item = i32; }\nfn main() -> i32 { 0 }", {
      message:
        "'type Item = ...;' binds an associated type, and this impl declares no trait — associated bindings answer a trait's requirements; write 'impl <Trait> for S'",
      code: "E0235",
      start: 34,
      end: 38,
    });
  });

  it("rejects an associated const binding on an impl that declares no trait", () => {
    expectDiag("struct S { x: i32 }\nimpl S { const CAP: i32 = 4; }\nfn main() -> i32 { 0 }", {
      message:
        "'const CAP = ...;' binds an associated const, and this impl declares no trait — associated bindings answer a trait's requirements; write 'impl <Trait> for S'",
      code: "E0235",
      start: 35,
      end: 38,
    });
  });
});

describe("the Self-projection refusals", () => {
  it("rejects Self.Item where no impl of the type answers", () => {
    expectDiag(
      "struct S { x: i32 }\nimpl S { fn m(self) -> i32 { let v: Self.Item = 1; v } }\nfn main() -> i32 { 0 }",
      {
        message:
          "'Self.Item' names no associated type of 'S' — the projections resolve through a trait impl of the type that declares the member",
        code: "E0231",
        start: 56,
        end: 65,
      },
    );
  });

  it("rejects Self.Item ambiguous across the traits the type implements", () => {
    expectDiag(
      "trait A { type Item; }\ntrait B { type Item; }\nstruct S { x: i32 }\nimpl A for S { type Item = i32; }\nimpl B for S { type Item = f64; }\nimpl S { fn m(self) -> i32 { let v: Self.Item = 1; v } }\nfn main() -> i32 { 0 }",
      {
        message:
          "'Self.Item' is ambiguous: traits 'A' and 'B' each declare an associated type 'Item' and 'S' implements them all — spell the trait's own signature's member through its context instead",
        code: "E0231",
        start: 170,
        end: 179,
      },
    );
  });

  it("rejects Self.CAP outside an impl block, naming the bound spelling as the way out", () => {
    expectDiag("fn f() -> i32 { let a: [i32; Self.CAP] = [1; 1]; 0 }", {
      message:
        "'Self.CAP' names nothing here — 'Self' resolves inside an impl block, and a plain function's body reads a bound trait's const through its own type parameter: write '[T: Buf]' on the declaration and 'T.CAP' at the site",
      code: "E0231",
      start: 34,
      end: 37,
    });
  });

  it("rejects Self.CAP where no impl of the type answers", () => {
    expectDiag(
      "struct S { x: i32 }\nimpl S { fn m(self) -> i32 { let a: [i32; Self.CAP] = [1; 1]; 0 } }\nfn main() -> i32 { 0 }",
      {
        message:
          "'Self.CAP' names no associated const of 'S' — the projections resolve through a trait impl of the type that declares the member",
        code: "E0231",
        start: 67,
        end: 70,
      },
    );
  });

  it("rejects Self.CAP ambiguous across the traits the type implements", () => {
    expectDiag(
      "trait A { const CAP: i32; }\ntrait B { const CAP: i32; }\nstruct S { x: i32 }\nimpl A for S { const CAP: i32 = 1; }\nimpl B for S { const CAP: i32 = 2; }\nimpl S { fn m(self) -> i32 { let a: [i32; Self.CAP] = [1; 1]; 0 } }\nfn main() -> i32 { 0 }",
      {
        message:
          "'Self.CAP' is ambiguous: traits 'A' and 'B' each declare an associated const 'CAP'",
        code: "E0231",
        start: 197,
        end: 200,
      },
    );
  });
});

describe("the bound-constraint refusals", () => {
  it("rejects a projection ambiguous across two bound traits", () => {
    expectDiag(
      "trait A { type Item; }\ntrait B { type Item; }\nstruct S { n: i32 }\nimpl A for S { type Item = i32; }\nimpl B for S { type Item = f64; }\nfn f[T: A + B](x: T) -> i32 { let p: T.Item = 1; p }\nfn main() -> i32 { f(S { n: 1 }) }",
      {
        message:
          "the projection 'T.Item' is ambiguous: bound traits 'A' and 'B' each declare an associated type 'Item' — a bound may carry the member on one trait only, or constrain them apart with 'Iter[Item = ...]'",
        code: "E0231",
        start: 171,
        end: 177,
      },
    );
  });

  it("rejects a length ambiguous across two bound traits", () => {
    expectDiag(
      "trait A { const CAP: i32; }\ntrait B { const CAP: i32; }\nstruct S { n: i32 }\nimpl A for S { const CAP: i32 = 1; }\nimpl B for S { const CAP: i32 = 2; }\nfn f[T: A + B](x: T) -> i32 { let a: [i32; T.CAP] = [1; 1]; 0 }\nfn main() -> i32 { f(S { n: 1 }) }",
      {
        message:
          "the length 'T.CAP' is ambiguous: bound traits 'A' and 'B' each declare an associated const 'CAP'",
        code: "E0231",
        start: 195,
        end: 198,
      },
    );
  });

  it("rejects a bound constraint pinning a const member — constraints pin types", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nfn f[T: Buf[CAP = i32]](x: T) -> i32 { 0 }\nfn main() -> i32 { 0 }",
      {
        message:
          "'CAP' is not an associated type of trait 'Buf' — a bound's constraint pins a member the trait declares with 'type CAP;'",
        code: "E0235",
        start: 42,
        end: 45,
      },
    );
  });

  it("rejects an instantiation whose impl binds the constrained member differently", () => {
    expectDiag(
      "trait Iter { type Item; }\nstruct S { n: i32 }\nimpl Iter for S { type Item = f64; }\nfn drive[T: Iter[Item = i32]](x: T) -> i32 { 0 }\nfn main() -> i32 { drive(S { n: 1 }) }",
      {
        message:
          "the impl of 'Iter' for 'S' binds 'Item' as 'f64', but the bound of 'T' in 'drive' requires 'i32' — a use site that constrains the associated type only accepts impls binding exactly that type",
        code: "E0231",
        start: 151,
        end: 168,
      },
    );
  });
});

describe("fixedArrayLenFoldsThroughImplConst", () => {
  it("fixedArrayLenFoldsThroughImplConst: the length and the repeat count fold per impl, concrete", async () => {
    await runMain(
      "trait Buf { const CAP: i32; }\nstruct Ring { n: i32 }\nstruct Chip { m: i32 }\nimpl Buf for Ring { const CAP: i32 = 4; }\nimpl Buf for Chip { const CAP: i32 = 8; }\nfn table[T: Buf](x: T) -> f64 { let a: [f32; T.CAP] = [1.5; T.CAP]; let mut sum = 0.0; for v in a { sum += v as f64; } sum }\nfn main() -> i32 { let r = Ring { n: 1 }; let c = Chip { m: 2 }; (table(r) * 10.0 + table(c)) as i32 }",
      72n,
    );
  });

  it("fixedArrayLenFoldsThroughImplConst: a generic impl's binding materializes per instance and folds", async () => {
    const declared = check(
      "trait Buf { const CAP: i32; }\nstruct G[T] { v: T }\nimpl Buf for G[T] { const CAP: i32 = 4; }\nfn main() -> i32 { 0 }",
    );
    assert.equal(declared.ok, true, JSON.stringify(declared.diagnostics));
    await runMain(
      "trait Buf { const CAP: i32; }\nstruct G[T] { v: T }\nimpl Buf for G[T] { const CAP: i32 = 4; }\nfn table[T: Buf](x: T) -> f64 { let a: [f32; T.CAP] = [1.5; T.CAP]; let mut sum = 0.0; for v in a { sum += v as f64; } sum }\nfn main() -> i32 { let g = G[i32] { v: 1 }; (table(g) * 10.0) as i32 }",
      60n,
    );
  });

  it("fixedArrayLenFoldsThroughImplConst: a constant expression over a top-level constant folds too", () => {
    const result = check(
      "trait Buf { const CAP: i32; }\nconst SCALE: i32 = 2;\nstruct G[T] { v: T }\nimpl Buf for G[T] { const CAP: i32 = SCALE * 4; }\nfn useBuf[T: Buf](x: T) -> i32 { let a: [i32; T.CAP] = [1; T.CAP]; a[0] }\nfn main() -> i32 { useBuf(G[i32] { v: 1 }) }",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("projections resolve through a supertrait bound", () => {
  it("the struct field and the fn parameter read a supertrait's associated type", async () => {
    await runMain(
      `
      trait Cell {
        type Store;
      }
      trait Stamped: Cell {
        fn stamp(self) -> i32;
      }
      struct S {
        n: i32,
      }
      impl Cell for S {
        type Store = i32;
      }
      impl Stamped for S {
        fn stamp(self) -> i32 { return self.n; }
      }
      struct R[T: Stamped] {
        data: Array[T.Store],
      }
      fn use[T: Stamped](xs: Array[T.Store]) -> i32 {
        return xs.len();
      }
      fn main() -> i32 {
        let r: R[S] = R { data: Array.new(3, 4) };
        let xs: Array[i32] = Array.new(2, 9);
        return r.data.len() + use[S](xs);
      }`,
      5n,
    );
  });

  it("the const twin: a fixed-array length reads a supertrait's associated const", async () => {
    await runMain(
      `
      trait Cap {
        const CAP: i32;
      }
      trait Full: Cap {
        fn f(self) -> i32;
      }
      struct S {
        n: i32,
      }
      impl Cap for S {
        const CAP: i32 = 4;
      }
      impl Full for S {
        fn f(self) -> i32 { return self.n; }
      }
      fn g[T: Full](x: T) -> i32 {
        let xs: [i32; T.CAP] = [1, 2, 3, 4];
        return xs[2];
      }
      fn main() -> i32 {
        return g(S { n: 1 });
      }`,
      3n,
    );
  });

  it("the const-argument spelling resolves through a supertrait bound too", async () => {
    await runMain(
      `
      trait Cap {
        const CAP: i32;
      }
      trait Full: Cap {
        fn f(self) -> i32;
      }
      struct S {
        n: i32,
      }
      impl Cap for S {
        const CAP: i32 = 4;
      }
      impl Full for S {
        fn f(self) -> i32 { return self.n; }
      }
      fn pick[const C: i32]() -> i32 {
        return C;
      }
      fn g[T: Full]() -> i32 {
        return pick[T.CAP]();
      }
      fn main() -> i32 {
        return g[S]();
      }`,
      4n,
    );
  });

  it("a subtrait's signature resolves Self.Store through the supertrait", async () => {
    await runMain(
      `
      trait Cell {
        type Store;
      }
      trait Stamped: Cell {
        fn stamp(self) -> i32;
        fn zeroStore(self) -> Self.Store;
      }
      struct S {
        n: i32,
      }
      impl Cell for S {
        type Store = i32;
      }
      impl Stamped for S {
        fn stamp(self) -> i32 { return self.n; }
        fn zeroStore(self) -> Self.Store { return 0; }
      }
      fn main() -> i32 {
        let s = S { n: 5 };
        return s.stamp() + s.zeroStore();
      }`,
      5n,
    );
  });
});

describe("the generic impl's materialization law (the 2026-12 cure)", () => {
  it("refuses a generic impl whose const binding spells a type the trait does not declare", () => {
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct G[T] { v: T }\nimpl Buf for G[T] { const CAP: f64 = 4.0; }\nfn useBuf[T: Buf](x: T) -> i32 { let a: [i32; T.CAP] = [1; T.CAP]; a[0] }\nfn main() -> i32 { useBuf(G[i32] { v: 1 }) }",
      {
        message:
          "the binding of associated const 'CAP' declares 'f64', but trait 'Buf' declares 'i32' — the impl must spell the trait's type",
        code: "E0235",
        start: 82,
        end: 85,
      },
    );
  });

  it("judges a parameter-typed binding per instance: the right instance binds, the wrong one refuses", () => {
    const good = check(
      "trait Buf { const CAP: i32; }\nstruct G[T] { v: T }\nimpl Buf for G[T] { const CAP: T = 4; }\nfn useBuf[T: Buf](x: T) -> i32 { let a: [i32; T.CAP] = [1; T.CAP]; a[0] }\nfn main() -> i32 { useBuf(G[i32] { v: 1 }) }",
    );
    assert.equal(good.ok, true, JSON.stringify(good.diagnostics));
    expectDiag(
      "trait Buf { const CAP: i32; }\nstruct G[T] { v: T }\nimpl Buf for G[T] { const CAP: T = 4; }\nfn useBuf[T: Buf](x: T) -> i32 { let a: [i32; T.CAP] = [1; T.CAP]; a[0] }\nfn main() -> i32 { useBuf(G[string] { v: \"s\" }) }",
      {
        message:
          "the binding of associated const 'CAP' declares 'string', but trait 'Buf' declares 'i32' — the impl must spell the trait's type",
        code: "E0235",
        start: 82,
        end: 83,
      },
    );
  });
});

describe("the audit's named stragglers beside the assoc surface", () => {
  it("rejects two inherent impls of one generic type spelling the same pattern, with the earlier impl noted", () => {
    const diagnostics = expectDiag(
      "struct Wrap[T] { v: T }\nimpl Wrap[i32] { fn a(self) -> i32 { 1 } }\nimpl Wrap[i32] { fn b(self) -> i32 { 2 } }\nfn main() -> i32 { 0 }",
      {
        message:
          "two inherent impls of 'Wrap' spell the same pattern ('impl Wrap[i32]') — the call on a matching instance cannot pick between them (equally specific); the second block never dispatches — merge the blocks or fix a different subset of the parameters in one",
        code: "E0208",
        start: 67,
        end: 109,
      },
    );
    const hit = diagnostics.find((d) => d.message.startsWith("two inherent impls of"));
    assert.deepEqual(
      hit?.notes?.map((n) => ({ start: n.start, end: n.end, message: n.message })),
      [{ start: 24, end: 66, message: "the earlier impl of the same pattern sits here" }],
    );
  });

  it("rejects a From impl carrying any method beyond its single from", () => {
    expectDiag(
      "enum A { Ax(i32) }\nenum B { Bx(i32) }\nimpl From[A] for B {\n  fn from(e: A) -> B { return B.Bx(0); }\n  fn extra(e: A) -> B { return B.Bx(1); }\n}\nfn main() -> i32 { 0 }",
      {
        message: "a From impl carries exactly one method 'fn from(e: A) -> B'",
        code: "E0232",
        start: 64,
        end: 68,
      },
    );
  });
});

describe("the 2026 audit cure: deep projection chains in declaration types", () => {
  it("a two-deep projection chain resolves in parameter, return and struct-field positions", async () => {
    await runMain(
      `
      trait Cell { type Store; }
      trait Numeric {
        type Acc;
        type Real;
        type Vec;
        const LANES: i32;
      }
      trait Dtype: Cell {
        type Compute: Numeric;
      }
      struct Row { n: i32 }
      impl Cell for Row { type Store = i32; }
      impl Numeric for i32 {
        type Acc = i64;
        type Real = i32;
        type Vec = i32;
        const LANES: i32 = 4;
      }
      impl Dtype for Row { type Compute = i32; }
      struct Holder[T: Dtype] { v: T.Compute.Vec, r: T.Compute.Real }
      fn pass[T: Dtype](x: T.Compute.Vec, y: T.Compute.Real) -> T.Compute.Vec {
        return x + y + T.Compute.LANES;
      }
      fn main() -> i32 {
        let h = Holder[Row] { v: 2, r: 3 };
        return pass[Row](h.v, h.r);
      }
    `,
      9n,
    );
  });

  it("refuses a two-deep chain whose second hop no bound of the associated type declares", () => {
    const src =
      "trait Numeric { type Real; const LANES: i32; }\ntrait Dtype { type Compute: Numeric; }\nfn f[T: Dtype](x: T.Compute.Nope) -> i32 { return 0; }\nfn main() -> i32 { return 0; }";
    expectDiag(src, {
      message:
        "no bound of associated type 'Compute' declares an associated type 'Nope' — the projection reads the bounds the declaration carries ('Numeric')",
      code: "E0208",
      start: src.indexOf("T.Compute.Nope"),
      end: src.indexOf("T.Compute.Nope") + "T.Compute.Nope".length,
    });
  });

  it("refuses a two-deep chain over an unbounded parameter, naming the missing bound", () => {
    const src =
      "fn f[T](x: T.Compute.Vec) -> i32 { return 0; }\nfn main() -> i32 { return 0; }";
    expectDiag(src, {
      message:
        "the projection 'T.Compute.Vec' needs a bound: type parameter 'T' names no trait, and a projection reads a bound trait's associated type — add ': <the trait>' to 'T' on the declaration",
      code: "E0208",
      start: src.indexOf("T.Compute.Vec"),
      end: src.indexOf("T.Compute.Vec") + "T.Compute.Vec".length,
    });
  });

});

describe("the 2026 audit cure: associated-member diagnostics", () => {
  it("an unbounded parameter reading T.TAG names the missing bound and the declaring trait", () => {
    const src =
      "trait Tagged { const TAG: i32; }\nfn f[T]() -> i32 { return T.TAG; }\nfn main() -> i32 { return f[i32](); }";
    expectDiag(src, {
      message:
        "type parameter 'T' has no bound providing the associated const 'TAG'; a const of a type parameter must come from one of its trait bounds — 'TAG' is an associated const of trait 'Tagged': add ': Tagged' to 'T'",
      code: "E0231",
      start: src.indexOf("T.TAG"),
      end: src.indexOf("T.TAG") + "T.TAG".length,
    });
    // With no trait anywhere declaring TAG the refusal keeps the bound voice
    // without a misleading hint.
    const bare =
      "fn f[T]() -> i32 { return T.TAG; }\nfn main() -> i32 { return f[i32](); }";
    expectDiag(bare, {
      message:
        "type parameter 'T' has no bound providing the associated const 'TAG'; a const of a type parameter must come from one of its trait bounds",
      code: "E0231",
      start: bare.indexOf("T.TAG"),
      end: bare.indexOf("T.TAG") + "T.TAG".length,
    });
  });

  it("Self.TAG in a trait default body resolves through each impl's binding", async () => {
    await runMain(
      `
      trait Tagged {
        const TAG: i32;
        fn tag() -> i32 { return Self.TAG; }
      }
      struct A { v: i32 }
      struct B { v: i32 }
      impl Tagged for A { const TAG: i32 = 7; }
      impl Tagged for B { const TAG: i32 = 9; }
      fn call[T: Tagged]() -> i32 { return T.tag(); }
      fn main() -> i32 {
        return call[A]() + call[B]() * 10;
      }
    `,
      97n,
    );
  });

  it("a missing member on a projection's associated type names the bound, not the call fallback", () => {
    const src =
      "trait Numeric { type Real; const LANES: i32; }\ntrait RealT { fn toF64(x: Self) -> f64; }\ntrait Dtype { type Compute: Numeric; }\nstruct Row { n: i32 }\nimpl Numeric for f64 { type Real = f64; const LANES: i32 = 2; }\nimpl Dtype for Row { type Compute = f64; }\nfn f[T: Dtype](x: T.Compute) -> i32 { return T.Compute.toF64(x) as i32; }\nfn main() -> i32 { return f[Row](1.0); }";
    expectDiag(src, {
      message:
        "no bound of associated type 'Compute' provides 'toF64'; a member of a projection reads the bounds the associated type's declaration carries — 'toF64' is a member of trait 'RealT': the associated type's declaration must carry a bound that provides it",
      code: "E0231",
      // The refusal spans the callee path — the member call site — never
      // the argument list.
      start: src.indexOf("T.Compute.toF64"),
      end: src.indexOf("T.Compute.toF64") + "T.Compute.toF64".length,
    });
  });
});
