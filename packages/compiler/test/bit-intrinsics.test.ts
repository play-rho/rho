import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  check,
  compile,
  compileProject,
  instantiateRho,
  offsetToLineCol,
  TRAP_KIND_DIV_FAULT,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * The integer bit intrinsics (INT_BIT_METHODS in checker.ts pins the law
 * each name carries): `rotl`/`rotr`, `clz`/`ctz`/`popcount`, `byteswap` on
 * i32 and i64 receivers — plus the unsigned word law their retirement
 * landed: the u-methods are gone, and the unsigned reading of
 * `/ % >> < <= > >=` lives on `u32` and `u64`. Every case runs the REAL
 * pipeline (compile + instantiate + call) and pins the exact wasm-level
 * answer; the opcode section pins the emitted BYTES, not just the values.
 *
 * The laws, stated once here and mirrored in the doc tables:
 * - rotate/shift counts are masked by the width (wasm law): counts >= width
 *   wrap — `rotl(x, 32)` is `x` — and a negative count acts as its
 *   two's-complement residue (low width bits).
 * - clz/ctz answer the WIDTH itself for an all-zero receiver; popcount
 *   answers 0. All three answer in the receiver's own width.
 * - byteswap reverses the bytes (a pure permutation, never traps); no
 *   single wasm instruction computes it, so the lowering expands a fixed
 *   rotate-and-mask pair — pinned here down to the rotl opcode byte.
 * - the unsigned words: `/ %` read both operands as unsigned bit patterns
 *   and trap ONLY on a zero divisor (the signed MIN/-1 corner does not
 *   exist unsigned and cannot fault); `>>` shifts zeros in; the ordering
 *   operators read BOTH operands unsigned, bool from ONE wasm comparison
 *   instruction — they disagree with the signed operators exactly on the
 *   negative patterns, the divergence the ordering pins nail down.
 * - `x.ult(y)` and the whole retired family are a pointed compile error
 *   naming the unsigned word the operator lives on.
 *
 * The silent-wrap arithmetic law is untouched: every value here is a bit
 * pattern exercise, and none of the new spellings changes any operator's
 * behavior.
 */

// ---- run helpers -------------------------------------------------------------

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

/** The signed i32 spelling of a 32-bit pattern (negative values parenthesized: unary minus must not swallow a following `.method`). */
function u32(v: number): string {
  const s = v | 0;
  return s < 0 ? `(${s}i32)` : `${s}i32`;
}
/** The signed i64 spelling of a 64-bit pattern (MIN via the subtraction idiom). */
function u64(v: bigint): string {
  const s = BigInt.asIntN(64, v);
  return s === -9223372036854775808n ? "(-9223372036854775807i64 - 1)" : s < 0n ? `(${s}i64)` : `${s}i64`;
}

// ---- JS references (the wasm semantics) ---------------------------------------

const M32 = 0xffffffffn;
const M64 = 0xffffffffffffffffn;
const rotl32 = (x: bigint, n: bigint): bigint =>
  ((x << (n & 31n)) | (x >> ((32n - (n & 31n)) & 31n))) & M32;
const rotr32 = (x: bigint, n: bigint): bigint =>
  ((x >> (n & 31n)) | (x << ((32n - (n & 31n)) & 31n))) & M32;
const rotl64 = (x: bigint, n: bigint): bigint =>
  ((x << (n & 63n)) | (x >> ((64n - (n & 63n)) & 63n))) & M64;
const rotr64 = (x: bigint, n: bigint): bigint =>
  ((x >> (n & 63n)) | (x << ((64n - (n & 63n)) & 63n))) & M64;
const popcount = (x: bigint): number => {
  let c = 0;
  let v = x;
  while (v !== 0n) {
    c += Number(v & 1n);
    v >>= 1n;
  }
  return c;
};

// ---- exact-value laws ---------------------------------------------------------

