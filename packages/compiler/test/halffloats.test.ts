import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectError(source: string, code: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === code && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected a ${code} naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-halffloats.rho"): Promise<{
  stdout: string;
  ret: unknown;
  liveObjects: number;
}> {
  const compiled = compile(source, { path });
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
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { stdout, ret, liveObjects: live() };
}

describe("f16/bf16: the conversion surface", () => {
  it("spot answers: exact widening, RNE rounding, the overflow infinity, the canonical NaNs", async () => {
    const src = `
      fn main() -> i32 {
        // 1.0 is 0x3C00 in f16; toF32 widens it to f32's 0x3F800000.
        println(f16.fromBits(0x3C00).toF32());
        println(f16.fromBits(0x3C00).toF32().toBits());
        println(f16.fromF32(0.5).toBits());      // 0x3800
        println(f16.fromF32(0.25).toBits());     // 0x3400
        // Overflow past the largest normal (65504) answers the infinity.
        println(f16.fromF32(65536.0).toBits());  // 0x7C00
        println(f16.fromF32(-65536.0).toBits()); // 0xFC00
        // Underflow through the subnormals: 2^-25 is the exact f32 tie
        // between 0x0000 and 0x0001 — RNE answers the even zero; 1.5 *
        // 2^-25 rounds up to the smallest subnormal 0x0001; 2^-15 is the
        // exact subnormal 512 * 2^-24 (the whole band is exact).
        println(f16.fromF32(2.98023223876953125e-08).toBits()); // 0x0000
        println(f16.fromF32(1.5 * 2.98023223876953125e-08).toBits()); // 0x0001
        println(f16.fromF32(3.0517578125e-05).toBits());        // 0x0200
        // A NaN input answers the canonical quiet NaN of the sign, no
        // payload — pinned for both signs through from_bits (a NaN an
        // operation generates carries the engine's own sign — the wasm
        // spec leaves a generated NaN's sign non-deterministic, x86
        // answering the negative indefinite NaN where ARM answers the
        // positive canonical one — so the engine's word is not a test
        // expectation).
        println(f16.fromF32(f32.fromBits(2143289344)).toBits()); // 0x7E00
        println(f16.fromF32(f32.fromBits(-4194303)).toBits());   // 0xFE00
        println(f16.fromBits(0x7C01).toF32().toBits()); // 0x7FC00000
        println(f16.fromBits(0xFC01).toF32().toBits()); // 0xFFC00000
        // The f32 NaN whose payload sits ONLY in the dropped low half is
        // still a NaN in the answer (the bf16 gate reads the whole word).
        let sneaky: f32 = f32.fromBits(0x7F800100);
        println(f16.fromF32(sneaky).toBits());          // 0x7E00
        // bf16's twins.
        println(bf16.fromF32(0.5).toBits());            // 0x3F00
        println(bf16.fromBits(0x7F81).toF32().toBits()); // 0x7FC00000
        println(bf16.fromF32(sneaky).toBits());          // 0x7FC0
        // The f16 infinity pattern round-trips whole (no NaN answer).
        println(f16.fromF32(f16.fromBits(0x7C00).toF32()).toBits()); // 0x7C00
        println(bf16.fromF32(bf16.fromBits(0x7F80).toF32()).toBits()); // 0x7F80
        0
      }
    `;
    const { stdout } = await run(src);
    assert.equal(
      stdout,
      [
        "1.0",
        "1065353216", // 0x3F800000
        "14336", // 0x3800
        "13312", // 0x3400
        "31744", // 0x7C00
        "64512", // 0xFC00
        "0", // the tie rounds to even zero
        "1", // 0x0001, 1.5 * 2^-25 rounds up
        "512", // 0x0200, 2^-15 exact
        "32256", // 0x7E00
        "65024", // 0xFE00
        "2143289344", // 0x7FC00000
        "-4194304", // 0xFFC00000 as a signed i32
        "32256", // 0x7E00 — the low-payload NaN
        "16128", // 0x3F00
        "2143289344", // 0x7FC00000
        "32704", // 0x7FC0
        "31744", // 0x7C00
        "32640", // 0x7F80
        "",
      ].join("\n"),
    );
  });

  it("every one of the 65,536 f16 patterns round-trips; toF32 is exact; the vector path agrees", async () => {
    const src = `
      fn widen(bits: i32) -> i32 {
        // The exact f32 pattern the sweep checks toF32 against, computed by
        // the definition itself (clz comes from the integer method surface).
        let sign = (bits & 0x8000) << 16;
        let exp = (bits >> 10) & 0x1F;
        let frac = bits & 0x3FF;
        if exp == 31 {
          if frac == 0 { sign | 0x7F800000 } else { sign | 0x7FC00000 }
        } else if exp == 0 {
          if frac == 0 {
            sign
          } else {
            let p = 31 - frac.clz();
            (sign | ((p + 103) << 23)) | ((frac << (23 - p)) & 0x7FFFFF)
          }
        } else {
          (sign | ((exp - 15 + 127) << 23)) | (frac << 13)
        }
      }
      fn main() -> i32 {
        let mut bad: i32 = 0;
        let mut first: i32 = -1;
        let mut xs: Array[f16] = [];
        let mut bits: i32 = 0;
        while bits < 0x10000 {
          let h: f16 = f16.fromBits(bits);
          xs.push(h);
          // The storage law: fromBits carries the pattern whole.
          if h.toBits() != bits { bad = bad + 1; if first < 0 { first = bits; } }
          // toF32 is exact: the widened pattern equals the definition.
          let f: f32 = h.toF32();
          if f.toBits() != widen(bits) { bad = bad + 1; if first < 0 { first = bits; } }
          // fromF32 answers the same value: identity, except the NaNs land
          // on the canonical quiet NaN of the sign.
          let back: f16 = f16.fromF32(f);
          let isNan = ((bits >> 10) & 0x1F) == 31 && (bits & 0x3FF) != 0;
          let canon = if isNan { (bits & 0x8000) | 0x7E00 } else { bits };
          if back.toBits() != canon { bad = bad + 1; if first < 0 { first = bits; } }
          bits = bits + 1;
        }
        // The vector path: every pattern moved by an i16x8 window over the
        // half-packed slots converts to the scalar path's answer, bit for
        // bit (the proposal has no f16x8; the window IS the vector law).
        // The extract needs a compile-time lane literal, so the eight lanes
        // spell out through one helper.
        let mut w: i32 = 0;
        while w + 8 <= xs.len() {
          let v = xs.loadI16x8(w).bits();
          if v.i16x8ExtractLaneU(0) != xs[w].toBits() { bad = bad + 1; }
          if v.i16x8ExtractLaneU(1) != xs[w + 1].toBits() { bad = bad + 1; }
          if v.i16x8ExtractLaneU(2) != xs[w + 2].toBits() { bad = bad + 1; }
          if v.i16x8ExtractLaneU(3) != xs[w + 3].toBits() { bad = bad + 1; }
          if v.i16x8ExtractLaneU(4) != xs[w + 4].toBits() { bad = bad + 1; }
          if v.i16x8ExtractLaneU(5) != xs[w + 5].toBits() { bad = bad + 1; }
          if v.i16x8ExtractLaneU(6) != xs[w + 6].toBits() { bad = bad + 1; }
          if v.i16x8ExtractLaneU(7) != xs[w + 7].toBits() { bad = bad + 1; }
          w = w + 8;
        }
        println(bad);
        println(first);
        0
      }
    `;
    const { stdout, liveObjects } = await run(src, "test-f16-sweep.rho");
    assert.equal(stdout, "0\n-1\n");
    // The 65,536-element half array dies with main: the tag-11 disposal
    // recycles cap * 2, the escape/RC records unchanged.
    assert.equal(liveObjects, 0);
  });

  it("bf16 round-trips the same way over all 65,536 patterns", async () => {
    const src = `
      fn main() -> i32 {
        let mut bad: i32 = 0;
        let mut bits: i32 = 0;
        while bits < 0x10000 {
          let h: bf16 = bf16.fromBits(bits);
          if h.toBits() != bits { bad = bad + 1; }
          // bf16's widening is a 16-bit shift — exact except the NaNs.
          let f: f32 = h.toF32();
          let expField = bits & 0x7F80;
          let fracField = bits & 0x7F;
          let isNan = expField == 0x7F80 && fracField != 0;
          if isNan {
            if f.toBits() != ((bits & 0x8000) << 16 | 0x7FC00000) { bad = bad + 1; }
          } else {
            if f.toBits() != bits << 16 { bad = bad + 1; }
          }
          // fromF32: identity but the NaNs (canonical quiet NaN, sign kept).
          let back: bf16 = bf16.fromF32(f);
          let canon = if isNan { (bits & 0x8000) | 0x7FC0 } else { bits };
          if back.toBits() != canon { bad = bad + 1; }
          bits = bits + 1;
        }
        println(bad);
        0
      }
    `;
    const { stdout } = await run(src, "test-bf16-sweep.rho");
    assert.equal(stdout, "0\n");
  });

  it("storage: the two-byte slots hold the patterns byte-exact through growth, pop and a packed field", async () => {
    const src = `
      #[repr(packed)] struct Rec { tag: byte, half: f16, other: bf16 }
      fn main() -> i32 {
        // Growth past every doubling edge (4 -> 8 -> ... -> 1024).
        let mut xs: Array[f16] = [];
        let mut i: i32 = 0;
        while i < 1000 {
          xs.push(f16.fromBits(0x0400 | (i & 0x3FF)));
          i = i + 1;
        }
        println(xs.len());
        println(xs[0].toBits() == 0x0400);
        println(xs[999].toBits() == (0x0400 | 999));
        println(xs.pop().toBits() == (0x0400 | 999));
        println(xs.len());
        // Packed fields: the half rides one byte after the tag, the bf16
        // the two after it — no padding, size 5, align 1.
        println(sizeOf(Rec));
        println(offsetOf(Rec, "half"));
        println(offsetOf(Rec, "other"));
        let mut r: Rec = Rec { tag: 7, half: f16.fromF32(1.5), other: bf16.fromBits(0xC000) };
        println(r.half.toBits());        // 0x3E00
        println(r.other.toBits());       // 0xC000 (-2.0)
        println(r.half.toF32());         // 1.5
        r.half = f16.fromF32(-0.5);
        r.other = bf16.fromF32(2.0);
        println(r.half.toBits());        // 0xB800
        println(r.other.toBits());       // 0x4000
        println(r.tag);                  // the byte neighbor untouched
        0
      }
    `;
    const { stdout } = await run(src);
    assert.equal(
      stdout,
      [
        "1000",
        "true",
        "true",
        "true",
        "999",
        "5",
        "1",
        "3",
        "15872", // 0x3E00
        "49152", // 0xC000
        "1.5",
        "47104", // 0xB800
        "16384", // 0x4000
        "7",
        "",
      ].join("\n"),
    );
  });

  it("the surface refusals: no arithmetic, no ordering, no formatting, no casts, no hashing, no boundary", () => {
    expectError(
      "fn main() -> i32 { let h: f16 = f16.fromBits(0x3C00); let x = h + 1.0; 0 }",
      "E0208",
      "requires numeric operands",
    );
    expectError(
      "fn main() -> i32 { let h: f16 = f16.fromBits(0x3C00); let x = h < 1.0; 0 }",
      "E0208",
      "cannot compare",
    );
    expectError(
      "fn main() -> i32 { let h: f16 = f16.fromBits(0x3C00); println(h); 0 }",
      "E0225",
      "cannot write a value of type 'f16'",
    );
    expectError(
      "fn main() -> i32 { let h: f16 = f16.fromBits(0x3C00); let x = h as f64; 0 }",
      "E0208",
      "cannot cast 'f16'",
    );
    expectError(
      "fn main() -> i32 { let mut m: Map[f16, i32] = Map.new(); 0 }",
      "E0219",
      "cannot be hashed",
    );
    // The boundary: no ABI kind exists for the half arrays, every direction.
    expectError(
      "pub fn take(xs: Array[f16]) -> i32 { xs.len() }\nfn main() -> i32 { 0 }",
      "E0300",
      "exported function 'take' takes a 'Array[f16]' parameter",
    );
    expectError(
      "pub fn give() -> Array[f16] { let xs: Array[f16] = []; xs }\nfn main() -> i32 { 0 }",
      "E0300",
      "exported function 'give' returns 'Array[f16]'",
    );
    expectError(
      'extern "env" fn host(xs: Array[f16]) -> i32;\nfn main() -> i32 { 0 }',
      "E0301",
      "extern 'host' takes a 'Array[f16]' parameter",
    );
    // The i16x8 window acts on the half arrays, not on the wide ones.
    expectError(
      "fn main() -> i32 { let xs: Array[i32] = []; let v = xs.loadI16x8(0); 0 }",
      "E0231",
      "only defined on Array[f16, bf16]",
    );
  });
});
