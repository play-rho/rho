/**
 * The `rho_debug` custom section: decoded, and the decoding of the values a
 * stopped frame's shadow block carries.
 *
 * The instrumented build (`debug = "full"`) spells its step-hook layout in
 * a custom section named `rho_debug` — UTF-8 JSON describing the frame
 * shadow region (its absolute base), every frame (id, function name, block
 * base, spillable locals with their 8-byte slots, wasm widths and rho type
 * spellings) and every statement site (id, source span, the locals visible
 * there). This module is the reader side, browser-safe: it scans the wasm
 * byte array directly and decodes spilled slot values out of a memory
 * snapshot, so the DAP adapter and the playground debugger share one
 * decoder.
 */

/** One spillable local as the section spells it. */
export interface DebugSectionLocal {
  name: string;
  /** Byte offset of the local's 8-byte slot inside the frame's block. */
  slot: number;
  /** The wasm width the spill stores ("i32" | "i64" | "f32" | "f64"). */
  wasm: string;
  /** The rho type spelling the value decodes with ("string", "Array[i32]",
   * a struct name, ...). */
  type: string;
  /** For a boxed `let mut` capture: the field offset the value loads from. */
  cell?: number;
}

/** One statement site as the section spells it. */
export interface DebugSectionStep {
  stmt: number;
  start: number;
  end: number;
  locals: DebugSectionLocal[];
}

/** One frame as the section spells it. */
export interface DebugSectionFrame {
  id: number;
  name: string;
  /** Absolute linear-memory address of the frame's shadow block. */
  base: number;
  locals: DebugSectionLocal[];
  steps: DebugSectionStep[];
}

/** The whole section's shape (the emitter writes `v: 1`). */
export interface DebugSection {
  v: number;
  /** Absolute linear-memory address of the shadow region. */
  base: number;
  frames: DebugSectionFrame[];
}

/**
 * Read the `rho_debug` custom section out of compiled module bytes.
 * Undefined for every build without the step hook — the plain debug
 * build, every release build.
 */
export function readDebugSection(wasm: Uint8Array): DebugSection | undefined {
  const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  let i = 8; // past the magic and version
  const readU32 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = dv.getUint8(i++);
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if (!(byte & 0x80)) return result;
    }
  };
  while (i < wasm.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      // Custom: a length-prefixed name, then the payload.
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "rho_debug") {
        const payload = wasm.subarray(i + nameLen, end);
        try {
          return JSON.parse(new TextDecoder().decode(payload)) as DebugSection;
        } catch {
          return undefined;
        }
      }
    }
    i = end;
  }
  return undefined;
}

/**
 * Byte offset -> 1-based { line, column }, the position shape DAP spells.
 * A byte offset inside a multi-byte character still answers the character's
 * line and the column of the byte's character (rho sources are read
 * line-wise, so the approximation never misplaces a breakpoint line).
 */
export function offsetToPosition(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

/**
 * The 1-based line's [start, end) byte span, clamped to the source.
 */
export function lineSpan(source: string, line: number): { start: number; end: number } {
  const lines = source.split("\n");
  if (line < 1 || line > lines.length) return { start: source.length, end: source.length };
  let start = 0;
  for (let i = 0; i < line - 1; i++) start += lines[i]!.length + 1;
  return { start, end: start + lines[line - 1]!.length };
}

/**
 * Whether a statement site is the breakpoint candidate for the 1-based
 * line: the site's head starts on that line. The head decides — a
 * compound statement's span covers its whole body (a `while` runs to its
 * closing brace), and intersection would let the loop head claim every
 * body line's breakpoint, so a breakpoint arms the statement that begins
 * where the marker sits.
 */
export function stepCoversLine(step: DebugSectionStep, source: string, line: number): boolean {
  return offsetToPosition(source, step.start).line === line;
}

/**
 * One decoded local value, rendered the way the debugger's variables panel
 * spells it: scalars by value, strings as text, collections and composites
 * summarized by kind and length (the section carries no field layouts, so
 * a struct renders by name and an enum by its boxed address shape).
 */
export interface DecodedValue {
  /** The panel text: `42`, `"hi"`, `Array[i32] (len 3)`, `Point { ... }`. */
  display: string;
  /** True when the value is a plain scalar or string (no expansion). */
  leaf: boolean;
}

/**
 * Decode one spilled slot: `bytes` is the whole linear memory snapshot the
 * debuggee handed over (or the region around the slot), `frame` and
 * `local` locate the slot, `section` provides the region base. A slot the
 * frame never spilled at this stop reads as stale — the panel shows what
 * the section knows, `(not captured)` for a slot outside memory.
 */
export function decodeLocalValue(bytes: Uint8Array, local: DebugSectionLocal, frameBase: number): DecodedValue {
  const addr = frameBase + local.slot;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readable = addr >= 0 && addr + 8 <= bytes.byteLength;
  if (!readable) return { display: "(not captured)", leaf: true };
  const type = local.type;
  switch (local.wasm) {
    case "i32":
      if (type === "string") return decodeString(bytes, dv.getInt32(addr, true));
      if (type === "bool") return { display: dv.getInt32(addr, true) !== 0 ? "true" : "false", leaf: true };
      if (type === "char") {
        const code = dv.getInt32(addr, true);
        try {
          return { display: JSON.stringify(String.fromCodePoint(code)), leaf: true };
        } catch {
          return { display: String(code), leaf: true };
        }
      }
      if (isHeapType(type)) return { display: `${type} @${dv.getInt32(addr, true)}`, leaf: true };
      return { display: String(dv.getInt32(addr, true)), leaf: true };
    case "i64":
      return { display: `${dv.getBigInt64(addr, true)}i64`, leaf: true };
    case "f32":
      return { display: floatText(dv.getFloat32(addr, true), "f32"), leaf: true };
    case "f64":
      return { display: floatText(dv.getFloat64(addr, true), "f64"), leaf: true };
    default:
      return { display: `(${type})`, leaf: true };
  }
}

/** The rho string object's text: length at +12, UTF-8 bytes at +20. */
function decodeString(bytes: Uint8Array, ptr: number): DecodedValue {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ptr <= 0 || ptr + 20 > bytes.byteLength) return { display: "(not captured)", leaf: true };
  const len = dv.getUint32(ptr + 12, true);
  if (ptr + 20 + len > bytes.byteLength) return { display: "(corrupt string)", leaf: true };
  const text = new TextDecoder().decode(bytes.subarray(ptr + 20, ptr + 20 + len));
  return { display: JSON.stringify(text), leaf: true };
}

/** The heap-typed spellings the decoder summarizes instead of dereferencing. */
function isHeapType(type: string): boolean {
  return (
    type.startsWith("Array[") ||
    type.startsWith("Map[") ||
    type.startsWith("Set[") ||
    type === "Bytes" ||
    type.startsWith("weak[") ||
    type.startsWith("dyn ") ||
    type.startsWith("() ->") ||
    type.startsWith("(") ||
    // A heap struct or boxed enum: spelled bare.
    /^[A-Z]/.test(type)
  );
}

/** The float text the panel spells: shortest round-trip, `f32` widened. */
function floatText(value: number, width: "f32" | "f64"): string {
  if (Number.isNaN(value)) return width === "f32" ? "NaN.f32" : "NaN";
  if (value === Number.POSITIVE_INFINITY) return width === "f32" ? "inf.f32" : "inf";
  if (value === Number.NEGATIVE_INFINITY) return width === "f32" ? "-inf.f32" : "-inf";
  const text = String(value);
  return width === "f32" ? `${text}.f32` : text;
}
