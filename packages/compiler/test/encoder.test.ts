import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ByteWriter,
  encodeLocals,
  encodeS32,
  encodeS64,
  encodeSection,
  encodeString,
  encodeU32,
  emitMinimalModule,
  ExportKind,
  SectionId,
  valTypeByte,
  ValType,
  ValTypeExnref,
  WASM_MAGIC,
  WASM_VERSION,
} from "../src/wasm/encoder.js";

/**
 * The binary encoder's byte-level edges. Real compiles exercise the short
 * encodings constantly; these tests pin the rest — the long LEB forms, the
 * exact IEEE-754 bits of every float class including NaN payloads, the
 * fixed-width writers, the placeholder/patch pair, the locals declaration,
 * section framing up to the five-byte size prefix, and the writer's growth
 * law — so a sign, shift, continuation or reallocation bug cannot slip
 * through silently. Round-trips decode through small decoders spelled here,
 * independently of any in-repo reader, plus the wasm engine itself where a
 * module can be built.
 */

const hex = (bytes: Uint8Array | number[]): string =>
  Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join(" ");

/**
 * Minimal unsigned LEB128 decoder, spelled against the format rather than
 * imported: the round-trip half of the canonicality pins.
 */
function decodeU32(bytes: Uint8Array): { value: number; width: number } {
  let value = 0;
  let weight = 1;
  let width = 0;
  for (;;) {
    const byte = bytes[width++]!;
    value += (byte & 0x7f) * weight;
    weight *= 128;
    if ((byte & 0x80) === 0) return { value, width };
  }
}

/** Minimal signed LEB128 decoder for the s32 range. */
function decodeS32(bytes: Uint8Array): { value: number; width: number } {
  let value = 0;
  let weight = 1;
  let width = 0;
  for (;;) {
    const byte = bytes[width++]!;
    value += (byte & 0x7f) * weight;
    weight *= 128;
    if ((byte & 0x80) === 0) {
      if ((byte & 0x40) !== 0) value -= weight;
      return { value, width };
    }
  }
}

/** Minimal signed LEB128 decoder for the s64 range. */
function decodeS64(bytes: Uint8Array): { value: bigint; width: number } {
  let value = 0n;
  let weight = 1n;
  let width = 0;
  for (;;) {
    const byte = bytes[width++]!;
    value += BigInt(byte & 0x7f) * weight;
    weight *= 128n;
    if ((byte & 0x80) === 0) {
      if ((byte & 0x40) !== 0) value -= weight;
      return { value, width };
    }
  }
}

/**
 * A `()->i32` module whose `main` is `i32.const <immediate>; end`, the
 * immediate written as the placeholder and patched in place when `value` is
 * given — `constPlaceholder`/`patchS32` exercised through the real engine's
 * decoder.
 */
function mainConstModule(value: number | undefined): Uint8Array {
  const body = new ByteWriter();
  body.u32(0); // no locals
  body.byte(0x41); // i32.const
  body.constPlaceholder();
  if (value !== undefined) body.patchS32(body.length - 5, value);
  body.byte(0x0b); // end
  const code = new ByteWriter();
  code.u32(1).u32(body.length).raw(body.bytes);
  const typeSection = encodeSection(SectionId.Type, [
    ...encodeU32(1), // 1 type
    0x60, // func
    ...encodeU32(0), // 0 params
    ...encodeU32(1), // 1 result
    ValType.I32,
  ]);
  const funcSection = encodeSection(SectionId.Function, [
    ...encodeU32(1),
    ...encodeU32(0),
  ]);
  const exportSection = encodeSection(SectionId.Export, [
    ...encodeU32(1),
    ...encodeString("main"),
    ExportKind.Func,
    ...encodeU32(0),
  ]);
  const codeSection = encodeSection(SectionId.Code, [
    ...encodeU32(1),
    ...encodeU32(body.length),
    ...body.bytes,
  ]);
  return new Uint8Array([
    ...WASM_MAGIC,
    ...WASM_VERSION,
    ...typeSection,
    ...funcSection,
    ...exportSection,
    ...codeSection,
  ]);
}