describe("bit intrinsics: the mission pins, exactly", () => {
  it("rotl_i32(0x80000001, 1) is 3", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return (-2147483647i32).rotl(1); }`), 3);
  });
  it("popcount_i32(0xFFFFFFFF) is 32", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return (-1i32).popcount(); }`), 32);
  });
  it("clz_i32(1) is 31", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return 1i32.clz(); }`), 31);
  });
  it("byteswap_i32(0x12345678) is 0x78563412", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return 305419896i32.byteswap(); }`), 0x78563412 | 0);
  });
  it("byteswap_i64(0x0001020304050607) is 0x0706050403020100", async () => {
    assert.equal(
      await runI64(`fn main() -> i64 { return 283686952306183i64.byteswap(); }`),
      BigInt.asIntN(64, 0x0706050403020100n),
    );
  });
});

describe("bit intrinsics: i32 laws over boundary patterns", () => {
  const PATTERNS = [0x00000000, 0x00000001, 0x80000001, 0x7fffffff, 0x80000000, 0xffffffff, 0x12345678, 0x0f0f0f0f];
  const COUNTS = [0, 1, 7, 31];

  it("rotl/rotr match the wasm semantics on every pattern x count", async () => {
    for (const p of PATTERNS) {
      for (const c of COUNTS) {
        const got = await runI32(`fn main() -> i32 { return ${u32(p)}.rotl(${c}); }`);
        assert.equal(got, Number(BigInt.asIntN(32, rotl32(BigInt(p >>> 0), BigInt(c)))), `rotl(${u32(p)}, ${c})`);
        const gotR = await runI32(`fn main() -> i32 { return ${u32(p)}.rotr(${c}); }`);
        assert.equal(gotR, Number(BigInt.asIntN(32, rotr32(BigInt(p >>> 0), BigInt(c)))), `rotr(${u32(p)}, ${c})`);
      }
    }
  });

  it("clz/ctz/popcount match on every pattern (all-zero answers the width)", async () => {
    for (const p of PATTERNS) {
      const v = BigInt(p >>> 0);
      assert.equal(await runI32(`fn main() -> i32 { return ${u32(p)}.clz(); }`), p === 0 ? 32 : 32 - (v.toString(2).length), `clz(${u32(p)})`);
      assert.equal(await runI32(`fn main() -> i32 { return ${u32(p)}.ctz(); }`), p === 0 ? 32 : Math.trunc(Math.log2(Number(v & -v))), `ctz(${u32(p)})`);
      assert.equal(await runI32(`fn main() -> i32 { return ${u32(p)}.popcount(); }`), popcount(v), `popcount(${u32(p)})`);
    }
    // The zero laws spelled once, directly.
    assert.equal(await runI32(`fn main() -> i32 { return 0i32.clz(); }`), 32);
    assert.equal(await runI32(`fn main() -> i32 { return 0i32.ctz(); }`), 32);
    assert.equal(await runI32(`fn main() -> i32 { return 0i32.popcount(); }`), 0);
  });

  it("byteswap is an involution and matches the byte reversal", async () => {
    for (const p of PATTERNS) {
      const got = await runI32(`fn main() -> i32 { return ${u32(p)}.byteswap(); }`);
      const b0 = p & 0xff;
      const b1 = (p >>> 8) & 0xff;
      const b2 = (p >>> 16) & 0xff;
      const b3 = (p >>> 24) & 0xff;
      const want = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) | 0;
      assert.equal(got, want, `byteswap(${u32(p)})`);
      const twice = await runI32(`fn main() -> i32 { return ${u32(p)}.byteswap().byteswap(); }`);
      assert.equal(twice, p | 0, "byteswap is an involution");
    }
  });

  it("the u32 words: / and % read both operands unsigned (MIN/-1 cannot fault)", async () => {
    // -1 as u32 is 0xFFFFFFFF: /2 -> 0x7FFFFFFF, %10 -> 5.
    assert.equal(await runI32(`fn main() -> i32 { return ((0 - 1) as u32 / 2u32) as i32; }`), 0x7fffffff | 0);
    assert.equal(await runI32(`fn main() -> i32 { return ((0 - 1) as u32 % 10u32) as i32; }`), 5);
    // MIN as a pattern is 2^31: / 0xFFFFFFFF -> 0, % 10 -> 8. The signed
    // MIN / -1 trap corner does not exist unsigned — this RUNS.
    assert.equal(await runI32(`fn main() -> i32 { return (((-2147483648i32) as u32 / (0 - 1) as u32) as i32); }`), 0);
    assert.equal(await runI32(`fn main() -> i32 { return (((-2147483648i32) as u32 % 10u32) as i32); }`), 8);
    // MAX / MAX and MAX % MAX are 1 / 0.
    assert.equal(await runI32(`fn main() -> i32 { return ((0 - 1) as u32 / (0 - 1) as u32) as i32; }`), 1);
    assert.equal(await runI32(`fn main() -> i32 { return ((0 - 1) as u32 % (0 - 1) as u32) as i32; }`), 0);
  });

  it("the u32 word's >> shifts zeros in; the signed >> propagates the sign", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return ((-2147483648i32) as u32 >> 31) as i32; }`), 1);
    assert.equal(await runI32(`fn main() -> i32 { return ((0 - 1) as u32 >> 28) as i32; }`), 15);
    assert.equal(await runI32(`fn main() -> i32 { return ((0 - 1) as u32 >> 4) as i32; }`), 0x0fffffff);
    // The signed `>>` on the same operand propagates the sign — the two
    // views differ exactly here.
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 16) >> 1; }`), 0 - 8);
  });
});

