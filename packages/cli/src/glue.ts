/**
 * Generation of the ES-module JS glue `rho build --web` writes beside a
 * compiled module: one async `load(source?, options?)` that instantiates the
 * module and returns an object with one method per exported `pub fn`, typed
 * exactly as the module's `rho_abi` section says (scalars as numbers/bigint/
 * boolean, `char` as its code point number or a one-character string by the
 * per-export configuration, strings as JS strings over UTF-8, `Bytes` and
 * `Array[byte]` as byte views — copied out by default, or as zero-copy views
 * over module memory under the per-export view configuration), plus the
 * glue's own `.d.ts`. The bytes are `load`'s first argument; when the
 * glue's caller names the sibling module file (`wasmName`, `rho build --web`
 * does), a bare `load()` reads that file itself — Node fs or fetch.
 *
 * The glue is the boundary's enforcement layer, so a wrong call can never
 * trap the module: every parameter is validated in JS before anything
 * crosses (a violation raises `TypeError`, naming the function and the
 * parameter), buffer lengths are bounded before allocation, and memory views
 * are cached per `ArrayBuffer` and refreshed after every step that may grow
 * linear memory (`rho_abi_alloc`, any export call) — the refresh checks both
 * the buffer's identity and its byte length, because a grow detaches the old
 * `ArrayBuffer` and detaching zeroes what a stale identity check alone can
 * miss. String parameters are encoded with `TextEncoder` (always valid
 * UTF-8); string results are decoded with a non-fatal `TextDecoder`, so a
 * byte sequence that is not well-formed UTF-8 decodes to U+FFFD rather than
 * throwing — rho strings are always valid, but a host may pass raw buffer
 * kinds through and read them back as strings only at its own discretion. A
 * rich result returns the object's pointer with its length in the header at
 * +12 (see wasm/abiwrappers.ts); the glue reads the header, copies the
 * payload out of linear memory, then releases the object with
 * `rho_abi_free` — except under the view mode, where the payload is not
 * copied and the object stays host-owned until the host releases it.
 *
 * View mode ([web.views] in the manifest, per export, per value): a
 * view-mode buffer or typed scalar-array result comes back as a real typed
 * array over the result object's payload region in module memory — no copy
 * out, no release. The shape is the payload's own law: a Bytes payload and
 * an Array[byte] payload are both byte-packed (one byte per element) and
 * view as a `Uint8Array`; a typed scalar-array payload views as the exact
 * class at its slot width — `Int32Array`, `BigInt64Array`, `Float32Array`,
 * `Float64Array`, `Uint32Array` for the char code points (the allocator's
 * data buffers are 8-byte aligned, so every slot width views legally).
 * `Array[bool]` cannot cross as a view: JS has no boolean typed array, and
 * a plain `boolean[]` cannot alias module memory — the one thing a view
 * is — so the configuration refuses a bool value by name and the copy row
 * (a fresh `boolean[]` both ways) stays its only mapping.
 * The
 * object stays host-owned until `module.release(view)` frees it (the view
 * law's `rho_abi_free`: never calling it leaks and the leak shows in
 * `liveObjects()`; a copy or an already-released view is refused). The view
 * is valid until a call that may grow memory — a growth detaches every
 * `ArrayBuffer` the old memory backed — and until `release(view)`, which
 * frees the region. Every view handed out is created over the memory current
 * at that call's end, never over a detached buffer. A view-mode buffer or
 * typed-array parameter allocates in module memory exactly once (one copy
 * in — the only copy the wasm model permits) and the module owns it from
 * the call on, view or not; a kernel that transforms it in place and
 * returns it hands the same region back through the result view.
 *
 * The whole-heap reset ([build] heap-reset in the manifest): when the module
 * exports `rho_abi_reset`, the object gains `reset()` — it drops every heap
 * object (each Drop hook exactly once), rewinds the allocator, and answers
 * the objects dropped. The view law reaches it too: a reset frees the very
 * memory every view wraps, so one live view refuses the call by name
 * (`release(view)` first); a raw `WebAssembly.Instance` host upholds the
 * law itself.
 *
 * Char mapping ([web.chars] in the manifest, per export): a `char` value
 * rides a wasm i32 and maps to its code point number by default; the
 * configuration maps an export's char values to one-character strings
 * instead — a string parameter must hold exactly one code point (astral
 * included), and a result outside the Unicode scalar range reads as U+FFFD,
 * the same non-fatal law the string decode has.
 *
 * THE VALUE MAPPING TABLE (the glue flavor; the rho_abi v1
 * composite kinds included). One table, every cell round-trip-tested:
 *
 *   rho                        JavaScript                        declaration
 *   -------------------------  -------------------------------   ------------------------------
 *   i32, byte, u32, u16,       number (range-checked)            number
 *   i8, i16
 *   i64                        bigint, or a safe integer         bigint | number (param);
 *                              number on a parameter             bigint (result)
 *   u64                        bigint (0..2^64-1, unsigned       bigint | number (param);
 *                              reading), or a safe integer       bigint (result)
 *                              number on a parameter
 *   f32, f64                   number (NaN/±Infinity pass)       number
 *   bool                       boolean                           boolean
 *   char                       code point number, or a           number | string ([web.chars])
 *                              one-character string
 *   unit                       undefined                         void
 *   string                     string (UTF-8 on the wire)        string
 *   Bytes, Array[byte]         Uint8Array (copy, or view)        Uint8Array
 *   Array[i32]                 number[] | Int32Array in;         Int32Array (param:
 *                              copied elements out as an         number[] | Int32Array)
 *                              Int32Array the host owns — or a
 *                              zero-copy Int32Array view under
 *                              [web.views]
 *   Array[i64]                 (bigint | number)[] |             BigInt64Array
 *                              BigInt64Array in;
 *                              copied or viewed (BigInt64Array)
 *   Array[f32] / Array[f64]    number[] | Float32Array/          Float32Array /
 *                              Float64Array in; copied or        Float64Array
 *                              viewed (the exact class)
 *   Array[bool]                boolean[] both ways (no view:     boolean[]
 *                              JS has no boolean typed array)
 *   Array[char]                number[] | Uint32Array (code      Uint32Array
 *                              points) in; copied or viewed
 *   struct S                   plain object, field by field,     interface S
 *                              nested included
 *   enum E                     payload-less variant: the         type E = discriminated union
 *                              variant name as a string;
 *                              payload variant: a tagged
 *                              object { tag: "name", f0, f1 }
 *   Option[T]                  Some -> T, None -> null           T | null
 *   Result[T, E]               result: Ok -> T, Err -> throws    T (@throws RhoError<E>);
 *                              RhoError (name "RhoError",        parameter: T | RhoError<E>
 *                              payload = the converted E);
 *                              parameter: T, or a RhoError
 *                              handing an Err arm back
 *
 * The surface's TypeScript NAMES namespace themselves by module (see
 * `rhoTsNames` in the compiler's dts.ts): a module named `app` declares
 * `AppRhoModule`, `AppRhoError`, `AppRhoImports`, `AppLoadOptions`, the
 * `loadApp` entry, and composites as `AppPoint`-shaped prefixed names —
 * so a TypeScript app importing TWO modules' glues collides on nothing.
 * The error's runtime `name` property stays the stable "RhoError" value
 * whatever the class binding spells. An unnamed generation call (no
 * `moduleName` option) keeps the legacy bare spellings.
 *
 * Composite values cross as the heap objects rho already stores them as —
 * one pointer at the wasm level — built from JS objects through the
 * module's `rho_abi_alloc_obj(size, tag)` shell allocator (fields and
 * variant slots written at the offsets the section's shape records name; a
 * heap-typed field is itself an object allocated first through
 * `rho_abi_alloc` or a recursive `rho_abi_alloc_obj`) and read back by the
 * same records before one `rho_abi_free` of the root releases the whole
 * tree (the runtime's disposal walk frees the nested objects). The section
 * (rho_abi v1) records each composite's shape — name, size, runtime
 * type tag, fields/variants with absolute offsets, inner values recursively
 * — so the glue never re-implements the layout rules. Refusals keep to the
 * boundary's law: a nested Result stays outside the boundary set entirely
 * (the checker rejects the signature — an Err has no throw to ride inside
 * an object), and Option does not wrap Option (both arms would read as
 * null). `char` fields inside a composite always map to code point numbers;
 * the [web.chars] configuration applies to an export's top-level values.
 * Payload-variant field names are positional (`f0`, `f1`, ...) — rho
 * payloads carry no names to carry over.
 *
 * Imports: a module that declares none instantiates with an empty import
 * object; a program's WASI shims (`proc_exit`, `fd_write`, `fd_read`) and the
 * `rho.oom` hook are built exactly when the module declares them (the CLI
 * enumerates the import section at build time and embeds the list); the
 * built-in `rho_env` program environment and `rho_process` surface (std/env
 * and std/process's groups) bind under the same when-declared law — exit
 * throws `RhoExit` for the caller to catch (not a trap: no trap record, the
 * next export call runs), the cancellation flag rides the object's
 * `setCancelled()` for the host to set, and the interrupt registration
 * refuses by name — anything
 * else is an `extern` the host supplies through `options.imports` — and an
 * extern whose signature carries rich values is WRAPPED, not passed through:
 * the host implements the natural JS shape the .d.ts spells (a string comes
 * in decoded, a buffer parameter comes in as a live `Uint8Array` view over
 * module memory — the module owns the object, the host borrows it for the
 * call only and must not retain it; the same detach-on-grow law every view
 * over module memory lives by applies), and a rich result may be a plain JS
 * string or `Uint8Array`, which the wrapper allocates through the module's
 * own `rho_abi_alloc` and fills (byte-packed through the data pointer at
 * obj+20 for the buffer kinds, inline at ptr+20 for a string) before the
 * pointer crosses — or `null`/`undefined`, which the wrapper passes as 0,
 * the boundary's allocation-failure report (the call traps with the kind-6
 * record; see wasm/abiwrappers.ts). Anything else a host returns raises a
 * `TypeError` naming the import — validation on the JAVASCRIPT side of the
 * boundary, the same layer the exports are validated on. Scalar externs pass
 * through unwrapped: a `bool` crossing is converted between the JS boolean
 * and its wasm i32 by the wrapper, everything else by value.
 *
 * The text is a pure function of the module bytes, the enumerated import
 * list, the per-export configuration and the module's name (which the
 * exported TypeScript names carry as their prefix): same module, same name,
 * same config, same glue. This module stays CLI-side on purpose — the
 * compiler package remains free of Node-only APIs and its ABI reader
 * (`readRhoAbi`) is browser-usable, so a server could generate the same
 * glue.
 */

import {
  ABI_VALUE_KIND_CODES,
  CORE_VERSION_EXPORT,
  DYNAMIC_POOL_BASE,
  INTERRUPT_REFUSAL_MESSAGE,
  RHO_CORE_MODULE,
  isArrayValue,
  isObjectValue,
  RHO_ARRAY_TS_TYPES,
  RHO_SCALAR_TS_TYPES,
  readRhoAbi,
  rhoTsNames,
  wasmFeatureProbe,
  rhoValueTsType,
  tsParamName,
  TS_IDENTIFIER,
  TS_RESERVED,
  walkDeclarableMethods,
  ALLOC_LOG_ENTRY_SIZE,
  ALLOC_LOG_STATE_ADDR,
  TRACE_ENTRY_BYTES,
  TRACE_STACK_BASE,
  TRACE_STACK_COUNT,
  TRACE_STACK_MAX_FRAMES,
  TRAP_KIND_ASSERT,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_MAP_MUTATED,
  TRAP_KIND_NEG_LEN,
  TRAP_KIND_NONE,
  TRAP_KIND_OOM,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_STACK,
  TRAP_RECORD_ADDR,
  type RhoAbi,
  type RhoAbiArrayKind,
  type RhoAbiExport,
  type RhoAbiImport,
  type RhoAbiValueType,
  type RhoTsNames,
  type ParamDefault,
} from "@play-rho/compiler";

/** One declared import of the module, as `WebAssembly.Module.imports` reports it. */
export interface ModuleImport {
  module: string;
  name: string;
  kind: string;
}

/**
 * The debug carry (item 53): the source table a debug build embeds into the
 * generated glue, so a runtime error renders the trap record's own text and
 * the shadow call stack the build kept — the same words `rho run` prints,
 * located `file:line:col` against the compile. The host passes it only for
 * a build with the debug instruments on (debug = true/"full", or the
 * allocation log the leak report reads); a release build passes nothing and
 * the glue stays byte-identical to the plain shape.
 */
export interface GlueDebugCarry {
  /**
   * Per module, in composite order: the display path the build prints, the
   * module's base offset inside the composite source, and the offsets each
   * of the module's own lines starts at (`lineStartsOf`).
   */
  modules: { name: string; base: number; lines: number[] }[];
  /**
   * A dev build prints the leak report to the console on page unload (the
   * allocation-log walk the `rho run --leak-report` shape mirrors). Release
   * builds leave it off even when a warned debug shape rides them.
   */
  leakReport?: boolean;
}

/** What `generateGlue` produced for one module. */
export interface GlueResult {
  /** The full `.js` glue text (an ES module), newline-terminated. */
  js: string;
  /** The full `.d.ts` text for the glue's surface, newline-terminated. */
  dts: string;
  /** How many module methods the glue exposes (excluding `liveObjects`, `release` and `reset`). */
  exports: number;
  /** Export names skipped by the declaration generator, if any. */
  skipped: string[];
}

/**
 * Per-export view-mode configuration, as the manifest's `[web.views]` table
 * spells it: `true` puts every viewable value of the export (each `Bytes`/
 * `Array[byte]`/typed scalar-array parameter and the result — `Array[bool]`
 * excepted, see `VIEW_RESULT_CTORS`) in view mode; a table lists the values
 * that take the mode, keyed `arg0`, `arg1`, ... (parameter positions
 * — the manifest's keys stay positional even though ABI v2 now carries the
 * source names, so a manifest keeps meaning the same slot whatever its
 * parameters are later renamed to in the source) and `result`.
 */
export type GlueViewSpec = Record<string, true | Record<string, boolean>>;

/**
 * Per-export char mapping, as the manifest's `[web.chars]` table spells it:
 * `"string"` maps that export's `char` parameters and results to
 * one-character strings instead of the default code point number.
 */
export type GlueCharSpec = Record<string, string>;

/**
 * The dynamic-core facts the `--lib` loader is generated from: the core
 * version pair the module's section records (the refusal's requirement —
 * the offered core's major must equal it and its minor must meet it), the
 * shared heap's start (the loader grows the core instance's memory over the
 * module's static data and patches the core instance's `g_heap_ptr` global
 * to it), and the dynamic static-data base the module's pool was built at
 * (the same relocation the build's abi.json records — carried for the
 * loader's documentation only, the grow constant is the heap start).
 */
export interface GlueDynamicSpec {
  /** The required core major: an offered core whose major differs is refused, both named. */
  coreMajor: number;
  /** The required core minor: an offered core whose minor is lower is refused, both named. */
  coreMinor: number;
  heapStart: number;
  poolBase: number;
}

/** Raised when the per-export configuration names something the module's own signature does not carry. */
export class GlueConfigError extends Error {}

/** The scalar validation expression per rho scalar name, in generated code. */
const SCALAR_CHECKS: Record<string, (arg: string) => string> = {
  i32: (a) => `Number.isSafeInteger(${a}) && ${a} >= -2147483648 && ${a} <= 2147483647`,
  // An i64 takes a bigint (range-checked) or a safe integer number — the
  // one law the scalar path, the Array[i64] element walk and every composite
  // i64 slot share. A safe integer is inside the i64 range by construction
  // (|v| < 2^53 < 2^63), so the number leg needs no range check; the glue
  // converts with BigInt(v) before anything crosses.
  i64: (a) =>
    `(typeof ${a} === "bigint" && ${a} >= -9223372036854775808n && ${a} <= 9223372036854775807n) || (typeof ${a} === "number" && Number.isSafeInteger(${a}))`,
  f32: (a) => `typeof ${a} === "number"`,
  f64: (a) => `typeof ${a} === "number"`,
  byte: (a) => `Number.isSafeInteger(${a}) && ${a} >= 0 && ${a} <= 255`,
  // A u32 takes the value's UNSIGNED reading: 0..4294967295. The wasm call
  // carries the same 32-bit word either way, but the validation refuses the
  // signed spelling (-1 is not a u32 value) so the boundary law is exact.
  u32: (a) => `Number.isSafeInteger(${a}) && ${a} >= 0 && ${a} <= 4294967295`,
  u16: (a) => `Number.isSafeInteger(${a}) && ${a} >= 0 && ${a} <= 65535`,
  // A u64 takes a bigint in 0..2^64-1 or a safe integer number (inside the
  // range by construction, like the i64 row) — the value's UNSIGNED decimal
  // is the only reading the boundary accepts; -1 is not a u64 value.
  u64: (a) =>
    `(typeof ${a} === "bigint" && ${a} >= 0n && ${a} <= 18446744073709551615n) || (typeof ${a} === "number" && Number.isSafeInteger(${a}) && ${a} >= 0)`,
  i8: (a) => `Number.isSafeInteger(${a}) && ${a} >= -128 && ${a} <= 127`,
  i16: (a) => `Number.isSafeInteger(${a}) && ${a} >= -32768 && ${a} <= 32767`,
  char: (a) =>
    `typeof ${a} === "number" && Number.isSafeInteger(${a}) && ${a} >= 0 && ${a} <= 0x10ffff && !(${a} >= 0xd800 && ${a} <= 0xdfff)`,
  bool: (a) => `typeof ${a} === "boolean"`,
};

/** The human phrase each kind expects, for the TypeError text. */
function expectedOf(value: RhoAbiValueType): string {
  if (value.kind === "scalar") {
    switch (value.name) {
      case "i32":
        return "an i32 (integer in [-2147483648, 2147483647])";
      case "i64":
        return "an i64 (bigint, or a safe integer number)";
      case "f32":
      case "f64":
        return "a number (NaN and ±Infinity pass through exactly)";
      case "byte":
        return "a byte (integer in [0, 255])";
      case "u32":
        return "a u32 (integer in [0, 4294967295])";
      case "u64":
        return "a u64 (bigint in [0, 18446744073709551615], or a safe integer number)";
      case "u16":
        return "a u16 (integer in [0, 65535])";
      case "i8":
        return "an i8 (integer in [-128, 127])";
      case "i16":
        return "an i16 (integer in [-32768, 32767])";
      case "char":
        return "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)";
      case "bool":
        return "a boolean";
    }
  }
  if (value.kind === "string") return "a string";
  if (isArrayValue(value)) return arrayExpectedOf(value.kind);
  return "a Uint8Array";
}

/**
 * The human phrase a typed scalar-array parameter expects, for the
 * TypeError text: the exact class (or the plain array when JS has no
 * boolean typed array) plus the element law each element must satisfy.
 */
function arrayExpectedOf(kind: RhoAbiArrayKind): string {
  // The element phrases come from `expectedOf` (a hoisted function, no
  // table dependency): LEAF_EXPECTED's own initializer calls this function
  // for its array rows, so reading the table here would be a TDZ circle.
  switch (kind) {
    case "array-i32":
      return `an Int32Array or a number[] whose elements are each ${expectedOf({ kind: "scalar", name: "i32" })}`;
    case "array-i64":
      return `a BigInt64Array or a bigint[] whose elements are each ${expectedOf({ kind: "scalar", name: "i64" })}`;
    case "array-f32":
    case "array-f64":
      return `a ${kind === "array-f32" ? "Float32Array" : "Float64Array"} or a number[] whose elements are each ${expectedOf({ kind: "scalar", name: "f64" })}`;
    case "array-bool":
      return "an array whose elements are each a boolean (boolean[])";
    case "array-char":
      return `a Uint32Array or a number[] whose elements are each ${expectedOf({ kind: "scalar", name: "char" })}`;
  }
}

/** The phrase a char parameter expects, under the export's mapping. */
function charExpected(stringMode: boolean): string {
  return stringMode
    ? 'a string holding exactly one code point (a char, astral included, e.g. "a" or "🎉")'
    : "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)";
}

/** The JS expression validating one argument against its boundary value. */
function checkExpr(value: RhoAbiValueType, arg: string, charStringMode: boolean): string | undefined {
  if (value.kind === "scalar") {
    if (value.name === "char" && charStringMode) return `typeof ${arg} === "string" && oneChar(${arg})`;
    return SCALAR_CHECKS[value.name ?? ""]?.(arg);
  }
  if (value.kind === "string") return `typeof ${arg} === "string"`;
  return `${arg} instanceof Uint8Array`;
}

