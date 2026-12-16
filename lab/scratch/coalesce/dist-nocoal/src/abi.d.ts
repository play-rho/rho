/**
 * The `rho_abi` custom section's reader: the metadata block every compiled
 * module carries — the format version, the compiler version, and one entry
 * per export with its boundary signature in rho's own terms (an i32 parameter
 * reads back as the scalar `"i32"`, a string parameter as the rich
 * `"string"`, not the pair of wasm i32s it rides).
 *
 * The layout this implements (version 5, as the emitter writes it in
 * wasm/emit.ts and `tools/reliability.test.mjs` parses it by hand): a u32
 * format version, the compiler version string (u32 byte length + bytes),
 * then a u32 export count and, per export, the name, an export-kind byte
 * (0 fn, 2 memory), a u32 parameter count with one value per parameter, and
 * a has-result byte with the result value when it is set; then a u32 import
 * count and, per import, the module name, the field name, the parameter
 * values and the optional result — the boundary signatures of the module's
 * reachable `extern` declarations, so a binding generator types the host
 * functions the module expects. A VALUE encodes as one kind byte — 0 scalar
 * (the rho prim name follows as a string), 1 string, 2 bytes, 3 array-byte,
 * and the composite kinds version 5 added, each spelling its own shape so a
 * host builds and reads the module's heap objects without re-implementing
 * the layout rules: 4 struct (the name, then [u32 size][u32 type tag][u32
 * field count], then per field the field name, its absolute byte offset from
 * the object start, and the field's VALUE — offsets recorded, never
 * recomputed); 5 enum (the name, then [u32 size][u32 type tag][u32 variant
 * count], then per variant the name, a u32 payload count, and per payload an
 * absolute offset plus its VALUE; the variant's tag is its declaration
 * index, riding the variant-tag word at +12); 6 option ([u32 size][u32 type
 * tag] and the inner VALUE — the Some payload's slot sits at +16, None is
 * variant tag 1); 7 result ([u32 size][u32 type tag] and the ok then the
 * err VALUE — Ok is variant tag 0 with its payload at +16, Err is variant
 * tag 1 with its payload at +16). The struct/enum names are the declared
 * names, so a declaration generator spells a named interface/union without
 * re-deriving one. Version 1 recorded bare scalar names; version 2 extended
 * the value encoding to the rich boundary kinds; version 4 added the import
 * table (3 was the byte-packed Array[byte] law, no layout change); version
 * 5 added the composite kinds — the value encoding grew recursive payloads,
 * which is a wire-format change, so the version moved. A reader that only
 * implements an earlier version refuses a later section loudly rather than
 * guessing.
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
import type { RhoType } from "./types.js";
/**
 * The boundary value kinds the `rho_abi` section records, with the one-byte
 * codes the payload spells them in. `scalar` is a wasm-native value whose rho
 * prim name rides the payload; `string`, `bytes` and `array-byte` are the
 * heap-backed kinds that cross the boundary as a pointer/length pair with the
 * `rho_abi_alloc`/`rho_abi_free` ownership contract (see wasm/emit.ts);
 * `struct`, `enum`, `option` and `result` (version 5) are the composite
 * kinds — heap objects like the buffer kinds, one pointer at the wasm level,
 * whose section payload spells the shape (fields/variants/inner values with
 * their absolute offsets) a host needs to build and read them through the
 * `rho_abi_alloc_obj`/`rho_abi_free` pair.
 */
