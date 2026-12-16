/**
 * Type checker for rho.
 * Supports Wasm primitives, structs, enums, local type inference, mandatory
 * top-level signatures, if/else expression typing, and match exhaustiveness.
 * Produces span-backed diagnostics and never throws on type errors.
 */
import { AssignStmt, BlockExpr, BoolLitExpr, BreakStmt, CallExpr, CharLitExpr, ClosureExpr, ContinueStmt, Expr, FieldExpr, FnDecl, FloatLitExpr, ForStmt, IdentExpr, IndexExpr, IntLitExpr, LetStmt, Module, Pattern, StringLitExpr, TryExpr, WhileStmt } from "./ast.js";
import { Diagnostic } from "./span.js";
import { DynType, EnumDef, EnumType, FnSignature, FnType, SimdLanes, RhoType, StructDef, TypeContext } from "./types.js";
export interface TryInfo {
    resultType: EnumType;
    okType: RhoType;
    errType: RhoType;
    fnRetType: EnumType;
}
export interface BuiltinCallInfo {
    kind: "weak_new" | "weak_upgrade" | "array_new" | "array_push" | "array_pop" | "array_get" | "array_get_unchecked" | "array_set" | "array_set_unchecked" | "array_len" | "bytes_new" | "bytes_new_cap" | "bytes_push" | "bytes_get" | "bytes_get_unchecked" | "bytes_set" | "bytes_set_unchecked" | "bytes_len" | "map_new" | "map_set" | "map_get" | "map_has" | "map_len" | "map_remove" | "map_keys" | "map_values" | "set_new" | "set_add" | "set_has" | "set_len" | "set_remove" | "str_len" | "str_chars" | "str_char_at" | "str_chars_count" | "str_from_bytes" | "str_into_bytes" | "float_math" | "float_class" | "float_to_bits" | "float_from_bits" | "checked_arith" | "simd" | "simd_load" | "simd_store" | "print" | "read_line" | "assert" | "debug_assert" | "unreachable";
    /** True when invoked as `receiver.method(args...)` rather than `fn(receiver, args...)`. */
    isMethod: boolean;
    /** Type arguments / metadata needed by lowering. */
    typeArgs?: RhoType[];
    /** For weak_upgrade / map_get: the Option[T] EnumType returned. */
    optionType?: EnumType;
    /**
     * For print, println, eprint and eprintln: the type of the value written.
     * For float_math / float_to_bits: the receiver's f32/f64 type. For
     * float_from_bits: the RESULT f32/f64 type (the argument is its bits).
     */
    argType?: RhoType;
    /** For float_math / float_class: which intrinsic the call names. */
    floatOp?: FloatMathOp | FloatClassOp;
    /** For simd / simd_load / simd_store: which SIMD intrinsic the call names. */
    simdOp?: SimdOp;
    /** For simd / simd_load / simd_store: the lane family (4xf32 or 4xi32). */
    simdLanes?: SimdLanes;
    /**
     * For the extract/replace SIMD ops: the compile-time lane index 0..3 (the
     * argument was checked to be an integer literal at the surface; the wasm
     * instruction carries it as an immediate).
     */
    simdLane?: number;
    /** For simd_load / simd_store: the collection family the window loads from (`*_unchecked` = the escape hatch spelling). */
    simdOver?: "array" | "bytes" | "array_unchecked" | "bytes_unchecked";
    /** For checked_arith: which checked method the call names (the `checked_` suffix). */
    arithOp?: CheckedArithOp;
    /**
     * For assert / debug_assert / unreachable: the message text. The message
     * must be a compile-time string literal (checked here): the lowering puts
     * it in the static string pool and the trap record carries the pool
     * address and byte length, so the host reads the message after the trap
     * without any allocation on the trap path.
     */
    msg?: string;
}
/** One value captured by a closure expression, in capture order. */
export interface ClosureCapture {
    /** Name of the captured variable in the enclosing scope. */
    name: string;
    /**
     * Env slot type: the variable's own type, or — for a mutable capture — the
     * heap cell type the variable lives in (the cell pointer is what the env
     * slot holds).
     */
    type: RhoType;
    /**
     * True when this capture shares the variable through a mutable cell (see the
     * boxed-local law): reads and writes go through the cell, both from the
     * closure and from the enclosing function.
     */
    boxed?: boolean;
    /** For a boxed capture: the type of the value inside the cell. */
    valueType?: RhoType;
}
/** Checker resolution of a closure expression site, read by the lowerer. */
export interface ClosureInfo {
    /** Captures in first-reference order; also defines the env layout order. */
    captures: ClosureCapture[];
    /** The closure's own function type `(params) -> ret`. */
    fnType: FnType;
}
/** A top-level function referenced as a first-class value (without calling it). */
export interface FnValueInfo {
    /** Mangled name of the referenced function. */
    fnName: string;
    fnType: FnType;
}
/**
 * A method referenced as a value (`h.op` without calling it): a closure object
 * over a BY-VALUE copy of the receiver. The receiver is the method value's
 * only capture; the hoisted body reads it from the env and forwards to the
 * mangled impl method.
 */
