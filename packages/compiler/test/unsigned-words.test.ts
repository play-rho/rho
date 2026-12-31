import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The unsigned word types' boundaries: `u32` (an i32 word the unsigned
 * instructions read) and `u64` (the i64 twin). Every case runs the REAL
 * pipeline (compile + instantiate + call) and pins the exact answer at the
 * documented boundary — wrap, shift, compare, divide, convert — and the
 * checker pins refuse the crossings the widening lattice withholds.
 *
 * The laws, stated once:
 * - arithmetic wraps modulo the width (all ones + 1 is 0); the type carries
 *   no checked_* row (the wrap IS the law).
 * - `/ %` read BOTH operands unsigned and trap only on a zero divisor;
 *   `>>` shifts zeros in; `< <= > >=` read BOTH operands unsigned.
 * - the value formats as its UNSIGNED decimal (`${w}`, the spec printers
 *   included); the all-ones words print 4294967295 / 18446744073709551615.
 * - conversions: `u32 -> i64` and `u32 -> u64` ZERO-extend (4294967295
 *   stays itself, never the signed -1); `i32 -> u64` SIGN-extends the
 *   pattern (-1 as u64 is all ones); `u64 -> f32/f64` ride the UNSIGNED
 *   conversions (all ones is 2^64 as a double); `u64 -> i32/u32` wrap to
 *   the low 32 bits.
 * - the crossings the lattice refuses: i32 with u32 mixes only under `as`,
 *   i32 into u64 stays explicit (the sign would have to be reinterpreted),
 *   u64 into i64 likewise — and a literal at each width's edge spells
 *   directly, hex range-checked like decimals.
 */

async function runI64(source: string): Promise<bigint> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  return (instance.exports["main"] as () => bigint)();
}

async function runI32(source: string): Promise<number> {
  return Number(await runI64(source));
}

async function runStr(source: string): Promise<string> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    out += t;
  });
  (instance.exports["main"] as () => unknown)();
  return out;
}

const rejects = (source: string, needle: string, code = "E0208"): void => {
  const result = compile(source);
  assert.equal(result.ok, false, `expected rejection, compiled fine:\n${source}`);
  const all = result.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ");
  assert.match(all, new RegExp(needle));
  if (code !== "") {
    assert.ok(result.diagnostics.some((d) => d.code === code), `expected a ${code}, got: ${all}`);
  }
};

describe("u32: the wrap law at every boundary", () => {
  it("all ones + 1 wraps to 0; the max values spell directly", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let mut w: u32 = 4294967295u32;
          if (w + 1u32) != 0u32 { return 1; }
          if (w * 2u32) != 4294967294u32 { return 2; }
          if (0u32 - 1u32) != w { return 3; }
          return 0;
        }
      `),
      0,
    );
  });

  it("a u32 compound assignment wraps, a u32 field and element too", async () => {
    assert.equal(
      await runI32(`
        struct S { w: u32 }
        fn main() -> i32 {
          let mut x: u32 = 4294967295u32;
          x += 1;
          if x != 0u32 { return 1; }
          let mut s = S { w: 4294967295u32 };
          s.w += 2u32;
          if s.w != 1u32 { return 2; }
          let mut a: Array[u32] = Array.new();
          a.push(4294967295u32);
          a[0] += 3u32;
          if a[0] != 2u32 { return 3; }
          return 0;
        }
      `),
      0,
    );
  });

  it("0x100000000u32 is refused; the u32 edge spells in hex", () => {
    rejects("fn main() -> i32 { let x: u32 = 0x100000000u32; return 0; }", "integer literal 0x100000000u32 is out of range for u32 \\(0..4294967295\\)");
    const ok = check("fn main() -> i32 { let x: u32 = 0xFFFFFFFFu32; return x as i32; }");
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });
});

describe("u64: the wrap law and the unsigned instructions", () => {
  it("all ones + 1 wraps to 0; MIN-style corners cannot fault", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let w: u64 = 18446744073709551615u64;
          if (w + 1u64) != 0u64 { return 1; }
          if (w / 3u64) != 6148914691236517205u64 { return 2; }
          if (w % 7u64) != 1u64 { return 3; }
          if (w >> 60) != 15u64 { return 4; }
          if !(w > 1u64) { return 5; }
          if !(0u64 < w) { return 6; }
          return 0;
        }
      `),
      0,
    );
  });

  it("the all-ones word prints and hex-specs as its unsigned decimal", async () => {
    assert.equal(
      await runStr(`
        fn main() -> i32 {
          print("\${18446744073709551615u64}");
          print(" ");
          print("\${(0 - 1i64) as u64}");
          print(" ");
          print("\${(18446744073709551615u64):x}");
          print(" ");
          print("\${(4294967295u32):x}");
          return 0;
        }
      `),
      "18446744073709551615 18446744073709551615 ffffffffffffffff ffffffff",
    );
  });

  it("the signed reading of a u64 word formats as its unsigned decimal through the cast", async () => {
    assert.equal(
      await runStr(`
        fn main() -> i32 {
          let w: u64 = (0 - 1i64) as u64;
          print("\${w}");
          return 0;
        }
      `),
      "18446744073709551615",
    );
  });
});

