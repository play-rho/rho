/**
 * The `rho_abi` custom section's reader: the metadata block every compiled
 * module carries — the format version, the compiler version, and one entry
 * per export with its boundary signature in rho's own terms (an i32 parameter
 * reads back as the scalar `"i32"`, a string parameter as the rich
 * `"string"`, not the pair of wasm i32s it rides).
 *
 * The layout this implements (ABI v6 — as the emitter writes it in
 * wasm/emit.ts and `tools/reliability.test.mjs` parses it by hand): a u32
 * format version, the compiler version string (u32 byte length + bytes),
 * the module's wasm feature set (v5: a u32 count and that many names), the
 * module's capability set (v6: a u32 count and that many names — the tiers
 * plus the built-in host groups, capabilities.ts carries the vocabulary),
 * then a u32 export count and, per export, the name, an export-kind byte
 * (0 fn, 2 memory), a u32 parameter count with one VALUE per parameter
 * followed by the parameter's SOURCE NAME (a v2 addition — the rho source's
 * parameter identifier, empty when the producer has none, so generated
 * declarations spell `add(a, b)` instead of a positional `arg0`), and
 * a has-result byte with the result value when it is set; then a u32 import
 * count and, per import, the module name, the field name, the parameter
 * values each with its source name, and the optional result — the boundary
 * signatures of the module's
 * reachable `extern` declarations, so a binding generator types the host
 * functions the module expects. A VALUE encodes as one kind byte — 0 scalar
 * (the rho prim name follows as a string), 1 string, 2 bytes, 3 array-byte,
 * 8..13 the typed scalar arrays (`Array[i32]`, `Array[i64]`, `Array[f32]`,
 * `Array[f64]`, `Array[bool]`, `Array[char]` — the element type IS the kind,
 * so no payload rides along; the alloc protocol derives the object's slot
 * width and runtime type tag from the code, see wasm/abiwrappers.ts),
 * and the composite kinds, each spelling its own shape so a
 * host builds and reads the module's heap objects without re-implementing
 * the layout rules: 4 struct (the name, then [u32 size][u32 type tag][u32
 * field count], then per field the field name, its absolute byte offset from
 * the object start, and the field's VALUE — offsets recorded, never
 * recomputed); 5 enum (the name, then [u32 size][u32 type tag][u32 variant
 * count], then per variant the name, a u32 payload count, and per payload an
 * absolute offset plus its VALUE; the variant's tag is its declaration
 * index, packed into the type-tag word's high half — the +8 word reads
 * `tag | (variant << 16)` — and payload slots begin at +12); 6 option
 * ([u32 size][u32 type tag][u32 Some-slot offset] and the inner VALUE — None
 * is variant 1 packed into the tag word's high half); 7 result ([u32 size]
 * [u32 type tag][u32 Ok-slot offset][u32 Err-slot offset] and the ok then
 * the err VALUE — Ok is variant 0, Err is variant 1). Each EXPORT parameter
 * carries, after its source name, a v4 has-default byte and — when set — the
 * trailing default's folded constant VALUE (a row kind byte: 0 scalar, the
 * prim name then the value in its own width; 1 string, length-prefixed
 * UTF-8): the declaration generators spell the parameter optional
 * (`width?: number`) and the generated glue fills an omitted JS argument
 * with this exact value, the same constant the rho source's call sites
 * inline. The import table carries no default bytes (an extern refuses
 * defaults). The struct/enum names
 * are the declared
 * names, so a declaration generator spells a named interface/union without
 * re-deriving one. The layout was numbered 1..5 while the language was in
 * development, renumbered to 1 as the first published ABI, version 2
 * added the parameter names (v1 carried kinds only, so a v1 module's
 * declarations cannot be spelled with source names), version 3 recorded
 * the Option/Result slot offsets (the packed variant makes the slot
 * width-dependent), version 4 added the export parameters' trailing
 * defaults, and version 5 added the module's WASM FEATURE set — a u32 count
 * and that many names right after the compiler version string, before the
 * export table: the optional wasm tiers the module's code needs, so a host
 * probes each with `WebAssembly.validate` over a tiny probe module before
 * instantiating and refuses naming the missing ones (see features.ts);
 * version 6 added the module's CAPABILITY set right after the feature list —
 * a u32 count and that many names, the feature list's tiers plus the
 * built-in host groups among the import table's namespaces, in canonical
 * order (see capabilities.ts) — the self-describing "what runs where" list
 * `rho doc --capabilities` and the capability page read; version 7 added
 * the EXPORTED-TYPE table at the payload's end — a u32 count and that many
 * composite shape records, one per `#[export]`-annotated struct or enum of
 * the module (the `#[export]` host-surface law, todo item 51's phase b), so
 * JavaScript can construct a type even when no export's signature mentions
 * it; a reader that only
 * implements an earlier version refuses a later section loudly rather than
 * guessing, and this reader refuses a v1 section the same way. Version 9
 * appended the BUILD IDENTITY — one string at the payload's end, after the
 * core version pair: the build's `EmitOptions.buildId` (a literal, the
 * content digest over source and defines, the module-hash digest over the
 * module's pre-section bytes; empty when the build names none), the
 * identity field the glue reports, the capability page shows and `rho run
 * --build-info` prints.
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
import type { ParamDefault, RhoType } from "./types.js";

/**
 * The boundary value kinds the `rho_abi` section records, with the one-byte
 * codes the payload spells them in. `scalar` is a wasm-native value whose rho
 * prim name rides the payload; `string`, `bytes` and `array-byte` are the
 * heap-backed kinds that cross the boundary as a pointer/length pair with the
 * `rho_abi_alloc`/`rho_abi_free` ownership contract (see wasm/emit.ts);
 * `struct`, `enum`, `option` and `result` are the composite
 * kinds — heap objects like the buffer kinds, one pointer at the wasm level,
 * whose section payload spells the shape (fields/variants/inner values with
 * their absolute offsets) a host needs to build and read them through the
 * `rho_abi_alloc_obj`/`rho_abi_free` pair. The typed scalar arrays 8..13
 * (`array-i32` .. `array-char`) are heap-backed kinds on the same
 * pointer/length contract as the byte kinds: the element type rides the
 * code, the payload carries nothing, and the alloc protocol derives the
 * object's slot width and runtime type tag from it (see wasm/abiwrappers.ts).
 */
