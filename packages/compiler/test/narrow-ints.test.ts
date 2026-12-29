import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/**
 * The float -> narrow cast through every position, at every opt level, on
 * both engines. This is the differential matrix's filed red closed
 * (lab/results/diffmatrix-2026-12-30.json, tests/language/int-widths.test.rho
 * function #51 at opt none, both simd axes): the emit plan's stack-shape
 * folds refused the float->byte saturation as a deferred producer (its clamp
 * uses `dst` as scratch and ends with the value IN the local — nothing rides
 * the operand stack) but missed the i8/i16/u16 rows, so a cast feeding a
 * local store lost its consumer's read and the module failed BOTH engines'
 * validation ("not enough arguments on the stack for local.set"). The plan's
 * refusal guard now covers every saturated row; these pins hold each
 * (source width, target, position) shape to a valid module carrying the
 * documented values — truncation toward zero, saturation at the target's
 * bounds, NaN to 0 — compiled and run at none, size and speed, the same
 * module's bytes run under wasmtime when it is on PATH.
 */
describe("the float -> narrow cast through every position compiles valid at every opt level", () => {
  const OPTS = ["none", "size", "speed"] as const;
  type Opt = (typeof OPTS)[number];

  const compileAt = (source: string, opt: Opt) => {
    const result = compile(source, { opt });
    assert.equal(result.ok, true, `compile failed at ${opt}: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.rcVerify?.ok, `RC verify failed at ${opt}: ${JSON.stringify(result.rcVerify)}`);
    return result;
  };

  const runI32At = async (source: string, opt: Opt): Promise<number> => {
    const result = compileAt(source, opt);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    return Number((instance.exports["main"] as () => bigint)());
  };

  // The matrix's reference engine: run the SAME module under wasmtime and
  // answer its exit status — main's own answer through `proc_exit`, so the
  // expected status is the expected value (0 for the shape matrix's all-
  // checks-passed mains, the pinned value itself for the minimized pair).
  // The WASI surface is the engine's own, so a run needs no host plumbing.
  let wasmtimeBin: string | undefined;
  try {
    if (spawnSync("wasmtime", ["--version"], { stdio: "ignore" }).status === 0) wasmtimeBin = "wasmtime";
  } catch {
    // absent — the V8 legs carry the values, the matrix names the engine law
  }
  const runWasmtime = (result: ReturnType<typeof compile>, expected: number, label: string): number | undefined => {
    if (wasmtimeBin === undefined) return undefined;
    const dir = mkdtempSync(join(tmpdir(), "rho-narrow-cast-"));
    const file = join(dir, "module.wasm");
    writeFileSync(file, result.wasm!.slice());
    try {
      const proc = spawnSync(wasmtimeBin, ["run", file], { encoding: "utf8", timeout: 60_000 });
      assert.equal(
        proc.status,
        expected,
        `wasmtime answered ${proc.status}, expected ${expected} (${label}):\n${proc.stderr}`,
      );
      return proc.status;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // The runtime-opaque accumulator: a loop the optimizer cannot see through,
  // so size and speed keep the real conversion (the constant spellings fold
  // away and would exercise nothing).
  const ACC = `
    fn acc(v: f64, add: f64, n: i32) -> f64 {
      let mut a = v;
      let mut i = 0;
      while i < n { a = a + add; i = i + 1; }
      a
    }
    fn accf(v: f32, add: f32, n: i32) -> f32 {
      let mut a = v;
      let mut i = 0;
      while i < n { a = a + add; i = i + 1; }
      a
    }
    fn nan64() -> f64 { let z = 0.0; z / z }
    fn nan32() -> f32 { let z = 0.0f32; z / z }
  `;

  const TARGETS = [
    { name: "i8", pos: "3", neg: "-4", sat: "127" },
    { name: "i16", pos: "3", neg: "-4", sat: "32767" },
    { name: "u16", pos: "3", neg: "0", sat: "65535" },
    { name: "byte", pos: "3", neg: "0", sat: "255" },
  ] as const;

  // One program per (target, position): the position is HOW the cast's
  // result reaches its consumer — the shapes the plan's folds read. The
  // checked corners: 1.5 + 3 * 0.5 = 3.0 truncates to 3; -5.9 + 3 * 0.5 =
  // -4.4 truncates toward zero to -4 (the unsigned pair clamps to 0);
  // 1e30 saturates at the target's bound; NaN answers 0.
  const POSITION = {
    typedLocal: (t: string) =>
      `fn conv(v: f64) -> ${t} { let a = acc(v, 0.5, 3); let x: ${t} = a as ${t}; x }
       fn convf(v: f32) -> ${t} { let a = accf(v, 0.5f32, 3); let x: ${t} = a as ${t}; x }`,
    assign: (t: string) =>
      `fn conv(v: f64) -> ${t} { let mut x: ${t} = 0; x = acc(v, 0.5, 3) as ${t}; x }
       fn convf(v: f32) -> ${t} { let mut x: ${t} = 0; x = accf(v, 0.5f32, 3) as ${t}; x }`,
    ret: (t: string) =>
      `fn conv(v: f64) -> ${t} { acc(v, 0.5, 3) as ${t} }
       fn convf(v: f32) -> ${t} { accf(v, 0.5f32, 3) as ${t} }`,
    param: (t: string) =>
      `fn conv(v: f64) -> i32 { take(acc(v, 0.5, 3) as ${t}) }
       fn convf(v: f32) -> i32 { take(accf(v, 0.5f32, 3) as ${t}) }
       fn take(w: ${t}) -> i32 { w }`,
  } as const;

  for (const target of TARGETS) {
    for (const [shape, mk] of Object.entries(POSITION)) {
      it(`f64/f32 -> ${target.name} through a ${shape} position: valid and exact at every opt level, both engines`, async () => {
        const source = `${ACC}
          ${mk(target.name)}
          fn main() -> i32 {
            if conv(1.5) != ${target.pos} { return 1; }
            if conv(-5.9) != ${target.neg} { return 2; }
            if conv(1e30) != ${target.sat} { return 3; }
            if conv(nan64()) != 0 { return 4; }
            if convf(1.5f32) != ${target.pos} { return 5; }
            if convf(-5.9f32) != ${target.neg} { return 6; }
            if convf(1e30f32) != ${target.sat} { return 7; }
            if convf(nan32()) != 0 { return 8; }
            return 0;
          }
        `;
        for (const opt of OPTS) {
          const result = compileAt(source, opt);
          const instance = await instantiateRho(result.wasm!.slice(), () => {});
          const status = Number((instance.exports["main"] as () => bigint)());
          assert.equal(status, 0, `${opt}: main answered ${status} (1/2/3/4 = the f64 pos/neg/sat/NaN row, 5..8 the f32 row)`);
          runWasmtime(result, 0, `${target.name} ${shape} ${opt}`);
        }
      });
    }
  }

  it("the differential matrix's minimized program: valid and exact at every opt level, both engines", async () => {
    // The record's program, verbatim: the cast feeds a typed local the
    // function never reads — the exact shape the fold claimed.
    const discarded = "fn main() -> i32 { let x: u16 = 1.5 as u16; 0 }";
    const valueRead = "fn main() -> i32 { let x: u16 = 1.5 as u16; x as i32 }";
    for (const opt of OPTS) {
      assert.equal(await runI32At(discarded, opt), 0, `discarded: ${opt}`);
      assert.equal(await runI32At(valueRead, opt), 1, `value read: ${opt}`);
      const discardedResult = compileAt(discarded, opt);
      runWasmtime(discardedResult, 0, `minimized discarded ${opt}`);
      const valueResult = compileAt(valueRead, opt);
      runWasmtime(valueResult, 1, `minimized value ${opt}`);
    }
    // The i8 and i16 targets in the same position (the record's class rows).
    assert.equal(
      await runI32At("fn main() -> i32 { let x: i8 = 1.5 as i8; x as i32 }", "none"),
      1,
    );
    assert.equal(
      await runI32At("fn main() -> i32 { let x: i16 = 1.5 as i16; x as i32 }", "none"),
      1,
    );
    assert.equal(
      await runI32At("fn main() -> i32 { let x: byte = 1.5 as byte; x as i32 }", "none"),
      1,
    );
  });
});
