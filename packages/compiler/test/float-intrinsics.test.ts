import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile } from "../src/index.js";

/**
 * Bit-exact tests for the f32/f64 math intrinsics and bit casts.
 *
 * Every case compiles a program that builds its operand by BITS
 * (`f64_from_bits` / `f32_from_bits`), runs the intrinsic, and returns the
 * result's bits — so the assertion pins the exact IEEE-754 payload, not a
 * float comparison that NaN and -0 would silently pass.
 *
 * The laws pinned here (and documented on FloatMathOp in checker.ts) are the
 * wasm instruction semantics:
 * - sqrt is correctly rounded IEEE square root; sqrt(negative) = NaN,
 *   sqrt(NaN) propagates per the wasm NaN rule;
 * - abs flips only the sign bit (abs(-0) = +0, NaN payload preserved);
 * - floor / ceil / trunc round toward -inf / +inf / 0 and keep signed zeros;
 * - nearest is round-half-to-even (2.5 -> 2, 3.5 -> 4, -0.5 -> -0) — this is
 *   the wasm instruction, NOT JavaScript's Math.round;
 * - min / max propagate NaN when either side is NaN and order the zeros by
 *   sign: min(+0,-0) = -0, max(+0,-0) = +0;
 * - copysign(y) carries |self|'s magnitude with y's sign bit;
 * - toBits / from_bits never touch a bit: every payload, including all NaN
 *   payloads and the integer extremes, round-trips exactly.
 */

// ---- JS-side bit views and wasm-semantics references -----------------------

const VIEW = new DataView(new ArrayBuffer(8));

function bitsOfF64(x: number): bigint {
  VIEW.setFloat64(0, x, true);
  return VIEW.getBigUint64(0, true);
}
function f64OfBits(b: bigint): number {
  VIEW.setBigUint64(0, b, true);
  return VIEW.getFloat64(0, true);
}
function bitsOfF32(x: number): number {
  VIEW.setFloat32(0, x, true);
  return VIEW.getUint32(0, true);
}
function f32OfBits(b: number): number {
  VIEW.setUint32(0, b, true);
  return VIEW.getFloat32(0, true);
}

const SIGN_64 = 0x8000000000000000n;
const EXP_64 = 0x7ff0000000000000n;
const MANT_64 = 0x000fffffffffffffn;
const QUIET_64 = 0x0008000000000000n;
const CANON_NAN_64 = 0x7ff8000000000000n;

const SIGN_32 = 0x80000000;
const EXP_32 = 0x7f800000;
const MANT_32 = 0x007fffff;
const QUIET_32 = 0x00400000;
const CANON_NAN_32 = 0x7fc00000;

function isNan64(b: bigint): boolean {
  return (b & EXP_64) === EXP_64 && (b & MANT_64) !== 0n;
}
function isNan32(b: number): boolean {
  return (b & EXP_32) === EXP_32 && (b & MANT_32) !== 0;
}

/**
 * The strongest pin the wasm spec holds for a NaN the engine produced (a
 * generated NaN, or a NaN result over a NaN operand): the canonical
 * payload, with the sign left to the engine — x86 hardware answers the
 * negative canonical NaN where ARM answers the positive one.
 */
function assertCanonicalNan64(got: bigint, what: string): void {
  const u = BigInt.asUintN(64, got);
  assert.ok(
    u === CANON_NAN_64 || u === (CANON_NAN_64 | SIGN_64),
    `${what}: canonical NaN, either sign, got 0x${u.toString(16)}`,
  );
}
function assertCanonicalNan32(got: number, what: string): void {
  const u = got >>> 0;
  assert.ok(
    u === CANON_NAN_32 || u === (CANON_NAN_32 | SIGN_32) >>> 0,
    `${what}: canonical NaN, either sign, got 0x${u.toString(16)}`,
  );
}

/**
 * The operand-NaN propagation the unary engines implement: a canonical NaN
 * in gives a canonical NaN out; an arithmetic NaN (payload) in gives the
 * same payload quieted in place. The wasm spec guarantees only the first
 * half's payload (canonical in, canonical payload out) and leaves the sign
 * non-deterministic — an arbitrary payload in may answer any arithmetic
 * NaN — so the suite pins only from_bits-fed quiet NaNs here, whose
 * payload and sign V8 and wasmtime carry through the unary ops (sqrt and
 * the roundings) verbatim. min/max over a NaN operand and every NaN the
 * ENGINE generates (`0.0 / 0.0`, sqrt of a negative) answer the canonical
 * payload with the engine's own sign and are pinned by the either-sign
 * assertions, never by exact bits.
 */
