/**
 * WebAssembly binary encoding primitives (LEB128 + sections).
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */

export const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;
export const WASM_VERSION = [0x01, 0x00, 0x00, 0x00] as const;

export const enum ValType {
  I32 = 0x7f,
  I64 = 0x7e,
  F32 = 0x7d,
  F64 = 0x7c,
  /** The SIMD value type (`v128`), WebAssembly SIMD proposal. */
  V128 = 0x7b,
}

/**
 * The exception-handling proposal's `exnref` — the value a
 * `catch_all_ref` clause delivers to its landing pad. Not a storage type
 * (no local, no field, no boundary ever carries one): it lives on the
 * operand stack between the catch and the pad's `throw_ref` alone.
 */
export const ValTypeExnref = 0x69;

export const enum SectionId {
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
  Data = 11,
  /**
   * The exception-handling proposal's tag section: one entry per module
   * tag (attribute byte, then the signature type index whose PARAMETERS
   * name what a `throw` of the tag carries). A module's position in the
   * section order is between memory and global. Present only in an unwind
   * build (the trap and exit tags).
   */
  Tag = 13,
}

export const enum ExportKind {
  Func = 0x00,
  /** A table export (the optional externs' `rho_optional` dispatch table's kind byte). */
  Table = 0x01,
  Memory = 0x02,
  /** A global export (the core provider's runtime globals, ABI v8's kind byte). */
  Global = 0x03,
}

/** Wasm value type byte for a named type. */
export function valTypeByte(name: "i32" | "i64" | "f32" | "f64" | "v128"): number {
  switch (name) {
    case "i32":
      return ValType.I32;
    case "i64":
      return ValType.I64;
    case "f32":
      return ValType.F32;
    case "f64":
      return ValType.F64;
    case "v128":
      return ValType.V128;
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
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
  }

  /** The live view of the bytes written so far. */
  get bytes(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }

  /** How many bytes have been written (an offset into `bytes`). */
  get length(): number {
    return this.len;
  }

  /**
   * Roll the write cursor back to an earlier `length`: everything after it
   * stops existing (the capacity stays; later writes reuse the region). The
   * rollback of a speculative write — the incremental session's replay
   * fallback undoes a unit's pool suffix the same way `number[].length`
   * truncation did — never a normal append.
   */
  truncate(len: number): void {
    this.len = len;
  }

  /**
   * Overwrite an already-written `i32.const` immediate with `value`, in the
   * same fixed-width 5-byte padded signed LEB128 form `constPlaceholder`
   * wrote — the patch can never shift the bytes after it, so a body whose
   * prologue needs a constant only known after the body exists (the stack
   * budget's per-function frame size, measured from the emitted bytes) keeps
   * its byte layout. The value must fit s32.
   */
  patchS32(offset: number, value: number): void {
    let v = value | 0;
    for (let group = 0; group < 5; group++) {
      let byte = (v >> (7 * group)) & 0x7f;
      if (group < 4) byte |= 0x80;
      this.buf[offset + group] = byte;
    }
  }

  /** Grow to fit `extra` more bytes, doubling the capacity. */
  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.buf.length) return;
    // A degenerate initial capacity (0) never doubles anywhere, so the
    // doubling starts from at least one byte.
    let capacity = Math.max(this.buf.length, 1);
    while (capacity < needed) capacity *= 2;
    const next = new Uint8Array(capacity);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  byte(b: number): this {
    this.ensure(1);
    this.buf[this.len++] = b;
    return this;
  }

  /** Fixed-width little-endian u16 — the ABI prologue's fields, no LEB. */
  u16(value: number): this {
    this.ensure(2);
    this.buf[this.len++] = value & 0xff;
    this.buf[this.len++] = (value >>> 8) & 0xff;
    return this;
  }

  /** Fixed-width little-endian u32 — the record and node frame lengths (the byte identity law). */
  rawU32(value: number): this {
    const v = value >>> 0;
    this.ensure(4);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
    this.buf[this.len++] = (v >>> 16) & 0xff;
    this.buf[this.len++] = (v >>> 24) & 0xff;
    return this;
  }

  /** Fixed-width little-endian u64 — the type pool's structural hashes. */
  u64(value: bigint): this {
    this.ensure(8);
    let v = value & 0xffffffffffffffffn;
    for (let i = 0; i < 8; i++) {
      this.buf[this.len++] = Number(v & 0xffn);
      v >>= 8n;
    }
    return this;
  }

  raw(bytes: ArrayLike<number>): this {
    const n = bytes.length;
    this.ensure(n);
    // Typed-array sources (other writers' `bytes` views) copy in one `set`.
    if (bytes instanceof Uint8Array) {
      this.buf.set(bytes, this.len);
      this.len += n;
      return this;
    }
    for (let i = 0; i < n; i++) {
      this.buf[this.len++] = bytes[i]!;
    }
    return this;
  }

  /** Unsigned LEB128 (u32 range). */
  u32(value: number): this {
    let v = value >>> 0;
    this.ensure(5);
    for (;;) {
      let byte = v & 0x7f;
      v >>>= 7;
      if (v !== 0) byte |= 0x80;
      this.buf[this.len++] = byte;
      if (v === 0) break;
    }
    return this;
  }

  /** Signed LEB128 (s32 range). */
  s32(value: number): this {
    let v = value | 0;
    this.ensure(5);
    let more = true;
    while (more) {
      let byte = v & 0x7f;
      v >>= 7;
      const signBit = (byte & 0x40) !== 0;
      if ((v === 0 && !signBit) || (v === -1 && signBit)) {
        more = false;
      } else {
        byte |= 0x80;
      }
      this.buf[this.len++] = byte;
    }
    return this;
  }

  /**
   * A placeholder `i32.const` immediate in the fixed-width 5-byte padded
   * signed LEB128 form — the shape `patchS32` overwrites in place. It decodes
   * as 0, so a body holding unpatched placeholders is valid wasm; the emitter
   * patches every placeholder before assembling the module and asserts the
   * patch list is fully consumed.
   */
  constPlaceholder(): this {
    this.ensure(5);
    this.buf[this.len++] = 0x80;
    this.buf[this.len++] = 0x80;
    this.buf[this.len++] = 0x80;
    this.buf[this.len++] = 0x80;
    this.buf[this.len++] = 0x00;
    return this;
  }

  /** Signed LEB128 (s64 range, via BigInt). The value wraps to its signed
   * 64-bit reading first — the same law s32's `| 0` spells: a u64 word
   * (all ones) carries its two's-complement i64 const. */
  s64(value: bigint): this {
    let v = BigInt.asIntN(64, value);
    this.ensure(10);
    let more = true;
    while (more) {
      const byte = Number(v & 0x7fn);
      v >>= 7n;
      const signBit = (byte & 0x40) !== 0;
      if ((v === 0n && !signBit) || (v === -1n && signBit)) {
        more = false;
        this.buf[this.len++] = byte;
      } else {
        this.buf[this.len++] = byte | 0x80;
      }
    }
    return this;
  }

  f32(value: number): this {
    FLOAT_VIEW.setFloat32(0, value, true);
    this.ensure(4);
    for (let i = 0; i < 4; i++) {
      this.buf[this.len++] = FLOAT_VIEW.getUint8(i);
    }
    return this;
  }

  f64(value: number): this {
    FLOAT_VIEW.setFloat64(0, value, true);
    this.ensure(8);
    for (let i = 0; i < 8; i++) {
      this.buf[this.len++] = FLOAT_VIEW.getUint8(i);
    }
    return this;
  }

  /** Length-prefixed UTF-8 string. */
  name(str: string): this {
    const encoded = TEXT_ENCODER.encode(str);
    return this.u32(encoded.length).raw(encoded);
  }

  /** A section: id, size, payload. */
  section(id: SectionId, payload: ArrayLike<number>): this {
    return this.byte(id).u32(payload.length).raw(payload);
  }
}

