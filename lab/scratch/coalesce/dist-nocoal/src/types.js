/**
 * Type representations for the rho type checker.
 * Nominal typing: struct and enum types are identified by their declaration object.
 */
/** Wasm-level representation of a rho type ("none" = no runtime value). */
export function wasmOf(type) {
    switch (type.kind) {
        case "prim":
            return type.wasm;
        case "struct":
        case "enum":
        case "weak":
        case "array":
        case "bytes":
        case "map":
        case "set":
        case "fn":
        case "dyn":
            return "i32"; // heap pointers
        case "error":
            return "i32";
    }
}
/**
 * Whether this is the 128-bit SIMD vector primitive `V128`. It is a pure
 * value type like f64 — never heap-allocated, never reference-counted — and
 * the checker refuses every construct that would place one in memory or at
 * the JS boundary (see the V128 refusal list in the checker and the spec's
 * Type System section). The surface spelling is `V128` (PascalCase like
 * `Bytes`); this internal name is the wasm width.
 */
export function isV128(type) {
    return type.kind === "prim" && type.name === "v128";
}
/** Whether values of this type live on the heap and participate in reference counting. */
export function isHeap(type) {
    switch (type.kind) {
        case "prim":
            return type.heap;
        case "struct":
        case "enum":
        case "weak":
        case "array":
        case "bytes":
        case "map":
        case "set":
        case "fn":
        case "dyn":
            return true;
        case "error":
            return false;
    }
}
export function isWeak(type) {
    return type.kind === "weak";
}
export function isNumeric(type) {
    return (type.kind === "prim" &&
        (type.name === "i32" ||
            type.name === "i64" ||
            type.name === "f32" ||
            type.name === "f64" ||
            type.name === "byte"));
}
export function isIntLike(type) {
    return (type.kind === "prim" &&
        (type.name === "i32" || type.name === "i64" || type.name === "byte"));
}
export function isFloatLike(type) {
    return type.kind === "prim" && (type.name === "f32" || type.name === "f64");
}
/** Whether a value of this type can be embedded in a string with `${...}` (every primitive but unit and V128). */
export function isFormattable(type) {
    if (type.kind === "prim" && type.name === "v128")
        return false; // print/interp refused loudly
    return type.kind === "prim" && type.name !== "unit";
}
export function isError(type) {
    return type !== undefined && type.kind === "error";
}
/**
 * Nominal type equality. Struct/enum types are identical when they share the same def.
 */
