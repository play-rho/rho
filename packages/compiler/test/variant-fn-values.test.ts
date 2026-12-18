import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";

/**
 * Variants as functions: a single-payload enum variant spelled where the
 * expected type is the fn type `(P) -> Enum` compiles as the constructor —
 * a zero-capture closure object whose hoisted body allocates the variant
 * (the method-value shape). Multi-payload variants refuse with the pointed
 * E0205 voice ("payloads"); any other mismatch between the expectation and
 * the variant keeps the existing "has a payload" voice. Zero-payload
 * variants keep their ordinary value spelling and are untouched here.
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

describe("variants as functions: the constructor value", () => {
  it("a variant fills a fn-typed parameter and runs through call_indirect", async () => {
    const { value } = await runMain(`
      enum E2 {
        A(i32),
      }

      fn mapErr(r: Result[i32, i32], f: (i32) -> E2) -> Result[i32, E2] {
        match r {
          Ok(v) => Result::Ok(v),
          Err(e) => Result::Err(f(e)),
        }
      }

      fn main() -> i32 {
        let r = mapErr(Result::Err(7), E2::A);
        match r {
          Ok(v) => v,
          Err(e) => match e {
            E2::A(x) => x,
          },
        }
      }
    `);
    assert.equal(value, 7);
  });

  it("an annotated let takes the variant as the fn value and calls it", async () => {
    const { value } = await runMain(`
      enum Shape {
        Point(i32),
      }

      fn main() -> i32 {
        let f: (i32) -> Shape = Shape::Point;
        let s = f(9);
        match s {
          Shape::Point(x) => x * 2,
        }
      }
    `);
    assert.equal(value, 18);
  });

  it("a variant fn value passes through a local binding unchanged", async () => {
    const { value } = await runMain(`
      enum E2 {
        Wrap(i32),
      }

      fn apply(f: (i32) -> E2, v: i32) -> i32 {
        let g = f;
        match g(v) {
          E2::Wrap(x) => x + 1,
        }
      }

      fn main() -> i32 {
        return apply(E2::Wrap, 41);
      }
    `);
    assert.equal(value, 42);
  });

  it("a heap payload moves through the constructor value with the leak counter at zero", async () => {
    const { value } = await runMain(`
      enum Tag {
        Of(string),
      }

      fn take(f: (string) -> Tag, s: string) -> i32 {
        match f(s) {
          Tag::Of(t) => t.len(),
        }
      }

      fn main() -> i32 {
        return take(Tag::Of, "abcd");
      }
    `);
    assert.equal(value, 4);
  });

  it("Result::Err names the built-in generic's constructor under a fn expectation", async () => {
    const { value } = await runMain(`
      fn orElse(r: Result[i32, string], f: (string) -> Result[i32, string]) -> Result[i32, string] {
        match r {
          Ok(v) => Result::Ok(v),
          Err(e) => f(e),
        }
      }

      fn main() -> i32 {
        let r = orElse(Result::Err("boom"), Result::Err);
        match r {
          Ok(v) => v,
          Err(e) => e.len(),
        }
      }
    `);
    assert.equal(value, 4);
  });

  it("the same constructor value captures nothing and stays callable twice", async () => {
    const { value } = await runMain(`
      enum E2 {
        A(i32),
      }

      fn twice(f: (i32) -> E2, v: i32) -> i32 {
        match f(v) {
          E2::A(x) => match f(x) {
            E2::A(y) => y,
          },
        }
      }

      fn main() -> i32 {
        return twice(E2::A, 10);
      }
    `);
    assert.equal(value, 10);
  });
});

describe("variants as functions: the refusals keep their voices", () => {
  it("a multi-payload variant refuses with the plural voice, still E0205", () => {
    expectExactError(
      `
      enum Pair {
        Both(i32, string),
      }

      fn take(f: (i32, string) -> Pair) -> i32 {
        return 0;
      }

      fn main() -> i32 {
        return take(Pair::Both);
      }
    `,
      "variant 'Pair::Both' has 2 payloads; call it like a function",
      "E0205",
    );
  });

  it("a variant whose payload mismatches the expected fn parameter refuses E0205", () => {
    expectExactError(
      `
      enum E2 {
        A(i32),
      }

      fn take(f: (string) -> E2) -> i32 {
        return 0;
      }

      fn main() -> i32 {
        return take(E2::A);
      }
    `,
      "variant 'E2::A' has a payload; call it like a function",
      "E0205",
    );
  });

  it("a single-payload variant under a fn type with a foreign return refuses E0205", () => {
    const errs = check(`
      enum E2 { A(i32) }
      enum Other { B(i32) }
      fn take(f: (i32) -> Other) -> i32 { return 0; }
      fn main() -> i32 { return take(E2::A); }
    `).diagnostics.filter((d) => d.severity === "error");
    assert.ok(
      errs.some((e) => e.code === "E0205" && e.message.includes("has a payload; call it like a function")),
      JSON.stringify(errs),
    );
  });

  it("a fn type with two parameters refuses the single-payload variant E0205", () => {
    const errs = check(`
      enum E2 { A(i32) }
      fn take(f: (i32, i32) -> E2) -> i32 { return 0; }
      fn main() -> i32 { return take(E2::A); }
    `).diagnostics.filter((d) => d.severity === "error");
    assert.ok(
      errs.some((e) => e.code === "E0205" && e.message.includes("has a payload; call it like a function")),
      JSON.stringify(errs),
    );
  });

  it("without a fn expectation the payload variant still refuses E0205 (let without annotation)", () => {
    expectExactError(
      `
      enum E2 {
        A(i32),
      }

      fn main() -> i32 {
        let v = E2::A;
        return 0;
      }
    `,
      "variant 'E2::A' has a payload; call it like a function",
      "E0205",
    );
  });
});

describe("variants as functions: formatter", () => {
  it("the constructor value is a plain path and formats as written", () => {
    const src = `
      enum E2 {
        A(i32),
      }

      fn take(f: (i32) -> E2) -> i32 {
        return match f(3) {
          E2::A(x) => x,
        };
      }

      fn main() -> i32 {
        return take(E2::A);
      }
    `;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0);
    assert.equal(formatResult(once.text).text, once.text, "fmt must be idempotent");
  });
});
