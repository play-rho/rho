import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/index.js";
import type { IrInstr } from "../src/index.js";

/**
 * Differential tests for division/remainder by a constant divisor.
 *
 * `a / 1000` and `a % 1000` (and the compound `x /= 1000`, `x %= 1000`) are
 * strength-reduced to multiply-high + shift sequences (Hacker's Delight 10-9
 * / Granlund-Montgomery). The reduced form must be BIT-IDENTICAL to the wasm
 * div/rem it replaces: signed division truncates toward zero, the remainder
 * carries the dividend's sign, division by zero traps, and i32.MIN / -1
 * (i64.MIN / -1) traps.
 *
 * Every (divisor, operand) pair here drives BOTH paths in the same program —
 * the reduced form through a literal divisor, the runtime div through an
 * array-element divisor — and the accumulated checksum is compared against
 * the same arithmetic computed here with BigInt (which truncates toward zero
 * exactly like wasm div_s).
 */

const I32_IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => undefined },
};

async function compileRun32(source: string): Promise<number> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), I32_IMPORTS);
  const v = (instance.exports["main"] as () => number)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leak check");
  return v;
}

// ---- TS references -------------------------------------------------------------

/** wasm div_s: truncated toward zero. BigInt division already truncates. */
function tdiv(a: bigint, d: bigint): bigint {
  return a / d;
}
/** wasm rem_s: sign follows the dividend. */
function trem(a: bigint, d: bigint): bigint {
  return a % d;
}

/** i32 word wrapping for the checksum accumulator. */
const w32 = (v: bigint): number => Number(BigInt.asIntN(32, v));
const accStep32 = (acc: number, q: bigint): number =>
  (Math.imul(acc, 31) + w32(q)) | 0;
const accStep64 = (acc: bigint, q: bigint): bigint =>
  BigInt.asIntN(64, acc * 31n + BigInt.asIntN(64, q));

// ---- program generation ---------------------------------------------------------

const I32_BOUNDARIES = [
  0n,
  1n,
  -1n,
  2n,
  -2n,
  2147483647n,
  -2147483647n - 1n,
  2147483646n,
  -2147483647n,
  65536n,
  65535n,
  -65536n,
  1000000n,
  -1000000n,
  12345n,
  -12345n,
];

function i32Program(dLit: string, d: bigint): string {
  const boundarySrc = I32_BOUNDARIES.map((v) => `  cases.push(${w32(v)});`).join("\n");
  return `fn main() -> i32 {
  let d = ${dLit};
  let mut arr: Array[i32] = Array.new();
  arr.push(d);
  let mut s = 12345;
  let mut acc = 0;
  let mut i = 0;
  while i < 200 {
    let a = s;
    acc = acc * 31 + a / d;
    acc = acc * 31 + a / arr.get(0);
    acc = acc * 31 + a % d;
    acc = acc * 31 + a % arr.get(0);
    s = s * 1103515245 + 12345;
    i += 1;
  }
  let mut cases: Array[i32] = Array.new();
${boundarySrc}
  let mut j = 0;
  while j < cases.len() {
    let a = cases.get(j);
    acc = acc * 31 + a / d;
    acc = acc * 31 + a / arr.get(0);
    acc = acc * 31 + a % d;
    acc = acc * 31 + a % arr.get(0);
    j += 1;
  }
  acc
}
`;
}

function i32Reference(d: bigint): number {
  let acc = 0;
  let s = 12345;
  const sd = BigInt.asIntN(32, d);
  const step = (q: bigint): void => {
    acc = accStep32(acc, q);
  };
  for (let i = 0; i < 200; i++) {
    const a = BigInt.asIntN(32, BigInt(s));
    step(tdiv(a, sd)); // reduced
    step(tdiv(a, sd)); // plain (must equal)
    step(trem(a, sd));
    step(trem(a, sd));
    s = (Math.imul(s, 1103515245) + 12345) | 0;
  }
  for (const a of I32_BOUNDARIES) {
    step(tdiv(a, sd));
    step(tdiv(a, sd));
    step(trem(a, sd));
    step(trem(a, sd));
  }
  return w32(BigInt(acc));
}