// ---- the unsigned words' ordering (u32/u64 comparisons) -----------------------
//
// The unsigned word types order their bit patterns with the plain
// operators: both operands read as bit patterns, bool answers from ONE wasm
// comparison instruction. They disagree with the signed operators exactly
// on the negative patterns — the divergence these pins nail down, both
// widths. The literal-operand cases double as constprop pins (the fold
// must be bit-exact or these go red).
describe("unsigned ordering: the ordering pins, exactly", () => {
  // bool answers ride a branch (the hot-kernel shape).
  const bit = (cond: string): string => `fn main() -> i32 { if ${cond} { return 1; } return 0; }`;
  const bit64 = (cond: string): string => `fn main() -> i64 { if ${cond} { return 1; } return 0; }`;

  it("u32: -1 as a pattern is ABOVE zero, where the signed `<` says below", async () => {
    assert.equal(await runI32(bit(`((0 - 1) as u32) < 0u32`)), 0, "0xFFFFFFFF < 0 is false");
    assert.equal(await runI32(bit(`((0 - 1) as u32) > 0u32`)), 1, "0xFFFFFFFF > 0 is true");
    assert.equal(await runI32(bit(`((0 - 1) as u32) >= 0u32`)), 1);
    assert.equal(await runI32(bit(`0u32 < ((0 - 1) as u32)`)), 1);
  });

  it("u32: MIN as a pattern is 2^31, ABOVE 1 — the signed operators get this backwards", async () => {
    assert.equal(await runI32(bit(`((-2147483648i32) as u32) > 1u32`)), 1);
    assert.equal(await runI32(bit(`((-2147483648i32) as u32) < 1u32`)), 0);
    // The signed views on the same pair, pinned for the divergence: MIN < 1
    // signed is TRUE. The two orderings differ exactly here.
    assert.equal(await runI32(bit(`(-2147483648i32) < 1`)), 1);
  });

  it("u32: ties and the strict/non-strict split", async () => {
    assert.equal(await runI32(bit(`0u32 < 0u32`)), 0);
    assert.equal(await runI32(bit(`0u32 <= 0u32`)), 1);
    assert.equal(await runI32(bit(`0u32 > 0u32`)), 0);
    assert.equal(await runI32(bit(`0u32 >= 0u32`)), 1);
    assert.equal(await runI32(bit(`2147483647u32 < ((0 - 2147483647 - 1) as u32)`)), 1, "MAX < MIN unsigned is true");
  });

  it("u64: the same laws over 64-bit patterns", async () => {
    assert.equal(await runI64(bit64(`((-1i64) as u64) < 0u64`)), 0n);
    assert.equal(await runI64(bit64(`((-1i64) as u64) > 0u64`)), 1n);
    assert.equal(await runI64(bit64(`((-1i64) as u64) <= ((-1i64) as u64)`)), 1n);
    // MIN as a pattern is 2^63, ABOVE MAX (2^63 - 1): signed says MIN < MAX,
    // the unsigned answer is the opposite — pinned at the widest divergence.
    assert.equal(
      await runI32(bit(`(((-9223372036854775807i64 - 1)) as u64) > 9223372036854775807u64`)),
      1,
    );
  });
});