describe("encoder: u32 LEB128", () => {
  it("encodes every width boundary, up to the 5-byte u32 maximum", () => {
    const cases: [number, string][] = [
      [0, "00"],
      [1, "01"],
      [127, "7f"],
      [128, "80 01"],
      [16383, "ff 7f"],
      [16384, "80 80 01"],
      [2097151, "ff ff 7f"],
      [2097152, "80 80 80 01"],
      [268435455, "ff ff ff 7f"],
      [268435456, "80 80 80 80 01"],
      [4294967295, "ff ff ff ff 0f"],
    ];
    for (const [value, expected] of cases) {
      assert.equal(hex(encodeU32(value)), expected, `u32 ${value}`);
    }
  });

  it("reinterprets its argument through u32 (negative inputs wrap)", () => {
    assert.equal(hex(encodeU32(-1)), "ff ff ff ff 0f");
  });
});

describe("encoder: s32 LEB128", () => {
  it("encodes every width boundary and sign-extension edge", () => {
    const cases: [number, string][] = [
      [0, "00"],
      [1, "01"],
      [-1, "7f"],
      [63, "3f"],
      [64, "c0 00"],
      [-64, "40"],
      [-65, "bf 7f"],
      [16383, "ff ff 00"],
      [-16384, "80 80 7f"],
      [-2097152, "80 80 80 7f"],
      [268435455, "ff ff ff ff 00"],
      [-134217728, "80 80 80 40"],
      [2147483647, "ff ff ff ff 07"],
      [-2147483648, "80 80 80 80 78"],
    ];
    for (const [value, expected] of cases) {
      assert.equal(hex(encodeS32(value)), expected, `s32 ${value}`);
    }
  });

  it("reinterprets its argument through i32 (a u32 word carries its two's-complement reading)", () => {
    assert.equal(hex(encodeS32(4294967295)), "7f");
    assert.equal(hex(encodeS32(-2147483649)), "ff ff ff ff 07");
  });
});

describe("encoder: s64 LEB128", () => {
  it("encodes the i64 extremes as full 10-byte forms", () => {
    const cases: [bigint, string][] = [
      [0n, "00"],
      [1n, "01"],
      [-1n, "7f"],
      [63n, "3f"],
      [-64n, "40"],
      [8191n, "ff 3f"],
      [-8192n, "80 40"],
      [2147483647n, "ff ff ff ff 07"],
      [-2147483648n, "80 80 80 80 78"],
      [9223372036854775807n, "ff ff ff ff ff ff ff ff ff 00"],
      [-9223372036854775808n, "80 80 80 80 80 80 80 80 80 7f"],
    ];
    for (const [value, expected] of cases) {
      assert.equal(hex(encodeS64(value)), expected, `s64 ${value}`);
    }
  });

  it("encodes the 2^34 width class exactly, where the positive seam needs a sign-byte tail", () => {
    const cases: [bigint, string][] = [
      [2n ** 34n - 1n, "ff ff ff ff 3f"],
      [2n ** 34n, "80 80 80 80 c0 00"],
      [-(2n ** 34n), "80 80 80 80 40"],
      [-(2n ** 34n) - 1n, "ff ff ff ff bf 7f"],
    ];
    for (const [value, expected] of cases) {
      assert.equal(hex(encodeS64(value)), expected, `s64 ${value}`);
    }
  });

  it("wraps its input to the signed 64-bit reading first, so a u64 word is a legal i64 const", () => {
    assert.equal(hex(encodeS64(2n ** 64n - 1n)), "7f");
    assert.equal(hex(encodeS64(2n ** 64n - 2n)), "7e");
    assert.equal(hex(encodeS64(2n ** 63n)), hex(encodeS64(-(2n ** 63n))));
    assert.equal(hex(encodeS64(2n ** 63n)), "80 80 80 80 80 80 80 80 80 7f");
  });
});