const I64_BOUNDARIES = [
  0n,
  1n,
  -1n,
  2n,
  -2n,
  9223372036854775807n,
  -9223372036854775807n - 1n,
  9223372036854775806n,
  -9223372036854775807n,
  4294967296n,
  -4294967296n,
  2147483648n,
  -2147483648n,
  1000000000000n,
  -1000000000000n,
];

function i64Program(dLit: string, d: bigint): string {
  // i64.MIN has no literal spelling (the i32 wrap window does not extend to
  // i64), so the boundary list pushes it as the accepted subtraction idiom.
  const push = (v: bigint): string =>
    v === -9223372036854775808n ? "  cases.push(-9223372036854775807i64 - 1);" : `  cases.push(${BigInt.asIntN(64, v)}i64);`;
  const boundarySrc = I64_BOUNDARIES.map(push).join("\n");
  return `fn main() -> i64 {
  let d = ${dLit};
  let mut arr: Array[i64] = Array.new();
  arr.push(d);
  let mut s: i64 = 12345;
  let mut acc: i64 = 0;
  let mut i: i64 = 0;
  while i < 200 {
    let a = s;
    acc = acc * 31 + a / d;
    acc = acc * 31 + a / arr.get(0);
    acc = acc * 31 + a % d;
    acc = acc * 31 + a % arr.get(0);
    s = s * 6364136223846793005i64 + 1442695040888963407i64;
    i += 1;
  }
  let mut cases: Array[i64] = Array.new();
${boundarySrc}
  let mut j = 0;
  while j < cases.len() {
    let a = cases.get(j);
    acc = acc * 31 + a / d;
    acc = acc * 31 + a / arr.get(0);
    acc = acc * 31 + a % d;
    acc = acc * 31 + a % arr.get(0);
    j += 1;
  }
  acc
}
`;
}

function i64Reference(d: bigint): bigint {
  let acc = 0n;
  let s = 12345n;
  const sd = BigInt.asIntN(64, d);
  const step = (q: bigint): void => {
    acc = accStep64(acc, q);
  };
  for (let i = 0; i < 200; i++) {
    const a = BigInt.asIntN(64, s);
    step(tdiv(a, sd));
    step(tdiv(a, sd));
    step(trem(a, sd));
    step(trem(a, sd));
    s = BigInt.asIntN(64, s * 6364136223846793005n + 1442695040888963407n);
  }
  for (const a of I64_BOUNDARIES) {
    step(tdiv(a, sd));
    step(tdiv(a, sd));
    step(trem(a, sd));
    step(trem(a, sd));
  }
  return BigInt.asIntN(64, acc);
}

// i32 divisors: powers of two, the classic magic-number cases (7 needs the
// add-indicator), extremes, and negatives. The MIN divisor (-2147483648) is
// spelled as a wrapped literal to pin the wrap-window wrap law of the probe.
const I32_DIVISORS: [string, bigint][] = [
  ["2", 2n],
  ["3", 3n],
  ["4", 4n],
  ["5", 5n],
  ["6", 6n],
  ["7", 7n],
  ["9", 9n],
  ["10", 10n],
  ["60", 60n],
  ["100", 100n],
  ["1000", 1000n],
  ["65535", 65535n],
  ["65536", 65536n],
  ["12345", 12345n],
  ["1000000", 1000000n],
  ["2147483647", 2147483647n],
  ["2147483646", 2147483646n],
  ["1073741824", 1073741824n],
  ["1073741827", 1073741827n],
  ["-2", -2n],
  ["-3", -3n],
  ["-7", -7n],
  ["-10", -10n],
  ["-1000", -1000n],
  ["-65536", -65536n],
  ["-2147483647", -2147483647n],
  ["-2147483648", -2147483648n],
];

const I64_DIVISORS: [string, bigint][] = [
  ["2i64", 2n],
  ["3i64", 3n],
  ["7i64", 7n],
  ["10i64", 10n],
  ["1000i64", 1000n],
  ["65536i64", 65536n],
  ["1000003i64", 1000003n],
  ["4294967296i64", 4294967296n],
  ["4294967297i64", 4294967297n],
  ["1234567890123i64", 1234567890123n],
  ["9223372036854775807i64", 9223372036854775807n],
  ["-2i64", -2n],
  ["-3i64", -3n],
  ["-7i64", -7n],
  ["-1000i64", -1000n],
  ["-4294967296i64", -4294967296n],
  ["-9223372036854775807i64", -9223372036854775807n],
  // Note: -9223372036854775808 has no literal spelling (the checker rejects
  // the magnitude before the divisor probe sees it), so the i64.MIN divisor
  // is exercised through i32's `-2147483648` spelling above, which wraps.
];