export const ABI_VALUE_KIND_CODES = {
  scalar: 0,
  string: 1,
  bytes: 2,
  "array-byte": 3,
  struct: 4,
  enum: 5,
  option: 6,
  result: 7,
  "array-i32": 8,
  "array-i64": 9,
  "array-f32": 10,
  "array-f64": 11,
  "array-bool": 12,
  "array-char": 13,
} as const;

/** One boundary value kind, by its section spelling. */
export type RhoAbiValueKind = keyof typeof ABI_VALUE_KIND_CODES;

/** One field of a `struct` boundary value, as the section records it. */
export interface RhoAbiStructField {
  /** The field's name, as the struct declares it. */
  name: string;
  /** The field's absolute byte offset from the object start (fields begin at +12). */
  offset: number;
  /** The field's boundary value (scalars ride inline; heap kinds ride a pointer). */
  value: RhoAbiValueType;
}

/** One variant of an `enum` boundary value, as the section records it. */
export interface RhoAbiEnumVariant {
  /** The variant's name, as the enum declares it. */
  name: string;
  /**
   * The payload slots, in declaration order, each with its absolute byte
   * offset from the object start (slots begin at +12; the variant itself
   * rides the type-tag word's high half — the +8 word reads
   * `tag | (variant << 16)`). Empty for a payload-less variant.
   */
  payloads: { offset: number; value: RhoAbiValueType }[];
}

/** One value in an export's boundary signature, as the section records it. */
export type RhoAbiValueType =
  | {
      /** A wasm-native scalar. */
      kind: "scalar";
      /** The rho prim name (`"i32"`, `"byte"`, ...). */
      name?: string;
    }
  | { kind: "string" }
  | { kind: "bytes" }
  | { kind: "array-byte" }
  | { kind: "array-i32" }
  | { kind: "array-i64" }
  | { kind: "array-f32" }
  | { kind: "array-f64" }
  | { kind: "array-bool" }
  | { kind: "array-char" }
  | {
      kind: "struct";
      /** The struct's declared name (a monomorphized generic keeps its mangled key). */
      name: string;
      /** The object's total size in bytes (the `rho_abi_alloc_obj` size argument). */
      size: number;
      /** The object's runtime type tag (the `rho_abi_alloc_obj` tag argument). */
      tag: number;
      fields: RhoAbiStructField[];
    }
  | {
      kind: "enum";
      /** The enum's declared name (a monomorphized generic keeps its mangled key). */
      name: string;
      size: number;
      /** The enum's base runtime type tag (the low half of the +8 word). */
      tag: number;
      /** The variants in declaration order; a variant's tag is its index here. */
      variants: RhoAbiEnumVariant[];
    }
  | {
      kind: "option";
      size: number;
      /** The base runtime type tag (Some = the tag itself, None = tag | (1 << 16)). */
      tag: number;
      /**
       * The `Some` payload slot's absolute byte offset from the object start
       * (+12 for a 4-byte inner; an 8-byte inner keeps its natural alignment
       * at +16). Recorded, never recomputed — the section's own law.
       */
      offset: number;
      /** The `Some` payload's value; `None` carries none (and reads as `null`). */
      inner: RhoAbiValueType;
    }
  | {
      kind: "result";
      size: number;
      /** The base runtime type tag (Ok = the tag itself, Err = tag | (1 << 16)). */
      tag: number;
      /** The `Ok` payload slot's absolute byte offset (variant 0's first slot). */
      okOffset: number;
      /** The `Err` payload slot's absolute byte offset (variant 1's first slot). */
      errOffset: number;
      /** The `Ok` payload's value (variant tag 0). */
      ok: RhoAbiValueType;
      /** The `Err` payload's value (variant tag 1). */
      err: RhoAbiValueType;
    };

/** The object-shaped kinds, which carry a size and a runtime type tag. */
export type RhoAbiObjectKind = "struct" | "enum" | "option" | "result";