describe("bit intrinsics: count masking (the wasm law, documented in the docs)", () => {
  it("counts of the width are identities; width+1 is the width-1 shift", async () => {
    // The masking law covers shifts and rotates alike: the count is taken
    // modulo the width, so (x as u32) >> 32 IS x (never 0).
    assert.equal(await runI32(`fn main() -> i32 { return 305419896i32.rotl(32); }`), 0x12345678 | 0);
    assert.equal(await runI32(`fn main() -> i32 { return 305419896i32.rotr(32); }`), 0x12345678 | 0);
    assert.equal(await runI32(`fn main() -> i32 { return ((0x12345678i32) as u32 >> 32) as i32; }`), 0x12345678 | 0);
    assert.equal(await runI32(`fn main() -> i32 { return 305419896i32.rotl(33); }`), await runI32(`fn main() -> i32 { return 305419896i32.rotl(1); }`));
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(64); }`), BigInt.asIntN(64, 0x123456789abcdefn));
    assert.equal(
      await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(65); }`),
      await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(1); }`),
    );
    assert.equal(
      await runI64(`fn main() -> i64 { return (${u64(M64)} as u64 >> 64) as i64; }`),
      BigInt.asIntN(64, M64),
    );
  });

  it("negative counts act as their two's-complement residue", async () => {
    assert.equal(
      await runI32(`fn main() -> i32 { return 305419896i32.rotl(0 - 1); }`),
      await runI32(`fn main() -> i32 { return 305419896i32.rotl(31); }`),
    );
    assert.equal(
      await runI32(`fn main() -> i32 { return ((0x12345678i32) as u32 >> (0 - 1)) as i32; }`),
      await runI32(`fn main() -> i32 { return ((0x12345678i32) as u32 >> 31) as i32; }`),
    );
    assert.equal(
      await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(0 - 1i64); }`),
      await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(63); }`),
    );
  });
});

describe("bit intrinsics: i64 laws over boundary patterns", () => {
  const PATTERNS = [
    0x0000000000000000n,
    0x0000000000000001n,
    0x8000000000000000n,
    0x7fffffffffffffffn,
    0xffffffffffffffffn,
    0x0001020304050607n,
    0xdeadbeefcafebaben,
  ];

  it("rotl/rotr match the wasm semantics", async () => {
    for (const p of PATTERNS) {
      for (const c of [0n, 1n, 33n, 63n]) {
        const got = await runI64(`fn main() -> i64 { return ${u64(p)}.rotl(${c}); }`);
        assert.equal(BigInt.asUintN(64, got), rotl64(p, c), `rotl(${u64(p)}, ${c})`);
        const gotR = await runI64(`fn main() -> i64 { return ${u64(p)}.rotr(${c}); }`);
        assert.equal(BigInt.asUintN(64, gotR), rotr64(p, c), `rotr(${u64(p)}, ${c})`);
      }
    }
  });

  it("clz/ctz/popcount answer the width for zero and match elsewhere", async () => {
    assert.equal(await runI64(`fn main() -> i64 { return 0i64.clz(); }`), 64n);
    assert.equal(await runI64(`fn main() -> i64 { return 0i64.ctz(); }`), 64n);
    assert.equal(await runI64(`fn main() -> i64 { return 0i64.popcount(); }`), 0n);
    assert.equal(await runI64(`fn main() -> i64 { return 1i64.clz(); }`), 63n);
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(M64)}.popcount(); }`), 64n);
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(0x8000000000000000n)}.ctz(); }`), 63n);
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(0xdeadbeefcafebaben)}.popcount(); }`), BigInt(popcount(0xdeadbeefcafebaben)));
  });

  it("byteswap64 reverses all eight bytes and is an involution", async () => {
    for (const p of PATTERNS) {
      const got = await runI64(`fn main() -> i64 { return ${u64(p)}.byteswap(); }`);
      let want = 0n;
      for (let k = 0; k < 8; k++) {
        want |= ((p >> BigInt(8 * k)) & 0xffn) << BigInt(8 * (7 - k));
      }
      assert.equal(BigInt.asUintN(64, got), want, `byteswap(${u64(p)})`);
      const twice = await runI64(`fn main() -> i64 { return ${u64(p)}.byteswap().byteswap(); }`);
      assert.equal(BigInt.asUintN(64, twice), p, "byteswap is an involution");
    }
  });

  it("the u64 words: / and % read both operands unsigned", async () => {
    assert.equal(await runI64(`fn main() -> i64 { return ((${u64(M64)}) as u64 / 2u64) as i64; }`), BigInt.asIntN(64, M64 / 2n));
    assert.equal(await runI64(`fn main() -> i64 { return ((${u64(M64)}) as u64 % 10u64) as i64; }`), 5n);
    // The signed MIN / -1 corner, unsigned: 2^63 / (2^64-1) is 0 — runs fine.
    assert.equal(
      await runI64(`fn main() -> i64 { return (((-9223372036854775807i64 - 1)) as u64 / ((0 - 1i64)) as u64) as i64; }`),
      0n,
    );
    assert.equal(await runI64(`fn main() -> i64 { return (1i64 as u64 / 1u64) as i64; }`), 1n);
  });

  it("the u64 word's >> shifts zeros in", async () => {
    assert.equal(await runI64(`fn main() -> i64 { return (((-9223372036854775807i64 - 1)) as u64 >> 63) as i64; }`), 1n);
    assert.equal(await runI64(`fn main() -> i64 { return ((${u64(M64)}) as u64 >> 60) as i64; }`), 15n);
  });

  it("the counts answer in the receiver's OWN width (i64 stays i64)", async () => {
    const result = check(`fn probe() -> i64 { return 1i64.popcount(); }`);
    assert.equal(result.ok, true);
    const bad = check(`fn probe() -> i32 { let a: i32 = 1i64.clz(); return a; }`);
    assert.equal(bad.ok, false, "an i64 clz answer must not unify with i32");
  });
});

