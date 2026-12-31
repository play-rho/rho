// The checker's result records: diagnostics container state, per-site info payloads and value-flow types read by the lowerer and the project driver.

import {
  AwaitExpr,
  ImplDecl,
  AssignStmt,
  BinaryExpr,
  BoolLitExpr,
  BreakStmt,
  CallExpr,
  CastExpr,
  CharLitExpr,
  ClosureExpr,
  ContinueStmt,
  Expr,
  FieldExpr,
  FloatLitExpr,
  FnDecl,
  ForStmt,
  IdentExpr,
  IndexExpr,
  IntLitExpr,
  LetStmt,
  LoopExpr,
  MatchExpr,
  Module,
  PathExpr,
  Pattern,
  SliceExpr,
  StringLitExpr,
  TryExpr,
  TypeExpr,
  TypeParamBound,
  WhileStmt,
} from "../ast.js";
import { Diagnostic, Span } from "../span.js";
import {
  ArrayType,
  BytesType,
  ConstArgValue,
  DynType,
  EnumDef,
  EnumType,
  FnSignature,
  FnType,
  PrimName,
  PrimType,
  RhoType,
  SimdLanes,
  StructDef,
  StructType,
  TypeContext, HandleType } from "../types.js";
import {
  CheckedArithOp,
  FloatClassOp,
  FloatMathOp,
  IntBitOp,
  ScalarMemForm,
  SimdOp,
} from "./surfaces.js";

export interface TryInfo {
  resultType: EnumType;
  okType: RhoType;
  /**
   * The arm-two payload. For a Result operand this is the Err type the
   * early return carries; for an Option operand (the `?` law's same-kind
   * Option ride) it is `unit` — None has no payload, the absent arm
   * allocates the function's None and nothing is extracted.
   */
  errType: RhoType;
  fnRetType: EnumType;
  /**
   * When the `?` operand's error type differs from the function's, the
   * mangled name of the `From` impl's `from` method that converts it —
   * the lowerer calls it on the extracted error value before the
   * early-return. Undefined when the error types already match (and always
   * undefined for the Option ride: no From involvement).
   */
  fromFn?: string;
  /** The error type AFTER the From conversion (the function's error type). */
  convertedErrType?: RhoType;
}


/**
 * The `expr as Target` conversion matrix between non-heap scalar types.
 * Every pair not listed here (and not an identity) is a compile error.
 * `byte` is unsigned 8-bit, `u32` unsigned 32-bit, `u64` unsigned 64-bit,
 * `char` a Unicode scalar value. The numeric rows are complete: every
 * i32/i64/f32/f64/byte/u32/u16/i8/i16/u64 pair is castable (the matrix is
 * the zero-extend/sign-extend/wrap/saturate table the emitter lowers), and
 * the unsigned-integer -> float rows (`byte -> f32/f64`, `u32 -> f32/f64`,
 * `u64 -> f32/f64`) ride the unsigned conversions (u32 0xFFFFFFFF is
 * 4294967295.0, u64 all-ones is 18446744073709551615.0, never the signed
 * -1.0 — the signed conversion would be wrong). `i32 -> u32` and
 * `i64 -> u64` are the bit-pattern wraps (the explicit crossings the
 * widening lattice refuses implicitly), `u32 -> i32` and `u64 -> i64` the
 * same bits read signed; `i32 -> u64` sign-extends the value into the
 * 64-bit pattern (-1 as u64 is all ones), `u32 -> u64` zero-extends it.
 */
export const CAST_TARGETS: Partial<Record<PrimName, PrimName[]>> = {
  i32: ["i64", "f32", "f64", "byte", "u32", "u64", "u16", "i8", "i16"],
  i64: ["i32", "f32", "f64", "byte", "u32", "u64", "u16", "i8", "i16"],
  f32: ["f64", "i32", "i64", "byte", "u32", "u64", "u16", "i8", "i16"],
  f64: ["f32", "i32", "i64", "byte", "u32", "u64", "u16", "i8", "i16"],
  byte: ["i32", "i64", "f32", "f64", "char", "u32", "u64", "u16", "i8", "i16"],
  u32: ["i32", "i64", "f32", "f64", "byte", "u64", "u16", "i8", "i16"],
  u64: ["i64", "i32", "f32", "f64", "byte", "u32", "u16", "i8", "i16"],
  u16: ["i32", "u32", "i64", "u64", "f32", "f64", "byte", "i8", "i16"],
  i8: ["i16", "i32", "i64", "u64", "f32", "f64", "byte", "u16", "u32"],
  i16: ["i32", "i64", "u64", "f32", "f64", "byte", "u16", "u32", "i8"],
  char: ["i32", "byte"],
};

/**
 * The builtin method surface of the two builtin enums. `isPresent`/`isAbsent`
 * cover Option isSome/isNone and Result isOk/isErr (variant 0 carries the
 * payload on both); `mapErr` is the one method whose payload-carrying variant
 * is tag 1 (Result's Err). Receivers keep their value — the read of the tag
 * and the payload COPY leave the receiver's reference alone — except that the
 * payload-producing methods (unwrapOr/okOr/map/mapErr/andThen) consume a
 * receiver that was already a temporary (the RC pass drops the dead enum
 * container after the payload copy, exactly like `?`'s Ok arm).
 */
export type OptionResultMethod = "isPresent" | "isAbsent" | "unwrapOr" | "unwrap" | "okOr" | "map" | "mapErr" | "andThen";

/**
 * One resolved member of an `extern "ns" class`:
 * the host door's shape, as the checker resolved it. `mangled` keys the
 * synthesized extern signature in `functions` (the import stub the emitter
 * binds); `wasmField` is the import's field name in the
 * `rho_extern_<ns>` module — one field per declared shape, so a host
 * binding binds one function per member (overloads of one name live at
 * distinct arities and spell the arity when the class carries them).
 */
export interface ExternClassMemberSig {
  kind: "constructor" | "static" | "method" | "getter" | "setter";
  /** The declared member name (constructors answer to `new`). */
  name: string;
  /** The explicit argument count (a method's receiver excluded). */
  arity: number;
  /** The synthesized fn name (the `functions` table key, the call's target). */
  mangled: string;
  /** The wasm import's field name in the `rho_extern_<ns>` module. */
  wasmField: string;
  /** The full signature (a method's `self` rides first). */
  params: { name: string; type: RhoType; nameSpan: Span }[];
  returnType: RhoType;
  span: Span;
}

/** One resolved `extern "ns" class` declaration: the type and its doors. */
export interface ExternClassInfo {
  /** The declared class name. */
  name: string;
  /** The namespace, as written between the quotes. */
  ns: string;
  /** The nominal handle type the class declares. */
  type: HandleType;
  members: ExternClassMemberSig[];
}