describe("div by constant: i32 differential vs runtime div", () => {
  for (const [lit, d] of I32_DIVISORS) {
    it(`divisor ${lit}`, async () => {
      const got = await compileRun32(i32Program(lit, d));
      assert.equal(got, i32Reference(d), `divisor ${lit} checksum`);
    });
  }
});

describe("div by constant: i64 differential vs runtime div", () => {
  for (const [lit, d] of I64_DIVISORS) {
    it(`divisor ${lit}`, async () => {
      const got = await compileRun32(i64Program(lit, d));
      assert.equal(BigInt.asIntN(64, BigInt(got)), i64Reference(d), `divisor ${lit} checksum`);
    });
  }
});

describe("div by constant: compound assignment forms", () => {
  it("x /= d and x %= d on a local match plain division", async () => {
    // 1000 /= 7 -> 142; 142 %= 7 -> 2; then -=-... build a checksum.
    const got = await compileRun32(
      `fn main() -> i32 {
  let mut x = 1000000;
  x /= 7;
  let a = x;
  x %= 7;
  let b = x;
  let mut y: i64 = -1000000000007i64;
  y /= 1000003i64;
  let c = y;
  y %= 1000003i64;
  let e = y;
  return a * 1000000 + b * 10 + (c % 100000i64) as i32 * 1 + (e % 97i64) as i32;
}
`,
    );
    // The reference applies each assignment in order: a = 1000000 / 7,
    // b = 142857 % 7, c = the i64 quotient, e = c % 1000003 (the compound rem
    // reads the ALREADY-divided y), and the whole return expression wraps in
    // i32 step by step.
    const a = tdiv(1000000n, 7n);
    const b = trem(a, 7n);
    const c = tdiv(-1000000000007n, 1000003n);
    const e = trem(c, 1000003n);
    const step = (x: bigint): number => w32(x);
    const p1 = step(BigInt(Math.imul(w32(a), 1000000)));
    const p2 = step(BigInt(p1) + BigInt(Math.imul(w32(b), 10)));
    const p3 = step(BigInt(p2) + BigInt.asIntN(32, e % 97n));
    const want = step(BigInt(p3) + BigInt.asIntN(32, c % 100000n));
    assert.equal(got, want);
  });

  it("x /= d and x %= d on a struct field match plain division", async () => {
    const got = await compileRun32(
      `struct P { n: i32 }
fn main() -> i32 {
  let mut p = P { n: -1000000 };
  p.n /= -7;
  let a = p.n;
  p.n %= 13;
  let b = p.n;
  return a * 10 + b;
}
`,
    );
    const a = tdiv(-1000000n, -7n);
    const b = trem(tdiv(-1000000n, -7n), 13n);
    assert.equal(got, w32(a * 10n + b));
  });

  it("x /= d through a captured cell matches plain division", async () => {
    const got = await compileRun32(
      `fn main() -> i32 {
  let mut x = 999999;
  let bump = fn() -> i32 {
    x /= 11;
    x %= 11;
    x
  };
  let a = bump();
  let b = bump();
  let c = bump();
  return a * 100 + b * 10 + c;
}
`,
    );
    let x = 999999n;
    x = tdiv(x, 11n);
    x = trem(x, 11n);
    const a = x;
    x = tdiv(x, 11n);
    x = trem(x, 11n);
    const b = x;
    x = tdiv(x, 11n);
    x = trem(x, 11n);
    const c = x;
    assert.equal(got, w32(a * 100n + b * 10n + c));
  });
});