// ---- opcode-level pins --------------------------------------------------------

/**
 * The exact wasm bytes a one-intrinsic library body emits: `local.get 0`,
 * (`local.get 1`,) then the opcode. The sequence pins the emitted
 * INSTRUCTION, not just the behavior — a lowering that routed through a
 * runtime call would fail this even if the answers stayed right.
 */
function bytesIndexOf(wasm: Uint8Array, seq: number[]): number {
  outer: for (let i = 0; i + seq.length <= wasm.length; i++) {
    for (let j = 0; j < seq.length; j++) {
      if (wasm[i + j] !== seq[j]) continue outer;
    }
    return i;
  }
  return -1;
}

describe("bit intrinsics: the exact wasm opcode bytes", () => {
  const bin = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: i32, y: i32) -> i32 { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, 0x20, 0x01, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };
  const un = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: i32) -> i32 { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };
  const bin64 = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: i64, y: i64) -> i64 { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, 0x20, 0x01, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };
  const un64 = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: i64) -> i64 { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };
  // The bool-answer members (the unsigned ordering views): same operand
  // sequence, the bool dst rides out through the i32 return.
  const binb = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: i32, y: i32) -> bool { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, 0x20, 0x01, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };
  const binb64 = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: i64, y: i64) -> bool { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, 0x20, 0x01, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };

  bin(0x77, "x.rotl(y)", "i32.rotl");
  bin(0x78, "x.rotr(y)", "i32.rotr");
  un(0x67, "x.clz()", "i32.clz");
  un(0x68, "x.ctz()", "i32.ctz");
  un(0x69, "x.popcount()", "i32.popcnt");
  bin64(0x89, "x.rotl(y)", "i64.rotl");
  bin64(0x8a, "x.rotr(y)", "i64.rotr");
  un64(0x79, "x.clz()", "i64.clz");
  un64(0x7a, "x.ctz()", "i64.ctz");
  un64(0x7b, "x.popcount()", "i64.popcnt");
  // The unsigned words: the operators ARE the unsigned instructions — the
  // u32 spellings emit the i32 unsigned opcodes, the u64 spellings the i64
  // ones (the answer lands in the bool dst for the ordering rows; the fn
  // returns bool, which rides wasm's i32).
  const binu = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: u32, y: u32) -> u32 { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, 0x20, 0x01, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };
  const binu64 = (op: number, body: string, name: string): void => {
    it(`emits ${name} (opcode 0x${op.toString(16)})`, async () => {
      const c = compile(`pub fn f(x: u64, y: u64) -> u64 { ${body} }\n`, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(bytesIndexOf(c.wasm!, [0x20, 0x00, 0x20, 0x01, op]) >= 0, `${name} bytes not found in the code section`);
    });
  };
  binu(0x6e, "x / y", "i32.div_u (with the zero-divisor guard ahead of it)");
  binu(0x70, "x % y", "i32.rem_u");
  binu(0x76, "x >> y", "i32.shr_u");
  binu64(0x80, "x / y", "i64.div_u");
  binu64(0x82, "x % y", "i64.rem_u");
  binu64(0x88, "x >> y", "i64.shr_u");
  binb(0x49, "(x as u32) < (y as u32)", "i32.lt_u");
  binb(0x4d, "(x as u32) <= (y as u32)", "i32.le_u");
  binb(0x4b, "(x as u32) > (y as u32)", "i32.gt_u");
  binb(0x4f, "(x as u32) >= (y as u32)", "i32.ge_u");
  binb64(0x54, "(x as u64) < (y as u64)", "i64.lt_u");
  binb64(0x58, "(x as u64) <= (y as u64)", "i64.le_u");
  binb64(0x56, "(x as u64) > (y as u64)", "i64.gt_u");
  binb64(0x5a, "(x as u64) >= (y as u64)", "i64.ge_u");

  it("byteswap expands to the rotate-and-mask pair (an i32.rotl rides the body)", async () => {
    // No wasm instruction computes a byteswap at either width: the i64
    // expansion runs the i32 pair on both words and recombines with i64
    // shifts, so i32.rotl (0x77) is the identifying byte of BOTH bodies —
    // a lowering routed through a runtime call would not contain it.
    for (const source of [
      "pub fn f(x: i32) -> i32 { x.byteswap() }\n",
      "pub fn f(x: i64) -> i64 { x.byteswap() }\n",
    ]) {
      const c = compile(source, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(c.wasm!.includes(0x77), "the expansion's i32.rotl byte is in the binary");
    }
  });

  it("the unsigned conversions ride the unsigned opcodes (u32 -> i64, u64 -> f64)", async () => {
    // The widening the lattice grants implicitly (u32 -> i64) and the cast
    // the float conversion rides (u64 -> f64) are the UNSIGNED instructions:
    // i64.extend_i32_u (0xad) and f64.convert_i64_u (0xba).
    for (const [source, op] of [
      ["pub fn f(x: u32) -> i64 { x }\n", 0xad],
      ["pub fn f(x: u64) -> f64 { x as f64 }\n", 0xba],
    ] as const) {
      const c = compile(source, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(c.wasm!.includes(op), `the unsigned conversion byte 0x${op.toString(16)} is in the binary`);
    }
  });
});

// ---- the trap law: the unsigned words' / % by zero, with the record the host reads ----

describe("bit intrinsics: unsigned division faults only on zero", () => {
  async function recordOf(source: string): Promise<{ kind: number; index: number; length: number; offset: number }> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    return {
      kind: view.getUint32(TRAP_RECORD_ADDR, true),
      index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
      length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
      offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
    };
  }

  it("a u32 division by zero fills the div-fault record with the call site, like / does", async () => {
    const source = "fn main() -> i32 {\n  let zero = 0u32;\n  return (7u32 / zero) as i32;\n}\n";
    const result = compile(source);
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    let trapped = false;
    try {
      (instance.exports["main"] as () => unknown)();
    } catch (e) {
      trapped = e instanceof WebAssembly.RuntimeError;
    }
    assert.ok(trapped, "expected a WebAssembly.RuntimeError");
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_DIV_FAULT);
    const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
    assert.ok(offset > 0, "the division site's offset is recorded");
    const loc = offsetToLineCol(source, offset);
    assert.equal(loc.line, 3, "the record points at the division line");
    assert.ok(source.slice(offset, offset + 16).includes("7u32 / zero"), "the record points at the division site");
  });

  it("a u64 remainder by zero traps too", async () => {
    const rec = await recordOf("fn main() -> i64 {\n  let zero = 0u64;\n  return (7u64 % zero) as i64;\n}\n");
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0, "divisor");
    assert.equal(rec.length, 7, "dividend");
  });
});