/**
 * The typed scalar-array kinds' glue machinery, one row per kind: the exact
 * typed-array class a validated argument may ride (`null` for bool — JS has
 * no boolean typed array, so `Array[bool]` takes only the plain `boolean[]`),
 * the element scalar whose law each plain-array element must satisfy, the
 * element-count bound keeping stride*len inside the i32 allocation ceiling,
 * and the element phrase a pointed TypeError names.
 */
interface ArrayElemInfo {
  /** The exact typed-array class (absent for bool: plain arrays only). */
  ctor: string | null;
  /** The element scalar name, whose SCALAR_CHECKS law a plain array walks. */
  scalar: string;
  /** The element-count bound (stride * len stays inside MAX_BYTES). */
  bound: number;
  /** The element phrase for the pointed TypeError. */
  elemExpected: string;
}

/**
 * The exact typed-array class a view-mode result hands out, per result
 * kind — the payload's own packing law. A Bytes or Array[byte] payload is
 * byte-packed and views as a `Uint8Array`; a typed scalar-array payload
 * views as the class at its slot width (the allocator's data buffers come
 * off `rho_raw_alloc`, 8-byte aligned, so the wide i64/f64 classes are as
 * legal as the word-width ones). `array-bool` is absent BY LAW, not by
 * omission: JS has no boolean typed array, and a plain `boolean[]` cannot
 * alias module memory — the one thing a view is — so a bool value cannot
 * cross as a view and the copy row (a fresh `boolean[]` both ways) stays
 * its only mapping. The configuration refuses a bool value by name.
 */
const VIEW_RESULT_CTORS: Record<string, string> = {
  bytes: "Uint8Array",
  "array-byte": "Uint8Array",
  "array-i32": "Int32Array",
  "array-i64": "BigInt64Array",
  "array-f32": "Float32Array",
  "array-f64": "Float64Array",
  "array-char": "Uint32Array",
};

/** The result kinds a view mode can spell (everything but `array-bool`). */
type ViewResultKind = "bytes" | "array-byte" | Exclude<RhoAbiArrayKind, "array-bool">;

/** The canonical class order of the generated `release(view)` signature. */
const VIEW_CLASS_ORDER = [
  "Uint8Array",
  "Int32Array",
  "BigInt64Array",
  "Float32Array",
  "Float64Array",
  "Uint32Array",
];

/** True when the boundary value can cross as a zero-copy view. */
function isViewableValue(value: RhoAbiValueType | undefined): boolean {
  return value !== undefined && VIEW_RESULT_CTORS[value.kind] !== undefined;
}

/** True when the value is Array[bool] — the one array kind no view can spell. */
function isBoolArrayValue(value: RhoAbiValueType | undefined): boolean {
  return value !== undefined && value.kind === "array-bool";
}

/** True when the boundary value is a char. */
function isChar(value: RhoAbiValueType | undefined): boolean {
  return value !== undefined && value.kind === "scalar" && value.name === "char";
}

/**
 * The human phrase a composite boundary value expects, for the TypeError
 * text (embedded in the descriptor as `x`, so the generated validator never
 * rebuilds one). The phrases name the type and spell the exact shape, so a
 * wrong object is refused with a message that says what to pass instead.
 */
function descExpected(value: RhoAbiValueType): string {
  if (value.kind === "struct") {
    const fields = value.fields.map((f) => f.name);
    return `a ${value.name} object with exactly the fields ${fields.join(", ")}`;
  }
  if (value.kind === "enum") {
    const bare = value.variants.filter((v) => v.payloads.length === 0).map((v) => JSON.stringify(v.name));
    const tagged = value.variants.filter((v) => v.payloads.length > 0).map((v) => v.name);
    const parts: string[] = [];
    if (bare.length > 0) parts.push(`a variant name string (${bare.join(" or ")})`);
    if (tagged.length > 0) parts.push(`a tagged object { tag: "name", f0, ... } (${tagged.join(", ")})`);
    return `a ${value.name} value — ${parts.join(", or ")}`;
  }
  if (value.kind === "option") {
    return `${descExpected(value.inner)} or null`;
  }
  if (value.kind === "result") {
    return `an Ok payload (${descExpected(value.ok)}) or a RhoError carrying the Err payload (${descExpected(value.err)})`;
  }
  return "a value this module's boundary table maps";
}

/** The scalar phrase a leaf descriptor validates with (mirrors `expectedOf`). */
const LEAF_EXPECTED: Readonly<Record<string, string>> = {
  i32: expectedOf({ kind: "scalar", name: "i32" }),
  i64: expectedOf({ kind: "scalar", name: "i64" }),
  f32: expectedOf({ kind: "scalar", name: "f32" }),
  f64: expectedOf({ kind: "scalar", name: "f64" }),
  byte: expectedOf({ kind: "scalar", name: "byte" }),
  char: expectedOf({ kind: "scalar", name: "char" }),
  bool: expectedOf({ kind: "scalar", name: "bool" }),
  string: expectedOf({ kind: "string" }),
  bytes: expectedOf({ kind: "bytes" }),
  "array-byte": expectedOf({ kind: "array-byte" }),
  "array-i32": arrayExpectedOf("array-i32"),
  "array-i64": arrayExpectedOf("array-i64"),
  "array-f32": arrayExpectedOf("array-f32"),
  "array-f64": arrayExpectedOf("array-f64"),
  "array-bool": arrayExpectedOf("array-bool"),
  "array-char": arrayExpectedOf("array-char"),
};

/**
 * The JS descriptor literal for one boundary value (the composite kinds
 * recursively): `k` is the kind, `x` the TypeError phrase a composite
 * validates with, and the shape records spell exactly what the section
 * carries — struct fields as [name, offset, value], enum variants as
 * [name, [offset, value] slots] (a variant's tag is its index, packed into
 * the type-tag word's high half: the +8 word reads `tag | (variant << 16)`,
 * payload slots from +12), option as `in`, result as `ok`/`err`. The
 * generated check/build/read helpers walk these literals; the data is
 * static, so the runtime cost is a property read per node.
 */
function descNode(value: RhoAbiValueType): unknown {
  if (
    value.kind === "scalar" || value.kind === "string" || value.kind === "bytes" || value.kind === "array-byte" ||
    isArrayValue(value)
  ) {
    return { k: value.kind === "scalar" ? (value.name ?? "i32") : value.kind };
  }
  if (value.kind === "struct") {
    return {
      k: "struct",
      n: value.name,
      s: value.size,
      t: value.tag,
      x: descExpected(value),
      f: value.fields.map((f) => [f.name, f.offset, descNode(f.value)]),
    };
  }
  if (value.kind === "enum") {
    return {
      k: "enum",
      n: value.name,
      s: value.size,
      t: value.tag,
      x: descExpected(value),
      v: value.variants.map((v) => [v.name, v.payloads.map((p) => [p.offset, descNode(p.value)])]),
    };
  }
  if (value.kind === "option") {
    return { k: "option", n: "Option", s: value.size, t: value.tag, x: descExpected(value), o: value.offset, in: descNode(value.inner) };
  }
  return {
    k: "result",
    n: "Result",
    s: value.size,
    t: value.tag,
    x: descExpected(value),
    oko: value.okOffset,
    ero: value.errOffset,
    ok: descNode(value.ok),
    err: descNode(value.err),
  };
}

function descLiteral(value: RhoAbiValueType): string {
  return JSON.stringify(descNode(value));
}

/**
 * True when a composite's shape reaches a typed scalar-array value anywhere
 * (a field, a variant slot, an Option inner, a Result arm): the composite
 * runtime's check/build/read trio then needs the array branch and its
 * shared ARR/ELEM_CHECK tables.
 */
function containsArrayValue(value: RhoAbiValueType): boolean {
  if (isArrayValue(value)) return true;
  if (value.kind === "struct") return value.fields.some((f) => containsArrayValue(f.value));
  if (value.kind === "enum") return value.variants.some((v) => v.payloads.some((p) => containsArrayValue(p.value)));
  if (value.kind === "option") return containsArrayValue(value.inner);
  if (value.kind === "result") return containsArrayValue(value.ok) || containsArrayValue(value.err);
  return false;
}

/**
 * True when an import needs the glue's wrapper: a rich value anywhere
 * (decoded parameters in, allocated results out through the module's own
 * rho_abi_alloc) or a bool cell (the JS boolean <-> wasm i32 conversion the
 * declarations spell). An extern with neither passes through untouched.
 */
function needsImportWrapper(imp: RhoAbiImport): boolean {
  const hasBool = (v: RhoAbiValueType | undefined): boolean =>
    v !== undefined && v.kind === "scalar" && v.name === "bool";
  return (
    imp.params.some((p) => p.kind !== "scalar" || hasBool(p)) ||
    (imp.result !== undefined && (imp.result.kind !== "scalar" || hasBool(imp.result)))
  );
}

/**
 * The view-mode values one export takes, resolved and validated against the
 * module's own signature (see `GlueViewSpec`): exactly the row the glue's
 * declarations and its view machinery both read, so the generated `.d.ts`
 * cannot name a view the JS does not hand out.
 */
export interface GlueResolvedViews {
  /** Parameter positions in view mode (validated viewable parameters). */
  params: number[];
  /** True when the export's result takes the mode. */
  result: boolean;
  /** The result's kind, when the result takes the mode. */
  resultKind?: ViewResultKind;
}

/**
 * Resolve the per-export configuration against the module's own signatures:
 * a view key must name an existing buffer parameter (`argN`) or a buffer
 * result, and a char mapping must name an export that carries a char. A
 * configuration that names anything else is a build-time `GlueConfigError` —
 * the manifest is strict, and the glue it describes must exist.
 */
function resolveBoundaryConfig(
  abi: RhoAbi,
  declaredNames: Set<string>,
  views: GlueViewSpec | undefined,
  chars: GlueCharSpec | undefined,
): Map<string, GlueResolvedViews> {
  const byName = new Map<string, RhoAbiExport>();
  for (const exp of abi.exports) byName.set(exp.name, exp);

  const resolved = new Map<string, GlueResolvedViews>();
  if (views !== undefined) {
    for (const [name, spec] of Object.entries(views)) {
      const exp = byName.get(name);
      if (exp === undefined || exp.kind !== "fn" || !declaredNames.has(name)) {
        throw new GlueConfigError(`web.views.${name}: no exported function '${name}' in this module`);
      }
      if (spec === true) {
        const params = exp.params.map((p, i) => (isViewableValue(p) ? i : -1)).filter((i) => i >= 0);
        const result = isViewableValue(exp.result);
        if (params.length === 0 && !result) {
          const hasBool = exp.params.some(isBoolArrayValue) || isBoolArrayValue(exp.result);
          throw new GlueConfigError(
            `web.views.${name}: the export has no value that can cross as a view` +
              ` (Bytes/Array[byte] and the typed scalar arrays except bool)` +
              (hasBool ? " — Array[bool] has no JavaScript typed array, so a bool value cannot cross as a view" : ""),
          );
        }
        resolved.set(name, {
          params,
          result,
          ...(result ? { resultKind: exp.result!.kind as ViewResultKind } : {}),
        });
      } else {
        if (typeof spec !== "object" || Array.isArray(spec)) {
          throw new GlueConfigError(
            `web.views.${name}: must be true or a table keyed arg0.../result, found ${typeof spec}`,
          );
        }
        const params: number[] = [];
        let result = false;
        for (const [key, value] of Object.entries(spec)) {
          if (value !== true) {
            throw new GlueConfigError(`web.views.${name}.${key}: must be true — list only the values that cross as views`);
          }
          if (key === "result") {
            if (isBoolArrayValue(exp.result)) {
              throw new GlueConfigError(
                `web.views.${name}.result: Array[bool] has no JavaScript typed array — a boolean[] cannot alias module memory, so a bool result cannot cross as a view`,
              );
            }
            if (!isViewableValue(exp.result)) {
              throw new GlueConfigError(
                `web.views.${name}.result: the export's result is not a value that crosses as a view` +
                  ` (Bytes/Array[byte] and the typed scalar arrays except bool)`,
              );
            }
            result = true;
          } else if (/^arg\d+$/.test(key)) {
            const i = Number(key.slice(3));
            if (i >= exp.params.length) {
              throw new GlueConfigError(
                `web.views.${name}.${key}: the export has ${exp.params.length} parameter${exp.params.length === 1 ? "" : "s"}`,
              );
            }
            if (isBoolArrayValue(exp.params[i])) {
              throw new GlueConfigError(
                `web.views.${name}.${key}: parameter ${i} is Array[bool] — bool has no JavaScript typed array, so it cannot cross as a view`,
              );
            }
            if (!isViewableValue(exp.params[i])) {
              throw new GlueConfigError(
                `web.views.${name}.${key}: parameter ${i} is not a value that crosses as a view` +
                  ` (Bytes/Array[byte] and the typed scalar arrays except bool)`,
              );
            }
            params.push(i);
          } else {
            throw new GlueConfigError(
              `web.views.${name}.${key}: unknown value key — name a parameter as arg0, arg1, ... or the result`,
            );
          }
        }
        if (params.length === 0 && !result) {
          throw new GlueConfigError(`web.views.${name}: names no value — set true, or list arg0.../result keys`);
        }
        resolved.set(name, {
          params,
          result,
          ...(result ? { resultKind: exp.result!.kind as ViewResultKind } : {}),
        });
      }
    }
  }

  if (chars !== undefined) {
    for (const [name, mapping] of Object.entries(chars)) {
      const exp = byName.get(name);
      if (exp === undefined || exp.kind !== "fn" || !declaredNames.has(name)) {
        throw new GlueConfigError(`web.chars.${name}: no exported function '${name}' in this module`);
      }
      if (mapping !== "string") {
        throw new GlueConfigError(`web.chars.${name}: invalid mapping '${mapping}' — use "string"`);
      }
      const hasChar =
        exp.params.some(isChar) || isChar(exp.result);
      if (!hasChar) {
        throw new GlueConfigError(`web.chars.${name}: the export has no char parameter or result to map`);
      }
    }
  }

  return resolved;
}

/** What `generateGlueDeclarations` produced for one module. */
export interface GlueDeclarationResult {
  /** The full `.d.ts` text for the glue's surface, newline-terminated. */
  text: string;
  /** How many module methods the module object's interface declares. */
  exports: number;
}

/** Options of `generateGlueDeclarations` — all optional. */
export interface GlueDeclarationOptions {
  /**
   * The module's name (the manifest's `module-name`, say), named in a header
   * line of the generated text, and — since the surface names carry it as a
   * prefix (see `rhoTsNames`) — the source of every exported type name and
   * of the `load<P>` function's name. An unnamed module keeps the legacy
   * bare spellings (`RhoModule`, `RhoError`, `RhoImports`, `LoadOptions`,
   * `load`).
   */
  moduleName?: string;
  /**
   * The per-export char mapping ([web.chars]): for each export mapped to
   * strings, the char positions it maps — `params` lists the parameter
   * positions, `result` says the result maps too. A mapped position spells
   * `string` instead of the code-point `number`. `generateGlue` builds this
   * from the manifest's `[web.chars]` table; a caller outside the CLI passes
   * its own resolved configuration in the same shape.
   */
  charStrings?: Map<string, { params: number[]; result: boolean }>;
  /**
   * The resolved view-mode values per export (see `GlueResolvedViews`): an
   * export with a view-mode result carries the lifetime law in its doc
   * comment — the result type itself keeps the copy mode's identity, the
   * exact class over the payload region (`Uint8Array` for the byte-packed
   * kinds, `Int32Array`/`BigInt64Array`/`Float32Array`/`Float64Array`/
   * `Uint32Array` at the typed scalar arrays' slot widths) — and the
   * `release` signature spells the union of the classes the module's
   * views actually use. `generateGlue` builds this from the manifest's
   * `[web.views]` table, validated against the module's own signatures.
   */
  views?: Map<string, GlueResolvedViews>;
  /**
   * The module exports `rho_abi_reset` — the whole-heap reset build
   * (`[build] heap-reset` in the manifest). The declarations add a
   * `reset()` method carrying the view law: it drops every heap object
   * (each Drop hook exactly once), rewinds the allocator, and answers the
   * objects dropped, and it refuses while any view the glue handed out is
   * live — the rewind frees the very memory every view wraps.
   */
  reset?: boolean;
  /**
   * The module declares `rho_process` imports (std/process): the
   * declarations add the host's interruption handle —
   * `setCancelled(flag?)` sets (or, with false, clears) the flag the
   * module's `cancelled()` poll reads.
   */
  process?: boolean;
  /**
   * The dynamic-core shape (`rho build --lib`): the load options carry the
   * required `core` instance (the CoreExports interface spells what the
   * loader reads off it: the shared memory, the heap-pointer global, the
   * identity hash), and the module object interface gains one constructor
   * property per exported type (`typeClasses`).
   */
  dynamic?: GlueDynamicSpec;
  /**
   * The exported-type class surfaces (the dynamic shape's law): one entry
   * per `#[export]`-annotated type with a class on the module object — the
   * JS name, the shape record, and the kind.
   */
  typeClasses?: (
    | { jsName: string; kind: "struct"; value: Extract<RhoAbiValueType, { kind: "struct" }> }
    | { jsName: string; kind: "enum"; value: Extract<RhoAbiValueType, { kind: "enum" }> }
  )[];
  /**
   * The module's file name as it sits beside the glue (`app.wasm`), spelled
   * in the `load` declaration's doc comment and in the parameter's
   * optionality: with it the glue reads the sibling module when `load` is
   * called without the bytes, so the signature is
   * `load(source?: BufferSource | null, ...)`; without it the bytes stay
   * required (`load(source: BufferSource, ...)`), byte-identical to the
   * text an embedded glue has always declared.
   */
  wasmName?: string;
}

/**
 * The declaration-side namer for composite boundary values: deduplicates a
 * module's structs and enums into TypeScript type names and records the
 * `interface`/`type` lines each name declares. A named module's composites
 * carry its prefix (`rhoTsNames`: module `app` declares `struct Point` as
 * `AppPoint`), so two modules' composites cannot collide in one importing
 * source; a composite whose prefixed name would take a derived name's spot
 * (`rho struct RhoModule` under module `app`) deterministically suffixed
 * `_2`, `_3`, ... — the derived names are reserved first. An unnamed module
 * keeps the legacy bare spellings. A `Result` never names a type of its own
 * — it spells as the Ok arm's type (results) or `T | <P>RhoError<E>`
 * (parameters), the mapping table's row.
 */
class CompositeTsTypes {
  /** Names taken across the whole generated file (the derived names first). */
  private readonly taken: Set<string>;
  /** JSON key of a composite descriptor -> its TypeScript type name. */
  private readonly byKey = new Map<string, string>();
  /** The `export interface`/`export type` lines, in first-use order. */
  readonly decls: string[] = [];
  /** True once a Result-shaped value crossed (the error class is emitted). */
  hasResult = false;

  constructor(private readonly names: RhoTsNames) {
    // The glue's own surface reserves its names before any composite interns:
    // the module interface, the Err carrier, the imports interface and the
    // load options (the load function is a value, and a composite is always
    // PascalCased, so the two namespaces cannot meet).
    this.taken = new Set<string>([names.module, names.error, names.imports, names.loadOptions]);
  }

  /** Sanitize a declared rho name into a TypeScript type name, uniquely. */
  private intern(rawName: string, key: string): string {
    const known = this.byKey.get(key);
    if (known !== undefined) return known;
    let name: string;
    if (this.names.prefix === "") {
      // The un-namespaced legacy shape: the declared name, sanitized.
      name = rawName.replace(/[^A-Za-z0-9_$]/g, "_");
      if (/^[0-9]/.test(name)) name = `_${name}`;
      if (TS_RESERVED.has(name)) name = `${name}_`;
    } else {
      // The module's prefix plus the declared name, PascalCased per part:
      // every type name in the file opens with the prefix, by construction.
      const parts = rawName.split(/[^A-Za-z0-9_$]+/).filter((part) => part !== "");
      name =
        this.names.prefix +
        parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
      if (!/^[A-Za-z_$]/.test(name)) name = `_${name}`;
      if (TS_RESERVED.has(name)) name = `${name}_`;
    }
    let candidate = name;
    for (let i = 2; this.taken.has(candidate); i++) candidate = `${name}_${i}`;
    this.taken.add(candidate);
    this.byKey.set(key, candidate);
    return candidate;
  }