describe("encoder: LEB canonicality (independent decode)", () => {
  it("every u32 near each width boundary decodes back through an independent reader", () => {
    const bases = [
      0, 1, 127, 128, 16383, 16384, 2097151, 2097152, 268435455, 268435456,
      4294967295,
    ];
    for (const base of bases) {
      for (let d = -3; d <= 3; d++) {
        const v = base + d;
        if (v < 0 || v > 4294967295) continue;
        const enc = encodeU32(v);
        const { value, width } = decodeU32(enc);
        assert.equal(value, v, `u32 ${v}`);
        assert.equal(
          width,
          enc.length,
          `u32 ${v}: the decoder must consume exactly the encoding`,
        );
        assert.ok(width >= 1 && width <= 5, `u32 ${v}: width ${width}`);
      }
    }
  });

  it("every s32 near each boundary decodes back, sign extension included", () => {
    const bases = [
      0, 1, -1, 63, 64, -64, -65, 8191, 8192, -8192, -8193, 1048575, 1048576,
      -1048576, -1048577, 134217727, 134217728, -134217728, -134217729,
      2147483647, -2147483648,
    ];
    for (const base of bases) {
      for (let d = -2; d <= 2; d++) {
        const v = base + d;
        if (v < -2147483648 || v > 2147483647) continue;
        const enc = encodeS32(v);
        const { value, width } = decodeS32(enc);
        assert.equal(value, v, `s32 ${v}`);
        assert.equal(
          width,
          enc.length,
          `s32 ${v}: the decoder must consume exactly the encoding`,
        );
        assert.ok(width >= 1 && width <= 5, `s32 ${v}: width ${width}`);
      }
    }
  });

  it("every s64 near each boundary decodes back, up to both extremes", () => {
    const bases: bigint[] = [0n, 1n, -1n, 63n, 64n, -64n, -65n];
    for (let k = 1; k <= 9; k++) {
      const b = 2n ** BigInt(7 * k);
      bases.push(b - 1n, b, -b, -(b + 1n));
    }
    bases.push(2n ** 63n - 1n, -(2n ** 63n));
    for (const base of bases) {
      for (let d = -2n; d <= 2n; d++) {
        const v = base + d;
        if (v < -(2n ** 63n) || v > 2n ** 63n - 1n) continue;
        const enc = encodeS64(v);
        const { value, width } = decodeS64(enc);
        assert.equal(value, v, `s64 ${v}`);
        assert.equal(
          width,
          enc.length,
          `s64 ${v}: the decoder must consume exactly the encoding`,
        );
        assert.ok(width >= 1 && width <= 10, `s64 ${v}: width ${width}`);
      }
    }
  });
});

describe("encoder: f64 bit encodes", () => {
  it("writes the exact IEEE-754 little-endian bits of every float class", () => {
    const cases: [number, string][] = [
      [0, "00 00 00 00 00 00 00 00"],
      [-0, "00 00 00 00 00 00 00 80"],
      [1, "00 00 00 00 00 00 f0 3f"],
      [-1, "00 00 00 00 00 00 f0 bf"],
      [Number.MAX_VALUE, "ff ff ff ff ff ff ef 7f"],
      [Number.MIN_VALUE, "01 00 00 00 00 00 00 00"],
      [-Number.MIN_VALUE, "01 00 00 00 00 00 00 80"],
      [2 ** -1022, "00 00 00 00 00 00 10 00"],
      [-(2 ** -1022), "00 00 00 00 00 00 10 80"],
      [Infinity, "00 00 00 00 00 00 f0 7f"],
      [-Infinity, "00 00 00 00 00 00 f0 ff"],
      [NaN, "00 00 00 00 00 00 f8 7f"],
    ];
    for (const [value, expected] of cases) {
      const w = new ByteWriter();
      w.f64(value);
      assert.equal(hex(w.bytes), expected, `f64 ${value}`);
    }
  });

  it("writes the largest subnormal's payload exactly", () => {
    // Built through a DataView so the pin states the bits, not a decimal.
    const source = new DataView(new ArrayBuffer(8));
    source.setBigUint64(0, 0x000fffffffffffffn, true);
    const w = new ByteWriter();
    w.f64(source.getFloat64(0, true));
    assert.equal(hex(w.bytes), "ff ff ff ff ff ff 0f 00");
  });

  it("carries quiet and signaling f64 NaN payloads bit-exactly", () => {
    const source = new DataView(new ArrayBuffer(8));
    source.setBigUint64(0, 0x7ff00000deadbeefn, true);
    const w = new ByteWriter();
    w.f64(source.getFloat64(0, true));
    assert.equal(hex(w.bytes), "ef be ad de 00 00 f0 7f");
    source.setBigUint64(0, 0xfff8000badc0ffeen, true);
    const w2 = new ByteWriter();
    w2.f64(source.getFloat64(0, true));
    assert.equal(hex(w2.bytes), "ee ff c0 ad 0b 00 f8 ff");
    source.setBigUint64(0, 0x7ff00000000beef0n, true); // signaling: quiet bit clear
    const w3 = new ByteWriter();
    w3.f64(source.getFloat64(0, true));
    assert.equal(hex(w3.bytes), "f0 ee 0b 00 00 00 f0 7f");
  });
});

