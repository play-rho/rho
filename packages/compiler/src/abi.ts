/**
 * The `rho_abi` custom section's reader: the metadata block every compiled
 * module carries — the format version, the compiler version, and one entry
 * per export with its boundary signature in rho's own terms (an i32 parameter
 * reads back as the scalar `"i32"`, a string parameter as the rich
 * `"string"`, not the pair of wasm i32s it rides).
 *
 * The layout this implements (version 4, as the emitter writes it in
 * wasm/emit.ts and `tools/reliability.test.mjs` parses it by hand): a u32
 * format version, the compiler version string (u32 byte length + bytes),
 * then a u32 export count and, per export, the name, an export-kind byte
 * (0 fn, 2 memory), a u32 parameter count with one value per parameter, and
 * a has-result byte with the result value when it is set; then a u32 import
 * count and, per import, the module name, the field name, the parameter
 * values and the optional result — the boundary signatures of the module's
 * reachable `extern` declarations, so a binding generator types the host
 * functions the module expects. A VALUE encodes as one kind byte — 0 scalar
 * (the rho prim name follows as a string), 1 string, 2 bytes, 3 array-byte.
 * Version 1 recorded bare scalar names; version 2 extended the value
 * encoding to the rich boundary kinds; version 4 added the import table
 * (3 was the byte-packed Array[byte] law, no layout change). A reader that
 * only implements an earlier version refuses a later section loudly rather
 * than guessing.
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
import type { RhoType } from "./types.js";

/**
 * The boundary value kinds the `rho_abi` section records, with the one-byte
 * codes the payload spells them in. `scalar` is a wasm-native value whose rho
 * prim name rides the payload; `string`, `bytes` and `array-byte` are the
 * heap-backed kinds that cross the boundary as a pointer/length pair with the
 * `rho_abi_alloc`/`rho_abi_free` ownership contract (see wasm/emit.ts).
 */
export const ABI_VALUE_KIND_CODES = {
  scalar: 0,
  string: 1,
  bytes: 2,
  "array-byte": 3,
} as const;

/** One boundary value kind, by its section spelling. */
export type RhoAbiValueKind = keyof typeof ABI_VALUE_KIND_CODES;

/** One value in an export's boundary signature, as the section records it. */
export interface RhoAbiValueType {
  /** The value kind: a scalar, a string, a Bytes buffer or an Array[byte]. */
  kind: RhoAbiValueKind;
  /** For `kind: "scalar"`, the rho prim name (`"i32"`, `"byte"`, ...). */
  name?: string;
}

/** One export the `rho_abi` section records, with its boundary signature. */
export interface RhoAbiExport {
  /** The wasm export's name. */
  name: string;
  /** `"fn"` for functions, `"memory"` for the module's linear memory. */
  kind: "fn" | "memory";
  /** The parameters' boundary values, in order. */
  params: RhoAbiValueType[];
  /** The result's boundary value; absent for a unit result. */
  result?: RhoAbiValueType;
}

/**
 * One import the `rho_abi` section records: a reachable `extern` declaration
 * with its boundary signature — the mirror image of `RhoAbiExport`'s fn shape,
 * keyed by the (module, field) pair the wasm import section carries. The
 * compiler's own plumbing imports (the WASI shims, the `rho.oom` hook) are
 * never recorded: they are the runtime's, not the source program's surface.
 */
export interface RhoAbiImport {
  /** The wasm import's module name, as the `extern` declaration wrote it. */
  module: string;
  /** The wasm import's field name (an imported module's is qualified). */
  name: string;
  /** The parameters' boundary values, in order. */
  params: RhoAbiValueType[];
  /** The result's boundary value; absent for a unit result. */
  result?: RhoAbiValueType;
}

/** What a module's `rho_abi` section says, decoded. */
export interface RhoAbi {
  /** The section's format version (`RHO_ABI_VERSION` for anything this reads). */
  version: number;
  /** The compiler version string the module was built with (may be empty). */
  compilerVersion: string;
  /** One entry per export, in the export section's order. */
  exports: RhoAbiExport[];
  /**
   * One entry per reachable `extern` declaration, in declaration order
   * (version 4's import table; always present in what this reader returns,
   * empty for a module that declares no extern).
   */
  imports: RhoAbiImport[];
}

/**
 * The boundary scalar row of the value-mapping table (todo.md §2.1): a rho
 * boundary scalar name → the TypeScript type a generated declaration spells
 * it with. `i32`, `f32`, `f64`, `byte` and `char` are numbers — a `char` is
 * its Unicode scalar value by default, with a per-export configuration
 * mapping it to a one-character string where the glue flavor applies it —
 * `i64` is exact as `bigint`, `bool` is `boolean`, and the unit type — which
 * never appears as a recorded result, the section simply omits it — maps to
 * `void` where a declaration needs a return type. The rich kinds (`string`,
 * `bytes`, `array-byte`) have their own row in `RHO_RICH_TS_TYPES`; anything
 * else (a struct, a wider array, a map, ...) is outside the boundary set and
 * has no row.
 */
export const RHO_SCALAR_TS_TYPES: Readonly<Record<string, string>> = {
  i32: "number",
  f32: "number",
  f64: "number",
  byte: "number",
  char: "number",
  i64: "bigint",
  bool: "boolean",
  unit: "void",
};

/**
 * The rich kinds' TypeScript row: a `string` boundary value is a JS string
 * (UTF-8 at the boundary, decoded leniently — see the generated glue's
 * header), and both buffer kinds are byte views. The glue copies results out
 * of linear memory before releasing them, so a plain `Uint8Array` (never a
 * memory-backed view) is the honest type.
 */