export function typesEqual(a, b) {
    if (a.kind === "error" || b.kind === "error")
        return true; // poison unifies with anything
    if (a.kind !== b.kind)
        return false;
    if (a.kind === "prim" && b.kind === "prim")
        return a.name === b.name;
    if (a.kind === "struct" && b.kind === "struct")
        return a.def === b.def;
    if (a.kind === "enum" && b.kind === "enum")
        return a.def === b.def;
    if (a.kind === "weak" && b.kind === "weak")
        return typesEqual(a.inner, b.inner);
    if (a.kind === "array" && b.kind === "array")
        return typesEqual(a.elem, b.elem);
    if (a.kind === "bytes" && b.kind === "bytes")
        return true;
    if (a.kind === "map" && b.kind === "map")
        return typesEqual(a.key, b.key) && typesEqual(a.val, b.val);
    if (a.kind === "set" && b.kind === "set")
        return typesEqual(a.elem, b.elem);
    if (a.kind === "fn" && b.kind === "fn") {
        return (a.params.length === b.params.length &&
            a.params.every((p, i) => typesEqual(p, b.params[i])) &&
            typesEqual(a.ret, b.ret));
    }
    if (a.kind === "dyn" && b.kind === "dyn")
        return a.traitName === b.traitName;
    return false;
}
export function typeName(type) {
    switch (type.kind) {
        case "prim":
            // The SIMD primitive's surface spelling is PascalCase, like `Bytes`
            // (diagnostics and mangled names print this).
            return type.name === "v128" ? "V128" : type.name;
        case "struct":
            return type.def.name;
        case "enum":
            return type.def.name;
        case "weak":
            return `weak[${typeName(type.inner)}]`;
        case "array":
            return `Array[${typeName(type.elem)}]`;
        case "bytes":
            return "Bytes";
        case "map":
            return `Map[${typeName(type.key)}, ${typeName(type.val)}]`;
        case "set":
            return `Set[${typeName(type.elem)}]`;
        case "fn":
            return `(${type.params.map(typeName).join(", ")}) -> ${typeName(type.ret)}`;
        case "dyn":
            return `dyn ${type.traitName}`;
        case "error":
            return "<error>";
    }
}
/** Object header size in bytes: strong_rc (u32) + weak_rc (u32). */
export const HEADER_SIZE = 8;
/** Slot following the header for the runtime type tag (u32). */
export const TYPE_TAG_OFFSET = 8;
/** Reserved runtime type tags for built-in heap objects. */
export const STRING_TYPE_TAG = 0;
export const ARRAY_TYPE_TAG = 1;
export const ARRAY_HEAP_TYPE_TAG = 2;
export const BYTES_TYPE_TAG = 3;
export const MAP_TYPE_TAG = 4;
export const MAP_KHEAP_TYPE_TAG = 5;
export const MAP_VHEAP_TYPE_TAG = 6;
export const MAP_KVHEAP_TYPE_TAG = 7;
export const SET_TYPE_TAG = 8;
export const SET_HEAP_TYPE_TAG = 9;
/**
 * Byte-packed scalar arrays (`Array[byte]`): the element buffer holds cap
 * BYTES, one byte per element, so the disposal walk recycles it at cap * 1 —
 * the shared scalar-array tag would state cap * 4, a class above the block's
 * true capacity, which the free-list law forbids.
 */
export const ARRAY_BYTE_TYPE_TAG = 10;
export function alignTo(offset, align) {
    return Math.ceil(offset / align) * align;
}
/** Field alignment for a rho type when stored inside a heap object. */
export function alignOfType(type) {
    const wasm = wasmOf(type);
    if (wasm === "i64" || wasm === "f64")
        return 8;
    if (wasm === "v128")
        return 16; // never reached: V128 is refused inside heap objects
    return 4;
}
/** Size in bytes of a rho type when stored inside a heap object. */
export function sizeOfType(type) {
    const wasm = wasmOf(type);
    switch (wasm) {
        case "i64":
        case "f64":
            return 8;
        case "v128":
            return 16; // never reached: V128 is refused inside heap objects
        case "none":
            return 0;
        default:
            return 4;
    }
}
/**
 * Lay out struct fields. Fields start after the 8-byte RC header + 4-byte type tag.
 */
export function layoutStructFields(fields, typeId) {
    const layouts = [];
    let cursor = TYPE_TAG_OFFSET + 4;
    for (const field of fields) {
        const align = alignOfType(field.type);
        const size = sizeOfType(field.type);
        const offset = alignTo(cursor, align);
        layouts.push({
            name: field.name,
            type: field.type,
            offset,
            align,
            size,
            heap: isHeap(field.type),
            weak: isWeak(field.type),
        });
        cursor = offset + size;
    }
    const size = alignTo(cursor, 8);
    return {
        kind: "struct",
        name: "",
        nameSpan: { start: 0, end: 0 },
        fields: layouts,
        size,
        typeId,
    };
}
/**
 * Index of the first field named `name` in `def.fields`, or -1 when absent —
 * the same first-occurrence semantics as scanning the array with `find`, kept
 * even on the duplicate-field error path where a declaration carries two
 * fields of one name. Backed by the def's lazy `byName` memo: O(F) once, O(1)
 * afterwards, so a literal with F fields costs O(F) overall instead of O(F^2).
 */