describe("encoder: f32 bit encodes", () => {
  it("writes the exact IEEE-754 little-endian bits of every float class", () => {
    const cases: [number, string][] = [
      [0, "00 00 00 00"],
      [-0, "00 00 00 80"],
      [1, "00 00 80 3f"],
      [-1, "00 00 80 bf"],
      [3.4028234663852886e38, "ff ff 7f 7f"],
      [1.401298464324817e-45, "01 00 00 00"],
      [1.1754943508222875e-38, "00 00 80 00"],
      [Infinity, "00 00 80 7f"],
      [-Infinity, "00 00 80 ff"],
      [NaN, "00 00 c0 7f"],
    ];
    for (const [value, expected] of cases) {
      const w = new ByteWriter();
      w.f32(value);
      assert.equal(hex(w.bytes), expected, `f32 ${value}`);
    }
  });

  it("carries a quiet f32 NaN payload bit-exactly", () => {
    const source = new DataView(new ArrayBuffer(4));
    source.setUint32(0, 0x7fc01234, true);
    const w = new ByteWriter();
    w.f32(source.getFloat32(0, true));
    assert.equal(hex(w.bytes), "34 12 c0 7f");
    source.setUint32(0, 0xffaac000, true);
    const w2 = new ByteWriter();
    w2.f32(source.getFloat32(0, true));
    assert.equal(hex(w2.bytes), "00 c0 ea ff");
  });

  it("a signaling f32 payload arrives already quieted: the number's own bits are what the writer spells", () => {
    // Forming the JS number from an f32 read quiets a signaling NaN (the
    // engine's f32->f64 conversion), so 0xffaac000 reads as the quiet
    // 0xffeac000. The writer still writes exactly the bits of the value it
    // was handed — the law the f64 pins state directly.
    const source = new DataView(new ArrayBuffer(4));
    source.setUint32(0, 0x7f800001, true); // signaling
    const number = source.getFloat32(0, true);
    const canonical = new DataView(new ArrayBuffer(4));
    canonical.setUint32(0, 0x7fc00001, true); // quieted by the engine
    assert.equal(hex(new Uint8Array(canonical.buffer)), "01 00 c0 7f");
    const w = new ByteWriter();
    w.f32(number);
    assert.equal(hex(w.bytes), "01 00 c0 7f");
  });
});