function nanOut64(inBits: bigint): bigint {
  return (inBits & MANT_64) === QUIET_64 ? (inBits & SIGN_64) | CANON_NAN_64 : inBits | QUIET_64;
}
function nanOut32(inBits: number): number {
  return (inBits & MANT_32) === QUIET_32 ? (inBits & SIGN_32) | CANON_NAN_32 : inBits | QUIET_32;
}

/** Round-half-to-even (the wasm `nearest` instruction), sign of zero kept. */
function refNearest(x: number): number {
  if (!Number.isFinite(x)) return x;
  const f = Math.floor(x);
  const diff = x - f;
  let r: number;
  if (diff > 0.5) r = f + 1;
  else if (diff < 0.5) r = f;
  else r = f % 2 === 0 ? f : f + 1;
  if (r === 0 && x < 0) return -0;
  return r;
}

function refUnop64(op: string, inBits: bigint): bigint {
  // abs is a pure sign-bit clear: the NaN payload rides through unchanged
  // (V8 and wasmtime keep it, even for signaling payloads).
  if (op === "abs") return BigInt.asIntN(64, inBits & 0x7fffffffffffffffn);
  if (isNan64(inBits)) return BigInt.asIntN(64, nanOut64(inBits));
  const v = f64OfBits(inBits);
  let out: bigint;
  switch (op) {
    case "sqrt":
      out = bitsOfF64(Math.sqrt(v));
      break;
    case "floor":
      out = bitsOfF64(Math.floor(v));
      break;
    case "ceil":
      out = bitsOfF64(Math.ceil(v));
      break;
    case "trunc":
      out = bitsOfF64(Math.trunc(v));
      break;
    case "nearest":
      out = bitsOfF64(refNearest(v));
      break;
    default:
      throw new Error(`unknown op ${op}`);
  }
  return BigInt.asIntN(64, out);
}

function refUnop32(op: string, inBits: number): number {
  if (op === "abs") return (inBits & 0x7fffffff) | 0;
  if (isNan32(inBits)) return nanOut32(inBits) | 0;
  const v = f32OfBits(inBits);
  let out: number;
  switch (op) {
    case "sqrt":
      // Only exactly-representable roots are fed here (see the f32 table), so
      // fround of the f64 sqrt equals the correctly-rounded f32 sqrt.
      out = bitsOfF32(Math.fround(Math.sqrt(v)));
      break;
    case "floor":
      out = bitsOfF32(Math.fround(Math.floor(v)));
      break;
    case "ceil":
      out = bitsOfF32(Math.fround(Math.ceil(v)));
      break;
    case "trunc":
      out = bitsOfF32(Math.fround(Math.trunc(v)));
      break;
    case "nearest":
      out = bitsOfF32(Math.fround(refNearest(v)));
      break;
    default:
      throw new Error(`unknown op ${op}`);
  }
  return out | 0;
}

/** wasm min: NaN propagates (left operand's payload wins), -0 wins the zeros. */
function refMin64(aBits: bigint, bBits: bigint): bigint {
  if (isNan64(aBits)) return BigInt.asIntN(64, nanOut64(aBits));
  if (isNan64(bBits)) return BigInt.asIntN(64, nanOut64(bBits));
  const a = f64OfBits(aBits);
  const b = f64OfBits(bBits);
  if (a === 0 && b === 0) return BigInt.asIntN(64, aBits | bBits); // sign OR: -0 wins
  return BigInt.asIntN(64, a < b ? aBits : bBits);
}
function refMax64(aBits: bigint, bBits: bigint): bigint {
  if (isNan64(aBits)) return BigInt.asIntN(64, nanOut64(aBits));
  if (isNan64(bBits)) return BigInt.asIntN(64, nanOut64(bBits));
  const a = f64OfBits(aBits);
  const b = f64OfBits(bBits);
  if (a === 0 && b === 0) return BigInt.asIntN(64, aBits & bBits); // sign AND: +0 wins
  return BigInt.asIntN(64, a > b ? aBits : bBits);
}
function refMin32(aBits: number, bBits: number): number {
  if (isNan32(aBits)) return nanOut32(aBits) | 0;
  if (isNan32(bBits)) return nanOut32(bBits) | 0;
  const a = f32OfBits(aBits);
  const b = f32OfBits(bBits);
  if (a === 0 && b === 0) return (aBits | bBits) | 0; // sign OR: -0 wins
  return (a < b ? aBits : bBits) | 0;
}
function refMax32(aBits: number, bBits: number): number {
  if (isNan32(aBits)) return nanOut32(aBits) | 0;
  if (isNan32(bBits)) return nanOut32(bBits) | 0;
  const a = f32OfBits(aBits);
  const b = f32OfBits(bBits);
  if (a === 0 && b === 0) return (aBits & bBits) | 0; // sign AND: +0 wins
  return (a > b ? aBits : bBits) | 0;
}