export function structFieldIndex(def, name) {
    let byName = def.byName;
    if (byName === undefined) {
        byName = new Map();
        for (let i = 0; i < def.fields.length; i++) {
            const fieldName = def.fields[i].name;
            if (!byName.has(fieldName))
                byName.set(fieldName, i);
        }
        def.byName = byName;
    }
    const index = byName.get(name);
    return index === undefined ? -1 : index;
}
/**
 * Lay out enum variants. Layout: header (8) + type tag (4) + variant tag (4),
 * then the payload slots packed one after another (each aligned by its wasm
 * type, the same rule `layoutStructFields` uses). The enum size accommodates
 * the largest variant payload area.
 */
export function layoutEnumVariants(variants, typeId) {
    const layouts = [];
    const payloadBase = alignTo(TYPE_TAG_OFFSET + 8, 8); // variant tag at +12, payloads from +16
    let maxPayloadEnd = payloadBase + 4;
    for (const variant of variants) {
        const types = variant.payloads ?? [];
        const slots = [];
        let cursor = payloadBase;
        for (const payload of types) {
            const align = alignOfType(payload);
            const size = sizeOfType(payload);
            const offset = alignTo(cursor, align);
            slots.push({
                type: payload,
                offset,
                align,
                size,
                heap: isHeap(payload),
                weak: isWeak(payload),
            });
            cursor = offset + size;
        }
        if (cursor > maxPayloadEnd)
            maxPayloadEnd = cursor;
        const layout = {
            name: variant.name,
            payloads: types,
            slots,
        };
        const single = types.length === 1 ? types[0] : undefined;
        if (single !== undefined) {
            layout.payload = single; // legacy single-payload view
        }
        layouts.push(layout);
    }
    const size = alignTo(maxPayloadEnd, 8);
    return {
        kind: "enum",
        name: "",
        nameSpan: { start: 0, end: 0 },
        variants: layouts,
        size,
        typeId,
    };
}
/**
 * Lay out a closure object's capture area. The object is header (8) + type tag
 * (4) + function table slot (4), with captures packed from +16 under the same
 * alignment rule `layoutStructFields` applies to struct fields (i64/f64
 * 8-aligned, everything else 4).
 */
export function layoutClosureCaptures(captureTypes, typeId) {
    const layouts = [];
    let cursor = TYPE_TAG_OFFSET + 8; // fn table slot lives at +12; captures start at +16
    captureTypes.forEach((type, index) => {
        const align = alignOfType(type);
        const size = sizeOfType(type);
        const offset = alignTo(cursor, align);
        layouts.push({
            name: `cap${index}`,
            type,
            offset,
            align,
            size,
            heap: isHeap(type),
            weak: isWeak(type),
        });
        cursor = offset + size;
    });
    return {
        kind: "closure",
        typeId,
        captures: layouts,
        size: alignTo(cursor, 8),
    };
}
/**
 * Type context: interns primitive types and registers user-declared structs and enums.
 */
