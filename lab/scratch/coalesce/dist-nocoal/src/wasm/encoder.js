/**
 * WebAssembly binary encoding primitives (LEB128 + sections).
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */
export const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
export const WASM_VERSION = [0x01, 0x00, 0x00, 0x00];
/** Wasm value type byte for a named type. */
export function valTypeByte(name) {
    switch (name) {
        case "i32":
            return 127 /* ValType.I32 */;
        case "i64":
            return 126 /* ValType.I64 */;
        case "f32":
            return 125 /* ValType.F32 */;
        case "f64":
            return 124 /* ValType.F64 */;
        case "v128":
            return 123 /* ValType.V128 */;
    }
}
/** Shared UTF-8 encoder for `name()`; TextEncoder.encode is stateless. */
const TEXT_ENCODER = new TextEncoder();
/** 8-byte scratch for the IEEE-754 encoders below. */
const FLOAT_SCRATCH = new ArrayBuffer(8);
const FLOAT_VIEW = new DataView(FLOAT_SCRATCH);
/**
 * Accumulates raw module bytes with LEB128 and IEEE-754 encoders.
 *
 * Backed by a doubling Uint8Array written through typed-index stores instead
 * of a growing plain array of boxed numbers; `bytes` exposes the live view of
 * what has been written so far. Callers consume that view right away (raw()
 * copies it into another writer, `section()` splices it, the emitter's final
 * `bytes.slice()` compacts it), so a later grow never dangles one in practice.
 */
export class ByteWriter {
    buf;
    len = 0;
    constructor(initialCapacity = 256) {
        this.buf = new Uint8Array(initialCapacity);
    }
    /** The live view of the bytes written so far. */
    get bytes() {
        return this.buf.subarray(0, this.len);
    }
    /** Grow to fit `extra` more bytes, doubling the capacity. */
    ensure(extra) {
        const needed = this.len + extra;
        if (needed <= this.buf.length)
            return;
        let capacity = this.buf.length;
        while (capacity < needed)
            capacity *= 2;
        const next = new Uint8Array(capacity);
        next.set(this.buf.subarray(0, this.len));
        this.buf = next;
    }
    byte(b) {
        this.ensure(1);
        this.buf[this.len++] = b;
        return this;
    }
    raw(bytes) {
        const n = bytes.length;
        this.ensure(n);
        // Typed-array sources (other writers' `bytes` views) copy in one `set`.
        if (bytes instanceof Uint8Array) {
            this.buf.set(bytes, this.len);
            this.len += n;
            return this;
        }
        for (let i = 0; i < n; i++) {
            this.buf[this.len++] = bytes[i];
        }
        return this;
    }
    /** Unsigned LEB128 (u32 range). */
    u32(value) {
        let v = value >>> 0;
        this.ensure(5);
        for (;;) {
            let byte = v & 0x7f;
            v >>>= 7;
            if (v !== 0)
                byte |= 0x80;
            this.buf[this.len++] = byte;
            if (v === 0)
                break;
        }
        return this;
    }
    /** Signed LEB128 (s32 range). */
    s32(value) {
        let v = value | 0;
        this.ensure(5);
        let more = true;
        while (more) {
            let byte = v & 0x7f;
            v >>= 7;
            const signBit = (byte & 0x40) !== 0;
            if ((v === 0 && !signBit) || (v === -1 && signBit)) {
                more = false;
            }
            else {
                byte |= 0x80;
            }
            this.buf[this.len++] = byte;
        }
        return this;
    }
    /** Signed LEB128 (s64 range, via BigInt). */
    s64(value) {
        let v = value;
        this.ensure(10);
        let more = true;
        while (more) {
            const byte = Number(v & 0x7fn);
            v >>= 7n;
            const signBit = (byte & 0x40) !== 0;
            if ((v === 0n && !signBit) || (v === -1n && signBit)) {
                more = false;
                this.buf[this.len++] = byte;
            }
            else {
                this.buf[this.len++] = byte | 0x80;
            }
        }
        return this;
    }
    f32(value) {
        FLOAT_VIEW.setFloat32(0, value, true);
        this.ensure(4);
        for (let i = 0; i < 4; i++) {
            this.buf[this.len++] = FLOAT_VIEW.getUint8(i);
        }
        return this;
    }
    f64(value) {
        FLOAT_VIEW.setFloat64(0, value, true);
        this.ensure(8);
        for (let i = 0; i < 8; i++) {
            this.buf[this.len++] = FLOAT_VIEW.getUint8(i);
        }
        return this;
    }
    /** Length-prefixed UTF-8 string. */
    name(str) {
        const encoded = TEXT_ENCODER.encode(str);
        return this.u32(encoded.length).raw(encoded);
    }
    /** A section: id, size, payload. */
    section(id, payload) {
        return this.byte(id).u32(payload.length).raw(payload);
    }
}
export function encodeU32(value) {
    const writer = new ByteWriter();
    writer.u32(value);
    return writer.bytes;
}
export function encodeS32(value) {
    const writer = new ByteWriter();
    writer.s32(value);
    return writer.bytes;
}
export function encodeS64(value) {
    const writer = new ByteWriter();
    writer.s64(value);
    return writer.bytes;
}
export function encodeString(str) {
    const encoded = TEXT_ENCODER.encode(str);
    const writer = new ByteWriter(encoded.length + 8);
    return writer.u32(encoded.length).raw(encoded).bytes.slice();
}
export function encodeSection(id, payload) {
    const writer = new ByteWriter();
    return writer.byte(id).u32(payload.length).raw(payload).bytes.slice();
}
/**
 * The locals declaration a function body starts with: runs of equal types
 * collapsed the way the section spells them (count + type byte per run).
 * Shared by the emitter and the boundary-adapter bodies (wasm/abiwrappers.ts).
 */
export function encodeLocals(localTypes) {
    const writer = new ByteWriter();
    const runs = [];
    for (const type of localTypes) {
        const last = runs[runs.length - 1];
        if (last !== undefined && last.type === type)
            last.count += 1;
        else
            runs.push({ count: 1, type });
    }
    writer.u32(runs.length);
    for (const run of runs)
        writer.u32(run.count).byte(run.type);
    return writer.bytes;
}
/**
 * Emits a minimal valid Wasm module exporting `main() -> i32` returning `exitCode`.
 * Retained as a smoke-test scaffold for the binary encoder.
 */
export function emitMinimalModule(exitCode) {
    const typeSection = encodeSection(1 /* SectionId.Type */, [
        ...encodeU32(1), // 1 type
        0x60, // func
        ...encodeU32(0), // 0 params
        ...encodeU32(1), // 1 result
        127 /* ValType.I32 */,
    ]);
    const funcSection = encodeSection(3 /* SectionId.Function */, [
        ...encodeU32(1), // 1 function
        ...encodeU32(0), // type index 0
    ]);
    const exportSection = encodeSection(7 /* SectionId.Export */, [
        ...encodeU32(1),
        ...encodeString("main"),
        0 /* ExportKind.Func */,
        ...encodeU32(0),
    ]);
    const body = [
        ...encodeU32(0), // 0 locals
        0x41,
        ...encodeS32(exitCode), // i32.const exitCode
        0x0b, // end
    ];
    const codeSection = encodeSection(10 /* SectionId.Code */, [
        ...encodeU32(1),
        ...encodeU32(body.length),
        ...body,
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
//# sourceMappingURL=encoder.js.map