export interface MethodValueInfo {
    /** Mangled name of the impl method (`Counter__bump`). */
    fnName: string;
    /** The method value's function type: method params minus the receiver. */
    fnType: FnType;
    /** Static type of the receiver, captured at creation. */
    recvType: RhoType;
}
/** A call whose callee is a value of function type (dispatched via call_indirect). */
export interface FnCallInfo {
    paramTypes: RhoType[];
    retType: RhoType;
}
/** One vtable entry behind a `dyn Trait` box. */
export interface DynVtableEntry {
    /** The trait method's name (vtable slot = trait declaration order). */
    methodName: string;
    /** Mangled name of the concrete impl method the slot points at. */
    mangled: string;
    /** Static signature the thunk forwards: the impl method's concrete types. */
    paramTypes: RhoType[];
    returnType: RhoType;
}
/**
 * One upcast site: `expr` (of concrete type `srcType`) flows into a
 * `dyn Trait` position. `entries` is the vtable installed in every box this
 * site builds, one per trait method in the trait's declaration order.
 */
export interface DynUpcastInfo {
    /** The trait object type being constructed. */
    dynType: DynType;
    /** The concrete (heap) type of the upcast value. */
    srcType: RhoType;
    entries: DynVtableEntry[];
}
/**
 * A method call on a `dyn Trait` receiver: dispatch through the receiver's
 * vtable. `methodIndex` positions the call in the trait's declaration order;
 * the static signature is the trait method's requirement signature with the
 * `dyn Trait` receiver first.
 */
export interface DynMethodInfo {
    traitName: string;
    methodIndex: number;
    /** Parameter types after the receiver, in declaration order. */
    paramTypes: RhoType[];
    returnType: RhoType;
}
/**
 * Definite-assignment answers for deferred bindings (`let x: T;`), recorded
 * where the checker's flow actually decided them as it walked each body: at
 * every read of a deferred binding, at its declaration, and at the target of
 * its initializing assignment. The query is position-keyed and answers with
 * booleans only — the checker's flow set itself never leaves this class.
 *
 * The law the answers follow: at any position the checker walked, the flow
 * state is uniform across every path that reaches it (branch joins intersect
 * the sides' sets, a loop body's assignments never survive the loop, a
 * closure body starts from its creation point's state), so one boolean per
 * position is lossless.
 */
