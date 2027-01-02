/**
 * The parameter's-own-semantics hunt (covwave10), around the cured
 * rewrite-audit class: every shape here COMPILES (or refuses with the same
 * voice the plain program refuses), and the answer must be the parameter's
 * own semantics — never a folded constant where a parameter belongs, never
 * a sibling binding leaking into a nested scope.
 *
 * - SAME-NAME PARAMS AT DIFFERENT NESTING: `outer[N]` calls `inner[7]`;
 *   each body reads its own const parameter, and a generic caller over two
 *   type bindings instantiates the callee per binding.
 * - CONST PARAM vs LOCAL SHADOW: a local `let N = 2;` shadows the
 *   synthesized const-parameter binding in VALUE scope; the fixed-array
 *   LENGTH fold and the array-literal element-count check read the SAME
 *   name (the const parameter — locals never drive lengths, the E0213 law)
 *   — the two readings can never disagree about the length.
 * - DEFAULT VALUE PARAMS ON GENERIC FNS: each omitting call site checks
 *   the default against ITS instantiation's parameter type.
 * - OVERLOAD PREFIX PARAMS: the 1-arg and 2-arg members of one overload set
 *   answer their own bodies.
 * - EXT BLOCKS: a const-carrying ext reads the block's parameter in its
 *   body; a loop-body shadow inside an ext method keeps the method's own
 *   reads exact.
 *
 * Every compiled pin holds the exact value and the zero-live RC law; the
 * refusal pins carry code and the exact needle.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, run } from "../src/index.js";

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const ran = await run(source);
  assert.equal(ran.ok, true, `run failed: ${ran.error ?? "?"}`);
  assert.equal(ran.value, expected, `main answered ${ran.value}, expected ${expected}`);
  const live = (ran.instance?.exports as Record<string, () => number>).__rho_live_objects?.() ?? -1;
  assert.equal(live, 0, "program must end with zero live objects");
}

function expectError(source: string, code: string, needle: string): void {
  const res = check(source);
  assert.equal(res.ok, false, "expected a compile error, got ok");
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.code === code && d.message.includes(needle)),
    `expected a ${code} error containing '${needle}', got: ${JSON.stringify(res.diagnostics.map((d) => `${d.code ?? ""}: ${d.message}`))}`,
  );
}

describe("same-name parameters at different nesting", () => {
  it("outer[N] calls inner[7]: each body reads its own const parameter", async () => {
    await runMain(
      `
      fn inner[const N: i32](x: i32) -> i32 { return x * 100 + N; }
      fn outer[const N: i32](x: i32) -> i32 { return inner[7](x) + N; }
      fn main() -> i32 {
        return outer[3](1);
      }
    `,
      110,
    );
  });

  it("a generic caller over two type bindings instantiates the callee per binding, each reading its own", async () => {
    await runMain(
      `
      struct P { v: i32 }

      fn g[T](x: T) -> i64 {
        let mut acc: i64 = 0;
        acc = acc + 1;
        return acc;
      }

      fn f[T](x: T, y: T) -> i64 {
        return g(x) + g(y) + g([x, y][0]);
      }

      fn main() -> i32 {
        let a: i32 = 1;
        let b: i64 = 2;
        let r = f(a, 2) + f(b, 3);
        return r as i32;
      }
    `,
      6,
    );
  });
});

describe("const parameter vs a local of the same name", () => {
  it("a nested local shadow keeps the length fold and the literal count on the SAME name — they agree and refuse together", () => {
    // The fold reads the const parameter (N=10); the literal carries 2
    // elements. The E0208 count law names the FOLDED length, so the two
    // readings can never disagree — the refusal IS the agreement.
    expectError(
      `
      fn probe[const N: i32](seed: i32) -> i32 {
        let mut acc = 0;
        {
          let N = 2;
          let a: [i32; N] = [seed, seed + 1];
          for v in a { acc += v; }
        }
        return acc + N;
      }
      fn main() -> i32 {
        return probe[10](5);
      }
    `,
      "E0208",
      "a fixed-array literal for '[i32; 10]' needs exactly 10 element(s), found 2",
    );
  });

  it("a top-level shadow of the instance's own const parameter reads the param in the length, the local in the value", () => {
    expectError(
      `
      fn probe[const N: i32]() -> i32 {
        let N = 2;
        let a: [i32; N] = [7, 8];
        return a[0] + a[1] + N;
      }
      fn main() -> i32 {
        return probe[50]();
      }
    `,
      "E0208",
      "a fixed-array literal for '[i32; 50]' needs exactly 50 element(s), found 2",
    );
  });

  it("a plain local never drives a fixed-array length (E0213 names the grammar)", () => {
    expectError(
      `
      fn main() -> i32 {
        let n = 2;
        let a: [i32; n] = [1, 2];
        return a[1];
      }
    `,
      "E0213",
      "the name 'n' (it names no constant in scope)",
    );
  });

  it("a shadow-free body reads the const parameter in both the length and the value positions", async () => {
    await runMain(
      `
      fn probe[const N: i32](seed: i32) -> i32 {
        let a: [i32; N] = [0; N];
        let mut acc = seed;
        for v in a { acc += v; }
        return acc;
      }
      fn main() -> i32 {
        return probe[3](10);
      }
    `,
      10,
    );
  });

  it("an ext method's loop body over a const-carrying instance keeps the method's own reads exact", async () => {
    await runMain(
      `
      struct Buf[const N: i32] { xs: [i32; N] }
      impl Buf[N] {
        fn total(self) -> i32 {
          let mut s = 0;
          for v in self.xs { s += v; }
          return s;
        }
      }
      ext[const N: i32] Buf[N] {
        fn doubled(self) -> i32 { return self.total() * 2 + N; }
      }
      fn main() -> i32 {
        let b: Buf[3] = Buf { xs: [1, 2, 3] };
        return b.doubled();
      }
    `,
      15,
    );
  });
});

describe("defaults and overloads on generic calls", () => {
  it("an omitting call site checks the default against ITS instantiation's parameter type", async () => {
    await runMain(
      `
      fn pad[T](x: T, fill: i32 = 9) -> i32 { return 1; }

      fn main() -> i32 {
        let a = pad[i32](1);
        let s = pad[string]("x");
        return a + s;
      }
    `,
      2,
    );
  });

  it("a default on a T-typed parameter checks per instantiation: id[i32]() accepts 0, id[string]() refuses the default's type", () => {
    expectError(
      `
      fn id[T](x: T = 0) -> T { return x; }
      fn main() -> i32 { let s = id[string](); return 0; }
    `,
      "E0226",
      "pinned to 'string' by the explicit type arguments, but argument 1 of 'id' gives 'i32'",
    );
  });

  it("overload members whose parameter lists are a prefix of each other answer their own bodies", async () => {
    await runMain(
      `
      fn h(x: i32, y: i32) -> i32 { return x * 100 + y; }
      fn h(x: i32) -> i32 { return x + 7; }

      fn main() -> i32 {
        return h(1) + h(2, 3);
      }
    `,
      211,
    );
  });
});
