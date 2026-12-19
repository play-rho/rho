import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The literal re-inference arms of overload resolution that no suite walked:
 * when several candidates share the call's arity, the arguments are checked
 * context-free and a candidate is accepted when every argument EQUALS its
 * parameter type or is a type-less literal form that can re-infer under the
 * parameter (`overloadArgAccepts`). The collection literals (array, set, map,
 * tuple) re-infer element-wise — including nested elements — a negated
 * integer literal re-infers by its operand's magnitude except that the
 * unsigned-only targets (`byte`) refuse it outright — a negated literal
 * never spells a byte — and a float literal re-infers to f32/f64 only.
 * Pinned both ways: the winner actually runs, and the no-match/ambiguity
 * refusals carry the exact argument-type list.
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

describe("overloads: collection-literal arguments re-infer under a candidate", () => {
  it("an unsuffixed array literal picks the array member and runs with the re-inferred element type", async () => {
    // Context-free, `[1, 2, 3]` is Array[i32]; the Array[i64] member accepts
    // it by re-inference, and the call must actually RUN as Array[i64] —
    // the element values ride the widened width.
    await runMain(
      `fn take(xs: Array[i64]) -> i64 { xs[0] + xs[2] }
      fn take(s: string) -> i64 { 1000 }
      fn main() -> i64 { return take([1, 2, 3]); }`,
      4n,
    );
  });

  it("a nested array literal re-infers per element, at every depth", async () => {
    // Array[Array[i64]]: the outer literal re-infers its element type, and
    // each inner literal re-infers under THAT. A half-hearted adaptation
    // that re-typed only the outer literal would leave the inner elements
    // i32 and refuse the call.
    await runMain(
      `fn take(xs: Array[Array[i64]]) -> i64 { xs[0][1] + xs[1][0] }
      fn take(s: string) -> i64 { 1000 }
      fn main() -> i64 { return take([[1, 2], [3, 4]]); }`,
      5n,
    );
  });

  it("an unsuffixed set literal picks the set member and runs", async () => {
    await runMain(
      `fn take(s: Set[i64]) -> i64 { s.len() as i64 * 10 + (if s.has(2) { 1 } else { 0 }) }
      fn take(n: i64) -> i64 { 1000 }
      fn main() -> i64 { return take({1, 2, 3}); }`,
      31n,
    );
  });

  it("an unsuffixed map literal picks the map member and runs with re-inferred key and value types", async () => {
    await runMain(
      `fn take(m: Map[string, i64]) -> i64 { m.len() as i64 * 10 + (match m.get("b") { Some(v) => v, None => 0 }) }
      fn take(n: i64) -> i64 { 1000 }
      fn main() -> i64 { return take({"a": 1, "b": 2}); }`,
      22n,
    );
  });

  it("an unsuffixed tuple literal picks the tuple member and runs per position", async () => {
    // The tuple re-infers each position independently: element 1 widens to
    // i64 while element 0 stays i32.
    await runMain(
      `fn take(t: (i32, i64)) -> i64 { t.0 as i64 + t.1 }
      fn take(n: i64) -> i64 { 1000 }
      fn main() -> i64 { return take((7, 3i64)); }`,
      10n,
    );
  });

  it("an unsuffixed float literal picks the float member over an integer one and runs", async () => {
    await runMain(
      `fn take(x: f32) -> i32 { (x * 2.0) as i32 }
      fn take(n: i64) -> i32 { 1000 }
      fn main() -> i32 { return take(1.5); }`,
      3,
    );
  });

  it("a negated literal re-infers by its operand's magnitude, so -300 skips the byte member", async () => {
    // The negated-literal arm reads the operand's magnitude: 300 does not
    // fit byte, so the i64 member is the only candidate left — the call
    // resolves and runs as i64.
    await runMain(
      `fn take(a: byte) -> i64 { 1000 }
      fn take(a: i64) -> i64 { a }
      fn main() -> i64 { return take(-300); }`,
      -300n,
    );
  });

  it("a negated literal never spells a byte: -1 resolves to the i64 member and runs", async () => {
    // byte's domain holds no negative value, so the byte candidate refuses
    // a negated literal outright — the operand's magnitude is irrelevant.
    // The literal names -1, an i64: exactly one member accepts and the
    // call runs as i64.
    await runMain(
      `fn take(a: byte) -> i64 { 1000 }
      fn take(a: i64) -> i64 { a }
      fn main() -> i64 { return take(-1); }`,
      -1n,
    );
  });

  it("a negated literal over byte/f64 resolves to the float member (byte refuses, f64 takes the spelling)", async () => {
    // With byte out of the running, the `f32`/`f64` members' any-integer-
    // spelling acceptance is no longer a tie: -1 resolves to f64 and runs.
    await runMain(
      `fn take(a: byte) -> f64 { 1000.0 }
      fn take(a: f64) -> f64 { a }
      fn main() -> i32 { return (take(-1) + 1.0) as i32; }`,
      0,
    );
  });

  it("a negated literal inside an array element refuses Array[byte] and runs as Array[i64]", async () => {
    // The element re-inference recurses through the same negated-literal
    // arm, so `[-1]` cannot re-infer to Array[byte] either.
    await runMain(
      `fn take(xs: Array[byte]) -> i64 { 1000 }
      fn take(xs: Array[i64]) -> i64 { xs[0] }
      fn main() -> i64 { return take([-1]); }`,
      -1n,
    );
  });

  it("a negated literal inside a set element refuses Set[byte] and runs as Set[i64]", async () => {
    // Same recursion through the same arm (the element walk is the
    // identical `overloadArgAccepts` call the array arm makes).
    await runMain(
      `fn take(s: Set[byte]) -> i64 { 1000 }
      fn take(s: Set[i64]) -> i64 { s.len() as i64 }
      fn main() -> i64 { return take({-1, -2}); }`,
      2n,
    );
  });

  it("a negated literal in a tuple position refuses the byte position and runs as i64", async () => {
    // Per-position re-inference: only the byte position must refuse; the
    // string position matches both members so the negated element alone
    // decides.
    await runMain(
      `fn take(t: (byte, string)) -> i64 { 1000 }
      fn take(t: (i64, string)) -> i64 { t.0 }
      fn main() -> i64 { return take((-1, "x")); }`,
      -1n,
    );
  });

  it("a positive literal still re-infers to byte where it fits", async () => {
    // The byte refusal is about negation, not byte: `1` re-infers to byte
    // (the string argument rules out the i64 member) and the call runs as
    // byte.
    await runMain(
      `fn take(a: byte, s: string) -> i64 { a as i64 }
      fn take(a: i64, b: i64) -> i64 { 1000 }
      fn main() -> i64 { return take(1, "x"); }`,
      1n,
    );
  });

  it("an unsuffixed positive integer fitting byte and i64 stays ambiguous", () => {
    // The valve the byte refusal must not close: a positive literal fits
    // both members, so the ambiguity valve names the fix.
    expectCheckerError(
      `fn take(a: byte) -> i32 { 1 }
      fn take(a: i64) -> i32 { 2 }
      fn main() -> i32 { return take(1); }`,
      "call to 'take' is ambiguous between 'take(byte) -> i32' and 'take(i64) -> i32'; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches",
      "E0205",
    );
  });

  it("an explicit suffix overrides the re-inference and pins the member", async () => {
    // `1i64` carries its own type: only the i64 member EQUALS it, so the
    // suffix — not the re-inference — decides.
    await runMain(
      `fn take(a: i32) -> i32 { 10 }
      fn take(a: i64) -> i32 { 20 }
      fn main() -> i32 { return take(1i64); }`,
      20,
    );
  });
});

