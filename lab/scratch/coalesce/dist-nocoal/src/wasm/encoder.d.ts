/**
 * WebAssembly binary encoding primitives (LEB128 + sections).
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */
export declare const WASM_MAGIC: readonly [0, 97, 115, 109];
export declare const WASM_VERSION: readonly [1, 0, 0, 0];
export declare const enum ValType {
    I32 = 127,
    I64 = 126,
    F32 = 125,
    F64 = 124,
    /** The SIMD value type (`v128`), WebAssembly SIMD proposal. */
    V128 = 123
}
export declare const enum SectionId {
    /** Custom sections (the `name` section, rho's `rho_abi`) — id 0. */
    Custom = 0,
    Type = 1,
    Import = 2,
    Function = 3,
    Table = 4,
    Memory = 5,
    Global = 6,
    Export = 7,
    Start = 8,
    Elem = 9,
    Code = 10,
    Data = 11
}
export declare const enum ExportKind {
    Func = 0,
    Memory = 2
}
/** Wasm value type byte for a named type. */
export declare function valTypeByte(name: "i32" | "i64" | "f32" | "f64" | "v128"): number;
/**
 * Accumulates raw module bytes with LEB128 and IEEE-754 encoders.
 *
 * Backed by a doubling Uint8Array written through typed-index stores instead
 * of a growing plain array of boxed numbers; `bytes` exposes the live view of
 * what has been written so far. Callers consume that view right away (raw()
 * copies it into another writer, `section()` splices it, the emitter's final
 * `bytes.slice()` compacts it), so a later grow never dangles one in practice.
 */
export declare class ByteWriter {
    private buf;
    private len;
    constructor(initialCapacity?: number);
    /** The live view of the bytes written so far. */
    get bytes(): Uint8Array;
    /** Grow to fit `extra` more bytes, doubling the capacity. */
    private ensure;
    byte(b: number): this;
    raw(bytes: ArrayLike<number>): this;
    /** Unsigned LEB128 (u32 range). */
    u32(value: number): this;
    /** Signed LEB128 (s32 range). */
    s32(value: number): this;
    /** Signed LEB128 (s64 range, via BigInt). */
    s64(value: bigint): this;
    f32(value: number): this;
    f64(value: number): this;
    /** Length-prefixed UTF-8 string. */
    name(str: string): this;
    /** A section: id, size, payload. */
    section(id: SectionId, payload: ArrayLike<number>): this;
}
export declare function encodeU32(value: number): Uint8Array;
export declare function encodeS32(value: number): Uint8Array;
export declare function encodeS64(value: bigint): Uint8Array;
export declare function encodeString(str: string): Uint8Array;
export declare function encodeSection(id: SectionId, payload: ArrayLike<number>): Uint8Array;
/**
 * The locals declaration a function body starts with: runs of equal types
 * collapsed the way the section spells them (count + type byte per run).
 * Shared by the emitter and the boundary-adapter bodies (wasm/abiwrappers.ts).
 */
export declare function encodeLocals(localTypes: number[]): Uint8Array;
/**
 * Emits a minimal valid Wasm module exporting `main() -> i32` returning `exitCode`.
 * Retained as a smoke-test scaffold for the binary encoder.
 */
export declare function emitMinimalModule(exitCode: number): Uint8Array;
//# sourceMappingURL=encoder.d.ts.map