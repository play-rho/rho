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
 * The integer bit intrinsics and unsigned views (INT_BIT_METHODS in
 * checker.ts pins the law each name carries): `rotl`/`rotr`, `clz`/`ctz`/
 * `popcount`, `byteswap` on i32 and i64 receivers, and the unsigned views
 * `udiv`/`urem`/`shr_u`. Every case runs the REAL pipeline (compile +
 * instantiate + call) and pins the exact wasm-level answer; the opcode
 * section pins the emitted BYTES, not just the values.
 *
 * The laws, stated once here and mirrored in the doc tables:
 * - rotate/shift counts are masked by the width (wasm law): counts >= width
 *   wrap — `rotl(x, 32)` is `x`, `shr_u(x, 32)` is 0 — and a negative count
 *   acts as its two's-complement residue (low width bits).
 * - clz/ctz answer the WIDTH itself for an all-zero receiver; popcount
 *   answers 0. All three answer in the receiver's own width.
 * - byteswap reverses the bytes (a pure permutation, never traps); no
 *   single wasm instruction computes it, so the lowering expands a fixed
 *   rotate-and-mask pair — pinned here down to the rotl opcode byte.
 * - udiv/urem read BOTH operands as unsigned bit patterns and trap ONLY on
 *   a zero divisor, with the same trap record (kind, operands, site) the
 *   signed `/` and `%` fill; the signed MIN/-1 corner does not exist
 *   unsigned and cannot fault.
 * - shr_u shifts zeros in (the unsigned view `>>` gives only on `byte`).
 * - ult/ule/ugt/uge order BOTH operands as unsigned bit patterns, bool from
 *   ONE wasm comparison instruction each; ucmp is the branchless ugt - ult
 *   three-way (-1/0/1, the `Cmp` sign convention). Neither ever traps, and
 *   both disagree with the signed operators exactly on the negative
 *   patterns — the divergence the ordering pins nail down.
 *
 * The silent-wrap arithmetic law is untouched: every value here is a bit
 * pattern exercise, and none of the new ops changes any operator's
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
    assert.equal(await runI32(`fn main() -> i32 { return 0x80000001i32.rotl(1); }`), 3);
  });
  it("popcount_i32(0xFFFFFFFF) is 32", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return 0xFFFFFFFFi32.popcount(); }`), 32);
  });
  it("clz_i32(1) is 31", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return 1i32.clz(); }`), 31);
  });
  it("byteswap_i32(0x12345678) is 0x78563412", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return 0x12345678i32.byteswap(); }`), 0x78563412 | 0);
  });
  it("byteswap_i64(0x0001020304050607) is 0x0706050403020100", async () => {
    assert.equal(
      await runI64(`fn main() -> i64 { return 0x0001020304050607i64.byteswap(); }`),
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

  it("udiv/urem read both operands unsigned (MIN/-1 cannot fault)", async () => {
    // -1 as unsigned is 0xFFFFFFFF: /2 -> 0x7FFFFFFF, %10 -> 5.
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 1).udiv(2); }`), 0x7fffffff | 0);
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 1).urem(10); }`), 5);
    // MIN as unsigned is 2^31: /-1 (0xFFFFFFFF) -> 0, %10 -> 8. The signed
    // MIN / -1 trap corner does not exist unsigned — this RUNS.
    assert.equal(await runI32(`fn main() -> i32 { return 0x80000000i32.udiv(0 - 1); }`), 0);
    assert.equal(await runI32(`fn main() -> i32 { return 0x80000000i32.urem(10); }`), 8);
    // MAX / MAX and MAX % MAX are 1 / 0.
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 1).udiv(0 - 1); }`), 1);
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 1).urem(0 - 1); }`), 0);
  });

  it("shr_u shifts zeros in; the sign bit never propagates", async () => {
    assert.equal(await runI32(`fn main() -> i32 { return 0x80000000i32.shr_u(31); }`), 1);
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 1).shr_u(28); }`), 15);
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 1).shr_u(4); }`), 0x0fffffff);
    // The signed `>>` on the same operand propagates the sign — the two
    // views differ exactly here.
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 16) >> 1; }`), 0 - 8);
  });
});

