import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ByteWriter, encodeU32, encodeS32, encodeS64, encodeSection, encodeString, } from "../src/wasm/encoder.js";
/**
 * The binary encoder's LEB128 and section-size boundaries. Real compiles
 * exercise the short encodings constantly; these tests pin the long forms —
 * the 5-byte u32/s32 tails, the 10-byte s64 extremes, section sizes crossing
 * each LEB width — so a sign or shift bug cannot slip through silently.
 */
const hex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join(" ");
describe("encoder: u32 LEB128", () => {
    it("encodes every width boundary, up to the 5-byte u32 maximum", () => {
        const cases = [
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
        const cases = [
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
});
describe("encoder: s64 LEB128", () => {
    it("encodes the i64 extremes as full 10-byte forms", () => {
        const cases = [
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
});
describe("encoder: strings", () => {
    it("prefixes the UTF-8 byte length, not the code-point count", () => {
        // "héllo" is 6 UTF-8 bytes over 5 characters.
        assert.equal(hex(encodeString("héllo")), "06 68 c3 a9 6c 6c 6f");
        assert.equal(hex(encodeString("")), "00");
    });
});
describe("encoder: sections and growth", () => {
    it("prefixes the section id and a payload-length LEB", () => {
        const oneBytePayload = encodeSection(1 /* SectionId.Type */, [0x60]);
        assert.equal(hex(oneBytePayload), "01 01 60");
    });
    it("the size LEB widens when the payload crosses each width boundary", () => {
        const p127 = new Uint8Array(127).fill(7);
        const p128 = new Uint8Array(128).fill(7);
        const p16384 = new Uint8Array(16384).fill(7);
        assert.equal(hex(encodeSection(1 /* SectionId.Type */, p127).slice(0, 2)), "01 7f");
        assert.equal(hex(encodeSection(1 /* SectionId.Type */, p128).slice(0, 3)), "01 80 01");
        assert.equal(hex(encodeSection(1 /* SectionId.Type */, p16384).slice(0, 4)), "01 80 80 01");
        // the payload rides along unchanged
        const wide = encodeSection(1 /* SectionId.Type */, p128);
        assert.equal(wide.length, 3 + 128);
        assert.equal(wide[3], 7);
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
//# sourceMappingURL=encoder.test.js.map