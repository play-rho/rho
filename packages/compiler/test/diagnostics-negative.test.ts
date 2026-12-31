import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * Negative tests for diagnostics that no other suite ever fires. Each case
 * pins the exact message AND the diagnostic code (the checker's default
 * E0208 for errors, W0001 for warnings, E0100 for parser errors), and pins
 * the span where the audit flagged accuracy. A diagnostic that never fires
 * in tests is one typo away from silently disappearing.
 */

interface Expected {
  /** Exact diagnostic message. */
  message: string;
  /** Exact diagnostic code (E0208 checker error, W0001 warning, E0100 parser). */
  code: string;
  severity?: "error" | "warning";
  /** Exact span, where the audit flagged span accuracy. */
  start?: number;
  end?: number;
}

/**
 * The std-rooted compile the primitive-contract pins run through: the
 * std-only law resolves the snake_case primitives only inside the files the
 * project loader resolved under the `std` dependency, so a pin on a bare
 * primitive's own diagnostic compiles against a std path.
 */
function checkInStd(source: string): Diagnostic[] {
  return check(source, {
    path: "/toolchain/std/unit.rho",
    scopes: [
      {
        dir: "/toolchain",
        dependencies: [{ name: "std", root: "/toolchain/std" }],
      },
    ],
  }).diagnostics;
}