/**
 * The typed scalar-array kinds (`Array[T]` of a boundary scalar beyond
 * `byte`): element type `i32`, `i64`, `f32`, `f64`, `bool` or `char`. Each
 * crosses by copy over the same `rho_abi_alloc`/`rho_abi_free` pointer
 * protocol the byte kinds live by — the element type rides the kind code
 * itself, which tells the allocator the object's slot width (4-byte word
 * slots for `i32`/`f32`/`bool`/`char`, 8-byte slots for `i64`/`f64`, all
 * under the shared scalar-array tag) and the glue the JS element law.
 */
export type RhoAbiArrayKind = "array-i32" | "array-i64" | "array-f32" | "array-f64" | "array-bool" | "array-char";

/** True when the value is one of the object-shaped composite kinds. */
export function isObjectValue(value: RhoAbiValueType): value is Extract<RhoAbiValueType, { size: number }> {
  return value.kind === "struct" || value.kind === "enum" || value.kind === "option" || value.kind === "result";
}

/** True when the value is a typed scalar-array kind (`Array[i32]`, ...). */
export function isArrayValue(value: RhoAbiValueType): value is Extract<RhoAbiValueType, { kind: RhoAbiArrayKind }> {
  return (
    value.kind === "array-i32" ||
    value.kind === "array-i64" ||
    value.kind === "array-f32" ||
    value.kind === "array-f64" ||
    value.kind === "array-bool" ||
    value.kind === "array-char"
  );
}

/** One export the `rho_abi` section records, with its boundary signature. */
export interface RhoAbiExport {
  /** The wasm export's name. */
  name: string;
  /** `"fn"` for functions, `"memory"` for the module's linear memory, `"global"` for a runtime global (ABI v8, the core provider's surface), `"table"` for the optional externs' dispatch table (ABI v10 — `rho_optional`, no signature row). */
  kind: "fn" | "memory" | "global" | "table";
  /** The parameters' boundary values, in order. */
  params: RhoAbiValueType[];
  /**
   * The parameters' source names, in the same order as `params` (v2): the
   * rho source's parameter identifier, or `""` when the producer recorded
   * none (the compiler's own plumbing entries, or a hand-built section).
   * A declaration generator falls back to the positional `argN` spelling
   * for an empty name.
   */
  paramNames: string[];
  /**
   * The parameters' trailing defaults (v4), parallel to `params`: the row
   * for a defaulted trailing parameter carries its folded constant VALUE
   * (scalar or string) — what the parameter fills at the call sites that
   * omit it; the rho source's call sites inline the default EXPRESSION, and
   * the generated glue fills an omitted JS argument with this spelled
   * value. A required parameter's row is undefined. Present (non-empty)
   * only when at least one parameter carries a default; the import table
   * never carries defaults, an extern refuses them.
   */
  paramDefaults?: (ParamDefault | undefined)[];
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
  /**
   * The parameters' source names, in the same order as `params` (v2): the
   * `extern` declaration's parameter identifiers, or `""` when the producer
   * recorded none. A declaration generator falls back to the positional
   * `argN` spelling for an empty name.
   */
  paramNames: string[];
  /** The result's boundary value; absent for a unit result. */
  result?: RhoAbiValueType;
  /**
   * The optional cells (v10): an `optional` extern's row carries the 1 byte
   * and the slot's index in the module's exported `rho_optional` table —
   * the cell a loader reads to bind the pair's host function after
   * instantiation. An ordinary extern contributes NO wasm import (the host
   * may omit it — that is the point) and binds through the table instead.
   * Absent for a required extern: its row spells a hard import the engine
   * refuses to instantiate without.
   */
  optional?: { slot: number };
}

/** What a module's `rho_abi` section says, decoded. */
export interface RhoAbi {
  /** The section's format version (`RHO_ABI_VERSION` for anything this reads). */
  version: number;
  /** The compiler version string the module was built with (may be empty). */
  compilerVersion: string;
  /**
   * The wasm feature tiers the module's code needs (v5), in the section's
   * order — the canonical tier order the emitter writes: `simd` when the
   * code carries v128, plus every reserved tier the build declared or a
   * `requires` contract stated. Empty for a baseline module (the default
   * build of a program that never calls the SIMD surface). See features.ts
   * for the tier law and the probes.
   */
  features: string[];
  /**
   * The module's capability set (v6): the `features` list's wasm tiers plus
   * every built-in host group (`rho_clock`, `rho_canvas`, `rho_webaudio`,
   * `rho_serial`, `rho_webcodecs`, `rho_webgl`, `rho_webgpu`, `rho_securerandom`,
   * `rho_log`, `rho_stream`, `rho_env`, `rho_debug`) among the
   * import table's namespaces, in canonical order — tiers first, then host
   * groups — then any build-policy names the build states (`allow-leaks`,
   * the exit-check opt-out the manifest's `[build] allow-leaks = true`
   * records; `overflow-trap`, the release build's overflow-check opt-in the
   * manifest's `[build] overflow = "trap"` records). The one list a consumer reads to
   * answer "what does this module need": `rho doc --capabilities`, the
   * capability page and the generated glue all read it instead of
   * re-deriving groups from the import table. Empty for a pure module.
   */
  capabilities: string[];
  /** One entry per export, in the export section's order. */
  exports: RhoAbiExport[];
  /**
   * One entry per reachable `extern` declaration, in declaration order
   * (the import table; always present in what this reader returns,
   * empty for a module that declares no extern).
   */
  imports: RhoAbiImport[];
  /**
   * The exported types' shape records (v7): one composite value per
   * `#[export]`-annotated struct or enum of the module, in the emitter's
   * deterministic order — the same record payload a signature's composite
   * value spells, so JavaScript can construct the type even when no export's
   * signature mentions it. Empty when the module annotates no type.
   */
  types: RhoAbiValueType[];
  /**
   * The core version pair (v8): the toolchain major.minor identity the
   * module's runtime carries, as the section's two trailing u32s (major
   * first — dynamiccore.ts's `coreVersionPair`). A dynamic module's loader
   * refuses a core instance whose major differs or whose minor does not
   * meet the module's, naming both sides; `abi.json` repeats the pair so a
   * consumer reads the identity without parsing the section.
   */
  coreVersion: { major: number; minor: number };
  /**
   * The build identity (v9): the string the build's `EmitOptions.buildId`
   * spelled — a literal, the content digest over the compile's source and
   * defines, or the module-hash digest over the module's pre-section bytes;
   * empty when the build named none (the byte-identity default). The glue
   * reports it, the capability page shows it, and `rho run --build-info`
   * prints it (`none` for the empty string).
   */
  buildId: string;
}

