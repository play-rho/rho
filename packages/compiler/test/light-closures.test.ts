import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";

/**
 * Light closures: `fn(a, b) => expr` in a position whose expected fn type is
 * KNOWN (a fn-typed parameter, an annotated let, a return) takes its
 * parameter types and return type from that expectation; the body is a
 * single expression. Without a known expectation the bare parameters infer
 * from the body — every use of a parameter must agree on one type (a typed
 * operand beside it, the parameter as a method-call receiver over the
 * concrete builtin surfaces, the tail's own type pinning the return) — and
 * a parameter nothing pins keeps the pointed wall (E0230, the
 * closure-inference family), the body unchecked, one diagnostic and no
 * cascade. The shape errors (a wrong arity against the expectation, a block
 * body after `=>`, a written parameter annotation) carry their own pointed
 * voices. The expectation's further reach — generic call sites and the
 * builtin enum methods, where the parameters may be pinned while the
 * closure's own body decides the return — lives in
 * closure-inference.test.ts; the inference law's own pins (the body-derived
 * types, the disagreement, the race) live there too.
 */

async function runMain(source: string): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const value = main();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "every heap object must be released");
  return { value, live };
}

function expectExactError(source: string, message: string, code: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected a compile error");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
}

describe("light closures: the accepted forms", () => {
  it("a two-parameter light closure infers from the fn-typed parameter", async () => {
    const { value } = await runMain(`
      fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {
        return f(a, b);
      }

      fn main() -> i32 {
        return apply(fn(p, q) => p * 10 + q, 7, 7);
      }
    `);
    assert.equal(value, 77);
  });

  it("a zero-parameter light closure infers from the parameter's fn type", async () => {
    const { value } = await runMain(`
      fn call(f: () -> i32) -> i32 {
        return f();
      }

      fn main() -> i32 {
        return call(fn() => 6 * 7);
      }
    `);
    assert.equal(value, 42);
  });

  it("a bool-valued light closure sorts with it (the imgkit shape)", async () => {
    const { value } = await runMain(`
      fn allSorted(xs: Array[i32], lt: (i32, i32) -> bool) -> bool {
        let mut i = 1;
        while i < xs.len() {
          if lt(xs.get(i), xs.get(i - 1)) {
            return false;
          }
          i += 1;
        }
        return true;
      }

      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(3);
        xs.push(1);
        xs.push(2);
        let byValue = allSorted(xs, fn(a, b) => a < b);
        return if byValue { 1 } else { 0 };
      }
    `);
    assert.equal(value, 0);
  });

  it("an annotated let types the light closure from the annotation", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let f: (i32) -> i32 = fn(x) => x + 1;
        return f(41);
      }
    `);
    assert.equal(value, 42);
  });

  it("a light closure in return position types from the function's return", async () => {
    const { value } = await runMain(`
      fn maker() -> (i32) -> i32 {
        return fn(x) => x * 3;
      }

      fn main() -> i32 {
        return maker()(5);
      }
    `);
    assert.equal(value, 15);
  });

  it("a light closure captures by value like the typed form", async () => {
    const { value } = await runMain(`
      fn apply(f: () -> i32) -> i32 {
        return f();
      }

      fn main() -> i32 {
        let base = 20;
        let add = apply(fn() => base + 2);
        return add;
      }
    `);
    assert.equal(value, 22, "the capture reads base's creation-time value");
  });

  it("a light closure with a heap-typed inferred parameter moves it correctly", async () => {
    const { value } = await runMain(`
      fn measure(f: (string) -> i32, s: string) -> i32 {
        return f(s);
      }

      fn main() -> i32 {
        return measure(fn(s) => s.len(), "four");
      }
    `);
    assert.equal(value, 4);
  });

  it("an if-expression body works: the single expression can be any expression", async () => {
    const { value } = await runMain(`
      fn fold(xs: Array[i32], init: i32, f: (i32, i32) -> i32) -> i32 {
        let mut acc = init;
        for x in xs {
          acc = f(acc, x);
        }
        return acc;
      }

      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(3);
        xs.push(1);
        xs.push(2);
        return fold(xs, 0, fn(a, b) => if a > b { a } else { b });
      }
    `);
    assert.equal(value, 3);
  });

  it("a light closure returning Result supports ? inside its body", async () => {
    const { value } = await runMain(`
      enum E {
        E(i32),
      }

      fn run(f: () -> Result[i32, E]) -> i32 {
        match f() {
          Ok(v) => v,
          Err(e) => match e {
            E.E(x) => x,
          },
        }
      }

      fn inner() -> Result[i32, E] {
        return Result.Err(E.E(9));
      }

      fn main() -> i32 {
        return run(fn() => inner());
      }
    `);
    assert.equal(value, 9);
  });

  it("the light form nests: an inner light closure sees the outer's expected types", async () => {
    const { value } = await runMain(`
      fn twice(f: () -> i32) -> i32 {
        return f() + f();
      }

      fn outer(f: (i32) -> i32, v: i32) -> i32 {
        return twice(fn() => f(v));
      }

      fn main() -> i32 {
        return outer(fn(x) => x * 2, 10);
      }
    `);
    assert.equal(value, 40);
  });
});

describe("light closures: the honest walls", () => {
  it("a use that pins nothing keeps the pointed closure-inference wall, E0230", () => {
    // `x + 1` pins x (the literal's own i32) — the same source compiles on
    // the inference law's pins in closure-inference.test.ts. The identity
    // body gives the checker nothing to read: one diagnostic, and the call
    // on the refused binding stays silent (no cascade).
    const result = check(`
      fn main() -> i32 {
        let f = fn(x) => x;
        return f(1);
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `exactly one diagnostic, got: ${JSON.stringify(errors)}`);
    assert.equal(errors[0]!.code, "E0230");
    assert.match(errors[0]!.message, /closure parameter 'x' has nothing to pin its type/);
  });

  it("no expected fn type: the body pins the parameter and the call runs", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let f = fn(x) => x + 1;
        return f(41);
      }
    `);
    assert.equal(value, 42);
  });

  it("a non-fn expectation refuses with the found type spelled, E0230", () => {
    expectExactError(
      `
      fn take(v: i32) -> i32 {
        return v;
      }

      fn main() -> i32 {
        return take(fn(x) => x);
      }
    `,
      "expected 'i32', found a '=>' closure — the expected type is no fn type, so the closure has no parameter types to take; write the typed form 'fn(x: T) -> R { ... }'",
      "E0230",
    );
  });

  it("an arity mismatch against the known expectation refuses E0208", () => {
    expectExactError(
      `
      fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {
        return f(a, b);
      }

      fn main() -> i32 {
        return apply(fn(p) => p, 1, 2);
      }
    `,
      "the '=>' closure takes 1 parameter(s), but the expected fn type '(i32, i32) -> i32' takes 2",
      "E0208",
    );
  });

  it("a written parameter annotation on the light form refuses at the parse", () => {
    const result = check(`
      fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {
        return f(a, b);
      }

      fn main() -> i32 {
        return apply(fn(p: i32, q: i32) => p + q, 1, 2);
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes(
          "a '=>' closure takes bare parameter names — the expected fn type supplies them; write the typed form 'fn(x: T) -> R { ... }' instead",
        ),
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a block body after => refuses with the single-expression voice", () => {
    const result = check(`
      fn apply(f: (i32) -> i32, a: i32) -> i32 {
        return f(a);
      }

      fn main() -> i32 {
        return apply(fn(x) => { return x + 1; }, 1);
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("a '=>' closure's body is a single expression — write the typed form 'fn(params) -> T { ... }' for a block body"),
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("the typed form's missing colon keeps its exact E0100 voice", () => {
    expectExactError(
      `
      fn main() -> i32 {
        let f = fn(a, b) -> i32 {
          return a + b;
        };
        return f(1, 2);
      }
    `,
      "expected ':' after parameter name",
      "E0100",
    );
  });

  it("a body type mismatch against the expectation reports at the body", () => {
    const result = check(`
      fn apply(f: (i32) -> string, a: i32) -> string {
        return f(a);
      }

      fn main() -> string {
        return apply(fn(x) => x + 1, 1);
      }
    `);
    assert.equal(result.ok, false, "expected a compile error");
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("expected 'string', found 'i32'")),
      JSON.stringify(result.diagnostics),
    );
  });
});

describe("light closures: formatter", () => {
  it("the light form prints canonically and round-trips", () => {
    const src = `
      fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {
        return f(a, b);
      }

      fn main() -> i32 {
        let messy = fn(p, q) => p * 10 + q;
        return apply(messy, 4, 2);
      }
    `;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0);
    assert.ok(once.text.includes("fn(p, q) => p * 10 + q"), once.text);
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "fmt must be idempotent");
  });

  it("a light closure argument in a call prints inline", () => {
    const src = `
      fn apply(f: (i32) -> i32, a: i32) -> i32 {
        return f(a);
      }

      fn main() -> i32 {
        return apply(fn(x) => x + 1, 41);
      }
    `;
    const once = formatResult(src);
    assert.ok(once.text.includes("apply(fn(x) => x + 1, 41)"), once.text);
    assert.equal(formatResult(once.text).text, once.text);
  });

  it("an interior body comment leaves the source untouched (never lose a comment)", () => {
    // The same law as the typed form: a comment between a binary body's
    // operands has no legal unit, so the printer leaves the file as written
    // and the comment survives verbatim.
    const src = `
      fn apply(f: (i32) -> i32, a: i32) -> i32 {
        return f(a);
      }

      fn main() -> i32 {
        return apply(fn(x) => x /* widen */ + 1, 41);
      }
    `;
    const once = formatResult(src);
    assert.equal(once.changed, false, "the printer cannot place the comment, so the file stays as written");
    assert.ok(once.unplacedComments > 0);
    assert.ok(once.text.includes("/* widen */"), once.text);
  });

  it("a comment between the parameter names leaves the source untouched (never lose a comment)", () => {
    const src = `
      fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {
        return f(a, b);
      }

      fn main() -> i32 {
        return apply(fn(p /* first */, q) => p + q, 1, 2);
      }
    `;
    const once = formatResult(src);
    assert.equal(once.changed, false, "the printer cannot place the comment, so the file stays as written");
    assert.ok(once.unplacedComments > 0);
    assert.ok(once.text.includes("/* first */"), "the comment must survive verbatim");
  });

  it("a leading comment above the statement holding the light closure stays", () => {
    const src = `
      fn apply(f: () -> i32) -> i32 {
        return f();
      }

      fn main() -> i32 {
        // the answer, computed lazily
        let v = apply(fn() => 42);
        return v;
      }
    `;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0);
    assert.ok(once.text.includes("// the answer, computed lazily"), once.text);
    assert.equal(formatResult(once.text).text, once.text);
  });
});
