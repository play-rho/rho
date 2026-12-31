import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The float literal fit law (E0209): a literal that rounds — IEEE
 * round-to-nearest, ties to even — to infinity, or a non-zero literal that
 * rounds to zero, refuses at compile time instead of silently compiling to
 * `inf` or `0.0` (where an out-of-range integer literal already refused).
 * The refusal names the two nearest representable neighbors, with `inf` and
 * `0.0` spelled explicitly. The width is the literal's own: a suffix
 * decides, an expected `f32`/`f64` types an unsuffixed literal, and without
 * either the literal is f64 — so the same digits can pass at f64 and refuse
 * at f32.
 */

const F64_OVERFLOW = "float literal '1e999' rounds to infinity in f64 — the nearest representable neighbors are '1.7976931348623157e308' and 'inf'";
const F64_UNDERFLOW = "float literal '1e-400' rounds to zero in f64 — the nearest representable neighbors are '0.0' and '5e-324'";
const F32_OVERFLOW = "float literal '1e300f32' rounds to infinity in f32 — the nearest representable neighbors are '3.4028234663852886e38' and 'inf'";
const F32_UNDERFLOW = "float literal '1e-320f32' rounds to zero in f32 — the nearest representable neighbors are '0.0' and '1.401298464324817e-45'";