  /**
   * The TypeScript type text for one boundary value, registering
   * declarations. `side` spells the position the value rides: the PARAMETER
   * side carries the glue's i64 law (`bigint | number` — a safe integer
   * number converts on the way in), the RESULT side keeps the exact row
   * (`bigint` — reads come back exact). The side flows through the
   * non-interned kinds (an Option's inner recurses with its position's
   * side); the interned struct/enum interfaces pin their fields to the
   * parameter side, since one deduped shape serves both positions — a
   * struct's i64 field spells the union whichever way the struct itself
   * crosses, the honest spelling of what the validator accepts.
   */
  type(value: RhoAbiValueType, side: "param" | "result" = "param"): string {
    if (value.kind === "scalar") {
      if ((value.name === "i64" || value.name === "u64") && side === "param") return "bigint | number";
      return RHO_SCALAR_TS_TYPES[value.name ?? ""] ?? "number";
    }
    if (value.kind === "string") return "string";
    if (value.kind === "bytes" || value.kind === "array-byte") return "Uint8Array";
    // A typed scalar-array field or payload spells the parameter union —
    // the host may hand the plain array or the exact typed-array class
    // (an Array[i64]'s plain leg may carry safe integer numbers).
    if (isArrayValue(value)) return RHO_ARRAY_TS_TYPES[value.kind].param;
    if (value.kind === "struct") {
      const key = JSON.stringify(value);
      const name = this.intern(value.name, key);
      if (!this.decls.some((line) => line.startsWith(`export interface ${name} `))) {
        const fields = value.fields.map((f) => {
          const keyOk = TS_IDENTIFIER.test(f.name) && !TS_RESERVED.has(f.name);
          return `  ${keyOk ? f.name : JSON.stringify(f.name)}: ${this.type(f.value)};`;
        });
        this.decls.push(`export interface ${name} {`, ...fields, "}");
      }
      return name;
    }
    if (value.kind === "enum") {
      const key = JSON.stringify(value);
      const name = this.intern(value.name, key);
      if (!this.decls.some((line) => line === `export type ${name} =`)) {
        const members = value.variants.map((v) => {
          if (v.payloads.length === 0) return JSON.stringify(v.name);
          const fields = v.payloads.map((p, i) => `f${i}: ${this.type(p.value)}`).join("; ");
          return `{ tag: ${JSON.stringify(v.name)}; ${fields} }`;
        });
        this.decls.push(`export type ${name} =`);
        members.forEach((member, i) => {
          this.decls.push(i === members.length - 1 ? `  | ${member};` : `  | ${member}`);
        });
      }
      return name;
    }
    if (value.kind === "option") {
      return `${this.type(value.inner, side)} | null`;
    }
    // result: the Err arm rides the module's error class, its payload the type arg.
    // (A parameter's Err arm is handed back as a value — the parameter side's
    // union law applies to its Ok arm; a RESULT's Ok arm is read, never
    // written, and spells the exact row through `resultType` below.)
    this.hasResult = true;
    return `${this.type(value.ok)} | ${this.names.error}<${this.type(value.err)}>`;
  }

  /**
   * The class-surface names (the dynamic shape's law): the constructor
   * interface and — a struct — the instance interface, interned like every
   * other type name so two modules' generated files still cannot collide.
   */
  typeClassName(rawName: string, value: RhoAbiValueType, which: "ctor" | "obj"): string {
    return this.intern(`${rawName} ${which === "ctor" ? "Ctor" : "Obj"}`, `class-${which}:${JSON.stringify(value)}`);
  }

  /** The result-side spelling: an Ok value; the Err arm is the throw. */
  resultType(value: RhoAbiValueType): { text: string; errText?: string } {
    if (value.kind !== "result") return { text: this.type(value, "result") };
    this.hasResult = true;
    const ok = this.type(value.ok, "result");
    const err = this.type(value.err);
    return { text: ok, errText: err };
  }
}

/**
 * The glue-flavored declarations: an async `load` function (the module's
 * name rides along: `loadApp` for module `app`) resolving to the module
 * object interface (`AppRhoModule`) with one method per export plus a
 * `liveObjects()` leak counter and — when any export crosses a buffer result
 * as a view — a `release(view)` for the objects those views wrap, and —
 * when the build carries the whole-heap reset — a `reset()` that refuses
 * while any view it handed out is live — and the
 * imports interface (`AppRhoImports`) for the module's externs with the
 * import-side spelling the glue enforces (a rich result carries `| null`, the
 * allocation-failure report — one law, `rhoValueTsType`'s `"glue-import"`
 * flavor). Every name derives from the module's via `rhoTsNames`, so two
 * modules' glues import into one TypeScript source with no identifier
 * collisions; an unnamed module keeps the legacy bare spellings. The walk
 * and skip rules are the compiler's raw flavor's (see `walkDeclarableMethods`,
 * called by the caller so its skip list can gate the glue's own method
 * surface); the shape is the glue's, which is why this text is generated
 * beside the glue rather than in the compiler. The i64 row carries the
 * glue's parameter law: a parameter spells `bigint | number` (the wrapper
 * converts a safe integer number with BigInt(v) before anything crosses),
 * a result — scalar or a Result's Ok arm — spells `bigint`, exact past 2^53
 * where number would round. The per-export configuration
 * is applied on top of the boundary table's spellings: a char position with
 * the string mapping spells `string`, a view-mode method carries the
 * lifetime law in its doc comment. Composite values spell through their
 * section shapes: a struct an `interface`, an enum a discriminated union,
 * `Option[T]` as `T | null`, and a `Result` as the Ok arm with a `@throws`
 * doc (parameters take `T | <P>RhoError<E>`, the Err arm handed back as the
 * module's own error class).
 *
 * Exported so a host embedding the glue — `@play-rho/vite-plugin` does —
 * spells its import surface from the same law instead of re-reading the ABI.
 */
export function generateGlueDeclarations(
  walked: NonNullable<ReturnType<typeof walkDeclarableMethods>>,
  opts?: GlueDeclarationOptions,
): GlueDeclarationResult {
  const who = walked.compilerVersion !== "" ? `rho ${walked.compilerVersion}` : "rho";
  const names = rhoTsNames(opts?.moduleName);
  const lines = [
    `// Generated by ${who} from the module's rho_abi section — do not edit.`,
    `// rho ABI version ${walked.version}.`,
  ];
  if (opts?.moduleName !== undefined) {
    lines.push(`// Module: ${opts.moduleName}.`);
    // The cross-module naming law, visible in every artifact: a host that
    // consumes two libraries can always see WHY the generated names cannot
    // collide.
    lines.push(
      `// This file's type names (${names.module}, ${names.error}, ${names.imports}, ${names.loadOptions}, ${names.load}) carry the module's name as a prefix: two modules' generated files import into one TypeScript source without identifier collisions.`,
    );
  }
  const hasViews = opts?.views !== undefined && [...opts.views.values()].some((v) => v.result);
  const types = new CompositeTsTypes(names);
  const declared = walked.methods.map((method) => {
    const charInfo = opts?.charStrings?.get(method.name);
    const rawParam = (i: number): RhoAbiValueType | undefined => method.rawParams[i];
    // The parameters' spelled names, one law with the raw flavor: the ABI
    // v2 source name when it is a legal, unclaimed binding name, else the
    // positional fallback (`tsParamName`).
    const paramTaken = new Set<string>();
    const paramNames = method.params.map((_, i) => tsParamName(method.paramNames[i], i, paramTaken));
    const params = method.params.map((t, i) => {
      const raw = rawParam(i);
      // A composite parameter spells through its shape (the char mapping is
      // a top-level scalar configuration and never meets one).
      if (raw !== undefined && isObjectValue(raw)) return types.type(raw);
      return charInfo !== undefined && charInfo.params.includes(i) && t === "number" ? "string" : t;
    });
    // ABI v4's trailing defaults: the declaration marks the parameter
    // optional (`width?: number`) and the wrapper's JS binding carries the
    // same constant as its own parameter default, so an omitted argument
    // fills before validation — the same value the module's rho call sites
    // inline.
    const paramDefaults = method.paramDefaults ?? [];
    const paramsDeclared = params.map((t, i) => {
      const optional = paramDefaults[i] !== undefined ? "?" : "";
      return `${paramNames[i]}${optional}: ${t}`;
    });
    const viewInfo = opts?.views?.get(method.name);
    // A view-mode result keeps its copy-mode type's identity (a typed array
    // over module memory) but spells the shape the payload's own law gives
    // it: byte-packed Bytes and byte-packed Array[byte] are both a
    // Uint8Array (one byte per element).
    let result = method.result;
    let throwsDoc: string | undefined;
    if (method.rawResult !== undefined && isObjectValue(method.rawResult)) {
      if (method.rawResult.kind === "result") {
        const spelled = types.resultType(method.rawResult);
        result = spelled.text;
        if (spelled.errText !== undefined) {
          throwsDoc = `${names.error}<${spelled.errText}>`;
        }
      } else {
        result = types.type(method.rawResult, "result");
      }
    } else if (method.rawResult !== undefined && isArrayValue(method.rawResult)) {
      // A typed scalar-array result comes back as exactly the typed-array
      // class the glue builds (a fresh JS-owned copy, never a view over
      // module memory) — or the plain boolean[] for Array[bool].
      result = RHO_ARRAY_TS_TYPES[method.rawResult.kind].result;
    } else {
      result =
        viewInfo !== undefined && viewInfo.result && viewInfo.resultKind === "array-byte"
          ? "Uint8Array"
          : charInfo !== undefined && charInfo.result && method.result === "number"
            ? "string"
            : method.result;
    }
    const docs: string[] = [];
    if (throwsDoc !== undefined) {
      docs.push(
        "  /** @throws " +
          throwsDoc +
          " when the result is Err — the Err payload rides the error's `payload`",
        "   *  property, converted by the boundary's rules; an Ok resolves to the value.",
        "   */",
      );
    }
    if (viewInfo !== undefined && viewInfo.result) {
      docs.push(
        "  /** Zero-copy view over module memory: valid until a call that may grow memory",
        "   *  (a growth detaches it — byteLength then reads 0) or until release(view).",
        "   *  Copy out (slice()) to keep the values past either.",
        "   */",
      );
    }
    if (charInfo !== undefined) {
      docs.push(
        "  /** char mapped to a one-character string ([web.chars]): a parameter holds exactly",
        "   *  one code point (astral included); a result outside the scalar range reads as",
        '   *  U+FFFD. The default mapping is the code point number.',
        "   */",
      );
    }
    return [...docs, `  ${method.name}(${paramsDeclared.join(", ")}): ${result};`];
  });

  // The `#[export]`-annotated types (ABI v7's type table): a type the module
  // exports by annotation declares its shape even when no export's signature
  // mentions it — JavaScript constructs it through the same `rho_abi_alloc_obj`
  // records the signature composites use. Interned through the same table, so
  // a type both annotated and signature-reached declares once.
  for (const value of walked.types) {
    types.type(value);
  }
  if (types.decls.length > 0 || types.hasResult) {
    lines.push("");
    lines.push("// The composite boundary values this module's signatures name (rho_abi v1),");
    lines.push("// plus the #[export]-annotated types (ABI v7's type table):");
    lines.push("// a struct as an interface, an enum as a discriminated union (payload-less");
    lines.push("// variants are their name strings), Option as `T | null`, and a Result's Err");
    lines.push(`// arm as the ${names.error} class below.`);
    lines.push(...types.decls);
    if (types.hasResult) {
      lines.push(
        "/**",
        " * The typed error an export's Err arm throws (and a parameter's Err arm hands",
        ` * back): the stable \`name\` is "RhoError" and \`payload\` carries the converted`,
        " * Err value, per the module's own signature.",
        " */",
        `export declare class ${names.error}<E = unknown> extends Error {`,
        '  name: "RhoError";',
        "  payload: E;",
        "  constructor(payload: E, message?: string);",
        "}",
      );
    }
  }

  if (walked.methods.length > 0 || types.decls.length > 0) lines.push("");
  lines.push(`export interface ${names.module} {`);
  lines.push(...declared.flat());
  if (hasViews) {
    lines.push(
      "  /** Releases the module-owned object a view wraps (the view law's rho_abi_free):",
      "   *  never calling it leaks, and liveObjects() shows the leak; a copy or an",
      "   *  already-released view is refused with a TypeError.",
      "   */",
    );
    // The signature spells exactly the classes this module's views use —
    // byte views alone keep the bare Uint8Array, a typed view adds its
    // class — in one canonical order.
    const viewClasses = new Set<string>();
    for (const v of opts!.views!.values()) {
      if (v.result) viewClasses.add(VIEW_RESULT_CTORS[v.resultKind ?? "bytes"]!);
    }
    const union = VIEW_CLASS_ORDER.filter((c) => viewClasses.has(c)).join(" | ");
    lines.push(`  release(view: ${union}): void;`);
  }
  if (opts?.reset) {
    lines.push(
      "  /** The whole-heap reset ([build] heap-reset): drops every heap object",
      "   *  (each Drop hook exactly once), rewinds the allocator, and answers the",
      "   *  objects dropped. Legal only while the host holds no view — a live",
      "   *  view (release(view) first) refuses the call with a TypeError.",
      "   */",
    );
    lines.push("  reset(): number;");
  }
  if (opts?.process) {
    lines.push(
      "  /** The host's interruption handle (std/process): sets the flag the",
      "   *  module's cancelled() poll reads; setCancelled(false) clears it.",
      "   */",
    );
    lines.push("  setCancelled(flag?: boolean): void;");
  }
  lines.push("  /** Live heap objects — the module's exit-time leak counter. */");
  lines.push("  liveObjects(): number;");
  lines.push("  /** The build identity the module's rho_abi section records ('' when the build named none). */");
  lines.push("  buildId: string;");
  lines.push(
    "  /** The trap law's answer after a trapped call: the trap record's kind",
    "   *  (0 = none pending — a fresh module, or cleared by a fresh main run;",
    "   *  the record stays pending across clean calls) and the trapped call's",
    "   *  surviving allocations — an upper bound on what the trap leaked,",
    "   *  exact when read right after the trap. The heap stays valid; a",
    "   *  stateful kernel is re-instantiated, a stateless one may continue.",
    "   */",
  );
  lines.push("  trapState(): { kind: number; leaked: number };");
  if (opts?.typeClasses !== undefined) {
    for (const t of opts.typeClasses) {
      lines.push(`  /** The exported type's constructor surface (\`${t.jsName}.new(...)\` — the class law, spec/abi.md chapter 5). */`);
      lines.push(`  ${t.jsName}: ${types.typeClassName(t.jsName, t.value, "ctor")};`);
    }
  }
  lines.push("}");

  // The exported-type class interfaces: one constructor interface per type
  // (its `new` plus — an enum — the per-variant builders) and, for a
  // struct, the instance interface (field accessors and the release). An
  // instance assigns wherever the plain value interface is expected (the
  // accessors ARE the fields); `free()` is the host's release for a value
  // it constructed and never handed to the module.
  if (opts?.typeClasses !== undefined) {
    for (const t of opts.typeClasses) {
      const ctorName = types.typeClassName(t.jsName, t.value, "ctor");
      if (t.value.kind === "struct") {
        const objName = types.typeClassName(t.jsName, t.value, "obj");
        const valueName = types.type(t.value);
        const fields = t.value.fields.map((f) => {
          const keyOk = TS_IDENTIFIER.test(f.name) && !TS_RESERVED.has(f.name);
          const ft = types.type(f.value);
          return `  ${keyOk ? f.name : JSON.stringify(f.name)}: ${ft};`;
        });
        lines.push("");
        lines.push(`/** The \`${t.jsName}\` instance the module's class surface constructs: the fields as accessors, plus \`free()\` — the release for a value the host constructed and never handed to the module (one a call consumed is the module's; freeing twice corrupts the heap the way a double \`drop\` in rho would). Assigns wherever the plain \`${valueName}\` shape is expected. */`);
        lines.push(`export interface ${objName} {`);
        lines.push(...fields);
        lines.push("  free(): void;");
        lines.push("}");
        lines.push("");
        lines.push(`/** Constructs the module's \`${t.jsName}\`: \`new\` builds a validated instance from the plain shape. */`);
        lines.push(`export interface ${ctorName} {`);
        lines.push(`  new: (fields: ${valueName}) => ${objName};`);
        lines.push("}");
      } else {
        const valueName = types.type(t.value);
        lines.push("");
        lines.push(`/** Constructs the module's \`${t.jsName}\` values: \`new\` validates and returns the plain tagged shape; each variant builder fills and validates its payload. */`);
        lines.push(`export interface ${ctorName} {`);
        lines.push(`  new: (value: ${valueName}) => ${valueName};`);
        for (const v of t.value.variants) {
          if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(v.name) || TS_RESERVED.has(v.name)) continue;
          const params = v.payloads.map((pl, i) => `f${i}: ${types.type(pl.value)}`).join(", ");
          lines.push(`  ${v.name}: (${params}) => ${valueName};`);
        }
        lines.push("}");
      }
    }
  }

  // The import surface, keyed by the module names the import section
  // carries. A rich value crosses in the GLUE's natural spelling: a string
  // parameter arrives decoded, a buffer parameter as a live Uint8Array view
  // (the borrow law in the doc), and a rich result is the JS value the glue
  // allocates through the module's own rho_abi_alloc — with `null` spelled
  // as the allocation-failure report. Scalars spell exactly as the exports
  // do (a `char` is its code point number; the [web.chars] mapping is an
  // export configuration and does not apply here).
  if (walked.imports.length > 0) {
    lines.push("");
    lines.push("/**");
    lines.push(" * The host functions this module imports (its `extern` declarations), keyed");
    lines.push(" * by the module names the import section carries — pass them through");
    lines.push(" * `load`'s `options.imports`.");
    lines.push(" *");
    lines.push(" * A rich parameter (string / Uint8Array) is BORROWED for the call only:");
    lines.push(" * the module owns the object and releases it itself, the buffer view reads");
    lines.push(" * module memory directly, and neither survives past the call (a growth");
    lines.push(" * detaches every view over module memory). A rich result may be a plain");
    lines.push(" * JS string / Uint8Array — the glue allocates it through the module's own");
    lines.push(" * rho_abi_alloc and the module owns the object from the call on — or");
    lines.push(" * `null` to report allocation failure, which traps the call (kind-6");
    lines.push(" * record). Anything else raises TypeError naming the import before");
    lines.push(" * anything crosses.");
    lines.push(" */");
    lines.push(`export interface ${names.imports} {`);
    const byModule = new Map<string, RhoAbiImport[]>();
    for (const imp of walked.imports) {
      const group = byModule.get(imp.module);
      if (group === undefined) byModule.set(imp.module, [imp]);
      else group.push(imp);
    }
    for (const [mod, group] of byModule) {
      lines.push(`  ${JSON.stringify(mod)}: {`);
      for (const imp of group) {
        const paramTaken = new Set<string>();
        const params = imp.params
          .map((t, i) => `${tsParamName(imp.paramNames[i], i, paramTaken)}: ${rhoValueTsType(t) ?? "number"}`)
          .join(", ");
        // The import-side spelling is one law, `rhoValueTsType`'s
        // `"glue-import"` flavor: a rich result spells `| null` — the
        // allocation-failure report the wrapper's 0 crossing carries — and
        // a scalar result spells exactly as the exports do.
        const result = imp.result === undefined ? "void" : (rhoValueTsType(imp.result, "glue-import") ?? "number");
        lines.push(`    ${JSON.stringify(imp.name)}(${params}): ${result};`);
      }
      lines.push("  };");
    }
    lines.push("}");
    lines.push("");
    lines.push(`export interface ${names.loadOptions} {`);
    if (opts?.dynamic !== undefined) {
      lines.push("  /** The core instance's exports this dynamic library loads against (see " + names.coreExports + "). */");
      lines.push(`  core: ${names.coreExports};`);
    }
    lines.push("  /** Receives the program's fd 1/fd 2 text, one call per write. */");
    lines.push("  write?: (text: string, fd: number) => void;");
    lines.push("  /** Serves stdin bytes for readLine(); null ends the input. */");
    lines.push("  read?: () => Uint8Array | null;");
    lines.push(`  /** The host functions this module imports (see ${names.imports}). */`);
    lines.push(`  imports?: ${names.imports};`);
    lines.push("}");
    if (opts?.dynamic !== undefined) {
      lines.push("");
      lines.push("/**");
      lines.push(" * The core instance a dynamic library loads against: a core provider build's");
      lines.push(" * exports object (" + "spec/abi.md chapters 6 and 9" + "). The loader reads the");
      lines.push(" * shared memory (grows it over the module's static data), the heap-pointer");
      lines.push(" * global (aims the shared heap above the static data), and the identity");
      lines.push(" * export (the toolchain version pair — the loader refuses a core whose");
      lines.push(" * major differs or whose minor does not meet the module's, naming both).");
      lines.push(" */");
      lines.push(`export interface ${names.coreExports} {`);
      lines.push("  readonly memory: WebAssembly.Memory;");
      lines.push('  readonly g_heap_ptr: WebAssembly.Global<"i32">;');
      lines.push(`  ${CORE_VERSION_EXPORT}(): bigint;`);
      lines.push("  readonly [field: string]: unknown;");
      lines.push("}");
    }
  } else {
    lines.push("");
    lines.push(`export interface ${names.loadOptions} {`);
    if (opts?.dynamic !== undefined) {
      lines.push("  /** The core instance's exports this dynamic library loads against (see " + names.coreExports + "). */");
      lines.push(`  core: ${names.coreExports};`);
    }
    lines.push("  /** Receives the program's fd 1/fd 2 text, one call per write. */");
    lines.push("  write?: (text: string, fd: number) => void;");
    lines.push("  /** Serves stdin bytes for readLine(); null ends the input. */");
    lines.push("  read?: () => Uint8Array | null;");
    lines.push("  /** Extra host imports for `extern` declarations, keyed module.field. */");
    lines.push("  imports?: WebAssembly.Imports;");
    lines.push("}");
    if (opts?.dynamic !== undefined) {
      lines.push("");
      lines.push("/**");
      lines.push(" * The core instance a dynamic library loads against: a core provider build's");
      lines.push(" * exports object (" + "spec/abi.md chapters 6 and 9" + "). The loader reads the");
      lines.push(" * shared memory (grows it over the module's static data), the heap-pointer");
      lines.push(" * global (aims the shared heap above the static data), and the identity");
      lines.push(" * export (the toolchain version pair — the loader refuses a core whose");
      lines.push(" * major differs or whose minor does not meet the module's, naming both).");
      lines.push(" */");
      lines.push(`export interface ${names.coreExports} {`);
      lines.push("  readonly memory: WebAssembly.Memory;");
      lines.push('  readonly g_heap_ptr: WebAssembly.Global<"i32">;');
      lines.push(`  ${CORE_VERSION_EXPORT}(): bigint;`);
      lines.push("  readonly [field: string]: unknown;");
      lines.push("}");
    }
  }
  lines.push("");
  if (opts?.wasmName !== undefined) {
    lines.push("/**");
    lines.push(` * Instantiates the module once and returns one validated method per export.`);
    lines.push(` * The first argument is the module's bytes — or the load options themselves:`);
    lines.push(` * called without the bytes, ${names.load} reads ${opts.wasmName} from beside`);
    lines.push(" * this file (Node fs or fetch), so `load({ write })` needs no positional");
    lines.push(" * null. Pass the bytes explicitly when the module lives elsewhere.");
    lines.push(" */");
    lines.push(
      `export declare function ${names.load}(source?: BufferSource | ${names.loadOptions} | null, options?: ${names.loadOptions}): Promise<${names.module}>;`,
    );
  } else {
    lines.push(
      `export declare function ${names.load}(source: BufferSource, options?: ${names.loadOptions}): Promise<${names.module}>;`,
    );
  }
  return { text: lines.map((line) => `${line}\n`).join(""), exports: walked.methods.length };
}