describe("div by constant: trap laws are preserved", () => {
  const expectTrap = async (source: string): Promise<void> => {
    const result = compile(source);
    assert.equal(result.ok, true, "compile failed");
    const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), I32_IMPORTS);
    await assert.rejects(
      async () => (instance.exports["main"] as () => number)(),
      /unreachable|divid|remainder/,
      "expected a trap",
    );
  };

  it("constant divisor 0 keeps the trapping runtime div (i32)", async () => {
    await expectTrap(`fn main() -> i32 { let a = 5; return a / 0; }`);
  });

  it("constant divisor 0 keeps the trapping runtime div, rem too (i32)", async () => {
    await expectTrap(`fn main() -> i32 { let a = 5; return a % 0; }`);
  });

  it("i32 MIN / -1 still traps (kept as plain div)", async () => {
    await expectTrap(
      `fn main() -> i32 { let m = -2147483647 - 1; return m / -1; }`,
    );
  });

  it("i64 MIN / -1 still traps (kept as plain div)", async () => {
    await expectTrap(
      `fn main() -> i64 { let m: i64 = -9223372036854775807i64 - 1; return m / -1i64; }`,
    );
  });

  it("i64 constant divisor 0 traps", async () => {
    await expectTrap(`fn main() -> i64 { let a: i64 = 5; return a / 0i64; }`);
  });

  it("MIN / -2147483648 does not trap and gives 1", async () => {
    const got = await compileRun32(
      `fn main() -> i32 { let m = -2147483647 - 1; return m / -2147483648; }`,
    );
    assert.equal(got, 1);
  });

  it("a variable divisor 0 keeps the runtime trap", async () => {
    await expectTrap(`fn main() -> i32 { let a = 5; let z = 0; return a / z; }`);
  });
});

describe("div by constant: spellings and scoping", () => {
  it("divisor via unary minus on a literal is reduced (-7)", async () => {
    const got = await compileRun32(
      `fn main() -> i32 { let a = 1000000007; return (a / -7) * 1000 + (a % -7); }`,
    );
    const q = tdiv(1000000007n, -7n);
    const r = trem(1000000007n, -7n);
    assert.equal(got, w32(q * 1000n + r));
  });

  it("a literal MIN divisor reduces exactly (the folded negative literal)", async () => {
    // `a / -2147483648` — the minimum, spelled by the folded literal —
    // takes the same reduction path, dividing by the exact signed value.
    const got = await compileRun32(
      `fn main() -> i32 { let a = -4000000; return (a / -2147483648) * 10 + (a % -2147483648); }`,
    );
    const d = -2147483648n;
    const q = tdiv(-4000000n, d);
    const r = trem(-4000000n, d);
    assert.equal(got, w32(q * 10n + r));
  });

  it("non-literal divisors keep the runtime div and still agree", async () => {
    const got = await compileRun32(
      `fn main() -> i32 {
  let mut arr: Array[i32] = Array.new();
  arr.push(7);
  let mut acc = 0;
  let mut i = 0;
  while i < 100 {
    acc = acc * 31 + i / arr.get(0);
    acc = acc * 31 + i % arr.get(0);
    i += 1;
  }
  acc
}`,
    );
    let acc = 0;
    for (let i = 0; i < 100; i++) {
      acc = accStep32(acc, tdiv(BigInt(i), 7n));
      acc = accStep32(acc, trem(BigInt(i), 7n));
    }
    assert.equal(got, Number(BigInt.asIntN(32, BigInt(acc))));
  });

  it("divisor -1 stays conservative and agrees with plain division", async () => {
    const got = await compileRun32(
      `fn main() -> i32 { let a = -987654321; return (a / -1) * 2 + (a % -1); }`,
    );
    assert.equal(got, (987654321 * 2) | 0);
  });
});

// ---- the strength-reduction lever's off position --------------------------------
//
// The reduction's switch (`ProjectOptions.strengthDivRemOpt`, the lab A/B
// harness's side of the i64-division record — one compiler, both sides)
// gates the whole constant-divisor rewrite. These tests pin the OFF
// position, which no other test spells: the fallback lowering itself —
// the native runtime div/rem binop at every site the on lever would have
// rewritten — answering the exact truncated quotient and dividend-signed
// remainder, balanced (rcVerify clean) and leak-free.

/** Signed native binops the fallback lowering spells, nested flow included. */
function countNativeDivRem(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string): Record<string, number> {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn, `expected a function named '${fnName}'`);
  const counts: Record<string, number> = {};
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "binop" && (instr.op === "div" || instr.op === "rem") && (instr.wasm === "i32" || instr.wasm === "i64")) {
        const key = `${instr.wasm}.${instr.op}`;
        counts[key] = (counts[key] ?? 0) + 1;
      }
      if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(fn.body);
  return counts;
}

