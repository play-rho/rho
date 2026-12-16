import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { body } from "../src/wasm/asm.js";
import { encodeSection, encodeString, encodeU32, WASM_MAGIC, WASM_VERSION, } from "../src/wasm/encoder.js";
/**
 * Unit tests for the `BodyBuilder` assembly of runtime helper bodies. The
 * emitter already runs every helper through the real pipeline; these tests
 * pin the builder's own behaviors — the immediate shapes that no current
 * helper body reaches (`f64` consts, `i64Load`), label-depth arithmetic, and
 * the locals-declaration grouping — by assembling modules and executing them.
 */
/** Wrap one `() -> i32` body in a minimal module with a memory, and run it. */
async function runBody(bodyBytes) {
    const typeSection = encodeSection(1 /* SectionId.Type */, [0x01, 0x60, 0x00, 0x01, 127 /* ValType.I32 */]);
    const funcSection = encodeSection(3 /* SectionId.Function */, [0x01, 0x00]);
    const memorySection = encodeSection(5 /* SectionId.Memory */, [0x01, 0x00, 0x01]);
    const exportSection = encodeSection(7 /* SectionId.Export */, [
        0x01,
        ...encodeString("main"),
        0x00, // func kind
        0x00, // function index
    ]);
    const codeSection = encodeSection(10 /* SectionId.Code */, [0x01, ...encodeU32(bodyBytes.length), ...bodyBytes]);
    const wasm = new Uint8Array([
        ...WASM_MAGIC,
        ...WASM_VERSION,
        ...typeSection,
        ...funcSection,
        ...memorySection,
        ...exportSection,
        ...codeSection,
    ]);
    const { instance } = await WebAssembly.instantiate(wasm);
    return instance.exports["main"]();
}
describe("asm: locals declarations", () => {
    it("merges same-type locals into (count, type) groups", () => {
        const b = body({}, { a: "i32", b2: "i32", c: "i64" });
        const bytes = b.bytes();
        // 2 groups: 2 x i32, then 1 x i64; the last byte is the body's `end`.
        assert.equal(bytes[0], 2);
        assert.equal(bytes[1], 2);
        assert.equal(bytes[2], 127 /* ValType.I32 */);
        assert.equal(bytes[3], 1);
        assert.equal(bytes[4], 126 /* ValType.I64 */);
        assert.equal(bytes[bytes.length - 1], 0x0b);
    });
    it("rejects a duplicate name across params and locals", () => {
        assert.throws(() => body({ x: "i32" }, { x: "i64" }), /duplicate local 'x'/);
        assert.throws(() => body({ x: "i32", y: "i32" }, { y: "i64" }), /duplicate local 'y'/);
    });
    it("rejects an unknown local name", () => {
        const b = body({ x: "i32" }, {});
        assert.throws(() => b.get("nope"), /unknown local 'nope'/);
    });
    it("indexes params before locals", () => {
        const b = body({ p: "i32" }, { l: "i32" });
        // p -> 0, l -> 1: local.get 0; local.get 1; i32.add
        b.get("p").get("l").i32Add();
        const bytes = b.bytes();
        // after the locals header (1 group, 1 x i32): 0x20 0x00 0x20 0x01 0x6a
        assert.deepEqual(Array.from(bytes.slice(3, 8)), [0x20, 0x00, 0x20, 0x01, 0x6a]);
    });
});
describe("asm: executed bodies", () => {
    it("i64Store + i64Load round-trips through memory with the wrap to i32", async () => {
        const b = body({}, {});
        b.i32(8).i64(-2n).i64Store(0).i32(8).i64Load(0).i32WrapI64();
        assert.equal(await runBody(b.bytes()), -2);
    });
    it("f64 consts reinterpret through i64 and shift to the high half", async () => {
        // f64 1.5 = 0x3FF8000000000000; >> 32 wraps to 0x3FF80000.
        const b = body({}, {});
        b.f64(1.5).i64ReinterpretF64().i64(32n).i64ShrU().i32WrapI64();
        assert.equal(await runBody(b.bytes()), 0x3ff80000);
    });
    it("a countdown loop accumulates through label-depth-aware br_if", async () => {
        const b = body({}, { n: "i32", acc: "i32" });
        b.i32(3).set("n");
        b.loop((l) => {
            b.get("acc").get("n").i32Add().set("acc");
            b.get("n").i32(1).i32Sub().set("n");
            b.get("n").brIf(l);
        });
        b.get("acc");
        assert.equal(await runBody(b.bytes()), 6);
    });
    it("br skips the tail of its block at the right depth", async () => {
        const b = body({}, {});
        b.i32(7);
        b.block((label) => {
            b.br(label);
            b.unreachable();
        });
        assert.equal(await runBody(b.bytes()), 7);
    });
    it("ifI32 picks the then-value for a true condition on the stack", async () => {
        const b = body({}, {});
        b.i32(1).ifI32(() => b.i32(10), () => b.i32(20));
        assert.equal(await runBody(b.bytes()), 10);
    });
    it("if_/else writes through a local for a false condition", async () => {
        const b = body({}, { x: "i32" });
        b.i32(0);
        b.if_(() => b.i32(1).set("x"), () => b.i32(2).set("x"));
        b.get("x");
        assert.equal(await runBody(b.bytes()), 2);
    });
    it("nested blocks resolve inner labels by relative depth", async () => {
        // The inner br targets the INNER block; the outer block is skipped past
        // only by depth 1. If depths were swapped the result would be wrong.
        const b = body({}, { hit: "i32" });
        b.i32(0).set("hit");
        b.block((outer) => {
            b.block((inner) => {
                b.i32(0).brIf(inner); // condition 0: falls through
                b.i32(1).set("hit");
                b.br(outer); // leave the outer block: the depth-0 end is skipped
            });
            b.i32(2).set("hit"); // unreachable: the br above jumped past it
            b.unreachable();
        });
        b.get("hit");
        assert.equal(await runBody(b.bytes()), 1);
    });
});
describe("asm: byte shapes", () => {
    it("i32 consts take the s32 form, i64 consts the s64 form", () => {
        const b = body({}, {});
        b.i32(-2147483648).i64(-9223372036854775808n).drop().drop();
        const bytes = Array.from(b.bytes());
        // locals header (0 groups) then i32.const, i64.const, drop, drop, end
        assert.deepEqual(bytes, [
            0x00,
            0x41, 0x80, 0x80, 0x80, 0x80, 0x78,
            0x42, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x7f,
            0x1a, 0x1a, 0x0b,
        ]);
    });
    it("calls emit the call opcode with a u32 index", () => {
        const b = body({}, {});
        b.call(300);
        const bytes = Array.from(b.bytes());
        assert.deepEqual(bytes.slice(1, 4), [0x10, 0xac, 0x02]);
    });
});
//# sourceMappingURL=asm.test.js.map