/**
 * The language's builtin surface as data: the types the checker resolves
 * without a declaration, the builtin functions, and the method surfaces of
 * the builtin types — one table each for string, Array, Bytes, Map, Set and
 * the numeric receivers, spelled with the receiver's own parameter names.
 *
 * This module is the single source of truth for that surface. It is pure
 * data with zero imports (Node-free, browser-safe), so every consumer can
 * import it cheaply:
 *
 * - the LSP re-exports the tables and reads the method surfaces and the
 *   constructor-sugar forms for completion and hover
 *   (`packages/lsp/src/analysis.ts`);
 * - the playground's editor bundle pulls the same data through the LSP's
 *   analysis module;
 * - `rho doc --builtins` and the website's API reference page render from
 *   `RHO_BUILTIN_METHODS` and `RHO_BUILTIN_FUNCTIONS` — never from a hand
 *   copy — so documentation and editor agree by construction.
 *
 * The tables must stay in step with the checker's builtin lists (the method
 * sets and the `Type.new()` sugar arities of
 * `packages/compiler/src/checker.ts` — the float math/class ops, the checked
 * arithmetic ops, the collection/string methods it resolves, and the
 * constructor sugar it lowers). The lsp tests pin the completeness of both
 * directions.
 */
/** A primitive or builtin type the checker resolves without a declaration. */
export interface BuiltinTypeInfo {
    name: string;
    category: "primitive" | "builtin";
    detail: string;
    documentation: string;
}
export declare const RHO_BUILTIN_TYPES: readonly BuiltinTypeInfo[];
/** A built-in function the checker resolves without a user declaration. */
export interface BuiltinFunctionInfo {
    name: string;
    /** Full signature as written in rho, with type parameters where inferred. */
    detail: string;
    documentation: string;
    /**
     * Set when the spelling is deprecated: the `Type.new()` constructor
     * spelling that replaces it (`Array.new()` for `array_new`). The bare
     * alias still compiles, but every call warns — W0202, the checker's
     * deprecation lint — so documentation shows the modern spelling first.
     */
    deprecated?: string;
}
/**
 * Every built-in function of the current language, kept in step with the
 * checker's builtin list: `print` family, string/array/bytes/map/set/weak
 * helpers, the stdin reader, and the f32/f64 bit-reinterpretation
 * constructors.
 */
export declare const RHO_BUILTIN_FUNCTIONS: readonly BuiltinFunctionInfo[];
/**
 * One builtin method of a builtin type's surface: `x.push(v)` on an
 * `Array[T]` receiver, `x.sqrt()` on an f64 receiver.
 */
export interface BuiltinMethodSpec {
    name: string;
    /** Signature over the receiver type's own parameter names (`T`, `K`, `V`). */
    signature: string;
    /** The `RHO_BUILTIN_FUNCTIONS` entry whose documentation describes the method. */
    builtin?: string;
    /** The method's own documentation, when there is no `builtin` entry for it. */
    documentation?: string;
}
export declare const STRING_METHODS: readonly BuiltinMethodSpec[];
export declare const ARRAY_METHODS: readonly BuiltinMethodSpec[];
export declare const BYTES_METHODS: readonly BuiltinMethodSpec[];
export declare const MAP_METHODS: readonly BuiltinMethodSpec[];
export declare const SET_METHODS: readonly BuiltinMethodSpec[];
/**
 * The f64 math intrinsics and bit cast, spelled exactly as the checker's
 * `FloatMathOp` set and `toBits` accept them. Each `float_math` method is
 * one wasm instruction, so the documented semantics ARE the wasm spec's;
 * the f32 table below is the same surface with `f32` in every signature
 * position the receiver's own type occupies.
 */
export declare const F64_METHODS: readonly BuiltinMethodSpec[];
/** The same float surface as `F64_METHODS`, on an f32 receiver. */
export declare const F32_METHODS: readonly BuiltinMethodSpec[];
/** The checked arithmetic surface of an i64 receiver, one `Option[i64]` answer each. */
export declare const I64_METHODS: readonly BuiltinMethodSpec[];
/**
 * NOTE ON THE SIMD SURFACE (std/simd): the V128 methods deliberately have NO
 * entry in RHO_BUILTIN_METHODS. That table's rendering law (rho doc --builtins
 * and the LSP completion tables) requires every method group to hang off a
 * RHO_BUILTIN_TYPES entry, and the primitive-type table is pinned 1:1 to the
 * spec's builtin-type list by the LSP suite — V128 is a raw machine type (a
 * 16-byte value like f64), not a language-level builtin with its own literal
 * syntax, so it does not belong in that table. Until the pin grows a V128
 * entry deliberately, the SIMD surface is documented where this lane owns
 * text: std/simd.rho's module documentation and spec/overview.md's SIMD
 * subsection. The checker's own resolution tables live in checker.ts
 * (SIMD_METHOD_NAMES and friends) and are unaffected by this file.
 */