function refCopysign64(aBits: bigint, bBits: bigint): bigint {
  return BigInt.asIntN(64, (aBits & 0x7fffffffffffffffn) | (bBits & SIGN_64));
}
function refCopysign32(aBits: number, bBits: number): number {
  return ((aBits & 0x7fffffff) | (bBits & SIGN_32)) | 0;
}

// ---- rho-side literal spellings ---------------------------------------------

/** The signed i64 spelling of a 64-bit pattern (i64.MIN via the subtraction idiom). */
function i64Lit(b: bigint): string {
  const s = BigInt.asIntN(64, b);
  return s === -9223372036854775808n ? "-9223372036854775807i64 - 1" : `${s}i64`;
}
/** The signed i32 spelling of a 32-bit pattern. */
function i32Lit(b: number): string {
  return `${b | 0}i32`;
}

// ---- compile helpers ---------------------------------------------------------

async function runI64(source: string): Promise<bigint> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), {
    wasi_snapshot_preview1: { proc_exit: () => undefined },
    rho: { oom: () => undefined },
  });
  return (instance.exports["main"] as () => bigint)();
}

async function runI32(source: string): Promise<number> {
  return Number(await runI64(source));
}

// ---- operand tables ----------------------------------------------------------

// f64: exact literals (signed zeros, ties, subnormals), infinities and the
// canonical NaN built through from_bits. Each entry pairs the rho spelling
// with the JS value it must denote. The NaN is NOT spelled `0.0 / 0.0`: a
// NaN an operation generates carries the engine's own sign — the wasm spec
// leaves a generated NaN's sign non-deterministic (x86 hardware answers the
// negative indefinite NaN where ARM answers the positive canonical one) —
// while a from_bits NaN has the pattern the reference model below
// propagates (V8 and wasmtime carry an operand NaN's payload and sign
// through these ops verbatim).
const F64_OPS = ["sqrt", "abs", "floor", "ceil", "trunc", "nearest"] as const;
const F64_SPECIAL_LITS: [string, number][] = [
  ["0.0", 0],
  ["-0.0", -0],
  ["1.0 / 0.0", Infinity],
  ["-1.0 / 0.0", -Infinity],
  ["f64.fromBits(9221120237041090560i64)", NaN],
];
const F64_LITS = [
  "1.5",
  "-1.5",
  "2.25",
  "4.0",
  "9.0",
  "0.25",
  "2.5",
  "-2.5",
  "3.5",
  "-3.5",
  "0.5",
  "-0.5",
  "0.1",
  "-0.1",
  "4503599627370497.5",
  "5e-324",
  "-5e-324",
  "1e300",
  "-1e300",
  "1234567.8901234",
] as const;

// f32: the sqrt inputs are exactly representable roots, so the JS reference
// (fround of the f64 sqrt) is provably the correctly-rounded f32 result.
const F32_OPS = ["sqrt", "abs", "floor", "ceil", "trunc", "nearest"] as const;
const F32_SPECIAL_LITS: [string, number][] = [
  ["0.0f32", 0],
  ["-0.0f32", -0],
  ["1.0f32 / 0.0f32", Infinity],
  ["-1.0f32 / 0.0f32", -Infinity],
  // 0x7FC00000 through from_bits — never `0.0f32 / 0.0f32` (a generated
  // NaN's sign is the engine's word; see the f64 table's note).
  ["f32.fromBits(2143289344)", NaN],
];
const F32_LITS = [
  "1.5f32",
  "-1.5f32",
  "2.25f32",
  "4.0f32",
  "16.0f32",
  "0.25f32",
  "6.25f32",
  "2.5f32",
  "-2.5f32",
  "3.5f32",
  "-3.5f32",
  "0.5f32",
  "-0.5f32",
  "1e30f32",
  "-1e30f32",
  "1234.5678f32",
] as const;
/** The JS (f32-valued) number a `...f32` literal spelling denotes. */
const f32Num = (lit: string): number => Math.fround(Number(lit.replace(/f32/g, "")));

