/**
 * Type representations for the rho type checker.
 * Nominal typing: struct and enum types are identified by their declaration object.
 */
import { Span } from "./span.js";
/** Wasm value representations used for rho types. */
export type WasmVal = "i32" | "i64" | "f32" | "f64" | "v128";
export type PrimName = "i32" | "i64" | "f32" | "f64" | "bool" | "byte" | "char" | "string" | "unit" | "v128";
export interface FieldLayout {
    name: string;
    type: RhoType;
    offset: number;
    align: number;
    size: number;
    heap: boolean;
    weak?: boolean;
}
export interface StructDef {
    kind: "struct";
    name: string;
    nameSpan: Span;
    fields: FieldLayout[];
    size: number;
    typeId: number;
    /**
     * For a monomorphized instantiation of a user-generic struct: the bare
     * declared name (`Pair` for `Pair[i32, string]`). Undefined on concrete
     * structs. `name` itself carries the canonical mangled key with arguments.
     */
    genericBase?: string;
    /** Concrete type arguments of the instantiation, parallel to the params. */
    typeArgs?: RhoType[];
    /**
     * True for tuple types: anonymous fixed-size product types written
     * `(T1, T2, ...)`. A tuple IS a struct in every pass that follows — same
     * heap layout, same RC treatment, same drop dispatch — with positional
     * fields named `"0"`, `"1"`, ... and no user-writable name. `name` holds
     * the canonical spelling (`"(i32, string)"`), which is also the key the
     * type is interned under.
     */
    isTuple?: boolean;
    /**
     * Lazy name -> field-index memo over `fields`, built on first lookup by
     * `structFieldIndex`. Struct literals used to rescan the field list per
     * written field, O(F^2) per literal; the memo keeps the common small struct
     * allocation-free until something actually looks a field up by name. The
     * field list never changes after layout, so the memo never goes stale.
     */
    byName?: Map<string, number>;
}
/** Storage of one payload slot inside an enum variant. */
export interface VariantSlotLayout {
    /** Payload type stored in this slot. */
    type: RhoType;
    /** Byte offset from the object start (after the variant tag region). */
    offset: number;
    align: number;
    size: number;
    /** Whether the slot holds a reference-counted heap value. */
    heap: boolean;
    /** Whether the slot holds a weak reference (implies heap). */
    weak: boolean;
}
/** Storage of one payload slot inside an enum variant. */
export interface VariantSlotLayout {
    /** Payload type stored in this slot. */
    type: RhoType;
    /** Byte offset from the object start (after the variant tag region). */
    offset: number;
    align: number;
    size: number;
    /** Whether the slot holds a reference-counted heap value. */
    heap: boolean;
    /** Whether the slot holds a weak reference (implies heap). */
    weak: boolean;
}
export interface VariantLayout {
    name: string;
    /** Payload types in declaration order; empty for payload-less variants. */
    payloads: RhoType[];
    /** Per-slot storage layout, parallel to `payloads`. */
    slots: VariantSlotLayout[];
    /**
     * Legacy single-payload view: set only when `payloads.length === 1`.
     * Kept for out-of-tree display consumers; compiler code must use
     * `payloads` / `slots`.
     */
    payload?: RhoType;
}
export interface EnumDef {
    kind: "enum";
    name: string;
    nameSpan: Span;
    variants: VariantLayout[];
    size: number;
    typeId: number;
    /**
     * For an on-demand instantiation of a generic enum: the bare declared name.
     * `"Option"` / `"Result"` for the built-ins; a user generic enum puts its
     * declared name here (`Tree` for `Tree[i32]`). Undefined on concrete enums.
     */
    genericBase?: string;
    /** Concrete type arguments of the instantiation, parallel to the params. */
    typeArgs?: RhoType[];
}
export type RhoType = PrimType | StructType | EnumType | WeakType | ArrayType | BytesType | MapType | SetType | FnType | DynType | ErrorRhoType;
/**
 * A trait object type, written `dyn Trait`. A value is a pointer-sized heap
 * box: header + type tag, a funcref-table slot at +12 naming the first entry
 * of the (concrete type, trait) vtable, and the concrete value as a strong
 * reference at +16. The box is RC-managed like every other heap object;
 * dropping it releases the payload through the ordinary closure-capture drop
 * law (see `TypeContext.dynLayout`). Identity is by trait name; instances are
 * interned by `TypeContext.internDyn`.
 */