export interface BuiltinCallInfo {
  kind:
    | "layout_const"
    | "half_to_f32"
    | "half_to_bits"
    | "half_from_f32"
    | "half_from_bits"
    | "weak_new"
    | "weak_upgrade"
    | "array_new"
    | "array_new_cap"
    | "array_new_fill"
    | "array_new_tabulate"
    | "array_push"
    | "array_pop"
    | "array_get"
    // The fixed array's runtime-indexed element read (the checker's law
    // admitted the site): `path` names the lowering shape — "memory" rides
    // the `rho_fix_getg` address family over the heap field the receiver
    // path names, "switch" dispatches member-wise over the group receiver.
    | "fix_get"
    | "slice_get"
    | "array_get_unchecked"
    | "array_set"
    | "array_set_unchecked"
    | "array_len"
    | "array_insert"
    | "array_remove_at"
    | "array_contains"
    | "array_indexOf"
    | "array_first"
    | "array_last"
    | "array_clear"
    | "array_truncate"
    | "fixarr_toArray"
    | "bytes_new"
    | "bytes_new_cap"
    | "bytes_new_fill"
    | "bytes_push"
    | "bytes_get"
    | "bytes_get_unchecked"
    | "bytes_set"
    | "bytes_set_unchecked"
    | "bytes_len"
    | "slice_len"
    | "slice_get_unchecked"
    | "slice_set_unchecked"
    | "map_new"
    | "map_new_cap"
    | "map_set"
    | "map_get"
    | "map_get_or"
    | "map_get_or_init"
    | "map_has"
    | "map_len"
    | "map_remove"
    | "map_keys"
    | "map_values"
    | "set_new"
    | "set_new_cap"
    | "set_add"
    | "set_has"
    | "set_len"
    | "set_remove"
    | "range_len"
  | "str_len"
    | "str_chars"
    | "str_char_at"
    | "str_chars_count"
    | "str_byte_at"
    | "str_slice_bytes"
    | "str_char_index_at"
    | "str_from_bytes"
    | "str_into_bytes"
  | "float_math"
  | "float_class"
  | "float_to_bits"
  | "float_from_bits"
  | "checked_arith"
  | "int_bits"
  | "int_cmp"
  | "simd"
  | "simd_bridge"
  | "simd_load"
  | "simd_store"
  // The typed scalar loads/stores over byte storage (Bytes, Array[byte],
  // Slice[byte]): the lowering turns each into the `rho_bytes_load_*` /
  // `rho_bytes_store_*` call the emit plan expands into its ONE wasm memory
  // instruction at the site — the same in-place law the window shapes keep.
  | "scalar_load"
  | "scalar_store"
  // The threads tier's atomic primitives (std/atomic's vocabulary; the
  // lowering turns each into the `rho_atomic_*` call the emit plan expands
  // into its one wasm atomic instruction).
  | "atomic_region_base"
  | "atomic_load_i8"
  | "atomic_load_i16"
  | "atomic_load_i32"
  | "atomic_load_i64"
  | "atomic_store_i8"
  | "atomic_store_i16"
  | "atomic_store_i32"
  | "atomic_store_i64"
  | "atomic_add_i32"
  | "atomic_add_i64"
  | "atomic_sub_i32"
  | "atomic_sub_i64"
  | "atomic_and_i32"
  | "atomic_and_i64"
  | "atomic_or_i32"
  | "atomic_or_i64"
  | "atomic_xor_i32"
  | "atomic_xor_i64"
  | "atomic_xchg_i32"
  | "atomic_xchg_i64"
  | "atomic_cas_i32"
  | "atomic_cas_i64"
  | "atomic_poll_i32"
  | "atomic_poll_i64"
  | "atomic_notify_i32"
  // The memory statistics' std-only primitives (std/memory's vocabulary;
  // the lowering turns each into the fixed-runtime getter call — the same
  // specification exports the host reads, so both surfaces answer one
  // number by construction).
  | "mem_stats_live_objects"
  | "mem_stats_allocs"
  | "mem_stats_frees"
  | "mem_stats_live_bytes"
  | "mem_stats_high_water"
  | "mem_stats_pages"
  | "mem_stats_hist"
  | "raw_load32"
  | "raw_load64"
  | "raw_load16"
  | "raw_load8"
  | "raw_loadf32"
  | "raw_loadf64"
  | "raw_loadv128"
  | "raw_store32"
  | "raw_store64"
  | "raw_store16"
  | "raw_store8"
  | "raw_storef32"
  | "raw_storef64"
  | "raw_storev128"
  | "raw_mem_size"
  | "raw_mem_grow"
  | "raw_bytes_ptr"
  | "raw_trap"
  // The panic hook's core-route vocabulary: `raw_string_from` builds the
  // string object a hook's TrapInfo carries from raw record bytes,
  // `raw_call_hook` dispatches the registered closure, and `set_panic_hook`
  // is the user-facing registration builtin (compiler-emitted, so core).
  | "raw_string_from"
  | "raw_call_hook"
  | "set_panic_hook"
  | "rho_alloc"
  | "rho_raw_alloc"
  | "rho_dup"
  | "rho_drop"
    | "print"
  | "cancelled"
  | "read_line"
  | "assert"
  | "debug_assert"
  | "unreachable"
  | "extern_bound"
  | "enum_method";
  /** The compile-time i32 answer a `layout_const` call resolved to. */
  value?: number;
  /** Which 16-bit float storage type a conversion rides (f16 or bf16 — the widths share one law). */
  halfKind?: "f16" | "bf16";
  /** True when invoked as `receiver.method(args...)` rather than `fn(receiver, args...)`. */
  isMethod: boolean;
  /** Type arguments / metadata needed by lowering. */
  typeArgs?: RhoType[];
  /**
   * For fix_get (the fixed array's runtime-indexed read): the lowering shape
   * the receiver serves — "memory" (the `rho_fix_getg` address family over
   * the heap field the receiver path names) or "switch" (the member dispatch
   * over the group receiver).
   */
  fixPath?: "memory" | "switch";
  /** For weak_upgrade / map_get: the Option[T] EnumType returned. */
  optionType?: EnumType;
  /**
   * For enum_method: which Option/Result builtin method the call names. The
   * receiver's EnumType (the typeOf of the callee's object) supplies the
   * variant layout the lowering reads; `enumFnType` supplies the function
   * argument's signature for map/mapErr/andThen; `enumResultType` supplies
   * the enum the call builds for those three and for okOr.
   */
  enumMethod?: OptionResultMethod;
  /** For enum_method's map / mapErr / andThen: the function argument's type. */
  enumFnType?: FnType;
  /** For enum_method's map / mapErr / andThen / okOr: the enum the call builds. */
  enumResultType?: EnumType;
  /**
   * For print, println, eprint and eprintln: the type of the value written.
   * For float_math / float_to_bits: the receiver's f32/f64 type. For
   * float_from_bits: the RESULT f32/f64 type (the argument is its bits).
   */
  argType?: RhoType;
  /**
   * For a MULTI-argument print/println/eprint/eprintln: every argument's
   * type, in written order (the single-argument call keeps `argType`). The
   * lowerer writes each argument through its own law — the direct helper for
   * a scalar, its Show for anything else — with the separator and the
   * newline around them; nothing packs.
   */
  argTypes?: RhoType[];
  /** For float_math / float_class: which intrinsic the call names. */
  floatOp?: FloatMathOp | FloatClassOp;
  /** For simd / simd_load / simd_store: which SIMD intrinsic the call names. */
  simdOp?: SimdOp;
  /**
   * For the bitcast bridges (`v.asF32x4()`, `v.bits()`): the target family,
   * or undefined when the bridge lands on the raw `V128`. No instruction
   * exists — the bridge is pure typing, the same bits under the other
   * surface's name; the lowering moves the value's local.
   */
  simdBridge?: SimdLanes;
  /** For simd / simd_load / simd_store: the lane family (f32x4, i32x4, f64x2, i64x2, i16x8 or i8x16). */
  simdLanes?: SimdLanes;
  /**
   * For the extract/replace SIMD ops: the compile-time lane index within the
   * family's lane count (0..3, or 0..1 on f64x2/i64x2 — the argument was
   * checked to be an integer literal at the surface; the wasm instruction
   * carries it as an immediate).
   */
  simdLane?: number;
  /** For the i8x16.shuffle method: the sixteen compile-time lane indices 0..31. */
  simdShuffleLanes?: number[];
  /** For the Bytes/byte-view extended loads: the sign/zero-extended 8-byte window shape. */
  simdExt?: "8x8_s" | "8x8_u" | "16x4_s" | "16x4_u" | "32x2_s" | "32x2_u";
  /** For simd_load / simd_store: the collection family the window loads from (`*_unchecked` = the escape hatch spelling). */
  simdOver?: "array" | "bytes" | "array_unchecked" | "bytes_unchecked" | "slice" | "slice_unchecked";
  /** For scalar_load / scalar_store: which typed scalar form the call names (i8, u8, i16, u16, i32, u32, i64, f32, f64). */
  scalarForm?: ScalarMemForm;
  /** For checked_arith: which checked method the call names (the `checked_` suffix). */
  arithOp?: CheckedArithOp;
  /** For int_bits: which bit intrinsic the call names. */
  intOp?: IntBitOp;
  /**
   * For assert / debug_assert / unreachable: the message text. The message
   * must be a string template expression (checked here): a plain literal's
   * text lands in this field, the lowering puts it in the static string pool
   * and the trap record carries the pool address and byte length, so the
   * host reads the message after the trap without allocating on the trap
   * path. A literal with `${...}` interpolations instead sets msgTemplate —
   * its static parts ride the pool the same way and its values are formatted
   * into the message bytes at trap time.
   */
  msg?: string;
  /** For assert / debug_assert / unreachable: the message is a template whose pieces the lowering formats on the trap path. */
  msgTemplate?: boolean;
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
  /**
   * How many ERRORS the closure's own check added (`after - before`).
   * The method-sugar receiver replay consults this: a check that added no
   * error replays silently (its records are identity-keyed, the capture
   * moves attribute to it — see `LocalVar.movedBy` — and every warning the
   * body can emit is one-per-site, so the replay stays warning-silent too),
   * a check that added any error is refused the replay so nothing fires
   * twice. Warnings never count (a style lint is not a refusal) — counting
   * them refused well-typed programs whose only mark was a W0002 naming
   * lint inside the closure.
   */
  errorDelta: number;
}

