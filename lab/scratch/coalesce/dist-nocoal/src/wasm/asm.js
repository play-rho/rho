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
import { ByteWriter } from "./encoder.js";
const TYPE_BYTE = {
    i32: 127 /* ValType.I32 */,
    i64: 126 /* ValType.I64 */,
    f32: 125 /* ValType.F32 */,
    f64: 124 /* ValType.F64 */,
};
const BLOCK_VOID = 0x40;
export class BodyBuilder {
    w = new ByteWriter();
    localTypes = [];
    locals = new Map();
    /** Nesting depth of the block being written; 0 is the function body. */
    depth = 0;
    /** `params` come first, in object order; `locals` are zero-initialized. */
    constructor(params, locals) {
        let index = 0;
        for (const name of Object.keys(params)) {
            if (this.locals.has(name))
                throw new Error(`duplicate local '${name}'`);
            this.locals.set(name, index++);
        }
        for (const [name, type] of Object.entries(locals)) {
            if (this.locals.has(name))
                throw new Error(`duplicate local '${name}'`);
            this.locals.set(name, index++);
            this.localTypes.push(TYPE_BYTE[type]);
        }
    }
    local(name) {
        const index = this.locals.get(name);
        if (index === undefined)
            throw new Error(`unknown local '${name}'`);
        return index;
    }
    op(code, ...immediates) {
        this.w.byte(code);
        for (const value of immediates)
            this.w.u32(value);
        return this;
    }
    /** The local declarations, the instructions, and the `end` of the body. */
    bytes() {
        // Local declarations as (count, type) groups.
        const groups = [];
        for (const type of this.localTypes) {
            const last = groups[groups.length - 1];
            if (last !== undefined && last.type === type) {
                last.count++;
            }
            else {
                groups.push({ count: 1, type });
            }
        }
        const head = new ByteWriter();
        head.u32(groups.length);
        for (const g of groups) {
            head.u32(g.count).byte(g.type);
        }
        this.w.byte(11 /* Op.End */);
        const out = new ByteWriter(head.bytes.length + this.w.bytes.length + 16);
        out.raw(head.bytes).raw(this.w.bytes);
        return out.bytes;
    }
    // ------------------------------------------------------------------
    // Operands
    // ------------------------------------------------------------------
    get(name) {
        return this.op(32 /* Op.LocalGet */, this.local(name));
    }
    set(name) {
        return this.op(33 /* Op.LocalSet */, this.local(name));
    }
    tee(name) {
        return this.op(34 /* Op.LocalTee */, this.local(name));
    }
    i32(value) {
        this.w.byte(65 /* Op.I32Const */).s32(value);
        return this;
    }
    i64(value) {
        this.w.byte(66 /* Op.I64Const */).s64(BigInt(value));
        return this;
    }
    f64(value) {
        this.w.byte(68 /* Op.F64Const */).f64(value);
        return this;
    }
    // ------------------------------------------------------------------
    // Memory. Alignment 1, so that any address is allowed.
    // ------------------------------------------------------------------
    i32Load(offset = 0) {
        return this.op(40 /* Op.I32Load */, 0, offset);
    }
    i64Load(offset = 0) {
        return this.op(41 /* Op.I64Load */, 0, offset);
    }
    i32Load8U(offset = 0) {
        return this.op(45 /* Op.I32Load8U */, 0, offset);
    }
    i32Store(offset = 0) {
        return this.op(54 /* Op.I32Store */, 0, offset);
    }
    i64Store(offset = 0) {
        return this.op(55 /* Op.I64Store */, 0, offset);
    }
    i32Store8(offset = 0) {
        return this.op(58 /* Op.I32Store8 */, 0, offset);
    }
    // ------------------------------------------------------------------
    // Numbers
    // ------------------------------------------------------------------
    i32Add() { return this.op(106 /* Op.I32Add */); }
    i32Sub() { return this.op(107 /* Op.I32Sub */); }
    i32Mul() { return this.op(108 /* Op.I32Mul */); }
    /** Division and remainder of signed integers, truncating toward zero. */
    i32DivS() { return this.op(109 /* Op.I32DivS */); }
    i32DivU() { return this.op(110 /* Op.I32DivU */); }
    i32RemS() { return this.op(111 /* Op.I32RemS */); }
    i32RemU() { return this.op(112 /* Op.I32RemU */); }
    i32And() { return this.op(113 /* Op.I32And */); }
    i32Or() { return this.op(114 /* Op.I32Or */); }
    i32Xor() { return this.op(115 /* Op.I32Xor */); }
    i32Shl() { return this.op(116 /* Op.I32Shl */); }
    i32ShrS() { return this.op(117 /* Op.I32ShrS */); }
    i32ShrU() { return this.op(118 /* Op.I32ShrU */); }
    i32Eqz() { return this.op(69 /* Op.I32Eqz */); }
    i32Eq() { return this.op(70 /* Op.I32Eq */); }
    i32Ne() { return this.op(71 /* Op.I32Ne */); }
    i32LtS() { return this.op(72 /* Op.I32LtS */); }
    i32LtU() { return this.op(73 /* Op.I32LtU */); }
    i32GtS() { return this.op(74 /* Op.I32GtS */); }
    i32GtU() { return this.op(75 /* Op.I32GtU */); }
    i32LeS() { return this.op(76 /* Op.I32LeS */); }
    i32LeU() { return this.op(77 /* Op.I32LeU */); }
    i32GeS() { return this.op(78 /* Op.I32GeS */); }
    i32GeU() { return this.op(79 /* Op.I32GeU */); }
    i64Add() { return this.op(124 /* Op.I64Add */); }
    i64Sub() { return this.op(125 /* Op.I64Sub */); }
    i64Mul() { return this.op(126 /* Op.I64Mul */); }
    i64DivU() { return this.op(128 /* Op.I64DivU */); }
    i64RemU() { return this.op(129 /* Op.I64RemU */); }
    i64And() { return this.op(131 /* Op.I64And */); }
    i64Or() { return this.op(132 /* Op.I64Or */); }
    i64Xor() { return this.op(133 /* Op.I64Xor */); }
    i64Shl() { return this.op(134 /* Op.I64Shl */); }
    i64ShrS() { return this.op(135 /* Op.I64ShrS */); }
    i64ShrU() { return this.op(136 /* Op.I64ShrU */); }
    i64Eqz() { return this.op(80 /* Op.I64Eqz */); }
    i64Eq() { return this.op(81 /* Op.I64Eq */); }
    i64Ne() { return this.op(82 /* Op.I64Ne */); }
    i64LtS() { return this.op(83 /* Op.I64LtS */); }
    i64LtU() { return this.op(84 /* Op.I64LtU */); }
    i64LeU() { return this.op(89 /* Op.I64LeU */); }
    i64GtU() { return this.op(86 /* Op.I64GtU */); }
    i64GeU() { return this.op(90 /* Op.I64GeU */); }
    /** i32 → i64, reading the i32 as unsigned. */
    i64ExtendI32U() { return this.op(173 /* Op.I64ExtendI32U */); }
    /** i64 → i32, keeping the low 32 bits. */
    i32WrapI64() { return this.op(167 /* Op.I32WrapI64 */); }
    /** The 32 bits of an f32, as an i32. */
    i32ReinterpretF32() { return this.op(188 /* Op.I32ReinterpretF32 */); }
    /** The 64 bits of an f64, as an i64. */
    i64ReinterpretF64() { return this.op(189 /* Op.I64ReinterpretF64 */); }
    // ------------------------------------------------------------------
    // Control
    // ------------------------------------------------------------------
    block(body) {
        this.op(2 /* Op.Block */, BLOCK_VOID);
        this.depth++;
        body({ depth: this.depth });
        this.depth--;
        this.op(11 /* Op.End */);
    }
    loop(body) {
        this.op(3 /* Op.Loop */, BLOCK_VOID);
        this.depth++;
        body({ depth: this.depth });
        this.depth--;
        this.op(11 /* Op.End */);
    }
    /** The condition is read first. Both branches must leave the stack as they found it. */
    if_(then, otherwise) {
        this.op(4 /* Op.If */, BLOCK_VOID);
        // Branches written inside a branch body sit one level deeper, so labels
        // outside the `if` are one step farther away.
        this.depth++;
        then();
        if (otherwise !== undefined) {
            this.op(5 /* Op.Else */);
            otherwise();
        }
        this.depth--;
        this.op(11 /* Op.End */);
    }
    /**
     * The condition is read first; each branch leaves one i32. Values already on
     * the stack stay there and may be used.
     */
    ifI32(then, otherwise) {
        this.op(4 /* Op.If */, TYPE_BYTE.i32);
        this.depth++;
        then();
        this.op(5 /* Op.Else */);
        otherwise();
        this.depth--;
        this.op(11 /* Op.End */);
        return this;
    }
    /** Branch to `label` when the condition on the stack is 1. */
    brIf(label) {
        return this.op(13 /* Op.BrIf */, this.depth - label.depth);
    }
    br(label) {
        return this.op(12 /* Op.Br */, this.depth - label.depth);
    }
    ret() { return this.op(15 /* Op.Return */); }
    unreachable() { return this.op(0 /* Op.Unreachable */); }
    drop() { return this.op(26 /* Op.Drop */); }
    call(functionIndex) {
        return this.op(16 /* Op.Call */, functionIndex);
    }
}
/** Start a function body. `params` come first, in object order. */
export function body(params, locals) {
    return new BodyBuilder(params, locals);
}
//# sourceMappingURL=asm.js.map