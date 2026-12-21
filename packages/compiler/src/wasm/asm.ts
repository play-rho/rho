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

import { ByteWriter, ValType } from "./encoder.js";
import { allocLogEmit } from "./emit/state.js";

export type WasmType = "i32" | "i64" | "f32" | "f64";

const TYPE_BYTE: Record<WasmType, number> = {
  i32: ValType.I32,
  i64: ValType.I64,
  f32: ValType.F32,
  f64: ValType.F64,
};

const enum Op {
  Unreachable = 0x00,
  Block = 0x02,
  Loop = 0x03,
  If = 0x04,
  Else = 0x05,
  End = 0x0b,
  Br = 0x0c,
  BrIf = 0x0d,
  Return = 0x0f,
  Call = 0x10,
  Drop = 0x1a,
  LocalGet = 0x20,
  LocalSet = 0x21,
  LocalTee = 0x22,

  I32Load = 0x28,
  I64Load = 0x29,
  I32Load8U = 0x2d,
  I32Store = 0x36,
  I64Store = 0x37,
  I32Store8 = 0x3a,

  I32Const = 0x41,
  I64Const = 0x42,
  F64Const = 0x44,

  I32Eqz = 0x45,
  I32Eq = 0x46,
  I32Ne = 0x47,
  I32LtS = 0x48,
  I32LtU = 0x49,
  I32GtS = 0x4a,
  I32GtU = 0x4b,
  I32LeS = 0x4c,
  I32LeU = 0x4d,
  I32GeS = 0x4e,
  I32GeU = 0x4f,
  I64Eqz = 0x50,
  I64Eq = 0x51,
  I64Ne = 0x52,
  I64LtS = 0x53,
  I64LtU = 0x54,
  I64LeU = 0x58,
  I64GtU = 0x56,
  I64GeU = 0x5a,

  I32Add = 0x6a,
  I32Sub = 0x6b,
  I32Mul = 0x6c,
  I32DivS = 0x6d,
  I32DivU = 0x6e,
  I32RemS = 0x6f,
  I32RemU = 0x70,
  I32And = 0x71,
  I32Or = 0x72,
  I32Xor = 0x73,
  I32Shl = 0x74,
  I32ShrS = 0x75,
  I32ShrU = 0x76,

  I64Add = 0x7c,
  I64Sub = 0x7d,
  I64Mul = 0x7e,
  I64DivS = 0x7f,
  I64DivU = 0x80,
  I64RemS = 0x81,
  I64RemU = 0x82,
  I64And = 0x83,
  I64Or = 0x84,
  I64Xor = 0x85,
  I64Shl = 0x86,
  I64ShrS = 0x87,
  I64ShrU = 0x88,

  I32WrapI64 = 0xa7,
  I64ExtendI32U = 0xad,
  I32ReinterpretF32 = 0xbc,
  I64ReinterpretF64 = 0xbd,
}

const BLOCK_VOID = 0x40;

/** A `block` or `loop` that code inside it can branch to. */
export interface Label {
  depth: number;
}

export class BodyBuilder<Names extends string> {
  private readonly w = new ByteWriter();
  private readonly localTypes: number[] = [];
  private readonly locals = new Map<string, number>();
  /** Nesting depth of the block being written; 0 is the function body. */
  private depth = 0;

  /** `params` come first, in object order; `locals` are zero-initialized. */
  constructor(params: Record<string, WasmType>, locals: Record<string, WasmType>) {
    let index = 0;
    for (const name of Object.keys(params)) {
      if (this.locals.has(name)) throw new Error(`duplicate local '${name}'`);
      this.locals.set(name, index++);
    }
    for (const [name, type] of Object.entries(locals)) {
      if (this.locals.has(name)) throw new Error(`duplicate local '${name}'`);
      this.locals.set(name, index++);
      this.localTypes.push(TYPE_BYTE[type]);
    }
  }

  private local(name: Names): number {
    const index = this.locals.get(name);
    if (index === undefined) throw new Error(`unknown local '${name}'`);
    return index;
  }

  private op(code: number, ...immediates: number[]): this {
    this.w.byte(code);
    for (const value of immediates) this.w.u32(value);
    return this;
  }