// ---- unsigned ordering views (ult/ule/ugt/uge/ucmp) ---------------------------
//
// The unsigned spelling of the ordering operators, as u-prefix methods on
// i32/i64 (INT_CMP_METHODS in checker.ts pins the law): both operands read
// as bit patterns, bool answers from ONE wasm comparison instruction, and
// `ucmp` is the three-way -1/0/1 form under the `Cmp` sign convention. The
// literal-operand cases double as constprop pins (the fold must be bit-exact
// or these go red).
describe("unsigned ordering: the ordering pins, exactly", () => {
  // bool answers ride a branch (the hot-kernel shape); the -1/0/1 of ucmp
  // returns directly.
  const bit = (cond: string): string => `fn main() -> i32 { if ${cond} { return 1; } return 0; }`;
  const bit64 = (cond: string): string => `fn main() -> i64 { if ${cond} { return 1; } return 0; }`;

  it("i32: -1 as a pattern is ABOVE zero, where the signed `<` says below", async () => {
    assert.equal(await runI32(bit(`(0 - 1).ult(0)`)), 0, "0xFFFFFFFF < 0 is false");
    assert.equal(await runI32(bit(`(0 - 1).ugt(0)`)), 1, "0xFFFFFFFF > 0 is true");
    assert.equal(await runI32(bit(`(0 - 1).uge(0)`)), 1);
    assert.equal(await runI32(bit(`0.ult(0 - 1)`)), 1);
    assert.equal(await runI32(`fn main() -> i32 { return (0 - 1).ucmp(0); }`), 1);
    assert.equal(await runI32(`fn main() -> i32 { return 0.ucmp(0 - 1); }`), 0 - 1);
    assert.equal(await runI32(`fn main() -> i32 { return 7.ucmp(7); }`), 0);
  });

  it("i32: MIN as a pattern is 2^31, ABOVE 1 — the signed operators get this backwards", async () => {
    assert.equal(await runI32(bit(`0x80000000i32.ugt(1)`)), 1);
    assert.equal(await runI32(bit(`0x80000000i32.ult(1)`)), 0);
    assert.equal(await runI32(`fn main() -> i32 { return 0x80000000i32.ucmp(1); }`), 1);
    // The signed views on the same pair, pinned for the divergence: MIN < 1
    // signed is TRUE. The two orderings differ exactly here.
    assert.equal(await runI32(bit(`0x80000000i32 < 1`)), 1);
  });

  it("i32: ties and the strict/non-strict split", async () => {
    assert.equal(await runI32(bit(`0.ult(0)`)), 0);
    assert.equal(await runI32(bit(`0.ule(0)`)), 1);
    assert.equal(await runI32(bit(`0.ugt(0)`)), 0);
    assert.equal(await runI32(bit(`0.uge(0)`)), 1);
    assert.equal(await runI32(bit(`2147483647.ult(0 - 2147483647 - 1)`)), 1, "MAX < MIN unsigned is true");
  });

  it("i64: the same laws over 64-bit patterns", async () => {
    assert.equal(await runI64(bit64(`(-1i64).ult(0i64)`)), 0n);
    assert.equal(await runI64(bit64(`(-1i64).ugt(0i64)`)), 1n);
    assert.equal(await runI64(bit64(`(-1i64).ule(-1i64)`)), 1n);
    // ucmp answers i32 (the Cmp sign convention) whatever the operand width,
    // so these mains return i32 over i64 patterns.
    assert.equal(await runI32(`fn main() -> i32 { return (-1i64).ucmp(0i64); }`), 1);
    assert.equal(await runI32(`fn main() -> i32 { return 0i64.ucmp(-1i64); }`), 0 - 1);
    assert.equal(await runI32(`fn main() -> i32 { return 5i64.ucmp(5i64); }`), 0);
    // MIN as a pattern is 2^63, ABOVE MAX (2^63 - 1): signed says MIN < MAX,
    // the unsigned answer is the opposite — the ucmp sign convention pinned
    // at the widest divergence.
    assert.equal(
      await runI32(`fn main() -> i32 { return (-9223372036854775807i64 - 1).ucmp(9223372036854775807i64); }`),
      1,
    );
  });
});

