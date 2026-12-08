/**
 * Minimal WebAssembly binary encoding primitives (LEB128 + sections).
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */

export const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;
export const WASM_VERSION = [0x01, 0x00, 0x00, 0x00] as const;

export const enum ValType {
  I32 = 0x7f,
  I64 = 0x7e,
  F32 = 0x7d,
  F64 = 0x7c,
}

export const enum SectionId {
  Type = 1,
  Function = 3,
  Memory = 5,
  Export = 7,
  Code = 10,
}

export const enum ExportKind {
  Func = 0x00,
  Memory = 0x02,
}

export function encodeU32(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

export function encodeS32(value: number): number[] {
  const out: number[] = [];
  let v = value | 0;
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
    out.push(byte);
  }
  return out;
}

export function encodeString(str: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(str));
  return [...encodeU32(bytes.length), ...bytes];
}

export function encodeSection(id: SectionId, payload: number[]): number[] {
  return [id, ...encodeU32(payload.length), ...payload];
}

/**
 * Emits a minimal valid Wasm module exporting `main() -> i32` returning `exitCode`.
 * Used as the initial smoke scaffold before the full lexer/parser/IR pipeline lands.
 */
export function emitMinimalModule(exitCode: number): Uint8Array {
  const typeSection = encodeSection(SectionId.Type, [
    ...encodeU32(1), // 1 type
    0x60,            // func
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
    0x41, ...encodeS32(exitCode), // i32.const exitCode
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