/** The largest buffer the glue will ask the module to allocate, in bytes. */
const MAX_BYTES = 2147483647;
/**
 * The largest `Array[byte]` the glue will ask the module to allocate: the
 * array is byte-packed (one byte per element), so the allocation is `len`
 * bytes under the same i32 ceiling the byte kinds answer to.
 */
const MAX_ELEMS = MAX_BYTES;
/**
 * The largest element count per typed scalar-array kind: a word-slot kind
 * (i32, f32, bool, char) allocates 4*len bytes, a wide kind (i64, f64)
 * 8*len — both stay inside the i32 ceiling the allocator answers to.
 */
const MAX_WORDS = Math.floor(MAX_BYTES / 4);
const MAX_WIDE = Math.floor(MAX_BYTES / 8);

/**
 * The typed scalar-array kinds' glue machinery (see `ArrayElemInfo`), keyed
 * by the section's own kind name: the exact typed-array class a validated
 * argument may ride, the element scalar whose law each plain-array element
 * walks, the element-count bound, and the element phrase a pointed
 * TypeError names. The copy machinery per kind (the typed-array write and
 * read expressions) is emitted from these rows.
 */
const ARRAY_ELEM_INFO: Record<RhoAbiArrayKind, ArrayElemInfo> = {
  "array-i32": { ctor: "Int32Array", scalar: "i32", bound: MAX_WORDS, elemExpected: LEAF_EXPECTED.i32! },
  "array-i64": { ctor: "BigInt64Array", scalar: "i64", bound: MAX_WIDE, elemExpected: LEAF_EXPECTED.i64! },
  "array-f32": { ctor: "Float32Array", scalar: "f32", bound: MAX_WORDS, elemExpected: LEAF_EXPECTED.f32! },
  "array-f64": { ctor: "Float64Array", scalar: "f64", bound: MAX_WIDE, elemExpected: LEAF_EXPECTED.f64! },
  "array-bool": { ctor: null, scalar: "bool", bound: MAX_WORDS, elemExpected: LEAF_EXPECTED.bool! },
  "array-char": { ctor: "Uint32Array", scalar: "char", bound: MAX_WORDS, elemExpected: LEAF_EXPECTED.char! },
};

/**
 * Generate the glue text and its declarations for a compiled module.
 * `imports` is the module's own import section as the CLI enumerated it;
 * only declared pairs get shims. `views` and `chars` are the manifest's
 * per-export boundary configurations, validated here against the module's
 * own signatures. `moduleName` (the manifest's `module-name`, else the
 * output artifact's basename) prefixes every exported TYPE name and names
 * the load function and the Err carrier (see `rhoTsNames`) — two modules'
 * glues import into one TypeScript source with no identifier collisions;
 * an unnamed call keeps the legacy bare spellings. Returns undefined when
 * the module carries no readable `rho_abi` section (nothing to generate
 * from).
 */