/** Compile-and-run `body` inside a main that returns 0, printing the value. */
async function printOf(expr: string): Promise<string> {
  const result = compile(`fn main() -> i32 {\n  println(${expr});\n  return 0;\n}\n`);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics)}`);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (text) => (printed += text));
  (instance.exports["main"] as () => void)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  return printed;
}

/** The E0209 diagnostics of a compile, asserted non-empty. */
function fitErrors(result: { ok: boolean; diagnostics: readonly { code?: string; message: string }[] }): readonly { code?: string; message: string }[] {
  const hits = result.diagnostics.filter((d) => d.code === "E0209");
  assert.ok(hits.length > 0, JSON.stringify(result.diagnostics));
  return hits;
}

describe("float literal fit: the f64 refusals", () => {
  it("1e999 refuses, naming the largest finite value and 'inf'", () => {
    const result = check("fn main() -> i32 { let x: f64 = 1e999; return 0; }");
    assert.equal(result.ok, false);
    const hits = fitErrors(result);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.message, F64_OVERFLOW);
  });

  it("1e-400 refuses, naming '0.0' and the smallest subnormal", () => {
    const result = check("fn main() -> i32 { let x: f64 = 1e-400; return 0; }");
    assert.equal(result.ok, false);
    const hits = fitErrors(result);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.message, F64_UNDERFLOW);
  });

  it("a negated spelling refuses on the literal's own digits; the sign rides the unary operator", () => {
    // In expression position the grammar folds a leading '-' into integer
    // literals only, so the float literal the checker sees is `1e999` and
    // the refusal speaks of its digits at the positive fate; the negation
    // applies to what the refusal left unnamed.
    const neg = check("fn main() -> i32 { let x: f64 = -1e999; return 0; }");
    assert.equal(neg.ok, false);
    assert.equal(fitErrors(neg)[0]!.message, F64_OVERFLOW);
    // The PATTERN grammar does fold the sign into the float literal, and
    // there the signed fate speaks: the folded value rounds to -infinity /
    // negative zero at the scrutinee's width.
    const pattern = check(
      "fn main() -> i32 { return match 1.0 { -1e999 => 1, _ => 0 }; }",
    );
    assert.equal(pattern.ok, false);
    assert.equal(
      fitErrors(pattern)[0]!.message,
      "float literal '-1e999' rounds to -infinity in f64 — the nearest representable neighbors are '1.7976931348623157e308' and 'inf'",
    );
    const negZero = check(
      "fn main() -> i32 { return match 1.0 { -1e-400 => 1, _ => 0 }; }",
    );
    assert.equal(negZero.ok, false);
    assert.equal(
      fitErrors(negZero)[0]!.message,
      "float literal '-1e-400' rounds to negative zero in f64 — the nearest representable neighbors are '0.0' and '5e-324'",
    );
  });

  it("1e308 and 1e-308 compile and print their exact values", async () => {
    assert.equal(await printOf("1e308"), "1e308\n");
    assert.equal(await printOf("1e-308"), "1e-308\n");
  });

  it("the boundary spellings of the f32 neighbors compile at f64", async () => {
    // The largest f64 subnormal, the smallest f64 subnormal and the largest
    // finite f32 value-as-f64 are all exactly representable f64 literals.
    assert.equal(await printOf("5e-324"), "5e-324\n");
    assert.equal(await printOf("3.4028234663852886e38"), "3.4028234663852886e38\n");
  });

  it("a zero-literal spelling never refuses: 0e999 compiles to 0.0", async () => {
    // The law refuses a NON-ZERO literal that rounds to zero; a spelling
    // whose digits are zero is zero at any exponent.
    assert.equal(await printOf("0e999"), "0.0\n");
    assert.equal(await printOf("0.0e-400"), "0.0\n");
  });

  it("an unsuffixed literal under an f32 expectation answers at f32's width", async () => {
    // 1e-320 is a nonzero f64 subnormal — legal unsuffixed — but the f32
    // expectation rounds it to zero, so the refusal is the f32 one.
    const tiny = check("fn main() -> i32 { let x: f32 = 1e-320; return 0; }");
    assert.equal(tiny.ok, false);
    assert.equal(
      fitErrors(tiny)[0]!.message,
      "float literal '1e-320' rounds to zero in f32 — the nearest representable neighbors are '0.0' and '1.401298464324817e-45'",
    );
    const big = check("fn main() -> i32 { let x: f32 = 1e300; return 0; }");
    assert.equal(big.ok, false);
    assert.equal(
      fitErrors(big)[0]!.message,
      "float literal '1e300' rounds to infinity in f32 — the nearest representable neighbors are '3.4028234663852886e38' and 'inf'",
    );
    // The same digits unsuffixed at f64 compile and print.
    assert.equal(await printOf("1e-320"), "1e-320\n");
  });
});

describe("float literal fit: the f32 refusals", () => {
  it("1e300f32 refuses, naming the largest finite f32 and 'inf'", () => {
    const result = check("fn main() -> i32 { let x: f32 = 1e300f32; return 0; }");
    assert.equal(result.ok, false);
    const hits = fitErrors(result);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.message, F32_OVERFLOW);
  });

  it("1e-320f32 refuses, naming '0.0' and the smallest f32 subnormal", () => {
    const result = check("fn main() -> i32 { let x: f32 = 1e-320f32; return 0; }");
    assert.equal(result.ok, false);
    const hits = fitErrors(result);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.message, F32_UNDERFLOW);
  });

  it("the boundary spellings compile: the largest f32, its next-down neighbor", async () => {
    // The prints are f32's own shortest round-trip spellings — not the f64
    // digits the source wrote.
    assert.equal(await printOf("3.4028234663852886e38f32"), "3.4028235e38\n");
    assert.equal(await printOf("3.40282326790184e38f32"), "3.4028233e38\n");
    assert.equal(await printOf("1.1754943508222875e-38f32"), "1.1754944e-38\n");
  });

  it("a plain f32-typed call argument refuses like a binding", () => {
    const result = check(
      "fn scale(x: f32) -> i32 { return x as i32; }\nfn main() -> i32 { return scale(1e300); }",
    );
    assert.equal(result.ok, false);
    assert.match(fitErrors(result)[0]!.message, /rounds to infinity in f32/);
  });
});

describe("float literal fit: the law reaches every literal position", () => {
  it("a const initializer refuses", () => {
    const result = check("const BIG: f64 = 1e999;\nfn main() -> i32 { return 0; }");
    assert.equal(result.ok, false);
    assert.equal(fitErrors(result).length, 1);
  });

  it("a default parameter value refuses", () => {
    const result = check("fn pad(x: f64 = 1e999) -> f64 { return x; }\nfn main() -> i64 { return 0; }");
    assert.equal(result.ok, false);
    assert.equal(fitErrors(result).length, 1);
  });

  it("a match pattern refuses at the scrutinee's width", () => {
    const result = check(
      "fn main() -> i32 { return match 1.0 { 1e999 => 1, _ => 0 }; }",
    );
    assert.equal(result.ok, false);
    const hits = result.diagnostics.filter((d) => d.code === "E0209");
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.message, F64_OVERFLOW);
  });

  it("an array literal element refuses", () => {
    const result = check("fn main() -> i64 { let xs = [1e999]; return 0; }");
    assert.equal(result.ok, false);
    assert.equal(fitErrors(result).length, 1);
  });

  it("a refit at the other width reports once per width: overload adaptation retypes the literal", () => {
    // The plain call above covers the f32 binding; here the SAME literal
    // object is refused twice through distinct diagnostics (one per
    // written site), never deduplicated away.
    const result = check(
      "fn main() -> i64 {\n  let a: f64 = 1e999;\n  let b: f64 = 1e999;\n  return 0;\n}",
    );
    assert.equal(result.ok, false);
    assert.equal(fitErrors(result).length, 2, JSON.stringify(result.diagnostics));
  });

  it("an integer literal out of range still refuses with its own law (the fit law adds the float half)", () => {
    const result = check("fn main() -> i32 { let x: i32 = 99999999999999; return 0; }");
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.message.includes("is out of range for i32")));
  });
});
