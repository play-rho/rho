import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, checkProject, compile, compileProject, formatDiagnostic } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The diagnostic-quality corpus: the mistakes a new user actually makes, each
 * compiled through the real pipeline with the message's load-bearing phrases
 * pinned — the found/expected types where types are involved, the fix verb of
 * every mechanical hint, and the diagnostic code. A voice edit that silently
 * drops a type name or a hint breaks this suite, exactly as a span or code
 * change would.
 *
 * The bar each message passed (2026 diagnostics audit): state WHAT was wrong
 * in the user's terms, name found and expected types where types are
 * involved, and offer the next step when one is mechanical.
 */

/** The first diagnostic whose message contains every given fragment. */
function findDiag(diagnostics: Diagnostic[], fragments: string[]): Diagnostic {
  const hit = diagnostics.find((d) => fragments.every((f) => d.message.includes(f)));
  assert.ok(
    hit !== undefined,
    `no diagnostic containing ${JSON.stringify(fragments)} in: ${JSON.stringify(
      diagnostics.map((d) => `[${d.code ?? "?"}] ${d.message}`),
    )}`,
  );
  return hit;
}

function expectMessage(source: string, fragments: string[], code?: string): Diagnostic {
  const result = compile(source);
  assert.equal(result.ok, false, `expected '${source}' to fail, it compiled`);
  const hit = findDiag(result.diagnostics, fragments);
  if (code !== undefined) {
    assert.equal(hit.code, code, `wrong code for: ${hit.message}`);
  }
  return hit;
}

/** The exact full message (pins the audited voice verbatim). */
function expectExact(source: string, message: string, code?: string): Diagnostic {
  return expectMessage(source, [message], code);
}

describe("corpus: names and calls", () => {
  it("an unknown variable is named", () => {
    expectExact("fn main() -> i32 {\n  let a = 1;\n  total + a\n}", "undefined variable 'total'", "E0208");
  });

  it("a wrong argument type names the position, the function, and both types", () => {
    expectExact(
      'fn add(a: i32, b: i32) -> i32 { a + b }\nfn main() -> i32 { add("1", 2) }',
      "argument 1 of 'add': expected 'i32', found 'string'",
      "E0208",
    );
  });

  it("calling a non-function names the type", () => {
    expectExact("fn main() -> i32 { let x = 5; x() }", "value of type 'i32' is not callable", "E0225");
  });

  it("wrong arity names the function and both counts", () => {
    expectExact(
      "fn add(a: i32, b: i32) -> i32 { a + b }\nfn main() -> i32 { add(1) }",
      "function 'add' expects 2 argument(s), found 1",
      "E0225",
    );
  });

  it("an unknown function, type, struct, and method are each named with their kind", () => {
    expectExact("fn main() -> i32 { fib(10) }", "undefined function 'fib'", "E0225");
    expectExact("fn main() -> i32 { let x: Foo = 1; 0 }", "unknown type 'Foo'", "E0208");
    expectExact("fn main() -> i32 { let p = Point { x: 1 }; 0 }", "unknown struct 'Point'", "E0208");
    expectExact(
      "fn main() -> i32 { let a: Array[i32] = Array.new(); a.smooth(); 0 }",
      "type 'Array[i32]' has no method 'smooth'",
      "E0231",
    );
  });

  it("struct literal fields: the missing one is named; the unknown one is named", () => {
    expectExact(
      "struct P { x: i32, y: i32 }\nfn main() -> i32 { let p = P { x: 1 }; 0 }",
      "missing field 'y' in struct literal 'P'",
      "E0208",
    );
    expectExact(
      "struct P { x: i32 }\nfn main() -> i32 { let p = P { x: 1, z: 2 }; 0 }",
      "struct 'P' has no field 'z'",
      "E0208",
    );
  });
});

describe("corpus: types and operators", () => {
  it("mismatched if branches: the branch label names where, the summary names both types", () => {
    const result = compile('fn main() -> i32 { if true { 1 } else { "no" } }');
    const branch = findDiag(result.diagnostics, ["else branch: expected 'i32', found 'string'"]);
    assert.equal(branch.code, "E0208");
    findDiag(result.diagnostics, ["incompatible 'if' branch types: 'i32' and 'string'"]);
  });

  it("a non-bool condition names the position and both types", () => {
    expectExact("fn main() -> i32 { if 1 { 2 } else { 3 } }", "if condition: expected 'bool', found 'i32'", "E0208");
    expectExact(
      "fn main() -> i32 { while 1 { break } 0 }",
      "while condition: expected 'bool', found 'i32'",
      "E0208",
    );
  });

  it("an operator on mismatched operands names both types", () => {
    expectExact(
      'fn main() -> i32 { 1 + "s" }',
      "operator '+' requires numeric operands, found 'i32' and 'string'",
      "E0208",
    );
  });

  it("a wrong function body names the function-body position and both types", () => {
    expectExact('fn f() -> i32 { "s" }\nfn main() -> i32 { f() }', "function body: expected 'i32', found 'string'", "E0208");
  });

  it("a wrong initializer names the variable and both types", () => {
    expectExact('fn main() -> i32 { let x: i32 = "s"; 0 }', "initializing 'x': expected 'i32', found 'string'", "E0208");
  });

  it("destructuring a non-tuple names the found type", () => {
    expectExact(
      "fn main() -> i32 { let (a, b) = 5; a }",
      "destructuring requires a tuple value, found 'i32'",
      "E0216",
    );
  });

  it("a non-generic type with arguments says so; an unknown one stays 'unknown type'", () => {
    // Same situation, one voice: the type-position wording matches the
    // expression-position wording ('struct S { x: 1 }[i32]' style literals).
    expectExact(
      "struct S { x: i32 }\nfn main() -> i32 { let s: S[i32] = S { x: 1 }; 0 }",
      "struct 'S' is not generic and takes no type arguments",
      "E0208",
    );
    expectExact(
      "enum Color { Red }\nfn main() -> i32 { let c: Color[i32] = Color.Red; 0 }",
      "enum 'Color' is not generic and takes no type arguments",
      "E0208",
    );
    expectExact("fn main() -> i32 { let x: Pair[i32] = 1; 0 }", "unknown type 'Pair'", "E0208");
    // A trait is never a type: the message offers both mechanical rewrites.
    expectExact(
      "trait Wrap { fn wrap(self) -> i32 }\nfn f(x: Wrap[i32]) -> i32 { 0 }\nfn main() -> i32 { 0 }",
      "'Wrap' is a trait, not a type: write 'dyn Wrap' to take any value implementing it",
      "E0208",
    );
  });

  it("builtin type-arity errors follow the same template as user generics", () => {
    expectExact(
      "fn f(a: Option[i32, i32]) -> i32 { 0 }\nfn main() -> i32 { 0 }",
      "type 'Option' expects 1 type argument(s), found 2",
      "E0227",
    );
    expectExact(
      "fn f(a: Map[i32]) -> i32 { 0 }\nfn main() -> i32 { 0 }",
      "type 'Map' expects 2 type argument(s), found 1",
      "E0227",
    );
  });

  it("a generic type used bare names the spelling to write", () => {
    expectMessage("struct Pair[T] { a: T, b: T }\nfn main() -> i32 { let p: Pair = Pair { a: 1, b: 2 }; 0 }", [
      "generic type 'Pair' requires type arguments; write 'Pair[T]' with concrete types",
    ]);
  });
});