// ---- checker rejections (pointed diagnostics) ---------------------------------

describe("bit intrinsics: checker rejections", () => {
  const rejects = (source: string, needle: string, code = "E0206"): void => {
    const result = compile(source);
    assert.equal(result.ok, false, `expected rejection, compiled fine:\n${source}`);
    const all = result.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ");
    assert.match(all, new RegExp(needle));
    if (code !== "") {
      assert.ok(result.diagnostics.some((d) => d.code === code), `expected a ${code}, got: ${all}`);
    }
  };

  it("rejects rotl on an f32 receiver — the intrinsic has no float shape", () => {
    rejects(`fn probe() -> f32 { return 1.5f32.rotl(1); }`, "type 'f32' has no method 'rotl'");
  });

  it("rejects clz on a bool receiver", () => {
    rejects(`fn probe() -> i32 { let b = true; return b.clz(); }`, "type 'bool' has no method 'clz'");
  });

  it("rejects a cross-width argument (no silent widening) — a unify error, E0200", () => {
    rejects(`fn probe() -> i32 { return 1i32.rotl(1i64); }`, "int method 'rotl' argument: expected 'i32', found 'i64'", "E0200");
    // The u64 receivers carry the same law: a cross-width rotate count is a
    // type error, never a widening.
    rejects(`fn probe() -> u64 { return 1u64.rotl(1u32); }`, "int method 'rotl' argument: expected 'u64', found 'u32'", "E0200");
  });

  it("the retired unsigned family is a pointed error naming the unsigned word", () => {
    // x.ult(y) and every member of the u-family: the refusal names the
    // unsigned word type the operator now lives on, never a bare no-method.
    rejects(`fn probe() -> bool { return (0 - 1).ult(0); }`, "the unsigned order is '<' on u32");
    rejects(`fn probe() -> bool { return (0 - 1).ugt(0); }`, "the unsigned order is '>' on u32");
    rejects(`fn probe() -> bool { return (0 - 1).ule(0); }`, "the unsigned order is '<=' on u32");
    rejects(`fn probe() -> bool { return (0 - 1).uge(0); }`, "the unsigned order is '>=' on u32");
    rejects(`fn probe() -> i32 { return (0 - 1).udiv(2); }`, "the unsigned quotient is '/' on u32");
    rejects(`fn probe() -> i32 { return (0 - 1).urem(2); }`, "the unsigned remainder is '%' on u32");
    rejects(`fn probe() -> i32 { return (0 - 1).shr_u(2); }`, "the logical shift is '>>' on u32");
    rejects(`fn probe() -> i32 { return (0 - 1).ucmp(0); }`, "the unsigned three-way form is spelled with the operators on u32");
    // The i64 receivers name the u64 word, and a u32 receiver names its own
    // operators (the family never existed on the unsigned words either).
    rejects(`fn probe() -> bool { return (-1i64).ult(0i64); }`, "type 'i64' has no method 'ult'[^]*the unsigned order is '<' on u32");
    rejects(`fn probe() -> bool { return 1u32.ult(2u32); }`, "type 'u32' has no method 'ult'");
    // A float receiver has no unsigned view (there is no unsigned float
    // ordering): the surface refusal names the type and the method.
    rejects(`fn probe() -> bool { return 1.5f32.ult(1); }`, "type 'f32' has no method 'ult'");
    rejects(`fn probe() -> bool { return true.ugt(false); }`, "type 'bool' has no method 'ugt'");
  });

  it("rejects wrong arity on the unary and binary members", () => {
    rejects(`fn probe() -> i32 { return 1i32.clz(2); }`, "int method 'clz' expects 0 argument\\(s\\), found 1");
    rejects(`fn probe() -> i32 { return 1i32.popcount(1); }`, "int method 'popcount' expects 0 argument\\(s\\), found 1");
    rejects(`fn probe() -> i32 { return 1i32.rotl(); }`, "int method 'rotl' expects 1 argument\\(s\\), found 0");
    rejects(`fn probe() -> i32 { return 1i32.rotl(1, 2); }`, "int method 'rotl' expects 1 argument\\(s\\), found 2");
    rejects(`fn probe() -> u64 { return 1u64.rotl(); }`, "int method 'rotl' expects 1 argument\\(s\\), found 0");
  });

  it("the unsigned words' operators type where they are spelled", () => {
    // The positive pins: a u32 comparison answers bool, a u64 division
    // answers u64, and neither crosses into the signed widths implicitly.
    const okCmp = check(`fn probe() -> bool { return (5 as u32) < (3 as u32); }`);
    assert.equal(okCmp.ok, true, JSON.stringify(okCmp.diagnostics));
    const badCmpAsI32 = check(`fn probe() -> i32 { let a: i32 = (1 as u32) < (2 as u32); return a; }`);
    assert.equal(badCmpAsI32.ok, false, "a bool answer must not unify with i32");
    const badDivAsI32 = check(`fn probe() -> i32 { let a: i32 = (6 as u32) / (2 as u32); return a; }`);
    assert.equal(badDivAsI32.ok, false, "a u32 answer must not unify with i32");
  });

  it("rejects the method-value spelling (built-ins are not first-class)", () => {
    rejects(
      `fn probe() -> i32 { let g = 1i32.rotl; return 0; }`,
      "method values are not supported for built-in methods: 'rotl' must be called, not referenced",
    );
  });

  it("the arity and argument diagnostics point at the method name / argument", () => {
    const src = `fn probe() -> i32 {\n  return 1i32.clz(2);\n}`;
    const result = check(src);
    assert.equal(result.ok, false);
    const d = result.diagnostics.find((d) => d.code === "E0206");
    assert.ok(d, "expected the E0206 diagnostic");
    // The span covers the whole call (the arity shape the float methods
    // pin too), sitting on line 2.
    const loc = offsetToLineCol(src, d.start);
    assert.equal(loc.line, 2);
    assert.equal(src.slice(d.start, d.end), "1i32.clz(2)");
  });
});