export declare const ABI_VALUE_KIND_CODES: {
    readonly scalar: 0;
    readonly string: 1;
    readonly bytes: 2;
    readonly "array-byte": 3;
    readonly struct: 4;
    readonly enum: 5;
    readonly option: 6;
    readonly result: 7;
};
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
     * offset from the object start (slots begin at +16, after the variant tag
     * at +12). Empty for a payload-less variant.
     */
    payloads: {
        offset: number;
        value: RhoAbiValueType;
    }[];
}
/** One value in an export's boundary signature, as the section records it. */
export type RhoAbiValueType = {
    /** A wasm-native scalar. */
    kind: "scalar";
    /** The rho prim name (`"i32"`, `"byte"`, ...). */
    name?: string;
} | {
    kind: "string";
} | {
    kind: "bytes";
} | {
    kind: "array-byte";
} | {
    kind: "struct";
    /** The struct's declared name (a monomorphized generic keeps its mangled key). */
    name: string;
    /** The object's total size in bytes (the `rho_abi_alloc_obj` size argument). */
    size: number;
    /** The object's runtime type tag (the `rho_abi_alloc_obj` tag argument). */
    tag: number;
    fields: RhoAbiStructField[];
} | {
    kind: "enum";
    /** The enum's declared name (a monomorphized generic keeps its mangled key). */
    name: string;
    size: number;
    tag: number;
    /** The variants in declaration order; a variant's tag is its index here. */
    variants: RhoAbiEnumVariant[];
} | {
    kind: "option";
    size: number;
    tag: number;
    /** The `Some` payload's value; `None` carries none (and reads as `null`). */
    inner: RhoAbiValueType;
} | {
    kind: "result";
    size: number;
    tag: number;
    /** The `Ok` payload's value (variant tag 0, slot at +16). */
    ok: RhoAbiValueType;
    /** The `Err` payload's value (variant tag 1, slot at +16). */
    err: RhoAbiValueType;
};
/** The object-shaped kinds, which carry a size and a runtime type tag. */
export type RhoAbiObjectKind = "struct" | "enum" | "option" | "result";
/** True when the value is one of the object-shaped composite kinds. */
export declare function isObjectValue(value: RhoAbiValueType): value is Extract<RhoAbiValueType, {
    size: number;
}>;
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
export declare const RHO_SCALAR_TS_TYPES: Readonly<Record<string, string>>;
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
export declare const RHO_RICH_TS_TYPES: Readonly<Record<"string" | "bytes" | "array-byte", string>>;
/**
 * The TypeScript type a boundary value spells with in a declaration, or
 * undefined when the value is outside the boundary table. The composite
 * kinds (`struct`, `enum`, `option`, `result`) spell as `number` — the RAW
 * pointer protocol a direct host implements (the object pointer, shape in
 * the section); the ES-module glue's own declarations spell them with their
 * natural named types, built in the CLI's glue generator from the section's
 * shape records. With the `"glue-import"` flavor — the generated ES-module
 * glue's IMPORT side — a rich result additionally spells `| null`: the host
 * may answer `null`/`undefined` to report allocation failure (the glue's
 * wrapper crosses it as 0 and the call traps with the kind-6 record), and
 * the declarations must name that one legal null. Parameters never take the
 * union: a rich parameter is borrowed for the call only, never null — so
 * the flavor only changes results, and scalars spell exactly as the plain
 * flavor does (a rich scalar's own `| null` law does not exist). Composite
 * kinds never ride an extern (the checker keeps externs at the flat
 * scalar/buffer set), so the flavor never meets one.
 */
export declare function rhoValueTsType(value: RhoAbiValueType, flavor?: "glue-import"): string | undefined;
/**
 * The boundary value a rho type maps to when it may cross the wasm boundary
 * of this milestone, or undefined when it may not. Scalars — `char` included,
 * riding the wasm i32 its code point occupies and read back by its own name,
 * the same way `byte` and `bool` are — and `string` cross as parameters and
 * results; `Bytes` and `Array[byte]` (whose object layout matches `Bytes`:
 * 24-byte object, len at +12, cap at +16, indirect data pointer at +20 — see
 * ir.ts) cross the same way. The composite kinds (version 5) cross the same
 * one-pointer way: a struct or a user enum crosses as the heap object it
 * already is (shape in the section), `Option[T]` and `Result[T, E]` as the
 * built-in enums they lower to, with their own kinds so the glue spells the
 * absence/failure mapping (`T | null`, a typed throw) rather than a generic
 * tagged object. Wider arrays, maps, sets, fn types and dyn objects stay
 * outside: no mapping layer exists for them yet.
 *
 * `nested` marks a position INSIDE a composite (a struct field, an enum
 * payload, an Option's inner value): the error-throwing `Result` mapping
 * only works at a signature's top level — a nested `Err` has no throw to
 * ride — so a nested `Result` (and an `Option` whose inner is one) is
 * outside the boundary set for now. For the same round-trip reason an
 * `Option` may not wrap another `Option`: both read as `null` in JS and the
 * arms would collide. Weak fields and payloads stay outside too (a weak
 * reference is not an owned value; the host would free what it does not
 * own). This ONE table is the whole boundary value set — the checker's
 * export and extern signature rules, the emitter's rich-boundary detection
 * and the section writer all read it, so the two crossing surfaces can
 * never drift apart. A `char` needs no section format change — it rides the
 * existing scalar encoding (kind byte plus prim name).
 */
export declare function boundaryAbiValue(type: RhoType, nested?: boolean): RhoAbiValueType | undefined;
/**
 * Decode a compiled module's `rho_abi` section, or return undefined when
 * there is nothing readable: no such custom section, any overrun or bad byte
 * in one (truncated payload, an unknown kind, trailing bytes after the
 * last export), or a format version other than `RHO_ABI_VERSION`, whose
 * layout would be guessed at. Custom sections other than `rho_abi` are
 * stepped over; where several name themselves `rho_abi`, the first decides.
 */
export declare function readRhoAbi(wasm: Uint8Array): RhoAbi | undefined;
//# sourceMappingURL=abi.d.ts.map