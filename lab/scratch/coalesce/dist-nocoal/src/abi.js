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
import { RHO_ABI_VERSION } from "./host.js";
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
export const ABI_VALUE_KIND_CODES = {
    scalar: 0,
    string: 1,
    bytes: 2,
    "array-byte": 3,
    struct: 4,
    enum: 5,
    option: 6,
    result: 7,
};
/** True when the value is one of the object-shaped composite kinds. */
export function isObjectValue(value) {
    return value.kind === "struct" || value.kind === "enum" || value.kind === "option" || value.kind === "result";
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
export const RHO_SCALAR_TS_TYPES = {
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
 * memory-backed view) is the honest type. The composite kinds have no cell
 * here on purpose: `rhoValueTsType` spells them through the RAW pointer law
 * (one `number`), and the glue flavor names them with its own generated
 * interfaces instead of this table.
 */
export const RHO_RICH_TS_TYPES = {
    string: "string",
    bytes: "Uint8Array",
    "array-byte": "Uint8Array",
};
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
export function rhoValueTsType(value, flavor) {
    if (value.kind === "scalar") {
        const base = RHO_SCALAR_TS_TYPES[value.name ?? ""];
        if (base === undefined)
            return undefined;
        return base;
    }
    if (value.kind === "string" || value.kind === "bytes" || value.kind === "array-byte") {
        const base = RHO_RICH_TS_TYPES[value.kind];
        if (flavor === "glue-import")
            return `${base} | null`;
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
export function boundaryAbiValue(type, nested = false) {
    if (type.kind === "prim") {
        if (RHO_SCALAR_TS_TYPES[type.name] !== undefined && type.name !== "unit") {
            return { kind: "scalar", name: type.name };
        }
        if (type.name === "string")
            return { kind: "string" };
        return undefined;
    }
    if (type.kind === "bytes")
        return { kind: "bytes" };
    if (type.kind === "array" && type.elem.kind === "prim" && type.elem.name === "byte") {
        return { kind: "array-byte" };
    }
    if (nested) {
        // Inside a composite: no Result (the throw mapping cannot nest), no
        // weak reference (the host would read a borrow it does not own).
        if (type.kind === "weak")
            return undefined;
        if (type.kind === "enum" && type.def.genericBase === "Result")
            return undefined;
        if (type.kind === "enum" && type.def.genericBase === "Option") {
            // Option[Option[T]] collapses: both None and Some(None) read as null.
            const inner = type.def.typeArgs?.[0];
            if (inner === undefined || inner.kind === "enum" && inner.def.genericBase === "Option")
                return undefined;
            const innerValue = boundaryAbiValue(inner, true);
            return innerValue === undefined ? undefined : { kind: "option", size: type.def.size, tag: type.def.typeId, inner: innerValue };
        }
        if (type.kind === "struct") {
            const fields = [];
            for (const field of type.def.fields) {
                const value = boundaryAbiValue(field.type, true);
                if (value === undefined)
                    return undefined;
                fields.push({ name: field.name, offset: field.offset, value });
            }
            return { kind: "struct", name: type.def.name, size: type.def.size, tag: type.def.typeId, fields };
        }
        if (type.kind === "enum") {
            const variants = [];
            for (const variant of type.def.variants) {
                const payloads = [];
                for (const slot of variant.slots) {
                    const value = boundaryAbiValue(slot.type, true);
                    if (value === undefined)
                        return undefined;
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
            const value = boundaryAbiValue(type, true);
            return value !== undefined && value.kind === "option" ? value : undefined;
        }
        if (type.def.genericBase === "Result") {
            const okType = type.def.typeArgs?.[0];
            const errType = type.def.typeArgs?.[1];
            if (okType === undefined || errType === undefined)
                return undefined;
            const ok = boundaryAbiValue(okType, true);
            const err = boundaryAbiValue(errType, true);
            if (ok === undefined || err === undefined)
                return undefined;
            return { kind: "result", size: type.def.size, tag: type.def.typeId, ok, err };
        }
        const value = boundaryAbiValue(type, true);
        return value !== undefined && value.kind === "enum" ? value : undefined;
    }
    if (type.kind === "struct") {
        const value = boundaryAbiValue(type, true);
        return value !== undefined && value.kind === "struct" ? value : undefined;
    }
    return undefined;
}
/** Export kind bytes, as the wasm export section spells them. */
const KIND_FN = 0x00;
const KIND_MEMORY = 0x02;
/** The value-kind codes back to their names, indexed by the byte itself. */
const KIND_BY_CODE = [];
for (const [kind, code] of Object.entries(ABI_VALUE_KIND_CODES)) {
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
export function readRhoAbi(wasm) {
    // Every helper below abandons the parse on the first surprise; the walk's
    // own signal stays internal, and the caller only ever sees undefined.
    class AbiOverrun extends Error {
    }
    let p = 8; // the fixed magic + version header, as readRhoAbiVersion walks it
    const readByte = () => {
        if (p >= wasm.length)
            throw new AbiOverrun();
        return wasm[p++];
    };
    const readU32 = () => {
        let result = 0;
        let shift = 0;
        for (;;) {
            const byte = readByte();
            result |= (byte & 0x7f) << shift;
            shift += 7;
            if ((byte & 0x80) === 0)
                return result;
        }
    };
    const readName = () => {
        const len = readU32();
        if (p + len > wasm.length)
            throw new AbiOverrun();
        let text = "";
        for (let i = 0; i < len; i++)
            text += String.fromCharCode(wasm[p++]);
        return text;
    };
    /** Decode one boundary value: a kind byte, plus the kind's own payload. */
    const readValue = () => {
        const kind = KIND_BY_CODE[readByte()];
        if (kind === undefined)
            throw new AbiOverrun();
        if (kind === "scalar")
            return { kind, name: readName() };
        if (kind === "string")
            return { kind: "string" };
        if (kind === "bytes")
            return { kind: "bytes" };
        if (kind === "array-byte")
            return { kind: "array-byte" };
        if (kind === "struct") {
            const name = readName();
            const size = readU32();
            const tag = readU32();
            const count = readU32();
            const fields = [];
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
            const variants = [];
            for (let i = 0; i < count; i++) {
                const variantName = readName();
                const payloadCount = readU32();
                const payloads = [];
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
            return { kind, size, tag, inner: readValue() };
        }
        // kind === "result": the ok VALUE then the err VALUE.
        const size = readU32();
        const tag = readU32();
        const ok = readValue();
        const err = readValue();
        return { kind, size, tag, ok, err };
    };
    try {
        while (p < wasm.length) {
            const id = readByte();
            const size = readU32();
            const bodyEnd = p + size;
            // A section body must fit in the module; anything else is a malformed
            // binary (this also rules out a corrupt size rewinding the cursor).
            if (bodyEnd > wasm.length)
                return undefined;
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
    }
    catch {
        return undefined;
    }
    /** Decode the `rho_abi` payload spanning [p, end); `p` is the closure's cursor. */
    function parsePayload(end) {
        const version = readU32();
        // The layout below is version 4's; a different version is not guessed at.
        if (version !== RHO_ABI_VERSION)
            throw new AbiOverrun();
        const compilerVersion = readName();
        const count = readU32();
        const exports = [];
        for (let k = 0; k < count; k++) {
            const name = readName();
            const kindByte = readByte();
            if (kindByte !== KIND_FN && kindByte !== KIND_MEMORY)
                throw new AbiOverrun();
            const paramCount = readU32();
            const params = [];
            for (let i = 0; i < paramCount; i++)
                params.push(readValue());
            const hasResult = readByte();
            if (hasResult !== 0 && hasResult !== 1)
                throw new AbiOverrun();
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
        const imports = [];
        for (let k = 0; k < importCount; k++) {
            const impModule = readName();
            const impName = readName();
            const paramCount = readU32();
            const params = [];
            for (let i = 0; i < paramCount; i++)
                params.push(readValue());
            const hasResult = readByte();
            if (hasResult !== 0 && hasResult !== 1)
                throw new AbiOverrun();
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
        if (p !== end)
            throw new AbiOverrun();
        return { version, compilerVersion, exports, imports };
    }
}
//# sourceMappingURL=abi.js.map