describe("encoder: float bit round-trips", () => {
  it("the writer's f64 bytes equal an independent DataView encoding, value read back", () => {
    const values = [
      0,
      -0,
      1,
      -1,
      0.5,
      -0.5,
      1.5,
      Number.MAX_VALUE,
      Number.MIN_VALUE,
      2 ** -1022,
      Infinity,
      -Infinity,
      NaN,
    ];
    const view = new DataView(new ArrayBuffer(8));
    for (const v of values) {
      view.setFloat64(0, v, true);
      const w = new ByteWriter();
      w.f64(v);
      assert.equal(hex(w.bytes), hex(new Uint8Array(view.buffer)), `f64 ${v}`);
      const readBack = view.getFloat64(0, true);
      if (Number.isNaN(v)) assert.ok(Number.isNaN(readBack), `f64 ${v}`);
      else assert.ok(Object.is(readBack, v), `f64 ${v}`);
    }
  });

  it("the writer's f32 bytes equal an independent DataView encoding, value read back", () => {
    const values = [
      0,
      -0,
      1,
      -1,
      0.5,
      -0.5,
      3.4028234663852886e38,
      1.401298464324817e-45,
      1.1754943508222875e-38,
      Infinity,
      -Infinity,
      NaN,
    ];
    const view = new DataView(new ArrayBuffer(4));
    for (const v of values) {
      view.setFloat32(0, v, true);
      const w = new ByteWriter();
      w.f32(v);
      assert.equal(hex(w.bytes), hex(new Uint8Array(view.buffer)), `f32 ${v}`);
      const readBack = view.getFloat32(0, true);
      if (Number.isNaN(v)) assert.ok(Number.isNaN(readBack), `f32 ${v}`);
      else assert.ok(Object.is(readBack, v), `f32 ${v}`);
    }
  });
});

describe("encoder: fixed-width writers", () => {
  it("u16 writes little-endian 16 bits, wrapping through 32-bit arithmetic", () => {
    const w = new ByteWriter();
    w.u16(0).u16(0x1234).u16(0xabcd).u16(0x1abcd);
    assert.equal(hex(w.bytes), "00 00 34 12 cd ab cd ab");
  });

  it("rawU32 writes little-endian 32 bits, unsigned regardless of the input's sign", () => {
    const w = new ByteWriter();
    w.rawU32(0)
      .rawU32(0xffffffff)
      .rawU32(-1)
      .rawU32(0x80000000 | 0);
    assert.equal(
      hex(w.bytes),
      "00 00 00 00 ff ff ff ff ff ff ff ff 00 00 00 80",
    );
  });

  it("u64 writes little-endian 64 bits, wrapping the input into its unsigned reading", () => {
    const w = new ByteWriter();
    w.u64(0n).u64(-1n).u64(0x0102030405060708n).u64(0x8000000000000000n);
    assert.equal(
      hex(w.bytes),
      "00 00 00 00 00 00 00 00 ff ff ff ff ff ff ff ff 08 07 06 05 04 03 02 01 00 00 00 00 00 00 00 80",
    );
  });
});

describe("encoder: constPlaceholder and patchS32", () => {
  it("the placeholder is the five-byte padded encoding of zero", () => {
    const w = new ByteWriter();
    w.constPlaceholder();
    assert.equal(hex(w.bytes), "80 80 80 80 00");
  });

  it("patchS32 overwrites in place with the padded form and never shifts its neighbors", () => {
    const cases: [number, string][] = [
      [0, "80 80 80 80 00"],
      [1, "81 80 80 80 00"],
      [-1, "ff ff ff ff 7f"],
      [123456789, "95 9a ef ba 00"],
      [-123456789, "eb e5 90 c5 7f"],
      [2147483647, "ff ff ff ff 07"],
      [-2147483648, "80 80 80 80 78"],
    ];
    for (const [value, expected] of cases) {
      const w = new ByteWriter();
      w.byte(0xaa).constPlaceholder().byte(0xbb);
      w.patchS32(1, value);
      const bytes = w.bytes;
      assert.equal(
        bytes.length,
        7,
        `patch ${value}: the patch cannot change the length`,
      );
      assert.equal(hex(bytes.subarray(1, 6)), expected, `patch ${value}`);
      assert.equal(bytes[0], 0xaa, `patch ${value}: the byte before`);
      assert.equal(bytes[6], 0xbb, `patch ${value}: the byte after`);
    }
  });

  it("a patched immediate validates and runs in a real module", async () => {
    for (const value of [0, -1, 123456789, 2147483647, -2147483648]) {
      const wasm = mainConstModule(value);
      assert.equal(
        WebAssembly.validate(wasm.slice()),
        true,
        `validate ${value}`,
      );
      const { instance } = await WebAssembly.instantiate(wasm.slice());
      assert.equal(
        (instance.exports["main"] as () => number)(),
        value,
        `run ${value}`,
      );
    }
  });

  it("the unpatched placeholder decodes as zero in a real module", async () => {
    const wasm = mainConstModule(undefined);
    assert.equal(WebAssembly.validate(wasm.slice()), true);
    const { instance } = await WebAssembly.instantiate(wasm.slice());
    assert.equal((instance.exports["main"] as () => number)(), 0);
  });
});