export interface DynType {
    kind: "dyn";
    /** The declaring trait's (possibly module-qualified) name. */
    traitName: string;
}
/**
 * A first-class function type, written `(T1, T2) -> R` or `() -> R`.
 * Structural: two function types are equal when their parameter lists and
 * return types are equal element-wise. Values of this type are heap objects
 * (closure environments; see `ClosureDef`), so the type participates in RC.
 * Instances are interned by `TypeContext.internFn`.
 */
export interface FnType {
    kind: "fn";
    params: RhoType[];
    ret: RhoType;
}
/**
 * Layout of a closure object's capture area (one def per distinct capture
 * type list). Closure objects reuse the heap header: strong/weak RC at +0/+4,
 * a runtime type tag at +8 (the `ClosureDef.typeId`), the table slot of the
 * hoisted body at +12, then captures packed from +16 exactly like struct
 * fields (i64/f64 8-aligned). `rho_drop` dispatches on the type tag and
 * releases every heap capture, so this def mirrors a `StructDef` for the
 * drop machinery.
 */
export interface ClosureDef {
    kind: "closure";
    typeId: number;
    /** Capture slots in declaration order; offsets start at +16. */
    captures: FieldLayout[];
    size: number;
}
export interface WeakType {
    kind: "weak";
    inner: RhoType;
}
export interface ArrayType {
    kind: "array";
    elem: RhoType;
}
export interface BytesType {
    kind: "bytes";
}
export interface MapType {
    kind: "map";
    key: RhoType;
    val: RhoType;
}
export interface SetType {
    kind: "set";
    elem: RhoType;
}
export interface PrimType {
    kind: "prim";
    name: PrimName;
    wasm: WasmVal | "none";
    heap: boolean;
}
export interface StructType {
    kind: "struct";
    def: StructDef;
}
export interface EnumType {
    kind: "enum";
    def: EnumDef;
}
/** Poison type used for error recovery; suppresses cascading diagnostics. */
export interface ErrorRhoType {
    kind: "error";
}
/** Wasm-level representation of a rho type ("none" = no runtime value). */
export declare function wasmOf(type: RhoType): WasmVal | "none";
/**
 * Whether this is the 128-bit SIMD vector primitive `V128`. It is a pure
 * value type like f64 — never heap-allocated, never reference-counted — and
 * the checker refuses every construct that would place one in memory or at
 * the JS boundary (see the V128 refusal list in the checker and the spec's
 * Type System section). The surface spelling is `V128` (PascalCase like
 * `Bytes`); this internal name is the wasm width.
 */
export declare function isV128(type: RhoType): boolean;
/**
 * The lane family of a SIMD operation: four f32 lanes or four i32 lanes. A
 * `V128` carries no lane-type information of its own (exactly like wasm), so
 * every operation names its family explicitly — `a.f32x4Add(b)` versus
 * `a.i32x4Add(b)` — instead of leaving `add` ambiguous.
 */
export type SimdLanes = "f32x4" | "i32x4";
/** Whether values of this type live on the heap and participate in reference counting. */
export declare function isHeap(type: RhoType): boolean;
export declare function isWeak(type: RhoType): boolean;
export declare function isNumeric(type: RhoType): boolean;
export declare function isIntLike(type: RhoType): boolean;
export declare function isFloatLike(type: RhoType): boolean;
/** Whether a value of this type can be embedded in a string with `${...}` (every primitive but unit and V128). */
export declare function isFormattable(type: RhoType): boolean;
export declare function isError(type: RhoType | undefined): boolean;
/**
 * Nominal type equality. Struct/enum types are identical when they share the same def.
 */