/**
 * The boundary scalar row of the value-mapping table: a rho
 * boundary scalar name → the TypeScript type a generated declaration spells
 * it with. `i32`, `f32`, `f64`, `byte`, `u32`, `u16`, `i8`, `i16` and
 * `char` are numbers — a `char` is its Unicode scalar value by default,
 * with a per-export configuration mapping it to a one-character string
 * where the glue flavor applies it, a `u32` is its UNSIGNED decimal
 * reading (0..4294967295; the all-ones word comes back 4294967295, never
 * -1), and a `u16` its 0..65535 reading —
 * `i64` and `u64` are exact as `bigint` (a `u64` is its UNSIGNED decimal
 * reading, 0..2^64-1; the all-ones word comes back 18446744073709551615n,
 * never -1n), `bool` is `boolean`, and the unit type — which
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
  u32: "number",
  u16: "number",
  u64: "bigint",
  i8: "number",
  i16: "number",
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
 * memory-backed view) is the honest type. The composite kinds have no cell
 * here on purpose: `rhoValueTsType` spells them through the RAW pointer law
 * (one `number`), and the glue flavor names them with its own generated
 * interfaces instead of this table.
 */
export const RHO_RICH_TS_TYPES: Readonly<Record<"string" | "bytes" | "array-byte", string>> = {
  string: "string",
  bytes: "Uint8Array",
  "array-byte": "Uint8Array",
};

/**
 * The typed scalar-array row of the value-mapping table (collections by
 * copy): per array kind, the TypeScript spelling a generated
 * declaration uses. A PARAMETER takes the union — the plain JS array of the
 * element's JS type, or the matching typed array whose class IS the element
 * guarantee (`Array[i32]` as `number[] | Int32Array`, `Array[i64]` as
 * `(bigint | number)[] | BigInt64Array` — the plain leg carries the glue's
 * i64 element law, a safe integer number converting with BigInt(v) on the
 * way in, `Array[char]` as `number[] | Uint32Array` of
 * code points; `Array[bool]` has no JS typed-array class, so it stays the
 * plain `boolean[]` both ways). A RESULT comes back as exactly the typed
 * array class (or the plain array for bool): the glue copies the elements
 * into a fresh JS-owned view before releasing the module's object, so the
 * result never aliases module memory — the same law a copied `Uint8Array`
 * result lives by. The plain flavor (raw `rho build --dts`) spells the
 * parameter union for both positions (a direct host builds its own views);
 * the glue flavor narrows results through this table's `result` row.
 */
export const RHO_ARRAY_TS_TYPES: Readonly<Record<RhoAbiArrayKind, { param: string; result: string }>> = {
  "array-i32": { param: "number[] | Int32Array", result: "Int32Array" },
  "array-i64": { param: "(bigint | number)[] | BigInt64Array", result: "BigInt64Array" },
  "array-f32": { param: "number[] | Float32Array", result: "Float32Array" },
  "array-f64": { param: "number[] | Float64Array", result: "Float64Array" },
  "array-bool": { param: "boolean[]", result: "boolean[]" },
  "array-char": { param: "number[] | Uint32Array", result: "Uint32Array" },
};