// ---- std/bits wrapper laws (the rho-side layer) -------------------------------

/**
 * The wrappers compile through the real multi-file pipeline: the driver
 * imports the std unit from disk, exactly as the std suite's drivers do.
 */
const REPO_STD = fileURLToPath(new URL("../../../../std", import.meta.url));

async function runBitsDriver(body: string): Promise<string> {
  const driver = `import "bits.rho";\nfn main() -> i32 {\n${body}  return 0;\n}\n`;
  const project = compileProject(driver, {
    resolve: (p) => {
      try {
        return readFileSync(join(REPO_STD, p), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics, null, 2));
  assert.ok(project.result.rcVerify?.ok, "RC verify failed");
  let out = "";
  const instance = await instantiateRho(project.result.wasm!.slice(), (t) => {
    out += t;
  });
  (instance.exports["main"] as () => unknown)();
  return out;
}

describe("std/bits: the unsigned printing spellings", () => {
  // Ordering itself is the unsigned word types' own law now (the operator
  // pins above): the unit's emulation wrappers died with the builtins they
  // anticipated, and what remains here is the printing half.
  it("u32Decimal prints the unsigned value at every split boundary", async () => {
    const out = await runBitsDriver(
      [
        "bits.u32Decimal(0 - 1)",
        "bits.u32Decimal((-2147483648i32))",
        "bits.u32Decimal(42)",
        "bits.u32Decimal(1000000000)",
        "bits.u32Decimal(1999999999)",
        "bits.u32Decimal(0 - 2000000000)",
      ]
        .map((e) => `  println(${e});\n`)
        .join(""),
    );
    assert.equal(out, "4294967295\n2147483648\n42\n1000000000\n1999999999\n2294967296\n");
  });

  it("u64Decimal prints the full 64-bit unsigned value", async () => {
    const out = await runBitsDriver(
      [
        "bits.u64Decimal(0 - 1i64)",
        "bits.u64Decimal(0 - 9223372036854775807i64 - 1)",
        "bits.u64Decimal(123456789i64)",
        "bits.u64Decimal(1999999999999999999i64)",
        "bits.u64Decimal(0 - 2000000000000000000i64)",
      ]
        .map((e) => `  println(${e});\n`)
        .join(""),
    );
    assert.equal(
      out,
      "18446744073709551615\n9223372036854775808\n123456789\n1999999999999999999\n16446744073709551616\n",
    );
  });
});