export declare function typesEqual(a: RhoType, b: RhoType): boolean;
export declare function typeName(type: RhoType): string;
/** Object header size in bytes: strong_rc (u32) + weak_rc (u32). */
export declare const HEADER_SIZE = 8;
/** Slot following the header for the runtime type tag (u32). */
export declare const TYPE_TAG_OFFSET = 8;
/** Reserved runtime type tags for built-in heap objects. */
export declare const STRING_TYPE_TAG = 0;
export declare const ARRAY_TYPE_TAG = 1;
export declare const ARRAY_HEAP_TYPE_TAG = 2;
export declare const BYTES_TYPE_TAG = 3;
export declare const MAP_TYPE_TAG = 4;
export declare const MAP_KHEAP_TYPE_TAG = 5;
export declare const MAP_VHEAP_TYPE_TAG = 6;
export declare const MAP_KVHEAP_TYPE_TAG = 7;
export declare const SET_TYPE_TAG = 8;
export declare const SET_HEAP_TYPE_TAG = 9;
/**
 * Byte-packed scalar arrays (`Array[byte]`): the element buffer holds cap
 * BYTES, one byte per element, so the disposal walk recycles it at cap * 1 —
 * the shared scalar-array tag would state cap * 4, a class above the block's
 * true capacity, which the free-list law forbids.
 */
export declare const ARRAY_BYTE_TYPE_TAG = 10;
export declare function alignTo(offset: number, align: number): number;
/** Field alignment for a rho type when stored inside a heap object. */
export declare function alignOfType(type: RhoType): number;
/** Size in bytes of a rho type when stored inside a heap object. */
export declare function sizeOfType(type: RhoType): number;
/**
 * Lay out struct fields. Fields start after the 8-byte RC header + 4-byte type tag.
 */
export declare function layoutStructFields(fields: {
    name: string;
    type: RhoType;
    nameSpan: Span;
}[], typeId: number): StructDef;
/**
 * Index of the first field named `name` in `def.fields`, or -1 when absent —
 * the same first-occurrence semantics as scanning the array with `find`, kept
 * even on the duplicate-field error path where a declaration carries two
 * fields of one name. Backed by the def's lazy `byName` memo: O(F) once, O(1)
 * afterwards, so a literal with F fields costs O(F) overall instead of O(F^2).
 */
export declare function structFieldIndex(def: StructDef, name: string): number;
/**
 * Lay out enum variants. Layout: header (8) + type tag (4) + variant tag (4),
 * then the payload slots packed one after another (each aligned by its wasm
 * type, the same rule `layoutStructFields` uses). The enum size accommodates
 * the largest variant payload area.
 */
export declare function layoutEnumVariants(variants: {
    name: string;
    payloads?: RhoType[];
    nameSpan: Span;
}[], typeId: number): EnumDef;
/**
 * Lay out a closure object's capture area. The object is header (8) + type tag
 * (4) + function table slot (4), with captures packed from +16 under the same
 * alignment rule `layoutStructFields` applies to struct fields (i64/f64
 * 8-aligned, everything else 4).
 */
export declare function layoutClosureCaptures(captureTypes: RhoType[], typeId: number): ClosureDef;
/**
 * Type context: interns primitive types and registers user-declared structs and enums.
 */
