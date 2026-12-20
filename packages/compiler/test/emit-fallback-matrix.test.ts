import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The proof that binOpOpcode's four `default: return OP_UNREACHABLE` fallback
 * bodies are unreachable as claimed (cov4 listed them, not removed). The
 * emitter encodes every binop through one table keyed (operator, wasm type);
 * a combination the checker never produces would land in a default arm and
 * emit the `unreachable` instruction, whose execution traps. The proof has
 * two halves:
 *
 * - Negative: the checker refuses every route a default-arm operator could
 *   take. The float-only binops (`fmin`/`fmax`/`copysign`, the float math
 *   methods' lowering) cannot arrive with an integer wasm type — the methods
 *   do not exist on int receivers; the integer-only operators (the shifts,
 *   `rotl`/`rotr`/`shr_u`/`udiv`/`urem` of the int-method surface) cannot
 *   arrive with a float wasm type — the int methods have no float shape (the
 *   `rotl` refusal is pinned by bit-intrinsics; `udiv`/`urem`/`shr_u` and the
 *   three float math names are pinned here), and float shifts are pinned by
 *   checker.test.ts. V128 binops never reach the table at all — they
 *   dispatch through simdBinOpEnc, which throws loudly on a missing
 *   encoding.
 * - Positive: every (operator, wasm type) pair the checker ACCEPTS is driven
 *   through the real compiler and executed. A pair that landed in a default
 *   arm would trap the run and fail the test. The matrix spells each of the
 *   21 integer binop-table rows and the 13 float rows at their width (plus
 *   the four int-method unops the same method surface produces), each
 *   checked against its known value.
 */

async function runMain(source: string): Promise<string> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  (instance.exports["main"] as () => number)();
  return out;
}

function compileRejected(source: string, needle: string): void {
  const result = compile(source);
  assert.equal(result.ok, false, `expected rejection, compiled fine:\n${source}`);
  const all = result.diagnostics.map((d) => d.message).join(" | ");
  assert.ok(all.includes(needle), `refusal missing '${needle}': ${all}`);
}

/**
 * One matrix entry: `expr` checks against `expected` when `expected` is a
 * value (an `==` fold), or must itself be true when `expected` is `true`
 * (the comparison operators, whose result type is bool — rho has no
 * bool-to-int cast to fold through).
 */
type Op = [expr: string, expected: string];

/** The integer operator matrix, spelled per width (all same-type operands). */
const INT_OPS: Op[] = [
  ["a + b", "10"],
  ["a - b", "4"],
  ["a * b", "21"],
  ["a / b", "2"],
  ["a % b", "1"],
  ["a & b", "3"],
  ["a | b", "7"],
  ["a ^ b", "4"],
  ["a << c", "28"],
  ["na >> c", "-2"],
  ["(na as u32 >> 30) as i32", "3"],
  ["a.rotl(2)", "28"],
  ["a.rotr(1)", "-2147483645"],
  ["(na as u32 / b as u32) as i32", "1431655762"],
  ["(na as u32 % b as u32) as i32", "2"],
  ["one.clz()", "31"],
  ["eight.ctz()", "3"],
  ["bits.popcount()", "8"],
  ["wide.byteswap()", "1144201745"],
  ["a < b", "false"],
  ["b < a", "true"],
  ["b <= b", "true"],
  ["a >= b", "true"],
  ["a == a", "true"],
  ["a != b", "true"],
];

/** The i64 spellings of the same 25 operators. */
const INT64_OPS: Op[] = [
  ["a + b", "10"],
  ["a - b", "4"],
  ["a * b", "21"],
  ["a / b", "2"],
  ["a % b", "1"],
  ["a & b", "3"],
  ["a | b", "7"],
  ["a ^ b", "4"],
  ["a << c", "28"],
  ["na >> c", "-2"],
  ["(na as u64 >> 62) as i64", "3"],
  ["a.rotl(2)", "28"],
  ["a.rotr(1)", "-9223372036854775805"],
  ["(na as u64 / b as u64) as i64", "6148914691236517202"],
  ["(na as u64 % b as u64) as i64", "2"],
  ["one.clz()", "63"],
  ["eight.ctz()", "3"],
  ["bits.popcount()", "8"],
  ["wide.byteswap()", "4914309074801131520"],
  ["a < b", "false"],
  ["b < a", "true"],
  ["b <= b", "true"],
  ["a >= b", "true"],
  ["a == a", "true"],
  ["a != b", "true"],
];

