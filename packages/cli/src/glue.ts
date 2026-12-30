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
 * at that call's end, never over a detached buffer.
 *
 * The view mode's TABLE keys for parameters (arg0, arg1, ... spelled in a
 * table, never the `true` form) open the WINDOW path in: a configured
 * parameter that receives one of THIS module's own live views of the
 * matching kind passes the window itself — no allocation, no copy — and
 * the ownership transfers to the module for the call (the parameter law:
 * the callee's frame releases the object), so the view dies as a view and
 * a later release(view) on the transferred wrapper is refused by name.
 * The host writes the round's bytes into the window before the call; an
 * in-place kernel that hands the region back as a view-mode result returns
 * the window, and the steady-state loop (write, call, receive) crosses
 * with no copy in either direction and no allocation after the first.
 * Anything else at a configured parameter — a plain host typed array, a
 * foreign view, a kind-mismatched view — allocates in module memory
 * exactly once (one copy in — the only copy the wasm model permits for
 * host-owned bytes) and the module owns it from the call on, view or not;
 * the same live view at two configured positions of one call transfers at
 * the first and copies at the second.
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
 *   Bytes, Array[byte]         Uint8Array | Uint8ClampedArray |  Uint8Array
 *                              DataView in (the byte views over
 *                              the right element type); Uint8Array
 *                              out — copied by default, or a view
 *   Array[i32]                 readonly number[] | Int32Array in; Int32Array (param:
 *                              copied elements out as an         readonly
 *                              Int32Array the host owns — or a   number[] | Int32Array)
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
 *                              payload = the converted E);       — or, under the
 *                              parameter: T, or a RhoError       export's [web.results]
 *                              handing an Err arm back           "value" mode: the union
 *                                                                { ok: true, value: T } |
 *                                                                { ok: false, error: RhoError<E> }
 *
 * The surface's TypeScript NAMES namespace themselves by module (see
 * `rhoTsNames` in the compiler's dts.ts): a module named `app` declares
 * `AppRhoModule`, `AppRhoError`, `AppRhoImports`, `AppLoadOptions`, the
 * `loadApp` entry, and composites as `AppPoint`-shaped prefixed names —
 * so a TypeScript app importing TWO modules' glues collides on nothing.
 * The error's runtime `name` property stays the stable "RhoError" value
 * whatever the class binding spells.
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

// Glue generation reads the ABI's shapes and the module's memory-layout
// scalars only — the compiler's light `constants` and `host` entries — so
// loading the glue (and the embed pass that pulls it in) never loads the
// compile pipeline.
import {
  ALLOC_LOG_ENTRY_SIZE,
  ALLOC_LOG_STATE_ADDR,
  TRACE_ENTRY_BYTES,
  TRACE_STACK_BASE,
  TRACE_STACK_COUNT,
  TRACE_STACK_MAX_FRAMES,
  TRAP_KIND_ASSERT,
  TRAP_KIND_BOUNDARY_SPAN,
  TRAP_KIND_BUFFER_CHANGED,
  TRAP_KIND_DENSE_INDEX_OOB,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_EXTERN_BOUND,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_INVARIANT,
  TRAP_KIND_LIBRARY_BASE,
  TRAP_KIND_MAP_MUTATED,
  TRAP_KIND_NEG_LEN,
  TRAP_KIND_NONE,
  TRAP_KIND_OOM,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_STACK,
  TRAP_KIND_UNSUPPORTED_SHAPE,
  TRAP_RECORD_ADDR,
} from "@play-rho/compiler/constants";
import {
  ABI_VALUE_KIND_CODES,
  CORE_VERSION_EXPORT,
  INTERRUPT_REFUSAL_MESSAGE,
  OPTIONAL_TABLE_EXPORT,
  RHO_ARRAY_TS_TYPES,
  RHO_CORE_MODULE,
  RHO_SCALAR_TS_TYPES,
  TS_IDENTIFIER,
  TS_RESERVED,
  isArrayValue,
  invokeSlotWidth,
  isCollectionValue,
  isObjectValue,
  readRhoAbi,
  readSharedMemoryImport,
  rhoTsNames,
  rhoValueTsType,
  tsParamName,
  walkDeclarableMethods,
  wasmFeatureProbe,
} from "@play-rho/compiler/host";
import type {
  RhoAbi,
  RhoAbiArrayKind,
  RhoAbiExport,
  RhoAbiImport,
  RhoAbiValueType,
  RhoTsNames,
  ParamDefault,
} from "@play-rho/compiler";
import { BYTE_VIEW_EXPECTED } from "@play-rho/runtime";

/** One declared import of the module, as `WebAssembly.Module.imports` reports it. */
export interface ModuleImport {
  module: string;
  name: string;
  kind: string;
}

/**
 * The debug carry: the source table a debug build embeds into the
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
  /**
   * The default module object's declared surface, in the module interface's
   * own order: every exported fn, the fixed members (`release`, `reset`,
   * `setCancelled` when the module reaches them, `liveObjects`, `buildId`,
   * `trapState`) and the exported types' classes and handle faces. The
   * standalone package shape turns each into one direct named export typed
   * `Module["name"]` — the list is the surface the declarations declare,
   * `memory` (the raw linear memory the JS object also carries) excluded,
   * since the declarations give it no row to type from.
   */
  moduleMembers: string[];
}

/**
 * Per-export view-mode configuration, as the manifest's `[web.views]` table
 * spells it: `true` puts every viewable value of the export (each `Bytes`/
 * `Array[byte]`/typed scalar-array parameter and the result — `Array[bool]`
 * excepted, see `VIEW_RESULT_CTORS`) in view mode; a table lists the values
 * that take the mode, keyed `arg0`, `arg1`, ... (parameter positions
 * — the manifest's keys stay positional even though ABI v2 now carries the
 * source names, so a manifest keeps meaning the same slot whatever its
 * parameters are later renamed to in the source) and `result`. A
 * view-mode RESULT crosses as the zero-copy view. A parameter whose key is
 * spelled IN A TABLE accepts one of this module's own live views of the
 * matching kind as the window itself — no allocation, no copy, the
 * ownership transferring to the module for the call — and everything else
 * there (a host typed array, a foreign view, a kind-mismatched view) takes
 * the one-copy-in default; `true` keeps the copy law at every parameter
 * (the window path is the explicit keys' alone, so a manifest that only
 * wanted the result view never changes a parameter's crossing).
 */
export type GlueViewSpec = Record<string, true | Record<string, boolean>>;

/**
 * Per-export char mapping, as the manifest's `[web.chars]` table spells it:
 * `"string"` maps that export's `char` parameters and results to
 * one-character strings instead of the default code point number.
 */
export type GlueCharSpec = Record<string, string>;

/**
 * Per-export Result mode, as the manifest's `[web.results]` table spells it:
 * `"value"` makes that export's `Result` answer the value union
 * `{ ok: true, value } | { ok: false, error }` instead of throwing the
 * `RhoError` on the Err tag — an expected failure (a parse miss in a hot
 * loop) reads as a value, and the boundary's own TypeError (a caller
 * mistake) stays on the throw channel, the two distinguishable by
 * `instanceof` without parsing a message. The default stays the throw law;
 * the Err arm rides the same `RhoError` carrier either way
 * (`error.payload` is the converted Err value), so the arm's shape does
 * not depend on the mode.
 */
export type GlueResultSpec = Record<string, string>;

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
  /**
   * The shared flavor (`rho build --lib --shared`): the load options' `core`
   * turns OPTIONAL and the loader acquires the core itself when the call
   * omits it — one `createCore()` call into the runtime package (the
   * shipped core.wasm, the caller's write/read riding along), then the same
   * validation path an explicit core takes. The override stays: an
   * `options.core` a host hands is validated and used exactly as the
   * non-shared flavor's.
   */
  shared?: boolean;
}

/** Raised when the per-export configuration names something the module's own signature does not carry. */
export class GlueConfigError extends Error {}

/** The scalar validation expression per rho scalar name, in generated code. */
const SCALAR_CHECKS: Record<string, (arg: string) => string> = {
  i32: (a) =>
    `Number.isSafeInteger(${a}) && ${a} >= -2147483648 && ${a} <= 2147483647`,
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

/**
 * The flat wire's slot spell of one boundary shape (the `canonical-flat`
 * policy's marshaling): a struct every field of which is a scalar crosses
 * as one wasm value per field, in declaration order; a boxed enum whose
 * every payload is a scalar and whose slots are positionally uniform
 * (payload j carries the same scalar name in every variant that has one)
 * crosses as the tag plus the widest layout's slots; at most 16 slots per
 * shape. Everything else keeps the pointer form. This is the section-side
 * twin of the compiler's own flat plan (canonical.ts) — both read the same
 * shape records, and the boundary tests hold the two together.
 */
type FlatShape =
  | { kind: "struct"; fields: { name: string; scalar: string }[] }
  | {
      kind: "enum";
      variants: { name: string; payloads: { scalar: string }[] }[];
      slots: { scalar: string }[];
    };

function flatShapeOf(value: RhoAbiValueType): FlatShape | undefined {
  if (value.kind === "struct") {
    const fields: { name: string; scalar: string }[] = [];
    for (const f of value.fields) {
      if (f.value.kind !== "scalar") return undefined;
      fields.push({ name: f.name, scalar: f.value.name! });
    }
    if (fields.length === 0) return undefined;
    return { kind: "struct", fields };
  }
  // A tuple is the flat wire's positional struct: one value per element in
  // declaration order, the JS side spelling the fixed-length array. The
  // thunk door re-assembles the tuple object under its own tag exactly like
  // a struct's.
  if (value.kind === "tuple") {
    const fields: { name: string; scalar: string }[] = [];
    for (const e of value.elems) {
      if (e.value.kind !== "scalar") return undefined;
      fields.push({ name: String(fields.length), scalar: e.value.name! });
    }
    if (fields.length === 0) return undefined;
    return { kind: "struct", fields };
  }
  if (value.kind === "enum") {
    const widest = Math.max(0, ...value.variants.map((v) => v.payloads.length));
    if (widest === 0 || widest + 1 > 16) return undefined;
    const slots: { scalar: string }[] = [];
    for (let j = 0; j < widest; j++) {
      let scalar: string | undefined;
      for (const v of value.variants) {
        const p = v.payloads[j];
        if (p === undefined) continue;
        if (p.value.kind !== "scalar") return undefined;
        if (scalar === undefined) scalar = p.value.name!;
        else if (scalar !== p.value.name!) return undefined;
      }
      if (scalar === undefined) return undefined;
      slots.push({ scalar });
    }
    return {
      kind: "enum",
      variants: value.variants.map((v) => ({
        name: v.name,
        payloads: v.payloads.map((p) => ({
          scalar: p.value.kind === "scalar" ? p.value.name! : "i32",
        })),
      })),
      slots,
    };
  }
  return undefined;
}

/** JS value → wasm slot word, per the slot's scalar kind (the flat wire's param spell). */
function flatConvParam(scalar: string, expr: string): string {
  if (scalar === "i64" || scalar === "u64")
    return `typeof ${expr} === "number" ? BigInt(${expr}) : ${expr}`;
  if (scalar === "bool") return `(${expr} ? 1 : 0)`;
  return expr;
}

/** wasm slot word → JS value, per the slot's scalar kind (the flat wire's result spell). */
function flatConvResult(scalar: string, expr: string): string {
  if (scalar === "bool") return `(${expr} !== 0)`;
  return expr;
}

/** The wire slot's zero pad, per its scalar kind (a variant narrower than the widest layout). */
function flatSlotPad(scalar: string): string {
  return scalar === "i64" || scalar === "u64" ? "0n" : "0";
}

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
  if (value.kind === "fn") {
    const parts = value.slots.map(
      (slot, i) => `p${i}: ${expectedOf(slot.value)}`,
    );
    const ret = value.result === undefined ? "void" : expectedOf(value.result);
    return `a function of (${parts.join(", ")}) => ${ret}`;
  }
  if (value.kind === "extern-handle") {
    return `a ${value.name} host object (an opaque ${value.ns} handle)`;
  }
  if (value.kind === "dynamic") {
    return "a dynamic (any JavaScript value held opaque)";
  }
  // The byte kinds (bytes, array-byte): the byte views over the right
  // element type — the same phrase the runtime walk's table names, so a
  // composite field and a top-level parameter refuse with the same words.
  return BYTE_VIEW_EXPECTED;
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
function checkExpr(
  value: RhoAbiValueType,
  arg: string,
  charStringMode: boolean,
): string | undefined {
  if (value.kind === "scalar") {
    if (value.name === "char" && charStringMode)
      return `typeof ${arg} === "string" && oneChar(${arg})`;
    return SCALAR_CHECKS[value.name ?? ""]?.(arg);
  }
  if (value.kind === "string") return `typeof ${arg} === "string"`;
  if (value.kind === "extern-handle") {
    // An extern handle is the host's own object: anything
    // reference-shaped passes — the module names no fields, the object's
    // face is the host's.
    return `(${arg} !== null && ${arg} !== undefined && (typeof ${arg} === "object" || typeof ${arg} === "function"))`;
  }
  if (value.kind === "dynamic") {
    // A dynamic is ANY JavaScript value: the wrapper wraps what
    // it receives into a fresh object-table row — primitives included —
    // so nothing refuses here (the check answers, the encode wraps).
    return "true";
  }
  // The byte kinds: every ArrayBufferView over the right element type —
  // the unsigned 8-bit views and DataView (byte granularity). An Int8Array
  // is the WRONG element type (signed) and stays refused, like every view
  // whose element law the kind does not name.
  return `(${arg} instanceof Uint8Array || ${arg} instanceof Uint8ClampedArray || ${arg} instanceof DataView)`;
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
  // The packed-element array views as a Uint8Array over its raw element
  // region: the stride is the descriptor's element size (dynamic, unlike
  // the fixed rows — the emission reads it from the result's own record).
  "array-packed": "Uint8Array",
  "array-i32": "Int32Array",
  "array-i64": "BigInt64Array",
  "array-f32": "Float32Array",
  "array-f64": "Float64Array",
  "array-char": "Uint32Array",
};

/**
 * The byte width one element slot occupies, per payload kind — the span
 * law's stride when it checks a payload of `len` elements (the bool copy
 * row gathers 4-byte words; the byte-packed kinds ride one byte each).
 */
const VIEW_SLOT_WIDTH: Record<string, number> = {
  bytes: 1,
  "array-byte": 1,
  "array-i32": 4,
  "array-i64": 8,
  "array-f32": 4,
  "array-f64": 8,
  "array-char": 4,
};

/** The result kinds a view mode can spell (everything but `array-bool`). */
type ViewResultKind =
  | "bytes"
  | "array-byte"
  | "array-packed"
  | Exclude<RhoAbiArrayKind, "array-bool">;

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
  return (
    value !== undefined && value.kind === "scalar" && value.name === "char"
  );
}

/**
 * The human phrase a composite boundary value expects, for the TypeError
 * text (embedded in the descriptor as `x`, so the generated validator never
 * rebuilds one). The phrases name the type and spell the exact shape, so a
 * wrong object is refused with a message that says what to pass instead.
 */
