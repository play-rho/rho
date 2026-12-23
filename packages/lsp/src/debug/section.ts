/**
 * The `rho_debug` custom section: decoded, and the decoding of the values a
 * stopped frame's shadow block carries.
 *
 * The instrumented build (`debug = "full"`) spells its step-hook layout in
 * a custom section named `rho_debug` — a BINARY payload (version 2; the
 * emitter's format comment in packages/compiler/src/wasm/emit.ts is the
 * law) describing the frame shadow region (its absolute base), the frames
 * of the functions the build KEPT (id, function name, block offset), each
 * frame's spillable locals RECORDED ONCE with the live ranges that name
 * them (8-byte slots, wasm widths, rho type spellings — all strings riding
 * one shared table), and every statement site (id, source span). This
 * module is the reader side, browser-safe: it scans the wasm byte array
 * directly, expands the live ranges back into the per-step locals lists the
 * spill wrote, and decodes spilled slot values out of a memory snapshot,
 * so the DAP adapter and the playground debugger share one decoder.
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
  /** The locals whose live ranges cover this site — expanded from the
   * section's per-local ranges, the set the spill wrote. */
  locals: DebugSectionLocal[];
}

/** One frame as the section spells it. */
export interface DebugSectionFrame {
  id: number;
  name: string;
  /** Absolute linear-memory address of the frame's shadow block. */
  base: number;
  /** The frame's spillable locals, each recorded once. */
  locals: DebugSectionLocal[];
  steps: DebugSectionStep[];
}

/** The whole section's shape (the emitter writes `v: 2`). */
export interface DebugSection {
  v: number;
  /** Absolute linear-memory address of the shadow region. */
  base: number;
  frames: DebugSectionFrame[];
  /** The coverage build's statement map when the build instrumented for
   * coverage: the counter region's absolute base and slot i's source span
   * as `[start, end]` — the same values `EmitReport.coverage` carries. */
  cov?: { base: number; stmts: [number, number][] };
}

/**
 * Read the `rho_debug` custom section out of compiled module bytes.
 * Undefined for every build without the step hook — the plain debug
 * build, every release build — and for a payload this decoder cannot
 * read (an unknown version, a truncated or inconsistent table).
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
        return decodePayload(wasm.subarray(i + nameLen, end));
      }
    }
    i = end;
  }
  return undefined;
}

/** The wasm widths the spill stores, by the section's byte code. */
const WASM_WIDTHS = ["i32", "i64", "f32", "f64"] as const;

/**
 * The binary payload's decoder: a cursor over LEB128 integers with bounds
 * checks at every read — any inconsistency (an unknown version, an index
 * past the table or the step list, bytes past the payload) answers
 * undefined, the shape the DAP adapter and the session already treat as
 * "no debug tables".
 */
function decodePayload(payload: Uint8Array): DebugSection | undefined {
  try {
    let p = 0;
    const u32 = (): number => {
      let result = 0;
      let shift = 0;
      for (;;) {
        if (p >= payload.length) throw new RangeError("truncated");
        const byte = payload[p++]!;
        result |= (byte & 0x7f) << shift;
        shift += 7;
        if (!(byte & 0x80)) return result >>> 0;
      }
    };
    const s32 = (): number => {
      let result = 0;
      let shift = 0;
      for (;;) {
        if (p >= payload.length) throw new RangeError("truncated");
        const byte = payload[p++]!;
        result |= (byte & 0x7f) << shift;
        shift += 7;
        if (!(byte & 0x80)) {
          if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
          return result;
        }
      }
    };
    const byte = (): number => {
      if (p >= payload.length) throw new RangeError("truncated");
      return payload[p++]!;
    };
    if (u32() !== 2) throw new RangeError("unknown version");
    const text = new TextDecoder();
    const strings: string[] = [];
    const stringCount = u32();
    for (let k = 0; k < stringCount; k++) {
      const len = u32();
      if (p + len > payload.length) throw new RangeError("string past the payload");
      strings.push(text.decode(payload.subarray(p, p + len)));
      p += len;
    }
    const at = (idx: number): string => {
      if (idx < 0 || idx >= strings.length) throw new RangeError("string index past the table");
      return strings[idx]!;
    };
    const regionBase = s32();
    let cov: DebugSection["cov"] = undefined;
    if (byte() === 1) {
      const base = u32();
      const stmts: [number, number][] = [];
      const stmtCount = u32();
      for (let k = 0; k < stmtCount; k++) stmts.push([u32(), u32()]);
      cov = { base, stmts };
    }
    const frames: DebugSectionFrame[] = [];
    const frameCount = u32();
    for (let fi = 0; fi < frameCount; fi++) {
      const id = u32();
      const nameIdx = u32();
      const blockBase = u32();
      const locals: DebugSectionLocal[] = [];
      const ranges: { first: number; count: number }[][] = [];
      const localCount = u32();
      for (let li = 0; li < localCount; li++) {
        const name = at(u32());
        const slot = u32();
        const width = byte();
        if (width >= WASM_WIDTHS.length) throw new RangeError("unknown wasm width");
        const type = at(u32());
        const cell = byte() === 1 ? u32() : undefined;
        const rs: { first: number; count: number }[] = [];
        const rangeCount = u32();
        for (let ri = 0; ri < rangeCount; ri++) rs.push({ first: u32(), count: u32() });
        locals.push({ name, slot, wasm: WASM_WIDTHS[width]!, type, ...(cell !== undefined ? { cell } : {}) });
        ranges.push(rs);
      }
      const steps: DebugSectionStep[] = [];
      const stepCount = u32();
      for (let si = 0; si < stepCount; si++) {
        steps.push({ stmt: u32(), start: u32(), end: u32(), locals: [] });
      }
      // The live ranges expand back into the per-step locals lists — the
      // set each stop's spill wrote, in the frame's local order.
      for (let li = 0; li < locals.length; li++) {
        for (const r of ranges[li]!) {
          for (let si = r.first; si < r.first + r.count; si++) {
            if (si < 0 || si >= steps.length) throw new RangeError("live range past the step list");
            steps[si]!.locals.push(locals[li]!);
          }
        }
      }
      frames.push({ id, name: at(nameIdx), base: regionBase + blockBase, locals, steps });
    }
    if (p !== payload.length) throw new RangeError("trailing bytes");
    return { v: 2, base: regionBase, frames, ...(cov !== undefined ? { cov } : {}) };
  } catch {
    return undefined;
  }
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

/** The rho string object's TEXT: length at +12, UTF-8 bytes at +24 (the
 * header carries the side-index slot at +20). Undefined past readable
 * memory or a corrupt length. */
function decodeStringText(bytes: Uint8Array, ptr: number): string | undefined {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ptr <= 0 || ptr + 24 > bytes.byteLength) return undefined;
  const len = dv.getUint32(ptr + 12, true);
  if (ptr + 24 + len > bytes.byteLength) return undefined;
  return new TextDecoder().decode(bytes.subarray(ptr + 24, ptr + 24 + len));
}

