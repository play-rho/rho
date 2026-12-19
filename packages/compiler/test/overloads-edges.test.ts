import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, instantiateRho, readRhoAbi, type ProjectOptions } from "../src/index.js";

/**
 * Negative and edge sweep for function overloads, beyond the pins in
 * overloads.test.ts: the arity-then-exact-types precedence demonstrated
 * where the two orders disagree, the per-candidate re-inference boundary
 * (unsuffixed numbers re-infer to NUMBERS only, never to string), the
 * "arguments checked exactly once" law observed both statically (one
 * diagnostic per argument error) and dynamically (RC churn through a
 * two-candidate set ends leak-free with an exact checksum), and the
 * diagnostics' full candidate lists.
 */

async function runMain(source: string, expected: number | bigint): Promise<void> {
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
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
}

function expectCheckerError(
  source: string,
  message: string,
  code = "E0200",
): void {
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

describe("overload precedence: arity first, then exact types", () => {
  it("a one-argument call resolves onto the arity-1 member even when a 2-arg member could take the literal", async () => {
    // The discriminator: if the literal were re-inferred BEFORE the arity
    // filter, `f(1)` would match `f(i32, i32)`'s first parameter and the
    // call would be ambiguous. Arity first leaves exactly one candidate.
    await runMain(
      `fn f(a: i32, b: i32) -> i32 { 10 }
      fn f(a: i64) -> i32 { 20 }
      fn main() -> i32 {
        return f(1);
      }`,
      20,
    );
  });

  it("the mirror shape: the arity-2 member wins the 2-argument call", async () => {
    await runMain(
      `fn f(a: i64) -> i32 { 20 }
      fn f(a: i32, b: i32) -> i32 { 10 }
      fn main() -> i32 {
        return f(1, 2);
      }`,
      10,
    );
  });

  it("unsuffixed numbers re-infer to numeric candidates only, never to string", () => {
    // The re-inference law has a hard boundary: an unsuffixed literal does
    // not become a string for a candidate that wants one.
    expectCheckerError(
      `fn f(a: i32) -> i32 { 1 }
      fn f(a: string, b: string) -> i32 { 2 }
      fn main() -> i32 { f(1, 2) }`,
      "argument 1 of 'f': expected 'string', found 'i32'",
    );
  });

  it("an empty array re-infers under the unique candidate's element type", async () => {
    // `[]` has no element type of its own; with one candidate at the call's
    // arity, its parameter type drives the literal.
    await runMain(
      `fn take(xs: Array[i64]) -> i32 {
        let mut s = 0;
        for v in xs { s += v as i32; }
        return s;
      }
      fn take(s: string) -> i32 { 100 }
      fn main() -> i32 {
        return take([]) + take([1i64, 2i64]);
      }`,
      3,
    );
  });

  it("a no-match call lists every candidate, in declaration order", () => {
    expectCheckerError(
      `fn f(a: i32) -> i32 { 1 }
      fn f(a: string) -> i32 { 2 }
      fn f(a: bool) -> i32 { 3 }
      fn main() -> i32 { f(1.5) }`,
      "no overload of 'f' matches the argument types (f64); declared as 'f(i32) -> i32', 'f(string) -> i32', 'f(bool) -> i32'", "E0205",
    );
  });

  it("an arity miss lists the candidates after the count is named", () => {
    expectCheckerError(
      `fn f(a: i32) -> i32 { 1 }
      fn f(a: string, b: string) -> i32 { 2 }
      fn main() -> i32 { f(1, 2, 3) }`,
      "no overload of 'f' takes 3 argument(s); declared as 'f(i32) -> i32', 'f(string, string) -> i32'", "E0205",
    );
  });

  it("resolution inside a loop body re-resolves per iteration shape, one callee total", async () => {
    await runMain(
      `fn g(a: i32) -> i32 { a }
      fn g(a: Array[i32]) -> i32 { a.len() }
      fn main() -> i32 {
        let mut t = 0;
        let mut i = 0;
        while i < 50 {
          t += g(i);
          t += g([i]);
          i += 1;
        }
        return t;
      }`,
      (49 * 50) / 2 + 50,
    );
  });
});

describe("overloads: arguments checked exactly once", () => {
  it("an argument's own error is reported once, not once per candidate", () => {
    const result = check(
      `fn f(a: i32) -> i32 { 1 }
      fn f(a: string) -> i32 { 2 }
      fn main() -> i32 { f(zz) }`,
    );
    assert.equal(result.ok, false);
    const undefinedHits = result.diagnostics.filter((d) =>
      d.message.includes("undefined variable 'zz'"),
    );
    assert.equal(
      undefinedHits.length,
      1,
      `one diagnostic for the argument: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("an allocating argument rides one ownership path through a two-candidate set", async () => {
    // The RC law: every argument is checked exactly once, so the ownership
    // planner sees ONE callee per call site. A double-check would plan a
    // second release of the freshly built string/array; the free-list
    // corruption shows up as a wrong checksum or a nonzero live count, both
    // asserted here.
    await runMain(
      `fn f(a: string) -> i32 { str_len(a) }
      fn f(a: Array[i32]) -> i32 { a.len() }
      fn main() -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < 500 {
          let s = "iter " + "x";
          total += f(s);
          let arr: Array[i32] = [i, i + 1];
          total += f(arr);
          i += 1;
        }
        return total;
      }`,
      3000 + 1000,
    );
  });

  it("an argument consumed by the call (last-use move) works through an overload set", async () => {
    // The freshly-built string's ONLY use is the argument: the planner may
    // move it into the callee. The checksum proves the move read real bytes.
    await runMain(
      `fn f(a: string) -> i32 { str_len(a) }
      fn f(a: bool) -> i32 { 1000 }
      fn main() -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < 300 {
          total += f("part-" + "x");
          i += 1;
        }
        return total;
      }`,
      1800,
    );
  });

  it("an ambiguous call's literal argument is not double-reported either", () => {
    // Ambiguity is one diagnostic about the call; the argument literal
    // inside it never produces its own diagnostics.
    const result = check(
      `fn f(a: i32) -> i32 { 1 }
      fn f(a: i64) -> i32 { 2 }
      fn main() -> i32 { f(1) }`,
    );
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(result.diagnostics[0]!.message.includes("is ambiguous between"));
  });
});

describe("overloads: boundaries on imported and project surfaces", () => {
  it("a pub overload in an IMPORTED module stays legal — pub is inert there", async () => {
    // `pub` marks an export of the compiled module; in a merged project only
    // the ROOT file's pub fns cross the ABI, so an imported module's `pub`
    // is surface notation only and its names carry the `lib::` prefix. A set
    // there is an ordinary private set: resolved per call site, exported to
    // nobody. (The root file's own pub overload is still E0201 — pinned
    // right below.)
    const project = compileProject(
      'import "lib.rho";\nfn main() -> i32 { return lib::mix(1i32) + lib::mix("ab") * 10; }',
      {
        resolve: files({
          "lib.rho": "pub fn mix(a: i32) -> i32 { a + 1 }\npub fn mix(a: string) -> i32 { str_len(a) }\n",
        }),
      },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.ok(project.result.wasm, "expected wasm output");
    const instance = await instantiateRho(project.result.wasm.slice());
    const main = instance.exports["main"] as () => number;
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(main(), 22);
    assert.equal(live(), 0);
    // The set's members never reach the module ABI: the section's export
    // list carries no `mix`.
    const abi = readRhoAbi(project.result.wasm);
    assert.ok(abi !== undefined, "expected an rho_abi section");
    assert.ok(
      !abi.exports.some((e) => e.name === "mix"),
      `no mix export: ${JSON.stringify(abi.exports.map((e) => e.name))}`,
    );
  });

  it("the ROOT file's own pub overload is still E0201 in a project", () => {
    const project = compileProject(
      "pub fn mix(a: i32) -> i32 { a }\nfn mix(a: string) -> i32 { 1 }\nfn main() -> i32 { return mix(1); }",
      { resolve: files({}) },
    );
    assert.equal(project.result.ok, false);
    assert.ok(
      project.result.diagnostics.some(
        (d) => d.code === "E0201" && d.message.includes("cannot join an overload set"),
      ),
      JSON.stringify(project.result.diagnostics),
    );
  });

  it("a private overload set in an imported module resolves through qualified calls", async () => {
    // The set itself is fine inside lib.rho; the import boundary sees only
    // the pub member.
    const project = compileProject(
      'import "lib.rho";\nfn main() -> i32 { return lib::mix(1i32); }',
      {
        resolve: files({
          "lib.rho":
            "pub fn mix(a: i32) -> i32 { inner(a) }\nfn inner(a: i32) -> i32 { a + 7 }\nfn inner(a: string) -> i32 { 0 }\n",
        }),
      },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.ok(project.result.wasm, "expected wasm output");
    const instance = await instantiateRho(project.result.wasm.slice());
    const main = instance.exports["main"] as () => number;
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(main(), 8);
    assert.equal(live(), 0);
  });

  it("overload resolution does not reach into dependency-less bare imports for extra members", () => {
    // An overload set must live entirely in one module: a same-named fn in
    // the importing file does not extend lib's set, and lib's member is not
    // callable bare-named.
    const project = compileProject(
      'import "lib.rho";\nfn mix(a: i32) -> i32 { a * 100 }\nfn main() -> i32 { return mix(2) + lib::mix(3); }',
      {
        resolve: files({
          "lib.rho": "pub fn mix(a: i32) -> i32 { a + 1 }\n",
        }),
      },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
  });
});

describe("overloads inside a generic function body", () => {
  it("a T-typed argument resolves per monomorphized instance — two instances pick different members, no cache bleed", async () => {
    // The generic body calls an overload set through a parameter whose type
    // mentions T. Each monomorphized instance checks its OWN deep clone of the
    // body, so the recorded per-CallExpr winner is per instance: drive(7)
    // must reach the i32 member and drive([..]) the array member — a winner
    // recorded on a shared node would make both call sites emit one member.
    await runMain(
      `fn width(x: i32) -> i32 { x }
      fn width(x: Array[i32]) -> i32 { x.len() * 100 }
      fn drive[T](v: T) -> i32 { width(v) }
      fn main() -> i32 {
        return drive(7) + drive([1, 2, 3]) + drive(2);
      }`,
      7 + 300 + 2,
    );
  });

  it("an instance whose bound type no member accepts is rejected at that instance", () => {
    // The body is only checked per instantiation, so the error points at the
    // call inside the instance with the CONCRETE bound type spelled out.
    expectCheckerError(
      `fn width(x: i32) -> i32 { x }
      fn width(x: Array[i32]) -> i32 { x.len() * 100 }
      fn drive[T](v: T) -> i32 { width(v) }
      fn main() -> i32 { return drive(true); }`,
      "no overload of 'width' matches the argument types (bool); declared as 'width(i32) -> i32', 'width(Array[i32]) -> i32'", "E0205",
    );
  });

  it("a string instance through the same body works (call order does not fix one winner)", async () => {
    // A third type through the same generic body, checked after the i32
    // instance: if winners leaked across clones by callee name, the string
    // call would emit the i32 member and read garbage.
    await runMain(
      `fn width(x: i32) -> i32 { x + 1 }
      fn width(x: string) -> i32 { x.len() }
      fn drive[T](v: T) -> i32 { width(v) }
      fn main() -> i32 {
        let a = drive(9);
        let s = "abcd" + "ef";
        return a * 100 + drive(s);
      }`,
      1006,
    );
  });
});

describe("overloads: boundary diagnostics keep their pointed shape", () => {
  it("the generic boundary fires whichever declaration comes second", () => {
    expectCheckerError(
      "fn j(a: i32) -> i32 { a }\nfn j[T](x: T) -> T { x }\nfn main() -> i32 { 0 }",
      "cannot overload a generic function: 'j' takes type parameters and compiles one specialized copy per call site, so its name must stay unique", "E0205",
    );
  });

  it("an extern boundary names the extern, not the fn", () => {
    expectCheckerError(
      'extern "env" fn probe(a: string) -> i32;\nfn probe(a: i32) -> i32 { a }\nfn main() -> i32 { 0 }',
      "function 'probe' cannot overload 'extern probe': an extern imports a single fixed host function and cannot join an overload set", "E0205",
    );
  });

  it("the identical-signature redefinition shows parameter types, not names", () => {
    // Only the parameter NAMES differ: the set reads them as identical.
    expectCheckerError(
      "fn f(value: i32) -> i32 { value }\nfn f(other: i32) -> i32 { other }\nfn main() -> i32 { 0 }",
      "function 'f' is already defined with the same parameter types (i32) -> i32; an overload must differ in arity or parameter types", "E0205",
    );
  });

  it("an overloaded name stays a call target only — passing it bare is the pick error", () => {
    expectCheckerError(
      "fn f(a: i32) -> i32 { a }\nfn f(a: f64) -> i32 { 1 }\nfn main() -> i32 { let g = f; return 0; }",
      "function 'f' is overloaded ('f(i32) -> i32', 'f(f64) -> i32'); a bare function name cannot pick one — call 'f' with arguments so a member resolves", "E0205",
    );
  });
});