describe("corpus: assignment and control flow", () => {
  it("writing a 'let' binding tells the user to declare it 'let mut'", () => {
    expectExact(
      "fn main() -> i32 { let x = 1; x = 2; 0 }",
      "cannot assign to immutable variable 'x'; change its declaration to 'let mut x'",
      "E0208",
    );
    expectExact(
      "struct P { x: i32 }\nfn main() -> i32 { let p = P { x: 1 }; p.x = 2; 0 }",
      "cannot assign to field of immutable variable 'p'; change its declaration to 'let mut p'",
      "E0208",
    );
  });

  it("writing a parameter or 'for' variable says the binding is immutable by law", () => {
    const hint = "parameters and 'for' variables are immutable — introduce a 'let mut' binding";
    expectExact("fn f(x: i32) -> i32 { x = 3; return x; }\nfn main() -> i32 { f(1) }", `cannot assign to immutable variable 'x'; ${hint}`, "E0208");
    expectExact("fn main() -> i32 { for x in 0..3 { x = 5; } 0 }", `cannot assign to immutable variable 'x'; ${hint}`, "E0208");
  });

  it("a non-exhaustive match lists the missing variants and the catch-all escape", () => {
    expectExact(
      "enum E { A, B }\nfn f(e: E) -> i32 { match e { A => 1 } }\nfn main() -> i32 { 0 }",
      "match is not exhaustive: missing variant(s) 'B'; add arms for them, or a catch-all '_ =>'",
      "E0216",
    );
  });

  it("a jointly-uncovered column pair names the uncovered shape", () => {
    expectExact(
      "struct P { a: bool, b: bool }\nfn f(p: P) -> i32 { match p { P { a: true, b: false } => 1, P { a: false, b: true } => 2 } }\nfn main() -> i32 { 0 }",
      "match on P is not exhaustive: no arm covers P { a: true, b: true }; add a total struct pattern or a catch-all '_ =>'",
      "E0216",
    );
  });

  it("'break' outside a loop says so", () => {
    expectExact("fn main() -> i32 { break; 0 }", "'break' outside of a loop", "E0208");
  });

  it("a mistyped loop label names the label and how labels are declared", () => {
    expectMessage("fn main() -> i32 {\n  outer: for i in 0..3 {\n    for j in 0..3 {\n      if i == j { break outter; }\n    }\n  }\n  0\n}", [
      "'break' label 'outter' names no enclosing loop",
      "write the label before a 'while', 'loop' or 'for'",
    ]);
  });

  it("a loop body that must be unit says 'loop body'", () => {
    expectMessage("fn main() -> i32 { for x in 5 { 0 } 0 }", [
      "cannot iterate a value of type 'i32'",
      "only Array[T] values",
    ]);
    expectExact("fn main() -> i32 { for x in 5 { 0 } 0 }", "loop body: expected 'unit', found 'i32'", "E0208");
  });

  it("'self' outside an impl points at impl methods", () => {
    expectExact(
      "fn main() -> i32 { self }",
      "undefined variable 'self'; 'self' names the receiver inside an impl method",
      "E0208",
    );
  });
});

describe("corpus: indexing, turbofish, casts and '?'", () => {
  it("indexing a Map offers the .get spelling with the Option answer", () => {
    expectExact(
      'fn main() -> i32 { let m: Map[string, i32] = Map.new(); m["a"]; 0 }',
      "cannot index a value of type 'Map[string, i32]'; use m.get(k), which answers Option[V]",
      "E0208",
    );
  });

  it("typed brackets on a non-generic call name the callee and the working spelling", () => {
    expectMessage("fn fib(n: i32) -> i32 { n }\nfn main() -> i32 { fib[i32](10) }", [
      "function 'fib' is not generic and takes no explicit type arguments; its parameter types are already concrete",
    ]);
  });

  it("a cast to a non-numeric type names both types and the cast law", () => {
    expectExact(
      "fn main() -> i32 { let x = 1 as Option[i32]; 0 }",
      "cannot cast 'i32' to 'Option[i32]': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[i32] for Option[i32]' with a 'from' method ('s as Option[i32]'), or through 'impl TryFrom[i32] for Option[i32]' when it can fail ('s as? Option[i32]')",
      "E0208",
    );
  });

  it("'?' on an Option outside an Option-returning function names both the operand and the return", () => {
    expectExact(
      "fn main() -> i32 { let o = Some(1); o?; 0 }",
      "operator '?' on 'Option[i32]' needs a function returning Option[R] — this function returns 'i32'",
      "E0208",
    );
  });

  it("string ordering through '<' names text.compare as the way out", () => {
    expectExact(
      'fn main() -> i32 { if "a" < "b" { return 1; } 0 }',
      "cannot compare values of type 'string' and 'string' with '<' — use 'text.compare(a, b)' (import \"std/text\") for string ordering",
      "E0208",
    );
  });

  it("the cross-kind '?' names both kinds and states the law", () => {
    expectExact(
      "fn f() -> Result[i32, string] { let v = Some(5)?; Ok(v) }\nfn main() -> i32 { 0 }",
      "operator '?' on 'Option[i32]' needs a function returning Option[R] — this function returns 'Result[i32, string]'; '?' does not convert between Option and Result",
      "E0208",
    );
  });

  it("a variant used without its payload says how to call it", () => {
    expectExact(
      "enum E { V(i32) }\nfn main() -> i32 { let v = E.V; 0 }",
      "variant 'E.V' has a payload; call it like a function",
      "E0225",
    );
  });

  it("'Name.Variant' on a function or variable says what the name is", () => {
    expectExact(
      "fn id(x: i32) -> i32 { x }\nfn main() -> i32 { id.i32(1) }",
      "'id' is a function, not an enum: '.' names an enum's variants, like 'Result.Ok'",
      "E0208",
    );
    // A local head answers FIRST in the fixed resolution order, so `x.A`
    // reads as a field access on the binding and the field voice names the
    // type; the enum voice is for heads that name nothing local.
    expectExact(
      "fn main() -> i32 { let x = 1; let e = x.A; 0 }",
      "cannot access field 'A' on non-struct type 'i32'",
      "E0208",
    );
    // A plain typo stays the plain unknown-enum message.
    expectExact("fn main() -> i32 { let e = Widget.A; 0 }", "unknown enum 'Widget'", "E0208");
  });
});

describe("corpus: literals and parser recovery", () => {
  it("an unknown numeric suffix lists the valid suffixes", () => {
    expectExact(
      "fn main() -> i32 { let x = 12q; 0 }",
      "unknown numeric literal suffix 'q'; numeric suffixes are i32, i64, u32, u64, u16, i8, i16, f32, f64 and byte",
      "E0004",
    );
  });

  it("a stray semicolon inside an expression is a parser error that recovers", () => {
    expectMessage("fn main() -> i32 { let x = 1; let y = (x; 2); y }", ["expected ')', found ';'"]);
  });

  it("an integer literal out of range names the target type", () => {
    expectExact(
      "fn main() -> i32 { 99999999999999999999 }",
      "integer literal 99999999999999999999 is out of range for i32",
      "E0208",
    );
  });
});