describe("encoder: encodeLocals", () => {
  it("an empty declaration is a zero count", () => {
    assert.equal(hex(encodeLocals([])), "00");
  });

  it("a single local is one run of one", () => {
    assert.equal(hex(encodeLocals([ValType.I32])), "01 01 7f");
  });

  it("collapses runs of equal types into count + type pairs", () => {
    assert.equal(
      hex(encodeLocals([ValType.I32, ValType.I32, ValType.I64])),
      "02 02 7f 01 7e",
    );
  });

  it("keeps alternating types as one run each", () => {
    assert.equal(
      hex(encodeLocals([ValType.I32, ValType.I64, ValType.I32])),
      "03 01 7f 01 7e 01 7f",
    );
  });

  it("a run's count LEB widens at 128 locals", () => {
    assert.equal(
      hex(encodeLocals(new Array(128).fill(ValType.I32))),
      "01 80 01 7f",
    );
  });
});

describe("encoder: strings", () => {
  it("prefixes the UTF-8 byte length, not the code-point count", () => {
    // "héllo" is 6 UTF-8 bytes over 5 characters.
    assert.equal(hex(encodeString("héllo")), "06 68 c3 a9 6c 6c 6f");
    assert.equal(hex(encodeString("")), "00");
  });

  it("all 256 Latin-1 code points ride the length-prefixed UTF-8 spelling", () => {
    for (let cp = 0; cp < 256; cp++) {
      const w = new ByteWriter();
      w.name(String.fromCharCode(cp));
      const expected =
        cp < 128 ? [1, cp] : [2, 0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
      assert.equal(w.bytes.length, expected.length, `cp ${cp}: length`);
      expected.forEach((b, i) =>
        assert.equal(w.bytes[i], b, `cp ${cp} byte ${i}`),
      );
    }
  });

  it("one string of all 256 code points is 384 bytes behind a two-byte length", () => {
    const all = String.fromCharCode(
      ...Array.from({ length: 256 }, (_, i) => i),
    );
    const w = new ByteWriter();
    w.name(all);
    assert.equal(hex(w.bytes.subarray(0, 2)), "80 03"); // 384
    assert.equal(w.bytes.length, 2 + 384);
    assert.equal(w.bytes[2], 0x00); // NUL rides as-is
    assert.equal(w.bytes[130], 0xc2); // U+0080 opens its two-byte form
    assert.equal(w.bytes[131], 0x80);
    assert.equal(w.bytes[384], 0xc3); // U+00FF closes it
    assert.equal(w.bytes[385], 0xbf);
  });

  it("an astral code point rides its four-byte UTF-8 form", () => {
    assert.equal(hex(encodeString("\u{1F600}")), "04 f0 9f 98 80");
  });

  it("a lone surrogate becomes the U+FFFD replacement, the prefix counting encoded bytes", () => {
    assert.equal(hex(encodeString("\uD800x")), "04 ef bf bd 78");
  });

  it("writer.name and encodeString agree byte for byte", () => {
    for (const s of ["", "main", "héllo", "\u{1F600}rho", "\u0000a"]) {
      const w = new ByteWriter();
      w.name(s);
      assert.equal(hex(w.bytes), hex(encodeString(s)), JSON.stringify(s));
    }
  });
});

describe("encoder: value type bytes", () => {
  it("the named types map to their spec bytes and exnref keeps its proposal byte", () => {
    assert.equal(valTypeByte("i32"), ValType.I32);
    assert.equal(valTypeByte("i64"), ValType.I64);
    assert.equal(valTypeByte("f32"), ValType.F32);
    assert.equal(valTypeByte("f64"), ValType.F64);
    assert.equal(valTypeByte("v128"), ValType.V128);
    assert.equal(ValType.I32, 0x7f);
    assert.equal(ValType.I64, 0x7e);
    assert.equal(ValType.F32, 0x7d);
    assert.equal(ValType.F64, 0x7c);
    assert.equal(ValType.V128, 0x7b);
    assert.equal(ValTypeExnref, 0x69);
  });
});

describe("encoder: sections and growth", () => {
  it("prefixes the section id and a payload-length LEB", () => {
    const oneBytePayload = encodeSection(SectionId.Type, [0x60]);
    assert.equal(hex(oneBytePayload), "01 01 60");
  });

  it("the size LEB widens when the payload crosses each width boundary", () => {
    const p127 = new Uint8Array(127).fill(7);
    const p128 = new Uint8Array(128).fill(7);
    const p16384 = new Uint8Array(16384).fill(7);
    assert.equal(hex(encodeSection(SectionId.Type, p127).slice(0, 2)), "01 7f");
    assert.equal(
      hex(encodeSection(SectionId.Type, p128).slice(0, 3)),
      "01 80 01",
    );
    assert.equal(
      hex(encodeSection(SectionId.Type, p16384).slice(0, 4)),
      "01 80 80 01",
    );
    // the payload rides along unchanged
    const wide = encodeSection(SectionId.Type, p128);
    assert.equal(wide.length, 3 + 128);
    assert.equal(wide[3], 7);
  });

  it("an empty section is the id byte and a zero size", () => {
    assert.equal(
      hex(encodeSection(SectionId.Type, new Uint8Array(0))),
      "01 00",
    );
    assert.equal(
      hex(encodeSection(SectionId.Custom, new Uint8Array(0))),
      "00 00",
    );
    assert.equal(hex(encodeSection(SectionId.Tag, new Uint8Array(0))), "0d 00");
  });

  it("a custom section's payload opens with the length-prefixed name", () => {
    const payload = new ByteWriter();
    payload.name("rho_abi").raw([0xde, 0xad]);
    const w = new ByteWriter();
    w.section(SectionId.Custom, payload.bytes);
    assert.equal(hex(w.bytes), "00 0a 07 72 68 6f 5f 61 62 69 de ad");
  });

  it("a section whose size LEB itself needs five bytes frames exactly", () => {
    const payload = new Uint8Array(2 ** 28); // past every four-byte size
    payload[0] = 0xaa;
    payload[2 ** 28 - 1] = 0x55;
    const w = new ByteWriter(2 ** 28 + 16);
    w.section(SectionId.Data, payload);
    const bytes = w.bytes;
    assert.equal(hex(bytes.subarray(0, 6)), "0b 80 80 80 80 01");
    assert.equal(bytes.length, 6 + 2 ** 28);
    assert.equal(bytes[6], 0xaa);
    assert.equal(bytes[bytes.length - 1], 0x55);
  });

  it("ByteWriter grows past its initial capacity and keeps the live view exact", () => {
    const w = new ByteWriter(4);
    const payload = Array.from({ length: 1000 }, (_, i) => i & 0xff);
    w.raw(payload);
    assert.equal(w.bytes.length, 1000);
    assert.equal(w.bytes[0], 0);
    assert.equal(w.bytes[999], 999 & 0xff);
  });

  it("raw copies typed arrays in one set and plain arrays element-wise", () => {
    const w = new ByteWriter();
    w.raw(new Uint8Array([1, 2, 3])).raw([4, 5]);
    assert.equal(hex(w.bytes), "01 02 03 04 05");
  });

  it("u32 written at a capacity edge survives the grow (scratch is on this writer)", () => {
    const w = new ByteWriter(8);
    w.raw(new Uint8Array(8).fill(0xaa));
    w.u32(4294967295);
    assert.equal(hex(w.bytes.slice(8)), "ff ff ff ff 0f");
  });
});

describe("encoder: growth law", () => {
  it("a writer built at capacity zero still grows — doubling makes progress from one byte", () => {
    const w = new ByteWriter(0);
    w.byte(1).u32(300).raw([9, 8, 7]);
    assert.equal(hex(w.bytes), "01 ac 02 09 08 07");
  });

  it("repeated growth from capacity zero keeps the whole prefix byte-exact", () => {
    const w = new ByteWriter(0);
    for (let i = 0; i < 200; i++) w.u32(i);
    let offset = 0;
    for (let i = 0; i < 200; i++) {
      const enc = encodeU32(i);
      for (let j = 0; j < enc.length; j++)
        assert.equal(w.bytes[offset + j], enc[j], `value ${i}`);
      offset += enc.length;
    }
    assert.equal(w.length, offset);
  });

  it("every write lands at the right offset across every capacity edge", () => {
    for (let cap = 1; cap <= 64; cap++) {
      const w = new ByteWriter(cap);
      for (let i = 0; i < cap; i++) w.byte(0xa5);
      w.u32(0xffffffff).s64(-9223372036854775808n).f64(-0).name("xyz");
      const tail =
        "ff ff ff ff 0f" + // u32 max
        " 80 80 80 80 80 80 80 80 80 7f" + // s64 min
        " 00 00 00 00 00 00 00 80" + // f64 -0
        " 03 78 79 7a"; // "xyz"
      assert.equal(w.bytes.length, cap + 5 + 10 + 8 + 4, `cap ${cap}`);
      assert.equal(
        hex(w.bytes.subarray(0, cap)),
        Array.from({ length: cap }, () => "a5").join(" "),
        `cap ${cap}: the filler`,
      );
      assert.equal(hex(w.bytes.subarray(cap)), tail, `cap ${cap}: the tail`);
    }
  });

  it("a bulk span crossing several reallocations keeps every byte", () => {
    const w = new ByteWriter(4);
    const payload = new Uint8Array(1000).map((_, i) => (i * 7 + 3) & 0xff);
    w.byte(0xee).raw(payload).byte(0xdd);
    const bytes = w.bytes;
    assert.equal(bytes.length, 1002);
    assert.equal(bytes[0], 0xee);
    assert.equal(bytes[1001], 0xdd);
    for (let i = 0; i < 1000; i++) {
      assert.equal(bytes[i + 1], (i * 7 + 3) & 0xff, `offset ${i}`);
    }
  });

  it("a view taken before a grow keeps its content; the writer's current view carries everything", () => {
    const w = new ByteWriter(4);
    w.raw([1, 2, 3, 4]);
    const before = w.bytes;
    w.byte(5); // grow
    assert.equal(before.length, 4);
    assert.equal(hex(before), "01 02 03 04");
    assert.equal(hex(w.bytes), "01 02 03 04 05");
  });
});

describe("encoder: emitMinimalModule", () => {
  it("spells the exact module bytes for exit code 0", () => {
    assert.equal(
      hex(emitMinimalModule(0)),
      "00 61 73 6d 01 00 00 00 01 05 01 60 00 01 7f 03 02 01 00 07 08 01 04 6d 61 69 6e 00 00 0a 06 01 04 00 41 00 0b",
    );
  });

  it("spells the exact module bytes for exit code -1", () => {
    assert.equal(
      hex(emitMinimalModule(-1)),
      "00 61 73 6d 01 00 00 00 01 05 01 60 00 01 7f 03 02 01 00 07 08 01 04 6d 61 69 6e 00 00 0a 06 01 04 00 41 7f 0b",
    );
  });

  it("validates and its main returns the exit code", async () => {
    for (const code of [0, 1, -1, 300, 2147483647, -2147483648]) {
      const wasm = emitMinimalModule(code);
      assert.equal(
        WebAssembly.validate(wasm.slice()),
        true,
        `validate ${code}`,
      );
      const { instance } = await WebAssembly.instantiate(wasm.slice());
      assert.equal(
        (instance.exports["main"] as () => number)(),
        code,
        `run ${code}`,
      );
    }
  });
});