/** A top-level function referenced as a first-class value (without calling it). */
/**
 * One inherent impl of a generic type with the argument pattern its header
 * spells: `freeParam[i]` is the type's own parameter index the argument
 * leaves open (`impl List[T]`'s `[T]`), `fixed[i]` the concrete type a
 * fixed argument resolves to (`impl List[i32]`'s `i32`). A call on an
 * instance matches an entry when every free position matches by being free
 * and every fixed position typesEqual's the instance's argument; the
 * most-specific matching entry (the one whose fixed positions are a
 * superset of every other match's) owns the method materialization.
 */
export interface GenericImplEntry {
  decl: ImplDecl;
  /** True at position i when the argument leaves the type's own parameter i free (`impl List[T]`). */
  free: boolean[];
  /** The resolved concrete type at a fixed position (`impl List[i32]`'s `i32`). */
  fixed: (RhoType | undefined)[];
  /**
   * The block's own bounds (`impl[T: Dtype] NdArray[T]`'s `[T: Dtype]`) —
   * additional to the declaration's. A bounded block is a candidate only
   * where the instance's type argument carries the bounds: the match gate
   * reads this, and the E0237 voice names the missing bound from it.
   * Absent on an unbounded block.
   */
  bounds?: TypeParamBound[];
  /**
   * The folded constant at a fixed CONST position (`impl Mat[3, 2]`'s `3`),
   * parallel to the params — `undefined` at every type position and at a
   * free const position. A const position matches by value: the pattern
   * fixes the argument tuple's constant exactly.
   */
  fixedConst?: (ConstArgValue | undefined)[];
}

/**
 * One binary operator trait impl's right-hand binding, the operator
 * resolution's registry entry (`operatorRhsEntries`). A concrete impl's
 * entry answers both halves eagerly (`rhs`, `mangled`); a generic template's
 * entry carries the written binding and the block, and the operator site
 * resolves `rhs` per instance before the pair match. `explicit` distinguishes
 * the header-spelled binding (`impl Mul[f64] for V`) from the un-named
 * impl's `Self` binding — the pair match reads an exact explicit match
 * before the `Self` one.
 */
export interface OperatorRhsEntry {
  /** The impl block the entry came from (the diagnostics' note target). */
  decl: ImplDecl;
  /**
   * The concrete impl's resolved `Rhs` type (the header's type argument, or
   * the implementing type itself for the un-named spelling). Undefined on a
   * template entry: the binding resolves per instance (`rhsExpr` under the
   * instance's bindings, or the instance itself when un-named).
   */
  rhs?: RhoType;
  /** The template's written binding (`impl[T] Mul[Vec2[T]]`'s `Vec2[T]`). */
  rhsExpr?: TypeExpr;
  /** True when the impl header spelled the binding in the trait's type-argument list. */
  explicit: boolean;
  /** The concrete impl's registered method key (`V__mul`, `V__mul$f64`). */
  mangled?: string;
  /** The concrete impl method's answer (the trait law pins it to `Self`). */
  returnType?: RhoType;
  /** Where the impl sits — the note a refusal or an ambiguity attaches. */
  span: Span;
  /** The impl header's spelling (`impl Mul[f64] for NdArray[T]`), for the diagnostics. */
  header: string;
}

/**
 * One resolvable operator impl for a left-operand type, the pair
 * resolution's candidate: the `Rhs` binding resolved at the left type (a
 * concrete impl answers eagerly; a template's written binding resolves per
 * instance), and the materialization that answers the registered method
 * signature. Enumeration never materializes — the expected-type probe and
 * the pair match read `rhs` alone — so a refusing site names the candidate
 * bindings without compiling anything.
 */
export interface OperatorImplCandidate {
  /** The impl's `Rhs` binding, resolved at the left operand's type. */
  rhs: RhoType;
  /** True when the header spelled the binding (the exact-match class). */
  explicit: boolean;
  /** The concrete impl's registered signature (undefined on a template). */
  sig?: FnSignature;
  /** The registered method key (undefined on a template). */
  mangled?: string;
  /** The impl header's spelling, for the diagnostics. */
  header: string;
  /** Where the impl sits — the note an ambiguity attaches. */
  span: Span;
  /** The method signature, materializing a template entry when needed. */
  materialize(span: Span): FnSignature | undefined;
}

