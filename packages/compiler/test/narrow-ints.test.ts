import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The narrow integer types' boundaries: `u16` (an i32 local masked to
 * 0..65535) and `i8`/`i16` (i32 locals sign-extended after every op) — the
 * `byte` masking law generalized. Every case runs the REAL pipeline and
 * pins the exact answer at the documented boundary.
 *
 * The laws, stated once:
 * - every arithmetic result reduces to its own width WHERE IT IS PRODUCED:
 *   the unsigned pair masks its low bits (0xFFFF / 0xFF), the signed pair
 *   sign-extends from its width (the shl/shr_s pair). Wrap, negation,
 *   compound assignment, field and element writes included.
 * - `>>` propagates the sign on i8/i16 (shr_s) and shifts zeros in on
 *   byte/u16 (shr_u); the signed widths order with the SIGNED instructions
 *   (-1 < 0), the unsigned pair with the signed ones too — their canonical
 *   form never goes negative, so the signed opcodes order them exactly.
 * - conversions: the unsigned narrow widens to i32/i64 zero-extended and
 *   converts to float unsigned; the signed narrow SIGN-extends (i8 -1 is
 *   i64 -1 and -1.0). The bit-pattern wrap is explicit: i8 -1 as byte is
 *   255, u16 40000 as i16 is -25536, i16 -1 as u16 is 65535.
 * - the widening lattice: i8 -> i16 -> i32 -> i64 and byte/u16 -> i32/u32
 *   -> u64 ride implicitly; the explicit wraps (i16 -> u16) do not.
 * - literals range-check their own domain, hex like decimals (0xFFi8 is an
 *   error, 0x7Fi8 fits); the minima spell through the folded unary minus.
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

const rejects = (source: string, needle: string, code = "E0207"): void => {
  const result = compile(source);
  assert.equal(result.ok, false, `expected rejection, compiled fine:\n${source}`);
  const all = result.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ");
  assert.match(all, new RegExp(needle));
  if (code !== "") {
    assert.ok(result.diagnostics.some((d) => d.code === code), `expected a ${code}, got: ${all}`);
  }
};