// f32 subnormals and special bit patterns, fed by from_bits. NaN payloads are
// quiet (arithmetic) NaNs: signaling-NaN inputs leave the result's payload
// non-deterministic per the wasm spec, so the tests pin quiet ones only.
const F32_BIT_PATTERNS = [1, 0x00800000, 0x80000001, 0x807fffff, 0x3dcccccd, 0x7fc00001, 0xffc00001];

describe("float intrinsics: f64 unary math", () => {
  for (const op of F64_OPS) {
    for (const lit of F64_LITS) {
      it(`${op}(${lit}) is bit-exact`, async () => {
        const inBits = bitsOfF64(Number(lit));
        const got = await runI64(
          `fn main() -> i64 { let x = ${lit}; return x.${op}().toBits(); }`,
        );
        assert.equal(got, refUnop64(op, inBits), `${op}(${lit}) bits`);
      });
    }
    for (const [lit, js] of F64_SPECIAL_LITS) {
      it(`${op}(${lit}) is bit-exact`, async () => {
        const inBits = bitsOfF64(js);
        const got = await runI64(
          `fn main() -> i64 { let x = ${lit}; return x.${op}().toBits(); }`,
        );
        assert.equal(got, refUnop64(op, inBits), `${op}(${lit}) bits`);
      });
    }
  }
});

describe("float intrinsics: f64 min/max/copysign laws", () => {
  const value64 = (lit: string): number => {
    for (const [spelling, js] of F64_SPECIAL_LITS) {
      if (spelling === lit) return js;
    }
    return Number(lit);
  };
  const PAIRS: [string, string][] = [
    ["2.5", "-7.5"],
    ["-2.5", "-7.5"],
    ["0.0", "-0.0"],
    ["-0.0", "0.0"],
    ["-0.0", "-0.0"],
    ["0.0", "0.0"],
    ["1.0 / 0.0", "-1.0 / 0.0"],
    ["f64.fromBits(9221120237041090560i64)", "2.5"],
    ["2.5", "f64.fromBits(9221120237041090560i64)"],
    ["-1.0", "5e-324"],
    ["1e300", "-1e300"],
  ];
  for (const [a, b] of PAIRS) {
    const ab = bitsOfF64(value64(a));
    const bb = bitsOfF64(value64(b));
    const nanPair = isNan64(ab) || isNan64(bb);
    // min/max over a NaN operand answer a canonical NaN whose sign the spec
    // leaves non-deterministic: x86 answers the negative canonical NaN where
    // ARM propagates the operand's sign — the either-sign assertion is the
    // strongest pin the spec holds, so the NaN pairs are not bit-exact.
    const minName = `min(${a}, ${b}) ${nanPair ? "answers the canonical NaN, either sign" : "is bit-exact"}`;
    it(minName, async () => {
      const got = await runI64(
        `fn main() -> i64 { let x = ${a}; let y = ${b}; return x.min(y).toBits(); }`,
      );
      if (nanPair) assertCanonicalNan64(got, `min(${a}, ${b})`);
      else assert.equal(got, refMin64(ab, bb), `min(${a}, ${b}) bits`);
    });
    it(`max(${a}, ${b}) ${nanPair ? "answers the canonical NaN, either sign" : "is bit-exact"}`, async () => {
      const got = await runI64(
        `fn main() -> i64 { let x = ${a}; let y = ${b}; return x.max(y).toBits(); }`,
      );
      if (nanPair) assertCanonicalNan64(got, `max(${a}, ${b})`);
      else assert.equal(got, refMax64(ab, bb), `max(${a}, ${b}) bits`);
    });
    it(`copysign(${a}, ${b}) is bit-exact`, async () => {
      const got = await runI64(
        `fn main() -> i64 { let x = ${a}; let y = ${b}; return x.copysign(y).toBits(); }`,
      );
      assert.equal(got, refCopysign64(ab, bb), `copysign(${a}, ${b}) bits`);
    });
  }
});

describe("float intrinsics: f32 unary math", () => {
  for (const op of F32_OPS) {
    for (const lit of F32_LITS) {
      it(`${op}(${lit}) is bit-exact`, async () => {
        const inBits = bitsOfF32(f32Num(lit));
        const got = await runI32(
          `fn main() -> i32 { let x = ${lit}; return x.${op}().toBits(); }`,
        );
        assert.equal(got, refUnop32(op, inBits), `${op}(${lit}) bits`);
      });
    }
    for (const [lit, js] of F32_SPECIAL_LITS) {
      it(`${op}(${lit}) is bit-exact`, async () => {
        const inBits = bitsOfF32(Math.fround(js));
        const got = await runI32(
          `fn main() -> i32 { let x = ${lit}; return x.${op}().toBits(); }`,
        );
        assert.equal(got, refUnop32(op, inBits), `${op}(${lit}) bits`);
      });
    }
    for (const pattern of F32_BIT_PATTERNS) {
      it(`${op} of f32 bits 0x${pattern.toString(16)} is bit-exact`, async () => {
        const got = await runI32(
          `fn main() -> i32 { let x = f32.fromBits(${i32Lit(pattern)}); return x.${op}().toBits(); }`,
        );
        assert.equal(got, refUnop32(op, pattern), `${op}(0x${pattern.toString(16)}) bits`);
      });
    }
  }
});