describe("the unsigned conversions at their boundaries", () => {
  it("u32 -> i64 and u32 -> u64 zero-extend; the crossing stays lossless", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let w: u32 = 4294967295u32;
          let wide: i64 = w;
          if wide != 4294967295i64 { return 1; }
          let up: u64 = w;
          if up != 4294967295u64 { return 2; }
          if (w as i64) != 4294967295i64 { return 3; }
          return 0;
        }
      `),
      0,
    );
  });

  it("i32 -> u64 sign-extends the pattern; u64 -> i32 wraps to the low 32 bits", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let n: i32 = 0 - 1;
          let u: u64 = n as u64;
          if u != 18446744073709551615u64 { return 1; }
          let low: u32 = u as u32;
          if low != 4294967295u32 { return 2; }
          if (low as i32) != 0 - 1 { return 3; }
          let f: f64 = u as f64;
          if f != 18446744073709551616.0 { return 4; }
          return 0;
        }
      `),
      0,
    );
  });

  it("float -> u64 saturates unsigned: 3e9 as u64 keeps its value, -1.5 clamps to 0", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let big: u64 = 3e9 as u64;
          if big != 3000000000u64 { return 1; }
          let none: u64 = (0.0f32 - 1.5f32) as u64;
          if none != 0u64 { return 2; }
          let top: u64 = (1e30) as u64;
          if top != 18446744073709551615u64 { return 3; }
          return 0;
        }
      `),
      0,
    );
  });
});

describe("the crossings the widening lattice withholds", () => {
  it("i32 with u32 mixes only under 'as' — the refusal names both types", () => {
    rejects(
      "fn main() -> i32 { let a: i32 = 5; let b: u32 = 6u32; let c = a + b; return c; }",
      "mismatched operand types for '\\+': 'i32' and 'u32'",
    );
    rejects(
      "fn main() -> i32 { let a: i32 = 5; let b: u32 = 6u32; let c = a < b; return 0; }",
      "cannot compare values of type 'i32' and 'u32' with '<'",
    );
  });

  it("i32 into u64 stays explicit — the sign would have to be reinterpreted", () => {
    rejects("fn main() -> i32 { let n: i32 = 5; let u: u64 = n; return 0; }", "expected 'u64', found 'i32'");
    // The u32 -> u64 edge EXISTS (lossless zero-extend) and rides implicitly.
    const ok = check("fn main() -> i32 { let w: u32 = 7u32; let u: u64 = w; return 0; }");
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    // i64 into u64 is the bit-pattern crossing: explicit only.
    rejects("fn main() -> i32 { let n: i64 = 5i64; let u: u64 = n; return 0; }", "expected 'u64', found 'i64'");
  });

  it("a negated literal never spells the unsigned types", () => {
    rejects("fn main() -> i32 { let x: u32 = -1; return 0; }", "integer literal -1 is out of range for u32 \\(0..4294967295\\)");
    rejects("fn main() -> i32 { let x: u64 = -1; return 0; }", "integer literal -1 is out of range for u64 \\(0..18446744073709551615\\)");
    const ok = check("fn takeU32(v: u32) -> i32 { return v as i32; } fn main() -> i32 { return takeU32(4294967295u32); }");
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    rejects(
      "fn takeU32(v: u32) -> i32 { return v as i32; } fn main() -> i32 { return takeU32(-1); }",
      "integer literal -1 is out of range for u32",
    );
  });

  it("a u64 literal past the unsigned window is refused with the range named", () => {
    rejects(
      "fn main() -> i32 { let x: u64 = 18446744073709551616u64; return 0; }",
      "integer literal 18446744073709551616u64 is out of range for u64 \\(0..18446744073709551615\\)",
    );
    // The i32 default's hint names the u64 spelling for the big positives.
    rejects(
      "fn main() -> i32 { let x = 4294967296; return 0; }",
      "'4294967296u64' spells the value as u64",
    );
  });

  it("u64 range patterns order unsigned with bigint-exact endpoints", () => {
    const ok = check(`
      fn class(w: u64) -> i32 {
        match w {
          0..=9 => 0,
          18446744073709551614..=18446744073709551615 => 2,
          _ => 1,
        }
      }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    // An endpoint past the window is the E0216 range refusal.
    rejects(
      "fn class(w: u64) -> i32 { match w { 0..=18446744073709551616 => 0, _ => 1 } } fn main() -> i32 { return 0; }",
      "integer literal 18446744073709551616 is out of range for u64",
      "E0216",
    );
  });
});