/**
 * The TypeScript type a boundary value spells with on the GLUE side of a
 * declaration — the JS row a generated wrapper converts — or undefined when
 * the value is outside the boundary table. (The raw `--dts` flavor does not
 * read this table for its rich rows: there every non-scalar value is one
 * `number`, the pointer the wasm export takes — see dts.ts's `rawTsType`.)
 * The composite kinds (`struct`, `enum`, `option`, `result`) spell as
 * `number` — the RAW pointer protocol a direct host implements (the object
 * pointer, shape in the section); the ES-module glue's own declarations
 * spell them with their natural named types, built in the CLI's glue
 * generator from the section's shape records. With the `"glue-import"`
 * flavor — the generated ES-module glue's IMPORT side — a rich result
 * additionally spells `| null`: the host may answer `null`/`undefined` to
 * report allocation failure (the glue's wrapper crosses it as 0 and the
 * call traps with the kind-6 record), and the declarations must name that
 * one legal null. Parameters never take the union: a rich parameter is
 * borrowed for the call only, never null — so the flavor only changes
 * results, and scalars spell exactly as the plain flavor does (a rich
 * scalar's own `| null` law does not exist). Composite kinds never ride an
 * extern (the checker keeps externs at the flat scalar/buffer set), so the
 * flavor never meets one.
 */
export function rhoValueTsType(value: RhoAbiValueType, flavor?: "glue-import"): string | undefined {
  if (value.kind === "scalar") {
    const base = RHO_SCALAR_TS_TYPES[value.name ?? ""];
    if (base === undefined) return undefined;
    return base;
  }
  if (value.kind === "string" || value.kind === "bytes" || value.kind === "array-byte") {
    const base = RHO_RICH_TS_TYPES[value.kind];
    if (flavor === "glue-import") return `${base} | null`;
    return base;
  }
  // The typed scalar arrays: the parameter union is the honest spelling for
  // both positions a caller of this function meets (the glue flavor narrows
  // results separately, through RHO_ARRAY_TS_TYPES' result row). Under the
  // import flavor the same `| null` law the byte kinds live by applies —
  // unreachable from the real compiler (the checker keeps arrays off
  // externs), spelled for a hand-built section the same way.
  if (isArrayValue(value)) {
    const base = RHO_ARRAY_TS_TYPES[value.kind].param;
    if (flavor === "glue-import") return `${base} | null`;
    return base;
  }
  // The composite kinds: the raw pointer law. The glue's declarations name
  // them through their shape records, never through this function.
  return "number";
}

/**
 * The boundary value a rho type maps to when it may cross the wasm boundary
 * of this milestone, or undefined when it may not. Scalars — `char` included,
 * riding the wasm i32 its code point occupies and read back by its own name,
 * the same way `byte` and `bool` are — and `string` cross as parameters and
 * results; `Bytes` and `Array[byte]` (whose object layout matches `Bytes`:
 * 24-byte object, len at +12, cap at +16, indirect data pointer at +20 — see
 * ir.ts) cross the same way, and so do the typed scalar arrays
 * `Array[i32]`/`Array[i64]`/`Array[f32]`/`Array[f64]`/`Array[bool]`/
 * `Array[char]` — the same 24-byte array object (len/cap in elements, the
 * indirect data buffer at +20), copied element by element through the
 * alloc protocol, each element kind its own boundary kind code so the
 * allocator picks the slot width and the glue the JS element law (see
 * wasm/abiwrappers.ts). The composite kinds cross the same
 * one-pointer way: a struct or a user enum crosses as the heap object it
 * already is (shape in the section), `Option[T]` and `Result[T, E]` as the
 * built-in enums they lower to, with their own kinds so the glue spells the
 * absence/failure mapping (`T | null`, a typed throw) rather than a generic
 * tagged object. Arrays of non-boundary elements, maps, sets, fn types and
 * dyn objects stay outside: no mapping layer exists for them yet.
 *
 * `nested` marks a position INSIDE a composite (a struct field, an enum
 * payload, an Option's inner value): the error-throwing `Result` mapping
 * only works at a signature's top level — a nested `Err` has no throw to
 * ride — so a nested `Result` (and an `Option` whose inner is one) is
 * outside the boundary set. For the same round-trip reason an
 * `Option` may not wrap another `Option`: both read as `null` in JS and the
 * arms would collide. Weak fields and payloads stay outside too (a weak
 * reference is not an owned value; the host would free what it does not
 * own). A RECURSIVE type is outside the set as well — the section spells
 * every field's and payload's shape inline, so a type that reaches itself
 * (`struct Node { next: Option[Node] }`, whether declared directly or
 * recovered out of malformed source by the parser) has no finite payload to
 * record: the walk carries the set of composite defs on the current path
 * and a second arrival refuses the whole composite the same way any
 * non-boundary type does (`undefined` — the checker's E0201/E0202 voice
 * names it). This ONE table is the whole boundary value set — the checker's
 * export and extern signature rules, the emitter's rich-boundary detection
 * and the section writer all read it, so the two crossing surfaces can
 * never drift apart. A `char` needs no section format change — it rides the
 * existing scalar encoding (kind byte plus prim name).
 */
export function boundaryAbiValue(type: RhoType, nested = false): RhoAbiValueType | undefined {
  return boundaryAbiValueWalk(type, nested, new Set<object>());
}