export function encodeU32(value: number): Uint8Array {
  const writer = new ByteWriter();
  writer.u32(value);
  return writer.bytes;
}

export function encodeS32(value: number): Uint8Array {
  const writer = new ByteWriter();
  writer.s32(value);
  return writer.bytes;
}

export function encodeS64(value: bigint): Uint8Array {
  const writer = new ByteWriter();
  writer.s64(value);
  return writer.bytes;
}

export function encodeString(str: string): Uint8Array {
  const encoded = TEXT_ENCODER.encode(str);
  const writer = new ByteWriter(encoded.length + 8);
  return writer.u32(encoded.length).raw(encoded).bytes.slice();
}

export function encodeSection(id: SectionId, payload: ArrayLike<number>): Uint8Array {
  const writer = new ByteWriter();
  return writer.byte(id).u32(payload.length).raw(payload).bytes.slice();
}

/**
 * The locals declaration a function body starts with: runs of equal types
 * collapsed the way the section spells them (count + type byte per run).
 * The one locals encoder — the emitter (wasm/emit/*) and the boundary-adapter
 * bodies (wasm/abiwrappers.ts) all import it from here.
 */
export function encodeLocals(localTypes: number[]): Uint8Array {
  const writer = new ByteWriter();
  const runs: { count: number; type: number }[] = [];
  for (const type of localTypes) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.type === type) last.count += 1;
    else runs.push({ count: 1, type });
  }
  writer.u32(runs.length);
  for (const run of runs) writer.u32(run.count).byte(run.type);
  return writer.bytes;
}

/**
 * Emits a minimal valid Wasm module exporting `main() -> i32` returning `exitCode`.
 * Retained as a smoke-test scaffold for the binary encoder.
 */
export function emitMinimalModule(exitCode: number): Uint8Array {
  const typeSection = encodeSection(SectionId.Type, [
    ...encodeU32(1), // 1 type
    0x60, // func
    ...encodeU32(0), // 0 params
    ...encodeU32(1), // 1 result
    ValType.I32,
  ]);

  const funcSection = encodeSection(SectionId.Function, [
    ...encodeU32(1), // 1 function
    ...encodeU32(0), // type index 0
  ]);

  const exportSection = encodeSection(SectionId.Export, [
    ...encodeU32(1),
    ...encodeString("main"),
    ExportKind.Func,
    ...encodeU32(0),
  ]);

  const body = [
    ...encodeU32(0), // 0 locals
    0x41,
    ...encodeS32(exitCode), // i32.const exitCode
    0x0b, // end
  ];

  const codeSection = encodeSection(SectionId.Code, [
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
