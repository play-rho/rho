import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scanBodyCalls } from "../src/wasm/scan.js";
import { compile } from "../src/index.js";
/**
 * `scanBodyCalls` is the checksum on emitted binaries: it re-walks each
 * function body and must decode it exactly to the last byte, throwing when the
 * structure runs off either side of the buffer. These tests pin that contract
 * on hand-assembled bodies — real emitted bodies are already covered every
 * time the emitter validates its helper inclusion — together with the
 * immediate-skip arithmetic for every opcode shape the walker knows.
 */
/** The one error message the scanner produces (a compiler-internal tripwire). */
const DID_NOT_END = "internal: runtime body scan did not end where the body does";
function scan(...bytes) {
    return scanBodyCalls(new Uint8Array(bytes));
}
function scanThrows(...bytes) {
    assert.throws(() => scanBodyCalls(new Uint8Array(bytes)), (err) => {
        assert.equal(err.message, DID_NOT_END);
        return true;
    });
}
describe("scan: well-formed bodies", () => {
    it("returns the call targets of a body with locals and one call", () => {
        // 1 local group (1 x i32); i32.const 5; call 7; end
        assert.deepEqual(scan(0x01, 0x01, 0x7f, 0x41, 0x05, 0x10, 0x07, 0x0b), [7]);
    });
    it("collects every call in order, including multi-byte targets", () => {
        // call 300: LEB [0xac, 0x02]
        assert.deepEqual(scan(0x00, 0x10, 0xac, 0x02, 0x10, 0x03, 0x0b), [300, 3]);
    });
    it("skips block/loop/if block types, br depths, and call_indirect operands", () => {
        // block (void); br 0; end; loop (void); end; if (void); call_indirect type 2 table 0; end; end
        assert.deepEqual(scan(0x00, 0x02, 0x40, 0x0c, 0x00, 0x0b, 0x03, 0x40, 0x0b, 0x04, 0x40, 0x11, 0x02, 0x00, 0x0b, 0x0b), []);
    });
    it("skips the two-u32 memarg of every load/store opcode", () => {
        // i32.load align=2 offset=4; i32.store8 align=0 offset=1; end
        assert.deepEqual(scan(0x00, 0x28, 0x02, 0x04, 0x3a, 0x00, 0x01, 0x0b), []);
    });
    it("skips const immediates: s32 sign extension, i64 up to ten bytes, f32/f64 raw", () => {
        // i32.const -1 (single byte, sign bit set); i64.const overlong 10-byte form; f32 4 bytes; f64 8 bytes; call 3; end
        assert.deepEqual(scan(0x00, 0x41, 0x7f, 0x42, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0x43, 0x00, 0x00, 0x80, 0x3f, 0x44, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xf0, 0x3f, 0x10, 0x03, 0x0b), [3]);
    });
    it("skips local/global index immediates, memory.size/grow, and br_if", () => {
        // local.get 1; local.set 2; local.tee 3; global.get 4; global.set 5; br_if 0; memory.size 0; memory.grow 0; end
        assert.deepEqual(scan(0x00, 0x20, 0x01, 0x21, 0x02, 0x22, 0x03, 0x23, 0x04, 0x24, 0x05, 0x0d, 0x00, 0x3f, 0x00, 0x40, 0x00, 0x0b), []);
    });
    it("skips the 0xFC bulk-memory sub-opcode and its memory indices", () => {
        // memory.copy (sub 0x0a, two memory indices); memory.fill (sub 0x0b, one); data.drop (sub 0x0c, no extra); call 1; end
        assert.deepEqual(scan(0x00, 0xfc, 0x0a, 0x00, 0x00, 0xfc, 0x0b, 0x00, 0xfc, 0x0c, 0x10, 0x01, 0x0b), [1]);
    });
    it("treats unknown bare opcodes as immediate-free (the default arm)", () => {
        // drop 0x1a and nop 0x01 take no immediate; end
        assert.deepEqual(scan(0x00, 0x01, 0x1a, 0x0b), []);
    });
});
describe("scan: the checksum boundary", () => {
    it("throws when the buffer is empty (no locals header at all)", () => {
        scanThrows();
    });
    it("throws when the locals header promises more groups than the buffer holds", () => {
        // claims 2 local groups, only one (count, type) pair present
        scanThrows(0x02, 0x01, 0x7f, 0x0b);
    });
    it("throws when a truncated immediate runs the walk past the last byte", () => {
        // i32.load with the offset immediate cut off
        scanThrows(0x00, 0x28, 0x02);
        // an if whose block-type byte is cut off
        scanThrows(0x00, 0x02);
    });
    it("accepts a body that decodes exactly to the end even without a final end opcode", () => {
        // locals 0; i32.const 0 — the immediate lands on the last byte, so the
        // structural checksum passes (the walker checks structure, not semantics).
        assert.deepEqual(scan(0x00, 0x41, 0x00), []);
    });
    it("a truncated call immediate swallows the end byte and checksums clean", () => {
        // call missing its target byte reads the following `end` (0x0b = 11) as
        // the target and lands exactly on the buffer end: structurally valid.
        assert.deepEqual(scan(0x00, 0x10, 0x0b), [11]);
    });
});
describe("scan: real emitted bodies", () => {
    it("every code body of a compiled module decodes exactly", () => {
        const result = compile(`fn main() -> i32 {
      let a: Array[i32] = array_new();
      a.push(2);
      return a.len();
    }
    `);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const wasm = result.wasm;
        // Walk sections to the code section, then scan each body in it.
        const readU32 = (b, p) => {
            let r = 0, s = 0;
            for (;;) {
                const x = b[p++];
                r |= (x & 0x7f) << s;
                if ((x & 0x80) === 0)
                    break;
                s += 7;
            }
            return [r >>> 0, p];
        };
        let p = 8; // magic + version
        let scanned = 0;
        let totalCalls = 0;
        while (p < wasm.length) {
            const id = wasm[p++];
            const [size, after] = readU32(wasm, p);
            p = after;
            if (id === 10) {
                const end = p + size;
                const [count, afterCount] = readU32(wasm, p);
                let q = afterCount;
                for (let i = 0; i < count; i++) {
                    const [bodySize, afterSize] = readU32(wasm, q);
                    q = afterSize;
                    totalCalls += scanBodyCalls(wasm.subarray(q, q + bodySize)).length;
                    scanned += 1;
                    q += bodySize;
                }
                assert.equal(q, end, "bodies tile the code section exactly");
            }
            p += size;
        }
        assert.ok(scanned > 1, "the module has several bodies");
        assert.ok(totalCalls > 1, "bodies call the array runtime");
    });
});
//# sourceMappingURL=scan.test.js.map