/** The walk behind `boundaryAbiValue`: `active` holds the composite defs on the current path. */
function boundaryAbiValueWalk(type: RhoType, nested: boolean, active: Set<object>): RhoAbiValueType | undefined {
  if (type.kind === "prim") {
    if (RHO_SCALAR_TS_TYPES[type.name] !== undefined && type.name !== "unit") {
      return { kind: "scalar", name: type.name };
    }
    if (type.name === "string") return { kind: "string" };
    return undefined;
  }
  if (type.kind === "bytes") return { kind: "bytes" };
  // A value struct never crosses the boundary (E0214): it is an inline
  // group of wasm locals, not a heap object with a section kind.
  if (type.kind === "struct" && type.def.value === true) return undefined;
  if (type.kind === "array" && type.elem.kind === "prim") {
    if (type.elem.name === "byte") return { kind: "array-byte" };
    // The typed scalar arrays: the element prim name IS the kind (the
    // boundary scalars only — a string-element array has no element kind,
    // its elements are heap objects the copy would have to walk).
    const elemKind = ARRAY_ELEMENT_KINDS[type.elem.name];
    if (elemKind !== undefined) return { kind: elemKind };
  }
  if (nested) {
    // Inside a composite: no Result (the throw mapping cannot nest), no
    // weak reference (the host would read a borrow it does not own), and
    // no value struct (an inline group of locals is not a heap object — it
    // has no section kind, size/tag pair or object identity to record; the
    // checker's boundary refusal reports the carrier transitively).
    if (type.kind === "struct" && type.def.value === true) return undefined;
    if (type.kind === "weak") return undefined;
    if (type.kind === "enum" && type.def.genericBase === "Result") return undefined;
    if (type.kind === "enum" && type.def.genericBase === "Option") {
      // Option[Option[T]] collapses: both None and Some(None) read as null.
      const inner = type.def.typeArgs?.[0];
      if (inner === undefined || inner.kind === "enum" && inner.def.genericBase === "Option") return undefined;
      const innerValue = boundaryAbiValueWalk(inner, true, extendActive(active, type.def));
      return innerValue === undefined
        ? undefined
        : {
            kind: "option",
            size: type.def.size,
            tag: type.def.typeId,
            offset: type.def.variants[0]!.slots[0]!.offset,
            inner: innerValue,
          };
    }
    if (type.kind === "struct") {
      if (active.has(type.def)) return undefined; // recursive — refuse below
      active = extendActive(active, type.def);
      const fields: RhoAbiStructField[] = [];
      for (const field of type.def.fields) {
        const value = boundaryAbiValueWalk(field.type, true, active);
        if (value === undefined) return undefined;
        fields.push({ name: field.name, offset: field.offset, value });
      }
      return { kind: "struct", name: type.def.name, size: type.def.size, tag: type.def.typeId, fields };
    }
    if (type.kind === "enum") {
      if (active.has(type.def)) return undefined; // recursive — refuse below
      active = extendActive(active, type.def);
      const variants: RhoAbiEnumVariant[] = [];
      for (const variant of type.def.variants) {
        const payloads: RhoAbiEnumVariant["payloads"] = [];
        for (const slot of variant.slots) {
          const value = boundaryAbiValueWalk(slot.type, true, active);
          if (value === undefined) return undefined;
          payloads.push({ offset: slot.offset, value });
        }
        variants.push({ name: variant.name, payloads });
      }
      return { kind: "enum", name: type.def.name, size: type.def.size, tag: type.def.typeId, variants };
    }
    return undefined;
  }
  if (type.kind === "enum") {
    if (type.def.genericBase === "Option") {
      const value = boundaryAbiValueWalk(type, true, active);
      return value !== undefined && value.kind === "option" ? value : undefined;
    }
    if (type.def.genericBase === "Result") {
      const okType = type.def.typeArgs?.[0];
      const errType = type.def.typeArgs?.[1];
      if (okType === undefined || errType === undefined) return undefined;
      const ok = boundaryAbiValueWalk(okType, true, extendActive(active, type.def));
      const err = boundaryAbiValueWalk(errType, true, extendActive(active, type.def));
      if (ok === undefined || err === undefined) return undefined;
      return {
        kind: "result",
        size: type.def.size,
        tag: type.def.typeId,
        okOffset: type.def.variants[0]!.slots[0]!.offset,
        errOffset: type.def.variants[1]!.slots[0]!.offset,
        ok,
        err,
      };
    }
    const value = boundaryAbiValueWalk(type, true, active);
    return value !== undefined && value.kind === "enum" ? value : undefined;
  }
  if (type.kind === "struct") {
    const value = boundaryAbiValueWalk(type, true, active);
    return value !== undefined && value.kind === "struct" ? value : undefined;
  }
  return undefined;
}

/**
 * The path set extended by one composite def. Copying (not mutating) keeps
 * the caller's set clean, so a diamond (`struct S { a: T, b: T }`) walks its
 * two `T` fields independently and stays legal: only a def met twice on ONE
 * path — the cycle re-entry the `active.has(def)` guards refuse — is a
 * recursive shape. Monomorphized generics give every instantiation its own
 * def (`Option[Node]` differs from `Option[Option[Node]]`), so those never
 * collide either.
 */
function extendActive(active: Set<object>, def: object): Set<object> {
  const next = new Set<object>(active);
  next.add(def);
  return next;
}

/** Export kind bytes, as the wasm export section spells them. */
const KIND_FN = 0x00;
/** A table export (v10: the optional externs' `rho_optional` dispatch table). */
const KIND_TABLE = 0x01;
const KIND_MEMORY = 0x02;
/** A global export (v8: the core provider's runtime globals ride the export table too). */
const KIND_GLOBAL = 0x03;