/** The float operator matrix: arithmetic, the three math methods, comparisons. */
const FLOAT_OPS: Op[] = [
  ["a + b", "4.0"],
  ["a - b", "-1.0"],
  ["a * b", "3.75"],
  ["a / b", "0.6"],
  ["a.min(b)", "1.5"],
  ["a.max(b)", "2.5"],
  ["na.copysign(a)", "1.5"],
  ["a < b", "true"],
  ["b < a", "false"],
  ["b <= b", "true"],
  ["a >= b", "false"],
  ["a == a", "true"],
  ["a != b", "true"],
];

describe("emit: the binop encoding table is complete over the checker's accepted pairs", () => {
  it("every accepted integer operator at both widths encodes and runs (hole: the default arms were 'listed not removed' — the proof that no accepted pair reaches them is the full matrix executing without a trap; class a)", async () => {
    const lines: string[] = [];
    const block = (decl: string, ops: Op[], tag: string): number => {
      lines.push(`  ${decl}`);
      let n = 0;
      for (const [expr, expected] of ops) {
        const where = `${tag}#${n} ${expr}`;
        if (expected === "true") {
          lines.push(`  if (${expr}) { t += 1; } else { println("${where}"); }`);
        } else if (expected === "false") {
          lines.push(`  if !(${expr}) { t += 1; } else { println("${where}"); }`);
        } else {
          lines.push(`  if (${expr} == ${expected}) { t += 1; } else { println("${where} = \${${expr}}"); }`);
        }
        n += 1;
      }
      return n;
    };
    // i32: a=7 b=3 c=2 na=-8 one=1 eight=8 bits=255 wide=0x11223344
    let expect = 0;
    expect += block(
      "let a = 7; let b = 3; let c = 2; let na = 0 - 8; let one = 1; let eight = 8; let bits = 255; let wide = 0x11223344;",
      INT_OPS,
      "i32",
    );
    expect += block(
      "let a = 7i64; let b = 3i64; let c = 2i64; let na = 0i64 - 8i64; let one = 1i64; let eight = 8i64; let bits = 255i64; let wide = 0x11223344i64;",
      INT64_OPS,
      "i64",
    );
    expect += block(
      "let a = 1.5f32; let b = 2.5f32; let na = 0.0f32 - 1.5f32;",
      FLOAT_OPS,
      "f32",
    );
    expect += block(
      "let a = 1.5; let b = 2.5; let na = 0.0 - 1.5;",
      FLOAT_OPS,
      "f64",
    );
    const src = `fn main() -> i32 {
  let mut t = 0;
${lines.join("\n")}
  println("\${t}");
  0
}
`;
    const out = await runMain(src);
    assert.equal(out.trim(), String(expect), "every accepted (operator, width) pair encoded and ran");
  });

  it("the float math methods do not exist on int receivers — the only route fmin/fmax/copysign could reach an integer encoding (hole: min/max/copysign were unpinned; sqrt was the only pinned name of the gate; class b)", () => {
    compileRejected("fn main() -> i32 { let m = 3.min(5); return m; }", "type 'i32' has no method 'min'");
    compileRejected("fn main() -> i32 { let m = 3.max(5); return m; }", "type 'i32' has no method 'max'");
    compileRejected(
      "fn main() -> i32 { let m = 3.copysign(5); return m; }",
      "type 'i32' has no method 'copysign'",
    );
  });

  it("the retired unsigned method names have no float shape — the pointed refusal names the unsigned word, not a bare no-method (class b)", () => {
    compileRejected(
      "fn main() -> f32 { return 1.5f32.udiv(2.0f32); }",
      "type 'f32' has no method 'udiv'",
    );
    compileRejected(
      "fn main() -> f32 { return 1.5f32.shr_u(1.0f32); }",
      "type 'f32' has no method 'shr_u'",
    );
    compileRejected(
      "fn main() -> f64 { return 1.5.urem(2.0); }",
      "type 'f64' has no method 'urem'",
    );
  });
});