describe("bit intrinsics: count masking (the wasm law, documented in the docs)", () => {
  it("counts of the width are identities; width+1 is the width-1 shift", async () => {
    // The masking law covers shifts and rotates alike: the count is taken
    // modulo the width, so x.shr_u(32) IS x (never 0).
    assert.equal(await runI32(`fn main() -> i32 { return 0x12345678i32.rotl(32); }`), 0x12345678 | 0);
    assert.equal(await runI32(`fn main() -> i32 { return 0x12345678i32.rotr(32); }`), 0x12345678 | 0);
    assert.equal(await runI32(`fn main() -> i32 { return 0x12345678i32.shr_u(32); }`), 0x12345678 | 0);
    assert.equal(await runI32(`fn main() -> i32 { return 0x12345678i32.rotl(33); }`), await runI32(`fn main() -> i32 { return 0x12345678i32.rotl(1); }`));
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(64); }`), BigInt.asIntN(64, 0x123456789abcdefn));
    assert.equal(
      await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(65); }`),
      await runI64(`fn main() -> i64 { return ${u64(0x123456789abcdefn)}.rotl(1); }`),
    );
    assert.equal(
      await runI64(`fn main() -> i64 { return ${u64(M64)}.shr_u(64); }`),
      BigInt.asIntN(64, M64),
    );
  });

  it("negative counts act as their two's-complement residue", async () => {
    assert.equal(
      await runI32(`fn main() -> i32 { return 0x12345678i32.rotl(0 - 1); }`),
      await runI32(`fn main() -> i32 { return 0x12345678i32.rotl(31); }`),
    );
    assert.equal(
      await runI32(`fn main() -> i32 { return 0x12345678i32.shr_u(0 - 1); }`),
      await runI32(`fn main() -> i32 { return 0x12345678i32.shr_u(31); }`),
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

  it("udiv/urem64 read both operands unsigned", async () => {
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(M64)}.udiv(2); }`), BigInt.asIntN(64, M64 / 2n));
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(M64)}.urem(10); }`), 5n);
    // The signed MIN / -1 corner, unsigned: 2^63 / (2^64-1) is 0 — runs fine.
    assert.equal(await runI64(`fn main() -> i64 { return (-9223372036854775807i64 - 1).udiv(0 - 1i64); }`), 0n);
    assert.equal(await runI64(`fn main() -> i64 { return 1i64.udiv(1i64); }`), 1n);
  });

  it("shr_u64 shifts zeros in", async () => {
    assert.equal(await runI64(`fn main() -> i64 { return (-9223372036854775807i64 - 1).shr_u(63); }`), 1n);
    assert.equal(await runI64(`fn main() -> i64 { return ${u64(M64)}.shr_u(60); }`), 15n);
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
  bin(0x6e, "x.udiv(y)", "i32.div_u (with the zero-divisor guard ahead of it)");
  bin(0x70, "x.urem(y)", "i32.rem_u");
  bin(0x76, "x.shr_u(y)", "i32.shr_u");
  un(0x67, "x.clz()", "i32.clz");
  un(0x68, "x.ctz()", "i32.ctz");
  un(0x69, "x.popcount()", "i32.popcnt");
  bin64(0x89, "x.rotl(y)", "i64.rotl");
  bin64(0x8a, "x.rotr(y)", "i64.rotr");
  bin64(0x80, "x.udiv(y)", "i64.div_u");
  bin64(0x82, "x.urem(y)", "i64.rem_u");
  bin64(0x88, "x.shr_u(y)", "i64.shr_u");
  un64(0x79, "x.clz()", "i64.clz");
  un64(0x7a, "x.ctz()", "i64.ctz");
  un64(0x7b, "x.popcount()", "i64.popcnt");
  // The unsigned ordering views: each is the wasm comparison instruction
  // itself (the answer lands in the bool dst; the fn returns bool, which
  // rides wasm's i32).
  binb(0x49, "x.ult(y)", "i32.lt_u");
  binb(0x4d, "x.ule(y)", "i32.le_u");
  binb(0x4b, "x.ugt(y)", "i32.gt_u");
  binb(0x4f, "x.uge(y)", "i32.ge_u");
  binb64(0x54, "x.ult(y)", "i64.lt_u");
  binb64(0x58, "x.ule(y)", "i64.le_u");
  binb64(0x56, "x.ugt(y)", "i64.gt_u");
  binb64(0x5a, "x.uge(y)", "i64.ge_u");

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

  it("ucmp expands to the branchless ugt - ult (no branches, no traps)", async () => {
    // The three-instruction expansion: i32.gt_u (0x4b), i32.lt_u (0x49) and
    // the i32.sub (0x6b) that builds the -1/0/1 answer. All three identifying
    // bytes ride the body — a lowering routed through a branch or a runtime
    // call would not contain the pair.
    for (const [source, gt, lt] of [
      ["pub fn f(x: i32, y: i32) -> i32 { x.ucmp(y) }\n", 0x4b, 0x49],
      ["pub fn f(x: i64, y: i64) -> i32 { x.ucmp(y) }\n", 0x56, 0x54],
    ] as const) {
      const c = compile(source, { build: { library: true, moduleName: "m" } });
      assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
      assert.ok(c.wasm!.includes(gt), "the expansion's unsigned gt_u byte is in the binary");
      assert.ok(c.wasm!.includes(lt), "the expansion's unsigned lt_u byte is in the binary");
      assert.ok(c.wasm!.includes(0x6b), "the expansion's i32.sub byte is in the binary");
    }
  });
});

