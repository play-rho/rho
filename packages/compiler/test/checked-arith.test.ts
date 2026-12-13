import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The checked arithmetic methods (`checked_add` and friends on i32/i64):
 * each answers Option[T] — Some of the mathematical result when it fits T,
 * None on overflow. The laws pinned here at the exact boundaries (the same
 * laws documented on CHECKED_ARITH_OPS in checker.ts and lived by the
 * rho-written std/checked.rho layer):
 * - add/sub: None when the result leaves T's range (MAX+1, MIN-1);
 * - mul: None unless the product fits; MIN * -1 is THE overflow in both
 *   widths, MAX * -1 is fine;
 * - div: None for a zero divisor AND for MIN / -1 (the corner the raw
 *   operator traps on); every other division answers Some;
 * - rem: None only for a zero divisor — MIN % -1 is defined here as 0,
 *   exactly what wasm's rem_s and Rust's checked_rem answer.
 * Byte arithmetic stays as-is (silent wrap): these are the demanding-code
 * forms for the wide integers.
 *
 * Every case compiles, runs and checks the leak counter — the Option results
 * are heap objects, so a lost Some payload would show up as a live object.
 */
async function runMatch(source: string, expected: number): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice(), () => {});
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(BigInt(value), BigInt(expected));
  assert.equal(live(), 0, "program must end with zero live objects");
}

/**
 * A main that answers `someAnswer` when op(a, b) is Some with payload `want`
 * (null = do not check the payload), `noneAnswer` when it is None. Each
 * answer is a distinct return value, so the assertion pins exactly which
 * arm ran — a wrapped result that happens to look right cannot fake a Some.
 */
function probe(width: "i32" | "i64", a: string, op: string, b: string, want: string | null, someAnswer: number, noneAnswer: number): string {
  // Plain integer operands take the width suffix here; compound spellings
  // ("-9223372036854775807i64 - 1") carry their own.
  const suf = (operand: string) => (width === "i64" && /^-?[0-9]+$/.test(operand) ? "i64" : "");
  const ret = width === "i64" ? "i64" : "";
  const payloadCheck = want === null ? "" : `      if v != ${want} {\n        return ${someAnswer + 1};\n      }\n`;
  return `fn main() -> ${width} {
  let a = ${a}${suf(a)};
  let b = ${b}${suf(b)};
  match a.checked_${op}(b) {
    Some(v) => {
${payloadCheck}      return ${someAnswer}${ret};
    }
    None => {
      return ${noneAnswer}${ret};
    }
  }
}
`;
}

function reject(source: string, messagePart: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(result.diagnostics.some((d) => d.message.includes(messagePart)), JSON.stringify(result.diagnostics));
}

describe("checked arithmetic: i32 boundaries", () => {
  // [a, op, b, Some payload (null = don't check), someAnswer, noneAnswer, expected]
  const cases: [string, string, string, string | null, number, number, number][] = [
    ["2147483647", "add", "1", null, 11, 99, 99], // MAX + 1 wraps -> None
    ["2147483646", "add", "1", "2147483647", 11, 99, 11], // MAX-1 + 1 -> Some(MAX)
    ["-2147483647 - 1", "add", "-1", null, 12, 98, 98], // MIN + -1 wraps -> None
    ["-2147483647 - 1", "add", "2147483647", "-1", 12, 98, 12], // MIN + MAX -> Some(-1)
    ["-2147483647 - 1", "sub", "1", null, 13, 97, 97], // MIN - 1 wraps -> None
    ["2147483647", "sub", "-1", null, 14, 96, 96], // MAX - -1 wraps -> None
    ["-2147483647 - 1", "sub", "-2147483647 - 1", "0", 14, 96, 14], // MIN - MIN -> Some(0)
    ["-2147483647 - 1", "mul", "-1", null, 15, 95, 95], // MIN * -1: THE overflow -> None
    ["2147483647", "mul", "-1", "-2147483647", 15, 95, 15], // MAX * -1 is fine
    ["65536", "mul", "65536", null, 16, 94, 94], // 2^16 * 2^16 leaves i32 -> None
    ["-2147483647 - 1", "div", "-1", null, 17, 93, 93], // MIN / -1: the div corner -> None
    ["-2147483647 - 1", "div", "2", "-1073741824", 17, 93, 17], // MIN / 2 exact
    ["5", "div", "0", null, 18, 42, 42], // zero divisor -> None, no trap
    ["-2147483647 - 1", "rem", "-1", "0", 19, 92, 19], // MIN % -1 is defined: Some(0)
    ["5", "rem", "0", null, 20, 41, 41], // zero divisor -> None, no trap
    ["7", "rem", "-2", "1", 20, 41, 20], // sign of rem follows the dividend
  ];
  for (const [a, op, b, want, someAnswer, noneAnswer, expected] of cases) {
    it(`i32 checked_${op}(${a}, ${b})`, async () => {
      await runMatch(probe("i32", a, op, b, want, someAnswer, noneAnswer), expected);
    });
  }
});