/** The same checked arithmetic surface as `I64_METHODS`, on an i32 receiver. */
export declare const I32_METHODS: readonly BuiltinMethodSpec[];
/** A builtin method with its documentation resolved (see `resolveMethodDocs`). */
export interface ResolvedBuiltinMethod {
    name: string;
    /** The signature as spelled over the receiver's own parameter names. */
    signature: string;
    /** The method's documentation: its own text, or the linked builtin's. */
    documentation: string;
}
/** One builtin type's method surface, ready for documentation rendering. */
export interface BuiltinTypeDoc {
    /** The receiver type as spelled in the language: `string`, `Array[T]`, `Map[K, V]`. */
    type: string;
    /** The type's own parameter names, in the order the signatures use them. */
    typeParams: readonly string[];
    /** The methods, in the table's order, each with its documentation resolved. */
    methods: readonly ResolvedBuiltinMethod[];
}
/**
 * Every builtin type that carries methods, in a fixed display order — the
 * collection-like receivers first (string, Array, Bytes, Map, Set), then the
 * numeric ones (i32, i64, f32, f64). `Option` and `Result` carry no methods:
 * they are the builtin enums `Some(T)`/`None` and `Ok(T, E)`/`Err(E)`, used
 * through `match` and the try operator, so their entries in
 * `RHO_BUILTIN_TYPES` are their whole story. This aggregate is what
 * `rho doc --builtins` and the website's API reference render; the
 * per-receiver tables above remain the LSP's completion source.
 */
export declare const RHO_BUILTIN_METHODS: readonly BuiltinTypeDoc[];
/**
 * The method surface of one builtin type (matched on the spelled receiver,
 * `Array[T]` and so on), or undefined when the type carries none.
 * `RHO_BUILTIN_METHODS` is the doc renderer's array; the per-receiver tables
 * above remain the LSP's completion source, keyed by receiver kind.
 */
export declare function builtinMethodsOf(type: string): BuiltinTypeDoc | undefined;
/**
 * One raw `Type.new()` constructor-sugar form: the static-call spelling on
 * the builtin collection type names that resolves to the same builtin the
 * bare spelling (`array_new()`, …) names. The bare spellings stay valid but
 * warn (W0202, the checker's deprecation lint), so they keep their usual
 * completions and these ride beside them as the spellings to prefer.
 */
export interface BuiltinConstructorSpec {
    /** The type name the sugar is written on (`Map.new` — `Map`). */
    type: string;
    /** The bare builtin the sugar resolves to, for the shared documentation. */
    builtin: string;
    /** What the picker lists (`new()`, `new(capacity)` — the arity is visible). */
    label: string;
    /** The signature line hover and completions show: `Map.new() -> Map[K, V]`. */
    detail: string;
    /** The snippet inserted after the typed `Type.` — the `new(...)` part. */
    snippet: string;
}
/**
 * One constructor-sugar form with its documentation resolved (the linked
 * builtin's), ready for completion and hover.
 */
export interface ResolvedBuiltinConstructor {
    type: string;
    label: string;
    detail: string;
    snippet: string;
    /** The linked bare builtin's signature line (`fn map_new[K, V]() -> Map[K, V]`). */
    builtinDetail: string;
    /** The linked bare builtin's documentation. */
    documentation: string;
}
/**
 * The constructor-sugar surface, each form's documentation resolved. A dead
 * `builtin` link throws here, at import time, the way `resolveMethodDocs`
 * does for the method tables.
 */
export declare const RHO_BUILTIN_CONSTRUCTORS: readonly ResolvedBuiltinConstructor[];
/** The constructor-sugar forms of the builtin type called `name`, in rank order. */
export declare function builtinConstructorsOf(name: string): ResolvedBuiltinConstructor[];
/** Whether the builtin type called `name` carries constructor sugar at all. */
export declare function hasConstructorSugar(name: string): boolean;
//# sourceMappingURL=builtins-doc.d.ts.map