export const RHO_RICH_TS_TYPES: Readonly<Record<Exclude<RhoAbiValueKind, "scalar">, string>> = {
  string: "string",
  bytes: "Uint8Array",
  "array-byte": "Uint8Array",
};

/**
 * The TypeScript type a boundary value spells with in a declaration, or
 * undefined when the value is outside the boundary table. With the
 * `"glue-import"` flavor — the generated ES-module glue's IMPORT side — a
 * rich result additionally spells `| null`: the host may answer
 * `null`/`undefined` to report allocation failure (the glue's wrapper crosses
 * it as 0 and the call traps with the kind-6 record), and the declarations
 * must name that one legal null. Parameters never take the union: a rich
 * parameter is borrowed for the call only, never null — so the flavor only
 * changes results, and scalars spell exactly as the plain flavor does (a
 * rich scalar's own `| null` law does not exist).
 */
export function rhoValueTsType(value: RhoAbiValueType, flavor?: "glue-import"): string | undefined {
  const base =
    value.kind === "scalar" ? RHO_SCALAR_TS_TYPES[value.name ?? ""] : RHO_RICH_TS_TYPES[value.kind];
  if (base === undefined) return undefined;
  if (flavor === "glue-import" && value.kind !== "scalar") return `${base} | null`;
  return base;
}

/**
 * The boundary value a rho type maps to when it may cross the wasm boundary
 * of this milestone, or undefined when it may not. Scalars — `char` included,
 * riding the wasm i32 its code point occupies and read back by its own name,
 * the same way `byte` and `bool` are — and `string` cross as parameters and
 * results; `Bytes` and `Array[byte]` (whose object layout matches `Bytes`:
 * 24-byte object, len at +12, cap at +16, indirect data pointer at +20 — see
 * ir.ts) cross the same way. Structs, wider arrays, maps and sets stay
 * outside: no mapping layer exists for them yet. This ONE table is the whole
 * boundary value set — the checker's export and extern signature rules, the
 * emitter's rich-boundary detection and the section writer all read it, so
 * the two crossing surfaces can never drift apart. A `char` needs no section
 * format change — it rides the existing scalar encoding (kind byte plus prim
 * name), and a reader that predates `char` skips such an export rather than
 * misreading it.
 */
export function boundaryAbiValue(type: RhoType): RhoAbiValueType | undefined {
  if (type.kind === "prim") {
    if (RHO_SCALAR_TS_TYPES[type.name] !== undefined && type.name !== "unit") {
      return { kind: "scalar", name: type.name };
    }
    if (type.name === "string") return { kind: "string" };
    return undefined;
  }
  if (type.kind === "bytes") return { kind: "bytes" };
  if (type.kind === "array" && type.elem.kind === "prim" && type.elem.name === "byte") {
    return { kind: "array-byte" };
  }
  return undefined;
}

/** Export kind bytes, as the wasm export section spells them. */
const KIND_FN = 0x00;
const KIND_MEMORY = 0x02;

/** The value-kind codes back to their names, indexed by the byte itself. */
const KIND_BY_CODE: (RhoAbiValueKind | undefined)[] = [];
for (const [kind, code] of Object.entries(ABI_VALUE_KIND_CODES) as [RhoAbiValueKind, number][]) {
  KIND_BY_CODE[code] = kind;
}

/**
 * Decode a compiled module's `rho_abi` section, or return undefined when
 * there is nothing readable: no such custom section, any overrun or bad byte
 * in one (truncated payload, an unknown kind, trailing bytes after the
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

  /** Decode one boundary value: a kind byte, plus the scalar's name. */
  const readValue = (): RhoAbiValueType => {
    const kind = KIND_BY_CODE[readByte()];
    if (kind === undefined) throw new AbiOverrun();
    if (kind !== "scalar") return { kind };
    return { kind, name: readName() };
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
    // The layout below is version 4's; a different version is not guessed at.
    if (version !== RHO_ABI_VERSION) throw new AbiOverrun();
    const compilerVersion = readName();
    const count = readU32();
    const exports: RhoAbiExport[] = [];
    for (let k = 0; k < count; k++) {
      const name = readName();
      const kindByte = readByte();
      if (kindByte !== KIND_FN && kindByte !== KIND_MEMORY) throw new AbiOverrun();
      const paramCount = readU32();
      const params: RhoAbiValueType[] = [];
      for (let i = 0; i < paramCount; i++) params.push(readValue());
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) throw new AbiOverrun();
      const result = hasResult === 1 ? readValue() : undefined;
      exports.push({
        name,
        kind: kindByte === KIND_MEMORY ? "memory" : "fn",
        params,
        ...(result !== undefined ? { result } : {}),
      });
    }
    // Version 4's import table: the boundary signatures of the module's
    // reachable `extern` declarations, keyed by the (module, field) pair.
    const importCount = readU32();
    const imports: RhoAbiImport[] = [];
    for (let k = 0; k < importCount; k++) {
      const impModule = readName();
      const impName = readName();
      const paramCount = readU32();
      const params: RhoAbiValueType[] = [];
      for (let i = 0; i < paramCount; i++) params.push(readValue());
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) throw new AbiOverrun();
      const result = hasResult === 1 ? readValue() : undefined;
      imports.push({
        module: impModule,
        name: impName,
        params,
        ...(result !== undefined ? { result } : {}),
      });
    }
    // The emitter ends the payload at the last import; trailing bytes mean
    // the section is not the one this reader implements.
    if (p !== end) throw new AbiOverrun();
    return { version, compilerVersion, exports, imports };
  }
}