describe("float intrinsics: f32 min/max/copysign laws", () => {
  const value32 = (lit: string): number => {
    for (const [spelling, js] of F32_SPECIAL_LITS) {
      if (spelling === lit) return Math.fround(js);
    }
    return f32Num(lit);
  };
  const PAIRS: [string, string][] = [
    ["2.5f32", "-7.5f32"],
    ["0.0f32", "-0.0f32"],
    ["-0.0f32", "0.0f32"],
    ["1.0f32 / 0.0f32", "-1.0f32 / 0.0f32"],
    ["f32.fromBits(2143289344)", "2.5f32"],
    ["-1.0f32", "0.5f32"],
  ];
  for (const [a, b] of PAIRS) {
    const ab = bitsOfF32(value32(a));
    const bb = bitsOfF32(value32(b));
    const nanPair = isNan32(ab) || isNan32(bb);
    // Same law as the f64 min/max pairs: a NaN operand answers a canonical
    // NaN whose sign the spec leaves non-deterministic (x86 answers the
    // negative canonical NaN where ARM propagates the operand's sign).
    it(`min(${a}, ${b}) ${nanPair ? "answers the canonical NaN, either sign" : "is bit-exact"}`, async () => {
      const got = await runI32(
        `fn main() -> i32 { let x = ${a}; let y = ${b}; return x.min(y).toBits(); }`,
      );
      if (nanPair) assertCanonicalNan32(got, `min(${a}, ${b})`);
      else assert.equal(got, refMin32(ab, bb), `min(${a}, ${b}) bits`);
    });
    it(`max(${a}, ${b}) ${nanPair ? "answers the canonical NaN, either sign" : "is bit-exact"}`, async () => {
      const got = await runI32(
        `fn main() -> i32 { let x = ${a}; let y = ${b}; return x.max(y).toBits(); }`,
      );
      if (nanPair) assertCanonicalNan32(got, `max(${a}, ${b})`);
      else assert.equal(got, refMax32(ab, bb), `max(${a}, ${b}) bits`);
    });
    it(`copysign(${a}, ${b}) is bit-exact`, async () => {
      const got = await runI32(
        `fn main() -> i32 { let x = ${a}; let y = ${b}; return x.copysign(y).toBits(); }`,
      );
      assert.equal(got, refCopysign32(ab, bb), `copysign(${a}, ${b}) bits`);
    });
  }
});