describe("corpus: did-you-mean", () => {
  // A typo one edit from a name the program declares earns the clause; the
  // law is the same everywhere (within two edits, closer than the written
  // name is long, unique winner), and every surface speaks it: `— did you
  // mean 'x'?`. A name nothing sits close to keeps the plain message — a
  // suggestion names the cure, never a guess.

  it("an undefined variable names its near neighbor", () => {
    expectExact(
      "fn main() -> i32 {\n  let count = 1;\n  let v = coutn + 1;\n  v\n}",
      "undefined variable 'coutn' — did you mean 'count'?",
      "E0208",
    );
  });

  it("an undefined function names its near neighbor", () => {
    expectExact(
      "fn computeTotal(xs: Array[i32]) -> i32 { 0 }\nfn main() -> i32 { computeTotl([1]) }",
      "undefined function 'computeTotl' — did you mean 'computeTotal'?",
      "E0225",
    );
  });

  it("an assignment target through a typo earns the same clause as a read", () => {
    expectExact(
      "fn main() -> i32 {\n  let count = 1;\n  countt = 2;\n  count\n}",
      "undefined variable 'countt' — did you mean 'count'?",
      "E0208",
    );
  });

  it("a struct field read and a struct literal field each name the real field", () => {
    expectExact(
      "struct Point { x: i32, y: i32 }\nfn main() -> i32 {\n  let p = Point { x: 1, y: 2 };\n  let a = p.xx;\n  a\n}",
      "struct 'Point' has no field 'xx' — did you mean 'x'?",
      "E0208",
    );
    expectExact(
      "struct Point { x: i32, y: i32 }\nfn main() -> i32 {\n  let p = Point { x: 1, ya: 2 };\n  p.x\n}",
      "struct 'Point' has no field 'ya' — did you mean 'y'?",
      "E0208",
    );
  });

  it("a typo'd method names the method the type carries", () => {
    expectExact(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.pushh(1);\n  0\n}",
      "type 'Array[i32]' has no method 'pushh' — did you mean 'push'?",
      "E0231",
    );
  });

  it("an enum variant, its pattern, the type, the enum and the struct names each suggest", () => {
    expectExact(
      "enum Color { Red, Green }\nfn main() -> i32 { let c = Color.Reed; 0 }",
      "enum 'Color' has no variant 'Reed' — did you mean 'Red'?",
      "E0208",
    );
    expectMessage("enum Color { Red, Green }\nfn f(c: Color) -> i32 { match c { Red => 1, Ree => 2 } }\nfn main() -> i32 { 0 }", [
      "unknown variant 'Ree' in pattern; use 'Enum.Variant', 'Variant(binding)', or '_' — did you mean 'Red'?",
    ]);
    expectExact(
      'fn main() -> i32 { let x: String = "s"; 0 }',
      "unknown type 'String' — did you mean 'string'?",
      "E0208",
    );
    expectExact(
      "enum Color { Red }\nfn main() -> i32 { let c = Colorr.Red; 0 }",
      "unknown enum 'Colorr' — did you mean 'Color'?",
      "E0208",
    );
    expectExact(
      "struct Point { x: i32 }\nfn main() -> i32 { let p = Poit { x: 1 }; 0 }",
      "unknown struct 'Poit' — did you mean 'Point'?",
      "E0208",
    );
  });

  it("a name nothing sits close to keeps the plain message on every surface", () => {
    expectExact("fn main() -> i32 {\n  let a = 1;\n  total + a\n}", "undefined variable 'total'", "E0208");
    expectExact("fn main() -> i32 { fibbonacci(1) }", "undefined function 'fibbonacci'", "E0225");
    expectExact(
      "struct Point { x: i32 }\nfn main() -> i32 { let p = Point { x: 1, zed: 2 }; p.x }",
      "struct 'Point' has no field 'zed'",
      "E0208",
    );
    expectExact("fn main() -> i32 { Widget.A }", "unknown enum 'Widget'", "E0208");
  });

  it("a one- or two-letter typo suggests only a one-edit neighbor", () => {
    // 'xx' sits one edit from 'x': the clause fires. 'n' sits one edit from
    // every one-letter name in scope — the evidence cannot pick, so nothing
    // fires and the message stays plain.
    expectExact(
      "struct Pair { x: i32, y: i32 }\nfn main() -> i32 {\n  let p = Pair { x: 1, y: 2 };\n  p.xx\n}",
      "struct 'Pair' has no field 'xx' — did you mean 'x'?",
      "E0208",
    );
    expectExact("struct Pair { x: i32, y: i32 }\nfn main() -> i32 {\n  let p = Pair { x: 1, y: 2 };\n  p.n\n}", "struct 'Pair' has no field 'n'", "E0208");
  });
});

describe("corpus: multi-file imports", () => {
  it("an unresolvable import states the lookup law", () => {
    const project = compileProject('import "vec";\nfn main() -> i32 { 0 }', { resolve: () => null });
    const hit = findDiag(project.result.diagnostics, [
      "cannot resolve import 'vec'",
      "imports resolve against the importing file's directory",
    ]);
    assert.equal(hit.code, "E0201");
    assert.equal(hit.severity, "error");
  });

  it("a use through a failed import stays quiet behind the import's own error", () => {
    // The E0201 named the import; every qualified use through its module
    // name is derivative of that one failure, so 'vec.sum' reports once —
    // not again as `unknown enum 'vec'` at the call site.
    const project = compileProject('import "vec";\nfn main() -> i32 { vec.sum([1, 2]) }', {
      resolve: () => null,
    });
    assert.equal(project.result.ok, false);
    const errors = project.result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(project.result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0201");
  });

  it("an unresolvable dependency import names the dependency and its root", () => {
    const main = 'import "geom/vec";\nfn main() -> i32 { 0 }';
    const project = compileProject(main, {
      path: "/proj/src/main.rho",
      resolve: () => null,
      scopes: [{ dir: "/proj", dependencies: [{ name: "geom", root: "/proj/vendor/geom" }] }],
    });
    const hit = findDiag(project.result.diagnostics, [
      "cannot resolve import 'geom/vec'",
      "then under dependency 'geom' at '/proj/vendor/geom'",
    ]);
    assert.equal(hit.code, "E0201");
  });

  it("an import two candidates answer is ambiguous, naming both", () => {
    const main = 'import "geom/vec";\nfn main() -> i32 { 0 }';
    const project = compileProject(main, {
      path: "/proj/src/main.rho",
      resolve: (p) =>
        p === "geom/vec.rho" || p === "/proj/vendor/geom/vec.rho"
          ? "pub fn sum(xs: Array[i32]) -> i32 { 0 }"
          : null,
      scopes: [{ dir: "/proj", dependencies: [{ name: "geom", root: "/proj/vendor/geom" }] }],
    });
    const hit = findDiag(project.result.diagnostics, [
      "import 'geom/vec' is ambiguous",
      "resolves to both '/proj/src/geom/vec.rho' and '/proj/vendor/geom/vec.rho'",
      "a module binding must resolve to exactly one module",
    ]);
    assert.equal(hit.code, "E0202");
  });

  it("an unknown item of a resolved module names the qualified path", () => {
    const project = compileProject('import "vec";\nfn main() -> i32 { vec.nope() }', {
      resolve: (p) => (p === "vec.rho" ? "pub fn sum(xs: Array[i32]) -> i32 { 0 }" : null),
    });
    findDiag(project.result.diagnostics, ["undefined function 'vec.nope'"]);
  });

  it("an extern called with the wrong arity reads like any function call", () => {
    expectExact(
      'extern "env" fn now() -> f64;\nfn main() -> i32 { now(1); 0 }',
      "function 'now' expects 0 argument(s), found 1",
      "E0225",
    );
  });
});

describe("corpus: the forgotten import", () => {
  // The host's unit enumeration, as the CLI builds it from the std root and
  // the manifest's dependencies: route name -> the units under its root.
  const units = new Map([["std", ["arrays", "iter", "sort", "text"]]]);

  it("a qualified call into an unimported std unit names the import as the fix", () => {
    const result = check(
      'fn main() -> i32 {\n  let parts = text.split("a,b", ",");\n  parts.len()\n}',
      { dependencyUnits: units },
    );
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["unknown name 'text'"]);
    assert.equal(hit.code, "E0208");
    assert.equal(
      hit.message,
      "unknown name 'text' — std/text exists but is not imported; add 'import \"std/text\";'",
    );
    // The span underlines the segment the message names (`text`), not the
    // whole `text.split` — the callee is not what the diagnostic blames.
    const source = 'fn main() -> i32 {\n  let parts = text.split("a,b", ",");\n  parts.len()\n}';
    const headAt = source.indexOf("text.");
    assert.deepEqual([hit.start, hit.end], [headAt, headAt + "text".length]);
  });

  it("the same hint answers a type position and a pattern's enum path", () => {
    const result = check("fn main() -> i32 { let e = text.Utf8Err.Bad; 0 }", {
      dependencyUnits: units,
    });
    assert.equal(result.ok, false);
    findDiag(result.diagnostics, [
      "unknown name 'text' — std/text exists but is not imported; add 'import \"std/text\";'",
    ]);
  });

  it("a genuinely unknown segment keeps the plain wording — a typo earns no false hint", () => {
    const source = 'fn main() -> i32 {\n  let parts = txet.split("a,b", ",");\n  parts.len()\n}';
    const result = check(source, { dependencyUnits: units });
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["unknown enum 'txet'"]);
    assert.ok(!hit.message.includes("not imported"), hit.message);
    // The typo'd message names the head too, so its span underlines the head.
    const headAt = source.indexOf("txet.");
    assert.deepEqual([hit.start, hit.end], [headAt, headAt + "txet".length]);
  });

  it("a unit two dependencies both offer hints at neither — no one-answer import", () => {
    const result = check('fn main() -> i32 { let x = util.shake(); x }', {
      dependencyUnits: new Map([
        ["std", ["text", "util"]],
        ["gear", ["util"]],
      ]),
    });
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["unknown enum 'util'"]);
    assert.ok(!hit.message.includes("not imported"), hit.message);
  });
});

