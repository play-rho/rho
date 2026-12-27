import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  check,
  compile,
  compileProject,
  formatResult,
  generateDeclarations,
  instantiateRho,
  type ProjectOptions,
} from "../src/index.js";

/**
 * User-function overloads: several `fn` declarations sharing one name inside
 * a module form an overload set, resolved per call site by argument count
 * first, then exact parameter types (rho has no implicit conversions). The
 * laws pinned here: per-candidate literal inference, the pointed rejections
 * (generic mix, extern mix, method overloads, identical signatures, pub
 * members), the bare-name-as-value refusal, and the ABI safety boundary —
 * an internal set leaves `rho build --dts` byte-identical and a pub set is
 * rejected before any tool sees it.
 */

async function runMain(
  source: string,
  expected: number | bigint,
): Promise<number> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(BigInt(value), BigInt(expected));
  assert.equal(live(), 0, "program must end with zero live objects");
  return 0;
}

function expectCheckerError(source: string, message: string, code = "E0207"): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code);
}

function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => map[path.replace(/^\.\//, "")] ?? null;
}

describe("overload resolution", () => {
  it("resolves by argument count first", async () => {
    await runMain(
      `
      fn f(a: i32) -> i32 { a + 1 }
      fn f(a: i32, b: i32) -> i32 { a * 10 + b }
      fn f(a: i32, b: i32, c: i32) -> i32 { a * 100 + b * 10 + c }
      fn main() -> i32 {
        return f(1) + f(2, 3) + f(4, 5, 6);
      }
    `,
      2 + 23 + 456,
    );
  });

  it("resolves by exact parameter types, no conversions", async () => {
    await runMain(
      `
      fn shape(a: i32) -> i32 { a + 100 }
      fn shape(a: string) -> i32 { a.len() as i32 + 200 }
      fn shape(a: f64) -> i32 { 300 }
      fn main() -> i32 {
        return shape(1i32) + shape("ab") + shape(2.0);
      }
    `,
      101 + 202 + 300,
    );
  });

  it("resolves a three-way set on typed arguments", async () => {
    await runMain(
      `
      fn tag(a: i32) -> i32 { 1 }
      fn tag(a: i64) -> i32 { 2 }
      fn tag(a: bool) -> i32 { 3 }
      fn tag(a: Array[i64]) -> i32 { 4 }
      fn main() -> i32 {
        let x: i64 = 9;
        return tag(1i32) + tag(x) + tag(true) + tag([1i64, 2i64]);
      }
    `,
      1 + 2 + 3 + 4,
    );
  });

  it("infers a type-less literal per candidate", async () => {
    // [1, 2] has no type written: only the Array[i32] candidate can drive it
    // (the Array[string] candidate cannot), so it resolves — and the call
    // lands on the member whose parameter type the literal re-infers under.
    await runMain(
      `
      fn g(a: Array[i32]) -> i32 { 10 }
      fn g(a: Array[string]) -> i32 { 20 }
      fn main() -> i32 {
        return g([1, 2]) + g(["a"]) + g([3, 4, 5]);
      }
    `,
      10 + 20 + 10,
    );
  });

  it("adapts a collection literal's element type to the winning member", async () => {
    // Only one candidate has the call's arity, so the literal re-infers its
    // element type from the parameter: [1, 2] rides Array[i64]'s pushes.
    await runMain(
      `
      fn sum64(items: Array[i64]) -> i64 {
        let mut s: i64 = 0;
        for v in items { s += v; }
        return s;
      }
      fn main() -> i64 {
        return sum64([1, 2, 3]);
      }
    `,
      6,
    );
  });

  it("discriminates a map literal from a set literal on the same set", async () => {
    await runMain(
      `
      fn take(m: Map[string, i64]) -> i32 {
        let mut s: i32 = 0;
        for (k, v) in m { s += v as i32; }
        return s;
      }
      fn take(s: Set[i64]) -> i32 {
        let mut n = 0;
        for v in s { n += v as i32; }
        return n;
      }
      fn main() -> i32 {
        let m = take({"a": 10i64, "b": 20i64});
        let s = take({30i64, 40i64});
        return m + s;
      }
    `,
      100,
    );
  });

  it("re-infers a type-less array literal under a unique candidate's element type", async () => {
    // The literal's context-free element type is i32 (an unsuffixed literal
    // defaults there); only the Array[i64] candidate can take it (the
    // string member refuses), so the call proves the winner's element type
    // drove the literal — the elements re-infer to i64 and a value past
    // i32's range reads back unwrapped.
    await runMain(
      `
      fn weigh(a: Array[i64]) -> i64 {
        let mut s: i64 = 0;
        for v in a { s += v; }
        return s;
      }
      fn weigh(a: string) -> i64 { a.len() as i64 }
      fn main() -> i64 {
        return weigh([7, 1]) + 3000000000i64;
      }
    `,
      3000000008,
    );
  });

  it("accepts a deferred-init binding as an overload argument", async () => {
    await runMain(
      `
      fn f(a: i32) -> i32 { a + 1 }
      fn f(a: i64) -> i32 { a as i32 + 2 }
      fn main() -> i32 {
        let x: i64;
        x = 10;
        let y: i32;
        y = 20;
        return f(x) + f(y);
      }
    `,
      12 + 21,
    );
  });

  it("accepts None against an Option parameter when another candidate cannot take it", async () => {
    await runMain(
      `
      fn h(o: Option[i64]) -> i32 { 1 }
      fn h(s: string) -> i32 { 2 }
      fn main() -> i32 {
        return h(None) + h("x");
      }
    `,
      3,
    );
  });

  it("an overload set works across a module boundary, called qualified", async () => {
    const project = compileProject(
      'import "lib";\nfn main() -> i32 { return lib.mix(1i32) + lib.mix("zz"); }',
      {
        resolve: files({
          "lib.rho":
            "pub fn mix(a: i32) -> i32 { a + 1000 }\npub fn mix(a: string) -> i32 { a.len() as i32 + 2000 }\n",
        }),
      },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
  });

  it("an unsuffixed literal matching two numeric candidates is ambiguous", () => {
    expectCheckerError(
      "fn f(a: i32) -> i32 { a }\nfn f(a: i64) -> i32 { a as i32 }\nfn main() -> i32 { f(1) }",
      "call to 'f' is ambiguous between 'f(i32) -> i32' and 'f(i64) -> i32'; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches", "E0224",
    );
  });

  it("an empty literal fitting two candidates is ambiguous", () => {
    expectCheckerError(
      "fn f(a: Array[i32]) -> i32 { 1 }\nfn f(a: Array[i64]) -> i32 { 2 }\nfn main() -> i32 { f([]) }",
      "call to 'f' is ambiguous between 'f(Array[i32]) -> i32' and 'f(Array[i64]) -> i32'; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches", "E0224",
    );
  });

  it("an arity mismatch names the declared signatures", () => {
    expectCheckerError(
      "fn f(a: i32) -> i32 { a }\nfn f(a: string) -> i32 { 1 }\nfn main() -> i32 { f(1, 2, 3) }",
      "no overload of 'f' takes 3 argument(s); declared as 'f(i32) -> i32', 'f(string) -> i32'", "E0224",
    );
  });

  it("a no-match call names the argument types and the candidates", () => {
    expectCheckerError(
      "fn f(a: i32) -> i32 { a }\nfn f(a: string) -> i32 { 1 }\nfn main() -> i32 { f(true) }",
      "no overload of 'f' matches the argument types (bool); declared as 'f(i32) -> i32', 'f(string) -> i32'", "E0224",
    );
  });

  it("a bare overloaded name cannot become a function value", () => {
    expectCheckerError(
      "fn f(a: i32) -> i32 { a }\nfn f(a: string) -> i32 { 1 }\nfn main() -> i32 { let g = f; return g(2); }",
      "function 'f' is overloaded ('f(i32) -> i32', 'f(string) -> i32'); a bare function name cannot pick one — call 'f' with arguments so a member resolves", "E0224",
    );
  });

  it("an overload set may not mix with a generic function", () => {
    expectCheckerError(
      "fn j[T](x: T) -> T { x }\nfn j(a: i32) -> i32 { a }\nfn main() -> i32 { 0 }",
      "cannot overload a generic function: 'j' takes type parameters and compiles one specialized copy per call site, so its name must stay unique", "E0224",
    );
    expectCheckerError(
      "fn j(a: i32) -> i32 { a }\nfn j[T](x: T) -> T { x }\nfn main() -> i32 { 0 }",
      "cannot overload a generic function: 'j' takes type parameters and compiles one specialized copy per call site, so its name must stay unique", "E0224",
    );
  });

  it("an extern declaration cannot join an overload set, either direction", () => {
    expectCheckerError(
      'fn probe(a: i32) -> i32 { a }\nextern "env" fn probe(a: string) -> i32;\nfn main() -> i32 { 0 }',
      "extern 'probe' cannot join an overload set: an extern imports a single fixed host function, so same-named functions cannot overload it", "E0224",
    );
    expectCheckerError(
      'extern "env" fn probe(a: string) -> i32;\nfn probe(a: i32) -> i32 { a }\nfn main() -> i32 { 0 }',
      "function 'probe' cannot overload 'extern probe': an extern imports a single fixed host function and cannot join an overload set", "E0224",
    );
  });

  it("impl methods are not overloadable", () => {
    expectCheckerError(
      "struct V { x: i32 }\nimpl V { fn a(self) -> i32 { self.x } fn a(self, b: i32) -> i32 { b } }\nfn main() -> i32 { 0 }",
      "method 'a' is already defined on 'V'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type", "E0230",
    );
  });

  it("two declarations with identical signatures are a redefinition", () => {
    expectCheckerError(
      "fn f(a: i32) -> i32 { a }\nfn f(a: i32) -> i32 { a }\nfn main() -> i32 { 0 }",
      "function 'f' is already defined with the same parameter types (i32) -> i32; an overload must differ in arity or parameter types", "E0224",
    );
    // The return type cannot distinguish members: resolution looks only at
    // the arguments, so the same parameter list is one declaration again.
    expectCheckerError(
      'fn f(a: i32) -> i32 { a }\nfn f(a: i32) -> string { "x" }\nfn main() -> i32 { 0 }',
      "function 'f' is already defined with the same parameter types (i32) -> string; an overload must differ in arity or parameter types", "E0224",
    );
  });

  it("a pub fn never joins an overload set: one export per ABI name", () => {
    expectCheckerError(
      "pub fn f(a: i32) -> i32 { a }\nfn f(a: string) -> i32 { 1 }\nfn main() -> i32 { 0 }",
      "exported function 'f' cannot join an overload set: an export is one name in the module ABI — the rho_abi section, the generated .d.ts and rho doc each carry one signature per export — so pub fn names must stay unique; overload private helpers instead",
      "E0236",
    );
    expectCheckerError(
      "pub fn f(a: i32) -> i32 { a }\npub fn f(a: string) -> i32 { 1 }\nfn main() -> i32 { 0 }",
      "exported function 'f' cannot join an overload set: an export is one name in the module ABI — the rho_abi section, the generated .d.ts and rho doc each carry one signature per export — so pub fn names must stay unique; overload private helpers instead",
      "E0236",
    );
  });

  it("a member with an unknown-type parameter joins instead of reading as identical", () => {
    // The unknown type already reports its own error; typesEqual's poison law
    // must not turn the differing second declaration into a redefinition.
    const result = check("fn f(a: Nope) -> i32 { 0 }\nfn f(a: i32) -> i32 { 0 }\nfn main() -> i32 { 0 }");
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message === "unknown type 'Nope'"),
      JSON.stringify(result.diagnostics),
    );
    assert.ok(
      !result.diagnostics.some((d) => d.message.includes("already defined with the same parameter types")),
      JSON.stringify(result.diagnostics),
    );
  });

  it("two mains are a redefinition, not an overload set", () => {
    expectCheckerError(
      "fn main() -> i32 { 0 }\nfn main() -> i32 { 1 }",
      "function 'main' is already defined with the same parameter types () -> i32; an overload must differ in arity or parameter types", "E0224",
    );
  });

  it("formats an overload file without losing anything, idempotently", () => {
    const source = [
      "fn f(a: i32) -> i32 {",
      "  a + 1",
      "}",
      "",
      "fn f(a: string) -> i32 {",
      "  a.len() as i32",
      "}",
      "",
      "fn main() -> i32 {",
      "  f(1) + f(\"ab\")",
      "}",
    ];
    const formatted = formatResult(source.join("\n"));
    assert.deepEqual(formatted.diagnostics, []);
    assert.equal(formatted.unplacedComments, 0);
    assert.equal(formatted.text, source.join("\n") + "\n");
    assert.equal(formatResult(formatted.text).text, formatted.text);
  });

  it("CheckResult.overloads carries every member's signature, in declaration order", () => {
    // The editor surface reads this map (hover lists one signature per
    // member, completions list the arities); the pin keeps the exported
    // shape honest — member order, plain set name as the key, no entry for
    // singly-declared names, and every member's params spelled out.
    const result = check([
      "fn f(a: i32) -> i32 { a }",
      "fn f(a: i32, b: i32) -> i32 { a }",
      "fn f(s: string) -> i32 { 0 }",
      "fn g() -> i32 { 0 }",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const set = result.overloads.get("f");
    assert.ok(set !== undefined, "the overload set is exported under its plain name");
    assert.deepEqual(set.map((sig) => sig.params.length), [1, 2, 1], "declaration order");
    assert.deepEqual(
      set.map((sig) => sig.params.map((p) => p.type.kind === "prim" ? p.type.name : "<other>").join(",")),
      ["i32", "i32,i32", "string"],
    );
    assert.equal(result.overloads.has("g"), false, "a singly-declared name has no entry");
    assert.equal(result.overloads.has("main"), false);
    // The plain name still carries the first member in `functions`; later
    // members register under their mangled names.
    assert.equal(result.functions.get("f")?.params.length, 1);
    assert.ok(result.functions.has("f$string"), "the later member's mangled registration");
  });
});

describe("overloads and the ABI tools", () => {
  it("an internal overload set leaves the generated .d.ts unchanged", () => {
    // The declarations are a pure function of the module's export surface;
    // the set's members are internal, so the text is exactly what the same
    // program without overloads carries.
    const withOverload = [
      "pub fn enc(v: i32) -> i32 {",
      "  inner(v)",
      "}",
      "",
      "fn inner(v: i32) -> i32 {",
      "  v + 1",
      "}",
      "",
      "fn inner(v: string) -> i32 {",
      "  v.len() as i32",
      "}",
      "",
      "fn main() -> i32 {",
      "  enc(1) + inner(\"a\")",
      "}",
    ].join("\n");
    const result = compile(withOverload);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.wasm);
    const generated = generateDeclarations(result.wasm, { moduleName: "demo" });
    assert.ok(generated !== undefined, "expected declarations");
    assert.equal(
      generated.text,
      [
        "// Generated by rho from the module's rho_abi section — do not edit.",
        `// rho ABI ${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}.`,
        "// Non-scalar values cross as one number — the heap object's pointer (length in the header at +12): implement the rho_abi_alloc/rho_abi_free protocol to call them, or use the rho build --web glue, which implements it and spells the JS rows.",
        "// A `?` parameter is optional in the rho source (its '= expr' default fills rho call sites): the wasm export still takes every slot — pass all of them, or call through the rho build --web glue, which fills an omitted argument with the default.",
        "// Module: demo.",
        "// This file's type names (DemoRhoImports) carry the module's name as a prefix: two modules' generated files import into one TypeScript source without identifier collisions — alias the function imports per module.",
        "",
        "export declare function enc(v: number): number;",
        "",
      ].join("\n"),
      `unexpected d.ts: ${JSON.stringify(generated.text)}`,
    );
  });

  it("a pub overload is rejected before the tools can see ambiguity", () => {
    // The rejection is a compile error: no module bytes, so neither the
    // declaration generator nor rho doc ever runs on a set.
    const result = check("pub fn f(a: i32) -> i32 { a }\nfn f(a: string) -> i32 { 1 }");
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.code === "E0236"));
  });
});
