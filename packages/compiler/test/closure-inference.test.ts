/**
 * Light closures at call sites whose fn type the checker names: the
 * builtin enum methods (`map`/`mapErr`/`andThen` — the parameter comes from
 * the payload or error type, the return from the body) and generic call sites
 * (the declared fn parameter's scheme with the call's bindings substituted —
 * `iter.map`'s `(T) -> U` reads `(i32) -> ?`, and the closure's body is what
 * binds U). Before this the expected type reached light closures only from an
 * annotated let, a return position or a concrete fn-typed parameter, and all
 * of these refused with the inference-family wall (then E0225, now the
 * closure-inference family's own E0228).
 *
 * The honest walls stay exactly where inference genuinely cannot decide: a
 * parameter type no argument binds (the identity bodies at a generic call),
 * and every place with no fn type at all whose body pins nothing keep the
 * pointed wall, E0228. Where no fn type is known the body now speaks: the
 * untyped-closure inference derives each bare parameter from the body's own
 * uses — a typed operand beside it, the parameter as a method-call receiver
 * over the concrete builtin surfaces in the table's order, the tail's own
 * type for the return — and its law's own pins close this file.
 *
 * The std programs run against the toolchain's real std units (parse, iter,
 * sort) through the project driver, so a run-pin is the shipped library's
 * answer, not a trimmed copy. The overload-call sites live here too: a light
 * closure at a multi-candidate call defers its check and reads its parameter
 * types from the member the other arguments pick.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, compile, compileProject, instantiateRho } from "../src/index.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

/** Compile+run a single-file program, asserting `main`'s result and no leaks. */
async function runMain(source: string): Promise<number | bigint> {
  const result = compile(source, { path: "/proj/src/main.rho" });
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const value = (instance.exports["main"] as () => number | bigint)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "every heap object must be released");
  return value;
}

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

/**
 * Serve the toolchain's real std units under the `std` dependency root
 * through the module law's answer — a directory unit's entry probe answers
 * its whole tree, never the entry file alone. Only paths under the root
 * answer, so a same-named file under the project never becomes a second
 * resolution.
 */
const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

/** Compile+run a std-importing project against the real std sources. */
async function runWithStd(source: string): Promise<number | bigint> {
  const project = compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
  });
  assert.equal(project.result.ok, true, `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`);
  assert.ok(project.result.wasm, "expected wasm output");
  assert.ok(project.result.rcVerify?.ok, "RC verify failed");
  const instance = await instantiateRho(project.result.wasm.slice());
  const value = (instance.exports["main"] as () => number | bigint)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "every heap object must be released");
  return value;
}