export declare class AssignmentFlow {
    /** Source offset -> the state `assignedFlow` held there. */
    private readonly states;
    /** Checker-internal recording; not part of the query surface. */
    record(offset: number, assigned: boolean): void;
    /**
     * The definite-assignment state at source `offset`: `true` when the
     * deferred binding is definitely assigned there, `false` when no path to
     * the position carries its initializing assignment (a read there is the
     * checker's use-before-assignment error), and `undefined` when nothing was
     * recorded at the offset — the checker never walked a deferred binding
     * occurrence at that position.
     */
    stateAt(offset: number): boolean | undefined;
    /** The offsets with a recorded state, sorted (diagnostic/test surface). */
    recordedOffsets(): number[];
}
export interface CheckResult {
    ok: boolean;
    diagnostics: Diagnostic[];
    module: Module;
    ctx: TypeContext;
    /**
     * Definite-assignment answers for the program's deferred bindings
     * (`let x: T;`), keyed by source offset — see `AssignmentFlow`.
     */
    flow: AssignmentFlow;
    /** Top-level function signatures (including mangled impl methods) in declaration order. */
    functions: Map<string, FnSignature>;
    fnOrder: string[];
    /** Map from mangled function name to its FnDecl AST node. */
    fnDecls: Map<string, FnDecl>;
    /** Resolved type of every checked expression node. */
    typeOf: Map<Expr, RhoType>;
    /** Declared type of every let binding. */
    localTypes: Map<LetStmt, RhoType>;
    /** Declared type of every for-loop variable. */
    forVarTypes: Map<ForStmt, RhoType>;
    /** Enum constructor resolution for CallExpr / PathExpr nodes. */
    enumCtors: Map<Expr, EnumCtorInfo>;
    /** Pattern resolution for match arms. */
    patternInfo: Map<Pattern, PatternInfo>;
    /** Resolved method call -> mangled function name. */
    methodCalls: Map<CallExpr, string>;
    /** Resolved builtin call info. */
    builtinCalls: Map<CallExpr, BuiltinCallInfo>;
    /** Indexed reads `a[i]` resolved to their element-read shape, keyed by node. */
    indexSites: Map<IndexExpr, BuiltinCallInfo>;
    /** Labeled `break`/`continue` resolved to their target loop statement. */
    labelTargets: Map<BreakStmt | ContinueStmt, WhileStmt | ForStmt>;
    /** The declared index binding of a `for i, v in items` header, when written. */
    forIndexNames: Map<ForStmt, string>;
    /** Resolved `?` try expression info. */
    tryInfos: Map<TryExpr, TryInfo>;
    /**
     * Generic function call sites: the CallExpr is resolved to the mangled name
     * of the monomorphized instance it calls (for example `id__i32`).
     */
    genericCalls: Map<CallExpr, string>;
    /** Closure expression sites with their captures (in env layout order). */
    closureSites: Map<ClosureExpr, ClosureInfo>;
    /** Identifiers used as first-class function values. */
    fnValues: Map<IdentExpr, FnValueInfo>;
    /** Calls dispatched through a function-typed value. */
    fnCalls: Map<CallExpr, FnCallInfo>;
    /** Method accesses used as values (`h.op` without calling it). */
    methodValues: Map<FieldExpr, MethodValueInfo>;
    /**
     * `let` bindings captured MUTABLY by a closure, mapped to the heap cell type
     * their value lives in. Both the enclosing function and every capturing
     * closure read and write the variable through that cell (see the boxed-local
     * law in `noteLocalUse`).
     */
    boxedLocals: Map<LetStmt, StructDef>;
    /** Upcast sites (`expr as dyn Trait` and implicit flows into dyn positions). */
    dynUpcasts: Map<Expr, DynUpcastInfo>;
    /** Method calls on `dyn Trait` receivers: vtable dispatch sites. */
    dynMethodCalls: Map<CallExpr, DynMethodInfo>;
    /**
     * Operator expressions (`a + b`, `-a`, `a == b`) dispatched to a user
     * operator-trait impl: node -> the mangled impl method to call
     * (`Vec2__add`). The lowerer turns the node into a plain call of that
     * function. `!=` maps to the same `__eq` impl as `==`; the lowerer negates.
     */
    operatorCalls: Map<Expr, string>;
    /**
     * Compound assignments (`x += y`, `x <<= y`) whose place type is a user
     * struct/enum with the matching operator-trait impl: statement -> the
     * mangled impl method to call. The lowerer lowers the statement to that
     * call and stores the result back into the place.
     */
    compoundAssignCalls: Map<AssignStmt, string>;
    /**
     * Overload-set call sites: the CallExpr resolved to the mangled name of the
     * member it calls. The lowerer reads this before the callee's plain name —
     * the first member keeps that name in `functions`, so a call that picked a
     * later member must be routed to the mangled one.
     */
    overloadCalls: Map<CallExpr, string>;
    /**
     * The module's overload sets: set name -> every member's signature, in
     * declaration order. The first member also occupies `functions` under the
     * plain name (later members register under their mangled names), so this is
     * the surface editor queries read to present the whole set — hover lists
     * one signature per member, completions list the arities. A name with a
     * single declaration has no entry.
     */
    overloads: Map<string, readonly FnSignature[]>;
}
export interface EnumCtorInfo {
    def: EnumDef;
    variantIndex: number;
    /** Payload types of the variant, parallel to `def.variants[i].payloads`. */
    payloadTypes: RhoType[];
}
/**
 * Resolved shape of a pattern, recursive over payload slots.
 *
 * Coverage/exhaustiveness law: a pattern fully covers its column type when it
 * matches every value — `_` and plain bindings always do; a literal or a
 * range only matches some values; a variant pattern covers every value of its
 * enum only when the enum has a single variant and every payload slot pattern
 * fully covers its slot type; a struct pattern covers its struct only when
 * every field pattern fully covers its field type — a `..` rest leaves the
 * unlisted fields as wildcards, which impose no constraint, so the named
 * fields alone decide; an or-pattern covers exactly when one of its
 * alternatives covers. Guarded arms never cover anything (their condition may
 * fail), so they never satisfy exhaustiveness, and ranges and float literals
 * never do either.
 */