/**
 * A generic method found at a call site with its own type parameters still
 * open: the call infers them from its arguments (explicit type arguments
 * pinning the head), then materializes the instance. `ownerBindings` are
 * the receiver-derived bindings (the type's own parameters at the
 * instance's arguments); `ownParams` the method's own parameters; the
 * mangled instance appends the own bindings' spellings
 * (`Lazy[i32, string]__map__f64`).
 */
export interface MethodTemplate {
  method: FnDecl;
  ownerParams: string[];
  ownerBindings: Map<string, RhoType>;
  ownParams: string[];
  /** The concrete receiver type (`self`'s type at this call). */
  instanceType: RhoType;
  /** The mangled prefix (`Lazy[i32, string]__map`) before the own bindings. */
  mangleBase: string;
  /** The methods-table key the materialized signature registers under. */
  displayKey: string;
  /** Where the template was found, spelled for the diagnostics. */
  originLabel: string;
  /**
   * The trait the template serves, when it was found in a trait impl (`impl
   * Builder for Widget { fn make[T](...) }`): the materialized signature
   * carries the trait's name, so a call through a bound reads the
   * static-dispatch law unchanged. Inherent and ext templates leave it
   * unset (their signatures carry no trait).
   */
  traitName?: string;
}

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
  /**
   * A mut method's value form: the capture slot holds the receiver's CELL
   * (the `let mut` binding's shared box), not a copy of the value — the
   * thunk reads the cell as a borrowed view and dispatches under the
   * borrowed-receiver ABI, so every call mutates the object the binding
   * still names.
   */
  mut?: boolean;
}

/**
 * A single-payload enum variant referenced as a function value (`E2.A`
 * spelled where the expected type is the fn type `(P) -> E2`): the variant
 * constructor, wrapped as a zero-capture closure object. The hoisted body
 * takes the payload and allocates the variant — the same shape as a method
 * value over a nullary environment.
 */
export interface VariantCtorValueInfo {
  /** The (possibly instantiated) enum's def. */
  def: EnumDef;
  /** Index of the variant inside `def.variants`. */
  variantIndex: number;
  /** The variant's payload types; exactly one entry at every use of this map. */
  payloadTypes: RhoType[];
  /** The fn type the site expected: one parameter, returning the enum. */
  fnType: FnType;
}

/** A call whose callee is a value of function type (dispatched via call_indirect). */
export interface FnCallInfo {
  paramTypes: RhoType[];
  retType: RhoType;
}

/**
 * One variadic call site (see `Checker.variadicCalls`): the resolved target
 * function — a concrete variadic fn's name, or the generic instance's
 * mangled name — the gathered element type, the fixed-prefix count, and the
 * argument index of a trailing spread (`f(prefix, xs...)`). The lowerer
 * checks this map first at every call: the fixed arguments lower like a
 * plain call's, then the rest parameter's `Array[elem]` builds from the
 * gathered tail — or, when the callee's refinement applies and the tail is
 * exactly one spread, the source's borrowing view passes straight through
 * with nothing built at all.
 */
export interface VariadicCallInfo {
  /** The function (instance) the call resolves to. */
  target: string;
  /** The rest parameter's element type every gathered argument carries. */
  elem: RhoType;
  /** The arguments before the rest slot (the callee's fixed prefix). */
  fixedCount: number;
  /** The argument index of the trailing spread, when the call spreads one. */
  spreadArg?: number;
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
  /**
   * A `mut self` requirement: the thunk reads the box's payload as a
   * BORROWED view and forwards it under the borrowed-receiver ABI (the
   * impl method's own `mut self` marking), the box itself kept alive — its
   * parameter is borrowed and the payload reference belongs to the box.
   * The plain entries keep the consumed law: the payload forwards by value
   * and the box's release at frame end matches.
   */
  mutRecv?: boolean;
  /**
   * A `Self`-returning requirement: the trait object form of the result —
   * the thunk calls the concrete method (whose `returnType` field names the
   * CONCRETE answer), then boxes that answer into a fresh `dyn Trait` object
   * and returns the box. `returnType` stays the concrete answer (the inner
   * call's type and the box's payload layout); the DYN call site reads the
   * boxed type from `DynMethodInfo.returnType`, which carries the trait's
   * own `dyn Trait`.
   */
  boxesSelf?: boolean;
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
 * One re-box target of a dyn-to-dyn upcast (`d as dyn Super` where `d: dyn
 * Sub`): the concrete type `T` the box may carry, with both vtables. The
 * upcast site reads the box's +12 slot, compares it against each target's
 * (Sub, T) vtable slot — claimed here, so the comparison is an identity —
 * and on a match re-boxes the payload under the (Super, T) vtable. The
 * fallback arm is `unreachable`: every `dyn Sub` box was built from one of
 * these pairs, all known in this module.
 */
export interface DynReboxTarget {
  /** The concrete type both vtables name. */
  type: RhoType;
  /** The (srcTrait, T) entries — the slot the incoming box carries. */
  fromEntries: DynVtableEntry[];
  /** The (dstTrait, T) entries — the re-boxed object's vtable. */
  toEntries: DynVtableEntry[];
}

/**
 * One dyn-to-dyn upcast site, recorded when the written trait of the target
 * is a (transitive) supertrait of the source's. The lowerer emits the
 * compare-and-re-box chain over `targets`.
 */
export interface DynReboxInfo {
  /** The trait the incoming box was built for (`dyn Sub`). */
  srcTrait: string;
  /** The trait being upcast to (`dyn Super`) — a transitive supertrait. */
  dstTrait: string;
  targets: DynReboxTarget[];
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
  /**
   * A `mut self` requirement: the dispatch is BORROWED — the call reads the
   * box instead of consuming it (`borrowRecv` on the callIndirect), the box
   * keeps its value and its binding stays fully usable, and the vtable
   * thunk hands the impl method a borrowed view of the payload (the
   * mutation lands in the shared payload object, visible through the box
   * afterwards). The plain requirement keeps the consumed-box law: the
   * dispatch forwards the payload's ownership out of the box, which the
   * call site then drops.
   */
  mutDispatch?: boolean;
  /**
   * A `Self`-returning requirement: the answer is the trait's own object
   * form — the vtable entry's thunk calls the impl method and boxes the
   * concrete answer — so the call's type is `dyn Trait` and the result is a
   * fresh box, not the concrete value. This flag tells the lowerer the
   * indirection returns a BOX whose payload layout rides the entry's
   * concrete answer (both cross as one heap pointer, so the wasm ABI is
   * unchanged).
   */
  boxesSelf?: boolean;
}

/**
 * One printed value's Show dispatch, recorded by the print/interpolation
 * gates (see `Checker.showCalls`). `fn` is the static path: the mangled
 * `show` method to call (a user impl or a compiler-provided default
 * printer), taking the value as its sole `self` parameter and returning a
 * fresh string. `dyn` is the dynamic path through a trait object's vtable,
 * positioned by the trait's declaration order.
 */
export type ShowCallSite = { kind: "fn"; name: string } | { kind: "dyn"; methodIndex: number };

/**
 * One composite key type's synthesized table walks (see
 * `Checker.ensureKeyHelpers`), exposed on `CheckResult` for the lowerer's
 * Map/Set operations. `hash`/`eq`/`clone` name the three plain functions the
 * synthesis registered; `boxType` is the heap key type the table stores —
 * the composite itself, or the equivalent anonymous tuple for a `value
 * struct` (a fixed array included), which every table operation boxes the
 * group into so the slot's one key word carries a pointer like every other
 * heap key; `eqFnType` types the fn value the probe takes for `eq`.
 */
export interface KeyHelperSet {
  hash: string;
  eq: string;
  clone: string;
  boxType: RhoType;
  eqFnType: FnType;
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
export class AssignmentFlow {
  /** Source offset -> the state `assignedFlow` held there. */
  private readonly states = new Map<number, boolean>();