export function generateGlue(
  wasm: Uint8Array,
  imports: ModuleImport[],
  opts?: {
    moduleName?: string;
    compilerVersion?: string;
    views?: GlueViewSpec;
    chars?: GlueCharSpec;
    /**
     * The module's file name as it sits beside the glue (`app.wasm`), when
     * the glue is written next to it — `rho build --web` passes it, so the
     * generated `load(source, options?)` accepts a call WITHOUT the bytes:
     * the glue then reads the sibling module itself (Node fs or fetch), the
     * same sibling law the lib build's default export applies. Undefined
     * keeps the bytes-required signature — an embedded glue whose host
     * supplies the bytes itself (the vite plugin re-emits the same text with
     * its own loader) stays byte-identical to before.
     */
    wasmName?: string;
    /**
     * The debug carry (a debug build only): the compile's source table, so
     * a runtime error under this glue renders the trap record and the
     * shadow call stack (`integer overflow at src/main.rho:5:9` under the
     * `at fn (…) ← …` trace), and — dev flavor — the leak report prints to
     * the console on page unload. Absent (every release build): none of it
     * is emitted and the text stays byte-identical to the plain shape.
     */
    debug?: GlueDebugCarry;
    /**
     * The dynamic-core shape (`rho build --lib`): the
     * generated `load` instantiates against a PROVIDED core instance
     * (`options.core` — a core provider's exports object), refusing one
     * whose major differs or whose minor does not meet the module's before
     * anything instantiates, and returns the
     * class surface for the module's exported types on top of the methods.
     * Absent (every static shape): none of it is emitted and the text stays
     * byte-identical to the plain shape.
     */
    dynamic?: GlueDynamicSpec;
  },
): GlueResult | undefined {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;
  const names = rhoTsNames(opts?.moduleName);
  const dynamic = opts?.dynamic;

  // The glue exposes exactly the names the declaration walk declares:
  // anything it skipped (not a safe identifier, reserved, taken, or outside
  // the boundary table) has no method here either.
  const skipped: string[] = [];
  const walked = walkDeclarableMethods(wasm, skipped);
  // Without a readable section there is no API; with no functions to declare
  // the glue still works (a main-only program), so the JS is always produced.
  const who = opts?.compilerVersion ?? abi.compilerVersion;
  const declaredNames = new Set<string>(walked?.methods.map((m) => m.name) ?? []);
  const resolved = resolveBoundaryConfig(abi, declaredNames, opts?.views, opts?.chars);

  // The char positions each export maps to strings, for the declarations.
  const charStrings = new Map<string, { params: number[]; result: boolean }>();
  for (const exp of abi.exports.values()) {
    if (!declaredNames.has(exp.name) || exp.kind !== "fn") continue;
    const chars = (opts?.chars?.[exp.name] ?? "") === "string";
    if (!chars) continue;
    charStrings.set(exp.name, {
      params: exp.params.map((p, i) => (isChar(p) ? i : -1)).filter((i) => i >= 0),
      result: isChar(exp.result),
    });
  }

  // The extern surface, keyed the way the generated import loop looks it up:
  // a rich one gets a WRAPPER installed between the host's function and the
  // module (decode rich parameters out, allocate+fill rich results through
  // the module's own rho_abi_alloc), a scalar one passes through untouched.
  const importByKey = new Map<string, RhoAbiImport>();
  for (const imp of abi.imports) importByKey.set(`${imp.module}.${imp.name}`, imp);

  // The composite boundary values (rho_abi v1), per declared export: the
  // deduped descriptor-const name for each composite parameter and for the
  // result, plus the flags the runtime blocks and the RhoError class hang
  // off. Everything derives from the section's own shape records — the same
  // source the declarations read, so JS and .d.ts cannot drift apart.
  const descConsts = new Map<string, string>();
  const descLiterals = new Map<string, string>();
  const descOf = (value: RhoAbiValueType): string => {
    const key = JSON.stringify(value);
    let name = descConsts.get(key);
    if (name === undefined) {
      name = `T${descConsts.size}`;
      descConsts.set(key, name);
      descLiterals.set(name, descLiteral(value));
    }
    return name;
  };
  interface CompositeInfo {
    /** Per-parameter descriptor-const name, or undefined for a non-composite. */
    params: (string | undefined)[];
    /** The result's descriptor-const name and kind, when composite. */
    result?: { name: string; kind: "struct" | "enum" | "option" | "result" };
  }
  const compositeInfo = new Map<string, CompositeInfo>();
  let hasComposites = false;
  let hasResultClass = false;
  let hasArrayComposites = false;
  for (const exp of abi.exports) {
    if (exp.kind !== "fn" || !declaredNames.has(exp.name)) continue;
    const params = exp.params.map((p) => (isObjectValue(p) ? descOf(p) : undefined));
    const result =
      exp.result !== undefined && isObjectValue(exp.result)
        ? { name: descOf(exp.result), kind: exp.result.kind as "struct" | "enum" | "option" | "result" }
        : undefined;
    if (params.some((p) => p !== undefined) || result !== undefined) {
      compositeInfo.set(exp.name, { params, ...(result !== undefined ? { result } : {}) });
      hasComposites = true;
      if (result?.kind === "result" || exp.params.some((p, i) => params[i] !== undefined && p.kind === "result")) {
        hasResultClass = true;
      }
      if (
        exp.params.some((p, i) => params[i] !== undefined && containsArrayValue(p)) ||
        (result !== undefined && exp.result !== undefined && containsArrayValue(exp.result))
      ) {
        hasArrayComposites = true;
      }
    }
  }

  // The exported-type class surface (the dynamic shape's law, spec/abi.md
  // chapter 5's in-flight note): every `#[export]`-annotated type the module
  // carries gets a constructor surface on the returned module — a struct an
  // instance class with field accessors (`Rect.new({ w, h })`, `.free()`),
  // an enum a validated builder namespace (`Color.new(value)`,
  // `Color.red()`). Only identifier-safe, unclaimed names get a class; the
  // rest is reported in `skipped` like any undeclarable export.
  type TypeClass =
    | { jsName: string; kind: "struct"; value: Extract<RhoAbiValueType, { kind: "struct" }>; desc: string }
    | { jsName: string; kind: "enum"; value: Extract<RhoAbiValueType, { kind: "enum" }>; desc: string };
  const typeClasses: TypeClass[] = [];
  {
    const typeNameTaken = new Set<string>([...declaredNames]);
    for (const value of walked!.types) {
      if (value.kind !== "struct" && value.kind !== "enum") continue;
      const raw = value.name;
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw) || TS_RESERVED.has(raw) || typeNameTaken.has(raw)) {
        skipped.push(`${raw} (type class)`);
        continue;
      }
      typeNameTaken.add(raw);
      const desc = descOf(value);
      if (value.kind === "struct") {
        typeClasses.push({ jsName: raw, kind: "struct", value, desc });
      } else {
        typeClasses.push({ jsName: raw, kind: "enum", value, desc });
      }
    }
  }
  const hasTypeClasses = typeClasses.length > 0;
  // Descriptor-const -> class name, read while the method wrappers emit (a
  // struct parameter accepts a constructed instance by pointer).
  const classByDesc = new Map<string, string>();
  for (const t of typeClasses) {
    classByDesc.set(t.desc, t.jsName);
  }

  const lines: string[] = [];
  const emit = (line = ""): void => void lines.push(line);

  emit(`// Generated by ${who !== "" ? `rho ${who}` : "rho"} from the module's rho_abi section — do not edit.`);
  emit(`// rho ABI version ${abi.version}.`);
  if (opts?.moduleName !== undefined) emit(`// Module: ${opts.moduleName}.`);
  emit("//");
  emit("// Boundary contract (rich values cross as heap pointers; the length sits");
  emit("//   in the object header at +12 for every shape):");
  emit("// - A string parameter is encoded to UTF-8, the host allocates the module");
  emit("//   buffer with rho_abi_alloc(len, kind) — kind is the section's own kind");
  emit("//   code — writes at ptr+20 and passes ptr. The module owns the object");
  emit("//   from the call on and releases it itself.");
  emit("// - A Uint8Array parameter (Bytes / Array[byte]) allocates with its own");
  emit("//   kind code and writes through the data pointer at obj+20; the object");
  emit("//   arrives in the exact shape the module's signature names.");
  emit("// - A typed scalar-array parameter (Array of i32, i64, f32, f64, bool or");
  emit("//   char) allocates the same 24-byte array object the module's own arrays");
  emit("//   use — len/cap in elements, the data buffer at obj+20 at the kind's");
  emit("//   slot width (4 bytes for i32/f32/bool/char, 8 for i64/f64), element i");
  emit("//   at data + width*i — and the elements copy in through one typed-array");
  emit("//   set of the exact class (bool word by word, 0/1). A result copies the");
  emit("//   elements OUT into a fresh typed array the host owns (a plain");
  emit("//   boolean[] for Array[bool]) before the object is released — unless");
  emit("//   the export's [web.views] configuration takes the view mode, where");
  emit("//   the payload is NOT copied and NOT freed and the view is the exact");
  emit("//   class over the region (Array[bool] cannot view: JS has no boolean");
  emit("//   typed array, and a boolean[] cannot alias module memory).");
  emit("//   A plain JS array parameter is validated");
  emit("//   element by element before anything allocates, a wrong element named");
  emit("//   with its index; the exact typed-array class carries its own law.");
  emit("// - A rich result is the object's pointer; its length sits in the object");
  emit("//   header at +12 (a string's bytes are inline at ptr+20, a Uint8Array");
  emit("//   result's payload behind the data pointer at ptr+20). The glue reads");
  emit("//   the header, copies the bytes out (string decode is non-fatal: invalid");
  emit("//   UTF-8 reads as U+FFFD), then releases the object with");
  emit("//   rho_abi_free(ptr) — the module's own drop, one call, exactly once.");
  emit("// - A COMPOSITE value (struct / enum / Option / Result — rho_abi v1)");
  emit("//   crosses as the heap object it already is: one pointer. A parameter");
  emit("//   object is built through rho_abi_alloc_obj(size, tag) — the shape");
  emit("//   records below carry the size, the runtime type tag and every");
  emit("//   field/variant offset (an enum or Option/Result variant rides the");
  emit("//   type-tag word's high half: the +8 word reads tag | (variant << 16),");
  emit("//   payload slots from +12) — with heap-typed fields allocated first");
  emit("//   (rho_abi_alloc for the buffer kinds, recursively alloc_obj for the");
  emit("//   composite ones); a result is read through the same records and");
  emit("//   released with one rho_abi_free of the root, whose disposal walk frees");
  emit("//   the nested objects. An Option reads None as null; a Result result");
  emit('//   throws RhoError (name "RhoError", payload = the converted Err value)');
  emit("//   on the Err tag, and a Result parameter takes a RhoError to hand an");
  emit("//   Err arm back. Every composite argument is validated recursively");
  emit("//   (field by field, variant slot by slot) before anything allocates.");
  emit("// - A char value rides a wasm i32: its Unicode scalar value. The default");
  emit("//   mapping is the code point number; an export with the string mapping");
  emit("//   takes a string of exactly one code point and returns one-character");
  emit("//   strings — a result outside the scalar range reads as U+FFFD, the same");
  emit("//   non-fatal law the string decode has.");
  emit("// - A view-mode result ([web.views]) is not copied and not freed: it");
  emit("//   comes back as a real typed array over the result object's payload");
  emit("//   region in module memory — the payload's own packing law: a Uint8Array");
  emit("//   for a Bytes or Array[byte] result (byte-packed, one byte per element),");
  emit("//   and for the typed scalar arrays the exact class at the kind's slot");
  emit("//   width — Int32Array, BigInt64Array, Float32Array, Float64Array, and");
  emit("//   Uint32Array for the char code points (the allocator's data buffers");
  emit("//   are 8-byte aligned, so every slot width views legal). Array[bool]");
  emit("//   cannot cross as a view — JS has no boolean typed array — and the");
  emit("//   configuration refuses it by name. Host-owned until release(view)");
  emit("//   frees it.");
  emit("//   Never calling release leaks (liveObjects() shows it), releasing a copy");
  emit("//   or twice is a TypeError. A view is valid until a call that may grow");
  emit("//   memory — a growth detaches every ArrayBuffer the old memory backed");
  emit("//   (byteLength reads 0), so any typed array over module memory dies with");
  emit("//   it — and until release(view), which frees the region. Every view");
  emit("//   handed out is created over the memory current at that call's end,");
  emit("//   never over a detached buffer, and this glue's own caches re-wrap when");
  emit("//   memory.buffer's identity or byte length changes. A view-mode buffer");
  emit("//   parameter allocates in module memory exactly once (one copy in — the");
  emit("//   only copy the wasm model permits) and the module owns it from the");
  emit("//   call on, view or not; a kernel that transforms it in place and");
  emit("//   returns it hands the same region back through the result view.");
  emit(`// - Buffer lengths are checked against ${MAX_BYTES} (the largest request an`);
  emit("//   addressable linear memory could honor) before anything crosses.");
  emit("// - Every parameter is validated before the call; a wrong call raises");
  emit("//   TypeError naming the parameter and never traps the module. An i64");
  emit("//   value (a scalar parameter, an Array[i64] element, or an i64 slot");
  emit("//   inside a composite) takes a bigint or a safe integer number —");
  emit("//   BigInt(v) on the way in — and every i64 RESULT answers bigint, exact");
  emit("//   past 2^53 where number would round. A module");
  emit("//   that traps MID-call may retain its parameter buffers (its RC pass dies");
  emit("//   with the call); clean calls leave nothing behind.");
  emit("// - IMPORTS (extern declarations) read the same law backwards: a rich");
  emit("//   parameter arrives decoded — a JS string, or a Uint8Array view over");
  emit("//   module memory the module owns and the host borrows for the call only");
  emit("//   (never retain it past the call; a growth detaches every view over");
  emit("//   module memory, so a host callback that calls back into the module");
  emit("//   invalidates the views it was handed). A rich result may be a JS");
  emit("//   string / Uint8Array — the glue allocates it through the module's own");
  emit("//   rho_abi_alloc and the module owns the object from the call on — or");
  emit("//   null/undefined, which crosses as 0 and reports allocation failure");
  emit("//   (the call traps with the kind-6 record; that is the one way null");
  emit("//   reaches a rich result). Anything else raises TypeError naming the");
  emit("//   import before anything crosses. A bool crossing converts between the");
  emit("//   JS boolean and its wasm i32; every other scalar passes through.");
  emit("");

  // The declared imports, as (module, field) pairs — never a joined string,
  // because a module name may itself carry dots and the split would land in
  // the wrong place.
  const importPairs = imports.map((imp) => [imp.module, imp.name] as const);
  emit(`const IMPORTS = ${JSON.stringify(importPairs.map((p) => [p[0], p[1]]))};`);
  emit("");
  // The typed Err carrier, one class per glue module (a top-level export,
  // named after the module — `AppRhoError` for module `app` — so two glues
  // import into one source without colliding; the runtime `name` property
  // stays the stable "RhoError" value). `payload` is the converted Err value
  // the module's signature names; the message is a summary, the payload is
  // the data.
  if (hasResultClass) {
    emit(`export class ${names.error} extends Error {`);
    emit("  constructor(payload, message) {");
    emit('    super(message ?? "rho Result is Err");');
    emit('    this.name = "RhoError";');
    emit("    this.payload = payload;");
    emit("  }");
    emit("}");
    emit("");
  }

  // The sibling reader, when the glue ships beside its module (`wasmName`):
  // `load()` called without the bytes reads the module itself — Node fs or
  // fetch — with the cure named when the read fails, and an options object
  // in the first argument slot is recognized as the options (`load({ write
  // })`, no positional null). The bytes-required signature (no `wasmName`)
  // emits none of this.
  if (opts?.wasmName !== undefined) {
    emit("");
    emit(`// The module's bytes, when ${names.load}() is called without them: read`);
    emit(`// ${opts.wasmName} from beside this file (Node fs or fetch). A module that`);
    emit("// lives elsewhere rides the first argument instead.");
    emit("async function __rhoReadSibling() {");
    emit(`  const url = new URL(${JSON.stringify(`./${opts.wasmName}`)}, import.meta.url);`);
    emit('  if (typeof process !== "undefined" && process.versions?.node) {');
    emit('    const { readFile } = process.getBuiltinModule("node:fs/promises");');
    emit('    const { fileURLToPath } = process.getBuiltinModule("node:url");');
    emit("    try {");
    emit("      return await readFile(fileURLToPath(url));");
    emit("    } catch (err) {");
    emit(
      `      throw new Error(${JSON.stringify(`${opts.wasmName} was not found beside the glue (`)} + url.href + "): " + (err instanceof Error ? err.message : String(err)) + " — pass the module bytes as ${names.load}()'s first argument");`,
    );
    emit("    }");
    emit("  }");
    emit("  const response = await fetch(url);");
    emit("  if (!response.ok) {");
    emit(
      `    throw new Error(${JSON.stringify(`${opts.wasmName} was not found beside the glue (fetch `)} + url.href + ": " + response.status + " — pass the module bytes as ${names.load}()'s first argument");`,
    );
    emit("  }");
    emit("  return response.arrayBuffer();");
    emit("}");
    emit("");
  }
  emit(`export async function ${names.load}(source, options = {}) {`);
  if (opts?.wasmName !== undefined) {
    // The bytes and the options share the call's first slot: an argument
    // that is not a buffer source IS the options — `load({ write })` needs
    // no positional null, and the bytes still take the slot when they ride
    // it (an ArrayBuffer or a typed array / DataView view, Node Buffer
    // included).
    emit("  if (source !== undefined && source !== null && !(source instanceof ArrayBuffer) && !ArrayBuffer.isView(source)) {");
    emit("    options = source;");
    emit("    source = undefined;");
    emit("  }");
    emit("  if (source === undefined || source === null) source = await __rhoReadSibling();");
  }
  emit("  const write = options.write ?? (() => {});");
  emit("  const read = options.read ?? (() => null);");
  // The rich-import wrappers, keyed "module.field". A rich extern is
  // WRAPPED, not passed through: the wrapper decodes rich parameters on the
  // way out (a string per the non-fatal decode law, a buffer as a live
  // Uint8Array view over module memory — the borrow law says the host may
  // read it for the call only), converts the bool cells, calls the host
  // function, and — for a rich result — validates the returned JS value,
  // allocates through the module's own rho_abi_alloc, fills the payload,
  // and hands the module the pointer it owns from there; null/undefined
  // crosses as 0, the allocation-failure report that traps with the kind-6
  // record. The wrappers reference V/ALLOC/ENC/DEC, declared further down
  // the same function: fine, because nothing here RUNS until a method call
  // re-enters the module. Scalars cross unwrapped except the bool cells.
  if (importByKey.size > 0) {
    emit("  const WRAP = {");
    for (const imp of abi.imports) {
      if (!needsImportWrapper(imp)) continue;
      const key = JSON.stringify(`${imp.module}.${imp.name}`);
      const args = imp.params.map((_, i) => `arg${i}`).join(", ");
      emit(`    ${key}: (provided) => (${args}) => {`);
      const callArgs: string[] = [];
      imp.params.forEach((param, i) => {
        const arg = `arg${i}`;
        if (param.kind === "scalar") {
          callArgs.push(param.name === "bool" ? `(${arg} !== 0)` : arg);
          return;
        }
        if (param.kind === "string") {
          emit(`      const { view: pv${i}, bytes: pb${i} } = V();`);
          emit(`      const t${i} = DEC.decode(pb${i}.subarray(${arg} + 20, ${arg} + 20 + pv${i}.getUint32(${arg} + 12, true)));`);
          callArgs.push(`t${i}`);
          return;
        }
        // Bytes / Array[byte]: len at +12, byte-packed payload behind the
        // data pointer at +20 — one subarray, a view over module memory.
        emit(`      const { view: pv${i}, bytes: pb${i} } = V();`);
        emit(`      const d${i} = pv${i}.getUint32(${arg} + 20, true);`);
        emit(`      const t${i} = pb${i}.subarray(d${i}, d${i} + pv${i}.getUint32(${arg} + 12, true));`);
        callArgs.push(`t${i}`);
      });
      const call = `provided(${callArgs.join(", ")})`;
      const result = imp.result;
      if (result === undefined) {
        emit(`      ${call};`);
      } else if (result.kind === "scalar" && result.name === "bool") {
        emit(`      const r = ${call};`);
        emit(`      if (typeof r !== "boolean") throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a boolean`)});`);
        emit("      return r ? 1 : 0;");
      } else if (result.kind === "scalar") {
        emit(`      return ${call};`);
      } else {
        emit(`      const r = ${call};`);
        emit("      if (r === null || r === undefined) return 0;");
        if (result.kind === "string") {
          emit(`      if (typeof r !== "string") throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a string (or null to report allocation failure)`)});`);
          emit("      const e = ENC.encode(r);");
          emit(`      if (e.length > ${MAX_BYTES}) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a string of at most ${MAX_BYTES} bytes`)});`);
          emit(`      const p = ALLOC(e.length, ${ABI_VALUE_KIND_CODES.string});`);
          emit("      V().bytes.set(e, p + 20);");
          emit("      return p;");
        } else {
          emit(`      if (!(r instanceof Uint8Array)) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a Uint8Array (or null to report allocation failure)`)});`);
          const isByteElem = result.kind === "array-byte";
          const bound = isByteElem ? MAX_ELEMS : MAX_BYTES;
          const unit = isByteElem ? "elements" : "bytes";
          emit(`      if (r.length > ${bound}) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a Uint8Array of at most ${bound} ${unit}`)});`);
          emit(`      if (r.byteLength === 0 && detached(r)) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a live Uint8Array (one over a detached ArrayBuffer is refused)`)});`);
          emit(`      const p = ALLOC(r.length, ${ABI_VALUE_KIND_CODES[result.kind as "bytes" | "array-byte"]});`);
          emit("      { const v = V(); v.bytes.set(r, v.view.getUint32(p + 20, true)); }");
          emit("      return p;");
        }
      }
      emit("    },");
    }
    emit("  };");
  }
  const coreFields = importPairs.filter(([m]) => m === RHO_CORE_MODULE).map(([, f]) => f);
  if (dynamic !== undefined) {
    // The dynamic path's law (spec/abi.md chapter 9): the offered object is
    // refused unless it IS a core instance — it must answer the identity
    // export, and the version pair it reports must serve this module: the
    // major must EQUAL the one this module's section records (an
    // incompatible runtime would corrupt the shared heap) and the minor
    // must be at least this module's (an older core lacks surface the
    // module imports). Then the exact rho.core surface this module imports
    // is validated by name, the shared memory is grown over this module's
    // relocated static data, and the shared heap begins above it.
    emit("  const CORE = options.core;");
    emit(`  if (CORE === null || typeof CORE !== "object") {`);
    emit(`    throw new TypeError(${JSON.stringify("load: options.core is required — the core instance's exports object this dynamic library loads against (spec/abi.md chapter 9)")});`);
    emit("  }");
    emit(`  if (typeof CORE.${CORE_VERSION_EXPORT} !== "function") {`);
    emit(`    throw new TypeError(${JSON.stringify(`load: options.core carries no ${CORE_VERSION_EXPORT}() — whatever was offered is not a rho core instance`)});`);
    emit("  }");
    emit(`  const __reported = BigInt.asUintN(64, CORE.${CORE_VERSION_EXPORT}());`);
    emit(`  const __coreMajor = Number(__reported >> 32n);`);
    emit(`  const __coreMinor = Number(__reported & 0xffffffffn);`);
    emit(`  if (__coreMajor !== ${dynamic.coreMajor}) {`);
    emit(`    throw new TypeError(${JSON.stringify("load: core major mismatch — this module requires core major ")} + ${JSON.stringify(dynamic.coreMajor)} + ${JSON.stringify(", the core instance reports major ")} + __coreMajor + ${JSON.stringify(" (the runtime contract moved between the toolchains; rebuild the module and the core against one)")});`);
    emit("  }");
    emit(`  if (__coreMinor < ${dynamic.coreMinor}) {`);
    emit(`    throw new TypeError(${JSON.stringify("load: core minor not met — this module requires core minor ")} + ${JSON.stringify(dynamic.coreMinor)} + ${JSON.stringify(", the core instance provides minor ")} + __coreMinor + ${JSON.stringify(" (the core is older than the module; update the core to at least this module's minor)")});`);
    emit("  }");
    emit(`  const CORE_FIELDS = ${JSON.stringify(coreFields)};`);
    emit("  for (const f of CORE_FIELDS) {");
    emit(`    if (CORE[f] === undefined) {`);
    emit(`      throw new TypeError(${JSON.stringify("load: the core instance carries no '")} + f + ${JSON.stringify("' — this module's rho.core surface needs it (the offered core was built for a different surface)")});`);
    emit("    }");
    emit("  }");
    emit(`  const HEAP_START = ${dynamic.heapStart};`);
    emit("  {");
    emit("    const need = Math.ceil(HEAP_START / 65536);");
    emit("    const have = CORE.memory.buffer.byteLength / 65536;");
    emit("    if (have < need) CORE.memory.grow(need - have);");
    emit("    // The shared bump heap begins above this module's static data (both");
    emit("    // static pools sit below it, both read immortal by the range check).");
    emit("    CORE.g_heap_ptr.value = HEAP_START;");
    emit("  }");
  }
  emit("  const external = options.imports;");
  emit("  const imports = {};");
  // The built-in program environment (std/env's `rho_env` group), emitted
  // only when the module declares it: the process's argv — the module's own
  // name first — and its environment under Node, the playground's own
  // answers (the bare program name, no environment) in a browser. All-scalar
  // and total, exactly the length-then-bytes law the unit reads; a host
  // table for the namespace replaces the group wholesale (the law every
  // built-in group keeps), and a name neither the table nor the default
  // carries is the loud refusal any unbound extern gets.
  const hasEnvImports = importPairs.some(([m]) => m === "rho_env");
  if (hasEnvImports) {
    const envArgv0 = JSON.stringify(opts?.moduleName ?? "program.rho");
    emit("  const ENC_ENV = new TextEncoder();");
    emit("  const ON_NODE = typeof process !== \"undefined\" && process.versions?.node !== undefined;");
    emit(`  const ENV_ARGS = (ON_NODE ? [${envArgv0}, ...process.argv.slice(2)] : ["program.rho"]).map((s) => ENC_ENV.encode(s));`);
    emit("  const ENV_PAIRS = (ON_NODE ? Object.entries(process.env) : []).map(([k, v]) => [ENC_ENV.encode(k), ENC_ENV.encode(v)]);");
    emit("  const ENV_KEYS = ENV_PAIRS.map((p) => p[0]);");
    emit("  const ENV_VALS = ENV_PAIRS.map((p) => p[1]);");
    emit("  const ENV_BYTE = (entry, j) => (Number.isInteger(j) && j >= 0 && j < entry.length ? entry[j] : -1);");
    emit("  const ENV_LEN = (list, i) => (Number.isInteger(i) && i >= 0 && i < list.length ? list[i].length : -1);");
    emit("  const ENV_FNS = {");
    emit("    envArgCount: () => ENV_ARGS.length,");
    emit("    envArgLen: (i) => ENV_LEN(ENV_ARGS, i),");
    emit("    envArgByte: (i, j) => (Number.isInteger(i) && i >= 0 && i < ENV_ARGS.length ? ENV_BYTE(ENV_ARGS[i], j) : -1),");
    emit("    envPairCount: () => ENV_PAIRS.length,");
    emit("    envKeyLen: (i) => ENV_LEN(ENV_KEYS, i),");
    emit("    envValLen: (i) => ENV_LEN(ENV_VALS, i),");
    emit("    envKeyByte: (i, j) => (Number.isInteger(i) && i >= 0 && i < ENV_KEYS.length ? ENV_BYTE(ENV_KEYS[i], j) : -1),");
    emit("    envValByte: (i, j) => (Number.isInteger(i) && i >= 0 && i < ENV_VALS.length ? ENV_BYTE(ENV_VALS[i], j) : -1),");
    emit("  };");
    emit("");
  }
  // The built-in process surface (std/process's `rho_process` group),
  // emitted only when the module declares it. Exit throws RhoExit — the
  // shape the WASI proc_exit shim has always thrown, the caller catches it
  // (NOT a trap: no trap record, the instance stays usable); cancelled
  // reads this object's flag (the module object gains setCancelled());
  // the interrupt registration refuses by name on every host. A host
  // table for the namespace replaces the group wholesale.
  const hasProcImports = importPairs.some(([m]) => m === "rho_process");
  if (hasProcImports) {
    emit("  let PROC_CANCELLED = false;");
    emit("  const PROC_FNS = {");
    emit("    procExitHost: (code) => { throw new RhoExit((code & 255) | 0); },");
    emit("    cancelPoll: () => (PROC_CANCELLED ? 1 : 0),");
    emit("    armInterrupt: () => {");
    emit(`      const refused = new Error(${JSON.stringify(INTERRUPT_REFUSAL_MESSAGE)});`);
    emit('      refused.name = "RhoRefused";');
    emit("      throw refused;");
    emit("    },");
    emit("  };");
    emit("");
  }
  emit("  for (const [module, field] of IMPORTS) {");
  if (dynamic !== undefined) {
    emit(`    if (module === ${JSON.stringify(RHO_CORE_MODULE)}) { imports[module] = CORE; continue; }`);
  }
  emit("    if (module === \"wasi_snapshot_preview1\" && (field === \"fd_write\" || field === \"fd_read\" || field === \"proc_exit\")) {");
  emit("      imports[module] = imports[module] ?? {};");

  // WASI shims, exactly the declared subset. proc_exit is matched here only
  // so the else branch never demands it from options.imports — the shim
  // itself is installed after the loop (its throw is the run's end). The
  // fd_write/fd_read bodies mirror the compiler's own host shims under the
  // full span law: the iovec table, the result pointer and every span are
  // checked inside linear memory before anything moves, a lie anywhere
  // answers the same EBADF 8 a bad descriptor gets (never a host-side
  // RangeError escaping into the module call), and the count cell is
  // written only on success. fd_read's pre-pass walks every span before
  // the first pull, and its fill loop re-checks each span, because a
  // self-overlapping table's earlier fill can overwrite a later entry.
  // On top of the law: the streaming decode across iovecs and the
  // short-read remainder, so a program behaves identically under both
  // hosts. The view caches re-wrap on a changed buffer identity OR byte
  // length: a grow detaches the old ArrayBuffer, and the detach is what the
  // byte-length check catches even if an identity check alone ran first.
  const wasiFields = new Set(importPairs.filter(([m]) => m === "wasi_snapshot_preview1").map(([, f]) => f));
  if (wasiFields.has("fd_write") || wasiFields.has("fd_read")) {
    emit("      let ioBuf = null, ioLen = 0, ioView = null, ioBytes = null;");
    emit("      const io = () => {");
    emit("        const b = MEM.buffer;");
    emit("        if (b !== ioBuf || b.byteLength !== ioLen) { ioBuf = b; ioLen = b.byteLength; ioView = new DataView(b); ioBytes = new Uint8Array(b); }");
    emit("        return { view: ioView, bytes: ioBytes, size: ioLen };");
    emit("      };");
  }
  if (wasiFields.has("fd_write")) {
    emit("      const dec = new TextDecoder();");
    emit("      imports.wasi_snapshot_preview1.fd_write = (fd, iovs, iovsLen, nwritten) => {");
    emit("        if (fd !== 1 && fd !== 2) return 8;");
    emit("        const { view, bytes, size } = io();");
    emit("        // The iovec arguments are the module's own numbers, so every read this");
    emit("        // loop is about to make is checked first: the iovec table and the");
    emit("        // result pointer must sit inside linear memory, and each iovec's span");
    emit("        // must too. A module that lies about any of them gets the same EBADF");
    emit("        // refusal a bad descriptor gets — never a host-side RangeError");
    emit("        // escaping into the module call, and never a decode driven past the");
    emit("        // memory's end by a claimed length. The count cell is written only");
    emit("        // on success.");
    emit("        if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return 8;");
    emit("        if (nwritten < 0 || nwritten + 4 > size) return 8;");
    emit("        let total = 0;");
    emit("        let text = \"\";");
    emit("        for (let i = 0; i < iovsLen; i++) {");
    emit("          const ptr = view.getUint32(iovs + i * 8, true);");
    emit("          const len = view.getUint32(iovs + i * 8 + 4, true);");
    emit("          if (ptr + len > size) return 8;");
    emit("          text += dec.decode(bytes.subarray(ptr, ptr + len), { stream: i < iovsLen - 1 });");
    emit("          total += len;");
    emit("        }");
    emit("        view.setUint32(nwritten, total, true);");
    emit("        write(text, fd);");
    emit("        return 0;");
    emit("      };");
  }
  if (wasiFields.has("fd_read")) {
    emit("      let pending = null, pendingOffset = 0;");
    emit("      const pull = (target, start, want) => {");
    emit("        let filled = 0;");
    emit("        while (filled < want) {");
    emit("          if (pending === null || pendingOffset >= pending.length) {");
    emit("            const chunk = read();");
    emit("            pendingOffset = 0;");
    emit("            if (chunk === null || chunk === undefined || chunk.length === 0) { pending = null; break; }");
    emit("            pending = chunk;");
    emit("          }");
    emit("          const take = Math.min(want - filled, pending.length - pendingOffset);");
    emit("          target.set(pending.subarray(pendingOffset, pendingOffset + take), start + filled);");
    emit("          pendingOffset += take;");
    emit("          filled += take;");
    emit("        }");
    emit("        return filled;");
    emit("      };");
    emit("      imports.wasi_snapshot_preview1.fd_read = (fd, iovs, iovsLen, nread) => {");
    emit("        if (fd !== 0) return 8;");
    emit("        const { view, bytes, size } = io();");
    emit("        // The same law fd_write applies, enforced before ANY byte moves: the");
    emit("        // table and the result pointer are checked below, and then a pre-pass");
    emit("        // walks EVERY span before the first pull. A lie in a later entry must");
    emit("        // not cost the honest earlier spans their input and their bytes in");
    emit("        // memory — a refused call leaves the source and the module's memory");
    emit("        // exactly as it found them, answered with the same EBADF a bad");
    emit("        // descriptor gets, never a host-side RangeError escaping into the");
    emit("        // module call.");
    emit("        if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return 8;");
    emit("        if (nread < 0 || nread + 4 > size) return 8;");
    emit("        for (let i = 0; i < iovsLen; i++) {");
    emit("          const ptr = view.getUint32(iovs + i * 8, true);");
    emit("          const len = view.getUint32(iovs + i * 8 + 4, true);");
    emit("          if (ptr + len > size) return 8;");
    emit("        }");
    emit("        let total = 0;");
    emit("        let exhausted = false;");
    emit("        // The fill loop keeps its own per-span check because an earlier");
    emit("        // span's fill can overwrite a later entry of a self-overlapping");
    emit("        // table: the pre-pass validated the original values, and every");
    emit("        // write must still be bounded by the values it actually uses.");
    emit("        for (let i = 0; i < iovsLen && !exhausted; i++) {");
    emit("          const ptr = view.getUint32(iovs + i * 8, true);");
    emit("          const len = view.getUint32(iovs + i * 8 + 4, true);");
    emit("          if (ptr + len > size) return 8;");
    emit("          const filled = pull(bytes, ptr, len);");
    emit("          total += filled;");
    emit("          exhausted = filled < len;");
    emit("        }");
    emit("        view.setUint32(nread, total, true);");
    emit("        return 0;");
    emit("      };");
  }
  emit("    } else if (module === \"rho\" && field === \"oom\") {");
  // The hook receives the refused byte count and the allocation site — the
  // same two facts the trap-mode record carries — and the error carries both,
  // so a host that compiled the source can resolve `site` to file:line:col.
  // A debug carry also renders the located message here, the way __TRAP
  // renders a record's; a release glue carries the raw offset alone. The
  // __LOC reference sits inside a closure the module only runs after load()
  // finished, so its later const declaration is live by then.
  if (opts?.debug !== undefined) {
    emit("      class RhoOOM extends Error {");
    emit("        constructor(bytes, site) {");
    emit("          const at = site > 0 ? __LOC(site) : undefined;");
    emit(`          super(at === undefined ? "out of memory (" + bytes + " bytes)" : "out of memory (" + bytes + " bytes) at " + at);`);
    emit("          this.name = \"RhoOOM\";");
    emit("          this.bytes = bytes;");
    emit("          this.site = site;");
    emit("        }");
    emit("      }");
  } else {
    emit("      class RhoOOM extends Error {");
    emit("        constructor(bytes, site) { super(\"out of memory (\" + bytes + \" bytes)\"); this.name = \"RhoOOM\"; this.bytes = bytes; this.site = site; }");
    emit("      }");
  }
  emit("      imports.rho = { oom: (bytes, site) => { throw new RhoOOM(bytes, site); } };");
  if (hasEnvImports) {
    emit("    } else if (module === \"rho_env\") {");
    emit("      imports.rho_env = imports.rho_env ?? {};");
    emit("      const providedGroup = external?.rho_env;");
    emit("      const wrap = WRAP[\"rho_env.\" + field];");
    emit("      if (providedGroup !== undefined) {");
    emit("        // The host's table replaces the built-in group wholesale: a field");
    emit("        // it does not carry is the loud refusal, the shape an unbound");
    emit("        // extern gets anywhere else.");
    emit("        if (typeof providedGroup[field] !== \"function\") {");
    emit("          throw new TypeError(`load: this module imports \"rho_env.${field}\" — supply it via options.imports`);");
    emit("        }");
    emit("        imports.rho_env[field] = wrap !== undefined ? wrap(providedGroup[field]) : providedGroup[field];");
    emit("      } else {");
    emit("        // The after-dot law the other hosts apply to a std unit's qualified");
    emit("        // extern: `env.envArgCount` binds the group's `envArgCount`. The");
    emit("        // hasOwn guard keeps a field like `constructor` from answering an");
    emit("        // inherited member instead of the loud refusal.");
    emit("        const plain = field.includes(\".\") ? field.slice(field.lastIndexOf(\".\") + 1) : field;");
    emit("        const fallback = Object.hasOwn(ENV_FNS, plain) ? ENV_FNS[plain] : undefined;");
    emit("        if (fallback === undefined) {");
    emit("          throw new TypeError(`load: this module imports \"rho_env.${field}\" — supply it via options.imports`);");
    emit("        }");
    emit("        imports.rho_env[field] = fallback;");
    emit("      }");
  }
  if (hasProcImports) {
    emit("    } else if (module === \"rho_process\") {");
    emit("      imports.rho_process = imports.rho_process ?? {};");
    emit("      const providedGroup = external?.rho_process;");
    emit("      if (providedGroup !== undefined) {");
    emit("        // The host's table replaces the built-in group wholesale: a field");
    emit("        // it does not carry is the loud refusal, the shape an unbound");
    emit("        // extern gets anywhere else.");
    emit("        if (typeof providedGroup[field] !== \"function\") {");
    emit("          throw new TypeError(`load: this module imports \"rho_process.${field}\" — supply it via options.imports`);");
    emit("        }");
    emit("        imports.rho_process[field] = providedGroup[field];");
    emit("      } else {");
    emit("        // The after-dot law: `process.cancelPoll` binds the group's");
    emit("        // `cancelPoll`. The hasOwn guard keeps a field like `constructor`");
    emit("        // from answering an inherited member instead of the loud refusal.");
    emit("        const plain = field.includes(\".\") ? field.slice(field.lastIndexOf(\".\") + 1) : field;");
    emit("        const fallback = Object.hasOwn(PROC_FNS, plain) ? PROC_FNS[plain] : undefined;");
    emit("        if (fallback === undefined) {");
    emit("          throw new TypeError(`load: this module imports \"rho_process.${field}\" — supply it via options.imports`);");
    emit("        }");
    emit("        imports.rho_process[field] = fallback;");
    emit("      }");
  }
  emit("    } else {");
  emit("      const provided = external?.[module]?.[field];");
  emit("      if (typeof provided !== \"function\") {");
  emit(`        throw new TypeError(\`load: this module imports "\${module}.\${field}" — supply it via options.imports\`);`);
  emit("      }");
  emit("      imports[module] = imports[module] ?? {};");
  emit("      const wrap = WRAP[module + \".\" + field];");
  emit("      imports[module][field] = wrap !== undefined ? wrap(provided) : provided;");
  emit("    }");
  emit("  }");
  emit("");

  // proc_exit ends the run the way WASI does: the throw is the run's end.
  // The process surface's exit (std/process through rho_process) throws the
  // same shape, so the class is emitted for a module that declares either —
  // a library build imports no proc_exit of its own.
  if (wasiFields.has("proc_exit") || hasProcImports) {
    emit("  class RhoExit extends Error {");
    emit("    constructor(code) { super(`rho module exited with status ${code}`); this.name = \"RhoExit\"; this.code = code; }");
    emit("  }");
    emit("  imports.wasi_snapshot_preview1 = imports.wasi_snapshot_preview1 ?? {};");
    emit("  imports.wasi_snapshot_preview1.proc_exit = (code) => { throw new RhoExit(code); };");
    emit("");
  }

  // The module-glue pair law (spec/versions.md's ABI format version): this
  // glue was generated from a module whose `rho_abi` section names version
  // N, and every wrapper below bakes that layout in (lengths at +12, data at
  // +20, the section's own recorded offsets). A module whose section names
  // another version — or carries none at all — is refused here the way
  // `instantiateRho` refuses it, before any wrapper can misread a foreign
  // layout. The walk is the same bounds-checked one the compiler's host
  // applies (a hostile section header must never drive this loop past the
  // module's end); a `source` that is not raw bytes (the type is
  // `BufferSource`, so this is already outside the documented contract) skips
  // the check and answers to the engine alone.
  emit("  const abiBytes = source instanceof Uint8Array ? source");
  emit("    : source instanceof ArrayBuffer ? new Uint8Array(source) : null;");
  emit("  if (abiBytes !== null) {");
  emit("    let p = 8;");
  emit("    let version;");
  emit("    const rdU32 = () => {");
  emit("      let r = 0, s = 0;");
  emit("      for (;;) {");
  emit("        if (p >= abiBytes.length) return NaN;");
  emit("        const b = abiBytes[p++];");
  emit("        r += (b & 127) * 2 ** s;");
  emit("        s += 7;");
  emit("        if ((b & 128) === 0) return r;");
  emit("      }");
  emit("    };");
  emit("    while (version === undefined && p < abiBytes.length) {");
  emit("      const id = abiBytes[p++];");
  emit("      const size = rdU32();");
  emit("      if (Number.isNaN(size)) break;");
  emit("      const bodyEnd = p + size;");
  emit("      if (bodyEnd < p || bodyEnd > abiBytes.length) break;");
  emit("      if (id === 0) {");
  emit("        const nameLen = rdU32();");
  emit("        if (Number.isNaN(nameLen) || p + nameLen > abiBytes.length) break;");
  emit("        let name = \"\";");
  emit("        for (let i = 0; i < nameLen; i++) name += String.fromCharCode(abiBytes[p++]);");
  emit("        if (name === \"rho_abi\") {");
  emit("          const v = rdU32();");
  emit("          if (!Number.isNaN(v)) version = v;");
  emit("          break;");
  emit("        }");
  emit("      }");
  emit("      p = bodyEnd;");
  emit("    }");
  emit(`    if (version !== ${abi.version}) {`);
  emit("      class RhoAbiMismatch extends Error {");
  emit("        constructor(moduleVersion, hostVersion) {");
  emit("          super(`module needs rho ABI version ${moduleVersion}, this glue implements ${hostVersion} — recompile the module`);");
  emit('          this.name = "RhoAbiMismatch";');
  emit("          this.moduleVersion = moduleVersion;");
  emit("          this.hostVersion = hostVersion;");
  emit("        }");
  emit("      }");
  emit(`      throw new RhoAbiMismatch(version === undefined ? \"none\" : version, ${abi.version});`);
  emit("    }");
  emit("  }");
  emit("");
  // The feature probes (ABI v5): the module's rho_abi section names the
  // wasm feature tiers its code needs, spelled into this glue at build
  // time. Each probe module below validates only on an engine that
  // implements its feature, so a missing tier refuses here — BY NAME,
  // before any real module bytes are compiled. A recorded name with no
  // probe (a tier whose proposal is import-shaped) passes through: the
  // engine answers at instantiate, where its builtin resolves or the
  // missing import names itself.
  if (abi.features.length > 0) {
    emit("  const __rhoMissingFeatures = [];");
    for (const feature of abi.features) {
      const probe = wasmFeatureProbe(feature);
      if (probe === undefined) {
        emit(`  // '${feature}' records the build's declared run target; no validate probe exists for it yet.`);
        continue;
      }
      const bytes = [...probe].map((b) => "0x" + b.toString(16).padStart(2, "0")).join(", ");
      emit(`  if (!WebAssembly.validate(new Uint8Array([${bytes}]))) __rhoMissingFeatures.push("${feature}");`);
    }
    emit("  if (__rhoMissingFeatures.length > 0) {");
    emit("    class RhoFeatureUnsupported extends Error {");
    emit("      constructor(missing) {");
    emit('        super(`this WebAssembly engine cannot run the compiled module — it needs the wasm feature${missing.length === 1 ? "" : "s"} ` + missing.map((f) => `\'${f}\'`).join(", ") + ", which this engine does not provide (rebuild without the feature, or run on an engine that has it)");');
    emit('        this.name = "RhoFeatureUnsupported";');
    emit("        this.missing = missing;");
    emit("      }");
    emit("    }");
    emit("    throw new RhoFeatureUnsupported(__rhoMissingFeatures);");
    emit("  }");
    emit("");
  }
  emit("  const { instance } = await WebAssembly.instantiate(source, imports);");
  emit("  const M = instance.exports;");
  emit("  const MEM = M.memory;");
  emit("  let buf = null, bufLen = 0, view = null, bytes = null;");
  emit("  // Views over linear memory, rebuilt whenever a grow replaced the buffer —");
  emit("  // checked by identity AND byte length, because the grow detaches the old");
  emit("  // ArrayBuffer whose detached length reads 0.");
  emit("  const V = () => {");
  emit("    const b = MEM.buffer;");
  emit("    if (b !== buf || b.byteLength !== bufLen) { buf = b; bufLen = b.byteLength; view = new DataView(b); bytes = new Uint8Array(b); }");
  emit("    return { view, bytes };");
  emit("  };");

  // The debug carry (item 53): the trap record and the shadow call stack,
  // rendered the way `rho run` prints them, located against the compile's
  // own source table. Emitted only for a build with the debug instruments
  // on; a release glue carries none of it.
  const debugCarry = opts?.debug;
  if (debugCarry !== undefined) {
    emit("  // The debug build's runtime rendering: the compile's source table, the");
    emit("  // trap record's own text, and the shadow call stack under a runtime");
    emit("  // error — the same words 'rho run' prints, located file:line:col.");
    emit(`  const __MODS = [`);
    for (const mod of debugCarry.modules) {
      emit(`    { n: ${JSON.stringify(mod.name)}, b: ${mod.base}, l: [${mod.lines.join(", ")}] },`);
    }
    emit(`  ];`);
    emit(`  const __DEC = new TextDecoder(); // non-fatal: invalid UTF-8 reads as U+FFFD`);
    emit(`  const __LOC = (offset) => {`);
    emit(`    let lo = 1, hi = __MODS.length - 1, mod = __MODS[0];`);
    emit(`    while (lo <= hi) { const mid = (lo + hi) >> 1; if (__MODS[mid].b <= offset) { mod = __MODS[mid]; lo = mid + 1; } else { hi = mid - 1; } }`);
    emit(`    const local = offset - mod.b;`);
    emit(`    if (local < 0) return undefined;`);
    emit(`    let a = 1, z = mod.l.length - 1, line = 0;`);
    emit(`    while (a <= z) { const mid = (a + z) >> 1; if (mod.l[mid] <= local) { line = mid; a = mid + 1; } else { z = mid - 1; } }`);
    emit(`    return mod.n + ":" + (line + 1) + ":" + (local - mod.l[line] + 1);`);
    emit(`  };`);
    emit(`  const __TRAP = () => {`);
    emit(`    const { view } = V();`);
    emit(`    const kind = view.getUint32(${TRAP_RECORD_ADDR}, true);`);
    emit(`    if (kind === ${TRAP_KIND_NONE}) return null;`);
    emit(`    const index = view.getInt32(${TRAP_RECORD_ADDR} + 4, true);`);
    emit(`    const length = view.getUint32(${TRAP_RECORD_ADDR} + 8, true);`);
    emit(`    const offset = view.getUint32(${TRAP_RECORD_ADDR} + 12, true);`);
    emit(`    let what;`);
    emit(`    switch (kind) {`);
    emit(`      case ${TRAP_KIND_INDEX_OOB}: what = "index " + index + " out of bounds (length " + length + ")"; break;`);
    emit(`      case ${TRAP_KIND_OOM}: what = "out of memory (" + index + " bytes)"; break;`);
    emit(`      case ${TRAP_KIND_DIV_FAULT}: what = "integer division fault (divisor " + index + ")"; break;`);
    emit(`      case ${TRAP_KIND_INT_OVERFLOW}: what = "integer overflow"; break;`);
    emit(`      case ${TRAP_KIND_STACK}: what = "stack budget exceeded (used " + length + " of " + index + " bytes)"; break;`);
    emit(`      case ${TRAP_KIND_ASSERT}: {`);
    emit(`        const p = view.getUint32(${TRAP_RECORD_ADDR} + 16, true);`);
    emit(`        const l = view.getUint32(${TRAP_RECORD_ADDR} + 20, true);`);
    emit(`        const msg = p > 0 && l > 0 ? __DEC.decode(V().bytes.subarray(p, p + l)) : undefined;`);
    emit(`        what = "assertion failed: " + (msg ?? "<unreadable message>");`);
    emit(`        break;`);
    emit(`      }`);
    emit(`      case ${TRAP_KIND_RESULT_ERR}: {`);
    emit(`        const p = index;`);
    emit(`        let payload;`);
    emit(`        if (p > 0) { const { view: rv, bytes: rb } = V(); const len = rv.getUint32(p + 12, true); if (len > 0 && p + 20 + len <= rb.length) payload = __DEC.decode(rb.subarray(p + 20, p + 20 + len)); }`);
    emit(`        what = payload !== undefined ? "main returned Err('" + payload + "')" : "main returned Err";`);
    emit(`        break;`);
    emit(`      }`);
    emit(`      case ${TRAP_KIND_OPTION_NONE}: what = "unwrap on None"; break;`);
    emit(`      case ${TRAP_KIND_NEG_LEN}: what = "negative length (count " + index + ")"; break;`);
    emit(`      case ${TRAP_KIND_MAP_MUTATED}: what = "map changed during iteration"; break;`);
    emit(`      default: what = "runtime failure (kind " + kind + ")"; break;`);
    emit(`    }`);
    emit(`    const at = offset > 0 ? __LOC(offset) : undefined;`);
    emit(`    return at === undefined ? what : what + " at " + at;`);
    emit(`  };`);
    emit(`  const __TRACE = () => {`);
    emit(`    const { view, bytes } = V();`);
    emit(`    const base = view.getUint32(${TRACE_STACK_BASE}, true);`);
    emit(`    const count = view.getUint32(${TRACE_STACK_COUNT}, true);`);
    emit(`    if (base === 0 || count === 0) return undefined;`);
    emit(`    const n = Math.min(count, ${TRACE_STACK_MAX_FRAMES});`);
    emit(`    const parts = [];`);
    emit(`    for (let i = n - 1; i >= 0; i--) {`);
    emit(`      const entry = base + i * ${TRACE_ENTRY_BYTES};`);
    emit(`      if (entry + ${TRACE_ENTRY_BYTES} > bytes.length) break;`);
    emit(`      const ptr = view.getUint32(entry, true);`);
    emit(`      const len = view.getUint32(entry + 4, true);`);
    emit(`      const off = view.getUint32(entry + 8, true);`);
    emit(`      const name = ptr > 0 && len > 0 ? __DEC.decode(bytes.subarray(ptr, ptr + len)) : "?";`);
    emit(`      const at = off > 0 ? __LOC(off) : undefined;`);
    emit(`      const body = at === undefined ? (name || "?") : (name || "?") + " (" + at + ")";`);
    emit(`      parts.push(i === n - 1 ? "at " + body : body);`);
    emit(`    }`);
    emit(`    const rest = count - n;`);
    emit(`    if (rest > 0) parts.push("... " + rest + " more");`);
    emit(`    return parts.length > 0 ? parts.join(" ← ") : undefined;`);
    emit(`  };`);
    emit(`  // A runtime error from a module call renders as the checked trap text`);
    emit(`  // under the shadow call stack; an error the compiler did not`);
    emit(`  // instrument (kind 0, a TypeError, an extern throw) passes through.`);
    emit(`  const __rhoRethrow = (err) => {`);
    emit(`    if (!(err instanceof WebAssembly.RuntimeError)) return err;`);
    emit(`    const what = __TRAP();`);
    emit(`    if (what === null) return err;`);
    emit(`    const trace = __TRACE();`);
    emit(`    const out = new Error(trace === undefined ? what : what + "\\n" + trace);`);
    emit(`    out.name = "RhoRuntimeError";`);
    emit(`    throw out;`);
    emit(`  };`);
    if (debugCarry.leakReport === true) {
      emit(`  // The dev build's page-unload leak report: the allocation-log walk`);
      emit(`  // 'rho run --leak-report' prints, one line per leaked type, the`);
      emit(`  // sites located against the source table. A clean heap prints`);
      emit(`  // nothing.`);
      emit(`  if (typeof window !== "undefined") {`);
      emit(`    window.addEventListener("pagehide", () => {`);
      emit(`      const live = M.__rho_live_objects();`);
      emit(`      if (live === 0) return;`);
      emit(`      const { view, bytes } = V();`);
      emit(`      const base = view.getUint32(${ALLOC_LOG_STATE_ADDR}, true);`);
      emit(`      const cap = view.getUint32(${ALLOC_LOG_STATE_ADDR} + 4, true);`);
      emit(`      const buckets = new Map();`);
      emit(`      if (base !== 0 && cap !== 0) {`);
      emit(`        for (let slot = 0; slot < cap; slot++) {`);
      emit(`          const entry = base + slot * ${ALLOC_LOG_ENTRY_SIZE};`);
      emit(`          if (entry + ${ALLOC_LOG_ENTRY_SIZE} > bytes.length) break;`);
      emit(`          const ptr = view.getUint32(entry, true);`);
      emit(`          if (ptr === 0 || ptr === 0xffffffff) continue;`);
      emit(`          const tag = view.getUint32(entry + 4, true);`);
      emit(`          const site = view.getUint32(entry + 8, true);`);
      emit(`          const key = tag + "@" + site;`);
      emit(`          const row = buckets.get(key);`);
      emit(`          if (row === undefined) buckets.set(key, { tag, site, count: 1 });`);
      emit(`          else row.count++;`);
      emit(`        }`);
      emit(`      }`);
      emit(`      const byTag = new Map();`);
      emit(`      for (const row of buckets.values()) {`);
      emit(`        const t = byTag.get(row.tag) ?? { sites: [], total: 0 };`);
      emit(`        t.sites.push({ site: row.site, count: row.count });`);
      emit(`        t.total += row.count;`);
      emit(`        byTag.set(row.tag, t);`);
      emit(`      }`);
      emit(`      const lines = ["rho leak report: " + live + " live objects at page unload"];`);
      emit(`      const order = [...byTag.entries()].sort((x, y) => y[1].total - x[1].total);`);
      emit(`      for (const [tag, t] of order) {`);
      emit(`        const sites = t.sites.sort((x, y) => (y.count !== x.count ? y.count - x.count : x.site - y.site)).map(({ site }) => {`);
      emit(`          if (site === 0) return "runtime helpers";`);
      emit(`          const at = __LOC(site);`);
      emit(`          return at === undefined ? "source offset " + site : at;`);
      emit(`        });`);
      emit(`        lines.push("  " + t.total + " × type " + tag + " (allocated at " + sites.join(", ") + ")");`);
      emit(`      }`);
      emit(`      console.error(lines.join("\\n"));`);
      emit(`    }, { once: true });`);
      emit(`  }`);
    }
    emit("");
  }

  const hasRichImports = abi.imports.some(
    (imp) => imp.params.some((p) => p.kind !== "scalar") || (imp.result !== undefined && imp.result.kind !== "scalar"),
  );
  const hasBuffers =
    abi.exports.some(
      (e) => e.kind === "fn" && (e.params.some((p) => p.kind !== "scalar") || (e.result !== undefined && e.result.kind !== "scalar")),
    ) || hasRichImports;
  const hasCharStrings = charStrings.size > 0;
  // The view registry and release() exist only when some export hands out a
  // view result — pay for what the boundary uses.
  const hasViews = [...resolved.values()].some((v) => v.result);
  // The whole-heap reset's glue surface: the module exports rho_abi_reset
  // ([build] heap-reset), so reset() joins the object — refusing by name
  // while any view it handed out is live, because the rewind frees the very
  // memory every view wraps.
  const hasReset = abi.exports.some((e) => e.kind === "fn" && e.name === "rho_abi_reset");
  // Validation applies to scalars too, so `fail` exists whenever any export
  // is exposed; the buffer machinery only when a rich value crosses.
  if (declaredNames.size > 0) {
    emit("  const fail = (fn, param, expected) => {");
    emit("    throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);");
    emit("  };");
  }
  if (hasCharStrings) {
    emit("  // Exactly one code point, surrogate pairs included and lone surrogates");
    emit("  // refused: the one-character law of the [web.chars] string mapping.");
    emit("  const oneChar = (s) => {");
    emit("    const n = s.length;");
    emit("    if (n === 1) { const c = s.charCodeAt(0); return c < 0xd800 || c > 0xdfff; }");
    emit("    if (n === 2) { const c = s.charCodeAt(0); return c >= 0xd800 && c <= 0xdbff && s.charCodeAt(1) >= 0xdc00 && s.charCodeAt(1) <= 0xdfff; }");
    emit("    return false;");
    emit("  };");
  }
  if (hasBuffers || hasTypeClasses) {
    // The class surface releases its constructed values through the
    // boundary free, so the pair joins whenever a type class rides (the
    // emitter exports `rho_abi_free` for every module with annotated
    // types — see module.ts's exported-types boundary law).
    emit("  const ALLOC = M.rho_abi_alloc;");
    emit("  const FREE = M.rho_abi_free;");
    emit("  const ENC = new TextEncoder();");
    emit("  const DEC = new TextDecoder(); // non-fatal: invalid UTF-8 reads as U+FFFD");
    emit("  // A host typed array over a DETACHED ArrayBuffer reads as length 0 —");
    emit("  // exactly an empty buffer to every read — but writing through it throws,");
    emit("  // and reading a byte out of one hands the fill `undefined`. A zero-length");
    emit("  // argument is probed (slice throws exactly on a detached buffer), so a");
    emit("  // detached one is refused here by name, never deeper and never silently.");
    emit("  const detached = (a) => {");
    emit("    try { a.buffer.slice(0, 0); return false; } catch { return true; }");
    emit("  };");
    emit("");
  }
  if (hasViews) {
    emit("  // The live view results, keyed by the view object, valued by the result");
    emit("  // object each wraps. The objects stay host-owned until release(view) —");
    emit("  // never releasing leaks, and the leak shows in liveObjects().");
    emit("  const VIEWS = new Map();");
    emit("  const release = (view) => {");
    emit("    if (!ArrayBuffer.isView(view)) {");
    emit(`      fail("release", "view", "a live view this module handed out (a typed array over module memory)");`);
    emit("    }");
    emit("    const obj = VIEWS.get(view);");
    emit("    if (obj === undefined) {");
    emit(`      fail("release", "view", "a live view this module handed out — a copy, or one already released, is refused");`);
    emit("    }");
    emit("    VIEWS.delete(view);");
    emit("    FREE(obj);");
    emit("  };");
    emit("");
  }
  if (hasReset) {
    emit("  // The whole-heap reset ([build] heap-reset): drops every heap object —");
    emit("  // each Drop hook exactly once — rewinds the allocator, and answers the");
    emit("  // objects dropped. LEGAL ONLY WHILE THE HOST HOLDS NO VIEW: a view this");
    emit("  // module handed out points into the memory the rewind frees, so one");
    emit("  // live view refuses the call by name (release(view) first).");
    if (hasViews) {
      emit("  const reset = () => {");
      emit("    if (VIEWS.size > 0) {");
      emit(`      throw new TypeError("reset: the module still holds a live view — release(view) first; a reset frees the memory every view wraps");`);
      emit("    }");
      emit("    return M.rho_abi_reset();");
      emit("  };");
    } else {
      emit("  const reset = () => M.rho_abi_reset();");
    }
    emit("");
  }

  // The composite boundary's runtime (rho_abi v1): the module's own shape
  // records as static descriptors, then the one check/build/read trio every
  // composite parameter and result walks. The trio is emitted only when a
  // composite actually crosses (or the module carries exported types — the
  // class surface builds through the same trio).
  if (hasComposites || hasTypeClasses) {
    emit("  // The shape records (rho_abi v1), as static descriptors: k is the kind,");
    emit("  // n the declared name, s/t the alloc_obj size and runtime type tag, x");
    emit("  // the TypeError phrase, f the struct fields [name, offset, value], v the");
    emit("  // enum variants [name, [offset, value] slots] (a variant's tag is its");
    emit("  // index, packed into the +8 tag word's high half — tag | (i << 16) —");
    emit("  // payload slots from +12), in/ok/err the Option/Result inner values.");
    for (const [name, literal] of descLiterals) {
      emit(`  const ${name} = ${literal};`);
    }
    emit(`  const LEAFX = ${JSON.stringify(LEAF_EXPECTED)};`);
    emit("  const X = (d) => (d.x !== undefined ? d.x : LEAFX[d.k]);");
    emit("  const isObj = (v) => typeof v === \"object\" && v !== null && !Array.isArray(v);");
    // The typed scalar-array kinds' shared machinery, emitted only when a
    // composite reaches one: the exact class (null for bool — JS has no
    // boolean typed array), the element-law key, the element-count bound
    // and the allocator kind code per kind, plus the element checks the
    // plain-array walk shares with the top-level path.
    if (hasArrayComposites) {
      emit("  const ARR = {");
      for (const [kind, kindInfo] of Object.entries(ARRAY_ELEM_INFO) as [RhoAbiArrayKind, ArrayElemInfo][]) {
        const ctor = kindInfo.ctor !== null ? kindInfo.ctor : "null";
        emit(`    ${JSON.stringify(kind)}: { c: ${ctor}, e: ${JSON.stringify(kindInfo.scalar)}, b: ${kindInfo.bound}, code: ${ABI_VALUE_KIND_CODES[kind]} },`);
      }
      emit("  };");
      emit("  const ELEM_CHECK = {");
      for (const scalar of ["i32", "i64", "f32", "f64", "bool", "char"]) {
        emit(`    ${scalar}: (x) => ${SCALAR_CHECKS[scalar]!("x")},`);
      }
      emit("  };");
    }
    emit("  // Recursive validation, before ANY allocation: a wrong object fails with");
    emit("  // a TypeError naming the parameter and the path it failed at.");
    emit("  const checkV = (fn, param, d, v, path) => {");
    emit("    const k = d.k;");
    emit("    if (k === \"struct\") {");
    emit("      if (!isObj(v)) fail(fn, param + path, d.x);");
    emit("      for (const f of d.f) {");
    emit("        if (!(f[0] in v)) fail(fn, param + path + \".\" + f[0], X(f[2]));");
    emit("      }");
    emit("      if (Object.keys(v).length !== d.f.length) {");
    emit("        const known = new Set(d.f.map((f) => f[0]));");
    emit("        for (const key of Object.keys(v)) {");
    emit("          if (!known.has(key)) fail(fn, param + path + \".\" + key, \"an unused-property-free \" + d.n + \" object\");");
    emit("        }");
    emit("      }");
    emit("      for (const f of d.f) checkV(fn, param, f[2], v[f[0]], path + \".\" + f[0]);");
    emit("      return;");
    emit("    }");
    emit("    if (k === \"enum\") {");
    emit("      if (typeof v === \"string\") {");
    emit("        const x = d.v.find((w) => w[0] === v);");
    emit("        if (x === undefined || x[1].length !== 0) fail(fn, param + path, d.x);");
    emit("        return;");
    emit("      }");
    emit("      if (!isObj(v) || typeof v.tag !== \"string\") fail(fn, param + path, d.x);");
    emit("      const x = d.v.find((w) => w[0] === v.tag);");
    emit("      if (x === undefined || x[1].length === 0) fail(fn, param + path, d.x);");
    emit("      if (Object.keys(v).length !== x[1].length + 1) fail(fn, param + path, d.x + \" (variant \" + v.tag + \")\");");
    emit("      for (let i = 0; i < x[1].length; i++) {");
    emit("        const key = \"f\" + i;");
    emit("        if (!(key in v)) fail(fn, param + path + \".\" + v.tag + \".\" + key, X(x[1][i][1]));");
    emit("        checkV(fn, param, x[1][i][1], v[key], path + \".\" + v.tag + \".\" + key);");
    emit("      }");
    emit("      return;");
    emit("    }");
    emit("    if (k === \"option\") {");
    emit("      if (v === null) return;");
    emit("      checkV(fn, param, d.in, v, path);");
    emit("      return;");
    emit("    }");
    emit("    if (k === \"result\") {");
    emit(`      if (v instanceof ${names.error}) {`);
    emit("        checkV(fn, param, d.err, v.payload, path + \" (Err)\");");
    emit("        return;");
    emit("      }");
    emit("      checkV(fn, param, d.ok, v, path + \" (Ok)\");");
    emit("      return;");
    emit("    }");
    emit("    if (k === \"array-i32\" || k === \"array-i64\" || k === \"array-f32\" || k === \"array-f64\" || k === \"array-bool\" || k === \"array-char\") {");
    emit("      const a = ARR[k];");
    emit("      const plain = Array.isArray(v);");
    emit("      if (!(plain || (a.c !== null && v instanceof a.c))) fail(fn, param + path, X(d));");
    emit("      else if (plain) {");
    emit("        if (v.length > a.b) fail(fn, param + path, X(d));");
    emit("        for (let j = 0; j < v.length; j++) {");
    emit("          const x = v[j];");
    emit(`          if (!ELEM_CHECK[a.e](x)) fail(fn, param + path + "[" + j + "]", LEAFX[a.e]);`);
    emit("        }");
    emit("      }");
    emit("      return;");
    emit("    }");
    emit("    if (k === \"i32\") { if (!(typeof v === \"number\" && Number.isSafeInteger(v) && v >= -2147483648 && v <= 2147483647)) fail(fn, param + path, X(d)); return; }");
    emit(`    if (k === \"i64\") { if (!(${SCALAR_CHECKS.i64!("v")})) fail(fn, param + path, X(d)); return; }`);
    emit("    if (k === \"f32\" || k === \"f64\") { if (typeof v !== \"number\") fail(fn, param + path, X(d)); return; }");
    emit("    if (k === \"byte\") { if (!(typeof v === \"number\" && Number.isSafeInteger(v) && v >= 0 && v <= 255)) fail(fn, param + path, X(d)); return; }");
    emit("    if (k === \"char\") { if (!(typeof v === \"number\" && Number.isSafeInteger(v) && v >= 0 && v <= 0x10ffff && !(v >= 0xd800 && v <= 0xdfff))) fail(fn, param + path, X(d)); return; }");
    emit("    if (k === \"bool\") { if (typeof v !== \"boolean\") fail(fn, param + path, X(d)); return; }");
    emit(`    if (k === \"string\") { if (typeof v !== \"string\" || ENC.encode(v).length > ${MAX_BYTES}) fail(fn, param + path, X(d)); return; }`);
    emit(`    if (!(v instanceof Uint8Array) || v.length > ${MAX_BYTES}) fail(fn, param + path, X(d));`);
    emit("  };");
    emit("  const ALLOC_OBJ = M.rho_abi_alloc_obj;");
    emit("  // Build one checked value into module memory (the module owns the object");
    emit("  // tree from the call on): the shell via alloc_obj, heap-typed slots");
    emit("  // allocated first (ALLOC for the buffer kinds, buildV recursively), then");
    emit("  // the pointer stored at the slot the descriptor names.");
    emit("  const setSlot = (obj, off, d, v) => {");
    emit("    const k = d.k;");
    emit("    if (k === \"i32\") { V().view.setInt32(obj + off, v, true); return; }");
    emit("    if (k === \"i64\") { V().view.setBigInt64(obj + off, typeof v === \"bigint\" ? v : BigInt(v), true); return; }");
    emit("    if (k === \"f32\") { V().view.setFloat32(obj + off, v, true); return; }");
    emit("    if (k === \"f64\") { V().view.setFloat64(obj + off, v, true); return; }");
    emit("    if (k === \"byte\") { V().view.setUint8(obj + off, v); return; }");
    emit("    if (k === \"bool\") { V().view.setUint32(obj + off, v ? 1 : 0, true); return; }");
    emit("    if (k === \"char\") { V().view.setUint32(obj + off, v, true); return; }");
    emit("    if (k === \"string\") { const e = ENC.encode(v); const p = ALLOC(e.length, 1); V().bytes.set(e, p + 20); V().view.setUint32(obj + off, p, true); return; }");
    emit("    if (k === \"bytes\" || k === \"array-byte\") {");
    emit(`      const p = ALLOC(v.length, k === \"bytes\" ? ${ABI_VALUE_KIND_CODES.bytes} : ${ABI_VALUE_KIND_CODES["array-byte"]});`);
    emit("      { const w = V(); w.bytes.set(v, w.view.getUint32(p + 20, true)); }");
    emit("      V().view.setUint32(obj + off, p, true);");
    emit("      return;");
    emit("    }");
    emit("    if (k === \"array-i32\" || k === \"array-i64\" || k === \"array-f32\" || k === \"array-f64\" || k === \"array-bool\" || k === \"array-char\") {");
    emit("      const p = ALLOC(v.length, ARR[k].code);");
    emit("      { const w = V(); const d = w.view.getUint32(p + 20, true);");
    emit("        if (ARR[k].c === null) { for (let j = 0; j < v.length; j++) w.view.setUint32(d + 4 * j, v[j] ? 1 : 0, true); }");
    emit("        else { new (ARR[k].c)(w.bytes.buffer, d, v.length).set(ARR[k].e === \"i64\" && Array.isArray(v) ? v.map((x) => typeof x === \"bigint\" ? x : BigInt(x)) : v); }");
    emit("      }");
    emit("      V().view.setUint32(obj + off, p, true);");
    emit("      return;");
    emit("    }");
    emit("    V().view.setUint32(obj + off, buildV(d, v), true);");
    emit("  };");
    emit("  const buildV = (d, v) => {");
    emit("    const obj = ALLOC_OBJ(d.s, d.t);");
    emit("    if (d.k === \"struct\") {");
    emit("      for (const f of d.f) setSlot(obj, f[1], f[2], v[f[0]]);");
    emit("    } else if (d.k === \"enum\") {");
    emit("      const i = typeof v === \"string\" ? d.v.findIndex((w) => w[0] === v) : d.v.findIndex((w) => w[0] === v.tag);");
    emit("      V().view.setUint32(obj + 8, d.t | (i << 16), true);");
    emit("      const slots = d.v[i][1];");
    emit("      for (let j = 0; j < slots.length; j++) setSlot(obj, slots[j][0], slots[j][1], typeof v === \"string\" ? undefined : v[\"f\" + j]);");
    emit("    } else if (d.k === \"option\") {");
    emit("      if (v === null) { V().view.setUint32(obj + 8, d.t | (1 << 16), true); }");
    emit("      else { setSlot(obj, d.o, d.in, v); }");
    emit("    } else {");
    emit(`      if (v instanceof ${names.error}) { V().view.setUint32(obj + 8, d.t | (1 << 16), true); setSlot(obj, d.ero, d.err, v.payload); }`);
    emit("      else { setSlot(obj, d.oko, d.ok, v); }");
    emit("    }");
    emit("    return obj;");
    emit("  };");
    emit("  // Read one slot (an absolute address of the value cell) back out: scalars");
    emit("  // ride inline, heap kinds follow the pointer at the cell (a string's bytes");
    emit("  // inline at +20, a buffer's behind the data pointer), a composite follows");
    emit("  // it into readObj. Nothing is freed here — a result tree is read whole,");
    emit("  // then the ROOT is released once and the module's disposal walk frees the");
    emit("  // nested objects with it.");
    emit("  const readSlot = (d, base, off) => {");
    emit("    const k = d.k;");
    emit("    if (k === \"i32\") return V().view.getInt32(base + off, true);");
    emit("    if (k === \"i64\") return V().view.getBigInt64(base + off, true);");
    emit("    if (k === \"f32\") return V().view.getFloat32(base + off, true);");
    emit("    if (k === \"f64\") return V().view.getFloat64(base + off, true);");
    emit("    if (k === \"byte\") return V().view.getUint8(base + off);");
    emit("    if (k === \"bool\") return V().view.getUint32(base + off, true) !== 0;");
    emit("    if (k === \"char\") return V().view.getUint32(base + off, true);");
    emit("    if (k === \"string\") { const p = V().view.getUint32(base + off, true); const w = V(); const len = w.view.getUint32(p + 12, true); return DEC.decode(w.bytes.subarray(p + 20, p + 20 + len)); }");
    emit("    if (k === \"bytes\" || k === \"array-byte\") { const p = V().view.getUint32(base + off, true); const w = V(); const len = w.view.getUint32(p + 12, true); const data = w.view.getUint32(p + 20, true); return w.bytes.slice(data, data + len); }");
    emit("    if (k === \"array-i32\" || k === \"array-i64\" || k === \"array-f32\" || k === \"array-f64\" || k === \"array-bool\" || k === \"array-char\") { const p = V().view.getUint32(base + off, true); const w = V(); const len = w.view.getUint32(p + 12, true); const data = w.view.getUint32(p + 20, true); if (ARR[k].c === null) { const out = new Array(len); for (let j = 0; j < len; j++) out[j] = w.view.getUint32(data + 4 * j, true) !== 0; return out; } return new (ARR[k].c)(w.bytes.buffer, data, len).slice(); }");
    emit("    return readObj(d, V().view.getUint32(base + off, true));");
    emit("  };");
    emit("  const readObj = (d, ptr) => {");
    emit("    if (d.k === \"struct\") {");
    emit("      const out = {};");
    emit("      for (const f of d.f) out[f[0]] = readSlot(f[2], ptr, f[1]);");
    emit("      return out;");
    emit("    }");
    emit("    if (d.k === \"enum\") {");
    emit("      const i = V().view.getUint32(ptr + 8, true) >>> 16;");
    emit("      const x = d.v[i];");
    emit("      if (x === undefined) throw new Error(\"rho enum \" + d.n + \": variant tag \" + i + \" is outside the declared set\");");
    emit("      if (x[1].length === 0) return x[0];");
    emit("      const out = { tag: x[0] };");
    emit("      for (let j = 0; j < x[1].length; j++) out[\"f\" + j] = readSlot(x[1][j][1], ptr, x[1][j][0]);");
    emit("      return out;");
    emit("    }");
    emit("    if (d.k === \"option\") {");
    emit("      return (V().view.getUint32(ptr + 8, true) >>> 16) === 0 ? readSlot(d.in, ptr, d.o) : null;");
    emit("    }");
    emit("    // A nested Result never crosses (the boundary rejects the shape); only a");
    emit("    // hand-built section could carry one, and it is refused, not misread.");
    emit("    throw new Error(\"rho Result crosses only as an export's result or parameter\");");
    emit("  };");
    emit("");
  }

  // One method per declared fn export, in section order.
  for (const exp of abi.exports) {
    if (exp.kind !== "fn" || !declaredNames.has(exp.name)) continue;
    const conf = resolved.get(exp.name);
    const charString = (opts?.chars?.[exp.name] ?? "") === "string";
    const info = compositeInfo.get(exp.name);

    // The TypeError labels name the ABI v2 source parameters (the same
    // spelling law the declarations use, `tsParamName`), computed ONCE per
    // export — the namer is order-dependent by design (a duplicate falls to
    // the positional spelling), so every reference to parameter i must read
    // the same label. The generated JS parameter BINDINGS stay the
    // positional `argN` — only the message carries the source name, so no
    // source identifier can ever shadow a glue local.
    const labelTaken = new Set<string>();
    const labels = exp.params.map((_, i) => tsParamName(exp.paramNames[i], i, labelTaken));
    const labelOf = (i: number): string => labels[i]!;

    // The wrapper's JS bindings carry the ABI v4 defaults as their own
    // parameter defaults: an omitted argument fills with the folded
    // constant BEFORE validation runs, so the parameter law (shape, bounds,
    // detached probes) judges the value that actually crosses. A char in
    // the string mapping fills as its one-character string.
    const expDefaults = exp.paramDefaults ?? [];
    const jsDefaultLiteral = (d: ParamDefault): string => {
      if (d.kind === "string") return JSON.stringify(d.value);
      if (d.name === "bool") return d.value ? "true" : "false";
      if (d.name === "i64") return `${d.value}n`;
      if (d.name === "char") {
        return charString ? JSON.stringify(String.fromCodePoint(Number(d.value))) : String(d.value);
      }
      if (d.name === "f32" || d.name === "f64") return String(d.value);
      return String(d.value);
    };
    const wrapperParams = exp.params
      .map((_, i) => (expDefaults[i] !== undefined ? `arg${i} = ${jsDefaultLiteral(expDefaults[i]!)}` : `arg${i}`))
      .join(", ");
    emit(`  const ${exp.name} = (${wrapperParams}) => {`);
    // The debug carry wraps every method body: a checked trap renders as
    // the record's text under the shadow call stack (the TypeError law is
    // untouched — validation failures pass through the rethrower as they
    // are). A release build wraps nothing.
    if (debugCarry !== undefined) {
      emit("    try {");
    }
    // Validate everything first: no allocation, no crossing on a wrong call.
    // A composite parameter validates recursively (the descriptor's phrases
    // name the parameter plus the field/variant path that failed); a typed
    // scalar-array parameter bounds-checks the element count, then the
    // shape (the exact typed-array class, whose elements carry their own
    // law, or a plain array walked element by element — a bad element is
    // named with its index), then the detached-buffer probe. The count read
    // is null-guarded: a missing or null argument has no `.length` to read,
    // and it must reach the shape check below, which raises the pointed
    // kind message instead of a bare "cannot read properties of undefined"
    // crash (tools/boundary-fuzz.test.mjs caught the unguarded read).
    exp.params.forEach((param, i) => {
      const arg = `arg${i}`;
      const label = JSON.stringify(labelOf(i));
      const pDesc = info?.params[i];
      if (pDesc !== undefined) {
        emit(`    checkV(${JSON.stringify(exp.name)}, ${label}, ${pDesc}, ${arg}, "");`);
        return;
      }
      if (isArrayValue(param)) {
        const kindInfo = ARRAY_ELEM_INFO[param.kind];
        const expected = JSON.stringify(expectedOf(param));
        emit(`    if (${arg} != null && ${arg}.length > ${kindInfo.bound}) fail(${JSON.stringify(exp.name)}, ${label}, ${JSON.stringify(`${expectedOf(param)} of at most ${kindInfo.bound} elements`)});`);
        const shapeCheck =
          kindInfo.ctor !== null ? `${arg} instanceof ${kindInfo.ctor} || Array.isArray(${arg})` : `Array.isArray(${arg})`;
        emit(`    if (!(${shapeCheck})) fail(${JSON.stringify(exp.name)}, ${label}, ${expected});`);
        emit(`    else if (Array.isArray(${arg})) {`);
        emit(`      for (let j = 0; j < ${arg}.length; j++) {`);
        emit(`        const x = ${arg}[j];`);
        emit(`        if (!(${SCALAR_CHECKS[kindInfo.scalar]!("x")})) fail(${JSON.stringify(exp.name)}, ${label} + "[" + j + "]", ${JSON.stringify(kindInfo.elemExpected)});`);
        emit("      }");
        emit("    }");
        emit(
          `    if (${arg}.byteLength === 0 && detached(${arg})) fail(${JSON.stringify(exp.name)}, ${label}, ${JSON.stringify("a live typed array (one over a detached ArrayBuffer is refused)")});`,
        );
        return;
      }
      const check = checkExpr(param, arg, charString)!;
      const expected = param.kind === "scalar" && param.name === "char" && charString
        ? JSON.stringify(charExpected(true))
        : JSON.stringify(expectedOf(param));
      emit(`    if (!(${check})) fail(${JSON.stringify(exp.name)}, ${label}, ${expected});`);
    });
    // Encode rich parameters.
    const buffers: { arg: number; encoded: string; len: string; ptr: string }[] = [];
    const compositePtrs = new Map<number, string>();
    exp.params.forEach((param, i) => {
      const pDesc = info?.params[i];
      if (pDesc !== undefined) {
        // A composite parameter builds its whole object tree through
        // alloc_obj (validation already ran, so the build cannot see a
        // wrong shape); ALLOC_OBJ may grow memory, and every view access
        // goes through V() — always the buffer current at that step.
        // A constructed instance of one of this module's exported types
        // passes by pointer (the build law already validated it at
        // construction; the transfer hands the module the object). A plain
        // object builds through the same path as before.
        const cls = pDesc !== undefined ? classByDesc.get(pDesc) : undefined;
        if (cls !== undefined) {
          emit(`    const b${i} = arg${i} instanceof ${cls} ? ${cls}.__rhoPtrOf(arg${i}) : buildV(${pDesc}, arg${i});`);
        } else {
          emit(`    const b${i} = buildV(${pDesc}, arg${i});`);
        }
        compositePtrs.set(i, `b${i}`);
        return;
      }
      if (param.kind === "scalar") return;
      const encoded = `b${i}`;
      if (param.kind === "string") {
        emit(`    const ${encoded} = ENC.encode(arg${i});`);
      } else if (param.kind === "array-i64") {
        // The plain-array leg may carry safe-integer numbers (validation
        // pinned every element, so BigInt(v) cannot throw); BigInt64Array's
        // own set refuses a Number element, so the copy normalizes first.
        // The exact BigInt64Array class needs no conversion.
        emit(
          `    const ${encoded} = Array.isArray(arg${i}) ? arg${i}.map((x) => typeof x === "bigint" ? x : BigInt(x)) : arg${i};`,
        );
      } else {
        emit(`    const ${encoded} = arg${i};`);
      }
      // A typed scalar-array parameter validated completely above (count
      // bound, element law, detached probe) — only the buffer entry rides
      // here. The other kinds bound here: bytes for a string or Bytes
      // value, element slots for Array[byte] (the array is byte-packed, so
      // the allocation is len bytes under the same i32 ceiling).
      if (isArrayValue(param)) {
        buffers.push({ arg: i, encoded, len: `arg${i}.length`, ptr: `p${i}` });
        return;
      }
      const isByteElem = param.kind === "array-byte";
      const bound = isByteElem ? MAX_ELEMS : MAX_BYTES;
      const unit = isByteElem ? "elements" : "bytes";
      const expected = JSON.stringify(`${expectedOf(param)} of at most ${bound} ${unit}`);
      emit(`    if (${encoded}.length > ${bound}) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(labelOf(i))}, ${expected});`);
      emit(`    if (${encoded}.byteLength === 0 && detached(${encoded})) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(labelOf(i))}, ${JSON.stringify("a live Uint8Array (one over a detached ArrayBuffer is refused)")});`);
      buffers.push({ arg: i, encoded, len: `${encoded}.length`, ptr: `p${i}` });
    });
    // Allocate + fill (views refreshed: ALLOC may grow memory). A string
    // buffer's payload sits inline at ptr+20; a Bytes payload lives behind
    // the data pointer at obj+20, byte-packed; an Array[byte] payload is
    // byte-packed the same way — one byte per element behind the same
    // pointer (the allocator zeroed the slots, so the host writes each
    // byte into place). A
    // view-mode buffer parameter takes the same pathway — one copy in, then
    // the module owns it.
    for (const b of buffers) {
      const param = exp.params[b.arg]!;
      // The allocator's kind parameter is the section's own kind code.
      const kindCode = ABI_VALUE_KIND_CODES[param.kind];
      emit(`    const ${b.ptr} = ALLOC(${b.len}, ${kindCode});`);
      if (param.kind === "string") {
        emit(`    V().bytes.set(${b.encoded}, ${b.ptr} + 20);`);
      } else if (param.kind === "bytes") {
        emit(`    { const v = V(); v.bytes.set(${b.encoded}, v.view.getUint32(${b.ptr} + 20, true)); }`);
      } else if (isArrayValue(param)) {
        // A typed scalar-array payload sits behind the data pointer at
        // obj+20, element i at data + width*i: the elements copy in through
        // one typed-array set of the exact class (whose conversion law the
        // validation pinned element-wise for plain arrays), or word by
        // word for bool (0/1, no JS boolean typed array). rho_raw_alloc's
        // buffers are 8-byte aligned, so every element width views legal.
        const ctor = ARRAY_ELEM_INFO[param.kind].ctor;
        if (ctor !== null) {
          emit(`    { const v = V(); const d = v.view.getUint32(${b.ptr} + 20, true); new ${ctor}(v.bytes.buffer, d, ${b.encoded}.length).set(${b.encoded}); }`);
        } else {
          emit(`    { const v = V(); const d = v.view.getUint32(${b.ptr} + 20, true); for (let j = 0; j < ${b.encoded}.length; j++) v.view.setUint32(d + 4 * j, ${b.encoded}[j] ? 1 : 0, true); }`);
        }
      } else {
        emit(`    { const v = V(); const d = v.view.getUint32(${b.ptr} + 20, true); v.bytes.set(${b.encoded}, d); }`);
      }
    }
    // Call with the boundary arguments: one pointer per rich value; a char
    // in the string mapping rides its code point.
    const callArgs: string[] = [];
    exp.params.forEach((param, i) => {
      const built = compositePtrs.get(i);
      if (built !== undefined) {
        callArgs.push(built);
      } else if (param.kind === "scalar") {
        if (param.name === "char" && charString) {
          callArgs.push(`arg${i}.codePointAt(0)`);
        } else if (param.name === "i64" || param.name === "u64") {
          // The validated safe-integer number converts here, at the last
          // step before the call; a bigint passes through untouched.
          callArgs.push(`typeof arg${i} === "number" ? BigInt(arg${i}) : arg${i}`);
        } else {
          callArgs.push(`arg${i}`);
        }
      } else {
        const b = buffers.find((x) => x.arg === i)!;
        callArgs.push(b.ptr);
      }
    });
    const resultInfo = info?.result;
    const richResult = exp.result !== undefined && exp.result.kind !== "scalar" && resultInfo === undefined;
    const call = `M.${exp.name}(${callArgs.join(", ")})`;
    if (resultInfo !== undefined) {
      // A composite result is read through its shape record, then the root
      // object is released once — the module's disposal walk frees the
      // nested objects with it. A Result throws on the Err tag (payload
      // converted first, release before the throw: no leak on either arm).
      if (resultInfo.kind === "result") {
        emit(`    const r = ${call};`);
        emit("    const { view: rv } = V();");
        emit("    if ((rv.getUint32(r + 8, true) >>> 16) !== 0) {");
        emit(`      const payload = readSlot(${resultInfo.name}.err, r, ${resultInfo.name}.ero);`);
        emit("      FREE(r);");
        emit(`      throw new ${names.error}(payload);`);
        emit("    }");
        emit(`    const out = readSlot(${resultInfo.name}.ok, r, ${resultInfo.name}.oko);`);
        emit("    FREE(r);");
        emit("    return out;");
      } else {
        emit(`    const r = ${call};`);
        emit(`    const out = readObj(${resultInfo.name}, r);`);
        emit("    FREE(r);");
        emit("    return out;");
      }
    } else if (!richResult) {
      if (exp.result !== undefined && exp.result.kind === "scalar" && exp.result.name === "char" && charString) {
        // A char in the string mapping converts back to a one-character
        // string; a value outside the scalar range reads as U+FFFD, the same
        // non-fatal law the string decode has (only a hand-built module can
        // produce one — rho's own char law keeps its values scalar).
        emit(`    const cp = ${call};`);
        emit(`    return cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "\\uFFFD";`);
      } else if (exp.result !== undefined && exp.result.kind === "scalar" && exp.result.name === "bool") {
        // A bool rides a wasm i32; expose the boolean the declarations spell.
        emit(`    return ${call} !== 0;`);
      } else {
        emit(`    return ${call};`);
      }
    } else {
      // A rich result is the object's pointer; its length sits in the
      // header at +12 (the one offset every boundary shape shares). In
      // view mode the payload is NOT copied out and the object is NOT
      // released: the host reads it through a real Uint8Array over module
      // memory and releases the object with release(view). Views are
      // refreshed after the call, which may have grown memory, so the view
      // is always created over the buffer current at the call's end.
      emit(`    const r = ${call};`);
      if (exp.result!.kind === "string") {
        emit("    const { view: rv, bytes: rb } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const text = DEC.decode(rb.subarray(r + 20, r + 20 + len));");
        emit("    FREE(r);");
        emit("    return text;");
      } else if (conf?.result === true) {
        // Zero-copy view mode: the payload region of the host-owned result
        // object, no copy out, no release — release(view) frees it. A view
        // is valid until a call that may grow memory (a growth detaches it)
        // or until its release. The view's shape is the payload's own law:
        // byte-packed Bytes and Array[byte] hand a Uint8Array over the
        // region (one byte per element), a typed scalar array hands the
        // exact class at its slot width — Int32Array, BigInt64Array,
        // Float32Array, Float64Array, and Uint32Array for the char code
        // points (the allocator's data buffers are 8-byte aligned, so every
        // slot width views legal); Array[bool] cannot view and the config
        // refuses it, so this branch never sees one. Views are refreshed
        // after the call, which may have grown memory, so every view is
        // created over the buffer current at the call's end.
        const viewCtor = VIEW_RESULT_CTORS[exp.result!.kind]!;
        emit("    const { view: rv } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit(`    const out = new ${viewCtor}(MEM.buffer, data, len);`);
        emit("    VIEWS.set(out, r);");
        emit("    return out;");
      } else if (exp.result !== undefined && isArrayValue(exp.result)) {
        // Copy mode for a typed scalar array, the default: the elements
        // gather out of the region the result object owns — element i at
        // data + width*i — into a fresh typed array the HOST owns (a
        // [web.views] opt-in hands the region itself instead, above), then
        // the object is released. bool gathers word by word into a plain
        // boolean[] (no JS boolean typed array — and no view either, the
        // one array kind the view mode cannot spell).
        const ctor = ARRAY_ELEM_INFO[exp.result.kind].ctor;
        emit("    const { view: rv, bytes: rb } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        if (ctor !== null) {
          emit(`    const out = new ${ctor}(rb.buffer, data, len).slice();`);
        } else {
          emit("    const out = new Array(len);");
          emit("    for (let j = 0; j < len; j++) out[j] = rv.getUint32(data + 4 * j, true) !== 0;");
        }
        emit("    FREE(r);");
        emit("    return out;");
      } else {
        // Copy mode: the payload is gathered out of the region the result
        // object owns, then the object is released. A Bytes payload and an
        // Array[byte] payload are both byte-packed — one contiguous slice.
        emit("    const { view: rv, bytes: rb } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit("    const out = rb.slice(data, data + len);");
        emit("    FREE(r);");
        emit("    return out;");
      }
    }
    if (debugCarry !== undefined) {
      emit("    } catch (err) { throw __rhoRethrow(err); }");
    }
    emit("  };");
    emit("");
  }

  // The exported types' class surface (glue law F): one class per
  // `#[export]`-annotated type, carrying the type's construction and — for a
  // struct — the field accessors and the release. An instance passes to any
  // export whose signature names the type by pointer; `free()` releases a
  // value the host constructed and never handed over (one the module owns
  // after a call is the module's to release — freeing twice corrupts the
  // shared heap the way a double `drop` in rho would).
  for (const t of typeClasses) {
    const value = t.value;
    if (value.kind === "struct") {
      emit(`  class ${t.jsName} {`);
      emit("    #ptr;");
      emit("    constructor(ptr) { this.#ptr = ptr; }");
      emit(`    static __rhoPtrOf(x) { return x.#ptr; }`);
      emit(`    static new(fields) {`);
      emit(`      checkV(${JSON.stringify(`${t.jsName}.new`)}, ${JSON.stringify("fields")}, ${t.desc}, fields, "");`);
      emit(`      return new ${t.jsName}(buildV(${t.desc}, fields));`);
      emit("    }");
      for (const f of value.fields) {
        const keyOk = TS_IDENTIFIER.test(f.name) && !TS_RESERVED.has(f.name);
        const key = keyOk ? f.name : JSON.stringify(f.name);
        emit(`    get ${key}() { return readSlot(${t.desc}.f[${value.fields.indexOf(f)}][2], this.#ptr, ${t.desc}.f[${value.fields.indexOf(f)}][1]); }`);
        // A setter writes through setSlot: scalars inline, heap kinds
        // allocate first, and the replaced value releases once (an immortal
        // pool literal's release is the walk's no-op — the same law the
        // module's own field writes keep).
        const fk = f.value.kind;
        const fieldIsPointer = fk !== "scalar";
        const fidx = value.fields.indexOf(f);
        emit(`    set ${key}(v) {`);
        emit(`      checkV(${JSON.stringify(`${t.jsName}.${f.name}=`)}, ${JSON.stringify(f.name)}, ${t.desc}.f[${fidx}][2], v, "");`);
        if (fieldIsPointer) {
          emit(`      const { view } = V();`);
          emit(`      const old = view.getUint32(this.#ptr + ${t.desc}.f[${fidx}][1], true);`);
        }
        emit(`      setSlot(this.#ptr, ${t.desc}.f[${fidx}][1], ${t.desc}.f[${fidx}][2], v);`);
        if (fieldIsPointer) {
          // The replaced value releases once; an immortal pool literal (a
          // string field holding one) releases as the walk's no-op.
          emit(`      if (old !== 0) FREE(old);`);
        }
        emit(`    }`);
      }
      emit("    free() { FREE(this.#ptr); }");
      emit("  }");
    } else {
      emit(`  class ${t.jsName} {`);
      emit(`    static new(value) {`);
      emit(`      checkV(${JSON.stringify(`${t.jsName}.new`)}, ${JSON.stringify("value")}, ${t.desc}, value, "");`);
      emit("      return value;");
      emit("    }");
      if (value.kind !== "enum") continue;
      for (const v of value.variants) {
        const vname = v.name;
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(vname) || TS_RESERVED.has(vname)) continue;
        emit(`    static ${vname}(${v.payloads.map((_pl: unknown, i: number) => `f${i}`).join(", ")}) {`);
        if (v.payloads.length === 0) {
          emit(`      return ${JSON.stringify(vname)};`);
        } else {
          const obj = `{ tag: ${JSON.stringify(vname)}, ${v.payloads.map((_pl: unknown, i: number) => `f${i}`).join(", ")} };`;
          emit(`      const value = ${obj}`);
          emit(`      checkV(${JSON.stringify(`${t.jsName}.${vname}`)}, ${JSON.stringify(vname)}, ${t.desc}, value, "");`);
          emit("      return value;");
        }
        emit("    }");
      }
      emit("  }");
    }
    emit("");
  }

  emit("  return {");
  for (const exp of abi.exports) {
    if (exp.kind === "fn" && declaredNames.has(exp.name)) {
      emit(`    ${exp.name},`);
    }
  }
  for (const t of typeClasses) {
    emit(`    ${t.jsName},`);
  }
  if (hasViews) {
    emit("    release,");
  }
  if (hasReset) {
    emit("    reset,");
  }
  // The build identity (rho_abi v9): the glue reports it, so an app can
  // print or check which build it loaded — a literal, a content or
  // module-hash digest, or "" when the build named none. Before the
  // liveObjects line, whose spelling the vite plugin's injection anchor
  // pins.
  emit(`    buildId: ${JSON.stringify(abi.buildId ?? "")},`);
  emit("    trapState: () => {");
  emit("      const { view } = V();");
  emit(`      const kind = view.getUint32(${TRAP_RECORD_ADDR}, true);`);
  emit("      if (kind === 0) return { kind: 0, leaked: 0 };");
  emit("      return { kind, leaked: M.__rho_trap_leaked() };");
  emit("    },");
  if (hasProcImports) {
    // The host's interruption handle (std/process's cancelled flag): the
    // page or embedder sets it and the module's next cancelled() poll
    // reads true. No argument sets the flag; false clears it.
    emit("    setCancelled: (flag = true) => { PROC_CANCELLED = flag !== false; },");
  }
  emit("    liveObjects: () => M.__rho_live_objects(),");
  emit("  };");
  emit("}");

  const dts = generateGlueDeclarations(walked!, {
    ...(opts?.moduleName !== undefined ? { moduleName: opts.moduleName } : {}),
    ...(charStrings.size > 0 ? { charStrings } : {}),
    ...(hasViews ? { views: resolved } : {}),
    ...(hasReset ? { reset: true } : {}),
    ...(hasProcImports ? { process: true } : {}),
    ...(opts?.wasmName !== undefined ? { wasmName: opts.wasmName } : {}),
    ...(dynamic !== undefined ? { dynamic } : {}),
    ...(hasTypeClasses
      ? {
          typeClasses: [
            ...typeClasses.filter((t) => t.kind === "struct").map((t) => ({ jsName: t.jsName, kind: t.kind, value: t.value })),
            ...typeClasses.filter((t) => t.kind === "enum").map((t) => ({ jsName: t.jsName, kind: t.kind, value: t.value })),
          ],
        }
      : {}),
  });

  return {
    js: lines.map((line) => `${line}\n`).join(""),
    dts: dts.text,
    exports: dts.exports,
    skipped,
  };
}