  /** The local declarations, the instructions, and the `end` of the body. */
  bytes(): Uint8Array {
    // Local declarations as (count, type) groups.
    const groups: { count: number; type: number }[] = [];
    for (const type of this.localTypes) {
      const last = groups[groups.length - 1];
      if (last !== undefined && last.type === type) {
        last.count++;
      } else {
        groups.push({ count: 1, type });
      }
    }
    const head = new ByteWriter();
    head.u32(groups.length);
    for (const g of groups) {
      head.u32(g.count).byte(g.type);
    }
    this.w.byte(Op.End);
    const out = new ByteWriter(head.bytes.length + this.w.bytes.length + 16);
    out.raw(head.bytes).raw(this.w.bytes);
    return out.bytes;
  }

  // ------------------------------------------------------------------
  // Operands
  // ------------------------------------------------------------------

  get(name: Names): this {
    return this.op(Op.LocalGet, this.local(name));
  }

  set(name: Names): this {
    return this.op(Op.LocalSet, this.local(name));
  }

  tee(name: Names): this {
    return this.op(Op.LocalTee, this.local(name));
  }

  i32(value: number): this {
    this.w.byte(Op.I32Const).s32(value);
    return this;
  }

  /**
   * The allocation-log build's extra `rho_alloc` argument (the shared
   * runtime helpers have no source site of their own — the constant 0),
   * a no-op in a release build: the same law `emitAllocSiteArg` keeps for
   * the hand-rolled bodies. Every `rho_alloc` caller in a BodyBuilder body
   * calls this right before the call, or an alloc-log module fails to
   * validate (a two-argument call against a three-argument signature).
   */
  allocSiteArg(): this {
    if (allocLogEmit) this.w.byte(Op.I32Const).s32(0);
    return this;
  }

  i64(value: number | bigint): this {
    this.w.byte(Op.I64Const).s64(BigInt(value));
    return this;
  }

  f64(value: number): this {
    this.w.byte(Op.F64Const).f64(value);
    return this;
  }

  // ------------------------------------------------------------------
  // Memory. Alignment 1, so that any address is allowed.
  // ------------------------------------------------------------------

  i32Load(offset = 0): this {
    return this.op(Op.I32Load, 0, offset);
  }

  i64Load(offset = 0): this {
    return this.op(Op.I64Load, 0, offset);
  }

  i32Load8U(offset = 0): this {
    return this.op(Op.I32Load8U, 0, offset);
  }

  i32Store(offset = 0): this {
    return this.op(Op.I32Store, 0, offset);
  }

  i64Store(offset = 0): this {
    return this.op(Op.I64Store, 0, offset);
  }

  i32Store8(offset = 0): this {
    return this.op(Op.I32Store8, 0, offset);
  }

  // ------------------------------------------------------------------
  // Numbers
  // ------------------------------------------------------------------

  i32Add(): this { return this.op(Op.I32Add); }
  i32Sub(): this { return this.op(Op.I32Sub); }
  i32Mul(): this { return this.op(Op.I32Mul); }
  /** Division and remainder of signed integers, truncating toward zero. */
  i32DivS(): this { return this.op(Op.I32DivS); }
  i32DivU(): this { return this.op(Op.I32DivU); }
  i32RemS(): this { return this.op(Op.I32RemS); }
  i32RemU(): this { return this.op(Op.I32RemU); }
  i32And(): this { return this.op(Op.I32And); }
  i32Or(): this { return this.op(Op.I32Or); }
  i32Xor(): this { return this.op(Op.I32Xor); }
  i32Shl(): this { return this.op(Op.I32Shl); }
  i32ShrS(): this { return this.op(Op.I32ShrS); }
  i32ShrU(): this { return this.op(Op.I32ShrU); }
  i32Eqz(): this { return this.op(Op.I32Eqz); }
  i32Eq(): this { return this.op(Op.I32Eq); }
  i32Ne(): this { return this.op(Op.I32Ne); }
  i32LtS(): this { return this.op(Op.I32LtS); }
  i32LtU(): this { return this.op(Op.I32LtU); }
  i32GtS(): this { return this.op(Op.I32GtS); }
  i32GtU(): this { return this.op(Op.I32GtU); }
  i32LeS(): this { return this.op(Op.I32LeS); }
  i32LeU(): this { return this.op(Op.I32LeU); }
  i32GeS(): this { return this.op(Op.I32GeS); }
  i32GeU(): this { return this.op(Op.I32GeU); }