describe("div by constant: the strength-reduction lever's off position", () => {
  /** Compile with the lever off, run main, hold the exact value and the leak law. */
  async function expectExact(source: string, expected: number): Promise<void> {
    const result = compile(source, { strengthDivRemOpt: false });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), I32_IMPORTS);
    const v = (instance.exports["main"] as () => number)();
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leak check");
    assert.equal(v, expected);
  }

  it("strengthDivRemOpt: false answers the exact quotient and remainder values", async () => {
    // The dividends ride array elements so no folder can fold the site:
    // what runs is the fallback lowering itself. Every divisor here is a
    // power of two — exactly the window the on lever rewrites to the
    // shift-plus-bias form — so the off build is the rewrite's skipped
    // control, not an unreachable shape.
    await expectExact(`fn main() -> i32 { let a = [100]; return a[0] / 8; }`, 12);
    await expectExact(`fn main() -> i32 { let a = [100]; return a[0] % 8; }`, 4);
    await expectExact(`fn main() -> i32 { let a = [-100]; return a[0] / 8; }`, -12);
    await expectExact(`fn main() -> i32 { let a = [-100]; return a[0] % 8; }`, -4);
    // i32.MIN with a power-of-two divisor: no trap (only -1 traps), the
    // quotient stays in range, the remainder is zero.
    await expectExact(`fn main() -> i32 { let a = [-2147483648]; return a[0] / 4; }`, -536870912);
    await expectExact(`fn main() -> i32 { let a = [-2147483648]; return a[0] % 4; }`, 0);
    // i64: the truncated quotient and the dividend-signed remainder, both
    // dividend signs, and one quotient too wide for i32 to keep the width
    // law honest.
    await expectExact(`fn main() -> i32 { let big: i64 = 250; let arr = [big]; return (arr[0] / 16) as i32; }`, 15);
    await expectExact(`fn main() -> i32 { let big: i64 = 250; let arr = [big]; return (arr[0] % 16) as i32; }`, 10);
    await expectExact(`fn main() -> i32 { let deep: i64 = -250; let arr = [deep]; return (arr[0] / 16) as i32; }`, -15);
    await expectExact(`fn main() -> i32 { let deep: i64 = -250; let arr = [deep]; return (arr[0] % 16) as i32; }`, -10);
    await expectExact(
      `fn main() -> i32 { let big: i64 = 1000000000; let arr = [big]; return (arr[0] / 2) as i32; }`,
      500000000,
    );
    await expectExact(
      `fn main() -> i32 { let odd: i64 = 1000000001; let arr = [odd]; return (arr[0] / 2) as i32; }`,
      500000000,
    );
    await expectExact(`fn main() -> i32 { let odd: i64 = 1000000001; let arr = [odd]; return (arr[0] % 2) as i32; }`, 1);
  });

  it("strengthDivRemOpt: false keeps the native div/rem binops the on build rewrites away", () => {
    const source = `fn main() -> i32 {
  let a = [100, -100];
  let mut acc = 0;
  acc += a[0] / 8;
  acc += a[0] % 8;
  acc += a[1] / 8;
  acc += a[1] % 8;
  let big: i64 = 250;
  let deep: i64 = -250;
  let arr2 = [big, deep];
  acc += (arr2[0] / 16) as i32;
  acc += (arr2[0] % 16) as i32;
  acc += (arr2[1] / 16) as i32;
  acc += (arr2[1] % 16) as i32;
  acc
}`;
    const off = compile(source, { strengthDivRemOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    assert.ok(off.rcVerify?.ok, `RC verify failed: ${JSON.stringify(off.rcVerify)}`);
    assert.deepEqual(
      countNativeDivRem(off.ir!, "main"),
      { "i32.div": 2, "i32.rem": 2, "i64.div": 2, "i64.rem": 2 },
      "the lever off: every constant-divisor site keeps its native binop",
    );
    const on = compile(source);
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.ok(on.rcVerify?.ok, `RC verify failed: ${JSON.stringify(on.rcVerify)}`);
    assert.deepEqual(
      countNativeDivRem(on.ir!, "main"),
      {},
      "the lever on: the same sites ride the shift-plus-bias rewrite, no native binop remains",
    );
  });
});