/** Assert the project refuses with one error carrying `text` (and `code`). */
function expectStdError(source: string, text: string, code: string): void {
  const project = compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
  });
  assert.equal(project.result.ok, false, "expected a compile error");
  const hit = project.result.diagnostics.find(
    (d) => d.severity === "error" && d.message.includes(text) && d.code === code,
  );
  assert.ok(
    hit !== undefined,
    `expected an error mentioning '${text}' with code ${code}, got: ${JSON.stringify(
      project.result.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`),
    )}`,
  );
}

const STD_IMPORTS = `import "std/parse";
import "std/iter";
import "std/sort";
`;

describe("light closures at generic call sites (std)", () => {
  it("the mapErr repro: the error parameter infers from Result's E, run-pinned", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn main() -> i32 {
        match parse.parseI32("42").mapErr(fn(e) => "bad") {
          Ok(v) => v,
          Err(msg) => if msg == "bad" { -1 } else { -2 },
        }
      }
    `);
    assert.equal(value, 42);
  });

  it("mapErr's closure really runs on an Err: the body read the inferred e's field", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn main() -> i32 {
        match parse.parseI32("x").mapErr(fn(e) => e.pos) {
          Ok(_) => -1,
          Err(pos) => pos,
        }
      }
    `);
    assert.equal(value, 0, "'x' fails at character 0 (parse.parseI32's documented pos)");
  });

  it("the iter.map repro: element type from the array, return from the body", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn show(xs: Array[i32]) -> i32 {
        let mut acc = 0;
        for v in xs { acc = acc * 10 + v; }
        acc
      }

      fn main() -> i32 {
        show(iter.map([1, 2, 3], fn(x) => x * 2))
      }
    `);
    assert.equal(value, 246);
  });

  it("the sortBy repro: a two-parameter light closure against the concrete (T, T) -> bool", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn show(xs: Array[i32]) -> i32 {
        let mut acc = 0;
        for v in xs { acc = acc * 10 + v; }
        acc
      }

      fn main() -> i32 {
        show(sort.sortBy([3, 1, 2], fn(x, y) => x < y))
      }
    `);
    assert.equal(value, 123);
  });

  it("a two-parameter light closure folds: A and T both bound by the earlier arguments", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn main() -> i32 {
        iter.fold([1, 2, 3, 4], 10, fn(acc, v) => acc + v)
      }
    `);
    assert.equal(value, 20);
  });

  it("a closure returning a different type than its parameter: string -> i32 through map", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn main() -> i32 {
        let lens = iter.map(["ab", "cdef"], fn(w) => w.len());
        let mut acc = 0;
        for v in lens { acc = acc * 10 + v; }
        acc
      }
    `);
    assert.equal(value, 24, "the body used the inferred parameter's own method (string.len)");
  });

  it("the method path and the free-fn path in one chain: parseI32(...).map(fn(v) => v * 2)", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn main() -> i32 {
        match parse.parseI32("21").map(fn(v) => v * 2) {
          Ok(v) => v,
          Err(_) => -1,
        }
      }
    `);
    assert.equal(value, 42);
  });

  it("Option.map infers from the element type the same way (the method voice on Array.first)", async () => {
    const value = await runWithStd(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(1);
        xs.push(2);
        xs.first().map(fn(v) => v * 10).unwrapOr(0)
      }
    `);
    assert.equal(value, 10);
  });

  it("andThen takes a light closure whose body returns the same enum shape", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn scale(v: i32) -> Result[i32, parse.ParseErr] {
        Ok(v * 6)
      }

      fn main() -> i32 {
        match parse.parseI32("7").andThen(fn(v) => scale(v)) {
          Ok(v) => v,
          Err(_) => -1,
        }
      }
    `);
    assert.equal(value, 42);
  });

  it("mapErr inside a ? chain: the closure's return completes the Result the ? unwraps", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn work() -> Result[i32, string] {
        let v = parse.parseI32("42").mapErr(fn(e) => "bad")?;
        Ok(v)
      }

      fn main() -> i32 {
        match work() {
          Ok(v) => v,
          Err(_) => -1,
        }
      }
    `);
    assert.equal(value, 42);
  });

  it("a light closure at a generic site captures like the typed form, leak-free", async () => {
    const value = await runWithStd(`
      fn gen(v: i32, f: (i32) -> i32) -> i32 {
        f(v)
      }

      fn main() -> i32 {
        let base = 100;
        gen(21, fn(x) => base + x)
      }
    `);
    assert.equal(value, 121);
  });
});

describe("the free lazy producers' inference (std)", () => {
  // lazyZip and lazyFlatten carry no annotation at their call sites: the
  // view's element pair rides the `Lazy[T, U]` argument, zip's ys type
  // rides the array argument, and the flatten's piece type unifies inside
  // the nested `Lazy[T, Array[W]]` argument — including when the view is
  // a mapped pipeline, the element is a tuple (the zip product re-entering
  // `lazy()`), or the body is generic.
  it("zip over a mapped view, the product re-entering lazy, and a flatten step all bind bare", async () => {
    const value = await runWithStd(`
      import "std/iter";

      fn main() -> i32 {
        let zipped = iter.lazyZip(iter.lazy([1, 2, 3]).map(fn(v) => v * 10), ["a", "b", "c"]);
        let mut acc = 0;
        for p in zipped {
          acc = acc * 100 + p.0 + p.1.len();
        }
        acc += iter.lazy(zipped).map(fn(p) => p.0 + 1).count();
        acc += iter.lazyFlatten(iter.lazy(zipped).map(fn(p) => [p.0, p.1.len()])).len();
        return acc;
      }
    `);
    assert.equal(value, 112140);
  });

  // The filter stage always tests the ROOT's own element type (the lazy
  // view's own law), so a `.filter` after a `.map` refuses naming the raw
  // type as expected and the mapped closure as found — the law speaking,
  // not a failed inference. The mapped-domain test spells inside the
  // predicate (the raw-domain form) or rides `collect()`.
  it("a filter after a map refuses naming the raw element type as the expected predicate", () => {
    expectStdError(
      `
      import "std/iter";

      fn main() -> i32 {
        let n = iter.lazy([1, 2, 3]).map(fn(v: i32) -> Array[string] { ["x"] })
          .filter(fn(p: Array[string]) -> bool { p.len() > 0 }).count();
        return n;
      }
      `,
      "argument 1 of 'filter': expected '(i32) -> bool', found '(Array[string]) -> bool'",
      "E0207",
    );
  });
});

describe("light closures at generic call sites (user generics)", () => {
  it("the closure may precede the argument that binds its parameter", async () => {
    const value = await runMain(`
      fn pair[T, U](f: (T) -> U, v: T) -> U {
        f(v)
      }

      fn main() -> i32 {
        pair(fn(x) => x * 3, 14)
      }
    `);
    assert.equal(value, 42);
  });

  it("nested light closures ride a composite substitution: (T) -> (T) -> T", async () => {
    const value = await runMain(`
      fn apply2[T](f: (T) -> (T) -> T, v: T) -> T {
        f(v)(v)
      }

      fn main() -> i32 {
        apply2(fn(x) => fn(y) => x * 10 + y, 4)
      }
    `);
    assert.equal(value, 44);
  });

  it("a generic-site light closure captured inside a returned fn type", async () => {
    const value = await runMain(`
      fn maker[T, U](v: T, f: (T) -> U, extra: U) -> (U) -> U {
        let one = f(v);
        return fn(x) => x + one + extra;
      }

      fn main() -> i32 {
        maker(10, fn(t) => t * 2, 3)(100)
      }
    `);
    assert.equal(value, 123, "the returned closure captured the generic call's answer and extra");
  });

  it("the body uses the inferred parameter's own members (a struct field)", async () => {
    const value = await runMain(`
      struct P { v: i32 }

      fn first[T, U](xs: Array[T], f: (T) -> U) -> U {
        f(xs.get(0))
      }

      fn main() -> i32 {
        let mut xs: Array[P] = Array.new();
        xs.push(P { v: 9 });
        first(xs, fn(p) => p.v * 2)
      }
    `);
    assert.equal(value, 18);
  });

  it("explicit annotations still win at a generic site: the typed form pins U itself", async () => {
    const value = await runWithStd(`${STD_IMPORTS}
      fn main() -> i64 {
        let xs = iter.map([1, 2, 3], fn(x: i32) -> i64 { x as i64 * 1000000000000 });
        iter.sumI64(xs)
      }
    `);
    assert.equal(value, 6000000000000n);
  });
});

describe("light closures at overload calls", () => {
  /**
   * Overloads are intra-module free functions, so these ride the plain
   * single-file driver. `check` expects the source to type-check; the
   * negative helper asserts one error carrying `text` and `code`.
   */
  function expectError(source: string, text: string, code: string): void {
    const result = check(source);
    assert.equal(result.ok, false, "expected a compile error");
    const hit = result.diagnostics.find(
      (d) => d.severity === "error" && d.message.includes(text) && d.code === code,
    );
    assert.ok(
      hit !== undefined,
      `expected an error mentioning '${text}' with code ${code}, got: ${JSON.stringify(
        result.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`),
      )}`,
    );
  }

  const RUN_OVERLOADS = `
    fn run(f: (i32) -> i32, v: i32) -> i32 {
      f(v)
    }

    fn run(f: (i64) -> i64, v: i64) -> i64 {
      f(v)
    }
  `;

  it("a suffixed literal picks the member; the closure reads its fn type, run-pinned", async () => {
    const value = await runMain(`${RUN_OVERLOADS}
      fn main() -> i32 {
        run(fn(x) => x * 2, 21i64) as i32
      }
    `);
    assert.equal(value, 42, "the (i64) -> i64 member applied the light closure");
  });

  it("a typed sibling argument can pin the member for a light closure", async () => {
    const value = await runMain(`
      fn show(f: (i32) -> i32, v: i32) -> i32 {
        f(v)
      }

      fn show(f: (string) -> i32, s: string) -> i32 {
        f(s)
      }

      fn main() -> i32 {
        show(fn(w) => w.len(), "mellow") + show(fn(x) => x + 1, 9)
      }
    `);
    assert.equal(value, 16, "the string literal pinned the (string) -> i32 member; 6 + 10");
  });

  it("two light closures in one call both check under the winning member", async () => {
    const value = await runMain(`${RUN_OVERLOADS}
      fn main() -> i32 {
        run(fn(x) => x + 8, run(fn(y) => y * 1, 34i64)) as i32
      }
    `);
    assert.equal(value, 42);
  });

  it("a lone-arity member passes its fn type straight through (the resolved path)", async () => {
    const value = await runMain(`
      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        f(v)
      }

      fn apply(f: (i64) -> i64, v: i64, step: i64) -> i64 {
        f(v) + step
      }

      fn main() -> i32 {
        apply(fn(x) => x * 6, 7)
      }
    `);
    assert.equal(value, 42);
  });

  it("an arity that matches no member's fn parameter list: the call refuses and the closure names the shape, E0229", () => {
    expectError(
      `${RUN_OVERLOADS}
      fn main() -> i32 {
        run(fn(a, b) => a, 21i64) as i32
      }
      `,
      "the '=>' closure takes 2 parameter(s), but the expected fn parameter list takes 1",
      "E0229",
    );
  });

  it("a body type the winning member's return refuses reports at the body", () => {
    expectError(
      `${RUN_OVERLOADS}
      fn main() -> i32 {
        run(fn(x) => "str", 21i64) as i32
      }
      `,
      "expected 'i64', found 'string'",
      "E0207",
    );
  });

  it("a call no argument disambiguates stays the ambiguity valve, not the wall", () => {
    expectError(
      `${RUN_OVERLOADS}
      fn main() -> i32 {
        run(fn(x) => x, 21) as i32
      }
      `,
      "call to 'run' is ambiguous between 'run((i32) -> i32, i32) -> i32' and 'run((i64) -> i64, i64) -> i64'",
      "E0224",
    );
  });

  it("a member whose slot is no fn type at all still refuses the closure by name", () => {
    expectError(
      `
      fn pick(f: (i32) -> i32, flag: bool) -> i32 {
        f(if flag { 1 } else { 0 })
      }

      fn pick(flag: bool, v: i32) -> i32 {
        v
      }

      fn main() -> i32 {
        pick(true, fn(x) => x)
      }
      `,
      "no overload of 'pick' matches the argument types",
      "E0224",
    );
  });
});