describe("checked arithmetic: i64 boundaries", () => {
  const cases: [string, string, string, string | null, number, number, number][] = [
    ["9223372036854775807", "add", "1", null, 11, 99, 99], // MAX + 1 wraps -> None
    ["9223372036854775806", "add", "1", "9223372036854775807", 11, 99, 11], // MAX-1 + 1 -> Some(MAX)
    ["-9223372036854775807i64 - 1", "add", "-1", null, 12, 98, 98], // MIN + -1 wraps -> None
    ["-9223372036854775807i64 - 1", "mul", "-1", null, 15, 95, 95], // MIN * -1: THE overflow -> None
    ["123456789", "mul", "-1", "-123456789", 15, 95, 15], // ordinary negation is fine
    ["-9223372036854775807i64 - 1", "div", "-1", null, 17, 93, 93], // MIN / -1: the div corner -> None
    ["-9223372036854775807i64 - 1", "div", "2", "-4611686018427387904", 17, 93, 17], // MIN / 2 exact
    ["9223372036854775807", "rem", "0", null, 20, 41, 41], // zero divisor -> None, no trap
    ["-9223372036854775807i64 - 1", "rem", "-1", "0", 19, 92, 19], // MIN % -1 is defined: Some(0)
    ["-9223372036854775807i64 - 1", "sub", "1", null, 13, 97, 97], // MIN - 1 wraps -> None
    ["9223372036854775807", "sub", "-1", null, 14, 96, 96], // MAX - -1 wraps -> None
  ];
  for (const [a, op, b, want, someAnswer, noneAnswer, expected] of cases) {
    it(`i64 checked_${op}(${a}, ${b})`, async () => {
      await runMatch(probe("i64", a, op, b, want, someAnswer, noneAnswer), expected);
    });
  }
});

describe("checked arithmetic: surface", () => {
  it("rejects a checked method with the wrong argument type", () => {
    reject(
      `fn main() -> i32 {
        let x = 5;
        match x.checked_add(1i64) {
          Some(v) => {
            return v;
          }
          None => {
            return 0;
          }
        }
      }`,
      "checked method 'checked_add' argument",
    );
  });

  it("rejects a checked method with wrong arity", () => {
    reject(
      `fn main() -> i32 {
        let x = 5;
        match x.checked_add() {
          Some(v) => {
            return v;
          }
          None => {
            return 0;
          }
        }
      }`,
      "expects 1 argument",
    );
    reject(
      `fn main() -> i32 {
        let x = 5;
        match x.checked_add(1, 2) {
          Some(v) => {
            return v;
          }
          None => {
            return 0;
          }
        }
      }`,
      "expects 1 argument",
    );
  });

  it("rejects checked methods on byte (byte arithmetic stays as-is)", () => {
    reject(
      `fn main() -> i32 {
        let b: byte = 200;
        return b.checked_add(100).len();
      }`,
      "no method",
    );
  });

  it("rejects checked method values (built-in methods are not first-class)", () => {
    reject(
      `fn main() -> i32 {
        let x = 5;
        let g = x.checked_add;
        return 0;
      }`,
      "method values",
    );
  });

  it("a checked result feeds the leak counter: a dropped Some stays balanced", async () => {
    await runMatch(
      `fn main() -> i32 {
        let mut i = 0;
        let mut hits = 0;
        while i < 1000 {
          match i.checked_add(1) {
            Some(v) => {
              if v == i + 1 {
                hits += 1;
              }
            }
            None => {
              hits += 100;
            }
          }
          i += 1;
        }
        return hits;
      }`,
      1000,
    );
  });
});