export class TypeContext {
    prims = new Map();
    named = new Map();
    fns = new Map();
    dyns = new Map();
    closureLayouts = new Map();
    /** Heap cell layouts for mutably captured variables, keyed by value type. */
    cellLayouts = new Map();
    nextTypeId = 16;
    constructor() {
        const primDefs = [
            ["i32", "i32", false],
            ["i64", "i64", false],
            ["f32", "f32", false],
            ["f64", "f64", false],
            ["bool", "i32", false],
            ["byte", "i32", false],
            ["char", "i32", false],
            ["string", "i32", true],
            ["unit", "none", false],
            ["v128", "v128", false],
        ];
        for (const [name, wasm, heap] of primDefs) {
            const t = { kind: "prim", name, wasm, heap };
            this.prims.set(name, t);
            // V128 is registered under its PascalCase surface spelling only: the
            // lowercase internal name is not a type the language accepts, so a
            // stray `v128` in source is a loud unknown-type error, not an alias.
            this.named.set(name === "v128" ? "V128" : name, t);
        }
        this.named.set("Bytes", { kind: "bytes" });
    }
    prim(name) {
        const t = this.prims.get(name);
        if (!t)
            throw new Error(`unknown primitive type: ${name}`);
        return t;
    }
    /** Surface spellings of all primitive types (for declaration-time name validation). */
    primNames() {
        return new Set([...this.prims.keys()].map((name) => (name === "v128" ? "V128" : name)));
    }
    get i32() {
        return this.prim("i32");
    }
    get i64() {
        return this.prim("i64");
    }
    get f32() {
        return this.prim("f32");
    }
    get f64() {
        return this.prim("f64");
    }
    get bool() {
        return this.prim("bool");
    }
    get byte() {
        return this.prim("byte");
    }
    get char() {
        return this.prim("char");
    }
    get string() {
        return this.prim("string");
    }
    get unit() {
        return this.prim("unit");
    }
    get bytes() {
        return { kind: "bytes" };
    }
    /** The 128-bit SIMD vector primitive (`V128` at the surface). */
    get v128() {
        return this.prim("v128");
    }
    getOrCreateOption(inner) {
        const key = `Option[${typeName(inner)}]`;
        const existing = this.named.get(key);
        if (existing !== undefined && existing.kind === "enum") {
            return existing;
        }
        const zeroSpan = { start: 0, end: 0 };
        const t = this.defineEnum(key, zeroSpan, [
            { name: "Some", payloads: [inner], nameSpan: zeroSpan },
            { name: "None", nameSpan: zeroSpan },
        ]);
        t.def.genericBase = "Option";
        t.def.typeArgs = [inner];
        return t;
    }
    getOrCreateResult(okType, errType) {
        const key = `Result[${typeName(okType)}, ${typeName(errType)}]`;
        const existing = this.named.get(key);
        if (existing !== undefined && existing.kind === "enum") {
            return existing;
        }
        const zeroSpan = { start: 0, end: 0 };
        const t = this.defineEnum(key, zeroSpan, [
            { name: "Ok", payloads: [okType], nameSpan: zeroSpan },
            { name: "Err", payloads: [errType], nameSpan: zeroSpan },
        ]);
        t.def.genericBase = "Result";
        t.def.typeArgs = [okType, errType];
        return t;
    }
    /** Look up a type by name (primitives included); undefined if not registered. */
    lookup(name) {
        return this.named.get(name);
    }
    /**
     * Register a struct type with the given field types. The returned def is filled
     * in with name/layout so it can be referenced before field types are final.
     */
    defineStruct(name, nameSpan, fieldTypes) {
        const typeId = this.nextTypeId++;
        const def = layoutStructFields(fieldTypes, typeId);
        def.name = name;
        def.nameSpan = nameSpan;
        const t = { kind: "struct", def };
        this.named.set(name, t);
        return t;
    }
    defineEnum(name, nameSpan, variantTypes) {
        const typeId = this.nextTypeId++;
        const def = layoutEnumVariants(variantTypes, typeId);
        def.name = name;
        def.nameSpan = nameSpan;
        const t = { kind: "enum", def };
        this.named.set(name, t);
        return t;
    }
    /**
     * Intern a function type. Function types are structural, so the canonical
     * instance is keyed by the printed type; `typesEqual` still compares
     * structurally, which keeps the two notions independent.
     */
    internFn(params, ret) {
        const key = `${typeName(ret)}<-${params.map(typeName).join("|")}`;
        const existing = this.fns.get(key);
        if (existing !== undefined)
            return existing;
        const t = { kind: "fn", params, ret };
        this.fns.set(key, t);
        return t;
    }
    /**
     * Intern a trait object type by trait name, so every mention of `dyn Shape`
     * in a module resolves to the same object and `typesEqual`'s name compare
     * agrees with pointer identity.
     */
    internDyn(traitName) {
        const key = `dyn ${traitName}`;
        const existing = this.dyns.get(key);
        if (existing !== undefined)
            return existing;
        const t = { kind: "dyn", traitName };
        this.dyns.set(key, t);
        return t;
    }
    /**
     * Intern a tuple type for the given element types. Tuples are anonymous
     * structs: the canonical instance is keyed by its printed spelling
     * (`"(i32, string)"`), its fields are positional (`"0"`, `"1"`, ...) laid
     * out exactly like struct fields, and every pass after the checker treats
     * it through the ordinary struct machinery (allocation, field access, RC,
     * drop dispatch). Two occurrences of the same element-type list share one
     * def, so `typesEqual` stays nominal (same def) and still agrees with the
     * structural spelling.
     */
    tupleType(elems) {
        const key = `(${elems.map(typeName).join(", ")})`;
        const existing = this.named.get(key);
        if (existing !== undefined && existing.kind === "struct" && existing.def.isTuple) {
            return existing;
        }
        const typeId = this.nextTypeId++;
        const zeroSpan = { start: 0, end: 0 };
        const def = layoutStructFields(elems.map((type, index) => ({ name: String(index), type, nameSpan: zeroSpan })), typeId);
        def.name = key;
        def.nameSpan = zeroSpan;
        def.isTuple = true;
        const t = { kind: "struct", def };
        this.named.set(key, t);
        return t;
    }
    /**
     * The heap layout of a `dyn Trait` box holding `payloadType`. The box reuses
     * the closure object shape: header + type tag at +8, the vtable base (a
     * funcref-table slot) at +12 where a closure keeps its hoisted body's slot,
     * and the payload as the single "capture" from +16. Interning the layout per
     * payload type is what lets `rho_drop` release the payload with the existing
     * capture-disposal dispatch — a dying box drops exactly like a closure with
     * one heap capture.
     */
    dynLayout(payloadType) {
        return this.closureLayout([payloadType]);
    }
    /**
     * Intern a closure capture layout for the given capture type list. Two
     * closure sites with the same capture types share one `typeId`, which is
     * what `rho_drop` dispatches on; the layout is created on first use and
     * reused afterwards.
     */
    closureLayout(captureTypes) {
        const key = captureTypes.map(typeName).join("|");
        const existing = this.closureLayouts.get(key);
        if (existing !== undefined)
            return existing;
        const typeId = this.nextTypeId++;
        const def = layoutClosureCaptures(captureTypes, typeId);
        this.closureLayouts.set(key, def);
        return def;
    }
    /**
     * The heap cell type a mutably captured `let mut` variable lives in: a
     * one-field struct (`value: T`) allocated at the declaration. The enclosing
     * function and every capturing closure hold strong references to the cell;
     * `rho_drop` releases the boxed value through the ordinary struct drop
     * dispatch. Cells are invisible to the type system (a boxed variable still
     * has type `T` everywhere) and are not registered as user-writable names.
     */
    cellDef(valueType) {
        const key = typeName(valueType);
        const existing = this.cellLayouts.get(key);
        if (existing !== undefined)
            return existing;
        const typeId = this.nextTypeId++;
        const zeroSpan = { start: 0, end: 0 };
        const def = layoutStructFields([{ name: "value", type: valueType, nameSpan: zeroSpan }], typeId);
        def.name = `Cell[${key}]`;
        this.cellLayouts.set(key, def);
        return def;
    }
    /** All user-declared struct defs (for lowering and code emission). */
    structDefs() {
        const out = [];
        for (const t of this.named.values()) {
            if (t.kind === "struct")
                out.push(t.def);
        }
        return out;
    }
    enumDefs() {
        const out = [];
        for (const t of this.named.values()) {
            if (t.kind === "enum")
                out.push(t.def);
        }
        return out;
    }
    /** Every closure capture layout registered for this module (for emission). */
    closureDefs() {
        return Array.from(this.closureLayouts.values());
    }
    /** Every heap cell layout registered for this module (drop dispatch). */
    cellDefs() {
        return Array.from(this.cellLayouts.values());
    }
}
//# sourceMappingURL=types.js.map