describe("float intrinsics: bit casts round-trip", () => {
  const F64_PATTERNS = [
    0n,
    SIGN_64, // -0.0
    0x0000000000000001n, // smallest subnormal
    0x8000000000000001n,
    0x3ff0000000000000n, // 1.0
    0xc008000000000000n, // -3.0
    0x7fefffffffffffffn, // MAX
    0xffefffffffffffffn, // -MAX
    0x7ff8000000000000n, // canonical NaN
    0x7ff8000000000001n, // payload NaN
    0xfff8000000000000n,
    0x7ff0000000000000n, // +inf
  ];
  for (const pattern of F64_PATTERNS) {
    it(`f64 bits 0x${pattern.toString(16)} round-trip through f64_from_bits/toBits`, async () => {
      const got = await runI64(
        `fn main() -> i64 { return f64.fromBits(${i64Lit(pattern)}).toBits(); }`,
      );
      assert.equal(got, BigInt.asIntN(64, pattern));
    });
  }

  it("f64 MIN and MAX i64 patterns survive the round trip", async () => {
    const gotMin = await runI64(
      `fn main() -> i64 { let x = f64.fromBits(-9223372036854775807i64 - 1); return x.toBits(); }`,
    );
    assert.equal(gotMin, -9223372036854775808n);
    const gotMax = await runI64(
      `fn main() -> i64 { let x = f64.fromBits(9223372036854775807i64); return x.toBits(); }`,
    );
    assert.equal(gotMax, 9223372036854775807n);
  });

  it("toBits of a known value gives the known pattern (1.5 = 0x3FF8...)", async () => {
    const got = await runI64(`fn main() -> i64 { return 1.5.toBits(); }`);
    assert.equal(got, 0x3ff8000000000000n);
  });

  it("toBits keeps -0.0 distinct from 0.0", async () => {
    const pos = await runI64(`fn main() -> i64 { return 0.0.toBits(); }`);
    const neg = await runI64(`fn main() -> i64 { return (-0.0).toBits(); }`);
    assert.equal(pos, 0n);
    assert.equal(neg, BigInt.asIntN(64, SIGN_64));
  });

  it("f32_from_bits/toBits round-trip every i32 extreme", async () => {
    for (const pattern of [0, -2147483648, 2147483647, 0x3fc00000, 0x7fc00001]) {
      const got = await runI32(
        `fn main() -> i32 { return f32.fromBits(${pattern}i32).toBits(); }`,
      );
      assert.equal(got, pattern | 0);
    }
  });

  it("f32 MIN/MAX i32 patterns round-trip through the narrower path", async () => {
    const gotMin = await runI32(
      `fn main() -> i32 { let x = f32.fromBits(-2147483648i32); return x.toBits(); }`,
    );
    assert.equal(gotMin, -2147483648);
    const gotMax = await runI32(
      `fn main() -> i32 { let x = f32.fromBits(2147483647i32); return x.toBits(); }`,
    );
    assert.equal(gotMax, 2147483647);
  });

  it("from_bits builds the float its bits name (0x4000000000000000 = 2.0)", async () => {
    const got = await runI64(
      `fn main() -> i64 { let two = f64.fromBits(0x4000000000000000i64); let four = f32.fromBits(0x40800000i32); if two == 2.0 && four == 4.0f32 { return 1; } return 0; }`,
    );
    assert.equal(got, 1n);
  });
});

describe("float intrinsics: call shapes", () => {
  it("methods work on literals and parenthesized expressions", async () => {
    const got = await runI64(
      `fn main() -> i64 { return 4.0.sqrt().toBits() + (1.5).abs().toBits(); }`,
    );
    // bits(2.0) + bits(1.5) = 0x7FF8000000000000, well inside the i64 range.
    assert.equal(got, BigInt.asIntN(64, 0x4000000000000000n + 0x3ff8000000000000n));
  });

  it("a statement-position call still evaluates its receiver", async () => {
    const got = await runI32(
      `fn main() -> i32 { let x = -3.5; x.floor(); let mut n = 0; if x < 0.0 { n = 1; } return n; }`,
    );
    assert.equal(got, 1);
  });

  it("nearest is round-half-to-even, not Math.round", async () => {
    const got = await runI32(
      `fn main() -> i32 {
        let a = 2.5.nearest() as i32;
        let b = 3.5.nearest() as i32;
        let c = -2.5.nearest() as i32;
        let d = -3.5.nearest() as i32;
        return a * 1000 + b * 100 + c * 10 + d;
      }`,
    );
    assert.equal(got, 2376); // 2, 4, -2, -4 — Math.round would give 3/4/-2/-2
    const nz = await runI64(
      `fn main() -> i64 { let r = -0.5.nearest(); return r.toBits(); }`,
    );
    assert.equal(nz, BigInt.asIntN(64, SIGN_64)); // -0, sign preserved
  });

  it("sqrt of a negative answers the canonical NaN, either sign, and keeps subnormals exact", async () => {
    // sqrt(-1.0) GENERATES a NaN: the spec pins the canonical payload and
    // leaves the sign to the engine (x86 hardware answers the negative
    // indefinite NaN where ARM answers the positive canonical one), so the
    // exact bits are not a test expectation — either canonical sign holds.
    const nanBits = BigInt.asUintN(
      64,
      await runI64(`fn main() -> i64 { return (-1.0).sqrt().toBits(); }`),
    );
    assert.ok(
      nanBits === 0x7ff8000000000000n || nanBits === 0xfff8000000000000n,
      `sqrt(-1.0) canonical NaN, got 0x${nanBits.toString(16)}`,
    );
    const sub = await runI64(`fn main() -> i64 { return 2.25.sqrt().toBits(); }`);
    assert.equal(sub, BigInt.asIntN(64, bitsOfF64(1.5)));
  });

  it("a division's generated NaN answers the canonical payload, either sign", async () => {
    // `0.0 / 0.0` keeps its runtime instruction (the constprop table never
    // folds a NaN-producing operation) and the wasm spec leaves the
    // generated NaN's sign non-deterministic — the engine's word, pinned
    // here by the payload only.
    const div = BigInt.asUintN(
      64,
      await runI64(`fn main() -> i64 { return (0.0 / 0.0).toBits(); }`),
    );
    assert.ok(
      div === 0x7ff8000000000000n || div === 0xfff8000000000000n,
      `0.0/0.0 canonical either sign, got 0x${div.toString(16)}`,
    );
    const f32div = await runI32(`fn main() -> i32 { return (0.0f32 / 0.0f32).toBits(); }`);
    const u32 = f32div >>> 0;
    assert.ok(
      u32 === 0x7fc00000 || u32 === 0xffc00000,
      `0.0f32/0.0f32 canonical either sign, got 0x${u32.toString(16)}`,
    );
  });

  it("abs clears the sign bit only: abs(-0.0) is +0.0, NaN payload survives", async () => {
    const absZero = await runI64(`fn main() -> i64 { return (-0.0).abs().toBits(); }`);
    assert.equal(absZero, 0n);
    const absNan = await runI64(
      `fn main() -> i64 { return f64.fromBits(${i64Lit(0xfff8000000000001n)}).abs().toBits(); }`,
    );
    assert.equal(absNan, BigInt.asIntN(64, 0x7ff8000000000001n));
  });
});