describe("overloads: the collection-literal refusals keep their voices", () => {
  it("an array literal whose elements fit no member reports no-match with the spelled element type", () => {
    expectCheckerError(
      `fn take(xs: Array[i64]) -> i32 { 1 }
      fn take(s: string) -> i32 { 2 }
      fn main() -> i32 { return take([true, false]); }`,
      "no overload of 'take' matches the argument types (Array[bool]); declared as 'take(Array[i64]) -> i32', 'take(string) -> i32'",
      "E0205",
    );
  });

  it("a set literal whose element fits no member reports no-match with the spelled set type", () => {
    expectCheckerError(
      `fn take(s: Set[i64]) -> i32 { 1 }
      fn take(n: i64) -> i32 { 2 }
      fn main() -> i32 { return take({true, false}); }`,
      "no overload of 'take' matches the argument types (Set[bool]); declared as 'take(Set[i64]) -> i32', 'take(i64) -> i32'",
      "E0205",
    );
  });

  it("a map literal whose value type fits no member reports no-match with the spelled map type", () => {
    expectCheckerError(
      `fn take(m: Map[string, i64]) -> i32 { 1 }
      fn take(n: i64) -> i32 { 2 }
      fn main() -> i32 { return take({"a": true}); }`,
      "no overload of 'take' matches the argument types (Map[string, bool]); declared as 'take(Map[string, i64]) -> i32', 'take(i64) -> i32'",
      "E0205",
    );
  });

  it("a tuple literal with a mismatched element reports no-match with the spelled tuple type", () => {
    expectCheckerError(
      `fn take(t: (i32, i32)) -> i32 { t.0 }
      fn take(n: i64) -> i32 { 2 }
      fn main() -> i32 { return take((1, true)); }`,
      "no overload of 'take' matches the argument types ((i32, bool)); declared as 'take((i32, i32)) -> i32', 'take(i64) -> i32'",
      "E0205",
    );
  });

  it("an integer literal fitting several integer members is ambiguous, naming both spellings", () => {
    // The re-inference boundary: an unsuffixed integer accepts EVERY
    // integer/float member it fits, so two integer members cannot be told
    // apart by the literal alone — the ambiguity valve names the fix.
    expectCheckerError(
      `fn take(a: i32) -> i32 { 1 }
      fn take(a: i64) -> i32 { 2 }
      fn main() -> i32 { return take(1); }`,
      "call to 'take' is ambiguous between 'take(i32) -> i32' and 'take(i64) -> i32'; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches",
      "E0205",
    );
  });

  it("a float literal fitting both float members is ambiguous, naming both spellings", () => {
    expectCheckerError(
      `fn take(a: f32) -> i32 { 1 }
      fn take(a: f64) -> i32 { 2 }
      fn main() -> i32 { return take(1.5); }`,
      "call to 'take' is ambiguous between 'take(f32) -> i32' and 'take(f64) -> i32'; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches",
      "E0205",
    );
  });

  it("an unsuffixed integer never re-infers to a string member (the re-inference boundary)", () => {
    // The hard boundary of the re-inference law: numbers are numbers. A
    // member whose parameter is `string` cannot take `1`, so a set of only
    // string-typed members refuses with the argument's own default type.
    expectCheckerError(
      `fn take(s: string) -> i32 { 1 }
      fn take(a: string, b: string) -> i32 { 2 }
      fn main() -> i32 { return take(1, 2); }`,
      "argument 1 of 'take': expected 'string', found 'i32'",
    );
  });
});
