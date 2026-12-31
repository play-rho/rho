import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The unary minus wrap law over the unsigned widths — the face the raw
 * arithmetic suites never pin: int-wrap.test.rho holds the binary `+ - *`
 * wrap at every boundary, unsigned-words holds the binary `-` and the
 * unsigned `/ % >> <`, and the checker's negate refusals pin bool, string
 * and dynamic — but `-u` on a `u32`/`u64`/`u16`/`byte` place, the spelling
 * every language writes first, has no run pin anywhere. The law is the
 * wasm contract the docs keep: two's-complement over the width's bit
 * pattern, so `-(MAX)` is 1, `-(1)` is MAX, and the negation of the MIN
 * *pattern* (0x80000000 / 0x8000000000000000) is itself.
 *
 * Every unsigned width rides the same pin shape: the exact pattern through
 * `as i32`/`as i64`, the identity against the binary subtraction spelling
 * (`-u == 0u32 - u`), the self-inverse MIN pattern, and the zero anchor.
 * The signed contrast pins i32's own corner (`-MIN == MIN`), the boxed
 * (captured) path negates through the heap cell, the f64 near-miss negates
 * exactly, and the `char` operand refuses by name (checker.test.ts holds
 * the bool/string rows of the same refusal family).
 */

async function runMain(source: string): Promise<number | bigint> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
  const ret = (instance.exports["main"] as () => unknown)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the program must end with zero live objects");
  return ret as number | bigint;
}

describe("unary minus on u32 wraps over the bit pattern", () => {
  it("-(1) is MAX: the pattern reads -1 through i32 and equals the binary spelling", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let u: u32 = 1;
        let n = -u;
        let mut reads = 0;
        if n as i32 == -1 { reads += 1; }
        if n == 0u32 - 1u32 { reads += 10; }
        if n == 4294967295u32 { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran, 111);
  });

  it("-(MAX) is 1 and -(0) is 0", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let max: u32 = 4294967295u32;
        let zero: u32 = 0;
        let mut reads = 0;
        if (-max) as i32 == 1 { reads += 1; }
        if -max == 1u32 { reads += 10; }
        if (-zero) as i32 == 0 { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran, 111);
  });

  it("the MIN pattern negates to itself: 0x80000000 is its own two's complement", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let u: u32 = 2147483648u32;
        let n = -u;
        let mut reads = 0;
        if n as i32 == -2147483648 { reads += 1; }
        if n == u { reads += 10; }
        if n == 2147483648u32 { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran, 111);
  });

  it("an arbitrary value equals the binary subtraction spelling", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let u: u32 = 7;
        let mut reads = 0;
        if -u == 0u32 - 7u32 { reads += 1; }
        if -u == 4294967289u32 { reads += 10; }
        if (-u) as i32 == -7 { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran, 111);
  });
});

describe("unary minus on u64 wraps over the bit pattern", () => {
  it("-(1) is MAX and the MIN pattern is self-inverse, both wide", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let u: u64 = 1;
        let half: u64 = 9223372036854775808u64;
        let mut reads = 0;
        if (-u) as i64 == -1 { reads += 1; }
        if -u == 18446744073709551615u64 { reads += 10; }
        if (-half) as i64 == -9223372036854775807i64 - 1 { reads += 100; }
        if -half == half { reads += 1000; }
        return reads;
      }
    `);
    assert.equal(ran, 1111);
  });
});

describe("unary minus on the narrow unsigned widths wraps modulo the width", () => {
  it("byte: -(1) is 255, -(128) is itself, -(200) is 56, -(0) is 0", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let one: byte = 1;
        let half: byte = 128;
        let big: byte = 200;
        let zero: byte = 0;
        let mut reads = 0;
        if (-one) as i32 == 255 { reads += 1; }
        if (-half) as i32 == 128 { reads += 10; }
        if (-big) as i32 == 56 { reads += 100; }
        if (-zero) as i32 == 0 { reads += 1000; }
        return reads;
      }
    `);
    assert.equal(ran, 1111);
  });

  it("u16: -(1) is 65535 and -(32768) is itself", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let one: u16 = 1;
        let half: u16 = 32768;
        let mut reads = 0;
        if (-one) as i32 == 65535 { reads += 1; }
        if (-half) as i32 == 32768 { reads += 10; }
        if -half == half { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran, 111);
  });
});

describe("the signed and boxed faces beside the law", () => {
  it("i32's own corner negates to itself: -MIN == MIN, and -(-5) is 5", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let min = -2147483647 - 1;
        let five = 5;
        let mut reads = 0;
        if -min == min { reads += 1; }
        if -min == -2147483648 { reads += 10; }
        if -(-five) == 5 { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran, 111);
  });

  it("the boxed (captured) unsigned negates through the heap cell", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let mut u: u32 = 3;
        let f = fn() -> u32 { return -u; };
        u += 1;
        let r = f();
        return r as i32;
      }
    `);
    assert.equal(ran, -4);
  });

  it("f64 negates exactly and composes: -(-x) is x", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let x = 2.5;
        let mut reads = 0;
        if -x == -2.5 { reads += 1; }
        if -(-x) == 2.5 { reads += 10; }
        if -(0.0 - x) == x { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran, 111);
  });
});

describe("the negate refusal's char row", () => {
  it("a char operand refuses by name; the i32 cast negates fine beside it", () => {
    const diags = check(`fn main() -> i32 { let c = 'a'; return (-c) as i32; }`)
      .diagnostics.filter((d) => d.severity === "error");
    const hit = diags.find((d) => d.message === "cannot negate value of type 'char'");
    assert.ok(hit !== undefined, `expected the char refusal in: ${JSON.stringify(diags)}`);
    assert.equal(hit.code, "E0207");
    assert.equal(hit.severity, "error");
  });
});