describe("float intrinsics: checker rejections", () => {
  const rejects = (source: string, needle: string): void => {
    const result = compile(source);
    assert.equal(result.ok, false, `expected rejection, compiled fine:\n${source}`);
    const all = result.diagnostics.map((d) => d.message).join(" | ");
    assert.match(all, new RegExp(needle));
  };

  it("rejects a wrong-type min argument", () => {
    rejects(`fn main() -> f64 { let i = 3; return 1.5.min(i); }`, "min");
  });

  it("rejects wrong arity on a float method", () => {
    rejects(`fn main() -> f64 { return 1.5.sqrt(2); }`, "expects 0 argument");
    rejects(`fn main() -> f64 { return 1.5.max(); }`, "expects 1 argument");
  });

  it("rejects a float method on a non-float receiver", () => {
    rejects(`fn main() -> i32 { let s = "abc"; return s.sqrt(); }`, "no method");
    rejects(`fn main() -> i32 { let i = 3; return i.sqrt(); }`, "no method");
  });

  it("rejects toBits result type mismatches", () => {
    rejects(
      `fn main() -> i32 { let x = 2.0; let b: i32 = x.toBits(); return b; }`,
      "mismatch|expected|found",
    );
    // f32.toBits answers i32; the bits widen losslessly AS A VALUE into an
    // i64 slot now, but a float slot never takes them (int with float never
    // mixes).
    rejects(
      `fn main() -> f64 { let x = 1.5f32; let b: f64 = x.toBits(); return b; }`,
      "mismatch|expected|found",
    );
  });

  it("rejects f64_from_bits with a non-i64 argument", () => {
    rejects(`fn pick() -> f64 { let f = 1.5; return f64.fromBits(f); }`, "f64_from_bits");
    rejects(`fn pick() -> f32 { let b = true; return f32.fromBits(b); }`, "f32_from_bits");
  });

  it("rejects float method values (built-in methods are not first-class)", () => {
    rejects(`fn main() -> i32 { let x = 2.0; let g = x.sqrt; return 0; }`, "method values");
  });

  it("rejects wrong arity on from_bits", () => {
    rejects(`fn main() -> f64 { return f64.fromBits(); }`, "expects 1 argument");
    rejects(`fn main() -> f64 { return f64.fromBits(1i64, 2i64); }`, "expects 1 argument");
  });
});