export type PatternInfo = {
    kind: "wildcard";
}
/** Bind the whole matched value to a name (owned reference for heap types). */
 | {
    kind: "bind";
    name: string;
    type: RhoType;
}
/** Compare the matched value against a literal; binds nothing. */
 | {
    kind: "lit";
    type: RhoType;
    lit: IntLitExpr | FloatLitExpr | BoolLitExpr | CharLitExpr | StringLitExpr;
    key: string;
} | {
    kind: "variant";
    def: EnumDef;
    variantIndex: number;
    /** Sub-pattern per payload slot, parallel to the variant's payloads. */
    fields: PatternInfo[];
    /**
     * Legacy single-payload view of slot 0: set only when the variant has
     * exactly one payload and its sub-pattern is a binding or wildcard.
     * Kept for out-of-tree consumers; compiler code must use `fields`.
     */
    binding?: {
        name: string;
        type: RhoType;
        isWildcard: boolean;
    };
} | {
    kind: "struct";
    def: StructDef;
    /** Sub-pattern per struct field, parallel to `def.fields`. */
    fields: PatternInfo[];
} | {
    kind: "range";
    type: RhoType;
    /** Range endpoints as runtime numbers (bigint for i64). */
    lo: number | bigint;
    hi: number | bigint;
    inclusive: boolean;
    /** Identity used by the unreachable-arm analysis. */
    key: string;
} | {
    kind: "or";
    alts: PatternInfo[];
} | {
    kind: "guarded";
    inner: PatternInfo;
};
/**
 * The pub-overload boundary, as one shared message: a `pub fn` never joins an
 * overload set, because an export is one un-mangled name in the module ABI.
 * The checker reports it at collection time (so no module with a pub set is
 * ever emitted), and `rho doc` — which renders the pub surface from the AST
 * without running the checker — reuses the exact text to refuse the same
 * files a compile would refuse.
 */
