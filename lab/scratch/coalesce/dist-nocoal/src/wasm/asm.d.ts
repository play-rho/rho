/**
 * Builder for the longer runtime helper bodies.
 *
 * `emit.ts` writes most helpers as chains of opcode bytes, which is short but
 * leaves every local index and branch depth to be counted by hand. A helper of
 * a few hundred instructions is written with this builder instead: locals and
 * labels have names, and a block is a function, so a wrong index or depth
 * cannot be written. The operand stack is still managed by hand; a statement
 * is best read as what it pushes.
 *
 * The names are those of the WebAssembly text format.
 */
export type WasmType = "i32" | "i64" | "f32" | "f64";
/** A `block` or `loop` that code inside it can branch to. */
export interface Label {
    depth: number;
}
export declare class BodyBuilder<Names extends string> {
    private readonly w;
    private readonly localTypes;
    private readonly locals;
    /** Nesting depth of the block being written; 0 is the function body. */
    private depth;
    /** `params` come first, in object order; `locals` are zero-initialized. */
    constructor(params: Record<string, WasmType>, locals: Record<string, WasmType>);
    private local;
    private op;
    /** The local declarations, the instructions, and the `end` of the body. */
    bytes(): Uint8Array;
    get(name: Names): this;
    set(name: Names): this;
    tee(name: Names): this;
    i32(value: number): this;
    i64(value: number | bigint): this;
    f64(value: number): this;
    i32Load(offset?: number): this;
    i64Load(offset?: number): this;
    i32Load8U(offset?: number): this;
    i32Store(offset?: number): this;
    i64Store(offset?: number): this;
    i32Store8(offset?: number): this;
    i32Add(): this;
    i32Sub(): this;
    i32Mul(): this;
    /** Division and remainder of signed integers, truncating toward zero. */
    i32DivS(): this;
    i32DivU(): this;
    i32RemS(): this;
    i32RemU(): this;
    i32And(): this;
    i32Or(): this;
    i32Xor(): this;
    i32Shl(): this;
    i32ShrS(): this;
    i32ShrU(): this;
    i32Eqz(): this;
    i32Eq(): this;
    i32Ne(): this;
    i32LtS(): this;
    i32LtU(): this;
    i32GtS(): this;
    i32GtU(): this;
    i32LeS(): this;
    i32LeU(): this;
    i32GeS(): this;
    i32GeU(): this;
    i64Add(): this;
    i64Sub(): this;
    i64Mul(): this;
    i64DivU(): this;
    i64RemU(): this;
    i64And(): this;
    i64Or(): this;
    i64Xor(): this;
    i64Shl(): this;
    i64ShrS(): this;
    i64ShrU(): this;
    i64Eqz(): this;
    i64Eq(): this;
    i64Ne(): this;
    i64LtS(): this;
    i64LtU(): this;
    i64LeU(): this;
    i64GtU(): this;
    i64GeU(): this;
    /** i32 → i64, reading the i32 as unsigned. */
    i64ExtendI32U(): this;
    /** i64 → i32, keeping the low 32 bits. */
    i32WrapI64(): this;
    /** The 32 bits of an f32, as an i32. */
    i32ReinterpretF32(): this;
    /** The 64 bits of an f64, as an i64. */
    i64ReinterpretF64(): this;
    block(body: (label: Label) => void): void;
    loop(body: (label: Label) => void): void;
    /** The condition is read first. Both branches must leave the stack as they found it. */
    if_(then: () => void, otherwise?: () => void): void;
    /**
     * The condition is read first; each branch leaves one i32. Values already on
     * the stack stay there and may be used.
     */
    ifI32(then: () => void, otherwise: () => void): this;
    /** Branch to `label` when the condition on the stack is 1. */
    brIf(label: Label): this;
    br(label: Label): this;
    ret(): this;
    unreachable(): this;
    drop(): this;
    call(functionIndex: number): this;
}
/** Start a function body. `params` come first, in object order. */
export declare function body<Params extends Record<string, WasmType>, Locals extends Record<string, WasmType>>(params: Params, locals: Locals): BodyBuilder<Extract<keyof Params | keyof Locals, string>>;
//# sourceMappingURL=asm.d.ts.map