describe("light closures: the honest walls stay pointed", () => {
  it("wrong arity at a parameters-only expectation names the parameter list, E0229", () => {
    expectStdError(
      `${STD_IMPORTS}
      fn main() -> i32 {
        let xs = iter.map([1, 2, 3], fn(a, b) => a);
        0
      }
      `,
      "the '=>' closure takes 2 parameter(s), but the expected fn parameter list takes 1",
      "E0229",
    );
  });

  it("wrong arity at a fully-known expectation still spells the fn type, E0229", () => {
    expectStdError(
      `${STD_IMPORTS}
      fn main() -> i32 {
        let ys = sort.sortBy([3, 1, 2], fn(x) => true);
        0
      }
      `,
      "the '=>' closure takes 1 parameter(s), but the expected fn type '(i32, i32) -> bool' takes 2",
      "E0229",
    );
  });

  it("wrong arity on the method path: the same pointed parameter-list voice", () => {
    expectStdError(
      `${STD_IMPORTS}
      fn main() -> i32 {
        match parse.parseI32("42").mapErr(fn(a, b) => "x") {
          Ok(v) => v,
          Err(_) => -1,
        }
      }
      `,
      "the '=>' closure takes 2 parameter(s), but the expected fn parameter list takes 1",
      "E0229",
    );
  });

  it("a parameter type nothing binds keeps the honest closure-inference wall, E0228", () => {
    const result = check(`
      fn both[T](f: (T) -> i32, g: (T) -> i32) -> i32 {
        f(g(0))
      }

      fn main() -> i32 {
        return both(fn(x) => x, fn(y) => y);
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    const walls = result.diagnostics.filter(
      (d) => d.severity === "error" && d.message.includes("has nothing to pin its type"),
    );
    assert.equal(walls.length, 2, "each closure's wall fires once");
    // The typed-args landing gave the cannot-infer voice the valve: the
    // refusal names the explicit list that would have pinned T.
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.severity === "error" &&
          d.message ===
            "cannot infer type parameter 'T' at this call; pass it explicitly — write 'both[T](...)' — or annotate the arguments",
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a written annotation that contradicts the bound element type refuses by name", () => {
    const project = compileProject(
      `${STD_IMPORTS}
      fn main() -> i32 {
        let xs = iter.map([1, 2, 3], fn(x: string) -> i32 { return 1; });
        0
      }
      `,
      { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES },
    );
    assert.equal(project.result.ok, false, "expected a compile error");
    assert.ok(
      project.result.diagnostics.some(
        (d) => d.severity === "error" && d.message.includes("type parameter 'T' cannot be both 'i32' and 'string'"),
      ),
      JSON.stringify(project.result.diagnostics),
    );
  });

  it("a nested light closure behind an open return infers from the captured binding", async () => {
    // The inner closure has no fn type to take: its bare `y` pins from the
    // body's own use — the other operand is the outer closure's parameter,
    // whose type the expectation (iter.map's element) already named. The
    // body-derived answer binds map's open U, and the run proves the chain.
    const value = await runWithStd(`${STD_IMPORTS}
      fn main() -> i32 {
        let fs = iter.map([1, 2, 3], fn(x) => fn(y) => x * 10 + y);
        let mut acc = 0;
        for f in fs { acc = acc * 100 + f(4); }
        acc
      }
    `);
    assert.equal(value, 142434);
  });

  it("a non-fn argument at mapErr keeps the E0230 function voice, untyped expectations intact", () => {
    expectStdError(
      `${STD_IMPORTS}
      fn main() -> i32 {
        match parse.parseI32("42").mapErr(42) {
          Ok(v) => v,
          Err(_) => -1,
        }
      }
      `,
      "method 'mapErr' takes a function 'parse.ParseErr -> R' (a closure or a first-class fn), found 'i32'",
      "E0230",
    );
  });

  it("a body type mismatch surfaces at the binding, naming the inferred answer", () => {
    const project = compileProject(
      `${STD_IMPORTS}
      fn main() -> i32 {
        let xs: Array[i32] = iter.map([1, 2, 3], fn(x) => "str");
        0
      }
      `,
      { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES },
    );
    assert.equal(project.result.ok, false, "expected a compile error");
    assert.ok(
      project.result.diagnostics.some(
        (d) => d.severity === "error" && d.message.includes("expected 'Array[i32]', found 'Array[string]'"),
      ),
      JSON.stringify(project.result.diagnostics),
    );
  });
});

describe("untyped closures infer from the body (no expected fn type)", () => {
  /**
   * The law: a light closure with no expected fn type derives each bare
   * parameter from the body's own uses — a binary or comparison operand
   * beside a typed operand, the parameter as a method-call receiver racing
   * the concrete builtin surfaces in the table's order (string before
   * Bytes, so `s.len()` reads string), the tail's own type for the return.
   * Every use must agree; a disagreement is one error naming both uses; a
   * parameter nothing pins is one error and the body never checks, so the
   * refused binding's call site stays silent (exactly one diagnostic).
   */
  it("a typed operand pins the parameter: fn(i32) -> i32, run-pinned", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let f = fn(x) => x * 2;
        return f(21);
      }
    `);
    assert.equal(value, 42);
  });

  it("a method-call receiver races the builtin surfaces: s.len() pins string", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let f = fn(s) => s.len();
        return f("abcd");
      }
    `);
    assert.equal(value, 4);
  });

  it("the race takes the surfaces' order: string stands ahead of Bytes for len", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let f = fn(b) => b.len();
        return f("mellow");
      }
    `);
    assert.equal(value, 6);
  });

  it("a comparison operand pins the parameter, bool flows out of the tail", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let f = fn(x) => x == 5;
        if f(5) { return 1; }
        return 0;
      }
    `);
    assert.equal(value, 1);
  });

  it("a typed capture pins the parameter through a binary operand", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let base = 100;
        let f = fn(x) => base + x;
        return f(23);
      }
    `);
    assert.equal(value, 123);
  });

  it("a float operand pins f64; the tail's type is the inferred return", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let f = fn(x) => x * 2.5;
        if f(2.0) == 5.0 { return 1; }
        return 0;
      }
    `);
    assert.equal(value, 1);
  });

  it("a string operand pins string", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let f = fn(x) => "n=" + x;
        return f("v").len();
      }
    `);
    assert.equal(value, 3);
  });

  it("a zero-parameter light closure infers its return from the tail", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let f = fn() => 42;
        return f();
      }
    `);
    assert.equal(value, 42);
  });

  it("a body the checker cannot refuse pins nothing: exactly one diagnostic", () => {
    const result = check(`
      fn main() -> i32 {
        let f = fn(x) => x;
        return f(1);
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `exactly one diagnostic, got: ${JSON.stringify(errors)}`);
    assert.equal(errors[0]!.code, "E0228");
    assert.match(errors[0]!.message, /closure parameter 'x' has nothing to pin its type/);
  });

  it("two uses naming two types: one disagreement naming both uses", () => {
    const result = check(`
      fn main() -> i32 {
        let f = fn(x) => x * 2 + ("s" + x);
        return f(1);
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `exactly one diagnostic, got: ${JSON.stringify(errors)}`);
    assert.equal(errors[0]!.code, "E0228");
    assert.match(
      errors[0]!.message,
      /pinned to two different types by its body — 'i32' \(the left operand of '\*'\) and 'string' \(the right operand of '\+'\)/,
    );
    assert.ok(errors[0]!.notes !== undefined && errors[0]!.notes!.length === 2, "both uses labeled");
  });

  it("a method no builtin surface carries pins nothing: the pointed wall names it", () => {
    const result = check(`
      fn main() -> i32 {
        let f = fn(p) => p.area();
        return 0;
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `exactly one diagnostic, got: ${JSON.stringify(errors)}`);
    assert.match(errors[0]!.message, /no builtin type carries 'area\(\)'/);
  });

  it("a shift operand pins nothing (the count never fixes the shifted type)", () => {
    const result = check(`
      fn main() -> i32 {
        let f = fn(x) => x << 2;
        return 0;
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `exactly one diagnostic, got: ${JSON.stringify(errors)}`);
    assert.match(errors[0]!.message, /closure parameter 'x' has nothing to pin its type/);
  });

  it("an if-let binding shadows the parameter in the then branch (string outer, Bytes inner)", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let maybe: Option[Bytes] = None;
        let f = fn(x) => if let Some(x) = maybe { x.get(0) as i32 } else { x.len() };
        f("abcd")
      }
    `);
    assert.equal(value, 4);
  });

  it("the if-let shadowing is symmetric: Bytes outer, string inner", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let maybe: Option[string] = None;
        let b: Bytes = b"Abc";
        let f = fn(x) => if let Some(x) = maybe { x.byteLen() } else { x.get(0) as i32 };
        f(b)
      }
    `);
    assert.equal(value, 65);
  });

  it("an inferred light closure captures and runs leak-free across a returned chain", async () => {
    const value = await runMain(`
      fn make(base: i32) -> (i32) -> i32 {
        let f = fn(x) => base * 10 + x;
        f
      }

      fn main() -> i32 {
        make(4)(2)
      }
    `);
    assert.equal(value, 42);
  });
});