function descExpected(value: RhoAbiValueType): string {
  // The leaves resolve through the same ABI table the generated validator
  // walks (a table phrase must name the kinds its keys and values carry,
  // never the fallback): a scalar rides its name, the byte kinds their own
  // table rows.
  const leaf =
    LEAF_EXPECTED[value.kind === "scalar" ? (value.name ?? "i32") : value.kind];
  if (leaf !== undefined) return leaf;
  if (value.kind === "struct") {
    const fields = value.fields.map((f) => f.name);
    return `a ${value.name} object with exactly the fields ${fields.join(", ")}`;
  }
  if (value.kind === "enum") {
    const bare = value.variants
      .filter((v) => v.payloads.length === 0)
      .map((v) => JSON.stringify(v.name));
    const tagged = value.variants
      .filter((v) => v.payloads.length > 0)
      .map((v) => v.name);
    const parts: string[] = [];
    if (bare.length > 0)
      parts.push(`a variant name string (${bare.join(" or ")})`);
    if (tagged.length > 0)
      parts.push(
        `a tagged object { tag: "name", f0, ... } (${tagged.join(", ")})`,
      );
    return `a ${value.name} value — ${parts.join(", or ")}`;
  }
  if (value.kind === "option") {
    return `${descExpected(value.inner)} or null`;
  }
  if (value.kind === "result") {
    return `an Ok payload (${descExpected(value.ok)}) or a RhoError carrying the Err payload (${descExpected(value.err)})`;
  }
  if (value.kind === "tuple") {
    const elems = value.elems.map(
      (_, i) => `element ${i} = ${JSON.stringify(String(i))}`,
    );
    return `a ${value.name} tuple as a fixed-length array [${elems.join(", ")}]`;
  }
  if (value.kind === "array-string") {
    return "a string[] (an array of strings)";
  }
  if (value.kind === "array-packed") {
    return `a Uint8Array of len * ${value.size} bytes (the packed-element encoding; the kind crosses out only)`;
  }
  if (value.kind === "array-ref") {
    return `an array whose elements are each ${descExpected(value.elem)}`;
  }
  if (value.kind === "handle") {
    if (value.type.kind !== "struct")
      return "a value this module's boundary table maps";
    return `a live ${value.type.name} handle (an instance of the ${value.type.name} class; a disposed instance refuses by name)`;
  }
  if (value.kind === "map") {
    return `a Map whose keys are each ${descExpected(value.key)} and whose values are each ${descExpected(value.value)}`;
  }
  if (value.kind === "set") {
    return `a Set whose elements are each ${descExpected(value.elem)}`;
  }
  if (value.kind === "extern-handle") {
    return `a ${value.name} host object (the module holds it as an opaque ${value.ns} handle; the same object you passed in answers identity)`;
  }
  if (value.kind === "dynamic") {
    return "a dynamic (any JavaScript value held opaque; the module holds it as an opaque js handle)";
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
    value.kind === "scalar" ||
    value.kind === "string" ||
    value.kind === "bytes" ||
    value.kind === "array-byte" ||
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
      v: value.variants.map((v) => [
        v.name,
        v.payloads.map((p) => [p.offset, descNode(p.value)]),
      ]),
    };
  }
  if (value.kind === "option") {
    return {
      k: "option",
      n: "Option",
      s: value.size,
      t: value.tag,
      x: descExpected(value),
      o: value.offset,
      in: descNode(value.inner),
    };
  }
  if (value.kind === "handle") {
    // The handle face's kind: the descriptor carries the struct's NAME (the
    // registry key — the class's accept/wrap pair) and the pointed phrase;
    // the walk validates and forwards, never builds. An unmaterialized
    // inner (a handle cycle) blocks like a type-ref cycle.
    if (value.type.kind !== "struct") {
      return { k: "unmaterialized", n: "handle", s: 0, t: 0, x: [], v: [] };
    }
    return { k: "handle", n: value.type.name, x: descExpected(value) };
  }
  if (value.kind === "type-ref") {
    // An edge this reader could not materialize (a handle cycle): the export
    // is uncallable and its descriptor never reaches the generated JS, but
    // the walk must stay total. Spell a null shape the runtime blocks.
    return { k: "unmaterialized", n: "type-ref", s: 0, t: 0, x: [], v: [] };
  }
  if (value.kind === "tuple") {
    // Positional: element j's [offset, descriptor] pair, the JS side the
    // fixed-length array.
    return {
      k: "tuple",
      n: value.name,
      s: value.size,
      t: value.tag,
      x: descExpected(value),
      e: value.elems.map((e) => [e.offset, descNode(e.value)]),
    };
  }
  if (value.kind === "array-string") {
    return { k: "array-string", x: descExpected(value) };
  }
  if (value.kind === "array-packed") {
    // s carries the element's packed byte size — the stride every read
    // multiplies the length by.
    return { k: "array-packed", s: value.size, x: descExpected(value) };
  }
  if (value.kind === "array-ref") {
    return { k: "array-ref", x: descExpected(value), e: descNode(value.elem) };
  }
  if (value.kind === "map") {
    // t carries the object's table tag (4..7, by the key/value heap-ness) —
    // the fresh-table door's first argument; the wide bit the build derives
    // from the value kind.
    return {
      k: "map",
      t: tableTagOf(value),
      x: descExpected(value),
      kt: descNode(value.key),
      vt: descNode(value.value),
    };
  }
  if (value.kind === "set") {
    return {
      k: "set",
      t: tableTagOf(value),
      x: descExpected(value),
      e: descNode(value.elem),
    };
  }
  if (value.kind === "fn") {
    // The fn kind: the callable the wrapper builds — no shape walk, the
    // descriptor carries only the expected-phrase the refusals name.
    return { k: "fn", x: descExpected(value) };
  }
  if (value.kind === "extern-handle") {
    // The extern-handle kind: the host table's row answers the
    // reads — the descriptor carries the door facts (the materialization
    // tag and namespace rank the alloc_obj + writes need) and the refusal
    // phrase.
    return {
      k: "extern-handle",
      n: value.name,
      s: value.size,
      t: value.tag,
      ns: value.ns,
      nsi: value.nsIndex,
      x: descExpected(value),
    };
  }
  if (value.kind === "dynamic") {
    // The dynamic kind: the host table's row answers identity —
    // no shape to spell. (The checker keeps a dynamic out of composites;
    // this arm exists so a hand-built section renders honestly.)
    return { k: "dynamic", s: value.size, t: value.tag, ns: value.ns, nsi: value.nsIndex, x: descExpected(value) };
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

/** The `__dynamicOut` descriptor literal for a dynamic result row (the shell's facts). */
function dynamicOutDesc(result: RhoAbiValueType | undefined): string {
  const d = result !== undefined && result.kind === "dynamic" ? result : { size: 20, tag: 0, ns: "js", nsIndex: 0 };
  return JSON.stringify({ s: d.size, t: d.tag, ns: d.ns, nsi: d.nsIndex });
}

/**
 * The table object's runtime tag for one map/set descriptor: 4..7 the map
 * key/value heap shapes (heap = the slot rides a pointer — a string, a
 * buffer, a typed array, a composite or a nested collection; the wide
 * i64/f64 value slots are a slot-size concern, not a tag one), 8..9 the two
 * set shapes (heap elements on 9).
 */
function tableTagOf(
  value: Extract<RhoAbiValueType, { kind: "map" | "set" }>,
): number {
  const HEAP_KINDS = new Set([
    "string",
    "bytes",
    "array-byte",
    "array-i32",
    "array-i64",
    "array-f32",
    "array-f64",
    "array-bool",
    "array-char",
    "array-string",
    "array-ref",
    "struct",
    "enum",
    "option",
    "tuple",
    "map",
    "set",
    "result",
  ]);
  if (value.kind === "set") {
    const heap = value.elem.kind !== "scalar";
    return heap ? 9 : 8;
  }
  const keyHeap = value.key.kind !== "scalar";
  const valueHeap = HEAP_KINDS.has(value.value.kind);
  if (keyHeap && valueHeap) return 7;
  if (keyHeap) return 5;
  if (valueHeap) return 6;
  return 4;
}

/** The linear-memory span one shape-backed result object occupies (the read path's span check). */
function shapeSpanBytes(value: RhoAbiValueType): number {
  if (value.kind === "map" || value.kind === "set") return 40;
  if (value.kind === "array-string" || value.kind === "array-ref") return 24;
  return isObjectValue(value) ? value.size : 24;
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
  if (value.kind === "array-packed") return true;
  if (value.kind === "struct")
    return value.fields.some((f) => containsArrayValue(f.value));
  if (value.kind === "tuple")
    return value.elems.some((e) => containsArrayValue(e.value));
  if (value.kind === "enum")
    return value.variants.some((v) =>
      v.payloads.some((p) => containsArrayValue(p.value)),
    );
  if (value.kind === "option") return containsArrayValue(value.inner);
  if (value.kind === "result")
    return containsArrayValue(value.ok) || containsArrayValue(value.err);
  if (value.kind === "array-ref") return containsArrayValue(value.elem);
  if (value.kind === "map")
    return containsArrayValue(value.key) || containsArrayValue(value.value);
  if (value.kind === "set") return containsArrayValue(value.elem);
  if (value.kind === "handle") return containsArrayValue(value.type);
  return false;
}

/**
 * True when an import needs the glue's wrapper: a rich value anywhere
 * (decoded parameters in, allocated results out through the module's own
 * rho_abi_alloc) or a bool cell (the JS boolean <-> wasm i32 conversion the
 * declarations spell). An extern with neither passes through untouched.
 */
/**
 * The invoke descriptor one fn-kind parameter carries into the generated
 * `__mkFn` machinery: the invoke area's absolute address, the packed
 * argument slots (offset, kind, scalar name, byte width) and the optional
 * result slot — everything a callable needs to write the packed words,
 * enter `rho_invoke` and decode the answer, spelled from the section's
 * own fn record (the offsets are recorded, never re-derived).
 */
function fnDescLiteral(
  value: Extract<RhoAbiValueType, { kind: "fn" }>,
): string {
  const slotRow = (slot: {
    offset: number;
    value: RhoAbiValueType;
  }): string => {
    const k = slot.value.kind;
    const scalar =
      k === "scalar" ? JSON.stringify(slot.value.name ?? "") : "undefined";
    const width = invokeSlotWidth(slot.value).width;
    return `{ o: ${slot.offset}, k: ${JSON.stringify(k)}, s: ${scalar}, w: ${width} }`;
  };
  const slots = value.slots.map(slotRow).join(", ");
  const result =
    value.result !== undefined
      ? slotRow({ offset: value.resultOffset ?? 0, value: value.result })
      : "undefined";
  return `{ area: ${value.area}, slots: [${slots}], r: ${result} }`;
}

function needsImportWrapper(imp: RhoAbiImport): boolean {
  const hasBool = (v: RhoAbiValueType | undefined): boolean =>
    v !== undefined && v.kind === "scalar" && v.name === "bool";
  return (
    imp.params.some((p) => p.kind !== "scalar" || hasBool(p)) ||
    (imp.result !== undefined &&
      (imp.result.kind !== "scalar" || hasBool(imp.result)))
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
  /**
   * Parameter positions whose manifest keys are spelled in a table
   * (`argN: true` entries): these accept one of the module's own live
   * views as the window — no allocation, no copy, the ownership
   * transferring to the module for the call. `true`-form exports keep
   * the copy law at every parameter; only the explicit keys open the
   * window path.
   */
  windows: number[];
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

  // The worker-marked exports (`#[export(worker)]` — the section's
  // worker-exports record): their wrappers hand the call to the runtime's
  // worker runner (one worker instance of the same module, the result
  // crossing by value). A view configuration on one refuses: a view-mode
  // result wraps the WORKER instance's memory, and the region crosses no
  // postMessage — the view law (release(view) against the main instance's
  // registry) has no meaning there.
  const workerExports = new Set(
    abi.exports.filter((exp) => exp.worker === true).map((exp) => exp.name),
  );
  if (views !== undefined) {
    for (const name of Object.keys(views)) {
      if (workerExports.has(name)) {
        throw new GlueConfigError(
          `web.views.${name}: a worker export ([#export(worker)]) carries no view mode — a view wraps the worker instance's memory, and the region crosses no postMessage (release(view) is the main instance's registry)`,
        );
      }
    }
  }
  const resolved = new Map<string, GlueResolvedViews>();
  if (views !== undefined) {
    for (const [name, spec] of Object.entries(views)) {
      const exp = byName.get(name);
      if (exp === undefined || exp.kind !== "fn" || !declaredNames.has(name)) {
        throw new GlueConfigError(
          `web.views.${name}: no exported function '${name}' in this module`,
        );
      }
      if (spec === true) {
        const params = exp.params
          .map((p, i) => (isViewableValue(p) ? i : -1))
          .filter((i) => i >= 0);
        const result = isViewableValue(exp.result);
        if (params.length === 0 && !result) {
          const hasBool =
            exp.params.some(isBoolArrayValue) || isBoolArrayValue(exp.result);
          throw new GlueConfigError(
            `web.views.${name}: the export has no value that can cross as a view` +
              ` (Bytes/Array[byte] and the typed scalar arrays except bool)` +
              (hasBool
                ? " — Array[bool] has no JavaScript typed array, so a bool value cannot cross as a view"
                : ""),
          );
        }
        resolved.set(name, {
          params,
          windows: [],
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
            throw new GlueConfigError(
              `web.views.${name}.${key}: must be true — list only the values that cross as views`,
            );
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
          throw new GlueConfigError(
            `web.views.${name}: names no value — set true, or list arg0.../result keys`,
          );
        }
        resolved.set(name, {
          params,
          windows: [...params],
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
        throw new GlueConfigError(
          `web.chars.${name}: no exported function '${name}' in this module`,
        );
      }
      if (mapping !== "string") {
        throw new GlueConfigError(
          `web.chars.${name}: invalid mapping '${mapping}' — use "string"`,
        );
      }
      const hasChar = exp.params.some(isChar) || isChar(exp.result);
      if (!hasChar) {
        throw new GlueConfigError(
          `web.chars.${name}: the export has no char parameter or result to map`,
        );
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

/** Options of `generateGlueDeclarations`. */
export interface GlueDeclarationOptions {
  /**
   * The module's name (the manifest's `module-name`, say), named in a header
   * line of the generated text, and — since the surface names carry it as a
   * prefix (see `rhoTsNames`) — the source of every exported type name and
   * of the `load<P>` function's name.
   */
  moduleName: string;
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
   * The exports whose Result answers the value union (`[web.results]`,
   * see `GlueResultSpec`): a named export's Result result spells
   * `{ ok: true, value: T } | { ok: false, error: <P>RhoError<E> }` —
   * both arms in the type, the Err arm not a `@throws`. Resolved
   * and validated by `generateGlue` against the module's own signatures.
   */
  results?: Set<string>;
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
   * property per exported type (`typeClasses`). The spec's `shared` flag
   * (`rho build --lib --shared`) makes `core` optional instead: the loader
   * acquires a default core through the runtime package's `createCore`
   * when the call omits it.
   */
  dynamic?: GlueDynamicSpec;
  /**
   * The exported-type class surfaces (the dynamic shape's law): one entry
   * per `#[export]`-annotated type with a class on the module object — the
   * JS name, the shape record, and the kind.
   */
  typeClasses?: (
    | {
        jsName: string;
        kind: "struct";
        value: Extract<RhoAbiValueType, { kind: "struct" }>;
      }
    | {
        jsName: string;
        kind: "enum";
        value: Extract<RhoAbiValueType, { kind: "enum" }>;
      }
  )[];
  /**
   * The handle faces (the handle face): one entry per HANDLE-exported
   * struct with a class — the face's method table rides it, and the
   * declarations spell the class's members: the construction statics, the
   * field accessors, the type's `pub` methods, and the release surface
   * (`dispose()` plus `[Symbol.dispose]()` — the TS `using` law reads it).
   */
  handleFaces?: {
    jsName: string;
    value: Extract<RhoAbiValueType, { kind: "struct" }>;
    methods: {
      member: string;
      params: RhoAbiValueType[];
      paramNames: string[];
      paramDefaults?: (ParamDefault | undefined)[];
      result?: RhoAbiValueType;
    }[];
  }[];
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
  /**
   * The embedded spelling (`generateGlue`'s `inlineBytes`, the
   * `--inline-max-bytes` case): the doc comment names the constant the
   * bytes-free call instantiates, and the signature keeps the bytes
   * optional exactly as the sibling spelling's.
   */
  inlineBytes?: Uint8Array;
}

/**
 * The declaration-side namer for composite boundary values: deduplicates a
 * module's structs and enums into TypeScript type names and records the
 * `interface`/`type` lines each name declares. A named module's composites
 * carry its prefix (`rhoTsNames`: module `app` declares `struct Point` as
 * `AppPoint`), so two modules' composites cannot collide in one importing
 * source; a composite whose prefixed name would take a derived name's spot
 * (`rho struct RhoModule` under module `app`) deterministically suffixed
 * `_2`, `_3`, ... — the derived names are reserved first. A `Result` never
 * names a type of its own — it spells as the Ok arm's type (results) or
 * `T | <P>RhoError<E>` (parameters), the mapping table's row.
 */
class CompositeTsTypes {
  /** Names taken across the whole generated file (the derived names first). */
  private readonly taken: Set<string>;
  /** JSON key of a composite descriptor -> its TypeScript type name. */
  private readonly byKey = new Map<string, string>();
  /** The `export interface`/`export type` lines, in first-use order. */
  readonly decls: string[] = [];
  /** The opaque handle interfaces: one named empty face per declared class. */
  readonly namedInterfaces = new Set<string>();
  /** True once a Result-shaped value crossed (the error class is emitted). */
  hasResult = false;

  constructor(private readonly names: RhoTsNames) {
    // The glue's own surface reserves its names before any composite interns:
    // the module interface, the Err carrier, the imports interface and the
    // load options (the load function is a value, and a composite is always
    // PascalCased, so the two namespaces cannot meet).
    this.taken = new Set<string>([
      names.module,
      names.error,
      names.imports,
      names.loadOptions,
    ]);
  }

  /** Sanitize a declared rho name into a TypeScript type name, uniquely. */
  private intern(rawName: string, key: string): string {
    const known = this.byKey.get(key);
    if (known !== undefined) return known;
    // The module's prefix plus the declared name, PascalCased per part:
    // every type name in the file opens with the prefix, by construction
    // (the prefix itself is never empty — `rhoTsNames` takes the module's
    // name, and a name with no usable characters sanitizes to `Rho`).
    const parts = rawName
      .split(/[^A-Za-z0-9_$]+/)
      .filter((part) => part !== "");
    let name =
      this.names.prefix +
      parts
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("");
    if (!/^[A-Za-z_$]/.test(name)) name = `_${name}`;
    if (TS_RESERVED.has(name)) name = `${name}_`;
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
      if ((value.name === "i64" || value.name === "u64") && side === "param")
        return "bigint | number";
      return RHO_SCALAR_TS_TYPES[value.name ?? ""] ?? "number";
    }
    if (value.kind === "string") return "string";
    if (value.kind === "bytes" || value.kind === "array-byte")
      return "Uint8Array";
    // The packed-element array: the raw bytes cross, whatever the element.
    if (value.kind === "array-packed") return "Uint8Array";
    // A typed scalar-array field or payload spells the parameter union —
    // the host may hand the plain array or the exact typed-array class
    // (an Array[i64]'s plain leg may carry safe integer numbers).
    if (isArrayValue(value)) return RHO_ARRAY_TS_TYPES[value.kind].param;
    if (value.kind === "struct") {
      const key = JSON.stringify(value);
      const name = this.intern(value.name, key);
      if (
        !this.decls.some((line) => line.startsWith(`export interface ${name} `))
      ) {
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
          const fields = v.payloads
            .map((p, i) => `f${i}: ${this.type(p.value)}`)
            .join("; ");
          return `{ tag: ${JSON.stringify(v.name)}; ${fields} }`;
        });
        this.decls.push(`export type ${name} =`);
        members.forEach((member, i) => {
          this.decls.push(
            i === members.length - 1 ? `  | ${member};` : `  | ${member}`,
          );
        });
      }
      return name;
    }
    if (value.kind === "option") {
      return `${this.type(value.inner, side)} | null`;
    }
    if (value.kind === "tuple") {
      // The fixed-length array, positional: element j's own row.
      return `[${value.elems.map((e) => this.type(e.value, side)).join(", ")}]`;
    }
    if (value.kind === "array-string") {
      return "string[]";
    }
    if (value.kind === "array-ref") {
      return `${this.type(value.elem, side)}[]`;
    }
    if (value.kind === "map") {
      // The entry law's insertion order: a parameter builds the module's
      // table in the JS Map's order; a result reads it back in the table's
      // own slot order (the documented, deliberately unspecified one).
      return `Map<${this.type(value.key, side)}, ${this.type(value.value, side)}>`;
    }
    if (value.kind === "set") {
      return `Set<${this.type(value.elem, side)}>`;
    }
    if (value.kind === "type-ref") {
      // An unmaterializable edge (a handle cycle): the export carrying it is
      // uncallable and never reaches the declarations, but the walk stays
      // total — spell the raw pointer law's row.
      return "number";
    }
    if (value.kind === "handle") {
      // The handle face's kind: the parameter/result spells the CLASS's
      // name — the instance the module's class surface hands out. The class
      // interface is declared below (the handleFaces rendering); an
      // unresolved inner (a handle cycle) spells the raw pointer row.
      if (value.type.kind === "struct") return value.type.name;
      return "number";
    }
    if (value.kind === "fn") {
      // The callable the wrapper builds: the invoke-set parameters in
      // order, the result (unit reads void) — rhoValueTsType's fn row.
      return rhoValueTsType(value) ?? "unknown";
    }
    if (value.kind === "extern-handle") {
      // An opaque host handle: the declaration's own nominal
      // interface — the module stores and passes the value, the object's
      // usable face is the host's own. One empty interface per declared
      // name, emitted beside the other named shapes.
      const name = this.typeClassName(value.name, value, "obj");
      this.namedInterfaces.add(name);
      return name;
    }
    if (value.kind === "dynamic") {
      // A dynamic: the value is ANY JavaScript value held
      // opaque — `unknown`, the honest spelling of "the host's own value".
      return "unknown";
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
  typeClassName(
    rawName: string,
    value: RhoAbiValueType,
    which: "ctor" | "obj",
  ): string {
    return this.intern(
      `${rawName} ${which === "ctor" ? "Ctor" : "Obj"}`,
      `class-${which}:${JSON.stringify(value)}`,
    );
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
 * collisions. The walk and skip rules are the compiler's raw flavor's (see `walkDeclarableMethods`,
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
  opts: GlueDeclarationOptions,
): GlueDeclarationResult {
  const who =
    walked.compilerVersion !== "" ? `rho ${walked.compilerVersion}` : "rho";
  const names = rhoTsNames(opts.moduleName);
  const lines = [
    `// Generated by ${who} from the module's rho_abi section — do not edit.`,
    `// rho ABI ${walked.abiVersion.major}.${walked.abiVersion.minor}.`,
  ];
  lines.push(`// Module: ${opts.moduleName}.`);
  // The cross-module naming law, visible in every artifact: a host that
  // consumes two libraries can always see WHY the generated names cannot
  // collide.
  lines.push(
    `// This file's type names (${names.module}, ${names.error}, ${names.imports}, ${names.loadOptions}, ${names.load}) carry the module's name as a prefix: two modules' generated files import into one TypeScript source without identifier collisions.`,
  );
  const hasViews =
    opts?.views !== undefined && [...opts.views.values()].some((v) => v.result);
  const types = new CompositeTsTypes(names);
  const declared = walked.methods.map((method) => {
    const charInfo = opts?.charStrings?.get(method.name);
    const rawParam = (i: number): RhoAbiValueType | undefined =>
      method.rawParams[i];
    // The parameters' spelled names, one law with the raw flavor: the ABI
    // v2 source name when it is a legal, unclaimed binding name, else the
    // positional fallback (`tsParamName`).
    const paramTaken = new Set<string>();
    const paramNames = method.params.map((_, i) =>
      tsParamName(method.paramNames[i], i, paramTaken),
    );
    const params = method.params.map((t, i) => {
      const raw = rawParam(i);
      // A composite or collection parameter spells through its shape (the
      // char mapping is a top-level scalar configuration and never meets one).
      if (raw !== undefined && (isObjectValue(raw) || isCollectionValue(raw)))
        return types.type(raw);
      return charInfo !== undefined &&
        charInfo.params.includes(i) &&
        t === "number"
        ? "string"
        : t;
    });
    // ABI v4's trailing defaults: the declaration marks the parameter
    // optional (`width?: number`) and the wrapper's JS binding carries the
    // same constant as its own parameter default, so an omitted argument
    // fills before validation — the same value the module's rho call sites
    // inline.
    const paramDefaults = method.paramDefaults ?? [];
    const paramsDeclared = params.map((t, i) => {
      const optional = paramDefaults[i] !== undefined ? "?" : "";
      // A variadic rest spells the JS rest parameter: the elements' type is
      // the gathered array's own row (`...rest: number[]`).
      const rest =
        method.variadicRest === true && i === params.length - 1 ? "..." : "";
      return `${rest}${paramNames[i]}${optional}: ${t}`;
    });
    const viewInfo = opts?.views?.get(method.name);
    // A worker-marked export answers a Promise: the wrapper hands the call
    // to the runtime's worker runner (one worker instance of the same
    // module, the result crossing by value), so every row spells the
    // awaited shape.
    const worker = method.worker === true;
    // A view-mode result keeps its copy-mode type's identity (a typed array
    // over module memory) but spells the shape the payload's own law gives
    // it: byte-packed Bytes and byte-packed Array[byte] are both a
    // Uint8Array (one byte per element).
    let result = method.result;
    let throwsDoc: string | undefined;
    let valueModeDoc: string | undefined;
    if (method.rawResult !== undefined && isObjectValue(method.rawResult)) {
      if (method.rawResult.kind === "result") {
        const spelled = types.resultType(method.rawResult);
        if (opts?.results?.has(method.name) === true) {
          // The value mode ([web.results]): both arms answer as the union —
          // the Err arm not a throw, its carrier the same RhoError
          // class (payload = the converted Err value) the throw mode uses,
          // so the arm's shape does not depend on the mode.
          result = `{ ok: true, value: ${spelled.text} } | { ok: false, error: ${names.error}<${spelled.errText}> }`;
          valueModeDoc = spelled.errText ?? "unknown";
        } else {
          result = spelled.text;
          if (spelled.errText !== undefined) {
            throwsDoc = `${names.error}<${spelled.errText}>`;
          }
        }
      } else {
        result = types.type(method.rawResult, "result");
      }
    } else if (
      method.rawResult !== undefined &&
      isCollectionValue(method.rawResult)
    ) {
      // The element-walking collections spell their natural rows (the
      // insertion-order law the Map/Set rows carry in their doc text).
      result = types.type(method.rawResult, "result");
    } else if (
      method.rawResult !== undefined &&
      isArrayValue(method.rawResult)
    ) {
      // A typed scalar-array result comes back as exactly the typed-array
      // class the glue builds (a fresh JS-owned copy, never a view over
      // module memory) — or the plain boolean[] for Array[bool].
      result = RHO_ARRAY_TS_TYPES[method.rawResult.kind].result;
    } else if (
      method.rawResult !== undefined &&
      method.rawResult.kind === "array-packed"
    ) {
      // The packed-element array's bytes: a Uint8Array both modes (the
      // copy-mode slice and the view over module memory share the class).
      result = "Uint8Array";
    } else {
      result =
        viewInfo !== undefined &&
        viewInfo.result &&
        viewInfo.resultKind === "array-byte"
          ? "Uint8Array"
          : charInfo !== undefined &&
              charInfo.result &&
              method.result === "number"
            ? "string"
            : method.result;
    }
    const docs: string[] = [];
    // The export's attached `///` run (the docs record): rendered as JSDoc
    // first, so the author's words open the row's comment and the flavor's
    // own annotations follow.
    if (method.doc !== undefined) {
      docs.push("  /**");
      for (const line of method.doc.split("\n")) {
        docs.push(line.trim() === "" ? "   *" : `   * ${line}`);
      }
      docs.push("   */");
    }
    if (worker) {
      docs.push(
        "  /** Long export (`#[export(worker)]`): answers a Promise — the call runs on a",
        "   *  worker instance of this module (its own memory and heap, its own trap",
        "   *  record), the result crossing by value; calls serialize in call order, and",
        "   *  a trap rejects with the same RhoError the main instance throws.",
        "   */",
      );
    }
    if (throwsDoc !== undefined) {
      docs.push(
        "  /** @throws " +
          throwsDoc +
          " when the result is Err — the Err payload rides the error's `payload`",
        "   *  property, converted by the boundary's rules; an Ok resolves to the value.",
        "   */",
      );
    }
    if (valueModeDoc !== undefined) {
      docs.push(
        '  /** Result answered as the value union ([web.results] "value" mode): the Ok arm',
        "   *  resolves to { ok: true, value }, the Err arm to { ok: false, error } — the",
        "   *  error is the same RhoError carrier the throw mode uses (`error.payload` is",
        "   *  the converted Err value), so a business failure never throws and a caller",
        "   *  mistake (the boundary's TypeError) stays on the throw channel.",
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
    if (viewInfo !== undefined && viewInfo.windows.length > 0) {
      docs.push(
        "  /** Window parameters (arg" +
          viewInfo.windows.join(", arg") +
          "): passing one of this module's own live views of the",
        "   *  matching kind hands the window over — no allocation, no copy; the",
        "   *  ownership transfers to the module for the call, and the view dies as",
        "   *  a view (a later release(view) on it is refused). Anything else — a",
        "   *  host typed array, a foreign view — copies in once as before.",
        "   */",
      );
    }
    if (charInfo !== undefined) {
      docs.push(
        "  /** char mapped to a one-character string ([web.chars]): a parameter holds exactly",
        "   *  one code point (astral included); a result outside the scalar range reads as",
        "   *  U+FFFD. The default mapping is the code point number.",
        "   */",
      );
    }
    const row = `  ${method.name}(${paramsDeclared.join(", ")}): ${worker ? `Promise<${result}>` : result};`;
    return [...docs, row];
  });

  // The `#[export]`-annotated types (ABI v7's type table): a type the module
  // exports by annotation declares its shape even when no export's signature
  // mentions it — JavaScript constructs it through the same `rho_abi_alloc_obj`
  // records the signature composites use. Interned through the same table, so
  // a type both annotated and signature-reached declares once.
  for (const value of walked.types) {
    types.type(value);
  }
  // The imports' composite parameters join the same declaration walk: an
  // extern's composite argument decodes into the same shape the export side
  // names (a Result never rides an extern parameter — the checker refuses
  // it). A `throws` row's composite RESULT joins too — the auto
  // `Result[T, JsError]`: its Err arm interns the JsError shape (the caught
  // exception's name and message, a plain interface the rho side reads) and
  // lights the error class the boundary hands the arm back as.
  for (const imp of walked.imports) {
    for (const p of imp.params) {
      if (isObjectValue(p) || isCollectionValue(p)) types.type(p);
    }
    if (imp.result !== undefined && imp.result.kind === "result") {
      types.type(imp.result);
    }
  }
  if (types.decls.length > 0 || types.hasResult) {
    lines.push("");
    lines.push(
      "// The composite boundary values this module's signatures name (rho_abi v1),",
    );
    lines.push("// plus the #[export]-annotated types (ABI v7's type table):");
    lines.push(
      "// a struct as an interface, an enum as a discriminated union (payload-less",
    );
    lines.push(
      "// variants are their name strings), Option as `T | null`, and a Result's Err",
    );
    lines.push(`// arm as the ${names.error} class below.`);
    for (const name of types.namedInterfaces) {
      lines.push(`export interface ${name} {}`);
    }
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
      if (v.result)
        viewClasses.add(VIEW_RESULT_CTORS[v.resultKind ?? "bytes"]!);
    }
    const union = VIEW_CLASS_ORDER.filter((c) => viewClasses.has(c)).join(
      " | ",
    );
    lines.push(`  release(view: ${union}): void;`);
  }
  if (opts?.reset) {
    lines.push(
      "  /** The whole-heap reset ([build] heap-reset): drops every heap object",
      "   *  (each Drop hook exactly once), rewinds the allocator, and answers the",
      "   *  objects dropped. Legal only while the host holds no view and no trap",
      "   *  is outstanding — a live view (release(view) first) or a pending",
      "   *  trap's surviving objects (read trapState() first) refuses the call",
      "   *  with a TypeError; the module answers 0 for the same refusal, so a",
      "   *  raw host sees it too.",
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
  lines.push(
    "  /** Live heap objects — the module's exit-time leak counter. */",
  );
  lines.push("  liveObjects(): number;");
  lines.push(
    "  /** The build identity the module's rho_abi section records ('' when the build named none). */",
  );
  lines.push("  buildId: string;");
  lines.push(
    "  /** The trap law's answer after a trapped call: the trap record's kind",
    "   *  (0 = none pending) and the trapped call's surviving allocations —",
    "   *  an upper bound on what the trap leaked, exact when read right",
    "   *  after the trap: the NEXT export call's entry clears the record,",
    "   *  so trapState() reads the pair before the recovery call, not after.",
    "   *  The heap stays valid; a stateful kernel is re-instantiated, a",
    "   *  stateless one may continue.",
    "   */",
  );
  lines.push("  trapState(): { kind: number; leaked: number };");
  if (opts?.typeClasses !== undefined) {
    for (const t of opts.typeClasses) {
      lines.push(
        `  /** The exported type's constructor surface (\`${t.jsName}.new(...)\` — the class law, spec/abi.md chapter 5). */`,
      );
      lines.push(
        `  ${t.jsName}: ${types.typeClassName(t.jsName, t.value, "ctor")};`,
      );
    }
  }
  if (opts?.handleFaces !== undefined) {
    for (const face of opts.handleFaces) {
      lines.push(
        `  /** The handle face's live class (\`${face.jsName}.new(...)\`, \`dispose()\` — the handle face). */`,
      );
      lines.push(`  ${face.jsName}: typeof ${face.jsName};`);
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
        lines.push(
          `/** The \`${t.jsName}\` instance the module's class surface constructs: the fields as accessors, plus \`free()\` — the release for a value the host constructed and never handed to the module (one a call consumed is the module's; freeing twice corrupts the heap the way a double \`drop\` in rho would). Assigns wherever the plain \`${valueName}\` shape is expected. */`,
        );
        lines.push(`export interface ${objName} {`);
        lines.push(...fields);
        lines.push("  free(): void;");
        lines.push("}");
        lines.push("");
        lines.push(
          `/** Constructs the module's \`${t.jsName}\`: \`new\` builds a validated instance from the plain shape. */`,
        );
        lines.push(`export interface ${ctorName} {`);
        lines.push(`  new: (fields: ${valueName}) => ${objName};`);
        lines.push("}");
      } else {
        const valueName = types.type(t.value);
        lines.push("");
        lines.push(
          `/** Constructs the module's \`${t.jsName}\` values: \`new\` validates and returns the plain tagged shape; each variant builder fills and validates its payload. */`,
        );
        lines.push(`export interface ${ctorName} {`);
        lines.push(`  new: (value: ${valueName}) => ${valueName};`);
        for (const v of t.value.variants) {
          if (
            !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(v.name) ||
            TS_RESERVED.has(v.name)
          )
            continue;
          const params = v.payloads
            .map((pl, i) => `f${i}: ${types.type(pl.value)}`)
            .join(", ");
          lines.push(`  ${v.name}: (${params}) => ${valueName};`);
        }
        lines.push("}");
      }
    }
  }

  // The handle faces' classes: one real class declaration per
  // HANDLE-exported struct — the shape the `.d.ts` law spells
  // (`class Decoder { ... dispose(): void; [Symbol.dispose](): void }`).
  // The construction builds through the plain value shape (`new` /
  // `fromValue` — the value view still crosses); the type's `pub` methods
  // are the members; `dispose()` and the `[Symbol.dispose]` well-known
  // member release the instance once (a TS `using` block reads it), and a
  // use after dispose refuses by name. A handle parameter or result spells
  // the class itself, never the plain shape.
  if (opts?.handleFaces !== undefined) {
    for (const face of opts.handleFaces) {
      const valueName = types.type(face.value);
      lines.push("");
      lines.push(
        `/** The \`${face.jsName}\` handle: a live instance the module's heap holds. Construct with \`${face.jsName}.new(fields)\` (or \`fromValue(obj)\` for the plain shape a by-value crossing answers), call the type's \`pub\` methods, and release once — \`dispose()\`, or a TS \`using\` block, which reads \`[Symbol.dispose]\`. A use after dispose refuses by name; the module's finalizer is the fallback release for an instance the host drops undisposed. */`,
      );
      lines.push(`export class ${face.jsName} {`);
      lines.push("  #private;");
      lines.push("  private constructor();");
      lines.push(`  static new(fields: ${valueName}): ${face.jsName};`);
      lines.push(`  static fromValue(obj: ${valueName}): ${face.jsName};`);
      for (const f of face.value.fields) {
        const keyOk = TS_IDENTIFIER.test(f.name) && !TS_RESERVED.has(f.name);
        const key = keyOk ? f.name : JSON.stringify(f.name);
        const ft = types.type(f.value);
        lines.push(`  get ${key}(): ${ft};`);
        lines.push(`  set ${key}(v: ${ft});`);
      }
      for (const m of face.methods) {
        const paramTaken = new Set<string>();
        const defaults = m.paramDefaults ?? [];
        const params = m.params
          .slice(1)
          .map((raw, i) => {
            const name = tsParamName(m.paramNames[i + 1], i + 1, paramTaken);
            const optional = defaults[i + 1] !== undefined ? "?" : "";
            const t =
              isObjectValue(raw) || isCollectionValue(raw)
                ? types.type(raw)
                : (rhoValueTsType(raw) ?? "number");
            return `${name}${optional}: ${t}`;
          })
          .join(", ");
        const ret =
          m.result === undefined
            ? "void"
            : (rhoValueTsType(m.result) ?? "number");
        lines.push(`  ${m.member}(${params}): ${ret};`);
      }
      lines.push("  dispose(): void;");
      lines.push("  [Symbol.dispose](): void;");
      lines.push("}");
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
    lines.push(
      " * The host functions this module imports (its `extern` declarations), keyed",
    );
    lines.push(
      " * by the module names the import section carries — pass them through",
    );
    lines.push(" * `load`'s `options.imports`.");
    lines.push(" *");
    lines.push(
      " * A rich parameter (string / Uint8Array) is BORROWED for the call only:",
    );
    lines.push(
      " * the module owns the object and releases it itself, the buffer view reads",
    );
    lines.push(
      " * module memory directly, and neither survives past the call (a growth",
    );
    lines.push(
      " * detaches every view over module memory). A rich result may be a plain",
    );
    lines.push(
      " * JS string / Uint8Array — the glue allocates it through the module's own",
    );
    lines.push(
      " * rho_abi_alloc and the module owns the object from the call on — or",
    );
    lines.push(
      " * `null` to report allocation failure, which traps the call (kind-6",
    );
    lines.push(
      " * record). Anything else raises TypeError naming the import before",
    );
    lines.push(" * anything crosses.");
    if (walked.imports.some((imp) => imp.optional !== undefined)) {
      lines.push(" *");
      lines.push(
        ' * A `?` property is an OPTIONAL extern (`extern "ns" optional fn …;`): the',
      );
      lines.push(
        " * host may omit it. The glue binds the pair's slot in the module's",
      );
      lines.push(
        " * exported `rho_optional` table when provided and leaves the slot null",
      );
      lines.push(
        " * otherwise — a call to the unbound extern traps with a record naming it,",
      );
      lines.push(
        " * and the rho program can probe boundness with `externBound(ns, name)`.",
      );
    }
    if (walked.imports.some((imp) => imp.throws === true)) {
      lines.push(" *");
      lines.push(
        ' * A THROWS extern (`extern "ns" throws fn …;`) catches at the boundary:',
      );
      lines.push(
        " * return the plain value, or throw — the wrapper answers the module's own",
      );
      lines.push(
        " * `Result[T, JsError]` either way, the Err arm built from the exception's",
      );
      lines.push(
        " * `name` and `message` (the rho side matches on them without parsing a",
      );
      lines.push(
        " * message). A group without the mark keeps the default law: the exception",
      );
      lines.push(" * propagates out of the export call.");
    }
    lines.push(" */");
    lines.push(`export interface ${names.imports} {`);
    const byModule = new Map<string, RhoAbiImport[]>();
    for (const imp of walked.imports) {
      // The dynamic bridge's doors are the runtime's own surface
      // — the glue implements them, no host binding supplies them, so they
      // spell nowhere the declarations name a host function.
      if (imp.module === "rho_extern_js" && imp.name.startsWith("dynamic.")) continue;
      const group = byModule.get(imp.module);
      if (group === undefined) byModule.set(imp.module, [imp]);
      else group.push(imp);
    }
    for (const [mod, group] of byModule) {
      lines.push(`  ${JSON.stringify(mod)}: {`);
      for (const imp of group) {
        const paramTaken = new Set<string>();
        const params = imp.params
          .map((t, i) => {
            // A composite or collection parameter spells through its shape —
            // the same interned interface/union the export side of the type
            // uses (the wrapper decodes the borrowed object into that shape).
            if (isObjectValue(t) || isCollectionValue(t)) return types.type(t);
            return rhoValueTsType(t) ?? "number";
          })
          .map(
            (t, i) => `${tsParamName(imp.paramNames[i], i, paramTaken)}: ${t}`,
          )
          .join(", ");
        // The import-side spelling is one law, `rhoValueTsType`'s
        // `"glue-import"` flavor: a rich result spells `| null` — the
        // allocation-failure report the wrapper's 0 crossing carries — and
        // a scalar result spells exactly as the exports do. A THROWS row's
        // result spells the Ok arm (the host answers the plain value and
        // the boundary catches the throws — the Result composite never
        // reaches host code), the same `| null` law on a rich Ok arm. An
        // OPTIONAL extern spells the property optional: the host may omit
        // it, the glue binds the `rho_optional` slot when provided, and a
        // call to the unbound slot traps naming the extern.
        const importResultText = (value: RhoAbiValueType): string =>
          isObjectValue(value) || isCollectionValue(value)
            ? types.type(value, "result")
            : (rhoValueTsType(value, "glue-import") ?? "number");
        const result =
          imp.result === undefined
            ? "void"
            : imp.throws === true && imp.result.kind === "result"
              ? importResultText(imp.result.ok)
              : (rhoValueTsType(imp.result, "glue-import") ?? "number");
        const optionalMark = imp.optional !== undefined ? "?" : "";
        lines.push(
          `    ${JSON.stringify(imp.name)}${optionalMark}(${params}): ${result};`,
        );
      }
      lines.push("  };");
    }
    lines.push("}");
    lines.push("");
    lines.push(`export interface ${names.loadOptions} {`);
    if (opts?.dynamic !== undefined) {
      if (opts.dynamic.shared === true) {
        lines.push(
          "  /** The core instance's exports to load against (see " +
            names.coreExports +
            "). Optional: the loader creates a default core through the",
        );
        lines.push(
          "   * runtime package's createCore when the call omits it — a host-managed",
        );
        lines.push(
          "   * core (one heap shared across libraries) rides this option instead.",
        );
        lines.push("   */");
      } else {
        lines.push(
          "  /** The core instance's exports this dynamic library loads against (see " +
            names.coreExports +
            "). */",
        );
      }
      lines.push(`  core${opts.dynamic.shared === true ? "?" : ""}: ${names.coreExports};`);
    }
    lines.push(
      "  /** Receives the program's fd 1/fd 2 text, one call per write. */",
    );
    lines.push("  write?: (text: string, fd: number) => void;");
    lines.push(
      "  /** Serves stdin bytes for readLine(); null ends the input. */",
    );
    lines.push("  read?: () => Uint8Array | null;");
    lines.push(
      `  /** The host functions this module imports (see ${names.imports}). */`,
    );
    lines.push(`  imports?: ${names.imports};`);
    lines.push("}");
    if (opts?.dynamic !== undefined) {
      lines.push("");
      lines.push("/**");
      lines.push(
        " * The core instance a dynamic library loads against: a core provider build's",
      );
      lines.push(
        " * exports object (" +
          "spec/abi.md chapters 6 and 9" +
          "). The loader reads the",
      );
      lines.push(
        " * shared memory (grows it over the module's static data), the heap-pointer",
      );
      lines.push(
        " * global (aims the shared heap above the static data), and the identity",
      );
      lines.push(
        " * export (the toolchain version pair — the loader refuses a core whose",
      );
      lines.push(
        " * major differs or whose minor does not meet the module's, naming both).",
      );
      if (opts.dynamic.shared === true) {
        lines.push(
          " * Omit it and the loader creates the default core for you (one core",
        );
        lines.push(
          " * instance — one shared heap — per library); pass one to compose several",
        );
        lines.push(
          " * libraries over a single host-managed heap, or to hand a core built by",
        );
        lines.push(
          " * the runtime package's createCore with your own write/read sinks.",
        );
      }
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
      if (opts.dynamic.shared === true) {
        lines.push(
          "  /** The core instance's exports to load against (see " +
            names.coreExports +
            "). Optional: the loader creates a default core through the",
        );
        lines.push(
          "   * runtime package's createCore when the call omits it — a host-managed",
        );
        lines.push(
          "   * core (one heap shared across libraries) rides this option instead.",
        );
        lines.push("   */");
      } else {
        lines.push(
          "  /** The core instance's exports this dynamic library loads against (see " +
            names.coreExports +
            "). */",
        );
      }
      lines.push(`  core${opts.dynamic.shared === true ? "?" : ""}: ${names.coreExports};`);
    }
    lines.push(
      "  /** Receives the program's fd 1/fd 2 text, one call per write. */",
    );
    lines.push("  write?: (text: string, fd: number) => void;");
    lines.push(
      "  /** Serves stdin bytes for readLine(); null ends the input. */",
    );
    lines.push("  read?: () => Uint8Array | null;");
    lines.push(
      "  /** Extra host imports for `extern` declarations, keyed module.field. */",
    );
    lines.push("  imports?: WebAssembly.Imports;");
    lines.push("}");
    if (opts?.dynamic !== undefined) {
      lines.push("");
      lines.push("/**");
      lines.push(
        " * The core instance a dynamic library loads against: a core provider build's",
      );
      lines.push(
        " * exports object (" +
          "spec/abi.md chapters 6 and 9" +
          "). The loader reads the",
      );
      lines.push(
        " * shared memory (grows it over the module's static data), the heap-pointer",
      );
      lines.push(
        " * global (aims the shared heap above the static data), and the identity",
      );
      lines.push(
        " * export (the toolchain version pair — the loader refuses a core whose",
      );
      lines.push(
        " * major differs or whose minor does not meet the module's, naming both).",
      );
      if (opts.dynamic.shared === true) {
        lines.push(
          " * Omit it and the loader creates the default core for you (one core",
        );
        lines.push(
          " * instance — one shared heap — per library); pass one to compose several",
        );
        lines.push(
          " * libraries over a single host-managed heap, or to hand a core built by",
        );
        lines.push(
          " * the runtime package's createCore with your own write/read sinks.",
        );
      }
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
    lines.push(
      ` * Instantiates the module once and returns one validated method per export.`,
    );
    lines.push(
      ` * The first argument is the module's bytes — or the load options themselves:`,
    );
    lines.push(
      ` * called without the bytes, ${names.load} reads ${opts.wasmName} from beside`,
    );
    lines.push(
      " * this file (Node fs or fetch), so `load({ write })` needs no positional",
    );
    lines.push(
      " * null. Pass the bytes explicitly when the module lives elsewhere.",
    );
    lines.push(" */");
    lines.push(
      `export declare function ${names.load}(source?: BufferSource | WebAssembly.Module | ${names.loadOptions} | null, options?: ${names.loadOptions}): Promise<${names.module}>;`,
    );
  } else if (opts?.inlineBytes !== undefined) {
    lines.push("/**");
    lines.push(
      ` * Instantiates the module once and returns one validated method per export.`,
    );
    lines.push(
      ` * The module's bytes ride this file: ${names.load} called without them`,
    );
    lines.push(
      " * instantiates the embedded constant, so `load({ write })` needs no",
    );
    lines.push(
      " * positional null. Pass the bytes explicitly to instantiate another",
    );
    lines.push(" * module's shape.");
    lines.push(" */");
    lines.push(
      `export declare function ${names.load}(source?: BufferSource | WebAssembly.Module | ${names.loadOptions} | null, options?: ${names.loadOptions}): Promise<${names.module}>;`,
    );
  } else {
    lines.push(
      `export declare function ${names.load}(source: BufferSource | WebAssembly.Module, options?: ${names.loadOptions}): Promise<${names.module}>;`,
    );
  }
  lines.push("/**");
  lines.push(
    " * Compiles the module once — the expensive step — into a WebAssembly.Module",
  );
  lines.push(
    ` * that ${names.load} instantiates over and over (every instance its own`,
  );
  lines.push(
    " * linear memory, heap and leak counter). A module whose rho_abi section",
  );
  lines.push(
    " * names another ABI version — or none — is refused here, by class.",
  );
  lines.push(" */");
  lines.push(
    `export declare function ${names.compile}(source: BufferSource): WebAssembly.Module;`,
  );
  return {
    text: lines.map((line) => `${line}\n`).join(""),
    exports: walked.methods.length,
  };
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
  "array-i32": {
    ctor: "Int32Array",
    scalar: "i32",
    bound: MAX_WORDS,
    elemExpected: LEAF_EXPECTED.i32!,
  },
  "array-i64": {
    ctor: "BigInt64Array",
    scalar: "i64",
    bound: MAX_WIDE,
    elemExpected: LEAF_EXPECTED.i64!,
  },
  "array-f32": {
    ctor: "Float32Array",
    scalar: "f32",
    bound: MAX_WORDS,
    elemExpected: LEAF_EXPECTED.f32!,
  },
  "array-f64": {
    ctor: "Float64Array",
    scalar: "f64",
    bound: MAX_WIDE,
    elemExpected: LEAF_EXPECTED.f64!,
  },
  "array-bool": {
    ctor: null,
    scalar: "bool",
    bound: MAX_WORDS,
    elemExpected: LEAF_EXPECTED.bool!,
  },
  "array-char": {
    ctor: "Uint32Array",
    scalar: "char",
    bound: MAX_WORDS,
    elemExpected: LEAF_EXPECTED.char!,
  },
};

/**
 * Generate the glue text and its declarations for a compiled module.
 * `imports` is the module's own import section as the CLI enumerated it;
 * only declared pairs get shims. `views` and `chars` are the manifest's
 * per-export boundary configurations, validated here against the module's
 * own signatures. `moduleName` (the manifest's `module-name`, else the
 * output artifact's basename) prefixes every exported TYPE name and names
 * the load function and the Err carrier (see `rhoTsNames`) — two modules'
 * glues import into one TypeScript source with no identifier collisions.
 * Returns undefined when the module carries no readable `rho_abi` section
 * (nothing to generate from).
 */
export function generateGlue(
  wasm: Uint8Array,
  imports: ModuleImport[],
  opts: {
    moduleName: string;
    compilerVersion?: string;
    views?: GlueViewSpec;
    chars?: GlueCharSpec;
    /**
     * The per-export Result mode ([web.results]): the named exports answer
     * their `Result` as the value union `{ ok: true, value } |
     * { ok: false, error }` instead of throwing on the Err tag. Validated
     * against the module's own signatures — a key naming an export whose
     * result is not a Result is a build-time GlueConfigError.
     */
    results?: GlueResultSpec;
    /**
     * Expose the module's `main` entry through the glue's own wrapper —
     * validated like every other method, and wrapped in the debug carry's
     * try/catch so a debug build's trap inside the program body renders
     * with its rho location. The CLI's `--web` flavor keeps `main` off the
     * surface (a `rho run` host goes through `_start`); the embedding
     * flavors (the register, the esbuild and webpack loaders, the vite
     * plugin) spell it, because an app imports `main` to run its program.
     */
    includeMain?: boolean;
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
     * The module's bytes, embedded: the glue carries them as one base64
     * constant and `load()` called without the bytes instantiates THOSE —
     * no sibling file read, no fetch, one self-contained file (the
     * `--inline-max-bytes` small-module case; the build passes the bytes
     * when the module fits the threshold). The sibling spelling wins
     * nothing here: `wasmName` and `inlineBytes` never both apply — the
     * caller passes one, the other, and the generator refuses both.
     */
    inlineBytes?: Uint8Array;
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
     * The source map's release carry (`build.sourcemap`): the build's
     * compiled offset table — the map's sources' names and the frames
     * `[moduleOffset, sourceIndex, line, column]` in offset order, exactly
     * what `parseWasmSourceMap` decodes from the map JSON. A runtime error
     * under this glue rethrows as the runtime's `RhoError`: the trap
     * record's kind words as the message and the engine's wasm frames
     * translated to their `.rho` lines on `stack`. Ignored when a debug
     * carry rides the same glue (the debug rendering is the fuller one);
     * absent, the release text stays byte-identical to the plain shape.
     */
    sourceMap?: {
      sources: string[];
      frames: Array<[number, number, number, number]>;
    };
    /**
     * The dynamic-core shape (`rho build --lib --shared`): the
     * generated `load` instantiates against a PROVIDED core instance
     * (`options.core` — a core provider's exports object), refusing one
     * whose major differs or whose minor does not meet the module's before
     * anything instantiates, and returns the
     * class surface for the module's exported types on top of the methods.
     * The spec's `shared` flag (`rho build --lib --shared`) keeps every one
     * of those laws and makes the option optional: a call without a core
     * creates the default one through the runtime package's `createCore`
     * (this call's write/read riding along) before the same validation
     * path runs. Absent (every static shape): none of it is emitted and
     * the text stays byte-identical to the plain shape.
     */
    dynamic?: GlueDynamicSpec;
    /**
     * The standalone package shape (`rho build --lib`): the FROZEN runtime
     * bundle's text, carried instead of the bare `@play-rho/runtime`
     * import. The generated glue opens with the bundle (one IIFE answering
     * `__rhoLibRuntime`) and binds the names it reaches off it, so the
     * published file imports nothing — the typed runtime machinery rides
     * the tarball, with no undeclared import and no registry dependency.
     * Absent (every bundler-backed shape): the import line stays.
     */
    vendoredRuntime?: string;
  },
): GlueResult | undefined {
  if (opts?.wasmName !== undefined && opts?.inlineBytes !== undefined) {
    throw new GlueConfigError(
      "generateGlue: wasmName and inlineBytes are the two load spellings — the glue reads a sibling or embeds the bytes, never both",
    );
  }
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;
  const names = rhoTsNames(opts.moduleName);
  const dynamic = opts?.dynamic;

  // The glue exposes exactly the names the declaration walk declares:
  // anything it skipped (not a safe identifier, reserved, taken, or outside
  // the boundary table) has no method here either.
  const skipped: string[] = [];
  const walked = walkDeclarableMethods(wasm, skipped, {
    includeMain: opts?.includeMain === true,
  });
  // Without a readable section there is no API; with no functions to declare
  // the glue still works (a main-only program), so the JS is always produced.
  const who = opts?.compilerVersion ?? abi.compilerVersion;
  const declaredNames = new Set<string>(
    walked?.methods.map((m) => m.name) ?? [],
  );
  const resolved = resolveBoundaryConfig(
    abi,
    declaredNames,
    opts?.views,
    opts?.chars,
  );
  // The canonical-flat wire (`canonical-flat` in the section's capability
  // list): composite crossings ride the flat expansion of the shapes these
  // rows record — one wasm value per scalar field, the boxed enum's tag
  // plus its scalar slots — with the module's thunk door validating tags,
  // ranges and spans in wasm before the body runs.
  const flatWire = abi.capabilities.includes("canonical-flat");
  // ABI v10's variadic exports: the names whose last parameter is the rest
  // (`rest: T...`). The wrapper spells the JS rest parameter and packs the
  // elements into the gathered array; the declarations spell `...rest: T[]`.
  const variadicExports = new Set<string>(abi.variadicExports);

  // The exported async fns' Promise face: the section's async-exports record
  // keys each export's ordinal (the watch plumbing and the done import the
  // face drives). An export named here answers a Promise instead of the
  // frame pointer its raw entry spells — the shapes the checker's Promise
  // face set carries (the scalars, string, unit).
  const asyncExportRows = new Map<string, { ordinal: number }>(
    abi.asyncExports.map((r) => [r.export, r]),
  );

  // The char positions each export maps to strings, for the declarations.
  const charStrings = new Map<string, { params: number[]; result: boolean }>();
  for (const exp of abi.exports.values()) {
    if (!declaredNames.has(exp.name) || exp.kind !== "fn") continue;
    const chars = (opts?.chars?.[exp.name] ?? "") === "string";
    if (!chars) continue;
    charStrings.set(exp.name, {
      params: exp.params
        .map((p, i) => (isChar(p) ? i : -1))
        .filter((i) => i >= 0),
      result: isChar(exp.result),
    });
  }

  // The value-mode Result exports ([web.results]): the names whose Result
  // answers the { ok, value } / { ok, error } union instead of throwing on
  // the Err tag. Validated against the module's own signatures — the
  // manifest is strict, so a key naming nothing, an undeclared binding, a
  // mode other than "value", or an export whose result is not a Result is
  // a build-time refusal naming the key, never a silent fall-back.
  const resultValues = new Set<string>();
  const exportByName = new Map<string, RhoAbiExport>();
  for (const exp of abi.exports.values()) exportByName.set(exp.name, exp);
  for (const [name, mode] of Object.entries(opts?.results ?? {})) {
    if (mode !== "value") {
      throw new GlueConfigError(
        `web.results.${name}: '${mode}' is not a Result mode — use "value"`,
      );
    }
    const exp = exportByName.get(name);
    if (exp === undefined || exp.kind !== "fn" || !declaredNames.has(name)) {
      throw new GlueConfigError(
        `web.results.${name}: no exported function '${name}' in this module`,
      );
    }
    if (exp.result === undefined || exp.result.kind !== "result") {
      throw new GlueConfigError(
        `web.results.${name}: the export's result is not a Result — the value mode changes how an Err answers, and this export has no Err arm to answer`,
      );
    }
    resultValues.add(name);
  }

  // The extern surface, keyed the way the generated import loop looks it up:
  // a rich one gets a WRAPPER installed between the host's function and the
  // module (decode rich parameters out, allocate+fill rich results through
  // the module's own rho_abi_alloc), a scalar one passes through untouched.
  const importByKey = new Map<string, RhoAbiImport>();
  for (const imp of abi.imports)
    importByKey.set(`${imp.module}.${imp.name}`, imp);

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
    result?: {
      name: string;
      kind:
        | "struct"
        | "enum"
        | "option"
        | "result"
        | "tuple"
        | "array-string"
        | "array-ref"
        | "map"
        | "set"
        | "handle"
        | "extern-handle";
    };
  }
  /** True when the value crosses as ONE pointer the shape records describe (the shape kinds, the collections, and both handle kinds). */
  const isShapeValue = (value: RhoAbiValueType): boolean =>
    value.kind === "handle" ||
    value.kind === "extern-handle" ||
    isObjectValue(value) ||
    isCollectionValue(value);
  const compositeInfo = new Map<string, CompositeInfo>();
  /** The import side's composite parameters — and, on a `throws` row, its composite RESULT — keyed "module.field". */
  const importCompositeInfo = new Map<
    string,
    { params: (string | undefined)[]; result?: { name: string; kind: string } }
  >();
  let hasComposites = false;
  let hasResultClass = false;
  let hasArrayComposites = false;
  /** A map or set descriptor exists: the table doors wire into the walk. */
  let hasTables = false;
  for (const exp of abi.exports) {
    // The handle face's method exports (dotted names) ride the same walk:
    // the class's method delegates into their wrapper, which validates and
    // builds the arguments through the same descriptors.
    if (
      exp.kind !== "fn" ||
      (!declaredNames.has(exp.name) && !exp.name.includes("."))
    )
      continue;
    const params = exp.params.map((p) =>
      isShapeValue(p) ? descOf(p) : undefined,
    );
    const result =
      exp.result !== undefined && isShapeValue(exp.result)
        ? {
            name: descOf(exp.result),
            kind: exp.result.kind as
              | "struct"
              | "enum"
              | "option"
              | "result"
              | "tuple"
              | "array-string"
              | "array-ref"
              | "map"
              | "set",
          }
        : undefined;
    if (params.some((p) => p !== undefined) || result !== undefined) {
      compositeInfo.set(exp.name, {
        params,
        ...(result !== undefined ? { result } : {}),
      });
      hasComposites = true;
      if (
        result?.kind === "result" ||
        exp.params.some(
          (p, i) => params[i] !== undefined && p.kind === "result",
        )
      ) {
        hasResultClass = true;
      }
      if (
        exp.params.some(
          (p, i) => params[i] !== undefined && containsArrayValue(p),
        ) ||
        (result !== undefined &&
          exp.result !== undefined &&
          containsArrayValue(exp.result))
      ) {
        hasArrayComposites = true;
      }
      if (
        exp.params.some(
          (p, i) =>
            params[i] !== undefined && (p.kind === "map" || p.kind === "set"),
        ) ||
        (result !== undefined &&
          exp.result !== undefined &&
          (exp.result.kind === "map" || exp.result.kind === "set"))
      ) {
        hasTables = true;
      }
    }
  }
  // The IMPORT side joins the same descriptor law: an extern's composite
  // parameter crosses as the borrowed object it already is, and the wrapper
  // decodes it through the same shape records (no Result ever rides an
  // extern parameter — the checker refuses it). A `throws`-marked row's
  // RESULT is the one composite an import carries — the auto
  // `Result[T, JsError]` the checker wrapped: its descriptor is what the
  // wrapper builds (the Ok arm from the host's answer, the Err arm from the
  // caught exception), and its presence lights the error class the Err arm
  // is handed back as.
  for (const imp of abi.imports) {
    const params = imp.params.map((p) =>
      isShapeValue(p) ? descOf(p) : undefined,
    );
    const result =
      imp.throws === true &&
      imp.result !== undefined &&
      isShapeValue(imp.result)
        ? { name: descOf(imp.result), kind: imp.result.kind }
        : undefined;
    if (params.some((p) => p !== undefined) || result !== undefined) {
      importCompositeInfo.set(`${imp.module}.${imp.name}`, {
        params,
        ...(result !== undefined ? { result } : {}),
      });
      hasComposites = true;
      if (result !== undefined && result.kind === "result") {
        hasResultClass = true;
      }
      if (
        imp.params.some(
          (p, i) => params[i] !== undefined && containsArrayValue(p),
        )
      ) {
        hasArrayComposites = true;
      }
      if (
        result !== undefined &&
        imp.result !== undefined &&
        containsArrayValue(imp.result)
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
    | {
        jsName: string;
        kind: "struct";
        value: Extract<RhoAbiValueType, { kind: "struct" }>;
        desc: string;
      }
    | {
        jsName: string;
        kind: "enum";
        value: Extract<RhoAbiValueType, { kind: "enum" }>;
        desc: string;
      };
  const typeClasses: TypeClass[] = [];
  {
    // The handle faces' types (the handle face) never take the VALUE class:
    // their class is the live handle (the face below), whose `fromValue` is
    // the value view — one class per type, the face replaces the plain one.
    const handleTypeNames = new Set<string>(abi.handles.map((h) => h.typeName));
    const typeNameTaken = new Set<string>([...declaredNames]);
    for (const value of walked!.types) {
      if (value.kind !== "struct" && value.kind !== "enum") continue;
      const raw = value.name;
      if (handleTypeNames.has(raw)) continue;
      if (
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw) ||
        TS_RESERVED.has(raw) ||
        typeNameTaken.has(raw)
      ) {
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
  // The handle faces (the handle face): one entry per HANDLE-exported
  // struct with a declarable class name — the face's shape record and the
  // method table (the member name paired with its wasm export). An
  // undeclarable name is reported in `skipped` like any class surface.
  type HandleMethodInfo = {
    member: string;
    exportName: string;
    params: RhoAbiValueType[];
    paramNames: string[];
    paramDefaults?: (ParamDefault | undefined)[];
    result?: RhoAbiValueType;
  };
  type HandleFaceInfo = {
    jsName: string;
    desc: string;
    value: Extract<RhoAbiValueType, { kind: "struct" }>;
    methods: HandleMethodInfo[];
  };
  const handleFaces: HandleFaceInfo[] = [];
  {
    const faceNameTaken = new Set<string>([...declaredNames]);
    for (const t of typeClasses) faceNameTaken.add(t.jsName);
    for (const face of abi.handles) {
      const raw = face.typeName;
      if (
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw) ||
        TS_RESERVED.has(raw) ||
        faceNameTaken.has(raw)
      ) {
        skipped.push(`${raw} (handle class)`);
        continue;
      }
      const value = walked!.types.find(
        (t) => t.kind === "struct" && t.name === raw,
      );
      if (value === undefined || value.kind !== "struct") {
        skipped.push(`${raw} (handle shape)`);
        continue;
      }
      faceNameTaken.add(raw);
      const desc = descOf(value);
      const methods: HandleMethodInfo[] = face.methods.map((m) => {
        const dot = m.name.lastIndexOf(".");
        return {
          member: m.name.slice(dot + 1),
          exportName: m.name,
          params: m.params,
          paramNames: m.paramNames,
          ...(m.paramDefaults !== undefined
            ? { paramDefaults: m.paramDefaults }
            : {}),
          ...(m.result !== undefined ? { result: m.result } : {}),
        };
      });
      handleFaces.push({ jsName: raw, desc, value, methods });
    }
  }
  const hasHandleFaces = handleFaces.length > 0;
  // Descriptor-const -> class name, read while the method wrappers emit (a
  // struct parameter accepts a constructed instance by pointer). The HANDLE
  // faces never join: their parameter crossing validates and forwards
  // through the walk's own accept half, which checks the instance's
  // liveness — a bare pointer read would miss a disposed instance.
  const classByDesc = new Map<string, string>();
  for (const t of typeClasses) {
    classByDesc.set(t.desc, t.jsName);
  }

  const lines: string[] = [];
  const emit = (line = ""): void => void lines.push(line);

  // The declared imports, as (module, field) pairs — never a joined string,
  // because a module name may itself carry dots and the split would land in
  // the wrong place.
  const importPairs = imports.map((imp) => [imp.module, imp.name] as const);

  // The boundary flags the import header and the body both read, hoisted
  // above the emission (the header needs them before the body's own flag
  // declarations run).
  const hasRichImports = abi.imports.some(
    (imp) =>
      imp.params.some((p) => p.kind !== "scalar") ||
      (imp.result !== undefined && imp.result.kind !== "scalar"),
  );
  const hasBuffers =
    abi.exports.some(
      (e) =>
        e.kind === "fn" &&
        (e.params.some((p) => p.kind !== "scalar") ||
          (e.result !== undefined && e.result.kind !== "scalar")),
    ) || hasRichImports;

  // The WASI streams fields this module declares, hoisted from the import
  // pairs (the generated text's import header names the runtime machinery
  // only when the module actually reaches it).
  const wasiFields = new Set(
    importPairs
      .filter(([m]) => m === "wasi_snapshot_preview1")
      .map(([, f]) => f),
  );
  const hasWasiStreams =
    wasiFields.has("fd_write") || wasiFields.has("fd_read");
  const hasProcExit = wasiFields.has("proc_exit");
  const hasFeatureProbes = abi.features.length > 0;
  const hasWrappedImports = [...importByKey.values()].some((imp) =>
    needsImportWrapper(imp),
  );
  // The closures-out imports: any import whose signature carries an fn
  // kind (the callable the host receives; the __mkFn machinery below).
  const hasFnImports = [...importByKey.values()].some((imp) =>
    imp.params.some((p) => p.kind === "fn"),
  );
  // The fn machinery's rich side: a callable whose slots or result carry a
  // string/buffer (the invoke area's packed objects) — the codec and the
  // alloc/free pair join for these alone, even with no other rich crossing.
  const hasRichFnSlots = [...importByKey.values()].some((imp) =>
    imp.params.some(
      (p) =>
        p.kind === "fn" &&
        (p.slots.some((s) => s.value.kind !== "scalar") ||
          (p.result !== undefined && p.result.kind !== "scalar")),
    ),
  );
  // The OPTIONAL externs: no wasm import exists for them — the
  // loader writes the provided pairs into the module's exported
  // `rho_optional` table after instantiation, and a JS function crosses the
  // runtime's bridge first (a funcref table accepts only wasm function
  // objects). Flagged here so the import header names the machinery.
  const hasOptionalImports = abi.imports.some(
    (imp) => imp.optional !== undefined,
  );

  // The generated glue takes its machinery from @play-rho/runtime: the wire
  // protocol — the load gate, the instantiate paths, the WASI shims, the
  // view cache, the composite walk, the import codec, the module-level
  // error classes — is written once there, and this text carries one
  // wrapper per export. Only the names this module actually reaches are
  // bound; the header is emitted first, so the name list must settle before
  // the body below. The two spellings (the bare-specifier import a bundler
  // resolves, the frozen bundle the standalone package shape embeds) bind
  // the same names, so the body reads identically either way.
  const runtimeNames: string[] = [];
  if (dynamic?.shared === true) runtimeNames.push("createCore"); // the auto-core leg (below)
  if (hasWasiStreams || hasProcExit) runtimeNames.push("wasiStreams");
  runtimeNames.push("makeViews"); // the linear-memory view cache, always bound
  if (hasWrappedImports || hasRichFnSlots) runtimeNames.push("makeImportCodec");
  if (hasBuffers || hasTypeClasses || hasRichFnSlots)
    runtimeNames.push("isDetached");
  // The byte views' DataView normalization (the detached-buffer refusal
  // named inside it): needed exactly when a Bytes/Array[byte] parameter
  // crosses.
  if (
    abi.exports.some(
      (e) =>
        e.kind === "fn" &&
        e.params.some((p) => p.kind === "bytes" || p.kind === "array-byte"),
    )
  ) {
    runtimeNames.push("byteViewBytes");
  }
  if (hasBuffers || hasTypeClasses || hasRichFnSlots)
    runtimeNames.push("checkSpan"); // the reads' span law
  if (hasComposites || hasTypeClasses) runtimeNames.push("makeCompositeWalk");
  // The dynamic doors' shared semantics: the JSON spelling, the
  // iterator-protocol entry and step — the runtime package's own halves of
  // the bridge, imported exactly when a door of each shape exists.
  if (abi.imports.some((imp) => imp.module === "rho_extern_js" && imp.name === "dynamic.json")) {
    runtimeNames.push("dynamicJsonOf");
  }
  if (
    abi.imports.some(
      (imp) =>
        imp.module === "rho_extern_js" &&
        (imp.name === "dynamic.iter" || imp.name === "dynamic.next"),
    )
  ) {
    runtimeNames.push("dynamicIteratorOf", "dynamicNextOf");
  }
  if (hasOptionalImports)
    runtimeNames.push("wasmBridgeFunction", "bridgeValType");
  // The trap law's one carrier: every flavor's trap path rethrows the
  // engine's RuntimeError as the runtime's RhoError — the debug carry with
  // the record's words and the shadow stack, the release source-map carry
  // with the translated stack, and the plain release carry with the record's
  // kind words. The import needs no alias: the glue's own Err carrier always
  // carries the module's name prefix, so the runtime class's own name cannot
  // collide with it.
  runtimeNames.push("RhoError");
  if (opts?.sourceMap !== undefined)
    runtimeNames.push("translateWasmStack", "topWasmFrameLocation");
  if (hasProcExit || importPairs.some(([m]) => m === "rho_process"))
    runtimeNames.push("RhoExit"); // the process surface's exit throws the same shape
  if (hasFeatureProbes) runtimeNames.push("RhoFeatureUnsupported");
  runtimeNames.push(
    "instantiateModule",
    "compileRhoModule",
    "checkAbiVersion",
    "RhoOOM",
    "defaultBinding",
  );
  // The worker runner (`#[export(worker)]`): the glue hands its own URL and
  // the compiled module to the runtime's spawn, lazily at the first
  // worker-marked call.
  const hasWorkerExports = abi.exports.some(
    (e) => e.kind === "fn" && e.worker === true,
  );
  if (hasWorkerExports) runtimeNames.push("spawnRhoGlueWorker");
  const runtimeImportNames = [...new Set(runtimeNames)];
  if (opts?.vendoredRuntime !== undefined) {
    // The standalone spelling: the frozen bundle rides the file, and a
    // destructuring binds exactly the names this module reaches. A rename
    // spells `source: binding` here (the import's `as` is the one syntax
    // the two spellings do not share), so the body below reads identically
    // either way.
    emit(opts.vendoredRuntime);
    emit("");
    emit(
      "// The typed runtime machinery, frozen into this file: the names this",
    );
    emit("// module reaches, bound off the bundle above. Nothing is imported.");
    const destructure = runtimeImportNames.map((entry) =>
      entry.replace(/^(\S+) as (\S+)$/, "$1: $2"),
    );
    emit(`const { ${destructure.join(", ")} } = __rhoLibRuntime;`);
    emit("");
  } else {
    emit(
      `import { ${runtimeImportNames.join(", ")} } from "@play-rho/runtime";`,
    );
    emit("");
  }

  emit(
    `// Generated by ${who !== "" ? `rho ${who}` : "rho"} from the module's rho_abi section — do not edit.`,
  );
  emit(`// rho ABI ${abi.abiVersion.major}.${abi.abiVersion.minor}.`);
  emit(`// Module: ${opts.moduleName}.`);
  emit("//");
  emit(
    "// Boundary contract (rich values cross as heap pointers; the length sits",
  );
  emit("//   in the object header at +12 for every shape):");
  emit(
    "// - A string parameter is encoded to UTF-8, the host allocates the module",
  );
  emit(
    "//   buffer with rho_abi_alloc(len, kind) — kind is the section's own kind",
  );
  emit(
    "//   code — writes at ptr+20 and passes ptr. The module owns the object",
  );
  emit("//   from the call on and releases it itself.");
  emit(
    "// - A Uint8Array parameter (Bytes / Array[byte]) allocates with its own",
  );
  emit(
    "//   kind code and writes through the data pointer at obj+20; the object",
  );
  emit("//   arrives in the exact shape the module's signature names.");
  emit(
    "// - A typed scalar-array parameter (Array of i32, i64, f32, f64, bool or",
  );
  emit(
    "//   char) allocates the same 24-byte array object the module's own arrays",
  );
  emit(
    "//   use — len/cap in elements, the data buffer at obj+20 at the kind's",
  );
  emit(
    "//   slot width (4 bytes for i32/f32/bool/char, 8 for i64/f64), element i",
  );
  emit(
    "//   at data + width*i — and the elements copy in through one typed-array",
  );
  emit(
    "//   set of the exact class (bool word by word, 0/1). A result copies the",
  );
  emit("//   elements OUT into a fresh typed array the host owns (a plain");
  emit(
    "//   boolean[] for Array[bool]) before the object is released — unless",
  );
  emit(
    "//   the export's [web.views] configuration takes the view mode, where",
  );
  emit(
    "//   the payload is NOT copied and NOT freed and the view is the exact",
  );
  emit(
    "//   class over the region (Array[bool] cannot view: JS has no boolean",
  );
  emit("//   typed array, and a boolean[] cannot alias module memory).");
  emit("//   A plain JS array parameter is validated");
  emit(
    "//   element by element before anything allocates, a wrong element named",
  );
  emit("//   with its index; the exact typed-array class carries its own law.");
  emit(
    "// - A rich result is the object's pointer; its length sits in the object",
  );
  emit(
    "//   header at +12 (a string's bytes are inline at ptr+20, a Uint8Array",
  );
  emit(
    "//   result's payload behind the data pointer at ptr+20). The glue reads",
  );
  emit(
    "//   the header, copies the bytes out (string decode is non-fatal: invalid",
  );
  emit("//   UTF-8 reads as U+FFFD), then releases the object with");
  emit(
    "//   rho_abi_free(ptr) — the module's own drop, one call, exactly once.",
  );
  emit("// - A COMPOSITE value (struct / enum / Option / Result — rho_abi v1)");
  emit(
    "//   crosses as the heap object it already is: one pointer. A parameter",
  );
  emit("//   object is built through rho_abi_alloc_obj(size, tag) — the shape");
  emit("//   records below carry the size, the runtime type tag and every");
  emit("//   field/variant offset (an enum or Option/Result variant rides the");
  emit(
    "//   type-tag word's high half: the +8 word reads tag | (variant << 16),",
  );
  emit("//   payload slots from +12) — with heap-typed fields allocated first");
  emit(
    "//   (rho_abi_alloc for the buffer kinds, recursively alloc_obj for the",
  );
  emit("//   composite ones); a result is read through the same records and");
  emit(
    "//   released with one rho_abi_free of the root, whose disposal walk frees",
  );
  emit(
    "//   the nested objects. An Option reads None as null; a Result result",
  );
  emit(
    '//   throws RhoError (name "RhoError", payload = the converted Err value)',
  );
  emit(
    "//   on the Err tag, and a Result parameter takes a RhoError to hand an",
  );
  emit(
    "//   Err arm back. An export with the value mode ([web.results]) answers",
  );
  emit(
    "//   its Result as the union { ok: true, value } | { ok: false, error }",
  );
  emit(
    "//   instead — the error the same RhoError carrier, so a business failure",
  );
  emit(
    "//   never throws and the boundary's TypeError stays a caller mistake.",
  );
  emit("//   Every composite argument is validated recursively");
  emit(
    "//   (field by field, variant slot by slot) before anything allocates.",
  );
  emit(
    "// - A char value rides a wasm i32: its Unicode scalar value. The default",
  );
  emit(
    "//   mapping is the code point number; an export with the string mapping",
  );
  emit(
    "//   takes a string of exactly one code point and returns one-character",
  );
  emit(
    "//   strings — a result outside the scalar range reads as U+FFFD, the same",
  );
  emit("//   non-fatal law the string decode has.");
  emit("// - A view-mode result ([web.views]) is not copied and not freed: it");
  emit(
    "//   comes back as a real typed array over the result object's payload",
  );
  emit(
    "//   region in module memory — the payload's own packing law: a Uint8Array",
  );
  emit(
    "//   for a Bytes or Array[byte] result (byte-packed, one byte per element),",
  );
  emit(
    "//   and for the typed scalar arrays the exact class at the kind's slot",
  );
  emit(
    "//   width — Int32Array, BigInt64Array, Float32Array, Float64Array, and",
  );
  emit(
    "//   Uint32Array for the char code points (the allocator's data buffers",
  );
  emit(
    "//   are 8-byte aligned, so every slot width views legal). Array[bool]",
  );
  emit("//   cannot cross as a view — JS has no boolean typed array — and the");
  emit("//   configuration refuses it by name. Host-owned until release(view)");
  emit("//   frees it.");
  emit(
    "//   Never calling release leaks (liveObjects() shows it), releasing a copy",
  );
  emit(
    "//   or twice is a TypeError. A view is valid until a call that may grow",
  );
  emit(
    "//   memory — a growth detaches every ArrayBuffer the old memory backed",
  );
  emit(
    "//   (byteLength reads 0), so any typed array over module memory dies with",
  );
  emit("//   it — and until release(view), which frees the region. Every view");
  emit(
    "//   handed out is created over the memory current at that call's end,",
  );
  emit(
    "//   never over a detached buffer, and this glue's own caches re-wrap when",
  );
  emit(
    "//   memory.buffer's identity or byte length changes. A view-mode buffer",
  );
  emit(
    "//   parameter allocates in module memory exactly once (one copy in — the",
  );
  emit(
    "//   only copy the wasm model permits) and the module owns it from the",
  );
  emit("//   call on, view or not; a kernel that transforms it in place and");
  emit("//   returns it hands the same region back through the result view.");
  emit(
    `// - Buffer lengths are checked against ${MAX_BYTES} (the largest request an`,
  );
  emit("//   addressable linear memory could honor) before anything crosses.");
  emit(
    "// - Every parameter is validated before the call; a wrong call raises",
  );
  emit(
    "//   TypeError naming the parameter and never traps the module. An i64",
  );
  emit("//   value (a scalar parameter, an Array[i64] element, or an i64 slot");
  emit("//   inside a composite) takes a bigint or a safe integer number —");
  emit(
    "//   BigInt(v) on the way in — and every i64 RESULT answers bigint, exact",
  );
  emit("//   past 2^53 where number would round. A module");
  emit(
    "//   that traps MID-call may retain its parameter buffers (its RC pass dies",
  );
  emit("//   with the call); clean calls leave nothing behind.");
  emit(
    "// - IMPORTS (extern declarations) read the same law backwards: a rich",
  );
  emit(
    "//   parameter arrives decoded — a JS string, or a Uint8Array view over",
  );
  emit(
    "//   module memory the module owns and the host borrows for the call only",
  );
  emit(
    "//   (never retain it past the call; a growth detaches every view over",
  );
  emit(
    "//   module memory, so a host callback that calls back into the module",
  );
  emit("//   invalidates the views it was handed). A rich result may be a JS");
  emit(
    "//   string / Uint8Array — the glue allocates it through the module's own",
  );
  emit(
    "//   rho_abi_alloc and the module owns the object from the call on — or",
  );
  emit(
    "//   null/undefined, which crosses as 0 and reports allocation failure",
  );
  emit("//   (the call traps with the kind-6 record; that is the one way null");
  emit(
    "//   reaches a rich result). Anything else raises TypeError naming the",
  );
  emit(
    "//   import before anything crosses. A bool crossing converts between the",
  );
  emit("//   JS boolean and its wasm i32; every other scalar passes through.");
  emit("");

  emit(
    `const IMPORTS = ${JSON.stringify(importPairs.map((p) => [p[0], p[1]]))};`,
  );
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
  if (opts?.inlineBytes !== undefined) {
    // The embedded spelling: the bytes ride the source as one base64
    // constant (atob is the one decode spelling every host answers — the
    // browser, Node 16+, the worker). No sibling reader emits beside it.
    emit("");
    emit(
      `// The module's bytes, embedded: ${names.load}() called without them`,
    );
    emit("// instantiates these. The module lives in this file.");
    emit("function __rhoFromBase64(text) {");
    emit("  const binary = atob(text);");
    emit("  const bytes = new Uint8Array(binary.length);");
    emit(
      "  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);",
    );
    emit("  return bytes;");
    emit("}");
    emit(
      `const __rhoInlineBytes = __rhoFromBase64("${Buffer.from(opts.inlineBytes).toString("base64")}");`,
    );
    emit("");
  }
  if (opts?.wasmName !== undefined) {
    emit("");
    emit(
      `// The module's bytes, when ${names.load}() is called without them: read`,
    );
    emit(
      `// ${opts.wasmName} from beside this file (Node fs or fetch). A module that`,
    );
    emit("// lives elsewhere rides the first argument instead.");
    emit("async function __rhoReadSibling() {");
    emit(
      `  const url = new URL(${JSON.stringify(`./${opts.wasmName}`)}, import.meta.url);`,
    );
    emit('  if (typeof process !== "undefined" && process.versions?.node) {');
    emit(
      '    const { readFile } = process.getBuiltinModule("node:fs/promises");',
    );
    emit('    const { fileURLToPath } = process.getBuiltinModule("node:url");');
    emit("    try {");
    emit("      return await readFile(fileURLToPath(url));");
    emit("    } catch (err) {");
    emit(
      `      throw new Error(${JSON.stringify(`${opts.wasmName} was not found beside the glue (`)} + url.href + "): " + (err instanceof Error ? err.message : String(err)) + " — pass the module bytes as ${names.load}()'s first argument");`,
    );
    emit("    }");
    emit("  }");
    // The browser branch: the fetch hands back the Response itself, not its
    // bytes — the runtime's instantiate path streams it (compiling while the
    // download runs), with the buffered read as the fallback for an engine
    // without streaming support.
    emit("  const response = await fetch(url);");
    emit("  return response;");
    emit("}");
    emit("");
  }
  emit(`export async function ${names.load}(source, options = {}) {`);
  if (opts?.wasmName !== undefined || opts?.inlineBytes !== undefined) {
    // The bytes and the options share the call's first slot: an argument
    // that is not a buffer source, a compiled module or a Response IS the
    // options — `load({ write })` needs no positional null, and the bytes
    // still take the slot when they ride it (an ArrayBuffer or a typed
    // array / DataView view, Node Buffer included).
    emit("  if (");
    emit("    source !== undefined && source !== null &&");
    emit(
      "    !(source instanceof ArrayBuffer) && !ArrayBuffer.isView(source) &&",
    );
    emit("    !(source instanceof WebAssembly.Module) &&");
    emit('    !(typeof Response === "function" && source instanceof Response)');
    emit("  ) {");
    emit("    options = source;");
    emit("    source = undefined;");
    emit("  }");
    // The bytes-free call's answer: the embedded constant when the glue
    // carries one, the sibling read when it ships beside its module.
    if (opts?.inlineBytes !== undefined) {
      emit(
        "  if (source === undefined || source === null) source = __rhoInlineBytes;",
      );
    } else {
      emit(
        "  if (source === undefined || source === null) source = await __rhoReadSibling();",
      );
    }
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
  // record. The decode/encode halves are the runtime import codec's
  // (`__codec`, created just after the machinery it closes over); the
  // wrappers reference it, V/ALLOC/ENC — declared further down the same
  // function: fine, because nothing here RUNS until a method call
  // re-enters the module. Scalars cross unwrapped except the bool cells.
  if (importByKey.size > 0) {
    emit("  const WRAP = {");
    for (const imp of abi.imports) {
      // The dynamic doors  are the bridge's own surface: they
      // bind from DYNAMIC_BRIDGE directly (the binding loop claims the
      // namespace before any wrap is consulted), so no wrapper row emits
      // for them — the door's law lives in one place, never two.
      if (imp.module === "rho_extern_js" && imp.name.startsWith("dynamic.")) continue;
      if (!needsImportWrapper(imp)) continue;
      const key = JSON.stringify(`${imp.module}.${imp.name}`);
      const plainKey = `${imp.module}.${imp.name}`;
      // The RAW wasm arguments: an fn-typed parameter rides TWO i32 words at
      // its position (the boundary thunk's table slot, then the closure
      // object pointer), every other parameter one — the host calls the
      // wrapper with the raw arity, the provided function receives the
      // logical one.
      const rawIndexOf: number[] = [];
      let rawCount = 0;
      for (const param of imp.params) {
        rawIndexOf.push(rawCount);
        rawCount += param.kind === "fn" ? 2 : 1;
      }
      const args = Array.from({ length: rawCount }, (_, i) => `arg${i}`).join(
        ", ",
      );
      emit(`    ${key}: (provided) => (${args}) => {`);
      const callArgs: string[] = [];
      imp.params.forEach((param, i) => {
        const arg = `arg${rawIndexOf[i]}`;
        // An fn parameter: the callable built over the invoke door (the
        // __mkFn machinery emitted beside the codec) — the descriptor's
        // recorded area and offsets tell it where the packed words live.
        if (param.kind === "fn") {
          const desc = fnDescLiteral(param);
          emit(
            `      const t${i} = __mkFn(${arg}, arg${rawIndexOf[i]! + 1}, ${desc});`,
          );
          callArgs.push(`t${i}`);
          return;
        }
        if (param.kind === "extern-handle") {
          // The extern handle crosses IN as the module object's pointer;
          // the id word resolves to the host object the table holds.
          const desc = JSON.stringify({ n: param.name, x: expectedOf(param) });
          emit(`      const t${i} = __externHandleIn(${arg}, ${desc});`);
          callArgs.push(`t${i}`);
          return;
        }
        if (param.kind === "dynamic") {
          // A dynamic crosses IN the same way: the id word
          // resolves to the row's JS value — any value the host wrapped.
          const desc = JSON.stringify({ n: "dynamic", x: expectedOf(param) });
          emit(`      const t${i} = __externHandleIn(${arg}, ${desc});`);
          callArgs.push(`t${i}`);
          return;
        }
        if (param.kind === "scalar") {
          callArgs.push(param.name === "bool" ? `(${arg} !== 0)` : arg);
          return;
        }
        if (param.kind === "string") {
          emit(`      const t${i} = __codec.readString(${key}, ${arg});`);
          callArgs.push(`t${i}`);
          return;
        }
        // Bytes / Array[byte]: len at +12, byte-packed payload behind the
        // data pointer at +20 — one subarray, a view over module memory.
        if (param.kind === "bytes" || param.kind === "array-byte") {
          emit(`      const t${i} = __codec.readBytes(${key}, ${arg}, "view");`);
          callArgs.push(`t${i}`);
          return;
        }
        // A typed scalar array (Array of i32, i64, f32, f64, bool or char):
        // the exact class over the data region — a VIEW, the borrow law the
        // buffer views live by (the convenience layer's typedExternImports
        // is the copy half; this is the view half of view-or-copy).
        if (isArrayValue(param)) {
          emit(
            `      const t${i} = __codec.readArray(${JSON.stringify(param.kind)}, ${arg}, "view");`,
          );
          callArgs.push(`t${i}`);
          return;
        }
        // A composite (struct / enum / Option — a Result never rides an
        // extern parameter, the checker refuses it): the shape record the
        // descriptors carry decodes the borrowed object into the plain JS
        // shape the declarations spell (nested arrays COPY inside — only a
        // top-level array param stays a view).
        const desc = importCompositeInfo.get(plainKey)?.params[i];
        emit(`      const t${i} = readObj(${desc}, ${arg});`);
        callArgs.push(`t${i}`);
      });
      const call = `provided(${callArgs.join(", ")})`;
      const result = imp.result;
      if (result === undefined) {
        emit(`      ${call};`);
      } else if (
        result.kind === "result" &&
        importCompositeInfo.get(plainKey)?.result !== undefined
      ) {
        // The `throws` mark's catch law: the row's result is the auto
        // `Result[T, JsError]` composite, and this wrapper is the boundary
        // that answers it. The host's exception does not propagate — it is
        // caught here and built into the Err arm (`JsError { name,
        // message }`: the constructor name and the message text of the
        // thrown Error, the two facts a rho `match` tells apart without
        // parsing anything). The Ok arm is the host's plain answer, built
        // through the same descriptor. Validation runs before either build
        // (the boundary's reading law 1), and the module owns the whole
        // tree from the call on.
        const desc = importCompositeInfo.get(plainKey)?.result?.name;
        emit(`      let r;`);
        emit(`      try {`);
        emit(`        r = ${call};`);
        emit(`      } catch (e) {`);
        emit(
          `        r = new ${names.error}({ name: e instanceof Error ? e.name : typeof e, message: e instanceof Error ? e.message : String(e) });`,
        );
        emit(`      }`);
        emit(
          `      checkV(${JSON.stringify(plainKey)}, "result", ${desc}, r, "");`,
        );
        emit(`      return buildV(${desc}, r);`);
      } else if (result.kind === "scalar" && result.name === "bool") {
        emit(`      const r = ${call};`);
        emit(
          `      if (typeof r !== "boolean") throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a boolean`)});`,
        );
        emit("      return r ? 1 : 0;");
      } else if (result.kind === "scalar") {
        emit(`      return ${call};`);
      } else if (result.kind === "extern-handle") {
        // The host answers the door with the object; the module receives
        // its materialized handle (one table reference per crossing — the
        // drop walk's release pays it back). The refusal names the door
        // first, like every result refusal: the TypeError here means the
        // BINDING answered off-law, and the caller reads the door's name.
        const desc = JSON.stringify({
          n: result.name,
          s: result.size,
          t: result.tag,
          ns: result.ns,
          nsi: result.nsIndex,
          x: expectedOf(result),
        });
        const refusal = `${imp.module}.${imp.name}: the result must be ${expectedOf(result)}`;
        emit(`      const r = ${call};`);
        emit(
          `      if (r === null || r === undefined || (typeof r !== "object" && typeof r !== "function")) throw new TypeError(${JSON.stringify(refusal)});`,
        );
        emit(`      return __externHandleOut(r, ${desc});`);
      } else if (result.kind === "dynamic") {
        // The dynamic result: ANY value wraps — primitives
        // included — one fresh row per crossing, the drop walk's release
        // pays it back.
        const desc = JSON.stringify({ s: result.size, t: result.tag, ns: result.ns, nsi: result.nsIndex });
        emit(`      const r = ${call};`);
        emit(`      return __dynamicOut(r, ${desc});`);
      } else if (result.kind === "string") {
        emit(`      return __codec.storeString(${key}, ${call});`);
      } else {
        emit(
          `      return __codec.storeBytes(${key}, ${call}, ${JSON.stringify(result.kind)});`,
        );
      }
      emit("    },");
    }
    emit("  };");
  }
  const coreFields = importPairs
    .filter(([m]) => m === RHO_CORE_MODULE)
    .map(([, f]) => f);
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
    if (dynamic.shared === true) {
      // The shared flavor's zero-configuration leg: no core on the call,
      // the loader creates the default one — the runtime package's
      // createCore over the core.wasm its build ships, this call's
      // write/read riding along so a print a CORE helper formats lands on
      // the same sink the module's own writes do. One core instance (one
      // shared heap) per load; the explicit option below stays the
      // host-managed override, validated by the same path.
      emit("  let CORE = options.core;");
      emit("  if (CORE === undefined || CORE === null) {");
      emit("    CORE = await createCore({ write, read });");
      emit("  }");
    } else {
      emit("  const CORE = options.core;");
    }
    emit(`  if (CORE === null || typeof CORE !== "object") {`);
    emit(
      dynamic.shared === true
        ? `    throw new TypeError(${JSON.stringify("load: options.core, when given, must be the core instance's exports object this dynamic library loads against (spec/abi.md chapter 9)")});`
        : `    throw new TypeError(${JSON.stringify("load: options.core is required — the core instance's exports object this dynamic library loads against (spec/abi.md chapter 9)")});`,
    );
    emit("  }");
    emit(`  if (typeof CORE.${CORE_VERSION_EXPORT} !== "function") {`);
    emit(
      `    throw new TypeError(${JSON.stringify(`load: options.core carries no ${CORE_VERSION_EXPORT}() — whatever was offered is not a rho core instance`)});`,
    );
    emit("  }");
    emit(
      `  const __reported = BigInt.asUintN(64, CORE.${CORE_VERSION_EXPORT}());`,
    );
    emit(`  const __coreMajor = Number(__reported >> 32n);`);
    emit(`  const __coreMinor = Number(__reported & 0xffffffffn);`);
    emit(`  if (__coreMajor !== ${dynamic.coreMajor}) {`);
    emit(
      `    throw new TypeError(${JSON.stringify("load: core major mismatch — this module requires core major ")} + ${JSON.stringify(dynamic.coreMajor)} + ${JSON.stringify(", the core instance reports major ")} + __coreMajor + ${JSON.stringify(" (the runtime contract moved between the toolchains; rebuild the module and the core against one)")});`,
    );
    emit("  }");
    emit(`  if (__coreMinor < ${dynamic.coreMinor}) {`);
    emit(
      `    throw new TypeError(${JSON.stringify("load: core minor not met — this module requires core minor ")} + ${JSON.stringify(dynamic.coreMinor)} + ${JSON.stringify(", the core instance provides minor ")} + __coreMinor + ${JSON.stringify(" (the core is older than the module; update the core to at least this module's minor)")});`,
    );
    emit("  }");
    emit(`  const CORE_FIELDS = ${JSON.stringify(coreFields)};`);
    emit("  for (const f of CORE_FIELDS) {");
    emit(`    if (CORE[f] === undefined) {`);
    emit(
      `      throw new TypeError(${JSON.stringify("load: the core instance carries no '")} + f + ${JSON.stringify("' — this module's rho.core surface needs it (the offered core was built for a different surface)")});`,
    );
    emit("    }");
    emit("  }");
    emit(`  const HEAP_START = ${dynamic.heapStart};`);
    emit("  {");
    emit("    const need = Math.ceil(HEAP_START / 65536);");
    emit("    const have = CORE.memory.buffer.byteLength / 65536;");
    emit("    if (have < need) CORE.memory.grow(need - have);");
    emit(
      "    // The shared bump heap begins above this module's static data (both",
    );
    emit(
      "    // static pools sit below it, both read immortal by the range check).",
    );
    emit(
      "    // The move RAISES only: a module loading against a core that an",
    );
    emit(
      "    // earlier module already serves keeps the heap above everything",
    );
    emit(
      "    // allocated so far — the bump pointer never travels back over live",
    );
    emit(
      "    // allocations, so several modules compose against one core instance",
    );
    emit(
      "    // (each relocates its static pool to its own window and raises the",
    );
    emit("    // heap past it; the build refuses windows that overlap).");
    emit("    const __heapNow = CORE.g_heap_ptr.value;");
    emit("    if (HEAP_START > __heapNow) CORE.g_heap_ptr.value = HEAP_START;");
    emit("  }");
  }
  // WASI shims, exactly the declared subset, from the runtime's
  // wasiStreams: the fd_write/fd_read bodies (the iovec table, the result
  // pointer and every span checked inside linear memory before anything
  // moves, EBADF 8 on any lie, the count cell written only on success, the
  // streaming decode across iovecs and the short-read remainder) live
  // there once. proc_exit is matched in the loop only so the else branch
  // never demands it from options.imports — the shim itself is installed
  // after the loop (its throw is the run's end). The runtime's shims share
  // this glue's own view cache: `views: () => V()` defers to the cache
  // defined after instantiate, and a shim body only ever RUNS after that.
  if (hasWasiStreams || hasProcExit) {
    emit("  const __wasi = wasiStreams({ views: () => V(), write, read });");
  }
  emit("  const external = options.imports;");
  emit("  const imports = {};");
  // The threads build's shared memory (the module imports it under
  // `rho.memory` -- spec/abi.md chapter 6): created here from the import's
  // own limits, read off the module bytes at generation time and baked as
  // the two numbers. The branch below binds it unless the host handed its
  // OWN memory in options.imports (the object its worker pool's workers
  // already hold -- the caller wins, the way every provided group wins).
  // A `rho.memory` import with limits this walk cannot read as SHARED is
  // another producer's shape and refuses at generation, naming it.
  const memoryImportPair = importPairs.find(
    ([m, f]) => m === "rho" && f === "memory",
  );
  if (memoryImportPair !== undefined) {
    const sharedLimits = readSharedMemoryImport(wasm);
    if (sharedLimits === undefined) {
      throw new Error(
        "generateGlue: the module imports 'rho.memory' but its limits are not a shared memory's (initial + maximum + the shared flag) -- a threads build's import is the only shape this glue binds",
      );
    }
    emit(
      "  // The threads build's one shared memory: every instance and every",
    );
    emit("  // worker the host spawns instantiates against THIS object (a");
    emit("  // defined memory would give each instantiation its own buffer).");
    emit(
      "  const __rhoShared = new WebAssembly.Memory({ initial: " +
        String(sharedLimits.initial) +
        ", maximum: " +
        String(sharedLimits.maximum) +
        ", shared: true });",
    );
    emit("");
  }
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
    const envArgv0 = JSON.stringify(opts.moduleName);
    emit("  const ENC_ENV = new TextEncoder();");
    emit(
      '  const ON_NODE = typeof process !== "undefined" && process.versions?.node !== undefined;',
    );
    emit(
      `  const ENV_ARGS = (ON_NODE ? [${envArgv0}, ...process.argv.slice(2)] : ["program.rho"]).map((s) => ENC_ENV.encode(s));`,
    );
    emit(
      "  const ENV_PAIRS = (ON_NODE ? Object.entries(process.env) : []).map(([k, v]) => [ENC_ENV.encode(k), ENC_ENV.encode(v)]);",
    );
    emit("  const ENV_KEYS = ENV_PAIRS.map((p) => p[0]);");
    emit("  const ENV_VALS = ENV_PAIRS.map((p) => p[1]);");
    emit(
      "  const ENV_BYTE = (entry, j) => (Number.isInteger(j) && j >= 0 && j < entry.length ? entry[j] : -1);",
    );
    emit(
      "  const ENV_LEN = (list, i) => (Number.isInteger(i) && i >= 0 && i < list.length ? list[i].length : -1);",
    );
    emit("  const ENV_FNS = {");
    emit("    envArgCount: () => ENV_ARGS.length,");
    emit("    envArgLen: (i) => ENV_LEN(ENV_ARGS, i),");
    emit(
      "    envArgByte: (i, j) => (Number.isInteger(i) && i >= 0 && i < ENV_ARGS.length ? ENV_BYTE(ENV_ARGS[i], j) : -1),",
    );
    emit("    envPairCount: () => ENV_PAIRS.length,");
    emit("    envKeyLen: (i) => ENV_LEN(ENV_KEYS, i),");
    emit("    envValLen: (i) => ENV_LEN(ENV_VALS, i),");
    emit(
      "    envKeyByte: (i, j) => (Number.isInteger(i) && i >= 0 && i < ENV_KEYS.length ? ENV_BYTE(ENV_KEYS[i], j) : -1),",
    );
    emit(
      "    envValByte: (i, j) => (Number.isInteger(i) && i >= 0 && i < ENV_VALS.length ? ENV_BYTE(ENV_VALS[i], j) : -1),",
    );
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
  // The extern-handle machinery: one row when any signature
  // carries the kind — the host table (id -> { obj, count }), the two
  // crossing helpers (materialize on the way in, resolve on the way out),
  // and the release the module's `rho.js_release` import lands on. The id
  // space is this instance's own (a monotonic counter): a stale id can
  // never alias a fresh row, and the count the release answers is the pin.
  const hasExternHandles =
    abi.imports.some(
      (imp) =>
        imp.params.some((p) => p.kind === "extern-handle") ||
        imp.result?.kind === "extern-handle",
    ) ||
    abi.exports.some(
      (e) =>
        e.kind === "fn" &&
        (e.params.some((p) => p.kind === "extern-handle") ||
          e.result?.kind === "extern-handle"),
    );
  // The dynamic kind shares the same machinery — the object
  // table, the release door — plus its own materialization helper (any
  // value wraps, primitives included).
  const hasDynamic =
    abi.imports.some((imp) => imp.params.some((p) => p.kind === "dynamic") || imp.result?.kind === "dynamic") ||
    abi.exports.some((e) => e.kind === "fn" && (e.params.some((p) => p.kind === "dynamic") || e.result?.kind === "dynamic"));
  if (hasProcImports) {
    emit("  let PROC_CANCELLED = false;");
    emit("  const PROC_FNS = {");
    emit(
      "    procExitHost: (code) => { throw new RhoExit((code & 255) | 0); },",
    );
    emit("    cancelPoll: () => (PROC_CANCELLED ? 1 : 0),");
    emit("    armInterrupt: () => {");
    emit(
      `      const refused = new Error(${JSON.stringify(INTERRUPT_REFUSAL_MESSAGE)});`,
    );
    emit('      refused.name = "RhoRefused";');
    emit("      throw refused;");
    emit("    },");
    emit("  };");
    emit("");
  }
  if (hasExternHandles || hasDynamic) {
    emit(
      "  // The extern-handle door's shell allocator: the module exports it for",
    );
    emit("  // every object-shaped boundary (the exportsurface law), so a");
    emit(
      "  // signature carrying one can always name it. Lazy — M exists after",
    );
    emit("  // the instantiate, the first call is a crossing.");
    emit("  const __ALLOC_OBJ = (s, t) => M.rho_abi_alloc_obj(s, t);");
    emit(
      "  // The host object table: one entry per crossing-in, the",
    );
    emit("  // count mirroring the module-side references exactly (one per");
    emit(
      "  // materialization, one per drop). A host GC sees the object exactly",
    );
    emit("  // as long as rho does.");
    emit("  const __externHandles = new Map();");
    emit("  let __nextExternHandleId = 1;");
    emit("  const __externHandleOut = (obj, d) => {");
    emit(
      '    if (obj === null || obj === undefined || (typeof obj !== "object" && typeof obj !== "function")) {',
    );
    emit("      throw new TypeError(`the handle value must be ${d.x}`);");
    emit("    }");
    emit("    let id = 0;");
    emit(
      "    for (const [k, row] of __externHandles) { if (row.obj === obj) { id = k; break; } }",
    );
    emit(
      "    if (id === 0) { id = __nextExternHandleId++; __externHandles.set(id, { obj, count: 0 }); }",
    );
    emit("    const row = __externHandles.get(id);");
    emit("    row.count += 1;");
    emit("    const ptr = __ALLOC_OBJ(d.s, d.t);");
    emit("    const v = V();");
    emit("    v.view.setUint32(ptr + 12, d.nsi, true);");
    emit("    v.view.setInt32(ptr + 16, id, true);");
    emit("    return ptr;");
    emit("  };");
    emit("  const __externHandleIn = (ptr, d) => {");
    emit("    const { view } = V();");
    emit("    const id = view.getInt32(ptr + 16, true);");
    emit("    const row = __externHandles.get(id);");
    emit("    if (row === undefined) {");
    emit(
      "      throw new Error(`the module handed back an unknown ${d.n} handle (id ${id}) — the host table has no such entry`);",
    );
    emit("    }");
    emit("    return row.obj;");
    emit("  };");
    emit("  const __externHandleRelease = (id) => {");
    emit("    const row = __externHandles.get(id);");
    emit("    if (row === undefined) return __externHandles.size;");
    emit("    row.count -= 1;");
    emit("    if (row.count <= 0) __externHandles.delete(id);");
    emit("    return __externHandles.size;");
    emit("  };");
    if (hasDynamic) {
      emit("  // The dynamic materialization: ANY JavaScript value wraps");
      emit("  // — a fresh table row per crossing (primitives included, so a");
      emit("  // dynamic can carry a number, a string, even undefined), the same");
      emit("  // [RC][ns][id] shell the extern handles ride, the same release.");
      emit("  const __dynamicOut = (obj, d) => {");
      emit("    let id = 0;");
      emit("    for (const [k, row] of __externHandles) { if (row.obj === obj) { id = k; break; } }");
      emit("    if (id === 0) { id = __nextExternHandleId++; __externHandles.set(id, { obj, count: 0 }); }");
      emit("    const row = __externHandles.get(id);");
      emit("    row.count += 1;");
      emit("    const ptr = __ALLOC_OBJ(d.s, d.t);");
      emit("    const v = V();");
      emit("    v.view.setUint32(ptr + 12, d.nsi, true);");
      emit("    v.view.setInt32(ptr + 16, id, true);");
      emit("    return ptr;");
      emit("  };");
    }
    emit("");
  }
  // The dynamic bridge: the synthesized `dynamic.*` doors are
  // the RUNTIME's own surface, never a user binding — the glue implements
  // each door over the section's own row (the parameters decode exactly
  // like any import's: the receiver and the dynamic values resolve through
  // the object table, the rich values through the codec and the shape
  // records), operates on the host value the row names, and answers in the
  // row's own result shape.
  const dynamicDoorRows = abi.imports.filter((imp) => imp.module === "rho_extern_js" && imp.name.startsWith("dynamic."));
  if (dynamicDoorRows.some((imp) => imp.name === "dynamic.json")) {
    emit("  // The JSON door's spelling law: the runtime's own function, bound once.");
    emit("  const __dynamicJson = dynamicJsonOf;");
    emit("");
  }
  if (dynamicDoorRows.length > 0) {
    emit("  const DYNAMIC_BRIDGE = {");
    for (const imp of dynamicDoorRows) {
      const key = JSON.stringify(`${imp.module}.${imp.name}`);
      const rawIndexOf: number[] = [];
      let rawCount = 0;
      for (const param of imp.params) {
        rawIndexOf.push(rawCount);
        rawCount += param.kind === "fn" ? 2 : 1;
      }
      const args = Array.from({ length: rawCount }, (_, i) => `arg${i}`).join(", ");
      emit(`    ${key}: (${args}) => {`);
      const door = imp.name;
      const plainKey = JSON.stringify(`${imp.module}.${imp.name}`);
      const callArgs: string[] = [];
      imp.params.forEach((param, i) => {
        const arg = `arg${rawIndexOf[i]}`;
        if (param.kind === "dynamic") {
          emit(`      const t${i} = __externHandleIn(${arg}, ${JSON.stringify({ n: "dynamic", x: "a dynamic (any JavaScript value held opaque)" })});`);
          callArgs.push(`t${i}`);
          return;
        }
        if (param.kind === "extern-handle") {
          const desc = JSON.stringify({ n: param.name, x: expectedOf(param) });
          emit(`      const t${i} = __externHandleIn(${arg}, ${desc});`);
          callArgs.push(`t${i}`);
          return;
        }
        if (param.kind === "scalar") {
          // The scalar binds its own t-name like every rich decode: the
          // set arm writes t0[t1] = t2 positionally, and a value left as a
          // raw argument reference would read undefined there (the door
          // arms name their slots, never the raw argument list).
          emit(param.name === "bool" ? `      const t${i} = (${arg} !== 0);` : `      const t${i} = ${arg};`);
          callArgs.push(`t${i}`);
          return;
        }
        if (param.kind === "string") {
          emit(`      const t${i} = __codec.readString(${plainKey}, ${arg});`);
          callArgs.push(`t${i}`);
          return;
        }
        // The rich rho values cross OUT as values the host KEEPS: a set
        // stores them into the host object and a call hands them to a
        // method that may hold them past the call, so module memory never
        // backs them — the keepable-value law. Bytes and the typed scalar
        // arrays answer fresh copies (the deep-copy law's flavors); the
        // composites ride readObj's element-by-element copy below; a string
        // is its own immutable JS value. A borrow here would back the
        // stored value with blocks the module frees and reuses — the host
        // would read freed bytes as data, silently.
        if (param.kind === "bytes" || param.kind === "array-byte") {
          emit(`      const t${i} = __codec.readBytes(${plainKey}, ${arg}, "copy");`);
          callArgs.push(`t${i}`);
          return;
        }
        if (isArrayValue(param)) {
          emit(`      const t${i} = __codec.readArray(${JSON.stringify(param.kind)}, ${arg}, "copy");`);
          callArgs.push(`t${i}`);
          return;
        }
        const desc = importCompositeInfo.get(`${imp.module}.${imp.name}`)?.params[i];
        emit(`      const t${i} = readObj(${desc}, ${arg});`);
        callArgs.push(`t${i}`);
      });
      if (door === "dynamic.get") {
        emit(`      return __dynamicOut(t0[t1], ${dynamicOutDesc(imp.result)});`);
      } else if (door === "dynamic.index") {
        emit(`      return __dynamicOut(t0[arg1], ${dynamicOutDesc(imp.result)});`);
      } else if (door === "dynamic.has") {
        emit(`      return t0 !== null && t0 !== undefined && Reflect.has(Object(t0), t1) ? 1 : 0;`);
      } else if (door.startsWith("dynamic.set.")) {
        emit(`      t0[t1] = t2;`);
      } else if (door.startsWith("dynamic.call.")) {
        emit(`      return __dynamicOut(dynCall(t0, t1, [${callArgs.slice(2).join(", ")}]), ${dynamicOutDesc(imp.result)});`);
      } else if (door === "dynamic.json") {
        // The JSON form: the runtime's spelling law — stringify's own face
        // where it produces a string, the bounded typeof form where it
        // declines (a function, a symbol, undefined at the top: no source
        // text, no host detail beyond the four letters), the cycle's own
        // TypeError propagating uncaptured.
        emit(`      return __codec.storeString(${plainKey}, __dynamicJson(t0));`);
      } else if (door === "dynamic.iter") {
        // The streaming walk's entry: the value's own [Symbol.iterator]
        // bound, wrapped as a fresh dynamic row (a module object the drop
        // walk releases). A value with no iterator is the named refusal —
        // the same voice `call`'s missing method carries.
        emit(`      const it = dynamicIteratorOf(t0);`);
        emit(
          `      if (it === null) throw new TypeError("dynamic.iter: the value carries no iterator (no [Symbol.iterator])");`,
        );
        emit(`      return __dynamicOut(it, ${dynamicOutDesc(imp.result)});`);
      } else if (door === "dynamic.next") {
        // One protocol step, wrapped as the { value, done } object a fresh
        // dynamic names — the loop reads done through the doneOf door and
        // the element through get(n, "value"), one discipline for the
        // object table, the codec and the drop walk.
        emit(`      const step = dynamicNextOf(t0);`);
        emit(`      return __dynamicOut({ value: step.value, done: step.done }, ${dynamicOutDesc(imp.result)});`);
      } else if (door === "dynamic.doneOf") {
        // The step's done flag, the protocol's own truthiness (the bridge
        // wrapped it as a boolean at next() time).
        emit(`      return t0 !== null && t0 !== undefined && t0.done ? 1 : 0;`);
      } else if (door.startsWith("dynamic.as.")) {
        // The leaf conversion (the `as?` cast's door): the host value
        // validates as the row's Ok leaf through the walk's check, and the
        // mismatch builds the Err arm through the same walk — the throws
        // cell's law this row spells: the caught TypeError's two facts
        // (constructor name, message text) cross as the JsError, never the
        // exception itself, and the module owns the whole Result tree from
        // the return on. Nothing allocates before the check runs (the
        // boundary's reading law 1): a wrong-shaped value builds nothing
        // but the Err arm's two strings.
        const rdesc = importCompositeInfo.get(`${imp.module}.${imp.name}`)?.result?.name;
        if (rdesc === undefined) {
          throw new Error(`glue generation: the ${door} row names no result descriptor`);
        }
        emit(`      let r;`);
        emit(`      try {`);
        emit(`        checkV(${plainKey}, "value", ${rdesc}.ok, t0, "");`);
        emit(`        r = t0;`);
        emit(`      } catch (e) {`);
        emit(
          `        r = new ${names.error}({ name: e instanceof Error ? e.name : typeof e, message: e instanceof Error ? e.message : String(e) });`,
        );
        emit(`      }`);
        emit(`      return buildV(${rdesc}, r);`);
      } else {
        emit(`      return undefined;`);
      }
      emit("    },");
    }
    emit("  };");
    emit("  const dynCall = (obj, name, args) => {");
    emit("    const f = obj[name];");
    emit('    if (typeof f !== "function") {');
    emit('      throw new TypeError("dynamic.call: the value carries no method named \'" + name + "\' (typeof " + typeof f + ")");');
    emit("    }");
    emit("    return f.apply(obj, args);");
    emit("  };");
    emit("");
  }
  emit("  for (const [module, field] of IMPORTS) {");
  if (dynamic !== undefined) {
    emit(
      `    if (module === ${JSON.stringify(RHO_CORE_MODULE)}) { imports[module] = CORE; continue; }`,
    );
  }
  emit(
    '    if (module === "wasi_snapshot_preview1" && (field === "fd_write" || field === "fd_read" || field === "proc_exit")) {',
  );
  emit("      imports[module] = imports[module] ?? {};");
  if (wasiFields.has("fd_write")) {
    emit("      imports.wasi_snapshot_preview1.fd_write = __wasi.fd_write;");
  }
  if (wasiFields.has("fd_read")) {
    emit("      imports.wasi_snapshot_preview1.fd_read = __wasi.fd_read;");
  }
  emit('    } else if (module === "rho" && field === "oom") {');
  // The hook receives the refused byte count and the allocation site — the
  // same two facts the trap-mode record carries — and the runtime's RhoOOM
  // carries both, so a host that compiled the source can resolve `site` to
  // file:line:col. A debug carry also renders the located message here, the
  // way __TRAP renders a record's; a release glue carries the raw offset
  // alone. The __LOC reference sits inside a closure the module only runs
  // after load() finished, so its later const declaration is live by then.
  if (opts?.debug !== undefined) {
    emit(
      "      imports.rho = { oom: (bytes, site) => { throw new RhoOOM(bytes, site, site > 0 ? __LOC(site) : undefined); } };",
    );
  } else {
    emit(
      "      imports.rho = { oom: (bytes, site) => { throw new RhoOOM(bytes, site); } };",
    );
  }
  // The threads build's shared memory (the generation-time `__rhoShared`
  // above): the host's own wins -- the object its pool's workers already
  // hold. The branch chains unconditionally after the oom branch, so a
  // threads module without env or process imports still binds it.
  if (memoryImportPair !== undefined) {
    emit('    } else if (module === "rho" && field === "memory") {');
    emit("      imports.rho = imports.rho ?? {};");
    emit("      const providedMemory = external?.rho?.memory;");
    emit(
      "      imports.rho.memory = providedMemory !== undefined ? providedMemory : __rhoShared;",
    );
  }
  if (asyncExportRows.size > 0) {
    // The exported async fns' done imports: the machine's completion turns
    // land here on the module's own turn. The settle handler walks the
    // pending map the watch helper fills — a ticket naming nothing is the
    // miss law (a stale or doubled settle no-ops, claiming nothing).
    emit(
      '    } else if (module === "env" && field.startsWith("rho_async_done$")) {',
    );
    emit("      imports.env = imports.env ?? {};");
    emit(
      "      imports.env[field] = (ordinal, ticket, ok, value) => { __rhoAsyncDone(ordinal, ticket, ok, value); };",
    );
  }
  if (hasEnvImports) {
    emit('    } else if (module === "rho_env") {');
    emit("      imports.rho_env = imports.rho_env ?? {};");
    emit("      const providedGroup = external?.rho_env;");
    emit('      const wrap = WRAP["rho_env." + field];');
    emit("      if (providedGroup !== undefined) {");
    emit(
      "        // The host's table replaces the built-in group wholesale: a field",
    );
    emit(
      "        // it does not carry is the loud refusal, the shape an unbound",
    );
    emit("        // extern gets anywhere else.");
    emit('        if (typeof providedGroup[field] !== "function") {');
    emit(
      '          throw new TypeError(`load: this module imports "rho_env.${field}" — supply it via options.imports`);',
    );
    emit("        }");
    emit(
      "        imports.rho_env[field] = wrap !== undefined ? wrap(providedGroup[field]) : providedGroup[field];",
    );
    emit("      } else {");
    emit(
      "        // The after-dot law the other hosts apply to a std unit's qualified",
    );
    emit(
      "        // extern: `env.envArgCount` binds the group's `envArgCount`. The",
    );
    emit(
      "        // hasOwn guard keeps a field like `constructor` from answering an",
    );
    emit("        // inherited member instead of the loud refusal.");
    emit(
      '        const plain = field.includes(".") ? field.slice(field.lastIndexOf(".") + 1) : field;',
    );
    emit(
      "        const fallback = Object.hasOwn(ENV_FNS, plain) ? ENV_FNS[plain] : undefined;",
    );
    emit("        if (fallback === undefined) {");
    emit(
      '          throw new TypeError(`load: this module imports "rho_env.${field}" — supply it via options.imports`);',
    );
    emit("        }");
    emit("        imports.rho_env[field] = fallback;");
    emit("      }");
  }
  if (hasProcImports) {
    emit('    } else if (module === "rho_process") {');
    emit("      imports.rho_process = imports.rho_process ?? {};");
    emit("      const providedGroup = external?.rho_process;");
    emit("      if (providedGroup !== undefined) {");
    emit(
      "        // The host's table replaces the built-in group wholesale: a field",
    );
    emit(
      "        // it does not carry is the loud refusal, the shape an unbound",
    );
    emit("        // extern gets anywhere else.");
    emit('        if (typeof providedGroup[field] !== "function") {');
    emit(
      '          throw new TypeError(`load: this module imports "rho_process.${field}" — supply it via options.imports`);',
    );
    emit("        }");
    emit("        imports.rho_process[field] = providedGroup[field];");
    emit("      } else {");
    emit(
      "        // The after-dot law: `process.cancelPoll` binds the group's",
    );
    emit(
      "        // `cancelPoll`. The hasOwn guard keeps a field like `constructor`",
    );
    emit(
      "        // from answering an inherited member instead of the loud refusal.",
    );
    emit(
      '        const plain = field.includes(".") ? field.slice(field.lastIndexOf(".") + 1) : field;',
    );
    emit(
      "        const fallback = Object.hasOwn(PROC_FNS, plain) ? PROC_FNS[plain] : undefined;",
    );
    emit("        if (fallback === undefined) {");
    emit(
      '          throw new TypeError(`load: this module imports "rho_process.${field}" — supply it via options.imports`);',
    );
    emit("        }");
    emit("        imports.rho_process[field] = fallback;");
    emit("      }");
  }
  if (hasExternHandles || hasDynamic) {
    emit('    } else if (module === "rho" && field === "js_release") {');
    emit(
      "      // The handles' release door: the drop walk's branch",
    );
    emit(
      "      // answers it with the dying handle's id — the entry's module-side",
    );
    emit(
      "      // count decrements, at zero the host drops its strong reference",
    );
    emit(
      "      // (a later GC collects the object), and the answer is the table's",
    );
    emit(
      "      // live entries. An unknown id answers the count unchanged: the",
    );
    emit("      // release is idempotent, exactly like the closure door's.");
    emit("      imports.rho = imports.rho ?? {};");
    emit("      imports.rho.js_release = __externHandleRelease;");
    emit("      continue;");
  }
  if (dynamicDoorRows.length > 0) {
    emit("    } else if (module === \"rho_extern_js\" && field.startsWith(\"dynamic.\")) {");
    emit("      // The dynamic bridge: the runtime's own doors — the");
    emit("      // generated implementations above, never a user binding.");
    emit("      imports[module] = imports[module] ?? {};");
    emit("      imports[module][field] = DYNAMIC_BRIDGE[module + \".\" + field];");
    emit("      continue;");
  }
  emit("    } else {");
  emit(
    "      // std's system-service groups carry defaults in the runtime: a library",
  );
  emit(
    "      // using std/clock, std/securerandom or std/log loads with no shim —",
  );
  emit("      // and an options.imports entry for the same pair overrides it.");
  emit(
    "      const provided = external?.[module]?.[field] ?? defaultBinding(module, field);",
  );
  emit('      if (typeof provided !== "function") {');
  emit(
    `        throw new TypeError(\`load: this module imports "\${module}.\${field}" — supply it via options.imports\`);`,
  );
  emit("      }");
  emit("      imports[module] = imports[module] ?? {};");
  emit('      const wrap = WRAP[module + "." + field];');
  emit(
    "      imports[module][field] = wrap !== undefined ? wrap(provided) : provided;",
  );
  emit("    }");
  emit("  }");
  emit("");

  // proc_exit ends the run the way WASI does: the throw is the run's end
  // (the runtime's RhoExit, the class a consumer can `instanceof`). The
  // process surface's exit (std/process through rho_process) throws the
  // same shape, so the gate is emitted for a module that declares either —
  // a library build imports no proc_exit of its own.
  if (wasiFields.has("proc_exit") || hasProcImports) {
    emit(
      "  imports.wasi_snapshot_preview1 = imports.wasi_snapshot_preview1 ?? {};",
    );
    emit(
      "  imports.wasi_snapshot_preview1.proc_exit = (code) => { throw new RhoExit(code); };",
    );
    emit("");
  }

  // The feature probes: the module's rho_abi section names the wasm
  // feature tiers its code needs, spelled into this glue at build time.
  // Each probe module below validates only on an engine that implements
  // its feature, so a missing tier refuses here — BY NAME, before any
  // real module bytes are compiled. A recorded name with no probe (a tier
  // whose proposal is import-shaped) passes through: the engine answers at
  // instantiate, where its builtin resolves or the missing import names
  // itself. The refusal carries the runtime's RhoFeatureUnsupported, so a
  // host can catch it by class.
  if (abi.features.length > 0) {
    emit("  const __rhoMissingFeatures = [];");
    for (const feature of abi.features) {
      const probe = wasmFeatureProbe(feature);
      if (probe === undefined) {
        emit(
          `  // '${feature}' records the build's declared run target; no validate probe exists for it yet.`,
        );
        continue;
      }
      const bytes = [...probe]
        .map((b) => "0x" + b.toString(16).padStart(2, "0"))
        .join(", ");
      emit(
        `  if (!WebAssembly.validate(new Uint8Array([${bytes}]))) __rhoMissingFeatures.push("${feature}");`,
      );
    }
    emit(
      "  if (__rhoMissingFeatures.length > 0) throw new RhoFeatureUnsupported(__rhoMissingFeatures);",
    );
    emit("");
  }
  // The module-glue pair law (spec/abi.md's versioning chapter): this glue
  // was generated from a module whose section carries the ABI identity
  // pair M.N in its 8-byte prologue, and every wrapper below bakes that
  // grammar's layout in (the type pool's node shapes, the section's own
  // recorded offsets). The gate rides the runtime's instantiateModule: a
  // module whose prologue names another abiMajor — or that carries no
  // section at all — is refused with RhoAbiMismatch before any wrapper can
  // misread a foreign layout, whatever shape the source arrived in (bytes
  // gated off the bytes, a compiled Module off its own custom section, a
  // streamed fetch off the module the engine answers). A higher abiMinor
  // loads: its unknown clear-bit records never reach this glue's wrappers.
  if (hasWorkerExports) {
    // The worker runner posts the COMPILED module (structured-cloneable, no
    // recompile in the worker), so load compiles explicitly here and hands
    // the module object to both the instantiate and the runner.
    emit(
      "  const __rhoCompiled = source instanceof WebAssembly.Module ? source : compileRhoModule(source);",
    );
    emit("  source = __rhoCompiled;");
    emit("");
  }
  emit(
    `  const instance = await instantiateModule(source, imports, { requiredAbi: { major: ${abi.abiVersion.major}, minor: ${abi.abiVersion.minor} } });`,
  );
  emit("  const M = instance.exports;");
  emit("  const MEM = M.memory;");
  emit(
    "  // Views over linear memory, rebuilt whenever a grow replaced the buffer —",
  );
  emit(
    "  // checked by identity AND byte length, because the grow detaches the old",
  );
  emit(
    "  // ArrayBuffer whose detached length reads 0. The cache is the runtime's.",
  );
  emit("  const V = makeViews(MEM);");
  if (asyncExportRows.size > 0) {
    // The exported async fns' Promise face: the watch helper allocates the
    // ticket, registers the pending settle, and calls the module's
    // `rho_async_watch$<ordinal>` plumbing export; the done handler settles
    // the Promise on the machine's completion turn. The answer word's kind
    // rides each export's own boundary signature (the checker's Promise
    // face set: the scalars, string, unit). A string answer crosses as a
    // heap pointer the HOST owns — decoded, then released through the
    // module's allocator — the same law the sync string result keeps.
    emit("  const __rhoPendingDone = new Map();");
    emit("  let __rhoAsyncTicket = 1;");
    emit("  const __rhoAsyncWatch = (ordinal, frame, kind) => {");
    emit("    const ticket = __rhoAsyncTicket++;");
    emit(
      "    const promise = new Promise((resolve, reject) => { __rhoPendingDone.set(ticket, { resolve, reject, kind }); });",
    );
    emit('    M["rho_async_watch$" + ordinal](frame, ticket);');
    emit("    return promise;");
    emit("  };");
    emit("  const __rhoAsyncDone = (ordinal, ticket, ok, value) => {");
    emit("    const pending = __rhoPendingDone.get(ticket);");
    emit("    if (pending === undefined) return;");
    emit("    __rhoPendingDone.delete(ticket);");
    emit("    if (ok !== 1) {");
    emit(
      `      pending.reject(new Error("rho async: the machine completed without an answer (ok=" + ok + ")"));`,
    );
    emit("      return;");
    emit("    }");
    emit(
      '    if (pending.kind === "unit") { pending.resolve(undefined); return; }',
    );
    emit(
      '    if (pending.kind === "bool") { pending.resolve(value !== 0); return; }',
    );
    emit('    if (pending.kind === "char") {');
    emit(
      '      pending.resolve(value >= 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : "\\uFFFD");',
    );
    emit("      return;");
    emit("    }");
    emit('    if (pending.kind === "string") {');
    emit("      const { view: rv, bytes: rb, size: rs } = V();");
    emit("      const len = rv.getUint32(value + 12, true);");
    emit(
      `      if (value + 24 + len > rs) throw new Error("rho async: the returned string object at " + value + " names a payload outside the module's memory (" + len + " bytes past " + (value + 24) + ", memory " + rs + ")");`,
    );
    emit(
      "      const text = new TextDecoder().decode(rb.subarray(value + 24, value + 24 + len));",
    );
    emit("      M.rho_abi_free(value);");
    emit("      pending.resolve(text);");
    emit("      return;");
    emit("    }");
    emit("    pending.resolve(value);");
    emit("  };");
    emit("");
  }
  if (hasWorkerExports) {
    emit(
      "  // The worker runner (`#[export(worker)]`): one worker instance of this",
    );
    emit(
      "  // module, spawned lazily at the first worker-marked call; every such",
    );
    emit(
      "  // call serializes through it (the module's globals are one heap). The",
    );
    emit(
      "  // runner imports THIS glue module at its own URL and loads it with the",
    );
    emit("  // worker flag set — the in-worker bindings run the FULL wrapper");
    emit(
      "  // machinery locally (validation, conversion, the trap rendering),",
    );
    emit("  // never delegating again: one worker per glue, no regress.");
    emit("  const __rhoInWorker = options.worker === true;");
    emit("  let __rhoWorker;");
    emit(`  const __workerCall = (name, args) => {`);
    emit(
      `    __rhoWorker ??= spawnRhoGlueWorker(import.meta.url, { loadName: ${JSON.stringify(names.load)}, module: __rhoCompiled });`,
    );
    emit(`    return __rhoWorker.call(name, args);`);
    emit(`  };`);
    emit("");
  }
  // The OPTIONAL externs: each contributes no wasm import — the
  // glue writes every pair the host provided into the module's exported
  // `rho_optional` table at its recorded slot, wrapped exactly like a
  // required extern's (the WRAP table's rows include them). A JS function
  // is not itself a funcref — the engines accept only WASM function
  // objects in a table — so each binding crosses the runtime's bridge
  // (the minimal module whose export forwards to the callable) first. A
  // pair nothing covers leaves its slot null: the call site's own guard
  // traps there with the record naming the extern, and the rho program's
  // `externBound(ns, name)` reads the same table to take its fallback.
  const optionalImports = abi.imports.filter(
    (imp) => imp.optional !== undefined,
  );
  if (optionalImports.length > 0) {
    emit("  const OPTBIND = [");
    for (const imp of optionalImports) {
      const params = imp.params.map(
        (p) =>
          `bridgeValType(${p.kind === "scalar" ? JSON.stringify(p.name ?? "i32") : "undefined"}, ${JSON.stringify(p.kind)})`,
      );
      const results =
        imp.result !== undefined
          ? [
              `bridgeValType(${imp.result.kind === "scalar" ? JSON.stringify(imp.result.name ?? "i32") : "undefined"}, ${JSON.stringify(imp.result.kind)})`,
            ]
          : [];
      emit(
        `    [${imp.optional!.slot}, ${JSON.stringify(imp.module)}, ${JSON.stringify(imp.name)}, [${params.join(", ")}], [${results.join(", ")}]],`,
      );
    }
    emit("  ];");
    emit(`  const OPT = M[${JSON.stringify(OPTIONAL_TABLE_EXPORT)}];`);
    emit("  if (OPT instanceof WebAssembly.Table) {");
    emit("    for (const [slot, mod, field, P, R] of OPTBIND) {");
    emit(
      "      const provided = external?.[mod]?.[field] ?? defaultBinding(mod, field);",
    );
    emit('      if (typeof provided !== "function") continue;');
    emit('      const wrap = WRAP[mod + "." + field];');
    emit(
      "      OPT.set(slot, wasmBridgeFunction(P, R, wrap !== undefined ? wrap(provided) : provided));",
    );
    emit("    }");
    emit("  }");
  }

  // The debug carry: the trap record and the shadow call stack,
  // rendered the way `rho run` prints them, located against the compile's
  // own source table. Emitted only for a build with the debug instruments
  // on; a release glue carries none of it.
  const debugCarry = opts?.debug;
  if (debugCarry !== undefined) {
    emit(
      "  // The debug build's runtime rendering: the compile's source table, the",
    );
    emit(
      "  // trap record's own text, and the shadow call stack under a runtime",
    );
    emit(
      "  // error — the same words 'rho run' prints, located file:line:col.",
    );
    emit(`  const __MODS = [`);
    for (const mod of debugCarry.modules) {
      emit(
        `    { n: ${JSON.stringify(mod.name)}, b: ${mod.base}, l: [${mod.lines.join(", ")}] },`,
      );
    }
    emit(`  ];`);
    emit(
      `  const __DEC = new TextDecoder(); // non-fatal: invalid UTF-8 reads as U+FFFD`,
    );
    emit(`  const __LOC = (offset) => {`);
    emit(`    let lo = 1, hi = __MODS.length - 1, mod = __MODS[0];`);
    emit(
      `    while (lo <= hi) { const mid = (lo + hi) >> 1; if (__MODS[mid].b <= offset) { mod = __MODS[mid]; lo = mid + 1; } else { hi = mid - 1; } }`,
    );
    emit(`    const local = offset - mod.b;`);
    emit(`    if (local < 0) return undefined;`);
    emit(`    let a = 1, z = mod.l.length - 1, line = 0;`);
    emit(
      `    while (a <= z) { const mid = (a + z) >> 1; if (mod.l[mid] <= local) { line = mid; a = mid + 1; } else { z = mid - 1; } }`,
    );
    emit(
      `    return mod.n + ":" + (line + 1) + ":" + (local - mod.l[line] + 1);`,
    );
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
    emit(
      `      case ${TRAP_KIND_INDEX_OOB}: what = "index " + index + " out of bounds (length " + length + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_OOM}: what = "out of memory (" + index + " bytes)"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_DIV_FAULT}: what = "integer division fault (divisor " + index + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_INT_OVERFLOW}: what = "integer overflow"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_STACK}: what = "stack budget exceeded (used " + length + " of " + index + " bytes)"; break;`,
    );
    emit(`      case ${TRAP_KIND_ASSERT}: {`);
    emit(`        const p = view.getUint32(${TRAP_RECORD_ADDR} + 16, true);`);
    emit(`        const l = view.getUint32(${TRAP_RECORD_ADDR} + 20, true);`);
    emit(
      `        const msg = p > 0 && l > 0 ? __DEC.decode(V().bytes.subarray(p, p + l)) : undefined;`,
    );
    emit(
      `        what = "assertion failed: " + (msg ?? "<unreadable message>");`,
    );
    emit(`        break;`);
    emit(`      }`);
    emit(`      case ${TRAP_KIND_RESULT_ERR}: {`);
    emit(`        const p = index;`);
    emit(`        let payload;`);
    emit(
      `        if (p > 0) { const { view: rv, bytes: rb } = V(); const len = rv.getUint32(p + 12, true); if (len > 0 && p + 24 + len <= rb.length) payload = __DEC.decode(rb.subarray(p + 24, p + 24 + len)); }`,
    );
    emit(
      `        what = payload !== undefined ? "main returned Err('" + payload + "')" : "main returned Err";`,
    );
    emit(`        break;`);
    emit(`      }`);
    emit(
      `      case ${TRAP_KIND_OPTION_NONE}: what = "unwrap on None"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_NEG_LEN}: what = "negative length (count " + index + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_MAP_MUTATED}: what = "map changed during iteration"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_BOUNDARY_SPAN}: what = "invalid boundary span (start " + (index >>> 0) + ", length " + (length >>> 0) + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_INVARIANT}: what = "library invariant failed (" + index + ", " + length + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_UNSUPPORTED_SHAPE}: what = "unsupported shape (axis " + index + ": " + length + " vs " + offset + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_BUFFER_CHANGED}: what = "buffer changed under a callback (expected " + index + ", found " + length + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_DENSE_INDEX_OOB}: what = "dense index " + index + " out of range (length " + length + ", axis " + (offset & 0xffff) + ", rank " + (offset >>> 16) + ")"; break;`,
    );
    emit(`      case ${TRAP_KIND_EXTERN_BOUND}: {`);
    emit(
      `        // An optional extern's unbound-call guard: the record's message`,
    );
    emit(
      `        // words carry the declaration's pool literal naming the extern.`,
    );
    emit(`        const p = view.getUint32(${TRAP_RECORD_ADDR} + 16, true);`);
    emit(`        const l = view.getUint32(${TRAP_RECORD_ADDR} + 20, true);`);
    emit(
      `        const msg = p > 0 && l > 0 ? __DEC.decode(V().bytes.subarray(p, p + l)) : undefined;`,
    );
    emit(`        what = msg ?? "unbound optional extern";`);
    emit(`        break;`);
    emit(`      }`);
    emit(`      default: what = "runtime failure (kind " + kind + ")"; break;`);
    emit(`    }`);
    emit(
      `    // The LIBRARY kinds (14-17) spend all three operand words, so their trap site rides the record's message-pointer word.`,
    );
    emit(
      `    const site = kind >= ${TRAP_KIND_LIBRARY_BASE} ? view.getUint32(${TRAP_RECORD_ADDR} + 16, true) : offset;`,
    );
    emit(`    const at = site > 0 ? __LOC(site) : undefined;`);
    emit(`    return { text: what, at };`);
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
    emit(
      `      const name = ptr > 0 && len > 0 ? __DEC.decode(bytes.subarray(ptr, ptr + len)) : "?";`,
    );
    emit(`      const at = off > 0 ? __LOC(off) : undefined;`);
    emit(
      `      const body = at === undefined ? (name || "?") : (name || "?") + " (" + at + ")";`,
    );
    emit(`      parts.push(i === n - 1 ? "at " + body : body);`);
    emit(`    }`);
    emit(`    const rest = count - n;`);
    emit(`    if (rest > 0) parts.push("... " + rest + " more");`);
    emit(`    return parts.length > 0 ? parts.join(" ← ") : undefined;`);
    emit(`  };`);
    emit(`  // A runtime error from a module call rethrows as the runtime's`);
    emit(
      `  // RhoError: the checked trap text under the shadow call stack, the`,
    );
    emit(`  // record's source offset resolved to its file:line:col in the at`);
    emit(`  // field. The message carries the trace's frames under the trap`);
    emit(`  // line — a consumer printing the error reads the whole render —`);
    emit(`  // and the frames ride the structured stack beside it; an error`);
    emit(`  // the compiler did not instrument (kind 0, a TypeError, an`);
    emit(`  // extern throw) passes through unwrapped.`);
    emit(`  const __rhoRethrow = (err) => {`);
    emit(`    if (!(err instanceof WebAssembly.RuntimeError)) return err;`);
    emit(`    const trap = __TRAP();`);
    emit(`    if (trap === null) return err;`);
    emit(`    const trace = __TRACE();`);
    emit(
      `    const what = trap.at === undefined ? trap.text : trap.text + " at " + trap.at;`,
    );
    emit(
      `    throw new RhoError(trace === undefined ? what : what + "\\n" + trace, trace, trap.at);`,
    );
    emit(`  };`);
    if (debugCarry.leakReport === true) {
      emit(
        `  // The dev build's page-unload leak report: the allocation-log walk`,
      );
      emit(
        `  // 'rho run --leak-report' prints, one line per leaked type, the`,
      );
      emit(`  // sites located against the source table. A clean heap prints`);
      emit(`  // nothing.`);
      emit(`  if (typeof window !== "undefined") {`);
      emit(`    window.addEventListener("pagehide", () => {`);
      emit(`      const live = M.__rho_live_objects();`);
      emit(`      if (live === 0) return;`);
      emit(`      const { view, bytes } = V();`);
      emit(`      const base = view.getUint32(${ALLOC_LOG_STATE_ADDR}, true);`);
      emit(
        `      const cap = view.getUint32(${ALLOC_LOG_STATE_ADDR} + 4, true);`,
      );
      emit(`      const buckets = new Map();`);
      emit(`      if (base !== 0 && cap !== 0) {`);
      emit(`        for (let slot = 0; slot < cap; slot++) {`);
      emit(`          const entry = base + slot * ${ALLOC_LOG_ENTRY_SIZE};`);
      emit(
        `          if (entry + ${ALLOC_LOG_ENTRY_SIZE} > bytes.length) break;`,
      );
      emit(`          const ptr = view.getUint32(entry, true);`);
      emit(`          if (ptr === 0 || ptr === 0xffffffff) continue;`);
      emit(`          const tag = view.getUint32(entry + 4, true);`);
      emit(`          const site = view.getUint32(entry + 8, true);`);
      emit(`          const key = tag + "@" + site;`);
      emit(`          const row = buckets.get(key);`);
      emit(
        `          if (row === undefined) buckets.set(key, { tag, site, count: 1 });`,
      );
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
      emit(
        `      const lines = ["rho leak report: " + live + " live objects at page unload"];`,
      );
      emit(
        `      const order = [...byTag.entries()].sort((x, y) => y[1].total - x[1].total);`,
      );
      emit(`      for (const [tag, t] of order) {`);
      emit(
        `        const sites = t.sites.sort((x, y) => (y.count !== x.count ? y.count - x.count : x.site - y.site)).map(({ site }) => {`,
      );
      emit(`          if (site === 0) return "runtime helpers";`);
      emit(`          const at = __LOC(site);`);
      emit(`          return at === undefined ? "source offset " + site : at;`);
      emit(`        });`);
      emit(
        `        lines.push("  " + t.total + " × type " + tag + " (allocated at " + sites.join(", ") + ")");`,
      );
      emit(`      }`);
      emit(`      console.error(lines.join("\\n"));`);
      emit(`    }, { once: true });`);
      emit(`  }`);
    }
    emit("");
  }

  // The source map's release carry (item: the DevTools layer): a release
  // build's trap renders the record's kind words as its message and its
  // ENGINE stack translated — every wasm frame that maps through the build's
  // offset table names its .rho line:column (`at boom (src/main.rho:3:12)`),
  // the runtime helpers' frames (no mapping) staying as the engine spelled
  // them. Emitted only when the glue generation was handed the compiled
  // table; every other release glue carries none of this and its text stays
  // byte-identical to the plain shape. The table rides as literals — the
  // mappings are a few hundred words for a real program, the sources' names
  // only (the sources' TEXT stays in the .map file, where DevTools reads it).
  const smCarry = opts?.sourceMap;
  if (debugCarry === undefined) {
    if (smCarry !== undefined) {
      emit(
        `  // The source map's release rendering: the trap record's kind words,`,
      );
      emit(`  // and the engine's wasm frames translated to their .rho lines.`);
      emit(`  const __SM = {`);
      emit(`    sources: ${JSON.stringify(smCarry.sources)},`);
      emit(`    frames: [`);
      for (const frame of smCarry.frames) {
        emit(`      [${frame.join(", ")}],`);
      }
      emit(`    ],`);
      emit(`  };`);
    }
    emit(
      `  // The trap record's kind words, read back off the module's memory.`,
    );
    emit(`  const __TRAP = () => {`);
    emit(`    const { view } = V();`);
    emit(`    const kind = view.getUint32(${TRAP_RECORD_ADDR}, true);`);
    emit(`    if (kind === ${TRAP_KIND_NONE}) return null;`);
    emit(`    const index = view.getInt32(${TRAP_RECORD_ADDR} + 4, true);`);
    emit(`    const length = view.getUint32(${TRAP_RECORD_ADDR} + 8, true);`);
    emit(`    let what;`);
    emit(`    switch (kind) {`);
    emit(
      `      case ${TRAP_KIND_INDEX_OOB}: what = "index " + index + " out of bounds (length " + length + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_OOM}: what = "out of memory (" + index + " bytes)"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_DIV_FAULT}: what = "integer division fault (divisor " + index + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_INT_OVERFLOW}: what = "integer overflow"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_STACK}: what = "stack budget exceeded (used " + length + " of " + index + " bytes)"; break;`,
    );
    emit(`      case ${TRAP_KIND_ASSERT}: {`);
    emit(`        const p = view.getUint32(${TRAP_RECORD_ADDR} + 16, true);`);
    emit(`        const l = view.getUint32(${TRAP_RECORD_ADDR} + 20, true);`);
    emit(
      `        const msg = p > 0 && l > 0 ? new TextDecoder().decode(V().bytes.subarray(p, p + l)) : undefined;`,
    );
    emit(
      `        what = "assertion failed: " + (msg ?? "<unreadable message>");`,
    );
    emit(`        break;`);
    emit(`      }`);
    emit(`      case ${TRAP_KIND_RESULT_ERR}: {`);
    emit(`        const p = index;`);
    emit(`        let payload;`);
    emit(
      `        if (p > 0) { const { view: rv, bytes: rb } = V(); const len = rv.getUint32(p + 12, true); if (len > 0 && p + 20 + len <= rb.length) payload = new TextDecoder().decode(rb.subarray(p + 20, p + 20 + len)); }`,
    );
    emit(
      `        what = payload !== undefined ? "main returned Err('" + payload + "')" : "main returned Err";`,
    );
    emit(`        break;`);
    emit(`      }`);
    emit(
      `      case ${TRAP_KIND_OPTION_NONE}: what = "unwrap on None"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_NEG_LEN}: what = "negative length (count " + index + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_MAP_MUTATED}: what = "map changed during iteration"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_BOUNDARY_SPAN}: what = "invalid boundary span (start " + (index >>> 0) + ", length " + (length >>> 0) + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_INVARIANT}: what = "library invariant failed (" + index + ", " + length + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_UNSUPPORTED_SHAPE}: what = "unsupported shape (axis " + index + ": " + length + " vs " + offset + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_BUFFER_CHANGED}: what = "buffer changed under a callback (expected " + index + ", found " + length + ")"; break;`,
    );
    emit(
      `      case ${TRAP_KIND_DENSE_INDEX_OOB}: what = "dense index " + index + " out of range (length " + length + ", axis " + (offset & 0xffff) + ", rank " + (offset >>> 16) + ")"; break;`,
    );
    emit(`      case ${TRAP_KIND_EXTERN_BOUND}: {`);
    emit(
      `        // An optional extern's unbound-call guard: the record's message`,
    );
    emit(
      `        // words carry the declaration's pool literal naming the extern.`,
    );
    emit(`        const p = view.getUint32(${TRAP_RECORD_ADDR} + 16, true);`);
    emit(`        const l = view.getUint32(${TRAP_RECORD_ADDR} + 20, true);`);
    emit(
      `        const msg = p > 0 && l > 0 ? new TextDecoder().decode(V().bytes.subarray(p, p + l)) : undefined;`,
    );
    emit(`        what = msg ?? "unbound optional extern";`);
    emit(`        break;`);
    emit(`      }`);
    emit(`      default: what = "runtime failure (kind " + kind + ")"; break;`);
    emit(`    }`);
    emit(`    return { text: what };`);
    emit(`  };`);
    if (smCarry !== undefined) {
      emit(
        `  // A runtime error from a module call rethrows as RhoError: the kind`,
      );
      emit(
        `  // words, the stack's wasm frames translated to their .rho lines, and`,
      );
      emit(`  // the top mapped frame's file:line:col as the error's at — the`);
      emit(
        `  // release source location, through the source map's offset table.`,
      );
      emit(
        `  // An error the map does not describe (a TypeError, an extern throw)`,
      );
      emit(`  // passes through unwrapped, exactly as before.`);
      emit(`  const __rhoRethrow = (err) => {`);
      emit(`    if (!(err instanceof WebAssembly.RuntimeError)) return err;`);
      emit(`    const trap = __TRAP();`);
      emit(`    if (trap === null) return err;`);
      emit(`    const stack = err.stack ?? "";`);
      emit(
        `    throw new RhoError(trap.text, translateWasmStack(stack, __SM), topWasmFrameLocation(stack, __SM));`,
      );
      emit(`  };`);
    } else {
      emit(
        `  // A runtime error from a module call rethrows as RhoError: the kind`,
      );
      emit(
        `  // words, named the same way every build names a rho failure — no`,
      );
      emit(`  // table rides in this build, so the location stays unset.`);
      emit(
        `  // An error the compile did not instrument (a TypeError, an extern`,
      );
      emit(`  // throw) passes through unwrapped.`);
      emit(`  const __rhoRethrow = (err) => {`);
      emit(`    if (!(err instanceof WebAssembly.RuntimeError)) return err;`);
      emit(`    const trap = __TRAP();`);
      emit(`    if (trap === null) return err;`);
      emit(`    throw new RhoError(trap.text);`);
      emit(`  };`);
    }
    emit("");
  }

  const hasCharStrings = charStrings.size > 0;
  // The view registry and release() exist only when some export hands out a
  // view result — pay for what the boundary uses.
  const hasViews = [...resolved.values()].some((v) => v.result);
  // The whole-heap reset's glue surface: the module exports rho_abi_reset
  // ([build] heap-reset), so reset() joins the object — refusing by name
  // while any view it handed out is live, because the rewind frees the very
  // memory every view wraps.
  const hasReset = abi.exports.some(
    (e) => e.kind === "fn" && e.name === "rho_abi_reset",
  );
  // Validation applies to scalars too, so `fail` exists whenever any export
  // is exposed; the buffer machinery only when a rich value crosses.
  // The trio's TypeError thrower: validation names the parameter (and the
  // field/variant path), so it exists whenever any export is exposed — or
  // whenever the composite walk rides (the class surface validates through
  // the same trio).
  if (declaredNames.size > 0 || hasComposites || hasTypeClasses) {
    emit("  const fail = (fn, param, expected) => {");
    emit(
      "    throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);",
    );
    emit("  };");
  }
  if (hasCharStrings) {
    emit(
      "  // Exactly one code point, surrogate pairs included and lone surrogates",
    );
    emit(
      "  // refused: the one-character law of the [web.chars] string mapping.",
    );
    emit("  const oneChar = (s) => {");
    emit("    const n = s.length;");
    emit(
      "    if (n === 1) { const c = s.charCodeAt(0); return c < 0xd800 || c > 0xdfff; }",
    );
    emit(
      "    if (n === 2) { const c = s.charCodeAt(0); return c >= 0xd800 && c <= 0xdbff && s.charCodeAt(1) >= 0xdc00 && s.charCodeAt(1) <= 0xdfff; }",
    );
    emit("    return false;");
    emit("  };");
  }
  if (hasBuffers || hasTypeClasses || hasRichFnSlots) {
    // The class surface releases its constructed values through the
    // boundary free, so the pair joins whenever a type class rides (the
    // emitter exports `rho_abi_free` for every module with annotated
    // types — see module.ts's exported-types boundary law). The fn
    // machinery's rich invoke slots ride the same pair (a callable's
    // string argument is a module allocation the callable releases).
    emit("  const ALLOC = M.rho_abi_alloc;");
    emit("  const FREE = M.rho_abi_free;");
    emit("  const ENC = new TextEncoder();");
    emit(
      "  const DEC = new TextDecoder(); // non-fatal: invalid UTF-8 reads as U+FFFD",
    );
    if (hasWrappedImports || hasRichFnSlots) {
      emit(
        "  // The runtime import codec the WRAP wrappers ride: the rich halves of",
      );
      emit(
        "  // the extern boundary (decode a string/buffer parameter out, validate",
      );
      emit(
        "  // and store a rich result through rho_abi_alloc) written once there.",
      );
      emit(
        "  const __codec = makeImportCodec({ views: V, alloc: ALLOC, enc: ENC });",
      );
    }
    emit("");
  }
  if (hasFnImports) {
    // The closures-out machinery (spec/abi.md chapter 5's fn kind): one
    // factory per glue, building the callable an fn-kind parameter hands
    // the host. The callable writes its arguments into the module's invoke
    // area at the record's offsets (rich arguments stored through the
    // module's own allocator), enters rho_invoke with the registration
    // pair the import handed over, and decodes the answer at the recorded
    // result offset — freeing the module-owned object it read. The
    // callable carries release() (drops the registration now) and rides a
    // FinalizationRegistry (the drop-everything fallback).
    emit(
      "  const __fnRegistry = new FinalizationRegistry((env) => { try { M.rho_js_release(env); } catch {} });",
    );
    emit("  const __mkFn = (slot, env, d) => {");
    emit("    const cb = (...args) => {");
    emit("      const { view: dv } = V();");
    emit(
      "      // Pass 1 — validate everything, allocate nothing: the boundary's",
    );
    emit(
      "      // rejected-call law (a refusal leaves no object stranded, nothing",
    );
    emit(
      "      // crossed). Rich arguments type-check here too; their stores re-",
    );
    emit("      // validate in pass 2 before the first byte moves.");
    emit("      for (let i = 0; i < d.slots.length; i++) {");
    emit("        const s = d.slots[i];");
    emit("        const v = args[i];");
    emit(`        if (s.k === "string") {`);
    emit(
      `          if (typeof v !== "string") fail("the callback", "argument " + i, "a string");`,
    );
    emit(
      `          if (ENC.encode(v).length > ${MAX_BYTES}) fail("the callback", "argument " + i, "a string of at most ${MAX_BYTES} bytes");`,
    );
    emit("          continue;");
    emit("        }");
    emit(`        if (s.k === "bytes" || s.k === "array-byte") {`);
    emit(
      `          const viewOk = v instanceof Uint8Array || v instanceof Uint8ClampedArray || v instanceof DataView;`,
    );
    emit(
      `          if (!viewOk) fail("the callback", "argument " + i, "a byte view (a Uint8Array, a Uint8ClampedArray or a DataView)");`,
    );
    emit(
      `          if (v.length > ${MAX_BYTES}) fail("the callback", "argument " + i, "a byte view (a Uint8Array, a Uint8ClampedArray or a DataView) of at most ${MAX_BYTES} " + (s.k === "array-byte" ? "elements" : "bytes"));`,
    );
    emit(
      `          if (v.byteLength === 0 && isDetached(v)) fail("the callback", "argument " + i, "a live byte view (one over a detached ArrayBuffer is refused)");`,
    );
    emit("          continue;");
    emit("        }");
    emit("        switch (s.s) {");
    emit(`          case "i32":`);
    emit(
      `            if (!Number.isSafeInteger(v) || v < -2147483648 || v > 2147483647) fail("the callback", "argument " + i, "an i32 (integer in [-2147483648, 2147483647])");`,
    );
    emit("            break;");
    emit(`          case "i64":`);
    emit(
      `            if (typeof v !== "bigint" && !(typeof v === "number" && Number.isSafeInteger(v))) fail("the callback", "argument " + i, "an i64 (bigint, or a safe integer number)");`,
    );
    emit("            break;");
    emit(`          case "u64":`);
    emit(
      `            if (typeof v !== "bigint" && !(typeof v === "number" && Number.isSafeInteger(v))) fail("the callback", "argument " + i, "a u64 (bigint in [0, 18446744073709551615], or a safe integer number)");`,
    );
    emit("            break;");
    emit(`          case "f32":`);
    emit(
      `            if (typeof v !== "number") fail("the callback", "argument " + i, "a number");`,
    );
    emit("            break;");
    emit(`          case "f64":`);
    emit(
      `            if (typeof v !== "number") fail("the callback", "argument " + i, "a number");`,
    );
    emit("            break;");
    emit(`          case "bool":`);
    emit(
      `            if (typeof v !== "boolean") fail("the callback", "argument " + i, "a boolean");`,
    );
    emit("            break;");
    emit(`          case "byte":`);
    emit(
      `            if (!Number.isSafeInteger(v) || v < 0 || v > 255) fail("the callback", "argument " + i, "a byte (integer in [0, 255])");`,
    );
    emit("            break;");
    emit(`          case "u32":`);
    emit(
      `            if (!Number.isSafeInteger(v) || v < 0 || v > 4294967295) fail("the callback", "argument " + i, "a u32 (integer in [0, 4294967295])");`,
    );
    emit("            break;");
    emit(`          case "u16":`);
    emit(
      `            if (!Number.isSafeInteger(v) || v < 0 || v > 65535) fail("the callback", "argument " + i, "a u16 (integer in [0, 65535])");`,
    );
    emit("            break;");
    emit(`          case "i8":`);
    emit(
      `            if (!Number.isSafeInteger(v) || v < -128 || v > 127) fail("the callback", "argument " + i, "an i8 (integer in [-128, 127])");`,
    );
    emit("            break;");
    emit(`          case "i16":`);
    emit(
      `            if (!Number.isSafeInteger(v) || v < -32768 || v > 32767) fail("the callback", "argument " + i, "an i16 (integer in [-32768, 32767])");`,
    );
    emit("            break;");
    emit(`          case "char":`);
    emit(
      `            if (!Number.isSafeInteger(v) || v < 0 || v > 1114111 || (v >= 0xd800 && v <= 0xdfff)) fail("the callback", "argument " + i, "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)");`,
    );
    emit("            break;");
    emit("          default:");
    emit(
      `            throw new TypeError("the callback: argument " + i + " carries kind " + s.k + ", outside the invoke set");`,
    );
    emit("        }");
    emit("      }");
    emit("      // Pass 2 — store (rich arguments allocate here), then enter.");
    emit("      const rich = [];");
    emit("      for (let i = 0; i < d.slots.length; i++) {");
    emit("        const s = d.slots[i];");
    emit("        const v = args[i];");
    emit("        const at = d.area + s.o;");
    emit(
      `        if (s.k === "string") { const p = __codec.storeString("the callback's argument " + i, v); dv.setUint32(at, p, true); if (p !== 0) rich.push(p); continue; }`,
    );
    emit(
      `        if (s.k === "bytes" || s.k === "array-byte") { const p = __codec.storeBytes("the callback's argument " + i, v, s.k); dv.setUint32(at, p, true); if (p !== 0) rich.push(p); continue; }`,
    );
    emit("        switch (s.s) {");
    emit(`          case "i32": dv.setInt32(at, v, true); break;`);
    emit(`          case "i64": dv.setBigInt64(at, BigInt(v), true); break;`);
    emit(
      `          case "u64": dv.setBigUint64(at, BigInt.asUintN(64, BigInt(v)), true); break;`,
    );
    emit(`          case "f32": dv.setFloat32(at, v, true); break;`);
    emit(`          case "f64": dv.setFloat64(at, v, true); break;`);
    emit(`          case "bool": dv.setInt32(at, v ? 1 : 0, true); break;`);
    emit(
      `          case "byte": case "u32": case "u16": case "char": dv.setUint32(at, v, true); break;`,
    );
    emit(`          case "i8": case "i16": dv.setInt32(at, v, true); break;`);
    emit("        }");
    emit("      }");
    emit("      M.rho_invoke(slot, env);");
    emit(
      "      // The packed rich arguments were the invoke's transient inputs:",
    );
    emit(
      "      // the closure borrowed them for the call, so they release now —",
    );
    emit(
      "      // parameters balance across the boundary, nothing stays live.",
    );
    emit("      for (let i = 0; i < rich.length; i++) FREE(rich[i]);");
    emit("      if (d.r === undefined) return;");
    emit("      const ro = d.area + d.r.o;");
    emit(
      `      if (d.r.k === "string") { const p = dv.getUint32(ro, true); const t = __codec.readString("the callback's result", p); FREE(p); return t; }`,
    );
    emit("      // The result block is the invoke's transient output: the string");
    emit("      // decodes to its own JS value and the buffer reads as a COPY —");
    emit("      // the host keeps the answer past the free below, so module");
    emit("      // memory never backs it (the keepable-value law).");
    emit(
      `      if (d.r.k === "bytes" || d.r.k === "array-byte") { const p = dv.getUint32(ro, true); const b = __codec.readBytes("the callback's result", p, "copy"); FREE(p); return b; }`,
    );
    emit("      switch (d.r.s) {");
    emit(`        case "i64": return dv.getBigInt64(ro, true);`);
    emit(`        case "u64": return dv.getBigUint64(ro, true);`);
    emit(`        case "f32": return dv.getFloat32(ro, true);`);
    emit(`        case "f64": return dv.getFloat64(ro, true);`);
    emit(`        case "bool": return dv.getInt32(ro, true) !== 0;`);
    emit(
      `        case "u32": case "u16": case "byte": case "char": return dv.getUint32(ro, true);`,
    );
    emit("        default: return dv.getInt32(ro, true);");
    emit("      }");
    emit("    };");
    emit(
      "    cb.release = () => { __fnRegistry.unregister(cb); return M.rho_js_release(env); };",
    );
    emit("    __fnRegistry.register(cb, env, cb);");
    emit("    return cb;");
    emit("  };");
    emit("");
  }
  if (hasViews) {
    emit(
      "  // The live view results, keyed by the view object, valued by the",
    );
    emit(
      "  // result object each wraps (o) and the kind it crossed as (k) — the",
    );
    emit(
      "  // kind a configured parameter reads when one of these views is",
    );
    emit(
      "  // passed back as the window (the transfer law: matching kind only).",
    );
    emit(
      "  // The objects stay host-owned until release(view) — never releasing",
    );
    emit("  // leaks, and the leak shows in liveObjects().");
    emit("  const VIEWS = new Map();");
    emit("  const release = (view) => {");
    emit("    if (!ArrayBuffer.isView(view)) {");
    emit(
      `      fail("release", "view", "a live view this module handed out (a typed array over module memory)");`,
    );
    emit("    }");
    emit("    const e = VIEWS.get(view);");
    emit("    if (e === undefined) {");
    emit(
      `      fail("release", "view", "a live view this module handed out — a copy, or one already released, is refused");`,
    );
    emit("    }");
    emit("    VIEWS.delete(view);");
    emit("    FREE(e.o);");
    emit("  };");
    emit("");
  }
  if (hasReset) {
    emit(
      "  // The whole-heap reset ([build] heap-reset): drops every heap object —",
    );
    emit(
      "  // each Drop hook exactly once — rewinds the allocator, and answers the",
    );
    emit(
      "  // objects dropped. LEGAL ONLY WHILE THE HOST HOLDS NO VIEW and no trap",
    );
    emit(
      "  // is OUTSTANDING: a view this module handed out points into the memory",
    );
    emit("  // the rewind frees (release(view) first), and a pending trap's");
    emit(
      "  // surviving objects must stay counted and addressable until the host",
    );
    emit("  // has read the leak (trapState() first) — the reset requires an");
    emit(
      "  // outstanding count of zero, and refuses by name while it is not.",
    );
    emit(
      "  // The module itself answers 0 for the same refusal, so a raw host",
    );
    emit("  // sees it too; the wrapper's check only names it.");
    emit("  const reset = () => {");
    if (hasViews) {
      emit("    if (VIEWS.size > 0) {");
      emit(
        `      throw new TypeError("reset: the module still holds a live view — release(view) first; a reset frees the memory every view wraps");`,
      );
      emit("    }");
    }
    emit("    const { view } = V();");
    emit(
      `    if (view.getUint32(${TRAP_RECORD_ADDR}, true) !== 0 && M.__rho_trap_leaked() !== 0) {`,
    );
    emit(
      `      throw new TypeError("reset: a trapped call left " + M.__rho_trap_leaked() + " outstanding object(s) — they are still counted and readable (trapState()); read the leak and re-instantiate, or clear the record with a clean call, before resetting");`,
    );
    emit("    }");
    emit("    return M.rho_abi_reset();");
    emit("  };");
    emit("");
  }

  // The composite boundary's runtime (rho_abi v1): the module's own shape
  // records as static descriptors, then the one check/build/read trio every
  // composite parameter and result walks. The trio is emitted only when a
  // composite actually crosses (or the module carries exported types — the
  // class surface builds through the same trio).
  if (hasComposites || hasTypeClasses) {
    emit(
      "  // The shape records (rho_abi v1), as static descriptors: k is the kind,",
    );
    emit(
      "  // n the declared name, s/t the alloc_obj size and runtime type tag, x",
    );
    emit(
      "  // the TypeError phrase, f the struct fields [name, offset, value], v the",
    );
    emit(
      "  // enum variants [name, [offset, value] slots] (a variant's tag is its",
    );
    emit(
      "  // index, packed into the +8 tag word's high half — tag | (i << 16) —",
    );
    emit(
      "  // payload slots from +12), in/ok/err the Option/Result inner values.",
    );
    for (const [name, literal] of descLiterals) {
      emit(`  const ${name} = ${literal};`);
    }
    emit(`  const LEAFX = ${JSON.stringify(LEAF_EXPECTED)};`);
    emit("  const X = (d) => (d.x !== undefined ? d.x : LEAFX[d.k]);");
    emit(
      '  const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);',
    );
    // The typed scalar-array kinds' shared machinery, emitted only when a
    // composite reaches one: the exact class (null for bool — JS has no
    // boolean typed array), the element-law key, the element-count bound
    // and the allocator kind code per kind, plus the element checks the
    // plain-array walk shares with the top-level path.
    if (hasArrayComposites) {
      emit("  const ARR = {");
      for (const [kind, kindInfo] of Object.entries(ARRAY_ELEM_INFO) as [
        RhoAbiArrayKind,
        ArrayElemInfo,
      ][]) {
        const ctor = kindInfo.ctor !== null ? kindInfo.ctor : "null";
        emit(
          `    ${JSON.stringify(kind)}: { c: ${ctor}, e: ${JSON.stringify(kindInfo.scalar)}, b: ${kindInfo.bound}, code: ${ABI_VALUE_KIND_CODES[kind]} },`,
        );
      }
      emit("  };");
      emit("  const ELEM_CHECK = {");
      for (const scalar of ["i32", "i64", "f32", "f64", "bool", "char"]) {
        emit(`    ${scalar}: (x) => ${SCALAR_CHECKS[scalar]!("x")},`);
      }
      emit("  };");
    }
    emit("  const ALLOC_OBJ = M.rho_abi_alloc_obj;");
    if (hasTables) {
      // The table doors (a map/set crossed somewhere): the parameter tables
      // build through them — the module's own fresh-table and insert law,
      // never re-made in JavaScript.
      emit("  const TABLE_NEW = M.rho_abi_table_new;");
      emit("  const TABLE_INSERT = M.rho_abi_table_insert;");
    }
    // The handle face's registry (the handle face): the live-handle table
    // this module instance keeps — the struct name -> the class's
    // accept/wrap pair, filled when the classes below define — and the
    // fallback release, the FinalizationRegistry dropping the pointer of an
    // instance the host GC'd without dispose(). The release is the module's
    // `rho_release` door, the handle surface's name for the same one-release
    // drop `rho_abi_free` serves; exactly-once is the host class's own law
    // (dispose sets its flag; the finalizer fires only for the undisposed).
    if (hasHandleFaces) {
      emit("  const __handles = new Map();");
      emit("  const RELEASE = M.rho_release;");
      emit(
        "  const __handleFin = new FinalizationRegistry((held) => { try { RELEASE(held.ptr); } catch {} });",
      );
    }
    // The one check/build/read trio every composite parameter, result and
    // class surface walks — the runtime's makeCompositeWalk, bound to this
    // instance's machinery. The per-module shape records above stay in the
    // glue; the tables and the recursive walk over them live in the
    // runtime package once.
    emit(
      "  const { check: checkV, build: buildV, setSlot, readSlot, readObj } = makeCompositeWalk({",
    );
    emit("    views: V,");
    emit("    alloc: ALLOC,");
    emit("    allocObj: ALLOC_OBJ,");
    emit("    free: FREE,");
    emit("    enc: ENC,");
    emit(`    error: ${hasResultClass ? names.error : "Error"},`);
    emit("    fail,");
    if (hasTables) {
      emit("    tableNew: TABLE_NEW,");
      emit("    tableInsert: TABLE_INSERT,");
    }
    if (hasHandleFaces) {
      emit(
        "    // The handle face's halves (spec/abi.md chapter 5's handle kind): the",
      );
      emit(
        "    // accept validates the instance and the type before anything moves;",
      );
      emit("    // the wrap joins a returned pointer to the live table.");
      emit("    handleAccept: (name, v, fn, param) => {");
      emit("      const h = __handles.get(name);");
      emit(
        "      if (h === undefined) fail(fn, param, `a live ${name} handle (an instance of the ${name} class)`);",
      );
      emit("      return h.accept(fn, param, v);");
      emit("    },");
      emit("    handleWrap: (name, ptr) => {");
      emit("      const h = __handles.get(name);");
      emit(
        "      if (h === undefined) throw new Error(`rho handle: no ${name} class is registered on this module`);",
      );
      emit("      return h.wrap(ptr);");
      emit("    },");
    }
    emit("  });");
  }

  // One method per declared fn export, in section order. The handle face's
  // method exports (dotted names) generate too — under an internal binding
  // no source identifier can spell — and the class's method delegates into
  // them, so the arguments' validation and build law is written once.
  for (const exp of abi.exports) {
    if (
      exp.kind !== "fn" ||
      (!declaredNames.has(exp.name) && !exp.name.includes("."))
    )
      continue;
    const methodBinding = exp.name.includes(".")
      ? `__rho_m_${exp.name.replace(/\./g, "_")}`
      : exp.name;
    const conf = resolved.get(exp.name);
    const charString = (opts?.chars?.[exp.name] ?? "") === "string";
    const info = compositeInfo.get(exp.name);
    // A variadic export's last parameter is the rest (ABI v10's list): the
    // JS wrapper spells `...argN`, validates the elements, packs them into
    // the gathered array, and calls. Zero on every other export.
    const restParam = variadicExports.has(exp.name)
      ? exp.params.length - 1
      : -1;

    // The TypeError labels name the ABI v2 source parameters (the same
    // spelling law the declarations use, `tsParamName`), computed ONCE per
    // export — the namer is order-dependent by design (a duplicate falls to
    // the positional spelling), so every reference to parameter i must read
    // the same label. The generated JS parameter BINDINGS stay the
    // positional `argN` — only the message carries the source name, so no
    // source identifier can ever shadow a glue local.
    const labelTaken = new Set<string>();
    const labels = exp.params.map((_, i) =>
      tsParamName(exp.paramNames[i], i, labelTaken),
    );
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
        return charString
          ? JSON.stringify(String.fromCodePoint(Number(d.value)))
          : String(d.value);
      }
      if (d.name === "f32" || d.name === "f64") return String(d.value);
      return String(d.value);
    };
    const wrapperParams = exp.params
      .map((_, i) => {
        // A variadic export's last parameter is the rest: the JS wrapper
        // spells `...argN` (a plain array of the elements), validates each
        // element, packs them into the gathered array, and calls — the JS
        // rest parameter the declaration names.
        if (i === restParam) return `...arg${i}`;
        return expDefaults[i] !== undefined
          ? `arg${i} = ${jsDefaultLiteral(expDefaults[i]!)}`
          : `arg${i}`;
      })
      .join(", ");
    const asyncRow = asyncExportRows.get(exp.name);
    emit(
      `  const ${methodBinding} = ${exp.worker === true || asyncRow !== undefined ? "async " : ""}(${wrapperParams}) => {`,
    );
    // Every flavor wraps the method body: a checked trap rethrows as the
    // runtime's RhoError — the debug carry's rendering under the shadow
    // stack, the release source-map carry's translated stack, the plain
    // release's kind words (the TypeError law is untouched — validation
    // failures pass through the rethrower as they are).
    {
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
        emit(
          `    checkV(${JSON.stringify(exp.name)}, ${label}, ${pDesc}, ${arg}, "");`,
        );
        return;
      }
      if (isArrayValue(param)) {
        const kindInfo = ARRAY_ELEM_INFO[param.kind];
        const expected = JSON.stringify(expectedOf(param));
        emit(
          `    if (${arg} != null && ${arg}.length > ${kindInfo.bound}) fail(${JSON.stringify(exp.name)}, ${label}, ${JSON.stringify(`${expectedOf(param)} of at most ${kindInfo.bound} elements`)});`,
        );
        if (i === restParam) {
          // The rest parameter IS a plain array by construction (a JS rest
          // binding): the element law is all there is to check.
          emit(`    for (let j = 0; j < ${arg}.length; j++) {`);
          emit(`      const x = ${arg}[j];`);
          emit(
            `      if (!(${SCALAR_CHECKS[kindInfo.scalar]!("x")})) fail(${JSON.stringify(exp.name)}, ${label} + "[" + j + "]", ${JSON.stringify(kindInfo.elemExpected)});`,
          );
          emit("    }");
          return;
        }
        const shapeCheck =
          kindInfo.ctor !== null
            ? `${arg} instanceof ${kindInfo.ctor} || Array.isArray(${arg})`
            : `Array.isArray(${arg})`;
        emit(
          `    if (!(${shapeCheck})) fail(${JSON.stringify(exp.name)}, ${label}, ${expected});`,
        );
        emit(`    else if (Array.isArray(${arg})) {`);
        emit(`      for (let j = 0; j < ${arg}.length; j++) {`);
        emit(`        const x = ${arg}[j];`);
        emit(
          `        if (!(${SCALAR_CHECKS[kindInfo.scalar]!("x")})) fail(${JSON.stringify(exp.name)}, ${label} + "[" + j + "]", ${JSON.stringify(kindInfo.elemExpected)});`,
        );
        emit("      }");
        emit("    }");
        emit(
          `    if (${arg}.byteLength === 0 && isDetached(${arg})) fail(${JSON.stringify(exp.name)}, ${label}, ${JSON.stringify("a live typed array (one over a detached ArrayBuffer is refused)")});`,
        );
        return;
      }
      const check = checkExpr(param, arg, charString)!;
      const expected =
        param.kind === "scalar" && param.name === "char" && charString
          ? JSON.stringify(charExpected(true))
          : JSON.stringify(expectedOf(param));
      emit(
        `    if (!(${check})) fail(${JSON.stringify(exp.name)}, ${label}, ${expected});`,
      );
    });
    if (exp.worker === true) {
      // The worker export's law: validated HERE (nothing crosses until every
      // argument is checked), then the main-side wrapper hands the validated
      // arguments to the worker instance — it builds its own objects, calls
      // the module, and posts the answer by value. The in-worker binding
      // (the runner loads with the worker flag set) falls through to the
      // ordinary machinery below: the same conversion, the same trap
      // rendering, no second delegation.
      emit(
        `    if (!__rhoInWorker) return await __workerCall(${JSON.stringify(exp.name)}, [${exp.params.map((_, i) => `arg${i}`).join(", ")}]);`,
      );
    }
    // Encode rich parameters. A flat-shape composite (the canonical-flat
    // wire) contributes its SLOT VALUES to the call arguments instead — no
    // allocation, no build walk; the module's thunk door re-assembles the
    // object after its own checks.
    const buffers: {
      arg: number;
      encoded: string;
      len: string;
      ptr: string;
    }[] = [];
    const compositePtrs = new Map<number, string>();
    const flatArgs = new Map<number, string[]>();
    exp.params.forEach((param, i) => {
      const pDesc = info?.params[i];
      const flat =
        flatWire && pDesc !== undefined ? flatShapeOf(param) : undefined;
      if (flat !== undefined) {
        if (flat.kind === "struct") {
          flatArgs.set(
            i,
            flat.fields.map((f) =>
              flatConvParam(f.scalar, `arg${i}[${JSON.stringify(f.name)}]`),
            ),
          );
        } else {
          // The tagged union: the variant's name (a payload-less value) or
          // its `tag` field picks the arm; each arm returns the tag plus
          // the wire's slots, padded to the widest layout. Unreachable for
          // any value validation accepted.
          const arms = flat.variants.map((v, vi) => {
            const words = [String(vi)];
            for (let j = 0; j < flat.slots.length; j++) {
              const payload = v.payloads[j];
              words.push(
                payload === undefined
                  ? flatSlotPad(flat.slots[j]!.scalar)
                  : flatConvParam(payload.scalar, `v.f${j}`),
              );
            }
            const cond = `(typeof arg${i} === "string" ? arg${i} === ${JSON.stringify(v.name)} : (arg${i} !== null && arg${i}.tag === ${JSON.stringify(v.name)}))`;
            return `    if (${cond}) return [${words.join(", ") || String(vi)}];`;
          });
          emit(`  const flat${exp.name}_${i} = (v) => {`);
          for (const arm of arms) emit(arm.replace(/^ {4}/, "    "));
          emit(
            `    fail(${JSON.stringify(exp.name)}, ${JSON.stringify(labelOf(i))}, ${JSON.stringify(expectedOf(param))});`,
          );
          emit("  };");
          flatArgs.set(i, [`...flat${exp.name}_${i}(arg${i})`]);
        }
        return;
      }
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
          emit(
            `    const b${i} = arg${i} instanceof ${cls} ? ${cls}.__rhoPtrOf(arg${i}) : buildV(${pDesc}, arg${i});`,
          );
        } else {
          emit(`    const b${i} = buildV(${pDesc}, arg${i});`);
        }
        compositePtrs.set(i, `b${i}`);
        return;
      }
      if (param.kind === "extern-handle") {
        // The extern handle materializes at the encode step (the table
        // keeps one reference per crossing; the module object carries the
        // id). The pointer joins the call arguments directly.
        const desc = JSON.stringify({
          n: param.name,
          s: param.size,
          t: param.tag,
          ns: param.ns,
          nsi: param.nsIndex,
          x: expectedOf(param),
        });
        emit(`    const b${i} = __externHandleOut(arg${i}, ${desc});`);
        compositePtrs.set(i, `b${i}`);
        return;
      }
      if (param.kind === "dynamic") {
        // The dynamic materializes the same way — any value,
        // one fresh row per crossing (the identity loop reuses a row when
        // the same object crosses again).
        const desc = JSON.stringify({ s: param.size, t: param.tag, ns: param.ns, nsi: param.nsIndex });
        emit(`    const b${i} = __dynamicOut(arg${i}, ${desc});`);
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
      } else if (param.kind === "bytes" || param.kind === "array-byte") {
        // The byte views (Uint8Array, Uint8ClampedArray, DataView — the
        // check accepted them) normalize once here: a DataView has no
        // `length` and no `set()`, so it reads through its wrapped region
        // as one Uint8Array; the typed views pass through unchanged (zero
        // copy either way).
        emit(
          `    const ${encoded} = arg${i} instanceof DataView ? byteViewBytes(arg${i}, fail, ${JSON.stringify(exp.name)}, ${JSON.stringify(labelOf(i))}) : arg${i};`,
        );
      } else if (i === restParam) {
        // The rest array packs from the plain JS array the wrapper gathered.
        emit(`    const ${encoded} = arg${i};`);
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
      const expected = JSON.stringify(
        `${expectedOf(param)} of at most ${bound} ${unit}`,
      );
      emit(
        `    if (${encoded}.length > ${bound}) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(labelOf(i))}, ${expected});`,
      );
      emit(
        `    if (${encoded}.byteLength === 0 && isDetached(${encoded})) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(labelOf(i))}, ${JSON.stringify("a live byte view (one over a detached ArrayBuffer is refused)")});`,
      );
      buffers.push({ arg: i, encoded, len: `${encoded}.length`, ptr: `p${i}` });
    });
    // Allocate + fill (views refreshed: ALLOC may grow memory). A string
    // buffer's payload sits inline at ptr+24 (the header carries the
    // side-index slot at +20); a Bytes payload lives behind
    // the data pointer at obj+20, byte-packed; an Array[byte] payload is
    // byte-packed the same way — one byte per element behind the same
    // pointer (the allocator zeroed the slots, so the host writes each
    // byte into place). A view-mode buffer parameter takes the window
    // path when the argument is one of this module's own live views of
    // the matching kind: the call passes the window itself — no
    // allocation, no copy — and the ownership transfers to the module
    // (the registry entry drops before the call, so a later release on
    // the transferred wrapper refuses). Anything else there — a host
    // typed array, a foreign view, a kind-mismatched view — takes the
    // one-copy-in default: allocate once, the module owns it from the
    // call on. The same live view at two configured positions of one
    // call transfers at the first and copies at the second (the won-set
    // sees the first; the copy reads the still-live region).
    const windowArgs =
      hasViews && conf !== undefined && conf.windows.length > 0
        ? new Set(conf.windows.filter((i) => isViewableValue(exp.params[i])))
        : null;
    if (windowArgs !== null && windowArgs.size > 0) {
      emit(`    const __rhoWon = new Set();`);
    }
    for (const b of buffers) {
      const param = exp.params[b.arg]!;
      // The allocator's kind parameter is the section's own kind code.
      const kindCode = ABI_VALUE_KIND_CODES[param.kind];
      const isWindow = windowArgs !== null && windowArgs.has(b.arg);
      if (isWindow) {
        emit(`    const w${b.arg} = VIEWS.get(arg${b.arg});`);
        emit(`    let ${b.ptr};`);
        emit(
          `    if (w${b.arg} !== undefined && w${b.arg}.k === ${JSON.stringify(param.kind)} && !__rhoWon.has(arg${b.arg})) {`,
        );
        emit(
          `      __rhoWon.add(arg${b.arg}); ${b.ptr} = w${b.arg}.o;`,
        );
        emit(`    } else {`);
        emit(`      ${b.ptr} = ALLOC(${b.len}, ${kindCode});`);
      } else {
        emit(`    const ${b.ptr} = ALLOC(${b.len}, ${kindCode});`);
      }
      const pad = isWindow ? "  " : "";
      if (param.kind === "string") {
        emit(`${pad}    V().bytes.set(${b.encoded}, ${b.ptr} + 24);`);
      } else if (param.kind === "bytes") {
        emit(
          `${pad}    { const v = V(); v.bytes.set(${b.encoded}, v.view.getUint32(${b.ptr} + 20, true)); }`,
        );
      } else if (isArrayValue(param)) {
        // A typed scalar-array payload sits behind the data pointer at
        // obj+20, element i at data + width*i: the elements copy in through
        // one typed-array set of the exact class (whose conversion law the
        // validation pinned element-wise for plain arrays), or word by
        // word for bool (0/1, no JS boolean typed array). rho_raw_alloc's
        // buffers are 8-byte aligned, so every element width views legal.
        const ctor = ARRAY_ELEM_INFO[param.kind].ctor;
        if (ctor !== null) {
          emit(
            `${pad}    { const v = V(); const d = v.view.getUint32(${b.ptr} + 20, true); new ${ctor}(v.bytes.buffer, d, ${b.encoded}.length).set(${b.encoded}); }`,
          );
        } else {
          emit(
            `${pad}    { const v = V(); const d = v.view.getUint32(${b.ptr} + 20, true); for (let j = 0; j < ${b.encoded}.length; j++) v.view.setUint32(d + 4 * j, ${b.encoded}[j] ? 1 : 0, true); }`,
          );
        }
      } else {
        emit(
          `${pad}    { const v = V(); const d = v.view.getUint32(${b.ptr} + 20, true); v.bytes.set(${b.encoded}, d); }`,
        );
      }
      if (isWindow) {
        emit(`    }`);
      }
    }
    // The transferred windows' registry entries drop before the call: the
    // module owns those objects from the call on (the parameter law), and
    // a later release on a transferred wrapper is the named refusal, not a
    // double free.
    if (windowArgs !== null && windowArgs.size > 0) {
      emit(`    for (const __wv of __rhoWon) VIEWS.delete(__wv);`);
    }
    // Call with the boundary arguments: one pointer per rich value; a char
    // in the string mapping rides its code point; a flat shape spreads its
    // slot words (the enum helper's spread unpacks tag plus slots).
    const callArgs: string[] = [];
    exp.params.forEach((param, i) => {
      const flat = flatArgs.get(i);
      if (flat !== undefined) {
        callArgs.push(...flat);
        return;
      }
      const built = compositePtrs.get(i);
      if (built !== undefined) {
        callArgs.push(built);
      } else if (param.kind === "scalar") {
        if (param.name === "char" && charString) {
          callArgs.push(`arg${i}.codePointAt(0)`);
        } else if (param.name === "i64" || param.name === "u64") {
          // The validated safe-integer number converts here, at the last
          // step before the call; a bigint passes through untouched.
          callArgs.push(
            `typeof arg${i} === "number" ? BigInt(arg${i}) : arg${i}`,
          );
        } else {
          callArgs.push(`arg${i}`);
        }
      } else {
        const b = buffers.find((x) => x.arg === i)!;
        callArgs.push(b.ptr);
      }
    });
    const resultInfo = info?.result;
    const richResult =
      exp.result !== undefined &&
      exp.result.kind !== "scalar" &&
      resultInfo === undefined;
    const flatResultShape =
      flatWire &&
      exp.result !== undefined &&
      (exp.result.kind === "struct" || exp.result.kind === "enum")
        ? exp.result
        : undefined;
    const flatResult =
      flatResultShape !== undefined ? flatShapeOf(flatResultShape) : undefined;
    const flatResultEnumName =
      exp.result !== undefined && exp.result.kind === "enum"
        ? exp.result.name
        : "enum";
    // A dotted export (the handle face's method rows) indexes: the name is
    // not an identifier, so the property access must spell it as a key.
    const call = exp.name.includes(".")
      ? `M[${JSON.stringify(exp.name)}](${callArgs.join(", ")})`
      : `M.${exp.name}(${callArgs.join(", ")})`;
    if (asyncRow !== undefined) {
      // The exported async fn's Promise face: the entry answers the machine's
      // frame pointer; the watch helper registers the ticket, the module's
      // done import settles the Promise on the machine's completion turn.
      // The kind tag is the export's own boundary result — the checker's
      // Promise face set (the scalars, string, unit) refused anything else.
      const r = exp.result;
      const kindTag =
        r === undefined ? "unit" : r.kind === "scalar" ? r.name : r.kind;
      emit(`    const frame = ${call};`);
      emit(
        `    return __rhoAsyncWatch(${asyncRow.ordinal}, frame, ${JSON.stringify(kindTag)});`,
      );
    } else if (flatResult !== undefined) {
      // The flat wire's result: the module's thunk read the object out slot
      // by slot, released it, and returned the slots — the wasm multi-value
      // answer arrives as one JS array (a single-slot group as the value
      // itself, normalized here). The tag law is the module's to enforce
      // (the thunk checked it in wasm); the wrapper still refuses a tag
      // outside the declared set rather than reading one of the arms.
      emit(`    const r = ${call};`);
      emit("    const s = Array.isArray(r) ? r : [r];");
      if (flatResult.kind === "struct") {
        const fields = flatResult.fields.map(
          (f, j) =>
            `${JSON.stringify(f.name)}: ${flatConvResult(f.scalar, `s[${j}]`)}`,
        );
        emit(`    return { ${fields.join(", ")} };`);
      } else {
        flatResult.variants.forEach((v, vi) => {
          const words: string[] = [];
          for (let j = 0; j < v.payloads.length; j++) {
            words.push(flatConvResult(v.payloads[j]!.scalar, `s[${j + 1}]`));
          }
          const value =
            v.payloads.length === 0
              ? JSON.stringify(v.name)
              : `{ tag: ${JSON.stringify(v.name)}, ${v.payloads.map((_, j) => `f${j}: ${words[j]}`).join(", ")} }`;
          emit(`    if (s[0] === ${vi}) return ${value};`);
        });
        emit(
          `    throw new Error("rho ${flatResult.kind === "enum" ? flatResultEnumName : "enum"}: variant tag " + s[0] + " is outside the declared set — refused at export '${exp.name}'");`,
        );
      }
    } else if (resultInfo !== undefined && resultInfo.kind === "handle") {
      // A HANDLE result (the handle face): the returned pointer wraps LIVE —
      // the instance owns the reference from here (the held-longer class),
      // so nothing is released and the finalizer is the fallback release.
      // The instance joins the module's live-handle table (the wrap does).
      emit(`    const r = ${call};`);
      emit(`    return readObj(${resultInfo.name}, r);`);
    } else if (resultInfo !== undefined) {
      // A composite result is read through its shape record, then the root
      // object is released once — the module's disposal walk frees the
      // nested objects with it. The span law runs first: the pointer the
      // module handed back must hold the whole object the shape's own size
      // names, checked before the first byte moves, naming the export.
      // A Result throws on the Err tag (payload converted first, release
      // before the throw: no leak on either arm) — under the tag law: the
      // high half carries exactly Ok (0) or Err (1), and any other word
      // refuses naming it instead of silently reading as either arm.
      // The section guarantees a shape-backed result here (the composite
      // boundary kinds carry `size`); the narrow spells it for the checker.
      const shape = exp.result!;
      const shownName =
        shape.kind === "struct" ||
        shape.kind === "enum" ||
        shape.kind === "tuple"
          ? shape.name
          : shape.kind === "option"
            ? "Option"
            : shape.kind === "result"
              ? "Result"
              : shape.kind;
      const what = JSON.stringify(
        `${exp.name}: the returned ${shownName} object at `,
      );
      const spanBytes = shapeSpanBytes(shape);
      if (resultInfo.kind === "result") {
        // The export's Result mode ([web.results]): the default throws the
        // RhoError on the Err tag; a "value" export answers the union
        // `{ ok: true, value } | { ok: false, error }` — the Err arm riding
        // the SAME RhoError carrier (`error.payload` is the converted Err
        // value), so an expected failure reads as a value while the
        // boundary's own TypeError (a caller mistake, thrown before the
        // module runs) stays on the throw channel, the two distinguishable
        // by instanceof without parsing a message. Both arms release the
        // result object first: no leak on either side.
        const valueMode = resultValues.has(exp.name);
        emit(`    const r = ${call};`);
        emit("    const { view: rv, size: rs } = V();");
        emit(`    checkSpan(rs, r, ${spanBytes}, ${what} + r);`);
        emit("    const tag = rv.getUint32(r + 8, true) >>> 16;");
        emit("    if (tag === 1) {");
        emit(
          `      const payload = readSlot(${resultInfo.name}.err, r, ${resultInfo.name}.ero);`,
        );
        emit("      FREE(r);");
        if (valueMode) {
          emit(
            `      return { ok: false, error: new ${names.error}(payload) };`,
          );
        } else {
          emit(`      throw new ${names.error}(payload);`);
        }
        emit("    }");
        emit("    if (tag !== 0) {");
        emit(
          `      throw new Error("rho Result: variant tag " + tag + " is outside the declared set (0 Ok, 1 Err) — refused at export '${exp.name}'");`,
        );
        emit("    }");
        emit(
          `    const out = readSlot(${resultInfo.name}.ok, r, ${resultInfo.name}.oko);`,
        );
        emit("    FREE(r);");
        if (valueMode) {
          emit("    return { ok: true, value: out };");
        } else {
          emit("    return out;");
        }
      } else {
        emit(`    const r = ${call};`);
        emit("    const { size: rs } = V();");
        emit(`    checkSpan(rs, r, ${spanBytes}, ${what} + r);`);
        emit(`    const out = readObj(${resultInfo.name}, r);`);
        emit("    FREE(r);");
        emit("    return out;");
      }
    } else if (
      exp.result !== undefined &&
      exp.result.kind === "extern-handle"
    ) {
      // An extern-handle result: the module hands back its
      // object's pointer; the id word resolves through the host table (the
      // entry lives while any module-side reference does). The table's OWN
      // reference count is untouched — the host receiving the object holds
      // its own JS reference, exactly like any return value.
      emit(`    const r = ${call};`);
      emit(
        `    return __externHandleIn(r, ${JSON.stringify({ n: exp.result.name, x: expectedOf(exp.result) })});`,
      );
    } else if (exp.result !== undefined && exp.result.kind === "dynamic") {
      // A dynamic result: the same table row resolution — the
      // JS value the module holds comes back as itself. The caller owns
      // the returned shell, so one rho_abi_free drop pays both sides:
      // the walk's handle branch hands the id back through the module's
      // rho.js_release (the table row's count falls, the row dies at
      // zero) and releases the module-side block.
      emit(`    const r = ${call};`);
      emit(`    const v = __externHandleIn(r, ${JSON.stringify({ n: "dynamic", x: expectedOf(exp.result) })});`);
      emit(`    M.rho_abi_free(r);`);
      emit(`    return v;`);
    } else if (!richResult) {
      if (
        exp.result !== undefined &&
        exp.result.kind === "scalar" &&
        exp.result.name === "char" &&
        charString
      ) {
        // A char in the string mapping converts back to a one-character
        // string; a value outside the scalar range reads as U+FFFD, the same
        // non-fatal law the string decode has (only a hand-built module can
        // produce one — rho's own char law keeps its values scalar).
        emit(`    const cp = ${call};`);
        emit(
          `    return cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "\\uFFFD";`,
        );
      } else if (
        exp.result !== undefined &&
        exp.result.kind === "scalar" &&
        exp.result.name === "bool"
      ) {
        // A bool rides a wasm i32; expose the boolean the declarations spell.
        emit(`    return ${call} !== 0;`);
      } else {
        emit(`    return ${call};`);
      }
    } else {
      // A rich result is the object's pointer; its length sits in the
      // header at +12 (the one offset every boundary shape shares). The
      // span law runs before the first byte moves: the object header and
      // the payload span the header names are checked against the memory's
      // size, the refusal naming the export and the numbers — a corrupt
      // length never truncates silently and never throws the engine's bare
      // RangeError. In view mode the payload is NOT copied out and the
      // object is NOT released: the host reads it through a real typed
      // array over module memory and releases the object with
      // release(view). Views are refreshed after the call, which may have
      // grown memory, so the view is always created over the buffer
      // current at the call's end.
      emit(`    const r = ${call};`);
      if (exp.result!.kind === "string") {
        emit("    const { view: rv, bytes: rb, size: rs } = V();");
        emit(
          `    checkSpan(rs, r, 24, ${JSON.stringify(`${exp.name}: the returned string object at `)} + r);`,
        );
        emit("    const len = rv.getUint32(r + 12, true);");
        emit(
          `    checkSpan(rs, r + 24, len, ${JSON.stringify(`${exp.name}: the returned string's payload`)});`,
        );
        emit("    const text = DEC.decode(rb.subarray(r + 24, r + 24 + len));");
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
        // refuses it, so this branch never sees one. A packed-element array
        // views as a Uint8Array of len * size bytes — the stride is the
        // element's packed size the result's own record carries.
        const viewCtor = VIEW_RESULT_CTORS[exp.result!.kind]!;
        const packedView = exp.result!.kind === "array-packed";
        const unit = packedView
          ? (exp.result! as { size: number }).size
          : VIEW_SLOT_WIDTH[exp.result!.kind]!;
        const viewLen = packedView ? `len * ${unit}` : "len";
        emit("    const { view: rv, size: rs } = V();");
        emit(
          `    checkSpan(rs, r, 24, ${JSON.stringify(`${exp.name}: the returned ${exp.result!.kind} object at `)} + r);`,
        );
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit(
          `    checkSpan(rs, data, len * ${unit}, ${JSON.stringify(`${exp.name}: the returned ${exp.result!.kind}'s payload`)});`,
        );
        emit(`    const out = new ${viewCtor}(MEM.buffer, data, ${viewLen});`);
        emit(
          `    VIEWS.set(out, { o: r, k: ${JSON.stringify(exp.result!.kind)} });`,
        );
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
        const unit = VIEW_SLOT_WIDTH[exp.result.kind]!;
        emit("    const { view: rv, bytes: rb, size: rs } = V();");
        emit(
          `    checkSpan(rs, r, 24, ${JSON.stringify(`${exp.name}: the returned ${exp.result.kind} object at `)} + r);`,
        );
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit(
          `    checkSpan(rs, data, len * ${unit}, ${JSON.stringify(`${exp.name}: the returned ${exp.result.kind}'s payload`)});`,
        );
        if (ctor !== null) {
          emit(`    const out = new ${ctor}(rb.buffer, data, len).slice();`);
        } else {
          emit("    const out = new Array(len);");
          emit(
            "    for (let j = 0; j < len; j++) out[j] = rv.getUint32(data + 4 * j, true) !== 0;",
          );
        }
        emit("    FREE(r);");
        emit("    return out;");
      } else if (
        exp.result !== undefined &&
        exp.result.kind === "array-packed"
      ) {
        // Copy mode for a packed-element array, the default: the whole
        // element region — len elements at the element's packed byte size,
        // the raw field-by-field encoding — slices out as one fresh
        // Uint8Array the host owns (the [web.views] opt-in hands the
        // region itself instead, above); then the object is released.
        const elemSize = exp.result.size;
        emit("    const { view: rv, bytes: rb, size: rs } = V();");
        emit(
          `    checkSpan(rs, r, 24, ${JSON.stringify(`${exp.name}: the returned array object at `)} + r);`,
        );
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit(
          `    checkSpan(rs, data, len * ${elemSize}, ${JSON.stringify(`${exp.name}: the returned array's elements`)});`,
        );
        emit("    const out = rb.slice(data, data + len * " + elemSize + ");");
        emit("    FREE(r);");
        emit("    return out;");
      } else {
        // Copy mode: the payload is gathered out of the region the result
        // object owns, then the object is released. A Bytes payload and an
        // Array[byte] payload are both byte-packed — one contiguous slice.
        emit("    const { view: rv, bytes: rb, size: rs } = V();");
        emit(
          `    checkSpan(rs, r, 24, ${JSON.stringify(`${exp.name}: the returned ${exp.result!.kind} object at `)} + r);`,
        );
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit(
          `    checkSpan(rs, data, len, ${JSON.stringify(`${exp.name}: the returned ${exp.result!.kind}'s payload`)});`,
        );
        emit("    const out = rb.slice(data, data + len);");
        emit("    FREE(r);");
        emit("    return out;");
      }
    }
    emit("    } catch (err) { throw __rhoRethrow(err); }");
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
      emit(
        `      checkV(${JSON.stringify(`${t.jsName}.new`)}, ${JSON.stringify("fields")}, ${t.desc}, fields, "");`,
      );
      emit(`      return new ${t.jsName}(buildV(${t.desc}, fields));`);
      emit("    }");
      for (const f of value.fields) {
        const keyOk = TS_IDENTIFIER.test(f.name) && !TS_RESERVED.has(f.name);
        const key = keyOk ? f.name : JSON.stringify(f.name);
        emit(
          `    get ${key}() { return readSlot(${t.desc}.f[${value.fields.indexOf(f)}][2], this.#ptr, ${t.desc}.f[${value.fields.indexOf(f)}][1]); }`,
        );
        // A setter writes through setSlot: scalars inline, heap kinds
        // allocate first, and the replaced value releases once (an immortal
        // pool literal's release is the walk's no-op — the same law the
        // module's own field writes keep).
        const fk = f.value.kind;
        const fieldIsPointer = fk !== "scalar";
        const fidx = value.fields.indexOf(f);
        emit(`    set ${key}(v) {`);
        emit(
          `      checkV(${JSON.stringify(`${t.jsName}.${f.name}=`)}, ${JSON.stringify(f.name)}, ${t.desc}.f[${fidx}][2], v, "");`,
        );
        if (fieldIsPointer) {
          emit(`      const { view } = V();`);
          emit(
            `      const old = view.getUint32(this.#ptr + ${t.desc}.f[${fidx}][1], true);`,
          );
        }
        emit(
          `      setSlot(this.#ptr, ${t.desc}.f[${fidx}][1], ${t.desc}.f[${fidx}][2], v);`,
        );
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
      emit(
        `      checkV(${JSON.stringify(`${t.jsName}.new`)}, ${JSON.stringify("value")}, ${t.desc}, value, "");`,
      );
      emit("      return value;");
      emit("    }");
      if (value.kind !== "enum") continue;
      for (const v of value.variants) {
        const vname = v.name;
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(vname) || TS_RESERVED.has(vname))
          continue;
        emit(
          `    static ${vname}(${v.payloads.map((_pl: unknown, i: number) => `f${i}`).join(", ")}) {`,
        );
        if (v.payloads.length === 0) {
          emit(`      return ${JSON.stringify(vname)};`);
        } else {
          const obj = `{ tag: ${JSON.stringify(vname)}, ${v.payloads.map((_pl: unknown, i: number) => `f${i}`).join(", ")} };`;
          emit(`      const value = ${obj}`);
          emit(
            `      checkV(${JSON.stringify(`${t.jsName}.${vname}`)}, ${JSON.stringify(vname)}, ${t.desc}, value, "");`,
          );
          emit("      return value;");
        }
        emit("    }");
      }
      emit("  }");
    }
    emit("");
  }

  // The handle faces' classes (the handle face): one live class per
  // HANDLE-exported struct. The construction (`new`/`fromValue`) builds and
  // wraps; the field accessors read and write through the held pointer; the
  // type's `pub` methods delegate into the method wrappers (their argument
  // and result law written once there); `dispose()` / `[Symbol.dispose]()`
  // release once, refusing a second use by name; the FinalizationRegistry
  // is the fallback release for an instance the host GC'd undisposed. The
  // instance joins the module's live-handle table at construction (the
  // registry the walk's accept half reads).
  for (const face of handleFaces) {
    emit(`  class ${face.jsName} {`);
    emit("    #ptr;");
    emit("    #disposed;");
    emit("    constructor(ptr) {");
    emit("      this.#ptr = ptr;");
    emit("      this.#disposed = false;");
    emit(
      `      __handleFin.register(this, { name: ${JSON.stringify(face.jsName)}, ptr }, this);`,
    );
    emit("    }");
    emit(`    static __rhoAccept(fn, param, v) {`);
    emit(
      `      if (!(v instanceof ${face.jsName})) fail(fn, param, ${JSON.stringify(`a live ${face.jsName} handle (an instance of the ${face.jsName} class)`)});`,
    );
    emit("      if (v.#disposed) {");
    emit(
      `        throw new TypeError(\`\${fn}: parameter '\${param}' is a disposed ${face.jsName} — use after dispose is refused (the instance was released; construct a new ${face.jsName})\`);`,
    );
    emit("      }");
    emit("      return v.#ptr;");
    emit("    }");
    emit(`    static __rhoWrap(ptr) { return new ${face.jsName}(ptr); }`);
    emit(`    static new(fields) {`);
    emit(
      `      checkV(${JSON.stringify(`${face.jsName}.new`)}, ${JSON.stringify("fields")}, ${face.desc}, fields, "");`,
    );
    emit(`      return new ${face.jsName}(buildV(${face.desc}, fields));`);
    emit("    }");
    emit(`    static fromValue(obj) {`);
    emit(
      `      checkV(${JSON.stringify(`${face.jsName}.fromValue`)}, ${JSON.stringify("obj")}, ${face.desc}, obj, "");`,
    );
    emit(`      return new ${face.jsName}(buildV(${face.desc}, obj));`);
    emit("    }");
    for (const f of face.value.fields) {
      const keyOk = TS_IDENTIFIER.test(f.name) && !TS_RESERVED.has(f.name);
      const key = keyOk ? f.name : JSON.stringify(f.name);
      const fidx = face.value.fields.indexOf(f);
      emit(`    get ${key}() {`);
      emit(
        `      if (this.#disposed) throw new TypeError(${JSON.stringify(`${face.jsName}.${f.name}: use after dispose is refused — the instance was released; construct a new ${face.jsName}`)});`,
      );
      emit(
        `      return readSlot(${face.desc}.f[${fidx}][2], this.#ptr, ${face.desc}.f[${fidx}][1]);`,
      );
      emit("    }");
      emit(`    set ${key}(v) {`);
      emit(
        `      if (this.#disposed) throw new TypeError(${JSON.stringify(`${face.jsName}.${f.name}: use after dispose is refused — the instance was released; construct a new ${face.jsName}`)});`,
      );
      emit(
        `      checkV(${JSON.stringify(`${face.jsName}.${f.name}=`)}, ${JSON.stringify(f.name)}, ${face.desc}.f[${fidx}][2], v, "");`,
      );
      const fk = f.value.kind;
      const fieldIsPointer = fk !== "scalar";
      if (fieldIsPointer) {
        emit(`      const { view } = V();`);
        emit(
          `      const old = view.getUint32(this.#ptr + ${face.desc}.f[${fidx}][1], true);`,
        );
      }
      emit(
        `      setSlot(this.#ptr, ${face.desc}.f[${fidx}][1], ${face.desc}.f[${fidx}][2], v);`,
      );
      if (fieldIsPointer) {
        emit(`      if (old !== 0) FREE(old);`);
      }
      emit("    }");
    }
    for (const m of face.methods) {
      const params = m.params.slice(1).map((_, i) => `arg${i + 1}`);
      const argList = ["this", ...params].join(", ");
      emit(`    ${m.member}(${params.join(", ")}) {`);
      emit("      if (this.#disposed) {");
      emit(
        `        throw new TypeError(${JSON.stringify(`${face.jsName}.${m.member}: use after dispose is refused — the instance was released; construct a new ${face.jsName}`)});`,
      );
      emit("      }");
      emit(
        `      return __rho_m_${m.exportName.replace(/\./g, "_")}(${argList});`,
      );
      emit("    }");
    }
    emit("    dispose() {");
    emit("      if (this.#disposed) {");
    emit(
      `        throw new TypeError(${JSON.stringify(`${face.jsName}.dispose: use after dispose is refused — the instance was already released`)});`,
    );
    emit("      }");
    emit("      this.#disposed = true;");
    emit("      __handleFin.unregister(this);");
    emit("      RELEASE(this.#ptr);");
    emit("      this.#ptr = 0;");
    emit("    }");
    emit("    [Symbol.dispose]() { this.dispose(); }");
    emit("  }");
    emit(`  __handles.set(${JSON.stringify(face.jsName)}, {`);
    emit(
      `    accept: (fn, param, v) => ${face.jsName}.__rhoAccept(fn, param, v),`,
    );
    emit(`    wrap: (ptr) => ${face.jsName}.__rhoWrap(ptr),`);
    emit("  });");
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
  for (const face of handleFaces) {
    emit(`    ${face.jsName},`);
  }
  if (hasViews) {
    emit("    release,");
  }
  if (hasReset) {
    emit("    reset,");
  }
  // The declared surface the standalone package shape re-exports directly:
  // the same rows the module interface spells, in its order. The raw
  // `memory` binding has no declaration row, so it stays reachable through
  // the module object alone.
  const moduleMembers: string[] = [
    ...new Set([
      ...walked!.methods.map((m) => m.name),
      ...(hasViews ? ["release"] : []),
      ...(hasReset ? ["reset"] : []),
      ...(hasProcImports ? ["setCancelled"] : []),
      "liveObjects",
      "buildId",
      "trapState",
      ...typeClasses.map((t) => t.jsName),
      ...handleFaces.map((f) => f.jsName),
    ]),
  ];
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
    emit(
      "    setCancelled: (flag = true) => { PROC_CANCELLED = flag !== false; },",
    );
  }
  emit("    liveObjects: () => M.__rho_live_objects(),");
  // The instance's linear memory — the surface the threads tier's hosts
  // need (the worker pool's callers hand `module.memory` to their pool so
  // main and every worker share one linear memory), and the surface the
  // declarations' lib shape already spells.
  emit("    memory: MEM,");
  emit("  };");
  emit("}");

  // Compile once, instantiate many: `compile()` answers the compiled
  // WebAssembly.Module (the expensive step, gated against this glue's ABI
  // pair the way load gates it), and `load()` accepts one — every
  // instance from the same module carries its own linear memory, heap and
  // leak counter. The gate reads the module's own custom section, so the
  // mismatch refusal names both pairs before anything instantiates.
  emit(`export function ${names.compile}(source) {`);
  emit("  const module = compileRhoModule(source);");
  emit(
    `  checkAbiVersion(module, { major: ${abi.abiVersion.major}, minor: ${abi.abiVersion.minor} }, true);`,
  );
  emit("  return module;");
  emit("}");

  const dts = generateGlueDeclarations(walked!, {
    moduleName: opts.moduleName,
    ...(charStrings.size > 0 ? { charStrings } : {}),
    ...(hasViews ? { views: resolved } : {}),
    ...(resultValues.size > 0 ? { results: resultValues } : {}),
    ...(hasReset ? { reset: true } : {}),
    ...(hasProcImports ? { process: true } : {}),
    ...(opts?.wasmName !== undefined ? { wasmName: opts.wasmName } : {}),
    ...(opts?.inlineBytes !== undefined
      ? { inlineBytes: opts.inlineBytes }
      : {}),
    ...(dynamic !== undefined ? { dynamic } : {}),
    ...(hasTypeClasses
      ? {
          typeClasses: [
            ...typeClasses
              .filter((t) => t.kind === "struct")
              .map((t) => ({ jsName: t.jsName, kind: t.kind, value: t.value })),
            ...typeClasses
              .filter((t) => t.kind === "enum")
              .map((t) => ({ jsName: t.jsName, kind: t.kind, value: t.value })),
          ],
        }
      : {}),
    ...(hasHandleFaces
      ? {
          handleFaces: handleFaces.map((f) => ({
            jsName: f.jsName,
            value: f.value,
            methods: f.methods.map((m) => ({
              member: m.member,
              params: m.params,
              paramNames: m.paramNames,
              ...(m.paramDefaults !== undefined
                ? { paramDefaults: m.paramDefaults }
                : {}),
              ...(m.result !== undefined ? { result: m.result } : {}),
            })),
          })),
        }
      : {}),
  });

  return {
    js: lines.map((line) => `${line}\n`).join(""),
    dts: dts.text,
    exports: dts.exports,
    skipped,
    moduleMembers,
  };
}