export declare function pubOverloadMessage(name: string): string;
/**
 * The SIMD intrinsic named by a `simd` builtin call. Each one compiles to
 * exactly one wasm SIMD instruction (the 0xFD opcode space) over v128
 * locals — no runtime call anywhere in the lowering:
 *
 * - f32x4 arithmetic follows the per-lane IEEE laws of the scalar methods
 *   (`f32x4Add` is four independent `+`; `f32x4Min`/`f32x4Max` propagate NaN
 *   per lane and order zeros exactly like scalar `min`/`max`; `f32x4Sqrt` is
 *   correctly rounded per lane). Reassociating a sum ACROSS lanes or over
 *   the loop (`(a+b)+(c+d)` versus `((a+b)+c)+d`) gives a different
 *   rounding — that is the one determinism note of the surface, stated in
 *   the spec.
 * - i32x4 arithmetic wraps per lane exactly like scalar i32 ops; the bit ops
 *   are the lane-blind `v128.and`/`or`/`xor` instructions.
 * - `ExtractLane` takes the lane index as a compile-time integer literal
 *   0..3 (the wasm instruction carries it as an immediate); `ReplaceLane`
 *   additionally takes the lane's value.
 * - `Splat` broadcasts one scalar into all four lanes; it is the only way to
 *   build a V128 from scalars (there are no vector literals).
 */
export type SimdOp = "f32x4Splat" | "f32x4Add" | "f32x4Sub" | "f32x4Mul" | "f32x4Div" | "f32x4Min" | "f32x4Max" | "f32x4Abs" | "f32x4Neg" | "f32x4Sqrt" | "f32x4ExtractLane" | "f32x4ReplaceLane" | "i32x4Splat" | "i32x4Add" | "i32x4Sub" | "i32x4Mul" | "i32x4And" | "i32x4Or" | "i32x4Xor" | "i32x4ExtractLane" | "i32x4ReplaceLane";
/**
 * The math intrinsic named by a `float_math` builtin call. Every one compiles
 * to exactly one wasm instruction, so the semantics are the wasm spec's:
 * `sqrt` is correctly rounded IEEE; `nearest` is round-half-to-even (2.5 to
 * 2, -0.5 to -0); `min`/`max` follow the wasm zero law (min(+0,-0) = -0,
 * max(+0,-0) = +0) and propagate NaN whenever either operand is NaN; `abs`
 * flips only the sign bit; `copysign(y)` takes |self|'s magnitude with y's
 * sign bit.
 */
export type FloatMathOp = "sqrt" | "abs" | "floor" | "ceil" | "trunc" | "nearest" | "min" | "max" | "copysign";
/**
 * The internal lowering op names of the f32/f64 classification methods (see
 * FLOAT_CLASS_OPS). `is_finite` and `is_normal` predate the camelCase
 * rename: the surface spellings are `isFinite` / `isNormal`, and the lowering
 * still switches on these internal values.
 */
export type FloatClassOp = "isNaN" | "isInfinite" | "is_finite" | "is_normal";
/** The arithmetic half of a `checked_*` method name (see CHECKED_ARITH_OPS). */
export type CheckedArithOp = "add" | "sub" | "mul" | "div" | "rem";
/** Check whether a block unconditionally diverges via return/break/continue. */
/**
 * Whether control can never fall out of `block`: it returns, breaks, or
 * continues on every path. The checker types such blocks as the expected
 * type (their fall-through value is unreachable); the lowerer uses the same
 * predicate to know when a match arm's completed path is provably dead.
 */
export declare function blockDiverges(block: BlockExpr): boolean;
/**
 * Type check a parsed module. Never throws; collects diagnostics.
 */
export declare function checkModule(module: Module, parseDiagnostics?: Diagnostic[]): CheckResult;
//# sourceMappingURL=checker.d.ts.map