/**
 * The `rho_abi` custom section's reader: the metadata block every compiled
 * module carries — the format version, the compiler version, and one entry
 * per export with its scalar signature in rho's own spellings (a `byte`
 * parameter reads back as "byte", not the wasm i32 it rides).
 *
 * The layout this implements (version 1, as the emitter writes it in
 * wasm/emit.ts and `tools/reliability.test.mjs` parses it by hand): a u32
 * format version, the compiler version string (u32 byte length + bytes),
 * then a u32 export count and, per export, the name, a kind byte (0 fn,
 * 2 memory), the parameter type names (u32 count + that many strings), a
 * has-result byte, and the result type name when it is set.
 *
 * The section walk mirrors `readRhoAbiVersion`'s (which stays a version-only
 * fast path for `instantiateRho`), but every read is bounds-checked and the
 * reader never throws: a module without the section, with a truncated or
 * otherwise malformed one, or naming a format version this reader does not
 * implement comes back as undefined. `readRhoAbiVersion` reports such a
 * module's version either way, and `instantiateRho` refuses a mismatched
 * one loudly.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { RHO_ABI_VERSION } from "./host.js";

/** One export the `rho_abi` section records, with its scalar signature. */
export interface RhoAbiExport {
  /** The wasm export's name. */
  name: string;
  /** `"fn"` for functions, `"memory"` for the module's linear memory. */
  kind: "fn" | "memory";
  /** The parameters' rho type names, in order (`"i32"`, `"byte"`, ...). */
  params: string[];
  /** The result's rho type name; absent for a unit result. */
  result?: string;
}

/** What a module's `rho_abi` section says, decoded. */
export interface RhoAbi {
  /** The section's format version (`RHO_ABI_VERSION` for anything this reads). */
  version: number;
  /** The compiler version string the module was built with (may be empty). */
  compilerVersion: string;
  /** One entry per export, in the export section's order. */
  exports: RhoAbiExport[];
}

/**
 * The boundary scalar row of the value-mapping table (todo.md §2.1): a rho
 * boundary type name → the TypeScript type a generated declaration spells it
 * with. `i32`, `f32`, `f64` and `byte` are numbers, `i64` is exact as
 * `bigint`, `bool` is `boolean`, and the unit type — which never appears as
 * a recorded result, the section simply omits it — maps to `void` where a
 * declaration needs a return type. Anything else (`string`, a struct, an
 * array, ...) is outside the boundary set and has no row yet.
 */
export const RHO_SCALAR_TS_TYPES: Readonly<Record<string, string>> = {
  i32: "number",
  f32: "number",
  f64: "number",
  byte: "number",
  i64: "bigint",
  bool: "boolean",
  unit: "void",
};

/** Export kind bytes, as the wasm export section spells them. */
const KIND_FN = 0x00;
const KIND_MEMORY = 0x02;

/**
 * Decode a compiled module's `rho_abi` section, or return undefined when
 * there is nothing readable: no such custom section, any overrun or bad
 * byte in one (truncated payload, an unknown kind, trailing bytes after the
 * last export), or a format version other than `RHO_ABI_VERSION`, whose
 * layout would be guessed at. Custom sections other than `rho_abi` are
 * stepped over; where several name themselves `rho_abi`, the first decides.
 */
export function readRhoAbi(wasm: Uint8Array): RhoAbi | undefined {
  // Every helper below abandons the parse on the first surprise; the walk's
  // own signal stays internal, and the caller only ever sees undefined.
  class AbiOverrun extends Error {}
  let p = 8; // the fixed magic + version header, as readRhoAbiVersion walks it

  const readByte = (): number => {
    if (p >= wasm.length) throw new AbiOverrun();
    return wasm[p++]!;
  };

  const readU32 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = readByte();
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) return result;
    }
  };

  const readName = (): string => {
    const len = readU32();
    if (p + len > wasm.length) throw new AbiOverrun();
    let text = "";
    for (let i = 0; i < len; i++) text += String.fromCharCode(wasm[p++]!);
    return text;
  };

  try {
    while (p < wasm.length) {
      const id = readByte();
      const size = readU32();
      const bodyEnd = p + size;
      // A section body must fit in the module; anything else is a malformed
      // binary (this also rules out a corrupt size rewinding the cursor).
      if (bodyEnd > wasm.length) return undefined;
      if (id === 0) {
        // readName consumes the length prefix and the name bytes, leaving
        // the cursor at the payload — where parsePayload wants it — or, on
        // a mismatch, where bodyEnd picks the walk back up.
        if (readName() === "rho_abi") {
          return parsePayload(bodyEnd);
        }
      }
      p = bodyEnd;
    }
    return undefined;
  } catch {
    return undefined;
  }

  /** Decode the `rho_abi` payload spanning [p, end); `p` is the closure's cursor. */
  function parsePayload(end: number): RhoAbi {
    const version = readU32();
    // The layout below is version 1's; a different version is not guessed at.
    if (version !== RHO_ABI_VERSION) throw new AbiOverrun();
    const compilerVersion = readName();
    const count = readU32();
    const exports: RhoAbiExport[] = [];
    for (let k = 0; k < count; k++) {
      const name = readName();
      const kindByte = readByte();
      if (kindByte !== KIND_FN && kindByte !== KIND_MEMORY) throw new AbiOverrun();
      const paramCount = readU32();
      const params: string[] = [];
      for (let i = 0; i < paramCount; i++) params.push(readName());
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) throw new AbiOverrun();
      const result = hasResult === 1 ? readName() : undefined;
      exports.push({
        name,
        kind: kindByte === KIND_MEMORY ? "memory" : "fn",
        params,
        ...(result !== undefined ? { result } : {}),
      });
    }
    // The emitter ends the payload at the last export; trailing bytes mean
    // the section is not the one this reader implements.
    if (p !== end) throw new AbiOverrun();
    return { version, compilerVersion, exports };
  }
}