  i64Add(): this { return this.op(Op.I64Add); }
  i64Sub(): this { return this.op(Op.I64Sub); }
  i64Mul(): this { return this.op(Op.I64Mul); }
  /** Division and remainder of signed i64, truncating toward zero. */
  i64DivS(): this { return this.op(Op.I64DivS); }
  i64DivU(): this { return this.op(Op.I64DivU); }
  i64RemU(): this { return this.op(Op.I64RemU); }
  i64RemS(): this { return this.op(Op.I64RemS); }
  i64And(): this { return this.op(Op.I64And); }
  i64Or(): this { return this.op(Op.I64Or); }
  i64Xor(): this { return this.op(Op.I64Xor); }
  i64Shl(): this { return this.op(Op.I64Shl); }
  i64ShrS(): this { return this.op(Op.I64ShrS); }
  i64ShrU(): this { return this.op(Op.I64ShrU); }
  i64Eqz(): this { return this.op(Op.I64Eqz); }
  i64Eq(): this { return this.op(Op.I64Eq); }
  i64Ne(): this { return this.op(Op.I64Ne); }
  i64LtS(): this { return this.op(Op.I64LtS); }
  i64LtU(): this { return this.op(Op.I64LtU); }
  i64LeU(): this { return this.op(Op.I64LeU); }
  i64GtU(): this { return this.op(Op.I64GtU); }
  i64GeU(): this { return this.op(Op.I64GeU); }

  /** i32 → i64, reading the i32 as unsigned. */
  i64ExtendI32U(): this { return this.op(Op.I64ExtendI32U); }

  /** i64 → i32, keeping the low 32 bits. */
  i32WrapI64(): this { return this.op(Op.I32WrapI64); }

  /** The 32 bits of an f32, as an i32. */
  i32ReinterpretF32(): this { return this.op(Op.I32ReinterpretF32); }

  /** The 64 bits of an f64, as an i64. */
  i64ReinterpretF64(): this { return this.op(Op.I64ReinterpretF64); }

  // ------------------------------------------------------------------
  // Control
  // ------------------------------------------------------------------

  block(body: (label: Label) => void): void {
    this.op(Op.Block, BLOCK_VOID);
    this.depth++;
    body({ depth: this.depth });
    this.depth--;
    this.op(Op.End);
  }

  loop(body: (label: Label) => void): void {
    this.op(Op.Loop, BLOCK_VOID);
    this.depth++;
    body({ depth: this.depth });
    this.depth--;
    this.op(Op.End);
  }

  /** The condition is read first. Both branches must leave the stack as they found it. */
  if_(then: () => void, otherwise?: () => void): void {
    this.op(Op.If, BLOCK_VOID);
    // Branches written inside a branch body sit one level deeper, so labels
    // outside the `if` are one step farther away.
    this.depth++;
    then();
    if (otherwise !== undefined) {
      this.op(Op.Else);
      otherwise();
    }
    this.depth--;
    this.op(Op.End);
  }

  /**
   * The condition is read first; each branch leaves one i32. Values already on
   * the stack stay there and may be used.
   */
  ifI32(then: () => void, otherwise: () => void): this {
    this.op(Op.If, TYPE_BYTE.i32);
    this.depth++;
    then();
    this.op(Op.Else);
    otherwise();
    this.depth--;
    this.op(Op.End);
    return this;
  }

  /** Branch to `label` when the condition on the stack is 1. */
  brIf(label: Label): this {
    return this.op(Op.BrIf, this.depth - label.depth);
  }

  br(label: Label): this {
    return this.op(Op.Br, this.depth - label.depth);
  }

  ret(): this { return this.op(Op.Return); }
  unreachable(): this { return this.op(Op.Unreachable); }
  drop(): this { return this.op(Op.Drop); }

  call(functionIndex: number): this {
    return this.op(Op.Call, functionIndex);
  }
}

/** Start a function body. `params` come first, in object order. */
export function body<Params extends Record<string, WasmType>, Locals extends Record<string, WasmType>>(
  params: Params,
  locals: Locals,
): BodyBuilder<Extract<keyof Params | keyof Locals, string>> {
  return new BodyBuilder(params, locals);
}