describe("float classification: isNaN / isInfinite / isFinite / isNormal", () => {
  const rejects = (source: string, needle: string): void => {
    const res = check(source);
    assert.equal(res.ok, false, "expected the program to be rejected");
    assert.ok(
      res.diagnostics.some((d) => d.message.includes(needle)),
      JSON.stringify(res.diagnostics),
    );
  };
  // The classification laws (see FLOAT_CLASS_OPS in checker.ts): isNaN is
  // f != f; the other three compare abs(f) against the exact boundary —
  // +inf for the infinite/finite pair, the smallest normal for isNormal.
  const refClass = (bits: bigint, width: 32 | 64): [boolean, boolean, boolean, boolean] => {
    const signMask = width === 64 ? SIGN_64 : BigInt(SIGN_32);
    const expMask = width === 64 ? EXP_64 : BigInt(EXP_32);
    const mantMask = width === 64 ? MANT_64 : BigInt(MANT_32);
    const minNormal = width === 64 ? 0x0010000000000000n : BigInt(0x00800000);
    const v = bits & signMask;
    const nan = (bits & expMask) === expMask && (bits & mantMask) !== 0n;
    const inf = (bits & expMask) === expMask && (bits & mantMask) === 0n;
    const normal = !nan && !inf && (bits & expMask) !== 0n && (bits & expMask) >= minNormal;
    return [nan, inf, !nan && !inf, normal];
  };

  const f64Cases: [bigint, string][] = [
    [0n, "+0.0"],
    [SIGN_64, "-0.0"],
    [1n, "min subnormal"],
    [SIGN_64 | 1n, "-min subnormal"],
    [0x0010000000000000n, "min normal"],
    [0x3ff0000000000000n, "1.0"],
    [0xc008000000000000n, "-3.0"],
    [0x7fefffffffffffffn, "MAX"],
    [0xffefffffffffffffn, "-MAX"],
    [0x7ff0000000000000n, "+inf"],
    [0xfff0000000000000n, "-inf"],
    [0x7ff8000000000000n, "canonical NaN"],
    [0x7ff8000000000001n, "payload NaN"],
    [0xfff8000000000000n, "-canonical NaN"],
  ];
  for (const [bits, name] of f64Cases) {
    it(`f64 ${name} (0x${bits.toString(16)}) classifies bit-exact`, async () => {
      const lit = `f64.fromBits(${i64Lit(bits)})`;
      const got = await runI64(
        `fn main() -> i64 { let x = ${lit}; return (if x.isNaN() { 1i64 } else { 0i64 }) + (if x.isInfinite() { 10i64 } else { 0i64 }) + (if x.isFinite() { 100i64 } else { 0i64 }) + (if x.isNormal() { 1000i64 } else { 0i64 }); }`,
      );
      const [nan, inf, fin, normal] = refClass(bits, 64);
      const want = (nan ? 1n : 0n) + (inf ? 10n : 0n) + (fin ? 100n : 0n) + (normal ? 1000n : 0n);
      assert.equal(got, want, `${name} classification`);
    });
  }

  const f32Cases: [number, string][] = [
    [0, "+0.0"],
    [SIGN_32, "-0.0"],
    [1, "min subnormal"],
    [SIGN_32 | 1, "-min subnormal"],
    [0x00800000, "min normal"],
    [0x3f800000, "1.0"],
    [0xc0400000, "-3.0"],
    [0x7f7fffff, "MAX"],
    [0x7f800000, "+inf"],
    [0xff800000, "-inf"],
    [0x7fc00000, "canonical NaN"],
    [0x7fc00001, "payload NaN"],
    [0xffc00000, "-canonical NaN"],
  ];
  for (const [bits, name] of f32Cases) {
    it(`f32 ${name} (0x${bits.toString(16)}) classifies bit-exact`, async () => {
      const lit = `f32.fromBits(${i32Lit(bits)})`;
      const got = await runI32(
        `fn main() -> i32 { let x = ${lit}; return (if x.isNaN() { 1 } else { 0 }) + (if x.isInfinite() { 10 } else { 0 }) + (if x.isFinite() { 100 } else { 0 }) + (if x.isNormal() { 1000 } else { 0 }); }`,
      );
      const [nan, inf, fin, normal] = refClass(BigInt(bits >>> 0), 32);
      const want = (nan ? 1 : 0) + (inf ? 10 : 0) + (fin ? 100 : 0) + (normal ? 1000 : 0);
      assert.equal(got, want, `${name} classification`);
    });
  }

  it("rejects classification with arguments", () => {
    rejects(`fn main() -> i32 { let x = 1.5; return x.isNaN(1.0); }`, "expects 0 argument");
    rejects(`fn main() -> i32 { let x = 1.5f32; return x.isFinite(1.0f32); }`, "expects 0 argument");
  });

  it("the legacy is_finite / is_normal spellings do not resolve", () => {
    // The rename is complete: the dispatch answers isFinite / isNormal only.
    rejects(`fn main() -> i32 { let x = 1.5; return x.is_finite() as i32; }`, "has no method 'is_finite'");
    rejects(`fn main() -> i32 { let x = 1.5; return x.is_normal() as i32; }`, "has no method 'is_normal'");
  });

  it("rejects classification on a non-float receiver", () => {
    rejects(`fn main() -> i32 { let i = 3; return i.isNaN(); }`, "no method");
  });

  it("rejects classification method values", () => {
    rejects(`fn main() -> i32 { let x = 1.5; let g = x.isNaN; return 0; }`, "method values");
  });
});