describe("corpus: one diagnostic per root cause", () => {
  it("a stray '(' before the return arrow reports once and keeps the return type", () => {
    // `fn main( -> i32` would cascade: the missing parameter name, a second
    // "expected ')'" at the body brace, and a unit/i32 body mismatch — three
    // diagnostics for one stray parenthesis. The one report names both ways
    // out, and `-> i32` still parses so the body check sees the annotation.
    const source = "fn main( -> i32 {\n  0\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const syntax = result.diagnostics.filter((d) => d.code === "E0100");
    assert.equal(syntax.length, 1, `one E0100 only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(
      syntax[0]!.message,
      "expected parameter name, found '->' — if the function takes no parameters, drop the '(' before '->' and write 'fn f() -> i32'; otherwise write the parameter's name",
    );
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0208"),
      `no type-check cascade: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a const without its annotation reports once, not twice at the '='", () => {
    const source = "const X = 1;\nfn main() -> i32 { 0 }\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const syntax = result.diagnostics.filter((d) => d.code === "E0100");
    assert.equal(syntax.length, 1, `one E0100 only: ${JSON.stringify(result.diagnostics)}`);
    assert.match(syntax[0]!.message, /':' and a type after the constant's name/);
  });

  it("a slice return names its law once, not twice at the same span", () => {
    // The slice-return law refuses a LOCAL-rooted return once, at the return
    // site: the signature builds (the parameter law is body-enforced), so
    // the old signature-level second diagnostic is gone — the move law's
    // silencing of `xs` reports nothing of its own.
    const source =
      "fn f() -> Slice[i32] {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  return xs[0..1];\n}\nfn main() -> i32 {\n  0\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const hits = result.diagnostics.filter((d) => d.code === "E0222");
    assert.equal(hits.length, 1, `one E0222 only: ${JSON.stringify(result.diagnostics)}`);
    assert.match(hits[0]!.message, /root owner is one of its PARAMETERS/);
  });

  it("a bare payload variant keeps the call-it voice instead of claiming the enum unknown", () => {
    expectExact(
      "fn main() -> i32 {\n  let mk = Option.Some;\n  0\n}",
      "variant 'Option.Some' has a payload; call it like a function",
      "E0225",
    );
    expectExact(
      "fn main() -> i32 {\n  let mk = Option.Nope;\n  0\n}",
      "enum 'Option' has no variant 'Nope'",
      "E0208",
    );
  });

  it("a refused const initializer reports once — its use sites answer the annotation", () => {
    // The E0210 names the initializer; the declaration still registers under
    // its annotation, so every use site reads 'X' as an i32 and checks on.
    // Before the registration the sites re-reported the refusal as
    // `undefined variable 'X'` — two diagnostics per root cause. (A
    // constant expression like `1 + 2` is inside the law — the fold
    // evaluates it once — so the refused shape
    // here is a call.)
    const source = "fn one() -> i32 { 1 }\nconst X: i32 = one();\nfn main() -> i32 { X }\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const shape = result.diagnostics.filter((d) => d.code === "E0210");
    assert.equal(shape.length, 1, `one E0210 only: ${JSON.stringify(result.diagnostics)}`);
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0208"),
      `no use-site re-report: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a reserved-name const reports once — its use sites never claim it undefined", () => {
    const source = "const rho_x: i32 = 1;\nfn main() -> i32 { rho_x }\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const reserved = result.diagnostics.filter((d) => d.code === "E0210");
    assert.equal(reserved.length, 1, `one E0210 only: ${JSON.stringify(result.diagnostics)}`);
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0208"),
      `no use-site re-report: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a const that collides with a function leaves the name to the function", () => {
    // The one refusal names the collision; the sites keep resolving the name
    // the function owns — here the arity law of the real 'X'.
    const source = "const X: i32 = 1;\nfn X(a: i32) -> i32 { a }\nfn main() -> i32 { X(1) }\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const collision = result.diagnostics.filter((d) => d.code === "E0210");
    assert.equal(collision.length, 1, `one E0210 only: ${JSON.stringify(result.diagnostics)}`);
    assert.ok(
      !result.diagnostics.some((d) => d.message.includes("undefined")),
      `the fn keeps the name: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a generic-struct literal missing its annotation reports once — the declaration never re-reports its own const parameter", () => {
    // The unpinned const parameter used to ride the recovery instantiation:
    // the field type `[f64; N]` re-resolved with no binding and the
    // declaration's own spelling re-reported as 'the name N (it names no
    // constant in scope)' (E0213 at the declaration) — a false accusation of
    // code the user wrote right. The literal now degrades to error and the
    // honest annotation refusal is the one diagnostic.
    const source =
      "struct Row[const N: i32] { xs: [f64; N] }\nfn main() -> i32 { let r = Row { xs: [0.0; 4] }; return 0; }";
    const result = compile(source);
    assert.equal(result.ok, false);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0226");
    assert.ok(errors[0]!.message.includes("add a type annotation"), errors[0]!.message);
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0213"),
      `no declaration-site re-report: ${JSON.stringify(result.diagnostics)}`,
    );
    // The same law where the annotation itself refused: the slot refusal and
    // the annotation's own E0226 recovery name the two real facts; the
    // declaration stays out of it.
    const brokenAnnotation =
      "struct Row[const N: i32] { xs: [f64; N] }\nfn main() -> i32 { let n = 4; let r: Row[n] = Row { xs: [0.0; 4] }; return 0; }";
    const broken = compile(brokenAnnotation);
    assert.equal(broken.ok, false);
    assert.ok(broken.diagnostics.some((d) => d.code === "E0213" && d.message.includes("names no constant here")));
    assert.ok(
      !broken.diagnostics.some((d) => d.code === "E0213" && d.message.includes("fixed-array length")),
      `no fixed-array-length re-report: ${JSON.stringify(broken.diagnostics)}`,
    );
  });

  it("a const parameter with no argument at the call never turns into the declaration's own length refusal", () => {
    // The recovery pin used to carry 0: the instance signature re-resolved
    // `[f64; N]` with it and folded one zero-length refusal (E0213) onto the
    // declaration's legal spelling. The pin now rides the parameter's own
    // family at a lawful value, so the call's two honest E0226 voices are
    // the whole report.
    const source =
      "fn take[const N: i32](xs: [f64; N]) -> f64 { xs[0] }\nfn main() -> i32 { let v = take([0.0, 1.0]); return 0; }";
    const result = compile(source);
    assert.equal(result.ok, false);
    for (const d of result.diagnostics) {
      assert.equal(d.code, "E0226", `no E0213 cascade: ${JSON.stringify(result.diagnostics)}`);
    }
    assert.ok(result.diagnostics.some((d) => d.message.includes("has no argument at this call")));
  });

  // The open-expectation carrier: a light `=>` closure argument whose
  // parameter types cannot be derived BECAUSE the call carrying it was
  // already refused registers its parameter sites as open expectations keyed
  // to the primary diagnostic instead of firing the closure-inference wall (E0229) — the user
  // fixes the real problem and the closure infers on the retry, so the wall
  // there would be a second diagnostic for one root cause. A call whose
  // frame holds no error keeps the pointed wall exactly as always: the
  // honest no-witness law (the pinned `both[T]` pins live in
  // closure-inference.test.ts and are untouched).
  it("a method call refused for an unrelated reason keeps its light closure quiet", () => {
    // The no-method refusal is the real diagnostic; the closure would have
    // taken its parameter types from the method's fn parameter, which the
    // refusal erased.
    const source = "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.sortWithh(fn(a, b) => a - b);\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0231");
    assert.ok(errors[0]!.message.includes("has no method 'sortWithh'"), errors[0]!.message);
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0229"),
      `no follow-on wall: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("an unknown function keeps its light closure quiet the same way", () => {
    const source = "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  sortWithh(xs, fn(a, b) => a - b);\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0225");
    assert.ok(errors[0]!.message.includes("undefined function 'sortWithh'"), errors[0]!.message);
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0229"),
      `no follow-on wall: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("calling a non-function value keeps its light closure quiet", () => {
    const source = "fn main() -> i32 {\n  let x = 5;\n  x(fn(a) => a);\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0225");
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0229"),
      `no follow-on wall: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a wrong-arity call's surplus light closure stays quiet behind the arity voice", () => {
    // The first closure sits at a real parameter and infers from it; the
    // surplus one has no parameter to derive from — the arity error is the
    // whole root cause.
    const source = "fn f(cb: (i32) -> i32) -> i32 { cb(1) }\nfn main() -> i32 { f(fn(a) => a, fn(b) => b); 0 }";
    const result = compile(source);
    assert.equal(result.ok, false);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0225");
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0229"),
      `no follow-on wall: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("an overload and a typed call refused with a closure argument each report once", () => {
    const overload = "fn g(a: i32) -> i32 { a }\nfn g(a: i32, b: i32) -> i32 { b }\nfn main() -> i32 { g(1, 2, fn(c) => c); 0 }";
    const overloadResult = compile(overload);
    assert.equal(overloadResult.ok, false);
    const overloadErrors = overloadResult.diagnostics.filter((d) => d.severity === "error");
    assert.equal(overloadErrors.length, 1, `one error only: ${JSON.stringify(overloadResult.diagnostics)}`);
    assert.equal(overloadErrors[0]!.code, "E0225");

    const typed = "fn id[T](x: T) -> T { x }\nfn main() -> i32 { id[i32, i32](fn(a) => a); 0 }";
    const typedResult = compile(typed);
    assert.equal(typedResult.ok, false);
    const typedErrors = typedResult.diagnostics.filter((d) => d.severity === "error");
    assert.equal(typedErrors.length, 1, `one error only: ${JSON.stringify(typedResult.diagnostics)}`);
    assert.equal(typedErrors[0]!.code, "E0227");
    assert.ok(
      !typedResult.diagnostics.some((d) => d.code === "E0229"),
      `no follow-on wall: ${JSON.stringify(typedResult.diagnostics)}`,
    );
  });

  it("a healthy call inside a refused call keeps its own pointed closure voice", () => {
    // The inner call is not refused: `wraps` takes an i32, and the closure
    // against it is a real, persistent mismatch — the carrier must never
    // bleed the outer refusal into a healthy inner frame.
    const source =
      "fn wraps(x: i32) -> i32 { x }\nfn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.sortWithh(wraps(fn(a) => a));\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    assert.equal(findDiag(result.diagnostics, ["type 'Array[i32]' has no method 'sortWithh'"]).code, "E0231");
    assert.equal(findDiag(result.diagnostics, ["expected 'i32', found a '=>' closure"]).code, "E0229");
  });

  it("a closure with no fn type at all keeps the honest wall", () => {
    // No call frame at all: the no-witness law, untouched by the carrier.
    // Neither bare parameter is pinnable (each operand is the other), so the
    // body never checks and the wall is the run's one diagnostic.
    const source = "fn main() -> i32 {\n  let f = fn(a, b) => a - b;\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const walls = result.diagnostics.filter((d) => d.code === "E0229");
    assert.equal(walls.length, 1, `the wall fires: ${JSON.stringify(result.diagnostics)}`);
    assert.ok(
      walls[0]!.message.includes("has nothing to pin its type"),
      walls[0]!.message,
    );
  });

  it("a non-name after 'let' reports once, not four times", () => {
    // The missing binding name is the whole mistake. Before the recovery the
    // parser re-read the unreadable remainder as more syntax: an '=' error,
    // an expression error and a ';' error at the same tokens.
    const source = "fn main() -> i32 {\n  let 5 = 3;\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const syntax = result.diagnostics.filter((d) => d.code === "E0100");
    assert.equal(syntax.length, 1, `one E0100 only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(syntax[0]!.message, "expected variable name, found '5'");
    assert.ok(
      !result.diagnostics.some((d) => d.code === "E0208"),
      `no checker follow-on: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a field access whose name the parser could not read reports once", () => {
    // The parser's recovery placeholder never reaches a user-facing message:
    // the expectation's error is the whole report.
    const source = "struct S { x: i32 }\nfn main() -> i32 {\n  let s = S { x: 1 };\n  s.\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0100");
    for (const d of result.diagnostics) {
      assert.ok(!d.message.includes("<error>"), `no placeholder leaks: ${d.message}`);
    }
  });

  it("'mut fn' in an impl teaches the receiver spelling and its body still checks", () => {
    // The `mut` before `fn` says the method mutates; the parser recovers the
    // method under the receiver spelling the user meant, so the body's write
    // through 'self' is not re-reported as an immutable-field error — the
    // spelling diagnostic is the whole report.
    const source =
      "struct Counter { n: i32 }\n" +
      "impl Counter {\n  mut fn bump(self) { self.n = self.n + 1; }\n}\n" +
      "fn main() -> i32 {\n  let mut c = Counter { n: 0 };\n  c.bump();\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `one error only: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(errors[0]!.code, "E0100");
    assert.ok(
      errors[0]!.message.includes("a mutating method is spelled on its receiver: write 'fn bump(mut self)'"),
      errors[0]!.message,
    );
  });

  it("an arm whose variant name failed neither warns later arms unreachable nor fakes exhaustive", () => {
    // The typo'd arm names its own error; the match then answers honestly —
    // 'Red' is genuinely missing — instead of reading the recovery wildcard
    // as a total coverer (which warned 'Green' unreachable and skipped the
    // exhaustiveness check behind the typo).
    const source =
      "enum Color { Red, Green }\n" +
      "fn f(c: Color) -> i32 { match c { Reed => 1, Green => 2 } }\n" +
      "fn main() -> i32 { 0 }";
    const result = compile(source);
    assert.equal(result.ok, false);
    const typo = findDiag(result.diagnostics, [
      "unknown variant 'Reed' in pattern",
      "did you mean 'Red'?",
    ]);
    assert.equal(typo.code, "E0216");
    findDiag(result.diagnostics, ["match is not exhaustive: missing variant(s) 'Red'"]);
    assert.ok(
      !result.diagnostics.some((d) => d.message.includes("unreachable match arm")),
      `no false unreachable warning: ${JSON.stringify(result.diagnostics)}`,
    );
    // And a healthy match stays clean: the recovery path changed nothing.
    const healthy = compile(
      "enum Color { Red, Green }\nfn f(c: Color) -> i32 { match c { Red => 1, Green => 2 } }\nfn main() -> i32 { 0 }",
    );
    assert.equal(healthy.ok, true);
    assert.equal(healthy.diagnostics.length, 0);
  });

  it("an unterminated block comment reports its follow-ons as downstream", () => {
    // The truncation is one root cause: the parse errors past it are marked
    // downstream so the tally reads one root, not a wall of three.
    const source = "fn main() -> i32 {\n  /* unterminated\n  0\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const root = findDiag(result.diagnostics, ["unterminated block comment"]);
    assert.equal(root.code, "E0001");
    assert.equal(root.downstream, undefined);
    const follower = findDiag(result.diagnostics, ["expected '}', found end of file"]);
    assert.equal(follower.downstream, true);
    // The checker's judgment on the recovered tree stays unmarked: it may be
    // an independent reading of the recovered body, not provably derivative.
    const body = findDiag(result.diagnostics, ["function 'main' must return a value of type 'i32'"]);
    assert.equal(body.downstream, undefined);
  });
});

describe("corpus: cascade attribution", () => {
  // When a match scrutinee's type cannot be checked (a call into a module
  // whose fn signature failed is the common shape), the arms are checked
  // loosely and their pattern bindings are never declared. Every use of such
  // a binding reports a bare `undefined variable` — far from the
  // cause, reading as a second independent bug. The checker proves the
  // link (the name is one the written pattern would have bound) and the
  // message names the cause; the diagnostic is marked `downstream` so the
  // CLI's tally can split roots from followers.

  it("an error-scrutinee match names the cause on the pattern binding it lost", () => {
    const source =
      "enum E { Loaded(i32), Empty }\n" +
      "fn load() -> Bogus {\n  return E.Empty;\n}\n" +
      "fn main() -> i32 {\n  match load() {\n    E.Loaded(evs) => evs,\n    E.Empty => 0,\n  }\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const root = findDiag(result.diagnostics, ["unknown type 'Bogus'"]);
    assert.equal(root.downstream, undefined, "the root cause is not downstream");
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'evs'",
      "the match scrutinee failed to check",
      "did not bind 'evs'",
    ]);
    assert.equal(follow.code, "E0208");
    assert.equal(follow.downstream, true, "the follower is marked downstream");
  });

  it("an error-scrutinee `if let` names the cause on the binding its pattern lost", () => {
    const source =
      "enum E { Loaded(i32) }\n" +
      "fn load() -> Bogus {\n  0\n}\n" +
      "fn main() -> i32 {\n  if let E.Loaded(evs) = load() {\n    return evs;\n  }\n  0\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'evs'",
      "the 'if let' scrutinee failed to check",
    ]);
    assert.equal(follow.downstream, true);
  });

  it("an arm pattern that itself fails names the pattern, not the scrutinee", () => {
    // The scrutinee is healthy here; the arm's variant does not exist, so the
    // pattern resolved to nothing and its binding was lost. The cause is the
    // pattern's own error, one line above.
    const source =
      "enum E { A(i32) }\n" +
      "fn main() -> i32 {\n  let e = E.A(1);\n  match e {\n    E.B(evs) => evs,\n    E.A(_) => 0,\n  }\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'evs'",
      "this arm's pattern failed to resolve",
    ]);
    assert.equal(follow.downstream, true);
    assert.ok(
      !result.diagnostics.some(
        (d) => d.downstream === true && d !== follow,
      ),
      `only the binding use is downstream: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a genuine typo in a broken arm keeps the plain message", () => {
    // The arm's pattern failed, but 'bogus' is bound by no pattern — a real
    // mistake in its own right. No note, no downstream mark.
    const source =
      "enum E { A(i32) }\n" +
      "fn main() -> i32 {\n  let e = E.A(1);\n  match e {\n    E.B(evs) => bogus,\n    E.A(_) => 0,\n  }\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const typo = findDiag(result.diagnostics, ["undefined variable 'bogus'"]);
    assert.equal(typo.message, "undefined variable 'bogus'");
    assert.equal(typo.downstream, undefined);
  });

  it("a healthy match marks nothing downstream", () => {
    const source =
      "enum E { Loaded(i32), Empty }\n" +
      "fn main() -> i32 {\n  let e = E.Loaded(1);\n  match e {\n    E.Loaded(evs) => evs,\n    E.Empty => 0,\n  }\n}\n";
    const result = compile(source);
    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 0);
  });
});

describe("corpus: cascade attribution — the write side and the destructuring let", () => {
  // Two shapes in the same family as the match-arm attribution above need the
  // note when its binding is lost. An assignment through a name the
  // failed pattern would have bound rides the assignment-target walk, whose
  // `undefined variable` never consults the dropped-bindings context; a
  // destructuring `let` whose initializer failed never declares its bindings,
  // so every later use is a bare wall — unless the checker proves the link (the
  // name is one the written pattern binds) and carries the same causal
  // sentence; genuine typos keep the plain message, and a use outside the
  // failed let's block — outside the causal scope — stays a root.

  it("an assignment target in a broken arm names the cause", () => {
    const source =
      "enum E { A(i32) }\n" +
      "fn main() -> i32 {\n  let e = E.A(1);\n  match e {\n    E.B(evs) => { evs = 1; 0 },\n    E.A(_) => 0,\n  }\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const root = findDiag(result.diagnostics, ["enum 'E' has no variant 'B'"]);
    assert.equal(root.downstream, undefined, "the root cause is not downstream");
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'evs'",
      "this arm's pattern failed to resolve",
      "did not bind 'evs'",
    ]);
    assert.equal(follow.code, "E0208");
    assert.equal(follow.downstream, true, "the follower is marked downstream");
  });

  it("a field write through a lost binding names the cause", () => {
    // The field-target walk descends to the root variable whose binding died:
    // the same attribution, one walk deeper.
    const source =
      "enum E { A(i32) }\n" +
      "struct P { n: i32 }\n" +
      "fn main() -> i32 {\n  let e = E.A(1);\n  match e {\n    E.B(ev) => { ev.n = 1; 0 },\n    E.A(_) => 0,\n  }\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'ev'",
      "this arm's pattern failed to resolve",
      "did not bind 'ev'",
    ]);
    assert.equal(follow.downstream, true);
  });

  it("a genuine typo as an assignment target keeps the plain message", () => {
    // The arm's pattern failed, but 'bogus' is bound by no pattern — a real
    // mistake in its own right, exactly like the read-side control.
    const source =
      "enum E { A(i32) }\n" +
      "fn main() -> i32 {\n  let e = E.A(1);\n  match e {\n    E.B(evs) => { bogus = 1; 0 },\n    E.A(_) => 0,\n  }\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const typo = findDiag(result.diagnostics, ["undefined variable 'bogus'"]);
    assert.equal(typo.message, "undefined variable 'bogus'");
    assert.equal(typo.downstream, undefined);
  });

  it("a destructuring let whose initializer failed names the cause on the uses it lost", () => {
    const source =
      "enum E { Loaded(i32), Empty }\n" +
      "fn load() -> Bogus {\n  return E.Empty;\n}\n" +
      "fn main() -> i32 {\n  let (a, b) = load();\n  a + b\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const root = findDiag(result.diagnostics, ["unknown type 'Bogus'"]);
    assert.equal(root.downstream, undefined, "the root cause is not downstream");
    for (const name of ["a", "b"]) {
      const follow = findDiag(result.diagnostics, [
        `undefined variable '${name}'`,
        "the destructuring 'let' initializer failed to check",
        `did not bind '${name}'`,
      ]);
      assert.equal(follow.code, "E0208");
      assert.equal(follow.downstream, true, `'${name}' is marked downstream`);
    }
    assert.equal(
      result.diagnostics.filter((d) => d.downstream === true).length,
      2,
      `only the two lost uses are downstream: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a destructuring let whose value is not a tuple names that", () => {
    // The initializer checks fine; the destructuring itself is the root, one
    // line above, and the lost uses still answer to it.
    const source = "fn main() -> i32 {\n  let (a, b) = 5;\n  a + b\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const root = findDiag(result.diagnostics, ["destructuring requires a tuple value"]);
    assert.equal(root.downstream, undefined);
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'a'",
      "the destructuring 'let' value is not a tuple",
    ]);
    assert.equal(follow.downstream, true);
  });

  it("a destructuring let whose annotation failed names the annotation", () => {
    // The written annotation is the failure the tuple never survived; the
    // reason sentence points there, not at a healthy initializer.
    const source = "fn main() -> i32 {\n  let (a, b): Bogus = (1, 2);\n  a + b\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const root = findDiag(result.diagnostics, ["unknown type 'Bogus'"]);
    assert.equal(root.downstream, undefined);
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'a'",
      "the destructuring 'let' annotation failed to resolve",
    ]);
    assert.equal(follow.downstream, true);
  });

  it("a genuine typo beside a failed destructuring keeps the plain message", () => {
    // 'bogus' is bound by no pattern; the note is only for the names the
    // written pattern would have bound.
    const source =
      "enum E { Loaded(i32), Empty }\n" +
      "fn load() -> Bogus {\n  return E.Empty;\n}\n" +
      "fn main() -> i32 {\n  let (a, b) = load();\n  bogus + a\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const typo = findDiag(result.diagnostics, ["undefined variable 'bogus'"]);
    assert.equal(typo.message, "undefined variable 'bogus'");
    assert.equal(typo.downstream, undefined);
    const follow = findDiag(result.diagnostics, [
      "undefined variable 'a'",
      "the destructuring 'let' initializer failed to check",
    ]);
    assert.equal(follow.downstream, true);
  });

  it("a use after the failed let's block keeps the plain message", () => {
    // The causal scope is the block the bindings would have lived in: after
    // it ends, `a` would be out of scope even had the `let` succeeded, so the
    // use is a root in its own right and stays unattributed.
    const source =
      "enum E { Loaded(i32), Empty }\n" +
      "fn load() -> Bogus {\n  return E.Empty;\n}\n" +
      "fn main() -> i32 {\n  {\n    let (a, b) = load();\n  }\n  a\n}\n";
    const result = compile(source);
    assert.equal(result.ok, false);
    const follow = findDiag(result.diagnostics, ["undefined variable 'a'"]);
    assert.equal(follow.message, "undefined variable 'a'");
    assert.equal(follow.downstream, undefined);
    assert.ok(
      !result.diagnostics.some((d) => d.downstream === true),
      `nothing is downstream: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("a healthy destructuring let marks nothing downstream", () => {
    const source = "fn main() -> i32 {\n  let (a, b) = (1, 2);\n  a + b\n}\n";
    const result = compile(source);
    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 0);
  });
});

describe("corpus: a wrong tail on a real module", () => {
  // The qualified receiver the build knows about is not the blame. A module head
  // that answered for its prefix is real — the merged table only holds a
  // module's items once some file imported it — so the diagnostic names what
  // the module lacks (`module 'vec' has no type 'Point'`), what the tail is
  // (`'vec.helper' is a function, not a type`), or what the head is
  // (`'vec' is a module, not an enum`), never an unknown enum/type/struct
  // carrying the module's name. A head nothing answers for keeps the plain
  // wording: a typo earns no module story. The fixture is the two-scope
  // project shape project-deps.test.ts plays: one dependency, one module.
  const vecModule = [
    "pub struct Item { name: string, qty: i32 }",
    "pub struct Main { id: i32 }",
    "pub enum Color { Red, Green }",
    "pub fn helper() -> i32 { 1 }",
  ].join("\n");

  function project(mainBody: string) {
    return compileProject(`import "geom/vec";\n${mainBody}`, {
      path: "/proj/src/main.rho",
      // Only the rooted dependency candidate answers: a resolver that also
      // took the as-written spelling reads as an ambiguous import (E0202).
      resolve: (p) => (p === "/proj/vendor/geom/vec.rho" ? vecModule : null),
      scopes: [{ dir: "/proj", dependencies: [{ name: "geom", root: "/proj/vendor/geom" }] }],
    });
  }

  /** The exact diagnostic of `project(mainBody)` carrying `message`. */
  function expectProjectExact(mainBody: string, message: string, code?: string): Diagnostic {
    const built = project(mainBody);
    assert.equal(built.result.ok, false, `expected '${mainBody}' to fail, it compiled`);
    return expectProjectHit(built, message, code);
  }

  function expectProjectHit(built: ReturnType<typeof project>, message: string, code?: string) {
    const hit = built.result.diagnostics.find((d) => d.message === message);
    assert.ok(
      hit !== undefined,
      `no diagnostic saying '${message}' in: ${JSON.stringify(
        built.result.diagnostics.map((d) => `[${d.code ?? "?"}] ${d.message}`),
      )}`,
    );
    if (code !== undefined) assert.equal(hit.code, code, `wrong code for: ${hit.message}`);
    return hit;
  }

  it("a type the module does not carry names the module and the missing tail", () => {
    expectProjectExact("fn main() -> i32 { let x: vec.Point = 1; 0 }", "module 'vec' has no type 'Point'", "E0208");
    // The did-you-mean runs on the module's own types and spells the full
    // path — the prefix was spelled right, the tail carries the typo.
    expectProjectExact(
      "fn main() -> i32 { let x: vec.Iten = 1; 0 }",
      "module 'vec' has no type 'Iten' — did you mean 'vec.Item'?",
      "E0208",
    );
  });

  it("a tail that exists but is not a type says what it is", () => {
    expectProjectExact(
      "fn main() -> i32 { let x: vec.helper = 1; 0 }",
      "'vec.helper' is a function, not a type",
      "E0208",
    );
    expectProjectExact("fn main() -> i32 { let x: vec = 1; 0 }", "'vec' is a module, not a type", "E0208");
  });

  it("a variant path through a missing enum blames the tail, not the module", () => {
    expectProjectExact("fn main() -> i32 { let e = vec.Wrong.Red; 0 }", "module 'vec' has no enum 'Wrong'", "E0208");
    expectProjectExact(
      "fn main() -> i32 { let e = vec.Colorr.Red; 0 }",
      "module 'vec' has no enum 'Colorr' — did you mean 'vec.Color'?",
      "E0208",
    );
  });

  it("a pattern that skipped the type level names the enum carrying the variant", () => {
    const hit = expectProjectExact(
      "fn main() -> i32 {\n  let c = vec.Color.Red;\n  let n = match c {\n    vec.Red => 1,\n  };\n  0\n}",
      "'vec' is a module, not an enum: the variant lives at 'vec.Color.Red'",
      "E0216",
    );
    // The false-hint bar: the module IS imported here, so the message must
    // never claim the import is missing — the old wording did.
    assert.ok(!hit.message.includes("not imported"), hit.message);
    // The message names the head, so the span underlines `vec` alone.
    const source = 'import "geom/vec";\nfn main() -> i32 {\n  let c = vec.Color.Red;\n  let n = match c {\n    vec.Red => 1,\n  };\n  0\n}';
    const headAt = source.indexOf("vec.Red");
    assert.deepEqual([hit.start, hit.end], [headAt, headAt + "vec".length]);
  });

  it("with no enum carrying the variant, the shape is the cure", () => {
    expectProjectExact(
      "fn main() -> i32 {\n  let c = vec.Color.Red;\n  let n = match c {\n    vec.Purple => 1,\n  };\n  0\n}",
      "'vec' is a module, not an enum: the path names the enum too — 'vec.Enum.Variant'",
      "E0216",
    );
  });

  it("a pattern naming a missing enum under the module names the module's lack", () => {
    expectProjectExact(
      "fn main() -> i32 {\n  let c = vec.Color.Red;\n  let n = match c {\n    vec.Wrong.Red => 1,\n    _ => 0,\n  };\n  0\n}",
      "module 'vec' has no enum 'Wrong'",
      "E0216",
    );
  });

  it("a struct literal through a module names the module and the missing struct", () => {
    expectProjectExact(
      'fn main() -> i32 { let p = vec.Wrong { name: "n", qty: 1 }; 0 }',
      "module 'vec' has no struct 'Wrong'",
      "E0208",
    );
    expectProjectExact(
      'fn main() -> i32 { let p = vec.Itemm { name: "n", qty: 1 }; 0 }',
      "module 'vec' has no struct 'Itemm' — did you mean 'vec.Item'?",
      "E0208",
    );
    expectProjectExact('fn main() -> i32 { let p = vec { name: "n" }; 0 }', "'vec' is a module, not a struct", "E0208");
  });

  it("a short tail nothing sits one edit from earns no module did-you-mean", () => {
    // The make/main bar, through the module pool: 'make' is three edits from
    // the module's 'Main' and four from 'Item' — no one-edit neighbor, so the
    // message stays plain.
    expectProjectExact("fn main() -> i32 { let p = vec.make { id: 1 }; 0 }", "module 'vec' has no struct 'make'", "E0208");
    const hit = expectProjectExact("fn main() -> i32 { let p = vec.make { id: 1 }; 0 }", "module 'vec' has no struct 'make'", "E0208");
    assert.ok(!hit.message.includes("did you mean"), hit.message);
  });

  it("a head nothing answers for keeps the plain wording, in a project too", () => {
    expectProjectExact("fn main() -> i32 { let x: nosuch.Point = 1; 0 }", "unknown type 'nosuch.Point'", "E0208");
    expectProjectExact("fn main() -> i32 { let p = nosuch.Wrong { x: 1 }; 0 }", "unknown struct 'nosuch.Wrong'", "E0208");
  });

  it("a head that is a declared value of another kind says what the name is", () => {
    // Single-file shapes: the qualifier is a struct, a trait or an enum —
    // each says so instead of carrying an unknown-kind name.
    expectExact(
      "struct Point { x: i32 }\nfn main() -> i32 { let e = Point.A; 0 }",
      "'Point' is a struct, not an enum: '.' names an enum's variants, like 'Result.Ok'",
      "E0208",
    );
    expectExact(
      "trait Draw { fn draw(self); }\nfn main() -> i32 { let e = Draw.X; 0 }",
      "'Draw' is a trait, not an enum: '.' names an enum's variants, like 'Result.Ok'",
      "E0208",
    );
    expectExact(
      "enum Color { Red }\nfn main() -> i32 { let c = Color { x: 1 }; 0 }",
      "'Color' is an enum, not a struct",
      "E0208",
    );
  });
});

describe("corpus: the structured diagnostic fields", () => {
  it("a let-annotation mismatch notes the annotation as the mismatch's cause", () => {
    const result = compile('fn main() -> i32 { let x: i32 = "s"; 0 }');
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["initializing 'x'"]);
    assert.equal(hit.code, "E0208");
    assert.ok(hit.notes !== undefined && hit.notes.length === 1, JSON.stringify(hit.notes));
    const note = hit.notes[0]!;
    assert.equal(note.message, "expected 'i32' because of this annotation");
    // The note points at the written annotation ('i32' after the colon),
    // not at the initializer the error sits on.
    const source = 'fn main() -> i32 { let x: i32 = "s"; 0 }';
    assert.equal(source.slice(note.start, note.end), "i32");
  });

  it("a use of a dropped pattern binding notes where the binding should have happened", () => {
    const result = compile("fn main() -> i32 { let (v, w) = 5; return v; }");
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["did not bind 'v'"]);
    assert.equal(hit.code, "E0208");
    assert.equal(hit.downstream, true, "the use is marked downstream of the pattern failure");
    assert.ok(hit.notes !== undefined && hit.notes.length === 1, JSON.stringify(hit.notes));
    const note = hit.notes[0]!;
    assert.equal(note.message, "this is where 'v' should have been bound");
    const source = "fn main() -> i32 { let (v, w) = 5; return v; }";
    assert.equal(source.slice(note.start, note.end), "(v, w)");
  });

  it("a typo one edit from a real name carries the structured suggestion", () => {
    const result = compile("fn main() -> i32 {\n  let count = 0;\n  coutn\n}");
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["undefined variable 'coutn'"]);
    assert.ok(hit.message.includes("did you mean 'count'"), hit.message);
    assert.equal(hit.suggestion, "count");
    assert.deepEqual(hit.data, { fix: "rename", name: "coutn" });
  });

  it("the typed-call refusal carries the remove-type-args fix family", () => {
    const result = compile("fn f(a: i32) -> i32 { a }\nfn main() -> i32 { f[i32](1) }");
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["takes no explicit type arguments"]);
    assert.equal(hit.code, "E0227");
    assert.deepEqual(hit.data, { fix: "remove-type-args" });
  });

  it("the singular qualified-call hint carries the rewrite's callee as data", () => {
    // The receiver's type cannot be the free function's first parameter, so
    // the dot call refuses and the singular hint names the qualified call.
    const result = checkProject(
      'import "util";\nfn main() -> i32 { let n = 10; return n.substring(1); }',
      {
        path: "/proj/src/main.rho",
        resolve: (candidate: string) =>
          ({
            "util.rho":
              "pub fn substring(s: string, start: i32, end: i32) -> string { return s; }",
          })[candidate] ?? null,
      },
    );
    const hit = result.diagnostics.find((d) => d.message.includes("is a free function of an imported unit"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.deepEqual(hit.data, { fix: "qualified-call", callee: "util.substring", receiver: "n", method: "substring" });
  });

  it("the #[export]-on-a-non-pub-item refusal carries the make-pub fix family", () => {
    const result = compile("#[export]\nstruct Helper { n: i32 }\nfn main() -> i32 { 0 }");
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["carries #[export] but is not pub"]);
    assert.equal(hit.code, "E0302");
    assert.deepEqual(hit.data, { fix: "make-pub", name: "Helper", kind: "type" });
  });

  it("formatDiagnostic renders notes, the suggestion and help in the rustc shape", () => {
    const source = 'fn main() -> i32 { let x: i32 = "s"; 0 }';
    const result = compile(source);
    const hit = findDiag(result.diagnostics, ["initializing 'x'"]);
    const rendered = formatDiagnostic(source, hit, "main.rho");
    // The main header keeps the problem-matcher shape; only it carries it.
    assert.match(rendered, /^main\.rho:\d+:\d+: error\[E0208\]: initializing 'x'/);
    // The note is its own labeled snippet under the main one.
    assert.match(rendered, /note: expected 'i32' because of this annotation/);
    assert.match(rendered, /\|\s+\^\^\^/);
    // The note line never restates the file:line:col header, so a matcher
    // keyed on that shape cannot misread a note as a second diagnostic.
    for (const line of rendered.split("\n")) {
      if (line.startsWith("note:") || line.startsWith("help:")) {
        assert.ok(!/^\S+:\d+:\d+:/.test(line), `a note/help line restated a location: ${line}`);
      }
    }
  });

  it("a parser refusal carries its help footer and the CLI shape prints it", () => {
    // The reserved-word pin (`await`, whose construct is in the language;
    // `derive` carries the pin): the
    // refusal names the word's future construct, and the rendered CLI shape
    // carries the help line.
    const source = "fn main() -> i32 { let derive = 1; return 0; }";
    const result = check(source);
    assert.equal(result.ok, false);
    const hit = result.diagnostics[0]!;
    assert.equal(hit.code, "E0100");
    assert.ok(hit.message.startsWith("'derive' is a reserved word"), hit.message);
    assert.ok(hit.help !== undefined && hit.help.includes("'#[derive]'"), hit.help);
    const rendered = formatDiagnostic(source, hit, "main.rho");
    assert.match(rendered, /help: /);
  });

  it("the E0318 refusal carries the features-list help footer", () => {
    const source =
      "fn main() -> i32 { let mut a: Array[f32] = Array.new(); a.push(1.0); let v = a.loadF32x4(0); 0 }";
    const result = check(source, { build: { features: [] } });
    assert.equal(result.ok, false);
    const hit = findDiag(result.diagnostics, ["'simd' feature is off"]);
    assert.equal(hit.code, "E0318");
    assert.ok(hit.help !== undefined && hit.help.includes("rho.toml"), hit.help);
  });
});