function expectDiagInStd(source: string, expected: Expected): Diagnostic[] {
  const diagnostics = checkInStd(source);
  const hit = diagnostics.find((d) => d.message === expected.message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${expected.message}' in: ${JSON.stringify(
      diagnostics.map((d) => `[${d.code}] ${d.message}`),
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
  return diagnostics;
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

describe("never-fired declaration diagnostics", () => {
  it("warns when a generic struct has no fields", () => {
    expectDiag("struct Box[T] {}\nfn main() -> i32 { 0 }", {
      message: "struct 'Box' has no fields",
      code: "W0001",
      severity: "warning",
    });
  });

  it("rejects a generic enum with no variants", () => {
    expectDiag("enum E[T] {}\nfn main() -> i32 { 0 }", {
      message: "enum 'E' has no variants",
      code: "E0208",
    });
  });

  it("rejects a generic whose name shadows a known type", () => {
    expectDiag("struct Option[T] {}\nfn main() -> i32 { 0 }", {
      message: "type 'Option' is already defined",
      code: "E0208",
      start: 7,
      end: 13,
    });
  });

  it("rejects a type parameter that shadows a known type name", () => {
    expectDiag("struct P[i32] {}\nfn main() -> i32 { 0 }", {
      message: "type parameter 'i32' shadows a known type name; choose another name",
      code: "E0228",
    });
  });

  it("rejects duplicate type parameters", () => {
    expectDiag("struct P[T, T] {}\nfn main() -> i32 { 0 }", {
      message: "duplicate type parameter 'T'",
      code: "E0228",
    });
  });

  it("rejects an unknown trait in a dyn field type, naming the field", () => {
    expectDiag("struct S[T] { f: dyn Nope }\nfn main() -> i32 { 0 }", {
      message: "unknown trait 'Nope' in 'dyn Nope' in field 'f' of struct 'S'",
      code: "E0231",
      start: 17,
      end: 25,
    });
  });

  it("walks tuple field types in generic declarations", () => {
    // The tuple element walk must accept a valid parameter use...
    const ok = check("struct S[T] { f: (T, i32) }\nfn main() -> i32 { let s = S[i32] { f: (1, 2) }; 0 }");
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    // ...and the generic-arity check inside the same walk must fire.
    expectDiag("struct S[T] { f: Option[T, T] }\nfn main() -> i32 { 0 }", {
      message: "type 'Option' expects 1 type argument(s), found 2",
      code: "E0227",
    });
  });

  it("rejects a duplicate enum variant, spanned on the second copy", () => {
    expectDiag("enum E { A, A }\nfn main() -> i32 { 0 }", {
      message: "duplicate variant 'A' in enum 'E'",
      code: "E0208",
      start: 12,
      end: 13,
    });
  });

  it("rejects a duplicate function name and reserved rho_ names", () => {
    expectDiag("fn f() -> i32 { 1 }\nfn f() -> i32 { 2 }\nfn main() -> i32 { 0 }", {
      message:
        "function 'f' is already defined with the same parameter types () -> i32; an overload must differ in arity or parameter types",
      code: "E0225",
    });
    expectDiag("fn rho_x() -> i32 { 1 }\nfn main() -> i32 { 0 }", {
      message: "function name 'rho_x' is reserved",
      code: "E0208",
    });
  });

  it("rejects duplicate parameter names, spanned on the second copy", () => {
    expectDiag("fn f(a: i32, a: i32) -> i32 { a }\nfn main() -> i32 { 0 }", {
      message: "duplicate parameter name 'a'",
      code: "E0208",
      start: 13,
      end: 14,
    });
  });

  it("rejects an impl of an unknown trait, spanned on the trait name", () => {
    expectDiag("struct S { x: i32 }\nimpl Nope for S {}\nfn main() -> i32 { 0 }", {
      message: "unknown trait 'Nope'",
      code: "E0231",
      start: 25,
      end: 29,
    });
  });

  it("stops a non-converging generic type instantiation at the depth limit", () => {
    // Each level wraps the previous one in A[...], so instantiation never
    // converges; the checker must cut it off at the documented limit (64)
    // instead of hanging.
    const result = check("struct A[T] { x: A[A[T]] }\nfn main() -> i32 { let a = A[i32] { x: 1 }; 0 }");
    const hit = result.diagnostics.find((d) => d.message.startsWith("generic instantiation depth limit"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.equal(hit.code, "E0228");
    assert.ok(
      hit.message.startsWith("generic instantiation depth limit (64) exceeded while instantiating 'A["),
      hit.message.slice(0, 120),
    );
    assert.ok(hit.message.endsWith("; a generic type or function recurses without converging"));
  });

  it("stops a runaway generic function by instance-name length", () => {
    const result = check("fn f[T](x: T) -> i32 { f((x, x)) }\nfn main() -> i32 { f(1) }");
    const hit = result.diagnostics.find((d) => d.message.startsWith("generic instantiation is runaway"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.equal(hit.code, "E0228");
    assert.equal(
      hit.message,
      "generic instantiation is runaway: the instance name of 'f' exceeds 4096 characters, so a generic type or function recurses without converging",
    );
  });
});

describe("never-fired expression diagnostics", () => {
  it("rejects a dyn cast whose type does not implement the trait", () => {
    expectDiag(
      "trait T { fn m(self) -> i32 }\nstruct S { x: i32 }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn T; d.m() }",
      {
        message: "cannot cast 'S' to 'dyn T': 'S' does not implement 'T'",
        code: "E0231",
        start: 97,
        end: 107,
      },
    );
  });

  it("rejects a dyn cast of a primitive that cannot hold a vtable", () => {
    expectDiag(
      "trait T { fn m(self) -> i32 }\nfn main() -> i32 { let d = 5 as dyn T; d.m() }",
      {
        message: "cannot cast 'i32' to 'dyn T': only a value whose type implements 'T' can become a trait object",
        code: "E0231",
      },
    );
  });

  it("rejects a trait-object vtable whose impl method forwards the wrong parameter types", () => {
    // The impl is structural; the mismatch is diagnosed when the trait object
    // (and its vtable) is formed, spanned on the cast expression.
    expectDiag(
      "trait A { fn f(self, x: i32) -> i32 }\nstruct S { x: i32 }\nimpl A for S { fn f(self, x: i64) -> i32 { self.x } }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn A; d.f(1); 0 }",
      {
        message:
          "method 'f' of the impl 'A for S' does not match the trait's parameter types; the trait object's vtable would forward the wrong types",
        code: "E0231",
        start: 159,
        end: 169,
      },
    );
  });

  it("rejects a mismatched comparison with ==, spanned on the operation", () => {
    expectDiag('fn main() -> i32 { let a = 1 == "x"; if a { 1 } else { 0 } }', {
      message: "cannot compare values of type 'i32' and 'string' with '=='",
      code: "E0208",
      start: 27,
      end: 35,
    });
  });

  it("rejects a dyn method call with the wrong argument count", () => {
    expectDiag(
      "trait Greeter { fn greet(self, who: string) -> i32 }\nstruct S { x: i32 }\nimpl Greeter for S { fn greet(self, who: string) -> i32 { self.x } }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn Greeter; d.greet() }",
      {
        message: "method 'Greeter.greet' expects 1 argument(s), found 0",
        code: "E0231",
      },
    );
  });

  it("rejects calling another trait's method through a trait object", () => {
    expectDiag(
      "trait A { fn f(self) -> i32 }\ntrait B { fn g(self) -> i32 }\nstruct S { x: i32 }\nimpl A for S { fn f(self) -> i32 { self.x } }\nimpl B for S { fn g(self) -> i32 { self.x } }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn A; d.g() }",
      {
        message: "trait 'A' has no method 'g'",
        code: "E0231",
      },
    );
  });

  it("rejects a duplicate method name across two trait impls of one type", () => {
    expectDiag(
      "trait A { fn f(self) -> i32 }\ntrait B { fn f(self) -> i32 }\nstruct S { x: i32 }\nimpl A for S { fn f(self) -> i32 { self.x } }\nimpl B for S { fn f(self) -> i32 { self.x } }\nfn main() -> i32 { 0 }",
      {
        message:
          "method 'f' is already defined on 'S'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type",
        code: "E0231",
      },
    );
  });

  it("rejects a match arm naming a payload variant without a binding", () => {
    expectDiag(
      "enum E { A(i32), B }\nfn f(e: E) -> i32 { match e { A => 1, B => 2 } }\nfn main() -> i32 { 0 }",
      {
        message: "variant 'E.A' has a payload; use 'A(binding)'",
        code: "E0216",
      },
    );
  });

  it("rejects a variant pattern whose enum differs from the scrutinee", () => {
    expectDiag(
      "enum C { R }\nenum E { A }\nfn f(c: C) -> i32 { match c { E.A => 1, C.R => 2 } }\nfn main() -> i32 { 0 }",
      {
        message: "pattern refers to enum 'E' but scrutinee is 'C'",
        code: "E0216",
      },
    );
  });

  it("rejects a match arm for a variant the enum does not have", () => {
    expectDiag(
      "enum E { A }\nfn f(e: E) -> i32 { match e { E.A => 1, E.B => 2 } }\nfn main() -> i32 { 0 }",
      {
        message: "enum 'E' has no variant 'B'",
        code: "E0216",
        start: 53,
        end: 56,
      },
    );
  });

  it("rejects field writes naming a missing field and non-struct receivers", () => {
    expectDiag(
      "struct P { x: i32 }\nfn main() -> i32 { let mut p = P { x: 1 }; p.q = 3; p.x }",
      {
        message: "struct 'P' has no field 'q'",
        code: "E0208",
      },
    );
    expectDiag("fn main() -> i32 { let mut x = 1; x.f = 2; 0 }", {
      message: "cannot access field 'f' on non-struct type 'i32'",
      code: "E0208",
    });
    expectDiag("fn main() -> i32 { let x = 1; let y = x.f; 0 }", {
      message: "cannot access field 'f' on non-struct type 'i32'",
      code: "E0208",
    });
  });
});

describe("never-fired builtin free-call diagnostics", () => {
  // The gated vocabulary refuses at a plain file (and at a std-routed one —
  // the route grants nothing): the bare snake_case primitives resolve only
  // through the compiler's reserved intrinsic module, so the free-call law
  // at user sites is the refusal itself, naming the user-surface twin. The
  // primitives' own arity and type contracts stay the intrinsic module's
  // internal vocabulary — its own compile (which every `core/raw` import
  // carries) checks each wrapper body against them — and a mistyped
  // qualified call speaks the wrapper's own signature voice.
  it("the twin-carrying primitives refuse with the twin named, std route or not", () => {
    for (const [snippet, twin] of [
      ["array_pop(0)", "a.pop()"],
      ["map_has(0, 1)", "m.has(k)"],
      ["set_remove(0, 1)", "s.remove(v)"],
      ["str_len(0)", "s.len()"],
    ] as [string, string][]) {
      const bare = check(`fn main() -> i32 { ${snippet} }`);
      const hit = bare.diagnostics.find(
        (d) => d.code === "E0225" && d.message.includes("resolve only through the compiler's 'core/raw' intrinsic module") && d.message.includes(`write '${twin}'`),
      );
      assert.ok(hit !== undefined, `${snippet}: ${JSON.stringify(bare.diagnostics.map((d) => d.message))}`);
    }
    const inStd = checkInStd("fn main() -> i32 { array_pop(0) }");
    assert.ok(
      inStd.some((d) => d.code === "E0225" && d.message.includes("'core/raw'")),
      `a std-routed file must gain nothing: ${JSON.stringify(inStd.map((d) => d.message))}`,
    );
  });

  it("the raw operations refuse naming the intrinsic import", () => {
    for (const snippet of ["raw_load32(0)", "raw_bytes_ptr(Bytes.new())", "rho_alloc(8, 1)"]) {
      const bare = check(`fn main() -> i32 { ${snippet}; 0 }`);
      const hit = bare.diagnostics.find(
        (d) => d.code === "E0225" && d.message.includes("the raw implementation vocabulary resolves only through the compiler's 'core/raw' intrinsic module"),
      );
      assert.ok(hit !== undefined, `${snippet}: ${JSON.stringify(bare.diagnostics.map((d) => d.message))}`);
    }
  });

  it("a mistyped qualified call speaks the wrapper's own signature voice", () => {
    const diagnostics = check(
      'import "core/raw";\nfn main() -> i32 { raw.arrayLen(5) }',
    ).diagnostics;
    assert.ok(
      diagnostics.some((d) => d.message.includes("raw.arrayLen") && d.message.includes("Array[...]")),
      JSON.stringify(diagnostics.map((d) => d.message)),
    );
    const bytes = check(
      'import "core/raw";\nfn main() -> i32 { raw.bytesPtr("s") }',
    ).diagnostics;
    assert.ok(
      bytes.some((d) => d.message.includes("raw.bytesPtr") && d.message.includes("expected 'Bytes', found 'string'")),
      JSON.stringify(bytes.map((d) => d.message)),
    );
  });
});

describe("never-fired parser diagnostics", () => {
  it("rejects type arguments on a dyn type", () => {
    expectDiag(
      "trait T { fn m(self) -> i32 }\nfn f(d: dyn T[i32]) -> i32 { 0 }\nfn main() -> i32 { 0 }",
      {
        message: "'dyn' types take no type arguments: write 'dyn T'",
        code: "E0100",
      },
    );
  });

  it("parses a multi-segment dyn name and fails in the checker with the joined name", () => {
    expectDiag("fn f(d: dyn A.B) -> i32 { 0 }\nfn main() -> i32 { 0 }", {
      message: "unknown trait 'A.B' in 'dyn A.B'",
      code: "E0231",
      start: 8,
      end: 15,
    });
  });

  it("rejects a non-binding element in a destructuring pattern, spanned on the token", () => {
    expectDiag("fn main() -> i32 { let (a, 5) = (1, 2); a }", {
      message: "expected a binding name or '_' in destructuring pattern, found '5'",
      code: "E0100",
      start: 27,
      end: 28,
    });
  });

  it("rejects an empty interpolation", () => {
    const src = 'fn main() -> i32 { let s = "a${}b"; 0 }';
    expectDiag(src, {
      message: "expected an expression in string interpolation",
      code: "E0100",
    });
  });

  it("caps runaway diagnostics with exactly one limit note, at the end", () => {
    const src = Array.from({ length: 200 }, (_, i) => `fn f${i}() -> i32 { true }`).join("\n");
    const result = check(src);
    const notes = result.diagnostics.filter((d) => d.code === "E0008");
    assert.equal(notes.length, 1, "exactly one limit note");
    assert.equal(notes[0]!.message, "too many diagnostics; stopped reporting after 100");
    assert.equal(result.diagnostics[result.diagnostics.length - 1]!.code, "E0008", "note comes last");
    assert.equal(result.diagnostics.length, 101);
  });

  it("refuses deeply nested parentheses with the documented limit", () => {
    const src = "fn main() -> i32 { " + "(".repeat(700) + "1" + ")".repeat(700) + " }";
    const result = check(src);
    const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
    assert.ok(hit !== undefined, "no depth diagnostic");
    assert.equal(hit.code, "E0100");
    assert.equal(
      hit.message,
      "expression is nested too deeply (over 600 nesting levels); split it into smaller parts",
    );
    // The parser must recover, not throw.
    assert.ok(result.diagnostics.length >= 1);
  });

  it("refuses deeply nested if expressions", () => {
    const src = "fn main() -> i32 { " + "if true { ".repeat(700) + "1" + " } else { 0 }".repeat(700) + " }";
    const result = check(src);
    const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
    assert.ok(hit !== undefined, "no depth diagnostic");
    assert.equal(hit.code, "E0100");
  });

  it("refuses deeply nested match expressions", () => {
    const src =
      "enum E { A }\nfn f(e: E) -> i32 { match e { " +
      "A => match e { ".repeat(700) +
      "A => 1" +
      " },".repeat(700) +
      " } }\nfn main() -> i32 { 0 }";
    const result = check(src);
    const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
    assert.ok(hit !== undefined, "no depth diagnostic");
    assert.equal(hit.code, "E0100");
  });

  it("refuses a deeply folded binary-operator chain", () => {
    // The binary fold loop is iterative, so the chain is charged against the
    // nesting budget explicitly; `1 + 1 + ...` must hit the same limit as
    // the recursive constructs instead of building an arbitrarily deep AST.
    const src = "fn main() -> i32 { 0" + " + 0".repeat(700) + " }";
    const result = check(src);
    const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
    assert.ok(hit !== undefined, "no depth diagnostic");
    assert.equal(hit.code, "E0100");
  });
});

describe("diagnostics from the inference and dispatch edges (2026 audit)", () => {
  it("getOrInit's build is a zero-parameter closure, never an eager value", () => {
    expectDiag(
      "fn main() -> i32 { let mut m: Map[i32, i32] = Map.new[i32, i32](); let fb = 5; m.getOrInit(1, fb); 0 }",
      {
        message:
          "Map.getOrInit's second argument is a 'fn() -> i32' evaluated only on a miss, found 'i32' — write the closure spelling ('fn() => …' or 'fn() -> V { … }'); the eager fallback is getOr's",
        code: "E0225",
      },
    );
    expectDiag(
      "fn main() -> i32 { let mut m: Map[i32, i32] = Map.new[i32, i32](); m.getOrInit(1, fn(x: i32) -> i32 { return x; }); 0 }",
      {
        message:
          "Map.getOrInit's second argument is a 'fn() -> i32' evaluated only on a miss, found '(i32) -> i32' — write the closure spelling ('fn() => …' or 'fn() -> V { … }'); the eager fallback is getOr's",
        code: "E0225",
      },
    );
    expectDiag(
      "fn main() -> i32 { let m: Map[i32, i32] = Map.new[i32, i32](); m.getOrInit(1, fn() => 1); 0 }",
      {
        message:
          "receiver of a mut call must be a mutable place: 'm' is immutable, and 'getOrInit' writes through the caller's object — change its declaration to 'let mut m'",
        code: "E0217",
      },
    );
  });

  it("rejects a call whose callee value is not a function", () => {
    expectDiag("fn main() -> i32 { let x = 5; x() }", {
      message: "value of type 'i32' is not callable",
      code: "E0225",
    });
  });

  it("rejects a tuple comparison whose sides have different shapes", () => {
    expectDiag("fn main() -> i32 { let _e = (1, 2) == (1, 2, 3); 0 }", {
      message: "cannot compare values of type '(i32, i32)' and '(i32, i32, i32)' with '=='",
      code: "E0208",
    });
  });

  it("rejects a variant payload count mismatch in both directions", () => {
    expectDiag("enum E { V(i32) }\nfn main() -> i32 { let _e = E.V(1, 2); 0 }", {
      message: "variant 'E.V' expects 1 payload value(s), found 2",
      code: "E0225",
    });
    expectDiag("enum E { V(i32) }\nfn main() -> i32 { let _e = E.V(); 0 }", {
      message: "variant 'E.V' expects 1 payload value(s), found 0",
      code: "E0225",
    });
  });

  it("rejects calling a method of a dyn trait that the trait never declared", () => {
    expectDiag(
      "trait T { fn a(self) -> i32; }\nfn f(d: dyn T) -> i32 { d.b() }\nfn main() -> i32 { 0 }",
      { message: "trait 'T' has no method 'b'", code: "E0231" },
    );
  });

  it("rejects a dyn method call with the wrong argument count", () => {
    expectDiag(
      "trait T { fn a(self, x: i32) -> i32; }\nstruct S {}\nimpl T for S { fn a(self, x: i32) -> i32 { x } }\nfn f(d: dyn T) -> i32 { d.a(1, 2) }\nfn main() -> i32 { 0 }",
      { message: "method 'T.a' expects 1 argument(s), found 2", code: "E0231" },
    );
  });

  it("rejects array_pop on a non-array (the wrapper's own signature voice)", () => {
    // The qualified call names the wrapper's parameter law: the primitive's
    // receiver contract rides the wrapper's signature, checked before any
    // body runs.
    expectDiag('import "core/raw";\nfn main() -> i32 { raw.arrayPop(5) }', {
      message: "argument 1 of 'raw.arrayPop': expected 'Array[...]', found 'i32'",
      code: "E0226",
    });
  });

  it("rejects an inherent method and a trait impl method of the same name", () => {
    expectDiag(
      "struct S {}\nimpl S { fn m(self) -> i32 { 1 } }\ntrait T { fn m(self) -> i32; }\nimpl T for S { fn m(self) -> i32 { 2 } }\nfn main() -> i32 { 0 }",
      {
        message:
          "method 'm' is already defined on 'S'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type",
        code: "E0231",
      },
    );
    // The same message covers two trait impls colliding on one type.
    expectDiag(
      "trait T { fn m(self) -> i32; }\ntrait U { fn m(self) -> i32; }\nstruct S {}\nimpl T for S { fn m(self) -> i32 { 1 } }\nimpl U for S { fn m(self) -> i32 { 2 } }\nfn main() -> i32 { 0 }",
      {
        message:
          "method 'm' is already defined on 'S'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type",
        code: "E0231",
      },
    );
  });

  it("rejects a method without a self parameter at its call site", () => {
    expectDiag(
      "struct S {}\nimpl S { fn m() -> i32 { 1 } }\nfn main() -> i32 { S{}.m() }",
      {
        message:
          "method 'm' must take 'self' as its first parameter — an inherent impl's method is a method on the type, and a receiverless member belongs to a trait impl (the trait declares 'fn m(...)', and the call resolves through the bounded type parameter)",
        code: "E0231",
      },
    );
  });

  it("rejects a non-function where a function type is declared, naming both types", () => {
    expectDiag("fn g(f: (i32) -> i32) -> i32 { f(1) }\nfn main() -> i32 { g(5) }", {
      message: "argument 1 of 'g': expected '(i32) -> i32', found 'i32'",
      code: "E0208",
    });
  });

  it("rejects a non-trait-object where a dyn type is declared, naming both types", () => {
    expectDiag(
      "trait T { fn a(self) -> i32; }\nstruct S {}\nimpl T for S { fn a(self) -> i32 { 1 } }\nfn f(d: dyn T) -> i32 { 0 }\nfn main() -> i32 { f(5) }",
      { message: "argument 1 of 'f': expected 'dyn T', found 'i32'", code: "E0208" },
    );
  });

  it("rejects a generic struct literal whose field contradicts the written type arguments", () => {
    expectDiag('struct P[T] { v: T }\nfn main() -> i32 { let _p = P[i32] { v: "s" }; 0 }', {
      message: "field 'v': expected 'i32', found 'string'",
      code: "E0208",
    });
  });

  it("rejects a bare return in a Result function", () => {
    expectDiag("fn f() -> Result[i32, string] { return; }\nfn main() -> i32 { 0 }", {
      message: "return in function 'f' must return a value of type 'Result[i32, string]'",
      code: "E0208",
    });
  });

  it("rejects a method value that would move a mutable capture into a shared cell", () => {
    expectDiag(
      "struct S { x: i32 }\nimpl S { fn get(self) -> i32 { self.x } }\nfn outer() -> i32 {\n  let mut s = S { x: 1 };\n  let f = fn() -> i32 { s.x };\n  let g = s.get;\n  g()\n}\nfn main() -> i32 { 0 }",
      {
        message:
          "cannot move 's' into a method value: 's' is a mutable capture held in a shared cell",
        code: "E0230",
      },
    );
  });

  it("recovers a struct literal of a generic struct whose type arguments fail to resolve", () => {
    // `P[undefined]` fails instantiation; the fields are still checked for
    // effect and the literal degrades to an error without a crash.
    const result = check(
      'struct P[T] { v: T }\nfn main() -> i32 { let _p = P[Nope] { v: 1 }; 0 }',
    );
    const hit = result.diagnostics.find((d) => d.message.includes("'Nope'"));
    assert.ok(hit !== undefined, "expected a diagnostic naming the unresolved type argument");
    assert.equal(hit.code, "E0208");
  });
});

// The 2026-12 negative-edge audit: nine diagnostics whose message text had
// no pin anywhere (or was pinned only on a different edge — the same family
// with other operands), each pinned here with its exact message, code AND
// span, on the edge the earlier tests never fed the checker: the '%' arm of
// the integer-operand law (the suite only ever fed '&'), the while-let twin
// of the irrefutable-scrutinee law, the "only bound by" twin of the
// or-pattern law, all three slice-borrowing refusals (loop, shared closure,
// outliving region), the Weak.new arity arm, a label before a non-loop, and
// the zero-length fixed array.
describe("never-pinned diagnostic edges (2026-12 audit)", () => {
  it("the '%' arm of the integer-operand law fires inside a closure body", () => {
    // checker.test.ts pins the '&' arm on floats at top level; '%' names
    // its own literal (checker.ts spells it out, not via '${op}') and the
    // closure body is the edge no other suite feeds.
    expectDiag("fn main() -> i32 { let g = fn() -> f64 { 5.0 % 2.0 }; 0 }", {
      message: "operator '%' requires integer operands (i32, i64 or byte), found 'f64' and 'f64'",
      code: "E0208",
      start: 41,
      end: 50,
    });
  });

  it("the 'while let' irrefutable-scrutinee law names a total struct pattern", () => {
    // iflet.test.ts pins the if-let arm on a plain binding; the while-let
    // twin on a STRUCT pattern (irrefutable by construction) is unpinned.
    expectDiag(
      "struct P { x: i32 }\nfn main() -> i32 { let p = P { x: 1 }; while let P { x } = p { return x; } 0 }",
      {
        message:
          "'while let' pattern is irrefutable: it matches every value of 'P', so the loop can only exit through 'break'; write 'while true' instead",
        code: "E0216",
        start: 69,
        end: 76,
      },
    );
  });

  it("the or-pattern law's 'only bound by' twin names the LATER alternative", () => {
    // match.test.ts pins the "is not bound by alternative" direction (an
    // early arm binds, a later arm does not); this is the mirror: the
    // binding appears only in alternative 2.
    expectDiag("enum E { A(i32), B }\nfn f(e: E) -> i32 { match e { B | A(n) => n, } }\nfn main() -> i32 { f(E.B) }", {
      message: "or-pattern alternatives must bind the same names: 'n' is only bound by alternative 2",
      code: "E0216",
      start: 55,
      end: 59,
    });
  });

  it("the slice law refuses a slice of a binding declared outside a loop body", () => {
    expectDiag(
      "fn main() -> i32 { let mut a: Array[i32] = Array.new(); a.push(1); a.push(2); loop { let s = a[0..1]; let _ = s; } 0 }",
      {
        message:
          "cannot slice 'a' inside a loop; 'a' is declared outside the loop body and would be read again after being moved — make one root slice before the loop and re-slice it per iteration ('s[a..b]')",
        code: "E0222",
        start: 93,
        end: 94,
      },
    );
  });

  it("the slice law refuses a slice of a binding a closure mutably captures", () => {
    expectDiag(
      "fn main() -> i32 { let mut a: Array[i32] = Array.new(); a.push(1); let g = fn() -> unit { a.push(2); }; let s = a[0..1]; let _ = s; let _ = g; 0 }",
      {
        message:
          "cannot slice 'a' while a closure shares it: a mutably captured binding lives in a heap cell no one scope owns — take an owning snapshot first: 'let snap = a;' and slice 'snap[a..b]'",
        code: "E0222",
        start: 112,
        end: 113,
      },
    );
  });

  it("the slice law refuses a view assigned outside the owner's scope", () => {
    // The companion E0215 (the binding can never be validly assigned) is
    // the point of the refusal; the slice diagnostic names the outlive law.
    expectDiag(
      "fn main() -> i32 { let s: Slice[i32]; if true { let a: Array[i32] = Array.new(); a.push(1); s = a[0..1]; } let _ = s; 0 }",
      {
        message:
          "this slice would outlive the region it views: 's' is declared outside the owner's scope, and the view holds no reference of its own — the owner drops at its scope end while 's' lives on. Declare the binding where the owner is in scope, or take the view inside that scope",
        code: "E0222",
        start: 96,
        end: 103,
      },
    );
  });

  it("Weak.new keeps its single-argument arity at zero arguments", () => {
    // The collection constructors' arity arms are pinned
    // (collection-literals.test.ts); the weak surface's arm is not. The
    // span is the call's own spelling (`Weak.new()`, 10 characters).
    expectDiag("fn main() -> i32 { let w = Weak.new(); let _ = w; 0 }", {
      message: "Weak.new expects 1 argument, found 0",
      code: "E0225",
      start: 27,
      end: 37,
    });
  });

  it("a label before a non-loop statement is a parser refusal at the label name", () => {
    expectDiag("fn main() -> i32 { x: let y = 1; let _ = y; 0 }", {
      message: "a label must be followed by 'while', 'loop' or 'for'; labels name loops for 'break' and 'continue'",
      code: "E0100",
      start: 20,
      end: 21,
    });
  });

  it("the zero-length fixed array is refused with the layout reason, at the type", () => {
    expectDiag("fn main() -> i32 { let a: [i32; 0] = []; let _ = a; 0 }", {
      message:
        "'[T; 0]' is refused: a fixed array holds at least one element — a zero-length inline group has no layout and no element to copy; use 'Array[T]' (which starts empty) or declare at least one element",
      code: "E0220",
      start: 26,
      end: 34,
    });
  });
});

describe("never-fired call/method/surface diagnostics (round three)", () => {
  // The generic-instantiation mismatch arm inside inferFromArg: a generic
  // function's parameter annotation names one user generic, the argument
  // carries a DIFFERENT user generic's instantiation, and the arity/shape
  // checks both pass on the way in. The E0226 wall (not a plain E0208
  // expected/found) names the instantiation mismatch.
  it("E0226: a generic fn's argument instantiates a different user generic", () => {
    expectDiag(
      "struct Box[T] { v: T }\nstruct Pair[T] { a: T }\nfn take[T](b: Box[T]) -> T { return b.v; }\nfn main() -> i32 { let p: Pair[i32] = Pair { a: 1 }; return take(p); }",
      {
        message: "argument 1 of 'take': expected an instantiation of 'Box', found 'Pair[i32]'",
        code: "E0226",
        start: 155,
        end: 156,
      },
    );
  });

  // The generic-impl walk's operator-trait arm: `impl Add for G[T]` where a
  // method spells `mut self`. Concrete operator impls refuse mut self at
  // their own covered site; this arm evaluates the law on the generic
  // template.
  it("E0217: an operator impl over a generic struct refuses 'mut self'", () => {
    expectDiag(
      "struct P[T] { x: T }\nimpl Add for P[T] {\n  fn add(mut self, other: P[T]) -> P[T] { return other; }\n}\nfn main() -> i32 { 0 }",
      {
        message:
          "method 'add' cannot declare 'mut self': an operator impl keeps the operator laws' by-value 'self' — implement 'add' with the plain 'self' the operator dispatcher forwards",
        code: "E0217",
        start: 46,
        end: 49,
      },
    );
  });

  // The fixed-array type scan is shaped (a ';' sits at bracket depth 1), but
  // the element type stops before the semicolon — the eat('Semi') arm of the
  // shaped path, distinct from the not-shaped 'array literal is not a type'
  // refusal the malformed `[T N]` spelling takes.
  it("E0100: a fixed-array type whose element type stops before the semicolon", () => {
    expectDiag("fn main() -> i32 { let a: [i32 x; 4] = [1,2,3,4]; let _ = a; 0 }", {
      message: "a fixed-array type needs the length after a semicolon: write '[T; N]', e.g. '[i32; 4]' — a bare '[T]' is not a type",
      code: "E0100",
      start: 31,
      end: 32,
    });
  });

  // A label spelled after the loop keyword, or NAMED 'loop': one honest
  // message on the colon (a following while/for takes over unlabeled).
  it("E0100: a label spelled 'loop:' after the keyword is refused on the colon", () => {
    expectDiag("fn main() -> i32 { loop: loop { break; } 0 }", {
      message:
        "a label goes before the loop keyword ('name: loop { ... }'), and a label cannot be named 'loop' — labels are identifiers and 'loop' is a keyword",
      code: "E0100",
      start: 23,
      end: 24,
    });
  });

  // The open slice forms (`xs[..1]`, `xs[0..]`, `xs[..]`) are legal sugar
  // for the closed bounds; the '..=' spelling still refuses, in both arms
  // (leading and trailing), naming the exclusive-end law.
  it("E0100: '..=' has no slice reading — both the leading and trailing arms", () => {
    expectDiag("fn main() -> i32 { let a: Array[i32] = [1,2,3]; let s = a[..=1]; let _ = s; 0 }", {
      message:
        "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); write 'xs[start..end]' for the borrowing view",
      code: "E0100",
      start: 58,
      end: 61,
    });
    expectDiag("fn main() -> i32 { let a: Array[i32] = [1,2,3]; let s = a[0..=1]; let _ = s; 0 }", {
      message:
        "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); write 'xs[start..end]' for the borrowing view, or ride an inclusive range value through the impl-Index overload surface with a binding",
      code: "E0100",
      start: 59,
      end: 62,
    });
  });

  // The range law's compile-time refusals: a literal unset endpoint has no
  // sized reading as a value (E0208 naming the law), and the literal step
  // zero / step minimum refuse where the walk would never move or overflow
  // (E0231). The computed twins raise the invariant trap at the walk —
  // pinned in range.test.ts.
  it("E0208/E0231: the range law's literal refusals name the law", () => {
    const unsetMsg =
      "a range with an unset endpoint has no iteration and no length outside a sized bracket — write both bounds ('a..b' or 'a..=b') as a value, or slice a sized collection with the open form ('xs[a..]')";
    expectDiag("fn main() -> i32 { let r = 0..; return 0; }", {
      message: unsetMsg,
      code: "E0208",
    });
    expectDiag("fn main() -> i32 { let r = ..5; return 0; }", {
      message: unsetMsg,
      code: "E0208",
    });
    expectDiag("fn main() -> i32 { let n = (0..).len(); return n; }", {
      message: unsetMsg,
      code: "E0208",
    });
    expectDiag("fn main() -> i32 { for x in 0.. { } return 0; }", {
      message:
        "a range with an unset endpoint has no iteration outside a sized bracket — write both bounds ('for x in a..b' or 'for x in a..=b')",
      code: "E0208",
    });
    expectDiag("fn main() -> i32 { let r = (0..6).step(0); return 0; }", {
      message:
        "a step of zero is refused at compile time: the walk would never move (the design record's step law) — spell the step you mean; a computed zero raises the invariant trap at the walk",
      code: "E0231",
    });
    expectDiag("fn main() -> i32 { let r = (0..6).step(-2147483648); return 0; }", {
      message:
        "a step of -2147483648 is refused at compile time: its negation would overflow the reversed walk (the design record's step law) — a computed minimum raises the invariant trap at the walk",
      code: "E0231",
    });
  });

  // The chained range law: a third endpoint has no reading in a value range
  // or in a slice bracket, and the parser refuses at the second `..`.
  it("E0100: a chained range refuses at the second '..' — the value tail and both slice arms", () => {
    expectDiag("fn main() -> i32 { for v in 0..2..4 { } return 0; }", {
      message:
        "a range has exactly two endpoints — write 'a..b' or 'a..=b'; nest the walks or use two ranges instead of chaining '..'",
      code: "E0100",
      start: 32,
      end: 34,
    });
    expectDiag("fn main() -> i32 { let a: Array[i32] = [1,2,3]; let s = a[0..1..2]; let _ = s; 0 }", {
      message: "a range has exactly two endpoints — the slice takes one '..' between its bounds",
      code: "E0100",
      start: 62,
      end: 64,
    });
    expectDiag("fn main() -> i32 { let a: Array[i32] = [1,2,3]; let s = a[0.. ..2]; let _ = s; 0 }", {
      message: "a range has exactly two endpoints — write 'xs[start..end]'; the slice takes one '..' between its bounds",
      code: "E0100",
      start: 62,
      end: 64,
    });
  });

  // The compiler-provided Range type: a user declaration of the name refuses
  // as the duplicate it is, before any range value is written.
  it("E0208: a user 'struct Range' refuses — the name is the compiler's", () => {
    expectDiag("struct Range { x: i32 }\nfn main() -> i32 { return 0; }", {
      message: "type 'Range' is already defined",
      code: "E0208",
    });
  });

  // A stepped range in a builtin bracket is not a slice: the refusal names
  // the two-bound spelling, the for-walk and the impl-Index overload.
  it("E0222: a stepped range as a builtin slice refuses naming the cures", () => {
    expectDiag(
      "fn main() -> i32 { let mut xs: Array[i32] = Array.new(); let s = xs[(0..4).step(2)]; let _ = s; return 0; }",
      {
        message:
          "a range value does not take a builtin index reading on an Array — the borrowing view is the two-bound spelling ('xs[start..end]', the open ends 'xs[..end]', 'xs[start..]', 'xs[..]' included), a stepped or reversed walk spells 'for v in <the range>' over the indices, and a bracket that answers a range value is the impl-Index overload surface ('fn get(self, r: Range) -> Item')",
        code: "E0222",
      },
    );
  });

  // The bare builtin variant constructors resolve by the expected type;
  // explicit type arguments on the bare spelling are refused toward the
  // qualified spelling.
  it("E0227: explicit type arguments on a bare builtin variant ctor go to the qualified spelling", () => {
    expectDiag("fn main() -> i32 { let o = Some[i32](1); if let Some(v) = o { if v == 1 { return 1; } } 0 }", {
      message:
        "'Some' resolves by the expected type here; explicit type arguments go on the qualified spelling — write 'Option.Some[...](...)'",
      code: "E0227",
      start: 32,
      end: 35,
    });
  });

  // Variant/struct patterns against a non-enum/non-struct scrutinee: the
  // match checker's expected-kind arms (the variant-pattern arm names the
  // qualified spelling the user wrote).
  it("E0216: a variant pattern requires an enum scrutinee", () => {
    expectDiag("enum E { A(i32), B }\nfn main() -> i32 { match 1 { E.A(x) => 1, _ => 0 } }", {
      message: "variant pattern 'E.A' requires an enum scrutinee, found 'i32'",
      code: "E0216",
      start: 50,
      end: 56,
    });
  });

  it("E0216: a struct pattern requires a struct scrutinee", () => {
    expectDiag("value struct P { x: i32 }\nfn main() -> i32 { match 1 { P { x } => 1, _ => 0 } }", {
      message: "struct pattern 'P' requires a struct scrutinee, found 'i32'",
      code: "E0216",
      start: 55,
      end: 62,
    });
  });

  // The capture law under the group-capture lift: an INLINE GROUP capture rides
  // the env object member-wise (value structs and inline enums), so the
  // group-capture refusals are gone — the slice view's capture keeps the
  // refusal (E0222): the env object may outlive the owner's scope, and the
  // captured view would dangle.
  it("E0222: a slice capture is refused where the group captures ride", () => {
    expectDiag(
      'fn main() -> i32 { let a: Array[i32] = Array.new(3, 1); let s = a[0..2]; let f = fn() -> i32 { s.len() }; return f(); }',
      {
        message:
          "cannot capture a 'Slice[i32]' value in a closure: a slice is a borrowing three-i32 view that never lives on the heap and the closure object may outlive the owner's scope, so the captured view would dangle; slice inside the closure, or pass the view as a closure parameter",
        code: "E0222",
        start: 95,
        end: 96,
      },
    );
  });

  // Slice.getUnchecked's index unify: the span lands on the index argument.
  it("E0208: Slice.getUnchecked refuses a non-i32 index, at the index argument", () => {
    expectDiag(
      "fn main() -> i32 { let a: Array[i32] = [1,2,3]; let s = a[0..2]; let x = s.getUnchecked(true); return x; }",
      {
        message: "Slice.getUnchecked index: expected 'i32', found 'bool'",
        code: "E0208",
        start: 88,
        end: 92,
      },
    );
  });

  // The explicit-type-args constructor sugar's capacity unify: `Array.new[T](cap)`
  // pins the instantiation at the site, so the capacity law evaluates there
  // (the type-inferred spelling's own unify arm is covered elsewhere).
  it("E0208: Array.new[T](cap) refuses a non-i32 capacity, at the capacity argument", () => {
    expectDiag("fn main() -> i32 { let a = Array.new[i32](true); let _ = a; 0 }", {
      message: "Array.new capacity: expected 'i32', found 'bool'",
      code: "E0208",
      start: 42,
      end: 46,
    });
  });

  // The Option/Result method vocabulary's arity and shape arms.
  it("E0231: Option.map arity — zero arguments", () => {
    expectDiag("fn main() -> i32 { let o = Some(1); let p = o.map(); if p.isSome() { return p.unwrap(); } return 0; }", {
      message: "method 'map' expects 1 argument(s), found 0",
      code: "E0231",
      start: 44,
      end: 51,
    });
  });

  it("E0231: Option.map arity — Result.mapErr with zero arguments", () => {
    expectDiag("fn main() -> i32 { let r = Ok(1); let p = r.mapErr(); if p.isOk() { return 1; } return 0; }", {
      message: "method 'mapErr' expects 1 argument(s), found 0",
      code: "E0231",
      start: 42,
      end: 52,
    });
  });

  it("E0231: Option.map refuses a non-function argument", () => {
    expectDiag("fn main() -> i32 { let o = Some(1); let p = o.map(3); if p.isSome() { return p.unwrap(); } return 0; }", {
      message: "method 'map' takes a function 'i32 -> R' (a closure or a first-class fn), found 'i32'",
      code: "E0231",
      start: 50,
      end: 51,
    });
  });

  it("E0231: Result.andThen arity — zero arguments", () => {
    expectDiag("fn main() -> i32 { let r = Ok(1); let p = r.andThen(); if p.isOk() { return 1; } return 0; }", {
      message: "method 'andThen' expects 1 argument(s), found 0",
      code: "E0231",
      start: 42,
      end: 53,
    });
  });

  it("E0231: Result.andThen refuses a function whose return is not the same enum", () => {
    expectDiag(
      "fn main() -> i32 { let r = Ok(1); let p = r.andThen(fn(x: i32) -> i32 { return x + 1; }); if p.isOk() { return 1; } return 0; }",
      {
        message: "method 'andThen' takes a function returning Result[U, E], found a function returning 'i32'",
        code: "E0231",
        start: 52,
        end: 87,
      },
    );
  });
});

// The scrutinee family's unpinned twins (the audit's follow-up): the
// refutable-scrutinee law speaks once per construct — 'let ... else', 'if
// let', 'while let' — and each construct's voice has two halves, the
// scrutinee-shape gate and the irrefutability refusal. The earlier pins
// cover one arm per half (iflet.test.ts on the if-let, loosely;
// diagnostics-negative's while-let irrefutable twin on a struct pattern);
// these pins hold the rest to the exact message, code and span, each on
// the edge no earlier test fed.
describe("the scrutinee family's unpinned twins", () => {
  it("'let ... else' refuses a non-matchable scrutinee, spanned on the scrutinee", () => {
    expectDiag("fn f(b: Bytes) -> i32 { let Some(v) = b else { return 0; }; return 1; }\nfn main() -> i32 { return 0; }", {
      message: "'let ... else' scrutinee must be an enum, a struct or a matchable primitive type, found 'Bytes'",
      code: "E0216",
      start: 38,
      end: 39,
    });
  });

  it("'let ... else' refuses an irrefutable pattern, spanned on the pattern", () => {
    // The struct-pattern edge: irrefutable by construction, the twin the
    // let-else suite's or-pattern pin never fed.
    expectDiag(
      "struct P { x: i32 }\nfn f(p: P) -> i32 { let P { x } = p else { return 0; }; return x; }\nfn main() -> i32 { return 0; }",
      {
        message:
          "'let ... else' pattern is irrefutable: it matches every value of 'P', so the 'else' block can never run; bind with 'let' instead",
        code: "E0216",
        start: 44,
        end: 51,
      },
    );
  });

  it("'if let' refuses a non-matchable scrutinee, spanned on the scrutinee", () => {
    expectDiag(
      "fn f(m: Map[i32, i32]) -> i32 { if let Some(v) = m { return v; } return 0; }\nfn main() -> i32 { return 0; }",
      {
        message: "'if let' scrutinee must be an enum, a struct or a matchable primitive type, found 'Map[i32, i32]'",
        code: "E0216",
        start: 49,
        end: 50,
      },
    );
  });

  it("'while let' refuses a non-matchable scrutinee, spanned on the scrutinee", () => {
    expectDiag(
      "fn f(s: Set[i32]) -> i32 { while let Some(v) = s { return v; } return 0; }\nfn main() -> i32 { return 0; }",
      {
        message: "'while let' scrutinee must be an enum, a struct or a matchable primitive type, found 'Set[i32]'",
        code: "E0216",
        start: 47,
        end: 48,
      },
    );
  });

  it("'while let' refuses an or-pattern that covers the enum, spanned on the pattern", () => {
    // The loop-irrefutability wording's or-pattern edge: the alternatives
    // jointly cover 'Two', so the loop can only exit through 'break'.
    expectDiag(
      "enum Two { A, B }\nfn f(t: Two) -> i32 { while let Two.A | Two.B = t { break; } return 0; }\nfn main() -> i32 { return 0; }",
      {
        message:
          "'while let' pattern is irrefutable: it matches every value of 'Two', so the loop can only exit through 'break'; write 'while true' instead",
        code: "E0216",
        start: 50,
        end: 63,
      },
    );
  });
});