/** The panel display of a string slot: the text JSON-quoted. */
function decodeString(bytes: Uint8Array, ptr: number): DecodedValue {
  const text = decodeStringText(bytes, ptr);
  return text !== undefined
    ? { display: JSON.stringify(text), leaf: true }
    : { display: "(not captured)", leaf: true };
}

/**
 * The raw comparable value of one spilled slot — the form the conditional
 * breakpoints' predicate engine compares literals against. A number for
 * the numeric scalars (a char's codepoint included, an i64 widened), a
 * boolean for `bool`, the string TEXT (unquoted) for a string slot.
 * Undefined for everything the engine must not guess about: a heap-typed
 * slot (a struct, a collection, a fn) and a slot the frame never spilled
 * into readable memory — a condition over one refuses, it never silently
 * compares garbage.
 */
export function decodeLocalScalar(bytes: Uint8Array, local: DebugSectionLocal, frameBase: number): number | string | boolean | undefined {
  const addr = frameBase + local.slot;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (addr < 0 || addr + 8 > bytes.byteLength) return undefined;
  const type = local.type;
  switch (local.wasm) {
    case "i32":
      if (type === "string") return decodeStringText(bytes, dv.getInt32(addr, true));
      if (type === "bool") return dv.getInt32(addr, true) !== 0;
      if (type === "char") return dv.getInt32(addr, true);
      if (isHeapType(type)) return undefined;
      return dv.getInt32(addr, true);
    case "i64":
      return Number(dv.getBigInt64(addr, true));
    case "f32":
      return dv.getFloat32(addr, true);
    case "f64":
      return dv.getFloat64(addr, true);
    default:
      return undefined;
  }
}

/**
 * The little-endian bytes one scalar value encodes into, sized to the
 * slot's wasm width — the write a `setVariable` lands in linear memory.
 * Only the scalars the debugger can spell back (the same set
 * `decodeLocalScalar` compares) accept a write; a heap-typed slot answers
 * undefined, the caller's refusal.
 */
export function encodeScalarBytes(local: DebugSectionLocal, value: number | bigint | boolean): Uint8Array | undefined {
  const out = new Uint8Array(8);
  const dv = new DataView(out.buffer);
  switch (local.wasm) {
    case "i32":
      if (typeof value === "boolean") dv.setInt32(0, value ? 1 : 0, true);
      else if (typeof value === "number") dv.setInt32(0, value | 0, true);
      else return undefined;
      return out;
    case "i64":
      if (typeof value === "bigint") dv.setBigInt64(0, value, true);
      else if (typeof value === "number") dv.setBigInt64(0, BigInt(Math.trunc(value)), true);
      else return undefined;
      return out;
    case "f32":
      if (typeof value === "number") dv.setFloat32(0, value, true);
      else return undefined;
      return out;
    case "f64":
      if (typeof value === "number") dv.setFloat64(0, value, true);
      else return undefined;
      return out;
    default:
      return undefined;
  }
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