/**
 * The element prim name a typed scalar-array kind carries, one row per
 * element kind `boundaryAbiValue` maps (`byte` stays on its own byte-packed
 * kind and a `string` element has no row — heap elements do not cross).
 * Exported beside `boundaryAbiValue`: the checker's export-closure walk
 * reads the same table, so the two surfaces of the one boundary set cannot
 * drift.
 */
export const ARRAY_ELEMENT_KINDS: Readonly<Record<string, RhoAbiArrayKind>> = {
  i32: "array-i32",
  i64: "array-i64",
  f32: "array-f32",
  f64: "array-f64",
  bool: "array-bool",
  char: "array-char",
};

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

  const readS32 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = readByte();
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) {
        // Sign-extend the low bit of the final byte's high half (LEB128's
        // signed law): byte 0x7f reads -1, not 127.
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        return result;
      }
    }
  };

  const readS64 = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = readByte();
      result |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if ((byte & 0x80) === 0) {
        if (shift < 64n && (byte & 0x40) !== 0) result |= -1n << shift;
        return result;
      }
    }
  };

  const readF32 = (): number => {
    const bytes = [readByte(), readByte(), readByte(), readByte()];
    return new Float32Array(new Uint8Array(bytes).buffer)[0]!;
  };

  const readF64 = (): number => {
    const bytes = Array.from({ length: 8 }, () => readByte());
    return new Float64Array(new Uint8Array(bytes).buffer)[0]!;
  };

  /**
   * Decode one default-parameter record (v4): a row kind byte — 0 scalar
   * (the prim name, then the value in its own width: bool as a byte, the
   * 32-bit scalars as s32, i64 as s64, f32/f64 in IEEE bytes), 1 string
   * (length-prefixed UTF-8) — or undefined for a row the reader does not
   * implement (a later producer's section is refused wholesale anyway).
   */
  const readParamDefault = (): ParamDefault => {
    const row = readByte();
    if (row === 0) {
      const name = readName();
      if (name === "bool") return { kind: "scalar", name, value: readByte() !== 0 };
      if (name === "i64") return { kind: "scalar", name, value: readS64() };
      if (name === "f32") return { kind: "scalar", name, value: readF32() };
      if (name === "f64") return { kind: "scalar", name, value: readF64() };
      // A u32 default spells its bit pattern; the JS value is the UNSIGNED
      // reading (0xFFFFFFFFu32 fills 4294967295, never -1).
      if (name === "u32") return { kind: "scalar", name, value: readS32() >>> 0 };
      return { kind: "scalar", name, value: readS32() };
    }
    if (row === 1) return { kind: "string", value: readName() };
    throw new AbiOverrun();
  };

  /** Decode one boundary value: a kind byte, plus the kind's own payload. */
  const readValue = (): RhoAbiValueType => {
    const kind = KIND_BY_CODE[readByte()];
    if (kind === undefined) throw new AbiOverrun();
    if (kind === "scalar") return { kind, name: readName() };
    if (kind === "string") return { kind: "string" };
    if (kind === "bytes") return { kind: "bytes" };
    if (kind === "array-byte") return { kind: "array-byte" };
    // The typed scalar arrays (8..13): the element type IS the kind, no
    // payload rides along.
    if (
      kind === "array-i32" || kind === "array-i64" || kind === "array-f32" ||
      kind === "array-f64" || kind === "array-bool" || kind === "array-char"
    ) {
      return { kind };
    }
    if (kind === "struct") {
      const name = readName();
      const size = readU32();
      const tag = readU32();
      const count = readU32();
      const fields: RhoAbiStructField[] = [];
      for (let i = 0; i < count; i++) {
        const fieldName = readName();
        const offset = readU32();
        fields.push({ name: fieldName, offset, value: readValue() });
      }
      return { kind, name, size, tag, fields };
    }
    if (kind === "enum") {
      const name = readName();
      const size = readU32();
      const tag = readU32();
      const count = readU32();
      const variants: RhoAbiEnumVariant[] = [];
      for (let i = 0; i < count; i++) {
        const variantName = readName();
        const payloadCount = readU32();
        const payloads: RhoAbiEnumVariant["payloads"] = [];
        for (let j = 0; j < payloadCount; j++) {
          const offset = readU32();
          payloads.push({ offset, value: readValue() });
        }
        variants.push({ name: variantName, payloads });
      }
      return { kind, name, size, tag, variants };
    }
    if (kind === "option") {
      const size = readU32();
      const tag = readU32();
      const offset = readU32();
      return { kind, size, tag, offset, inner: readValue() };
    }
    // kind === "result": the ok/err slot offsets, then the ok VALUE and the err VALUE.
    const size = readU32();
    const tag = readU32();
    const okOffset = readU32();
    const errOffset = readU32();
    const ok = readValue();
    const err = readValue();
    return { kind, size, tag, okOffset, errOffset, ok, err };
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
    // The layout below is version 7's; a different version is not guessed at
    // (a v1 module names no parameter sources, so its declarations cannot be
    // spelled — refuse, never approximate).
    if (version !== RHO_ABI_VERSION) throw new AbiOverrun();
    const compilerVersion = readName();
    // v5's feature set: a u32 count, then that many names — the optional
    // wasm tiers the module's code needs (features.ts carries the tier law
    // and the probes a host applies to the names).
    const featureCount = readU32();
    const features: string[] = [];
    for (let f = 0; f < featureCount; f++) {
      features.push(readName());
    }
    // v6's capability set: a u32 count, then that many names — the feature
    // list's tiers plus the built-in host groups among the import table's
    // namespaces, in canonical order (capabilities.ts carries the
    // vocabulary; the capability page and `rho doc --capabilities` read it).
    const capabilityCount = readU32();
    const capabilities: string[] = [];
    for (let c = 0; c < capabilityCount; c++) {
      capabilities.push(readName());
    }
    const count = readU32();
    const exports: RhoAbiExport[] = [];
    for (let k = 0; k < count; k++) {
      const name = readName();
      const kindByte = readByte();
      if (kindByte !== KIND_FN && kindByte !== KIND_TABLE && kindByte !== KIND_MEMORY && kindByte !== KIND_GLOBAL) throw new AbiOverrun();
      const paramCount = readU32();
      const params: RhoAbiValueType[] = [];
      const paramNames: string[] = [];
      // v4 rows, parallel to `params`: undefined where required, the folded
      // constant where the parameter carries a trailing default.
      const paramDefaults: (ParamDefault | undefined)[] = new Array(paramCount).fill(undefined);
      for (let i = 0; i < paramCount; i++) {
        params.push(readValue());
        paramNames.push(readName());
        // v4: the parameter's trailing default — a has-default byte, then
        // the folded constant value when set. The import table carries no
        // such bytes (an extern refuses defaults), so only the export walk
        // reads them.
        const hasDefault = readByte();
        if (hasDefault !== 0 && hasDefault !== 1) throw new AbiOverrun();
        if (hasDefault === 1) paramDefaults[i] = readParamDefault();
      }
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) throw new AbiOverrun();
      const result = hasResult === 1 ? readValue() : undefined;
      exports.push({
        name,
        kind: kindByte === KIND_MEMORY ? "memory" : kindByte === KIND_GLOBAL ? "global" : kindByte === KIND_TABLE ? "table" : "fn",
        params,
        paramNames,
        ...(paramDefaults.some((d) => d !== undefined) ? { paramDefaults } : {}),
        ...(result !== undefined ? { result } : {}),
      });
    }
    // The import table: the boundary signatures of the module's
    // reachable `extern` declarations, keyed by the (module, field) pair.
    const importCount = readU32();
    const imports: RhoAbiImport[] = [];
    for (let k = 0; k < importCount; k++) {
      const impModule = readName();
      const impName = readName();
      const paramCount = readU32();
      const params: RhoAbiValueType[] = [];
      const paramNames: string[] = [];
      for (let i = 0; i < paramCount; i++) {
        params.push(readValue());
        paramNames.push(readName());
      }
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) throw new AbiOverrun();
      const result = hasResult === 1 ? readValue() : undefined;
      // v10's optional cells: a 0 byte spells the hard import every earlier
      // row carried; a 1 byte spells the `optional` extern, whose row then
      // carries the slot's index in the module's exported `rho_optional`
      // table — the loader binds the pair by writing that slot after
      // instantiation, and leaves it null when the host omits the group.
      const optionalByte = readByte();
      if (optionalByte !== 0 && optionalByte !== 1) throw new AbiOverrun();
      const optional = optionalByte === 1 ? { slot: readU32() } : undefined;
      imports.push({
        module: impModule,
        name: impName,
        params,
        paramNames,
        ...(result !== undefined ? { result } : {}),
        ...(optional !== undefined ? { optional } : {}),
      });
    }
    // v7's type table: the `#[export]`-annotated types' shape records, one
    // composite value each (kind byte struct|enum, then the kind's own
    // payload — the same records a signature's composite value spells). A
    // type the closure law refused never reaches here, so only the two
    // composite kinds appear.
    const typeCount = readU32();
    const types: RhoAbiValueType[] = [];
    for (let t = 0; t < typeCount; t++) {
      const value = readValue();
      if (value.kind !== "struct" && value.kind !== "enum") throw new AbiOverrun();
      types.push(value);
    }
    // v8's core version pair, the payload's last field: the toolchain
    // major.minor identity as two u32s (major first). A global export row
    // (v8's widened kind byte) spells like a plumbing fn row — a u32 0
    // param count and a 0 has-result byte — so the export walk above reads
    // it unchanged.
    const coreVersion = { major: readU32(), minor: readU32() };
    // v9's build identity, the payload's last field: the build's
    // `EmitOptions.buildId` — a literal, the content digest, the module-hash
    // digest, or the empty string when the build named none. Read back as
    // the opaque string it is; `rho run --build-info`, the glue and the
    // capability page report it.
    const buildId = readName();
    // The emitter ends the payload at the build identity; trailing bytes
    // mean the section is not the one this reader implements.
    if (p !== end) throw new AbiOverrun();
    return { version, compilerVersion, features, capabilities, exports, imports, types, coreVersion, buildId };
  }
}