  /** Checker-internal recording; not part of the query surface. */
  record(offset: number, assigned: boolean): void {
    this.states.set(offset, assigned);
  }

  /**
   * The definite-assignment state at source `offset`: `true` when the
   * deferred binding is definitely assigned there, `false` when no path to
   * the position carries its initializing assignment (a read there is the
   * checker's use-before-assignment error), and `undefined` when nothing was
   * recorded at the offset — the checker never walked a deferred binding
   * occurrence at that position.
   */
  stateAt(offset: number): boolean | undefined {
    return this.states.get(offset);
  }

  /** The offsets with a recorded state, sorted (diagnostic/test surface). */
  recordedOffsets(): number[] {
    return [...this.states.keys()].sort((a, b) => a - b);
  }

  /** Rebuild a flow table from a structured clone (a worker transfer): the
   * clone keeps the recorded states but not the prototype `stateAt` rides. */
  static revive(plain: { states: Map<number, boolean> }): AssignmentFlow {
    const flow = Object.create(AssignmentFlow.prototype) as AssignmentFlow;
    (flow as unknown as { states: Map<number, boolean> }).states = plain.states;
    return flow;
  }
}

/**
 * One associated-member use the checker resolved: a projection read
 * (`T.Item`, `Self.Item`, the trait's own bare `Item`), a bound constraint's
 * member name (`Iter[Item = i32]`), or an associated-const length read
 * (`[f32; T.CAP]`, `[0.0; T.CAP]`). `span` is the member segment as written —
 * the name an editor query addresses — and `(traitName, member)` is the
 * symbol identity, checker-resolved, so a same-named member of another trait
 * never joins. Recorded once per site: the per-instantiation re-resolutions
 * dedupe on the span.
 */
export interface AssocUse {
  traitName: string;
  member: string;
  span: Span;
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
  /** Top-level constants by merged name (`module.NAME` for imported files). */
  consts: Map<string, ConstDef>;
  /** IdentExpr sites resolved to a constant: the lowerer inlines the literal. */
  constUses: Map<IdentExpr, ConstDef>;
  /** Resolved type of every checked expression node. */
  typeOf: Map<Expr, RhoType>;
  /** Declared type of every let binding. */
  localTypes: Map<LetStmt, RhoType>;
  /** Declared type of every for-loop variable. */
  forVarTypes: Map<ForStmt, RhoType>;
  /**
   * The iterator-loop lowering record (see the Checker's `forIterators`): a
   * plain `for` whose iterable implements the iterator trait carries one row,
   * keyed by the ForStmt. The zip form never takes one (its sides refuse).
   */
  forIterators: Map<ForStmt, ForIteratorRecord>;
  /** A zip form's two element types, keyed by the ForStmt (see forZipTypes). */
  forZipTypes: Map<ForStmt, [RhoType, RhoType]>;
  /**
   * A `loop` expression's break-value join record (see LoopBreakRecord): the
   * lowerer reads `valued`/`joinType` to decide whether the loop-result
   * local exists and what type it rides.
   */
  loopValueTypes: Map<LoopExpr, LoopBreakRecord>;
  /** Enum constructor resolution for CallExpr / PathExpr nodes. */
  enumCtors: Map<Expr, EnumCtorInfo>;
  /** Pattern resolution for match arms. */
  patternInfo: Map<Pattern, PatternInfo>;
  /** Resolved method call -> mangled function name. */
  methodCalls: Map<CallExpr, string>;
  /** The extern class declarations, keyed by class name. */
  externClasses: Map<string, ExternClassInfo>;
  /** An extern class member call resolved to its synthesized fn name. */
  handleCalls: Map<CallExpr, string>;
  /** An extern class getter read resolved to its fn name. */
  handlePropReads: Map<FieldExpr, string>;
  /** An extern class setter write resolved to its fn name. */
  handlePropWrites: Map<AssignStmt, string>;
  /**
   * Associated-member uses the checker resolved, one entry per written site
   * (see `AssocUse`). The editor queries read it: rename, references and
   * highlight over a projection are the checker's exact answers, keyed by
   * the member segment's own span.
   */
  assocUses: readonly AssocUse[];
  /** The mut call sites whose receiver passed the place law (see the set). */
  mutMethodCalls: Set<CallExpr>;
  /** The range walk's own functions: every pull site emits the walk-entry invariant check first (the record's trap rows). */
  rangeWalkFns: Set<string>;
  /** Whether the type is THE compiler-provided `Range` (the def identity, the range law's own). */
  isRangeType: (type: RhoType) => boolean;
  /** Resolved builtin call info. */
  builtinCalls: Map<CallExpr, BuiltinCallInfo>;
  /** The packed-struct view creations resolved to their `View[S]` types, keyed by the call node (the lowering's bounds check and data-pointer word read the elem's packed layout through it). */
  viewCreations: Map<CallExpr, RhoType>;
  /** The trap-entry raise sites whose calls lower as the record fill itself (the std trap entry's law). */
  trapRaises: Set<CallExpr>;
  /** Indexed reads `a[i]` resolved to their element-read shape, keyed by node. */
  indexSites: Map<IndexExpr, BuiltinCallInfo>;
  /**
   * User index reads (`t[i]` through an `impl Index for T`): the synthesized
   * `get` method call the lowerer lowers exactly as a written call.
   */
  userIndexCalls: Map<IndexExpr, CallExpr>;
  /**
   * The bracket range spellings resolved to their `impl Index` `get`
   * overload: `g[a..b]` (SliceExpr keyed) and the multi-axis list
   * `g[a..b, c..d]` riding `userIndexCalls` (IndexExpr keyed). The value is
   * the synthesized `get` call the lowerer lowers as a written call.
   */
  userSliceIndexCalls: Map<SliceExpr, CallExpr>;
  /**
   * User index writes (`t[i] = v` / compound): the synthesized `set` method
   * call — argument list `[index, value]`, the compound form's value being
   * the read-compute expression the checker assembled (its read is the
   * impl's own synthesized `get` call).
   */
  userIndexAssignCalls: Map<AssignStmt, CallExpr>;
  /**
   * `as`/`as?` sites resolved to a project conversion: node -> the mangled
   * conversion function (`T__from__S` for `as`, `T__tryFrom__S` answering the
   * impl's `Result[T, E]` for `as?`) the lowerer calls with the operand.
   */
  castCalls: Map<CastExpr, string>;
  /** The dynamic leaf-conversion casts (`d as? T`), keyed to their door's fn name. */
  dynamicAsCasts: Map<CastExpr, string>;
  /** Labeled `break`/`continue` resolved to their target loop statement. */
  labelTargets: Map<BreakStmt | ContinueStmt, WhileStmt | LoopExpr | ForStmt>;
  /** The declared index binding of a `for i, v in items` header, when written. */
  forIndexNames: Map<ForStmt, string>;
  /** Resolved `?` try expression info. */
  tryInfos: Map<TryExpr, TryInfo>;
  /**
   * Generic function call sites: the CallExpr is resolved to the mangled name
   * of the monomorphized instance it calls (for example `id__i32`).
   */
  genericCalls: Map<CallExpr, string>;
  /** Variadic call sites with their resolved targets and gathered tails. */
  variadicCalls: Map<CallExpr, VariadicCallInfo>;
  /** Closure expression sites with their captures (in env layout order). */
  closureSites: Map<ClosureExpr, ClosureInfo>;
  /** Expressions used as first-class function values: a bare non-generic
   * function name, or a generic function named with its type arguments. */
  fnValues: Map<Expr, FnValueInfo>;
  /** Calls dispatched through a function-typed value. */
  fnCalls: Map<CallExpr, FnCallInfo>;
  /** Method accesses used as values (`h.op` without calling it). */
  methodValues: Map<FieldExpr, MethodValueInfo>;
  /**
   * Single-payload variants used as function values (`E2.A` where the
   * expected type is a fn type returning `E2`), keyed by the PathExpr node.
   */
  variantCtorValues: Map<PathExpr, VariantCtorValueInfo>;
  /**
   * The expression-position associated-const reads (`T.TAG` as a value, the
   * tag-dispatch law), keyed by the PathExpr node: the folded compile-time
   * value and the const's declared scalar family. The lowerer answers the
   * node with the constant instruction; the match dispatch reads it to
   * select the one arm a literal-scrutinee match keeps.
   */
  assocConstReads: Map<PathExpr, { value: number | bigint; typeName: string }>;
  /**
   * `let` bindings captured MUTABLY by a closure, mapped to the heap cell type
   * their value lives in. Both the enclosing function and every capturing
   * closure read and write the variable through that cell (see the boxed-local
   * law in `noteLocalUse`).
   */
  boxedLocals: Map<LetStmt, StructDef>;
  /** The async fn frame plans (the lowerer's state machines), keyed by fn name. */
  asyncFrames: Map<string, import("./async.js").AsyncFramePlan>;
  /** The `Future$<name>` struct per async fn (the call sites' value type). */
  futureStructs: Map<string, import("../types.js").StructType>;
  /** The await sites the statement walk pre-approved (the position law). */
  legalAwaits: Set<AwaitExpr>;
  /** Per-await resolution for the lowerer. */
  awaitInfos: Map<AwaitExpr, import("./async.js").AwaitInfo>;
  /** Upcast sites (`expr as dyn Trait` and implicit flows into dyn positions). */
  dynUpcasts: Map<Expr, DynUpcastInfo>;
  /** Dyn-to-dyn upcast sites (`d as dyn Super` over a supertrait chain). */
  dynReboxes: Map<Expr, DynReboxInfo>;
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
   * `==`/`!=` sites whose operands are the builtin structural collections
   * (`Array[T]`, `[T; N]`, `Bytes`): node -> the collection type, whose
   * element law the checker has verified (every element type itself
   * supports `==`, the tuple comparison's law). The lowerer emits the
   * element-wise expansion — per-element compares, a length equality
   * gate, bytewise for Bytes — and negates for `!=`.
   */
  collectionEqs: Map<BinaryExpr, RhoType>;
  /**
   * Ordering sites whose operands are the builtin `Bytes` (`<`, `<=`, `>`,
   * `>=`): node -> the type (always `Bytes`). The checker verified both
   * sides name the same type; the lowerer emits one borrowed runtime
   * compare — lexicographic by unsigned byte, shorter-is-less on a prefix
   * tie — and reads the operator's sign against zero. Every other
   * aggregate stays equality-only.
   */
  collectionCmps: Map<BinaryExpr, RhoType>;
  /**
   * Print/interpolation sites rendering through the Show trait: the printed
   * expression -> its dispatch (see `ShowCallSite`). The lowerer turns each
   * site into a `show` call and hands the string to the path a printed
   * string already takes.
   */
  showCalls: Map<Expr, ShowCallSite>;
  /** The types whose Show impl is a compiler-provided default printer. */
  showDefaults: Set<string>;
  /** The types whose Eq impl is a compiler-provided structural walk (see `ensureEqDefault`). */
  eqDefaults: Set<string>;
  /** The types whose Cmp impl is a compiler-provided structural walk (see `ensureCmpDefault`). */
  cmpDefaults: Set<string>;
  /** The types whose Clone impl is a compiler-provided deep copy (see `ensureCloneDefault`). */
  cloneDefaults: Set<string>;
  /**
   * The composite key types' synthesized table walks (see `Checker.keyHelpersFor`),
   * keyed by the boxed key type's `typeName`. The lowerer reads it at every
   * Map/Set operation whose key names a composite: the entry carries the three
   * walk functions and the boxed key type the operations stage.
   */
  keyHelpers: Map<string, KeyHelperSet>;
  /**
   * The `show` function a Result main's Err diagnostic renders its payload
   * through, when the error type carries Show (see `Checker.mainErrShow`);
   * unset when the payload renders without Show or no printer can serve it.
   */
  mainErrShow: string | undefined;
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
  /**
   * Default-argument fills per call site (see the checker's `defaultArgs`):
   * the CallExprs that omitted trailing arguments, each with the cloned
   * default expressions the lowerer lowers right after the written
   * arguments, in parameter order.
   */
  defaultArgs: Map<CallExpr, Expr[]>;
  /**
   * Implicit lossless-widening sites: the expression -> the {from, to}
   * primitive pair the checker inserted. The recorded nodes' own types are
   * the `to` side already; the lowerer evaluates the node into a temp of the
   * `from` width and emits one `convert` into the wider destination, which
   * covers every consumption shape (binary operand, argument, store, return,
   * field init) with a single hook. `byte -> i32` needs no opcode (a byte
   * value is an i32 in 0..255) and the emitter knows it.
   */
  widenings: Map<Expr, WideningInfo>;
  /**
   * Scalar casts the widening law made redundant, for the W0004 lint voice:
   * a cast whose operand already widens to (or already carries) the cast's
   * target, recorded at a consumption the checker proved absorbs the removal
   * (a slot unify, a binary operand, a comparison). Overload call arguments
   * never record — there the written cast is resolution-bearing (it picks
   * the member), so its removal is not semantics-preserving.
   */
  redundantCasts: RedundantCast[];
  /** Matches the checker proved spell the builtin unwrapOr by hand (W0013). */
  unwrapOrMatches: UnwrapOrMatch[];
}

/**
 * One `match` the checker resolved over the builtin `Option`/`Result` in the
 * exact `unwrapOr` shape (the W0013 lint): exactly two unguarded arms, the
 * carrying variant (`Some`/`Ok`) binding its payload and answering it bare,
 * the absent variant (`None`, or `Err(_)` with a wildcard payload) answering
 * the fallback expression. The checker records only what it PROVED — the
 * scrutinee's type is the builtin enum, the arm shapes are the resolved
 * `PatternInfo`s — so the lint voice renders diagnostics and fixes without
 * re-guessing types or spellings.
 */
export interface UnwrapOrMatch {
  /** The match expression (the whole region a fix would rewrite). */
  match: MatchExpr;
  /** The scrutinee expression: the receiver the rewrite spells. */
  scrutinee: Expr;
  /** The carrying arm's payload binding name (the name the arm body reads). */
  binding: string;
  /** The absent arm's body: the fallback the rewrite spells as the argument. */
  fallback: Expr;
  /** The builtin family the arms resolved over: `Option` or `Result`. */
  base: "Option" | "Result";
}

/** One scalar cast the implicit widening made redundant (the W0004 lint). */
export interface RedundantCast {
  /** The cast expression (its span's tail is the removable `as T` text). */
  cast: CastExpr;
  /** The operand's type, as spelled in the message. */
  from: string;
  /** The cast's target type, as spelled in the message. */
  to: string;
}

/** One inserted lossless widening: the raw type and the wider target. */
export interface WideningInfo {
  from: PrimType;
  to: PrimType;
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
export type PatternInfo =
  | {
      kind: "wildcard";
      /**
       * The wildcard is the resolver's stand-in for a pattern that failed and
       * named its own diagnostic (an unknown variant or struct, a pattern
       * whose enum or scrutinee mismatches): the arm matches everything only
       * by recovery, so the reachability and exhaustiveness passes must not
       * read it as the total coverer the user wrote — one typo must not warn
       * the arms after it unreachable, and must not fake the match
       * exhaustive. A wildcard that stands in because the SCRUTINEE failed
       * stays unmarked: the loose-checking law already attributes that match
       * to the scrutinee's error, and its arms keep covering.
       */
      recovery?: boolean;
    }
  /** Bind the whole matched value to a name (owned reference for heap types). */
  | { kind: "bind"; name: string; type: RhoType }
  /**
   * A typed binding `c: Circle` over a `dyn Trait` scrutinee — the downcast
   * form. `type` is the written concrete type (a heap struct or enum that
   * implements the scrutinee's trait, proven at resolution); the arm matches
   * when the box's vtable base slot is the (trait, concrete) pair's own slot
   * — the compile-time identity the object carries — and the name then binds
   * the payload as `type`. `entries` is the (trait, concrete) vtable the
   * resolution materialized; the lowerer claims its slots and compares the
   * box's stored base against them. A typed arm never proves coverage:
   * impls outside the written set are always possible, so a catch-all arm
   * stays required.
   */
  | { kind: "typedBind"; name: string; type: RhoType; traitName: string; entries: DynVtableEntry[] }
  /** Compare the matched value against a literal; binds nothing. */
  | {
      kind: "lit";
      type: RhoType;
      lit: IntLitExpr | FloatLitExpr | BoolLitExpr | CharLitExpr | StringLitExpr;
      key: string;
    }
  | {
      kind: "variant";
      def: EnumDef;
      variantIndex: number;
      /** Sub-pattern per payload slot, parallel to the variant's payloads. */
      fields: PatternInfo[];
    }
  | {
      kind: "struct";
      def: StructDef;
      /** Sub-pattern per struct field, parallel to `def.fields`. */
      fields: PatternInfo[];
    }
  | {
      kind: "range";
      type: RhoType;
      /** Range endpoints as runtime numbers (bigint for i64). */
      lo: number | bigint;
      hi: number | bigint;
      inclusive: boolean;
      /** Identity used by the unreachable-arm analysis. */
      key: string;
    }
  | { kind: "or"; alts: PatternInfo[] }
  /**
   * An at-binding `name @ sub`: the name binds the whole matched value of
   * `type` while `inner` tests it. Coverage is the inner pattern's alone (a
   * binding never constrains), and the binding joins the arm's name set —
   * or-pattern consistency and scope rules see it exactly like a `bind`
   * sitting beside the inner pattern's own bindings.
   */
  | { kind: "at"; name: string; type: RhoType; inner: PatternInfo }
  /**
   * A slice pattern over an `Array[T]`, `Slice[T]` or fixed-array scrutinee:
   * `prefix` holds one sub-pattern per element position and `rest` the
   * `..rest` tail (name undefined for a bare `..`). The length is a run-time
   * question over the dynamic shapes — at least the prefix's length with a
   * rest, exactly the prefix's length without — so a slice pattern never
   * proves coverage over them; over a fixed array (`fix` defined) the length
   * is static: a wrong total length is a compile error and an exact-length
   * prefix pattern covers like a struct pattern's field column.
   */
  | {
      kind: "slice";
      elem: RhoType;
      prefix: PatternInfo[];
      /** The `..rest` tail: `type` carries the bound view's `Slice[elem]`. */
      rest?: { name?: string; type?: RhoType };
      /** The scrutinee is the fixed array `[elem; n]`: the length is static. */
      fix?: { n: number };
    }
  | { kind: "guarded"; inner: PatternInfo };

/**
 * The break-value join record of one `loop` expression, filled while its body
 * checks: every `break` that targets the loop lands here (the target
 * resolution is the loop stack's, so a break inside a nested loop contributes
 * to that loop's record, never this one). `joinType` is the first
 * contribution's type — a bare `break` contributes unit — and every later
 * contribution unifies against it at its own span, so two different break
 * types refuse naming the law. `valued` says whether any `break EXPR;`
 * contributed (the lowerer's signal for the loop-result local); with no
 * contribution at all the loop's value is never observed and it answers the
 * expected type.
 */
export interface LoopBreakRecord {
  joinType?: RhoType;
  valued: boolean;
  /** The loop expression's own expected type, guiding break-value inference. */
  expected: RhoType | undefined;
}

/**
 * One iterator `for`'s lowering record: the plain `for` whose iterable's type
 * implements the iterator trait (`spec/internals/numeric-surface.md` section
 * 12 fixes the trait's name and member set). The checker resolves the impl's
 * `next` — mangled, per the ordinary impl-method law — and the Option the
 * pulls answer; the lowerer reads the row and lowers the `while let` shape.
 * `optionType` is the impl's `next` return type (`Option[Item]`), from which
 * the tag compare and the payload read derive; `itemType` is the yielded
 * value's type, the loop variable's.
 */
export interface ForIteratorRecord {
  /** The impl's `next` under its mangled name (a plain 1-receiver fn). */
  nextMangled: string;
  /** The yielded value's type: the impl's `Item` binding. */
  itemType: RhoType;
  /** The `next` answer: `Option[Item]`, the tag/payload shape the loop reads. */
  optionType: RhoType;
}

/**
 * The carriers of the E0220 refusal set — every placement a value struct
 * (or a fixed array, the same group family) cannot travel to (see
 * `refuseValueStructPlacement` for the messages). Function returns are
 * absent — the multi-value wasm ABI carries a group result as one flattened
 * value per member (see `flattenWasmResults`), so a `value struct` (and a
 * fixed array) is a legal return of every rho-side callable; only the
 * export/extern boundaries keep their refusal.
 */
export type ValueStructCarrier =
  | "closure capture"
  | "dyn box"
  | "collection element"
  | "enum payload"
  | "weak"
  | "export boundary"
  | "extern boundary"
  | "link door boundary";

/**
 * The carriers of the E0222 refusal set — every law a slice view cannot
 * satisfy (see `refuseSlicePlacement` for the messages). The value-struct
 * list plus four slice-only rows: struct fields (a value struct embeds
 * inline, a slice must not outlive one scope), fixed array elements (the
 * same outlives law one hop deeper — the array is an inline group whose
 * every downstream carrier is a box, a capture or a return), slice
 * elements (a slice of slices has no creator) and construction (no
 * literal, no `Slice.new()`).
 * Function parameters are absent — they are the one allowed crossing. The
 * return splits in two: "function return" for the ordinary fn and inherent
 * methods (the slice parameter law, enforced by the body), "trait method"
 * for the trait surface — a trait requirement and its impls have no body
 * law of their own, and a view returned across the dyn vtable would need
 * the borrow marks the indirect call ABI does not carry.
 */
export type SliceCarrier =
  | "function return"
  | "trait method"
  | "closure capture"
  | "dyn box"
  | "collection element"
  | "enum payload"
  | "weak"
  | "struct field"
  | "fixed array element"
  | "slice element"
  | "export boundary"
  | "extern boundary"
  | "link door boundary"
  | "construction";

/**
 * The compile-time value of a top-level constant, evaluated ONCE by the
 * checker. A scalar leaf carries its primitive type (the adapted type the
 * annotation law fixed) and the value in its natural host reading — `number`
 * for the families up to 32 bits, `bigint` for i64/u64 — while the aggregate
 * nodes mirror the declared type's shape: an array's elements in written
 * order, a struct's fields PARALLEL to `def.fields`, an enum's payload values
 * parallel to the variant's payloads. The lowering reads the tree to build
 * the static data segment (heap shapes) or the constant group (value shapes);
 * nothing re-evaluates an initializer expression at a use site.
 */
export type ConstValue =
  | { k: "int"; type: PrimType; value: number | bigint }
  | { k: "float"; type: PrimType; value: number }
  | { k: "bool"; type: PrimType; value: boolean }
  | { k: "char"; type: PrimType; value: number }
  | { k: "string"; type: PrimType; value: string }
  /**
   * A Bytes value: the buffer's bytes verbatim (each 0..255 — the runtime
   * Bytes object's own content law). Carried so the comptime evaluator can
   * build byte tables (`Bytes.new`/`push`, a bytes literal,
   * `"s".intoBytes()`); a comptime constant declared `Bytes` lands in the
   * static pool as one object with the Bytes type tag — the same immortal
   * shape a pooled array rides, and the runtime's byte surfaces (len, get,
   * iteration, `==`) read it like any other Bytes.
   */
  | { k: "bytes"; type: BytesType; bytes: number[] }
  | { k: "array"; type: ArrayType; elems: ConstValue[] }
  | { k: "struct"; type: StructType; fields: (ConstValue | undefined)[] }
  | { k: "enum"; type: EnumType; variantIndex: number; payloads: ConstValue[] };

/** The scalar leaves a constant expression may read another constant as. */
export type ConstScalarValue = Extract<
  ConstValue,
  { k: "int" | "float" | "bool" | "char" | "string" }
>;

/**
 * One top-level constant: the merged (mangled) name, its resolved type and
 * its initializer. The scalar-literal family (a number, bool, char or string
 * literal, or a number with a leading `-`) keeps the initializer as the
 * SOURCE node — every use site inlines a copy of it, exactly like the
 * literal it names. Every other accepted initializer (an array, struct, enum
 * or tuple literal — nested — or a constant expression over other constants
 * of scalar type) is EVALUATED ONCE here into `value`: the aggregate shapes
 * become static data below the heap start and every mention reads from the
 * segment. The constant never reaches the wasm ABI or the declarations
 * generator.
 */
export interface ConstDef {
  name: string;
  nameSpan: Span;
  type: RhoType;
  init: Expr;
  isPub: boolean;
  /**
   * The compile-time value of the constant-expressions-and-aggregates
   * family, evaluated once by the checker. Undefined on the scalar-literal
   * family, whose mention path re-evaluates the literal initializer (the
   * original inlining law, byte-for-byte).
   */
  value?: ConstValue;
  /**
   * The opt-in comptime family (`const NAME: T = comptime f(args);`): the
   * initializer is one call the checker evaluates after every function body
   * has checked, under the build's stated budgets. The value lands in the
   * same `value` slot the aggregate family reads — the mention and pool
   * paths are the aggregate family's, byte for byte. A refused evaluation
   * is a compile error (E0212), so no value-less mention ever lowers.
   */
  comptime?: boolean;
  /**
   * The wasm tiers the declaration's `#[requires(...)]` contract states
   * (capabilities.ts carries the vocabulary). The checker's E0318 enforces
   * the contract at every use site — a constant is its inlined value, so
   * using one under a build whose features lack the tier refuses there.
   */
  requires?: string[];
}

/**
 * The module qualifier of a merged-project name: `vector.Item` belongs to
 * module `vector`; every plain name (and every built-in Option/Result def)
 * belongs to the root file. Single-file programs have only the root.
 */
export function moduleOfName(name: string): string {
  const idx = name.indexOf(".");
  return idx === -1 ? "" : name.slice(0, idx);
}

/** Whether the (possibly module-qualified) name's last segment is `tail` —
 * the form the json traits answer to (`json.ToJson`, `json.FromJson`):
 * the trait lives with the Json type, the module prefix rides the import. */
export function tailNameIs(name: string, tail: string): boolean {
  return name === tail || name.endsWith(`.${tail}`);
}


/**
 * Restore the class members a structured clone drops (`ctx`'s and `flow`'s
 * prototypes) after a `CheckResult` crossed a worker boundary: the clone
 * carries every Map and Set as plain data, but `ctx.lookup` and
 * `flow.stateAt` — the two methods the query surfaces call — live on the
 * prototypes, which postMessage does not transfer. Everything else on the
 * result is plain data and arrives intact; the revived tables keep the
 * clone's own type objects, which the other tables reference by identity.
 */
export function reviveCheckResult(check: CheckResult): CheckResult {
  return {
    ...check,
    ctx: TypeContext.revive(check.ctx as unknown as Parameters<typeof TypeContext.revive>[0]),
    flow: AssignmentFlow.revive(check.flow as unknown as Parameters<typeof AssignmentFlow.revive>[0]),
  };
}