// ---- the trap law: udiv/urem by zero, with the record the host reads --------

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

  it("udiv by zero fills the div-fault record with the call site, like / does", async () => {
    const source = "fn main() -> i32 {\n  let zero = 0;\n  return 7.udiv(zero);\n}\n";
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
    assert.ok(offset > 0, "the udiv site's offset is recorded");
    const loc = offsetToLineCol(source, offset);
    assert.equal(loc.line, 3, "the record points at the udiv line");
    assert.ok(source.slice(offset, offset + 7) === "7.udiv(", "the record points at the udiv site");
  });

  it("urem by zero traps too", async () => {
    const rec = await recordOf("fn main() -> i32 {\n  let zero = 0;\n  return 7.urem(zero);\n}\n");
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
    rejects(`fn probe() -> i64 { return 1i64.udiv(1i32); }`, "int method 'udiv' argument: expected 'i64', found 'i32'", "E0200");
    // The unsigned ordering views carry the same law: a signed/unsigned mix
    // has no widening bridge, the width mismatch is the pointed error.
    rejects(`fn probe() -> bool { return 1i32.ult(1i64); }`, "int method 'ult' argument: expected 'i32', found 'i64'", "E0200");
    rejects(`fn probe() -> i32 { return 1i64.ucmp(1i32); }`, "int method 'ucmp' argument: expected 'i64', found 'i32'", "E0200");
  });

  it("rejects a string argument with the pointed message", () => {
    rejects(`fn probe() -> i32 { return 1i32.udiv("x"); }`, "int method 'udiv' argument: expected 'i32', found 'string'", "E0200");
  });

  it("rejects bool and float operands on the ordering views", () => {
    // A bool operand is not a bit pattern to order: the unify refusal names
    // the method, the expected width and the found type.
    rejects(`fn probe() -> bool { return 1i32.ult(true); }`, "int method 'ult' argument: expected 'i32', found 'bool'", "E0200");
    rejects(`fn probe() -> bool { return 1i32.ule(1.5f32); }`, "int method 'ule' argument: expected 'i32', found 'f32'", "E0200");
    // A float RECEIVER has no unsigned view (there is no unsigned float
    // ordering): the surface refusal names the type and the method.
    rejects(`fn probe() -> bool { return 1.5f32.ult(1); }`, "type 'f32' has no method 'ult'");
    rejects(`fn probe() -> i32 { return 2.5f64.ucmp(1.5f64); }`, "type 'f64' has no method 'ucmp'");
    rejects(`fn probe() -> bool { return true.ugt(false); }`, "type 'bool' has no method 'ugt'");
  });

  it("rejects wrong arity on the unary and binary members", () => {
    rejects(`fn probe() -> i32 { return 1i32.clz(2); }`, "int method 'clz' expects 0 argument\\(s\\), found 1");
    rejects(`fn probe() -> i32 { return 1i32.popcount(1); }`, "int method 'popcount' expects 0 argument\\(s\\), found 1");
    rejects(`fn probe() -> i32 { return 1i32.rotl(); }`, "int method 'rotl' expects 1 argument\\(s\\), found 0");
    rejects(`fn probe() -> i32 { return 1i32.rotl(1, 2); }`, "int method 'rotl' expects 1 argument\\(s\\), found 2");
    rejects(`fn probe() -> i64 { return 1i64.shr_u(); }`, "int method 'shr_u' expects 1 argument\\(s\\), found 0");
    rejects(`fn probe() -> i32 { return 1i32.ucmp(); }`, "int method 'ucmp' expects 1 argument\\(s\\), found 0");
    rejects(`fn probe() -> bool { return 1i32.ult(1, 2); }`, "int method 'ult' expects 1 argument\\(s\\), found 2");
  });

  it("the ordering answers type where they are spelled: ult is bool, ucmp is i32", () => {
    // The positive pins: a bool context accepts ult, an i32 context accepts
    // ucmp, and neither crosses.
    const okCmp = check(`fn probe() -> bool { return 5.ucmp(3) > 0; }`);
    assert.equal(okCmp.ok, true, JSON.stringify(okCmp.diagnostics));
    const badUltAsI32 = check(`fn probe() -> i32 { let a: i32 = 1i32.ult(2); return a; }`);
    assert.equal(badUltAsI32.ok, false, "a bool answer must not unify with i32");
    const badUcmpAsBool = check(`fn probe() -> bool { let b: bool = 1i32.ucmp(2); return b; }`);
    assert.equal(badUcmpAsBool.ok, false, "an i32 answer must not unify with bool");
  });

  it("rejects the method-value spelling (built-ins are not first-class)", () => {
    rejects(
      `fn probe() -> i32 { let g = 1i32.rotl; return 0; }`,
      "method values are not supported for built-in methods: 'rotl' must be called, not referenced",
    );
    rejects(
      `fn probe() -> bool { let g = 1i32.ult; return false; }`,
      "method values are not supported for built-in methods: 'ult' must be called, not referenced",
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
  // Ordering itself is a LANGUAGE builtin now (ult/ule/ugt/uge/ucmp, pinned
  // above): the unit's emulation wrappers died with the builtins they
  // anticipated, and what remains here is the printing half.
  it("u32Decimal prints the unsigned value at every split boundary", async () => {
    const out = await runBitsDriver(
      [
        "bits::u32Decimal(0 - 1)",
        "bits::u32Decimal(0x80000000i32)",
        "bits::u32Decimal(42)",
        "bits::u32Decimal(1000000000)",
        "bits::u32Decimal(1999999999)",
        "bits::u32Decimal(0 - 2000000000)",
      ]
        .map((e) => `  println(${e});\n`)
        .join(""),
    );
    assert.equal(out, "4294967295\n2147483648\n42\n1000000000\n1999999999\n2294967296\n");
  });

  it("u64Decimal prints the full 64-bit unsigned value", async () => {
    const out = await runBitsDriver(
      [
        "bits::u64Decimal(0 - 1i64)",
        "bits::u64Decimal(0 - 9223372036854775807i64 - 1)",
        "bits::u64Decimal(123456789i64)",
        "bits::u64Decimal(1999999999999999999i64)",
        "bits::u64Decimal(0 - 2000000000000000000i64)",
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