describe("the narrow wrap law: every result reduces where it is produced", () => {
  it("u16 masks to 16 bits; i8/i16 sign-extend to 8/16", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let mut a: u16 = 65535u16;
          if (a + 1u16) != 0u16 { return 1; }
          let mut b: i8 = 127i8;
          if (b + 1i8) != -128i8 { return 2; }
          let mut c: i16 = 32767i16;
          if (c + 1i16) != -32768i16 { return 3; }
          if (-128i8 * 2i8) != 0i8 { return 4; }
          return 0;
        }
      `),
      0,
    );
  });

  it("negation, compound assignment, field and element writes reduce too", async () => {
    assert.equal(
      await runI32(`
        struct S { a: i8, b: u16 }
        fn main() -> i32 {
          let x: i8 = 5i8;
          if (-x) != -5i8 { return 1; }
          let y: i8 = -128i8;
          if (-y) != -128i8 { return 2; }
          let mut s = S { a: 100i8, b: 60000u16 };
          s.a += 40i8;
          if s.a != -116i8 { return 3; }
          s.b += 10000u16;
          if s.b != 4464u16 { return 4; }
          let mut arr: Array[i8] = Array.new();
          arr.push(120i8);
          arr[0] += 20i8;
          if arr[0] != -116i8 { return 5; }
          let mut u: Array[u16] = Array.new();
          u.push(60000u16);
          u[0] += 10000u16;
          if u[0] != 4464u16 { return 6; }
          return 0;
        }
      `),
      0,
    );
  });

  it("the narrow words format as their canonical decimal: i8/i16 carry the sign, u16 does not", async () => {
    assert.equal(
      await runStr(`
        fn main() -> i32 {
          let s: i8 = -5i8;
          let w: u16 = 65535u16;
          let t: i16 = -1i16;
          print("\${s} \${w} \${t}");
          return 0;
        }
      `),
      "-5 65535 -1",
    );
  });
});

describe("the narrow shifts and orders", () => {
  it("i8/i16 >> propagate the sign; u16 >> shifts zeros in", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let s: i8 = -1i8;
          if (s >> 1) != -1i8 { return 1; }
          let t: i16 = -32768i16;
          if (t >> 8) != -128i16 { return 2; }
          let u: u16 = 32768u16;
          if (u >> 8) != 128u16 { return 3; }
          if (u >> 15) != 1u16 { return 4; }
          return 0;
        }
      `),
      0,
    );
  });

  it("the narrow words order at their canonical value: the signed pair orders negative, u16 stays non-negative", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let s: i8 = -1i8;
          if !(s < 0i8) { return 1; }
          if !(s > -128i8) { return 2; }
          let u: u16 = 65535u16;
          if !(u > 0u16) { return 3; }
          if !(u >= 65535u16) { return 4; }
          return 0;
        }
      `),
      0,
    );
  });
});

describe("the narrow conversions at their boundaries", () => {
  it("the signed narrow sign-extends into i64 and float; the unsigned pair zero-extends", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let s: i8 = -1i8;
          if (s as i64) != 0 - 1i64 { return 1; }
          if (s as f64) != -1.0 { return 2; }
          let t: i16 = -2i16;
          if (t as i64) != 0 - 2i64 { return 3; }
          let w: u16 = 65535u16;
          if (w as i64) != 65535i64 { return 4; }
          if (w as f64) != 65535.0 { return 5; }
          return 0;
        }
      `),
      0,
    );
  });

  it("the explicit bit-pattern wraps: i8 -1 as byte is 255, u16 40000 as i16 is -25536", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let s: i8 = -1i8;
          if (s as byte) != 255 { return 1; }
          let w: u16 = 40000u16;
          if (w as i16) != -25536i16 { return 2; }
          let n: i16 = -1i16;
          if (n as u16) != 65535u16 { return 3; }
          if (n as u32) != 4294967295u32 { return 4; }
          let b: byte = 255;
          if (b as i8) != -1i8 { return 5; }
          return 0;
        }
      `),
      0,
    );
  });

  it("a wrapping cast under an implicit widening keeps its wrap: i8 -1 as byte into an i32 slot is 255", async () => {
    // The slot's direct widening (i8 -> i32) would skip the user's `as byte`
    // wrap; the node lowers at its own type first, the widening rides after.
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let sn: i8 = -1i8;
          let f: i32 = sn as byte;
          if f != 255 { return 1; }
          if ((-1i8 as byte) != 255byte) { return 2; }
          let w: u16 = 40000u16;
          let g: i32 = w as i16;
          if g != -25536 { return 3; }
          return 0;
        }
      `),
      0,
    );
  });

  it("float -> narrow saturates at each narrow domain: 300.9 as i8 is 127, -0.5 as u16 is 0", async () => {
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          if (300.9 as i8) != 127i8 { return 1; }
          if ((0.0f32 - 300.9f32) as i8) != -128i8 { return 2; }
          if (300.9 as i16) != 300i16 { return 3; }
          if (1e30 as i8) != 127i8 { return 4; }
          if (1e30 as i16) != 32767i16 { return 5; }
          if ((0.0f32 - 0.5f32) as u16) != 0u16 { return 6; }
          if (70000.0 as u16) != 65535u16 { return 7; }
          return 0;
        }
      `),
      0,
    );
  });
});

describe("the widening lattice and the literal law over the narrow widths", () => {
  it("the lossless edges ride implicitly: i8 -> i16 -> i32 -> i64, byte/u16 -> i32, u16 -> u32", async () => {
    assert.equal(
      await runI32(`
        fn takeI64(v: i64) -> i64 { v }
        fn takeI32(v: i32) -> i32 { v }
        fn takeU16(v: u16) -> u16 { v }
        fn main() -> i32 {
          let s: i8 = -5i8;
          if takeI64(s) != 0 - 5i64 { return 1; }
          let t: i16 = -5i16;
          if takeI32(t) != -5 { return 2; }
          let w: u16 = 65535u16;
          if takeI32(w) != 65535 { return 3; }
          let b: byte = 200;
          if takeU16(b) != 200u16 { return 4; }
          if takeI64(w) != 65535i64 { return 5; }
          let sum: i64 = s as i32 + t as i32 + w as i32;
          if sum != 65525i64 { return 6; }
          return 0;
        }
      `),
      0,
    );
  });

  it("the narrow slots keep exact types: a u16 place refuses an i32 value, a generic pins exactly", () => {
    // u16 -> i32 is a lossless edge (the sum rides at i32), but the i32
    // result never narrows back INTO the u16 place.
    rejects("fn main() -> i32 { let a: u16 = 5; let b: i32 = 6; let c: u16 = a + b; return 0; }", "expected 'u16', found 'i32'");
    rejects("fn main() -> i32 { let x: i8 = 300; return 0; }", "integer literal 300 is out of range for i8 \\(-128..127\\)");
    rejects("fn main() -> i32 { let x: u16 = 65536; return 0; }", "integer literal 65536 is out of range for u16 \\(0..65535\\)");
    rejects("fn main() -> i32 { let x: i16 = 32768; return 0; }", "integer literal 32768 is out of range for i16 \\(-32768..32767\\)");
    // Hex range-checks like decimals under the signed domains.
    rejects("fn main() -> i32 { let x: i8 = 0xFFi8; return 0; }", "integer literal 0xFFi8 is out of range for i8 \\(-128..127\\)");
    rejects("fn main() -> i32 { let x: i16 = 0x8000i16; return 0; }", "integer literal 0x8000i16 is out of range for i16 \\(-32768..32767\\)");
    rejects("fn main() -> i32 { let x: u16 = 0x10000u16; return 0; }", "integer literal 0x10000u16 is out of range for u16 \\(0..65535\\)");
    const ok = check(`
      fn fit() -> i32 {
        let a: i8 = 0x7Fi8;
        let b: i16 = 0x7FFF;
        let c: u16 = 0xFFFF;
        let d: i8 = -128i8;
        let e: i16 = -32768i16;
        return a + b;
      }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });

  it("the narrow words ride the i32 instructions where their canonical value already answers", () => {
    // byte/u16 never go negative canonically, so the signed opcodes order
    // and divide them identically — no unsigned-instruction row exists for
    // them; the module compiles and answers through the plain operators.
    const result = check(`
      fn main() -> i32 {
        let a: u16 = 60000u16;
        let b: u16 = 3u16;
        if (a / b) != 20000u16 { return 1; }
        if (a % b) != 0u16 { return 2; }
        let s: i8 = -7i8;
        if (s / 2i8) != -3i8 { return 3; }
        if (s % 2i8) != -1i8 { return 4; }
        return 0;
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("the narrow keys fold structurally: Map[u16, i8] checks", () => {
    const ok = check(`
      fn main() -> i32 {
        let mut m: Map[u16, i8] = Map.new();
        m.set(1u16, 2i8);
        return 0;
      }
    `);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });
});