export declare class TypeContext {
    private readonly prims;
    private readonly named;
    private readonly fns;
    private readonly dyns;
    private readonly closureLayouts;
    /** Heap cell layouts for mutably captured variables, keyed by value type. */
    private readonly cellLayouts;
    private nextTypeId;
    constructor();
    prim(name: PrimName): PrimType;
    /** Surface spellings of all primitive types (for declaration-time name validation). */
    primNames(): Set<string>;
    get i32(): PrimType;
    get i64(): PrimType;
    get f32(): PrimType;
    get f64(): PrimType;
    get bool(): PrimType;
    get byte(): PrimType;
    get char(): PrimType;
    get string(): PrimType;
    get unit(): PrimType;
    get bytes(): BytesType;
    /** The 128-bit SIMD vector primitive (`V128` at the surface). */
    get v128(): PrimType;
    getOrCreateOption(inner: RhoType): EnumType;
    getOrCreateResult(okType: RhoType, errType: RhoType): EnumType;
    /** Look up a type by name (primitives included); undefined if not registered. */
    lookup(name: string): RhoType | undefined;
    /**
     * Register a struct type with the given field types. The returned def is filled
     * in with name/layout so it can be referenced before field types are final.
     */
    defineStruct(name: string, nameSpan: Span, fieldTypes: {
        name: string;
        type: RhoType;
        nameSpan: Span;
    }[]): StructType;
    defineEnum(name: string, nameSpan: Span, variantTypes: {
        name: string;
        payloads?: RhoType[];
        nameSpan: Span;
    }[]): EnumType;
    /**
     * Intern a function type. Function types are structural, so the canonical
     * instance is keyed by the printed type; `typesEqual` still compares
     * structurally, which keeps the two notions independent.
     */
    internFn(params: RhoType[], ret: RhoType): FnType;
    /**
     * Intern a trait object type by trait name, so every mention of `dyn Shape`
     * in a module resolves to the same object and `typesEqual`'s name compare
     * agrees with pointer identity.
     */
    internDyn(traitName: string): DynType;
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
    tupleType(elems: RhoType[]): StructType;
    /**
     * The heap layout of a `dyn Trait` box holding `payloadType`. The box reuses
     * the closure object shape: header + type tag at +8, the vtable base (a
     * funcref-table slot) at +12 where a closure keeps its hoisted body's slot,
     * and the payload as the single "capture" from +16. Interning the layout per
     * payload type is what lets `rho_drop` release the payload with the existing
     * capture-disposal dispatch — a dying box drops exactly like a closure with
     * one heap capture.
     */
    dynLayout(payloadType: RhoType): ClosureDef;
    /**
     * Intern a closure capture layout for the given capture type list. Two
     * closure sites with the same capture types share one `typeId`, which is
     * what `rho_drop` dispatches on; the layout is created on first use and
     * reused afterwards.
     */
    closureLayout(captureTypes: RhoType[]): ClosureDef;
    /**
     * The heap cell type a mutably captured `let mut` variable lives in: a
     * one-field struct (`value: T`) allocated at the declaration. The enclosing
     * function and every capturing closure hold strong references to the cell;
     * `rho_drop` releases the boxed value through the ordinary struct drop
     * dispatch. Cells are invisible to the type system (a boxed variable still
     * has type `T` everywhere) and are not registered as user-writable names.
     */
    cellDef(valueType: RhoType): StructDef;
    /** All user-declared struct defs (for lowering and code emission). */
    structDefs(): StructDef[];
    enumDefs(): EnumDef[];
    /** Every closure capture layout registered for this module (for emission). */
    closureDefs(): ClosureDef[];
    /** Every heap cell layout registered for this module (drop dispatch). */
    cellDefs(): StructDef[];
}
export interface FnSignature {
    name: string;
    nameSpan: Span;
    params: {
        name: string;
        type: RhoType;
        nameSpan: Span;
    }[];
    returnType: RhoType;
    declSpan: Span;
    /**
     * True for a `pub fn` declared at the top level of the root module: the
     * function is exported from the compiled module and roots the dead-code
     * walk (see emitWasm). Set only by the top-level signature collection —
     * impl methods and monomorphized instances are never exports, and `pub`
     * inside an imported module stays inert (its items are only reachable
     * through the importing program).
     */
    isExport?: boolean;
    /**
     * When the function is a method that comes from a `trait` impl block, the
     * declaring trait's name; undefined for inherent methods and plain
     * functions. The checker uses this to require a matching bound when a trait
     * method is called on a type parameter.
     */
    traitName?: string;
    /**
     * Present for an `extern` declaration: the wasm import the compiled module
     * binds (module and field name as declared), plus the extern's declaration
     * ordinal — the extern's index among the module's externs, which makes the
     * IR call key unique even when two declarations name the same import pair
     * with different signatures. The function has no body: the host provides
     * one at instantiation, and call sites compile to the wasm import.
     */
    extern?: {
        module: string;
        name: string;
        ordinal: number;
    };
}
//# sourceMappingURL=types.d.ts.map