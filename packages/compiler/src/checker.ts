/**
 * Type checker for rho.
 * Supports Wasm primitives, structs, enums, local type inference, mandatory
 * top-level signatures, if/else expression typing, and match exhaustiveness.
 * Produces span-backed diagnostics and never throws on type errors.
 */

import {
  AssignOp,
  AssignStmt,
  AssignTarget,
  BinaryExpr,
  BinaryOp,
  BlockExpr,
  BoolLitExpr,
  BreakStmt,
  CallExpr,
  CastExpr,
  CharLitExpr,
  ClosureExpr,
  LoopExpr,
  ContinueStmt,
  DynTypeExpr,
  DestructureElem,
  DestructurePattern,
  Expr,
  ExternDecl,
  FieldExpr,
  FnDecl,
  InterpPart,
  EnumDecl,
  FloatLitExpr,
  ForStmt,
  ArrayLitExpr,
  MapLitExpr,
  SetLitExpr,
  IdentExpr,
  IfExpr,
  ImplDecl,
  AtPat,
  IdentPat,
  IndexExpr,
  SliceExpr,
  IntLitExpr,
  InterpFormatSpec,
  InterpStringExpr,
  LetStmt,
  LitPat,
  MatchArm,
  MatchExpr,
  Module,
  OrPat,
  Param,
  PathExpr,
  Pattern,
  RangePat,
  ReturnStmt,
  SlicePat,
  SliceRest,
  Stmt,
  StringLitExpr,
  StructDecl,
  StructLitExpr,
  StructPat,
  StructPatField,
  TraitDecl,
  TraitMethodSig,
  TryExpr,
  TupleExpr,
  TuplePat,
  TypeExpr,
  TypeParamBound,
  UnaryExpr,
  VariantPat,
  WhileStmt,
  RECOVERY_NAME,
} from "./ast.js";
import { Diagnostic, Span, DIAGNOSTIC_LIMIT_CODE, MAX_DIAGNOSTICS, diagnosticLimitNote, makeError, makeWarning, mergeSpans, closestName } from "./span.js";
import { builtinMethodsOf } from "./builtins-doc.js";
import {
  ArrayType,
  DynType,
  EnumDef,
  EnumType,
  MapType,
  SetType,
  FnSignature,
  FnType,
  ParamDefault,
  PrimName,
  PrimType,
  SimdLanes,
  RhoType,
  StructDef,
  StructType,
  TypeContext,
  isFloatLike,
  isFormattable,
  isFixArray,
  isHeap,
  isInlineEnum,
  isIntLike,
  isNumeric,
  displayTypeName,
  isSlice,
  isValueStruct,
  isV128,
  enumQualifiesInline,
  layoutEnumVariants,
  layoutStructFields,
  structFieldIndex,
  typeName,
  typeName as displayTypeNameOf,
  typesEqual,
  groupTypeMembers,
  wideningTarget,
  valueStructMembers,
} from "./types.js";
import { boundaryAbiValue, isArrayValue, isObjectValue } from "./abi.js";
import { formatConstDefault } from "./format.js";
import { KEYWORDS } from "./lexer.js";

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
const CAST_TARGETS: Partial<Record<PrimName, PrimName[]>> = {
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
 * payload-producing methods (unwrapOr/map/mapErr/andThen) consume a receiver
 * that was already a temporary (the RC pass drops the dead enum container
 * after the payload copy, exactly like `?`'s Ok arm).
 */
export type OptionResultMethod = "isPresent" | "isAbsent" | "unwrapOr" | "unwrap" | "map" | "mapErr" | "andThen";

export interface BuiltinCallInfo {
  kind:
    | "weak_new"
    | "weak_upgrade"
    | "array_new"
    | "array_new_cap"
    | "array_new_fill"
    | "array_new_tabulate"
    | "array_push"
    | "array_pop"
    | "array_get"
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
    | "str_len"
    | "str_chars"
    | "str_char_at"
    | "str_chars_count"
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
  | "simd_load"
  | "simd_store"
    | "print"
  | "read_line"
  | "assert"
  | "debug_assert"
  | "unreachable"
  | "enum_method";
  /** True when invoked as `receiver.method(args...)` rather than `fn(receiver, args...)`. */
  isMethod: boolean;
  /** Type arguments / metadata needed by lowering. */
  typeArgs?: RhoType[];
  /** For weak_upgrade / map_get: the Option[T] EnumType returned. */
  optionType?: EnumType;
  /**
   * For enum_method: which Option/Result builtin method the call names. The
   * receiver's EnumType (the typeOf of the callee's object) supplies the
   * variant layout the lowering reads; `enumFnType` supplies the function
   * argument's signature for map/mapErr/andThen; `enumResultType` supplies
   * the enum the call builds for those three.
   */
  enumMethod?: OptionResultMethod;
  /** For enum_method's map / mapErr / andThen: the function argument's type. */
  enumFnType?: FnType;
  /** For enum_method's map / mapErr / andThen: the enum the call builds. */
  enumResultType?: EnumType;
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
   * them refused well-typed programs whose only mark was a W0201/W0202
   * inside the closure.
   */
  errorDelta: number;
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
  /** The mut call sites whose receiver passed the place law (see the set). */
  mutMethodCalls: Set<CallExpr>;
  /** Resolved builtin call info. */
  builtinCalls: Map<CallExpr, BuiltinCallInfo>;
  /** Indexed reads `a[i]` resolved to their element-read shape, keyed by node. */
  indexSites: Map<IndexExpr, BuiltinCallInfo>;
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
  /** Closure expression sites with their captures (in env layout order). */
  closureSites: Map<ClosureExpr, ClosureInfo>;
  /** Identifiers used as first-class function values. */
  fnValues: Map<IdentExpr, FnValueInfo>;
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
   * Scalar casts the widening law made redundant, for the W0212 lint voice:
   * a cast whose operand already widens to (or already carries) the cast's
   * target, recorded at a consumption the checker proved absorbs the removal
   * (a slot unify, a binary operand, a comparison). Overload call arguments
   * never record — there the written cast is resolution-bearing (it picks
   * the member), so its removal is not semantics-preserving.
   */
  redundantCasts: RedundantCast[];
}

/** One scalar cast the implicit widening made redundant (the W0212 lint). */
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
      /**
       * Legacy single-payload view of slot 0: set only when the variant has
       * exactly one payload and its sub-pattern is a binding or wildcard.
       * Kept for out-of-tree consumers; compiler code must use `fields`.
       */
      binding?: { name: string; type: RhoType; isWildcard: boolean };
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

interface LocalVar {
  type: RhoType;
  mutable: boolean;
  span: Span;
  /** Index of the scope map this binding lives in (0 = function parameters). */
  scopeIndex: number;
  /** Unique id, used to key captures and once-only diagnostics per binding. */
  id: number;
  /**
   * True after a closure captured this struct/enum variable by move — or a
   * slice view was taken of this `Array`/`Bytes` binding (the slice's move
   * law, `movedKind` names which). The object's ownership stays where it was
   * (a slice silences the binding without consuming it), but any later use
   * of the variable in the enclosing body is an error whose message names
   * the move.
   */
  moved: boolean;
  /**
   * What moved this binding: a closure capture ("closure", the recorded
   * 0.1 law — the ownership transferred into the env object) or a slice
   * creation ("slice" — the binding keeps its owned reference until scope
   * end; only further USES are refused). The messages differ because the
   * laws differ; the flag itself is shared machinery.
   */
  movedKind?: "closure" | "slice";
  /**
   * The closure whose body check consumed this binding (undefined for a move
   * made outside any closure body — a slice view, whose creation never sits
   * inside one). Attribution is what keeps the method-sugar receiver replay
   * idempotent: the replay re-runs the same closure's body check, and a
   * capture of a binding THIS closure moved hits the same-check path — no
   * second error, and the capture re-records into the replay's environment
   * so the site's record stays intact instead of being wiped empty.
   */
  movedBy?: Expr;
  /**
   * For a slice-typed binding: the scope index of the ORIGINAL owner — the
   * `Array`/`Bytes` binding the view was taken of (or 0 for a slice
   * parameter, whose caller guarantees life through the call). The outlives
   * law's one comparison reads this: a re-slice or slice copy bound at
   * scope depth `d` needs `d >= sliceOwnerScope`, or the view would
   * outlive the owner's scope and dangle after the owner's drop.
   */
  sliceOwnerScope?: number;
  /**
   * For a slice-typed binding: the ROOT OWNER binding the view chain was
   * taken over — the `Array`/`Bytes`/struct binding a direct or field-path
   * view roots at, inherited through re-slices and copies. The phase-2
   * slice-return law reads this at `return`: the view a function returns
   * must root at one of the function's PARAMETERS (the caller's argument
   * owns the region); a view over a local refuses (E0216). Undefined when
   * the root owner is unknown (a call result whose callee had no recorded
   * owner law — recovery paths only).
   */
  sliceRootOwner?: LocalVar;
  /**
   * The live field-path slice views over this struct binding's fields, keyed
   * by the field path (`"data"`, `"inner.data"`) with a live-view count each.
   * Present only after the first field-path slice over this binding. The
   * freeze it represents is SCOPED: every registration records its restore in
   * the creating scope's undo log (`frozenUndo`), so the path un-freezes
   * exactly when the view's scope ends — while a view is live the binding
   * cannot be reassigned, the viewed field chain cannot be rewritten or
   * consumed as a value, and a second view over the same path is refused
   * (one field path yields one root view). Reads through the path (`len()`,
   * an index read) observe the region without extending anything, mirroring
   * the binding view's read law.
   */
  sliceFrozenPaths?: Map<string, number>;
  /**
   * True once a closure captured this `let mut` variable MUTABLY: the variable
   * is boxed into a heap cell shared by the enclosing function and every
   * capturing closure (see `noteLocalUse`). Immutable bindings and parameters
   * are never boxed.
   */
  boxed: boolean;
  /**
   * Deferred initialization: declared by `let x: T;` without an initializer.
   * The first plain assignment initializes it; every read before that is a
   * compile error (see `assignedFlow`). Parameters and destructured bindings
   * are never deferred.
   */
  deferred: boolean;
  /**
   * True for the `self` binding of a `mut self` method body: the receiver is
   * the borrowed view the design reserves (mutable but never moveable — field
   * reads and writes work, every whole-binding mention is a read), so a
   * closure capture of it is refused (struct captures move) and an assignment
   * to the binding itself is refused (the caller owns the slot).
   */
  isMutSelfRecv?: boolean | undefined;
  /**
   * True for a function or closure parameter binding: the mutability hints
   * name the parameter spelling (`mut xs: T`) instead of a declaration line.
   */
  isParameter?: boolean | undefined;
  /** The `let` statement that declared this binding; undefined for parameters. */
  letStmt?: LetStmt | undefined;
}

interface FnContext {
  sig: FnSignature;
  loopDepth: number;
  /**
   * The labeled loops enclosing the current point, outermost first, each with
   * its label name and node. A `break`/`continue` with a label resolves to the
   * nearest entry with that name; closures start a fresh (empty) stack, so a
   * label never reaches across a closure boundary.
   */
  labels: { name: string; node: WhileStmt | LoopExpr | ForStmt }[];
  /**
   * The loops enclosing the current point, innermost last — the stack a bare
   * `break`/`continue` resolves against, and the one that decides whether a
   * `break` with a value has a `loop` to hand it to. Closures start a fresh
   * (empty) stack.
   */
  loopStack: (WhileStmt | LoopExpr | ForStmt)[];
  /**
   * Present only while a slice-returning FUNCTION's body is being checked
   * (the phase-2 slice-return law; closures never set it — a slice-typed
   * closure signature is refused before the body runs). `paramIndexById`
   * maps each parameter's binding id to its parameter index, and
   * `ownerParams` collects the indices of the parameters that are the ROOT
   * OWNERS of the returned views — every `return` of a slice value and the
   * body's tail resolve their view chains here, refuse non-parameter roots
   * (E0216, the parameter law), and register the owners the call sites
   * later read through `FnSignature.sliceReturnOwnerParams`.
   */
  sliceReturn?: { paramIndexById: Map<number, number>; ownerParams: Set<number> };
}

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
 * A monomorphized generic function whose body still needs checking. Bodies are
 * queued instead of checked inline so that a call site deep inside another
 * body never re-enters `checkFnBody` (the checker keeps one fnCtx/scope stack).
 */
interface PendingFnInstance {
  /** Mangled instance name, e.g. `id__i32` or `Pair[i32, string]__first`. */
  mangled: string;
  /** Deep clone of the declaration; fresh node identities for the type maps. */
  decl: FnDecl;
  /** Concrete bindings for the declaration's type parameters. */
  bindings: Map<string, RhoType>;
  /** Set when this instance is a method: the concrete receiver type for `Self`. */
  selfType: RhoType | undefined;
  /**
   * Trait bounds of the instance's parameters that are declared with a bare
   * type parameter type: parameter name -> type parameter name + bound traits.
   */
  paramBounds?: Map<string, { typeParam: string; traits: string[] }> | undefined;
  /** Instantiation chain depth of this instance (runaway guard). */
  depth: number;
}

/**
 * Capture bookkeeping for one closure body being checked. `baseDepth` is the
 * scope depth at which the closure's own scope starts: a reference to a
 * binding declared at a smaller scope index is a capture. While a closure body
 * is checked, one recorder per enclosing closure sits on `captureRecorders`;
 * a reference that resolves past several closure boundaries captures into
 * every closure it crosses (chained captures).
 */
interface CaptureRecorder {
  baseDepth: number;
  /** Captures in first-reference order; defines the env layout order. */
  captures: ClosureCapture[];
  /** Binding ids already captured. */
  has: Set<number>;
}

/**
 * The binary operator whose operand rule each compound assignment follows.
 * `=` is not a compound operator and is handled before this table is consulted.
 */
const COMPOUND_BINARY_OP: Record<Exclude<AssignOp, "=">, BinaryOp> = {
  "+=": "+",
  "-=": "-",
  "*=": "*",
  "/=": "/",
  "%=": "%",
  "&=": "&",
  "|=": "|",
  "^=": "^",
  "<<=": "<<",
  ">>=": ">>",
};

/**
 * The predefined operator traits. Each is a compiler-provided `trait`
 * declaration (a user `trait Add` is rejected as a duplicate), so an
 * `impl Add for Vec2 { fn add(self, other: Vec2) -> Vec2 { ... } }` needs no
 * trait declaration of its own. Dispatch is compile-time: `a + b` where `a`
 * is a user struct/enum resolves to the impl's mangled method exactly like a
 * trait-method call, and primitives keep their built-in operators (an impl
 * targeting a primitive is rejected, so nothing can shadow them).
 */
const OPERATOR_TRAIT_SPECS: { trait: string; method: string; ret: "Self" | "bool" | "i32" }[] = [
  { trait: "Add", method: "add", ret: "Self" },
  { trait: "Sub", method: "sub", ret: "Self" },
  { trait: "Mul", method: "mul", ret: "Self" },
  { trait: "Div", method: "div", ret: "Self" },
  { trait: "Rem", method: "rem", ret: "Self" },
  { trait: "Neg", method: "neg", ret: "Self" },
  { trait: "BitAnd", method: "bitand", ret: "Self" },
  { trait: "BitOr", method: "bitor", ret: "Self" },
  { trait: "BitXor", method: "bxor", ret: "Self" },
  { trait: "Shl", method: "shl", ret: "Self" },
  { trait: "Shr", method: "shr", ret: "Self" },
  // `Eq` provides both `==` and `!=`: the lowerer negates the impl result for `!=`.
  { trait: "Eq", method: "eq", ret: "bool" },
  // `Cmp` provides all four ordering operators: the lowerer compares the
  // impl's i32 result against zero (negative / zero / positive).
  { trait: "Cmp", method: "cmp", ret: "i32" },
];

const OPERATOR_TRAIT_NAMES: ReadonlySet<string> = new Set(OPERATOR_TRAIT_SPECS.map((s) => s.trait));

/** Binary operator -> the operator trait and its method that provide it. */
const BINARY_OPERATOR_TRAITS: Partial<Record<BinaryOp, { trait: string; method: string }>> = {
  "+": { trait: "Add", method: "add" },
  "-": { trait: "Sub", method: "sub" },
  "*": { trait: "Mul", method: "mul" },
  "/": { trait: "Div", method: "div" },
  "%": { trait: "Rem", method: "rem" },
  "&": { trait: "BitAnd", method: "bitand" },
  "|": { trait: "BitOr", method: "bitor" },
  "^": { trait: "BitXor", method: "bxor" },
  "<<": { trait: "Shl", method: "shl" },
  ">>": { trait: "Shr", method: "shr" },
  "==": { trait: "Eq", method: "eq" },
  "!=": { trait: "Eq", method: "eq" },
  // All four ordering operators share the one `cmp` method; the lowerer
  // compares its i32 result against zero per operator.
  "<": { trait: "Cmp", method: "cmp" },
  "<=": { trait: "Cmp", method: "cmp" },
  ">": { trait: "Cmp", method: "cmp" },
  ">=": { trait: "Cmp", method: "cmp" },
};

/** Build the synthetic `trait` declaration for one operator trait. */
function makeOperatorTraitDecl(spec: { trait: string; method: string; ret: "Self" | "bool" | "i32" }): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const selfParam = (name: string): Param => ({
    name,
    nameSpan: zero,
    type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
    isSelf: true,
    span: zero,
  });
  const params = spec.method === "neg" ? [selfParam("self")] : [selfParam("self"), selfParam("other")];
  const returnType: TypeExpr =
    spec.ret === "Self"
      ? { kind: "NamedType", name: "Self", typeArgs: [], span: zero }
      : { kind: "NamedType", name: spec.ret, typeArgs: [], span: zero };
  const method: TraitMethodSig = {
    name: spec.method,
    nameSpan: zero,
    params,
    returnType,
    span: zero,
  };
  return {
    kind: "TraitDecl",
    isPub: true,
    name: spec.trait,
    nameSpan: zero,
    methods: [method],
    span: zero,
  };
}

/**
 * The Show trait, the one printing contract: `println`/`print`/`eprint`/
 * `eprintln` and the `${...}` interpolation dispatch through it for every
 * type the scalars' formatters do not already cover. One trait, not Rust's
 * two (`Debug` + `Display`): rho has no streaming writer and no derive, the
 * two-trait split buys nothing, and the one thing it would price in — quoted
 * nested strings — is a rendering law of the compiler-provided printers, not
 * a second trait (§14's decision row). Like the operator traits it is a
 * compiler-provided declaration (a user `trait Show` is rejected as a
 * duplicate), an `impl Show for P` needs no declaration of its own, and a
 * user impl always wins over the compiler-provided default printer.
 *
 * The signature names `Self` only in the receiver, so `dyn Show` falls out
 * of the object-safety rule: a trait object's flat vtable can resolve
 * `show`, and any Show-carrying value upcasts into it.
 */
function makeShowTraitDecl(): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const method: TraitMethodSig = {
    name: "show",
    nameSpan: zero,
    params: [
      {
        name: "self",
        nameSpan: zero,
        type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
        isSelf: true,
        span: zero,
      },
    ],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: zero },
    span: zero,
  };
  return {
    kind: "TraitDecl",
    isPub: true,
    name: "Show",
    nameSpan: zero,
    methods: [method],
    span: zero,
  };
}

/**
 * The Drop trait, the one destructor hook: `impl Drop for S { fn drop(mut
 * self) { ... } }` runs when a value of `S` dies — the moment its strong
 * reference count reaches zero, BEFORE the heap fields are disposed and the
 * memory returns to the free list, so the body can still read its own
 * fields. Like the operator traits and Show it is a compiler-provided
 * declaration (a user `trait Drop` is rejected as a duplicate); unlike them
 * its one requirement spells `mut self` — the hook receives the dying object
 * as a borrowed view the way every mut method does, and the runtime's
 * disposal walk owns the release, so there is no `self` to drop at the
 * method's frame end. `mut self` is exactly why `dyn Drop` has no
 * trait-object form (the vtable forwards the payload by value); a bound
 * `[T: Drop]` names the impl for the bounds law but cannot dispatch the hook
 * (mut methods are never bound-reachable). The hook is the compiler's to
 * call: it fires through the iterative disposal walk, in reverse
 * declaration order at scope end and through `?` early returns and `break`,
 * and a reference cycle keeps every count above zero — the hooks never run
 * and the leak report marks the stranded type.
 */
function makeDropTraitDecl(): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const method: TraitMethodSig = {
    name: "drop",
    nameSpan: zero,
    params: [
      {
        name: "self",
        nameSpan: zero,
        type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
        isSelf: true,
        mutSelf: true,
        span: zero,
      },
    ],
    span: zero,
  };
  return {
    kind: "TraitDecl",
    isPub: true,
    name: "Drop",
    nameSpan: zero,
    methods: [method],
    span: zero,
  };
}

/** The one name a trait object's flat vtable cannot resolve for a trait. */
const SELF_ONLY: readonly string[] = ["Self"];

/**
 * Whether `dyn Trait` can be written for this trait. A trait object's flat
 * vtable needs every method signature concrete, and one that names `Self`
 * (the predefined operator traits all do) is only known per implementing
 * type.
 */
function canBeTraitObject(trait: TraitDecl): boolean {
  return trait.methods.every(
    (method) =>
      method.params.every(
        (param) => param.isSelf === true || !typeExprMentionsAny(param.type, SELF_ONLY),
      ) &&
      (method.returnType === undefined || !typeExprMentionsAny(method.returnType, SELF_ONLY)),
  );
}

/** The `— did you mean 'x'?` clause over a candidate pool, or the empty string. */
function suggestionClause(name: string, candidates?: Iterable<string>): string {
  if (candidates === undefined) return "";
  const suggestion = closestName(name, candidates);
  return suggestion !== undefined ? ` — did you mean '${suggestion}'?` : "";
}

/**
 * The did-you-mean clause over one module's qualified names (`vec.Color`,
 * `vec.Item`). The written tail carries the typo — the `${head}.` prefix
 * was spelled right, which is exactly how the diagnostic knows the module is
 * real — so the distance runs on the tails and the answer spells the full
 * path the user can paste: `— did you mean 'vec.Item'?`. No near tail, or a
 * tie between two, keeps the plain message.
 */
function moduleSuggestionClause(head: string, tail: string, qualified: readonly string[]): string {
  const byTail = new Map<string, string>();
  for (const name of qualified) {
    if (!byTail.has(name.slice(head.length + 1))) byTail.set(name.slice(head.length + 1), name);
  }
  const suggestion = closestName(tail, byTail.keys());
  return suggestion !== undefined ? ` — did you mean '${byTail.get(suggestion)}'?` : "";
}

/**
 * The diagnostic for a name that stands where a type is written and names no
 * type. A trait is never a type of its own: a value of any type implementing
 * it is `dyn Trait`, and the trait's name bounds a type parameter. A trait
 * with no trait-object form (`canBeTraitObject`) leaves only the bound to
 * suggest. `place` names the declaration the type sits in (` in field 'x' of
 * struct 'S'`), or is empty.
 */
function notATypeName(
  traits: Map<string, TraitDecl>,
  name: string,
  place: string,
  typeCandidates?: Iterable<string>,
): string {
  const trait = traits.get(name);
  if (trait === undefined) {
    // A typo one edit from a declared type earns the did-you-mean clause; the
    // pool holds type names only, so a typo'd trait name stays unsuggested
    // (the exact-name trait answer above is the guidance a trait wants).
    return `unknown type '${name}'${place}${suggestionClause(name, typeCandidates)}`;
  }
  const bound = `bound a type parameter with '[T: ${name}]'`;
  const object = canBeTraitObject(trait)
    ? `write 'dyn ${name}' to take any value implementing it, or `
    : "";
  return `'${name}' is a trait, not a type${place}: ${object}${bound}`;
}

/**
 * Type-shaped names, for the explicit-type-argument hint on a rejected index:
 * every primitive type's spelling, plus any capitalized identifier (rho
 * declares types capitalized, so a variable named like that is rare enough
 * that the hint beats the confusion it prevents).
 */
const PRIMITIVE_TYPE_SPELLINGS: ReadonlySet<string> = new Set([
  "i32",
  "i64",
  "f32",
  "f64",
  "byte",
  "u32",
  "u64",
  "u16",
  "i8",
  "i16",
  "bool",
  "char",
  "string",
  "unit",
]);

function looksLikeTypeName(name: string): boolean {
  return PRIMITIVE_TYPE_SPELLINGS.has(name) || /^[A-Z]/.test(name);
}

/**
 * The span of a path's leading segments: the head segment (`sort` in
 * `sort.byCmp`, or `mod.Enum` in `mod.Enum.Variant`) begins at the path's
 * own span start, and rho identifiers are ASCII, so the segments' source text
 * is exactly the first `name.length` columns. Diagnostics whose message names
 * the head point here, not at the whole path.
 */
function headSegmentSpan(span: Span, name: string): Span {
  return { start: span.start, end: span.start + name.length };
}

/** Names the compiled module itself exports; a user function cannot shadow them. */
const RESERVED_EXPORT_NAMES: ReadonlySet<string> = new Set(["memory", "__rho_live_objects", "_start"]);

/**
 * Names the compiled module itself defines or exports: `main` and the
 * `_start` wrapper are its entry points and `__rho_live_objects` its leak
 * helper, and the emitter keys its function-index table by name — an extern
 * sharing one of these names would hijack the wrong index. A `rho_` prefix is
 * reserved separately (the runtime helpers' namespace).
 */
const RESERVED_FUNCTION_NAMES: ReadonlySet<string> = new Set([...RESERVED_EXPORT_NAMES, "main"]);

/** The prefix of every "this export shape is not supported yet" diagnostic. */
function exportRestriction(name: string, what: string): string {
  return `exported function '${name}' ${what}`;
}

/**
 * The pub-overload boundary, as one shared message: a `pub fn` never joins an
 * overload set, because an export is one un-mangled name in the module ABI.
 * The checker reports it at collection time (so no module with a pub set is
 * ever emitted), and `rho doc` — which renders the pub surface from the AST
 * without running the checker — reuses the exact text to refuse the same
 * files a compile would refuse.
 */
export function pubOverloadMessage(name: string): string {
  return exportRestriction(
    name,
    "cannot join an overload set: an export is one name in the module ABI — the rho_abi section, the generated .d.ts and rho doc each carry one signature per export — so pub fn names must stay unique; overload private helpers instead",
  );
}

/** The prefix of every "this extern shape is not supported yet" diagnostic. */
function externRestriction(name: string, what: string): string {
  return `extern '${name}' ${what}`;
}

/**
 * One member of an overload set. The FIRST declared member keeps the set's
 * plain name (`mangled === set name`); every later member is registered under
 * `overloadMangledName`.
 */
interface OverloadMember {
  mangled: string;
  sig: FnSignature;
  decl: FnDecl;
}

/** A group of same-named free functions in one module, resolved per call site. */
interface OverloadSet {
  /** The registered name every member shares (`f`, or `mod.f`). */
  name: string;
  members: OverloadMember[];
}

/**
 * One imported-unit free function a method call's name can resolve to
 * (`recv.name(args)` where the receiver's own surface has no `name` — see
 * `tryImportedUnitMethodSugar`). The three function tables are disjoint by
 * name, so exactly one arm of each candidate is set.
 */
interface SugarCandidate {
  /** The mangled unit-level name (`text.contains`). */
  spelling: string;
  /** The non-generic function's resolved signature. */
  plain?: FnSignature;
  /** The generic function's declaration (instantiated per call site). */
  generic?: FnDecl;
  /** The overload set (member choice is the set resolution's own law). */
  set?: OverloadSet;
}

/** The spelling one sugar candidate takes in an ambiguity diagnostic. */
function sugarCandidateSpelling(c: SugarCandidate): string {
  if (c.plain !== undefined) return overloadSigSpelling(c.spelling, c.plain);
  if (c.generic !== undefined) {
    return `'${c.spelling}[${(c.generic.typeParams ?? []).join(", ")}]'`;
  }
  return `'${c.spelling}' (an overload set)`;
}

/**
 * The internal name of a non-first overload member: the set's name plus the
 * member's parameter type spellings, `$`-separated. `$` cannot occur in a rho
 * identifier, so the mangled name can never collide with a declared function;
 * parameter type spellings are unique per declared type, so two members with
 * different parameter lists always mangle differently. The name stays
 * human-readable in the wasm `name` section (`render$Array[i32]$i64`).
 */
function overloadMangledName(base: string, params: { type: RhoType }[]): string {
  return `${base}$${params.map((p) => typeName(p.type)).join("$")}`;
}

/** The `name(params) -> ret` spelling diagnostics use to list overload members. */
function overloadSigSpelling(name: string, sig: FnSignature): string {
  return `'${name}(${sig.params.map((p) => typeName(p.type)).join(", ")}) -> ${typeName(sig.returnType)}'`;
}

/**
 * The inline-group noun a diagnostic uses for `t`: "a fixed array" for
 * `[T; N]`, "a value struct" otherwise. The E0214 family's carriers are
 * shared by both kinds (a fixed array is an anonymous value struct, so
 * every predicate already refuses it); only the wording names the kind the
 * programmer wrote.
 */
function inlineGroupNoun(t: RhoType): string {
  if (isFixArray(t)) return "a fixed array";
  if (isInlineEnum(t)) return "an inline enum";
  return "a value struct";
}

/**
 * The moved-binding message a later use or assignment of a moved local
 * carries, branched on what moved it: a closure capture consumed the value
 * into an env object (the recorded 0.1 law, E0208's wording), while a slice
 * view only silenced the NAME — the binding keeps its owned reference until
 * scope end, and the re-slice spelling is the way back (the E0200 fallback
 * voice, since no capture happened). These sites are WRITES (reassignment,
 * field assignment through the moved binding), so the read allowance never
 * applies: the slice law's observing reads are the plain uses, not places.
 */
function bindingMovedMessage(local: { movedKind?: "closure" | "slice" }, lead: string): string {
  if (local.movedKind === "slice") {
    return `${lead}: it was moved into a slice view — one binding yields one root view, and writes stay refused; re-slice the view ('s[a..b]') instead`;
  }
  return `${lead}: it was moved into a closure`;
}

/**
 * The carriers of the E0214 refusal set — every placement a value struct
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
  | "extern boundary";

/**
 * The carriers of the E0216 refusal set — every law a slice view cannot
 * satisfy (see `refuseSlicePlacement` for the messages). The value-struct
 * list plus three slice-only rows: struct fields (a value struct embeds
 * inline, a slice must not outlive one scope), slice elements (a slice of
 * slices has no creator) and construction (no literal, no `Slice.new()`).
 * Function parameters are absent — they are the one allowed crossing. The
 * return splits in two: "function return" for the ordinary fn and inherent
 * methods (the phase-2 parameter law, enforced by the body), "trait method"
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
  | "slice element"
  | "export boundary"
  | "extern boundary"
  | "construction";

/**
 * The checks every root-module `pub fn` must pass before it becomes a wasm
 * export: the signature stays inside the boundary value set (scalars plus,
 * this milestone, `string`, `Bytes` and `Array[byte]` — pointer/length pairs
 * over the `rho_abi_alloc`/`rho_abi_free` ownership contract — and the
 * composite kinds `struct`, `enum`, `Option[T]` and `Result[T, E]`, which
 * cross as the heap objects they already are, shaped by the section's v1
 * records over `rho_abi_alloc_obj`/`rho_abi_free`; see `boundaryAbiValue`
 * and wasm/emit.ts) and the name does not collide with the module's own
 * exports. Only the type errors and the name collision are reported here;
 * the caller has already rejected the generic form.
 */
/**
 * The first value struct — or INLINE enum — a boundary type reaches, through
 * heap composites (struct fields, enum payloads, Option/Result inners, weak
 * inners) — the carrier an E0214/E0223 boundary diagnostic names when the
 * offending group is not the parameter itself but a field inside it.
 * Collections are not walked: their element types are refused at the type
 * position, and the boundary set has no collection-composite kind to begin
 * with.
 */
function valueStructInsideBoundary(type: RhoType, depth: number): RhoType | undefined {
  if (depth > 8) return undefined;
  if (type.kind === "struct") {
    if (type.def.value === true) return type;
    for (const field of type.def.fields) {
      const hit = valueStructInsideBoundary(field.type, depth + 1);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (type.kind === "enum") {
    if (type.def.inline === true) return type;
    for (const variant of type.def.variants) {
      for (const slot of variant.slots) {
        const hit = valueStructInsideBoundary(slot.type, depth + 1);
        if (hit !== undefined) return hit;
      }
    }
    return undefined;
  }
  if (type.kind === "weak") return valueStructInsideBoundary(type.inner, depth + 1);
  return undefined;
}

function exportSignatureDiagnostics(
  checker: Checker,
  name: string,
  nameSpan: Span,
  params: { type: RhoType; nameSpan: Span }[],
  returnType: RhoType,
): void {
  if (RESERVED_EXPORT_NAMES.has(name)) {
    checker.error(
      exportRestriction(name, "collides with a name the compiled module exports; pick another"),
      nameSpan,
      "E0201",
    );
  }
  for (const param of params) {
    if (param.type.kind === "error") continue;
    // A value struct never crosses the host boundary (E0214): it is an
    // inline group of wasm locals, and the ABI carries single values and
    // heap pointers — directly, or nested inside a composite parameter
    // (the section cannot record an inline group, so the whole composite
    // refuses with it). Checked first so the diagnostic names the
    // value-type law; the refused site skips the boundary set's message.
    if (!checker.refuseValueStructPlacement(param.type, param.nameSpan, "export boundary")) {
      continue;
    }
    const inside = valueStructInsideBoundary(param.type, 0);
    if (inside !== undefined) {
      checker.error(
        exportRestriction(
          name,
          `takes a '${typeName(param.type)}' parameter that contains '${typeName(inside)}' — ${inlineGroupNoun(inside)} is an inline group of wasm locals and cannot cross the host boundary, so no composite carrying one can either; export a plain struct instead`,
        ),
        param.nameSpan,
        "E0214",
      );
      continue;
    }
    const ok = boundaryAbiValue(param.type) !== undefined;
    if (!ok) {
      checker.error(
        exportRestriction(
          name,
          isV128(param.type)
            ? `takes a V128 parameter — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own (non-pub) functions`
            : `takes a '${typeName(param.type)}' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), structs, enums, Option and Result so far`,
        ),
        param.nameSpan,
        "E0201",
      );
    }
  }
  if (returnType.kind !== "error") {
    // A result may be any boundary value, or unit (nothing comes back — the
    // section simply omits it, which `boundaryAbiValue` does not cover).
    // A value struct refuses first with its own E0214 wording, directly or
    // nested inside a composite result.
    if (!checker.refuseValueStructPlacement(returnType, nameSpan, "export boundary")) {
      return;
    }
    const inside = valueStructInsideBoundary(returnType, 0);
    if (inside !== undefined) {
      checker.error(
        exportRestriction(
          name,
          `returns a '${typeName(returnType)}' that contains '${typeName(inside)}' — ${inlineGroupNoun(inside)} is an inline group of wasm locals and cannot cross the host boundary, so no composite carrying one can either; export a plain struct instead`,
        ),
        nameSpan,
        "E0214",
      );
      return;
    }
    const ok =
      returnType.kind === "prim" && returnType.name === "unit"
        ? true
        : boundaryAbiValue(returnType) !== undefined;
    if (!ok) {
      checker.error(
        exportRestriction(
          name,
          isV128(returnType)
            ? `returns V128 — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own (non-pub) functions`
            : `returns '${typeName(returnType)}' — exported results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), structs, enums, Option and Result so far`,
        ),
        nameSpan,
        "E0201",
      );
    }
  }
}

/**
 * The checks every extern declaration must pass before its call sites compile
 * to a wasm import: the signature stays inside the FLAT boundary value set
 * (`boundaryAbiValue` — scalars plus `string`, `Bytes` and `Array[byte]`),
 * plus `unit` as a result. A rich value crosses as ONE wasm i32 — the heap
 * object's pointer, its length in the header at +12 — so the import keeps
 * the flat scalar shape an import section spells; the ownership law is the
 * export side's read backwards: a rich parameter is a BORROW (the module
 * owns the object, releases it through its own reference counting after the
 * call, and the host must not retain the pointer past the call), and a rich
 * result is a pointer the host allocated through the module's exported
 * `rho_abi_alloc` (0 reports allocation failure and the call site traps —
 * see wasm/abiwrappers.ts, wasm/emit.ts). The composite kinds (`struct`,
 * `enum`, `Option`, `Result`) and the typed scalar arrays (`Array[i32]` and
 * friends) cross on the EXPORT side (rho_abi v1 / collections by copy) but
 * stay rejected here: an extern's composite or array parameter would
 * hand the host a borrow of a whole object tree (or of a slot-strided
 * element buffer) and its result would ask the host to build one — both
 * valid future mappings, not yet wired through the glue's import wrappers.
 * Anything richer still (a tuple, an Array[string], a closure/fn-typed
 * parameter) has no mapping layer to travel by.
 * Each diagnostic names the offending parameter (unlike the export wording,
 * which names only the type): an extern's params come from a signature the
 * author wrote, and the fix is per parameter.
 */
function externSignatureDiagnostics(
  checker: Checker,
  name: string,
  params: { name: string; type: RhoType; nameSpan: Span }[],
  returnType: RhoType,
  returnSpan: Span,
): void {
  for (const param of params) {
    if (param.type.kind === "error") continue;
    // A value struct never crosses the host boundary (E0214) — checked
    // first so the diagnostic names the value-type law.
    if (!checker.refuseValueStructPlacement(param.type, param.nameSpan, "extern boundary")) {
      continue;
    }
    const value = boundaryAbiValue(param.type);
    const ok = value !== undefined && !isObjectValue(value) && !isArrayValue(value);
    if (!ok) {
      checker.error(
        externRestriction(
          name,
          isV128(param.type)
            ? `takes a V128 parameter ('${param.name}') — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own functions`
            : `takes a '${typeName(param.type)}' parameter ('${param.name}') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)`,
        ),
        param.nameSpan,
        "E0202",
      );
    }
  }
  if (returnType.kind !== "error") {
    // A result may be any boundary value, or unit (nothing comes back — the
    // section simply omits it, which `boundaryAbiValue` does not cover).
    // A value struct refuses first with its own E0214 wording.
    if (!checker.refuseValueStructPlacement(returnType, returnSpan, "extern boundary")) {
      return;
    }
    const value =
      returnType.kind === "prim" && returnType.name === "unit" ? undefined : boundaryAbiValue(returnType);
    const ok =
      value === undefined
        ? returnType.kind === "prim" && returnType.name === "unit"
        : !isObjectValue(value) && !isArrayValue(value);
    if (!ok) {
      checker.error(
        externRestriction(
          name,
          isV128(returnType)
            ? `returns V128 — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own functions`
            : `returns '${typeName(returnType)}' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)`,
        ),
        returnSpan,
        "E0202",
      );
    }
  }
}

/**
 * The naming lint (W0201), the checker's voice for spec/style.md's naming
 * laws. Naming is convention in 0.1.x, so every answer here is a WARNING,
 * never an error, and each declaration is reported once (keyed by its name
 * span, so a generic function's body — checked once per monomorphized
 * instance — still warns each binding a single time):
 * - a function, method, parameter or local binding carrying an underscore
 *   anywhere in its name (`text_sub`), except `self` and the discard
 *   wildcard `_` (the language writes both) and the accepted bare builtins
 *   (a program shadowing `array_new` keeps the alias's spelling);
 * - a struct, enum or trait name that is not PascalCase with acronyms
 *   capitalized once (`CSVParser` warns, `CsvParser` does not);
 * - an enum member that is not PascalCase.
 * Not checked here: file and module names (the project driver owns module
 * names under E0210), and `extern` names (they mirror the host ABI's own
 * spellings, WASI's included). Test files lint like any other file.
 */
const NAMING_LINT_CODE = "W0201";

/**
 * The deprecation lint (W0202), the checker's voice for the modernization of
 * the builtin constructor surface. spec/style.md names the `Type.new()`
 * spellings (`Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()`) the
 * constructor forms of the language, so the legacy bare spellings warn here.
 * Since the std-only law the bare names resolve only inside the standard
 * library's own files (STD_ONLY_PRIMITIVES below refuses them everywhere
 * else), so the lint's audience is the std tree itself — the one place the
 * aliases still compile. There the answer stays a WARNING, never an error:
 * modernization is convention in 0.1.x, reported rather than rejected.
 * Not reported here: a program shadowing one of the names (the call
 * resolves to the user's function, which is no alias at all), and the sugar
 * spellings themselves (they never pass through the bare dispatch).
 */
const DEPRECATION_LINT_CODE = "W0202";

/**
 * The std-only law: the snake_case runtime primitives and the user surface
 * that replaces each. `array_new`, `str_from_bytes`, `weak_new`,
 * `f64_from_bits` and their kin are the emitter's own vocabulary — the
 * runtime layer's function names, not the language's — so the checker
 * resolves them only inside the files the project loader resolved under the
 * `std` dependency (see `stdRanges`). Everywhere else the name is undefined
 * (E0205) with the camelCase spelling named, because every primitive has a
 * user-surface twin: the constructor sugar (`Array.new()`), the method or
 * static spelling (`s.len()`, `f64.fromBits(b)`, `Weak.new(v)`), or the
 * qualified namespace form (`string.fromBytes(b)`). The eight visible
 * builtins (`print`, `println`, `eprint`, `eprintln`, `readLine`, `assert`,
 * `debug_assert`, `unreachable`) are the language's own I/O and checking
 * vocabulary and stay resolvable everywhere — they are camelCase or law
 * words, never snake_case. The runtime primitives themselves are documented
 * in spec/internals/primitives.md, never in the user-facing builtin pages.
 */
const STD_ONLY_PRIMITIVES: ReadonlyMap<string, string> = new Map([
  ["str_len", "s.len()"],
  ["str_chars", "s.chars()"],
  ["str_char_at", "s.charAt(i)"],
  ["str_chars_count", "s.charsCount()"],
  ["str_from_bytes", "string.fromBytes(b)"],
  ["str_from_bytes_lossy", "string.fromBytesLossy(b)"],
  ["str_into_bytes", "string.intoBytes(s)"],
  ["array_new", "Array.new()"],
  ["array_push", "a.push(v)"],
  ["array_pop", "a.pop()"],
  ["array_get", "a.get(i)"],
  ["array_set", "a.set(i, v)"],
  ["array_len", "a.len()"],
  ["bytes_new", "Bytes.new()"],
  ["bytes_push", "b.push(v)"],
  ["bytes_get", "b.get(i)"],
  ["bytes_set", "b.set(i, v)"],
  ["bytes_len", "b.len()"],
  ["map_new", "Map.new()"],
  ["map_set", "m.set(k, v)"],
  ["map_get", "m.get(k)"],
  ["map_get_or", "m.getOr(k, d)"],
  ["map_has", "m.has(k)"],
  ["map_len", "m.len()"],
  ["map_remove", "m.remove(k)"],
  ["map_keys", "m.keys()"],
  ["map_values", "m.values()"],
  ["set_new", "Set.new()"],
  ["set_add", "s.add(v)"],
  ["set_has", "s.has(v)"],
  ["set_len", "s.len()"],
  ["set_remove", "s.remove(v)"],
  ["weak_new", "Weak.new(v)"],
  ["weak_upgrade", "w.upgrade()"],
  ["f64_from_bits", "f64.fromBits(b)"],
  ["f32_from_bits", "f32.fromBits(b)"],
]);

/**
 * The struct-reference-cycle lint (W0207), the checker's voice for the type
 * graph's leak shape: a strongly connected component of size > 1 in the
 * struct field-type graph whose every edge is a strong field. Reference
 * counting frees an object exactly when its strong count reaches zero, so
 * instances linked through mutual strong fields can strand each other forever
 * — the leak `rho run --leak-report` names at exit, caught here at the
 * declaration. The law (see the W0207 registry row for the full exemptions):
 * edges run from struct S to struct T when S declares a field whose type is
 * the heap struct T; `Weak[T]` fields are the fix and never edges; enum
 * payload references are the data shape (rho's List enum self-references) and
 * never edges; a struct field of its own type is a size-1 component — still
 * able to build acyclic chains, and the write-site lint W0206 catches the
 * actual self-store — so it stays silent; collections, tuples, fixed arrays
 * and generic instantiations are not graph nodes. The diagnostic names the
 * back edge — the first-declared member's first field pointing inside the
 * component — and the `Weak[T]` spelling that breaks the cycle. A WARNING,
 * like every checker lint: the shape permits leaks, it does not force them
 * (a null field breaks any instance graph at runtime).
 */
const CYCLE_LINT_CODE = "W0207";

/**
 * The legacy bare constructor builtins this lint warns on, each mapped to
 * the `Type.new()` spelling that replaces it. The bare spellings' own
 * methods (`a.push(v)` and friends) are the current surface and stay
 * silent — only the constructor forms modernized.
 */
const DEPRECATED_BARE_BUILTINS: ReadonlyMap<string, string> = new Map([
  ["array_new", "Array.new()"],
  ["map_new", "Map.new()"],
  ["set_new", "Set.new()"],
  ["bytes_new", "Bytes.new()"],
]);

/**
 * The bare builtins the naming lint (W0201) exempts: a user declaration
 * shadowing one of these names may keep the builtin's own spelling (the
 * snake shapes below predate the camelCase rename — new surface names
 * arrive camelCase, like `readLine`, and never warn; `debug_assert` is the
 * one visible builtin whose own spelling carries an underscore, the law
 * word the exemption covers). Kept in step with `RHO_BUILTIN_FUNCTIONS` +
 * `RHO_PRIMITIVE_FUNCTIONS` in builtins-doc.ts (the names are duplicated
 * here rather than imported so the checker's bundle does not grow by the
 * whole documentation table); the builtins-doc census asserts the three
 * sets agree.
 */
const BARE_BUILTIN_NAMES: ReadonlySet<string> = new Set([
  "print",
  "println",
  "eprint",
  "eprintln",
  "readLine",
  "assert",
  "debug_assert",
  "unreachable",
  "str_len",
  "str_chars",
  "str_char_at",
  "str_chars_count",
  "str_from_bytes",
  "str_from_bytes_lossy",
  "str_into_bytes",
  "array_new",
  "array_push",
  "array_pop",
  "array_get",
  "array_set",
  "array_len",
  "bytes_new",
  "bytes_push",
  "bytes_get",
  "bytes_set",
  "bytes_len",
  "map_new",
  "map_set",
  "map_get",
  "map_get_or",
  "map_has",
  "map_len",
  "map_remove",
  "map_keys",
  "map_values",
  "set_new",
  "set_add",
  "set_has",
  "set_len",
  "set_remove",
  "weak_new",
  "weak_upgrade",
  "f64_from_bits",
  "f32_from_bits",
]);

/** True for a shout-free PascalCase name: `CsvErr`, `Base64Err`, `JErr`, `WFrame`, `BitR` — never `CSVErr`, `JSON`, `BIOErr` or `csvErr`. */
function isStylePascalCase(name: string): boolean {
  if (!/^[A-Z]/.test(name)) return false;
  if (name.includes("_")) return false;
  // An uppercase letter that follows another uppercase and is not itself
  // followed by a lowercase is a member of a shouting acronym — `CSVErr`'s
  // S and V, `JSON`'s O, S and N. Every other uppercase starts or ends its
  // own word: `JErr`'s E, `WFrame`'s F, the R of `BitR`.
  for (let i = 1; i < name.length; i++) {
    const ch = name[i]!;
    if (ch < "A" || ch > "Z") continue;
    const prev = name[i - 1]!;
    if (prev < "A" || prev > "Z") continue;
    const next = name[i + 1];
    const nextLower = next !== undefined && next >= "a" && next <= "z";
    if (!nextLower) return false;
  }
  return true;
}

/**
 * The style-guide spelling of a name that broke the PascalCase law, the
 * mirror of isStylePascalCase's law: underscore runs split words, each word
 * capitalizes once, and only a shouting member (an uppercase that follows an
 * uppercase without a lowercase after it) folds to lower case — so
 * `CSVParser` suggests `CsvParser`, `BIOErr` `BioErr`, while `BitR` stays.
 */
function pascalCaseSuggestion(name: string): string {
  return name
    .split(/_+/)
    .filter((w) => w.length > 0)
    .map((word) => {
      let out = word.charAt(0).toUpperCase();
      for (let i = 1; i < word.length; i++) {
        const ch = word[i]!;
        const prev = word[i - 1]!;
        const next = word[i + 1];
        const upper = ch >= "A" && ch <= "Z";
        const prevUpper = prev >= "A" && prev <= "Z";
        const nextLower = next !== undefined && next >= "a" && next <= "z";
        out += upper && prevUpper && !nextLower ? ch.toLowerCase() : ch;
      }
      return out;
    })
    .join("");
}

/**
 * The style-guide spelling of a name that broke the camelCase law: the
 * pascalCaseSuggestion shape with its first character lowercased — underscore
 * runs split words, each later word capitalizes once — so `text_sub` suggests
 * `textSub`, `parse_CSV` `parseCsv`. The mirror of the camelCase half of
 * spec/style.md's naming laws, exactly as pascalCaseSuggestion mirrors the
 * PascalCase half.
 */
function camelCaseSuggestion(name: string): string {
  const pascal = pascalCaseSuggestion(name);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/**
 * Whether a suggested spelling can name a declaration at all: an identifier
 * shape that is not a keyword and not `self` — the language writes `self` —
 * and never starts with a digit (`_2fast` suggests `2fast`, which no
 * declaration can carry). The naming lint embeds a suggestion in its warning
 * only when this holds, so a consumer can key a rename fix on the clause
 * without re-deriving the law.
 */
function usableSuggestion(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9]*$/.test(name) && !KEYWORD_NAMES.has(name) && name !== "self";
}

/** The reserved words usableSuggestion refuses, keyed off the lexer's table. */
const KEYWORD_NAMES: ReadonlySet<string> = new Set(Object.keys(KEYWORDS));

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
export type SimdOp =
  | "f32x4Splat"
  | "f32x4Add"
  | "f32x4Sub"
  | "f32x4Mul"
  | "f32x4Div"
  | "f32x4Min"
  | "f32x4Max"
  | "f32x4Abs"
  | "f32x4Neg"
  | "f32x4Sqrt"
  | "f32x4ExtractLane"
  | "f32x4ReplaceLane"
  | "i32x4Splat"
  | "i32x4Add"
  | "i32x4Sub"
  | "i32x4Mul"
  | "i32x4And"
  | "i32x4Or"
  | "i32x4Xor"
  | "i32x4ExtractLane"
  | "i32x4ReplaceLane";

/** The f32x4 method names on a V128 receiver, keyed to their SimdOp. */
const F32X4_V128_METHODS: ReadonlyMap<string, SimdOp> = new Map([
  ["f32x4Add", "f32x4Add"],
  ["f32x4Sub", "f32x4Sub"],
  ["f32x4Mul", "f32x4Mul"],
  ["f32x4Div", "f32x4Div"],
  ["f32x4Min", "f32x4Min"],
  ["f32x4Max", "f32x4Max"],
  ["f32x4Abs", "f32x4Abs"],
  ["f32x4Neg", "f32x4Neg"],
  ["f32x4Sqrt", "f32x4Sqrt"],
  ["f32x4ExtractLane", "f32x4ExtractLane"],
  ["f32x4ReplaceLane", "f32x4ReplaceLane"],
]);

/** The i32x4 method names on a V128 receiver. */
const I32X4_V128_METHODS: ReadonlyMap<string, SimdOp> = new Map([
  ["i32x4Add", "i32x4Add"],
  ["i32x4Sub", "i32x4Sub"],
  ["i32x4Mul", "i32x4Mul"],
  ["i32x4And", "i32x4And"],
  ["i32x4Or", "i32x4Or"],
  ["i32x4Xor", "i32x4Xor"],
  ["i32x4ExtractLane", "i32x4ExtractLane"],
  ["i32x4ReplaceLane", "i32x4ReplaceLane"],
]);

/**
 * The splat methods: `f32x4Splat()` on an f32 receiver, `i32x4Splat()` on an
 * i32 receiver — the scalar-to-vector constructors of the surface.
 */
const SIMD_SPLAT_METHODS: ReadonlyMap<string, { op: SimdOp; lanes: SimdLanes }> = new Map([
  ["f32x4Splat", { op: "f32x4Splat", lanes: "f32x4" }],
  ["i32x4Splat", { op: "i32x4Splat", lanes: "i32x4" }],
]);

/**
 * The window load/store methods over the array families: `loadF32x4(i)` /
 * `storeF32x4(i, v)` on Array[f32] (the element index selects a 4-element
 * window) and the i32x4 twins on Array[i32]. Bounds-checked like element
 * access, with the window's width: `i + 4 <= len` must hold.
 */
const SIMD_ARRAY_METHODS: ReadonlyMap<string, { lanes: SimdLanes; store: boolean; unchecked?: boolean }> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  // The explicit escape hatches (same contract as getUnchecked/setUnchecked):
  // out-of-range access is undefined within the sandbox.
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
]);

/**
 * The window load/store methods over Bytes: the byte index selects a
 * 16-byte window (four f32 or four i32 lanes), bounds-checked with the
 * byte width: `b + 16 <= len`.
 */
const SIMD_BYTES_METHODS: ReadonlyMap<string, { lanes: SimdLanes; store: boolean; unchecked?: boolean }> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
]);

/** Every SIMD method name, for the "not a method value" diagnostic set. */
const SIMD_METHOD_NAMES: ReadonlySet<string> = new Set([
  ...F32X4_V128_METHODS.keys(),
  ...I32X4_V128_METHODS.keys(),
  ...SIMD_SPLAT_METHODS.keys(),
  ...SIMD_ARRAY_METHODS.keys(),
]);

/**
 * The lane index of an extract/replace call must be a compile-time integer
 * literal in 0..3: the wasm instruction carries it as an immediate operand,
 * so a runtime index cannot lower to one instruction. Returns undefined when
 * the argument is not a plain integer literal.
 */
function laneIndexOf(arg: Expr | undefined): number | undefined {
  if (arg === undefined || arg.kind !== "IntLitExpr") return undefined;
  const v = arg.value;
  if (v < 0n || v > 3n) return undefined;
  return Number(v);
}
/** Builtin method names, for the "method values are not supported" diagnostic. */
/** The method spellings a slice view carries (see checkFieldExpr's refusal). */
const SLICE_METHOD_NAMES: ReadonlySet<string> = new Set(["len", "getUnchecked", "setUnchecked"]);

const BUILTIN_METHOD_NAMES = new Set([
  "push",
  "pop",
  "get",
  "getOr",
  "set",
  "len",
  "has",
  "remove",
  "add",
  // The string -> bytes move consumes its receiver, so it has no method value.
  "intoBytes",
  // The weak observer's upgrade: it answers a fresh Option[T] and keeps the
  // receiver, so there is no closure object to capture either.
  "upgrade",
  // The f32/f64 math intrinsics: each compiles to exactly one wasm
  // instruction on the receiver, so there is no closure object to capture.
  "sqrt",
  "abs",
  "floor",
  "ceil",
  "trunc",
  "nearest",
  "min",
  "max",
  "copysign",
  // The classification methods: bool answers over the IEEE categories.
  "isNaN",
  "isInfinite",
  "isFinite",
  "isNormal",
  "toBits",
  // The checked arithmetic methods: each builds its Option[T] answer right
  // in the lowering, so there is no closure object to capture.
  "checked_add",
  "checked_sub",
  "checked_mul",
  "checked_div",
  "checked_rem",
  // The integer bit intrinsics (INT_BIT_METHODS): each is one wasm
  // instruction (byteswap: a fixed instruction-pair expansion), so there is
  // no closure object to capture either. The unsigned views retired with
  // the unsigned types: udiv/urem/shr_u/ult/ule/ugt/uge/ucmp are no method
  // on any width — the unsigned word types carry the operators themselves.
  "rotl",
  "rotr",
  "clz",
  "ctz",
  "popcount",
  "byteswap",
  // The SIMD methods: each compiles to exactly one wasm SIMD instruction
  // (or one checked window load/store expansion), so there is no closure
  // object to capture.
  ...SIMD_METHOD_NAMES,
]);

/**
 * The builtin mutator methods per receiver type — the writes through a
 * binding the one mutability law names. Every entry mutates the object the
 * receiver references (an element write, a table entry, the byte buffer),
 * so a `let` root binding refuses exactly like a `mut self` call (E0218):
 * mutability is a property of the binding, and "immutable by default" must
 * be true for collections the way it already is for fields. The readers of
 * the same surfaces (`get`, `len`, `keys`, `has`, `values`, snapshots) stay
 * free on `let` — iteration snapshots and copies are reads, not writes.
 * The `store*` names are the SIMD window stores over `Array[f32|i32]` and
 * `Bytes`; `setUnchecked` on a `Slice` writes through the view into the
 * owner region.
 */
const MUTATING_BUILTIN_METHODS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "array",
    new Set([
      "push",
      "pop",
      "set",
      "setUnchecked",
      "insert",
      "removeAt",
      "clear",
      "truncate",
      "storeF32x4",
      "storeI32x4",
      "storeF32x4Unchecked",
      "storeI32x4Unchecked",
    ]),
  ],
  [
    "bytes",
    new Set([
      "push",
      "set",
      "setUnchecked",
      "storeF32x4",
      "storeI32x4",
      "storeF32x4Unchecked",
      "storeI32x4Unchecked",
    ]),
  ],
  ["map", new Set(["set", "remove"])],
  ["set", new Set(["add", "remove"])],
  ["slice", new Set(["setUnchecked"])],
]);

/**
 * The math intrinsic named by a `float_math` builtin call. Every one compiles
 * to exactly one wasm instruction, so the semantics are the wasm spec's:
 * `sqrt` is correctly rounded IEEE; `nearest` is round-half-to-even (2.5 to
 * 2, -0.5 to -0); `min`/`max` follow the wasm zero law (min(+0,-0) = -0,
 * max(+0,-0) = +0) and propagate NaN whenever either operand is NaN; `abs`
 * flips only the sign bit; `copysign(y)` takes |self|'s magnitude with y's
 * sign bit.
 */
export type FloatMathOp =
  | "sqrt"
  | "abs"
  | "floor"
  | "ceil"
  | "trunc"
  | "nearest"
  | "min"
  | "max"
  | "copysign";

/**
 * The internal lowering op names of the f32/f64 classification methods (see
 * FLOAT_CLASS_OPS). `is_finite` and `is_normal` predate the camelCase
 * rename: the surface spellings are `isFinite` / `isNormal`, and the lowering
 * still switches on these internal values.
 */
export type FloatClassOp = "isNaN" | "isInfinite" | "is_finite" | "is_normal";

const FLOAT_MATH_OPS: ReadonlySet<string> = new Set([
  "sqrt",
  "abs",
  "floor",
  "ceil",
  "trunc",
  "nearest",
  "min",
  "max",
  "copysign",
] as const);

/**
 * The f32/f64 classification methods: `isNaN`, `isInfinite`, `isFinite` and
 * `isNormal`, each answering bool. The laws are the IEEE categories the
 * names name, pinned bit-exact by tests:
 * - `isNaN` is `f != f` — true for every NaN payload, false for everything
 *   else (±0 are equal, so not NaN);
 * - the other three test `abs(f)` (sign-blind) against the exact boundary:
 *   `isInfinite` is `abs(f) == +inf`, `isFinite` is `abs(f) < +inf`
 *   (NaN and both infinities fail, every other value passes), and
 *   `isNormal` is `abs(f) >= the smallest normal` (NaN, ±0 and every
 *   subnormal fail; every normal and ±inf pass).
 * Keys are the surface method names; values are the internal lowering ops
 * (`FloatClassOp`) the lowering switches on.
 */
const FLOAT_CLASS_OPS: ReadonlyMap<string, FloatClassOp> = new Map([
  ["isNaN", "isNaN"],
  ["isInfinite", "isInfinite"],
  ["isFinite", "is_finite"],
  ["isNormal", "is_normal"],
]);

/** The arithmetic half of a `checked_*` method name (see CHECKED_ARITH_OPS). */
export type CheckedArithOp = "add" | "sub" | "mul" | "div" | "rem";

/**
 * The i32/i64 checked arithmetic methods: `checked_add(y)`, `checked_sub(y)`,
 * `checked_mul(y)`, `checked_div(y)` and `checked_rem(y)`, each answering
 * `Option[T]` — Some of the mathematical result when it fits the width, None
 * on overflow. The laws, pinned at the exact boundaries by tests (and lived
 * by the rho-written std/checked.rho layer on top of the ordinary operators):
 * - add / sub: None when the result leaves T's range. The test is the
 *   branchless two's-complement trick — the sum overflowed iff BOTH operands'
 *   signs differ from the result's sign: `(a^t) & (b^t) < 0` for add, the
 *   same shape with `(a^b) & (a^t)` for sub.
 * - mul: None unless the product fits. The i32 form widens both operands to
 *   i64 and compares the exact product against the i32 range (no division,
 *   no traps); the i64 form wraps first, then answers None when `b != 0` and
 *   the wrapped product divided by `b` disagrees with `a` — the probe
 *   division is trap-free because its divisor is neither 0 nor -1, so the
 *   MIN / -1 corner the raw operator traps on cannot be reached (the b == -1
 *   case answers directly on `a == MIN`).
 * - div: None for a zero divisor AND for MIN / -1 (the one division the raw
 *   `/` traps on); every other pair answers Some of the quotient.
 * - rem: None ONLY for a zero divisor — MIN % -1 is defined here as 0,
 *   exactly what the wasm `rem_s` instruction and Rust's `checked_rem`
 *   answer.
 *
 * Byte arithmetic stays as-is (silent wrap): these are the demanding-code
 * forms for the wide integers. The lowerer builds the Some/None from these
 * tests over existing IR — no new runtime helpers.
 */
const CHECKED_ARITH_OPS: ReadonlySet<string> = new Set([
  "checked_add",
  "checked_sub",
  "checked_mul",
  "checked_div",
  "checked_rem",
] as const);

/**
 * The internal lowering op names of the integer bit intrinsics (see
 * INT_BIT_METHODS). `popcnt` is the IR spelling of the surface name
 * `popcount` (the wasm instruction is `i32.popcnt`); every other name is
 * the surface spelling verbatim.
 */
export type IntBitOp =
  | "rotl"
  | "rotr"
  | "clz"
  | "ctz"
  | "popcount"
  | "byteswap";

/**
 * The i32/i64/u32/u64 bit intrinsics, keyed by surface method name, each
 * with its argument count. Every name is ONE wasm instruction on the
 * receiver's own width — except `byteswap`, which no wasm instruction
 * computes (the lowering expands it into a fixed rotate-and-mask pair, six
 * instructions, no branches and no traps; see `lowerBuiltinCall`). The laws
 * each name pins (documented per method in builtins-doc.ts, exercised by
 * tests and probes):
 * - `rotl(y)` / `rotr(y)`: rotate the receiver's bit pattern by `y`. wasm
 *   masks the count by the width (low 5 bits of an i32 count, low 6 of an
 *   i64), so counts >= width wrap: `rotl(x, 32)` on i32 is `x`, and a
 *   negative count rotates by its two's-complement residue. Never traps.
 * - `clz()` / `ctz()`: leading / trailing zero count; an all-zero receiver
 *   answers the width itself (32 / 64 — no undefined, unlike some ISAs).
 * - `popcount()`: number of set bits (`0xFFFFFFFFi32.popcount()` is 32).
 *   All three answer in the receiver's own width.
 * - `byteswap()`: reverse the receiver's bytes (0x12345678 -> 0x78563412 on
 *   i32). A pure bit permutation, never traps.
 *
 * The unsigned views (`udiv`/`urem`/`shr_u` and the ordering family) are
 * RETIRED with the unsigned word types: `x.ult(y)` and friends are a
 * pointed error (see RETIRED_UNSIGNED_METHODS), and the unsigned reading of
 * `/ % >> < <= > >=` lives on `u32` and `u64`.
 *
 * The receiver type is the argument type AND the result type: same width
 * in, same width out (`5i64.rotl(1i32)` is a type error, not a widening).
 * These are methods, exactly like the f32/f64 math intrinsics, because each
 * is (at worst) a fixed handful of instructions with no runtime call, no
 * allocation and no closure to capture — the placement law every
 * one-instruction builtin follows.
 */
const INT_BIT_METHODS: ReadonlyMap<string, { op: IntBitOp; args: number }> = new Map([
  ["rotl", { op: "rotl", args: 1 }],
  ["rotr", { op: "rotr", args: 1 }],
  ["clz", { op: "clz", args: 0 }],
  ["ctz", { op: "ctz", args: 0 }],
  ["popcount", { op: "popcount", args: 0 }],
  ["byteswap", { op: "byteswap", args: 0 }],
]);

/**
 * The retired unsigned method views, with the pointed hint each names: the
 * unsigned reading the method carried is the OPERATOR on the unsigned word
 * types now — `u32` (an i32 word the compare/div/rem/shift instructions
 * read unsigned) and `u64` (the i64 twin). `x.ult(y)` on any integer
 * receiver is an error naming this table's hint, never a bare no-method.
 */
const RETIRED_UNSIGNED_METHODS: ReadonlyMap<string, string> = new Map([
  ["udiv", "the unsigned quotient is '/' on u32 (or u64)"],
  ["urem", "the unsigned remainder is '%' on u32 (or u64)"],
  ["shr_u", "the logical shift is '>>' on u32 (or u64) — zeros shift in there"],
  ["ult", "the unsigned order is '<' on u32 (or u64) — cast the words with 'as' first"],
  ["ule", "the unsigned order is '<=' on u32 (or u64) — cast the words with 'as' first"],
  ["ugt", "the unsigned order is '>' on u32 (or u64) — cast the words with 'as' first"],
  ["uge", "the unsigned order is '>=' on u32 (or u64) — cast the words with 'as' first"],
  ["ucmp", "the unsigned three-way form is spelled with the operators on u32 (or u64): 'x < y', 'x > y', 'x == y'"],
]);

/**
 * One top-level constant: the merged (mangled) name, its resolved type and
 * the initializer expression the checker confined to a scalar literal. The
 * initializer is the SOURCE node (its spans address the declaring file), and
 * every use site inlines a copy of it — the constant never reaches the wasm
 * ABI, the data section or the declarations generator.
 */
export interface ConstDef {
  name: string;
  nameSpan: Span;
  type: RhoType;
  init: Expr;
  isPub: boolean;
}

/**
 * The module qualifier of a merged-project name: `vector.Item` belongs to
 * module `vector`; every plain name (and every built-in Option/Result def)
 * belongs to the root file. Single-file programs have only the root.
 */
function moduleOfName(name: string): string {
  const idx = name.indexOf(".");
  return idx === -1 ? "" : name.slice(0, idx);
}

/** Whether the (possibly module-qualified) name's last segment is `tail` —
 * the form the json traits answer to (`json.ToJson`, `json.FromJson`):
 * the trait lives with the Json type, the module prefix rides the import. */
function tailNameIs(name: string, tail: string): boolean {
  return name === tail || name.endsWith(`.${tail}`);
}

// ----------------------------------------------------------------------
// Synthesized Show printers (see `Checker.ensureShowDefault`)
// ----------------------------------------------------------------------

/** The compiler-internal string-quoting helper's name (`$` is not an
 * identifier character in rho, so no user declaration can collide). */
const SHOW_QUOTE_FN = "show$quote";

/** Every synthesized node shares one zero-width span: the printer has no
 * source position, and diagnostics inside one would be compiler bugs. */
function showZeroSpan(): Span {
  return { start: 0, end: 0 };
}

/** `fn NAME(self: T) -> string { TAIL }` — the printer declaration shell. */
function showPrinterFn(name: string, self: Param, tail: Expr): FnDecl {
  const z = showZeroSpan();
  return {
    kind: "FnDecl",
    isPub: false,
    name,
    nameSpan: z,
    params: [self],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: z },
    body: { kind: "BlockExpr", stmts: [], tail, span: z },
    span: z,
  };
}

/** `fn NAME(self: T) -> string { STMTS; out }` — the loop printers' shell. */
function showPrinterWithBody(name: string, self: Param, stmts: Stmt[]): FnDecl {
  const z = showZeroSpan();
  return {
    kind: "FnDecl",
    isPub: false,
    name,
    nameSpan: z,
    params: [self],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: z },
    body: { kind: "BlockExpr", stmts, tail: { kind: "IdentExpr", name: "out", span: z }, span: z },
    span: z,
  };
}

/** `let mut NAME = "LITERAL";` — the accumulator the loop printers build. */
function showLetMut(name: string, literal: string): Stmt {
  return {
    kind: "LetStmt",
    isMut: true,
    name,
    nameSpan: showZeroSpan(),
    init: { kind: "StringLitExpr", value: literal, span: showZeroSpan() },
    span: showZeroSpan(),
  };
}

/** `NAME += VALUE;` — a string append (`char` values ride the append kernel). */
function showAppend(name: string, value: Expr | string): Stmt {
  return {
    kind: "AssignStmt",
    target: { kind: "VarTarget", name, span: showZeroSpan() },
    op: "+=",
    value: typeof value === "string" ? { kind: "StringLitExpr", value, span: showZeroSpan() } : value,
    span: showZeroSpan(),
  };
}

/** `(expr as i32)` — the byte-to-number step the hex digits build on. */
function showByteAsI32(expr: Expr): Expr {
  return {
    kind: "CastExpr",
    expr,
    targetType: { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
    span: showZeroSpan(),
  };
}

/**
 * `"\${PIECE}"` — the one-piece interpolation the loop printers append: a
 * bare `out += v` on a scalar element is refused (string += takes strings
 * and chars), and the interpolation is the spelling that both typechecks
 * and keeps the scalar fast path (a lone scalar piece formats through its
 * `rho_fmt_*` helper exactly like any `${n}`).
 */
function showPieceInterp(piece: Expr): Expr {
  return { kind: "InterpStringExpr", parts: [{ kind: "expr", expr: piece }], span: showZeroSpan() };
}

/**
 * One hex digit as a character: `((c >> shift) + 48 + (((9 - c>>shift) >>
 * 31) & 39)) as byte as char` — branch-free (an if-expression would inherit
 * the append's `string` expectation and type its char tails against it).
 * `shift` is 4 for the high digit, 0 for the low.
 */
function hexDigitExpr(c: Expr, shift: number): Expr {
  const z = showZeroSpan();
  const int = (value: number): Expr => ({ kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: z });
  const bin = (op: BinaryOp, left: Expr, right: Expr): Expr => ({ kind: "BinaryExpr", op, left, right, span: z });
  const digit = shift === 0 ? bin("&", c, int(15)) : bin(">>", c, int(shift));
  const value = bin("+", bin("+", digit, int(48)), bin("&", bin(">>", bin("-", int(9), digit), int(31)), int(39)));
  const asByte: Expr = { kind: "CastExpr", expr: value, targetType: { kind: "NamedType", name: "byte", typeArgs: [], span: z }, span: z };
  return { kind: "CastExpr", expr: asByte, targetType: { kind: "NamedType", name: "char", typeArgs: [], span: z }, span: z };
}

// ----------------------------------------------------------------------
// Synthesized ToJson / FromJson impls (see `Checker.ensureToJsonDefault`
// and `Checker.ensureFromJsonDefault`)
// ----------------------------------------------------------------------

/** Small AST factories for the synthesized json-tree bodies. Each node
 * shares the printers' zero-width span: the impl has no source position,
 * and a diagnostic inside one would be a compiler bug. */
function jIdent(name: string): Expr {
  return { kind: "IdentExpr", name, span: showZeroSpan() };
}

function jStr(value: string): Expr {
  return { kind: "StringLitExpr", value, span: showZeroSpan() };
}

function jInt(value: number): Expr {
  return { kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: showZeroSpan() };
}

/** `-N` as a folded literal (a narrow JSON gate's negative bound: the unary
 * minus folds into the literal before the range check, so `-128` spells). */
function jNegInt(value: number): Expr {
  return { kind: "UnaryExpr", op: "-", operand: { kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: showZeroSpan() }, span: showZeroSpan() };
}

/** `-1` — the tree-error position law (a JErr whose pos names no document
 * byte, because a Json tree carries no source offsets). */
function jNeg1(): Expr {
  return { kind: "UnaryExpr", op: "-", operand: jInt(1), span: showZeroSpan() };
}

function jCall(callee: Expr, args: Expr[]): Expr {
  return { kind: "CallExpr", callee, args, span: showZeroSpan() };
}

/** A qualified value path (`json.Json.Str`) — segments as written after
 * the flattener: the head may itself be a module-qualified name. */
function jPath(...segments: string[]): Expr {
  return { kind: "PathExpr", segments, span: showZeroSpan() };
}

function jField(obj: Expr, field: string): Expr {
  return { kind: "FieldExpr", object: obj, field, fieldSpan: showZeroSpan(), span: showZeroSpan() };
}

/** `obj.method(args)` — the one surface synthesized json bodies use for
 * nested conversions (a user impl or a synthesized default resolves there,
 * the same law a `.show()` piece follows). */
function jMethod(obj: Expr, method: string, args: Expr[]): Expr {
  return jCall(jField(obj, method), args);
}

function jBin(op: BinaryOp, left: Expr, right: Expr): Expr {
  return { kind: "BinaryExpr", op, left, right, span: showZeroSpan() };
}

/** `"text ${expr} more"` — the interpolation the error messages build. */
function jInterp(parts: (Expr | string)[]): Expr {
  return {
    kind: "InterpStringExpr",
    parts: parts.map((p) => (typeof p === "string" ? { kind: "text" as const, value: p } : { kind: "expr" as const, expr: p })),
    span: showZeroSpan(),
  };
}

function jCast(expr: Expr, name: string): Expr {
  return { kind: "CastExpr", expr, targetType: { kind: "NamedType", name, typeArgs: [], span: showZeroSpan() }, span: showZeroSpan() };
}

function jBlock(stmts: Stmt[], tail?: Expr): BlockExpr {
  return { kind: "BlockExpr", stmts, ...(tail !== undefined ? { tail } : {}), span: showZeroSpan() };
}

function jStmt(expr: Expr): Stmt {
  return { kind: "ExprStmt", expr, hasSemi: true, span: showZeroSpan() };
}

function jLet(name: string, init: Expr, typeExpr?: TypeExpr): Stmt {
  return {
    kind: "LetStmt",
    isMut: false,
    name,
    nameSpan: showZeroSpan(),
    init,
    ...(typeExpr !== undefined ? { type: typeExpr } : {}),
    span: showZeroSpan(),
  };
}

function jLetMut(name: string, init: Expr, typeExpr?: TypeExpr): Stmt {
  return {
    kind: "LetStmt",
    isMut: true,
    name,
    nameSpan: showZeroSpan(),
    init,
    ...(typeExpr !== undefined ? { type: typeExpr } : {}),
    span: showZeroSpan(),
  };
}

function jReturn(value?: Expr): Stmt {
  return { kind: "ReturnStmt", ...(value !== undefined ? { value } : {}), span: showZeroSpan() };
}

function jIf(cond: Expr, thenBranch: BlockExpr, elseBranch?: BlockExpr): Expr {
  return {
    kind: "IfExpr",
    cond,
    thenBranch,
    ...(elseBranch !== undefined ? { elseBranch } : {}),
    span: showZeroSpan(),
  };
}

function jWhile(cond: Expr, body: BlockExpr): Stmt {
  return { kind: "WhileStmt", cond, body, span: showZeroSpan() };
}

function jMatch(scrutinee: Expr, arms: MatchArm[]): Expr {
  return { kind: "MatchExpr", scrutinee, arms, span: showZeroSpan() };
}

function jArm(pattern: Pattern, body: Expr): MatchArm {
  return { pattern, body, span: showZeroSpan() };
}

function jVariantPat(enumName: string, variantName: string, fields: Pattern[]): Pattern {
  return {
    kind: "VariantPat",
    enumName,
    variantName,
    fields,
    hasParens: fields.length > 0,
    span: showZeroSpan(),
  };
}

function jIdentPat(name: string): Pattern {
  return { kind: "IdentPat", name, span: showZeroSpan() };
}

function jWildcardPat(): Pattern {
  return { kind: "WildcardPat", span: showZeroSpan() };
}

function jStructLit(name: string, fields: [string, Expr][]): Expr {
  return {
    kind: "StructLitExpr",
    name,
    nameSpan: showZeroSpan(),
    fields: fields.map(([fieldName, value]) => ({ name: fieldName, nameSpan: showZeroSpan(), value, span: showZeroSpan() })),
    span: showZeroSpan(),
  };
}

function jArrayLit(elems: Expr[]): Expr {
  return { kind: "ArrayLitExpr", elems, span: showZeroSpan() };
}

/**
 * `json.JErr { msg: MSG, pos: POS }` — the positioned tree error every
 * synthesized decode arm answers. The struct name arrives from the FromJson
 * trait's own declaration (the error type the trait names), so the bodies
 * never hardcode a unit prefix.
 */
function jErrLit(errName: string, msg: Expr, pos: Expr): Expr {
  return jStructLit(errName, [["msg", msg], ["pos", pos]]);
}

/**
 * `Member { key: "k".intoBytes(), val: V }` — one object member of the
 * synthesized tree. The member struct name arrives from the Json shape
 * enum's Obj payload (see `Checker.jsonShapeEnum`).
 */
function jMemberLit(memberName: string, key: string, val: Expr): Expr {
  return jStructLit(memberName, [["key", jMethod(jStr(key), "intoBytes", [])], ["val", val]]);
}

/** `Json.VARIANT(args)` — the tree constructor, named through the Json
 * shape enum's own (flattened) name. */
function jJsonCtor(jsonName: string, variant: string, args: Expr[]): Expr {
  return jCall(jPath(jsonName, variant), args);
}

/**
 * The body of `show$quote`: walk the text's UTF-8 bytes, pass every
 * printable byte through unchanged (multi-byte UTF-8 sequences included —
 * the escapes are ASCII-level, so per-byte dispatch cannot split a
 * character's meaning), spell the lexer's named escapes for the five
 * special bytes, and `\xNN` for the remaining control bytes. The quoted
 * result round-trips through the lexer: every byte it emits is a valid
 * piece of a string literal.
 */
function buildQuoteFnDecl(): FnDecl {
  const z = showZeroSpan();
  const ident = (name: string): Expr => ({ kind: "IdentExpr", name, span: z });
  const int = (value: number): Expr => ({ kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: z });
  const str = (value: string): Expr => ({ kind: "StringLitExpr", value, span: z });
  const bin = (op: BinaryOp, left: Expr, right: Expr): Expr => ({ kind: "BinaryExpr", op, left, right, span: z });
  const cast = (expr: Expr, name: string): Expr => ({
    kind: "CastExpr",
    expr,
    targetType: { kind: "NamedType", name, typeArgs: [], span: z },
    span: z,
  });
  const append = (value: Expr): Stmt => ({
    kind: "AssignStmt",
    target: { kind: "VarTarget", name: "out", span: z },
    op: "+=",
    value,
    span: z,
  });
  // One hex digit as its character, branch-free: for d in 0..15 the ASCII
  // value is `d + 48` (0-9) or `d + 87` (a-f), and `(9 - d) >> 31` is the
  // all-ones word exactly when d > 9, so `& 39` adds the 87-48 difference.
  // Branch-free because an if-expression would inherit the append's
  // `string` expectation and type its char tails against it.
  const hexDigit = (n: Expr): Expr =>
    cast(
      cast(
        bin("+", bin("+", n, int(48)), bin("&", bin(">>", bin("-", int(9), n), int(31)), int(39))),
        "byte",
      ),
      "char",
    );

  const isControl = bin("||", bin("<", ident("c"), int(32)), bin("==", ident("c"), int(127)));
  const controlBranch: BlockExpr = {
    kind: "BlockExpr",
    stmts: [
      append(str("\\x")),
      append(hexDigit(bin(">>", ident("c"), int(4)))),
      append(hexDigit(bin("&", ident("c"), int(15)))),
    ],
    span: z,
  };
  const elseBranch: BlockExpr = {
    kind: "BlockExpr",
    stmts: [
      {
        kind: "ExprStmt",
        expr: {
          kind: "IfExpr",
          cond: isControl,
          thenBranch: controlBranch,
          elseBranch: { kind: "BlockExpr", stmts: [append(cast(ident("b"), "char"))], span: z },
          span: z,
        },
        hasSemi: false,
        span: z,
      },
    ],
    span: z,
  };

  const loop: ForStmt = {
    kind: "ForStmt",
    name: "b",
    nameSpan: z,
    iterable: { kind: "expr", expr: ident("bytes") },
    body: {
      kind: "BlockExpr",
      stmts: [
        { kind: "LetStmt", isMut: false, name: "c", nameSpan: z, init: cast(ident("b"), "i32"), span: z },
        {
          kind: "ExprStmt",
          expr: {
            kind: "IfExpr",
            cond: bin("==", ident("c"), int(34)),
            thenBranch: { kind: "BlockExpr", stmts: [append(str("\\\""))], span: z },
            elseBranch: {
              kind: "IfExpr",
              cond: bin("==", ident("c"), int(92)),
              thenBranch: { kind: "BlockExpr", stmts: [append(str("\\\\"))], span: z },
              elseBranch: {
                kind: "IfExpr",
                cond: bin("==", ident("c"), int(10)),
                thenBranch: { kind: "BlockExpr", stmts: [append(str("\\n"))], span: z },
                elseBranch: {
                  kind: "IfExpr",
                  cond: bin("==", ident("c"), int(13)),
                  thenBranch: { kind: "BlockExpr", stmts: [append(str("\\r"))], span: z },
                  elseBranch: {
                    kind: "IfExpr",
                    cond: bin("==", ident("c"), int(9)),
                    thenBranch: { kind: "BlockExpr", stmts: [append(str("\\t"))], span: z },
                    elseBranch: {
                      kind: "IfExpr",
                      cond: bin("==", ident("c"), int(0)),
                      thenBranch: { kind: "BlockExpr", stmts: [append(str("\\0"))], span: z },
                      elseBranch,
                      span: z,
                    },
                    span: z,
                  },
                  span: z,
                },
                span: z,
              },
              span: z,
            },
            span: z,
          },
          hasSemi: false,
          span: z,
        },
      ],
      span: z,
    },
    span: z,
  };

  const bytes = ident("s");
  const intoBytes: Expr = {
    kind: "CallExpr",
    callee: { kind: "FieldExpr", object: bytes, field: "intoBytes", fieldSpan: z, span: z },
    args: [],
    span: z,
  };

  return {
    kind: "FnDecl",
    isPub: false,
    name: SHOW_QUOTE_FN,
    nameSpan: z,
    params: [{ name: "s", nameSpan: z, type: { kind: "NamedType", name: "string", typeArgs: [], span: z }, span: z }],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: z },
    body: {
      kind: "BlockExpr",
      stmts: [
        { kind: "LetStmt", isMut: true, name: "out", nameSpan: z, init: str("\""), span: z },
        { kind: "LetStmt", isMut: false, name: "bytes", nameSpan: z, init: intoBytes, span: z },
        loop,
        append(str("\"")),
      ],
      tail: { kind: "IdentExpr", name: "out", span: z },
      span: z,
    },
    span: z,
  };
}

class Checker {
  readonly diagnostics: Diagnostic[] = [];
  readonly ctx = new TypeContext();
  readonly functions = new Map<string, FnSignature>();
  readonly fnOrder: string[] = [];
  readonly fnDecls = new Map<string, FnDecl>();
  readonly typeOf = new Map<Expr, RhoType>();
  readonly localTypes = new Map<LetStmt, RhoType>();
  readonly forVarTypes = new Map<ForStmt, RhoType>();
  readonly enumCtors = new Map<Expr, EnumCtorInfo>();
  readonly patternInfo = new Map<Pattern, PatternInfo>();
  readonly methodCalls = new Map<CallExpr, string>();
  /**
   * The mut call sites: every entry of `methodCalls` whose resolved signature
   * carries `mut self` AND whose receiver passed the place law. The lowerer
   * reads this to emit the borrowed-receiver form (no retain of the receiver,
   * `borrowRecv: true` on the call); a site whose receiver was refused is
   * absent, so a refused mut call lowers as nothing at all (checking failed).
   */
  readonly mutMethodCalls = new Set<CallExpr>();
  readonly builtinCalls = new Map<CallExpr, BuiltinCallInfo>();
  /**
   * Indexed reads `a[i]` resolved to their builtin element-read shape (the
   * same info a `a.get(i)` call would carry). Keyed by the IndexExpr node.
   */
  readonly indexSites = new Map<IndexExpr, BuiltinCallInfo>();
  /**
   * Slice creation sites `xs[start..end]`, mapped to the scope index of the
   * ORIGINAL owner binding (the `Array`/`Bytes` binding the view borrows, or
   * — for a re-slice/copy chain — the root the source slice itself borrows).
   * The outlives law's second half reads this where a slice value is bound:
   * an assignment to an outer deferred binding compares the target's scope
   * against the value's owner scope, and refuses E0216 when the view would
   * outlive the owner's scope.
   */
  readonly sliceOwnerScopes = new Map<SliceExpr, number>();
  /**
   * The ROOT OWNER binding of each slice view expression — the
   * `Array`/`Bytes` binding a direct view was taken of, the struct binding a
   * field-path view roots at, inherited through every re-slice. The phase-2
   * slice-return law reads this at `return`: a returned view must root at
   * one of the returning function's parameters (E0216 names a local root).
   */
  readonly sliceRootOwners = new Map<SliceExpr, LocalVar>();
  /**
   * The owner facts of a slice-valued CALL result: the most restrictive of
   * the owner arguments' scopes (the caller-scope law: the returned view's
   * owner lives as long as that argument's scope back at the call site),
   * plus the ROOT OWNER bindings the view chain roots at — each owner
   * argument's own root, so a return site handing a call result onward
   * (`return row(xs, w, i)`) resolves the same parameter law one frame up.
   * Set by the call paths when the callee's return type is a slice; read by
   * the same resolver the slice expressions answer.
   */
  readonly sliceCallInfos = new Map<CallExpr, { scope: number; roots: LocalVar[] }>();
  /**
   * Depth of the observing-read guard: while positive, a use of a binding
   * that was moved into a slice view may pass `noteLocalUse` as a READ —
   * the view's root stays owned by its binding until scope end, so reading
   * the header (`len()`) or one element (`s[i]`, `s.get(i)`) observes the
   * region without extending the view or touching the reference. The guard
   * wraps exactly the read shapes (`checkMethodCallExpr` for the read
   * methods, `checkIndexExpr` for the index read) and never crosses a
   * closure body: with a capture recorder active the refused-law path still
   * fires, because the closure object may outlive the view's scope.
   */
  private sliceOwnerReadDepth = 0;
  /**
   * Depth of the frozen-navigation guard: while positive, an expression that
   * names a field path under a live field-path slice view completes without
   * the whole-value-consumption refusal — the guard wraps exactly the
   * navigation walks (method receiver, index object, slice source, field
   * base, assignment place base) whose parent context has already decided
   * whether the use is an observing read or a refusal. See the field-path
   * slice laws at `checkSliceExpr`.
   */
  private frozenNavDepth = 0;
  /**
   * Per-scope undo logs for the field-path freeze: each `pushScope` pushes a
   * fresh list, and every view registration made while checking that scope
   * records its restore closure here, so `popScope` ends the freeze exactly
   * where the view's own scope ends — the loop body's per-iteration view
   * (`for row in 0..h { let v = img.data[row..row + w]; }`) un-freezes the
   * path before the next iteration, which is what makes per-iteration views
   * legal while the binding's own move law stays permanent.
   */
  private frozenUndo: Array<Array<() => void>> = [];
  /**
   * `break label` / `continue label` resolved to the labeled loop statement
   * they target, so the lowerer can place its flags and consumption checks
   * without re-resolving names.
   */
  readonly labelTargets = new Map<BreakStmt | ContinueStmt, WhileStmt | LoopExpr | ForStmt>();
  /**
   * A `loop` expression's break-value join record, keyed by the node (see
   * LoopBreakRecord). The lowerer reads `valued`/`joinType` to decide whether
   * the loop-result local exists and what type it rides.
   */
  readonly loopValueTypes = new Map<LoopExpr, LoopBreakRecord>();
  /**
   * A zip form's two element types, keyed by the ForStmt: the first is the
   * first sequence's element type (also recorded in `forVarTypes`), the
   * second the second sequence's.
   */
  readonly forZipTypes = new Map<ForStmt, [RhoType, RhoType]>();
  /** Declared i32 index binding of a `for i, v in items` header. */
  readonly forIndexNames = new Map<ForStmt, string>();
  readonly tryInfos = new Map<TryExpr, TryInfo>();
  readonly genericCalls = new Map<CallExpr, string>();
  readonly closureSites = new Map<ClosureExpr, ClosureInfo>();
  readonly fnValues = new Map<IdentExpr, FnValueInfo>();
  readonly fnCalls = new Map<CallExpr, FnCallInfo>();
  readonly methodValues = new Map<FieldExpr, MethodValueInfo>();
  readonly variantCtorValues = new Map<PathExpr, VariantCtorValueInfo>();
  /**
   * The project's `From` conversion impls, keyed `typeName(F)\u0000typeName(E)`
   * and answered with the mangled `from` method the `?` operator calls when
   * its operand's error type differs from the enclosing function's.
   */
  readonly fromImpls = new Map<string, string>();
  /**
   * The project's `FromJson` conversion impls — user-written ones only,
   * keyed by the target type's `typeName` and answered with the mangled
   * `fromJson` method the `T.fromJson(v)` dispatch and the synthesized
   * parents call. A synthesized default never enters this map: it is found
   * through `ensureFromJsonDefault`, so a user impl declared anywhere wins
   * by registration order, the same law `From` and the Show printer follow.
   */
  private readonly fromJsonImpls = new Map<string, string>();
  readonly boxedLocals = new Map<LetStmt, StructDef>();
  /**
   * Upcast sites: expressions whose value flows into a `dyn Trait` position
   * (explicitly via `expr as dyn Trait`, implicitly via assignment, argument
   * passing, returns, field/payload writes and branch tails). The lowerer
   * evaluates the expression into its concrete temp, then boxes it: one heap
   * object carrying the vtable base and the value as a strong reference.
   */
  readonly dynUpcasts = new Map<Expr, DynUpcastInfo>();
  /** Method calls whose receiver is a `dyn Trait` value: vtable dispatch. */
  readonly dynMethodCalls = new Map<CallExpr, DynMethodInfo>();
  readonly operatorCalls = new Map<Expr, string>();
  /** Builtin collection equality sites (see CheckResult.collectionEqs). */
  readonly collectionEqs = new Map<BinaryExpr, RhoType>();
  /** Builtin Bytes ordering sites (see CheckResult.collectionCmps). */
  readonly collectionCmps = new Map<BinaryExpr, RhoType>();
  /**
   * Print/interpolation sites that render a non-scalar value through the
   * Show trait: the printed expression (a `println(x)` argument, an `eprint`
   * argument, or one `${...}` piece) -> how its text is produced. A `fn` site
   * calls the mangled `show` method directly (a user impl, or the
   * compiler-provided default printer a site materializes); a `dyn` site
   * dispatches through the trait object's vtable (`dyn Show` is
   * object-safe). The lowerer turns the site into a call and hands the
   * resulting string to the exact path a printed string already takes.
   */
  readonly showCalls = new Map<Expr, ShowCallSite>();
  /**
   * The types whose Show impl is a compiler-provided default printer (see
   * `ensureShowDefault`), keyed by the type's `typeName` spelling. Editors
   * read it to offer `show` in dot-completion on types that have the
   * printer but no source impl; a type never printed anywhere is absent —
   * reachability is the truth the set mirrors.
   */
  readonly showDefaults = new Set<string>();
  /** The composite key walks (see `Checker.ensureKeyHelpers`), by boxed type name. */
  readonly keyHelpersMap = new Map<string, KeyHelperSet>();
  /** Fresh-local counter for the synthesized walk bodies (see `keyFresh`). */
  private keyFreshCounter = 0;
  /**
   * The `show` function a `Result` main's Err diagnostic renders its payload
   * through, when the error type carries a Show impl (a user impl, or the
   * compiler-provided default `ensureShowDefault` materialized for exactly
   * this need). The lowerer's Result-main epilogue calls it so the failure
   * line renders the payload the way `print` renders the same value; unset
   * for scalar/string error types (they render without Show) and for enum
   * shapes no printer can serve (an unprintable member), which keep the
   * matched variant's name.
   */
  mainErrShow: string | undefined = undefined;
  /** Compound assignments lowered to an operator-trait call (see CheckResult). */
  readonly compoundAssignCalls = new Map<AssignStmt, string>();
  /**
   * Overload-set call sites: the CallExpr resolved to the mangled function
   * name of the winning member (the first member's mangled name is the set's
   * plain name, so only calls that picked a later member differ from the
   * written callee name).
   */
  readonly overloadCalls = new Map<CallExpr, string>();
  /**
   * Default-argument fills, keyed by the CallExpr that omitted trailing
   * arguments: the cloned default EXPRESSIONS of the callee's trailing
   * parameters, in parameter order, one fresh clone per call site. The
   * checker checked each clone as the call's own arguments (expectation =
   * the parameter's resolved type), and the lowerer lowers them right after
   * the written arguments — the default evaluates AT the call site, in
   * argument order, with the same copy/move law a written argument carries.
   * No hidden thunk exists: a defaulted string literal allocates a fresh
   * object per omitting call, exactly like the written literal it stands
   * for. Overload members, trait requirements, externs and closures refuse
   * defaults, so only the plain / generic / method call shapes consult this.
   */
  readonly defaultArgs = new Map<CallExpr, Expr[]>();
  /**
   * Implicit lossless-widening sites (see CheckResult.widenings): the
   * expression node whose materialized value must convert from its raw type
   * to the wider slot or operand type the checker verified. The node's own
   * recorded type is ALREADY the target (the checker flips it when it
   * records), so every lowering path that reads `typeOf` sees the wider
   * width; the map itself only tells the lowerer to emit the one conversion
   * after the raw value evaluates.
   */
  readonly widenings = new Map<Expr, WideningInfo>();
  /** Scalar casts the widening law made redundant (see CheckResult). */
  readonly redundantCasts: RedundantCast[] = [];
  /**
   * Top-level constants (`const NAME: T = LITERAL;`), keyed by the merged
   * name — the root file's plain name, an imported module's `module.NAME`.
   * A constant never reaches the wasm ABI: every use site inlines the
   * initializer expression, so the table only serves name resolution, the
   * type each site answers, and the LSP's hover/completions.
   */
  readonly consts = new Map<string, ConstDef>();
  /**
   * Use sites the checker resolved to a constant (keyed by the IdentExpr
   * node): the lowerer rewrites each site into a copy of the initializer's
   * literal, exactly as if the literal had been written there.
   */
  readonly constUses = new Map<IdentExpr, ConstDef>();

  /** Registered trait declarations. */
  private traits = new Map<string, TraitDecl>();
  /** Method lookup: typeName -> methodName -> FnSignature (with mangled name). */
  private methods = new Map<string, Map<string, FnSignature>>();
  /**
   * Trait impl registry: trait name -> concrete type name -> the impl's span.
   * A type parameter bound `T: Shape` is satisfied at an instantiation exactly
   * when the concrete argument appears here (or the argument's generic base has
   * a generic trait impl of the trait).
   */
  private traitImpls = new Map<string, Map<string, Span>>();
  /**
   * Generic trait impl templates: base type name -> trait name -> impl block
   * (`impl Shape for Box[T]`). The impl is materialized per instantiation like
   * a generic inherent impl method.
   */
  private genericTraitImpls = new Map<string, Map<string, ImplDecl>>();
  /** Current `Self` type when resolving inside an `impl` block. */
  private currentSelfType: RhoType | undefined;

  // ------------------------------------------------------------------
  // Function overloads (intra-module free functions; see collectFnSignatures)
  // ------------------------------------------------------------------

  /**
   * Overload sets, keyed by the set's registered name (`f`, or `mod.f` for a
   * set declared inside an imported file). The FIRST declared member keeps the
   * plain name in `functions`/`fnDecls`; every later member is registered
   * under a `$`-mangled name derived from its parameter types, so lowering
   * sees one distinct callee per member. A set never mixes with a generic fn
   * or an extern: both shapes are rejected at collection with their own
   * diagnostic.
   */
  private overloadSets = new Map<string, OverloadSet>();

  // ------------------------------------------------------------------
  // Generic declarations (monomorphized on use; see instantiateUserType)
  // ------------------------------------------------------------------

  /** User-generic struct/enum/fn templates, keyed by their bare declared name. */
  private genericStructs = new Map<string, StructDecl>();
  private genericEnums = new Map<string, EnumDecl>();
  private genericFns = new Map<string, FnDecl>();
  /** Inherent impls of generic types, keyed by the type's bare name. */
  private genericImpls = new Map<string, ImplDecl[]>();
  /**
   * Type-parameter bindings of the generic body currently being resolved
   * (`T` -> concrete type). Undefined outside generic instantiation contexts.
   */
  private typeBindings: Map<string, RhoType> | undefined = undefined;
  /** Monomorphized function bodies waiting to be checked after top-level ones. */
  private pendingInstances: PendingFnInstance[] = [];
  /** Nested generic-instantiation depth (types and instance bodies alike). */
  private instanceDepth = 0;
  /**
   * Trait bounds that apply to the parameters of the instance body currently
   * being checked: parameter name -> the type parameter it declares plus the
   * traits bounding it. Params whose declared type is a bare type parameter of
   * a bounded generic (`s: T` under `T: Shape`) are what a method call on the
   * parameter must be provided by. Undefined outside instance bodies.
   */
  private instanceParamBounds: Map<string, { typeParam: string; traits: string[] }> | undefined = undefined;
  /**
   * The same bounds keyed by local binding id, filled when an instance body
   * declares its parameters; method-call checking reads it by receiver binding.
   */
  private bareParamBoundsById = new Map<number, { typeParam: string; traits: string[] }>();

  /**
   * The overload sets as plain signature lists: set name -> every member's
   * signature, in declaration order. `checkModule` copies this into
   * `CheckResult.overloads` for the editor queries.
   */
  overloadSignatures(): Map<string, readonly FnSignature[]> {
    const out = new Map<string, readonly FnSignature[]>();
    for (const [name, set] of this.overloadSets) {
      out.set(name, set.members.map((member) => member.sig));
    }
    return out;
  }

  /** Names a type parameter may not take: primitives and built-in generics. */
  private static readonly RESERVED_TYPE_NAMES: ReadonlySet<string> = new Set([
    "i32", "i64", "f32", "f64", "bool", "byte", "u32", "u64", "u16", "i8", "i16", "char", "string", "unit",
    "Bytes", "Array", "Map", "Set", "Weak", "Option", "Result", "Self",
  ]);

  /** The limit after which recursive generic instantiation is reported as runaway. */
  private static readonly MAX_INSTANTIATION_DEPTH = 64;
  /**
   * Runaway guard companion: a recursion that doubles (or worse) its type
   * arguments grows the mangled name exponentially, so a name beyond this
   * length is reported as runaway long before the depth limit is reached.
   */
  private static readonly MAX_MANGLED_NAME_LENGTH = 4096;

  /** Unqualified variant name -> list of enums containing it. */
  private variantIndex = new Map<string, { def: EnumDef; variantIndex: number }[]>();

  /**
   * The module whose function body is currently being checked ("" = root).
   * Derived from the (possibly module-mangled) function name, so it is also
   * correct inside monomorphized instances and impl methods.
   */
  private currentModule = "";

  private fnCtx: FnContext | undefined;
  private scope: Map<string, LocalVar>[] = [new Map()];
  /** Source of binding ids handed out by `declareLocal`. */
  private nextBindingId = 1;
  /** Capture recorders of the closure bodies currently being checked, innermost last. */
  private captureRecorders: CaptureRecorder[] = [];
  /**
   * The closure expression whose body is currently being checked (undefined
   * outside closure bodies). Capture moves attribute to it (`LocalVar.movedBy`)
   * so a replay of the same body — the method sugar's second receiver check —
   * recognizes its own moves and stays silent and record-preserving.
   */
  private closureBodyChecking: ClosureExpr | undefined;
  /**
   * Scope index of the outermost per-iteration scope of each enclosing loop
   * body. A binding declared at a smaller scope index outlives the loop's
   * iterations, so moving it into a closure inside the loop is rejected (a
   * second iteration would find the variable already moved out).
   */
  private loopScopes: number[] = [];
  /**
   * Binding ids definitely assigned on the current control-flow path — the
   * definite-assignment state for deferred bindings (`let x: T;`). Branches
   * snapshot and join it (see checkBlock / checkIfExpr / checkMatchExpr /
   * checkWhileStmt / checkForStmt); a loop body's assignments never survive
   * past the loop, and a diverging branch contributes vacuous truth to a
   * join. Function and closure bodies start from a fresh set.
   */
  private assignedFlow = new Set<number>();
  /**
   * The flow states worth answering for later: every deferred binding's
   * declaration, initializing-assignment target and read records its state
   * here as it is decided, so editor queries (`CheckResult.flow`) can state
   * the exact assigned-state at a position without re-running the flow or
   * seeing the interior set.
   */
  readonly flow = new AssignmentFlow();
  /** Set once a diagnostic was dropped because the list hit MAX_DIAGNOSTICS; read by checkModule to append the truncation note. */
  truncated = false;
  /**
   * The build's SIMD feature gate (EmitOptions.simd, default on): when false,
   * every SIMD builtin call — the V128 arithmetic methods, the splats and the
   * window loads/stores — is rejected with E0213 at its call site, so a
   * profile that turns the surface off cannot be defeated by program code.
   * A pure check-time gate: no emit-time rewrite exists to strip v128 ops.
   */
  readonly simdDisabled: boolean;

  /**
   * The forgotten-import hint table (see `unitImportHints` in project.ts): a
   * qualified reference's first segment -> the import spelling that binds it.
   * `notAnEnumName` consults it when a `Name.member` path resolves to
   * nothing, so a forgotten `import "std/text";` produces the pointed
   * "unknown name 'text' — std/text exists but is not imported" instead of
   * the blind "unknown enum 'text'". Undefined when the host enumerated no
   * units: a typo keeps the plain wording, and never earns a false hint.
   */
  readonly moduleHints: ReadonlyMap<string, string> | undefined;

  /**
   * The composite-source ranges (start, end offsets) of the files the project
   * loader resolved under the `std` dependency — the standard library's own
   * units. The std-only law (STD_ONLY_PRIMITIVES) consults this: a
   * snake_case runtime primitive resolves only at a site inside one of these
   * ranges; everywhere else the name is refused with its camelCase surface
   * named. Undefined or empty: the compile names no std file (a single user
   * file, a project that ships no std), and no primitive resolves. The
   * ranges ride composite coordinates, the same space call spans live in.
   */
  readonly stdRanges: readonly { start: number; end: number }[] | undefined;

  /**
   * The open-expectation carrier: the frame of the call currently checking
   * its arguments, recording the diagnostics list position and the error
   * count at the call's entry. A light closure argument reads the frame to
   * learn whether the call carrying it is in an error state (an error was
   * emitted inside the frame before the closure's site): its parameter sites
   * then register as open expectations keyed to that primary error instead
   * of firing the E0207 wall — the user fixes the real problem and the
   * closure infers on the retry, so the wall there would be noise on top of
   * the real diagnostic. One diagnostic per root cause, the established law.
   * A call with no error in its frame keeps the pointed wall exactly as
   * before: that is the honest no-witness law, untouched.
   */
  private callFrame: { diagBase: number; errBase: number; wallBase: number } | undefined = undefined;

  /**
   * The open expectations themselves: the light-closure sites whose parameter
   * types could not be derived because the call carrying them was already
   * refused, each keyed to the index of the primary diagnostic that covers
   * the root cause. The sites answer to that diagnostic — the E0207 wall
   * stays suppressed for the whole life of the report, because fixing the
   * primary is what re-opens the closure's derivation on the retry. The
   * register-anyway-then-let-sites-answer shape (the `collectConsts`
   * precedent): the closure still checks (its error type poisons the refused
   * call exactly as before), only the redundant wall is withheld.
   */
  private openExpectations: { closureSpan: Span; rootCause: number }[] = [];

  /**
   * The dropped pattern bindings of the construct being checked, when the
   * construct failed earlier and its patterns therefore resolved to nothing:
   * a match whose scrutinee errored (arms checked loosely), an arm pattern
   * that resolved to a wildcard despite binding names, an `if let` whose
   * scrutinee errored, and a destructuring `let` whose bindings were never
   * declared because the initializer failed (or was not a tuple). The set
   * holds the names those patterns bind and the reason the bindings died.
   * `checkIdentExpr` consults it for the READ side and the assignment-target
   * walk (`placeMutabilityError`) for the WRITE side: an undefined variable
   * one of those patterns WOULD have bound is derivative of the earlier
   * error — its message names the cause and the diagnostic is marked
   * `downstream` — while any other undefined variable keeps the plain
   * message. Saved and restored around each body, like a scope frame; a
   * block is a frame too, so a failed destructuring `let` speaks only for
   * the rest of its own block (the scope its bindings would have lived in).
   */
  private loosePatternBindings: { names: Set<string>; reason: string; binding: string } | undefined =
    undefined;

  /** Errors emitted so far — the frame's delta is the "already refused" test. */
  private errorCount = 0;

  /**
   * How many of those errors are the honest closure wall itself. A wall is a
   * closure's own answer on a healthy call, never a refusal of the call
   * carrying it — without this split, the first closure's wall in
   * `both(fn(x) => x, fn(y) => y)` would cover its sibling and the pinned
   * "each closure's wall fires once" law would lose a wall. Only a non-wall
   * error (the callee resolution's refusal) covers.
   */
  private closureWallCount = 0;

  /** Which emitted diagnostics are closure walls, for the root-cause keying. */
  private closureWallDiagnostics = new Set<number>();

  constructor(opts?: {
    simdDisabled?: boolean;
    moduleHints?: ReadonlyMap<string, string>;
    stdRanges?: readonly { start: number; end: number }[];
  }) {
    this.simdDisabled = opts?.simdDisabled === true;
    this.moduleHints = opts?.moduleHints;
    this.stdRanges = opts?.stdRanges;
  }

  /**
   * Whether a call site sits inside a file the project loader resolved under
   * the `std` dependency — the only place the snake_case runtime primitives
   * resolve (STD_ONLY_PRIMITIVES). The ranges are few (one per std unit) and
   * queried once per builtin call, so a linear walk over them is cheap; a
   * project build carries exactly the units it imported.
   */
  private isStdSite(span: Span): boolean {
    const ranges = this.stdRanges;
    if (ranges === undefined) return false;
    for (const r of ranges) {
      if (span.start >= r.start && span.start < r.end) return true;
    }
    return false;
  }

  error(message: string, span: Span, code = "E0200"): Diagnostic | undefined {
    // Counted before the limit guard: a refusal the list had to drop still
    // refused the call, and the open-expectation frames read this counter.
    this.errorCount++;
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) {
      this.truncated = true;
      return undefined;
    }
    const diag = makeError(message, span, code);
    this.diagnostics.push(diag);
    return diag;
  }

  warning(message: string, span: Span, code = "W0200"): void {
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) {
      this.truncated = true;
      return;
    }
    this.diagnostics.push(makeWarning(message, span, code));
  }

  /**
   * The simd-off build gate, shared by every SIMD surface entry (the V128
   * arithmetic methods, the splats, and the window loads/stores over
   * Array/Bytes): when the build disabled the surface, the call is rejected
   * here with the pointed E0213 diagnostic and the receiver's arguments are
   * still checked so the report keeps flowing. Returns true when the gate
   * fired; the caller then stops resolving the method.
   */
  private simdGateFired(methodName: string, expr: CallExpr): boolean {
    if (!this.simdDisabled) return false;
    this.error(
      `SIMD method '${methodName}' is disabled by this build (the 'simd' feature is off) — a build whose [build] 'features' list omits 'simd' rejects every SIMD builtin call; drop the call, or add 'simd' to the build's features`,
      expr.span,
      "E0213",
    );
    for (const a of expr.args) this.checkExpr(a, undefined);
    return true;
  }

  /** Name spans the naming lint already reported (one warning per declaration). */
  private namingWarned = new Set<string>();

  /** Callee spans the deprecation lint already reported (one warning per call site). */
  private deprecatedWarned = new Set<number>();

  /**
   * Then-branch spans the discarded-if-value lint already reported (one
   * warning per site, the same law the two lints above state). The site
   * keying is what keeps the method-sugar receiver replay silent: the replay
   * re-checks a closure body, and an unkeyed warning there would fire twice.
   */
  private ifDiscardWarned = new Set<number>();

  /**
   * Arm spans the unreachable-arm lint already reported (one warning per
   * site — same law, same replay-silence reason as `ifDiscardWarned`).
   */
  private unreachableArmWarned = new Set<number>();

  /**
   * The deprecation lint (W0202, see DEPRECATION_LINT_CODE above): one
   * warning per call site that spells a builtin constructor the legacy bare
   * way. Keyed by the callee's span start, so a generic function's body —
   * checked once per monomorphized instance — still warns each site a
   * single time.
   */
  private lintDeprecatedBare(name: string, nameSpan: Span): void {
    const modern = DEPRECATED_BARE_BUILTINS.get(name);
    if (modern === undefined) return;
    if (this.deprecatedWarned.has(nameSpan.start)) return;
    this.deprecatedWarned.add(nameSpan.start);
    this.warning(
      `'${name}' is deprecated — write '${modern}' (spec/style.md prefers the Type.new() constructor spellings)`,
      nameSpan,
      DEPRECATION_LINT_CODE,
    );
  }

  /**
   * The naming lint (W0201, see NAMING_LINT_CODE above): one warning per
   * declaration that breaks spec/style.md's naming laws. `kind` picks the
   * law — "function"/"local" outlaw underscores in the name, "type"/"member"
   * demand shout-free PascalCase. Every warning carries the style-guide
   * spelling as a trailing `(write '...')` clause — the camelCase mirror of
   * pascalCaseSuggestion when the law broken is the camelCase one — so tooling
   * (the LSP's rename quickfix) can read the suggested spelling straight out
   * of the message. The clause is omitted when the suggestion could not name a
   * declaration at all (a keyword, `self`, a digit-leading shape, or a name of
   * nothing but underscores). Merged projects prefix declaration names with
   * their module (`vector.Color`), so the module qualifier is stripped before
   * the law applies: the lint judges the name as written.
   */
  private lintName(
    name: string,
    nameSpan: Span,
    kind: "function" | "local" | "type" | "member",
  ): void {
    const bare = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    const key = `${nameSpan.start}:${name}`;
    if (this.namingWarned.has(key)) return;
    let violation: string | undefined;
    if (kind === "type" || kind === "member") {
      if (!isStylePascalCase(bare)) {
        const what = kind === "type" ? "types, enums and traits" : "enum members";
        violation = `'${bare}' is not PascalCase — ${what} capitalize per word, acronyms included, per spec/style.md's naming laws (write '${pascalCaseSuggestion(bare)}')`;
      }
    } else if (bare.includes("_") && bare !== "self" && bare !== "_" && !BARE_BUILTIN_NAMES.has(bare)) {
      const what = kind === "function" ? "functions and methods" : "locals";
      const suggestion = camelCaseSuggestion(bare);
      const write = usableSuggestion(suggestion) ? ` (write '${suggestion}')` : "";
      violation = `'${bare}' carries an underscore — ${what} are camelCase per spec/style.md's naming laws${write}`;
    }
    if (violation !== undefined) {
      this.namingWarned.add(key);
      this.warning(violation, nameSpan, NAMING_LINT_CODE);
    }
  }

  /**
   * The struct-reference-cycle lint (W0207, see CYCLE_LINT_CODE above): the
   * struct field-type graph's SCC check. The graph's nodes are the program's
   * concrete struct declarations (a merged project contributes every file's,
   * module-qualified names included); S has a strong edge to T when one of
   * S's resolved fields is a strong reference to the heap struct T — the
   * resolved layout already carries `heap`/`weak` per field, so the edge law
   * is `heap && !weak && target is a declared struct`. Enum payload slots are
   * deliberately out of the graph (they are the data shape — the standard
   * `List` enum references itself through its cons payload), and every other
   * exemption falls out of the same field law: weak fields are the fix,
   * tuples/fixed arrays/value structs are not user struct declarations, and a
   * generic instantiation's fields have no declaration to walk. Components of
   * size > 1 whose every edge is strong warn once, naming the back edge (the
   * first-declared member's first field into the component) with the
   * `Weak[T]` spelling that breaks the cycle; a struct whose field is its own
   * type is a size-1 component and stays silent (see CYCLE_LINT_CODE).
   * Runs after every body check (the resolved layouts are final) and costs
   * one pass over the declarations plus Tarjan's SCC — nothing a program
   * scales against.
   */
  lintStructReferenceCycles(module: Module): void {
    // One node per concrete declared struct, in declaration order; a name
    // whose registration failed (a duplicate refused earlier) has no type to
    // read and contributes nothing.
    const decls: StructDecl[] = [];
    for (const item of module.items) {
      if (item.kind === "StructDecl" && !this.isGenericDecl(item.typeParams) && item.isValue !== true) {
        const t = this.ctx.lookup(item.name);
        if (t !== undefined && t.kind === "struct") decls.push(item);
      }
    }
    if (decls.length === 0) return;
    const nodeOf = new Map<string, number>();
    decls.forEach((decl, i) => nodeOf.set(decl.name, i));
    const resolved = decls.map((decl) => {
      const t = this.ctx.lookup(decl.name)!;
      return t.kind === "struct" ? t.def : undefined;
    });
    // Edges: only strong fields naming another (or the same) declared struct.
    const edges: number[][] = decls.map(() => []);
    // Per node, its strong fields into declared structs, in declaration
    // order — the back-edge picker reads them so the message names the field
    // the source actually wrote.
    const strongFields: { field: string; target: number }[][] = decls.map(() => []);
    for (let i = 0; i < decls.length; i++) {
      const def = resolved[i]!;
      for (const f of def.fields) {
        if (!f.heap || f.weak === true) continue;
        if (f.type.kind !== "struct") continue;
        const target = f.type.def;
        if (target.isTuple || target.fixArray !== undefined || target.value === true) continue;
        const j = nodeOf.get(target.name);
        if (j === undefined) continue;
        edges[i]!.push(j);
        strongFields[i]!.push({ field: f.name, target: j });
      }
    }

    // Tarjan's SCC over the (tiny) declaration graph.
    const index = new Array<number>(decls.length).fill(-1);
    const low = new Array<number>(decls.length).fill(0);
    const onStack = new Array<boolean>(decls.length).fill(false);
    const stack: number[] = [];
    let next = 0;
    const components: number[][] = [];
    const strongconnect = (v: number): void => {
      const work: { v: number; ei: number }[] = [{ v, ei: 0 }];
      index[v] = low[v] = next++;
      stack.push(v);
      onStack[v] = true;
      while (work.length > 0) {
        const frame = work[work.length - 1]!;
        if (frame.ei < edges[frame.v]!.length) {
          const w = edges[frame.v]![frame.ei]!;
          frame.ei++;
          if (index[w] === -1) {
            index[w] = low[w] = next++;
            stack.push(w);
            onStack[w] = true;
            work.push({ v: w, ei: 0 });
          } else if (onStack[w]) {
            low[frame.v] = Math.min(low[frame.v]!, index[w]!);
          }
        } else {
          work.pop();
          if (work.length > 0) {
            const parent = work[work.length - 1]!;
            low[parent.v] = Math.min(low[parent.v]!, low[frame.v]!);
          }
          if (low[frame.v] === index[frame.v]) {
            const comp: number[] = [];
            for (;;) {
              const w = stack.pop()!;
              onStack[w] = false;
              comp.push(w);
              if (w === frame.v) break;
            }
            components.push(comp);
          }
        }
      }
    };
    for (let v = 0; v < decls.length; v++) {
      if (index[v] === -1) strongconnect(v);
    }

    // One warning per size->1 all-strong component, naming the back edge.
    for (const comp of components) {
      if (comp.length < 2) continue;
      const inComp = new Set(comp);
      const ordered = [...comp].sort((a, b) => a - b);
      const source = ordered[0]!;
      const edge = strongFields[source]!.find((f) => inComp.has(f.target));
      if (edge === undefined) continue;
      const names = ordered.map((n) => decls[n]!.name);
      const joined =
        names.length === 2
          ? `'${names[0]}' and '${names[1]}'`
          : `${names.slice(0, -1).map((n) => `'${n}'`).join(", ")} and '${names[names.length - 1]}'`;
      const targetName = decls[edge.target]!.name;
      // The field's own declaration span, from the AST the layout came from.
      const fieldDecl = decls[source]!.fields.find((f) => f.name === edge.field);
      this.warning(
        `structs ${joined} reference each other through strong fields — a reference cycle reference counting cannot free; make one direction weak: declare '${edge.field}' as 'Weak[${targetName}]' in struct '${decls[source]!.name}' (store it with 'Weak.new', read it back with '.upgrade()')`,
        fieldDecl?.span ?? decls[source]!.nameSpan,
        CYCLE_LINT_CODE,
      );
    }
  }

  private pushScope(): void {
    this.scope.push(new Map());
    this.frozenUndo.push([]);
  }

  private popScope(): void {
    this.scope.pop();
    const undo = this.frozenUndo.pop();
    if (undo !== undefined) {
      for (let i = undo.length - 1; i >= 0; i--) undo[i]!();
    }
  }

  private declareLocal(
    name: string,
    type: RhoType,
    mutable: boolean,
    span: Span,
    letStmt?: LetStmt,
    deferred = false,
    isParameter = false,
  ): void {
    this.lintName(name, span, "local");
    this.scope[this.scope.length - 1]!.set(name, {
      type,
      mutable,
      span,
      scopeIndex: this.scope.length - 1,
      id: this.nextBindingId++,
      moved: false,
      boxed: false,
      deferred,
      ...(isParameter ? { isParameter: true } : {}),
      letStmt,
      // A slice binding starts with the whole function as its owner scope:
      // parameters read "the caller's owner outlives the call by
      // construction" (scope 0 is the outermost answer the law can compare
      // against), and every view-creating `let` overwrites this with the
      // initializer's inherited owner scope right after the declaration.
      ...(isSlice(type) ? { sliceOwnerScope: 0 } : {}),
    });
    // A slice PARAMETER is its own root owner — the phase-2 return law
    // reads the chain's root through this seat (a re-slice of a slice
    // parameter is returnable; a re-slice of a local slice is not).
    if (isParameter && isSlice(type)) {
      const created = this.scope[this.scope.length - 1]!.get(name);
      if (created !== undefined) created.sliceRootOwner = created;
    }
    // A deferred declaration starts unassigned — the one state its
    // declaration position can ever answer with.
    if (deferred) this.flow.record(span.start, false);
  }

  private lookupLocal(name: string): LocalVar | undefined {
    for (let i = this.scope.length - 1; i >= 0; i--) {
      const found = this.scope[i]!.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /**
   * The identifiers a mistyped name in this scope most plausibly meant: every
   * local binding in scope, the top-level constants, and the function names
   * (a bare function name is a first-class value here, so a typo'd call reads
   * as an undefined variable when it is used as a value). Error-path only —
   * the walk touches every scope frame and both name tables, so nothing on
   * the check's hot path consults it. The `did-you-mean` clause a caller
   * appends from this is the same voice every suggestion in the compiler
   * speaks: `— did you mean 'count'?`.
   */
  private suggestIdentifiers(name: string): string | undefined {
    const candidates: string[] = [];
    for (const frame of this.scope) candidates.push(...frame.keys());
    candidates.push(...this.consts.keys());
    candidates.push(...this.functions.keys());
    candidates.push(...this.genericFns.keys());
    return closestName(name, candidates);
  }

  /** The `— did you mean 'x'?` clause, or the empty string when nothing fires. */
  private didYouMean(name: string, candidates: Iterable<string>): string {
    return suggestionClause(name, candidates);
  }

  /** The clause over the whole identifier pool (`suggestIdentifiers`). */
  private suggestClause(name: string): string {
    const suggestion = this.suggestIdentifiers(name);
    return suggestion !== undefined ? ` — did you mean '${suggestion}'?` : "";
  }

  /**
   * The method names a receiver's type carries: the user impl surface keyed
   * under its spelled name, plus the built-in table's surface for the
   * receiver's kind (the same tables `rho doc --builtins` renders). The pool
   * behind a has-no-method did-you-mean — a typo'd method name sits one
   * transposition from a real one (`sortWithh` -> `sortWith`) more often
   * than from anything else. Error-path only.
   */
  private suggestMethodName(recvType: RhoType, tName: string, methodName: string): string {
    const candidates: string[] = [];
    const user = this.methods.get(tName);
    if (user !== undefined) candidates.push(...user.keys());
    const builtinKey = this.builtinMethodSurfaceKey(recvType);
    if (builtinKey !== undefined) {
      const surface = builtinMethodsOf(builtinKey);
      if (surface !== undefined) candidates.push(...surface.methods.map((m) => m.name));
    }
    return this.didYouMean(methodName, candidates);
  }

  /**
   * The `enum 'E' has no variant 'V'` message with the did-you-mean clause
   * over the enum's variants — every spelling site of that refusal speaks it,
   * so a typo'd variant gets the same hint whichever path resolved the enum.
   */
  private noVariantMessage(
    enumName: string,
    variantName: string,
    variants: readonly { name: string }[],
  ): string {
    return `enum '${enumName}' has no variant '${variantName}'${this.didYouMean(variantName, variants.map((v) => v.name))}`;
  }

  /** The built-in method table's key for a receiver kind, or undefined when it has no surface. */
  private builtinMethodSurfaceKey(recvType: RhoType): string | undefined {
    switch (recvType.kind) {
      case "prim":
        return recvType.name === "string" ||
          recvType.name === "i32" ||
          recvType.name === "i64" ||
          recvType.name === "f32" ||
          recvType.name === "f64"
          ? recvType.name
          : undefined;
      case "bytes":
        return "Bytes";
      case "array":
        return "Array[T]";
      case "map":
        return "Map[K, V]";
      case "set":
        return "Set[T]";
      case "struct":
        if (recvType.def.fixArray !== undefined) return "[T; N]";
        if ((recvType.def as { slice?: unknown }).slice !== undefined) return "Slice[T]";
        return undefined;
      case "enum": {
        if (recvType.def.genericBase === "Option") return "Option[T]";
        if (recvType.def.genericBase === "Result") return "Result[T, E]";
        return undefined;
      }
      default:
        return undefined;
    }
  }

  private isAggregateType(type: RhoType): boolean {
    return type.kind === "struct" || type.kind === "enum";
  }

  /**
   * Account for a reference to a local binding: record captures into every
   * enclosing closure the reference crosses, and enforce the capture rules.
   *
   * Capture discipline (documented for 0.1):
   * - Value-typed captures (i32, i64, f32, f64, byte, bool, char) are copied
   *   into the closure object at creation.
   * - Reference-sharing heap types (string, array, map, set, bytes, weak,
   *   closures) are captured with a reference-count bump: the original stays
   *   usable afterwards.
   * - Struct and enum captures MOVE the value into the closure object. The
   *   original variable is invalidated; any later use is a "moved into a
   *   closure" error. A struct/enum declared outside a loop body cannot be
   *   moved into a closure created inside that loop (the next iteration would
   *   read a moved-out variable); per-iteration bindings are fine.
   * - Capturing a `let mut` variable BOXES it: the variable's value moves into
   *   a heap cell at the declaration, the enclosing function reads and writes
   *   through the cell, and every capturing closure holds a strong reference
   *   to the same cell. Writes through the capture are allowed, and all parties
   *   observe each other's writes. The cell dies with the last reference
   *   (function frame or escaping closure environment).
   * - When an enclosing closure already captured the binding, an inner
   *   closure's capture sources from that environment (a fresh reference), so
   *   it never consumes the original and never errors on reuse.
   */
  private noteLocalUse(binding: LocalVar, name: string, span: Span): void {
    // Definite assignment: a deferred binding read before its initializing
    // assignment is an error on EVERY path shape the flow state knows about
    // (straight-line, branch joins, loops — see checkBlock and the branch
    // checkers). The message names the rule, not the machinery: reads of an
    // unassigned binding are what this is for.
    if (binding.deferred) {
      const assigned = this.assignedFlow.has(binding.id);
      // The read's exact state is answerable for later (hover).
      this.flow.record(span.start, assigned);
      if (!assigned) {
        this.error(
          `cannot use '${name}': it is not assigned yet — a 'let ${name}: ...' binding starts unassigned and reads only after its first assignment`,
          span,
          "E0203",
        );
        return;
      }
    }
    const active = this.captureRecorders.filter((r) => r.baseDepth > binding.scopeIndex);
    if (active.length === 0) {
      if (binding.moved) {
        if (binding.movedKind === "slice") {
          // An observing read under the guard (`s.len()`, `s[i]`, `s.get(i)`):
          // the binding keeps its owned reference until scope end, so a read
          // of the header or one element observes the region the view
          // borrows without extending the view or touching the reference —
          // allowed. Every non-read use (push, set, reassignment, a second
          // root view, a move into a call) still refuses below.
          if (this.sliceOwnerReadDepth === 0) {
            this.error(
              `cannot use '${name}': it was moved into a slice view and no longer accepts mutating or moving uses here — one binding yields one root view, and only reads ('${name}.len()', '${name}[i]') observe it; re-slice the view ('s[a..b]') instead`,
              span,
              "E0200",
            );
          }
        } else {
          this.error(
            `cannot use '${name}': it was moved into a closure and is no longer usable here`,
            span,
            "E0208",
          );
        }
      }
      return;
    }

    // A mut method's `self` is the borrowed receiver: struct captures MOVE
    // their value into the closure object, and the borrowed slot is never
    // consumed — handing it to a closure would strand the caller's object.
    // Copy what the closure needs before creating it (`let snap = self.n;`).
    if (binding.isMutSelfRecv === true) {
      this.error(
        `cannot capture 'self' in a closure inside a mut method: 'self' is the borrowed receiver and a struct capture moves its value into the closure — copy the fields the closure needs first (e.g. 'let snapshot = self.n;') and capture that`,
        span,
        "E0218",
      );
      return;
    }

    // A `let mut` variable referenced by any closure becomes a shared mutable
    // cell. The capture's env slot holds the cell pointer; recording it is
    // idempotent per binding, so later references (reads, writes, or captures
    // by further closures) all see the same boxed law.
    // A V128 never boxes and never rides the env object (heap placement), so
    // a capture of one is refused loudly instead. A value struct is refused
    // for the same reason under its own family (E0214): the env object is a
    // heap box, and an inline group of locals has nowhere inside it.
    if (isV128(binding.type)) {
      this.error(
        `cannot capture '${name}' in a closure: its type V128 is a pure value that never lives on the heap — pass it as a closure parameter instead`,
        span,
        "E0207",
      );
      return;
    }
    if (!this.refuseValueStructPlacement(binding.type, span, "closure capture")) {
      // The dispatch answered for slices too (E0216, refused — never moved:
      // a slice is a pure three-word value, and the env object may outlive
      // the owner's frame entirely).
      return;
    }
    this.boxBinding(binding);

    const capture = this.captureOf(binding, name);

    const chainHas = active.some((r) => r.has.has(binding.id));
    if (chainHas) {
      // An enclosing closure already holds the value; inner captures take a
      // fresh reference from that environment.
      this.recordInto(active, binding, capture);
      return;
    }

    if (binding.moved && !(binding.movedBy !== undefined && binding.movedBy === this.closureBodyChecking)) {
      if (binding.movedKind === "slice") {
        this.error(
          `cannot use '${name}': it was moved into a slice view and is no longer usable here — one binding yields one root view; re-slice the view ('s[a..b]') instead`,
          span,
          "E0200",
        );
      } else {
        this.error(
          `cannot use '${name}': it was moved into a closure and is no longer usable here`,
          span,
          "E0208",
        );
      }
      return;
    }

    this.recordInto(active, binding, capture);

    if (binding.boxed) {
      // Boxed captures never move and are never loop-restricted: the cell (not
      // the value) is what crosses into the closure, and per-iteration cells
      // are freshly allocated at the declaration.
      return;
    }

    if (this.isAggregateType(binding.type)) {
      binding.moved = true;
      if (this.closureBodyChecking !== undefined) binding.movedBy = this.closureBodyChecking;
      if (this.loopScopes.length > 0 && binding.scopeIndex < Math.max(...this.loopScopes)) {
        this.error(
          `cannot move '${name}' into a closure inside a loop; '${name}' is declared outside the loop body and would be read again after being moved`,
          span,
          "E0208",
        );
      }
    }
  }

  /** Add `capture` to every recorder in `active` that does not have the binding yet. */
  private recordInto(active: CaptureRecorder[], binding: LocalVar, capture: ClosureCapture): void {
    for (const r of active) {
      if (!r.has.has(binding.id)) {
        r.has.add(binding.id);
        r.captures.push(capture);
      }
    }
  }

  /** The env-slot record a capture of `binding` takes (value or cell). */
  private captureOf(binding: LocalVar, name: string): ClosureCapture {
    if (binding.boxed) {
      const cell = this.ctx.cellDef(binding.type);
      return {
        name,
        type: { kind: "struct", def: cell },
        boxed: true,
        valueType: binding.type,
      };
    }
    return { name, type: binding.type };
  }

  /**
   * Whether a binding lives outside every closure body being checked, i.e.
   * assigning to it from the current position would write through a capture.
   * Based on scope position, not on whether the capture was recorded yet, so
   * an assignment that is the FIRST reference inside the body is diagnosed as
   * a captured write too.
   */
  private capturedByActiveChain(binding: LocalVar): boolean {
    return this.captureRecorders.some((r) => r.baseDepth > binding.scopeIndex);
  }

  /**
   * Box a `let mut` binding into a shared heap cell (the mutable-capture
   * representation). Immutable bindings and parameters are never boxed.
   * Idempotent; records the cell layout for the lowerer.
   */
  private boxBinding(binding: LocalVar): void {
    if (!binding.mutable || binding.boxed || binding.letStmt === undefined) return;
    binding.boxed = true;
    this.boxedLocals.set(binding.letStmt, this.ctx.cellDef(binding.type));
  }

  // ------------------------------------------------------------------
  // Item collection
  // ------------------------------------------------------------------

  collectTypeNames(module: Module): void {
    // Pass 0a: the predefined operator traits come first, so a user trait of
    // the same name is rejected as a duplicate and `impl Add for X` resolves
    // without any user declaration. Show joins them: the one printing
    // contract `println` and `${...}` dispatch through (see
    // makeShowTraitDecl for the one-trait law).
    for (const spec of OPERATOR_TRAIT_SPECS) {
      this.traits.set(spec.trait, makeOperatorTraitDecl(spec));
    }
    this.traits.set("Show", makeShowTraitDecl());
    this.traits.set("Drop", makeDropTraitDecl());

    // Pass 0: register every trait name, so a type parameter bound may
    // reference a trait declared later in the file.
    for (const item of module.items) {
      if (item.kind !== "TraitDecl") continue;
      this.lintName(item.name, item.nameSpan, "type");
      // `From` is the compiler's conversion trait: `?` consults `impl
      // From[E] for F` headers, and the name must keep meaning exactly that.
      if (item.name === "From") {
        this.error(
          `trait 'From' is the compiler's conversion trait — the '?' operator consults 'impl From[E] for F' headers; it cannot be re-declared`,
          item.nameSpan,
          "E0206",
        );
        continue;
      }
      // `Drop` is the compiler's destructor trait: the disposal walk calls
      // `impl Drop for S` hooks when a value's strong count reaches zero,
      // and the name must keep meaning exactly that.
      if (item.name === "Drop") {
        this.error(
          `trait 'Drop' is the compiler's destructor trait — write 'impl Drop for S { fn drop(mut self) { ... } }' to hook a struct's release; the trait itself cannot be re-declared`,
          item.nameSpan,
          "E0206",
        );
        continue;
      }
      if (this.traits.has(item.name)) {
        this.error(`trait '${item.name}' is already defined`, item.nameSpan, "E0206");
        continue;
      }
      for (const method of item.methods) {
        this.lintName(method.name, method.nameSpan, "function");
        // The FromJson conversion form is the one trait surface whose method
        // may take no `self`: it is `fromJson(v: Json) -> Result[X, JErr]`,
        // a conversion function like `From`'s `from`, with the target type
        // named by the impl header (item 37). The relaxation is shape-gated:
        // a FromJson-named trait whose single method is named `fromJson`
        // with a non-self first parameter is the conversion form; anything
        // else keeps the ordinary trait law below.
        const isFromJsonConversion =
          tailNameIs(item.name, "FromJson") &&
          item.methods.length === 1 &&
          method.name === "fromJson" &&
          method.params[0]?.isSelf !== true;
        if (method.params[0]?.isSelf !== true && !isFromJsonConversion) {
          this.error(
            `trait method '${method.name}' must take 'self' as its first parameter`,
            method.nameSpan,
            "E0206",
          );
        } else if (method.params[0]?.mutSelf === true) {
          // The mut-self design's first refusal: a trait REQUIREMENT cannot
          // spell receiver mutability in the first slice. The dyn path's
          // vtable thunk forwards the payload by value — there is no borrowed
          // slot for it to honor — and static dispatch through a bound would
          // promise a mutation the requirement cannot even name. Write the
          // requirement with the bare `self`; a mutating method belongs to an
          // inherent impl until trait requirements learn receiver mutability.
          this.error(
            `trait method '${method.name}' cannot declare 'mut self': trait requirements cannot spell receiver mutability — declare 'fn ${method.name}(self)' in the trait; a mutating method belongs to an inherent impl`,
            method.nameSpan,
            "E0218",
          );
        }
      }
      this.traits.set(item.name, item);
    }

    // Pass 1: register every type name — concrete structs/enums in the
    // TypeContext, generic templates in the checker — so member validation and
    // instantiation work regardless of declaration order, and a self-
    // referential use (`struct Node[T] { next: Node[T] }`) finds its template.
    for (const item of module.items) {
      if (item.kind === "StructDecl") {
        this.lintName(item.name, item.nameSpan, "type");
        if (this.isGenericDecl(item.typeParams)) {
          if (!this.checkGenericDecl(item.name, item.nameSpan, item.typeParams!)) continue;
          this.genericStructs.set(item.name, item);
          continue;
        }
        if (this.typeNameTaken(item.name)) {
          this.error(`type '${item.name}' is already defined`, item.nameSpan);
          continue;
        }
        const registered = this.ctx.defineStruct(item.name, item.nameSpan, []);
        if (item.isValue === true) registered.def.value = true;
      } else if (item.kind === "EnumDecl") {
        this.lintName(item.name, item.nameSpan, "type");
        if (this.isGenericDecl(item.typeParams)) {
          if (!this.checkGenericDecl(item.name, item.nameSpan, item.typeParams!)) continue;
          this.genericEnums.set(item.name, item);
          continue;
        }
        if (this.typeNameTaken(item.name)) {
          this.error(`type '${item.name}' is already defined`, item.nameSpan);
          continue;
        }
        this.ctx.defineEnum(item.name, item.nameSpan, []);
      }
    }

    // Pass 2: validate generic members now that every name is registered.
    for (const item of module.items) {
      if (item.kind === "StructDecl" && this.isGenericDecl(item.typeParams)) {
        this.validateTypeParamBounds(item.typeParamBounds, item.name);
        if (item.fields.length === 0) {
          this.warning(`struct '${item.name}' has no fields`, item.nameSpan);
        }
        for (const field of item.fields) {
          this.validateTypeExprInScope(field.type, item.typeParams!, `field '${field.name}' of struct '${item.name}'`);
        }
        this.requireParamsUsed(item.name, item.nameSpan, item.typeParams!, item.fields.map((f) => f.type), "field");
      } else if (item.kind === "EnumDecl" && this.isGenericDecl(item.typeParams)) {
        this.validateTypeParamBounds(item.typeParamBounds, item.name);
        if (item.variants.length === 0) {
          this.error(`enum '${item.name}' has no variants`, item.nameSpan);
        }
        const payloadTypes: TypeExpr[] = [];
        for (const variant of item.variants) {
          this.lintName(variant.name, variant.nameSpan, "member");
          for (const payload of variant.payload ?? []) {
            payloadTypes.push(payload);
            this.validateTypeExprInScope(payload, item.typeParams!, `payload of variant '${variant.name}' of enum '${item.name}'`);
          }
        }
        this.requireParamsUsed(item.name, item.nameSpan, item.typeParams!, payloadTypes, "variant payload");
      }
    }

    // Single-file mode (`compile(source)` without a resolver). An import is
    // parsed, but accepting it silently would let a program depend on a
    // module that does not exist. Multi-file programs never reach this: the
    // project driver consumes the imports before checking. The message names
    // the project path because imports ARE supported — by the project
    // driver, which this entry point does not run.
    for (const item of module.items) {
      if (item.kind === "ImportDecl") {
        this.error(
          "imports resolve in a multi-file project (a rho.toml naming the files) — a single-file program cannot resolve them; move the sources into a project or drop the import",
          item.span,
          "E0209",
        );
      }
    }
  }

  /** Whether a declaration carries type parameters (`[T, U]` after the name). */
  private isGenericDecl(typeParams?: string[]): boolean {
    return typeParams !== undefined && typeParams.length > 0;
  }

  /** Whether `name` is taken by a registered type or a generic template. */
  private typeNameTaken(name: string): boolean {
    return (
      this.ctx.lookup(name) !== undefined ||
      this.genericStructs.has(name) ||
      this.genericEnums.has(name)
    );
  }

  /**
   * The diagnostic for `Name[...]` where `Name` takes no type arguments. A
   * known non-generic struct/enum keeps the expression-position wording
   * ("struct 'S' is not generic and takes no type arguments"); a trait routes
   * through `notATypeName` (its 'dyn' guidance is the fix); anything else is
   * the plain unknown-type message, so a typo is never blamed on generics.
   */
  private notGenericOrUnknown(name: string, place: string): string {
    const known = this.ctx.lookup(name);
    if (known?.kind === "struct") {
      return `struct '${name}' is not generic and takes no type arguments`;
    }
    if (known?.kind === "enum") {
      return `enum '${name}' is not generic and takes no type arguments`;
    }
    return notATypeName(this.traits, name, place, this.typeNameCandidates());
  }

  /**
   * The declared type names a type-position did-you-mean may pick from:
   * every registered type plus the generic templates (a generic's bare name
   * is spelled exactly as it is declared). Error-path only.
   */
  private typeNameCandidates(): string[] {
    return [...this.ctx.typeNames(), ...this.genericStructs.keys(), ...this.genericEnums.keys()];
  }

  /**
   * The diagnostic for `Name.Variant` where `Name` is no enum. When the name
   * IS something the user declared, say what it is: "unknown enum 'id'" on a
   * function reads like a resolver bug instead of a wrong `.` use — and the
   * same holds for a struct or a trait, which the plain wording would call an
   * unknown enum. When the name is a `.` path whose head is a module of the
   * build (`vec.Wrong`), the module exists and the missing thing is the
   * segment after it, so the diagnostic names the module and what it lacks.
   * When the name matches a unit the host enumerated (the toolchain's std, a
   * project dependency) the diagnostic BECOMES the fix: the import spelling
   * is the primary message, the forgotten-import shape the survey measured as
   * the highest-frequency low-cost repair. An empty hint (two units answering
   * one name) is no hint; a name nothing offers keeps the plain unknown
   * wording, so a typo never gets a false suggestion.
   */
  private notAnEnumName(name: string, variant?: string): string {
    if (this.lookupLocal(name) !== undefined) {
      return `'${name}' is a variable, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    if (this.functions.has(name)) {
      return `'${name}' is a function, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    if (this.traits.has(name)) {
      return `'${name}' is a trait, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    if (this.ctx.lookup(name)?.kind === "struct") {
      return `'${name}' is a struct, not an enum: '.' names an enum's variants, like 'Result.Ok'`;
    }
    const moduleRow = this.moduleNotAnEnumRow(name, variant);
    if (moduleRow !== undefined) return moduleRow;
    const hint = this.moduleHints?.get(name);
    if (hint !== undefined && hint !== "") {
      return `unknown name '${name}' — ${hint} exists but is not imported; add 'import "${hint}";'`;
    }
    // A typo one edit from a declared enum earns the did-you-mean clause over
    // the enum names (declared and generic); nothing else matches, so a name
    // of some other kind keeps the plain wording.
    return `unknown enum '${name}'${this.didYouMean(name, [...this.ctx.enumNames(), ...this.genericEnums.keys()])}`;
  }

  /**
   * Whether any registered name answers under `${head}.`: the merged table
   * holds a module's items only when some file imported it, so a hit says the
   * head is a real module, not a typo. Error-path only — the scan walks the
   * name tables, nothing on the check's hot path consults it.
   */
  private isModuleHead(head: string): boolean {
    const prefix = `${head}.`;
    for (const name of this.ctx.typeNames()) if (name.startsWith(prefix)) return true;
    for (const name of this.functions.keys()) if (name.startsWith(prefix)) return true;
    for (const name of this.consts.keys()) if (name.startsWith(prefix)) return true;
    for (const name of this.traits.keys()) if (name.startsWith(prefix)) return true;
    for (const name of this.genericFns.keys()) if (name.startsWith(prefix)) return true;
    return false;
  }

  /** The registered names of one pool that answer under `${head}.`. */
  private namesUnder(head: string, pool: Iterable<string>): string[] {
    const prefix = `${head}.`;
    return [...pool].filter((name) => name.startsWith(prefix));
  }

  /**
   * The one enum under `${head}.` whose variants include `variant`, or
   * undefined when none (or more than one) does — the evidence must pick a
   * single carrier before the diagnostic names it.
   */
  private enumUnderCarryingVariant(head: string, variant: string): string | undefined {
    let hit: string | undefined;
    for (const name of this.namesUnder(head, this.ctx.enumNames())) {
      const t = this.ctx.lookup(name);
      if (t?.kind === "enum" && t.def.variants.some((v) => v.name === variant)) {
        if (hit !== undefined) return undefined;
        hit = name;
      }
    }
    return hit;
  }

  /**
   * The row for a `.` path whose head is a module of the build — the case
   * where the module is real and the missing thing is elsewhere. A qualified
   * enum path (`vec.Wrong` from `vec.Wrong.Red`) lacks the enum after the
   * module; a bare module name in an enum position (the pattern `vec.Red`,
   * which skipped the type level) is a module used as an enum. Undefined when
   * the head names no module, so a plain typo keeps the plain wording and the
   * forgotten-import hint keeps its turn.
   */
  private moduleNotAnEnumRow(name: string, variant?: string): string | undefined {
    const sep = name.indexOf(".");
    const head = sep === -1 ? name : name.slice(0, sep);
    if (!this.isModuleHead(head)) return undefined;
    if (sep !== -1) {
      const tail = name.slice(sep + 1);
      const enums = this.namesUnder(head, this.ctx.enumNames());
      return `module '${head}' has no enum '${tail}'${moduleSuggestionClause(head, tail, enums)}`;
    }
    // The path skipped the type level: name the enum that carries the
    // variant when exactly one does, else the shape to write.
    const carrier = variant !== undefined ? this.enumUnderCarryingVariant(head, variant) : undefined;
    if (carrier !== undefined) {
      return `'${head}' is a module, not an enum: the variant lives at '${carrier}.${variant}'`;
    }
    return `'${head}' is a module, not an enum: the path names the enum too — '${head}.Enum.Variant'`;
  }

  /**
   * Validate the name and type parameters of a generic declaration:
   * the name must not collide with another type (a generic whose name shadows
   * a built-in generic such as `Option` would hijack its syntax), and every
   * parameter must be a fresh name that is not itself a known type
   * (`struct P[i32]` is rejected).
   */
  private checkGenericDecl(name: string, nameSpan: Span, typeParams: string[]): boolean {
    if (this.typeNameTaken(name) || Checker.RESERVED_TYPE_NAMES.has(name)) {
      this.error(`type '${name}' is already defined`, nameSpan);
      return false;
    }
    const seen = new Set<string>();
    for (const param of typeParams) {
      if (seen.has(param)) {
        this.error(`duplicate type parameter '${param}'`, nameSpan, "E0207");
        return false;
      }
      if (Checker.RESERVED_TYPE_NAMES.has(param)) {
        this.error(
          `type parameter '${param}' shadows a known type name; choose another name`,
          nameSpan,
          "E0207",
        );
        return false;
      }
      seen.add(param);
    }
    return true;
  }

  /**
   * Declaration-time type check of a type expression inside a generic
   * declaration: every named type must be a known type, a built-in generic
   * with well-formed arguments, or one of the declaration's type parameters
   * (which never takes arguments of its own).
   */
  private validateTypeExprInScope(te: TypeExpr, params: string[], where: string): void {
    if (te.kind === "DynTypeExpr") {
      if (!this.traits.has(te.name)) {
        this.error(`unknown trait '${te.name}' in 'dyn ${te.name}' in ${where}`, te.span, "E0206");
      }
      return;
    }
    if (te.kind === "TupleTypeExpr") {
      for (const elem of te.elems) this.validateTypeExprInScope(elem, params, where);
      return;
    }
    if (te.kind !== "NamedType") return;
    if (te.name === "Self" && this.currentSelfType !== undefined) return;
    if (params.includes(te.name)) {
      if (te.typeArgs.length > 0) {
        this.error(`type parameter '${te.name}' cannot take type arguments`, te.span, "E0207");
      }
      return;
    }
    const builtinArity: Record<string, number> = {
      Option: 1, Result: 2, Weak: 1, Array: 1, Slice: 1, Map: 2, Set: 1,
    };
    if (te.typeArgs.length > 0) {
      // hasOwn guard: `te.name` is user source text, and a bare member
      // lookup would answer an inherited Object.prototype function for
      // names like `toString`, turning the "unknown type" path below into
      // a garbled arity diagnostic.
      const arity = Object.hasOwn(builtinArity, te.name) ? builtinArity[te.name] : undefined;
      const generic = this.genericStructs.has(te.name) || this.genericEnums.has(te.name);
      if (generic) {
        const decl = this.genericStructs.get(te.name) ?? this.genericEnums.get(te.name)!;
        if (te.typeArgs.length !== decl.typeParams!.length) {
          this.error(
            `type '${te.name}' expects ${decl.typeParams!.length} type argument(s), found ${te.typeArgs.length}`,
            te.span,
            "E0207",
          );
        }
      } else if (arity === undefined) {
        this.error(this.notGenericOrUnknown(te.name, ` in ${where}`), te.span);
      } else if (te.typeArgs.length !== arity) {
        this.error(
          `type '${te.name}' expects ${arity} type argument(s), found ${te.typeArgs.length}`,
          te.span,
          "E0207",
        );
      }
      for (const arg of te.typeArgs) {
        this.validateTypeExprInScope(arg, params, where);
      }
      return;
    }
    if (this.typeNameTaken(te.name) || this.ctx.primNames().has(te.name)) return;
    this.error(notATypeName(this.traits, te.name, ` in ${where}`, this.typeNameCandidates()), te.span);
  }

  /**
   * Every type parameter of a generic struct/enum must appear in at least one
   * field or variant payload type: otherwise no use site could ever determine
   * it (there is no way to write it explicitly in this release).
   */
  private requireParamsUsed(
    name: string,
    nameSpan: Span,
    params: string[],
    memberTypes: TypeExpr[],
    what: string,
  ): void {
    for (const param of params) {
      if (!memberTypes.some((te) => typeExprMentionsAny(te, [param]))) {
        this.error(
          `type parameter '${param}' does not appear in any ${what} type of '${name}', so it cannot be inferred; it must appear in at least one ${what} type`,
          nameSpan,
          "E0207",
        );
      }
    }
  }

  /**
   * Declaration-time check of a type parameter bound list: every named trait
   * must exist, and one parameter's list may not name the same trait twice.
   */
  private validateTypeParamBounds(bounds: TypeParamBound[] | undefined, declName: string): void {
    if (bounds === undefined) return;
    for (const bound of bounds) {
      const seen = new Set<string>();
      for (const trait of bound.traits) {
        if (!this.traits.has(trait.name)) {
          this.error(`unknown trait '${trait.name}' in the bound of type parameter '${bound.param}' of '${declName}'`, trait.nameSpan, "E0206");
          continue;
        }
        if (seen.has(trait.name)) {
          this.error(
            `duplicate trait '${trait.name}' in the bound of type parameter '${bound.param}' of '${declName}'`,
            trait.nameSpan,
            "E0206",
          );
          continue;
        }
        seen.add(trait.name);
      }
    }
  }

  /**
   * Whether a `trait` impl exists for `type`: the registry of concrete trait
   * impls, or a generic trait impl template of the type's base (`impl Shape
   * for Box[T]` satisfies `Shape` for every `Box[X]`).
   */
  private hasTraitImpl(trait: string, type: RhoType): boolean {
    // A trait object satisfies its own trait's bound: a `dyn Shape` value can
    // flow into any generic position bounded by `T: Shape` (dispatch stays
    // dynamic inside the instance body).
    if (type.kind === "dyn") return type.traitName === trait;
    if (this.traitImpls.get(trait)?.has(typeName(type))) return true;
    if (type.kind === "struct" || type.kind === "enum") {
      const base = type.def.genericBase;
      if (base !== undefined) {
        return this.genericTraitImpls.get(base)?.has(trait) ?? false;
      }
    }
    return false;
  }

  /**
   * Per-instantiation bound check: every concrete type argument bound to a
   * bounded type parameter must have an impl of each bounding trait. Called
   * with the fully inferred bindings of a generic call site and with the
   * arguments of a generic struct/enum instantiation.
   */
  private checkBoundsSatisfied(
    bounds: TypeParamBound[] | undefined,
    bindings: Map<string, RhoType>,
    span: Span,
    declName: string,
  ): void {
    if (bounds === undefined) return;
    for (const bound of bounds) {
      const concrete = bindings.get(bound.param);
      if (concrete === undefined || concrete.kind === "error") continue;
      for (const trait of bound.traits) {
        if (!this.traits.has(trait.name)) continue; // reported at declaration
        // A Show bound materializes the compiler-provided printer for a
        // printable concrete type on demand — the bound itself is a
        // reachability site (the same law a print site follows). The json
        // traits carry the same law: a `T: ToJson` / `T: FromJson` bound
        // materializes the compiler-provided impl for the concrete type,
        // after any user impl had its chance to register.
        if (trait.name === "Show") {
          this.ensureShowDefault(concrete, span);
        } else {
          const toJson = this.toJsonTraitInfo();
          if (toJson !== undefined && trait.name === toJson.name) {
            this.ensureToJsonDefault(concrete, span);
          } else {
            const fromJson = this.fromJsonTraitInfo();
            if (fromJson !== undefined && trait.name === fromJson.name) {
              this.ensureFromJsonDefault(concrete, span);
            }
          }
        }
        if (!this.hasTraitImpl(trait.name, concrete)) {
          this.error(
            `'${typeName(concrete)}' does not implement '${trait.name}' (bound of parameter '${bound.param}' in '${declName}')`,
            span,
            "E0206",
          );
        }
      }
    }
  }

  /**
   * Which of a declaration's parameters are declared with a bare type
   * parameter (`s: T`): parameter name -> the type parameter and its traits
   * (empty when the parameter carries no bound). A method call on such a
   * parameter must be provided by one of the parameter's bounds, so unbounded
   * ones are tracked too — with no traits, nothing can satisfy a method call.
   * Parameters of composite types (`p: Pair[T]`) are resolved per
   * instantiation instead and are not listed.
   */
  private bareParamBounds(
    params: { name: string; type: TypeExpr }[],
    typeParams: string[],
    bounds: TypeParamBound[] | undefined,
  ): Map<string, { typeParam: string; traits: string[] }> | undefined {
    const byParam = new Map<string, TypeParamBound>();
    for (const b of bounds ?? []) byParam.set(b.param, b);
    let out: Map<string, { typeParam: string; traits: string[] }> | undefined;
    for (const param of params) {
      if (param.type.kind !== "NamedType" || param.type.typeArgs.length > 0) continue;
      if (!typeParams.includes(param.type.name)) continue;
      out = out ?? new Map();
      const bound = byParam.get(param.type.name);
      if (bound === undefined) {
        out.set(param.name, { typeParam: param.type.name, traits: [] });
        continue;
      }
      out.set(param.name, {
        typeParam: bound.param,
        traits: bound.traits.filter((t) => this.traits.has(t.name)).map((t) => t.name),
      });
    }
    return out;
  }

  private resolveTypeExpr(typeExpr: TypeExpr): RhoType {
    if (typeExpr.kind === "UnitType") {
      return this.ctx.unit;
    }
    if (typeExpr.kind === "TupleTypeExpr") {
      const elems = typeExpr.elems.map((e) => this.resolveTypeExpr(e));
      if (elems.some((e) => e.kind === "error")) {
        return { kind: "error" };
      }
      // A tuple is a heap struct in every pass that follows, so its element
      // law is the struct-field law: V128 (never on the heap) is refused,
      // and a slice view cannot ride a field that outlives one scope (E0216).
      for (let i = 0; i < elems.length; i++) {
        if (!this.refuseHeapValue(elems[i]!, typeExpr.span, `tuple element ${i} (${typeName(elems[i]!)})`)) {
          return { kind: "error" };
        }
        if (!this.refuseSlicePlacement(elems[i]!, typeExpr.span, "struct field")) {
          return { kind: "error" };
        }
      }
      return this.ctx.tupleType(elems);
    }
    if (typeExpr.kind === "FnTypeExpr") {
      const params = typeExpr.params.map((p) => this.resolveTypeExpr(p));
      const ret = this.resolveTypeExpr(typeExpr.ret);
      if (params.some((p) => p.kind === "error") || ret.kind === "error") {
        return { kind: "error" };
      }
      // A fn value returning a slice would dangle (E0216): a returned view
      // outlives the owner the callee frame protected. A value struct (or a
      // fixed array) return is legal — the call_indirect ABI flattens the
      // group into one wasm result per member, like any rho function's.
      this.refuseSliceReturnType(ret, typeExpr.ret.span);
      return this.ctx.internFn(params, ret);
    }
    if (typeExpr.kind === "DynTypeExpr") {
      return this.resolveDynType(typeExpr);
    }
    if (typeExpr.kind === "ErrorType") {
      return { kind: "error" };
    }
    if (typeExpr.kind === "ArrayTypeExpr") {
      // The fixed-array type `[T; N]`: an inline, unboxed sequence of exactly
      // N elements. The parser guarantees a plain positive integer literal
      // for N; `[T; 0]` is refused here (an inline group of zero elements
      // has no layout to name). The element law is the value-struct
      // eligibility law extended: non-heap T only, checked at EVERY
      // resolution site — declarations, annotations, parameters, and every
      // generic instantiation re-resolves its field types through here.
      if (typeExpr.length === 0) {
        this.error(
          `'[T; 0]' is refused: a fixed array holds at least one element — a zero-length inline group has no layout and no element to copy; use 'Array[T]' (which starts empty) or declare at least one element`,
          typeExpr.span,
          "E0214",
        );
        return { kind: "error" };
      }
      const elem = this.resolveTypeExpr(typeExpr.elem);
      if (elem.kind === "error") return { kind: "error" };
      if (isHeap(elem)) {
        this.error(
          `'[${typeName(elem)}; ${typeExpr.length}]' is refused: a fixed array's element type must be non-heap — i32, i64, f32, f64, bool, byte, char, a value struct, or another fixed array — because the whole array is stored inline without a heap object; use 'Array[${typeName(elem)}]' for heap-typed elements`,
          typeExpr.span,
          "E0214",
        );
        return { kind: "error" };
      }
      if (isV128(elem)) {
        this.refuseHeapValue(elem, typeExpr.span, `'[${typeName(elem)}; ${typeExpr.length}]' elements`);
        return { kind: "error" };
      }
      return this.ctx.fixArrayType(elem, typeExpr.length);
    }
    if (typeExpr.name === "Self" && this.currentSelfType !== undefined) {
      return this.currentSelfType;
    }
    // A bare type parameter of the generic body currently being instantiated.
    if (typeExpr.typeArgs.length === 0 && this.typeBindings !== undefined) {
      const bound = this.typeBindings.get(typeExpr.name);
      if (bound !== undefined) return bound;
    }
    if (typeExpr.typeArgs.length > 0) {
      if (typeExpr.name === "Option") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Option' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        const inner = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (inner.kind === "error") return inner;
        // A non-heap group payload (a value struct, or an inline enum) is
        // welcome: an Option that qualifies for the inline layout carries it
        // as group words beside the tag, and a boxed one embeds the group's
        // members in the payload slot's span — the slot model is group-aware.
        // A SLICE still refuses (E0216): a view cannot ride a payload slot.
        if (!this.refuseSlicePlacement(inner, typeExpr.span, "enum payload")) {
          return { kind: "error" };
        }
        return this.ctx.getOrCreateOption(inner);
      }
      if (typeExpr.name === "Result") {
        if (typeExpr.typeArgs.length !== 2) {
          this.error(`type 'Result' expects 2 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        const okT = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        const errT = this.resolveTypeExpr(typeExpr.typeArgs[1]!);
        if (okT.kind === "error" || errT.kind === "error") return { kind: "error" };
        // The same group-aware slot law: a qualifying Result flattens its
        // non-heap payloads beside the tag; a boxed one embeds them in the
        // slots' spans. Slices refuse (E0216) as everywhere above.
        if (
          !this.refuseSlicePlacement(okT, typeExpr.typeArgs[0]!.span, "enum payload") ||
          !this.refuseSlicePlacement(errT, typeExpr.typeArgs[1]!.span, "enum payload")
        ) {
          return { kind: "error" };
        }
        return this.ctx.getOrCreateResult(okT, errT);
      }
      if (typeExpr.name === "Weak") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Weak' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        const inner = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (inner.kind === "error") return inner;
        // A value struct is refused with its own wording (E0214) — a weak
        // reference points at a heap object and an inline group is not one.
        if (!this.refuseValueStructPlacement(inner, typeExpr.span, "weak")) {
          return { kind: "error" };
        }
        if (!isHeap(inner)) {
          this.error(`Weak[T] requires a heap-allocated type, found '${typeName(inner)}'`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        return { kind: "weak", inner };
      }
      // The lowercase `weak[T]` spelling is retired: the weak-reference type
      // is the one builtin type that read lower-case, and the naming law
      // (spec/style.md) spells every type PascalCase. The error names the
      // one spelling that exists so a stale source fixes itself in one step.
      if (typeExpr.name === "weak") {
        const inner = typeExpr.typeArgs[0];
        const innerName = inner !== undefined && inner.kind === "NamedType" ? inner.name : "T";
        this.error(
          `unknown type 'weak' — the weak-reference type is spelled 'Weak[T]'; write 'Weak[${innerName}]'`,
          typeExpr.span,
          "E0207",
        );
        return { kind: "error" };
      }
      if (typeExpr.name === "Array") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Array' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        const elem = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (elem.kind === "error") return elem;
        if (!this.refuseHeapValue(elem, typeExpr.span, `Array[${typeName(elem)}] elements`)) return { kind: "error" };
        // A value struct (or fixed array — the anonymous value struct) element
        // RIDES an Array slot since the arrays went group-aware: the elements
        // store inline in the array's own buffer, one packed group per
        // element, no heap object and no RC word per element. The other
        // group kinds keep their refusals: a slice cannot ride a slot it
        // would outlive, an inline enum keeps its collection-element refusal.
        if (!this.refuseGroupArrayElem(elem, typeExpr.span, `Array[${typeName(elem)}] elements`)) return { kind: "error" };
        return { kind: "array", elem };
      }
      if (typeExpr.name === "Map") {
        if (typeExpr.typeArgs.length !== 2) {
          this.error(`type 'Map' expects 2 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        const key = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        const val = this.resolveTypeExpr(typeExpr.typeArgs[1]!);
        if (key.kind === "error" || val.kind === "error") return { kind: "error" };
        // The key side defers to the key-type law: a composite key boxes (a
        // value struct or an inline enum boxes into the equivalent tuple the
        // slot stores), so an accepted key skips the heap law — what the law
        // refuses (a float member, a user impl Eq) still refuses, at the
        // keyRefusal check below, with its own reason. The VALUE side keeps
        // the unconditional heap law.
        const keyTypeOk = this.keyRefusal(key, new Set<string>(), typeExpr.span) === undefined;
        if (!keyTypeOk && !this.refuseHeapValue(key, typeExpr.span, `Map[${typeName(key)}, ${typeName(val)}] keys`)) return { kind: "error" };
        if (!this.refuseHeapValue(val, typeExpr.span, `Map[${typeName(key)}, ${typeName(val)}] values`)) return { kind: "error" };
        // A value struct MAY key a table (every operation boxes the group into
        // the equivalent tuple the slot stores), but it still cannot ride an
        // Array slot — the law the VALUE side keeps here.
        if (!this.refuseValueStructPlacement(val, typeExpr.span, "collection element")) return { kind: "error" };
        if (!this.checkHashable(key, "Map keys", typeExpr.span)) return { kind: "error" };
        return { kind: "map", key, val };
      }
      if (typeExpr.name === "Set") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Set' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        const elem = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (elem.kind === "error") return elem;
        // The element IS the key: the same deferral — an accepted composite
        // element boxes, the heap law only answers what the key-type law
        // rejects.
        const elemKeyOk = this.keyRefusal(elem, new Set<string>(), typeExpr.span) === undefined;
        if (!elemKeyOk && !this.refuseHeapValue(elem, typeExpr.span, `Set[${typeName(elem)}] elements`)) return { kind: "error" };
        if (!this.checkHashable(elem, "Set elements", typeExpr.span)) return { kind: "error" };
        return { kind: "set", elem };
      }
      if (typeExpr.name === "Slice") {
        if (typeExpr.typeArgs.length !== 1) {
          this.error(`type 'Slice' expects 1 type argument(s), found ${typeExpr.typeArgs.length}`, typeExpr.span, "E0207");
          return { kind: "error" };
        }
        const elem = this.resolveTypeExpr(typeExpr.typeArgs[0]!);
        if (elem.kind === "error") return elem;
        // The view's element law mirrors Array[T]'s exactly — the slice
        // exists only over an `Array[elem]` (or `Bytes` at `Slice[byte]`), so
        // every element an Array[T] cannot hold is refused here too, with
        // the array's own wording. One extra row: a slice of slices has no
        // creator (an Array[Slice[T]] is refused above), so E0216 names it.
        if (!this.refuseHeapValue(elem, typeExpr.span, `Slice[${typeName(elem)}] elements`)) return { kind: "error" };
        // The slice-element row fires first: Slice[Slice[...]] names its own
        // law (no creator) before the shared collection-element dispatch.
        if (!this.refuseSlicePlacement(elem, typeExpr.span, "slice element")) return { kind: "error" };
        // The view's element law mirrors Array[T]'s: value structs ride the
        // view too (the reads copy member-wise out of the owner's buffer),
        // slices and inline enums keep their refusals.
        if (!this.refuseGroupArrayElem(elem, typeExpr.span, `Slice[${typeName(elem)}] elements`)) return { kind: "error" };
        return this.ctx.sliceType(elem);
      }
      // A use site of a user-generic type: instantiate it (cached).
      const genericDecl = this.genericStructs.get(typeExpr.name) ?? this.genericEnums.get(typeExpr.name);
      if (genericDecl !== undefined) {
        if (typeExpr.typeArgs.length !== genericDecl.typeParams!.length) {
          this.error(
            `type '${genericDecl.name}' expects ${genericDecl.typeParams!.length} type argument(s), found ${typeExpr.typeArgs.length}`,
            typeExpr.span,
            "E0207",
          );
          return { kind: "error" };
        }
        const args = typeExpr.typeArgs.map((te) => this.resolveTypeExpr(te));
        if (args.some((a) => a.kind === "error")) return { kind: "error" };
        return this.instantiateUserType(genericDecl, args, typeExpr.span);
      }
      this.error(this.notGenericOrUnknown(typeExpr.name, ""), typeExpr.span);
      return { kind: "error" };
    }
    // A bare use of a user-generic type: usable only with explicit arguments.
    const genericDecl = this.genericStructs.get(typeExpr.name) ?? this.genericEnums.get(typeExpr.name);
    if (genericDecl !== undefined) {
      this.error(
        `generic type '${genericDecl.name}' requires type arguments; write '${genericDecl.name}[${genericDecl.typeParams!.join(", ")}]' with concrete types`,
        typeExpr.span,
        "E0207",
      );
      return { kind: "error" };
    }
    const found = this.ctx.lookup(typeExpr.name);
    if (found === undefined) {
      this.error(this.notATypeNameRow(typeExpr.name), typeExpr.span);
      return { kind: "error" };
    }
    return found;
  }

  /**
   * The diagnostic for a written type that names no type. A `.` path whose
   * head is a module of the build (`vec.Point`) keeps the module out of the
   * blame — the module is real, and the missing thing is the segment after it
   * (`module 'vec' has no type 'Point'`, with the did-you-mean over that
   * module's own types) or the tail is a function or constant where a type
   * was written. A bare module name in a type position says what the name is.
   * A trait keeps its exact-name answer, and a head that names no module
   * keeps the plain wording — a typo earns no module story.
   */
  private notATypeNameRow(name: string): string {
    if (this.traits.has(name)) {
      return notATypeName(this.traits, name, "", this.typeNameCandidates());
    }
    const sep = name.indexOf(".");
    const head = sep === -1 ? name : name.slice(0, sep);
    if (this.isModuleHead(head)) {
      if (sep === -1) return `'${name}' is a module, not a type`;
      if (this.functions.has(name)) return `'${name}' is a function, not a type`;
      if (this.consts.has(name)) return `'${name}' is a constant, not a type`;
      const tail = name.slice(sep + 1);
      const types = this.namesUnder(head, this.ctx.typeNames());
      return `module '${head}' has no type '${tail}'${moduleSuggestionClause(head, tail, types)}`;
    }
    return notATypeName(this.traits, name, "", this.typeNameCandidates());
  }

  /**
   * The diagnostic for a struct literal or struct pattern that names no
   * struct. The same law the enum and type rows speak: a name that IS
   * something declared says what it is (an enum built like a struct, a module
   * used where a struct was written), and a `.` path through a module of the
   * build blames the segment after the module — `module 'vec' has no struct
   * 'Wrong'` — with the did-you-mean over that module's own structs. A name
   * nothing answers for keeps the plain unknown-struct wording.
   */
  private notAStructNameRow(name: string): string {
    if (this.ctx.lookup(name)?.kind === "enum") {
      return `'${name}' is an enum, not a struct`;
    }
    const sep = name.indexOf(".");
    const head = sep === -1 ? name : name.slice(0, sep);
    if (this.isModuleHead(head)) {
      if (sep === -1) return `'${name}' is a module, not a struct`;
      const tail = name.slice(sep + 1);
      const structs = this.namesUnder(head, this.ctx.structNames());
      return `module '${head}' has no struct '${tail}'${moduleSuggestionClause(head, tail, structs)}`;
    }
    return `unknown struct '${name}'${this.didYouMean(name, [...this.ctx.structNames(), ...this.genericStructs.keys()])}`;
  }

  /**
   * Resolve a written `dyn Trait` type. The name must be a declared trait
   * (module qualification was already rewritten into the registered name),
   * and the trait must have a trait-object form: signatures naming `Self`
   * (`canBeTraitObject`) cannot fill a flat vtable, and without this guard
   * the Self in such a signature later resolves outside any impl — the
   * misleading `unknown type 'Self'` at the declaration. Returns the
   * interned `DynType`.
   */
  private resolveDynType(typeExpr: DynTypeExpr): RhoType {
    const traitDecl = this.traits.get(typeExpr.name);
    if (traitDecl === undefined) {
      this.error(`unknown trait '${typeExpr.name}' in 'dyn ${typeExpr.name}'`, typeExpr.span, "E0206");
      return { kind: "error" };
    }
    if (!canBeTraitObject(traitDecl)) {
      const why = OPERATOR_TRAIT_NAMES.has(typeExpr.name)
        ? `the operator traits declare their methods over 'Self', which only the implementing type resolves`
        : `a method signature names 'Self', which only the implementing type resolves`;
      this.error(
        `'dyn ${typeExpr.name}' has no trait-object form: ${why}; bound a type parameter with '[T: ${typeExpr.name}]' instead — 'dyn' is for traits whose signatures stay concrete`,
        typeExpr.span,
        "E0206",
      );
      return { kind: "error" };
    }
    // A trait with a `mut self` requirement has no trait-object form either:
    // the dyn vtable forwards the payload by value, so there is no borrowed
    // slot for a mutating dispatch to honor — the same carrier law the impl
    // surface refuses (E0218). Drop is the one such trait today, and its
    // hook needs no dispatch anyway: it runs when the payload's reference
    // count reaches zero, boxed or not.
    const mutReq = traitDecl.methods.find((m) => m.params[0]?.mutSelf === true);
    if (mutReq !== undefined) {
      this.error(
        `'dyn ${typeExpr.name}' has no trait-object form: the '${mutReq.name}' requirement spells 'mut self', and the dyn vtable forwards the payload by value — no borrowed slot exists for the dispatch to honor${
          typeExpr.name === "Drop"
            ? "; the drop hook needs no dispatch anyway: it runs when a value's reference count reaches zero, boxed or not"
            : ""
        }`,
        typeExpr.span,
        "E0206",
      );
      return { kind: "error" };
    }
    return this.ctx.internDyn(typeExpr.name);
  }

  /**
   * Map keys and Set elements must be KEY types: the primitive leaves
   * (string, i32, i64, byte, char, bool), `Bytes` (content-hashed like
   * strings), or a composite — a tuple, a struct (`value struct` included) or
   * an enum whose every member is itself a key type (`Option` and `Result`
   * included). The table stores a deep copy of a composite key and the
   * compiler synthesizes the hash, the equality and the copy walks for it
   * (see `ensureKeyHelpers`), so anything without such a walk is refused up
   * front, each with its reason: a float member (a float's bit pattern is not
   * its value), a user `impl Eq` (the impl's equality and the field-walk hash
   * could disagree), a self-referential shape (no bounded walk), `dyn`,
   * closures, `Array`/`Map`/`Set`, `Weak`, `Slice`, `V128` and `unit`.
   */
  private checkHashable(t: RhoType, what: "Map keys" | "Set elements", span: Span): boolean {
    const why = this.keyRefusal(t, new Set<string>(), span);
    if (why === undefined) {
      this.ensureKeyHelpers(t);
      return true;
    }
    this.error(`${what}: ${why}`, span, "E0207");
    return false;
  }

  /**
   * Why `t` cannot key a hash table, or undefined when it can. The `visiting`
   * set holds the composite names already being decided on this walk: a shape
   * that reaches one of them again has no bounded hash walk (a `struct Node {
   * next: Option<Node> }` key could cycle forever), so it is refused with its
   * own reason rather than left to hang at runtime.
   */
  private keyRefusal(t: RhoType, visiting: Set<string>, span: Span): string | undefined {
    if (t.kind === "error") return undefined; // poison: suppress cascading diagnostics
    if (t.kind === "bytes") {
      // Bytes hash and compare by content, exactly like string keys.
      return undefined;
    }
    if (t.kind === "prim") {
      if (
        t.name === "string" ||
        t.name === "i32" ||
        t.name === "i64" ||
        t.name === "byte" ||
        t.name === "u32" ||
        t.name === "u64" ||
        t.name === "u16" ||
        t.name === "i8" ||
        t.name === "i16" ||
        t.name === "char" ||
        t.name === "bool"
      ) {
        return undefined;
      }
      if (t.name === "f32" || t.name === "f64") {
        return `'${t.name}' cannot be hashed — a float's bit pattern is not its value (0.0 and -0.0 compare equal, NaN is not even equal to itself)`;
      }
      return `'${typeName(t)}' cannot be hashed`;
    }
    if (t.kind === "array" || t.kind === "map" || t.kind === "set") {
      return `'${typeName(t)}' cannot be hashed — a collection is not a fixed-size key (its elements change under the table)`;
    }
    if (t.kind === "weak") {
      return `'${typeName(t)}' cannot be hashed — a weak reference can die while the entry lives`;
    }
    if (t.kind === "fn") {
      return `'${typeName(t)}' cannot be hashed — a closure has no value identity`;
    }
    if (t.kind === "dyn") {
      return `'${typeName(t)}' cannot be hashed — a trait object's equality lives behind its vtable, where the field walk cannot reach`;
    }
    if (t.kind === "struct" && isSlice(t)) {
      return `'${typeName(t)}' cannot be hashed — a slice borrows its owner instead of owning its bytes`;
    }
    if (t.kind === "struct" || t.kind === "enum") {
      const tName = typeName(t);
      // The user-Eq wall: a type with `impl Eq` compares by the impl, while
      // the table would hash it by the field walk — the two could disagree
      // (hash-equal fields, impl-unequal values), so the type is not a key.
      if (this.resolveOperatorImpl(t, "==", span) !== undefined) {
        return `'${tName}' cannot be hashed — it carries a user 'impl Eq', so the table's field-walk hash and the impl's equality could disagree`;
      }
      if (visiting.has(tName)) {
        return `'${tName}' cannot be hashed — the type reaches itself through its members, so the hash walk has no bound`;
      }
      visiting.add(tName);
      let ok = true;
      let reason: string | undefined;
      const walk = (member: RhoType): void => {
        if (!ok) return;
        const why = this.keyRefusal(member, visiting, span);
        if (why !== undefined) {
          ok = false;
          reason = why;
        }
      };
      if (t.kind === "struct") {
        for (const f of t.def.fields) walk(f.type);
      } else {
        for (const v of t.def.variants) for (const p of v.payloads) walk(p);
      }
      visiting.delete(tName);
      if (ok) return undefined;
      // The walk stops at the first offending member, so the message names
      // the exact spot the fix goes to.
      return `'${tName}' cannot be hashed — not every member is a key type${reason !== undefined ? ` (${reason})` : ""}`;
    }
    return `'${typeName(t)}' cannot be hashed`;
  }

  /**
   * The V128 placement refusal: SIMD vectors are pure values (like f64) that
   * never live on the heap and never ride a pointer, so every construct that
   * would box, embed, or point at one is a loud type error rather than a
   * miscompile. `what` names the refused placement for the message. The
   * allowed carriers are exactly: locals, rho function parameters and
   * returns (including closure bodies' parameters), and the wasm operand
   * stack between them.
   */
  private refuseHeapValue(t: RhoType, span: Span, what: string): boolean {
    if (isV128(t)) {
      this.error(
        `${what} cannot hold V128: the SIMD vector is a pure value type that never lives on the heap or behind a pointer — keep it in a local, a parameter, or a return`,
        span,
        "E0207",
      );
      return false;
    }
    return true;
  }

  /**
   * The E0214 refusal set: the placements a `value struct` cannot travel to.
   * A value struct is an inline group of wasm locals — one per scalar member
   * — so every carrier that would box it or embed it in an RC-managed slot is
   * refused here, each diagnostic naming its carrier and the workaround.
   * Function returns are not carriers: the multi-value wasm ABI flattens a
   * group result into one wasm value per member (see `flattenWasmResults`),
   * so functions, methods and closures answer value structs at zero RC cost;
   * only the export/extern boundaries still refuse (a group cannot cross the
   * host ABI). The slice's allowed placements (locals, `let mut` field
   * writes, inline fields of containing objects, rho function parameters,
   * method receivers) never call this — and the slice's REFUSED placements
   * still include the function return (E0216, the phase-2 lifetime law),
   * which routes through `refuseSliceReturnType` at the paired call sites.
   * Public because the export/extern boundary diagnostics are module-level
   * functions that receive the checker.
   */
  refuseValueStructPlacement(t: RhoType, span: Span, carrier: ValueStructCarrier): boolean {
    // A slice is a value struct only in REPRESENTATION (the anonymous
    // three-word group); in LAW it is the view family, so its refusal speaks
    // E0216's own wording through the same call sites — the carriers' laws
    // are the same (nothing that boxes or embeds a group can hold a view
    // either), only the code, the message and the allowed placements differ.
    if (isSlice(t)) return this.refuseSlicePlacement(t, span, carrier);
    // An inline enum is a group too; its refusal set is the same shape (the
    // carriers that would box it or embed it in an RC-managed slot), with its
    // own code and wording — checked here so both group kinds refuse through
    // every shared call site in one hop.
    if (isInlineEnum(t)) return this.refuseInlineEnumPlacement(t, span, carrier);
    if (!isValueStruct(t)) return true;
    // A value struct RIDES an enum payload slot since the slot model went
    // group-aware: a qualifying enum flattens the struct's members beside
    // the tag, a boxed one embeds them in the slot's span (the old
    // single-word-slot refusal is gone). The other carriers keep their
    // refusals below.
    if (carrier === "enum payload") return true;
    const name = typeName(t);
    const noun = inlineGroupNoun(t);
    const inline = `${noun} is an inline group of wasm locals`;
    const forArray = isFixArray(t);
    const messages: Record<ValueStructCarrier, string> = {
      "closure capture":
        `cannot capture a '${name}' value in a closure: ${inline} that never lives on the heap, so the closure object has nowhere to store it — pass the value as a closure parameter instead`,
      "dyn box":
        `cannot box '${name}' into a trait object: ${inline} and a dyn box stores one reference — box a plain struct instead`,
      "collection element": forArray
        ? `collections cannot hold '${name}': ${inline} and collection slots are reference-sized words — store the array's 'toArray()' copy instead, or a plain struct`
        : `collections cannot hold '${name}': ${inline} and collection slots are reference-sized words — use a plain struct, or store the fields separately`,
      "enum payload":
        `enum variants cannot carry '${name}': ${inline} and payload slots live inside a heap object's tagged layout — give the variant a plain-struct payload instead`,
      weak: `Weak[${name}] is refused: a weak reference points at a heap object and ${inline} — there is nothing to point at; Weak[T] takes heap-typed T`,
      "export boundary":
        `exported functions cannot take or return '${name}': ${inline} and the host ABI carries single values and heap pointers — export a plain struct, or flatten the ${forArray ? "elements" : "fields"} into scalar parameters`,
      "extern boundary":
        `externs cannot take or return '${name}': ${inline} and an imported host function receives single values — flatten the ${forArray ? "elements" : "fields"} into scalar parameters instead`,
    };
    this.error(messages[carrier], span, "E0214");
    return false;
  }

  /**
   * The collection element law for the GROUP-AWARE arrays: a value struct or
   * fixed array element rides an `Array[T]` (and the `Slice[T]` view over it)
   * INLINE — one packed group per element in the array's own buffer, no heap
   * object and no RC word per element. The other group kinds keep the
   * collection-element refusal: a slice cannot ride a slot it would outlive
   * (its owner word names an array that may die first), and an inline enum
   * keeps its own refusal. Heap-typed elements and tuples take the pointer
   * families as before. Returns true when the element may ride the slot.
   */
  refuseGroupArrayElem(t: RhoType, span: Span, what: string): boolean {
    if (isSlice(t)) return this.refuseSlicePlacement(t, span, "collection element");
    if (isInlineEnum(t)) return this.refuseInlineEnumPlacement(t, span, "collection element");
    return true;
  }

  /**
   * The E0223 refusal set: the placements an INLINE enum cannot travel to.
   * An inline enum is a group of scalar wasm locals — a tag word plus payload
   * words — so every carrier that would box it or embed it in an RC-managed
   * slot is refused here, each diagnostic naming the carrier and the boxing
   * alternative. The allowed placements — locals, parameters, returns (the
   * multi-value ABI flattens the group), heap-struct fields (embedded words),
   * enum payloads (a boxed enum's slots embed the group member-wise), tuples,
   * fixed arrays and value structs — never call this. Function returns are
   * not carriers, exactly like the value-struct law above. The boundary
   * checks reach this through `refuseValueStructPlacement`'s shared dispatch.
   */
  refuseInlineEnumPlacement(t: RhoType, span: Span, carrier: ValueStructCarrier): boolean {
    if (!isInlineEnum(t)) return true;
    const name = typeName(t);
    const inline = `an inline enum is a group of scalar locals (a tag word plus payload words) that never lives on the heap`;
    switch (carrier) {
      case "closure capture":
        this.error(
          `cannot capture a '${name}' value in a closure: ${inline}, and the closure environment stores reference-sized slots — pass the value as a closure parameter instead, or hold it in a plain struct and capture that`,
          span,
          "E0223",
        );
        return false;
      case "dyn box":
        this.error(
          `cannot box '${name}' into a trait object: ${inline} and a dyn box stores one reference — box a plain struct instead`,
          span,
          "E0223",
        );
        return false;
      case "collection element":
        this.error(
          `collections cannot hold '${name}': ${inline} and collection slots are reference-sized words — store a plain struct that holds the value instead ('Array[BoxedOpt]' over 'struct BoxedOpt { v: ${name} }')`,
          span,
          "E0223",
        );
        return false;
      case "enum payload":
        // Allowed: a boxed enum's payload slots embed a non-heap group
        // member-wise (the layout lays the words into the slot's span), and
        // an enum whose payloads are all inline usually qualifies inline
        // itself. Nothing to refuse.
        return true;
      case "weak":
        // Reached only through the shared dispatch; the weak[T] type check's
        // own `isHeap` refusal (E0207) is the message that fits.
        return true;
      case "export boundary":
        this.error(
          `exported functions cannot take or return '${name}': ${inline} and the host ABI carries single values and heap pointers — export a plain struct holding the value, or flatten the variants into scalar parameters`,
          span,
          "E0223",
        );
        return false;
      case "extern boundary":
        this.error(
          `externs cannot take or return '${name}': ${inline} and an imported host function receives single values — pass the pieces as scalar parameters instead`,
          span,
          "E0223",
        );
        return false;
    }
  }

  /**
   * The E0216 refusal set: the laws a slice view cannot satisfy. A slice is
   * a borrowing three-i32 view — (owner, start, len) — that never lives on
   * the heap and holds no reference of its own, so every carrier that would
   * box it, embed it in an RC-managed slot, hand it across a single-value
   * ABI, or let it outlive the owner whose scope protects it is refused
   * here, each diagnostic naming the law and the workaround. The allowed
   * placements — locals (including deferred and `let mut` bindings), rho
   * function parameters (the caller's owner outlives the call by
   * construction), re-slices, element access and `for v in s` — never call
   * this. The function RETURN is legal under the phase-2 law (a view
   * returned over one of the returning function's parameters, enforced at
   * the body's `return` statements and tail by `enforceSliceReturnLaw`),
   * so the signature positions that still refuse here are the ones with no
   * parameter discipline: closures (the env object outlives scopes), fn
   * values, trait requirements and their impls, the contract methods
   * (From/FromJson), and the export/extern boundaries.
   */
  refuseSlicePlacement(t: RhoType, span: Span, carrier: SliceCarrier): boolean {
    if (!isSlice(t)) return true;
    const name = typeName(t);
    const view = `a slice is a borrowing three-i32 view that never lives on the heap`;
    const law = `a returned view is legal only when its root owner is a PARAMETER of the returning function — the caller's argument owns the region, and this spelling has no such owner law`;
    const messages: Record<SliceCarrier, string> = {
      "function return":
        `cannot return '${name}': ${view} and a function result outlives the callee's frame — ${law}; return the array and slice at the call site, or take the region as a parameter and return a view of it`,
      "trait method":
        `cannot return '${name}' from a trait method: ${view} and a view returned across a trait boundary dispatches through the dyn vtable, whose indirect call carries no borrow marks — the dispatch could not tell the caller which argument's region the view borrows, so the caller's move/drop law could not be derived (a value-struct or owning return crosses the vtable fine; a borrowing view cannot); dispatch statically through a generic bound ('fn f[T: Trait](...) -> ${name}', whose monomorphized call sites the slice-return law checks), or return the owning array and slice at the call site`,
      "closure capture":
        `cannot capture a '${name}' value in a closure: ${view} and the closure object may outlive the owner's scope, so the captured view would dangle; slice inside the closure, or pass the view as a closure parameter`,
      "dyn box":
        `cannot box '${name}' into a trait object: ${view} and a dyn box stores one reference that outlives any single scope — box a plain struct instead`,
      "collection element":
        `collections cannot hold '${name}': ${view} and collection slots are reference-sized words that outlive one scope — store the owner array and slice it where it is used`,
      "enum payload":
        `enum variants cannot carry '${name}': ${view} and payload slots live inside a heap object's tagged layout that outlives one scope — give the variant a plain-struct payload instead`,
      weak: `Weak[${name}] is refused: a weak reference points at a heap object and ${view} — there is nothing to point at; Weak[T] takes heap-typed T`,
      "struct field":
        `struct fields cannot hold '${name}': ${view} and a field lives as long as its containing object, which no one scope protects — store the owner array in the field and slice it where it is used`,
      "slice element":
        `Slice[${name}] is refused: a slice's elements are the owner array's elements, and an Array of slices cannot exist (E0216, the collection-element law) — so this slice type has no creator; slice to the element's own depth instead`,
      "export boundary":
        `exported functions cannot take or return '${name}': ${view} and the host ABI carries single values and heap pointers — export the array, or flatten the bounds into scalar parameters`,
      "extern boundary":
        `externs cannot take or return '${name}': ${view} and an imported host function receives single values — pass the bounds as scalar parameters instead`,
      construction: `a slice has no literal or constructor: ${view} built by slicing — write 'xs[start..end]' over an Array[T]/Bytes binding`,
    };
    this.error(messages[carrier], span, "E0216");
    return false;
  }

  /**
   * The signature positions that keep the slice-return refusal (E0216): the
   * spellings with no parameter discipline — fn values, closures, trait
   * requirements and their impl methods, the From/FromJson contract
   * methods. The phase-2 law opened the ordinary fn and inherent-method
   * signatures (their bodies enforce the parameter law at every `return`
   * and the body tail); these positions never run that law, so they refuse
   * at the signature. A `traitName` names the trait-method surface, whose
   * voice states the dispatch law: the dyn vtable's indirect call carries no
   * borrow marks, so a returned view's caller-side move/drop law could not
   * be derived — the honest refusal until an ABI ever carries the marks
   * through the table (the owning and flat value returns cross it fine).
   */
  private refuseSliceReturnType(t: RhoType, span: Span, traitName?: string): void {
    if (isSlice(t)) this.refuseSlicePlacement(t, span, traitName !== undefined ? "trait method" : "function return");
  }

  /**
   * The owner information of a slice-valued expression — the resolver the
   * whole phase-2 law shares. A slice expr reads its recorded root (direct
   * and field-path views set it; re-slices inherit), a slice-typed binding
   * reads its own inherited pair, a slice-valued call result reads the
   * call's recorded scope, and an `if` value resolves BOTH arms (the roots
   * unite; the scope is the more restrictive). Undefined means the chain's
   * owner is unknown — the shape the return law refuses ("cannot prove the
   * view's root owner").
   */
  private sliceViewInfo(expr: Expr): { scope: number; roots: LocalVar[] } | undefined {
    if (expr.kind === "SliceExpr") {
      const scope = this.sliceOwnerScopes.get(expr);
      if (scope === undefined) return undefined;
      const root = this.sliceRootOwners.get(expr);
      return { scope, roots: root !== undefined ? [root] : [] };
    }
    if (expr.kind === "IdentExpr") {
      const local = this.lookupLocal(expr.name);
      if (local === undefined || !isSlice(local.type)) return undefined;
      return {
        scope: local.sliceOwnerScope ?? local.scopeIndex,
        roots: local.sliceRootOwner !== undefined ? [local.sliceRootOwner] : [],
      };
    }
    if (expr.kind === "CallExpr") {
      const info = this.sliceCallInfos.get(expr);
      if (info === undefined) return undefined;
      return { scope: info.scope, roots: info.roots };
    }
    if (expr.kind === "IfExpr" && expr.letPattern === undefined) {
      const thenTail = expr.thenBranch.tail;
      if (thenTail === undefined) return undefined;
      const a = this.sliceViewInfo(thenTail);
      if (a === undefined) return undefined;
      // The else arm is a block OR a chained `else if` — recurse into the
      // chain the same way.
      const b =
        expr.elseBranch === undefined
          ? undefined
          : expr.elseBranch.kind === "IfExpr"
            ? this.sliceViewInfo(expr.elseBranch)
            : expr.elseBranch.tail !== undefined
              ? this.sliceViewInfo(expr.elseBranch.tail)
              : undefined;
      if (b === undefined) return undefined;
      const roots = [...a.roots];
      for (const r of b.roots) if (!roots.includes(r)) roots.push(r);
      return { scope: Math.max(a.scope, b.scope), roots };
    }
    return undefined;
  }

  /**
   * The phase-2 slice-return law, at one return site (`return e;` or the
   * function body's tail): the slice value leaving the function must root
   * at one of the returning function's PARAMETERS. The view chain's root
   * owner (resolved through `sliceViewInfo` — direct views, field-path
   * views rooted at a parameter, re-slice chains, slice-typed bindings and
   * slice-valued calls all carry their root) must be a parameter of THIS
   * function: the caller's argument owns the region, so the view lives as
   * long as that argument's scope back at the call site. A view over a
   * LOCAL refuses — the local's frame ends at return and the view would
   * dangle (E0216, the message stating the parameter law). An unresolvable
   * chain refuses too: the checker names what it could not prove.
   *
   * Every legal site registers its root-owner parameter indices into
   * `fnCtx.sliceReturn.ownerParams`, which lands on the signature
   * (`sliceReturnOwnerParams`) when the body check ends — the call sites'
   * owner-scope and freeze law reads it there.
   */
  private enforceSliceReturnLaw(value: Expr, span: Span): void {
    const ctx = this.fnCtx?.sliceReturn;
    if (ctx === undefined) return;
    const name = typeName(this.fnCtx!.sig.returnType);
    const info = this.sliceViewInfo(value);
    if (info === undefined || info.roots.length === 0) {
      this.error(
        `cannot return '${name}' from here: the checker cannot prove the view's root owner — a returned view is legal only over one of this function's PARAMETERS (the caller's argument owns the region); take the region as a parameter and return a view of it`,
        span,
        "E0216",
      );
      return;
    }
    const locals = info.roots.filter((r) => !r.isParameter);
    if (locals.length > 0) {
      const who = locals.map((r) => `'${this.nameOfLocal(r)}'`).join(", ");
      this.error(
        `cannot return '${name}' over the local ${who}: the binding lives in this function's own frame, and its scope ends at return — the view would dangle. The parameter law: a function may return a view only when the view's root owner is one of its PARAMETERS, whose caller argument owns the region; take the region as a parameter and slice it here`,
        span,
        "E0216",
      );
      return;
    }
    for (const root of info.roots) {
      const idx = ctx.paramIndexById.get(root.id);
      if (idx !== undefined) ctx.ownerParams.add(idx);
    }
  }

  /**
   * The caller's half of the phase-2 slice-return law, at one call whose
   * result is a slice value. The returned view roots at the callee's
   * owner parameters (`sig.sliceReturnOwnerParams`; a body still unchecked
   * — an impl body calling a free function the body pass has not reached, or
   * an instance calling one drained later; impl-method bodies check before
   * free-function bodies precisely so the common method call from a free
   * body reads the exact set — falls back to every owner-CAPABLE parameter:
   * heap- or slice-typed, the only shapes a view can root at. The fallback
   * is the sound over-approximation — it freezes strictly more bindings
   * than the exact set, so it only refuses more). For each owner argument
   * the law:
   *
   * - reads its owner scope — a named `Array`/`Bytes`/struct binding gives
   *   its binding scope, a slice-typed binding or view expression gives its
   *   inherited root scope — and FREEZES the owner binding the way a direct
   *   view's move law does: the binding is silenced against every mutating
   *   or moving use while the view lives (`push`, `set`, reassignment, a
   *   second root view, handing the value to a call — the same refusal a
   *   `xs[a..b]` view's move produces), because growth or replacement could
   *   reallocate the region under the view. Observing reads stay legal,
   *   exactly like the direct view's root. One owner binding yields one
   *   root view: a second call rooting at the same binding refuses there —
   *   re-slice the view instead. A slice-typed argument freezes nothing:
   *   its root was frozen when the root view was created, and slice values
   *   are three scalar words, freely copied.
   * - a TEMPORARY argument (a call result, a literal, an index read)
   *   refuses outright (E0216): the region a temporary owns is dropped when
   *   the call returns — the RC pass releases a temp at its last mention,
   *   which is this call — so the returned view would dangle before the
   *   statement even ends. The cure is the owning snapshot: `let xs =
   *   mk();` and then `row(xs, 0)`, whose view lives as long as `xs`'s
   *   scope.
   *
   * The combined owner scope — the MOST restrictive of the owner arguments'
   * scopes — lands on the call expression, so the outlives law's one
   * comparison governs every later binding of the result exactly as it
   * governs a direct view. The owner arguments' own roots ride along on the
   * call expression, so a return site handing the call result onward
   * (`return row(xs, w, i)`) resolves the same parameter law one frame up.
   * `displayName` lets a generic call site spell the written name instead
   * of the mangled instance the diagnostic would otherwise quote.
   */
  private recordSliceCallResult(expr: CallExpr, sig: FnSignature, allArgs: Expr[], displayName?: string): void {
    if (!isSlice(sig.returnType)) return;
    const ownerIdxs = sig.sliceReturnOwnerParams;
    const fallback = ownerIdxs === undefined;
    let scope = 0;
    let sawOwner = false;
    const roots: LocalVar[] = [];
    for (let i = 0; i < sig.params.length && i < allArgs.length; i++) {
      if (!fallback && !ownerIdxs!.has(i)) continue;
      const paramType = sig.params[i]!.type;
      // An owner-capable parameter is heap- or slice-typed; a scalar owner
      // index cannot root a view and contributes nothing.
      if (!isHeap(paramType) && !isSlice(paramType)) continue;
      const arg = allArgs[i]!;
      let argRoots: LocalVar[] = [];
      const info = this.sliceViewInfo(arg);
      if (info !== undefined) {
        // A slice-typed argument (a view handed onward): its root scope is
        // inherited, no freeze (the root was frozen at the root view). The
        // chain's known roots ride along; when the argument names a binding
        // whose own root is unknown (a slice parameter — its caller
        // guarantees life through the call), the binding itself is the
        // root the return law one frame up reads.
        scope = Math.max(scope, info.scope);
        if (info.roots.length > 0) {
          argRoots = info.roots;
        } else {
          const carrier = this.ownerRootBinding(arg);
          if (carrier !== undefined) argRoots = [carrier];
        }
        sawOwner = true;
      } else {
        const root = this.ownerRootBinding(arg);
        if (root === undefined) {
          // A temporary argument: the region dies at this call (the RC pass
          // releases a temp at its last mention), so the returned view would
          // dangle at once. Refuse with the owning-snapshot cure.
          this.error(
            `cannot pass a temporary as parameter ${i + 1} of '${displayName ?? sig.name}': the returned view borrows this argument's region, and a temporary's region is dropped when the call returns — the view would dangle at once. Bind the region to a name first ('let xs = ...;') and pass the binding`,
            arg.span,
            "E0216",
          );
          sawOwner = true;
        } else if (isSlice(root.type)) {
          scope = Math.max(scope, root.sliceOwnerScope ?? root.scopeIndex);
          argRoots = [root.sliceRootOwner ?? root];
          sawOwner = true;
        } else {
          scope = Math.max(scope, root.scopeIndex);
          argRoots = [root];
          sawOwner = true;
          // The freeze: the whole binding is silenced while the view lives —
          // the moved-binding law a direct view's root lives under, so the
          // returned view cannot watch its region be reallocated or replaced.
          if (!root.moved) {
            root.moved = true;
            root.movedKind = "slice";
            root.movedBy = expr;
          }
        }
      }
      for (const r of argRoots) {
        if (!roots.some((seen) => seen.id === r.id)) roots.push(r);
      }
    }
    if (!sawOwner) return;
    this.sliceCallInfos.set(expr, { scope, roots });
  }

  /**
   * The named binding at the root of an argument expression, for the
   * caller-side freeze: a plain identifier, or a field path rooted at one
   * (the path's ROOT binding owns the object the view borrows). Anything
   * else — a call result, an index read, a literal — has no binding root
   * and answers undefined (the statement-bound law).
   */
  private ownerRootBinding(expr: Expr): LocalVar | undefined {
    if (expr.kind === "IdentExpr") {
      const local = this.lookupLocal(expr.name);
      if (local === undefined) return undefined;
      return local;
    }
    if (expr.kind === "FieldExpr" || expr.kind === "PathExpr") {
      const path = this.fieldPathInfo(expr);
      if (path === undefined) return undefined;
      return path.root;
    }
    return undefined;
  }

  /** A local's written name, for diagnostics that name a root owner. */
  private nameOfLocal(local: LocalVar): string {
    // The scope maps key by name; a linear probe is fine for a diagnostic.
    for (const scope of this.scope) {
      for (const [name, local2] of scope) {
        if (local2 === local) return name;
      }
    }
    return "?";
  }

  /**
   * The eligibility law for one field of a `value struct`: the field's type
   * must itself be non-heap — a scalar, or another value struct. Refused,
   * each naming the field (E0214):
   * - a self-referential field (directly, or through other value structs) —
   *   an inline group needs a finite layout, checked BEFORE layout runs;
   * - a heap-typed field (string, arrays, plain structs, ...) — the whole
   *   struct is stored inline, so there is no place for an RC-managed value;
   * - a V128 field, through the V128 refusal's own code (the design keeps
   *   V128 out of struct fields until field layout admits 16-byte fields).
   * The law runs at the declaration and again at every generic
   * instantiation (a `value struct Wrap[T]` at a heap `T` is refused at that
   * instantiation, naming the field).
   */
  private checkValueStructFieldType(field: { name: string; type: TypeExpr }, ft: RhoType, ownerName: string): boolean {
    if (ft.kind === "error") return false;
    // Self-containment first: an inline group contains its members by value,
    // so a cycle has no finite layout. The guard walks value-struct fields
    // only — heap types break the chain by being pointers.
    if (this.valueStructReaches(ft, ownerName, new Set())) {
      this.error(
        `field '${field.name}' of value struct '${ownerName}' cannot hold '${typeName(ft)}': a value struct cannot contain itself (directly or through another value struct) — an inline group needs a finite layout; hold the cycle through a plain struct or a collection instead`,
        field.type.span,
        "E0214",
      );
      return false;
    }
    if (isHeap(ft)) {
      this.error(
        `field '${field.name}' of value struct '${ownerName}' cannot hold '${typeName(ft)}': every field of a value struct must be non-heap — i32, i64, f32, f64, bool, byte, char, or another value struct — because the whole struct is stored inline without a heap object; use a plain struct for heap-typed fields`,
        field.type.span,
        "E0214",
      );
      return false;
    }
    // A slice field is refused even though the group could carry the three
    // words (E0216): the view holds no reference of its own, and a field
    // lives as long as its containing object — no one scope protects it.
    if (!this.refuseSlicePlacement(ft, field.type.span, "struct field")) {
      return false;
    }
    if (isV128(ft)) {
      this.refuseHeapValue(ft, field.type.span, `field '${field.name}' of value struct '${ownerName}'`);
      return false;
    }
    return true;
  }

  /** Whether `type` is, or contains (through value-struct fields only), a value struct named `name`. */
  private valueStructReaches(type: RhoType, name: string, seen: Set<string>): boolean {
    if (type.kind !== "struct" || type.def.value !== true) return false;
    if (typeName(type) === name) return true;
    if (seen.has(typeName(type))) return false;
    seen.add(typeName(type));
    return type.def.fields.some((f) => this.valueStructReaches(f.type, name, seen));
  }

  collectTypeBodies(module: Module): void {
    for (const item of module.items) {
      if (item.kind === "StructDecl") {
        if (this.isGenericDecl(item.typeParams)) continue; // instantiated per use
        const registered = this.ctx.lookup(item.name);
        if (registered === undefined || registered.kind !== "struct") continue;
        const structType = registered as StructType;
        const isValue = item.isValue === true;

        const seen = new Set<string>();
        const fieldTypes: { name: string; type: RhoType; nameSpan: Span }[] = [];
        let duplicate = false;
        for (const field of item.fields) {
          if (seen.has(field.name)) {
            this.error(`duplicate field '${field.name}' in struct '${item.name}'`, field.nameSpan);
            duplicate = true;
            continue;
          }
          seen.add(field.name);
          const ft = this.resolveTypeExpr(field.type);
          // A value struct runs the eligibility law on every field: non-heap
          // only, no self-containment, V128 keeps its refusal. A plain
          // struct keeps its V128-only field check. Both refuse a slice
          // field (E0216): a field lives as long as its containing object,
          // and a borrowing view cannot ride a life no one scope protects.
          if (isValue) {
            this.checkValueStructFieldType(field, ft, item.name);
          } else {
            this.refuseHeapValue(ft, field.type.span, `field '${field.name}' of struct '${item.name}'`);
          }
          this.refuseSlicePlacement(ft, field.type.span, "struct field");
          fieldTypes.push({
            name: field.name,
            type: ft,
            nameSpan: field.nameSpan,
          });
        }
        if (item.fields.length === 0) {
          this.warning(
            `struct '${item.name}' has no fields`,
            item.nameSpan,
          );
        }
        const updated = layoutStructFields(fieldTypes, structType.def.typeId);
        structType.def.fields = updated.fields;
        structType.def.size = updated.size;
        if (duplicate) {
          // Layout is still produced from the deduplicated field list.
        }
      } else if (item.kind === "EnumDecl") {
        if (this.isGenericDecl(item.typeParams)) continue; // instantiated per use
        const registered = this.ctx.lookup(item.name);
        if (registered === undefined || registered.kind !== "enum") continue;

        const seen = new Set<string>();
        const variantTypes: { name: string; payloads?: RhoType[]; nameSpan: Span }[] = [];
        for (const variant of item.variants) {
          this.lintName(variant.name, variant.nameSpan, "member");
          if (seen.has(variant.name)) {
            this.error(`duplicate variant '${variant.name}' in enum '${item.name}'`, variant.nameSpan);
            continue;
          }
          seen.add(variant.name);
          if (variant.payload === undefined || variant.payload.length === 0) {
            variantTypes.push({ name: variant.name, nameSpan: variant.nameSpan });
          } else {
            const pts = variant.payload.map((t) => this.resolveTypeExpr(t));
            pts.forEach((pt, i) => {
              this.refuseHeapValue(pt, variant.payload![i]!.span, `payload ${i} of variant '${variant.name}' in enum '${item.name}'`);
              // A slice payload refuses (E0216): the view cannot ride a
              // slot that outlives one scope. Non-heap groups are welcome
              // (the slot model is group-aware); heap types stay legal.
              this.refuseSlicePlacement(pt, variant.payload![i]!.span, "enum payload");
            });
            variantTypes.push({
              name: variant.name,
              payloads: pts,
              nameSpan: variant.nameSpan,
            });
          }
        }
        if (item.variants.length === 0) {
          this.error(`enum '${item.name}' has no variants`, item.nameSpan);
        }
        const updated = layoutEnumVariants(variantTypes, registered.def.typeId);
        registered.def.variants = updated.variants;
        registered.def.size = updated.size;
        // The inline stamp follows the re-layout (an enum whose payloads
        // changed must re-qualify; the flag may also have to go).
        if (updated.inline === true) registered.def.inline = true;
        else delete registered.def.inline;
      }
    }

    // The FINAL layout sweep. A body collected before another unit's enum
    // laid out its real variants recorded STALE per-field facts: a field's
    // `heap` flag (and the whole inline stamp) answered for the other def's
    // zero-variant pre-registration stub — every stub reads boxed — so a
    // field of an enum that then went inline carried a phantom RC flag into
    // the lowering. Every declared def re-lays out here, now that every
    // type is final (FieldLayout and VariantLayout carry the resolved types,
    // whose own defs are complete by this point), and the lowering reads
    // only these post-sweep layouts. Generic instantiations and the
    // anonymous groups (tuples, fixed arrays, slices, cells) re-laid out at
    // their creation — always after collection — need no correction.
    for (const def of this.ctx.structDefs()) {
      const restructured = layoutStructFields(
        def.fields.map((f) => ({ name: f.name, type: f.type, nameSpan: { start: 0, end: 0 } })),
        def.typeId,
      );
      def.fields = restructured.fields;
      def.size = restructured.size;
    }
    for (const def of this.ctx.enumDefs()) {
      const relaid = layoutEnumVariants(
        def.variants.map((v) => ({ name: v.name, payloads: v.payloads, nameSpan: { start: 0, end: 0 } })),
        def.typeId,
      );
      def.variants = relaid.variants;
      def.size = relaid.size;
      if (relaid.inline === true) def.inline = true;
      else delete def.inline;
    }

    // Build the unqualified variant lookup index: one flat table keyed by
    // bare variant name over every enum registered so far — including any
    // Option[..]/Result[..] instantiations the collected type bodies
    // created. This runs ONCE, here: fn signatures and bodies are checked
    // afterwards, so the instantiations they create through
    // `getOrCreateOption`/`getOrCreateResult` never enter the table (only
    // user-generic instantiations do, at the moment `instantiateUserType`
    // makes them). Anything reading the table as "whose variant is this?"
    // is therefore reading a stale, order-dependent set — resolution by
    // bare name must instead come from the call site's expected type (see
    // `hasUserVariantNamed` and the builtin ctor gate in checkCallExpr).
    for (const def of this.ctx.enumDefs()) {
      this.indexEnumVariants(def);
    }
  }

  /**
   * Add one enum def's variants to the unqualified variant lookup index.
   * The key is the bare variant name only — no owning unit, no payload —
   * so an entry answers "some unit mentions this name", never "whose
   * variant is this"; see the builtin ctor gate in checkCallExpr.
   */
  private indexEnumVariants(def: EnumDef): void {
    def.variants.forEach((variant, index) => {
      const existing = this.variantIndex.get(variant.name) ?? [];
      existing.push({ def, variantIndex: index });
      this.variantIndex.set(variant.name, existing);
    });
  }
  /**
   * Whether a variant with the given unqualified name shadows the built-in
   * Option/Result constructors for the module currently being checked. Only
   * two things may do that: a user fn of the same name (checked separately by
   * the callers) and a USER enum's variant — the built-ins' own instantiations
   * (whose synthesized names like `Option[i32]` carry brackets a user enum
   * name cannot, so the prefix check excludes them) are the built-in fallback
   * itself and never count. The user enum's variant also must be visible in
   * the module currently being checked (`variantVisibleInModule`): the index
   * is one flat table keyed by bare name with no owning unit, and every
   * module's enums are indexed into it at collection time, so without the
   * visibility filter one unit's `Maybe.None` would reach into every other
   * unit's shadow decision — it must neither hijack nor hide another unit's
   * bare `None`/`Some(x)`, which resolve by expected type.
   */
  private hasUserVariantNamed(name: string): boolean {
    const entries = this.variantIndex.get(name);
    return (
      entries !== undefined &&
      entries.some(
        (e) =>
          !e.def.name.startsWith("Option[") &&
          !e.def.name.startsWith("Result[") &&
          this.variantVisibleInModule(e.def),
      )
    );
  }

  /**
   * Whether an enum's variants may be referenced unqualified from the module
   * currently being checked: built-ins (Option/Result) may from anywhere; a
   * user enum only from its own module (merged multi-file projects mangle
   * module enum names, so `vector.Color` variants are module-scoped).
   */
  private variantVisibleInModule(def: EnumDef): boolean {
    return def.genericBase !== undefined || moduleOfName(def.name) === this.currentModule;
  }

  // ------------------------------------------------------------------
  // Monomorphization: user-generic types and functions
  // ------------------------------------------------------------------

  /**
   * Instantiate a user-generic struct or enum for concrete `args`.
   *
   * The instantiation is cached under its canonical mangled key
   * (`Pair[i32, string]`, matching `typeName`) in the TypeContext, so the
   * resulting def flows into lowering and `rho_drop` like any concrete type.
   * The placeholder is reserved under its key *before* the members are
   * resolved, so a recursive reference (`enum Tree[T] { Node(Tree[T], T) }`)
   * inside its own body hits the cache and keeps the late-filled def.
   * Inherent impls of the base type are instantiated eagerly per instance so
   * method resolution stays uniform with concrete impls.
   */
  private instantiateUserType(decl: StructDecl | EnumDecl, args: RhoType[], span: Span): RhoType {
    const key = `${decl.name}[${args.map(typeName).join(", ")}]`;
    if (key.length > Checker.MAX_MANGLED_NAME_LENGTH) {
      this.error(
        `generic instantiation is runaway: the type name '${key.slice(0, 80)}...' exceeds ${Checker.MAX_MANGLED_NAME_LENGTH} characters, so a generic type or function recurses without converging`,
        span,
        "E0207",
      );
      return { kind: "error" };
    }
    const cached = this.ctx.lookup(key);
    if (cached !== undefined && (cached.kind === "struct" || cached.kind === "enum")) {
      return cached;
    }
    if (this.instanceDepth >= Checker.MAX_INSTANTIATION_DEPTH) {
      this.error(
        `generic instantiation depth limit (${Checker.MAX_INSTANTIATION_DEPTH}) exceeded while instantiating '${key}'; a generic type or function recurses without converging`,
        span,
        "E0207",
      );
      return { kind: "error" };
    }
    this.instanceDepth++;

    const bindings = new Map<string, RhoType>();
    decl.typeParams!.forEach((param, i) => bindings.set(param, args[i]!));

    // Bounds of a generic struct/enum are checked at each instantiation, like
    // a generic function's: every type argument must satisfy the parameter's
    // trait bound (`Box[Circle]` needs `impl Shape for Circle`).
    this.checkBoundsSatisfied(decl.typeParamBounds, bindings, span, decl.name);

    // Reserve the key first so members referencing the same instantiation
    // (recursion) resolve to this def instead of instantiating again.
    if (decl.kind === "StructDecl") {
      const structType = this.ctx.defineStruct(key, decl.nameSpan, []);
      structType.def.genericBase = decl.name;
      structType.def.typeArgs = args;
      if (decl.isValue === true) structType.def.value = true;
      this.fillStructInstantiation(decl, structType, bindings);
      this.instanceDepth--;
      return structType;
    }
    const enumType = this.ctx.defineEnum(key, decl.nameSpan, []);
    enumType.def.genericBase = decl.name;
    enumType.def.typeArgs = args;
    this.fillEnumInstantiation(decl, enumType, bindings);
    this.instanceDepth--;
    return enumType;
  }

  /** Resolve and lay out the fields of a fresh struct instantiation. */
  private fillStructInstantiation(decl: StructDecl, target: StructType, bindings: Map<string, RhoType>): void {
    const prevBindings = this.typeBindings;
    this.typeBindings = bindings;
    try {
      const fieldTypes: { name: string; type: RhoType; nameSpan: Span }[] = [];
      const seen = new Set<string>();
      const isValue = decl.isValue === true;
      for (const field of decl.fields) {
        if (seen.has(field.name)) {
          this.error(`duplicate field '${field.name}' in struct '${decl.name}'`, field.nameSpan);
          continue;
        }
        seen.add(field.name);
        const ft = this.resolveTypeExpr(field.type);
        // The eligibility law runs again at every instantiation: a generic
        // value struct instantiated at a heap type argument is refused HERE,
        // naming the field, not at the declaration.
        if (isValue) {
          this.checkValueStructFieldType(field, ft, target.def.name);
        } else {
          this.refuseHeapValue(ft, field.type.span, `field '${field.name}' of '${target.def.name}'`);
        }
        fieldTypes.push({
          name: field.name,
          type: ft,
          nameSpan: field.nameSpan,
        });
      }
      const updated = layoutStructFields(fieldTypes, target.def.typeId);
      target.def.fields = updated.fields;
      target.def.size = updated.size;
    } finally {
      this.typeBindings = prevBindings;
    }
  }

  /** Resolve and lay out the variants of a fresh enum instantiation. */
  private fillEnumInstantiation(decl: EnumDecl, target: EnumType, bindings: Map<string, RhoType>): void {
    const prevBindings = this.typeBindings;
    this.typeBindings = bindings;
    try {
      const variantTypes: { name: string; payloads?: RhoType[]; nameSpan: Span }[] = [];
      const seen = new Set<string>();
      for (const variant of decl.variants) {
        if (seen.has(variant.name)) {
          this.error(`duplicate variant '${variant.name}' in enum '${decl.name}'`, variant.nameSpan);
          continue;
        }
        seen.add(variant.name);
          if (variant.payload === undefined || variant.payload.length === 0) {
            variantTypes.push({ name: variant.name, nameSpan: variant.nameSpan });
          } else {
            const pts = variant.payload.map((te) => this.resolveTypeExpr(te));
            pts.forEach((pt, i) => {
              this.refuseHeapValue(pt, variant.payload![i]!.span, `payload ${i} of variant '${variant.name}' in '${target.def.name}'`);
              this.refuseSlicePlacement(pt, variant.payload![i]!.span, "enum payload");
            });
            variantTypes.push({
              name: variant.name,
              payloads: pts,
              nameSpan: variant.nameSpan,
            });
          }
        }
      const updated = layoutEnumVariants(variantTypes, target.def.typeId);
      target.def.variants = updated.variants;
      target.def.size = updated.size;
      if (updated.inline === true) target.def.inline = true;
      else delete target.def.inline;
      this.indexEnumVariants(target.def);
    } finally {
      this.typeBindings = prevBindings;
    }
  }

  /**
   * Instantiate the generic impl method `methodName` for the concrete
   * `instance`, when an inherent impl of the instance's base declares it.
   * Methods materialize lazily per call site (C++-style): only the methods
   * actually called are checked for a given instantiation, so one invalid
   * for some argument set never blocks the others. The name mangles per
   * instantiation, extending the existing `Type__method` scheme:
   * `Pair[i32, i32]__first`.
   */
  private instantiateGenericMethod(instance: StructType | EnumType, methodName: string, span: Span): FnSignature | undefined {
    const base = instance.def.genericBase;
    if (base === undefined) return undefined;
    const impls = this.genericImpls.get(base);
    if (impls === undefined) return undefined;
    const impl = impls.find((candidate) => candidate.methods.some((m) => m.name === methodName));
    if (impl === undefined) return undefined;
    const method = impl.methods.find((m) => m.name === methodName)!;
    const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
    // An inherent template is recorded only over a collected generic base,
    // so these misses are unreachable in a healthy compile — guarded anyway:
    // the checker never throws on user code.
    if (genericDecl === undefined || genericDecl.typeParams === undefined) return undefined;
    if (instance.def.typeArgs === undefined) return undefined;
    const bindings = new Map<string, RhoType>();
    const templateParams = genericDecl.typeParams;
    templateParams.forEach((param, i) => bindings.set(param, instance.def.typeArgs![i]!));

    // The methods table keys on the display spelling (its readers answer
    // through typeName, which spells module-qualified names with dots); the
    // mangled method name stays on the raw internal name.
    const key = displayTypeName(instance.def.name);
    const mangled = `${instance.def.name}__${methodName}`;
    if (this.functions.has(mangled)) {
      const existing = this.functions.get(mangled)!;
      if (existing.traitName !== undefined) {
        // The name was taken by a trait impl method of the same instantiation.
        this.error(
        `method '${methodName}' is already defined on '${key}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
        method.nameSpan,
        "E0206",
      );
      }
      return existing; // already materialized for this instance
    }

    const typeMethods = this.methods.get(key) ?? new Map<string, FnSignature>();
    this.methods.set(key, typeMethods);

    const prevSelf = this.currentSelfType;
    const prevBindings = this.typeBindings;
    this.currentSelfType = instance;
    this.typeBindings = bindings;
    let clone: FnDecl;
    let sig: FnSignature;
    try {
      const params: FnSignature["params"] = method.params.map((param) => ({
        name: param.name,
        type: param.isSelf ? instance : this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      }));
      const returnType = method.returnType
        ? this.resolveTypeExpr(method.returnType)
        : this.ctx.unit;
      // A slice-returning inherent method signature is legal since the
      // phase-2 law — the body enforces the parameter rule at every
      // `return` and the body tail (`enforceSliceReturnLaw`).
      sig = {
        name: mangled,
        nameSpan: method.nameSpan,
        params,
        returnType,
        declSpan: method.span,
        isImplMethod: true,
      };
      if (method.params[0]?.mutSelf === true) {
        // Per-instantiation carriers: a generic enum impl and a generic value
        // struct refuse `mut self` where the concrete instance is known (the
        // template alone cannot always tell — a generic struct's value-ness
        // depends on its type arguments).
        if (instance.kind === "enum") {
          this.error(
            `method '${method.name}' cannot declare 'mut self' on enum '${typeName(instance)}': an enum's payload cannot be rewritten in place — match on '${typeName(instance)}' and rebuild the variant instead`,
            method.nameSpan,
            "E0218",
          );
        } else if (isValueStruct(instance)) {
          this.error(
            `method '${method.name}' cannot declare 'mut self' on value struct '${typeName(instance)}': the borrowed-receiver convention rides the pointer ABI and a value struct is an inline group of scalars with no pointer — use an immutable method that returns a new value, or make '${typeName(instance)}' a plain (heap) struct`,
            method.nameSpan,
            "E0218",
          );
        } else {
          sig.mutSelf = true;
        }
      }
      clone = deepCloneAst(method);
    } finally {
      this.currentSelfType = prevSelf;
      this.typeBindings = prevBindings;
    }

    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    this.fnOrder.push(mangled);
    typeMethods.set(methodName, sig);
    this.pendingInstances.push({
      mangled,
      decl: clone,
      bindings,
      selfType: instance,
      // A method parameter declared with a bare type parameter of the generic
      // target inherits the target's bounds (`impl Box[T: Shape]` bounds `x: T`).
      paramBounds: this.bareParamBounds(method.params, templateParams, genericDecl.typeParamBounds),
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * Materialize the method `methodName` of a generic trait impl template
   * (`impl Shape for Box[T]`) for the concrete `instance`, when the template
   * declares it. Runs after `instantiateGenericMethod` found no inherent
   * method, so a trait impl method of the base materializes under the same
   * per-instantiation mangled key (`Box[i32]__area`).
   */
  private instantiateGenericTraitMethod(
    instance: StructType | EnumType,
    methodName: string,
    span: Span,
    wantTrait?: string,
  ): FnSignature | undefined {
    const base = instance.def.genericBase;
    if (base === undefined) return undefined;
    const byTrait = this.genericTraitImpls.get(base);
    if (byTrait === undefined) return undefined;
    let impl: ImplDecl | undefined;
    let traitName: string | undefined;
    let method: FnDecl | undefined;
    for (const [trait, candidate] of byTrait) {
      if (wantTrait !== undefined && trait !== wantTrait) continue;
      const found = candidate.methods.find((m) => m.name === methodName);
      if (found !== undefined) {
        impl = candidate;
        traitName = trait;
        method = found;
        break;
      }
    }
    if (impl === undefined || traitName === undefined || method === undefined) return undefined;

    const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
    // A template is recorded only over a collected generic base, so the miss
    // is unreachable in a healthy compile — guarded anyway: the checker
    // never throws on user code.
    if (genericDecl === undefined || genericDecl.typeParams === undefined) return undefined;
    if (instance.def.typeArgs === undefined) return undefined;
    const bindings = new Map<string, RhoType>();
    genericDecl.typeParams!.forEach((param, i) => bindings.set(param, instance.def.typeArgs![i]!));

    // The methods table keys on the display spelling (its readers answer
    // through typeName, which spells module-qualified names with dots); the
    // mangled method name stays on the raw internal name.
    const key = displayTypeName(instance.def.name);
    const mangled = `${instance.def.name}__${methodName}`;
    if (this.functions.has(mangled)) {
      const existing = this.functions.get(mangled)!;
      if (existing.traitName !== traitName) {
        // Taken by an inherent method or by a concrete trait impl of this
        // instantiation; either way the name maps to a different body.
        this.error(
        `method '${methodName}' is already defined on '${key}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
        method.nameSpan,
        "E0206",
      );
      }
      return existing; // already materialized for this instance
    }

    const traitDecl = this.traits.get(traitName);
    // A template is stored only after its trait resolved, so the miss is
    // unreachable in a healthy compile — but the checker never throws on
    // user code: without the declaration there is no requirement set to
    // conform to, so nothing materializes.
    if (traitDecl === undefined) return undefined;
    // The materializer answers requirement names only. A name the trait
    // does not declare is an extra impl method — refused at the declaration
    // (E0222) — and materializing it would dereference a requirement
    // signature that does not exist; fall through instead, and the call
    // site reads the ordinary no-method diagnostic.
    const req = traitDecl.methods.find((m) => m.name === methodName);
    if (req === undefined) return undefined;
    const typeMethods = this.methods.get(key) ?? new Map<string, FnSignature>();
    this.methods.set(key, typeMethods);

    const prevSelf = this.currentSelfType;
    const prevBindings = this.typeBindings;
    this.currentSelfType = instance;
    this.typeBindings = bindings;
    let clone: FnDecl;
    let sig: FnSignature;
    let reqRet: RhoType;
    try {
      const params: FnSignature["params"] = method.params.map((param) => ({
        name: param.name,
        type: param.isSelf ? instance : this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      }));
      const returnType = method.returnType
        ? this.resolveTypeExpr(method.returnType)
        : this.ctx.unit;
      this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan, traitName);
      sig = {
        name: mangled,
        nameSpan: method.nameSpan,
        params,
        returnType,
        declSpan: method.span,
        isImplMethod: true,
      };
      sig.traitName = traitName;
      // The trait's requirement signatures are concrete (traits have no type
      // parameters of their own), so they resolve against this instance and
      // must agree with the impl's concrete signature.
      reqRet = req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit;
      this.refuseSliceReturnType(reqRet, req.returnType?.span ?? method.nameSpan, traitName);
      clone = deepCloneAst(method);
    } finally {
      this.currentSelfType = prevSelf;
      this.typeBindings = prevBindings;
    }
    if (!typesEqual(sig.returnType, reqRet)) {
      this.error(
        `method '${methodName}' of the generic impl '${traitName} for ${base}[${genericDecl.typeParams!.join(", ")}]' returns '${typeName(sig.returnType)}', but trait '${traitName}' expects '${typeName(reqRet)}'`,
        span,
        "E0206",
      );
    }

    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    this.fnOrder.push(mangled);
    typeMethods.set(methodName, sig);
    this.pendingInstances.push({
      mangled,
      decl: clone,
      bindings,
      selfType: instance,
      paramBounds: this.bareParamBounds(method.params, genericDecl.typeParams!, genericDecl.typeParamBounds),
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * Instantiate a generic function for concrete `bindings`. The instance is
   * cached by its canonical mangled name (`id__i32`; one segment per parameter
   * type in parameter order); a later call with the same argument types reuses
   * the first instance's body. The body itself is checked later, from the
   * pending-instance queue.
   */
  private instantiateGenericFn(decl: FnDecl, bindings: Map<string, RhoType>, depth: number): FnSignature {
    const mangled = `${decl.name}__${[...bindings.values()].map(typeName).join("__")}`;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) {
      this.error(
        `generic instantiation is runaway: the instance name of '${decl.name}' exceeds ${Checker.MAX_MANGLED_NAME_LENGTH} characters, so a generic type or function recurses without converging`,
        decl.nameSpan,
        "E0207",
      );
      // Reuse (or fabricate) an instance so checking can continue without it.
      const fallback = this.functions.get(`${decl.name}__<runaway>`);
      if (fallback !== undefined) return fallback;
      const stub: FnSignature = {
        name: `${decl.name}__<runaway>`,
        nameSpan: decl.nameSpan,
        params: [],
        returnType: { kind: "error" },
        declSpan: decl.span,
      };
      this.functions.set(stub.name, stub);
      return stub;
    }
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;

    const prevBindings = this.typeBindings;
    this.typeBindings = bindings;
    const params: FnSignature["params"] = decl.params.map((param) => ({
      name: param.name,
      type: this.resolveTypeExpr(param.type),
      nameSpan: param.nameSpan,
      ...(param.defaultValue !== undefined ? { defaultText: formatConstDefault(param.defaultValue) } : {}),
      ...(param.mutBinding === true ? { mutBinding: true } : {}),
    }));
    const returnType = decl.returnType
      ? this.resolveTypeExpr(decl.returnType)
      : this.ctx.unit;
    // A slice return is legal on a generic function since the phase-2 law —
    // each instance's body enforces the parameter rule like a plain fn's.
    this.typeBindings = prevBindings;

    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params,
      returnType,
      declSpan: decl.span,
    };
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, deepCloneAst(decl));
    this.fnOrder.push(mangled);
    this.pendingInstances.push({
      mangled,
      decl: this.fnDecls.get(mangled)!,
      bindings: new Map(bindings),
      selfType: undefined,
      paramBounds: this.bareParamBounds(decl.params, decl.typeParams!, decl.typeParamBounds),
      depth,
    });
    return sig;
  }

  /**
   * Check every queued monomorphized body. Checking one body may enqueue more
   * (generic calls inside generic bodies), so this runs to a fixpoint. Each
   * instance carries the depth of its instantiation chain; a chain that keeps
   * producing new instances trips the runaway guard.
   */
  /** Check every queued monomorphized body (called by `checkModule`). */
  processPendingInstances(): void {
    // Head-cursor FIFO instead of `shift()`: every shift renumbers the whole
    // tail, which made draining I queued instances O(I^2). Checking a body
    // appends new instances to this same array, so the cursor simply keeps
    // reading until it reaches the live length; semantics are unchanged.
    let head = 0;
    while (head < this.pendingInstances.length) {
      const instance = this.pendingInstances[head++]!;
      if (instance.depth > Checker.MAX_INSTANTIATION_DEPTH) {
        this.error(
          `generic instantiation depth limit (${Checker.MAX_INSTANTIATION_DEPTH}) exceeded while instantiating '${instance.mangled}'; a generic type or function recurses without converging`,
          instance.decl.nameSpan,
          "E0207",
        );
        continue;
      }
      const prevBindings = this.typeBindings;
      const prevSelf = this.currentSelfType;
      const prevParamBounds = this.instanceParamBounds;
      this.typeBindings = instance.bindings;
      this.currentSelfType = instance.selfType;
      this.instanceParamBounds = instance.paramBounds;
      this.instanceDepth = instance.depth;
      try {
        this.checkFnBody(instance.decl, this.functions.get(instance.mangled)!);
      } finally {
        this.instanceDepth = 0;
        this.typeBindings = prevBindings;
        this.currentSelfType = prevSelf;
        this.instanceParamBounds = prevParamBounds;
      }
    }
    this.pendingInstances = []; // fully drained; release the consumed entries
  }

  /**
   * Type-check a call to a generic function, inferring the type parameters
   * from the argument expressions (this release has no explicit type
   * arguments). Inference is structural per argument: the declared parameter
   * type is matched against the argument's concrete type, binding parameters
   * as they are met.
   */
  private checkGenericFnCall(expr: CallExpr, decl: FnDecl, _expected: RhoType | undefined): RhoType {
    const paramNames = decl.typeParams!;
    const bindings = new Map<string, RhoType | undefined>(paramNames.map((p) => [p, undefined]));

    // Explicit type arguments pin their parameters up front (`id[i32](5)`).
    // The list maps positionally onto the declaration's type parameters and
    // may be a PREFIX of them: a pinned head, an inferred tail
    // (`store[i64](0, 5)` pins T and lets U ride the argument). A longer list
    // than the declaration takes is the E0220 arity refusal. Every written
    // argument must resolve as a type (the ordinary resolver's voices apply),
    // and the pinned bindings steer the argument check — a parameter type
    // mentioning only pinned parameters resolves concretely, so literal
    // adaptation runs against the pinned type. The unpinned tail keeps
    // the ordinary inference from the arguments; the caller's expectation still
    // never binds anything.
    let pinned: Set<string> | undefined;
    if (expr.typeArgs !== undefined) {
      if (expr.typeArgs.length > paramNames.length) {
        this.error(
          `function '${decl.name}' expects ${paramNames.length} type argument(s), found ${expr.typeArgs.length}`,
          expr.typeArgs
            .map((te) => te.span)
            .reduce((acc, s) => mergeSpans(acc, s)),
          "E0220",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      const resolved: RhoType[] = [];
      let resolvedAll = true;
      for (const te of expr.typeArgs) {
        const t = this.resolveTypeExpr(te);
        if (t.kind === "error") {
          resolvedAll = false;
        } else {
          resolved.push(t);
        }
      }
      if (!resolvedAll) {
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      pinned = new Set<string>();
      paramNames.forEach((p, i) => {
        if (i < resolved.length) {
          bindings.set(p, resolved[i]!);
          pinned!.add(p);
        }
      });
    }

    // Trailing defaults fill at the call site (the same law a plain call
    // lives by): the omitted slots take fresh clones of the declaration's
    // default expressions, checked with the instantiated parameter types
    // below, and recorded for the lowerer. A default never mentions a type
    // parameter (the declaration law refuses that), but its PARAMETER's type
    // may: the clones sit after the written arguments in the loop, so the
    // bindings the written arguments pinned resolve their expectations.
    const genericRequired = Checker.requiredArgCount(decl.params);
    if (expr.args.length < genericRequired || expr.args.length > decl.params.length) {
      const firstDefault = decl.params.findIndex((p) => p.defaultValue !== undefined);
      this.error(
        firstDefault >= 0
          ? `function '${decl.name}' expects between ${firstDefault} and ${decl.params.length} argument(s), found ${expr.args.length} — the trailing parameters with '= expr' defaults may be omitted`
          : `function '${decl.name}' expects ${decl.params.length} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0205",
      );
    }
    let genericFills: Expr[] | undefined;
    if (
      expr.args.length >= genericRequired &&
      expr.args.length < decl.params.length
    ) {
      genericFills = decl.params.slice(expr.args.length).map((p) => deepCloneAst(p.defaultValue!));
      this.defaultArgs.set(expr, genericFills);
    }
    const allArgs = genericFills !== undefined ? [...expr.args, ...genericFills] : expr.args;

    const unpinnedNames =
      pinned === undefined ? paramNames : paramNames.filter((p) => !pinned!.has(p));
    // Arguments check in two passes so a light closure's parameter types can
    // come from the generic scheme. First every argument EXCEPT a light
    // closure sitting at a type-param-mentioning parameter: those arguments'
    // own types are what bind the parameters (iter.map's array pins T), and
    // they must be checked before the closures can read a substituted
    // parameter type. Then the deferred light closures, in argument order:
    // the declared fn parameter type, with the bindings so far substituted,
    // becomes the closure's expected fn type (`(T) -> U` reads `(i32) -> ?`),
    // and the closure's inferred return binds the still-open parameter (U).
    const deferred: number[] = [];
    for (let i = 0; i < allArgs.length; i++) {
      const arg = allArgs[i]!;
      const paramDecl = decl.params[i];
      const te = paramDecl?.type;
      const mentions = te !== undefined && typeExprMentionsAny(te, paramNames);
      if (mentions && arg.kind === "ClosureExpr" && arg.light !== undefined) {
        // Deferred even when the parameters are not resolvable yet: a later
        // non-closure argument may still bind what this closure needs (the
        // array may follow the closure), and phase two answers honestly
        // (E0207) when nothing ever binds it.
        deferred.push(i);
        continue;
      }
      // A parameter type that mentions a type parameter cannot drive literal
      // adaptation unless every parameter it mentions is pinned by the
      // explicit type arguments (then the type resolves concretely); an
      // unpinned mention checks the argument without an expectation first,
      // and its inferred type is what binds the parameter.
      let expectation: RhoType | undefined;
      if (te !== undefined && !typeExprMentionsAny(te, unpinnedNames)) {
        // Resolve against this call's bindings (the pinned parameters): the
        // same save/restore dance every instantiation site uses, so a nested
        // outer binding stays visible and the resolution cannot leak.
        const prevBindings = this.typeBindings;
        this.typeBindings = bindings as Map<string, RhoType>;
        try {
          expectation = this.resolveTypeExpr(te);
        } finally {
          this.typeBindings = prevBindings;
        }
      }
      const argType = this.checkExpr(arg, expectation);
      if (te !== undefined) {
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${decl.name}'`, pinned);
      } else {
        this.checkExpr(arg, undefined);
      }
    }
    for (let i = decl.params.length; i < allArgs.length; i++) {
      this.checkExpr(allArgs[i]!, undefined);
    }

    for (const i of deferred) {
      const arg = expr.args[i]!;
      const te = decl.params[i]!.type!;
      // The parameters-only expectation (`ret` the error marker): the closure
      // body infers its own type, and the answer binds the open parameter —
      // exactly the argument-inference contract, fed by the closure instead
      // of a concrete type.
      const argType = this.checkExpr(arg, this.partialFnExpected(te, bindings));
      this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${decl.name}'`);
    }

    for (const [name, bound] of bindings) {
      if (bound === undefined) {
        // A parameter no argument and no explicit type argument reached: with
        // explicit type arguments on the surface, the refusal names the valve.
        this.error(
          `cannot infer type parameter '${name}' at this call; pass it explicitly — write '${decl.name}[${paramNames.join(", ")}](...)' — or annotate the arguments`,
          expr.span,
          "E0207",
        );
        bindings.set(name, this.ctx.i32);
      }
    }

    // Every bound is re-checked at each instantiation: the concrete argument
    // must have an impl of every trait the parameter is bounded by. A failed
    // bound stops the call here — the instance is not formed, so its body
    // adds no cascading errors.
    const beforeBounds = this.diagnostics.length;
    this.checkBoundsSatisfied(decl.typeParamBounds, bindings as Map<string, RhoType>, expr.span, decl.name);
    if (this.diagnostics.length > beforeBounds) {
      return { kind: "error" };
    }

    const sig = this.instantiateGenericFn(decl, bindings as Map<string, RhoType>, this.instanceDepth + 1);
    this.genericCalls.set(expr, sig.name);
    // The caller's half of the phase-2 slice-return law reads the instance's
    // signature exactly like a plain call's: the instance body is still
    // queued (it checks after every module body), so the law falls back to
    // the owner-CAPABLE parameters — heap- or slice-typed, the only shapes a
    // view can root at — and the temporary-owner refusal fires here too. The
    // diagnostic spells the WRITTEN name (`decl.name`), never the mangled
    // instance the call resolved to.
    this.recordSliceCallResult(expr, sig, allArgs, decl.name);
    // Inference-only release: the caller's expectation does not pick instances.
    return sig.returnType;
  }

  /**
   * Structural inference: match declared type expression `te` (which may
   * mention type parameters) against the concrete `actual`, binding parameters
   * in `bindings`. Unification is per-kind: Array[T] against Array[string]
   * binds T=string; a parameter met with two different types is an error.
   */
  private inferFromArg(
    te: TypeExpr,
    actual: RhoType | undefined,
    bindings: Map<string, RhoType | undefined>,
    span: Span,
    what: string,
    pinned?: ReadonlySet<string>,
  ): void {
    if (actual === undefined || actual.kind === "error") return;
    if (te.kind === "ErrorType" || te.kind === "UnitType") {
      if (te.kind === "UnitType") this.unify(actual, this.ctx.unit, span, what);
      return;
    }
    // A function type: descend into params and the return type so a generic
    // callback parameter like `f: (T) -> i32` still binds T from the argument.
    if (te.kind === "FnTypeExpr") {
      if (actual.kind !== "fn") {
        // Only resolve the declared type when it mentions no type parameter:
        // an unbound parameter cannot be resolved outside an instantiation.
        if ([...bindings.keys()].some((name) => typeExprMentionsAny(te, [name]))) return;
        this.unify(actual, this.resolveTypeExpr(te), span, what);
        return;
      }
      const count = Math.min(te.params.length, actual.params.length);
      for (let i = 0; i < count; i++) {
        this.inferFromArg(te.params[i]!, actual.params[i], bindings, span, what);
      }
      this.inferFromArg(te.ret, actual.ret, bindings, span, what);
      return;
    }
    // A trait object type mentions no type parameters (traits cannot be
    // generic here); ordinary equality applies.
    if (te.kind === "DynTypeExpr") {
      this.unify(actual, this.resolveTypeExpr(te), span, what);
      return;
    }
    // A tuple type: descend into the elements so a generic annotation like
    // `p: (T, i32)` still binds T from the argument's tuple elements.
    if (te.kind === "TupleTypeExpr") {
      if (!(actual.kind === "struct" && actual.def.isTuple)) {
        // Only resolve when it mentions no type parameter (unbound type
        // parameters cannot resolve outside an instantiation).
        if ([...bindings.keys()].some((name) => typeExprMentionsAny(te, [name]))) return;
        this.unify(actual, this.resolveTypeExpr(te), span, what);
        return;
      }
      const count = Math.min(te.elems.length, actual.def.fields.length);
      for (let i = 0; i < count; i++) {
        this.inferFromArg(te.elems[i]!, actual.def.fields[i]!.type, bindings, span, what);
      }
      return;
    }
    // A fixed-array type: descend into the element so a generic annotation
    // like `a: [T; 3]` still binds T from the argument's element type (the
    // length is part of the annotation, so it must match too).
    if (te.kind === "ArrayTypeExpr") {
      if (!(actual.kind === "struct" && actual.def.fixArray?.n === te.length)) {
        // Only resolve when it mentions no type parameter (unbound type
        // parameters cannot resolve outside an instantiation).
        if ([...bindings.keys()].some((name) => typeExprMentionsAny(te, [name]))) return;
        this.unify(actual, this.resolveTypeExpr(te), span, what);
        return;
      }
      this.inferFromArg(te.elem, actual.def.fixArray.elem, bindings, span, what);
      return;
    }
    // A type parameter: bind it, or check it stays consistent.
    if (te.typeArgs.length === 0 && bindings.has(te.name)) {
      const bound = bindings.get(te.name);
      if (bound === undefined) {
        bindings.set(te.name, actual);
        return;
      }
      if (!typesEqual(bound, actual)) {
        this.error(
          pinned !== undefined && pinned.has(te.name)
            ? `type parameter '${te.name}' is pinned to '${typeName(bound)}' by the explicit type arguments, but ${what} gives '${typeName(actual)}'`
            : `type parameter '${te.name}' cannot be both '${typeName(bound)}' and '${typeName(actual)}'`,
          span,
          "E0207",
        );
      }
      return;
    }
    if (te.typeArgs.length === 0) {
      // Concrete declared type: ordinary equality.
      this.unify(actual, this.resolveTypeExpr(te), span, what);
      return;
    }

    const mismatch = (): void => {
      this.error(`${what}: expected '${te.name}[...]', found '${typeName(actual)}'`, span, "E0207");
    };

    // Structural descent for the built-in generic shapes.
    if (te.name === "Array" && te.typeArgs.length === 1) {
      if (actual.kind !== "array") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.elem, bindings, span, what);
      return;
    }
    if (te.name === "Slice" && te.typeArgs.length === 1) {
      // The view's element rides the anonymous group's marker; descent binds
      // T from the argument slice's element (`first(v: Slice[T])` over a
      // Slice[i32] binds T = i32).
      if (!(actual.kind === "struct" && actual.def.slice !== undefined)) return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.def.slice.elem, bindings, span, what);
      return;
    }
    if (te.name === "Set" && te.typeArgs.length === 1) {
      if (actual.kind !== "set") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.elem, bindings, span, what);
      return;
    }
    if (te.name === "Weak" && te.typeArgs.length === 1) {
      if (actual.kind !== "weak") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.inner, bindings, span, what);
      return;
    }
    if (te.name === "Map" && te.typeArgs.length === 2) {
      if (actual.kind !== "map") return mismatch();
      this.inferFromArg(te.typeArgs[0]!, actual.key, bindings, span, what);
      this.inferFromArg(te.typeArgs[1]!, actual.val, bindings, span, what);
      return;
    }
    if ((te.name === "Option" || te.name === "Result") && actual.kind === "enum") {
      const innerCount = te.name === "Option" ? 1 : 2;
      if (actual.def.genericBase !== te.name || (actual.def.typeArgs?.length ?? 0) !== innerCount) {
        return mismatch();
      }
      te.typeArgs.forEach((argTe, i) => {
        this.inferFromArg(argTe, actual.def.typeArgs![i]!, bindings, span, what);
      });
      return;
    }
    // A user-generic struct/enum declared type: descend into the concrete
    // instantiation's recorded type arguments.
    const genericDecl = this.genericStructs.get(te.name) ?? this.genericEnums.get(te.name);
    if (genericDecl !== undefined) {
      if (te.typeArgs.length !== genericDecl.typeParams!.length) return mismatch();
      if (actual.kind !== "struct" && actual.kind !== "enum") return mismatch();
      if (actual.def.genericBase !== te.name) {
        this.error(
          `${what}: expected an instantiation of '${te.name}', found '${typeName(actual)}'`,
          span,
          "E0207",
        );
        return;
      }
      te.typeArgs.forEach((argTe, i) => {
        this.inferFromArg(argTe, actual.def.typeArgs![i]!, bindings, span, what);
      });
      return;
    }
    // Concrete declared generic shape (built-in with concrete args).
    this.unify(actual, this.resolveTypeExpr(te), span, what);
  }

  /**
   * The parameters-only fn expectation a generic call hands a deferred light
   * closure argument (see `checkGenericFnCall`). The declared parameter type
   * must be a fn type; each of ITS parameter slots resolves against the
   * bindings the call's other arguments have made so far. The return slot
   * resolves the same way, and an unbound return becomes the error-type
   * marker `checkLightClosure` reads as "the body decides" — `iter.map`'s
   * `(T) -> U` with T pinned reads `(i32) -> ?`, and the closure's body
   * binds U. Undefined answers "the closure's parameters cannot be decided
   * here" (a parameter slot still mentions an unbound parameter, or the
   * parameter is no fn type at all): the caller checks the closure without
   * an expectation and the honest E0207 wall fires.
   */
  private partialFnExpected(
    te: TypeExpr,
    bindings: Map<string, RhoType | undefined>,
  ): RhoType | undefined {
    if (te.kind !== "FnTypeExpr") return undefined;
    const params: RhoType[] = [];
    for (const p of te.params) {
      const t = this.resolveTypeExprPartial(p, bindings);
      if (t === undefined) return undefined;
      params.push(t);
    }
    const ret = this.resolveTypeExprPartial(te.ret, bindings);
    return { kind: "fn", params, ret: ret ?? { kind: "error" } };
  }

  /**
   * Resolve a type expression against a call's PARTIAL bindings: a bound
   * type parameter answers with its binding, an unbound one answers
   * undefined (the slot is not decidable yet), and every other name is
   * concrete (validated where the declaration was checked). Composite types
   * resolve slot-wise; once every slot answers, the whole resolves through
   * the ordinary path so the instantiation interns exactly like any other
   * site's (`Array[T]` with T=i32 yields the same interned `Array[i32]`).
   */
  private resolveTypeExprPartial(
    te: TypeExpr,
    bindings: Map<string, RhoType | undefined>,
  ): RhoType | undefined {
    if (te.kind === "NamedType" && te.typeArgs.length === 0) {
      if (bindings.has(te.name)) return bindings.get(te.name) ?? undefined;
      return this.resolveTypeExpr(te);
    }
    if (te.kind === "UnitType" || te.kind === "DynTypeExpr" || te.kind === "ErrorType") {
      return this.resolveTypeExpr(te);
    }
    // Composite: FnTypeExpr, TupleTypeExpr, ArrayTypeExpr, and NamedType with
    // type arguments. Every slot must resolve; any unbound parameter inside
    // leaves the whole type undecided.
    const slots: TypeExpr[] =
      te.kind === "FnTypeExpr"
        ? [...te.params, te.ret]
        : te.kind === "TupleTypeExpr"
          ? [...te.elems]
          : te.kind === "ArrayTypeExpr"
            ? [te.elem]
            : [...te.typeArgs];
    const resolved: RhoType[] = [];
    for (const slot of slots) {
      const t = this.resolveTypeExprPartial(slot, bindings);
      if (t === undefined) return undefined;
      resolved.push(t);
    }
    // All slots concrete: the ordinary resolver needs no unbound name to
    // answer, so a temporary bindings view of only the made bindings resolves
    // (and validates) the whole shape exactly like a concrete annotation.
    const prev = this.typeBindings;
    this.typeBindings = new Map(
      [...bindings].filter((entry): entry is [string, RhoType] => entry[1] !== undefined),
    );
    try {
      const whole = this.resolveTypeExpr(te);
      return whole.kind === "error" ? undefined : whole;
    } finally {
      this.typeBindings = prev;
    }
  }

  /**
   * The concrete parameter list a fn or extern signature carries: duplicate
   * names rejected, every type resolved. Shared by both declaration paths.
   */
  private collectParamSignatures(params: Param[]): FnSignature["params"] {
    const seen = new Set<string>();
    const out: FnSignature["params"] = [];
    for (const param of params) {
      if (seen.has(param.name)) {
        this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
        continue;
      }
      seen.add(param.name);
      out.push({
        name: param.name,
        type: this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      });
    }
    return out;
  }

  /**
   * Register one `extern` declaration as a module-scope function whose
   * signature carries the wasm import pair (`sig.extern`). Nothing is put in
   * `fnDecls`: the declaration has no body to check or lower, so a name that
   * resolves here never enters the body-checking or function-lowering loops —
   * its calls lower to the import by name.
   *
   * The name lives in the same table the plain functions use, so collisions
   * (extern vs extern, extern vs fn) report the same "already defined" the
   * fn-vs-fn case does, and shadowing behaves like any top-level function:
   * locals shadow it, imported modules see only their own qualified names.
   */
  private collectExternSignature(decl: ExternDecl, ordinal: number): void {
    // An extern cannot join an overload set, from either side: it imports one
    // fixed host function, so same-named functions have nothing to dispatch
    // between. (The fn-arrives-over-extern side is reported where the fn
    // joins; both spellings name the extern.)
    if (
      this.overloadSets.has(decl.name) ||
      (this.functions.has(decl.name) && this.functions.get(decl.name)!.extern === undefined)
    ) {
      this.error(
        `extern '${decl.name}' cannot join an overload set: an extern imports a single fixed host function, so same-named functions cannot overload it`,
        decl.nameSpan,
        "E0205",
      );
      return;
    }
    if (this.functions.has(decl.name) || this.genericFns.has(decl.name)) {
      this.error(`function '${decl.name}' is already defined`, decl.nameSpan);
      return;
    }
    if (decl.name.startsWith("rho_")) {
      this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
      return;
    }
    if (RESERVED_FUNCTION_NAMES.has(decl.name)) {
      this.error(
        externRestriction(
          decl.name,
          "collides with a name the module itself defines (main, _start, __rho_live_objects); pick another",
        ),
        decl.nameSpan,
        "E0202",
      );
      return;
    }
    // Type parameters are parsed for recovery, never accepted: the calls
    // monomorphize per call site, and a host import has no per-instantiation
    // function to call. Nothing is registered, so each call site's plain
    // "undefined function" follows the one pointed error.
    if (this.isGenericDecl(decl.typeParams)) {
      this.error(
        externRestriction(
          decl.name,
          "must not take type parameters — a generic extern has no host function to monomorphize to",
        ),
        decl.nameSpan,
        "E0202",
      );
      return;
    }

    const params = this.collectParamSignatures(decl.params);

    const returnType = decl.returnType
      ? this.resolveTypeExpr(decl.returnType)
      : this.ctx.unit;

    externSignatureDiagnostics(
      this,
      decl.name,
      params,
      returnType,
      decl.returnType?.span ?? decl.nameSpan,
    );

    const sig: FnSignature = {
      name: decl.name,
      nameSpan: decl.nameSpan,
      params,
      returnType,
      declSpan: decl.span,
      extern: { module: decl.module, name: decl.name, ordinal },
    };
    this.functions.set(decl.name, sig);
    this.fnOrder.push(decl.name);
  }

  collectFnSignatures(module: Module): void {
    // Externs take their declaration-order ordinal here: the index among the
    // module's externs, recorded in the signature so the IR import stubs stay
    // individually addressable and the emitted imports keep a deterministic
    // order.
    let externOrdinal = 0;
    for (const item of module.items) {
      if (item.kind === "ExternDecl") {
        this.collectExternSignature(item, externOrdinal++);
        continue;
      }
      if (item.kind !== "FnDecl") continue;
      const decl = item as FnDecl;
      this.lintName(decl.name, decl.nameSpan, "function");

      // Generic function template: not callable directly; monomorphized per
      // call site with inferred type arguments.
      if (this.isGenericDecl(decl.typeParams)) {
        if (decl.isPub && !decl.name.includes(".")) {
          this.error(exportRestriction(decl.name, "must not be generic — each call site compiles its own specialized copy, and an export has none"), decl.nameSpan, "E0201");
        }
        if (this.functions.has(decl.name) || this.overloadSets.has(decl.name)) {
          this.error(
            `cannot overload a generic function: '${decl.name}' takes type parameters and compiles one specialized copy per call site, so its name must stay unique`,
            decl.nameSpan,
            "E0205",
          );
          continue;
        }
        if (this.genericFns.has(decl.name)) {
          this.error(`function '${decl.name}' is already defined`, decl.nameSpan);
          continue;
        }
        if (decl.name.startsWith("rho_")) {
          this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
          continue;
        }
        this.validateTypeParamBounds(decl.typeParamBounds, decl.name);
        const paramNames = new Set<string>();
        for (const param of decl.params) {
          if (paramNames.has(param.name)) {
            this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
            continue;
          }
          paramNames.add(param.name);
          this.validateTypeExprInScope(param.type, decl.typeParams!, `parameter '${param.name}' of function '${decl.name}'`);
        }
        if (decl.returnType !== undefined) {
          this.validateTypeExprInScope(decl.returnType, decl.typeParams!, `return type of function '${decl.name}'`);
        }
        // A never-called generic function is never instantiated, so its body's
        // own type annotations are validated up front.
        walkBodyTypeExprs(decl.body, (te) => {
          this.validateTypeExprInScope(te, decl.typeParams!, `body of function '${decl.name}'`);
        });
        // A type parameter that appears in no parameter type is legal since
        // explicit type arguments exist: no argument can infer it, so every
        // call site must pass it in the `[T, ...]` list (`Map.new`-style
        // zero-sample constructors). A call that omits it is refused there,
        // with the cannot-infer diagnostic naming this valve.
        this.genericFns.set(decl.name, decl);
        continue;
      }

      // A second declaration under a live name is either an overload member or
      // an error. The rules (each with its own diagnostic below):
      // - a set never mixes with a generic fn or an extern;
      // - two members with the same arity and parameter types are a
      //   redefinition, not an overload (the return type cannot distinguish
      //   them either, since resolution looks only at the arguments);
      // - a `pub` fn (root module) never joins: one export per name.
      const existingSig = this.functions.get(decl.name);
      const existingSet = this.overloadSets.get(decl.name);
      if (this.genericFns.has(decl.name)) {
        this.error(
          `cannot overload a generic function: '${decl.name}' takes type parameters and compiles one specialized copy per call site, so its name must stay unique`,
          decl.nameSpan,
          "E0205",
        );
        continue;
      }
      if (existingSig !== undefined || existingSet !== undefined) {
        if (existingSig?.extern !== undefined) {
          this.error(
            `function '${decl.name}' cannot overload 'extern ${decl.name}': an extern imports a single fixed host function and cannot join an overload set`,
            decl.nameSpan,
            "E0205",
          );
          continue;
        }
        if (decl.name.startsWith("rho_")) {
          this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
          continue;
        }
        const priorMembers: OverloadMember[] =
          existingSet !== undefined
            ? existingSet.members
            : [
                {
                  mangled: decl.name,
                  sig: existingSig!,
                  decl: this.fnDecls.get(decl.name)!,
                },
              ];
        const params = this.collectParamSignatures(decl.params);
        const returnType = decl.returnType
          ? this.resolveTypeExpr(decl.returnType)
          : this.ctx.unit;
        // A slice return is legal on an overload member since the phase-2
        // law — the body enforces the parameter rule like any fn's.
        // Same shape here must not lean on typesEqual's poison law: an
        // unknown-type parameter already reports its own error, and two such
        // members are the same broken shape only when both positions err.
        const sameShape = (a: RhoType, b: RhoType): boolean =>
          a.kind === "error" || b.kind === "error" ? a.kind === b.kind : typesEqual(a, b);
        const identical = priorMembers.find(
          (m) =>
            m.sig.params.length === params.length &&
            m.sig.params.every((p, i) => sameShape(p.type, params[i]!.type)),
        );
        if (identical !== undefined) {
          this.error(
            `function '${decl.name}' is already defined with the same parameter types (${params
              .map((p) => typeName(p.type))
              .join(", ")}) -> ${typeName(returnType)}; an overload must differ in arity or parameter types`,
            decl.nameSpan,
            "E0205",
          );
          continue;
        }
        // Defaults never take part in overload resolution: resolution reads
        // only the written arguments, so a defaulted member's default could
        // never fill (the set's arity law matches exact argument counts), and
        // the one shape a default seems to serve next to an overload — a
        // member whose required prefix equals a sibling's full list — is
        // exactly the redundancy one function with trailing defaults
        // expresses. Either side carrying a default refuses the join.
        if (
          decl.params.some((p) => p.defaultValue !== undefined) ||
          priorMembers.some((m) => m.decl.params.some((p) => p.defaultValue !== undefined))
        ) {
          this.error(
            `cannot overload '${decl.name}' while default parameters are in play: resolution reads only the written arguments, so a default inside a set would never fill — write one function whose trailing parameters carry '= expr' and every call omits them there`,
            decl.nameSpan,
            "E0205",
          );
          continue;
        }
        if (
          (decl.isPub && !decl.name.includes(".")) ||
          priorMembers.some((m) => m.sig.isExport === true)
        ) {
          this.error(pubOverloadMessage(decl.name), decl.nameSpan, "E0201");
          continue;
        }
        // Join: the first member keeps the plain name; this member takes the
        // mangled one. The IR sees one callee per call site after resolution,
        // so the RC discipline is untouched.
        let set = existingSet;
        if (set === undefined) {
          set = { name: decl.name, members: priorMembers };
          this.overloadSets.set(decl.name, set);
        }
        const mangled = overloadMangledName(decl.name, params);
        const sig: FnSignature = {
          name: mangled,
          nameSpan: decl.nameSpan,
          params,
          returnType,
          declSpan: decl.span,
        };
        this.functions.set(mangled, sig);
        this.fnDecls.set(mangled, decl);
        this.fnOrder.push(mangled);
        set.members.push({ mangled, sig, decl });
        continue;
      }
      if (decl.name.startsWith("rho_")) {
        this.error(`function name '${decl.name}' is reserved`, decl.nameSpan);
        continue;
      }

      const params = this.collectParamSignatures(decl.params);

      const returnType = decl.returnType
        ? this.resolveTypeExpr(decl.returnType)
        : this.ctx.unit;
      // A value-struct (or fixed-array) result is a legal return of any
      // module-internal function — the multi-value ABI flattens the group —
      // and a SLICE result is legal since the phase-2 law: the body
      // enforces the parameter rule at every `return` and the body tail
      // (`enforceSliceReturnLaw`), and the call sites read the recorded
      // owners for the caller-scope law. The EXPORT boundary keeps its
      // refusal: `exportSignatureDiagnostics` (checked just before the
      // signature registers) reports its own wording for a `pub fn` — a
      // view never crosses the host ABI.

      // The program's entry point must be callable with nothing: zero
      // parameters, returning an integer status (i32) or a wider i64 value, or
      // unit — or a `Result[T, E]` over one of those statuses, which lowers to
      // the same scalar entry point: `Ok(v)` behaves exactly like a `v`-typed
      // main, and an `Err(e)` prints one diagnostic line to stderr rendering
      // the payload exactly the way `print` renders the same value (the Show
      // source shape for an enum) with the source site of the return that
      // produced it, then fails the run. A module without a `main` at all
      // stays allowed (rho check and rho build accept libraries); a present
      // `main` with another shape is one clear error. i64 is admitted because
      // the showcased benchmark programs return their i64 totals from main.
      if (decl.name === 'main') {
        const returnsStatus =
          returnType.kind === 'error' || mainStatusShape(returnType) !== undefined;
        if (params.length !== 0 || !returnsStatus) {
          this.error(
            `main must take no parameters and return i32, i64, unit or a Result over one of those, found (${params
              .map((p) => typeName(p.type))
              .join(', ')}) -> ${typeName(returnType)}`,
            decl.nameSpan,
          );
        }
        if (returnType.kind !== 'error') {
          const result = resultMainShape(returnType);
          if (result !== undefined) {
            const [okType, errType] = result;
            if (okType.kind !== 'prim' || !(okType.name === 'i32' || okType.name === 'i64' || okType.name === 'unit')) {
              this.error(
                `main's Result ok type must be i32, i64 or unit, found '${typeName(okType)}'`,
                decl.nameSpan,
              );
            }
            if (!isFormattable(errType) && errType.kind !== 'enum') {
              this.error(
                `main's Result error type must be a string, a printable scalar or an enum, found '${typeName(errType)}'`,
                decl.nameSpan,
              );
            }
          }
        }
      }

      const sig: FnSignature = {
        name: decl.name,
        nameSpan: decl.nameSpan,
        params,
        returnType,
        declSpan: decl.span,
      };
      // `pub fn` marks a module export — but only in the root module. An
      // imported module's items carry the `module.` prefix from the
      // flattener; its `pub` stays inert (the importing program decides what
      // is reachable), which is what lets library sources like std mark their
      // public surface freely.
      if (decl.isPub && !decl.name.includes(".")) {
        exportSignatureDiagnostics(this, decl.name, decl.nameSpan, params, returnType);
        sig.isExport = true;
      }
      this.functions.set(decl.name, sig);
      this.fnDecls.set(decl.name, decl);
      this.fnOrder.push(decl.name);
    }

    // Collect impl blocks. Generic-target impls (`impl Pair[T]`) are recorded
    // first, so concrete instantiations created while resolving the concrete
    // impls below already see the generic impls' methods.
    for (const item of module.items) {
      if (item.kind !== "ImplDecl") continue;
      if (this.isFromJsonConversionImpl(item)) {
        this.collectFromJsonImpl(item);
        continue;
      }
      if (this.isGenericImplTarget(item)) {
        this.collectGenericImplDecl(item);
      }
    }
    for (const item of module.items) {
      if (item.kind !== "ImplDecl") continue;
      if (this.isFromJsonConversionImpl(item) || this.isGenericImplTarget(item)) continue;
      this.collectImplDecl(item);
    }

    // A method name may not be declared twice for the same generic base, in
    // whichever combination of inherent and trait impl blocks: materializing
    // both would map one mangled name to two bodies.
    const bases = new Set<string>([...this.genericImpls.keys(), ...this.genericTraitImpls.keys()]);
    for (const base of bases) {
      const seen = new Map<string, string>();
      const report = (methodName: string, implName: string, nameSpan: Span): void => {
        const first = seen.get(methodName);
        if (first !== undefined) {
          this.error(
          `method '${methodName}' is already defined on '${base}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
          nameSpan,
          "E0206",
        );
          return;
        }
        seen.set(methodName, implName);
      };
      for (const impl of this.genericImpls.get(base) ?? []) {
        for (const method of impl.methods) report(method.name, "inherent", method.nameSpan);
      }
      for (const impl of this.genericTraitImpls.get(base)?.values() ?? []) {
        for (const method of impl.methods) report(method.name, impl.traitName ?? "trait", method.nameSpan);
      }
    }
  }

  /**
   * Top-level constants: the merged names register, the annotations resolve,
   * and each initializer is checked ONCE against its annotation under the
   * scalar-literal law (E0217). Runs after the type and fn collections and
   * before any body check, so every function body sees every constant. A
   * constant collides with nothing else in the value namespace: functions,
   * overload sets and other constants refuse a shared name (one name, one
   * value answer at every site), while type names are a different namespace
   * the value lookup never consults.
   */
  collectConsts(module: Module): void {
    for (const item of module.items) {
      if (item.kind !== "ConstDecl") continue;
      const decl = item;
      const prevModule = this.currentModule;
      this.currentModule = moduleOfName(decl.name);
      // The initializer's check needs a scope to resolve against; constants
      // never reference bindings (the literal law below refuses anything but
      // literals), so one empty scope suffices.
      this.pushScope();
      const type = this.resolveTypeExpr(decl.type);
      const initType = this.checkExpr(decl.init, type);
      // Literals ADAPT to their expected type, so a mismatched pair never
      // errors inside checkExpr — the annotation is the contract, and this
      // unify is the check that the initializer honors it.
      if (initType.kind !== "error" && type.kind !== "error") {
        this.unify(initType, type, decl.init.span, `constant '${decl.name}'`);
      }
      this.popScope();
      this.currentModule = prevModule;

      if (decl.name.startsWith("rho_")) {
        this.error(`constant name '${decl.name}' is reserved`, decl.nameSpan, "E0217");
      } else if (
        this.functions.has(decl.name) ||
        this.genericFns.has(decl.name) ||
        this.overloadSets.has(decl.name)
      ) {
        this.error(
          `constant '${decl.name}' collides with a function of the same name — a name cannot be both a constant and a function, since every use site must resolve to one value`,
          decl.nameSpan,
          "E0217",
        );
        // The function owns the name: every use site keeps resolving to it,
        // so the declaration never registers.
        continue;
      } else if (this.consts.has(decl.name)) {
        this.error(`constant '${decl.name}' is already defined`, decl.nameSpan, "E0217");
        // The first declaration owns the name and is already registered.
        continue;
      } else if (!this.constInitShape(decl.init)) {
        this.error(
          `constant initializer must be a literal — a number, bool, char or string literal, or a number with a leading '-' (E0217); a constant is inlined at every use site, so a computed value needs a zero-arg function or a local binding`,
          decl.init.span,
          "E0217",
        );
      }
      // Every non-colliding declaration registers, its initializer refused or
      // not: a refused one still answers its declared annotation at the use
      // sites, so the one E0217 reports per root cause and the sites never
      // re-report the declaration as an undefined name (the same
      // poison-or-answer law an error-typed annotation already follows).
      this.consts.set(decl.name, {
        name: decl.name,
        nameSpan: decl.nameSpan,
        type,
        init: decl.init,
        isPub: decl.isPub,
      });
    }
  }

  /**
   * The E0216 initializer law's shape test: a scalar literal — int, float,
   * bool, char or string — or a leading `-` over an int or float literal.
   * This is the same compile-time-value notion the fixed-array index law
   * evaluates (E0215's literal-only rule): the lowering copies the expression
   * to the use site, so only forms that lower to a constant, effect-free
   * value sequence qualify.
   */
  private constInitShape(init: Expr): boolean {
    switch (init.kind) {
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
      case "StringLitExpr":
        return true;
      case "UnaryExpr":
        return (
          init.op === "-" &&
          (init.operand.kind === "IntLitExpr" || init.operand.kind === "FloatLitExpr")
        );
      default:
        return false;
    }
  }

  // ------------------------------------------------------------------
  // Default parameter values (`fn pad(s: string, width: i32 = 0)`)
  //
  // A trailing parameter may carry `= expr`; a call may omit the argument,
  // and the CALL SITE fills the slot by evaluating the default expression
  // there (the checker clones the expression per omitting call into
  // `defaultArgs`; the lowerer lowers it right after the written arguments).
  // The declaration-time laws live in `checkParamDefaults` below:
  //
  // - the constant law (E0200): the default is one of the forms that name a
  //   compile-time value — a literal (int, float, bool, char, string, or a
  //   leading `-` on a numeric literal), a `const` item, or an enum
  //   constructor (a unit variant, or a payload variant over constant
  //   arguments). Anything with a side effect or a runtime-only name is
  //   refused: the default is inlined into every omitting call site, so it
  //   must have one fixed value to inline.
  // - the type law: the default type-checks against its parameter's type
  //   (literals adapt, exactly like a written argument). On a GENERIC
  //   function the default is checked only for constant shape at the
  //   declaration — the type check runs per call site against the
  //   INSTANTIATED parameter type (`id[i32]()` accepts `= 0`,
  //   `id[string]()` refuses it), because a template has no concrete
  //   parameter type yet. A default that mentions a type parameter is
  //   refused outright: it is one fixed constant shared by every
  //   instantiation.
  // - the surface law: defaults are a function's own call-site surface.
  //   Trait requirements, trait impl methods and externs refuse them (a
  //   call through the trait or across the host boundary reads a fixed
  //   signature that carries no default), closures cannot even spell them
  //   (the closure parameter grammar has no `=`), and an overload set
  //   refuses a defaulted member (resolution reads only the written
  //   arguments, so a default inside a set could never fill — one function
  //   with trailing defaults serves both arities).
  // ------------------------------------------------------------------

  /** The declaration-time default laws, run after the constants register. */
  checkParamDefaults(module: Module): void {
    for (const item of module.items) {
      if (item.kind === "FnDecl") {
        this.checkDeclParamDefaults(item);
      } else if (item.kind === "ImplDecl") {
        // A trait impl's methods must match the trait's requirement exactly
        // (the existing arity law already refuses a count change); the
        // refusal here keeps a same-arity default from splitting the surface
        // a bound call or a dyn receiver reads.
        const traitImpl = item.traitName !== undefined;
        for (const method of item.methods) {
          if (traitImpl) {
            this.refuseParamDefaults(
              method.params,
              "a trait impl's method signature must match the trait's requirement — a call through the trait (a bound or a dyn receiver) reads the requirement, which carries no default",
            );
          } else {
            this.checkDeclParamDefaults(method);
          }
        }
      } else if (item.kind === "TraitDecl") {
        for (const method of item.methods) {
          this.refuseParamDefaults(
            method.params,
            "a trait requirement's signature is the surface every impl and every bound call must match — defaults are one function's own call-site law, so they have no meaning here",
          );
        }
      } else if (item.kind === "ExternDecl") {
        this.refuseParamDefaults(
          item.params,
          "an extern imports one fixed host function — the wasm import takes every parameter, so an omitted argument has no default to fill",
        );
      }
    }
  }

  /** One declaration's default laws: shape, type, display text, export fold. */
  private checkDeclParamDefaults(decl: FnDecl): void {
    const isGeneric = this.isGenericDecl(decl.typeParams);
    // The registered signature (a generic template has none — instances
    // build their rows at instantiation, copying `defaultText` through).
    const sig = isGeneric ? undefined : this.functions.get(decl.name);
    // Duplicate names already reported: the signature may hold fewer rows
    // than the declaration, so index-aligned fills only run when the two
    // line up.
    const aligned = sig !== undefined && sig.params.length === decl.params.length;
    const prevModule = this.currentModule;
    this.currentModule = moduleOfName(decl.name);
    for (let i = 0; i < decl.params.length; i++) {
      const param = decl.params[i]!;
      const dflt = param.defaultValue;
      if (dflt === undefined) continue;
      if (param.isSelf) {
        this.error(
          "the receiver cannot take a default value — 'self' is written by every call's receiver, never omitted",
          dflt.span,
        );
        continue;
      }
      const what = `the default of parameter '${param.name}' of '${decl.name}'`;
      if (!this.constDefaultShape(dflt, what)) continue;
      if (isGeneric) {
        // A default that names a type parameter has no fixed value across
        // instantiations; the constant forms can only carry one through an
        // explicit type-argument list on a constructor call.
        let offender: string | undefined;
        walkDefaultCtorTypeArgs(dflt, (te) => {
          for (const tp of decl.typeParams!) {
            if (typeExprMentionsAny(te, [tp])) offender = tp;
          }
        });
        if (offender !== undefined) {
          this.error(
            `${what} cannot mention type parameter '${offender}' — a default is one fixed constant shared by every instantiation, so its type must not depend on the call's type arguments`,
            dflt.span,
          );
        }
        continue;
      }
      // Type law: checked against the declared parameter type, the same
      // expectation-literal-adaptation a written argument lives by.
      this.pushScope();
      const paramType = aligned ? sig!.params[i]!.type : this.resolveTypeExpr(param.type);
      const initType = this.checkExpr(dflt, paramType);
      if (initType.kind !== "error" && paramType.kind !== "error") {
        this.unify(initType, paramType, dflt.span, what);
      }
      this.popScope();
      if (!aligned) continue;
      sig!.params[i]!.defaultText = formatConstDefault(dflt);
      // The export fold: the value the `rho_abi` section spells so the
      // generated glue fills an omitted JS argument with the same constant.
      if (sig!.isExport === true) {
        const folded = this.foldConstDefault(dflt, paramType, decl.name, what);
        if (folded !== undefined) sig!.params[i]!.defaultValue = folded;
      }
    }
    this.currentModule = prevModule;
  }

  /**
   * The constant law for a default expression (E0200): literals (int, float,
   * bool, char, string, or a leading `-` on a numeric literal), a `const`
   * item (bare or module-qualified), or an enum constructor — a `Enum.Variant`
   * path, or a call to one whose every payload argument is itself constant.
   * These are exactly the forms that name one compile-time value, which is
   * what inlining into every omitting call site needs. The enum-constructor
   * arms accept the SHAPE (any `X.Y` path or call to one); resolving the
   * enum is the type law's business (`checkExpr` against the parameter type
   * reports an unknown enum or variant there, and at a generic function the
   * per-call-site clones do).
   */
  private constDefaultShape(expr: Expr, what: string): boolean {
    switch (expr.kind) {
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
      case "StringLitExpr":
        return true;
      case "UnaryExpr":
        if (expr.op === "-" && (expr.operand.kind === "IntLitExpr" || expr.operand.kind === "FloatLitExpr")) {
          return true;
        }
        break;
      case "IdentExpr":
        if (this.consts.has(expr.name)) return true;
        this.error(
          `${what} must be a constant expression — a literal, a 'const' item or an enum constructor; '${expr.name}' names no constant (E0200)`,
          expr.span,
        );
        return false;
      case "PathExpr": {
        if (this.consts.has(expr.segments.join("."))) return true;
        if (expr.segments.length >= 2) return true;
        this.error(
          `${what} must be a constant expression — a literal, a 'const' item or an enum constructor; '${expr.segments.join(".")}' names no constant (E0200)`,
          expr.span,
        );
        return false;
      }
      case "CallExpr":
        if (expr.callee.kind === "PathExpr" && expr.callee.segments.length >= 2) {
          for (const arg of expr.args) {
            if (!this.constDefaultShape(arg, what)) return false;
          }
          return true;
        }
        break;
    }
    this.error(
      `${what} must be a constant expression — a literal, a 'const' item or an enum constructor (E0200): a default is inlined into every call site that omits the argument, so a form with a side effect or a runtime value has nothing to inline`,
      expr.span,
    );
    return false;
  }

  /**
   * The export fold (E0201): a `pub fn`'s default must fold to a scalar or a
   * string — the `rho_abi` section spells each default's exact value so the
   * generated glue can fill an omitted JS argument, and only these two rows
   * have a boundary spelling. An enum-constructor default stays legal on
   * non-exported functions (the rho-side clones inline it); on an export it
   * is refused with the boundary's own voice.
   */
  private foldConstDefault(
    expr: Expr,
    paramType: RhoType,
    exportName: string,
    what: string,
  ): ParamDefault | undefined {
    switch (expr.kind) {
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
        return { kind: "scalar", name: this.defaultScalarName(paramType), value: this.literalScalarValue(expr) };
      case "StringLitExpr":
        return { kind: "string", value: expr.value };
      case "UnaryExpr":
        if (expr.op === "-") {
          const inner = this.foldConstDefault(expr.operand, paramType, exportName, what);
          if (inner !== undefined && inner.kind === "scalar" && typeof inner.value !== "boolean") {
            return { kind: "scalar", name: inner.name, value: -inner.value };
          }
        }
        return undefined;
      case "IdentExpr": {
        const cnst = this.consts.get(expr.name);
        return cnst !== undefined ? this.foldConstDefault(cnst.init, paramType, exportName, what) : undefined;
      }
      case "PathExpr": {
        const cnst = this.consts.get(expr.segments.join("."));
        if (cnst !== undefined) return this.foldConstDefault(cnst.init, paramType, exportName, what);
        // An enum-constructor path: no boundary spelling (the error below).
        break;
      }
    }
    this.error(
      `exported '${exportName}' takes a parameter whose default is an enum constructor — an export's default must be a scalar or string constant (E0201): the rho_abi section spells each default's value so hosts fill an omitted argument, and a constructor has no value spelling; drop the default from the export or give it a constant one`,
      expr.span,
      "E0201",
    );
    return undefined;
  }

  /** The boundary scalar row a folded default rides: the parameter's own prim name. */
  private defaultScalarName(paramType: RhoType): string {
    return paramType.kind === "prim" && paramType.name !== "unit" ? paramType.name : "i32";
  }

  /** The JS-side value of one literal node (the fold's leaf rows). */
  private literalScalarValue(expr: Expr): number | bigint | boolean {
    switch (expr.kind) {
      case "IntLitExpr":
        return expr.value;
      case "FloatLitExpr":
        return expr.value;
      case "BoolLitExpr":
        return expr.value;
      case "CharLitExpr":
        return expr.value;
      default:
        return 0;
    }
  }

  /** Refuse every default in a signature that cannot carry them. */
  private refuseParamDefaults(params: Param[], why: string): void {
    for (const param of params) {
      if (param.defaultValue !== undefined) {
        this.error(`a parameter default has no meaning here: ${why}`, param.defaultValue.span);
      }
    }
  }

  /**
   * The number of arguments a call must write: everything before the first
   * defaulted parameter. A call may pass between this and `params.length`;
   * the omitted trailing arguments fill from the defaults at the call site.
   */
  private static requiredArgCount(params: Param[]): number {
    let count = 0;
    while (count < params.length && params[count]!.defaultValue === undefined) count += 1;
    return count;
  }

  /**
   * Whether an impl block targets a user-generic type in the parameterized
   * form. Inherent impls of a generic type always are (`impl Pair[T]`, and an
   * `impl Pair[i32]` is the mis-parameterized case this reports); a trait impl
   * is the generic case only when its arguments are bare parameter names —
   * concrete arguments (`impl Show for Pair[i32]`) are the supported
   * concrete-instantiation trait impl.
   */
  private isGenericImplTarget(item: ImplDecl): boolean {
    const te = item.targetType;
    if (te.kind !== "NamedType") return false;
    const genericDecl = this.genericStructs.get(te.name) ?? this.genericEnums.get(te.name);
    if (genericDecl === undefined) return false;
    if (item.traitName === undefined) return true;
    return (
      te.typeArgs.length === genericDecl.typeParams!.length &&
      te.typeArgs.every(
        (arg, i) =>
          arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === genericDecl.typeParams![i],
      )
    );
  }

  /**
   * Record an impl block whose target is a user-generic type.
   *
   * Inherent impls are parameterized by the type's own parameters
   * (`impl Pair[T] { ... }`). Trait impls over the bare parameters
   * (`impl Shape for Box[T]`) are generic trait impl templates: they make
   * every instantiation of the type satisfy the trait (so `T: Shape` accepts
   * a `Box[...]` argument) and materialize their methods per instantiation
   * like generic inherent methods.
   */
  private collectGenericImplDecl(decl: ImplDecl): void {
    const baseName = decl.targetType.kind === "NamedType" ? decl.targetType.name : "<error>";
    // A From impl always names one concrete conversion pair: the source type
    // is spelled on the header (`From[ParseErr]`), so a generic target would
    // have to bind two independent parameter families at one `?` site, which
    // the per-instantiation lookup cannot name. Honest wall, not inference.
    if (decl.traitName === "From") {
      this.error(
        `a From impl cannot target a generic type's parameter form — write 'impl From[E] for ConcreteType' with a concrete error type; a generic body that needs the conversion names its own concrete error types at each instantiation`,
        decl.targetType.span,
        "E0219",
      );
      return;
    }
    // A Drop impl cannot be generic: the hook is recorded per concrete struct
    // def (the disposal walk dispatches on the layout's type tag), so the
    // parameterized form has no def to record it on — each instantiation
    // names its own `impl Drop for Pair[i32, i32]`.
    if (decl.traitName === "Drop") {
      this.error(
        `a Drop impl cannot target a generic type's parameter form — the hook is recorded per concrete struct, so write 'impl Drop for ${baseName}[<concrete types>]' (one impl per instantiation you need released)`,
        decl.targetType.span,
        "E0221",
      );
      return;
    }
    // A generic impl over the slice view (`impl[T] Slice[T]`) is refused like
    // the concrete form (E0216): the view's surface is the compiler's own
    // spellings, with no user-method dispatch to extend.
    if (baseName === "Slice") {
      this.error(
        `cannot impl for a slice type: a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own`,
        decl.targetType.span,
        "E0216",
      );
      return;
    }
    const genericDecl = this.genericStructs.get(baseName) ?? this.genericEnums.get(baseName)!;
    const params = genericDecl.typeParams!;

    // Every method must take `self` (same law as concrete impls): the
    // receiver is params[0] at every call path, and a method without it can
    // only produce a signature the call paths cannot honor.
    const genericTargetIsEnum = this.genericEnums.has(baseName);
    for (const method of decl.methods) {
      this.lintName(method.name, method.nameSpan, "function");
      if (method.params[0]?.isSelf !== true) {
        this.error(
          `method '${method.name}' must take 'self' as its first parameter`,
          method.nameSpan,
          "E0206",
        );
        continue;
      }
      if (method.params[0]?.mutSelf === true) {
        // Same refusal family as the concrete collector, evaluated on the
        // template: trait impls and enums refuse `mut self` at the
        // declaration. A value struct's eligibility is per-instantiation, so
        // its refusal fires where the instance materializes.
        if (decl.traitName !== undefined) {
          const templateTrait = this.traits.get(decl.traitName);
          if (templateTrait !== undefined && OPERATOR_TRAIT_NAMES.has(templateTrait.name)) {
            this.error(
              `method '${method.name}' cannot declare 'mut self': an operator impl keeps the operator laws' by-value 'self' — implement '${method.name}' with the plain 'self' the operator dispatcher forwards`,
              method.nameSpan,
              "E0218",
            );
            continue;
          }
          this.error(
            `method '${method.name}' cannot declare 'mut self' in a trait impl: trait requirements cannot spell receiver mutability — declare 'fn ${method.name}(self)' in the impl, or move the mutating method into an inherent 'impl ${baseName}[T]'`,
            method.nameSpan,
            "E0218",
          );
          continue;
        }
        if (genericTargetIsEnum) {
          this.error(
            `method '${method.name}' cannot declare 'mut self' on enum '${baseName}': an enum's payload cannot be rewritten in place — match on '${baseName}' and rebuild the variant instead`,
            method.nameSpan,
            "E0218",
          );
          continue;
        }
      }
    }

    if (decl.traitName !== undefined) {
      const traitDecl = this.traits.get(decl.traitName);
      if (traitDecl === undefined) {
        this.error(`unknown trait '${decl.traitName}'`, decl.traitNameSpan ?? decl.span, "E0206");
        return;
      }
      // Completeness against the trait is checked on the template: method
      // names and parameter counts. Return-type agreement is re-checked with
      // concrete bindings when a method materializes.
      for (const req of traitDecl.methods) {
        const impl = decl.methods.find((m) => m.name === req.name);
        if (impl === undefined) {
          this.error(
            `missing method '${req.name}' in impl '${traitDecl.name}' for '${baseName}[${params.join(", ")}]'`,
            decl.span,
            "E0206",
          );
          continue;
        }
        if (impl.params.length !== req.params.length) {
          this.error(
            `method '${req.name}' has ${impl.params.length} parameter(s), but trait '${traitDecl.name}' expects ${req.params.length}`,
            impl.nameSpan,
            "E0206",
          );
        }
      }
      // The same extra-method law as concrete impls, on the template: a
      // method the trait does not require is refused at the declaration, so
      // it never materializes per instantiation with no requirement
      // signature to conform to (the materializer only answers requirement
      // names — an extra one falls through to the call site's ordinary
      // no-method diagnostic).
      const requiredNames = traitDecl.methods.map((req) => req.name);
      for (const method of decl.methods) {
        if (!requiredNames.includes(method.name)) {
          this.error(
            `method '${method.name}' is not a requirement of trait '${traitDecl.name}'; a trait impl carries exactly its trait's requirements (${requiredNames.map((n) => `'${n}'`).join(", ")}) — move '${method.name}' into an inherent 'impl ${baseName}[${params.join(", ")}]'`,
            method.nameSpan,
            "E0222",
          );
        }
      }
      const byTrait = this.genericTraitImpls.get(baseName) ?? new Map<string, ImplDecl>();
      byTrait.set(traitDecl.name, decl);
      this.genericTraitImpls.set(baseName, byTrait);
      return;
    }

    const targetTe = decl.targetType;
    if (targetTe.kind !== "NamedType") return; // caller guarantees a named target
    let ok = targetTe.typeArgs.length === params.length;
    if (ok) {
      targetTe.typeArgs.forEach((arg, i) => {
        if (!(arg.kind === "NamedType" && arg.typeArgs.length === 0 && arg.name === params[i])) {
          this.error(
            `impl blocks for generic type '${baseName}' must be parameterized by its type parameters; write 'impl ${baseName}[${params.join(", ")}]'`,
            arg.span,
            "E0206",
          );
          ok = false;
        }
      });
    } else {
      this.error(
        `impl blocks for generic type '${baseName}' must be parameterized by its type parameters; write 'impl ${baseName}[${params.join(", ")}]'`,
        targetTe.span,
        "E0206",
      );
    }
    if (!ok) return;

    const seen = new Set<string>();
    for (const method of decl.methods) {
      if (this.isGenericDecl(method.typeParams)) {
        this.error(
          `methods of a generic impl cannot declare their own type parameters`,
          method.nameSpan,
          "E0207",
        );
      }
      if (seen.has(method.name)) {
        this.error(`duplicate method '${method.name}' in impl of '${baseName}'`, method.nameSpan, "E0206");
      }
      seen.add(method.name);
    }

    const list = this.genericImpls.get(baseName) ?? [];
    list.push(decl);
    this.genericImpls.set(baseName, list);
  }

  private collectImplDecl(decl: ImplDecl): void {
    // `impl From[E] for F`: the `?` operator's conversion surface. It shares
    // the impl machinery (the `from` method lowers like any impl method) but
    // carries its own header law — the source type rides the trait name — so
    // it collects through its own path below.
    if (decl.traitName === "From") {
      this.collectFromImpl(decl);
      return;
    }
    // Any other trait takes no type arguments on the impl header: a trait has
    // no type parameters of its own, so `impl Wrap[X] for T` spells nothing.
    if (decl.traitName !== undefined && (decl.traitTypeArgs?.length ?? 0) > 0) {
      this.error(
        `trait '${decl.traitName}' takes no type arguments on the impl header; only 'From[E]' names a source type there`,
        decl.traitNameSpan ?? decl.span,
        "E0206",
      );
      return;
    }
    // `impl Drop for S`: the destructor hook's own header law (E0221). The
    // runtime's disposal walk calls the hook — no user call site dispatches
    // it — so the whole impl is one shape: a concrete heap struct carrying
    // exactly one method `fn drop(mut self)` with no return value.
    if (decl.traitName === "Drop") {
      this.collectDropImpl(decl);
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    // An impl on a slice view is refused (E0216): the view's surface is the
    // builtin spellings (len/getUnchecked/setUnchecked, s[i], s[a..b], for)
    // — there is no user-method dispatch to extend, and the receiver's
    // borrowed-by-construction ABI has no user entry point.
    if (isSlice(targetType)) {
      this.error(
        `cannot impl for '${typeName(targetType)}': a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own`,
        decl.targetType.span,
        "E0216",
      );
      return;
    }
    const tName = typeName(targetType);

    let traitDecl: TraitDecl | undefined;
    if (decl.traitName !== undefined) {
      traitDecl = this.traits.get(decl.traitName);
      if (traitDecl === undefined) {
        this.error(`unknown trait '${decl.traitName}'`, decl.traitNameSpan ?? decl.span, "E0206");
      }
    }

    // Operator traits cannot be implemented for primitives: they keep their
    // built-in operators, and registering an `add` method on `i32` would
    // promise a shadowing the operator dispatcher never honors. Non-operator
    // trait impls on primitives keep their existing behavior. (Tuples are out
    // of reach here by construction: a tuple type has no writable name.)
    if (
      traitDecl !== undefined &&
      OPERATOR_TRAIT_NAMES.has(traitDecl.name) &&
      targetType.kind !== "struct" &&
      targetType.kind !== "enum"
    ) {
      this.error(
        `cannot impl '${traitDecl.name}' for '${tName}': primitives keep their built-in operators`,
        decl.traitNameSpan ?? decl.span,
        "E0206",
      );
      return;
    }
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    this.methods.set(tName, typeMethods);

    const prevSelf = this.currentSelfType;
    this.currentSelfType = targetType;

    const implementedNames = new Set<string>();
    const requiredNames = traitDecl !== undefined ? traitDecl.methods.map((req) => req.name) : [];
    for (const method of decl.methods) {
      this.lintName(method.name, method.nameSpan, "function");
      implementedNames.add(method.name);
      // A trait impl carries exactly the trait's requirements: the trait is
      // the whole contract, so a method outside its requirement set has no
      // law to conform to (no requirement signature to check against) and
      // nothing to dispatch through — the method belongs in an inherent
      // impl, where it is an ordinary method of the type. The refusal fires
      // before registration, so the name never reaches the method surface
      // and a call site reads the ordinary no-method diagnostic.
      if (traitDecl !== undefined && !requiredNames.includes(method.name)) {
        this.error(
          `method '${method.name}' is not a requirement of trait '${traitDecl.name}'; a trait impl carries exactly its trait's requirements (${requiredNames.map((n) => `'${n}'`).join(", ")}) — move '${method.name}' into an inherent 'impl ${tName}'`,
          method.nameSpan,
          "E0222",
        );
        continue;
      }
      // The dispatch model passes the receiver as params[0]; a method without
      // `self` cannot be called as a method, so refuse it here instead of
      // registering a signature the call paths cannot honor.
      if (method.params[0]?.isSelf !== true) {
        this.error(
          `method '${method.name}' must take 'self' as its first parameter`,
          method.nameSpan,
          "E0206",
        );
        continue;
      }
      // `mut self` on the carriers the design refuses, one diagnostic per
      // method naming its carrier and the workaround. The method is not
      // registered, so a call site cannot reach a mut signature that was
      // refused here (no cascade).
      if (method.params[0]?.mutSelf === true) {
        if (traitDecl !== undefined && OPERATOR_TRAIT_NAMES.has(traitDecl.name)) {
          this.error(
            `method '${method.name}' cannot declare 'mut self' in an impl of operator trait '${traitDecl.name}': the operator laws pin by-value 'self' (the dispatcher owns the operands it forwards) — implement '${method.name}' with the plain 'self'`,
            method.nameSpan,
            "E0218",
          );
          continue;
        }
        if (traitDecl !== undefined) {
          this.error(
            `method '${method.name}' cannot declare 'mut self' in a trait impl: trait requirements cannot spell receiver mutability (and the dyn path's by-value payload forwarding has no borrowed slot) — declare 'fn ${method.name}(self)' in the impl, or move the mutating method into an inherent 'impl ${tName}'`,
            method.nameSpan,
            "E0218",
          );
          continue;
        }
        if (targetType.kind === "enum") {
          this.error(
            `method '${method.name}' cannot declare 'mut self' on enum '${tName}': an enum's payload cannot be rewritten in place — match on '${tName}' and rebuild the variant instead`,
            method.nameSpan,
            "E0218",
          );
          continue;
        }
        if (targetType.kind === "struct" && isValueStruct(targetType)) {
          this.error(
            `method '${method.name}' cannot declare 'mut self' on value struct '${tName}': the borrowed-receiver convention rides the pointer ABI and a value struct is an inline group of scalars with no pointer — use an immutable method that returns a new value, or make '${tName}' a plain (heap) struct`,
            method.nameSpan,
            "E0218",
          );
          continue;
        }
      }
      const mangled = `${tName}__${method.name}`;
      if (this.functions.has(mangled)) {
        this.error(
          `method '${method.name}' is already defined on '${tName}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
          method.nameSpan,
          "E0206",
        );
        continue;
      }

      const paramNames = new Set<string>();
      const params: FnSignature["params"] = [];
      for (const param of method.params) {
        if (paramNames.has(param.name)) {
          this.error(`duplicate parameter name '${param.name}'`, param.nameSpan);
          continue;
        }
        paramNames.add(param.name);
        params.push({
          name: param.name,
          type: param.isSelf ? targetType : this.resolveTypeExpr(param.type),
          nameSpan: param.nameSpan,
        });
      }

      const returnType = method.returnType
        ? this.resolveTypeExpr(method.returnType)
        : this.ctx.unit;
      // A slice return is legal on an INHERENT method since the phase-2 law
      // (the body enforces the parameter rule); a trait impl's method keeps
      // the refusal — a trait requirement never spells one (E0216), because
      // the view would cross the dyn vtable, whose indirect call carries no
      // borrow marks, and an impl cannot return what its requirement forbids.
      if (traitDecl !== undefined) {
        this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan, traitDecl.name);
      }

      const sig: FnSignature = {
        name: mangled,
        nameSpan: method.nameSpan,
        params,
        returnType,
        declSpan: method.span,
        isImplMethod: true,
      };
      if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
      if (traitDecl !== undefined) sig.traitName = traitDecl.name;
      this.functions.set(mangled, sig);
      this.fnDecls.set(mangled, method);
      this.fnOrder.push(mangled);
      typeMethods.set(method.name, sig);
    }

    // Register the impl so type parameter bounds can be checked against it:
    // `T: Shape` is satisfied at an instantiation by an `impl Shape for T`.
    if (traitDecl !== undefined) {
      const byType = this.traitImpls.get(traitDecl.name) ?? new Map<string, Span>();
      if (!byType.has(tName)) byType.set(tName, decl.span);
      this.traitImpls.set(traitDecl.name, byType);
    }

    if (traitDecl !== undefined) {
      for (const req of traitDecl.methods) {
        if (!implementedNames.has(req.name)) {
          this.error(
            `missing method '${req.name}' in impl '${traitDecl.name}' for '${tName}'`,
            decl.span,
            "E0206",
          );
          continue;
        }
        const implSig = typeMethods.get(req.name);
        if (implSig !== undefined) {
          if (implSig.params.length !== req.params.length) {
            this.error(
              `method '${req.name}' has ${implSig.params.length} parameter(s), but trait '${traitDecl.name}' expects ${req.params.length}`,
              implSig.nameSpan,
              "E0206",
            );
          }
          const reqRet = req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit;
          this.refuseSliceReturnType(reqRet, req.returnType?.span ?? implSig.nameSpan, traitDecl.name);
          if (!typesEqual(implSig.returnType, reqRet)) {
            this.error(
              `method '${req.name}' returns '${typeName(implSig.returnType)}', but trait '${traitDecl.name}' expects '${typeName(reqRet)}'`,
              implSig.nameSpan,
              "E0206",
            );
          }
        }
      }
    }

    this.currentSelfType = prevSelf;
  }

  /**
   * `impl Drop for S { fn drop(mut self) { ... } }`: the destructor hook's
   * header law (E0221). The impl must target a concrete HEAP struct — a
   * value struct has no heap identity, so no release moment exists to hook
   * (E0221), an enum is refused the same way its other `mut self` methods
   * are (variants rebuild, they do not mutate in place), and a primitive or
   * a slice never had a hook surface. The block carries exactly one method
   * spelled `fn drop(mut self)` — the plain-`self` spelling is refused with
   * the fix-it (an owned receiver would release the object the walk still
   * owns), as are extra parameters and a return value. Registration rides
   * the ordinary method machinery (`S__drop`, `mutSelf`, trait `Drop`), so
   * the body checks and lowers like any mut method — the receiver enters as
   * a borrowed view the disposal walk owns — and the struct's def records
   * the mangled hook name for the emit stage's disposal walk and dead-code
   * walk. A second `impl Drop for S` collides with the first at the method
   * registry (E0206, "already defined"), one hook per struct.
   */
  private collectDropImpl(decl: ImplDecl): void {
    const traitSpan = decl.traitNameSpan ?? decl.span;
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    if (targetType.kind !== "struct") {
      this.error(
        `cannot impl 'Drop' for '${typeName(targetType)}': the drop hook rides a heap struct's release — a struct's 'fn drop(mut self)' runs when its strong count reaches zero, and '${typeName(targetType)}' has no such death to hook`,
        decl.targetType.span,
        "E0221",
      );
      return;
    }
    const def = targetType.def;
    if (isValueStruct(targetType)) {
      this.error(
        `cannot impl 'Drop' for value struct '${typeName(targetType)}': a value struct is an inline group of scalars — it is never on the heap, so its strong count never reaches zero and no hook can run; make '${typeName(targetType)}' a plain (heap) struct, or move the cleanup into a method the code calls explicitly`,
        decl.targetType.span,
        "E0221",
      );
      return;
    }
    const tName = typeName(targetType);
    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "drop") {
      this.error(
        `an impl 'Drop' for '${tName}' carries exactly one method 'fn drop(mut self)' — the runtime's disposal walk calls it when a '${tName}' value's strong count reaches zero`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0221",
      );
      return;
    }
    const selfParam = method.params[0];
    if (selfParam === undefined || !selfParam.isSelf || method.params.length !== 1) {
      this.error(
        `the drop hook takes exactly the receiver: write 'fn drop(mut self)' — no other parameters, and no return value`,
        method.params.length > 0 ? method.params[0]!.nameSpan : method.nameSpan,
        "E0221",
      );
      return;
    }
    if (selfParam.mutSelf !== true) {
      this.error(
        `the drop hook's receiver must be mutable: write 'fn drop(mut self)' — the plain 'self' spelling would hand the hook an owned reference and release the object the disposal walk still owns`,
        selfParam.nameSpan,
        "E0221",
      );
      return;
    }
    if (method.returnType !== undefined) {
      this.error(
        `the drop hook returns nothing: write 'fn drop(mut self)' without a '-> T' — the walk calls it for its effect, and its value has no reader`,
        method.returnType.span,
        "E0221",
      );
      return;
    }

    const mangled = `${tName}__drop`;
    if (this.functions.has(mangled)) {
      this.error(
        `method 'drop' is already defined on '${tName}'; impl methods are not overloadable — a method name is unique per type, and one struct carries one drop hook`,
        method.nameSpan,
        "E0206",
      );
      return;
    }

    const prevSelf = this.currentSelfType;
    this.currentSelfType = targetType;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params: [{ name: selfParam.name, type: targetType, nameSpan: selfParam.nameSpan }],
      returnType: this.ctx.unit,
      declSpan: method.span,
      mutSelf: true,
      traitName: "Drop",
      isImplMethod: true,
    };
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("drop", sig);
    this.methods.set(tName, typeMethods);
    this.currentSelfType = prevSelf;

    // Register the impl for the bounds law (`T: Drop` is satisfied by an
    // `impl Drop for T`), and record the hook on the struct's def — the emit
    // stage's disposal walk and dead-code walk both read it.
    const byType = this.traitImpls.get("Drop") ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, decl.span);
    this.traitImpls.set("Drop", byType);
    def.dropFunc = mangled;
  }

  /**
   * `impl From[E] for F { fn from(e: E) -> F { ... } }`: the `?` operator's
   * conversion surface. The header law is its own (the source type rides the
   * trait name as `From[E]`; the target type stands after `for`), and the
   * impl carries exactly one `from` method taking `e: E` (no `self`) and
   * returning `F`. The method registers like a plain mangled function, so its
   * body checks and lowers with the ordinary function machinery; the `?`
   * sites look the conversion up per instantiation in `fromImpls`.
   */
  private collectFromImpl(decl: ImplDecl): void {
    const traitSpan = decl.traitNameSpan ?? decl.span;
    if ((decl.traitTypeArgs?.length ?? 0) !== 1) {
      this.error(
        `a From impl names the source error type on the trait's header: write 'impl From[E] for F' with one type argument, and one method 'fn from(e: E) -> F'`,
        traitSpan,
        "E0219",
      );
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    if (targetType.kind !== "struct" && targetType.kind !== "enum") {
      this.error(
        `a From impl converts into a user struct or enum — '${typeName(targetType)}' has no user conversions to join`,
        decl.targetType.span,
        "E0219",
      );
      return;
    }
    const srcType = this.resolveTypeExpr(decl.traitTypeArgs![0]!);
    if (srcType.kind === "error") return;
    const tName = typeName(targetType);
    const sName = typeName(srcType);

    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "from") {
      this.error(
        `a From impl carries exactly one method 'fn from(e: ${sName}) -> ${tName}'`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0219",
      );
      return;
    }
    if (method.params.length !== 1 || method.params[0]!.isSelf) {
      this.error(
        `the 'from' method takes exactly one non-self parameter: write 'fn from(e: ${sName}) -> ${tName}' — it is a conversion function, not a method call`,
        method.nameSpan,
        "E0219",
      );
      return;
    }
    const paramType = this.resolveTypeExpr(method.params[0]!.type);
    if (paramType.kind === "error") return;
    const returnType = method.returnType
      ? this.resolveTypeExpr(method.returnType)
      : this.ctx.unit;
    if (!typesEqual(paramType, srcType) || !typesEqual(returnType, targetType)) {
      this.error(
        `the 'from' method must convert '${sName}' into '${tName}': write 'fn from(e: ${sName}) -> ${tName}'`,
        method.nameSpan,
        "E0219",
      );
      return;
    }
    this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan);

    const mangled = `${tName}__from__${sName}`;
    if (this.functions.has(mangled) || this.fromImpls.has(`${tName}\u0000${sName}`)) {
      this.error(
        `duplicate From impl: 'From[${sName}] for ${tName}' is already defined — one conversion per pair`,
        traitSpan,
        "E0219",
      );
      return;
    }

    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params: [{ name: method.params[0]!.name, type: srcType, nameSpan: method.params[0]!.nameSpan }],
      returnType: targetType,
      declSpan: method.span,
      isImplMethod: true,
    };
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    this.fromImpls.set(`${tName}\u0000${sName}`, mangled);
  }

  /**
   * The `?` conversion lookup: the mangled `from` method of the `From` impl
   * lifting `errType` into `fnErrType`, or undefined when no impl in the
   * project provides it.
   */
  private lookupFromImpl(errType: RhoType, fnErrType: RhoType): string | undefined {
    return this.fromImpls.get(`${typeName(fnErrType)}\u0000${typeName(errType)}`);
  }

  /**
   * Whether this impl header names the FromJson conversion form: the trait
   * exists and declares the one non-self `fromJson` method (the trait
   * declaration law gates the shape; a FromJson-named trait with an
   * ordinary self-taking method is just a trait).
   */
  private isFromJsonConversionImpl(decl: ImplDecl): boolean {
    if (decl.traitName === undefined) return false;
    const trait = this.traits.get(decl.traitName);
    if (trait === undefined || !tailNameIs(trait.name, "FromJson")) return false;
    const method = trait.methods.length === 1 ? trait.methods[0]! : undefined;
    return method !== undefined && method.name === "fromJson" && method.params[0]?.isSelf !== true;
  }

  /**
   * `impl json.FromJson for P { fn fromJson(v: Json) -> Result[P, JErr] }`:
   * the tree-decoding twin of the `From` conversion. The header names the
   * target type after `for`, the one method is a conversion function taking
   * `v: Json` (no `self`) and answering `Result[P, JErr]`, and it registers
   * like a plain mangled function — `P__fromJson` — so its body checks and
   * lowers with the ordinary machinery while the `T.fromJson(v)` dispatch
   * and the synthesized parents look it up in `fromJsonImpls`. The impl
   * also registers in the trait-impl registry, so a `T: FromJson` bound is
   * satisfied exactly when a conversion exists. A generic-target header is
   * refused: a generic type's conversion is the compiler-provided form (a
   * per-instantiation synthesis), and a hand-written one would have to
   * spell every instantiation itself.
   */
  private collectFromJsonImpl(decl: ImplDecl): void {
    const traitSpan = decl.traitNameSpan ?? decl.span;
    const prop = this.fromJsonTraitInfo();
    if (prop === undefined) {
      this.error(
        `the FromJson trait must declare one method 'fn fromJson(v: JSON) -> Result[_, JERR]' over the module's Json shape enum`,
        traitSpan,
        "E0206",
      );
      return;
    }
    if (this.isGenericImplTarget(decl)) {
      this.error(
        `a FromJson impl cannot target a generic type's parameter form — the compiler provides a generic type's conversions per instantiation; write the impl for a concrete type or take the synthesized one`,
        traitSpan,
        "E0206",
      );
      return;
    }
    const targetType = this.resolveTypeExpr(decl.targetType);
    if (targetType.kind === "error") return;
    if (targetType.kind !== "struct" && targetType.kind !== "enum") {
      this.error(
        `a FromJson impl decodes into a user struct or enum — '${typeName(targetType)}' has no tree decoding to join`,
        decl.targetType.span,
        "E0206",
      );
      return;
    }
    if (isSlice(targetType)) {
      this.error(
        `cannot impl for '${typeName(targetType)}': a slice exposes no user-method surface`,
        decl.targetType.span,
        "E0216",
      );
      return;
    }
    const tName = typeName(targetType);
    const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
    if (method === undefined || method.name !== "fromJson") {
      this.error(
        `a FromJson impl carries exactly one method 'fn fromJson(v: JSON) -> Result[${tName}, JERR]'`,
        decl.methods.length > 0 ? decl.methods[0]!.nameSpan : decl.span,
        "E0206",
      );
      return;
    }
    if (method.params.length !== 1 || method.params[0]!.isSelf) {
      this.error(
        `the 'fromJson' method takes exactly one non-self parameter: write 'fn fromJson(v: JSON) -> Result[${tName}, JERR]' — it is a conversion function, not a method call`,
        method.nameSpan,
        "E0206",
      );
      return;
    }
    const paramType = this.resolveTypeExpr(method.params[0]!.type);
    if (paramType.kind === "error") return;
    const returnType = method.returnType ? this.resolveTypeExpr(method.returnType) : this.ctx.unit;
    if (!typesEqual(paramType, prop.jsonType) || !typesEqual(returnType, this.ctx.getOrCreateResult(targetType, prop.jerrType))) {
      this.error(
        `the 'fromJson' method must decode the tree into '${tName}': write 'fn fromJson(v: JSON) -> Result[${tName}, JERR]'`,
        method.nameSpan,
        "E0206",
      );
      return;
    }
    this.refuseSliceReturnType(returnType, method.returnType?.span ?? method.nameSpan);

    const mangled = `${tName}__fromJson`;
    if (this.functions.has(mangled) || this.fromJsonImpls.has(tName)) {
      this.error(
        `duplicate FromJson impl: 'FromJson for ${tName}' is already defined — one conversion per type (the compiler-provided one is a fallback, never a collision)`,
        traitSpan,
        "E0206",
      );
      return;
    }

    const sig: FnSignature = {
      name: mangled,
      nameSpan: method.nameSpan,
      params: [{ name: method.params[0]!.name, type: paramType, nameSpan: method.params[0]!.nameSpan }],
      returnType,
      declSpan: method.span,
      isImplMethod: true,
    };
    sig.traitName = prop.name;
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, method);
    this.fnOrder.push(mangled);
    this.fromJsonImpls.set(tName, mangled);
    const byType = this.traitImpls.get(prop.name) ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, decl.span);
    this.traitImpls.set(prop.name, byType);
  }

  // ------------------------------------------------------------------
  // Expression checking
  // ------------------------------------------------------------------

  /** The primitive type by its range-law name (the literal-law helper). */
  private primByName(name: string): RhoType {
    return this.ctx.prim(name as PrimName);
  }

  /** Adapt an integer literal to the expected numeric type when representable. */
  private checkIntLiteral(lit: IntLitExpr, expected: RhoType | undefined): RhoType {
    const i32 = this.ctx.i32;
    const i64 = this.ctx.i64;
    const f32 = this.ctx.f32;
    const f64 = this.ctx.f64;

    if (lit.suffix === "i32") {
      if (!intFits(lit.value, "i32")) {
        this.error(intRangeMessage(lit.raw, "i32"), lit.span);
        return { kind: "error" };
      }
      return i32;
    }
    if (lit.suffix === "i64") {
      if (!intFits(lit.value, "i64")) {
        this.error(intRangeMessage(lit.raw, "i64"), lit.span);
        return { kind: "error" };
      }
      return i64;
    }
    if (
      lit.suffix === "byte" || lit.suffix === "u32" || lit.suffix === "u64" ||
      lit.suffix === "u16" || lit.suffix === "i8" || lit.suffix === "i16"
    ) {
      const name = lit.suffix;
      if (!intFits(lit.value, name)) {
        this.error(intRangeMessage(lit.raw, name), lit.span);
        return { kind: "error" };
      }
      return this.primByName(name);
    }

    // `f32`/`f64` suffixes never reach here: the lexer turns a suffixed
    // integer spelling into a float literal token, so an IntLitExpr always
    // carries an integer (or no) suffix.

    if (expected !== undefined) {
      if (expected.kind === "prim") {
        if (expected.name === "i32") {
          if (!intFits(lit.value, "i32")) {
            this.error(intRangeMessage(lit.raw, "i32"), lit.span);
            return { kind: "error" };
          }
          return i32;
        }
        if (expected.name === "i64") {
          if (!intFits(lit.value, "i64")) {
            this.error(intRangeMessage(lit.raw, "i64"), lit.span);
            return { kind: "error" };
          }
          return i64;
        }
        if (
          expected.name === "byte" || expected.name === "u32" || expected.name === "u64" ||
          expected.name === "u16" || expected.name === "i8" || expected.name === "i16"
        ) {
          // Hex range-checks like decimals under every type: the range is
          // the type's own numeric domain (the unsigned widths have no
          // bit-pattern window — `0x1FFFFFFFFu32` is an error,
          // `0xFFFFFFFFu32` spells 4294967295 legally,
          // `0xFFFFFFFFFFFFFFFFu64` spells all ones; a signed width checks
          // its signed domain — `0xFFi8` is an error, `0x7Fi8` fits).
          const name = expected.name;
          if (!intFits(lit.value, name)) {
            this.error(intRangeMessage(lit.raw, name), lit.span);
            return { kind: "error" };
          }
          return this.primByName(name);
        }
        if (expected.name === "f32" || expected.name === "f64") {
          return expected.name === "f32" ? f32 : f64;
        }
      }
    }

    // Default: i32 with range check. The signed range is the law — an
    // unannotated literal outside -2147483648..2147483647 is refused (the
    // old wrap window that turned 2147483648 into -2147483648 is gone); a
    // leading '-' folds into the literal, so the minima spell directly.
    // A positive spelling that fits an unsigned width names that width's
    // suffix in the hint — `0xFFFFFFFF` and `0xFFFFFFFFFFFFFFFF` are exactly
    // the spellings the unsigned types exist to carry.
    if (!intFits(lit.value, "i32")) {
      const uHint =
        lit.value > I32_MAX && intFits(lit.value, "u32")
          ? `; '${lit.raw}u32' spells the value as u32`
          : lit.value > I32_MAX && intFits(lit.value, "u64")
            ? `; '${lit.raw}u64' spells the value as u64`
            : "; add an 'i64' suffix or annotate the type";
      this.error(`integer literal ${lit.raw} does not fit in i32 (${I32_RANGE_TEXT})${uHint}`, lit.span);
      return { kind: "error" };
    }
    return i32;
  }

  private unify(found: RhoType, expected: RhoType, span: Span, context: string): RhoType;
  private unify(found: RhoType, expected: RhoType, span: Span, context: string, expr: Expr | undefined): RhoType;
  private unify(found: RhoType, expected: RhoType, span: Span, context: string, expr?: Expr): RhoType {
    if (found.kind === "error" || expected.kind === "error") {
      return found;
    }
    if (typesEqual(found, expected)) {
      if (expr !== undefined) this.noteRedundantWideningCast(expr, expected);
      return found;
    }
    // Implicit lossless widening: a numeric expression flows into a wider
    // slot by an inserted widening. Only the concrete primitive pairs of the
    // lattice widen — a type parameter never widens (generics infer exactly,
    // so a `T` slot keeps its argument's own type), and a narrowing slot
    // keeps today's error.
    if (expr !== undefined) {
      const to = wideningTarget(found, expected);
      if (to !== undefined) {
        this.noteRedundantWideningCast(expr, expected);
        this.recordWidening(expr, found, to);
        return expected;
      }
    }
    this.error(
      `${context}: expected '${typeName(expected)}', found '${typeName(found)}'`,
      span,
    );
    return { kind: "error" };
  }

  /**
   * Record one inserted widening at `expr` (from `found` to the wider `to`)
   * and flip the node's recorded type to the target, the same post-hoc flip
   * the dyn upcast applies. Every lowering path that reads `typeOf` — temps,
   * stores, call arguments, binop widths — then sees the wider width, and
   * the lowerer's single evalExpr hook emits the one conversion the map
   * names.
   */
  private recordWidening(expr: Expr, found: RhoType, to: PrimType): void {
    if (found.kind !== "prim") return;
    // A literal needs no conversion record: its value is exact in the wider
    // width (every i32 is an i64 value, every f32 an f64), so flipping the
    // node's recorded type alone makes the const emission spell the target
    // width directly — one instruction fewer than const-then-convert.
    if (expr.kind === "IntLitExpr" || expr.kind === "FloatLitExpr") {
      this.typeOf.set(expr, to);
      return;
    }
    this.widenings.set(expr, { from: found, to });
    this.typeOf.set(expr, to);
  }

  /**
   * The W0212 note, fired where the checker PROVES a written cast redundant:
   * `expr` sits in a slot (or under an operator) of type `slot`, and the
   * cast's operand already widens to — or already carries — that type, so
   * removing the cast leaves a program the implicit law types identically.
   * Only the consumption sites the checker decides call this; an overload
   * call's argument never does (the written cast picks the member there), so
   * every note is a true positive by construction.
   */
  private noteRedundantWideningCast(expr: Expr, slot: RhoType): void {
    if (expr.kind !== "CastExpr" || slot.kind !== "prim") return;
    const inner = this.typeOf.get(expr.expr);
    if (inner === undefined || inner.kind !== "prim") return;
    const target = expr.targetType;
    if (!typesEqual(inner, slot) && wideningTarget(inner, slot) === undefined) return;
    const targetName = typeName(
      this.resolveTypeExpr(target).kind !== "error" ? this.resolveTypeExpr(target) : slot,
    );
    this.redundantCasts.push({
      cast: expr,
      from: typeName(inner),
      to: targetName,
    });
  }

  checkExpr(expr: Expr, expected: RhoType | undefined): RhoType {
    const type = this.checkExprInner(expr, expected);
    const result = this.maybeRecordDynUpcast(expr, type, expected);
    this.typeOf.set(expr, result);
    return result;
  }

  /**
   * Implicit upcast into a `dyn Trait` position. Every place a value flows
   * into a context of type `dyn Trait` passes that expectation into
   * `checkExpr` (let annotations, assignments, call arguments, returns,
   * struct fields, enum payloads, branch tails), so this single hook covers
   * them all: a heap-typed value whose type implements the trait is accepted
   * and the site is recorded for the lowerer to box. A value that does not
   * implement the trait is reported here and poisons the expression so the
   * caller's unify does not add a second diagnostic.
   */
  private maybeRecordDynUpcast(expr: Expr, type: RhoType, expected: RhoType | undefined): RhoType {
    if (expected === undefined || expected.kind !== "dyn") return type;
    if (type.kind === "error") return type;
    if (type.kind === "dyn") return type; // identity only; sub-trait upcasts are unsupported
    if (typesEqual(type, expected)) return type;
    // A value struct never boxes (E0214): the dyn box stores one reference,
    // and an inline group of locals has no reference to store.
    if (isValueStruct(type)) {
      this.refuseValueStructPlacement(type, expr.span, "dyn box");
      return { kind: "error" };
    }
    if (!this.dynUpcastable(type)) {
      // Leave non-heap sources (and fn/weak) to the caller's unify, whose
      // message fits ("expected 'dyn Shape', found 'i32'").
      return type;
    }
    // A Show upcast materializes the compiler-provided printer for a
    // printable source on demand — the cast is a reachability site. The
    // ToJson trait carries the same law for the tree: a `dyn ToJson` cast
    // materializes the compiler-provided impl for the source type.
    if (expected.traitName === "Show") {
      this.ensureShowDefault(type, expr.span);
    } else {
      const toJson = this.toJsonTraitInfo();
      if (toJson !== undefined && expected.traitName === toJson.name) {
        this.ensureToJsonDefault(type, expr.span);
      }
    }
    if (!this.hasTraitImpl(expected.traitName, type)) {
      this.error(
        `cannot use '${typeName(type)}' as '${typeName(expected)}': '${typeName(type)}' does not implement '${expected.traitName}'`,
        expr.span,
        "E0206",
      );
      return { kind: "error" };
    }
    const entries = this.materializeDynVtable(expected.traitName, type, expr.span);
    if (entries === undefined) return { kind: "error" };
    this.dynUpcasts.set(expr, { dynType: expected, srcType: type, entries });
    return expected;
  }

  /**
   * Whether a value of this type can live as a `dyn Trait` payload: any heap
   * type except function values (which have their own object convention) and
   * weak references (not an impl receiver). Primitives qualify only when they
   * are heap-allocated (string); numbers and bool stay out — their impl
   * methods expect a pointer receiver the box does not have.
   */
  private dynUpcastable(type: RhoType): boolean {
    if (!isHeap(type)) return false;
    return type.kind === "struct" || type.kind === "enum" || type.kind === "prim";
  }

  /**
   * Materialize the vtable entries of `traitName` for `concreteType`: one
   * entry per trait method in declaration order, each pointing at the
   * concrete impl method (instantiating generic impl methods on demand).
   * Also verifies the impl's signatures match the trait's requirements —
   * a mismatch is harmless for devirtualized calls (the impl method is
   * called directly) but would corrupt a vtable-thunk forwarding.
   */
  private materializeDynVtable(traitName: string, concreteType: RhoType, span: Span): DynVtableEntry[] | undefined {
    const traitDecl = this.traits.get(traitName);
    if (traitDecl === undefined) return undefined;
    const entries: DynVtableEntry[] = [];
    for (const req of traitDecl.methods) {
      const sig = this.materializeDynImplMethod(concreteType, traitName, req, span);
      if (sig === undefined) return undefined;
      const paramTypes: RhoType[] = [];
      let mismatch = false;
      for (let i = 1; i < req.params.length; i++) {
        const reqType = this.resolveTypeExpr(req.params[i]!.type);
        const implType = sig.params[i]?.type;
        if (implType === undefined || !typesEqual(reqType, implType)) mismatch = true;
        paramTypes.push(reqType);
      }
      if (mismatch) {
        this.error(
          `method '${req.name}' of the impl '${traitName} for ${typeName(concreteType)}' does not match the trait's parameter types; the trait object's vtable would forward the wrong types`,
          span,
          "E0206",
        );
        return undefined;
      }
      entries.push({
        methodName: req.name,
        mangled: sig.name,
        paramTypes,
        returnType: sig.returnType,
      });
    }
    return entries;
  }

  /**
   * The concrete impl method behind one vtable entry. Concrete impls have
   * registered their methods up front; generic impls materialize the method
   * for this instance on demand, exactly like a devirtualized call site.
   */
  private materializeDynImplMethod(
    concreteType: RhoType,
    traitName: string,
    req: TraitMethodSig,
    span: Span,
  ): FnSignature | undefined {
    if (concreteType.kind === "struct" || concreteType.kind === "enum") {
      const base = concreteType.def.genericBase;
      if (base !== undefined && this.genericTraitImpls.get(base)?.has(traitName)) {
        const sig = this.instantiateGenericTraitMethod(concreteType, req.name, span, traitName);
        return sig ?? undefined;
      }
    }
    const sig = this.methods.get(typeName(concreteType))?.get(req.name);
    if (sig === undefined) {
      this.error(
        `'${typeName(concreteType)}' has no method '${req.name}' for the '${traitName}' vtable`,
        span,
        "E0206",
      );
      return undefined;
    }
    if (sig.traitName !== undefined && sig.traitName !== traitName) {
      this.error(
        `method '${req.name}' on '${typeName(concreteType)}' belongs to trait '${sig.traitName}', not '${traitName}'`,
        span,
        "E0206",
      );
      return undefined;
    }
    return sig;
  }

  private checkExprInner(expr: Expr, expected: RhoType | undefined): RhoType {
    switch (expr.kind) {
      case "IntLitExpr":
        return this.checkIntLiteral(expr, expected);

      case "FloatLitExpr": {
        if (expr.suffix === "f32") return this.ctx.f32;
        if (expr.suffix === "f64") return this.ctx.f64;
        if (expected !== undefined && isFloatLike(expected)) return expected;
        return this.ctx.f64;
      }

      case "BoolLitExpr":
        return this.ctx.bool;

      case "CharLitExpr":
        return this.ctx.char;

      case "StringLitExpr":
        return this.ctx.string;

      case "BytesLitExpr":
        // A bytes literal IS a Bytes: its content bytes are the object's
        // buffer, and every Bytes surface (len, get, ==, iteration) answers
        // it like any other Bytes value.
        return this.ctx.bytes;

      case "InterpStringExpr":
        return this.checkInterpStringExpr(expr);

      case "UnitLitExpr":
        return this.ctx.unit;

      case "IdentExpr":
        return this.checkIdentExpr(expr, expected);

      case "PathExpr":
        return this.checkPathExpr(expr, expected);

      case "UnaryExpr":
        return this.checkUnaryExpr(expr, expected);

      case "BinaryExpr":
        return this.checkBinaryExpr(expr, expected);

      case "CallExpr":
        return this.checkCallExpr(expr, expected);

      case "FieldExpr":
        return this.checkFieldExpr(expr);

      case "IndexExpr":
        return this.checkIndexExpr(expr);

      case "SliceExpr":
        return this.checkSliceExpr(expr);

      case "TryExpr":
        return this.checkTryExpr(expr);

      case "CastExpr":
        return this.checkCastExpr(expr);

      case "StructLitExpr":
        return this.checkStructLitExpr(expr, expected);

      case "TupleExpr":
        return this.checkTupleExpr(expr, expected);

      case "ArrayLitExpr":
        return this.checkArrayLitExpr(expr, expected);

      case "MapLitExpr":
        return this.checkMapLitExpr(expr, expected);

      case "SetLitExpr":
        return this.checkSetLitExpr(expr, expected);

      case "BlockExpr":
        return this.checkBlock(expr, expected);

      case "IfExpr":
        return this.checkIfExpr(expr, expected);

      case "MatchExpr":
        return this.checkMatchExpr(expr, expected);

      case "LoopExpr":
        return this.checkLoopExpr(expr, expected);

      case "ClosureExpr":
        return this.checkClosureExpr(expr, expected);

      case "ErrorExpr":
        return { kind: "error" };
    }
  }

  private checkIdentExpr(expr: IdentExpr, expected: RhoType | undefined): RhoType {
    const local = this.lookupLocal(expr.name);
    if (local !== undefined) {
      this.noteLocalUse(local, expr.name, expr.span);
      // A field-path view's whole-object law: outside navigation (the guard
      // is down), the root binding's VALUE cannot be consumed while any
      // field-path view over it lives — a move into a call, a copy, a
      // capture would hand the object (and with it the viewed field's
      // lifetime) to someone the view's scope does not protect. Navigation
      // (`img.w`, the walk toward `img.data.len()`) runs under the guard and
      // passes; the guards' parents decide read-vs-refusal for their own
      // shapes.
      if (this.frozenNavDepth === 0 && local.sliceFrozenPaths !== undefined && local.sliceFrozenPaths.size > 0) {
        this.error(
          `cannot use '${expr.name}': a field-path slice view is live over its fields — the object cannot move while a view borrows a field; read the fields in place or wait for the view's scope to end`,
          expr.span,
          "E0216",
        );
        return { kind: "error" };
      }
      return local.type;
    }
    // Unqualified built-in Option.None. A struct field or enum payload whose
    // type mentions Option[..]/Result[..] registers the built-in's variants in
    // the unqualified index; that must not hide the built-in fallback, so only
    // a user enum with its own `None` variant does.
    if (expr.name === "None" && !this.functions.has("None") && !this.hasUserVariantNamed("None")) {
      const optType =
        expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Option"
          ? expected
          : this.ctx.getOrCreateOption(this.ctx.i32);
      this.enumCtors.set(expr, { def: optType.def, variantIndex: 1, payloadTypes: [] });
      return optType;
    }
    // A top-level constant: every use site inlines its literal initializer,
    // so the site records the constant and answers the declared type. The
    // lowerer reads `constUses` and lowers the initializer expression at this
    // exact node — the value the literal would have produced.
    const cnst = this.consts.get(expr.name);
    if (cnst !== undefined) {
      this.constUses.set(expr, cnst);
      return cnst.type;
    }
    const fnSig = this.functions.get(expr.name);
    if (fnSig !== undefined) {
      // A bare name that names an overload set cannot become a value: there is
      // no single function to wrap, and explicit type arguments cannot pick a
      // member either (E0220). Calling with arguments resolves one.
      if (this.overloadSets.has(expr.name)) {
        const set = this.overloadSets.get(expr.name)!;
        this.error(
          `function '${expr.name}' is overloaded (${set.members
            .map((m) => overloadSigSpelling(set.name, m.sig))
            .join(", ")}); a bare function name cannot pick one — call '${expr.name}' with arguments so a member resolves`,
          expr.span,
          "E0205",
        );
        return { kind: "error" };
      }
      // First-class function value: `let f = twice;` produces a zero-capture
      // closure object wrapping the function.
      const fnType = this.ctx.internFn(
        fnSig.params.map((p) => p.type),
        fnSig.returnType,
      );
      this.fnValues.set(expr, { fnName: fnSig.name, fnType });
      return fnType;
    }
    if (this.genericFns.has(expr.name)) {
      this.error(
        `function '${expr.name}' must be called; its type arguments are inferred at the call site`,
        expr.span,
        "E0207",
      );
      return { kind: "error" };
    }
    if (expr.name === "self") {
      this.error(
        "undefined variable 'self'; 'self' names the receiver inside an impl method",
        expr.span,
      );
      return { kind: "error" };
    }
    // Attribution: when the enclosing construct's pattern bindings were
    // dropped (a failed match scrutinee, a pattern that resolved to nothing),
    // a name that pattern WOULD have bound is not an independent mistake —
    // the message names the cause and the diagnostic is marked downstream,
    // so one root cause stops reading as a second bug in this file.
    const loose = this.loosePatternBindings;
    if (loose !== undefined && loose.names.has(expr.name)) {
      const diag = this.error(
        `undefined variable '${expr.name}'; ${loose.reason}, so ${loose.binding} did not bind '${expr.name}' — fix that error first`,
        expr.span,
      );
      if (diag !== undefined) diag.downstream = true;
      return { kind: "error" };
    }
    // A typo one edit from a name this scope holds earns the did-you-mean
    // clause; a name nothing sits close to keeps the plain message.
    this.error(`undefined variable '${expr.name}'${this.suggestClause(expr.name)}`, expr.span);
    return { kind: "error" };
  }

  /**
   * The builtin static-call heads: the constructor sugar's type names
   * (`Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()`, `Weak.new(v)`)
   * and the primitive types that carry static functions (`f64.fromBits(b)`,
   * `f32.fromBits(b)`, the string namespace's conversions). With `.` the
   * one separator these spell like any other dot chain, so the fixed
   * resolution order routes them to the same FieldExpr shape the postfix
   * parser always built for the sugar — after locals, before/after the enum
   * heads as each surface needs. User declarations cannot take these names
   * (typeNameTaken rejects them), so a plain name check is sound.
   */
  private isStaticSugarHead(head: string): boolean {
    return (
      head === "Array" || head === "Map" || head === "Set" || head === "Bytes" ||
      head === "Weak" || head === "f64" || head === "f32" || head === "string"
    );
  }

  /**
   * Whether `Head.Variant` names a real enum constructor, without emitting
   * anything — the silent probe the greedy dot chains need: `Option.None
   * .unwrap()` parses as ONE three-segment chain, and the resolution has to
   * discover that the first two segments are the constructor while the rest
   * is an ordinary method walk.
   */
  private enumCtorProbe(enumName: string, variantName: string): boolean {
    const type = this.ctx.lookup(enumName);
    if (type?.kind === "enum") return type.def.variants.some((v) => v.name === variantName);
    if (enumName === "Option") return variantName === "Some" || variantName === "None";
    if (enumName === "Result") return variantName === "Ok" || variantName === "Err";
    const genericDecl = this.genericEnums.get(enumName);
    return genericDecl !== undefined && genericDecl.variants.some((v) => v.name === variantName);
  }

  /**
   * Split a greedy dot chain at an enum-constructor prefix: the first two
   * segments become the constructor path (the node the enum side tables
   * key on), the remaining segments an ordinary field walk over its value.
   * In place, the way every desugar here works — the node's parents hold it
   * by identity. Only for chains of three or more segments whose head names
   * no local: a local head is always a field walk from the first dot.
   */
  private splitCtorHeadChain(expr: PathExpr): boolean {
    // Exactly three: a constructor, then one step over its value. Longer
    // chains keep the too-many-segments voice — the constructor shape is
    // bounded, and a fourth segment is the shape error, not a walk.
    if (expr.segments.length !== 3) return false;
    if (!this.enumCtorProbe(expr.segments[0]!, expr.segments[1]!)) return false;
    const spans = expr.segmentSpans;
    const inner: PathExpr = {
      kind: "PathExpr",
      segments: [expr.segments[0]!, expr.segments[1]!],
      ...(spans !== undefined ? { segmentSpans: [spans[0]!, spans[1]!] } : {}),
      span: spans?.[1] ?? expr.span,
    };
    let object: Expr = inner;
    for (let i = 2; i < expr.segments.length - 1; i++) {
      const field = expr.segments[i]!;
      const fieldSpan = spans?.[i] ?? expr.span;
      object = {
        kind: "FieldExpr",
        object,
        field,
        fieldSpan,
        span: { start: i === 2 ? inner.span.start : object.span.start, end: fieldSpan.end },
      };
    }
    const record = expr as unknown as Record<string, unknown>;
    record.kind = "FieldExpr";
    record.object = object;
    record.field = expr.segments[expr.segments.length - 1]!;
    record.fieldSpan = spans?.[spans.length - 1] ?? expr.span;
    record.span = expr.span;
    delete record.segments;
    delete record.segmentSpans;
    return true;
  }

  /**
   * Rewrite a PathExpr into the FieldExpr chain it means under the fixed
   * resolution order's first answer (a local binding of the head), in place
   * — the node's parents hold it by identity, and the checker's side tables
   * key on that identity. `x.y.z` over a local `x` becomes
   * FieldExpr(FieldExpr(IdentExpr x, y), z); the parsed segment spans ride
   * along as the chain's fieldSpans, so hover, go-to-definition and rename
   * stay pointed at the segment that was written.
   */
  private desugarPathToFieldChain(expr: PathExpr): void {
    const segments = expr.segments;
    const spans = expr.segmentSpans;
    const record = expr as unknown as Record<string, unknown>;
    let object: Expr = {
      kind: "IdentExpr",
      name: segments[0]!,
      span: spans?.[0] ?? expr.span,
    };
    for (let i = 1; i < segments.length - 1; i++) {
      const field = segments[i]!;
      const fieldSpan = spans?.[i] ?? expr.span;
      object = {
        kind: "FieldExpr",
        object,
        field,
        fieldSpan,
        span: { start: object.span.start, end: fieldSpan.end },
      };
    }
    const last = segments.length - 1;
    record.kind = "FieldExpr";
    record.object = object;
    record.field = segments[last]!;
    record.fieldSpan = spans?.[last] ?? expr.span;
    record.span = expr.span;
    delete record.segments;
    delete record.segmentSpans;
  }

  /**
   * The too-many-segments voice for a path that survived the driver's
   * rewrite with a module-shaped head (`module.Enum.Variant` with the module
   * forgotten): the forgotten-import hint when the head names a unit the
   * host enumerated, the grammar voice otherwise.
   */
  private tooManySegmentsError(segments: string[], span: Span): void {
    const head = segments[0]!;
    const hint = this.moduleHints?.get(head);
    if (hint !== undefined && hint !== "") {
      // The message names the head (`sort`), so the span underlines the head
      // segment alone — the whole `sort.byCmp` would underline a callee the
      // diagnostic never blamed.
      this.error(
        `unknown name '${head}' — ${hint} exists but is not imported; add 'import "${hint}";'`,
        headSegmentSpan(span, head),
      );
      return;
    }
    this.error(
      `path '${segments.join(".")}' has too many segments; at most module.Type.Variant is supported`,
      span,
      "E0209",
    );
  }

  private checkPathExpr(expr: PathExpr, expected: RhoType | undefined): RhoType {
    // The fixed resolution order, first answer: a local binding of the head.
    // `x.y` under a local `x` is field/method access on it — desugared in
    // place into the ordinary field chain, so every downstream surface (the
    // side tables the lowerer reads, the LSP's span-true hovers) sees the
    // exact shape the postfix parser builds for an `expr.field` read. A
    // top-level constant answers the same way: `LABEL.len()` reads the
    // constant's inlined value.
    if (this.lookupLocal(expr.segments[0]!) !== undefined || this.consts.has(expr.segments[0]!)) {
      this.desugarPathToFieldChain(expr);
      return this.checkFieldExpr(expr as unknown as FieldExpr);
    }
    if (expr.segments.length === 2) {
      const enumName = expr.segments[0]!;
      const variantName = expr.segments[1]!;
      if (enumName === "Option" && variantName === "None") {
        const optType =
          expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Option"
            ? expected
            : this.ctx.getOrCreateOption(this.ctx.i32);
        this.enumCtors.set(expr, { def: optType.def, variantIndex: 1, payloadTypes: [] });
        return optType;
      }
      // The builtin constructor sugar heads (`Array.new` read as a value —
      // an error shape, but the same one the FieldExpr spelling reports, so
      // the unified syntax keeps one voice per mistake).
      if (this.isStaticSugarHead(enumName)) {
        this.desugarStaticHead(expr);
        return this.checkFieldExpr(expr as unknown as FieldExpr);
      }
      // Under a fn-type expectation the variant resolves against the fn's
      // RETURN enum (the constructor's result type), not the fn type itself.
      const ctorExpected = expected !== undefined && expected.kind === "fn" ? expected.ret : expected;
      const info = this.resolveEnumCtor(enumName, variantName, expr.span, ctorExpected);
      if (info !== undefined) {
        // Variants as functions: a single-payload variant spelled where the
        // expected type is the fn type `(P) -> Enum` IS the constructor (the
        // method-value shape — a zero-capture closure whose hoisted body
        // allocates the variant). Zero-payload variants keep their ordinary
        // value spelling below; any other payload count refuses.
        if (
          info.payloadTypes.length === 1 &&
          expected !== undefined &&
          expected.kind === "fn" &&
          expected.ret.kind === "enum" &&
          typesEqual(expected.ret, { kind: "enum", def: info.def }) &&
          expected.params.length === 1 &&
          typesEqual(info.payloadTypes[0]!, expected.params[0]!)
        ) {
          this.variantCtorValues.set(expr, {
            def: info.def,
            variantIndex: info.variantIndex,
            payloadTypes: info.payloadTypes,
            fnType: expected,
          });
          return expected;
        }
        this.enumCtors.set(expr, info);
        if (info.payloadTypes.length > 0) {
          const count = info.payloadTypes.length;
          // A built-in instantiation's def name carries the default type
          // arguments (`Option[i32]`) the user never wrote; the generic base
          // is the spelling that matches the site.
          const defDisplay = info.def.genericBase ?? info.def.name;
          this.error(
            count === 1
              ? `variant '${defDisplay}.${info.def.variants[info.variantIndex]!.name}' has a payload; call it like a function`
              : `variant '${defDisplay}.${info.def.variants[info.variantIndex]!.name}' has ${count} payloads; call it like a function`,
            expr.span,
            "E0205",
          );
        }
        return { kind: "enum", def: info.def };
      }
      return { kind: "error" };
    }
    // A constructor prefix under further dots (`Option.None.unwrap()`) is a
    // ctor value with an ordinary method walk over it — split and read as
    // the field chain it is.
    if (this.splitCtorHeadChain(expr)) {
      return this.checkFieldExpr(expr as unknown as FieldExpr);
    }
    // `module.Enum.Variant` only parses into a value when the head is an
    // imported module (the driver collapses the module segment); with the
    // module forgotten, the too-many-segments shape is really the
    // forgotten-import one — say that instead when the head names a unit the
    // host enumerated, and keep the grammar voice for everything else.
    this.tooManySegmentsError(expr.segments, expr.span);
    return { kind: "error" };
  }

  /**
   * Rewrite a static-sugar-headed PathExpr into the FieldExpr shape the
   * constructor-sugar machinery resolves (`Array.new` → FieldExpr over the
   * bare `Array` head), in place. The head names no local (the fixed order's
   * first answer already passed) and no user declaration can take these
   * names.
   */
  private desugarStaticHead(expr: PathExpr): void {
    const spans = expr.segmentSpans;
    const record = expr as unknown as Record<string, unknown>;
    record.kind = "FieldExpr";
    record.object = { kind: "IdentExpr", name: expr.segments[0]!, span: spans?.[0] ?? expr.span };
    record.field = expr.segments[expr.segments.length - 1]!;
    record.fieldSpan = spans?.[spans.length - 1] ?? expr.span;
    record.span = expr.span;
    delete record.segments;
    delete record.segmentSpans;
  }

  private checkTryExpr(expr: TryExpr): RhoType {
    const innerType = this.checkExpr(expr.expr, undefined);
    if (innerType.kind === "error") return innerType;
    // The operand kind picks the law. A Result rides with the From
    // conversion (the original path below); an Option rides same-kind only —
    // Some(v) unwraps to v, None returns None — with no From involvement and
    // no cross-kind bridge: an Option in a Result-returning function (and
    // the reverse) stays refused, the message naming both kinds.
    const isOptionOperand =
      innerType.kind === "enum" &&
      innerType.def.genericBase === "Option" &&
      !!innerType.def.typeArgs &&
      innerType.def.typeArgs.length === 1;
    const isResultOperand =
      innerType.kind === "enum" &&
      innerType.def.genericBase === "Result" &&
      !!innerType.def.typeArgs &&
      innerType.def.typeArgs.length === 2;
    if (!isOptionOperand && !isResultOperand) {
      this.error(
        `operator '?' requires a Result[T, E] or Option[T] value, found '${typeName(innerType)}'`,
        expr.span,
      );
      return { kind: "error" };
    }

    const fnRet = this.fnCtx?.sig.returnType;
    const retIsOption =
      fnRet !== undefined &&
      fnRet.kind === "enum" &&
      fnRet.def.genericBase === "Option" &&
      !!fnRet.def.typeArgs &&
      fnRet.def.typeArgs.length === 1;
    const retIsResult =
      fnRet !== undefined &&
      fnRet.kind === "enum" &&
      fnRet.def.genericBase === "Result" &&
      !!fnRet.def.typeArgs &&
      fnRet.def.typeArgs.length === 2;

    if (isOptionOperand) {
      if (!retIsOption) {
        // The pointed cross-kind refusal: both kinds named, the law stated.
        const tail =
          fnRet === undefined
            ? ""
            : retIsResult
              ? ` — this function returns '${typeName(fnRet)}'; '?' does not convert between Option and Result`
              : ` — this function returns '${typeName(fnRet)}'`;
        this.error(
          `operator '?' on '${typeName(innerType)}' needs a function returning Option[R]${tail}`,
          expr.span,
        );
        return { kind: "error" };
      }
      const optType = innerType as EnumType;
      const okType = optType.def.typeArgs![0]!;
      this.tryInfos.set(expr, {
        resultType: optType,
        okType,
        // None has no payload: the absent arm allocates the function's None
        // and nothing is extracted (errType is unit so no extraction runs).
        errType: this.ctx.unit,
        fnRetType: fnRet as EnumType,
      });
      return okType;
    }

    if (!retIsResult) {
      const inner = innerType as EnumType;
      this.error(
        retIsOption
          ? `operator '?' on '${typeName(inner)}' needs a function returning Result[_, E] — this function returns '${typeName(fnRet)}'; '?' does not convert between Option and Result`
          : `operator '?' can only be used in a function returning Result[_, E]`,
        expr.span,
      );
      return { kind: "error" };
    }
    const resType = innerType as EnumType;
    const retEnum = fnRet as EnumType;
    const okType = resType.def.typeArgs![0]!;
    const errType = resType.def.typeArgs![1]!;
    const fnErrType = retEnum.def.typeArgs![1]!;
    if (!typesEqual(errType, fnErrType)) {
      // Cross-error-type `?`: a From impl in scope lifts the operand's error
      // into the function's. Without one the wall is pointed — the diagnostic
      // names both sides and the impl header that would bridge them.
      const fromFn = this.lookupFromImpl(errType, fnErrType);
      if (fromFn === undefined) {
        this.error(
          `incompatible error type in '?': expected '${typeName(fnErrType)}', found '${typeName(errType)}' — no From[${typeName(errType)}] for ${typeName(fnErrType)}; write 'impl From[${typeName(errType)}] for ${typeName(fnErrType)}' with a 'from' method, or convert before the '?'`,
          expr.span,
        );
        return { kind: "error" };
      }
      this.tryInfos.set(expr, {
        resultType: resType,
        okType,
        errType,
        fnRetType: retEnum,
        fromFn,
        convertedErrType: fnErrType,
      });
      return okType;
    }

    this.tryInfos.set(expr, {
      resultType: resType,
      okType,
      errType,
      fnRetType: retEnum,
    });
    return okType;
  }

  /**
   * `expr as Target`: a numeric/char conversion checked against CAST_TARGETS.
   * Casts never involve heap types, so lowering needs no RC handling.
   */
  private checkCastExpr(expr: CastExpr): RhoType {
    const targetType = this.resolveTypeExpr(expr.targetType);
    const fromType = this.checkExpr(expr.expr, undefined);
    if (targetType.kind === "error") return targetType;
    if (fromType.kind === "error") return fromType;

    // `expr as dyn Trait`: the upcast that boxes a concrete impl value. The
    // same rules as the implicit coercion apply, plus the dyn-source cases:
    // identity re-wraps (the box is rebuilt; cheap and obvious) and a
    // different trait is the unsupported sub-trait upcast.
    if (targetType.kind === "dyn") {
      return this.checkDynCastExpr(expr, targetType, fromType);
    }
    if (fromType.kind === "dyn") {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': downcasting a trait object is not supported`,
        expr.span,
      );
      return { kind: "error" };
    }

    // V128 takes no `as` casts in either position: lanes move through
    // extract/replace and splat, never through the scalar cast table.
    if (isV128(targetType) || isV128(fromType)) {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': V128 has no casts — use ${isV128(targetType) ? "f32x4Splat/i32x4Splat" : "extractLane methods"} to move values across the scalar/vector line`,
        expr.span,
      );
      return { kind: "error" };
    }

    // Function values are heap identities with no numeric meaning; `as` is
    // defined only between numeric types and char/byte.
    if (targetType.kind === "fn" || fromType.kind === "fn") {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': function types cannot be cast with 'as'`,
        expr.span,
      );
      return { kind: "error" };
    }

    // `c as string`: the one cast whose answer is a heap value. The char's
    // UTF-8 encoding becomes a fresh one-character string — the same helper
    // (`rho_fmt_char`) the formatter's scalar path calls — so no new runtime
    // exists for it. It is the string-ification the interpolation `"\${c}"`
    // spelled, without the wrapper.
    if (
      fromType.kind === "prim" &&
      fromType.name === "char" &&
      targetType.kind === "prim" &&
      targetType.name === "string"
    ) {
      return targetType;
    }

    // A castable scalar: i32, i64, f32, f64, byte, char. bool/string/unit and
    // every heap type are excluded, in either position of the cast.
    const castable = (t: RhoType): t is PrimType =>
      t.kind === "prim" && CAST_TARGETS[t.name] !== undefined;

    if (castable(fromType) && castable(targetType)) {
      const from = fromType.name;
      const to = targetType.name;

      if (from === to) {
        // Identity cast on a scalar type (`x as i32` when x is already i32).
        return targetType;
      }

      const targets = CAST_TARGETS[from];
      if (targets !== undefined && targets.includes(to)) {
        return targetType;
      }

      // Specific, actionable reasons for the pairs people are most likely to try.
      if (to === "char" && (from === "i32" || from === "i64")) {
        this.error(
          `cannot cast '${from}' to 'char': a char must stay a valid Unicode scalar value; cast to byte first for the Latin-1 range`,
          expr.span,
        );
        return { kind: "error" };
      }
      if (to === "char" && (from === "f32" || from === "f64")) {
        this.error(
          `cannot cast '${from}' to 'char': only byte can be cast to char (Latin-1)`,
          expr.span,
        );
        return { kind: "error" };
      }
      if (from === "char" && (to === "f32" || to === "f64")) {
        this.error(
          `cannot cast 'char' to '${to}': cast to i32 first`,
          expr.span,
        );
        return { kind: "error" };
      }

      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}'`,
        expr.span,
      );
      return { kind: "error" };
    }

    this.error(
      `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': casts are only defined between numeric types and char/byte`,
      expr.span,
    );
    return { kind: "error" };
  }

  /**
   * `expr as dyn Trait`. A concrete heap value whose type implements the
   * trait is recorded as an upcast site (the lowerer boxes it); a value that
   * already is a `dyn` of the same trait re-wraps into a fresh box; any
   * other source — a different trait's object (sub-trait upcasts are
   * unsupported), a scalar, a function value — is a compile error.
   */
  private checkDynCastExpr(expr: CastExpr, targetType: DynType, fromType: RhoType): RhoType {
    if (fromType.kind === "dyn") {
      if (typesEqual(fromType, targetType)) {
        return targetType;
      }
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': upcasting between trait objects (dyn Sub to dyn Super) is not supported`,
        expr.span,
      );
      return { kind: "error" };
    }
    if (isValueStruct(fromType)) {
      this.refuseValueStructPlacement(fromType, expr.span, "dyn box");
      return { kind: "error" };
    }
    if (!this.dynUpcastable(fromType)) {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': only a value whose type implements '${targetType.traitName}' can become a trait object`,
        expr.span,
        "E0206",
      );
      return { kind: "error" };
    }
    // Same reachability law as the implicit coercion above (the ToJson tree
    // impl materializes for its trait's cast like Show's printer does).
    if (targetType.traitName === "Show") {
      this.ensureShowDefault(fromType, expr.span);
    } else {
      const toJson = this.toJsonTraitInfo();
      if (toJson !== undefined && targetType.traitName === toJson.name) {
        this.ensureToJsonDefault(fromType, expr.span);
      }
    }
    if (!this.hasTraitImpl(targetType.traitName, fromType)) {
      this.error(
        `cannot cast '${typeName(fromType)}' to '${typeName(targetType)}': '${typeName(fromType)}' does not implement '${targetType.traitName}'`,
        expr.span,
        "E0206",
      );
      return { kind: "error" };
    }
    const entries = this.materializeDynVtable(targetType.traitName, fromType, expr.span);
    if (entries === undefined) return { kind: "error" };
    this.dynUpcasts.set(expr, { dynType: targetType, srcType: fromType, entries });
    return targetType;
  }

  private resolveEnumCtor(
    enumName: string,
    variantName: string,
    span: Span,
    expected?: RhoType,
  ): EnumCtorInfo | undefined {
    const type = this.ctx.lookup(enumName);
    if (type === undefined || type.kind !== "enum") {
      // A user-generic enum referenced by its bare name resolves against the
      // expected type, the only place the type arguments can come from.
      const genericDecl = this.genericEnums.get(enumName);
      if (genericDecl !== undefined) {
        if (
          expected !== undefined &&
          expected.kind === "enum" &&
          expected.def.genericBase === enumName
        ) {
          const def = expected.def;
          const index = def.variants.findIndex((v) => v.name === variantName);
          if (index === -1) {
            this.error(this.noVariantMessage(def.name, variantName, def.variants), span);
            return undefined;
          }
          return { def, variantIndex: index, payloadTypes: def.variants[index]!.payloads };
        }
        this.error(
          `cannot infer the type arguments of generic enum '${enumName}' for '${enumName}.${variantName}'; add a type annotation mentioning '${enumName}[...]'`,
          span,
          "E0207",
        );
        return undefined;
      }
      // The built-in generic enums (`Option`, `Result`) carry no declaration:
      // their bare name resolves against the expected instantiation the same
      // way a user-generic enum does, so `Result.Err` can name the
      // constructor where the expected type pins the type arguments.
      if (
        expected !== undefined &&
        expected.kind === "enum" &&
        expected.def.genericBase === enumName
      ) {
        const def = expected.def;
        const index = def.variants.findIndex((v) => v.name === variantName);
        if (index === -1) {
          this.error(this.noVariantMessage(def.name, variantName, def.variants), span);
          return undefined;
        }
        return { def, variantIndex: index, payloadTypes: def.variants[index]!.payloads };
      }
      // The built-in generic enums (`Option`, `Result`) carry no declaration
      // and no expected instantiation here (the value spelling `Option.Some`
      // as a bare name, say): resolve against the default instantiation so a
      // payload variant keeps the ordinary "call it like a function" voice
      // below instead of claiming the enum unknown, and a miss keeps the
      // no-such-variant voice.
      if (enumName === "Option" || enumName === "Result") {
        const def =
          enumName === "Option"
            ? this.ctx.getOrCreateOption(this.ctx.i32).def
            : this.ctx.getOrCreateResult(this.ctx.i32, this.ctx.i32).def;
        const index = def.variants.findIndex((v) => v.name === variantName);
        if (index === -1) {
          this.error(this.noVariantMessage(enumName, variantName, def.variants), span);
          return undefined;
        }
        return { def, variantIndex: index, payloadTypes: def.variants[index]!.payloads };
      }
      // The message names the enum (`unknown name 'sort'`, `'sort' is a
      // function, ...`), so the span underlines the enum's segments of the
      // path — the variant the diagnostic never blamed stays out of it. The
      // variant rides along for the module row: a path that skipped the type
      // level (`vec.Red`) names the enum carrying it when exactly one does.
      this.error(this.notAnEnumName(enumName, variantName), headSegmentSpan(span, enumName));
      return undefined;
    }
    const index = type.def.variants.findIndex((v) => v.name === variantName);
    if (index === -1) {
      this.error(this.noVariantMessage(enumName, variantName, type.def.variants), span);
      return undefined;
    }
    const payloadTypes = type.def.variants[index]!.payloads;
    return { def: type.def, variantIndex: index, payloadTypes };
  }

  /** `"${a + 1}"`: every embedded expression must be of a type that can be written as text. */
  private checkInterpStringExpr(expr: InterpStringExpr): RhoType {
    for (const part of expr.parts) {
      if (part.kind !== "expr") continue;
      const type = this.checkExpr(part.expr, undefined);
      if (type.kind === "error") continue;
      if (!isFormattable(type)) {
        // Not a scalar: the piece renders through the Show trait when the
        // type carries it (a user impl, or a default printer a site
        // materializes); the refusal names Show for every type that could
        // implement it, and keeps the plain wording where implementing it is
        // not a thing (`unit`, `V128`, `weak`, function values, a foreign
        // trait object) so the pins stay put.
        const show = this.resolveShow(type, part.expr.span);
        if (show !== undefined) {
          this.showCalls.set(part.expr, show);
        } else if (this.showableTypeName(type) !== undefined) {
          this.error(
            `cannot put a value of type '${typeName(type)}' in a string; implement 'Show' (fn show(self) -> string) to print it`,
            part.expr.span,
          );
          continue;
        } else {
          this.error(
            `cannot put a value of type '${typeName(type)}' in a string; only numbers, bool, char and string can be embedded`,
            part.expr.span,
          );
          continue;
        }
      }
      if (part.spec !== undefined) this.checkInterpFormatSpec(part.spec, type);
    }
    return this.ctx.string;
  }

  /**
   * Whether a parsed `${expr:spec}` applies to the embedded expression's type.
   * The knobs carry std/fmt `Spec`'s own semantics: a precision truncates a
   * string and pins a float's digits and is ignored by integers; the radix
   * types (`x` `X` `o` `b`) redefine the number system and are refused
   * everywhere but on the integer types, the exponent types (`e` `E`)
   * everywhere but on the floats; `#` prefixes the radix form and dies
   * without one; `,` groups a number's digits. `bool` and `char` have no
   * number law at all: anything beyond a width and an alignment is refused
   * with a pointed message rather than silently ignored. A dynamic width or
   * precision (`${expr}`) is checked like any expression and pinned to i32 —
   * the runtime formatter reads it as a word.
   */
  private checkInterpFormatSpec(spec: InterpFormatSpec, type: RhoType): void {
    const name = type.kind === "prim" ? type.name : undefined;
    const isInteger =
      name === "i32" || name === "i64" || name === "byte" || name === "u32" ||
      name === "u64" || name === "u16" || name === "i8" || name === "i16";
    const isFloat = name === "f64" || name === "f32";
    const radixType = spec.type === "x" || spec.type === "X" || spec.type === "o" || spec.type === "b";
    if (spec.widthExpr !== undefined) {
      const widthType = this.checkExpr(spec.widthExpr, this.ctx.i32);
      if (widthType.kind !== "error" && !typesEqual(widthType, this.ctx.i32)) {
        this.error(
          `a dynamic format-spec width must be i32, found '${typeName(widthType)}'`,
          spec.widthExpr.span,
        );
      }
    }
    if (spec.precExpr !== undefined) {
      const precType = this.checkExpr(spec.precExpr, this.ctx.i32);
      if (precType.kind !== "error" && !typesEqual(precType, this.ctx.i32)) {
        this.error(
          `a dynamic format-spec precision must be i32, found '${typeName(precType)}'`,
          spec.precExpr.span,
        );
      }
    }
    if (spec.type !== undefined && radixType && !isInteger) {
      this.error(
        `radix spec '${spec.type}' applies to integers (i32, i64, byte, u32, u64, u16, i8 and i16) only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if ((spec.type === "e" || spec.type === "E") && !isFloat) {
      this.error(
        `exponent spec '${spec.type}' applies to f64 and f32 only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if (spec.prefix && !(isInteger && radixType)) {
      this.error(
        isInteger
          ? `the '#' prefix needs a radix type (x, X, o or b), found '${spec.type ?? "none"}'`
          : `the '#' prefix applies to integers (i32, i64 and byte) only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if (spec.group && !isInteger && !isFloat) {
      this.error(
        `the ',' grouping applies to numbers only, found '${typeName(type)}'`,
        spec.span,
      );
      return;
    }
    if (name === "bool" || name === "char" || name === "string") {
      let offender: string | undefined;
      if (spec.plus) offender = "'+'";
      else if (spec.zero) offender = "'0'";
      else if (spec.group) offender = "','";
      else if (spec.prefix) offender = "'#'";
      else if (spec.type !== undefined) offender = `'${spec.type}'`;
      else if (spec.hasPrec && name !== "string") offender = "'.N'";
      if (offender !== undefined) {
        this.error(
          `format spec ${offender} does not apply to '${name}'; only a width and an alignment do`,
          spec.span,
        );
      }
    }
  }

  /**
   * The type's Show-eligibility, as the name a diagnostic quotes it by —
   * or undefined when implementing `Show` for it is not a thing. The
   * eligible set: every named or container type (struct, enum, tuple,
   * Array, Map, Set, Bytes — an Option/Result instance is an enum).
   * `unit`, `V128`, `Weak[...]`, function types and trait objects keep
   * their own wording: a weak reference has no object to print, V128 is the
   * SIMD primitive, and a trait object of another trait carries that
   * trait's contract, not Show's.
   */
  private showableTypeName(type: RhoType): string | undefined {
    switch (type.kind) {
      case "struct":
      case "enum":
      case "array":
      case "map":
      case "set":
      case "bytes":
        return typeName(type);
      default:
        return undefined;
    }
  }

  /**
   * Resolve the Show dispatch that renders `type` as text, or undefined when
   * the type carries no Show. The lookup mirrors `resolveOperatorImpl`:
   * concrete impls through the method table (a user `impl Show for P`, or a
   * printer materialized here earlier), generic impls instantiated per
   * instantiation, and a `dyn Show` receiver dispatched through its vtable.
   * The method must belong to the trait — an inherent `fn show` without
   * `impl Show for T` satisfies a `.show()` call but not the print gates,
   * because the printing contract is the trait (the operator traits'
   * precedent).
   */
  private resolveShow(type: RhoType, span: Span): ShowCallSite | undefined {
    if (type.kind === "dyn") {
      if (type.traitName !== "Show") return undefined;
      const traitDecl = this.traits.get("Show");
      if (traitDecl === undefined) return undefined;
      return { kind: "dyn", methodIndex: traitDecl.methods.findIndex((m) => m.name === "show") };
    }
    const tName = typeName(type);
    let sig = this.methods.get(tName)?.get("show");
    if (
      sig === undefined &&
      (type.kind === "struct" ||
        type.kind === "enum" ||
        type.kind === "array" ||
        type.kind === "map" ||
        type.kind === "set" ||
        type.kind === "bytes")
    ) {
      if (type.kind === "struct" || type.kind === "enum") {
        sig = this.instantiateGenericTraitMethod(type, "show", span, "Show");
      }
      // No user impl anywhere: the compiler-provided default printer is the
      // impl, synthesized on demand (reachability — see ensureShowDefault).
      if (sig === undefined) {
        sig = this.ensureShowDefault(type, span);
      }
    }
    if (sig === undefined || sig.traitName !== "Show") return undefined;
    return { kind: "fn", name: sig.name };
  }

  /**
   * Whether `type` can carry a compiler-provided Show printer: every field
   * (or payload, or element) printable, recursing through composites. The
   * `visiting` set breaks self-referential shapes (`struct Node { next:
   * Option[Node] }`): a type already being decided counts as printable, and
   * the printer synthesized for it resolves its nested needs by name —
   * runtime cycles are the call-depth trap's business, not the checker's.
   * A type with no impl and an unprintable member (`weak`, `V128`, `unit`,
   * a function value, a foreign trait object) has no default: the print
   * gates refuse it and name Show.
   */
  private canShow(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return type.name !== "unit" && type.name !== "v128";
    if (type.kind === "dyn") return type.traitName === "Show";
    if (type.kind === "weak" || type.kind === "fn" || type.kind === "error") return false;
    if (type.kind === "bytes") return true; // the hex printer needs no condition
    if (type.kind === "array") return this.canShow(type.elem, visiting);
    if (type.kind === "map") return this.canShow(type.key, visiting) && this.canShow(type.val, visiting);
    if (type.kind === "set") return this.canShow(type.elem, visiting);
    const impl = this.methods.get(typeName(type))?.get("show");
    if (impl !== undefined && impl.traitName === "Show") return true;
    const base = type.def.genericBase;
    if (base !== undefined && this.genericTraitImpls.get(base)?.has("Show")) return true;
    const tName = typeName(type);
    if (visiting.has(tName)) return true; // break the recursion; bodies resolve by name
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined) {
        ok = false; // a fixed array's printer is not a named shape; not wired
      } else {
        ok = type.def.fields.every((f) => this.canShow(f.type, visiting));
      }
    } else {
      ok = type.def.variants.every((v) => v.payloads.every((p) => this.canShow(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The compiler-provided Show impl for `type`, synthesized on demand: the
   * printer exists only once the program needs it (a print/interpolation
   * site, a `T: Show` bound, a `dyn Show` cast, a `.show()` call), so a
   * module that never prints a type pays nothing for it (the size law). The
   * synthesized `T__show` registers exactly where a user impl registers —
   * the method table, the trait-impl registry (so `T: Show` bounds and
   * `dyn Show` casts see it), the function order (the lowerer lowers it
   * like any user fn) — and its body is ordinary checked rho, so a user
   * impl declared before the site simply wins (the registration is
   * idempotent and the user impl gets there first). A generic type's
   * printer is synthesized per concrete instantiation, its body written in
   * the instantiation's own types — the monomorphization pass's shape.
   *
   * Returns undefined (no default) for every non-named shape, for shapes
   * with an unprintable member, and past the runaway name guard.
   */
  private ensureShowDefault(type: RhoType, span: Span): FnSignature | undefined {
    if (
      type.kind !== "struct" &&
      type.kind !== "enum" &&
      type.kind !== "array" &&
      type.kind !== "map" &&
      type.kind !== "set" &&
      type.kind !== "bytes"
    ) {
      return undefined;
    }
    const tName = typeName(type);
    const mangled = `${tName}__show`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canShow(type, new Set())) return undefined;

    const decl = this.buildShowDecl(type);
    if (decl === undefined) return undefined;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params: [{ name: "self", type, nameSpan: decl.nameSpan }],
      returnType: this.ctx.string,
      declSpan: decl.span,
    };
    sig.traitName = "Show";
    // Register everywhere a user impl registers, BEFORE the body is queued:
    // the body's own pieces may need this very printer back (recursion).
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("show", sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get("Show") ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set("Show", byType);
    this.showDefaults.add(tName);
    this.pendingInstances.push({
      mangled,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * The Result-main epilogue's Show reachability: when `main` returns a
   * `Result[T, E]` whose error type carries a Show printer, resolve (or
   * materialize) it and record the function's name in `mainErrShow`, so the
   * failure line renders the payload exactly the way `print` renders the
   * same value. Resolution mirrors a `.show()` call on E — a user impl wins,
   * a generic trait impl materializes per the concrete type, and only then
   * does the compiler-provided default synthesize — run at the end of
   * checking, after every user impl has registered, so declaration order
   * never matters. Scalar/string error types need no printer, and an enum
   * whose members cannot render (no default, no impl) keeps `mainErrShow`
   * unset: the epilogue falls back to the matched variant's name. Called by
   * `checkModule` after the body checks, like `processPendingInstances`.
   */
  ensureMainErrShow(): void {
    const sig = this.functions.get("main");
    if (sig === undefined) return;
    const shape = resultMainShape(sig.returnType);
    if (shape === undefined) return;
    const errType = shape[1]!;
    if (
      errType.kind !== "enum" &&
      errType.kind !== "struct" &&
      errType.kind !== "array" &&
      errType.kind !== "map" &&
      errType.kind !== "set" &&
      errType.kind !== "bytes"
    ) {
      return;
    }
    const tName = typeName(errType);
    let show = this.methods.get(tName)?.get("show");
    if (show === undefined && (errType.kind === "struct" || errType.kind === "enum")) {
      show =
        this.instantiateGenericMethod(errType, "show", sig.nameSpan) ??
        this.instantiateGenericTraitMethod(errType, "show", sig.nameSpan, "Show");
    }
    if (show === undefined) show = this.ensureShowDefault(errType, sig.nameSpan);
    this.mainErrShow = show?.name;
  }

  /** The `self: T` parameter expression of a synthesized printer. */
  private showSelfParam(type: RhoType): Param {
    return {
      name: "self",
      nameSpan: showZeroSpan(),
      type: this.typeExprFor(type),
      isSelf: true,
      span: showZeroSpan(),
    };
  }

  /**
   * The writable type expression that resolves to `type`. Only the shapes a
   * printer's parameter may carry appear here (primitives, named types,
   * their builtin containers, tuples, `dyn Show`); anything else never
   * reaches a synthesized signature.
   */
  private typeExprFor(type: RhoType): TypeExpr {
    const z = showZeroSpan();
    switch (type.kind) {
      case "prim":
        return { kind: "NamedType", name: type.name === "v128" ? "V128" : type.name, typeArgs: [], span: z };
      case "bytes":
        return { kind: "NamedType", name: "Bytes", typeArgs: [], span: z };
      case "struct": {
        // A tuple has no writable name: its parameter spells the tuple type
        // itself, element expressions in field order.
        if (type.def.isTuple) {
          return { kind: "TupleTypeExpr", elems: type.def.fields.map((f) => this.typeExprFor(f.type)), span: z };
        }
        return { kind: "NamedType", name: type.def.name, typeArgs: [], span: z };
      }
      case "enum": {
        const base = type.def.genericBase;
        if (base !== undefined) {
          return {
            kind: "NamedType",
            name: base,
            typeArgs: (type.def.typeArgs ?? []).map((a) => this.typeExprFor(a)),
            span: z,
          };
        }
        return { kind: "NamedType", name: type.def.name, typeArgs: [], span: z };
      }
      case "array":
        return { kind: "NamedType", name: "Array", typeArgs: [this.typeExprFor(type.elem)], span: z };
      case "map":
        return {
          kind: "NamedType",
          name: "Map",
          typeArgs: [this.typeExprFor(type.key), this.typeExprFor(type.val)],
          span: z,
        };
      case "set":
        return { kind: "NamedType", name: "Set", typeArgs: [this.typeExprFor(type.elem)], span: z };
      case "weak":
        return { kind: "NamedType", name: "Weak", typeArgs: [this.typeExprFor(type.inner)], span: z };
      case "dyn":
        return { kind: "DynTypeExpr", name: type.traitName, span: z };
      default:
        return { kind: "ErrorType", span: z };
    }
  }

  /**
   * The name of the shared string-quoting helper, registering it on first
   * use: `show$quote` takes a string and returns its QUOTED rendering — the
   * lexer's escapes — so a string nested inside a printed composite is
   * unambiguous against the string printed directly (the raw-direct vs
   * quoted-nested law). The name is unspellable in rho source (`$` is not
   * an identifier character), so the helper is reachable only from
   * synthesized bodies and stays compiler-internal.
   */
  private ensureQuoteFnName(): string {
    const existing = this.functions.get(SHOW_QUOTE_FN);
    if (existing !== undefined) return SHOW_QUOTE_FN;
    const decl = buildQuoteFnDecl();
    const sig: FnSignature = {
      name: SHOW_QUOTE_FN,
      nameSpan: decl.nameSpan,
      params: [{ name: "s", type: this.ctx.string, nameSpan: decl.nameSpan }],
      returnType: this.ctx.string,
      declSpan: decl.span,
    };
    this.functions.set(SHOW_QUOTE_FN, sig);
    this.fnDecls.set(SHOW_QUOTE_FN, decl);
    this.fnOrder.push(SHOW_QUOTE_FN);
    this.pendingInstances.push({
      mangled: SHOW_QUOTE_FN,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return SHOW_QUOTE_FN;
  }

  /**
   * The rendering of one member piece inside a synthesized printer: a
   * string rides the quoting helper (the nested law), a scalar rides the
   * interpolation's own fast path (raw), a `dyn Show` field rides the gate's
   * recorded vtable dispatch (raw piece, resolved later), and every other
   * composite renders through its `show` — resolved by the ordinary
   * method-call path once the body is checked (which materializes the
   * nested printer on demand).
   */
  private showRenderPiece(expr: Expr, type: RhoType): Expr {
    if (type.kind === "prim" && type.name === "string") {
      return { kind: "CallExpr", callee: { kind: "IdentExpr", name: this.ensureQuoteFnName(), span: showZeroSpan() }, args: [expr], span: showZeroSpan() };
    }
    if (type.kind === "prim") return expr;
    if (type.kind === "dyn") return expr;
    return {
      kind: "CallExpr",
      callee: { kind: "FieldExpr", object: expr, field: "show", fieldSpan: showZeroSpan(), span: showZeroSpan() },
      args: [],
      span: showZeroSpan(),
    };
  }

  /** The synthesized printer declaration for one struct or enum type. */
  private buildShowDecl(type: RhoType): FnDecl | undefined {
    switch (type.kind) {
      case "enum":
        return this.buildEnumShowDecl(type);
      case "struct":
        return this.buildStructShowDecl(type);
      case "array":
        return this.buildArrayShowDecl(type);
      case "map":
        return this.buildMapShowDecl(type);
      case "set":
        return this.buildSetShowDecl(type);
      case "bytes":
        return this.buildBytesShowDecl(type);
      default:
        return undefined;
    }
  }

  /**
   * An Array printer: `[1, 2, 3]` — elements in array order, `", "` between,
   * each rendered by the member piece rules (strings quoted, composites
   * through their own printers). The loop rides the ordinary `for i, v in`
   * lowering; the empty array's zero iterations leave `[]`.
   */
  private buildArrayShowDecl(type: ArrayType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const loop = this.showSeparatorLoop(self, "i", "v", () =>
      this.showRenderPiece({ kind: "IdentExpr", name: "v", span: showZeroSpan() }, type.elem),
    );
    return showPrinterWithBody(`${typeName(type)}__show`, this.showSelfParam(type), [
      showLetMut("out", "["),
      loop,
      showAppend("out", "]"),
    ]);
  }

  /**
   * A Map printer: `{"rho": 4, "b": 2}` — one `k: v` pair per entry, `","`
   * between, in LOOP ORDER: the hash-table slot order the `for kv in map`
   * lowering materializes (the same snapshot order `keys()` has). Stated,
   * not sorted — the print of a map reflects the table's history, and the
   * law is the documentation, not a reordering.
   */
  private buildMapShowDecl(type: MapType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const kv: Expr = { kind: "IdentExpr", name: "kv", span: showZeroSpan() };
    const keyPiece = this.showRenderPiece(
      { kind: "FieldExpr", object: kv, field: "0", fieldSpan: showZeroSpan(), span: showZeroSpan() },
      type.key,
    );
    const valPiece = this.showRenderPiece(
      { kind: "FieldExpr", object: kv, field: "1", fieldSpan: showZeroSpan(), span: showZeroSpan() },
      type.val,
    );
    const loop: Stmt = {
      kind: "ForStmt",
      name: "kv",
      nameSpan: showZeroSpan(),
      indexName: "i",
      indexNameSpan: showZeroSpan(),
      iterable: { kind: "expr", expr: self },
      body: {
        kind: "BlockExpr",
        stmts: [
          this.showSeparatorGuard(),
          showAppend("out", showPieceInterp(keyPiece)),
          showAppend("out", ": "),
          showAppend("out", showPieceInterp(valPiece)),
        ],
        span: showZeroSpan(),
      },
      span: showZeroSpan(),
    };
    return showPrinterWithBody(`${typeName(type)}__show`, this.showSelfParam(type), [
      showLetMut("out", "{"),
      loop,
      showAppend("out", "}"),
    ]);
  }

  /**
   * A Set printer: `{1, 2, 3}` — elements in loop order (the snapshot the
   * `for v in set` lowering materializes at loop entry), `", "` between.
   * An empty set prints `{}` — the same braces a map literal spells, and
   * faithful to the set literal's own shape.
   */
  private buildSetShowDecl(type: SetType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const loop = this.showSeparatorLoop(self, "i", "v", () =>
      this.showRenderPiece({ kind: "IdentExpr", name: "v", span: showZeroSpan() }, type.elem),
    );
    return showPrinterWithBody(`${typeName(type)}__show`, this.showSelfParam(type), [
      showLetMut("out", "{"),
      loop,
      showAppend("out", "}"),
    ]);
  }

  /**
   * The Bytes printer: `0x` plus lowercase hex, two digits per byte. A
   * buffer is its bytes — there is no payload shape to disguise, so the
   * rendering is the hex itself, self-identifying by the prefix (an empty
   * buffer prints `0x`).
   */
  private buildBytesShowDecl(type: RhoType): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const loop: Stmt = {
      kind: "ForStmt",
      name: "b",
      nameSpan: showZeroSpan(),
      iterable: { kind: "expr", expr: self },
      body: {
        kind: "BlockExpr",
        stmts: [
          { kind: "LetStmt", isMut: false, name: "c", nameSpan: showZeroSpan(), init: showByteAsI32({ kind: "IdentExpr", name: "b", span: showZeroSpan() }), span: showZeroSpan() },
          showAppend("out", hexDigitExpr({ kind: "IdentExpr", name: "c", span: showZeroSpan() }, 4)),
          showAppend("out", hexDigitExpr({ kind: "IdentExpr", name: "c", span: showZeroSpan() }, 0)),
        ],
        span: showZeroSpan(),
      },
      span: showZeroSpan(),
    };
    return showPrinterWithBody("Bytes__show", this.showSelfParam(type), [
      showLetMut("out", "0x"),
      loop,
    ]);
  }

  /**
   * Shared loop of the array/set printers: `for i, v in self { if i > 0 {
   * out += ", "; } out += PIECE; }` — the index drives the separator.
   */
  private showSeparatorLoop(
    self: Expr,
    index: string,
    value: string,
    piece: () => Expr,
  ): Stmt {
    return {
      kind: "ForStmt",
      name: value,
      nameSpan: showZeroSpan(),
      indexName: index,
      indexNameSpan: showZeroSpan(),
      iterable: { kind: "expr", expr: self },
      body: {
        kind: "BlockExpr",
        stmts: [
          this.showSeparatorGuard(),
          showAppend("out", showPieceInterp(piece())),
        ],
        span: showZeroSpan(),
      },
      span: showZeroSpan(),
    };
  }

  /** The `if i > 0 { out += ", "; }` statement the container loops share. */
  private showSeparatorGuard(): Stmt {
    const z = showZeroSpan();
    const i: Expr = { kind: "IdentExpr", name: "i", span: z };
    return {
      kind: "ExprStmt",
      expr: {
        kind: "IfExpr",
        cond: { kind: "BinaryExpr", op: ">", left: i, right: { kind: "IntLitExpr", raw: "0", value: 0n, span: z }, span: z },
        thenBranch: {
          kind: "BlockExpr",
          stmts: [showAppend("out", ", ")],
          span: z,
        },
        span: z,
      },
      hasSemi: false,
      span: z,
    };
  }

  /**
   * A struct (or tuple) printer, in source shape: `P { x: 1, y: 2 }` —
   * declaration field order, `", "` between members, `": "` after each
   * field name; tuples spell `("wasm", 3)`; an empty struct spells `P {}`.
   */
  private buildStructShowDecl(type: StructType): FnDecl {
    const fields = type.def.fields;
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    let tail: Expr;
    if (fields.length === 0) {
      tail = { kind: "StringLitExpr", value: `${type.def.isTuple ? "()" : `${type.def.name} {}`}`, span: showZeroSpan() };
    } else {
      const parts: InterpPart[] = [];
      parts.push({ kind: "text", value: type.def.isTuple ? "(" : `${type.def.name} { ` });
      fields.forEach((field, i) => {
        if (i > 0) parts.push({ kind: "text", value: ", " });
        if (!type.def.isTuple) parts.push({ kind: "text", value: `${field.name}: ` });
        parts.push({ kind: "expr", expr: this.showRenderPiece({ kind: "FieldExpr", object: self, field: field.name, fieldSpan: showZeroSpan(), span: showZeroSpan() }, field.type) });
      });
      parts.push({ kind: "text", value: type.def.isTuple ? ")" : " }" });
      tail = { kind: "InterpStringExpr", parts, span: showZeroSpan() };
    }
    return showPrinterFn(`${type.def.name}__show`, this.showSelfParam(type), tail);
  }

  /**
   * An enum printer, in source shape: each variant spells its constructor —
   * payloadless variants bare (`Tip`), payload ones parenthesized
   * (`Fork(Tip, 20, Tip)`) — dispatched by a match over `self`.
   */
  private buildEnumShowDecl(type: EnumType): FnDecl {
    const def = type.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern: Pattern = {
        kind: "VariantPat",
        enumName: base,
        variantName: variant.name,
        fields: variant.payloads.map((_p, pi) => ({ kind: "IdentPat", name: `a${pi}`, span: showZeroSpan() }) as Pattern),
        hasParens: variant.payloads.length > 0,
        span: showZeroSpan(),
      };
      let body: Expr;
      if (variant.payloads.length === 0) {
        body = { kind: "StringLitExpr", value: variant.name, span: showZeroSpan() };
      } else {
        const parts: InterpPart[] = [{ kind: "text", value: `${variant.name}(` }];
        variant.payloads.forEach((p, pi) => {
          if (pi > 0) parts.push({ kind: "text", value: ", " });
          parts.push({ kind: "expr", expr: this.showRenderPiece({ kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() }, p) });
        });
        parts.push({ kind: "text", value: ")" });
        body = { kind: "InterpStringExpr", parts, span: showZeroSpan() };
      }
      return { pattern, body, span: showZeroSpan() };
    });
    const tail: Expr = {
      kind: "MatchExpr",
      scrutinee: { kind: "IdentExpr", name: "self", span: showZeroSpan() },
      arms,
      span: showZeroSpan(),
    };
    return showPrinterFn(`${def.name}__show`, this.showSelfParam(type), tail);
  }

  // ------------------------------------------------------------------
  // Synthesized composite-key walks (the Show precedent, item 8)
  // ------------------------------------------------------------------

  /**
   * One composite key type's synthesized table walks, keyed by the BOXED key
   * type's `typeName` in `Checker.keyHelpers`. `hash`/`eq`/`clone` name the
   * three plain functions the synthesis registers; `boxType` is the heap key
   * type the table stores — the composite itself, or the equivalent anonymous
   * tuple for a `value struct` (every table operation boxes the group into
   * that tuple, so the slot's one key word carries a pointer like every other
   * heap key); `eqFnType` types the fn value the table probe takes for `eq`.
   */
  private keyHelpersFor(t: RhoType): KeyHelperSet | undefined {
    const box = this.keyBoxType(t);
    if (box === undefined) return undefined;
    return this.keyHelpersMap.get(typeName(box));
  }

  /**
   * The heap key type a table stores for `t`, or undefined when `t` is a leaf
   * key (primitive or `Bytes`) needing no synthesized walks. A `value struct`
   * (a fixed array included — it is one too) never rides a slot as itself:
   * its group of locals boxes into the equivalent anonymous tuple, which the
   * walks are synthesized over.
   */
  private keyBoxType(t: RhoType): StructType | EnumType | undefined {
    if (t.kind === "struct") {
      if (isSlice(t)) return undefined;
      if (t.def.value === true) {
        return this.ctx.tupleType(t.def.fields.map((f) => f.type));
      }
      return t;
    }
    if (t.kind === "enum") {
      // An INLINE enum (EnumDef.inline) is a group of scalar locals, never
      // a heap reference: like a value struct it boxes into the equivalent
      // anonymous tuple the slot stores, and the walks run over that tuple.
      if (t.def.inline === true) {
        return this.ctx.tupleType(groupTypeMembers(t)!.map((m) => m.type));
      }
      return t;
    }
    return undefined;
  }

  /**
   * Materialize the three table walks (`__key_hash`, `__key_eq`, `__key_clone`)
   * for `t` when it is a composite key, registering each member's walks first —
   * a body calls its nested composites' helpers by name, so their declarations
   * must exist before the parent body is queued. Idempotent per boxed type.
   */
  private ensureKeyHelpers(t: RhoType): void {
    const box = this.keyBoxType(t);
    if (box === undefined) return;
    const tName = typeName(box);
    if (this.keyHelpersMap.has(tName) || this.keyHelpersMap.has(typeName(t))) {
      // The walks already exist (another type instantiates the same box —
      // `Option[i32]` and a `value struct` both box to `tuple(i32, i32)`);
      // the raw written name may still be unregistered, and the lowerer
      // looks the walks up by whatever spelling named the key.
      const written = typeName(t);
      const set = this.keyHelpersMap.get(tName);
      if (written !== tName && set !== undefined && !this.keyHelpersMap.has(written)) {
        this.keyHelpersMap.set(written, set);
      }
      return;
    }
    // Members first: the parent's bodies reference the nested helpers.
    if (box.kind === "struct") {
      for (const f of box.def.fields) this.ensureKeyHelpers(f.type);
    } else {
      for (const v of box.def.variants) for (const p of v.payloads) this.ensureKeyHelpers(p);
    }
    const hashName = `${tName}__key_hash`;
    const eqName = `${tName}__key_eq`;
    const cloneName = `${tName}__key_clone`;
    if (hashName.length > Checker.MAX_MANGLED_NAME_LENGTH) return;
    this.registerKeyHelper(
      hashName,
      [this.keySelfParam(box)],
      { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
      box.kind === "struct" ? this.buildKeyHashStructDecl(box, hashName) : this.buildKeyHashEnumDecl(box, hashName),
    );
    this.registerKeyHelper(
      eqName,
      [this.keySelfParam(box, "a"), this.keySelfParam(box, "b")],
      { kind: "NamedType", name: "bool", typeArgs: [], span: showZeroSpan() },
      box.kind === "struct" ? this.buildKeyEqStructDecl(box, eqName) : this.buildKeyEqEnumDecl(box, eqName),
    );
    this.registerKeyHelper(
      cloneName,
      [this.keySelfParam(box)],
      this.keyTypeExprFor(box),
      box.kind === "struct" ? this.buildKeyCloneStructDecl(box, cloneName) : this.buildKeyCloneEnumDecl(box, cloneName),
    );
    const eqFnType: FnType = { kind: "fn", params: [box, box], ret: this.ctx.bool };
    const set: KeyHelperSet = { hash: hashName, eq: eqName, clone: cloneName, boxType: box, eqFnType };
    this.keyHelpersMap.set(tName, set);
    // The written key type too, so the lowerer can look the walks up by
    // whatever spelling named the key (a `value struct` boxes into the
    // tuple; both names answer the same set).
    const written = typeName(t);
    if (written !== tName) this.keyHelpersMap.set(written, set);
  }

  /** Register one synthesized key walk as a plain (non-trait) function. */
  private registerKeyHelper(name: string, params: Param[], returnType: TypeExpr, decl: FnDecl): void {
    const sig: FnSignature = {
      name,
      nameSpan: decl.nameSpan,
      params: params.map((p) => ({ name: p.name, type: this.resolveTypeExpr(p.type), nameSpan: p.nameSpan })),
      returnType: this.resolveTypeExpr(returnType),
      declSpan: decl.span,
    };
    // Register everywhere a user function registers, BEFORE the body is
    // queued: nested walks (the body's own calls) may need this very
    // declaration back.
    this.functions.set(name, sig);
    this.fnDecls.set(name, decl);
    this.fnOrder.push(name);
    this.pendingInstances.push({
      mangled: name,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
  }

  /** A synthesized walk's `self`-shaped parameter of `box`'s type. */
  private keySelfParam(box: RhoType, name = "self"): Param {
    return {
      name,
      nameSpan: showZeroSpan(),
      type: this.keyTypeExprFor(box),
      isSelf: name === "self",
      span: showZeroSpan(),
    };
  }

  /**
   * The writable type expression resolving to a key type — `typeExprFor`'s
   * law with one extension: a monomorphized generic struct spells its base
   * name with the concrete arguments (`Pair[i32, string]`), the way the
   * surface writes it, because the def's own mangled `name` is no surface
   * form a type expression can name.
   */
  private keyTypeExprFor(type: RhoType): TypeExpr {
    if (type.kind === "struct" && !type.def.isTuple && type.def.genericBase !== undefined) {
      return {
        kind: "NamedType",
        name: type.def.genericBase,
        typeArgs: (type.def.typeArgs ?? []).map((a) => this.keyTypeExprFor(a)),
        span: showZeroSpan(),
      };
    }
    return this.typeExprFor(type);
  }

  /** A fresh local name one walk body can own (`src`, `src2`, ...). */
  private keyFresh(base: string): string {
    const name = this.keyFreshCounter === 0 ? base : `${base}${this.keyFreshCounter}`;
    this.keyFreshCounter += 1;
    return name;
  }

  // The three walks' shapes, one rho program each:
  //
  //   hash(self)  — FNV-1a over the members: `h = (h ^ PIECE) * 16777619`
  //                 per member, strings and Bytes through a byte loop (the
  //                 same content law the table's own text keys follow),
  //                 enums folding a distinct constant per variant first;
  //   eq(a, b)    — member-wise `==` (leaves) and nested walks (composites),
  //                 enums matching both sides variant against variant;
  //   clone(self) — member-wise rebuild: a struct literal, a variant
  //                 reconstruction; every nested composite through its own
  //                 clone, Bytes through a byte copy, strings shared (they
  //                 are immutable, so the table's copy cannot be corrupted).
  //
  // Equal keys fold the same member sequence, so they answer the same hash;
  // distinct keys may fold together, and the probe's eq call settles them.

  /**
   * The `h` accumulator of a hash body: `let mut h = -2128831035;` — FNV-1a's
   * 32-bit offset basis (0x811C9DC5) spelled as the signed i32 value the
   * literal law holds every literal to (the basis is past i32's top, so the
   * wrap window's 2166136261 spelling is gone; the folded value is the same).
   */
  private keyHashAcc(): Stmt {
    return {
      kind: "LetStmt",
      isMut: true,
      name: "h",
      nameSpan: showZeroSpan(),
      init: { kind: "IntLitExpr", raw: "-2128831035", value: -2128831035n, span: showZeroSpan() },
      span: showZeroSpan(),
    };
  }

  /** `h = (h ^ PIECE) * 16777619;` — one FNV fold of a hash body. */
  private keyHashFold(piece: Expr): Stmt {
    const z = showZeroSpan();
    return {
      kind: "AssignStmt",
      target: { kind: "VarTarget", name: "h", span: z },
      op: "=",
      value: {
        kind: "BinaryExpr",
        op: "*",
        left: {
          kind: "BinaryExpr",
          op: "^",
          left: { kind: "IdentExpr", name: "h", span: z },
          right: piece,
          span: z,
        },
        right: { kind: "IntLitExpr", raw: "16777619", value: 16777619n, span: z },
        span: z,
      },
      span: z,
    };
  }

  /**
   * The hash fold for one member of type `t` whose value reads as `member`
   * (a field expression of the owner, a pattern binding, or — for a `value
   * struct` member — the member's own field expression): scalars fold their
   * value (an i64 in two 32-bit halves, a bool as its 0/1, byte and char
   * through their widening casts), strings and Bytes fold their bytes in a
   * loop, and a nested composite folds its own walk's answer. A `value
   * struct` member expands into its members (read at the containing object's
   * own offset) — the box exists only at the table operations, never inside
   * a walk body.
   */
  private keyHashMember(member: Expr, t: RhoType): Stmt[] {
    if (t.kind === "prim" && t.name === "bool") {
      return [
        this.keyHashFold({
          kind: "IfExpr",
          cond: member,
          thenBranch: jBlock([], { kind: "IntLitExpr", raw: "1", value: 1n, span: showZeroSpan() }),
          elseBranch: jBlock([], { kind: "IntLitExpr", raw: "0", value: 0n, span: showZeroSpan() }),
          span: showZeroSpan(),
        }),
      ];
    }
    if (
      t.kind === "prim" &&
      (t.name === "i32" || t.name === "byte" || t.name === "u32" || t.name === "u16" || t.name === "i8" || t.name === "i16" || t.name === "char")
    ) {
      // The narrow words fold their canonical i32 reading exactly like an
      // i32 key — the hash reads the word, the width's signedness is
      // invisible to it. Every non-i32 member rides the (typing) cast into
      // the fold's i32 arithmetic; char's is the identity.
      return [this.keyHashFold(t.name === "i32" ? member : jCast(member, "i32"))];
    }
    if (t.kind === "prim" && (t.name === "i64" || t.name === "u64")) {
      // Two folds: the low half by the truncating cast, the high half shifted
      // down first — equal 64-bit values fold the same two words in order
      // (u64 folds its bit pattern exactly like an i64 key).
      return [
        this.keyHashFold(jCast(member, "i32")),
        this.keyHashFold(
          jCast(
            {
              kind: "BinaryExpr",
              op: ">>",
              left: member,
              right: { kind: "IntLitExpr", raw: "32", value: 32n, span: showZeroSpan() },
              span: showZeroSpan(),
            },
            "i32",
          ),
        ),
      ];
    }
    if (t.kind === "prim" && t.name === "string") {
      return this.keyHashBytesLoop(jMethod(member, "intoBytes", []), true);
    }
    if (t.kind === "bytes") {
      return this.keyHashBytesLoop(member, false);
    }
    if (t.kind === "struct" && t.def.value === true) {
      const stmts: Stmt[] = [];
      for (const f of t.def.fields) {
        stmts.push(...this.keyHashMember(this.keyField(member, f.name), f.type));
      }
      return stmts;
    }
    const box = this.keyBoxType(t);
    if (box === undefined) return [];
    const helpers = this.keyHelpersMap.get(typeName(box))!;
    return [this.keyHashFold(this.keyCall(helpers.hash, [member]))];
  }

  /** `OWNER.FIELD` — the member read one walk step spells. */
  private keyField(owner: Expr, field: string): Expr {
    return { kind: "FieldExpr", object: owner, field, fieldSpan: showZeroSpan(), span: showZeroSpan() };
  }

  /**
   * The byte-fold loop one string or Bytes member's hash shares:
   * `for srcByte in SOURCE { h = (h ^ (srcByte as i32)) * 16777619; }` —
   * `let SRC = SOURCE;` first when the source is a call (a string's
   * intoBytes() move), so the buffer evaluates once and the loop borrows the
   * named binding. Locals take fresh names so several members' loops coexist
   * in one body.
   */
  private keyHashBytesLoop(source: Expr, isCall: boolean): Stmt[] {
    const z = showZeroSpan();
    const stmts: Stmt[] = [];
    let seq: Expr = source;
    if (isCall) {
      const srcName = this.keyFresh("src");
      stmts.push(jLet(srcName, source));
      seq = { kind: "IdentExpr", name: srcName, span: z };
    }
    stmts.push({
      kind: "ForStmt",
      name: "srcByte",
      nameSpan: z,
      iterable: { kind: "expr", expr: seq },
      body: jBlock([this.keyHashFold(jCast({ kind: "IdentExpr", name: "srcByte", span: z }, "i32"))]),
      span: z,
    });
    return stmts;
  }

  /** The struct hash body: fold every member in declaration order. */
  private buildKeyHashStructDecl(box: StructType, name: string): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const stmts: Stmt[] = [this.keyHashAcc()];
    for (const f of box.def.fields) stmts.push(...this.keyHashMember(this.keyField(self, f.name), f.type));
    stmts.push(jReturn({ kind: "IdentExpr", name: "h", span: showZeroSpan() }));
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
      body: jBlock(stmts),
      span: showZeroSpan(),
    };
  }

  /** The enum hash body: a per-variant fold of the tag constant, then payloads. */
  private buildKeyHashEnumDecl(box: EnumType, name: string): FnDecl {
    const def = box.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant, vi) => {
      const pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const stmts: Stmt[] = [
        this.keyHashFold({ kind: "IntLitExpr", raw: String(vi), value: BigInt(vi), span: showZeroSpan() }),
      ];
      variant.payloads.forEach((p, pi) => {
        stmts.push(
          ...this.keyHashMember({ kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() }, p),
        );
      });
      // The arm's value is the accumulator: every arm yields i32, so the
      // match itself is the hash.
      return jArm(pattern, jBlock(stmts, { kind: "IdentExpr", name: "h", span: showZeroSpan() }));
    });
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
      body: jBlock([this.keyHashAcc(), jReturn(jMatch({ kind: "IdentExpr", name: "self", span: showZeroSpan() }, arms))]),
      span: showZeroSpan(),
    };
  }

  /**
   * The member-wise equality one `eq` body spells for two members whose
   * values read as `aMember`/`bMember`: leaves compare with `==`, nested
   * composites call their own walk, a `value struct` member expands into its
   * members.
   */
  private keyEqMember(aMember: Expr, bMember: Expr, t: RhoType): Expr[] {
    if (t.kind === "struct" && t.def.value === true) {
      const parts: Expr[] = [];
      for (const f of t.def.fields) {
        parts.push(...this.keyEqMember(this.keyField(aMember, f.name), this.keyField(bMember, f.name), f.type));
      }
      return parts;
    }
    const box = this.keyBoxType(t);
    if (box !== undefined) {
      const helpers = this.keyHelpersMap.get(typeName(box))!;
      return [this.keyCall(helpers.eq, [aMember, bMember])];
    }
    return [{ kind: "BinaryExpr", op: "==", left: aMember, right: bMember, span: showZeroSpan() }];
  }

  /** The struct eq body: every member equal, `&&`-joined. */
  private buildKeyEqStructDecl(box: StructType, name: string): FnDecl {
    const a: Expr = { kind: "IdentExpr", name: "a", span: showZeroSpan() };
    const b: Expr = { kind: "IdentExpr", name: "b", span: showZeroSpan() };
    let tail: Expr;
    if (box.def.fields.length === 0) {
      tail = { kind: "BoolLitExpr", value: true, span: showZeroSpan() };
    } else {
      let parts: Expr[] = [];
      for (const f of box.def.fields) parts.push(...this.keyEqMember(this.keyField(a, f.name), this.keyField(b, f.name), f.type));
      tail = parts.reduce((l, r) => ({
        kind: "BinaryExpr",
        op: "&&",
        left: l,
        right: r,
        span: showZeroSpan(),
      }));
    }
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box, "a"), this.keySelfParam(box, "b")],
      returnType: { kind: "NamedType", name: "bool", typeArgs: [], span: showZeroSpan() },
      body: jBlock([], tail),
      span: showZeroSpan(),
    };
  }

  /** The enum eq body: match both sides, equal variants compare payloads. */
  private buildKeyEqEnumDecl(box: EnumType, name: string): FnDecl {
    const def = box.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const innerArms: MatchArm[] = def.variants.map((inner) => {
        const innerPattern = jVariantPat(
          base,
          inner.name,
          inner.payloads.map((_p, pi) => jIdentPat(`b${pi}`)),
        );
        let body: Expr;
        if (inner.name !== variant.name) {
          body = { kind: "BoolLitExpr", value: false, span: showZeroSpan() };
        } else if (variant.payloads.length === 0) {
          body = { kind: "BoolLitExpr", value: true, span: showZeroSpan() };
        } else {
          const parts = variant.payloads.map((p, pi) => this.keyEqMember(
            { kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() },
            { kind: "IdentExpr", name: `b${pi}`, span: showZeroSpan() },
            p,
          )).flat();
          body = parts.reduce((l, r) => ({
            kind: "BinaryExpr",
            op: "&&",
            left: l,
            right: r,
            span: showZeroSpan(),
          }));
        }
        return jArm(innerPattern, body);
      });
      return jArm(pattern, jMatch({ kind: "IdentExpr", name: "b", span: showZeroSpan() }, innerArms));
    });
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box, "a"), this.keySelfParam(box, "b")],
      returnType: { kind: "NamedType", name: "bool", typeArgs: [], span: showZeroSpan() },
      body: jBlock([], jMatch({ kind: "IdentExpr", name: "a", span: showZeroSpan() }, arms)),
      span: showZeroSpan(),
    };
  }

  /**
   * The member-wise clone one `clone` body spells for a member of type `t`
   * read from `owner`: scalars copy, strings share (immutable), Bytes copy
   * byte-wise through a block, nested composites call their own walk, and a
   * `value struct` member rebuilds through its members.
   */
  private keyCloneMember(owner: Expr, t: RhoType): Expr {
    if (t.kind === "bytes") {
      // Deep copy: the only member kind whose content can mutate through
      // another reference, so the table's copy must own its bytes.
      const z = showZeroSpan();
      const srcName = this.keyFresh("src");
      const outName = this.keyFresh("out");
      const iName = this.keyFresh("i");
      const src = { kind: "IdentExpr" as const, name: srcName, span: z };
      const out = { kind: "IdentExpr" as const, name: outName, span: z };
      const i = { kind: "IdentExpr" as const, name: iName, span: z };
      return jBlock([
        jLet(srcName, owner),
        jLetMut(outName, this.keyCall("Bytes.new", [])),
        jLetMut(iName, { kind: "IntLitExpr", raw: "0", value: 0n, span: z }),
        jWhile(
          { kind: "BinaryExpr", op: "<", left: i, right: jMethod(src, "len", []), span: z },
          jBlock([
            { kind: "ExprStmt", expr: jMethod(out, "push", [jMethod(src, "get", [i])]), hasSemi: true, span: z },
            { kind: "AssignStmt", target: { kind: "VarTarget", name: iName, span: z }, op: "+=", value: { kind: "IntLitExpr", raw: "1", value: 1n, span: z }, span: z },
          ]),
        ),
      ], out);
    }
    if (t.kind === "struct" && t.def.value === true) {
      return this.structLitFor(t.def, (f) => this.keyCloneMember({ kind: "FieldExpr", object: owner, field: f.name, fieldSpan: showZeroSpan(), span: showZeroSpan() }, f.type));
    }
    const box = this.keyBoxType(t);
    if (box === undefined) return owner;
    const helpers = this.keyHelpersMap.get(typeName(box))!;
    return this.keyCall(helpers.clone, [owner]);
  }

  /** The struct clone body: rebuild field-wise. */
  private buildKeyCloneStructDecl(box: StructType, name: string): FnDecl {
    const self: Expr = { kind: "IdentExpr", name: "self", span: showZeroSpan() };
    const tail =
      box.def.isTuple === true
        ? { kind: "TupleExpr" as const, elems: box.def.fields.map((f) => this.keyCloneMember(this.keyField(self, f.name), f.type)), span: showZeroSpan() }
        : this.structLitFor(box.def, (f) => this.keyCloneMember(this.keyField(self, f.name), f.type));
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: this.typeExprFor(box),
      body: jBlock([], tail),
      span: showZeroSpan(),
    };
  }

  /** The enum clone body: reconstruct the matched variant's payloads. */
  private buildKeyCloneEnumDecl(box: EnumType, name: string): FnDecl {
    const def = box.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const body = this.keyCall(jPath(base, variant.name), variant.payloads.map((_p, pi) => this.keyCloneMember({ kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() }, _p)));
      return jArm(pattern, body);
    });
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: showZeroSpan(),
      params: [this.keySelfParam(box)],
      returnType: this.typeExprFor(box),
      body: jBlock([], jMatch({ kind: "IdentExpr", name: "self", span: showZeroSpan() }, arms)),
      span: showZeroSpan(),
    };
  }

  /** A plain-name call expression (`T.__key_hash(x)`, `Bytes.new()`). */
  private keyCall(callee: string | Expr, args: Expr[]): Expr {
    const calleeExpr = typeof callee === "string"
      ? callee.includes(".")
        ? ({ kind: "PathExpr", segments: callee.split("."), span: showZeroSpan() } as Expr)
        : ({ kind: "IdentExpr", name: callee, span: showZeroSpan() } as Expr)
      : callee;
    return { kind: "CallExpr", callee: calleeExpr, args, span: showZeroSpan() };
  }

  /** A struct literal for `def`, field values built per field. */
  private structLitFor(def: StructDef, value: (f: { name: string; type: RhoType }) => Expr): Expr {
    return {
      kind: "StructLitExpr",
      name: def.genericBase ?? def.name,
      nameSpan: showZeroSpan(),
      ...(def.genericBase !== undefined
        ? { typeArgs: (def.typeArgs ?? []).map((a) => this.keyTypeExprFor(a)) }
        : {}),
      fields: def.fields.map((f) => ({ name: f.name, nameSpan: showZeroSpan(), value: value(f), span: showZeroSpan() })),
      span: showZeroSpan(),
    };
  }

  // ------------------------------------------------------------------
  // Synthesized ToJson / FromJson impls (the Show precedent, item 32/37)
  // ------------------------------------------------------------------

  /**
   * The declared ToJson trait this program carries, with the tree type its
   * signature names: a trait whose name ends in `ToJson` and whose one
   * method is `toJson(self) -> T` with T the module's Json shape enum (see
   * `jsonShapeEnum`). The trait lives with the Json type — std/json
   * declares it — and the compiler-provided impls register under exactly
   * this (flattened) trait name, so a `T: ToJson` bound, a `dyn ToJson`
   * cast and a `.toJson()` call all see them like user impls. undefined
   * when no such trait is declared: the synthesis hooks no-op and every
   * call site keeps its ordinary no-method voice.
   */
  private toJsonTraitInfo(): { name: string; jsonType: RhoType } | undefined {
    for (const [name, decl] of this.traits) {
      if (!tailNameIs(name, "ToJson")) continue;
      if (decl.methods.length !== 1 || decl.methods[0]!.name !== "toJson") continue;
      const ret = decl.methods[0]!.returnType;
      if (ret === undefined || ret.kind !== "NamedType") continue;
      const resolved = this.resolveTypeExpr(ret);
      if (resolved.kind === "error") continue;
      if (this.jsonShapeEnum(resolved) === undefined) continue;
      return { name, jsonType: resolved };
    }
    return undefined;
  }

  /**
   * The declared FromJson trait, with the two types its signature names:
   * `fromJson(v: JSON) -> Result[_, JERR]`, the one trait form whose method
   * may take no `self` (the From conversion's law — the impl header names
   * the target type, the method is a conversion function). The error shape
   * is validated (`jerrShape`), so the synthesized decode arms can build
   * `JErr { msg, pos }` values the trait itself promises.
   */
  private fromJsonTraitInfo(): { name: string; jsonType: RhoType; jerrType: RhoType } | undefined {
    for (const [name, decl] of this.traits) {
      if (!tailNameIs(name, "FromJson")) continue;
      const method = decl.methods.length === 1 ? decl.methods[0]! : undefined;
      if (method === undefined || method.name !== "fromJson") continue;
      if (method.params[0]?.isSelf === true || method.params.length !== 1) continue;
      if (method.params[0]!.type.kind !== "NamedType") continue;
      const jsonType = this.resolveTypeExpr(method.params[0]!.type);
      if (jsonType.kind === "error") continue;
      if (this.jsonShapeEnum(jsonType) === undefined) continue;
      const ret = method.returnType;
      if (ret === undefined || ret.kind !== "NamedType" || ret.name !== "Result" || ret.typeArgs.length !== 2) {
        continue;
      }
      const jerrType = this.resolveTypeExpr(ret.typeArgs[1]!);
      if (jerrType.kind === "error") continue;
      if (this.jerrShape(jerrType) === undefined) continue;
      return { name, jsonType, jerrType };
    }
    return undefined;
  }

  /**
   * Whether `type` is the Json shape enum the synthesized tree bodies
   * construct: the seven variants with the expected payloads (Str carries
   * `Bytes`, Int `i64`, Arr an array of the same enum, Obj an array of the
   * `{ key: Bytes, val: Json }` member struct). The synthesized impls are
   * written against this construction surface and nothing else, so a trait
   * that names any other type never arms them.
   */
  private jsonShapeEnum(type: RhoType): EnumType | undefined {
    if (type.kind !== "enum") return undefined;
    const def = type.def;
    const byName = new Map(def.variants.map((v) => [v.name, v] as const));
    if (byName.size !== 7) return undefined;
    for (const bare of ["Null", "Bool", "Int", "Float", "Str", "Arr", "Obj"]) {
      if (!byName.has(bare)) return undefined;
    }
    const payload = (variant: string): RhoType | undefined => byName.get(variant)!.payloads[0];
    const boolP = payload("Bool");
    const intP = payload("Int");
    const floatP = payload("Float");
    const strP = payload("Str");
    const arrP = payload("Arr");
    const objP = payload("Obj");
    if (
      byName.get("Null")!.payloads.length !== 0 ||
      boolP?.kind !== "prim" ||
      boolP.name !== "bool" ||
      intP?.kind !== "prim" ||
      intP.name !== "i64" ||
      floatP?.kind !== "prim" ||
      floatP.name !== "f64" ||
      strP?.kind !== "bytes" ||
      arrP?.kind !== "array" ||
      !typesEqual(arrP.elem, type) ||
      objP?.kind !== "array"
    ) {
      return undefined;
    }
    const member = objP.elem;
    if (member.kind !== "struct" || member.def.fixArray !== undefined) return undefined;
    const key = member.def.fields.find((f) => f.name === "key");
    const val = member.def.fields.find((f) => f.name === "val");
    if (key?.type.kind !== "bytes" || val === undefined || !typesEqual(val.type, type)) return undefined;
    return type;
  }

  /** The JErr shape the decode arms construct: `{ msg: string, pos: i32 }`. */
  private jerrShape(type: RhoType): StructType | undefined {
    if (type.kind !== "struct" || type.def.fixArray !== undefined) return undefined;
    if (type.def.fields.length !== 2) return undefined;
    const msg = type.def.fields.find((f) => f.name === "msg");
    const pos = type.def.fields.find((f) => f.name === "pos");
    if (msg?.type.kind !== "prim" || msg.type.name !== "string") return undefined;
    if (pos?.type.kind !== "prim" || pos.type.name !== "i32") return undefined;
    return type;
  }

  /**
   * Whether `type` can carry a compiler-provided ToJson impl: every field
   * (or payload, or element) convertible, recursing through composites. The
   * `visiting` set breaks self-referential shapes (`struct Node { next:
   * Option[Node] }`): a type already being decided counts as convertible,
   * and the impl synthesized for it resolves its nested needs by name.
   * A Map/Set member (a hash table's member order is the table's history,
   * not a document law), a `weak`, a function value, a fixed array, `unit`
   * or `v128` member has no default. An existing `toJson` method — a user
   * impl of any trait — makes the member convertible without synthesis.
   */
  private canJson(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return type.name !== "unit" && type.name !== "v128";
    if (type.kind === "bytes") return true;
    if (type.kind === "array") return this.canJson(type.elem, visiting);
    if (
      type.kind === "map" ||
      type.kind === "set" ||
      type.kind === "weak" ||
      type.kind === "fn" ||
      type.kind === "dyn" ||
      type.kind === "error"
    ) {
      return false;
    }
    const toJson = this.methods.get(typeName(type))?.get("toJson");
    if (toJson !== undefined && this.toJsonTraitInfo() !== undefined && typesEqual(toJson.returnType, this.toJsonTraitInfo()!.jsonType)) {
      return true;
    }
    const tName = typeName(type);
    if (visiting.has(tName)) return true; // break the recursion; bodies resolve by name
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined) {
        ok = false; // a fixed array has no tree shape; not wired
      } else {
        ok = type.def.fields.every((f) => this.canJson(f.type, visiting));
      }
    } else {
      ok = type.def.variants.every((v) => v.payloads.every((p) => this.canJson(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The FromJson twin of `canJson`: every member decodable. The difference
   * from the toJson side is the impl surface: FromJson impls are conversion
   * registrations (`fromJsonImpls`), not method-table entries — there is no
   * receiver to hang a method on.
   */
  private canFromJson(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return type.name !== "unit" && type.name !== "v128";
    if (type.kind === "bytes") return true;
    if (type.kind === "array") return this.canFromJson(type.elem, visiting);
    if (
      type.kind === "map" ||
      type.kind === "set" ||
      type.kind === "weak" ||
      type.kind === "fn" ||
      type.kind === "dyn" ||
      type.kind === "error"
    ) {
      return false;
    }
    if (this.fromJsonImpls.has(typeName(type))) return true;
    const tName = typeName(type);
    if (visiting.has(tName)) return true;
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined) {
        ok = false;
      } else {
        ok = type.def.fields.every((f) => this.canFromJson(f.type, visiting));
      }
    } else {
      ok = type.def.variants.every((v) => v.payloads.every((p) => this.canFromJson(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The first member of `type` with no tree form, as the refusal names it —
   * the diagnostic twin of `canJson`, run only when the synthesis declined:
   * a Map/Set member (a table's member order is its history, not a
   * document law), a `weak`, a function value, `unit`/`V128`, a fixed
   * array. undefined when every member is convertible (the decline was the
   * runaway-name guard) or a user impl already serves the member.
   */
  private jsonBlocker(type: RhoType, visiting: Set<string>): string | undefined {
    if (type.kind === "prim") {
      if (type.name === "unit") return "a 'unit' member has no tree form";
      if (type.name === "v128") return "a 'V128' member has no tree form";
      return undefined;
    }
    if (type.kind === "bytes") return undefined;
    if (type.kind === "array") return this.jsonBlocker(type.elem, visiting);
    if (type.kind === "map" || type.kind === "set") {
      return `a '${typeName(type)}' member has no document order (the table's member order is its history, not a law)`;
    }
    if (type.kind === "weak") return `a '${typeName(type)}' member has no tree form`;
    if (type.kind === "fn") return "a function-value member has no tree form";
    if (type.kind === "dyn") return `a 'dyn ${type.traitName}' member has no tree form`;
    if (type.kind === "error") return undefined;
    const toJson = this.methods.get(typeName(type))?.get("toJson");
    if (toJson !== undefined && this.toJsonTraitInfo() !== undefined && typesEqual(toJson.returnType, this.toJsonTraitInfo()!.jsonType)) {
      return undefined;
    }
    const tName = typeName(type);
    if (visiting.has(tName)) return undefined;
    visiting.add(tName);
    let blocker: string | undefined;
    if (type.kind === "struct") {
      if (type.def.fixArray !== undefined) {
        blocker = "a fixed-array member is not wired for the tree";
      } else {
        for (const f of type.def.fields) {
          blocker = this.jsonBlocker(f.type, visiting);
          if (blocker !== undefined) break;
        }
      }
    } else {
      for (const v of type.def.variants) {
        for (const p of v.payloads) {
          blocker = this.jsonBlocker(p, visiting);
          if (blocker !== undefined) break;
        }
        if (blocker !== undefined) break;
      }
    }
    visiting.delete(tName);
    return blocker;
  }

  /**
   * The compiler-provided ToJson impl for `type`, synthesized on demand:
   * the impl exists only once the program needs it (a `.toJson()` call, a
   * `T: ToJson` bound, a `dyn ToJson` cast), so a module that never writes
   * a tree pays nothing for it (the size law). The synthesized `T__toJson`
   * registers exactly where a user impl registers — the method table, the
   * trait-impl registry, the function order — so a user `impl ToJson for T`
   * declared anywhere simply wins (the method lookup answers before the
   * synthesis hook fires), and the impl composes with `dyn ToJson` and
   * bounds like any registered impl. Returns undefined (no default) for
   * every shape `canJson` refuses and past the runaway name guard.
   */
  private ensureToJsonDefault(type: RhoType, span: Span): FnSignature | undefined {
    const prop = this.toJsonTraitInfo();
    if (prop === undefined) return undefined;
    if (
      type.kind !== "struct" &&
      type.kind !== "enum" &&
      type.kind !== "array" &&
      type.kind !== "bytes"
    ) {
      return undefined;
    }
    const tName = typeName(type);
    const mangled = `${tName}__toJson`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canJson(type, new Set())) return undefined;

    const decl = this.buildToJsonDecl(type, prop.jsonType);
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params: [{ name: "self", type, nameSpan: decl.nameSpan }],
      returnType: prop.jsonType,
      declSpan: decl.span,
    };
    sig.traitName = prop.name;
    // Register everywhere a user impl registers, BEFORE the body is queued:
    // the body's own pieces may need this very impl back (recursion).
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("toJson", sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get(prop.name) ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set(prop.name, byType);
    this.pendingInstances.push({
      mangled,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * The compiler-provided FromJson impl for `type`, synthesized on demand
   * (`T.fromJson(v)` inside `json.parseAs[T]` being the reachable site).
   * The synthesized `T__fromJson` is a plain mangled conversion — it takes
   * the tree by value and answers `Result[T, JErr]` — registered in the
   * function order like a user conversion (which mangles to the same name
   * and always wins: `fromJsonImpls` is consulted before this runs). The
   * decode arms name every failing field, and a shape that cannot decode
   * (`canFromJson`) keeps the bound's ordinary refusal.
   */
  private ensureFromJsonDefault(type: RhoType, span: Span): FnSignature | undefined {
    const prop = this.fromJsonTraitInfo();
    if (prop === undefined) return undefined;
    if (
      type.kind !== "struct" &&
      type.kind !== "enum" &&
      type.kind !== "array" &&
      type.kind !== "bytes"
    ) {
      return undefined;
    }
    const tName = typeName(type);
    const mangled = `${tName}__fromJson`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canFromJson(type, new Set())) return undefined;

    // The signature registers BEFORE the body is built: a recursive shape
    // (`struct Node { next: Option[Node] }`) needs its own name back while
    // the nested decode expressions materialize, and the nested impls' own
    // registration must be settled by the time this body is checked.
    const sig: FnSignature = {
      name: mangled,
      nameSpan: showZeroSpan(),
      params: [{ name: "v", type: prop.jsonType, nameSpan: showZeroSpan() }],
      returnType: this.ctx.getOrCreateResult(type, prop.jerrType),
      declSpan: showZeroSpan(),
    };
    sig.traitName = prop.name;
    this.functions.set(mangled, sig);
    const decl = this.buildFromJsonDecl(type, prop);
    sig.nameSpan = decl.nameSpan;
    sig.declSpan = decl.span;
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const byType = this.traitImpls.get(prop.name) ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set(prop.name, byType);
    this.pendingInstances.push({
      mangled,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /** The synthesized ToJson impl declaration for one convertible shape. */
  private buildToJsonDecl(type: RhoType, jsonType: RhoType): FnDecl {
    const jsonName = typeName(jsonType);
    const memberName = this.jsonMemberName(jsonType);
    let body: BlockExpr;
    switch (type.kind) {
      case "bytes":
        body = jBlock([], jJsonCtor(jsonName, "Str", [jIdent("self")]));
        break;
      case "array":
        body = this.buildArrayToJsonBody(type, jsonName);
        break;
      case "struct":
        body = type.def.isTuple
          ? jBlock(
              [],
              jJsonCtor(
                jsonName,
                "Arr",
                [jArrayLit(type.def.fields.map((f) => this.toJsonPiece(jField(jIdent("self"), f.name), f.type, jsonName)))],
              ),
            )
          : jBlock(
              [],
              jJsonCtor(
                jsonName,
                "Obj",
                [
                  jArrayLit(
                    [...type.def.fields]
                      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
                      .map((f) => jMemberLit(memberName, f.name, this.toJsonPiece(jField(jIdent("self"), f.name), f.type, jsonName))),
                  ),
                ],
              ),
            );
        break;
      case "enum":
        body = this.buildEnumToJsonBody(type, jsonName, memberName);
        break;
      default:
        body = jBlock([], jJsonCtor(jsonName, "Null", []));
    }
    return {
      kind: "FnDecl",
      isPub: false,
      name: `${typeName(type)}__toJson`,
      nameSpan: showZeroSpan(),
      params: [this.showSelfParam(type)],
      returnType: { kind: "NamedType", name: jsonName, typeArgs: [], span: showZeroSpan() },
      body,
      span: showZeroSpan(),
    };
  }

  /** The member struct of the Json shape's Obj payload (`json.Member`). */
  private jsonMemberName(jsonType: RhoType): string {
    const enumType = jsonType as EnumType;
    const obj = enumType.def.variants.find((v) => v.name === "Obj")!;
    const arr = obj.payloads[0]! as ArrayType;
    return (arr.elem as StructType).def.name;
  }

  /** One field's tree piece: scalars construct their variant directly,
   * composites ride the `.toJson()` method (user impl or synthesized). */
  private toJsonPiece(expr: Expr, type: RhoType, jsonName: string): Expr {
    if (type.kind === "prim") {
      if (type.name === "string") {
        return jJsonCtor(jsonName, "Str", [jMethod(expr, "intoBytes", [])]);
      }
      if (type.name === "i64") return jJsonCtor(jsonName, "Int", [expr]);
      if (type.name === "i32") return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      if (type.name === "byte") return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      if (type.name === "u64") {
        // The tree's Int is an i64, so a u64 above i64's maximum has no
        // unsigned spelling to ride: the WORD crosses instead (the same law
        // an i64 field spells). Values below 2^63 carry themselves exactly;
        // the top half carries its two's-complement negative reading, which
        // the decode gate refuses — a document round-trips a u64 field
        // exactly when its values fit the tree's own integer domain.
        return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      }
      if (type.name === "u32" || type.name === "u16") {
        // The value's unsigned decimal is the JSON number: the widen to i64
        // is lossless (0..2^32-1 / 0..65535), so the Int carries the exact
        // value (4294967295 stays 4294967295, never the signed -1 reading).
        return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      }
      if (type.name === "i8" || type.name === "i16") {
        return jJsonCtor(jsonName, "Int", [jCast(expr, "i64")]);
      }
      if (type.name === "f64") return jJsonCtor(jsonName, "Float", [expr]);
      if (type.name === "f32") return jJsonCtor(jsonName, "Float", [jCast(expr, "f64")]);
      if (type.name === "bool") return jJsonCtor(jsonName, "Bool", [expr]);
      if (type.name === "char") {
        // One scalar as a one-character JSON string (UTF-8; the serializer
        // escapes it). The interpolation is the spelling that renders a
        // scalar as text; intoBytes moves the text's bytes into the tree.
        return jJsonCtor(jsonName, "Str", [
          jMethod({ kind: "InterpStringExpr", parts: [{ kind: "expr", expr }], span: showZeroSpan() }, "intoBytes", []),
        ]);
      }
      return expr;
    }
    if (type.kind === "bytes") return jJsonCtor(jsonName, "Str", [expr]);
    return jMethod(expr, "toJson", []);
  }

  /** The array body: one element per push, the array's own order. */
  private buildArrayToJsonBody(type: ArrayType, jsonName: string): BlockExpr {
    const outType: TypeExpr = {
      kind: "NamedType",
      name: "Array",
      typeArgs: [{ kind: "NamedType", name: jsonName, typeArgs: [], span: showZeroSpan() }],
      span: showZeroSpan(),
    };
    return jBlock(
      [
        jLetMut("out", jMethod(jIdent("Array"), "new", []), outType),
        {
          kind: "ForStmt",
          name: "v",
          nameSpan: showZeroSpan(),
          iterable: { kind: "expr", expr: jIdent("self") },
          body: jBlock([jStmt(jMethod(jIdent("out"), "push", [this.toJsonPiece(jIdent("v"), type.elem, jsonName)]))], undefined),
          span: showZeroSpan(),
        },
      ],
      jJsonCtor(jsonName, "Arr", [jIdent("out")]),
    );
  }

  /** The enum body: Option is nullable, Result a one-member object, the
   * Json tree itself rides through, and a user enum's payload-less variants
   * are strings while payload ones are `{"tag": name, "values": [...]}`. */
  private buildEnumToJsonBody(type: EnumType, jsonName: string, memberName: string): BlockExpr {
    const base = type.def.genericBase ?? type.def.name;
    if (base === "Option" && type.def.typeArgs?.length === 1) {
      const elem = type.def.typeArgs[0]!;
      return jBlock(
        [],
        jMatch(jIdent("self"), [
          jArm(jVariantPat("Option", "None", []), jJsonCtor(jsonName, "Null", [])),
          jArm(jVariantPat("Option", "Some", [jIdentPat("v")]), this.toJsonPiece(jIdent("v"), elem, jsonName)),
        ]),
      );
    }
    if (base === "Result" && type.def.typeArgs?.length === 2) {
      const okT = type.def.typeArgs[0]!;
      const errT = type.def.typeArgs[1]!;
      return jBlock(
        [],
        jMatch(jIdent("self"), [
          jArm(
            jVariantPat("Result", "Ok", [jIdentPat("t")]),
            jJsonCtor(jsonName, "Obj", [jArrayLit([jMemberLit(memberName, "ok", this.toJsonPiece(jIdent("t"), okT, jsonName))])]),
          ),
          jArm(
            jVariantPat("Result", "Err", [jIdentPat("e")]),
            jJsonCtor(jsonName, "Obj", [jArrayLit([jMemberLit(memberName, "err", this.toJsonPiece(jIdent("e"), errT, jsonName))])]),
          ),
        ]),
      );
    }
    const arms: MatchArm[] = type.def.variants.map((variant) => {
      if (variant.payloads.length === 0) {
        return jArm(
          jVariantPat(base, variant.name, []),
          jJsonCtor(jsonName, "Str", [jMethod(jStr(variant.name), "intoBytes", [])]),
        );
      }
      const payloadExprs = variant.payloads.map((p, pi) => this.toJsonPiece(jIdent(`a${pi}`), p, jsonName));
      return jArm(
        jVariantPat(base, variant.name, variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`))),
        jJsonCtor(jsonName, "Obj", [
          jArrayLit([
            jMemberLit(memberName, "tag", jJsonCtor(jsonName, "Str", [jMethod(jStr(variant.name), "intoBytes", [])])),
            jMemberLit(memberName, "values", jJsonCtor(jsonName, "Arr", [jArrayLit(payloadExprs)])),
          ]),
        ]),
      );
    });
    return jBlock([], jMatch(jIdent("self"), arms));
  }

  /**
   * The synthesized FromJson impl declaration for one decodable shape. The
   * decode law: every failure is the trait's own `JErr { msg, pos }` with
   * `pos` at -1 (a tree carries no document offsets — only `parse`'s own
   * failures do) and a message that names the failing member, wrapped once
   * per path step (`field 'p': field 'x': missing`).
   */
  private buildFromJsonDecl(type: RhoType, prop: { name: string; jsonType: RhoType; jerrType: RhoType }): FnDecl {
    const jsonName = typeName(prop.jsonType);
    const errName = typeName(prop.jerrType);
    const body = this.fromJsonBody(type, jsonName, errName, "v");
    return {
      kind: "FnDecl",
      isPub: false,
      name: `${typeName(type)}__fromJson`,
      nameSpan: showZeroSpan(),
      params: [
        {
          name: "v",
          nameSpan: showZeroSpan(),
          type: { kind: "NamedType", name: jsonName, typeArgs: [], span: showZeroSpan() },
          isSelf: false,
          span: showZeroSpan(),
        },
      ],
      returnType: {
        kind: "NamedType",
        name: "Result",
        typeArgs: [this.typeExprFor(type), { kind: "NamedType", name: errName, typeArgs: [], span: showZeroSpan() }],
        span: showZeroSpan(),
      },
      body,
      span: showZeroSpan(),
    };
  }

  /** Fresh binding name for a decode step's intermediates. */
  private decodeNameSeq = 0;

  /** `Result.Ok(x)` / `Result.Err(e)` — the builtin ctors resolve by the
   * expected type every arm carries. */
  private resultOk(value: Expr): Expr {
    return jCall(jPath("Result", "Ok"), [value]);
  }

  private resultErr(value: Expr): Expr {
    return jCall(jPath("Result", "Err"), [value]);
  }

  private optionSome(value: Expr): Expr {
    return jCall(jPath("Option", "Some"), [value]);
  }

  /** The arm body that gives up: `return Result.Err(JErr { msg, pos: -1 })`.
   * `pathParts` is the member path the message names — a compile-time
   * spelling (`field 'x'`) or one carrying runtime pieces (an array
   * element's index); the empty path is the top of a synthesized body,
   * where the shape itself is the subject. */
  private bailArm(pathParts: (Expr | string)[], textParts: (Expr | string)[], errName: string): Expr {
    return jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, textParts), jNeg1())))], undefined);
  }

  /** The message with the path step prefixed: `field 'x': expected a number`. */
  private pathFail(pathParts: (Expr | string)[], textParts: (Expr | string)[]): Expr {
    return jInterp(pathParts.length === 0 ? textParts : [...pathParts, ": ", ...textParts]);
  }

  /** The failure wrap for a nested conversion: the inner error rides with
   * its position, the message gains this decode's path step. */
  private wrapInner(pathParts: (Expr | string)[], innerIdent: string, errName: string): Expr {
    const innerMsg: Expr = pathParts.length === 0
      ? jField(jIdent(innerIdent), "msg")
      : jInterp([...pathParts, ": ", jField(jIdent(innerIdent), "msg")]);
    return this.resultErr(jErrLit(errName, innerMsg, jField(jIdent(innerIdent), "pos")));
  }

  /** A compile-time member path (`field 'x'`, `values[1]`). */
  private litPath(text: string): (Expr | string)[] {
    return [text];
  }

  /** The element path of an array at runtime: `field 'xs'[i]`, or the bare
   * `element i` at the top of a body. */
  private elemPath(pathParts: (Expr | string)[], indexIdent: string): (Expr | string)[] {
    return pathParts.length === 0 ? ["element ", jIdent(indexIdent)] : [...pathParts, "[", jIdent(indexIdent), "]"];
  }

  /**
   * The decode expression: answers `type` out of the tree value `expr`
   * (whose checked type is the Json tree), `return`ing the trait's error on
   * every failure. Nested conversions materialize their impl first —
   * registration precedes the body check — so the direct `X__fromJson`
   * call resolves like any plain call, user impl and synthesized default
   * alike.
   */
  private decodeExpr(expr: Expr, type: RhoType, jsonName: string, errName: string, pathParts: (Expr | string)[]): Expr {
    // The tree value under a member lookup (the member prelude keeps every
    // decode's subject a binding, so re-reads are free).
    const asIntMatch = (okArms: MatchArm[]): Expr =>
      jMatch(jCall(jIdent("json.asInt"), [expr]), [
        ...okArms,
        jArm(
          jVariantPat("Option", "None", []),
          this.bailArm(pathParts, ["expected an integer"], errName),
        ),
      ]);
    switch (type.kind) {
      case "prim": {
        switch (type.name) {
          case "i64":
            return jMatch(expr, [
              jArm(jVariantPat(jsonName, "Int", [jIdentPat("n")]), jIdent("n")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected an integer"], errName)),
            ]);
          case "i32": {
            const low: Expr = { kind: "UnaryExpr", op: "-", operand: jInt(2147483648), span: showZeroSpan() };
            const high = jInt(2147483647);
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), low), jBin("<=", jIdent("n"), high)),
                  jBlock([], jCast(jIdent("n"), "i32")),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["value out of range for i32"]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "byte":
          case "u16":
          case "i8":
          case "i16": {
            // The same gate law byte spells, one row per narrow domain: the
            // Int must carry the value in range BEFORE the wrapping cast.
            const [lo, hi, label]: [Expr, Expr, string] =
              type.name === "byte"
                ? [jInt(0), jInt(255), "byte"]
                : type.name === "u16"
                  ? [jInt(0), jInt(65535), "u16"]
                  : type.name === "i8"
                    ? [jNegInt(128), jInt(127), "i8"]
                    : [jNegInt(32768), jInt(32767), "i16"];
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), lo), jBin("<=", jIdent("n"), hi)),
                  jBlock([], jCast(jIdent("n"), type.name)),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, [`value out of range for ${label}`]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "u32": {
            // The Int must carry the value's unsigned reading: 0..4294967295.
            // The `as u32` from i64 wraps, so the range gate has to hold
            // BEFORE the cast — the same law the i32 and byte arms spell.
            // The bound is an i64 literal directly (4294967295 does not fit
            // the default i32 spelling the unadorned literal carries).
            const u32High: Expr = {
              kind: "IntLitExpr",
              raw: "4294967295i64",
              value: 4294967295n,
              suffix: "i64",
              span: showZeroSpan(),
            };
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), jInt(0)), jBin("<=", jIdent("n"), u32High)),
                  jBlock([], jCast(jIdent("n"), "u32")),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["value out of range for u32"]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "u64": {
            // The Int must carry the value's unsigned reading, which within
            // the tree's i64 domain is 0..2^63-1 (the top half of u64's
            // range has no positive i64 spelling to arrive in — the encode
            // side documents the same limit). The `as u64` from i64 wraps,
            // so the range gate has to hold BEFORE the cast — the same law
            // the u32 arm spells.
            const u64High: Expr = {
              kind: "IntLitExpr",
              raw: "9223372036854775807i64",
              value: 9223372036854775807n,
              suffix: "i64",
              span: showZeroSpan(),
            };
            return asIntMatch([
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("n")]),
                jIf(
                  jBin("&&", jBin(">=", jIdent("n"), jInt(0)), jBin("<=", jIdent("n"), u64High)),
                  jBlock([], jCast(jIdent("n"), "u64")),
                  jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["value out of range for u64"]), jNeg1())))], undefined),
                ),
              ),
            ]);
          }
          case "bool":
            return jMatch(jCall(jIdent("json.asBool"), [expr]), [
              jArm(jVariantPat("Option", "Some", [jIdentPat("b")]), jIdent("b")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a bool"], errName)),
            ]);
          case "f64":
            return jMatch(expr, [
              jArm(jVariantPat(jsonName, "Int", [jIdentPat("n")]), jCast(jIdent("n"), "f64")),
              jArm(jVariantPat(jsonName, "Float", [jIdentPat("x")]), jIdent("x")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a number"], errName)),
            ]);
          case "f32":
            return jMatch(expr, [
              jArm(jVariantPat(jsonName, "Int", [jIdentPat("n")]), jCast(jCast(jIdent("n"), "f64"), "f32")),
              jArm(jVariantPat(jsonName, "Float", [jIdentPat("x")]), jCast(jIdent("x"), "f32")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a number"], errName)),
            ]);
          case "string":
            return jMatch(jCall(jIdent("json.asText"), [expr]), [
              jArm(jVariantPat("Option", "Some", [jIdentPat("s")]), jIdent("s")),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a string (valid utf-8)"], errName)),
            ]);
          case "char":
            return jMatch(jCall(jIdent("json.asText"), [expr]), [
              jArm(
                jVariantPat("Option", "Some", [jIdentPat("s")]),
                jBlock(
                  [
                    jLet("cs", jMethod(jIdent("s"), "chars", [])),
                    jStmt(
                      jIf(
                        jBin("!=", jMethod(jIdent("cs"), "len", []), jInt(1)),
                        jBlock([jReturn(this.resultErr(jErrLit(errName, this.pathFail(pathParts, ["expected exactly one character"]), jNeg1())))], undefined),
                      ),
                    ),
                  ],
                  { kind: "IndexExpr", object: jIdent("cs"), index: jInt(0), span: showZeroSpan() },
                ),
              ),
              jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a character"], errName)),
            ]);
          default:
            // unit and v128 never pass canJson/canFromJson; the rest of the
            // primitive surface is i32/i64/byte/f32/f64/bool/string/char.
            return expr;
        }
      }
      case "bytes":
        return jMatch(jCall(jIdent("json.asStr"), [expr]), [
          jArm(jVariantPat("Option", "Some", [jIdentPat("b")]), jIdent("b")),
          jArm(jWildcardPat(), this.bailArm(pathParts, ["expected a string"], errName)),
        ]);
      default: {
        break;
      }
    }
    // The Json tree itself rides through unchanged: identity is the fixed
    // point the round-trip law needs of every member shape.
    if (typeName(type) === jsonName) {
      return expr;
    }
    // Every named or container shape decodes through its own impl — a
    // user conversion, else the compiler-provided form — materialized
    // BEFORE the parent's body checks, so the direct call resolves like
    // any plain call and a recursive shape terminates by name (the
    // registration the signature made before its body was built).
    const mangled = this.ensureFromJsonDefault(type, showZeroSpan())?.name ?? `${typeName(type)}__fromJson`;
    return jMatch(jCall(jIdent(mangled), [expr]), [
      jArm(jVariantPat("Result", "Ok", [jIdentPat("x")]), jIdent("x")),
      jArm(jVariantPat("Result", "Err", [jIdentPat("e")]), jBlock([jReturn(this.wrapInner(pathParts, "e", errName))], undefined)),
    ]);
  }

  /** One member step deeper: `field 'ok'`, nested after the caller's path. */
  private memberPath(pathParts: (Expr | string)[], field: string): (Expr | string)[] {
    return [...pathParts, "field '", field, "'"];
  }

  /** `(A, B, ...)` out of `[a0, a1, ...]` — the fixed element count is the
   * length law, each element named `path[i]`. Answers the decoded tuple
   * itself; the top-of-tree body wraps with Result.Ok. */
  private decodeTupleExpr(
    expr: Expr,
    type: StructType,
    jsonName: string,
    errName: string,
    pathParts: (Expr | string)[],
  ): Expr {
    const fields = type.def.fields;
    const stmts: Stmt[] = [
      {
        kind: "ExprStmt",
        expr: jIf(
          jBin("!=", jMethod(jIdent("items"), "len", []), jInt(fields.length)),
          jBlock(
            [
              jReturn(
                this.resultErr(
                  jErrLit(
                    errName,
                    this.pathFail(pathParts, ["expected ", jInt(fields.length), " elements, found ", jMethod(jIdent("items"), "len", [])]),
                    jNeg1(),
                  ),
                ),
              ),
            ],
            undefined,
          ),
        ),
        hasSemi: true,
        span: showZeroSpan(),
      },
    ];
    const elems: Expr[] = [];
    fields.forEach((f, i) => {
      const jsonBinding = `t${i}j`;
      stmts.push(jLet(jsonBinding, { kind: "IndexExpr", object: jIdent("items"), index: jInt(i), span: showZeroSpan() }));
      stmts.push(jLet(`t${i}`, this.decodeExpr(jIdent(jsonBinding), f.type, jsonName, errName, [...pathParts, "[", jInt(i), "]"])));
      elems.push(jIdent(`t${i}`));
    });
    return jMatch(expr, [
      jArm(
        jVariantPat(jsonName, "Arr", [jIdentPat("items")]),
        jBlock(stmts, { kind: "TupleExpr", elems, span: showZeroSpan() }),
      ),
      jArm(jWildcardPat(), this.bailArm(pathParts, ["expected an array"], errName)),
    ]);
  }

  /**
   * A user enum's decode: a payload-less variant is a string equal to its
   * name; a payload variant is the `{"tag": name, "values": [...]}` object
   * the ToJson side writes. The tag names the variant, `values` carries the
   * payloads in declaration order, and a tag nothing answers is the error.
   */
  private decodeUserEnumExpr(
    expr: Expr,
    type: EnumType,
    jsonName: string,
    errName: string,
    pathParts: (Expr | string)[],
  ): Expr {
    const base = type.def.genericBase ?? type.def.name;
    const bare = type.def.variants.filter((v) => v.payloads.length === 0);
    const payloaded = type.def.variants.filter((v) => v.payloads.length > 0);
    const unknown = (): Expr => this.bailArm(pathParts, [`unknown variant of '${typeName(type)}'`], errName);

    // The string arm: one `==` per bare variant, right-nested through the
    // else branches; the last else refuses.
    const buildStrChain = (idx: number): Expr => {
      if (idx >= bare.length) {
        return unknown();
      }
      const variant = bare[idx]!;
      return jIf(
        jBin("==", jIdent("s"), jMethod(jStr(variant.name), "intoBytes", [])),
        jBlock([], this.resultOk(jCall(jPath(base, variant.name), []))),
        jBlock([jReturn(buildStrChain(idx + 1))], undefined),
      );
    };

    // The object arm: read `tag` as text, then one branch per payload
    // variant (the `values` array decoded element-wise), the last else
    // refusing the tag nothing answered.
    const buildObjChain = (idx: number): Expr => {
      if (idx >= payloaded.length) {
        return unknown();
      }
      const variant = payloaded[idx]!;
      const stmts: Stmt[] = [
        jLet(
          "vals",
          jMatch(jCall(jIdent("json.get"), [expr, jStr("values")]), [
            jArm(
              jVariantPat("Option", "Some", [jVariantPat(jsonName, "Arr", [jIdentPat("items")])]),
              jIdent("items"),
            ),
            jArm(jWildcardPat(), this.bailArm(pathParts, ["values: expected an array"], errName)),
          ]),
        ),
        {
          kind: "ExprStmt",
          expr: jIf(
            jBin("!=", jMethod(jIdent("vals"), "len", []), jInt(variant.payloads.length)),
            jBlock(
              [
                jReturn(
                  this.resultErr(
                    jErrLit(
                      errName,
                      this.pathFail(pathParts, ["values: expected ", jInt(variant.payloads.length), " payloads, found ", jMethod(jIdent("vals"), "len", [])]),
                      jNeg1(),
                    ),
                  ),
                ),
              ],
              undefined,
            ),
          ),
          hasSemi: true,
          span: showZeroSpan(),
        },
      ];
      const payloadIdents: string[] = [];
      variant.payloads.forEach((p, pi) => {
        const jsonBinding = `p${pi}j`;
        const valBinding = `p${pi}`;
        payloadIdents.push(valBinding);
        stmts.push(jLet(jsonBinding, { kind: "IndexExpr", object: jIdent("vals"), index: jInt(pi), span: showZeroSpan() }));
        stmts.push(jLet(valBinding, this.decodeExpr(jIdent(jsonBinding), p, jsonName, errName, [...pathParts, "values[", jInt(pi), "]"])));
      });
      return jIf(
        jBin("==", jIdent("tag"), jStr(variant.name)),
        jBlock(stmts, this.resultOk(jCall(jPath(base, variant.name), payloadIdents.map(jIdent)))),
        jBlock([jReturn(buildObjChain(idx + 1))], undefined),
      );
    };
    const tagRead: Stmt = jLet(
      "tag",
      jMatch(jCall(jIdent("json.get"), [expr, jStr("tag")]), [
        jArm(
          jVariantPat("Option", "Some", [jIdentPat("t")]),
          jMatch(jCall(jIdent("json.asText"), [jIdent("t")]), [
            jArm(jVariantPat("Option", "Some", [jIdentPat("name")]), jIdent("name")),
            jArm(jWildcardPat(), this.bailArm(pathParts, ["tag: expected a string"], errName)),
          ]),
        ),
        jArm(jWildcardPat(), this.bailArm(pathParts, ["tag: missing"], errName)),
      ]),
    );
    const objArmBody = jBlock([tagRead], buildObjChain(0));

    const arms: MatchArm[] = [];
    if (bare.length > 0) {
      arms.push(jArm(jVariantPat(jsonName, "Str", [jIdentPat("s")]), buildStrChain(0)));
    }
    if (payloaded.length > 0) {
      arms.push(jArm(jVariantPat(jsonName, "Obj", [jWildcardPat()]), objArmBody));
    }
    if (arms.length === 2) {
      arms.push(jArm(jWildcardPat(), this.bailArm(pathParts, [`expected a string or object for '${typeName(type)}'`], errName)));
    } else {
      arms.push(jArm(jWildcardPat(), this.bailArm(pathParts, [bare.length > 0 ? `expected a string for '${typeName(type)}'` : `expected an object for '${typeName(type)}'`], errName)));
    }
    return jMatch(expr, arms);
  }

  /** The whole `fromJson` body for one shape: the top-of-tree decode with
   * its shape gate (`expected an object for 'P'`), answering Result. */
  private fromJsonBody(
    type: RhoType,
    jsonName: string,
    errName: string,
    src: string,
  ): BlockExpr {
    const subject = jIdent(src);
    // The Json tree itself and Bytes: identity (the tree rides through, the
    // buffer rides as the string's own bytes).
    if (typeName(type) === jsonName || type.kind === "bytes") {
      return jBlock([], this.resultOk(subject));
    }
    if (type.kind === "array") {
      const elem = type.elem;
      const outType: TypeExpr = { kind: "NamedType", name: "Array", typeArgs: [this.typeExprFor(elem)], span: showZeroSpan() };
      return jBlock(
        [],
        jMatch(subject, [
          jArm(
            jVariantPat(jsonName, "Arr", [jIdentPat("items")]),
            jBlock(
              [
                jLetMut("out", jMethod(jIdent("Array"), "new", []), outType),
                jLetMut("i", jInt(0)),
                jWhile(
                  jBin("<", jIdent("i"), jMethod(jIdent("items"), "len", [])),
                  jBlock([
                    jLet("ej", { kind: "IndexExpr", object: jIdent("items"), index: jIdent("i"), span: showZeroSpan() }),
                    jLet("e", this.decodeExpr(jIdent("ej"), elem, jsonName, errName, this.elemPath([], "i"))),
                    jStmt(jMethod(jIdent("out"), "push", [jIdent("e")])),
                    {
                      kind: "AssignStmt",
                      target: { kind: "VarTarget", name: "i", span: showZeroSpan() },
                      op: "=",
                      value: jBin("+", jIdent("i"), jInt(1)),
                      span: showZeroSpan(),
                    },
                  ]),
                ),
              ],
              this.resultOk(jIdent("out")),
            ),
          ),
          jArm(jWildcardPat(), this.bailArm([], ["expected an array"], errName)),
        ]),
      );
    }
    if (type.kind === "struct") {
      if (type.def.isTuple) {
        return jBlock([], this.resultOk(this.decodeTupleExpr(subject, type, jsonName, errName, [])));
      }
      // The bindings are sequence-named, never field-named: a synthesized
      // body must read like compiler output, and a snake_case field would
      // otherwise name a local the style lint speaks against.
      const stmts: Stmt[] = [];
      const fieldIdents: [string, Expr][] = [];
      for (const field of type.def.fields) {
        const jsonBinding = `f${this.decodeNameSeq}j`;
        const valBinding = `f${this.decodeNameSeq}`;
        this.decodeNameSeq += 1;
        stmts.push(
          jLet(
            jsonBinding,
            jMatch(jCall(jIdent("json.get"), [subject, jStr(field.name)]), [
              jArm(jVariantPat("Option", "Some", [jIdentPat(jsonBinding)]), jIdent(jsonBinding)),
              jArm(jWildcardPat(), this.bailArm([], [`field '${field.name}': missing`], errName)),
            ]),
          ),
        );
        stmts.push(
          jLet(valBinding, this.decodeExpr(jIdent(jsonBinding), field.type, jsonName, errName, this.litPath(`field '${field.name}'`))),
        );
        fieldIdents.push([field.name, jIdent(valBinding)]);
      }
      return jBlock(
        [],
        jMatch(subject, [
          jArm(
            jVariantPat(jsonName, "Obj", [jWildcardPat()]),
            jBlock(stmts, this.resultOk(jStructLit(type.def.name, fieldIdents))),
          ),
          jArm(jWildcardPat(), this.bailArm([], [`expected an object for '${typeName(type)}'`], errName)),
        ]),
      );
    }
    if (type.kind === "enum") {
      const base = type.def.genericBase ?? type.def.name;
      if (base === "Option" && type.def.typeArgs?.length === 1) {
        const elem = type.def.typeArgs[0]!;
        return jBlock(
          [],
          jMatch(subject, [
            jArm(jVariantPat(jsonName, "Null", []), this.resultOk(jCall(jPath("Option", "None"), []))),
            jArm(
              jWildcardPat(),
              this.resultOk(this.optionSome(this.decodeExpr(subject, elem, jsonName, errName, []))),
            ),
          ]),
        );
      }
      if (base === "Result" && type.def.typeArgs?.length === 2) {
        const okT = type.def.typeArgs[0]!;
        const errT = type.def.typeArgs[1]!;
        return jBlock(
          [],
          jMatch(subject, [
            jArm(
              jVariantPat(jsonName, "Obj", [jWildcardPat()]),
              jMatch(jCall(jIdent("json.get"), [subject, jStr("ok")]), [
                jArm(
                  jVariantPat("Option", "Some", [jIdentPat("tj")]),
                  this.resultOk(this.resultOk(this.decodeExpr(jIdent("tj"), okT, jsonName, errName, this.litPath("field 'ok'")))),
                ),
                jArm(
                  jVariantPat("Option", "None", []),
                  jMatch(jCall(jIdent("json.get"), [subject, jStr("err")]), [
                    jArm(
                      jVariantPat("Option", "Some", [jIdentPat("ej")]),
                      this.resultOk(this.resultErr(this.decodeExpr(jIdent("ej"), errT, jsonName, errName, this.litPath("field 'err'")))),
                    ),
                    jArm(jWildcardPat(), this.bailArm([], ["expected an 'ok' or 'err' member"], errName)),
                  ]),
                ),
              ]),
            ),
            jArm(jWildcardPat(), this.bailArm([], ["expected an object"], errName)),
          ]),
        );
      }
      return jBlock([], this.decodeUserEnumExpr(subject, type, jsonName, errName, []));
    }
    return jBlock([], this.resultOk(subject));
  }

  /**
   * Shared operand rule of a binary operator and its compound `op=` form:
   * validates the operand types and returns the result type. `& | ^` require
   * two int-like operands of the same type (bitwise needs one representation,
   * so widening never applies); `<< >>` widen their LEFT operand up the
   * lossless lattice when the count's type is wider (a count itself never
   * widens — any int type converts to the operand's width); the remaining
   * arithmetic operators follow the numeric rules (`%` is integer-only) with
   * the implicit lossless widening deciding mixed widths (byte+i32 -> i32,
   * i32+i64 -> i64, byte+i64 -> i64, f32+f64 -> f64; int with float never
   * mixes). The plain form's result is the widened common type; the compound
   * form (`compound`) never widens its place — only the value may widen up
   * INTO the place's type, so `b += i32v` stays a refusal and `i64v += i32v`
   * widens the value.
   */
  private checkArithOperands(
    op: BinaryOp,
    leftType: RhoType,
    rightType: RhoType,
    span: Span,
    leftExpr?: Expr,
    rightExpr?: Expr,
    compound = false,
  ): RhoType {
    if (leftType.kind === "error") return leftType;
    if (rightType.kind === "error") return rightType;

    if (op === "&" || op === "|" || op === "^") {
      if (!isIntLike(leftType) || !isIntLike(rightType)) {
        this.error(
          `operator '${op}' requires integer operands (i32, i64 or byte), found '${typeName(leftType)}' and '${typeName(rightType)}'`,
          span,
        );
        return { kind: "error" };
      }
      if (!typesEqual(leftType, rightType)) {
        this.error(
          `mismatched operand types for '${op}': '${typeName(leftType)}' and '${typeName(rightType)}' — bitwise operators need one representation; widen explicitly with 'as' first`,
          span,
        );
        return { kind: "error" };
      }
      return leftType;
    }

    if (op === "<<" || op === ">>") {
      if (!isIntLike(leftType)) {
        this.error(
          `left operand of '${op}' must be an integer (i32, i64 or byte), found '${typeName(leftType)}'`,
          span,
        );
        return { kind: "error" };
      }
      if (!isIntLike(rightType)) {
        this.error(
          `shift count of '${op}' must be an integer (i32, i64 or byte), found '${typeName(rightType)}'`,
          span,
        );
        return { kind: "error" };
      }
      // The plain form widens the LEFT operand when the count's type is
      // wider (`byte << i32` is an i32 shift, `i32 << i64` an i64 shift);
      // the count itself never widens. The compound form shifts in the
      // place's own width — the count converts, the place stays.
      if (!compound && leftExpr !== undefined) {
        const up = wideningTarget(leftType, rightType);
        if (up !== undefined) {
          this.noteRedundantWideningCast(leftExpr, up);
          this.recordWidening(leftExpr, leftType, up);
          return up;
        }
      }
      if (leftExpr !== undefined) this.noteRedundantWideningCast(leftExpr, leftType);
      if (rightExpr !== undefined) this.noteRedundantWideningCast(rightExpr, leftType);
      return leftType;
    }

    if (op === "%") {
      if (!isIntLike(leftType) || !isIntLike(rightType)) {
        this.error(
          `operator '%' requires integer operands (i32, i64 or byte), found '${typeName(leftType)}' and '${typeName(rightType)}'`,
          span,
        );
        return { kind: "error" };
      }
    } else if (op === "+" && leftType.kind === "bytes") {
      // Bytes concatenation is refused by design, not unimplemented: a
      // `+` result would be a fresh buffer per call, while the blessed
      // spelling appends into a buffer the caller owns. The diagnostic
      // names it (pinned in the checker suite) and the compound form
      // shares it — `b += s` asks the same question.
      if (rightType.kind === "bytes") {
        this.error(
          "cannot concatenate two 'Bytes' values with '+'; append into one buffer with std/bytesio's extendFrom instead",
          span,
        );
      } else {
        this.error(
          `cannot use '+' on 'Bytes' and '${typeName(rightType)}'; extend a buffer with std/bytesio's extendFrom, append one byte with push`,
          span,
        );
      }
      return leftType;
    } else if (!isNumeric(leftType) || !isNumeric(rightType)) {
      this.error(
        `operator '${op}' requires numeric operands, found '${typeName(leftType)}' and '${typeName(rightType)}'`,
        span,
      );
      return { kind: "error" };
    }

    if (!typesEqual(leftType, rightType)) {
      // The lossless widening decides mixed widths: the narrower operand
      // converts (byte→i32→i64, byte→i64, f32→f64), the result is the wider
      // type. Int with float never mixes — no lattice edge exists, so the
      // refusal keeps the explicit-`as` law. The compound form never widens
      // its place: only the value may widen up into it.
      if (compound) {
        const up = rightExpr !== undefined ? wideningTarget(rightType, leftType) : undefined;
        if (up !== undefined) {
          this.noteRedundantWideningCast(rightExpr!, leftType);
          this.recordWidening(rightExpr!, rightType, up);
          return leftType;
        }
      } else {
        const upLeft = wideningTarget(leftType, rightType);
        if (upLeft !== undefined) {
          if (leftExpr !== undefined) {
            this.noteRedundantWideningCast(leftExpr, upLeft);
            this.recordWidening(leftExpr, leftType, upLeft);
          }
          return upLeft;
        }
        const upRight = wideningTarget(rightType, leftType);
        if (upRight !== undefined) {
          if (rightExpr !== undefined) {
            this.noteRedundantWideningCast(rightExpr, upRight);
            this.recordWidening(rightExpr, rightType, upRight);
          }
          return upRight;
        }
      }
      this.error(
        `mismatched operand types for '${op}': '${typeName(leftType)}' and '${typeName(rightType)}'${intFloatMixHint(leftType, rightType)}`,
        span,
      );
      return { kind: "error" };
    }
    if (leftExpr !== undefined) this.noteRedundantWideningCast(leftExpr, leftType);
    if (rightExpr !== undefined) this.noteRedundantWideningCast(rightExpr, leftType);
    return leftType;
  }

  /**
   * Type rule for a compound assignment `place op= value`: the operands must be
   * compatible exactly as the corresponding binary operator requires. Numbers
   * accept every compound operator, strings accept only `+=`, and a user
   * struct/enum with the matching operator-trait impl lowers the statement to
   * that impl call (the result is assigned back to the place, mirroring
   * `x = x op y`).
   */
  private checkCompoundAssign(stmt: AssignStmt, op: AssignOp, placeType: RhoType, valueType: RhoType, span: Span): void {
    if (op === "=" || placeType.kind === "error" || valueType.kind === "error") return;
    // A user struct/enum dispatches the compound form to the same operator
    // trait as the binary form: `x += y` needs `impl Add for T` and lowers to
    // the impl call with the result stored back.
    if (
      (placeType.kind === "struct" || placeType.kind === "enum") &&
      COMPOUND_BINARY_OP[op] !== undefined
    ) {
      const binaryOp = COMPOUND_BINARY_OP[op]!;
      const dispatch = BINARY_OPERATOR_TRAITS[binaryOp]!;
      const tName = typeName(placeType);
      const sig = this.resolveOperatorImpl(placeType, binaryOp, stmt.span);
      if (sig === undefined) {
        this.error(
          `type '${tName}' has no impl of '${dispatch.trait}'; 'x ${op} y' needs one`,
          stmt.span,
          "E0206",
        );
        return;
      }
      // The impl method takes the right operand by the trait's declared type
      // (`Self` throughout), so the value must match it exactly.
      const rhsParam = sig.params[1];
      if (rhsParam !== undefined) {
        this.unify(valueType, rhsParam.type, span, `right operand of '${op}'`);
      }
      this.compoundAssignCalls.set(stmt, sig.name);
      return;
    }
    if (op === "+=" && placeType.kind === "prim" && placeType.name === "string") {
      // A char appends directly (the interpolation's scalar-append helper
      // takes it); a string rides the plain concat; anything else points at
      // the two spellings that work.
      const charRhs = valueType.kind === "prim" && valueType.name === "char";
      if (!typesEqual(valueType, placeType) && !charRhs) {
        this.error(
          `cannot concatenate 'string' and '${typeName(valueType)}' with '+='; embed the value in a string with "\${...}"`,
          span,
        );
      }
      return;
    }
    const binaryOp = COMPOUND_BINARY_OP[op];
    if (binaryOp === undefined) return;
    // The compound form never widens its place: only the value may widen up
    // into the place's own type (`i64v += i32v` widens the value; `b += i32v`
    // stays a refusal — the store back into the byte place would narrow).
    this.checkArithOperands(binaryOp, placeType, valueType, span, undefined, stmt.value, true);
  }

  /**
   * Resolve the operator-trait impl method providing `binaryOp` on `recv`
   * (a user struct/enum), or undefined when there is none. The lookup mirrors
   * `checkMethodCallExpr`: concrete impls through the method table, generic
   * impls materialized per instantiation. The method must belong to the
   * operator's trait — an inherent method of the same name does not satisfy
   * the operator, because the operator contract is the trait.
   */
  private resolveOperatorImpl(recv: RhoType, binaryOp: BinaryOp, span: Span): FnSignature | undefined {
    const dispatch = BINARY_OPERATOR_TRAITS[binaryOp]!;
    const tName = typeName(recv);
    let sig = this.methods.get(tName)?.get(dispatch.method);
    if (sig === undefined) {
      // Callers guarantee a struct/enum receiver; the casts feed the generic
      // instantiation path, which is a no-op for concrete types.
      const r = recv as StructType | EnumType;
      sig = this.instantiateGenericMethod(r, dispatch.method, span);
      if (sig === undefined) {
        sig = this.instantiateGenericTraitMethod(r, dispatch.method, span);
      }
    }
    if (sig === undefined || sig.traitName !== dispatch.trait) return undefined;
    return sig;
  }

  /**
   * Dispatch a binary operator whose left operand is a user struct/enum to the
   * operator trait impl (`impl Add for Vec2` for `+`, `impl Cmp for T` for the
   * ordering operators).
   */
  private checkOperatorBinary(
    expr: BinaryExpr,
    leftType: RhoType,
    op: BinaryOp,
    _expected: RhoType | undefined,
  ): RhoType {
    const dispatch = BINARY_OPERATOR_TRAITS[op]!;
    const tName = typeName(leftType);
    const sig = this.resolveOperatorImpl(leftType, op, expr.span);
    if (sig === undefined) {
      this.error(
        `operator '${op}' is not defined for '${tName}'; write 'impl ${dispatch.trait} for ${tName}'`,
        expr.span,
        "E0206",
      );
      this.checkExpr(expr.right, undefined);
      return { kind: "error" };
    }
    const rhsParam = sig.params[1];
    const rightType = this.checkExpr(expr.right, rhsParam?.type);
    if (rhsParam !== undefined) {
      this.unify(rightType, rhsParam.type, expr.right.span, `right operand of '${op}'`);
    }
    this.operatorCalls.set(expr, sig.name);
    return sig.returnType;
  }

  private checkUnaryExpr(expr: UnaryExpr, expected: RhoType | undefined): RhoType {
    if (expr.op === "-") {
      const operandType = this.checkExpr(expr.operand, expected);
      if (operandType.kind === "error") return operandType;
      // Unary minus on a user type dispatches to `impl Neg for T`.
      if (operandType.kind === "struct" || operandType.kind === "enum") {
        const tName = typeName(operandType);
        let sig = this.methods.get(tName)?.get("neg");
        if (sig === undefined) {
          sig = this.instantiateGenericMethod(operandType, "neg", expr.span);
          if (sig === undefined) {
            sig = this.instantiateGenericTraitMethod(operandType, "neg", expr.span);
          }
        }
        if (sig === undefined || sig.traitName !== "Neg") {
          this.error(
            `cannot negate '${tName}'; write 'impl Neg for ${tName}' to use unary '-'`,
            expr.span,
            "E0206",
          );
          return { kind: "error" };
        }
        this.operatorCalls.set(expr, sig.name);
        return sig.returnType;
      }
      if (!isNumeric(operandType)) {
        this.error(
          `cannot negate value of type '${typeName(operandType)}'`,
          expr.span,
        );
        return { kind: "error" };
      }
      return operandType;
    }
    // '!'
    const operandType = this.checkExpr(expr.operand, this.ctx.bool);
    if (operandType.kind === "error") return operandType;
    return this.unify(operandType, this.ctx.bool, expr.operand.span, "operand of '!'");
  }

  private checkBinaryExpr(expr: BinaryExpr, expected: RhoType | undefined): RhoType {
    const op = expr.op;
    const resultSpan = expr.span;

    if (op === "&&" || op === "||") {
      const leftType = this.checkExpr(expr.left, this.ctx.bool);
      const rightType = this.checkExpr(expr.right, this.ctx.bool);
      this.unify(leftType, this.ctx.bool, expr.left.span, `left operand of '${op}'`);
      this.unify(rightType, this.ctx.bool, expr.right.span, `right operand of '${op}'`);
      return this.ctx.bool;
    }

    if (op === "==" || op === "!=") {
      const leftType = this.checkExpr(expr.left, undefined);
      const rightType = this.checkExpr(expr.right, leftType);
      if (leftType.kind === "error" || rightType.kind === "error") {
        return this.ctx.bool;
      }
      if (leftType.kind === "fn" || rightType.kind === "fn") {
        this.error("function values cannot be compared", resultSpan);
        return { kind: "error" };
      }
      // Tuple structural equality: same tuple type, every element type itself
      // supporting == (primitives except unit, and nested tuples).
      if (leftType.kind === "struct" && leftType.def.isTuple) {
        if (!typesEqual(rightType, leftType)) {
          this.error(
            `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
            resultSpan,
          );
          return { kind: "error" };
        }
        const unsupported = firstUnsupportedTupleElem(leftType.def);
        if (unsupported !== undefined) {
          this.error(
            `cannot compare '${typeName(leftType)}' with '${op}': element type '${typeName(unsupported)}' does not support equality`,
            resultSpan,
          );
          return { kind: "error" };
        }
        return this.ctx.bool;
      }
      // Builtin collection equality: `Array[T]`, `[T; N]`, `Bytes` and
      // `Slice[T]` compare structurally — element-wise for the arrays and the
      // views (a slice pair compares their WINDOWS: length gate, then the
      // elements each view names), bytewise for Bytes — under the same
      // element law the tuple comparison spells. Same type both sides; an
      // element type that itself does not support `==` refuses with the tuple
      // wording's voice, user impls included (the lowerer reads
      // `collectionEqs` to emit the expansion).
      if (
        leftType.kind === "array" ||
        leftType.kind === "bytes" ||
        isSlice(leftType) ||
        (leftType.kind === "struct" && leftType.def.fixArray !== undefined)
      ) {
        if (!typesEqual(rightType, leftType)) {
          this.error(
            `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
            resultSpan,
          );
          return { kind: "error" };
        }
        const unsupported = firstUnsupportedEqElem(leftType);
        if (unsupported !== undefined) {
          this.error(
            `cannot compare '${typeName(leftType)}' with '${op}': element type '${typeName(unsupported)}' does not support equality`,
            resultSpan,
          );
          return { kind: "error" };
        }
        this.collectionEqs.set(expr, leftType);
        return this.ctx.bool;
      }
      // User-type equality dispatches to `impl Eq for T` like any operator.
      if (leftType.kind === "struct" || leftType.kind === "enum") {
        return this.checkOperatorBinary(expr, leftType, op, expected);
      }
      if (!typesEqual(leftType, rightType)) {
        // Mixed numeric widths compare through the lossless widening: the
        // narrower side converts (byte+i32 -> i32, i32+i64 -> i64,
        // byte+i64 -> i64, f32+f64 -> f64). No other mismatch compares —
        // int with float never mixes implicitly.
        const upLeft = isNumeric(leftType) && isNumeric(rightType) ? wideningTarget(leftType, rightType) : undefined;
        if (upLeft !== undefined) {
          this.noteRedundantWideningCast(expr.left, upLeft);
          this.recordWidening(expr.left, leftType, upLeft);
          return this.ctx.bool;
        }
        const upRight = isNumeric(leftType) && isNumeric(rightType) ? wideningTarget(rightType, leftType) : undefined;
        if (upRight !== undefined) {
          this.noteRedundantWideningCast(expr.right, upRight);
          this.recordWidening(expr.right, rightType, upRight);
          return this.ctx.bool;
        }
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
          resultSpan,
        );
        return { kind: "error" };
      }
      this.noteRedundantWideningCast(expr.left, leftType);
      this.noteRedundantWideningCast(expr.right, rightType);
      if (!(isNumeric(leftType) || leftType.kind === "prim")) {
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
          resultSpan,
        );
        return { kind: "error" };
      }
      if (leftType.kind === "prim" && leftType.name === "unit") {
        this.error("cannot compare unit values", resultSpan);
        return { kind: "error" };
      }
      return this.ctx.bool;
    }

    if (op === "<" || op === "<=" || op === ">" || op === ">=") {
      const leftType = this.checkExpr(expr.left, undefined);
      const rightType = this.checkExpr(expr.right, leftType);
      if (leftType.kind === "error" || rightType.kind === "error") {
        return this.ctx.bool;
      }
      // User-type ordering dispatches to `impl Cmp for T`: `a < b` compares
      // `a.cmp(b)` against zero. Tuples stay equality-only — no tuple Cmp
      // dispatch, so they fall through to the plain rejection below.
      if (
        leftType.kind === "enum" ||
        (leftType.kind === "struct" && !leftType.def.isTuple)
      ) {
        const res = this.checkOperatorBinary(expr, leftType, op, expected);
        // The Cmp trait's method returns i32; the ordering operators read
        // only its sign, and the expression's type is bool.
        return res.kind === "error" ? { kind: "error" } : this.ctx.bool;
      }
      // Builtin Bytes ordering: lexicographic by unsigned byte, the shorter
      // operand ordering first on a prefix tie — the standard byte-string
      // order, the content law `==` spells bytewise extended to a total
      // order. Same type both sides; the lowerer reads `collectionCmps` to
      // emit the three-way compare and read its sign. Arrays and tuples
      // stay equality-only: they fall through to the plain rejection.
      if (leftType.kind === "bytes") {
        if (!typesEqual(rightType, leftType)) {
          this.error(
            `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
            resultSpan,
          );
          return { kind: "error" };
        }
        this.collectionCmps.set(expr, leftType);
        return this.ctx.bool;
      }
      const comparable =
        (isNumeric(leftType) && isNumeric(rightType)) ||
        (leftType.kind === "prim" &&
          rightType.kind === "prim" &&
          leftType.name === "char" &&
          rightType.name === "char");
      if (!comparable || !typesEqual(leftType, rightType)) {
        // Mixed numeric widths order through the lossless widening: the
        // narrower side converts, the comparison runs at the wider width.
        // No other mismatch orders — int with float never mixes implicitly.
        const upLeft =
          comparable && !typesEqual(leftType, rightType)
            ? wideningTarget(leftType, rightType)
            : undefined;
        if (upLeft !== undefined) {
          this.noteRedundantWideningCast(expr.left, upLeft);
          this.recordWidening(expr.left, leftType, upLeft);
          return this.ctx.bool;
        }
        const upRight =
          comparable && !typesEqual(leftType, rightType)
            ? wideningTarget(rightType, leftType)
            : undefined;
        if (upRight !== undefined) {
          this.noteRedundantWideningCast(expr.right, upRight);
          this.recordWidening(expr.right, rightType, upRight);
          return this.ctx.bool;
        }
        // The Rust reflex `name < name` is refused (Rust's law too), so the
        // string-string refusal names the std answer instead of leaving the
        // newcomer at `text.compare`'s door unhinted — the survey's W-7
        // wording, appended only where the hint is true.
        const stringHint =
          leftType.kind === "prim" &&
          leftType.name === "string" &&
          rightType.kind === "prim" &&
          rightType.name === "string"
            ? " — use 'text.compare(a, b)' (import \"std/text\") for string ordering"
            : "";
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'${stringHint}`,
          resultSpan,
        );
        return { kind: "error" };
      }
      this.noteRedundantWideningCast(expr.left, leftType);
      this.noteRedundantWideningCast(expr.right, rightType);
      return this.ctx.bool;
    }

    // Arithmetic and bitwise: + - * / % & | ^ << >>
    const passExpected = expected !== undefined && isNumeric(expected) ? expected : undefined;
    const leftType = this.checkExpr(expr.left, passExpected);
    // A user struct/enum receiver dispatches the operator to its impl at
    // compile time (monomorphized, exactly like a trait-method call).
    if (leftType.kind === "struct" || leftType.kind === "enum") {
      return this.checkOperatorBinary(expr, leftType, op, expected);
    }
    if (op === "+" && leftType.kind === "prim" && leftType.name === "string") {
      // Concatenation
      const rightType = this.checkExpr(expr.right, this.ctx.string);
      if (rightType.kind !== "error" && !typesEqual(rightType, this.ctx.string)) {
        this.error(
          rightType.kind === "prim" && rightType.name === "char"
            ? `cannot concatenate 'string' and 'char' with '+'; append with 's += c' or embed the value in a string with "\${...}"`
            : `cannot concatenate 'string' and '${typeName(rightType)}' with '+'; embed the value in a string with "\${...}"`,
          expr.right.span,
        );
      }
      return this.ctx.string;
    }
    // A shift count is not coerced to the left operand's type: any int type is
    // accepted, so integer literals stay i32 even next to an i64 left operand.
    const rightType =
      op === "<<" || op === ">>"
        ? this.checkExpr(expr.right, this.ctx.i32)
        : this.checkExpr(expr.right, leftType);
    if (leftType.kind === "error" || rightType.kind === "error") {
      return leftType.kind === "error" ? leftType : rightType;
    }

    return this.checkArithOperands(op, leftType, rightType, resultSpan, expr.left, expr.right);
  }

  private checkCallExpr(expr: CallExpr, expected: RhoType | undefined): RhoType {
    // Every call form (plain, method, overload, generic, builtin, enum ctor)
    // resolves inside this frame, so a light closure argument can read
    // whether the call carrying it has already refused. Nested calls nest
    // frames: a healthy inner call answers its own arguments from its own
    // frame and never inherits the outer refusal.
    const frame = {
      diagBase: this.diagnostics.length,
      errBase: this.errorCount,
      wallBase: this.closureWallCount,
    };
    const outer = this.callFrame;
    this.callFrame = frame;
    try {
      return this.checkCallExprResolved(expr, expected);
    } finally {
      this.callFrame = outer;
    }
  }

  private checkCallExprResolved(expr: CallExpr, expected: RhoType | undefined): RhoType {
    // Method call: receiver.method(args...)
    if (expr.callee.kind === "FieldExpr") {
      return this.checkMethodCallExpr(expr, expr.callee, expected);
    }

    // Enum variant construction: Some(x), Option.Some(x), Ok(x), Result.Ok(x), Err(e), Result.Err(e)
    if (expr.callee.kind === "IdentExpr") {
      const name = (expr.callee as IdentExpr).name;
      // Explicit type arguments name the instantiation nominally, so a typed
      // call routes before the expectation-driven paths: a generic function
      // takes them (its parameters are pinned there), every other callee —
      // a non-generic function, an overload set, a bare builtin constructor
      // or builtin function, a plain value — is refused with the voice that
      // names what it is. Untyped calls keep the resolution order below
      // untouched (a user variant of the same bare name still wins).
      const genericFn = this.genericFns.get(name);
      if (expr.typeArgs !== undefined) {
        if (genericFn !== undefined && !this.functions.has(name)) {
          return this.checkGenericFnCall(expr, genericFn, expected);
        }
        const refused = this.refuseTypedCallOnNonGeneric(expr, name);
        if (refused !== undefined) return refused;
        // The callee is neither a user name nor a local: the ordinary flow's
        // builtin dispatcher and undefined-name voice answer from here.
      }
      // Built-in Option / Result constructors resolve by expected type. The
      // unqualified variant index must not arbitrate for them, because it
      // cannot: it is one flat table keyed by BARE variant name over the
      // whole merged project — no owning unit and no payload type in the
      // key — and it is filled once at the end of type-body collection. So
      // one unit's struct field like std/text's `err: Option[Utf8Err]`
      // files its Some/None under the shared bare name, while the CALLING
      // unit's own Option[Q] instantiation — created later, at fn-signature
      // and body time, straight through `getOrCreateOption` — never enters
      // the table at all. The old gate consulted mere presence in it
      // (`variantIndex.has(name)`), which flipped every unit's bare
      // `Some(x)` to candidate lookup over that stale, foreign-only set;
      // the expected type's def was not a candidate, so
      // `checkEnumCtorCall` fell through to arity matching and resolved the
      // call against whichever unit had registered first, failing with
      // `payload 1 of 'Option[text.Utf8Err].Some': expected
      // 'text.Utf8Err', found 'Array[byte]'` for an Array[byte] payload.
      // Only a user fn or a user enum variant visible in the module being
      // checked (`hasUserVariantNamed`) may shadow the built-ins: a bare
      // `Some(x)`/`Ok(x)`/`Err(e)` is not a nominal name and always
      // resolves by the expected type its own site carries. The law is the
      // one bare `None` (checkIdentExpr) already implemented.
      if (!this.functions.has(name) && !this.hasUserVariantNamed(name)) {
        if (name === "Some") {
          return this.checkBuiltinOptionSome(expr, expected);
        }
        if (name === "Ok" || name === "Err") {
          return this.checkBuiltinResultCtor(expr, name, expected);
        }
      }
      // Built-in runtime functions
      const builtinRet = this.tryCheckBuiltinFn(expr, name, expected);
      if (builtinRet !== undefined) {
        return builtinRet;
      }

      const candidates = this.variantIndex.get(name);
      // Unqualified variant call only when it is not a function name.
      // Candidates are scoped to the current module: an imported module's
      // enum variants must be written qualified (vector.Color.Red(x)).
      if (candidates !== undefined && !this.functions.has(name)) {
        const visible = candidates.filter((c) => this.variantVisibleInModule(c.def));
        if (visible.length > 0) {
          return this.checkEnumCtorCall(expr, visible, expected);
        }
      }
      // Generic function call: type parameters are inferred from the arguments.
      if (genericFn !== undefined && !this.functions.has(name)) {
        return this.checkGenericFnCall(expr, genericFn, expected);
      }
    } else if (expr.callee.kind === "PathExpr" && expr.callee.segments.length >= 2) {
      const path = expr.callee as PathExpr;
      // The fixed resolution order, first answer: a local-headed callee is
      // field/method access (`s.len()`, `pair.first.reset()`) — desugared to
      // the exact FieldExpr shape the postfix parser built before `.` became
      // the one separator, so the method-call machinery answers unchanged.
      if (this.lookupLocal(path.segments[0]!) !== undefined || this.consts.has(path.segments[0]!)) {
        this.desugarPathToFieldChain(path);
        return this.checkMethodCallExpr(expr, path as unknown as FieldExpr, expected);
      }
      if (path.segments.length === 2) {
        const enumName = path.segments[0]!;
        const variantName = path.segments[1]!;
        // The builtin constructor sugar (`Array.new(...)`, `Map.new[K, V](...)`)
        // rides the same FieldExpr shape the postfix parser built for it — the
        // sugar reads explicit type arguments off the call node itself.
        if (this.isStaticSugarHead(enumName)) {
          this.desugarStaticHead(path);
          return this.checkMethodCallExpr(expr, path as unknown as FieldExpr, expected);
        }
        // Explicit type arguments on a variant constructor (`Result.Err[T, E](e)`,
        // `Option.None[i32]()`, a user-generic enum's `Tree.Leaf[T]()`) resolve
        // the enum nominally: the instantiation is built from the list, so no
        // expected type is needed and none may contradict it. The same resolver
        // answers for the built-in generics and a user-generic enum alike, and
        // the payload check below runs exactly as the expectation-driven form's.
        if (expr.typeArgs !== undefined) {
          return this.checkTypedVariantCtor(expr, enumName, variantName);
        }
      // `T.fromJson(v)` where T is a type parameter of the generic instance
      // being checked: the FromJson conversion is an associated function of
      // the bound (there is no receiver to hang a method on — the From
      // conversion's shape). The dispatch resolves to the registered
      // conversion (a user impl, else the compiler-provided form the bound
      // satisfaction materialized) and lowers like a monomorphized call.
      const assoc = this.tryCheckFromJsonAssocCall(expr, path, expected);
      if (assoc !== undefined) {
        return assoc;
      }
        if (enumName === "Option" && variantName === "Some") {
          return this.checkBuiltinOptionSome(expr, expected);
        }
        if (enumName === "Result" && (variantName === "Ok" || variantName === "Err")) {
          return this.checkBuiltinResultCtor(expr, variantName, expected);
        }
        const info = this.resolveEnumCtor(enumName, variantName, expr.callee.span, expected);
        if (info === undefined) return { kind: "error" };
        return this.checkEnumCtorCallWithInfo(expr, info);      }
      // A 3+-segment callee over a non-local head: the driver collapses the
      // imported-module forms, so a head that names a module of the build
      // (imported elsewhere, or hinted by the host) wears the
      // too-many-segments shape — say that. Any other head is no known shape
      // at all and falls to the generic call voice below, the same refusal a
      // single-file `A.b.c()` has always earned.
      const headName = path.segments[0]!;
      const headHint = this.moduleHints?.get(headName);
      if ((headHint !== undefined && headHint !== "") || this.isModuleHead(headName)) {
        this.tooManySegmentsError(path.segments, path.span);
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      // `Option.None.unwrap(...)`: a constructor prefix under further dots
      // is a ctor value with a method walk over it — split, then answer
      // through the method-call machinery.
      if (this.splitCtorHeadChain(path)) {
        return this.checkMethodCallExpr(expr, path as unknown as FieldExpr, expected);
      }
    }

    // Call through a function-typed value: the callee is any expression whose
    // type is `(params) -> ret` (a closure, a function value, a fn-typed
    // local, field, or call result). Lowered to call_indirect.
    if (expr.callee.kind !== "IdentExpr" && expr.callee.kind !== "PathExpr") {
      const calleeType = this.checkExpr(expr.callee, undefined);
      if (calleeType.kind === "fn") {
        return this.checkFnValueCall(expr, calleeType);
      }
      if (calleeType.kind !== "error") {
        this.error(
          `value of type '${typeName(calleeType)}' is not callable`,
          expr.callee.span,
          "E0205",
        );
      }
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return calleeType.kind === "error" ? calleeType : { kind: "error" };
    }

    const name = expr.callee.kind === "IdentExpr" ? (expr.callee as IdentExpr).name : "";
    // Overload set: resolve the member first, then check like a plain call.
    const set = name !== "" ? this.overloadSets.get(name) : undefined;
    if (set !== undefined) {
      return this.checkOverloadCall(expr, set);
    }
    const sig = name !== "" ? this.functions.get(name) : undefined;
    if (sig === undefined) {
      if (expr.callee.kind === "IdentExpr") {
        const local = this.lookupLocal(name);
        if (local !== undefined) {
          if (local.type.kind === "fn") {
            return this.checkFnValueCall(expr, local.type);
          }
          this.error(
            `value of type '${typeName(local.type)}' is not callable`,
            expr.callee.span,
            "E0205",
          );
        } else if (this.consts.get(name) !== undefined) {
          this.error(
            `'${name}' is a constant, not a function — a constant is an inlined value and cannot be called`,
            expr.callee.span,
            "E0205",
          );
        } else {
          // A typo one edit from a callable name earns the did-you-mean
          // clause: the overload sets and generic functions are callable
          // spellings too, and a constant is named so the retry can meet the
          // constants-are-not-callable voice one step later.
          const candidates = [
            ...this.functions.keys(),
            ...this.genericFns.keys(),
            ...this.overloadSets.keys(),
            ...this.consts.keys(),
          ];
          this.error(`undefined function '${name}'${this.didYouMean(name, candidates)}`, expr.callee.span, "E0205");
        }
      } else {
        this.error("only calls to named functions, methods, or function values are supported", expr.callee.span, "E0205");
      }
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }

    // Trailing defaults: a call may omit the callee's defaulted trailing
    // parameters. The missing slots fill with FRESH CLONES of the
    // declaration's default expressions, checked here as the call's own
    // arguments (expectation = the parameter's resolved type, so a literal
    // adapts exactly as it would to a written argument) and recorded in
    // `defaultArgs` for the lowerer, which lowers them right after the
    // written arguments. The default evaluates AT the call site — no hidden
    // thunk, one fresh value per omitting call.
    const decl = this.fnDecls.get(name);
    const required =
      decl !== undefined && decl.params.length === sig.params.length
        ? Checker.requiredArgCount(decl.params)
        : sig.params.length;
    if (expr.args.length < required || expr.args.length > sig.params.length) {
      this.error(this.plainCallArityMessage(name, sig, expr.args.length), expr.span, "E0205");
    }
    let fills: Expr[] | undefined;
    if (
      decl !== undefined &&
      decl.params.length === sig.params.length &&
      expr.args.length >= required &&
      expr.args.length < sig.params.length
    ) {
      fills = decl.params.slice(expr.args.length).map((p) => deepCloneAst(p.defaultValue!));
      this.defaultArgs.set(expr, fills);
    }
    const allArgs = fills !== undefined ? [...expr.args, ...fills] : expr.args;
    const count = Math.min(allArgs.length, sig.params.length);
    for (let i = 0; i < count; i++) {
      const param = sig.params[i]!;
      const argType = this.checkExpr(allArgs[i]!, param.type);
      this.unify(argType, param.type, allArgs[i]!.span, `argument ${i + 1} of '${name}'`, allArgs[i]!);
    }
    for (let i = count; i < allArgs.length; i++) {
      this.checkExpr(allArgs[i]!, undefined);
    }
    // The caller's half of the phase-2 slice-return law: the result view's
    // owner scope rides the owner arguments, and the owner bindings freeze
    // against mutation while the view lives.
    this.recordSliceCallResult(expr, sig, allArgs);
    return sig.returnType;
  }

  /**
   * `T.fromJson(v)` — the FromJson conversion spelled through the type
   * parameter it is bound to (`json.parseAs[T]`'s body is the intended
   * writer). undefined unless the head is exactly this instance's type
   * parameter name and the tail is the trait's method: every other
   * two-segment path keeps its enum-constructor resolution. The registered
   * conversion (a user impl, else the compiler-provided form) lowers as a
   * direct call through the generic-call surface.
   */
  private tryCheckFromJsonAssocCall(expr: CallExpr, path: PathExpr, _expected: RhoType | undefined): RhoType | undefined {
    const prop = this.fromJsonTraitInfo();
    if (prop === undefined) return undefined;
    const head = path.segments[0]!;
    const concrete = this.typeBindings?.get(head);
    if (concrete === undefined || concrete.kind === "error") return undefined;
    if (path.segments[1] !== "fromJson") return undefined;
    if (expr.args.length !== 1) {
      this.error(
        `the FromJson conversion takes exactly one argument — write '${head}::fromJson(tree)' with the parsed Json value`,
        expr.span,
        "E0205",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    let mangled = this.fromJsonImpls.get(typeName(concrete));
    if (mangled === undefined) {
      mangled = this.ensureFromJsonDefault(concrete, expr.callee.span)?.name ?? undefined;
    }
    if (mangled === undefined) {
      this.error(
        `'${typeName(concrete)}' has no FromJson impl to call: write 'impl ${prop.name} for ${typeName(concrete)}' or take the compiler-provided form (every member type must decode)`,
        expr.callee.span,
        "E0206",
      );
      this.checkExpr(expr.args[0]!, undefined);
      return { kind: "error" };
    }
    const sig = this.functions.get(mangled)!;
    const argType = this.checkExpr(expr.args[0]!, sig.params[0]!.type);
    this.unify(argType, sig.params[0]!.type, expr.args[0]!.span, `argument 1 of '${head}::fromJson'`, expr.args[0]!);
    this.genericCalls.set(expr, mangled);
    return sig.returnType;
  }

  /**
   * The plain call's arity message. A callee with trailing defaults accepts
   * a range of argument counts (everything before the first default is
   * required), so the message names the range and the omission law instead
   * of a single expected count.
   */
  private plainCallArityMessage(name: string, sig: FnSignature, found: number): string {
    const decl = this.fnDecls.get(name);
    const firstDefault =
      decl !== undefined && decl.params.length === sig.params.length
        ? decl.params.findIndex((p) => p.defaultValue !== undefined)
        : -1;
    if (firstDefault < 0) {
      return `function '${name}' expects ${sig.params.length} argument(s), found ${found}`;
    }
    return `function '${name}' expects between ${firstDefault} and ${sig.params.length} argument(s), found ${found} — the trailing parameters with '= expr' defaults may be omitted`;
  }

  // ------------------------------------------------------------------
  // Overload resolution (intra-module free functions)
  // ------------------------------------------------------------------

  /**
   * Resolve a call to an overload set. Every argument expression is checked
   * EXACTLY ONCE here — effects (moves, captures, nested calls) are recorded a
   * single time regardless of how many candidates are considered:
   *
   * - one candidate with the call's arity: check like a plain call, with the
   *   member's parameter types as expectations (literal arguments adapt to
   *   them exactly as they would to a lone function's);
   * - several candidates with that arity: check the arguments context-free
   *   (the type each literal takes by its own defaults), then accept a
   *   candidate when every argument type EQUALS its parameter type, or the
   *   argument is a type-less literal form that can re-infer under the
   *   parameter (see `overloadArgAccepts`). A light `=>` closure argument
   *   is one such form: it defers the context-free check (which could only
   *   fire the E0207 wall) and accepts a member whose fn parameter takes
   *   its arity, then checks under the winning member's fn type. Exactly
   *   one accepted candidate wins; none, or more than one, is an error.
   *
   * The winner is recorded in `overloadCalls` (node -> mangled member name) so
   * the lowerer emits a direct call of that one function.
   */
  private checkOverloadCall(expr: CallExpr, set: OverloadSet): RhoType {
    const declared = set.members.map((m) => overloadSigSpelling(set.name, m.sig)).join(", ");
    const arityMatches = set.members.filter((m) => m.sig.params.length === expr.args.length);
    if (arityMatches.length === 0) {
      this.error(
        `no overload of '${set.name}' takes ${expr.args.length} argument(s); declared as ${declared}`,
        expr.span,
        "E0205",
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }
    if (arityMatches.length === 1) {
      return this.checkResolvedOverloadCall(expr, set, arityMatches[0]!);
    }

    // Several candidates share the arity: pre-check the arguments without an
    // expectation. A literal that mixes its own defaults with explicit types
    // reports the mismatch here, exactly as it would as a generic call's
    // argument (`[1, 2i64]` pins its element type from the first element).
    // A LIGHT closure argument defers instead — the same two-pass shape the
    // generic call path uses: checked context-free it could only hit the
    // E0207 wall, and that error type would refuse every candidate outright,
    // even when the other arguments (a suffixed literal, a typed closure)
    // leave exactly one member whose fn parameter takes the closure's arity.
    // The closure accepts such a member on shape alone; its real check runs
    // afterwards, under the winner's full fn type (or, when no member wins,
    // a parameters-only reading of the first arity match — the exactly-once
    // law holds on every path and the shape errors stay pointed).
    const argTypes: (RhoType | undefined)[] = [];
    const deferred: number[] = [];
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i]!;
      if (arg.kind === "ClosureExpr" && arg.light !== undefined) {
        deferred.push(i);
        argTypes.push(undefined);
        continue;
      }
      argTypes.push(this.checkExpr(arg, undefined));
    }
    if (argTypes.some((t) => t !== undefined && t.kind === "error")) {
      // Already reported at the argument; the deferred closures still check
      // exactly once, against a real member's shape.
      for (const i of deferred) {
        this.checkDeferredOverloadClosure(expr.args[i]!, arityMatches[0]!.sig.params[i]!.type);
      }
      return { kind: "error" };
    }
    // Every arity match ranks by how its parameters take the arguments:
    // 0 for an exact type or a literal's re-inference, 1 when a slot takes
    // the argument only through the lossless widening. Widening ranks BELOW
    // an exact match, so an exact member beats a widening one; two members
    // both reachable only by widening share the best rank and the ambiguity
    // valve below refuses the call — resolution never widens its way to a
    // silent winner.
    const ranked: Array<{ member: OverloadMember; rank: number }> = [];
    for (const m of arityMatches) {
      let rank = 0;
      let fits = true;
      for (let i = 0; i < m.sig.params.length; i++) {
        const arg = expr.args[i]!;
        const p = m.sig.params[i]!;
        if (arg.kind === "ClosureExpr" && arg.light !== undefined) {
          // A shape-only acceptance: the member's fn parameter must take the
          // closure's arity (the body's types decide nothing here — they
          // check under the winner, or the ambiguity valve names the fix).
          if (!(p.type.kind === "fn" && p.type.params.length === arg.params.length)) {
            fits = false;
            break;
          }
          continue;
        }
        const r = this.overloadArgRank(arg, argTypes[i]!, p.type);
        if (r === undefined) {
          fits = false;
          break;
        }
        if (r > rank) rank = r;
      }
      if (fits) ranked.push({ member: m, rank });
    }
    const bestRank = ranked.length > 0 ? Math.min(...ranked.map((e) => e.rank)) : 0;
    const accepted = ranked.filter((e) => e.rank === bestRank).map((e) => e.member);
    if (accepted.length === 0) {
      this.error(
        `no overload of '${set.name}' matches the argument types (${argTypes
          .map((t) => (t === undefined ? "a '=>' closure" : typeName(t)))
          .join(", ")}); declared as ${declared}`,
        expr.span,
        "E0205",
      );
      for (const i of deferred) {
        this.checkDeferredOverloadClosure(expr.args[i]!, arityMatches[0]!.sig.params[i]!.type);
      }
      return { kind: "error" };
    }
    if (accepted.length > 1) {
      const spellings = accepted.map((m) => overloadSigSpelling(set.name, m.sig)).join(" and ");
      this.error(
        `call to '${set.name}' is ambiguous between ${spellings}; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches`,
        expr.span,
        "E0205",
      );
      for (const i of deferred) {
        this.checkDeferredOverloadClosure(expr.args[i]!, accepted[0]!.sig.params[i]!.type);
      }
      return { kind: "error" };
    }
    const winner = accepted[0]!;
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i]!;
      if (arg.kind === "ClosureExpr" && arg.light !== undefined) {
        const paramType = winner.sig.params[i]!.type;
        const argType = this.checkExpr(arg, paramType);
        this.unify(argType, paramType, arg.span, `argument ${i + 1} of '${set.name}'`);
        continue;
      }
      this.adaptOverloadArg(arg, winner.sig.params[i]!.type);
      // A widening-accepted argument (the member won on rank 1) records its
      // inserted widening after the literal re-inference had its chance.
      const recorded = this.typeOf.get(arg);
      const paramType = winner.sig.params[i]!.type;
      if (recorded !== undefined && !typesEqual(recorded, paramType)) {
        const up = wideningTarget(recorded, paramType);
        if (up !== undefined) this.recordWidening(arg, recorded, up);
      }
    }
    this.overloadCalls.set(expr, winner.mangled);
    return winner.sig.returnType;
  }

  /**
   * Check a deferred light closure argument of a multi-candidate overload
   * call that did NOT resolve (another argument reported, or no member / more
   * than one matched). The expectation is one candidate's parameters-only
   * reading of the slot: the pinned parameter list decides the real shape
   * errors (E0208) against a member that actually exists, while the open
   * return never invents a body-type error against a member the call did not
   * choose. Every argument checks exactly once, on every path.
   */
  private checkDeferredOverloadClosure(arg: Expr, param: RhoType): void {
    this.checkExpr(
      arg,
      param.kind === "fn" ? { kind: "fn", params: param.params, ret: { kind: "error" } } : param,
    );
  }

  /** Check an overload call whose winning member was decided by arity alone. */
  private checkResolvedOverloadCall(expr: CallExpr, set: OverloadSet, member: OverloadMember): RhoType {
    const sig = member.sig;
    const count = Math.min(expr.args.length, sig.params.length);
    for (let i = 0; i < count; i++) {
      const param = sig.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of '${set.name}'`, expr.args[i]!);
    }
    for (let i = count; i < expr.args.length; i++) {
      this.checkExpr(expr.args[i]!, undefined);
    }
    this.overloadCalls.set(expr, member.mangled);
    this.recordSliceCallResult(expr, sig, expr.args);
    return sig.returnType;
  }

  /**
   * Whether one argument accepts a candidate's parameter type under the
   * resolution rules: the context-free argument type equals the parameter
   * type, or the argument is a literal form without its own types written and
   * can re-infer under the parameter. The literal rules mirror the ordinary
   * expectation-driven checks (`checkIntLiteral` and the literal checkers):
   * an unsuffixed integer takes i32/i64/byte/f32/f64 within that target's
   * range — except a negated literal, which takes every target but byte,
   * because byte's domain holds no negative value and re-inference must
   * name what the literal spells (an explicit byte annotation's wrap law
   * is the user's demand, not the literal's name). An unsuffixed float
   * takes f32/f64, collection literals re-infer
   * their element/key/value types from the parameter, a tuple re-infers per
   * position, and `None` takes any `Option[_]`.
   */
  private overloadArgAccepts(arg: Expr, recorded: RhoType, param: RhoType): boolean {
    return this.overloadArgRank(arg, recorded, param) !== undefined;
  }

  /**
   * How a parameter slot ranks one argument under overload resolution:
   * 0 for an exact type or a literal's re-inference (the boolean shape law
   * below), 1 when the slot takes the recorded type only through the
   * lossless widening, undefined when it refuses. The literal shapes keep
   * their old acceptance reading verbatim — an unsuffixed literal adapts to
   * any representable target, collection literals re-infer element-wise —
   * so the rank only ADDS the widening answer for the values that already
   * carry their final type.
   */
  private overloadArgRank(arg: Expr, recorded: RhoType, param: RhoType): number | undefined {
    if (typesEqual(recorded, param)) return 0;
    if (this.overloadArgShapeAccepts(arg, recorded, param)) return 0;
    return wideningTarget(recorded, param) !== undefined ? 1 : undefined;
  }

  /** The literal-adaptation law an overload argument obeys (see overloadArgRank). */
  private overloadArgShapeAccepts(arg: Expr, recorded: RhoType, param: RhoType): boolean {
    switch (arg.kind) {
      case "IntLitExpr":
        if (arg.suffix !== undefined) return false;
        return param.kind === "prim" && this.intLiteralFits(arg.value, param.name);
      case "UnaryExpr":
        if (arg.op !== "-" || arg.operand.kind !== "IntLitExpr" || arg.operand.suffix !== undefined) {
          return false;
        }
        // A negated literal never spells an unsigned type: byte's, u32's,
        // u64's and u16's domains hold no negative value, so the
        // unsigned-only targets refuse the form outright — the operand's
        // magnitude cannot change that. The other integer targets take it
        // within their range; the float targets take any integer spelling.
        return (
          param.kind === "prim" &&
          param.name !== "byte" &&
          param.name !== "u32" &&
          param.name !== "u64" &&
          param.name !== "u16" &&
          (param.name === "f32" || param.name === "f64" || this.intLiteralFits(arg.operand.value, param.name))
        );
      case "FloatLitExpr":
        return arg.suffix === undefined && param.kind === "prim" && (param.name === "f32" || param.name === "f64");
      case "ArrayLitExpr": {
        if (param.kind !== "array") return false;
        return arg.elems.every((e) => {
          const t = this.typeOf.get(e);
          return t !== undefined && this.overloadArgAccepts(e, t, param.elem);
        });
      }
      case "SetLitExpr": {
        if (param.kind !== "set") return false;
        return arg.elems.every((e) => {
          const t = this.typeOf.get(e);
          return t !== undefined && this.overloadArgAccepts(e, t, param.elem);
        });
      }
      case "MapLitExpr": {
        if (param.kind !== "map") return false;
        return arg.entries.every((entry) => {
          const kt = this.typeOf.get(entry.key);
          const vt = this.typeOf.get(entry.value);
          return (
            kt !== undefined &&
            vt !== undefined &&
            this.overloadArgAccepts(entry.key, kt, param.key) &&
            this.overloadArgAccepts(entry.value, vt, param.val)
          );
        });
      }
      case "TupleExpr": {
        if (!(param.kind === "struct" && param.def.isTuple)) return false;
        if (param.def.fields.length !== arg.elems.length) return false;
        return arg.elems.every((e, i) => {
          const t = this.typeOf.get(e);
          return t !== undefined && this.overloadArgAccepts(e, t, param.def.fields[i]!.type);
        });
      }
      case "IdentExpr":
      case "PathExpr": {
        // A bare `None` (or `Option.None`) rides any Option parameter; a user
        // enum variant named None keeps its own type and matches exactly.
        const isNone =
          (arg.kind === "IdentExpr" && arg.name === "None") ||
          (arg.kind === "PathExpr" && arg.segments.length === 2 && arg.segments[0] === "Option" && arg.segments[1] === "None");
        return (
          isNone &&
          recorded.kind === "enum" &&
          recorded.def.genericBase === "Option" &&
          param.kind === "enum" &&
          param.def.genericBase === "Option"
        );
      }
      default:
        return false;
    }
  }

  /** The range law an unsuffixed integer literal obeys under target `name`. */
  private intLiteralFits(value: bigint, name: string): boolean {
    return intFits(value, name);
  }

  /**
   * Re-record the types of an argument that a winning member accepts through
   * literal re-inference (its context-free type differed from the member's
   * parameter type). Only the type maps are rewritten — the argument was
   * checked once, so every effect it has stands; the re-recorded types are
   * what the literal checkers would have produced under the winner's
   * parameter expectation.
   */
  private adaptOverloadArg(arg: Expr, param: RhoType): void {
    const recorded = this.typeOf.get(arg);
    if (recorded !== undefined && typesEqual(recorded, param)) return;
    switch (arg.kind) {
      case "IntLitExpr":
        this.typeOf.set(arg, param);
        return;
      case "UnaryExpr":
        if (arg.operand.kind === "IntLitExpr") this.typeOf.set(arg.operand, param);
        this.typeOf.set(arg, param);
        return;
      case "FloatLitExpr":
        this.typeOf.set(arg, param);
        return;
      case "ArrayLitExpr":
        if (param.kind === "array") {
          for (const e of arg.elems) this.adaptOverloadArg(e, param.elem);
          this.typeOf.set(arg, { kind: "array", elem: param.elem });
        }
        return;
      case "SetLitExpr":
        if (param.kind === "set") {
          for (const e of arg.elems) this.adaptOverloadArg(e, param.elem);
          this.typeOf.set(arg, { kind: "set", elem: param.elem });
        }
        return;
      case "MapLitExpr":
        if (param.kind === "map") {
          for (const entry of arg.entries) {
            this.adaptOverloadArg(entry.key, param.key);
            this.adaptOverloadArg(entry.value, param.val);
          }
          this.typeOf.set(arg, { kind: "map", key: param.key, val: param.val });
        }
        return;
      case "TupleExpr":
        if (param.kind === "struct" && param.def.isTuple && param.def.fields.length === arg.elems.length) {
          const elemTypes: RhoType[] = [];
          for (let i = 0; i < arg.elems.length; i++) {
            this.adaptOverloadArg(arg.elems[i]!, param.def.fields[i]!.type);
            elemTypes.push(this.typeOf.get(arg.elems[i]!) ?? param.def.fields[i]!.type);
          }
          this.typeOf.set(arg, this.ctx.tupleType(elemTypes));
        }
        return;
      case "IdentExpr":
      case "PathExpr": {
        if (param.kind !== "enum" || param.def.genericBase !== "Option") return;
        const inner = param.def.typeArgs?.[0] ?? this.ctx.i32;
        const optType = this.ctx.getOrCreateOption(inner);
        this.enumCtors.set(arg, { def: optType.def, variantIndex: 1, payloadTypes: [] });
        this.typeOf.set(arg, optType);
        return;
      }
      default:
        return;
    }
  }

  /** Check a call whose callee is a value of function type against that type. */
  private checkFnValueCall(expr: CallExpr, fnType: FnType): RhoType {
    // Check the callee expression itself so its type is recorded (and any
    // capture it performs is accounted); direct calls skip this, value calls
    // need it because the callee is an ordinary expression.
    const calleeType = this.checkExpr(expr.callee, fnType);
    this.unify(calleeType, fnType, expr.callee.span, "called value");
    if (expr.args.length !== fnType.params.length) {
      this.error(
        `function of type '${typeName(fnType)}' expects ${fnType.params.length} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0205",
      );
    }
    const count = Math.min(expr.args.length, fnType.params.length);
    for (let i = 0; i < count; i++) {
      const paramType = fnType.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, paramType);
      this.unify(argType, paramType, expr.args[i]!.span, `argument ${i + 1} of function call`, expr.args[i]!);
    }
    for (let i = count; i < expr.args.length; i++) {
      this.checkExpr(expr.args[i]!, undefined);
    }
    this.fnCalls.set(expr, { paramTypes: fnType.params, retType: fnType.ret });
    return fnType.ret;
  }

  private checkBuiltinOptionSome(expr: CallExpr, expected: RhoType | undefined): RhoType {
    if (expr.args.length !== 1) {
      this.error(`Option.Some expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const expectedInner =
      expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Option"
        ? expected.def.typeArgs?.[0]
        : undefined;
    const argType = this.checkExpr(expr.args[0]!, expectedInner);
    if (argType.kind === "error") return argType;
    const inner = expectedInner ?? argType;
    if (expectedInner !== undefined) {
      this.unify(argType, expectedInner, expr.args[0]!.span, "Option.Some payload", expr.args[0]!);
    }
    // The bare `Some(x)` construction infers the payload, so it never walks
    // the spelled-type site's check (`Option[...]` above). The group-aware
    // slot law carries a non-heap group payload either way (inline beside
    // the tag, member-wise in a boxed slot's span); a SLICE still refuses
    // here through its own carrier law (a view cannot ride a payload slot).
    if (!this.refuseValueStructPlacement(inner, expr.args[0]!.span, "enum payload")) {
      return { kind: "error" };
    }
    const optType = this.ctx.getOrCreateOption(inner);
    this.enumCtors.set(expr, { def: optType.def, variantIndex: 0, payloadTypes: [inner] });
    return optType;
  }

  private checkBuiltinResultCtor(
    expr: CallExpr,
    variant: "Ok" | "Err",
    expected: RhoType | undefined,
  ): RhoType {
    if (expr.args.length !== 1) {
      this.error(`Result.${variant} expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    let resExpected: EnumType | undefined;
    if (expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Result") {
      resExpected = expected;
    } else if (
      this.fnCtx !== undefined &&
      this.fnCtx.sig.returnType.kind === "enum" &&
      this.fnCtx.sig.returnType.def.genericBase === "Result"
    ) {
      resExpected = this.fnCtx.sig.returnType;
    }

    const variantIndex = variant === "Ok" ? 0 : 1;
    const expPayload = resExpected?.def.typeArgs?.[variantIndex];
    const argType = this.checkExpr(expr.args[0]!, expPayload);
    if (argType.kind === "error") return argType;

    let okType: RhoType;
    let errType: RhoType;
    if (resExpected !== undefined && resExpected.def.typeArgs?.length === 2) {
      okType = resExpected.def.typeArgs[0]!;
      errType = resExpected.def.typeArgs[1]!;
      this.unify(argType, variant === "Ok" ? okType : errType, expr.args[0]!.span, `Result.${variant} payload`, expr.args[0]!);
    } else if (variant === "Ok") {
      okType = argType;
      errType = this.ctx.i32;
    } else {
      okType = this.ctx.i32;
      errType = argType;
    }

    // The inferred-ctor twin of the Some check above: the placement law runs
    // on the payload the construction settles on, not only on spelled
    // `Result[...]` type arguments.
    if (
      !this.refuseValueStructPlacement(okType, expr.args[0]!.span, "enum payload") ||
      !this.refuseValueStructPlacement(errType, expr.args[0]!.span, "enum payload")
    ) {
      return { kind: "error" };
    }
    const resType = this.ctx.getOrCreateResult(okType, errType);
    this.enumCtors.set(expr, {
      def: resType.def,
      variantIndex,
      payloadTypes: [variant === "Ok" ? okType : errType],
    });
    return resType;
  }

  /**
   * The compile-time value of an index expression when it IS a plain integer
   * literal (suffix included — `a[1i32]` is still the literal 1); undefined
   * for everything else. The E0215 law keys on this: a fixed array has no
   * runtime indexing, so only a literal names an element.
   */
  private literalIndexValue(expr: Expr): number | undefined {
    if (expr.kind !== "IntLitExpr") return undefined;
    const v = expr.value;
    return v >= Number.MIN_SAFE_INTEGER && v <= Number.MAX_SAFE_INTEGER ? Number(v) : undefined;
  }

  /**
   * An indexed read `a[i]`: exact sugar over the receiver's element read.
   * `Array[T]` reads `a.get(i)` (bounds-checked, element type T) and `Bytes`
   * reads `b.get(i)` (bounds-checked, byte as i32) — identical shape, identical
   * diagnostics and identical out-of-bounds trap span, because the lowering
   * reuses the very same builtin call. Any other receiver is rejected with the
   * accessor to write instead.
   */
  private checkIndexExpr(expr: IndexExpr): RhoType {
    // The index read is one of the observing reads a slice view's root still
    // allows (`b[i]` on the moved-from binding): the guard wraps only the
    // object's use check, and only here — index WRITES flow through
    // `checkAssignStmt`, which refuses them under a live view like every
    // other mutation.
    const objLocal = expr.object.kind === "IdentExpr" ? this.lookupLocal(expr.object.name) : undefined;
    const readGuard = objLocal !== undefined && objLocal.moved && objLocal.movedKind === "slice";
    if (readGuard) this.sliceOwnerReadDepth++;
    // The index read is also the observing read a frozen field path keeps
    // (`img.data[i]` under a live view over the same region): the guard
    // wraps the object's use check; the parent context (this read) has
    // already decided the shape is observation.
    const objFrozen = this.frozenBlocks(expr.object);
    if (objFrozen !== undefined) this.frozenNavDepth++;
    const objectType = this.checkExpr(expr.object, undefined);
    if (objFrozen !== undefined) this.frozenNavDepth--;
    if (readGuard) this.sliceOwnerReadDepth--;
    if (objectType.kind === "error") {
      this.checkExpr(expr.index, undefined);
      this.maybeTypeArgsHint(expr);
      return objectType;
    }
    // Fixed-array indexing carries the E0215 law: the index must be a
    // compile-time integer literal in 0..N. An out-of-range literal is a
    // TYPE error — there is no runtime bounds check to trap, so the bad
    // spelling cannot compile at all — and a non-literal index is a type
    // error too, naming the honest alternatives (`for v in arr` for element
    // iteration, `toArray()`/plain Array for computed positions).
    if (isFixArray(objectType)) {
      const fa = objectType.def.fixArray!;
      const literal = this.literalIndexValue(expr.index);
      if (literal === undefined) {
        this.error(
          `a fixed-array index must be a compile-time integer literal in 0..${fa.n - 1}: '[${typeName(fa.elem)}; ${fa.n}]' has no runtime indexing and no bounds check to trap — iterate the elements with 'for v in arr', or copy to a heap array with 'arr.toArray()' when the index is computed`,
          expr.index.span,
          "E0215",
        );
        return fa.elem;
      }
      if (literal < 0 || literal >= fa.n) {
        this.error(
          `fixed-array index ${literal} is out of range for '[${typeName(fa.elem)}; ${fa.n}]': valid indexes are 0..${fa.n - 1}, and the check is a compile-time law (E0215) — there is no runtime trap to recover from`,
          expr.index.span,
          "E0215",
        );
        return fa.elem;
      }
      return fa.elem;
    }
    if (objectType.kind === "array") {
      const it = this.checkExpr(expr.index, this.ctx.i32);
      this.unify(it, this.ctx.i32, expr.index.span, "Array index", expr.index);
      this.indexSites.set(expr, { kind: "array_get", isMethod: true, typeArgs: [objectType.elem] });
      return objectType.elem;
    }
    if (objectType.kind === "bytes") {
      const it = this.checkExpr(expr.index, this.ctx.i32);
      this.unify(it, this.ctx.i32, expr.index.span, "Bytes index", expr.index);
      this.indexSites.set(expr, { kind: "bytes_get", isMethod: true });
      // The index read answers `byte` like `get` and `for b in bytes` (the
      // element law — one element type across every read surface).
      return this.ctx.byte;
    }
    if (isSlice(objectType)) {
      // The view's own element check (0 <= i < s.len, the kind-1 record) is
      // the lowering's business; here the element type and the index law.
      // A `Slice[byte]` (over Bytes) yields its byte, like `for` over the
      // buffer does; a slice over Array[T] yields T (heap elements read as
      // fresh owning references through the owner, exactly like `a[i]`).
      const it = this.checkExpr(expr.index, this.ctx.i32);
      this.unify(it, this.ctx.i32, expr.index.span, "Slice index", expr.index);
      this.indexSites.set(expr, { kind: "slice_get", isMethod: true, typeArgs: [objectType.def.slice.elem] });
      return objectType.def.slice.elem;
    }
    const hint =
      objectType.kind === "map"
        ? "use m.get(k), which answers Option[V]"
        : objectType.kind === "set"
          ? "sets have no positions; use s.has(v)"
          : objectType.kind === "prim" && objectType.name === "string"
            ? "use for..in to walk characters or s.charAt(i) for one"
            : "only Array[T] and Bytes values can be indexed";
    this.error(`cannot index a value of type '${typeName(objectType)}'; ${hint}`, expr.object.span);
    this.checkExpr(expr.index, undefined);
    this.maybeTypeArgsHint(expr);
    return { kind: "error" };
  }

  /**
   * A bracket the reader may have meant as explicit type arguments: the index
   * expression names something type-shaped (`x[i32]` on a scalar). The typed
   * call surface is real now (`f[T](...)`), but it needs the call's `(` right
   * after the list — this bracket is an index, and the object is not even
   * indexable — so the hint names where type arguments actually go without
   * claiming the shape in front of us is one.
   */
  private maybeTypeArgsHint(expr: IndexExpr): void {
    const index = expr.index;
    if (index.kind !== "IdentExpr" || !looksLikeTypeName(index.name)) return;
    const callee = expr.object.kind === "IdentExpr" ? expr.object.name : "the call";
    this.error(
      `if '${index.name}' is meant as an explicit type argument: it belongs on a generic call — '${callee}[${index.name}](...)' — not on this index`,
      index.span,
      "E0207",
    );
  }

  /**
   * `xs[start..end]`: a borrowing view over an `Array[T]`/`Bytes` region (or
   * a re-slice of one). The laws, each enforced here:
   *
   * - **Source law.** The sliced expression must name a BINDING of
   *   `Array[T]`, `Bytes` or `Slice[T]` — or a FIELD PATH rooted at one
   *   (`img.data[a..b]`, `self.rows[i..j]`; see the field-path law below).
   *   A view holds no reference of its own — it borrows the owner's slot —
   *   so the owner must be a named binding (or a named binding's field
   *   chain) whose scope the view lives inside; a call result, an index
   *   result or a literal has no such owner (E0216). The workaround for
   *   every refused shape is the ordinary read: `let xs = f();` takes an
   *   owning reference, and the view then moves THAT binding.
   * - **Move law.** Slicing an `Array`/`Bytes` binding moves it: later
   *   MUTATING or MOVING uses (push, set, reassignment, another root view,
   *   handing the value to a call) are compile errors, while the binding
   *   keeps its owned reference until scope end, so rc-insert still sees an
   *   ordinary owned slot and drops it exactly once (the object cannot die
   *   under the view, and the balance checker and the leak check change
   *   nothing). Observing reads stay legal — `b.len()`, `b[i]`, `b.get(i)`
   *   read the header or one element through the binding's own slot and
   *   neither extend the view nor touch the reference (a read inside a
   *   closure body still refuses: the closure object may outlive the view's
   *   scope). Re-slicing a `Slice` binding moves nothing — the view is three
   *   scalar words, freely copied.
   * - **The field-path law.** Slicing a field chain of a let-bound struct
   *   (`img.data[a..b]`) roots the view at the OWNER OBJECT: the view's
   *   owner word is a borrowed read of the field's reference, and the path
   *   FREEZES while the view lives — the root binding cannot be reassigned,
   *   the viewed chain cannot be rewritten or consumed as a value, and a
   *   mutating call through the chain is refused (each could release or
   *   reallocate the region under the view). Reads through the path observe
   *   in place, exactly like the binding view's reads. The freeze is scoped:
   *   it ends when the view's scope ends, so a loop body can take a fresh
   *   per-iteration view (`for row in 0..h { let v = img.data[row * w..row * w + w]; }`)
   *   with no loop rule of its own — the binding's loop rule exists because
   *   ITS move is permanent; the field-path freeze is not. One field path
   *   yields one root view: a second live view over the SAME path refuses;
   *   sibling fields can hold views at the same time.
   * - **The loop rule** (the move law's iteration half): a fresh view of a
   *   binding declared outside the loop body is refused — the second
   *   iteration would read a moved binding. The kernel idiom is the
   *   workaround: one root slice before the loop, slice-of-slice per row.
   * - **The outlives law.** One scope comparison at creation: the source's
   *   scope must contain the slice's (for a field-path view, the CREATING
   *   scope — the freeze's honest life, recorded through `sliceOwnerScope`,
   *   never shallower than the root binding's). The source binding is
   *   visible here, so a `let` at the current scope always passes; the
   *   refusal fires where a view is bound into a LONGER life — an
   *   assignment to an outer deferred binding (`let t: Slice[i32];` then
   *   `t = xs[a..b];` in a deeper block) would dangle after `xs`'s drop,
   *   and for a field-path view it would outlive the freeze itself
   *   (E0216). Re-slices inherit the owner's scope through
   *   `sliceOwnerScope`, so the law holds through the whole view chain.
   */
  private checkSliceExpr(expr: SliceExpr): RhoType {
    // The bounds check FIRST, in written order: they may read the source
    // binding (`xs[xs.len() - 2..xs.len()]`), and the move below silences it
    // only for uses after the view is built.
    const startType = this.checkExpr(expr.start, this.ctx.i32);
    if (startType.kind !== "error") {
      this.unify(startType, this.ctx.i32, expr.start.span, "Slice start bound", expr.start);
    }
    const endType = this.checkExpr(expr.end, this.ctx.i32);
    if (endType.kind !== "error") {
      this.unify(endType, this.ctx.i32, expr.end.span, "Slice end bound", expr.end);
    }

    // The source: an ordinary read (deferred-assignment and moved-use errors
    // report through the normal paths), then the slice-specific laws. A field
    // path source checks under the navigation guard: the path's own
    // completions must not fire the whole-value-consumption refusal while the
    // slice creation decides — the FIRST view over a path passes (nothing is
    // frozen yet), a same-path re-view reports the one-root-view law below.
    // A parsed dot chain (`img.data[0..2]`) is the same field walk: the
    // fieldPathInfo decomposition answers both shapes.
    const srcIsFieldPath =
      (expr.object.kind === "FieldExpr" || expr.object.kind === "PathExpr") &&
      this.fieldPathInfo(expr.object) !== undefined;
    if (srcIsFieldPath) this.frozenNavDepth++;
    const objectType = this.checkExpr(expr.object, undefined);
    if (srcIsFieldPath) this.frozenNavDepth--;
    if (objectType.kind === "error") return objectType;

    const binding = expr.object.kind === "IdentExpr" ? this.lookupLocal(expr.object.name) : undefined;

    if (isSlice(objectType)) {
      // Re-slice (or a later slice of a slice-typed parameter): the view is
      // a pure value — no move, and the owner scope is inherited from the
      // source chain, so the law compares against the ROOT owner. A chained
      // source (`xs[a..b][c..d]`) reads the inner slice's recorded owner —
      // both spellings of one view chain answer the outlives law alike,
      // against the root's scope, not the re-slice's own. The phase-2 law
      // rides the same inheritance: the root OWNER binding carries through
      // the chain, so a returned re-slice answers the parameter law against
      // the chain's true root.
      const info = this.sliceViewInfo(expr.object);
      const ownerScope =
        info?.scope ??
        binding?.sliceOwnerScope ??
        (expr.object.kind === "SliceExpr" ? this.sliceOwnerScopes.get(expr.object) : undefined);
      this.sliceOwnerScopes.set(expr, ownerScope ?? this.scope.length - 1);
      if (info !== undefined) {
        const root = info.roots.length === 1 ? info.roots[0] : undefined;
        if (root !== undefined) this.sliceRootOwners.set(expr, root);
      }
      return objectType;
    }

    if (objectType.kind !== "array" && objectType.kind !== "bytes") {
      const hint =
        objectType.kind === "prim" && objectType.name === "string"
          ? "strings have no slice view — walk chars with for..in or copy through bytes with strIntoBytes(s)"
          : "only an Array[T] or Bytes binding (or an existing slice) can be sliced";
      this.error(
        `cannot slice a value of type '${typeName(objectType)}'; ${hint}`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }

    // From here the source is an Array/Bytes binding read. The checks below
    // refuse (or, last, move) — every refusal leaves the binding untouched.
    if (binding === undefined) {
      // A field path rooted at a struct binding (`img.data[a..b]`, any depth
      // of heap-struct hops): the FIELD-PATH VIEW — the view's owner word is
      // a borrowed read of the field's reference, and the path freeze keeps
      // the chain intact while the view lives. Every other ownerless source
      // (call result, index result, literal, a path rooted at a non-binding)
      // still refuses: nothing owns the region for longer than this
      // statement, so the view would dangle at the statement's end.
      if (expr.object.kind === "FieldExpr" || expr.object.kind === "PathExpr") {
        const path = this.fieldPathInfo(expr.object);
        if (path !== undefined) {
          return this.checkFieldPathSliceExpr(expr, path, objectType);
        }
        this.error(
          `cannot slice this expression: the field path must root at a named struct binding ('root.field[a..b]') — a call result or indexed value has no owner this scope protects; bind the region to a name and slice the binding`,
          expr.object.span,
          "E0216",
        );
        return { kind: "error" };
      }
      const what =
        expr.object.kind === "CallExpr"
          ? "a call result dies at the end of the statement"
          : "only a named binding has a scope the view can live inside";
      this.error(
        `cannot slice ${expr.object.kind === "IdentExpr" ? "'the value'" : "this expression"}: ${what}; bind the region to a name and slice the binding — the view borrows the binding's scope`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }
    const name = expr.object.kind === "IdentExpr" ? expr.object.name : "?";
    // A moved binding never reaches here as an error of its own: the object
    // read above ran noteLocalUse, whose movedKind-aware message already
    // reported (and error recovery poisons nothing further).
    if (binding.moved) {
      return { kind: "error" };
    }
    if (binding.boxed) {
      this.error(
        `cannot slice '${name}' while a closure shares it: a mutably captured binding lives in a heap cell no one scope owns — take an owning snapshot first: 'let snap = ${name};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }
    const captured = this.captureRecorders.some((r) => r.baseDepth > binding.scopeIndex);
    if (captured) {
      this.error(
        `cannot slice '${name}' here: the slice would borrow a binding a closure captures — the view needs an owner this scope protects; take an owning snapshot first: 'let snap = ${name};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }
    if (this.loopScopes.length > 0 && binding.scopeIndex < Math.max(...this.loopScopes)) {
      this.error(
        `cannot slice '${name}' inside a loop; '${name}' is declared outside the loop body and would be read again after being moved — make one root slice before the loop and re-slice it per iteration ('s[a..b]')`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }

    // The move: the binding keeps its owned reference (rc-insert still sees
    // an ordinary owned slot dropped once at scope end), but every later use
    // of the NAME is refused.
    binding.moved = true;
    binding.movedKind = "slice";
    this.sliceOwnerScopes.set(expr, binding.scopeIndex);
    // The root owner is the moved binding itself — the phase-2 return law
    // reads it (a view rooted at a parameter is returnable; a local is not).
    this.sliceRootOwners.set(expr, binding);
    return objectType.kind === "array" ? this.ctx.sliceType(objectType.elem) : this.ctx.sliceType(this.ctx.byte);
  }

  /** The `a.b.c` spelling of a field path, for diagnostics. */
  private fieldPathSpelling(expr: Expr): string {
    if (expr.kind === "PathExpr") {
      return expr.segments.join(".");
    }
    if (expr.kind === "FieldExpr") {
      return `${this.fieldPathSpelling(expr.object)}.${expr.field}`;
    }
    if (expr.kind === "IdentExpr") return expr.name;
    return "…";
  }

  /**
   * Decompose a field-path expression `root.f1.f2...fn` into its root binding
   * and the field chain, walking the types so the caller knows every hop is a
   * heap-struct field (a value struct embeds inline — no pointer hop, and its
   * non-heap fields can never hold the region — so a path through one is not
   * a viewable chain). Answers undefined for anything else: a root that is no
   * local, an intermediate hop that is not a struct field, a fixed-array
   * member hop. The FINAL field's type rides back untouched — the caller
   * decides what the path may be used for (slicing asks it to be the
   * Array/Bytes region).
   */
  private fieldPathInfo(expr: Expr): { root: LocalVar; rootName: string; steps: string[]; key: string; finalType: RhoType } | undefined {
    const steps: string[] = [];
    let object = expr;
    while (object.kind === "FieldExpr") {
      steps.unshift(object.field);
      object = object.object;
    }
    if (object.kind === "PathExpr") {
      // A parsed dot chain over a bare head is the same field walk: its
      // segments after the head are the hops.
      const path = object as PathExpr;
      for (let i = path.segments.length - 1; i >= 1; i--) steps.unshift(path.segments[i]!);
      object = { kind: "IdentExpr", name: path.segments[0]!, span: path.span };
    }
    if (object.kind !== "IdentExpr" || steps.length === 0) return undefined;
    const root = this.lookupLocal(object.name);
    if (root === undefined) return undefined;
    let current = root.type;
    for (let i = 0; i < steps.length; i++) {
      if (current.kind !== "struct" || current.def.value === true || current.def.fixArray !== undefined) {
        return undefined;
      }
      const field = current.def.fields.find((f) => f.name === steps[i]);
      if (field === undefined) return undefined;
      current = field.type;
    }
    return { root, rootName: object.name, steps, key: steps.join("."), finalType: current };
  }

  /**
   * The live field-path freeze that blocks a USE of this expression as a
   * value: the binding's frozen paths (`sliceFrozenPaths`) block the path
   * itself (the region's owning reference cannot leave the field), any
   * PREFIX of a frozen path (the intermediate struct's pointer cannot be
   * copied out — writes through the copy would reach the same object), and —
   * for the bare root binding — every frozen path (the object cannot move
   * while a view borrows a field). Navigation contexts wrap the check in
   * `frozenNavDepth` (the parent decides read-vs-refusal); the value-
   * consumption sites let it fire.
   */
  private frozenBlocks(expr: Expr): string | undefined {
    if (expr.kind === "IdentExpr") {
      const root = this.lookupLocal(expr.name);
      if (root === undefined || root.sliceFrozenPaths === undefined || root.sliceFrozenPaths.size === 0) return undefined;
      // Bare root: any live field-path view blocks the whole-object use.
      return root.sliceFrozenPaths.keys().next().value;
    }
    const info = this.fieldPathInfo(expr);
    if (info === undefined) return undefined;
    const frozen = info.root.sliceFrozenPaths;
    if (frozen === undefined || frozen.size === 0) return undefined;
    for (const key of frozen.keys()) {
      if (key === info.key || key.startsWith(`${info.key}.`)) return key;
    }
    return undefined;
  }

  /**
   * The field-WRITE form of `frozenBlocks`: an assignment target `p.f` (the
   * AST's FieldTarget is not an Expr) blocks when the full path — the
   * object's path plus the written field — is, or leads into, a live view's
   * chain. `img.data = other` under a view over `img.data` refuses (equal);
   * `img.inner = other` under a view over `img.inner.data` refuses (the
   * write drops the object holding the viewed slot); `img.w = 5` passes
   * (sibling slot).
   */
  private frozenBlocksForTarget(object: Expr, field: string): string | undefined {
    const base = this.fieldPathInfo(object);
    const fullKey = base === undefined ? field : `${base.key}.${field}`;
    const root = base !== undefined ? base.root : object.kind === "IdentExpr" ? this.lookupLocal(object.name) : undefined;
    if (root === undefined || root.sliceFrozenPaths === undefined || root.sliceFrozenPaths.size === 0) {
      return undefined;
    }
    for (const key of root.sliceFrozenPaths.keys()) {
      if (key === fullKey || key.startsWith(`${fullKey}.`)) return key;
    }
    return undefined;
  }

  /**
   * Register a live field-path view: the path joins the root binding's
   * frozen set, and the restore joins the CURRENT scope's undo log, so the
   * freeze ends exactly when the view's scope ends (see `frozenUndo`).
   */
  private freezeFieldPath(root: LocalVar, key: string): void {
    if (root.sliceFrozenPaths === undefined) root.sliceFrozenPaths = new Map();
    const frozen = root.sliceFrozenPaths;
    frozen.set(key, (frozen.get(key) ?? 0) + 1);
    const undo = this.frozenUndo[this.frozenUndo.length - 1];
    if (undo !== undefined) {
      undo.push(() => {
        const n = frozen.get(key) ?? 0;
        if (n <= 1) frozen.delete(key);
        else frozen.set(key, n - 1);
      });
    }
  }

  /**
   * The field-path slice `root.f1...fn[a..b]`: the source law's rooted
   * shapes. The root binding stays UNMOVED — the view borrows the field's
   * reference through the owning object — and the path freezes until the
   * view's scope ends. The laws, each enforced here:
   *
   * - A boxed root (a `let mut` a closure captures mutably) refuses, like
   *   the binding view's own law: the heap cell has no scope that protects
   *   the chain.
   * - A capture recorder crossing the root's scope refuses: the closure
   *   object may outlive the view's scope, and a struct capture moves the
   *   object the field chain hangs off.
   * - A second view over the SAME path refuses (one field path yields one
   *   root view); sibling paths can hold views at the same time — each
   *   field slot keeps its own reference.
   * - No loop rule: the freeze is scoped (undone at scope pop), so a
   *   per-iteration view of an outer root is legal — the shape the binding
   *   view's permanent move forbids.
   *
   * The outlives law rides the shared machinery, with the field-path view's
   * owner scope being the scope of its CREATION (never shallower than the
   * root's, which name visibility guarantees): the freeze protects the chain
   * exactly while the view's own scope lives, so a view bound into a
   * SHALLOWER binding — `let t: Slice[i32];` outside a block, `t =
   * img.data[a..b];` inside it — refuses (the freeze would end at the
   * block's pop while `t` kept the view; rewriting `img.data` afterwards
   * would release the region under it). A `let` in the creating scope
   * passes; re-slices and copies inherit the creating scope through
   * `sliceOwnerScope`, so the law holds through the chain.
   */
  private checkFieldPathSliceExpr(
    expr: SliceExpr,
    path: { root: LocalVar; rootName: string; steps: string[]; key: string; finalType: RhoType },
    regionType: RhoType,
  ): RhoType {
    const spelling = this.fieldPathSpelling(expr.object);
    if (path.root.boxed) {
      this.error(
        `cannot slice '${spelling}' while a closure shares the root: a mutably captured binding lives in a heap cell no one scope owns — take an owning snapshot first: 'let snap = ${spelling};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }
    if (this.captureRecorders.some((r) => r.baseDepth > path.root.scopeIndex)) {
      this.error(
        `cannot slice '${spelling}' here: the slice would borrow a field of a binding a closure captures — the view needs an owner this scope protects; take an owning snapshot first: 'let snap = ${spelling};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }
    const frozen = path.root.sliceFrozenPaths;
    if (frozen !== undefined && (frozen.get(path.key) ?? 0) > 0) {
      this.error(
        `cannot slice '${spelling}' while a view over it is still live — one field path yields one root view; re-slice the existing view ('v[a..b]') instead`,
        expr.object.span,
        "E0216",
      );
      return { kind: "error" };
    }
    // The freeze: the path is protected while the view lives; the restore
    // lands in this scope's undo log. The owner scope is the CREATING
    // scope — the honest life of the protection — so binding the view
    // further out refuses through the ordinary deferred-assignment
    // comparison (see this method's doc).
    this.freezeFieldPath(path.root, path.key);
    this.sliceOwnerScopes.set(expr, this.scope.length - 1);
    // The root owner is the path's ROOT binding — the phase-2 return law
    // reads it (a field-path view rooted at a parameter is returnable).
    this.sliceRootOwners.set(expr, path.root);
    return regionType.kind === "array" ? this.ctx.sliceType(regionType.elem) : this.ctx.sliceType(this.ctx.byte);
  }

  /**
   * Whether a method call on a frozen-path value is an OBSERVING READ — the
   * one use a live view allows through the path. On an `Array`/`Bytes`
   * receiver the read surface is `len()` / `get` / `getUnchecked` (the same
   * observing surface the binding view's root keeps); on a struct receiver
   * (the bare root) a user method without `mut self` reads only. Everything
   * else — push, set, any `mut self` method — could reallocate or release
   * the region under the view and refuses.
   */
  private isObservingReadCall(recvType: RhoType, methodName: string): boolean {
    if (recvType.kind === "array" || recvType.kind === "bytes") {
      return methodName === "len" || methodName === "get" || methodName === "getUnchecked";
    }
    if (recvType.kind === "struct") {
      const sig = this.methods.get(typeName(recvType))?.get(methodName);
      return sig !== undefined && sig.mutSelf !== true;
    }
    return false;
  }

  private checkMethodCallExpr(
    expr: CallExpr,
    callee: FieldExpr,
    expected: RhoType | undefined,
  ): RhoType {
    // Static builtins on the builtin type names: the constructor sugar
    // (`Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()`, `Weak.new(v)`)
    // and the primitive types' static functions (`f64.fromBits(b)`,
    // `f32.fromBits(b)`, `string.fromBytes(b)`, `string.fromBytesLossy(b)`,
    // `string.intoBytes(s)`). The constructor sugar resolves to the same
    // zero-arg builtins the bare spellings (`array_new()`, `map_new()`, ...)
    // name; those bare names resolve only inside std now (the std-only law,
    // E0205 elsewhere), so the sugar IS the user surface. A local binding
    // shadowing the type name keeps its meaning — the static route applies
    // only when the receiver names no variable (parameters first, like every
    // identifier). User declarations cannot shadow these type names
    // (typeNameTaken rejects them), so no user-type guard is needed. The
    // element/key/value types come from the context's expected type, with
    // the same i32 defaults the bare builtins fall back to — or the site
    // pins them with an explicit type-argument list (`Map.new[K, V]()`,
    // handled inside the sugar; the zero-sample spelling when no expectation
    // exists).
    if (
      callee.object.kind === "IdentExpr" &&
      this.lookupLocal((callee.object as IdentExpr).name) === undefined
    ) {
      const head = (callee.object as IdentExpr).name;
      if (callee.field === "new") {
        const sugar = this.tryCheckConstructorSugar(expr, head, expected);
        if (sugar !== undefined) return sugar;
      }
      const stat = this.tryCheckBuiltinStatic(expr, head, callee.field, expected);
      if (stat !== undefined) return stat;
    }

    // A method call never takes explicit type arguments (`d.pushBack[T](x)`):
    // the receiver's type fixes every method's parameters, and the one typed
    // call surface is the constructor sugar above (plus generic free fns).
    if (expr.typeArgs !== undefined) {
      this.error(
        `method calls take no explicit type arguments — the receiver's type fixes them; write '${this.fieldPathSpelling(callee)}(...)'`,
        this.typeArgsSpan(expr),
        "E0220",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    const methodName = callee.field;
    // An observing read of a slice view's root (`b.len()`, `b.get(i)`,
    // `b.getUnchecked(i)` on the moved-from binding): the guard lets the
    // receiver's use pass `noteLocalUse` as a read. Every other method on
    // the moved-from binding (push, pop, set, setUnchecked, ...) still
    // refuses there — the view forbids mutation, not observation.
    const recvLocal = callee.object.kind === "IdentExpr" ? this.lookupLocal(callee.object.name) : undefined;
    const readGuard =
      recvLocal !== undefined &&
      recvLocal.moved &&
      recvLocal.movedKind === "slice" &&
      (methodName === "len" || methodName === "get" || methodName === "getUnchecked");
    if (readGuard) this.sliceOwnerReadDepth++;
    // A call on a frozen field path runs the receiver under the navigation
    // guard, then judges: an observing read (`len`/`get`/`getUnchecked`, or
    // a user method without `mut self`) passes; anything that could write —
    // and so release or reallocate the region under the view — refuses.
    const recvFrozen = this.frozenBlocks(callee.object);
    if (recvFrozen !== undefined) this.frozenNavDepth++;
    const recvType = this.checkExpr(callee.object, undefined);
    if (recvFrozen !== undefined) this.frozenNavDepth--;
    if (readGuard) this.sliceOwnerReadDepth--;
    if (recvType.kind === "error") {
      for (const a of expr.args) this.checkExpr(a, undefined);
      return recvType;
    }
    if (recvFrozen !== undefined && !this.isObservingReadCall(recvType, methodName)) {
      this.error(
        `cannot call '${methodName}' on '${this.fieldPathSpelling(callee.object)}': a slice view is live over this region — the call may rewrite or reallocate what the view borrows; read in place or wait for the view's scope to end`,
        expr.span,
        "E0216",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // The one mutability law: a builtin mutator is a WRITE through the
    // binding — the same law a `mut self` call already obeys, extended to
    // the methods that ignore it no longer. A receiver whose root binding is
    // a `let` (or a non-binding temporary the write would be lost in)
    // refuses with the mut-self voice, the method named; readers of the same
    // surfaces never reach this gate.
    const mutatorKey = isSlice(recvType) ? "slice" : recvType.kind;
    const mutators = MUTATING_BUILTIN_METHODS.get(mutatorKey);
    if (mutators !== undefined && mutators.has(methodName)) {
      const placeError = this.mutatorReceiverError(callee.object, methodName);
      if (placeError !== undefined) {
        this.error(placeError, callee.fieldSpan, "E0218");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
    }

    // Fixed-array surface: exactly one method, `toArray()` — the explicit,
    // copying escape hatch to a heap `Array[T]` (one allocation, N
    // bounds-proven unchecked stores). Everything else is refused with the
    // array's own voice, so a stray `push` names the law instead of the
    // generic no-method error.
    if (isFixArray(recvType)) {
      const fa = recvType.def.fixArray!;
      if (methodName === "toArray" && expr.args.length === 0) {
        // The heap copy mirrors the element law of Array[T] itself: a value
        // struct (or nested fixed array) element rides the heap array INLINE
        // since the arrays went group-aware, so the copy works for every
        // non-heap element the fixed array can hold. Heap-typed elements
        // (impossible here — the eligibility law refuses them) would ride the
        // pointer family's dup law.
        this.builtinCalls.set(expr, { kind: "fixarr_toArray", isMethod: true, typeArgs: [fa.elem] });
        return { kind: "array", elem: fa.elem };
      }
      this.error(
        `type '${typeName(recvType)}' has no method '${methodName}' — a fixed array's only method is 'toArray()' (the copying escape hatch to a heap 'Array[${typeName(fa.elem)}]'); index elements with compile-time literal indexes and iterate with 'for v in arr'`,
        callee.fieldSpan,
        "E0206",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // Built-in collection / string methods
    if (recvType.kind === "array") {
      if (methodName === "push" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Array.push value");
        this.builtinCalls.set(expr, { kind: "array_push", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "pop" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "array_pop", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      if (methodName === "get" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.get index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_get", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      if (methodName === "getUnchecked" && expr.args.length === 1) {
        // The explicit escape hatch from bounds checking: same shape as get,
        // but out-of-range access is undefined within the sandbox (the
        // documentation holds the contract; the checker only pins the shape).
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.getUnchecked index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_get_unchecked", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      if (methodName === "set" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.set index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[1]!.span, "Array.set value");
        this.builtinCalls.set(expr, { kind: "array_set", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "setUnchecked" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.setUnchecked index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[1]!.span, "Array.setUnchecked value");
        this.builtinCalls.set(expr, { kind: "array_set_unchecked", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "array_len", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.i32;
      }
      // `insert(at, value)`: the value slides into the index, elements at or
      // after `at` shift up, the array grows by one. `at == len` appends; an
      // index outside 0..len traps at run time with the element access
      // bounds-record family (the shared helpers read the trap site the
      // lowerer stages).
      if (methodName === "insert" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.insert index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[1]!.span, "Array.insert value");
        this.builtinCalls.set(expr, { kind: "array_insert", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      // `removeAt(at) -> T`: the element at `at` comes out and the tail
      // slides down; the array shrinks by one. An empty array (or any index
      // outside 0..len-1) traps with the same bounds-record family — pop's
      // own empty law, generalized to the index spelled.
      if (methodName === "removeAt" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.removeAt index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_remove_at", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      // `contains(v)` / `indexOf(v)`: the search builtins. The element law
      // is the builtin equality law (`==` on `Array[T]`'s own): every
      // element type must itself support equality, recursively — the same
      // refusal names the offending element type.
      if ((methodName === "contains" || methodName === "indexOf") && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, `Array.${methodName} value`);
        const unsupported = firstUnsupportedEqElem(recvType);
        if (unsupported !== undefined) {
          this.error(
            `cannot search '${typeName(recvType)}' with '${methodName}': element type '${typeName(unsupported)}' does not support equality`,
            expr.span,
          );
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, {
          kind: methodName === "contains" ? "array_contains" : "array_indexOf",
          isMethod: true,
          typeArgs: [recvType.elem],
        });
        return methodName === "contains" ? this.ctx.bool : this.ctx.i32;
      }
      // `first()` / `last()`: the end elements as `Option[T]` — `None` for an
      // empty array, `Some(element)` otherwise, the element read with the
      // ordinary `a.get(i)` ownership.
      if ((methodName === "first" || methodName === "last") && expr.args.length === 0) {
        const optType = this.ctx.getOrCreateOption(recvType.elem);
        this.builtinCalls.set(expr, {
          kind: methodName === "first" ? "array_first" : "array_last",
          isMethod: true,
          typeArgs: [recvType.elem],
          optionType: optType,
        });
        return optType;
      }
      // `clear()`: every element dropped, the length zero, the capacity
      // (and the array value itself) kept.
      if (methodName === "clear" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "array_clear", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      // `truncate(n)`: keep the first n elements, drop the rest — n clamped
      // into 0..len (the std clamp law: fill/retain/slice), so it never
      // traps and never grows.
      if (methodName === "truncate" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.truncate length", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_truncate", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      // SIMD window load/store over Array[f32] and Array[i32]: the element
      // index selects a 4-element (16-byte) window. Bounds-checked like
      // element access with the window's width (`i + 4 <= len`), and the
      // ordinary range analysis elides the check where a loop proves it.
      if (SIMD_ARRAY_METHODS.has(methodName)) {
        if (this.simdGateFired(methodName, expr)) return { kind: "error" };
        const shape = SIMD_ARRAY_METHODS.get(methodName)!;
        const elem = recvType.elem;
        const wantElem = shape.lanes === "f32x4" ? "f32" : "i32";
        if (elem.kind !== "prim" || elem.name !== wantElem) {
          this.error(
            `SIMD method '${methodName}' is only defined on Array[${wantElem}], found '${typeName(recvType)}'`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        // Arity before indexing: parser recovery can hand over a call with
        // fewer arguments than the shape wants (an unterminated argument
        // list), and the same E0206 voice the v128 methods use keeps the
        // report graceful instead of reading past the array's end.
        const wantArgs = shape.store ? 2 : 1;
        if (expr.args.length !== wantArgs) {
          this.error(
            `SIMD method '${methodName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const idx = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(idx, this.ctx.i32, expr.args[0]!.span, `Array.${methodName} index`, expr.args[0]!);
        if (shape.store) {
          const vt = this.checkExpr(expr.args[1]!, this.ctx.v128);
          this.unify(vt, this.ctx.v128, expr.args[1]!.span, `Array.${methodName} value`);
          this.builtinCalls.set(expr, { kind: "simd_store", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "array_unchecked" : "array", typeArgs: [elem] });
          return this.ctx.unit;
        }
        this.builtinCalls.set(expr, { kind: "simd_load", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "array_unchecked" : "array", typeArgs: [elem] });
        return this.ctx.v128;
      }
    }
    if (recvType.kind === "bytes") {
      if (methodName === "push" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[0]!.span, "Bytes.push value", expr.args[0]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_push", isMethod: true });
        return this.ctx.unit;
      }
      if (methodName === "get" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.get index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "bytes_get", isMethod: true });
        // The read answers the buffer's ELEMENT type, `byte` — the same
        // value `for b in bytes` binds — not a bare i32. Widening carries
        // the value into any wider integer slot untouched.
        return this.ctx.byte;
      }
      if (methodName === "getUnchecked" && expr.args.length === 1) {
        // The explicit escape hatch from bounds checking: same shape as get,
        // but out-of-range access is undefined within the sandbox (the
        // documentation holds the contract; the checker only pins the shape).
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.getUnchecked index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "bytes_get_unchecked", isMethod: true });
        // The unchecked read answers `byte` like `get` (the element law).
        return this.ctx.byte;
      }
      if (methodName === "set" && expr.args.length === 2) {
        // The write law is push's own: an i32 stores its low eight bits, a
        // `byte` rides as the already-masked word, anything else is reported
        // against i32.
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.set index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[1]!.span, "Bytes.set value", expr.args[1]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_set", isMethod: true });
        return this.ctx.unit;
      }
      if (methodName === "setUnchecked" && expr.args.length === 2) {
        // The explicit escape hatch from bounds checking: same shape as set,
        // but out-of-range access is undefined within the sandbox (the
        // documentation holds the contract; the checker only pins the shape).
        // The value law is set's own: an i32 stores its low eight bits, a
        // `byte` rides as the already-masked word.
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.setUnchecked index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[1]!.span, "Bytes.setUnchecked value", expr.args[1]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_set_unchecked", isMethod: true });
        return this.ctx.unit;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "bytes_len", isMethod: true });
        return this.ctx.i32;
      }
      // SIMD window load/store over Bytes: the BYTE index selects a 16-byte
      // window of four f32 or four i32 lanes. Bounds-checked like byte
      // access with the window's width (`b + 16 <= len`).
      if (SIMD_BYTES_METHODS.has(methodName)) {
        if (this.simdGateFired(methodName, expr)) return { kind: "error" };
        const shape = SIMD_BYTES_METHODS.get(methodName)!;
        // Arity before indexing, the Array window's own guard: parser
        // recovery can produce a call with fewer arguments than the shape
        // wants, and the v128 methods' E0206 voice keeps the report graceful.
        const wantArgs = shape.store ? 2 : 1;
        if (expr.args.length !== wantArgs) {
          this.error(
            `SIMD method '${methodName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const idx = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(idx, this.ctx.i32, expr.args[0]!.span, `Bytes.${methodName} byte index`, expr.args[0]!);
        if (shape.store) {
          const vt = this.checkExpr(expr.args[1]!, this.ctx.v128);
          this.unify(vt, this.ctx.v128, expr.args[1]!.span, `Bytes.${methodName} value`);
          this.builtinCalls.set(expr, { kind: "simd_store", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "bytes_unchecked" : "bytes" });
          return this.ctx.unit;
        }
        this.builtinCalls.set(expr, { kind: "simd_load", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "bytes_unchecked" : "bytes" });
        return this.ctx.v128;
      }
    }
    if (isSlice(recvType)) {
      // The view's minimum surface: `len()` (the slice's own length), the
      // unchecked element hatch (`getUnchecked`/`setUnchecked`, skipping the
      // slice's own check and nothing else), and nothing else — element
      // access is the `s[i]` sugar and extension is a re-slice (`s[a..b]`).
      // A `Slice[byte]` read yields its byte; over Array[T] it yields T with
      // the ordinary element ownership (`a.get(i)`'s law).
      const elem = recvType.def.slice.elem;
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "slice_len", isMethod: true });
        return this.ctx.i32;
      }
      if (methodName === "getUnchecked" && expr.args.length === 1) {
        // The explicit escape hatch from the slice's own bounds checking:
        // same shape as `s[i]` without the view's check — the OWNER array's
        // header stays the truth about the region's life (documented
        // contract; the checker pins only the shape).
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Slice.getUnchecked index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "slice_get_unchecked", isMethod: true, typeArgs: [elem] });
        return elem;
      }
      if (methodName === "setUnchecked" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Slice.setUnchecked index", expr.args[0]!);
        if (elem.kind === "prim" && elem.name === "byte") {
          // The write law is Bytes.set's own: an i32 stores its low eight
          // bits, a `byte` rides as the already-masked word.
          const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
          if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
            this.unify(vt, this.ctx.i32, expr.args[1]!.span, "Slice.setUnchecked value", expr.args[1]!);
          }
        } else {
          const vt = this.checkExpr(expr.args[1]!, elem);
          this.unify(vt, elem, expr.args[1]!.span, "Slice.setUnchecked value");
        }
        this.builtinCalls.set(expr, { kind: "slice_set_unchecked", isMethod: true, typeArgs: [elem] });
        return this.ctx.unit;
      }
    }
    if (recvType.kind === "map") {
      if (methodName === "set" && expr.args.length === 2) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.set key");
        const vt = this.checkExpr(expr.args[1]!, recvType.val);
        this.unify(vt, recvType.val, expr.args[1]!.span, "Map.set value");
        this.builtinCalls.set(expr, { kind: "map_set", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.unit;
      }
      if (methodName === "get" && expr.args.length === 1) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.get key");
        const optType = this.ctx.getOrCreateOption(recvType.val);
        this.builtinCalls.set(expr, {
          kind: "map_get",
          isMethod: true,
          typeArgs: [recvType.key, recvType.val],
          optionType: optType,
        });
        return optType;
      }
      // getOr collapses the hand-rolled `m.get(k).unwrapOr(fb)` shape into
      // one call: the value at `key` when present, `fallback` otherwise. The
      // name rides Option/Result's `unwrapOr` voice — the `...Or` suffix is
      // this language's "or the fallback" law. The fallback is an ordinary
      // argument, so it is ALWAYS evaluated (rho has no lazy arguments; the
      // doc says so). The lowering is map_get's call plus unwrapOr's branch,
      // so the receiver keeps its value exactly like `get` does.
      if (methodName === "getOr" && expr.args.length === 2) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.getOr key");
        const ft = this.checkExpr(expr.args[1]!, recvType.val);
        this.unify(ft, recvType.val, expr.args[1]!.span, "getOr fallback");
        const optType = this.ctx.getOrCreateOption(recvType.val);
        this.builtinCalls.set(expr, {
          kind: "map_get_or",
          isMethod: true,
          typeArgs: [recvType.key, recvType.val],
          optionType: optType,
        });
        return recvType.val;
      }
      if (methodName === "has" && expr.args.length === 1) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.has key");
        this.builtinCalls.set(expr, { kind: "map_has", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.bool;
      }
      if (methodName === "remove" && expr.args.length === 1) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.remove key");
        this.builtinCalls.set(expr, { kind: "map_remove", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.bool;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "map_len", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.i32;
      }
      // keys()/values() materialize a snapshot array of the table's live
      // entries (slot order, i.e. hash-table order): iterating one is safe
      // even when the body mutates the map. A value-struct key has no
      // snapshot: the array's slots would have to hold the group, and the
      // collection-element law refuses that placement — iterate the table
      // itself instead (`for k in m` unboxes each entry's stored copy).
      if (methodName === "keys" && expr.args.length === 0) {
        if (isValueStruct(recvType.key)) {
          this.refuseValueStructPlacement(recvType.key, expr.span, "collection element");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "map_keys", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return { kind: "array", elem: recvType.key };
      }
      if (methodName === "values" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "map_values", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return { kind: "array", elem: recvType.val };
      }
    }
    if (recvType.kind === "set") {
      if (methodName === "add" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Set.add value");
        this.builtinCalls.set(expr, { kind: "set_add", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "has" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Set.has value");
        this.builtinCalls.set(expr, { kind: "set_has", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.bool;
      }
      if (methodName === "remove" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Set.remove value");
        this.builtinCalls.set(expr, { kind: "set_remove", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.bool;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "set_len", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.i32;
      }
    }
    if (recvType.kind === "weak") {
      // The weak observer's whole method surface: upgrade() answers
      // Option[T] — Some of the object while its strong count is positive,
      // None once the last strong reference dropped (the observer itself
      // keeps its value: the read consumes nothing).
      if (methodName === "upgrade" && expr.args.length === 0) {
        const optType = this.ctx.getOrCreateOption(recvType.inner);
        this.builtinCalls.set(expr, {
          kind: "weak_upgrade",
          isMethod: true,
          typeArgs: [recvType.inner],
          optionType: optType,
        });
        return optType;
      }
    }
    if (recvType.kind === "prim" && recvType.name === "string") {
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_len", isMethod: true });
        return this.ctx.i32;
      }
      // chars() materializes a snapshot Array[char] of the string's Unicode
      // scalar values (see `lowerFor` for the same law at loop entry).
      if (methodName === "chars" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_chars", isMethod: true });
        return { kind: "array", elem: this.ctx.char };
      }
      // charAt(i) takes a CHARACTER index (the positions chars() yields), not
      // a byte offset; out of range — negative or past the last character — is
      // None, never a trap.
      if (methodName === "charAt" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "String.charAt index", expr.args[0]!);
        const optType = this.ctx.getOrCreateOption(this.ctx.char);
        this.builtinCalls.set(expr, { kind: "str_char_at", isMethod: true, optionType: optType });
        return optType;
      }
      if (methodName === "charsCount" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_chars_count", isMethod: true });
        return this.ctx.i32;
      }
      // intoBytes() moves the string's UTF-8 bytes into a fresh exact-length
      // Bytes buffer and consumes the receiver (Rust's spelling: the string
      // is gone afterwards; the bytes were always well-formed UTF-8, so the
      // move is the whole story).
      if (methodName === "intoBytes" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_into_bytes", isMethod: true });
        return this.ctx.bytes;
      }
    }
    // The f32/f64 math intrinsics and bit casts. Each `float_math` method is
    // exactly one wasm instruction, so the checked semantics ARE the wasm
    // spec's: `sqrt` is correctly rounded IEEE square root; `abs` clears the
    // sign bit; `floor`/`ceil`/`trunc` round toward -inf/+inf/0 keeping
    // signed zeros; `nearest` rounds half-to-even (2.5 to 2, -0.5 to -0);
    // `min`/`max` propagate NaN when either side is NaN and order the zeros
    // by sign (min(+0,-0) = -0, max(+0,-0) = +0); `copysign(y)` is
    // |self|'s magnitude carrying y's sign bit. `toBits` reinterprets the
    // receiver's bits without conversion (f64 -> i64, f32 -> i32).
    if (recvType.kind === "prim" && (recvType.name === "f64" || recvType.name === "f32")) {
      const classOp = FLOAT_CLASS_OPS.get(methodName);
      if (classOp !== undefined) {
        if (expr.args.length !== 0) {
          this.error(
            `float method '${methodName}' expects 0 argument(s), found ${expr.args.length}`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "float_class", isMethod: true, floatOp: classOp, argType: recvType });
        return this.ctx.bool;
      }
      if (FLOAT_MATH_OPS.has(methodName)) {
        const mathOp = methodName as FloatMathOp;
        const binary = mathOp === "min" || mathOp === "max" || mathOp === "copysign";
        if (expr.args.length !== (binary ? 1 : 0)) {
          this.error(
            `float method '${methodName}' expects ${binary ? 1 : 0} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        if (binary) {
          const argType = this.checkExpr(expr.args[0]!, recvType);
          this.unify(argType, recvType, expr.args[0]!.span, `float method '${methodName}' argument`);
        }
        this.builtinCalls.set(expr, { kind: "float_math", isMethod: true, floatOp: mathOp, argType: recvType });
        return recvType;
      }
      if (methodName === "toBits" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "float_to_bits", isMethod: true, argType: recvType });
        return recvType.name === "f64" ? this.ctx.i64 : this.ctx.i32;
      }
    }

    // The wide-integer method surface: checked arithmetic stays i32/i64 (its
    // branchless overflow tests read two's-complement signs; the unsigned
    // words' overflow law is the silent wrap, so a u32/u64 receiver carries
    // no checked_* row), while the bit intrinsics below it answer on the
    // unsigned words too — a u32/u64 receiver keeps its own type on both the
    // argument and the answer.
    if (
      recvType.kind === "prim" &&
      (recvType.name === "i32" || recvType.name === "i64" || recvType.name === "u32" || recvType.name === "u64")
    ) {
      if (recvType.name !== "u32" && recvType.name !== "u64" && CHECKED_ARITH_OPS.has(methodName)) {
        if (expr.args.length !== 1) {
          this.error(
            `checked method '${methodName}' expects 1 argument(s), found ${expr.args.length}`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, recvType);
        this.unify(at, recvType, expr.args[0]!.span, `checked method '${methodName}' argument`);
        const optType = this.ctx.getOrCreateOption(recvType);
        this.builtinCalls.set(expr, {
          kind: "checked_arith",
          isMethod: true,
          arithOp: methodName.slice("checked_".length) as CheckedArithOp,
          argType: recvType,
          optionType: optType,
        });
        return optType;
      }
      // The bit intrinsics (INT_BIT_METHODS for the laws): same shape as
      // checked_arith — the receiver's width types the argument AND the
      // result, so a cross-width call is a type error, never a silent
      // widening. Every member is a pure bit computation that cannot fault.
      const bitShape = INT_BIT_METHODS.get(methodName);
      if (bitShape !== undefined) {
        if (expr.args.length !== bitShape.args) {
          this.error(
            `int method '${methodName}' expects ${bitShape.args} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        if (bitShape.args === 1) {
          const at = this.checkExpr(expr.args[0]!, recvType);
          this.unify(at, recvType, expr.args[0]!.span, `int method '${methodName}' argument`);
        }
        this.builtinCalls.set(expr, { kind: "int_bits", isMethod: true, intOp: bitShape.op, argType: recvType });
        return recvType;
      }
    }

    // The SIMD surface (see SimdOp for the laws each name pins). Every method
    // is a compile-to-one-instruction intrinsic over v128 locals; the lane
    // index of an extract/replace must be a compile-time literal 0..3 because
    // the wasm instruction carries it as an immediate.
    if (recvType.kind === "prim" && recvType.name === "v128") {
      const f32Op = F32X4_V128_METHODS.get(methodName);
      const i32Op = f32Op === undefined ? I32X4_V128_METHODS.get(methodName) : undefined;
      const op = f32Op ?? i32Op;
      if (op !== undefined) {
        if (this.simdGateFired(methodName, expr)) return { kind: "error" };
        const lanes: SimdLanes = f32Op !== undefined ? "f32x4" : "i32x4";
        const isExtract = op === "f32x4ExtractLane" || op === "i32x4ExtractLane";
        const isReplace = op === "f32x4ReplaceLane" || op === "i32x4ReplaceLane";
        const binary = !(isExtract || isReplace || op === "f32x4Abs" || op === "f32x4Neg" || op === "f32x4Sqrt");
        const wantArgs = isReplace ? 2 : isExtract ? 1 : binary ? 1 : 0;
        if (expr.args.length !== wantArgs) {
          this.error(
            `SIMD method '${methodName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        let lane: number | undefined = undefined;
        if (binary) {
          const at = this.checkExpr(expr.args[0]!, this.ctx.v128);
          this.unify(at, this.ctx.v128, expr.args[0]!.span, `SIMD method '${methodName}' argument`);
        } else if (isExtract || isReplace) {
          // The lane comes first (it reads as the selector); extract's value
          // argument stays i32/f32 per family.
          lane = laneIndexOf(expr.args[0]!);
          if (lane === undefined) {
            this.error(
              `SIMD method '${methodName}' needs a compile-time lane index literal in 0..3 as its first argument`,
              expr.args[0]!.span,
              "E0206",
            );
          }
          if (isExtract) {
            const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
            this.unify(it, this.ctx.i32, expr.args[0]!.span, "SIMD lane index");
          } else {
            const vt = this.checkExpr(expr.args[1]!, lanes === "f32x4" ? this.ctx.f32 : this.ctx.i32);
            this.unify(vt, lanes === "f32x4" ? this.ctx.f32 : this.ctx.i32, expr.args[1]!.span, "SIMD lane value");
          }
        }
        const call: BuiltinCallInfo = { kind: "simd", isMethod: true, simdOp: op, simdLanes: lanes };
        if ((isExtract || isReplace) && lane !== undefined) call.simdLane = lane;
        this.builtinCalls.set(expr, call);
        return isExtract ? (lanes === "f32x4" ? this.ctx.f32 : this.ctx.i32) : this.ctx.v128;
      }
    }

    // The splats: `(x).f32x4Splat()` on f32, `(x).i32x4Splat()` on i32 — the
    // scalar-to-vector constructors. There are no V128 literals or patterns.
    if (
      recvType.kind === "prim" &&
      (recvType.name === "f32" || recvType.name === "i32") &&
      SIMD_SPLAT_METHODS.has(methodName)
    ) {
      if (this.simdGateFired(methodName, expr)) return { kind: "error" };
      const splat = SIMD_SPLAT_METHODS.get(methodName)!;
      const lanesOfReceiver = recvType.name === "f32" ? "f32x4" : "i32x4";
      if (splat.lanes !== lanesOfReceiver) {
        this.error(
          `SIMD method '${methodName}' is not defined on '${typeName(recvType)}'; the ${lanesOfReceiver} splat is the receiver's own family`,
          expr.span,
          "E0206",
        );
        return { kind: "error" };
      }
      if (expr.args.length !== 0) {
        this.error(
          `SIMD method '${methodName}' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0206",
        );
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      this.builtinCalls.set(expr, { kind: "simd", isMethod: true, simdOp: splat.op, simdLanes: splat.lanes });
      return this.ctx.v128;
    }

    // A `dyn Trait` receiver: dispatch through the trait's method set. The
    // method must be declared by the trait itself; the static signature is
    // the trait's requirement signature (concrete by construction), and the
    // lowering loads the vtable slot and goes through call_indirect.
    if (recvType.kind === "dyn") {
      return this.checkDynMethodCall(expr, callee, recvType);
    }

    // The builtin enums' own method surface: `o.isSome()`, `r.unwrapOr(fb)`,
    // `o.map(f)`, ... — the same vocabulary the two-arm match spelled, at the
    // call sites where a match was the only word. The receiver's def is the
    // interned Option[T] / Result[T, E]; the methods are resolved HERE (the
    // collection methods' path), so user impls cannot shadow them. `show` is
    // not part of that surface — the one name that falls through to the
    // impl path, because printing an Option/Result goes through its Show
    // impl (a user impl, or the compiler-provided printer).
    if (recvType.kind === "enum" && methodName !== "show") {
      const base = recvType.def.genericBase;
      const tArgs = recvType.def.typeArgs;
      if (base === "Option" && tArgs?.length === 1) {
        const handled = this.checkEnumMethodCall(expr, methodName, "Option", recvType, tArgs[0]!, undefined);
        if (handled !== undefined) return handled;
      }
      if (base === "Result" && tArgs?.length === 2) {
        const handled = this.checkEnumMethodCall(expr, methodName, "Result", recvType, tArgs[0]!, tArgs[1]!);
        if (handled !== undefined) return handled;
      }
      // A vocabulary miss falls on: the user impl surface below, then the
      // imported-unit sugar, then the plain no-method error.
    }

    // User-defined impl / trait method
    const tName = typeName(recvType);
    let sig = this.methods.get(tName)?.get(methodName);
    if (
      sig === undefined &&
      (recvType.kind === "struct" || recvType.kind === "enum")
    ) {
      // Methods of generic inherent impls materialize lazily per call site;
      // a generic trait impl method (`impl Shape for Box[T]`) materializes
      // the same way when no inherent method of the name exists.
      sig = this.instantiateGenericMethod(recvType, methodName, callee.fieldSpan);
      if (sig === undefined) {
        sig = this.instantiateGenericTraitMethod(recvType, methodName, callee.fieldSpan);
      }
    }
    if (sig === undefined) {
      // `v.show()` on a type with no user impl materializes the
      // compiler-provided printer on demand (the reachability set a print
      // site belongs to). Only struct/enum shapes carry one; every other
      // receiver stays on the no-method diagnostic below.
      if (
        methodName === "show" &&
        (recvType.kind === "struct" ||
          recvType.kind === "enum" ||
          recvType.kind === "array" ||
          recvType.kind === "map" ||
          recvType.kind === "set" ||
          recvType.kind === "bytes")
      ) {
        sig = this.ensureShowDefault(recvType, callee.fieldSpan);
      }
      // The same reachability law for the json tree: a `.toJson()` call on
      // a convertible shape materializes the compiler-provided impl of the
      // declared ToJson trait on demand. A user impl (or an inherent method
      // of the name) answered above; a shape the impl cannot exist for
      // (a Map/Set member whose order is the table's history, a weak, a
      // function value, a fixed array) is refused with the contract named.
      if (
        methodName === "toJson" &&
        (recvType.kind === "struct" ||
          recvType.kind === "enum" ||
          recvType.kind === "array" ||
          recvType.kind === "bytes")
      ) {
        sig = this.ensureToJsonDefault(recvType, callee.fieldSpan);
        if (sig === undefined) {
          const blocker = this.jsonBlocker(recvType, new Set());
          const prop = blocker !== undefined ? this.toJsonTraitInfo() : undefined;
          if (prop !== undefined) {
            this.error(
              `type '${tName}' has no compiler-provided ToJson impl: ${blocker} — write 'impl ${prop.name} for ${tName}' to spell the tree yourself`,
              callee.fieldSpan,
              "E0206",
            );
            for (const a of expr.args) this.checkExpr(a, undefined);
            return { kind: "error" };
          }
        }
      }
    }
    if (sig === undefined) {
      // A struct field holding a function value is callable through the
      // receiver: `record.handler(5)`.
      if (recvType.kind === "struct") {
        const field = recvType.def.fields.find((f) => f.name === methodName);
        if (field !== undefined && field.type.kind === "fn") {
          return this.checkFnValueCall(expr, field.type);
        }
      }
      // Last surface: an imported unit's free function of the name whose
      // first parameter takes the receiver (`s.contains(n)` as
      // `text.contains(s, n)`). Everything above had its chance; the sugar
      // is what a no-method call falls to, never what it loses to.
      const sugared = this.tryImportedUnitMethodSugar(expr, callee, recvType, tName, expected);
      if (sugared !== undefined) return sugared;
      // The retired unsigned method family gets a pointed refusal, never the
      // bare no-method line: the view the call asks for IS expressible — as
      // the operator on the unsigned word type — and the error names that
      // spelling (u32 for the i32/byte-width words, u64 for the i64 ones).
      if (recvType.kind === "prim" && isIntLike(recvType)) {
        const retired = RETIRED_UNSIGNED_METHODS.get(methodName);
        if (retired !== undefined) {
          this.error(
            `type '${tName}' has no method '${methodName}' — the unsigned method family retired with the unsigned types: ${retired}`,
            callee.fieldSpan,
            "E0206",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
      }
      this.error(
        `type '${tName}' has no method '${methodName}'${this.suggestMethodName(recvType, tName, methodName)}`,
        callee.fieldSpan,
        "E0206",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // Static-dispatch law for type parameters: inside a generic body, a method
    // call on a parameter declared with a bare type parameter (`s: T`) must be
    // provided by one of that parameter's trait bounds. The requirement has to
    // be written on the parameter list, not guessed from one instantiation.
    if (callee.object.kind === "IdentExpr") {
      const recvName = (callee.object as IdentExpr).name;
      const recvLocal = this.lookupLocal(recvName);
      const bounds = recvLocal !== undefined ? this.bareParamBoundsById.get(recvLocal.id) : undefined;
      if (bounds !== undefined) {
        // A mut method is never bound-reachable: trait requirements cannot
        // spell receiver mutability (refused at the trait declaration), so no
        // bound can provide one — the static-dispatch law refuses the call
        // with its own carrier instead of the generic bound-missing message.
        if (sig.mutSelf === true) {
          this.error(
            `mut method '${methodName}' cannot be called on a bare type parameter: a bound cannot require receiver mutability (the static-dispatch law needs the bound to provide the method, and trait requirements cannot spell 'mut self') — bind the value to a 'let mut' and call through it`,
            callee.fieldSpan,
            "E0218",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const satisfied = sig.traitName !== undefined && bounds.traits.includes(sig.traitName);
        if (!satisfied) {
          if (sig.traitName !== undefined) {
            this.error(
              `type parameter '${bounds.typeParam}' has no bound requiring '${methodName}'; add ': ${sig.traitName}'`,
              callee.fieldSpan,
              "E0206",
            );
          } else {
            this.error(
              `type parameter '${bounds.typeParam}' has no bound providing '${methodName}'; a method on a type parameter must come from one of its trait bounds`,
              callee.fieldSpan,
              "E0206",
            );
          }
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
      }
    }

    // A method signature always carries `self` as params[0]; a signature with
    // no parameters at all can only come from a recovery-parsed declaration
    // (e.g. `fn area}self)`), so treat it as "expects nothing" rather than
    // letting -1 drive the loop bounds below.
    const expectedArgCount = Math.max(0, sig.params.length - 1);
    // Trailing defaults, the same call-site law a plain call lives by: the
    // omitted slots take fresh clones of the method declaration's default
    // expressions (the receiver already lowered as argument 0 — a default
    // never rides `self`), checked here as the call's own arguments and
    // recorded for the lowerer. Inherent methods only: trait requirements
    // and trait impls refuse defaults, so a bound call or a dyn receiver
    // never reads one.
    const methodDecl = this.fnDecls.get(sig.name);
    const methodRequired =
      methodDecl !== undefined && methodDecl.params.length === sig.params.length
        ? Math.max(0, Checker.requiredArgCount(methodDecl.params) - 1)
        : expectedArgCount;
    if (expr.args.length < methodRequired || expr.args.length > expectedArgCount) {
      this.error(
        sig.params.length === 0
          ? `method '${tName}.${methodName}' must take 'self' (its declaration carries no parameters)`
          : this.methodArityMessage(tName, methodName, sig, expectedArgCount, expr.args.length),
        expr.span,
        "E0206",
      );
    }
    const methodFillable =
      methodDecl !== undefined &&
      methodDecl.params.length === sig.params.length &&
      expr.args.length < expectedArgCount &&
      expr.args.length >= methodRequired;
    let methodFills: Expr[] | undefined;
    if (methodFillable) {
      methodFills = methodDecl.params
        .slice(expr.args.length + 1)
        .map((p) => deepCloneAst(p.defaultValue!));
      this.defaultArgs.set(expr, methodFills);
    }
    const allArgs = methodFills !== undefined ? [...expr.args, ...methodFills] : expr.args;
    const count = Math.min(allArgs.length, expectedArgCount);
    for (let i = 0; i < count; i++) {
      const param = sig.params[i + 1]!;
      const argType = this.checkExpr(allArgs[i]!, param.type);
      this.unify(argType, param.type, allArgs[i]!.span, `argument ${i + 1} of '${methodName}'`, allArgs[i]!);
    }
    for (let i = count; i < allArgs.length; i++) {
      this.checkExpr(allArgs[i]!, undefined);
    }

    // The mut call's place law: the receiver must be a mutable place — a
    // `let mut` binding or a field chain over one — because the callee writes
    // through the caller's object. Every other shape is refused with its own
    // carrier (E0217), and the mut-ness is recorded only when the place
    // holds, so the lowerer never borrows a receiver the checker refused.
    if (sig.mutSelf === true) {
      const placeError = this.mutReceiverPlaceError(callee.object, methodName);
      if (placeError !== undefined) {
        this.error(placeError, callee.fieldSpan, "E0218");
        return sig.returnType;
      }
      this.mutMethodCalls.add(expr);
    }
    this.methodCalls.set(expr, sig.name);
    // The caller's half of the phase-2 slice-return law: the receiver is
    // argument 0 (parameter 0 is always `self`), so the owner law reads it
    // exactly like a plain call's arguments.
    this.recordSliceCallResult(expr, sig, [callee.object, ...allArgs]);
    return sig.returnType;
  }

  /**
   * The method call's arity message. A method with trailing defaults accepts
   * a range of argument counts, so the message names the range and the
   * omission law instead of one expected count.
   */
  private methodArityMessage(
    tName: string,
    methodName: string,
    sig: FnSignature,
    expectedArgCount: number,
    found: number,
  ): string {
    const decl = this.fnDecls.get(sig.name);
    const firstDefault =
      decl !== undefined && decl.params.length === sig.params.length
        ? decl.params.findIndex((p) => p.defaultValue !== undefined)
        : -1;
    if (firstDefault <= 0) {
      return `method '${tName}.${methodName}' expects ${expectedArgCount} argument(s), found ${found}`;
    }
    return `method '${tName}.${methodName}' expects between ${firstDefault - 1} and ${expectedArgCount} argument(s), found ${found} — the trailing parameters with '= expr' defaults may be omitted`;
  }

  /**
   * Method-call sugar over imported units: a call `recv.name(args)` the
   * receiver's own surface cannot answer resolves to an imported unit's free
   * function `name` whose first parameter takes the receiver —
   * `import "std/text"; s.contains(needle)` calls `text.contains(s,
   * needle)`. std is an ordinary dependency (`import "std/text";` routes
   * like any import), so every imported unit participates — there is no
   * `std/*` special case — and a root-file free fn never does (its bare name
   * is not reachable qualified, and a same-named root fn must never give a
   * receiver's dot-call a surprise meaning).
   *
   * Selection over the candidates:
   * - exactly one candidate takes the receiver plus the written arguments
   *   (its first parameter accepts the receiver under the same
   *   argument-acceptance law the overload machinery uses — equality, or a
   *   literal form that re-infers under the parameter): the call site is
   *   rewritten into the plain qualified call — the callee becomes the unit
   *   fn's mangled name and the receiver joins the argument list as argument
   *   1 — and the ordinary call machinery checks it. Plain, overload-set and
   *   generic calls all resolve through their existing paths, so literal
   *   adaptation, light-closure inference and per-instantiation bound
   *   re-checking are the qualified call's own; the sugar never forks that
   *   machinery.
   * - several candidates take the receiver: E0205 naming every candidate's
   *   signature — the qualified spelling is the disambiguator.
   * - the name exists on some imported unit but nothing took the receiver
   *   (the receiver's shape refuses it, or the receiver is not one the sugar
   *   replays safely — see `replaySafeReceiver`): the no-method error keeps
   *   its wording and carries the hint naming the qualified call.
   * - no imported unit offers the name: undefined — the caller's plain
   *   no-method error stands unchanged.
   *
   * Returns the call's type when the site was resolved (or an error type
   * after a sugar diagnostic); undefined sends the caller to its own
   * no-method diagnostic.
   */
  private tryImportedUnitMethodSugar(
    expr: CallExpr,
    callee: FieldExpr,
    recvType: RhoType,
    tName: string,
    expected: RhoType | undefined,
  ): RhoType | undefined {
    const methodName = callee.field;
    // Imported-unit free functions of the name. A module's top-level names
    // reach the checker mangled (`unit.name`); the root file's stay bare,
    // so the `.` gate is the imported-unit law. The tables' other keys
    // never collide with it: generic instances (`unit.map__i32__...`),
    // impl methods (`Type__name`) and From bridges spell a `__`-suffixed
    // form, and any type spelling after a later `.` ends in brackets —
    // neither can equal a bare method name.
    const candidates: SugarCandidate[] = [];
    for (const [key, sig] of this.functions) {
      // An overload set's FIRST member keeps the set's plain name in this
      // table; the set entry below is that name's one candidate (member
      // choice is the set resolution's own law), so the plain arm skips it.
      if (
        !this.overloadSets.has(key) &&
        key.includes(".") &&
        key.slice(key.lastIndexOf(".") + 1) === methodName
      ) {
        candidates.push({ spelling: key, plain: sig });
      }
    }
    for (const [key, decl] of this.genericFns) {
      if (key.includes(".") && key.slice(key.lastIndexOf(".") + 1) === methodName) {
        candidates.push({ spelling: key, generic: decl });
      }
    }
    for (const [key, set] of this.overloadSets) {
      if (key.includes(".") && key.slice(key.lastIndexOf(".") + 1) === methodName) {
        candidates.push({ spelling: key, set });
      }
    }
    if (candidates.length === 0) return undefined;

    // Participation. The receiver was checked once above; the delegated
    // call checks it again as argument 1, which must replay it exactly —
    // the replay-safe shapes only (the winner's first parameter is the type
    // the first check concluded, so every expectation-driven choice replays
    // identically; the per-node records are identity-keyed and idempotent).
    const arity = expr.args.length + 1;
    const sigAccepts = (sig: FnSignature): boolean =>
      sig.params.length === arity && this.overloadArgAccepts(callee.object, recvType, sig.params[0]!.type);
    const participating = this.replaySafeReceiver(callee.object)
      ? candidates.filter((c) =>
          c.plain !== undefined
            ? sigAccepts(c.plain)
            : c.set !== undefined
              ? c.set.members.some((m) => sigAccepts(m.sig))
              : this.genericFirstParamMayAccept(c.generic!, recvType, arity),
        )
      : [];

    if (participating.length === 1) {
      const win = participating[0]!;
      // The rewrite is the whole story downstream: the IR, the RC pass and
      // the emitter see the plain qualified call every hand-written one is.
      expr.callee = { kind: "IdentExpr", name: win.spelling, span: callee.fieldSpan };
      expr.args = [callee.object, ...expr.args];
      return this.checkCallExpr(expr, expected);
    }

    if (participating.length > 1) {
      const spellings = participating.map((c) => sugarCandidateSpelling(c)).join(" and ");
      this.error(
        `call to '${methodName}' is ambiguous between ${spellings}; the receiver's type has no method of the name and several imported units provide it — call one qualified: '${participating[0]!.spelling}(...)'`,
        callee.fieldSpan,
        "E0205",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // The name lives on an imported unit but nothing took the receiver.
    // The no-method error keeps its wording and gains the qualified-call
    // hint — the fix the boundary implies (the qualified call reports the
    // real argument mismatch itself when one exists).
    const list = candidates.map((c) => `'${c.spelling}'`).join(", ");
    const recvSpelling = this.fieldPathSpelling(callee.object);
    const first = candidates[0]!.spelling;
    this.error(
      `type '${tName}' has no method '${methodName}' — ${list} ${
        candidates.length === 1 ? "is a free function of an imported unit" : "are free functions of imported units"
      }; call it qualified with the receiver first: '${first}(${recvSpelling}, ...)'`,
      callee.fieldSpan,
      "E0206",
    );
    for (const a of expr.args) this.checkExpr(a, undefined);
    return { kind: "error" };
  }

  /**
   * Whether a generic unit fn can take the receiver as its first argument:
   * the arity must fit, and the first parameter must accept the type. The
   * acceptance probe runs the machinery's own binding rule — one
   * `inferFromArg` descent into a fresh bindings map — with any mismatch
   * report withdrawn: selection decides, it does not diagnose. The
   * delegated call re-runs the same descent with reporting, so the probe
   * cannot accept what the call would refuse. A first parameter the probe
   * cannot settle against the receiver (a fn-of-the-parameters shape, say)
   * leaves the candidate in, and the call's own inference — or its E0207 —
   * answers honestly.
   */
  private genericFirstParamMayAccept(decl: FnDecl, recvType: RhoType, arity: number): boolean {
    if (decl.params.length !== arity) return false;
    const te = decl.params[0]!.type;
    if (te === undefined) return false;
    const names = decl.typeParams ?? [];
    if (!typeExprMentionsAny(te, names)) {
      const concrete = this.resolveTypeExpr(te);
      return concrete.kind !== "error" && typesEqual(concrete, recvType);
    }
    const before = this.diagnostics.length;
    const bindings = new Map<string, RhoType | undefined>(names.map((p) => [p, undefined]));
    this.inferFromArg(te, recvType, bindings, te.span, `receiver of '${decl.name}'`);
    const clean = this.diagnostics.length === before;
    this.diagnostics.length = before;
    return clean;
  }

  /**
   * Whether checking `recv` a second time replays it exactly: the shapes a
   * sugar receiver may take. Sugar resolution checks the receiver once for
   * selection (in `checkMethodCallExpr`) and the delegated call checks it
   * again as argument 1; the machinery's per-node records are identity-keyed
   * and idempotent on replay (`typeOf`, the call maps, capture recording —
   * `recordInto` dedups by binding), and the winner's first parameter is the
   * type the first check concluded, so every expectation-driven choice
   * replays identically. The replay hazards are the nodes whose check
   * MUTATES state it then reports against: a slice view's creation moves its
   * source binding (a replay would report the move against the sugar call's
   * own receiver), a method-value field read moves its receiver, `?` carries
   * early-return state, and the statement-shaped nodes (blocks, if/match,
   * struct literals) keep their effects out of the sugar by the same
   * conservatism. A call RESULT still sugars — its replay is the argument
   * checks' own idempotent replay — including when an argument is a closure
   * literal whose own check added no error (the closure's replay re-records
   * its captures; see the `ClosureExpr` case) — while a slice creation does
   * not (spell the qualified call; the hint names it).
   */
  private replaySafeReceiver(recv: Expr): boolean {
    switch (recv.kind) {
      case "IdentExpr":
      case "PathExpr":
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
      case "StringLitExpr":
      case "UnitLitExpr":
        return true;
      case "FieldExpr":
        // A field read is pure; a METHOD VALUE read moved its receiver at
        // the first check and would report the move on the replay.
        return !this.methodValues.has(recv) && this.replaySafeReceiver(recv.object);
      case "IndexExpr":
        return this.replaySafeReceiver(recv.object) && this.replaySafeReceiver(recv.index);
      case "UnaryExpr":
        return this.replaySafeReceiver(recv.operand);
      case "BinaryExpr":
        return this.replaySafeReceiver(recv.left) && this.replaySafeReceiver(recv.right);
      case "CastExpr":
        return this.replaySafeReceiver(recv.expr);
      case "ClosureExpr":
        // A closure argument (light or typed) re-checks idempotently when its
        // own check added no ERROR — errors push unconditionally and a replay
        // would fire any of them a second time. Warnings never block the
        // replay: every warning a body can emit is one-per-site (the naming
        // and deprecation lints keyed their sites all along; the
        // discarded-if-value and unreachable-arm lints key theirs the same
        // way), so a body whose only mark is a style lint replays silently.
        // The other replay hazard, a capture MOVE of an outer binding, is
        // attributed to the closure itself (`LocalVar.movedBy`), so the
        // replayed capture takes the same-check path: no second error, and
        // the capture re-records into the replay's environment instead of
        // wiping the site's capture list. A dirty check keeps the qualified
        // spelling; the hint names it.
        {
          const site = this.closureSites.get(recv);
          return site !== undefined && site.errorDelta === 0;
        }
      case "InterpStringExpr":
        return recv.parts.every((p) => p.kind !== "expr" || this.replaySafeReceiver(p.expr));
      case "TupleExpr":
        return recv.elems.every((e) => this.replaySafeReceiver(e));
      case "ArrayLitExpr":
      case "SetLitExpr":
        return recv.elems.every((e) => this.replaySafeReceiver(e));
      case "MapLitExpr":
        return recv.entries.every(
          (e) => this.replaySafeReceiver(e.key) && this.replaySafeReceiver(e.value),
        );
      case "CallExpr":
        return this.replaySafeReceiver(recv.callee) && recv.args.every((a) => this.replaySafeReceiver(a));
      default:
        // SliceExpr, TryExpr, BlockExpr, IfExpr, MatchExpr,
        // StructLitExpr, ErrorExpr.
        return false;
    }
  }

  /**
   * The mut call's receiver check. The supported shapes are a mutable root
   * binding and a chain of field steps over one; everything else classifies
   * into one of the design's refusal carriers. Returns the diagnostic text,
   * or undefined when the receiver is a legal mut place. Shapes whose own
   * error already fired at the receiver read (`moved`, unassigned deferred
   * bindings) return undefined so the site keeps its one diagnostic.
   */
  private mutReceiverPlaceError(recv: Expr, methodName: string): string | undefined {
    // Classify the whole receiver expression's shape before looking at any
    // binding: the walk stops at the first non-field step.
    let object: Expr = recv;
    let steps = 0;
    while (object.kind === "FieldExpr") {
      object = (object as FieldExpr).object;
      steps++;
    }
    const tempMessage = (what: string): string =>
      `receiver of a mut call must be a mutable place: ${what} is a fresh value whose only reference dies at the end of the statement, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>; c.${methodName}();'`;
    const stepMessage = (what: string): string =>
      `receiver path of a mut call cannot go through a call or index step: ${what} hands the method a fresh owned copy, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.${methodName}();'); the write lands in the object the collection still references`;

    if (object.kind === "IdentExpr") {
      const name = (object as IdentExpr).name;
      const local = this.lookupLocal(name);
      if (local === undefined) return undefined; // a type sugar or an already-reported name
      if (local.moved) return undefined; // E0208 fired at the receiver read
      if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0203 fired at the read
      if (!local.mutable) {
        return `receiver of a mut call must be a mutable place: '${name}' is immutable, and the method writes through the caller's object — change its declaration to 'let mut ${name}'`;
      }
      return undefined;
    }
    if (object.kind === "CallExpr") {
      const call = object as CallExpr;
      // `arr.get(0).grow()` — a method-call STEP (a builtin method read) is
      // the element-read carrier; `make().grow()` — a plain call result — is
      // the temporary carrier. Both refuse; the wording names each one.
      if (steps > 0 || call.callee.kind === "FieldExpr") {
        return stepMessage(`a receiver read through a method call`);
      }
      return tempMessage("a call result");
    }
    if (object.kind === "IndexExpr") {
      return stepMessage(`an element read ('a[i]')`);
    }
    return tempMessage("the receiver expression");
  }

  /**
   * The one mutability law's receiver check for builtin mutators: the write
   * goes through the binding, so the receiver's ROOT binding decides — a
   * `let` root refuses with the mut-self voice naming the method, a root
   * that is not a binding refuses as the lost-write temporary. Field and
   * index steps descend to the root (a builtin mutator takes the receiver
   * by value and writes through the shared object, so `grid[i].push(v)` is
   * a real write wherever the object lives — unlike the borrowed mut-self
   * receiver, which cannot ride an index step at all); shapes whose own
   * error already fired at the receiver read (`moved`, unassigned deferred
   * bindings) return undefined so the site keeps its one diagnostic.
   */
  private mutatorReceiverError(recv: Expr, methodName: string): string | undefined {
    let object: Expr = recv;
    while (object.kind === "FieldExpr" || object.kind === "IndexExpr") {
      object =
        object.kind === "FieldExpr"
          ? (object as FieldExpr).object
          : (object as IndexExpr).object;
    }
    if (object.kind !== "IdentExpr") {
      return `receiver of a mut call must be a mutable place: the receiver is a fresh value whose only reference dies at the end of the statement, so '${methodName}' would write into a value nobody observes — bind it first: 'let mut c = <receiver>; c.${methodName}(...);'`;
    }
    const name = (object as IdentExpr).name;
    const local = this.lookupLocal(name);
    if (local === undefined) return undefined; // a type sugar or an already-reported name
    if (local.moved) return undefined; // E0208 fired at the receiver read
    if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0203 fired at the read
    if (!local.mutable) {
      return `receiver of a mut call must be a mutable place: '${name}' is immutable, and '${methodName}' writes through the caller's object — ${this.mutableBindingHint(name, local)}`;
    }
    return undefined;
  }

  /**
   * The fix clause for an immutable root binding, by binding kind: a `let`
   * changes its own declaration, a parameter declares `mut` on the header,
   * a `for` variable declares the loop binding `for mut`. The same voice
   * `immutableAssignHint` speaks for the whole-binding assignment law.
   */
  private mutableBindingHint(name: string, local: LocalVar): string {
    if (local.letStmt !== undefined) return `change its declaration to 'let mut ${name}'`;
    if (local.isParameter === true) return `declare the parameter 'mut ${name}: ...' keeping its type`;
    return `declare the loop binding 'for mut ${name}'`;
  }

  /**
   * A method call on a `dyn Trait` receiver. The method must be part of the
   * trait's declared method set; arguments are checked against the trait's
   * requirement signature. Every `dyn Trait` type passed `resolveDynType`'s
   * object-safety guard (`canBeTraitObject`), so the signatures here are
   * concrete by construction — declarations cannot declare type parameters,
   * and a signature naming `Self` can never intern a DynType. The receiver
   * is consumed by the call exactly like a monomorphized method call's
   * receiver.
   */
  private checkDynMethodCall(expr: CallExpr, callee: FieldExpr, recvType: DynType): RhoType {
    const traitDecl = this.traits.get(recvType.traitName);
    if (traitDecl === undefined) {
      this.error(`unknown trait '${recvType.traitName}'`, callee.fieldSpan, "E0206");
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const methodIndex = traitDecl.methods.findIndex((m) => m.name === callee.field);
    const req = traitDecl.methods[methodIndex];
    if (req === undefined) {
      this.error(
        `trait '${recvType.traitName}' has no method '${callee.field}'`,
        callee.fieldSpan,
        "E0206",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    // Same recovery law as the static path above: a parameter-less
    // requirement signature means a recovery-parsed declaration, not a real
    // -1 argument expectation.
    const expectedArgCount = Math.max(0, req.params.length - 1);
    if (expr.args.length !== expectedArgCount) {
      this.error(
        req.params.length === 0
          ? `method '${recvType.traitName}.${req.name}' must take 'self' (its declaration carries no parameters)`
          : `method '${recvType.traitName}.${req.name}' expects ${expectedArgCount} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0206",
      );
    }
    const paramTypes: RhoType[] = [];
    const count = Math.min(expr.args.length, expectedArgCount);
    for (let i = 0; i < count; i++) {
      const paramType = this.resolveTypeExpr(req.params[i + 1]!.type);
      paramTypes.push(paramType);
      const argType = this.checkExpr(expr.args[i]!, paramType);
      this.unify(argType, paramType, expr.args[i]!.span, `argument ${i + 1} of '${req.name}'`, expr.args[i]!);
    }
    for (let i = count; i < expr.args.length; i++) {
      this.checkExpr(expr.args[i]!, undefined);
    }
    const returnType = req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit;
    this.dynMethodCalls.set(expr, {
      traitName: recvType.traitName,
      methodIndex,
      paramTypes,
      returnType,
    });
    return returnType;
  }

  /**
   * One builtin method on an `Option[T]` / `Result[T, E]` receiver, resolved
   * on the same path the collection methods ride. The laws:
   * - `isSome`/`isNone`/`isOk`/`isErr` read the variant tag and answer bool;
   *   the receiver keeps its value.
   * - `unwrapOr(fallback)` answers the payload on the carrying variant and
   *   the fallback on the other — the fallback is checked against the
   *   payload's type, so a mismatch is a plain type error at the argument.
   * - `unwrap()` (Option only) answers the Some payload or traps: None ends
   *   the run with the kind-8 record — the fixed pool message "unwrap on
   *   None" and the call site as the reported position. The trapping law is
   *   the assert family's, not unwrapOr's: no Default exists for a heap
   *   payload, so the absent arm has nothing honest to answer and stops the
   *   program instead.
   * - `map(f)` / `mapErr(f)` / `andThen(f)` take ONE function value (a
   *   closure or a first-class fn) whose parameter is the payload (or, for
   *   mapErr, the error) type; the answer is the same enum shape over the
   *   function's return. andThen's return is itself the same builtin enum,
   *   so the function's return pins the answer's type exactly.
   * `unwrapOrDefault` is deliberately absent: rho has no `Default` law for
   * heap payloads (no null a heap slot may legally hold), so an honest
   * default does not exist for every T.
   *
   * Returns undefined for a vocabulary miss — `methodName` is none of the
   * builtin enum methods — so the caller's surfaces continue (user impl
   * methods, the imported-unit sugar, the plain no-method error). Every
   * diagnostic inside this function answers for itself and returns an error
   * type.
   */
  private checkEnumMethodCall(
    expr: CallExpr,
    methodName: string,
    base: "Option" | "Result",
    recvEnum: EnumType,
    payloadType: RhoType,
    errType: RhoType | undefined,
  ): RhoType | undefined {
    const argError = (): { kind: "error" } => {
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    };
    const fieldSpan = expr.callee.kind === "FieldExpr" ? (expr.callee as FieldExpr).fieldSpan : expr.span;
    // Normalize the names that mean the same law on both enums.
    const presentTest = methodName === "isSome" || methodName === "isOk";
    const absentTest = methodName === "isNone" || methodName === "isErr";
    if (presentTest || absentTest) {
      if (expr.args.length !== 0) {
        this.error(
          `method '${methodName}' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0206",
        );
        return argError();
      }
      this.builtinCalls.set(expr, {
        kind: "enum_method",
        isMethod: true,
        enumMethod: presentTest ? "isPresent" : "isAbsent",
      });
      return this.ctx.bool;
    }
    if (methodName === "unwrapOr") {
      if (expr.args.length !== 1) {
        this.error(
          `method 'unwrapOr' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0206",
        );
        return argError();
      }
      const ft = this.checkExpr(expr.args[0]!, payloadType);
      this.unify(ft, payloadType, expr.args[0]!.span, `unwrapOr fallback (${base} payload)`, expr.args[0]!);
      this.builtinCalls.set(expr, { kind: "enum_method", isMethod: true, enumMethod: "unwrapOr" });
      return payloadType;
    }
    if (methodName === "unwrap") {
      // Option's trapping unwrap: Some(v) answers v, None traps with the
      // kind-8 record (the assertion family's shape — fixed pool message
      // "unwrap on None", the call site as the reported position). Method
      // form only — there is no bare fn overload — and Result has no unwrap:
      // its Err payload is arbitrary, so the trap could not name what it
      // abandons; unwrapOr/mapErr/isErr are Result's vocabulary.
      if (base !== "Option") {
        this.error(`type '${typeName(recvEnum)}' has no method 'unwrap'`, fieldSpan, "E0206");
        return argError();
      }
      if (expr.args.length !== 0) {
        this.error(
          `method 'unwrap' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0206",
        );
        return argError();
      }
      this.builtinCalls.set(expr, { kind: "enum_method", isMethod: true, enumMethod: "unwrap" });
      return payloadType;
    }
    if (methodName === "map" || methodName === "mapErr") {
      const isMapErr = methodName === "mapErr";
      if (isMapErr && base === "Option") {
        this.error(`type '${typeName(recvEnum)}' has no method 'mapErr'`, fieldSpan, "E0206");
        return argError();
      }
      if (expr.args.length !== 1) {
        this.error(
          `method '${methodName}' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0206",
        );
        return argError();
      }
      const fromType = isMapErr ? errType! : payloadType;
      const ft = this.checkExpr(expr.args[0]!, this.lightClosureFnExpected(expr.args[0]!, [fromType]));
      if (ft.kind === "error") {
        // The function argument already reported (an error answer always
        // rides a diagnostic on the tape); the shape complaints below would
        // only re-report it against '<error>'.
        return { kind: "error" };
      }
      if (ft.kind !== "fn") {
        this.error(
          `method '${methodName}' takes a function '${typeName(fromType)} -> R' (a closure or a first-class fn), found '${typeName(ft)}'`,
          expr.args[0]!.span,
          "E0206",
        );
        return { kind: "error" };
      }
      if (ft.params.length !== 1) {
        this.error(
          `method '${methodName}' takes a one-parameter function, found ${ft.params.length} parameter(s)`,
          expr.args[0]!.span,
          "E0206",
        );
        return { kind: "error" };
      }
      this.unify(ft.params[0]!, fromType, expr.args[0]!.span, `${methodName}'s function parameter`);
      if (ft.ret.kind === "error") {
        // The function argument already reported its own error (an untyped
        // closure body that refused); the answer enum has no payload type to
        // name, so stop the call here without a second diagnosis.
        return { kind: "error" };
      }
      const resType = isMapErr
        ? this.ctx.getOrCreateResult(payloadType, ft.ret)
        : base === "Option"
          ? this.ctx.getOrCreateOption(ft.ret)
          : this.ctx.getOrCreateResult(ft.ret, errType!);
      this.builtinCalls.set(expr, {
        kind: "enum_method",
        isMethod: true,
        enumMethod: isMapErr ? "mapErr" : "map",
        enumFnType: ft,
        enumResultType: resType,
      });
      return resType;
    }
    if (methodName === "andThen") {
      if (expr.args.length !== 1) {
        this.error(
          `method 'andThen' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0206",
        );
        return argError();
      }
      const ft = this.checkExpr(expr.args[0]!, this.lightClosureFnExpected(expr.args[0]!, [payloadType]));
      const wantRet = `${base}[U${base === "Result" ? ", E" : ""}]`;
      if (ft.kind === "error") {
        // The function argument already reported; stop without a re-report.
        return { kind: "error" };
      }
      if (ft.kind !== "fn" || ft.params.length !== 1) {
        this.error(
          `method 'andThen' takes a one-parameter function '${typeName(payloadType)} -> ${wantRet}', found '${typeName(ft)}'`,
          expr.args[0]!.span,
          "E0206",
        );
        return { kind: "error" };
      }
      this.unify(ft.params[0]!, payloadType, expr.args[0]!.span, "andThen's function parameter");
      if (ft.ret.kind === "error") {
        // The function argument already reported its own error; the answer
        // enum shape has no payload to name, so stop without a second one.
        return { kind: "error" };
      }
      if (
        ft.ret.kind !== "enum" ||
        ft.ret.def.genericBase !== base ||
        ft.ret.def.typeArgs?.length !== (base === "Option" ? 1 : 2)
      ) {
        this.error(
          `method 'andThen' takes a function returning ${wantRet}, found a function returning '${typeName(ft.ret)}'`,
          expr.args[0]!.span,
          "E0206",
        );
        return { kind: "error" };
      }
      this.builtinCalls.set(expr, {
        kind: "enum_method",
        isMethod: true,
        enumMethod: "andThen",
        enumFnType: ft,
        enumResultType: ft.ret,
      });
      return ft.ret;
    }
    // Vocabulary miss: not one of the builtin enum methods. Undefined sends
    // the caller on — the user impl surface, then the imported-unit sugar,
    // then the plain no-method error — the same order every other receiver
    // type walks, so a name an imported unit takes the receiver for still
    // resolves on an Option/Result.
    return undefined;
  }

  /**
   * The sharing law behind `Array.new(count, fill)` and the `[v; N]` repeat
   * literal: `fill` evaluates ONCE and every slot holds THAT value, so its
   * type must be value-semantic or immutable. Scalars, `byte`, `char`,
   * `bool`, `string`, tuples and enums pass (a string, an enum object or a
   * tuple is shared, and none exposes a way to mutate it in place — tuple
   * fields are immutable, "bind a new tuple instead"). Mutable reference
   * types — struct, `Array`, `Map`, `Set`, `Bytes`, `dyn` — are refused with
   * the tabulate spelling named as the fix: every slot would alias one
   * object. A fn value never reaches this law: a fn-typed second argument IS
   * the tabulate overload (called per index), so there is no fn fill to
   * refuse.
   */
  private refuseMutableFillValue(t: RhoType, span: Span): boolean {
    const mutableRef =
      (t.kind === "struct" && t.def.value !== true && t.def.isTuple !== true) ||
      t.kind === "array" ||
      t.kind === "map" ||
      t.kind === "set" ||
      t.kind === "bytes" ||
      t.kind === "dyn";
    if (!mutableRef) return true;
    this.error(
      `'${typeName(t)}' is a mutable reference type: every slot would alias one object; build the elements with Array.new(n, fn(i) => …)`,
      span,
      "E0214",
    );
    return false;
  }

  /**
   * The element laws a derived element type must pass before an array of it
   * can exist — the ordinary collection-element family (V128's heap-value
   * refusal, then the value-struct E0214 carrier). Returns the element type
   * unchanged when legal, the error type when refused (the diagnostic is
   * already on the tape).
   */
  private checkArrayElemLaws(elem: RhoType, span: Span): RhoType {
    if (!this.refuseHeapValue(elem, span, `array of '${typeName(elem)}' elements`)) {
      return { kind: "error" };
    }
    if (!this.refuseGroupArrayElem(elem, span, `array of '${typeName(elem)}' elements`)) {
      return { kind: "error" };
    }
    return elem;
  }

  /**
   * The two-argument constructor forms `Array.new(count, fill)` and
   * `Array.new(count, fn(i) => …)`. `count` unifies with i32 in both. The
   * second argument's shape picks the overload: a closure expression (either
   * spelling) or any fn-typed value is the TABULATE overload — the function
   * is called once per index `0..count`, so each slot is a fresh value and
   * the element type is the function's return; anything else is the FILL
   * overload — the value evaluates once and every slot holds it, so the
   * value's type must pass `refuseMutableFillValue` and the ordinary
   * collection-element laws. With an expected element type (the context's
   * `Array[T]`) the fill checks against it; without one the fill's own type
   * decides (the same inference the array literal's first element carries).
   * The answer names the overload so the lowerer emits the matching shape.
   */
  private checkArrayNewFilled(
    expr: CallExpr,
    countArg: Expr,
    fillArg: Expr,
    elemExpected: RhoType | undefined,
  ): { elem: RhoType; tabulate: boolean } | undefined {
    const countType = this.checkExpr(countArg, this.ctx.i32);
    this.unify(countType, this.ctx.i32, countArg.span, "Array.new count", countArg);
    // A closure argument is the tabulate spelling by shape; a fn-typed value
    // (a local holding a closure or a first-class fn) tabulates the same way,
    // so both overloads share the "call it per index" reading and no fill of
    // function values exists to alias.
    if (fillArg.kind === "ClosureExpr") {
      const expected =
        fillArg.light !== undefined
          ? this.lightClosureFnExpected(fillArg, [this.ctx.i32])
          : undefined;
      const ft = this.checkExpr(fillArg, expected);
      if (ft.kind === "error") return undefined;
      if (ft.kind !== "fn") {
        this.error(
          `Array.new's closure form takes a one-parameter function '(i32) -> T', found '${typeName(ft)}'`,
          fillArg.span,
          "E0205",
        );
        return undefined;
      }
      if (ft.params.length !== 1) {
        this.error(
          `Array.new's tabulate form takes a one-parameter function '(i32) -> T', found ${ft.params.length} parameter(s)`,
          fillArg.span,
          "E0205",
        );
        return undefined;
      }
      this.unify(ft.params[0]!, this.ctx.i32, fillArg.span, "Array.new closure index");
      if (ft.ret.kind === "error") return undefined;
      const elem = this.checkArrayElemLaws(ft.ret, fillArg.span);
      if (elem.kind === "error") return undefined;
      this.builtinCalls.set(expr, { kind: "array_new_tabulate", isMethod: false, typeArgs: [elem] });
      return { elem, tabulate: true };
    }
    const fillType = this.checkExpr(fillArg, elemExpected);
    if (fillType.kind === "error") return undefined;
    if (fillType.kind === "fn") {
      // A fn-typed non-closure (a local, a parameter) tabulates like the
      // closure spelling: the expected element, when written, pins the
      // return; otherwise the fn's own return decides.
      if (fillType.params.length !== 1) {
        this.error(
          `Array.new's tabulate form takes a one-parameter function '(i32) -> T', found ${fillType.params.length} parameter(s)`,
          fillArg.span,
          "E0205",
        );
        return undefined;
      }
      this.unify(fillType.params[0]!, this.ctx.i32, fillArg.span, "Array.new closure index");
      if (elemExpected !== undefined) {
        this.unify(fillType.ret, elemExpected, fillArg.span, "Array.new tabulate element");
      }
      if (fillType.ret.kind === "error") return undefined;
      const elem = this.checkArrayElemLaws(fillType.ret, fillArg.span);
      if (elem.kind === "error") return undefined;
      this.builtinCalls.set(expr, { kind: "array_new_tabulate", isMethod: false, typeArgs: [elem] });
      return { elem, tabulate: true };
    }
    const elem = elemExpected ?? fillType;
    if (elemExpected !== undefined) {
      this.unify(fillType, elemExpected, fillArg.span, "Array.new fill");
    }
    const lawful = this.checkArrayElemLaws(elem, fillArg.span);
    if (lawful.kind === "error") return undefined;
    if (!this.refuseMutableFillValue(fillType, fillArg.span)) return undefined;
    this.builtinCalls.set(expr, { kind: "array_new_fill", isMethod: false, typeArgs: [lawful] });
    return { elem: lawful, tabulate: false };
  }

  /**
   * The `Type.new()` constructor sugar on the builtin collection type names
   * and the weak-reference constructor `Weak.new(v)`. Returns the checked
   * type and registers the lowering exactly as the bare builtin spelling
   * does, or undefined when the receiver is not a builtin type name (the
   * ordinary method-call path reports it).
   */
  private tryCheckConstructorSugar(
    expr: CallExpr,
    typeName: string,
    expected: RhoType | undefined,
  ): RhoType | undefined {
    // Explicit type arguments pin the instantiation: `Map.new[K, V]()` names
    // its key and value types at the site, so the expected type no longer
    // arbitrates and the i32 defaults never apply. The list resolves through
    // the ordinary type resolver (a synthesized `Map[K, V]` type expression),
    // so every placement law and voice it carries — heap-value slots,
    // hashable keys, value-struct elements — applies unchanged. `Bytes` and
    // `Weak` take no type arguments (Bytes is not generic; Weak's T follows
    // the argument's type); any other receiver is no sugar at all and falls
    // through to the method path.
    if (expr.typeArgs !== undefined) {
      const argsSpan = this.typeArgsSpan(expr);
      if (typeName === "Bytes" || typeName === "Weak") {
        this.error(`type '${typeName}' takes no type arguments`, argsSpan, "E0220");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      if (typeName !== "Array" && typeName !== "Map" && typeName !== "Set") {
        return undefined;
      }
      const pinned = this.resolveTypeExpr({
        kind: "NamedType",
        name: typeName,
        typeArgs: expr.typeArgs,
        span: argsSpan,
      });
      if (pinned.kind === "error") {
        for (const a of expr.args) this.checkExpr(a, undefined);
        return pinned;
      }
      // Array's two-argument forms ride the explicit-type-args spelling too:
      // `Array.new[T](count, fill)` / `Array.new[T](count, fn(i) => …)` — the
      // pinned element replaces the inference the annotation would carry.
      // Map and Set keep the 0-or-1 capacity-hint surface.
      if (pinned.kind === "array" && expr.args.length === 2) {
        const filled = this.checkArrayNewFilled(expr, expr.args[0]!, expr.args[1]!, pinned.elem);
        if (filled === undefined) return { kind: "error" };
        this.unify(filled.elem, pinned.elem, expr.span, `${typeName}.new element`);
        return pinned;
      }
      if (expr.args.length > 1) {
        this.error(`${typeName}.new expects 0, 1 or 2 argument(s), found ${expr.args.length}`, expr.span, "E0205");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      const capArg = expr.args.length === 1 ? expr.args[0]! : undefined;
      if (capArg !== undefined) {
        const nt = this.checkExpr(capArg, this.ctx.i32);
        this.unify(nt, this.ctx.i32, capArg.span, `${typeName}.new capacity`);
      }
      switch (pinned.kind) {
        case "array": {
          if (capArg !== undefined) {
            this.builtinCalls.set(expr, { kind: "array_new_cap", isMethod: false, typeArgs: [pinned.elem] });
          } else {
            this.builtinCalls.set(expr, { kind: "array_new", isMethod: false, typeArgs: [pinned.elem] });
          }
          return pinned;
        }
        case "map": {
          if (capArg !== undefined) {
            this.builtinCalls.set(expr, {
              kind: "map_new_cap",
              isMethod: false,
              typeArgs: [pinned.key, pinned.val],
            });
          } else {
            this.builtinCalls.set(expr, { kind: "map_new", isMethod: false, typeArgs: [pinned.key, pinned.val] });
          }
          return pinned;
        }
        case "set": {
          if (capArg !== undefined) {
            this.builtinCalls.set(expr, { kind: "set_new_cap", isMethod: false, typeArgs: [pinned.elem] });
          } else {
            this.builtinCalls.set(expr, { kind: "set_new", isMethod: false, typeArgs: [pinned.elem] });
          }
          return pinned;
        }
        default:
          // The resolver guarantees Array/Map/Set resolve to their own kinds;
          // anything else is an internal inconsistency and poisons the site.
          return { kind: "error" };
      }
    }
    switch (typeName) {
      case "Array": {
        // The zero-arg form is the bare array_new(); the one-arg form is the
        // preallocating constructor — a fresh, EMPTY array (rho has no default
        // value for a generic T to fill it with) whose buffer is sized for `n`
        // appends before the next growth, exactly the `Bytes.new(n)` law. The
        // runtime clamps small and negative counts to the same 4-slot starter
        // buffer the plain form allocates (a capacity HINT clamps; the
        // two-argument forms below take a LENGTH, which traps on a negative).
        if (expr.args.length === 0) {
          const elem = expected !== undefined && expected.kind === "array" ? expected.elem : this.ctx.i32;
          this.builtinCalls.set(expr, { kind: "array_new", isMethod: false, typeArgs: [elem] });
          return { kind: "array", elem };
        }
        if (expr.args.length === 1) {
          const elem = expected !== undefined && expected.kind === "array" ? expected.elem : this.ctx.i32;
          const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Array.new capacity", expr.args[0]!);
          this.builtinCalls.set(expr, { kind: "array_new_cap", isMethod: false, typeArgs: [elem] });
          return { kind: "array", elem };
        }
        if (expr.args.length === 2) {
          // The fill / tabulate overloads: `Array.new(count, fill)` paints
          // every slot with one value evaluated once; `Array.new(count,
          // fn(i) => …)` calls the closure per index so each slot is fresh.
          const elem = expected !== undefined && expected.kind === "array" ? expected.elem : undefined;
          const filled = this.checkArrayNewFilled(expr, expr.args[0]!, expr.args[1]!, elem);
          if (filled === undefined) return { kind: "error" };
          return { kind: "array", elem: filled.elem };
        }
        this.error(`Array.new expects 0, 1 or 2 argument(s), found ${expr.args.length}`, expr.span, "E0205");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      case "Map": {
        // The zero-arg form is the bare map_new(); the one-arg form passes a
        // capacity HINT: the hash table pre-sizes to at least `n` slots
        // before its first growth, so building a known-size map skips the
        // doubling chain. Behavior with fewer or more entries is exactly
        // the plain form's (the growth law is untouched), and the hint itself
        // is not observable from rho code.
        if (expr.args.length === 0) {
          const key = expected !== undefined && expected.kind === "map" ? expected.key : this.ctx.i32;
          const val = expected !== undefined && expected.kind === "map" ? expected.val : this.ctx.i32;
          this.builtinCalls.set(expr, { kind: "map_new", isMethod: false, typeArgs: [key, val] });
          return { kind: "map", key, val };
        }
        if (expr.args.length === 1) {
          const key = expected !== undefined && expected.kind === "map" ? expected.key : this.ctx.i32;
          const val = expected !== undefined && expected.kind === "map" ? expected.val : this.ctx.i32;
          const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Map.new capacity", expr.args[0]!);
          this.builtinCalls.set(expr, { kind: "map_new_cap", isMethod: false, typeArgs: [key, val] });
          return { kind: "map", key, val };
        }
        this.error(`Map.new expects 0 or 1 argument, found ${expr.args.length}`, expr.span, "E0205");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      case "Set": {
        // The zero-arg form is the bare set_new(); the one-arg form carries
        // the same capacity hint as `Map.new(n)` — the table pre-sizes, the
        // growth and dedup laws stay the plain form's own.
        if (expr.args.length === 0) {
          const elem = expected !== undefined && expected.kind === "set" ? expected.elem : this.ctx.i32;
          this.builtinCalls.set(expr, { kind: "set_new", isMethod: false, typeArgs: [elem] });
          return { kind: "set", elem };
        }
        if (expr.args.length === 1) {
          const elem = expected !== undefined && expected.kind === "set" ? expected.elem : this.ctx.i32;
          const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Set.new capacity", expr.args[0]!);
          this.builtinCalls.set(expr, { kind: "set_new_cap", isMethod: false, typeArgs: [elem] });
          return { kind: "set", elem };
        }
        this.error(`Set.new expects 0 or 1 argument, found ${expr.args.length}`, expr.span, "E0205");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      case "Weak": {
        // The user surface of the weak_new primitive: `Weak.new(v)` takes the
        // one heap value and answers the non-owning Weak[T] observer. The
        // element type is the argument's own — there is nothing to infer from
        // an expected type that a wrong argument could not say better. The
        // same heap law the bare primitive carried: a weak reference points
        // at a heap object, so a scalar argument refuses (E0205).
        if (expr.args.length !== 1) {
          this.error(`Weak.new expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, undefined);
        if (argType.kind === "error") return argType;
        if (!isHeap(argType)) {
          this.error(
            `Weak.new requires a heap-allocated value, found '${displayTypeNameOf(argType)}'`,
            expr.args[0]!.span,
            "E0205",
          );
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "weak_new", isMethod: false, typeArgs: [argType] });
        return { kind: "weak", inner: argType };
      }
      case "Bytes": {
        // The zero-arg form is the bare bytes_new(); the one-arg form
        // preallocates capacity for `n` appends before the next growth (the
        // runtime clamps small and negative values to the same 8-byte
        // starter buffer the plain form allocates). The two-argument form is
        // the fill constructor: a length-`count` buffer whose every byte is
        // `fill` — a LENGTH, not the one-arg form's capacity hint, so a
        // negative count traps instead of clamping (the same law
        // `Array.new(count, fill)` carries).
        if (expr.args.length === 0) {
          this.builtinCalls.set(expr, { kind: "bytes_new", isMethod: false });
          return this.ctx.bytes;
        }
        if (expr.args.length === 1) {
          const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Bytes.new capacity", expr.args[0]!);
          this.builtinCalls.set(expr, { kind: "bytes_new_cap", isMethod: false });
          return this.ctx.bytes;
        }
        if (expr.args.length === 2) {
          const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Bytes.new count", expr.args[0]!);
          const ft = this.checkExpr(expr.args[1]!, this.ctx.byte);
          this.unify(ft, this.ctx.byte, expr.args[1]!.span, "Bytes.new fill");
          this.builtinCalls.set(expr, { kind: "bytes_new_fill", isMethod: false });
          return this.ctx.bytes;
        }
        this.error(`Bytes.new expects 0, 1 or 2 argument(s), found ${expr.args.length}`, expr.span, "E0205");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      default:
        return undefined;
    }
  }

  /**
   * The static builtins a primitive type name carries: the float
   * bit-reinterpretation constructors (`f64.fromBits(b)`, `f32.fromBits(b)`
   * — the user surface of the f64_from_bits/f32_from_bits primitives) and
   * the string namespace's conversions (`string.fromBytes(b)`,
   * `string.fromBytesLossy(b)`, `string.intoBytes(s)`). Each routes to the
   * same builtin dispatch the qualified snake spelling used, under the
   * camelCase path as the shadow key. Called from the method-call path
   * before the receiver is checked (a type name names no local) and from
   * the two-segment path-call route; `undefined` here means "not a builtin
   * static" and the ordinary voices answer.
   */
  private tryCheckBuiltinStatic(
    expr: CallExpr,
    head: string,
    member: string,
    expected: RhoType | undefined,
  ): RhoType | undefined {
    if (head === "f64" && member === "fromBits") {
      return this.tryCheckBuiltinFn(expr, "f64_from_bits", expected, "f64.fromBits");
    }
    if (head === "f32" && member === "fromBits") {
      return this.tryCheckBuiltinFn(expr, "f32_from_bits", expected, "f32.fromBits");
    }
    if (head === "string") {
      if (member === "fromBytes") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes", expected, "string.fromBytes");
      }
      if (member === "fromBytesLossy") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes_lossy", expected, "string.fromBytesLossy");
      }
      if (member === "intoBytes") {
        return this.tryCheckBuiltinFn(expr, "str_into_bytes", expected, "string.intoBytes");
      }
      // The snake spellings of the two decode primitives route through the
      // same dispatch, so the std-only law answers them exactly as it answers
      // the bare names: refused outside std with the camelCase spelling in
      // the message, resolved inside std where the runtime's own vocabulary
      // stays legal.
      if (member === "from_bytes") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes", expected, "string.from_bytes");
      }
      if (member === "from_bytes_lossy") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes_lossy", expected, "string.from_bytes_lossy");
      }
    }
    return undefined;
  }

  private tryCheckBuiltinFn(
    expr: CallExpr,
    name: string,
    expected: RhoType | undefined,
    shadowKey: string = name,
  ): RhoType | undefined {
    // A declaration in the file being checked with the same name takes
    // precedence: the builtin answers only where no user function shadows
    // it (the opt-out `f64_from_bits` pioneered, now the switch's front
    // door). Generic templates live in `genericFns` rather than `functions`
    // (they are never `pub`, so the table holds current-module names only)
    // and shadow the builtin the same way. Imported files register their
    // functions under `mod.name` keys, so a bare call consults only its
    // own module's declarations — a module that never declares the name
    // still reaches the builtin — and trait methods or parameters named
    // alike live in other tables, so they never break builtin dispatch.
    // The qualified `string.from_bytes` spelling checks its full path
    // instead: the caller passes it as `shadowKey`.
    if (this.functions.has(shadowKey) || this.genericFns.has(shadowKey)) return undefined;
    // The std-only law: the snake_case runtime primitives resolve only inside
    // the files the project loader resolved under the `std` dependency.
    // Everywhere else the name is undefined (E0205) with the camelCase
    // surface named — every primitive has a user-surface twin (the
    // constructor sugar, a method or static spelling, or the qualified
    // namespace form), so the refusal is also the migration pointer. The
    // gate keys on the spelling the site wrote: the bare names (shadowKey
    // === name) and the snake spellings of the two string decoders refuse,
    // while the camelCase statics (`f64.fromBits`, `string.fromBytes`, …)
    // reach this dispatch AS the twins and never gate. A user declaration
    // shadowing the name answered above and keeps the spelling.
    const primitiveTwin = STD_ONLY_PRIMITIVES.get(name);
    const writtenSnake =
      shadowKey === name || shadowKey === "string.from_bytes" || shadowKey === "string.from_bytes_lossy";
    if (primitiveTwin !== undefined && writtenSnake && !this.isStdSite(expr.span)) {
      this.error(
        `unknown function '${shadowKey}' — the runtime primitives resolve only inside std; write '${primitiveTwin}'`,
        expr.callee.span,
        "E0205",
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }
    // A builtin function is never generic: an explicit type-argument list on
    // it (`parse[i32]("…")`) refuses instead of being silently ignored, and
    // an undefined name that reaches here keeps its own voice below.
    if (expr.typeArgs !== undefined) {
      this.error(
        `'${name}' is not generic and takes no explicit type arguments; write the call as '${name}(...)'`,
        this.typeArgsSpan(expr),
        "E0220",
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }
    switch (name) {
      case "weak_new": {
        if (expr.args.length !== 1) {
          this.error(`weak_new expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, undefined);
        if (argType.kind === "error") return argType;
        if (!isHeap(argType)) {
          this.error(`weak_new requires a heap-allocated value, found '${typeName(argType)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "weak_new", isMethod: false, typeArgs: [argType] });
        return { kind: "weak", inner: argType };
      }
      case "weak_upgrade": {
        if (expr.args.length !== 1) {
          this.error(`weak_upgrade expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, undefined);
        if (argType.kind === "error") return argType;
        if (argType.kind !== "weak") {
          this.error(`weak_upgrade requires a weak[T] value, found '${typeName(argType)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const optType = this.ctx.getOrCreateOption(argType.inner);
        this.builtinCalls.set(expr, {
          kind: "weak_upgrade",
          isMethod: false,
          typeArgs: [argType.inner],
          optionType: optType,
        });
        return optType;
      }
      case "array_new": {
        if (expr.args.length !== 0) {
          this.error(`array_new expects 0 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const elem = expected !== undefined && expected.kind === "array" ? expected.elem : this.ctx.i32;
        this.lintDeprecatedBare(name, (expr.callee as IdentExpr).span);
        this.builtinCalls.set(expr, { kind: "array_new", isMethod: false, typeArgs: [elem] });
        return { kind: "array", elem };
      }
      case "array_push": {
        if (expr.args.length !== 2) {
          this.error(`array_push expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_push expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, at.elem);
        this.unify(vt, at.elem, expr.args[1]!.span, "array_push value");
        this.builtinCalls.set(expr, { kind: "array_push", isMethod: false, typeArgs: [at.elem] });
        return this.ctx.unit;
      }
      case "array_pop": {
        if (expr.args.length !== 1) {
          this.error(`array_pop expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_pop expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "array_pop", isMethod: false, typeArgs: [at.elem] });
        return at.elem;
      }
      case "array_get": {
        if (expr.args.length !== 2) {
          this.error(`array_get expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_get expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "array_get index", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "array_get", isMethod: false, typeArgs: [at.elem] });
        return at.elem;
      }
      case "array_set": {
        if (expr.args.length !== 3) {
          this.error(`array_set expects 3 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_set expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "array_set index", expr.args[1]!);
        const vt = this.checkExpr(expr.args[2]!, at.elem);
        this.unify(vt, at.elem, expr.args[2]!.span, "array_set value");
        this.builtinCalls.set(expr, { kind: "array_set", isMethod: false, typeArgs: [at.elem] });
        return this.ctx.unit;
      }
      case "array_len": {
        if (expr.args.length !== 1) {
          this.error(`array_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_len expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "array_len", isMethod: false, typeArgs: [at.elem] });
        return this.ctx.i32;
      }
      case "bytes_new": {
        if (expr.args.length !== 0) {
          this.error(`bytes_new expects 0 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        this.lintDeprecatedBare(name, (expr.callee as IdentExpr).span);
        this.builtinCalls.set(expr, { kind: "bytes_new", isMethod: false });
        return this.ctx.bytes;
      }
      case "bytes_push": {
        if (expr.args.length !== 2) {
          this.error(`bytes_push expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_push receiver");
        const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[1]!.span, "bytes_push value", expr.args[1]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_push", isMethod: false });
        return this.ctx.unit;
      }
      case "bytes_get": {
        if (expr.args.length !== 2) {
          this.error(`bytes_get expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_get receiver");
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "bytes_get index", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "bytes_get", isMethod: false });
        // The primitive answers `byte` like the method surface (element law).
        return this.ctx.byte;
      }
      case "bytes_set": {
        if (expr.args.length !== 3) {
          this.error(`bytes_set expects 3 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_set receiver");
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "bytes_set index", expr.args[1]!);
        // push's value law: i32 stores its low eight bits, byte rides masked.
        const vt = this.checkExpr(expr.args[2]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[2]!.span, "bytes_set value", expr.args[2]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_set", isMethod: false });
        return this.ctx.unit;
      }
      case "bytes_len": {
        if (expr.args.length !== 1) {
          this.error(`bytes_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_len receiver");
        this.builtinCalls.set(expr, { kind: "bytes_len", isMethod: false });
        return this.ctx.i32;
      }
      case "map_new": {
        if (expr.args.length !== 0) {
          this.error(`map_new expects 0 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const key = expected !== undefined && expected.kind === "map" ? expected.key : this.ctx.i32;
        const val = expected !== undefined && expected.kind === "map" ? expected.val : this.ctx.i32;
        this.lintDeprecatedBare(name, (expr.callee as IdentExpr).span);
        this.builtinCalls.set(expr, { kind: "map_new", isMethod: false, typeArgs: [key, val] });
        return { kind: "map", key, val };
      }
      case "map_set": {
        if (expr.args.length !== 3) {
          this.error(`map_set expects 3 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_set expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_set key");
        const vt = this.checkExpr(expr.args[2]!, mt.val);
        this.unify(vt, mt.val, expr.args[2]!.span, "map_set value");
        this.builtinCalls.set(expr, { kind: "map_set", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.unit;
      }
      case "map_get": {
        if (expr.args.length !== 2) {
          this.error(`map_get expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_get expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_get key");
        const optType = this.ctx.getOrCreateOption(mt.val);
        this.builtinCalls.set(expr, {
          kind: "map_get",
          isMethod: false,
          typeArgs: [mt.key, mt.val],
          optionType: optType,
        });
        return optType;
      }
      case "map_get_or": {
        if (expr.args.length !== 3) {
          this.error(`map_get_or expects 3 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_get_or expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_get_or key");
        const ft = this.checkExpr(expr.args[2]!, mt.val);
        this.unify(ft, mt.val, expr.args[2]!.span, "map_get_or fallback");
        const optType = this.ctx.getOrCreateOption(mt.val);
        this.builtinCalls.set(expr, {
          kind: "map_get_or",
          isMethod: false,
          typeArgs: [mt.key, mt.val],
          optionType: optType,
        });
        return mt.val;
      }
      case "map_has": {
        if (expr.args.length !== 2) {
          this.error(`map_has expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_has expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_has key");
        this.builtinCalls.set(expr, { kind: "map_has", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.bool;
      }
      case "map_len": {
        if (expr.args.length !== 1) {
          this.error(`map_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_len expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "map_len", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.i32;
      }
      case "map_remove": {
        if (expr.args.length !== 2) {
          this.error(`map_remove expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_remove expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_remove key");
        this.builtinCalls.set(expr, { kind: "map_remove", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.bool;
      }
      case "set_new": {
        if (expr.args.length !== 0) {
          this.error(`set_new expects 0 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const elem = expected !== undefined && expected.kind === "set" ? expected.elem : this.ctx.i32;
        this.lintDeprecatedBare(name, (expr.callee as IdentExpr).span);
        this.builtinCalls.set(expr, { kind: "set_new", isMethod: false, typeArgs: [elem] });
        return { kind: "set", elem };
      }
      case "set_add": {
        if (expr.args.length !== 2) {
          this.error(`set_add expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_add expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, st.elem);
        this.unify(vt, st.elem, expr.args[1]!.span, "set_add value");
        this.builtinCalls.set(expr, { kind: "set_add", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.unit;
      }
      case "set_has": {
        if (expr.args.length !== 2) {
          this.error(`set_has expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_has expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, st.elem);
        this.unify(vt, st.elem, expr.args[1]!.span, "set_has value");
        this.builtinCalls.set(expr, { kind: "set_has", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.bool;
      }
      case "set_len": {
        if (expr.args.length !== 1) {
          this.error(`set_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_len expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "set_len", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.i32;
      }
      case "set_remove": {
        if (expr.args.length !== 2) {
          this.error(`set_remove expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_remove expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, st.elem);
        this.unify(vt, st.elem, expr.args[1]!.span, "set_remove value");
        this.builtinCalls.set(expr, { kind: "set_remove", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.bool;
      }
      case "map_keys":
      case "map_values": {
        // keys()/values() return a snapshot Array[K] / Array[V] of the live
        // entries in slot order (hash-table order, deliberately unspecified).
        const wantKeys = name === "map_keys";
        if (expr.args.length !== 1) {
          this.error(`${name} expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`${name} expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0205");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: wantKeys ? "map_keys" : "map_values", isMethod: false, typeArgs: [mt.key, mt.val] });
        return { kind: "array", elem: wantKeys ? mt.key : mt.val };
      }
      case "str_len": {
        if (expr.args.length !== 1) {
          this.error(`str_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_len argument");
        this.builtinCalls.set(expr, { kind: "str_len", isMethod: false });
        return this.ctx.i32;
      }
      case "str_chars": {
        if (expr.args.length !== 1) {
          this.error(`str_chars expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_chars argument");
        this.builtinCalls.set(expr, { kind: "str_chars", isMethod: false });
        return { kind: "array", elem: this.ctx.char };
      }
      case "str_char_at": {
        if (expr.args.length !== 2) {
          this.error(`str_char_at expects 2 arguments, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_char_at argument");
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "str_char_at index", expr.args[1]!);
        const optType = this.ctx.getOrCreateOption(this.ctx.char);
        this.builtinCalls.set(expr, { kind: "str_char_at", isMethod: false, optionType: optType });
        return optType;
      }
      case "str_chars_count": {
        if (expr.args.length !== 1) {
          this.error(`str_chars_count expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_chars_count argument");
        this.builtinCalls.set(expr, { kind: "str_chars_count", isMethod: false });
        return this.ctx.i32;
      }
      // string.from_bytes / string.from_bytes_lossy: a Bytes buffer comes
      // back as a string or None. The strict law: None unless the buffer is
      // well-formed RFC 3629 UTF-8 (no overlong forms, no surrogate halves,
      // nothing above U+10FFFF, no truncated sequence at the end); the empty
      // buffer is Some(""). The lossy law (WHATWG / Unicode-recommended): one
      // U+FFFD per MAXIMAL ill-formed subsequence — C0 80 is two, ED A0 80 is
      // three, a truncated-but-well-formed prefix at the end is one — and the
      // result is always well-formed text. Both consume the buffer. The
      // lowerer reads strict from optionType's presence. (User precedence was
      // checked at the call site.)
      case "str_from_bytes":
      case "str_from_bytes_lossy": {
        // The diagnostics carry the spelling the site wrote (shadowKey holds
        // the qualified path — `string.fromBytes(b)` or, inside std, the
        // retired snake form), so a refusal names its own callee.
        const written =
          name === "str_from_bytes"
            ? shadowKey === "string.from_bytes" || shadowKey === name
              ? "string.fromBytes"
              : shadowKey
            : shadowKey === "string.from_bytes_lossy" || shadowKey === name
              ? "string.fromBytesLossy"
              : shadowKey;
        if (expr.args.length !== 1) {
          this.error(`${written} expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, `${written} bytes`);
        if (name === "str_from_bytes") {
          const optType = this.ctx.getOrCreateOption(this.ctx.string);
          this.builtinCalls.set(expr, { kind: "str_from_bytes", isMethod: false, optionType: optType });
          return optType;
        }
        this.builtinCalls.set(expr, { kind: "str_from_bytes", isMethod: false });
        return this.ctx.string;
      }
      // string.intoBytes(s): the qualified spelling of the s.intoBytes()
      // method — the string's UTF-8 bytes move into a fresh exact-length
      // Bytes buffer and the string is consumed. Same one-argument shape as
      // the method form's lowering (the receiver rides in as the argument);
      // user precedence was checked at the call site.
      case "str_into_bytes": {
        if (expr.args.length !== 1) {
          this.error(`string.intoBytes expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "string.intoBytes string");
        this.builtinCalls.set(expr, { kind: "str_into_bytes", isMethod: false });
        return this.ctx.bytes;
      }
      // Bit reinterpretation constructors for the f32/f64 toBits() methods:
      // the i64/i32 argument's bits come back as the float of the same width,
      // unchanged (f64_from_bits(f64.MAX.toBits()) == f64.MAX, and every
      // NaN payload survives the round trip).
      case "f64_from_bits":
      case "f32_from_bits": {
        const toF64 = name === "f64_from_bits";
        const intType = toF64 ? this.ctx.i64 : this.ctx.i32;
        const floatType = toF64 ? this.ctx.f64 : this.ctx.f32;
        if (expr.args.length !== 1) {
          this.error(`${name} expects 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, intType);
        this.unify(bt, intType, expr.args[0]!.span, `${name} bits`);
        this.builtinCalls.set(expr, { kind: "float_from_bits", isMethod: false, argType: floatType });
        return floatType;
      }
      case "print":
      case "println":
      case "eprint":
      case "eprintln": {
        if (expr.args.length > 1) {
          this.error(`${name} takes at most 1 argument, found ${expr.args.length}`, expr.span, "E0205");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        let argType: RhoType | undefined;
        if (expr.args.length === 1) {
          argType = this.checkExpr(expr.args[0]!, undefined);
          if (argType.kind === "error") {
            argType = undefined;
          } else if (!isFormattable(argType)) {
            // Not a scalar: the value renders through the Show trait when
            // the type carries it (a user impl, or a default printer a site
            // materializes); the refusal names Show for every type that
            // could implement it, and keeps the plain wording where
            // implementing it is not a thing (`unit`, `V128`, `weak`,
            // function values, a foreign trait object) so the pins stay put.
            const show = this.resolveShow(argType, expr.args[0]!.span);
            if (show !== undefined) {
              this.showCalls.set(expr.args[0]!, show);
            } else if (this.showableTypeName(argType) !== undefined) {
              this.error(
                `cannot write a value of type '${typeName(argType)}' with '${name}'; implement 'Show' (fn show(self) -> string) to print it`,
                expr.args[0]!.span,
                "E0205",
              );
            } else {
              this.error(
                `cannot write a value of type '${typeName(argType)}' with '${name}'; only numbers, bool, char and string can be written`,
                expr.args[0]!.span,
                "E0205",
              );
            }
          }
        }
        const info: BuiltinCallInfo = { kind: "print", isMethod: false };
        if (argType !== undefined) info.argType = argType;
        this.builtinCalls.set(expr, info);
        return this.ctx.unit;
      }
      case "readLine": {
        if (expr.args.length !== 0) {
          this.error(`readLine expects 0 arguments, found ${expr.args.length}`, expr.span, "E0205");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "read_line", isMethod: false });
        return this.ctx.string;
      }
      // The assertion builtins. `assert(cond, msg)` and `unreachable(msg)`
      // check unconditionally; `debug_assert` lowers to nothing unless the
      // build sets EmitOptions.debug — but its arguments are type-checked
      // here regardless, so a debug-only condition stays honest about its
      // types in every build. The message law: the message must be a string
      // TEMPLATE expression — a literal, or a literal with `${...}`
      // interpolations. A plain literal's bytes go to the static string pool
      // and the trap record carries the pool address and byte length. A
      // template's static parts go to the pool the same way and its values
      // are formatted at trap time into the message bytes the record points
      // at (see the lowering), so the host still reads one message after the
      // trap. A computed (runtime) string is refused: a message that only
      // exists as a value has no compile-time parts to place, and the trap
      // path keeps to record-shaped data the host can read without a
      // formatter on its side. Interpolations type-check like any template's
      // (the check above ran the ordinary InterpStringExpr law: every piece's
      // type, Show dispatch and format spec), so an unknown spec or an
      // unprintable piece is refused at the message's own span.
      case "assert":
      case "debug_assert":
      case "unreachable": {
        const isUnreachable = name === "unreachable";
        const wantArgs = isUnreachable ? 1 : 2;
        if (expr.args.length !== wantArgs) {
          this.error(`${name} expects ${wantArgs} argument${wantArgs === 1 ? "" : "s"}, found ${expr.args.length}`, expr.span, "E0205");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        if (!isUnreachable) {
          // The condition is bool in every build (evaluated or not).
          const condArg = expr.args[0]!;
          const condType = this.checkExpr(condArg, this.ctx.bool);
          this.unify(condType, this.ctx.bool, condArg.span, `${name} condition`);
        }
        const msgArg = expr.args[isUnreachable ? 0 : 1]!;
        const msgType = this.checkExpr(msgArg, this.ctx.string);
        this.unify(msgType, this.ctx.string, msgArg.span, `${name} message`);
        const literal = staticStringLiteral(msgArg);
        if (literal !== undefined) {
          this.builtinCalls.set(expr, {
            kind: isUnreachable ? "unreachable" : (name as "assert" | "debug_assert"),
            isMethod: false,
            msg: literal,
          });
        } else if (msgArg.kind === "InterpStringExpr") {
          // A template message: its interpolations were type-checked above by
          // the ordinary InterpStringExpr law; the lowering formats the pieces
          // on the trap path.
          this.builtinCalls.set(expr, {
            kind: isUnreachable ? "unreachable" : (name as "assert" | "debug_assert"),
            isMethod: false,
            msgTemplate: true,
          });
        } else {
          const fix =
            isUnreachable
              ? `write \`unreachable("n was \${n}")\``
              : `write \`${name}(cond, "\${x} out of range")\``;
          this.error(
            `${name} messages must be string templates — a literal, or a literal with \${...} interpolations whose values the trap formats into the message (${fix}); a computed string has no compile-time parts to place in the pool, so it cannot ride the trap record`,
            msgArg.span,
            "E0200",
          );
          return { kind: "error" };
        }
        // `unreachable` marks impossibility in any position: it takes the
        // expected type when one is known (a match arm of i32, an initialized
        // let), unit otherwise. The call never returns, so the lowering fills
        // the value slot with a dead zero; no other value can be observed.
        return isUnreachable ? (expected ?? this.ctx.unit) : this.ctx.unit;
      }
      default:
        return undefined;
    }
  }

  // ------------------------------------------------------------------
  // Explicit type arguments at call sites (`f[T](x)`, `Map.new[K, V]()`,
  // `Result.Err[T, E](e)`) — the E0220 family's refusals and the nominal
  // resolution they unlock.
  // ------------------------------------------------------------------

  /** The `[T, U]` list's own span, for diagnostics that point at the valve. */
  private typeArgsSpan(expr: CallExpr): Span {
    return expr.typeArgs!.map((te) => te.span).reduce((acc, s) => mergeSpans(acc, s));
  }

  /**
   * A named callee carrying explicit type arguments that no generic answered.
   * Each case names what the callee actually is and the spelling that works:
   * the bare builtin constructors resolve by the expected type and must be
   * written qualified to name an instantiation; a bare user variant must be
   * qualified anyway; a non-generic function, an overload set and a type used
   * as a callee take no type arguments; a variable whose brackets meant an
   * index gets the parenthesized index-then-call spelling back. Returns
   * undefined when the callee resolves to nothing the checker knows — a
   * builtin function or an undefined name — so the caller continues into the
   * ordinary flow (the builtin dispatcher refuses its own typed spellings;
   * an unknown name keeps its undefined-function voice).
   */
  private refuseTypedCallOnNonGeneric(expr: CallExpr, name: string): RhoType | undefined {
    const span = this.typeArgsSpan(expr);
    const argsAway = (): void => {
      for (const arg of expr.args) this.checkExpr(arg, undefined);
    };
    // The bare builtin variant constructors: `Some[i32](x)` names the
    // qualified spelling that resolves nominally.
    if (
      (name === "Some" || name === "Ok" || name === "Err" || name === "None") &&
      !this.functions.has(name) &&
      !this.hasUserVariantNamed(name)
    ) {
      this.error(
        `'${name}' resolves by the expected type here; explicit type arguments go on the qualified spelling — write '${name === "Some" || name === "None" ? "Option" : "Result"}.${name}[...](...)'`,
        span,
        "E0220",
      );
      argsAway();
      return { kind: "error" };
    }
    // A bare user variant: variants are written qualified. The built-in
    // generics' instantiations answer the same voice with the qualified
    // spelling that actually parses (`Option.None`, not a mangled def name).
    const candidates = this.variantIndex.get(name);
    if (candidates !== undefined && !this.functions.has(name)) {
      const visible = candidates.filter((c) => this.variantVisibleInModule(c.def));
      if (visible.length > 0) {
        const bare = visible[0]!.def;
        const enumName = bare.name.startsWith("Option[")
          ? "Option"
          : bare.name.startsWith("Result[")
            ? "Result"
            : bare.name;
        this.error(
          `a bare variant takes no type arguments; write the qualified spelling with them — '${enumName}.${name}[...](...)'`,
          span,
          "E0220",
        );
        argsAway();
        return { kind: "error" };
      }
    }
    if (this.overloadSets.has(name)) {
      // An overload set's first member keeps the plain name in `functions`,
      // so the set must answer before the not-generic voice does.
      const set = this.overloadSets.get(name)!;
      this.error(
        `function '${name}' is overloaded (${set.members
          .map((m) => overloadSigSpelling(set.name, m.sig))
          .join(", ")}); explicit type arguments cannot pick a member — call with arguments so one resolves`,
        span,
        "E0220",
      );
      argsAway();
      return { kind: "error" };
    }
    if (this.functions.has(name)) {
      this.error(
        `function '${name}' is not generic and takes no explicit type arguments; its parameter types are already concrete`,
        span,
        "E0220",
      );
      argsAway();
      return { kind: "error" };
    }
    const asType = this.ctx.lookup(name);
    if (this.genericStructs.has(name) || this.genericEnums.has(name) || asType !== undefined) {
      const variantHint = this.genericEnums.has(name) || asType?.kind === "enum"
        ? `, or a variant like '${name}.Variant[...](...)'`
        : "";
      this.error(
        `type '${name}' is not callable — construct a value with a struct literal '${name}[...] { ... }'${variantHint} (explicit type arguments belong to a call, not a type name)`,
        span,
        "E0220",
      );
      argsAway();
      return { kind: "error" };
    }
    const local = this.lookupLocal(name);
    if (local !== undefined) {
      // The brackets read as an index to the user (`fns[i](x)` — indexing an
      // array of fn values and calling the element): the list parsed as type
      // arguments instead, so give the parenthesized spelling back.
      const indexName =
        expr.typeArgs!.length === 1 && expr.typeArgs![0]!.kind === "NamedType"
          ? (expr.typeArgs![0] as { name: string }).name
          : "i";
      this.error(
        `'${name}' is a variable of type '${typeName(local.type)}', not a generic function — to index it and call the element, write '(${name}[${indexName}])(...)'; explicit type arguments belong to a generic call like 'f[T](...)'`,
        span,
        "E0220",
      );
      argsAway();
      return { kind: "error" };
    }
    // Neither a user name nor a local: a builtin function or an undefined
    // name. Let the ordinary flow answer — the builtin dispatcher refuses
    // its own typed spellings, and an unknown name keeps its voice.
    return undefined;
  }

  /**
   * A variant constructor called with explicit type arguments
   * (`Result.Err[string, NetErr](e)`, `Option.None[i32]()`,
   * `Tree.Leaf[i32]()`). The list names the instantiation nominally, so the
   * resolver builds it straight from the written types — the expected type
   * plays no part, and the payload check below runs exactly as the
   * expectation-driven form's. The ordinary resolver answers for the
   * built-in generics and a user-generic enum alike, carrying every
   * placement law and voice (bounds, payload slots); a callee that is not a
   * generic enum at all falls back to the ordinary path's voices.
   */
  private checkTypedVariantCtor(expr: CallExpr, enumName: string, variantName: string): RhoType {
    const argsAway = (): void => {
      for (const arg of expr.args) this.checkExpr(arg, undefined);
    };
    const span = this.typeArgsSpan(expr);
    const concrete = this.ctx.lookup(enumName);
    if (concrete !== undefined && concrete.kind === "enum") {
      this.error(`enum '${enumName}' is not generic and takes no type arguments`, span, "E0220");
      argsAway();
      return { kind: "error" };
    }
    if (
      concrete !== undefined ||
      (this.genericEnums.get(enumName) === undefined &&
        enumName !== "Option" &&
        enumName !== "Result")
    ) {
      // Not a type that can carry type arguments here (`mod.f[...]` used as
      // a callee, a struct's name): the ordinary path's voices answer.
      const info = this.resolveEnumCtor(enumName, variantName, expr.callee.span, undefined);
      if (info === undefined) {
        argsAway();
        return { kind: "error" };
      }
      return this.checkEnumCtorCallWithInfo(expr, info);
    }
    const type = this.resolveTypeExpr({ kind: "NamedType", name: enumName, typeArgs: expr.typeArgs!, span });
    if (type.kind === "error") {
      argsAway();
      return type;
    }
    if (type.kind !== "enum") {
      argsAway();
      return { kind: "error" };
    }
    const index = type.def.variants.findIndex((v) => v.name === variantName);
    if (index === -1) {
      this.error(this.noVariantMessage(type.def.name, variantName, type.def.variants), expr.callee.span);
      argsAway();
      return { kind: "error" };
    }
    return this.checkEnumCtorCallWithInfo(expr, {
      def: type.def,
      variantIndex: index,
      payloadTypes: type.def.variants[index]!.payloads,
    });
  }

  private checkEnumCtorCall(
    expr: CallExpr,
    candidates: { def: EnumDef; variantIndex: number }[],
    expected: RhoType | undefined,
  ): RhoType {
    // Prefer a candidate matching the expected type (generic instantiations
    // share variant names across argument sets), then one whose payload arity
    // matches the argument count.
    const expectedDef =
      expected !== undefined && expected.kind === "enum"
        ? candidates.find((c) => c.def === expected.def)
        : undefined;
    const matching = candidates.find(
      (c) => c.def.variants[c.variantIndex]!.payloads.length === expr.args.length,
    );
    let chosen = expectedDef ?? matching ?? candidates[0]!;
    // An unqualified variant of a user-generic enum with several same-arity
    // instantiations and no expected type is genuinely ambiguous.
    if (
      expectedDef === undefined &&
      chosen.def.genericBase !== undefined &&
      this.genericEnums.has(chosen.def.genericBase)
    ) {
      const arityMatches = candidates.filter(
        (c) => c.def.variants[c.variantIndex]!.payloads.length === expr.args.length,
      );
      const distinct = new Set(arityMatches.map((c) => c.def));
      if (distinct.size > 1) {
        const names = [...distinct].map((d) => `'${d.name}'`).join(", ");
        this.error(
          `variant '${chosen.def.variants[chosen.variantIndex]!.name}' is ambiguous between ${names}; add a type annotation to pick the instantiation`,
          expr.span,
          "E0205",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      if (arityMatches.length > 0) chosen = arityMatches[0]!;
    }
    const info: EnumCtorInfo = {
      def: chosen.def,
      variantIndex: chosen.variantIndex,
      payloadTypes: chosen.def.variants[chosen.variantIndex]!.payloads,
    };
    return this.checkEnumCtorCallWithInfo(expr, info);
  }

  private checkEnumCtorCallWithInfo(expr: CallExpr, info: EnumCtorInfo): RhoType {
    const variant = info.def.variants[info.variantIndex]!;
    const payloads = variant.payloads;

    if (payloads.length === 0) {
      if (expr.args.length !== 0) {
        this.error(
          `variant '${info.def.name}.${variant.name}' takes no payload`,
          expr.span,
          "E0205",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
      }
    } else {
      if (expr.args.length !== payloads.length) {
        this.error(
          `variant '${info.def.name}.${variant.name}' expects ${payloads.length} payload value(s), found ${expr.args.length}`,
          expr.span,
          "E0205",
        );
      }
      const count = Math.min(expr.args.length, payloads.length);
      for (let i = 0; i < count; i++) {
        const argType = this.checkExpr(expr.args[i]!, payloads[i]);
        this.unify(argType, payloads[i]!, expr.args[i]!.span, `payload ${i + 1} of '${info.def.name}.${variant.name}'`, expr.args[i]!);
      }
      for (let i = count; i < expr.args.length; i++) {
        this.checkExpr(expr.args[i]!, undefined);
      }
    }

    this.enumCtors.set(expr, info);
    return { kind: "enum", def: info.def };
  }

  private checkFieldExpr(expr: FieldExpr): RhoType {
    // Navigation into a frozen field chain runs under the guard: reading
    // `img.w` while a view over `img.data` lives is an observing read of the
    // same object, and the walk toward `img.data.len()` passes through
    // completions the parent context will judge.
    const objBlocked = this.frozenBlocks(expr.object);
    if (objBlocked !== undefined) this.frozenNavDepth++;
    const objectType = this.checkExpr(expr.object, undefined);
    if (objBlocked !== undefined) this.frozenNavDepth--;
    if (objectType.kind === "error") return objectType;
    // The parser's recovery placeholder for a missing field name: the
    // expectation's diagnostic already named the spot, so the resolution
    // stays silent — one report per root cause, and no user-facing message
    // ever quotes '<error>'.
    if (expr.field === RECOVERY_NAME) return { kind: "error" };
    // The whole-value law for a frozen path: outside navigation, completing
    // a path that is (or leads above) a live view's chain hands the region's
    // owning reference out of the field — `let xs = img.data;`, `f(img.data)`,
    // a comparison operand — and each could later rewrite or reallocate the
    // region under the view. The observing reads wrap themselves in the
    // guard (method receiver, index object, slice source), so this fires
    // exactly at the consumption shapes.
    if (this.frozenNavDepth === 0) {
      const blocked = this.frozenBlocks(expr);
      if (blocked !== undefined) {
        this.error(
          `cannot use '${this.fieldPathSpelling(expr)}': a slice view is live over this region — the owning reference cannot leave the field while the view lives; read it in place ('.len()', 'p[i]') or slice it ('p[a..b]')`,
          expr.span,
          "E0216",
        );
        return { kind: "error" };
      }
    }
    // A slice exposes no fields: its three words are the view's own
    // representation, not surface. The method spellings the view does carry
    // (`len`, `getUnchecked`, `setUnchecked`) report through the builtin
    // method-value error, exactly like `arr.push` alone does; everything
    // else names the actual surface.
    if (isSlice(objectType)) {
      if (SLICE_METHOD_NAMES.has(expr.field)) {
        this.error(
          `method values are not supported for built-in methods: '${expr.field}' must be called, not referenced; wrap it in a closure if you need a function value`,
          expr.fieldSpan,
          "E0206",
        );
      } else {
        this.error(
          `a slice exposes no fields: the view's surface is 's.len()', the element spellings 's[i]' / 's[i] = v', a re-slice 's[a..b]', and 'for v in s'`,
          expr.fieldSpan,
          "E0200",
        );
      }
      return { kind: "error" };
    }
    // Tuple element access: `t.0`, `t.1`. The parser only produces digit
    // field names here when the source wrote an integer literal, so a
    // non-numeric name on a tuple is always a user error.
    if (objectType.kind === "struct" && objectType.def.isTuple) {
      const def = objectType.def;
      const field = def.fields.find((f) => f.name === expr.field);
      if (field === undefined) {
        if (/^\d+$/.test(expr.field)) {
          this.error(
            `tuple '${typeName(objectType)}' has ${def.fields.length} field(s); index ${expr.field} is out of bounds`,
            expr.fieldSpan,
          );
        } else {
          this.error(
            `tuple '${typeName(objectType)}' has no field '${expr.field}' (fields are 't.0', 't.1', ...)`,
            expr.fieldSpan,
          );
        }
        return { kind: "error" };
      }
      return field.type;
    }
    if (objectType.kind !== "struct") {
      // A user impl method (inherent or trait) on a primitive, enum, array,
      // ... receiver becomes a method value over a by-value receiver copy.
      const sig = this.methods.get(typeName(objectType))?.get(expr.field);
      if (sig !== undefined) {
        return this.makeMethodValue(expr, objectType, sig);
      }
      // Builtin collection methods are not first-class: `arr.push` alone is an
      // error (they mutate their receiver in place, which a by-value capture
      // cannot express).
      if (BUILTIN_METHOD_NAMES.has(expr.field)) {
        this.error(
          `method values are not supported for built-in methods: '${expr.field}' must be called, not referenced; wrap it in a closure if you need a function value`,
          expr.fieldSpan,
          "E0206",
        );
        return { kind: "error" };
      }
      this.error(
        `cannot access field '${expr.field}' on non-struct type '${typeName(objectType)}'`,
        expr.fieldSpan,
      );
      return { kind: "error" };
    }
    const field = objectType.def.fields.find((f) => f.name === expr.field);
    if (field === undefined) {
      const sig = this.methods.get(typeName(objectType))?.get(expr.field);
      if (sig !== undefined) {
        return this.makeMethodValue(expr, objectType, sig);
      }
      this.error(
        `struct '${objectType.def.name}' has no field '${expr.field}'${this.didYouMean(expr.field, objectType.def.fields.map((f) => f.name))}`,
        expr.fieldSpan,
      );
      return { kind: "error" };
    }
    return field.type;
  }

  /**
   * A method accessed as a value (`h.op` without calling it): a closure object
   * whose only capture is a BY-VALUE copy of the receiver, taken at the moment
   * the method value is created. A method value is a closure over a copy of
   * the receiver — rho has no references, so a method that mutates `self`
   * mutates only the copy inside the method value's environment.
   *
   * Heap receivers (string, struct, enum, array, ...) transfer ownership into
   * the environment: the original binding is moved and any later use of it is
   * the usual "moved into a closure" error. Value receivers are copied and the
   * original stays usable.
   */
  private makeMethodValue(expr: FieldExpr, recvType: RhoType, sig: FnSignature): RhoType {
    // A mut method has no method-value form: a method value is a closure over
    // a COPY of the receiver (the `mval$` thunk loads that copy from the env),
    // so the mutation would land in the copy and be silently lost. Call the
    // method directly on a `let mut` binding instead.
    if (sig.mutSelf === true) {
      this.error(
        `method values of a mut method are not supported: '${expr.field}' mutates 'mut self', and a method value is a closure over a COPY of the receiver — the mutation would be lost — call '${expr.field}' directly on a 'let mut' binding instead`,
        expr.fieldSpan,
        "E0218",
      );
      return { kind: "error" };
    }
    this.consumeMethodValueReceiver(expr.object, recvType);
    // The method value's function type is the method's signature without the
    // receiver; calling it dispatches to a hoisted body that reads the receiver
    // from the env and forwards to the mangled impl method.
    const fnType = this.ctx.internFn(
      sig.params.slice(1).map((p) => p.type),
      sig.returnType,
    );
    this.methodValues.set(expr, { fnName: sig.name, fnType, recvType });
    return fnType;
  }

  /**
   * Apply the by-value receiver law to the object expression of a method
   * value: heap-typed local receivers are moved (with the same diagnostics as
   * closure captures), value receivers are copied, and a receiver that an
   * enclosing closure already captured sources from that environment.
   */
  private consumeMethodValueReceiver(object: Expr, recvType: RhoType): void {
    if (object.kind !== "IdentExpr") return; // evaluated at creation; nothing to invalidate
    const name = object.name;
    const binding = this.lookupLocal(name);
    if (binding === undefined) return; // a function/type name or an error already reported
    // A method value is a closure whose env stores the receiver (E0214):
    // an inline group of locals has no slot inside the heap environment.
    if (!this.refuseValueStructPlacement(recvType, object.span, "closure capture")) {
      return;
    }

    // checkExpr(expr.object) already ran noteLocalUse: captures are recorded,
    // aggregates captured by an enclosing closure are already marked moved,
    // and `let mut` bindings are boxed. What remains is the same-frame law.
    const capturedByChain = this.captureRecorders.some((r) => r.baseDepth > binding.scopeIndex);
    if (capturedByChain) {
      // An enclosing closure already holds the value; the method value's env
      // takes a fresh reference from that environment, so nothing moves.
      if (binding.boxed && isHeap(recvType)) {
        this.error(
          `cannot move '${name}' into a method value: '${name}' is a mutable capture held in a shared cell`,
          object.span,
          "E0208",
        );
      }
      return;
    }

    if (binding.moved) {
      this.error(
        `cannot use '${name}': it was moved into a closure and is no longer usable here`,
        object.span,
        "E0208",
      );
      return;
    }

    if (binding.boxed) {
      if (isHeap(recvType)) {
        this.error(
          `cannot move '${name}' into a method value: '${name}' is a mutable capture held in a shared cell`,
          object.span,
          "E0208",
        );
        return;
      }
      // A value-typed receiver reads a copy out of the cell; nothing moves.
      return;
    }

    if (isHeap(recvType)) {
      binding.moved = true;
      if (this.loopScopes.length > 0 && binding.scopeIndex < Math.max(...this.loopScopes)) {
        this.error(
          `cannot move '${name}' into a method value inside a loop; '${name}' is declared outside the loop body and would be read again after being moved`,
          object.span,
          "E0208",
        );
      }
    }
  }

  /**
   * A tuple expression `(a, b, ...)`: check every element (adapting unsuffixed
   * literals to the expected tuple's element types when one is known and the
   * arity matches) and type the expression as the interned tuple type.
   */
  private checkTupleExpr(expr: TupleExpr, expected: RhoType | undefined): RhoType {
    const expectedTuple =
      expected !== undefined && expected.kind === "struct" && expected.def.isTuple
        ? expected
        : undefined;
    if (expectedTuple !== undefined && expectedTuple.def.fields.length !== expr.elems.length) {
      this.error(
        `tuple literal has ${expr.elems.length} element(s), but the expected type '${typeName(expectedTuple)}' has ${expectedTuple.def.fields.length}`,
        expr.span,
      );
    }
    const elemTypes: RhoType[] = [];
    for (let i = 0; i < expr.elems.length; i++) {
      const expectedElem =
        expectedTuple !== undefined && i < expectedTuple.def.fields.length
          ? expectedTuple.def.fields[i]!.type
          : undefined;
      const elemType = this.checkExpr(expr.elems[i]!, expectedElem);
      // A slice element is a struct field of the tuple's anonymous def
      // (E0216): the tuple is a heap object no one scope protects, and the
      // view holds no reference of its own.
      if (elemType.kind !== "error" && !this.refuseSlicePlacement(elemType, expr.elems[i]!.span, "struct field")) {
        elemTypes.push({ kind: "error" });
        continue;
      }
      elemTypes.push(elemType);
    }
    if (elemTypes.some((t) => t.kind === "error")) {
      return { kind: "error" };
    }
    return this.ctx.tupleType(elemTypes);
  }

  /**
   * An array literal `[a, b, ...]`. The element type comes from the expected
   * type when one is written (`let a: Array[i32] = [1, 2];`, an argument, a
   * return position), and otherwise from the FIRST element; every remaining
   * element unifies against it. There is no heterogeneous fallback — mixed
   * element types are reported against the second mismatching element, and
   * an empty literal with no expectation rides the same default as
   * `array_new()` (Array[i32]) so the two spellings stay interchangeable.
   */
  private checkArrayLitExpr(expr: ArrayLitExpr, expected: RhoType | undefined): RhoType {
    // The repeat spelling `[v; N]`: a fixed-array literal whose every slot
    // is a copy of the ONE value expression, evaluated once. The count is
    // part of the spelling (a plain positive integer literal — the parser
    // enforces the shape, the checker refuses 0 like the type law does).
    // Under a `[T; N]` expectation the count must equal N and `v` checks
    // against T; without one, `v`'s own type decides the element type and
    // the literal builds `[typeof(v); N]` — an expectation that names a
    // heap `Array[T]` simply fails the later unify, honestly. The sharing
    // law is the `Array.new(count, fill)` constructor's: a fixed array's
    // elements are non-heap by the element-type law (so a string/enum `v`
    // refuses with that law's wording), and a mutable reference type refuses
    // with the aliasing diagnostic naming the constructor as the fix.
    if (expr.repeat !== undefined) {
      const count = expr.repeat.count;
      if (count === 0 || !Number.isSafeInteger(count)) {
        this.error(
          `'[v; 0]' is refused: a fixed array holds at least one element — a zero-length inline group has no layout and no element to copy; use 'Array[T]' (which starts empty) or repeat at least once`,
          expr.span,
          "E0214",
        );
        this.checkExpr(expr.elems[0]!, undefined);
        return { kind: "error" };
      }
      const value = expr.elems[0]!;
      if (expected !== undefined && isFixArray(expected)) {
        const fa = expected.def.fixArray!;
        if (count !== fa.n) {
          this.error(
            `a '[v; ${count}]' literal for '[${typeName(fa.elem)}; ${fa.n}]' repeats the wrong count: the element count is part of the type — write '[v; ${fa.n}]'`,
            expr.span,
          );
          this.checkExpr(value, fa.elem);
          return expected;
        }
        const t = this.checkExpr(value, fa.elem);
        if (t.kind !== "error") {
          this.unify(t, fa.elem, value.span, "fixed-array literal element");
        }
        return expected;
      }
      const firstType = this.checkExpr(value, undefined);
      if (firstType.kind === "error") return { kind: "error" };
      // The element-type law first (a heap-typed or value-struct element has
      // no fixed array to live in), then the sharing law for the reference
      // families the fixed-array law does not already name.
      if (isHeap(firstType)) {
        if (!this.refuseMutableFillValue(firstType, value.span)) {
          return { kind: "error" };
        }
        this.error(
          `'[${typeName(firstType)}; ${count}]' is refused: a fixed array's element type must be non-heap — i32, i64, f32, f64, bool, byte, char, a value struct, or another fixed array — because the whole array is stored inline without a heap object; use 'Array.new(${count}, v)' for heap-typed fills`,
          value.span,
          "E0214",
        );
        return { kind: "error" };
      }
      const lawful = this.checkArrayElemLaws(firstType, value.span);
      if (lawful.kind === "error") return { kind: "error" };
      return this.ctx.fixArrayType(lawful, count);
    }
    // A fixed-array EXPECTATION turns the written literal into the fixed
    // array's only construction form — the array literal's spelling is
    // unchanged, but the element count must equal N exactly and every
    // element checks against T the way array literals' elements do. Without
    // the expectation the same spelling stays the heap `Array[T]`
    // literal (rho infers nothing into a fixed array).
    if (expected !== undefined && isFixArray(expected)) {
      const fa = expected.def.fixArray!;
      const elemType = fa.elem;
      if (expr.elems.length !== fa.n) {
        this.error(
          `a fixed-array literal for '[${typeName(elemType)}; ${fa.n}]' needs exactly ${fa.n} element(s), found ${expr.elems.length} — the element count is part of the type`,
          expr.span,
        );
        for (const e of expr.elems) this.checkExpr(e, undefined);
        return expected;
      }
      for (let i = 0; i < expr.elems.length; i++) {
        const t = this.checkExpr(expr.elems[i]!, elemType);
        if (t.kind !== "error") {
          this.unify(t, elemType, expr.elems[i]!.span, "fixed-array literal element");
        }
      }
      return expected;
    }
    const expectedElem =
      expected !== undefined && expected.kind === "array" ? expected.elem : undefined;
    if (expr.elems.length === 0) {
      return { kind: "array", elem: expectedElem ?? this.ctx.i32 };
    }
    // First element decides the element type when no expectation is written;
    // with one, every element checks directly against it.
    const firstType = this.checkExpr(expr.elems[0]!, expectedElem);
    if (firstType.kind === "error") {
      for (let i = 1; i < expr.elems.length; i++) this.checkExpr(expr.elems[i]!, undefined);
      return { kind: "error" };
    }
    this.refuseHeapValue(firstType, expr.elems[0]!.span, `array literal of '${typeName(firstType)}' elements`);
    // The literal's law mirrors the Array[T] type law: a value struct (or
    // fixed array) element rides the array INLINE; slices and inline enums
    // keep the collection-element refusal.
    this.refuseGroupArrayElem(firstType, expr.elems[0]!.span, "array literal of inline-group elements");
    for (let i = 1; i < expr.elems.length; i++) {
      const t = this.checkExpr(expr.elems[i]!, firstType);
      if (t.kind !== "error") {
        this.unify(t, firstType, expr.elems[i]!.span, "array literal element");
      }
    }
    return { kind: "array", elem: firstType };
  }

  /**
   * A map literal `{k: v, ...}`. Key and value types follow the same rule as
   * the array literal's element type: the expectation's `Map[K, V]` when one
   * is written, otherwise the FIRST entry's key and value types; every other
   * entry unifies against those. The empty `{}` with no expectation rides
   * the same default as `map_new()` (Map[i32, i32]). Entries insert in
   * written order, so a repeated key leaves the last write in the map —
   * exactly what the equivalent `set` calls produce.
   */
  private checkMapLitExpr(expr: MapLitExpr, expected: RhoType | undefined): RhoType {
    const expectedKey =
      expected !== undefined && expected.kind === "map" ? expected.key : undefined;
    const expectedVal =
      expected !== undefined && expected.kind === "map" ? expected.val : undefined;
    if (expr.entries.length === 0) {
      return { kind: "map", key: expectedKey ?? this.ctx.i32, val: expectedVal ?? this.ctx.i32 };
    }
    let keyType: RhoType | undefined = expectedKey;
    let valType: RhoType | undefined = expectedVal;
    for (const entry of expr.entries) {
      const kt = this.checkExpr(entry.key, keyType);
      if (kt.kind === "error") continue;
      if (keyType === undefined) {
        // The first key decides. Hashable keys only: the key-type law decides
        // — an accepted composite key boxes (an inline enum into the
        // equivalent tuple), so it skips the two placement laws; what the law
        // refuses answers through refuseHeapValue/refuseValueStructPlacement
        // or the keyRefusal walk the table instantiation runs.
        const litKeyOk = this.keyRefusal(kt, new Set<string>(), entry.key.span) === undefined;
        if (!litKeyOk) {
          this.refuseHeapValue(kt, entry.key.span, `map literal '${typeName(kt)}' key`);
          this.refuseValueStructPlacement(kt, entry.key.span, "collection element");
        }
        keyType = kt;
      } else {
        this.unify(kt, keyType, entry.key.span, "map literal key");
      }
      const vt = this.checkExpr(entry.value, valType);
      if (vt.kind === "error") continue;
      if (valType === undefined) {
        this.refuseHeapValue(vt, entry.value.span, `map literal '${typeName(vt)}' value`);
        this.refuseValueStructPlacement(vt, entry.value.span, "collection element");
        valType = vt;
      } else {
        this.unify(vt, valType, entry.value.span, "map literal value");
      }
    }
    return {
      kind: "map",
      key: keyType ?? this.ctx.i32,
      val: valType ?? this.ctx.i32,
    };
  }

  /**
   * A set literal `{a, b, ...}`. The element type follows the array rule:
   * the expectation's element type when one is written, otherwise the first
   * element's, with every other element unified against it. `{}` is the
   * EMPTY MAP, not a set — the empty set is `Set.new()` (same default
   * element type as `set_new()`, Set[i32], when no expectation is written).
   */
  private checkSetLitExpr(expr: SetLitExpr, expected: RhoType | undefined): RhoType {
    const expectedElem =
      expected !== undefined && expected.kind === "set" ? expected.elem : undefined;
    if (expr.elems.length === 0) {
      return { kind: "set", elem: expectedElem ?? this.ctx.i32 };
    }
    const firstType = this.checkExpr(expr.elems[0]!, expectedElem);
    if (firstType.kind === "error") {
      for (let i = 1; i < expr.elems.length; i++) this.checkExpr(expr.elems[i]!, undefined);
      return { kind: "error" };
    }
    // The element IS the key: an accepted composite element (the key-type
    // law) boxes, so it skips the two placement laws; what the law refuses
    // answers through them or the keyRefusal walk.
    const setElemOk = this.keyRefusal(firstType, new Set<string>(), expr.elems[0]!.span) === undefined;
    if (!setElemOk) {
      this.refuseHeapValue(firstType, expr.elems[0]!.span, `set literal of '${typeName(firstType)}' elements`);
      this.refuseValueStructPlacement(firstType, expr.elems[0]!.span, "collection element");
    }
    for (let i = 1; i < expr.elems.length; i++) {
      const t = this.checkExpr(expr.elems[i]!, firstType);
      if (t.kind !== "error") {
        this.unify(t, firstType, expr.elems[i]!.span, "set literal element");
      }
    }
    return { kind: "set", elem: firstType };
  }

  private checkStructLitExpr(expr: StructLitExpr, expected: RhoType | undefined): RhoType {
    let structType: StructType | undefined;
    /** Field values whose type the inference pass already recorded. */
    let preChecked: Set<Expr> | undefined;
    // The struct update's base (`P { x: 7, ..base }`): checked like any
    // expression, then pinned to the SAME struct (nominal def identity —
    // rho has no subtype question for the update to answer). With a base
    // present the unlisted fields come from it, so the missing-field law
    // stands down; a listed field still overrides in written order.
    const checkBase = (expectedBase: RhoType | undefined): void => {
      if (expr.base === undefined) return;
      const bt = this.checkExpr(expr.base, expectedBase);
      if (
        expectedBase !== undefined &&
        bt.kind !== "error" &&
        !(bt.kind === "struct" && expectedBase.kind === "struct" && bt.def === expectedBase.def)
      ) {
        this.error(
          `struct update '..' needs a base of type '${typeName(expectedBase)}', found '${typeName(bt)}'`,
          expr.base.span,
        );
      }
    };
    // A punned field (`P { x }` for `P { x: x }`) puns the binding of the
    // same name: the parser desugared it to the longhand ident, so the pun
    // needs that name to resolve in scope. Every name the identifier could
    // resolve to counts — a local, a function value, an overload set, a
    // generic function (the pun then fails like the longhand: the value is
    // checked and the ordinary diagnostics fire). The distinction only
    // shapes the missing-field voice below, where neither field nor binding
    // is one pointed diagnostic instead of the longhand pair; everywhere
    // else the pun behaves exactly like the longhand it abbreviates.
    const punnableBinding = (name: string): boolean =>
      this.lookupLocal(name) !== undefined ||
      this.functions.has(name) ||
      this.overloadSets.has(name) ||
      this.genericFns.has(name) ||
      (name === "None" && !this.functions.has("None") && !this.hasUserVariantNamed("None"));

    if (expr.typeArgs !== undefined && expr.typeArgs.length > 0 && expr.name === "Slice") {
      // `Slice[T] { ... }` with explicit arguments names the view's
      // anonymous group: refused — a slice has no literal, its creator is
      // the slice operator.
      this.error(
        "a slice has no literal or constructor: a slice is a borrowing three-i32 view built by slicing — write 'xs[start..end]' over an Array[T]/Bytes binding",
        expr.nameSpan,
        "E0216",
      );
      for (const field of expr.fields) this.checkExpr(field.value, undefined);
      checkBase(undefined);
      return { kind: "error" };
    }
    if (expr.typeArgs !== undefined && expr.typeArgs.length > 0) {
      // Explicit type arguments: Pair[i32] { ... }.
      const genericDecl = this.genericStructs.get(expr.name);
      if (genericDecl === undefined) {
        this.error(
          `struct '${expr.name}' is not generic and takes no type arguments`,
          expr.nameSpan,
          "E0207",
        );
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      if (expr.typeArgs.length !== genericDecl.typeParams!.length) {
        this.error(
          `type '${genericDecl.name}' expects ${genericDecl.typeParams!.length} type argument(s), found ${expr.typeArgs.length}`,
          expr.nameSpan,
          "E0207",
        );
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      const args = expr.typeArgs.map((te) => this.resolveTypeExpr(te));
      if (args.some((a) => a.kind === "error")) {
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      const instantiated = this.instantiateUserType(genericDecl, args, expr.nameSpan);
      if (instantiated.kind !== "struct") {
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      structType = instantiated;
    } else {
      const registered = this.ctx.lookup(expr.name);
      if (registered !== undefined && registered.kind === "struct") {
        // `Slice[i32] { ... }` names the view's anonymous group: refused —
        // a slice has no literal, its creator is the slice operator.
        if (registered.def.slice !== undefined) {
          this.refuseSlicePlacement(registered, expr.nameSpan, "construction");
          for (const field of expr.fields) this.checkExpr(field.value, undefined);
          checkBase(undefined);
          return { kind: "error" };
        }
        structType = registered;
      } else if (this.genericStructs.has(expr.name)) {
        // A generic struct literal without explicit arguments takes its type
        // arguments from the expectation when one is written ...
        const expectedStruct =
          expected !== undefined &&
          expected.kind === "struct" &&
          expected.def.genericBase === expr.name
            ? expected
            : undefined;
        if (expectedStruct !== undefined) {
          structType = expectedStruct;
        } else {
          // ... and otherwise from the field value types.
          const decl = this.genericStructs.get(expr.name)!;
          const bindings = new Map<string, RhoType | undefined>(
            decl.typeParams!.map((p) => [p, undefined]),
          );
          // Declared fields by name, first occurrence winning (the duplicate
          // declaration is already a reported error): one scan instead of a
          // rescan per written field, which made wide literals O(F^2).
          const declFieldsByName = new Map<string, (typeof decl.fields)[number]>();
          for (const declField of decl.fields) {
            if (!declFieldsByName.has(declField.name)) declFieldsByName.set(declField.name, declField);
          }
          preChecked = new Set<Expr>();
          for (const field of expr.fields) {
            const declField = declFieldsByName.get(field.name);
            if (declField === undefined) {
              // Unknown-field error below — but a punned name with no
              // binding to pun stays silent here: the missing-field
              // diagnostic below names the pun in its extended voice, and
              // the desugared value's undefined-variable would only double
              // it.
              if (!(field.punned === true && !punnableBinding(field.name))) {
                this.checkExpr(field.value, undefined);
              }
              continue;
            }
            const valueType = this.checkExpr(field.value, undefined);
            preChecked.add(field.value);
            this.inferFromArg(declField.type, valueType, bindings, field.value.span, `field '${field.name}'`);
          }
          let unbound = false;
          for (const [name, bound] of bindings) {
            if (bound === undefined) {
              unbound = true;
              bindings.set(name, this.ctx.i32); // recovery default
            }
          }
          if (unbound) {
            const params = decl.typeParams!.join(", ");
            this.error(
              `cannot infer the type arguments of generic struct '${expr.name}' from its fields; add a type annotation such as 'let p: ${expr.name}[${params}]' or write '${expr.name}[${params}] { ... }'`,
              expr.nameSpan,
              "E0207",
            );
          }
          const instantiated = this.instantiateUserType(
            decl,
            [...bindings.values()] as RhoType[],
            expr.nameSpan,
          );
          if (instantiated.kind !== "struct") {
            for (const field of expr.fields) {
              if (!preChecked.has(field.value)) this.checkExpr(field.value, undefined);
            }
            checkBase(undefined);
            return { kind: "error" };
          }
          structType = instantiated;
        }
      } else {
        this.error(this.notAStructNameRow(expr.name), expr.nameSpan);
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
    }

    const provided = new Map<string, number>();
    for (const field of expr.fields) {
      if (provided.has(field.name)) {
        this.error(
          `duplicate field '${field.name}' in struct literal '${expr.name}'`,
          field.nameSpan,
        );
      }
      provided.set(field.name, 1);
      const defFieldIndex = structFieldIndex(structType.def, field.name);
      if (defFieldIndex < 0) {
        if (field.punned === true && !punnableBinding(field.name)) {
          // A bare identifier that is neither a field of the struct nor a
          // binding in scope: one pointed diagnostic names both failures of
          // the pun instead of the longhand pair (no such field + an
          // undefined variable for the desugared value, which stays
          // unchecked here).
          this.error(
            `'${field.name}' is not a field of struct '${expr.name}' and there is no binding '${field.name}' to pun`,
            field.nameSpan,
          );
        } else {
          this.error(
            `struct '${expr.name}' has no field '${field.name}'${this.didYouMean(field.name, structType.def.fields.map((f) => f.name))}`,
            field.nameSpan,
          );
          this.checkExpr(field.value, undefined);
        }
      } else {
        const defField = structType.def.fields[defFieldIndex]!;
        const valueType =
          preChecked !== undefined && preChecked.has(field.value)
            ? this.typeOf.get(field.value) ?? { kind: "error" as const }
            : this.checkExpr(field.value, defField.type);
        this.unify(valueType, defField.type, field.value.span, `field '${field.name}'`, field.value);
      }
    }

    checkBase(structType);

    for (const defField of structType.def.fields) {
      if (!provided.has(defField.name) && expr.base === undefined) {
        this.error(
          `missing field '${defField.name}' in struct literal '${expr.name}'`,
          expr.nameSpan,
        );
      }
    }

    return structType;
  }

  /**
   * A closure expression `fn(x: i32) -> i32 { ... }`.
   *
   * Parameter types and the return type are required (matching top-level
   * functions). While the body is checked, a capture recorder sits on the
   * stack: references that resolve past the closure's base scope are recorded
   * as captures by `noteLocalUse`, which also enforces the capture rules
   * (immutable captures by copy/move/share, boxed cells for `let mut`
   * captures, struct/enum captures move). Inside the body, captured names
   * resolve through the enclosing scopes, so shadowing by an inner `let`
   * wins over the capture, exactly as written.
   */
  private checkClosureExpr(expr: ClosureExpr, expected?: RhoType): RhoType {
    if (expr.light !== undefined) return this.checkLightClosure(expr, expected);
    const seenParams = new Set<string>();
    const params: FnSignature["params"] = [];
    for (const param of expr.params) {
      if (seenParams.has(param.name)) {
        this.error(`duplicate parameter name '${param.name}' in closure`, param.nameSpan, "E0208");
        continue;
      }
      seenParams.add(param.name);
      params.push({
        name: param.name,
        type: this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      });
    }
    const returnType = this.resolveTypeExpr(expr.returnType);
    // A closure body is a hoisted wasm function: the multi-value ABI
    // flattens a value-struct return into one wasm result per member (the
    // call_indirect sites collect them), so a closure may answer a value
    // struct or a fixed array. A slice return stays refused (E0216) — a
    // returned view outlives the owner the frame protected. Closure
    // PARAMETERS of value-struct type stay allowed the same way — the
    // body's signature flattens them, like any rho function's.
    this.refuseSliceReturnType(returnType, expr.returnType.span);

    return this.checkClosureBody(expr, params, returnType);
  }

  /**
   * The light closure `fn(a, b) => expr`: parameter types and the return type
   * come from the expected fn type at the site — argument position (a plain
   * fn-typed parameter, a generic callback whose parameter scheme the call's
   * other arguments pinned, an enum method's `map`/`mapErr`/`andThen`), an
   * annotated `let`, a return. Without a known fn type the wall is pointed:
   * no inference guesses a signature. An expected fn type may pin the
   * parameters while leaving the return open (its return slot is the error
   * type): the closure's body then infers its own type, and the caller binds
   * the still-open type parameter from that — the closure is what decides
   * `iter.map`'s U. A written parameter annotation (parse diagnostics
   * already fired for the spelling) overrides the expected type so the rest
   * of the closure still checks.
   *
   * The one exception is the open-expectation carrier: when the call carrying
   * this closure has already refused (its frame holds an error — an unknown
   * callee, a refused method, a wrong arity, a failed resolution), no
   * parameter type exists to derive from BECAUSE the callee resolution
   * failed, not because the program failed to witness one. The closure's
   * parameter sites register as open expectations keyed to that primary
   * diagnostic (`refusingCallCovers`) and the wall stays silent — one
   * diagnostic per root cause. On a call whose frame holds no error the wall
   * fires exactly as always.
   */
  private checkLightClosure(expr: ClosureExpr, expected: RhoType | undefined): RhoType {
    if (expected === undefined && this.refusingCallCovers(expr.span)) {
      return { kind: "error" };
    }
    if (expected === undefined || expected.kind !== "fn") {
      if (expected === undefined) {
        // The honest wall: counted separately (never a refusal of the call
        // carrying it) and indexed (skipped by the root-cause keying), so a
        // sibling closure's wall fires exactly as the pinned law requires.
        this.closureWallCount++;
        const wallIndex = this.diagnostics.length;
        this.error(
          `a '=>' closure takes its parameter types from the expected fn type — annotate the parameter's fn type (no inference for untyped closures yet)`,
          expr.span,
          "E0207",
        );
        // Only a diagnostic that entered the list indexes (the limit may drop
        // the push; the counter still rose).
        if (this.diagnostics.length > wallIndex) this.closureWallDiagnostics.add(wallIndex);
        return { kind: "error" };
      }
      this.error(
        `expected '${typeName(expected)}', found a '=>' closure — its parameter types come from the expected fn type; annotate the parameter's fn type (no inference for untyped closures yet)`,
        expr.span,
        "E0207",
      );
      return { kind: "error" };
    }
    if (expr.params.length !== expected.params.length) {
      this.error(
        expected.ret.kind === "error"
          ? `the '=>' closure takes ${expr.params.length} parameter(s), but the expected fn parameter list takes ${expected.params.length}`
          : `the '=>' closure takes ${expr.params.length} parameter(s), but the expected fn type '${typeName(expected)}' takes ${expected.params.length}`,
        expr.span,
        "E0208",
      );
      return { kind: "error" };
    }
    const seenParams = new Set<string>();
    const params: FnSignature["params"] = [];
    for (let i = 0; i < expr.params.length; i++) {
      const param = expr.params[i]!;
      if (seenParams.has(param.name)) {
        this.error(`duplicate parameter name '${param.name}' in closure`, param.nameSpan, "E0208");
        continue;
      }
      seenParams.add(param.name);
      params.push({
        name: param.name,
        type: param.type.kind === "ErrorType" ? expected.params[i]! : this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      });
    }
    // An expected fn type whose return is the error type pins the parameters
    // only: the body infers its own type (checkClosureBody interns the fn
    // type from it), and the call site binds the open type parameter from the
    // closure's answer.
    return this.checkClosureBody(expr, params, expected.ret.kind === "error" ? undefined : expected.ret);
  }

  /**
   * Whether the call carrying this closure argument has already refused —
   * an error was emitted inside the call's frame before the closure's site.
   * Every refusal arm (unknown callee, refused method, arity, overload and
   * generic resolution failures, enum-ctor and builtin rejections) emits its
   * primary before checking its arguments context-free, so the delta is
   * exactly "the callee resolution is in an error state". When it holds, the
   * closure's parameter sites register as an open expectation keyed to the
   * primary (the first error inside the frame — the diagnostic that owns the
   * root cause) and the caller checks on without the E0207 wall: the site
   * answers to that diagnostic, which fixing the primary re-opens on the
   * retry. Warnings never count (a deprecation lint is not a refusal), and a
   * call with no error in its frame returns false — the honest wall path.
   */
  private refusingCallCovers(closureSpan: Span): boolean {
    const frame = this.callFrame;
    if (frame === undefined) return false;
    // Non-wall errors in the frame: walls are a closure's own honest answer,
    // never the carrying call's refusal (see `closureWallCount`).
    const realErrors = this.errorCount - this.closureWallCount;
    const realBase = frame.errBase - frame.wallBase;
    if (realErrors <= realBase) return false;
    let rootCause = frame.diagBase;
    while (
      rootCause < this.diagnostics.length &&
      (this.diagnostics[rootCause]!.severity !== "error" || this.closureWallDiagnostics.has(rootCause))
    ) {
      rootCause++;
    }
    this.openExpectations.push({ closureSpan, rootCause });
    return true;
  }

  /**
   * The expected fn type a call site hands a LIGHT closure argument whose
   * parameter types the site knows but whose return the argument itself
   * decides (an enum method's `map`/`mapErr`/`andThen`, a generic callback's
   * still-open return). The parameters are pinned; the return slot carries
   * the error type as the "not yet decided" marker, which `checkLightClosure`
   * reads as "the body infers its own type". Non-closure arguments get
   * `undefined` and keep their ordinary expectation flow — this carrier only
   * ever reaches `checkLightClosure`, so no other path can read the marker.
   */
  private lightClosureFnExpected(arg: Expr, paramTypes: RhoType[]): RhoType | undefined {
    if (arg.kind !== "ClosureExpr" || arg.light === undefined) return undefined;
    return { kind: "fn", params: paramTypes, ret: { kind: "error" } };
  }

  /**
   * Shared body check of both closure forms: captures, flow, fall-through.
   * `retExpected` is the fn type's return when the site pinned it; undefined
   * leaves the return to the body's own inference (the light closure at a
   * parameters-only expectation). The closure's fn type is interned here,
   * once the body's answer is in hand.
   */
  private checkClosureBody(
    expr: ClosureExpr,
    params: FnSignature["params"],
    retExpected: RhoType | undefined,
  ): RhoType {
    const closureSig: FnSignature = {
      name: "<closure>",
      nameSpan: expr.span,
      params,
      returnType: retExpected ?? this.ctx.unit,
      declSpan: expr.span,
    };

    const prevFnCtx = this.fnCtx;
    this.fnCtx = { sig: closureSig, loopDepth: 0, labels: [], loopStack: [] };
    const prevClosureBody = this.closureBodyChecking;
    this.closureBodyChecking = expr;
    const errorsAtEntry = this.errorCount;
    const recorder: CaptureRecorder = { baseDepth: this.scope.length, captures: [], has: new Set() };
    this.captureRecorders.push(recorder);
    this.pushScope();
    // The closure body checks against the CREATION point's flow state: a
    // capture of a not-yet-assigned deferred binding is exactly the read
    // noteLocalUse rejects (a closure copies values at creation, so an
    // unassigned slot captured here would copy null). The body's own
    // assignments land in a fresh flow set, restored afterwards.
    const outerFlow = this.assignedFlow;
    this.assignedFlow = new Set(outerFlow);
    for (const param of params) {
      // `mut xs` — a closure parameter the body writes through (the one
      // mutability law's binding form for closures).
      this.declareLocal(
        param.name,
        param.type,
        param.mutBinding === true,
        param.nameSpan,
        undefined,
        false,
        true,
      );
    }

    const bodyType = this.checkBlock(expr.body, retExpected, "function body");
    this.assignedFlow = outerFlow;
    this.popScope();
    this.captureRecorders.pop();
    this.closureBodyChecking = prevClosureBody;
    this.fnCtx = prevFnCtx;

    const returnType = retExpected ?? bodyType;
    const fnType = this.ctx.internFn(
      params.map((p) => p.type),
      returnType,
    );

    // Same fall-through rule as top-level functions: a closure whose declared
    // return type is non-unit must produce its result via a tail expression,
    // a return statement, or proven divergence (a `loop` without `break`).
    // `return` inside a nested closure belongs to that closure, not to this
    // one — and so does a `break`: containsBreak skips closure bodies, so an
    // outer loop's divergence decision never reads an inner closure's exits.
    // A light closure's body is always a tail expression, so the rule only
    // ever fires on the typed form.
    if (
      expr.body.tail === undefined &&
      bodyType.kind !== "error" &&
      returnType.kind !== "error" &&
      !typesEqual(this.ctx.unit, returnType) &&
      !containsReturn(expr.body) &&
      !blockDiverges(expr.body)
    ) {
      this.error(
        `closure must return a value of type '${typeName(returnType)}'`,
        expr.body.span,
        "E0208",
      );
    }

    this.closureSites.set(expr, {
      captures: recorder.captures.map((c) => ({ ...c })),
      fnType,
      errorDelta: this.errorCount - errorsAtEntry,
    });
    return fnType;
  }

  /**
   * Check a block against `expected`. `context` names the block's role in the
   * type-mismatch diagnostic ("function body", "then branch", "loop body", or
   * the plain "block value") so the message says whose expectation failed.
   */
  /**
   * Whether the statement just checked always transfers control (return,
   * break, continue, or an expression statement whose value provably does —
   * see exprDiverges). Everything after it in the block is unreachable.
   */
  private stmtDiverges(stmt: Stmt): boolean {
    if (
      stmt.kind === "ReturnStmt" ||
      stmt.kind === "BreakStmt" ||
      stmt.kind === "ContinueStmt"
    ) {
      return true;
    }
    // A statement-position `loop` with no `break` anywhere in its body is
    // PROVEN divergence: control can never fall out of the loop, so everything
    // after it in the block is unreachable (the conservative exprDiverges
    // scan — the loop's TYPE answers through the resolved break targets).
    return stmt.kind === "ExprStmt" && exprDiverges(stmt.expr);
  }

  private checkBlock(block: BlockExpr, expected: RhoType | undefined, context = "block value"): RhoType {
    this.pushScope();
    let resultType: RhoType = this.ctx.unit;
    // The block is a frame for the dropped-bindings context as well: a failed
    // destructuring `let` inside it installs the context for the rest of the
    // block — exactly the scope its bindings would have lived in, tail
    // expression included — and the frame hands back whatever the enclosing
    // construct had installed when the block ends. A use after the block is
    // outside the causal scope (the binding would be out of scope even had
    // the `let` succeeded), so it keeps the plain message.
    const savedLoose = this.loosePatternBindings;

    let dead = false;
    // The unreachable suffix checks against a COPY of the flow at the point
    // control left: its reads see exactly what the live path saw (no
    // spurious unassigned errors), and its assignments land in the copy,
    // never in the live state a branch join reads.
    let deadFlow: Set<number> | undefined;
    for (const stmt of block.stmts) {
      if (dead) {
        if (deadFlow === undefined) deadFlow = new Set(this.assignedFlow);
        const live = this.assignedFlow;
        this.assignedFlow = deadFlow;
        this.checkStmt(stmt);
        deadFlow = this.assignedFlow;
        this.assignedFlow = live;
        continue;
      }
      this.checkStmt(stmt);
      if (this.stmtDiverges(stmt)) dead = true;
    }

    if (block.tail !== undefined) {
      // The tail IS the block's value (a function's implicit return among
      // the rest), so the slot law applies: a tail whose type widens into
      // `expected` records the widening, and the block ANSWERS the expected
      // type — every enclosing check then sees the wider width and the
      // widening never stacks (an if arm's tail widened to the branch's
      // expected type leaves the if itself exactly typed).
      if (dead) {
        if (deadFlow === undefined) deadFlow = new Set(this.assignedFlow);
        const live = this.assignedFlow;
        this.assignedFlow = deadFlow;
        resultType = this.checkExpr(block.tail, expected);
        this.assignedFlow = live;
      } else {
        resultType = this.checkExpr(block.tail, expected);
      }
      if (expected !== undefined && resultType.kind !== "error") {
        const unified = this.unify(resultType, expected, block.tail.span, context, block.tail);
        // A widening (or exact) answer re-types the block; a refusal keeps
        // the raw type so the caller's own diagnostics (the discarded-if
        // warning among them) still see the written value's type.
        if (unified.kind !== "error") resultType = unified;
      }
      // The function body's tail IS a return: the phase-2 slice-return law
      // runs here exactly as at a `return` statement. Only a slice-returning
      // FUNCTION's body carries the law's seat (`fnCtx.sliceReturn`), so a
      // closure's tail never reaches it.
      if (
        context === "function body" &&
        expected !== undefined &&
        resultType.kind !== "error" &&
        isSlice(expected)
      ) {
        this.enforceSliceReturnLaw(block.tail, block.tail.span);
      }
    } else if (blockDiverges(block)) {
      resultType = expected ?? this.ctx.unit;
    } else if (expected !== undefined && !typesEqual(this.ctx.unit, expected)) {
      // Block without a tail has unit type; leave unification to the caller context.
      resultType = this.ctx.unit;
    }

    this.popScope();
    this.loosePatternBindings = savedLoose;
    return resultType;
  }

  private checkIfExpr(expr: IfExpr, expected: RhoType | undefined): RhoType {
    if (expr.letPattern !== undefined) {
      return this.checkIfLetExpr(expr, expected);
    }
    const condType = this.checkExpr(expr.cond, this.ctx.bool);
    this.unify(condType, this.ctx.bool, expr.cond.span, "if condition");

    let branchExpected = expected;
    if (expr.elseBranch === undefined) {
      // if without else evaluates to unit
      const flowBefore = new Set(this.assignedFlow);
      const thenType = this.checkBlock(expr.thenBranch, this.ctx.unit, "then branch");
      if (thenType.kind !== "error" && !typesEqual(thenType, this.ctx.unit)) {
        if (!this.ifDiscardWarned.has(expr.thenBranch.span.start)) {
          this.ifDiscardWarned.add(expr.thenBranch.span.start);
          this.warning(
            "value of 'if' expression without 'else' is discarded",
            expr.thenBranch.span,
          );
        }
      }
      // Definite assignment: only the condition-false path leaves this
      // construct, and it never ran the branch — the branch's assignments
      // stay inside it.
      this.assignedFlow = flowBefore;
      return this.ctx.unit;
    }

    // Definite assignment: the join of an if/else keeps a binding only when
    // BOTH non-diverging paths assigned it; a branch that always transfers
    // control (return/break/continue) contributes vacuous truth — control
    // never reaches the join from it.
    const flowBefore = new Set(this.assignedFlow);
    let thenType = this.checkBlock(expr.thenBranch, branchExpected, "then branch");
    const thenDiv = blockDiverges(expr.thenBranch);
    const thenFlow = this.assignedFlow;
    this.assignedFlow = flowBefore;
    let elseType: RhoType;
    if (expr.elseBranch.kind === "IfExpr") {
      elseType = this.checkIfExpr(expr.elseBranch, branchExpected);
    } else {
      elseType = this.checkBlock(expr.elseBranch, branchExpected, "else branch");
    }
    // The chain's own divergence uses the same static rule the dead-code
    // logic and the lowerer use (exprDiverges handles the else-if chain).
    const elseDiv = exprDiverges(expr.elseBranch);
    this.joinAssignedFlow(thenFlow, thenDiv, elseDiv);

    if (thenType.kind === "error" || elseType.kind === "error") {
      return thenType.kind === "error" ? thenType : elseType;
    }
    // A branch that provably diverges has no observable value: the join's
    // type is the other branch's. This is what lets an early-exit branch
    // (`return 9;`) sit beside a value-carrying branch without forcing the
    // expression's type to unit — the same never-observed law the match
    // arm join applies.
    if (thenDiv) {
      return elseType;
    }
    if (elseDiv) {
      return thenType;
    }
    // The branch join's empty-literal law (the match-arm join's sibling): a
    // bare `None` in a branch's value position took the default
    // instantiation (`Option[i32]`) only because no expected type reached it;
    // when the sibling branch names a different Option instantiation, THAT
    // type is the fixed one and the literal re-anchors onto it instead of
    // failing the join. With both sides bare, or no Option sibling to
    // anchor to, the default stands — diagnostic included, unchanged.
    if (!typesEqual(thenType, elseType)) {
      const thenNone = this.bareOptionNoneValue(expr.thenBranch);
      const elseNone =
        expr.elseBranch !== undefined && expr.elseBranch.kind === "BlockExpr"
          ? this.bareOptionNoneValue(expr.elseBranch)
          : undefined;
      if (
        thenNone !== undefined &&
        elseNone === undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(thenNone, expr.thenBranch, elseType);
        thenType = elseType;
      } else if (
        elseNone !== undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(elseNone, expr.elseBranch as BlockExpr, thenType);
        elseType = thenType;
      }
    }
    if (typesEqual(thenType, elseType)) {
      return thenType;
    }
    this.error(
      `incompatible 'if' branch types: '${typeName(thenType)}' and '${typeName(elseType)}'`,
      expr.span,
    );
    return { kind: "error" };
  }

  /**
   * Write the if/else branch join into `assignedFlow`. `elseFlow` is the
   * state the else side just left in `assignedFlow`; a diverging side
   * contributes vacuous truth (only the other path reaches the join), and
   * when neither diverges the join is the intersection.
   */
  private joinAssignedFlow(thenFlow: Set<number>, thenDiv: boolean, elseDiv: boolean): void {
    const elseFlow = this.assignedFlow;
    if (thenDiv) {
      this.assignedFlow = elseFlow;
      return;
    }
    if (elseDiv) {
      this.assignedFlow = thenFlow;
      return;
    }
    const merged = new Set<number>();
    const [small, large] =
      thenFlow.size <= elseFlow.size ? [thenFlow, elseFlow] : [elseFlow, thenFlow];
    for (const id of small) {
      if (large.has(id)) merged.add(id);
    }
    this.assignedFlow = merged;
  }

  /**
   * `if let PATTERN = EXPR { ... } else { ... }` — the two-arm match spelled
   * flat. The pattern must be REFUTABLE (an irrefutable one makes the else
   * dead, and a plain `let` is the honest spelling), its bindings live in the
   * then-branch only, and everything else follows the plain `if` laws: the
   * construct is an expression over the branch values, `else if` chains
   * recurse (each link may carry its own `if let`), and the definite-assignment
   * join is the intersection of the two paths.
   *
   * The lowerer replays this as a two-arm match through the ordinary match
   * machinery, so the resolved pattern goes into `patternInfo` exactly as a
   * match arm's does.
   */
  private checkIfLetExpr(expr: IfExpr, expected: RhoType | undefined): RhoType {
    const pattern = expr.letPattern!;
    const scrutineeType = this.checkExpr(expr.cond, undefined);
    let sawPatternError = false;
    // Why the pattern's bindings may have been dropped, when they were: the
    // message `checkIdentExpr` attaches to a downstream undefined variable
    // names this cause. Undefined when the scrutinee and pattern both stand.
    let droppedReason: string | undefined;
    if (scrutineeType.kind === "error") {
      // The scrutinee already failed; resolve the pattern loosely so the
      // branches still check.
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
      sawPatternError = true;
      droppedReason = "the 'if let' scrutinee failed to check";
    } else if (!isMatchableScrutinee(scrutineeType)) {
      this.error(
        `'if let' scrutinee must be an enum, a struct or a matchable primitive type, found '${typeName(scrutineeType)}'`,
        expr.cond.span,
        "E0204",
      );
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
      sawPatternError = true;
      droppedReason = "the 'if let' scrutinee's type is not matchable";
    } else {
      const before = this.diagnostics.length;
      const resolved = this.resolvePattern(pattern, scrutineeType, false);
      this.patternInfo.set(pattern, resolved);
      if (this.diagnostics.length > before) {
        sawPatternError = true;
        droppedReason = "this pattern failed to resolve";
      } else if (patternIsIrrefutable(resolved, scrutineeType)) {
        this.error(
          `'if let' pattern is irrefutable: it matches every value of '${typeName(scrutineeType)}', so the 'else' branch can never run; bind with 'let' instead`,
          pattern.span,
          "E0204",
        );
      }
    }

    // Bindings the written pattern names, for the dropped-bindings context:
    // set only when the resolution answered a wildcard (nothing was bound)
    // while the pattern itself binds names — the uses of those names in the
    // then-branch are derivative of `droppedReason`, not independent mistakes.
    const droppedNames = new Set<string>();
    this.rawPatternNames(pattern, droppedNames);
    const resolvedInfo = this.patternInfo.get(pattern)!;
    const dropsBindings =
      droppedReason !== undefined && resolvedInfo.kind === "wildcard" && droppedNames.size > 0;

    let branchExpected = expected;
    if (expr.elseBranch === undefined) {
      const flowBefore = new Set(this.assignedFlow);
      const savedLoose = this.loosePatternBindings;
      if (dropsBindings) {
        this.loosePatternBindings = {
          names: droppedNames,
          reason: droppedReason!,
          binding: "the pattern",
        };
      }
      this.pushScope();
      this.declarePatternBindings(this.patternInfo.get(pattern)!, pattern.span);
      const thenType = this.checkBlock(expr.thenBranch, this.ctx.unit, "then branch");
      this.popScope();
      this.loosePatternBindings = savedLoose;
      if (thenType.kind !== "error" && !typesEqual(thenType, this.ctx.unit)) {
        if (!this.ifDiscardWarned.has(expr.thenBranch.span.start)) {
          this.ifDiscardWarned.add(expr.thenBranch.span.start);
          this.warning(
            "value of 'if' expression without 'else' is discarded",
            expr.thenBranch.span,
          );
        }
      }
      this.assignedFlow = flowBefore;
      return this.ctx.unit;
    }

    const flowBefore = new Set(this.assignedFlow);
    const savedLoose = this.loosePatternBindings;
    if (dropsBindings) {
      this.loosePatternBindings = {
        names: droppedNames,
        reason: droppedReason!,
        binding: "the pattern",
      };
    }
    this.pushScope();
    this.assignedFlow = new Set(flowBefore);
    this.declarePatternBindings(this.patternInfo.get(pattern)!, pattern.span);
    let thenType = this.checkBlock(expr.thenBranch, branchExpected, "then branch");
    this.popScope();
    this.loosePatternBindings = savedLoose;
    const thenDiv = blockDiverges(expr.thenBranch);
    const thenFlow = sawPatternError ? new Set(flowBefore) : this.assignedFlow;
    this.assignedFlow = flowBefore;
    let elseType: RhoType;
    if (expr.elseBranch.kind === "IfExpr") {
      elseType = this.checkIfExpr(expr.elseBranch, branchExpected);
    } else {
      elseType = this.checkBlock(expr.elseBranch, branchExpected, "else branch");
    }
    const elseDiv = exprDiverges(expr.elseBranch);
    this.joinAssignedFlow(thenFlow, thenDiv, elseDiv);

    if (thenType.kind === "error" || elseType.kind === "error") {
      return thenType.kind === "error" ? thenType : elseType;
    }
    // The same never-observed law the plain if/else join applies: a branch
    // that provably diverges contributes no value type.
    if (thenDiv) {
      return elseType;
    }
    if (elseDiv) {
      return thenType;
    }
    // The branch join's empty-literal law (the match-arm join's sibling): a
    // bare `None` in a branch's value position took the default
    // instantiation (`Option[i32]`) only because no expected type reached it;
    // when the sibling branch names a different Option instantiation, THAT
    // type is the fixed one and the literal re-anchors onto it instead of
    // failing the join. With both sides bare, or no Option sibling to
    // anchor to, the default stands — diagnostic included, unchanged.
    if (!typesEqual(thenType, elseType)) {
      const thenNone = this.bareOptionNoneValue(expr.thenBranch);
      const elseNone =
        expr.elseBranch !== undefined && expr.elseBranch.kind === "BlockExpr"
          ? this.bareOptionNoneValue(expr.elseBranch)
          : undefined;
      if (
        thenNone !== undefined &&
        elseNone === undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(thenNone, expr.thenBranch, elseType);
        thenType = elseType;
      } else if (
        elseNone !== undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(elseNone, expr.elseBranch as BlockExpr, thenType);
        elseType = thenType;
      }
    }
    if (typesEqual(thenType, elseType)) {
      return thenType;
    }
    this.error(
      `incompatible 'if' branch types: '${typeName(thenType)}' and '${typeName(elseType)}'`,
      expr.span,
    );
    return { kind: "error" };
  }

  /**
   * The bare empty-variant literal spellings the checker defaults: `None` and
   * `Option.None` name the built-in Option's zero-payload variant. A branch's
   * value can ride a block, so a value-carrying block whose tail is the bare
   * literal counts too. Returns the literal node, or undefined when the
   * expression is anything else — anything carrying its own payload or whose
   * type was fixed by its own construct.
   */
  private bareOptionNoneValue(expr: Expr): PathExpr | IdentExpr | undefined {
    if (expr.kind === "IdentExpr" && expr.name === "None") return expr;
    if (
      expr.kind === "PathExpr" &&
      expr.segments.length === 2 &&
      expr.segments[0] === "Option" &&
      expr.segments[1] === "None"
    ) {
      return expr;
    }
    if (expr.kind === "BlockExpr" && expr.tail !== undefined) {
      return this.bareOptionNoneValue(expr.tail);
    }
    return undefined;
  }

  /** The built-in generic Option instantiations — the only enums the bare `None` literals default over. */
  private isBuiltinOptionType(t: RhoType): t is EnumType {
    return t.kind === "enum" && t.def.genericBase === "Option";
  }

  /**
   * Re-anchor a defaulted bare `None` literal (and the branch value wrapping
   * it) onto the Option instantiation a sibling branch fixed: the literal's
   * constructor allocates that layout from here on, and the recorded node
   * types follow so lowering and RC see one consistent type. The literal is
   * zero-payload, so no subexpression needs re-checking — only these map
   * entries move.
   */
  private retypeBareNone(noneNode: PathExpr | IdentExpr, valueNode: Expr, fixed: EnumType): void {
    this.enumCtors.set(noneNode, { def: fixed.def, variantIndex: 1, payloadTypes: [] });
    this.typeOf.set(noneNode, fixed);
    if (valueNode !== (noneNode as Expr)) this.typeOf.set(valueNode, fixed);
  }

  private checkMatchExpr(expr: MatchExpr, expected: RhoType | undefined): RhoType {
    const scrutineeType = this.checkExpr(expr.scrutinee, undefined);
    if (scrutineeType.kind === "error") {
      for (const arm of expr.arms) {
        this.checkArmLoosely(arm, expected, "the match scrutinee failed to check");
      }
      return expected ?? { kind: "error" };
    }
    const matchable = isMatchableScrutinee(scrutineeType);
    if (!matchable) {
      this.error(
        `match scrutinee must be an enum, a struct or a matchable primitive type, found '${typeName(scrutineeType)}'`,
        expr.scrutinee.span,
        "E0204",
      );
      for (const arm of expr.arms) {
        this.checkArmLoosely(arm, expected, "the match scrutinee's type is not matchable");
      }
      return expected ?? { kind: "error" };
    }

    const infos: PatternInfo[] = [];
    let resultType: RhoType | undefined;
    let sawError = false;
    // A bare empty-variant literal arm (`None`, `Option.None`) fixes no
    // payload of its own: unannotated it takes the default instantiation
    // `Option[i32]`, which must not LEAD the arm join — a later arm naming
    // `Option[string]` would then be read as the disagreement. The first such
    // arm waits here until a concrete arm fixes the type (the literal is
    // re-anchored onto it) or the arms run out (the default stands, the
    // documented default-payload law unchanged).
    let deferredNone: { type: EnumType; none: PathExpr | IdentExpr; body: Expr } | undefined;

    // Definite assignment across arms: each arm starts from the pre-match
    // state, and the match's exit state is the intersection of the
    // non-diverging arms' states. A guarded arm never counts as diverging
    // (its guard may be false and control falls through), so its
    // assignments contribute exactly what they produce — an unassigned read
    // on the guard-false path is caught because the arm's own flow starts
    // clean. Fall-through between arms is approximated the same
    // conservative way: an arm never inherits a previous arm's assignments.
    const matchFlowBefore = new Set(this.assignedFlow);
    let armJoinFlow: Set<number> | undefined;

    for (const arm of expr.arms) {
      const resolved = this.resolvePattern(arm.pattern, scrutineeType, false);
      this.patternInfo.set(arm.pattern, resolved);
      // The map keeps the raw shape for the lowerer; coverage analysis sees
      // guarded arms wrapped so they never satisfy exhaustiveness.
      infos.push(arm.guard !== undefined ? { kind: "guarded", inner: resolved } : resolved);

      // A resolution that died to a wildcard while the written pattern binds
      // names lost exactly those bindings: uses of them in the arm body are
      // derivative of whatever refused the pattern, so the arm checks under
      // the loose-binding context and `checkIdentExpr` can say so. A pattern
      // that binds nothing (a literal, a `_`) has no names to lose.
      const armNames = new Set<string>();
      this.rawPatternNames(arm.pattern, armNames);
      const savedLoose = this.loosePatternBindings;
      if (resolved.kind === "wildcard" && armNames.size > 0) {
        this.loosePatternBindings = {
          names: armNames,
          reason: "this arm's pattern failed to resolve",
          binding: "it",
        };
      }

      this.pushScope();
      this.assignedFlow = new Set(matchFlowBefore);
      this.declarePatternBindings(resolved, arm.pattern.span);
      if (arm.guard !== undefined) {
        const guardType = this.checkExpr(arm.guard, this.ctx.bool);
        const isBool = guardType.kind === "prim" && guardType.name === "bool";
        if (!isBool && guardType.kind !== "error") {
          this.error(
            `match guard must be a bool expression, found '${typeName(guardType)}'`,
            arm.guard.span,
            "E0204",
          );
          sawError = true;
        }
      }
      const armDiverges = arm.guard === undefined && exprDiverges(arm.body);
      const armType = this.checkExpr(arm.body, expected);
      this.popScope();
      this.loosePatternBindings = savedLoose;

      if (armDiverges) {
        // Control never reaches the match's exit from this arm: its value is
        // never observed, so it contributes nothing to the flow join OR the
        // type join — an early-exit arm (`return`, `break`, `continue`)
        // rides beside value-carrying arms without forcing them unit.
      } else if (armJoinFlow === undefined) {
        armJoinFlow = new Set(this.assignedFlow);
      } else {
        for (const id of [...armJoinFlow]) {
          if (!this.assignedFlow.has(id)) armJoinFlow.delete(id);
        }
      }
      this.assignedFlow = matchFlowBefore;

      if (armType.kind === "error") {
        sawError = true;
        continue;
      }
      if (armDiverges) continue;
      const noneNode = this.bareOptionNoneValue(arm.body);
      if (resultType === undefined && deferredNone !== undefined) {
        // The defaulted literal waited; this arm fixes the type the arms
        // share. An Option sibling re-anchors it — the sibling fixed the
        // payload, so the default never had a voice. Anything else keeps the
        // default leading the join (exactly as when the literal's arm came
        // first), and this arm takes the ordinary disagreement diagnostic
        // below.
        if (this.isBuiltinOptionType(armType)) {
          this.retypeBareNone(deferredNone.none, deferredNone.body, armType);
          resultType = armType;
          deferredNone = undefined;
        } else {
          resultType = deferredNone.type;
          deferredNone = undefined;
        }
      }
      if (resultType === undefined) {
        if (noneNode !== undefined && this.isBuiltinOptionType(armType)) {
          deferredNone = { type: armType, none: noneNode, body: arm.body };
          continue;
        }
        resultType = armType;
      } else if (!typesEqual(resultType, armType)) {
        // Disagreement — but a bare literal arm yields to an established
        // Option sibling instead of erroring: its payload follows the arms
        // that fixed theirs.
        if (
          noneNode !== undefined &&
          this.isBuiltinOptionType(armType) &&
          this.isBuiltinOptionType(resultType)
        ) {
          this.retypeBareNone(noneNode, arm.body, resultType);
        } else {
          this.error(
            `match arm types disagree: expected '${typeName(resultType)}', found '${typeName(armType)}'`,
            arm.body.span,
            "E0204",
          );
          sawError = true;
        }
      }
    }
    // Every value arm was a bare literal (or the rest diverge): the default
    // instantiation the literals took IS the match's type — the documented
    // default-payload law, diagnostic included, unchanged.
    if (resultType === undefined && deferredNone !== undefined) {
      resultType = deferredNone.type;
    }
    this.assignedFlow = armJoinFlow ?? matchFlowBefore;

    // Unreachable arms: any unguarded arm whose values are all taken by the
    // unguarded arms before it. A guarded arm is never reported unreachable
    // (its guard may be false) and never makes a later arm unreachable.
    //
    // One linear pass carries incremental state instead of re-running
    // `patternCovers` over a sliced copy of every earlier arm (the pairwise
    // form is O(n^2) in arm count and dominated large integer-dispatch
    // matches). The state keeps the exact split of questions the pairwise
    // form could ask: a top-level `_`/binding arm sets `sawTopTotal` (the
    // dedicated wording, checked first, exactly as before); an or-pattern
    // with a `_`/binding alternative sets `sawAltTotal` (such a coverer takes
    // every value of any column); an arm that `fieldFullyCovers` the
    // scrutinee sets `sawColumnTotal` (only `_`/binding targets consult
    // whole-column coverage); literal and range keys go into sets; variant
    // and struct coverers land in per-shape buckets. A variant/struct target
    // still compares pairwise within its bucket — structural cover checks
    // are inherently pairwise within one shape and distinct-variant matches
    // are the rare case; the hot literal-dispatch shape is O(1) per arm and
    // never enters them.
    const st: UnreachableState = {
      sawTopTotal: false,
      sawAltTotal: false,
      sawColumnTotal: false,
      seenLit: new Set(),
      seenRange: new Set(),
      variantBuckets: new Map(),
      structBuckets: new Map(),
    };
    for (let i = 0; i < expr.arms.length; i++) {
      const info = infos[i]!;
      if (info.kind === "guarded") continue;
      // A recovery wildcard names its own error above: it asserts nothing
      // about what the arm covers, so it neither warns the arms after it
      // unreachable nor folds a total coverer into the state.
      if (info.kind === "wildcard" && info.recovery === true) continue;
      if (st.sawTopTotal) {
        if (!this.unreachableArmWarned.has(expr.arms[i]!.pattern.span.start)) {
          this.unreachableArmWarned.add(expr.arms[i]!.pattern.span.start);
          this.warning(
            "unreachable match arm: a previous arm already matches everything",
            expr.arms[i]!.pattern.span,
          );
        }
      } else if (unreachableByEarlier(info, scrutineeType, st)) {
        if (!this.unreachableArmWarned.has(expr.arms[i]!.pattern.span.start)) {
          this.unreachableArmWarned.add(expr.arms[i]!.pattern.span.start);
          this.warning("unreachable match arm", expr.arms[i]!.pattern.span);
        }
      }
      // A warned arm still folds into the state: the pairwise form kept it
      // in the earlier set for the arms after it.
      foldCoverer(info, scrutineeType, st, true);
    }

    // Exhaustiveness. Guards, range patterns and float literals never
    // contribute: an arm guarded with `if` may fall through, a range covers a
    // slice of values, and floats always leave room for NaN, which matches no
    // literal pattern. A recovery wildcard contributes neither — its arm
    // names its own error above, and reading it as a coverer would fake the
    // match exhaustive behind that error.
    const covering = infos.filter((i) => !(i.kind === "wildcard" && i.recovery === true));
    if (scrutineeType.kind === "enum") {
      const def = scrutineeType.def;
      const missing: string[] = [];
      const budget: ExhaustBudget = { left: 20000 };
      def.variants.forEach((variant, index) => {
        const fullyCovered = variantJointlyCovered(covering, index, def, budget);
        if (!fullyCovered) missing.push(variant.name);
      });
      if (missing.length > 0) {
        this.error(
          this.exhaustiveMessage(
            `match is not exhaustive: missing variant(s) ${missing.map((m) => `'${m}'`).join(", ")}; add arms for them, or a catch-all '_ =>'`,
            covering,
          ),
          expr.span,
          "E0204",
        );
        sawError = true;
      }
    } else if (scrutineeType.kind === "struct") {
      const budget: ExhaustBudget = { left: 20000 };
      const answer = matrixCovers(
        covering.map((info) => [info]),
        [scrutineeType],
        budget,
      );
      if (answer !== true) {
        // A witness names the uncovered shape when the missing vector is
        // made only of enumerable constructors; the top entry is the
        // scrutinee's shape (a plain wildcard means no arm at all — nothing
        // to name beyond the standard message).
        const witness = Array.isArray(answer) ? answer[0] : undefined;
        const shape =
          witness !== undefined && witness.kind !== "wildcard" ? witnessText(witness) : undefined;
        this.error(
          this.exhaustiveMessage(
            shape !== undefined
              ? `match on ${typeName(scrutineeType)} is not exhaustive: no arm covers ${shape}; add a total struct pattern or a catch-all '_ =>'`
              : `match on ${typeName(scrutineeType)} is not exhaustive; add a total struct pattern or a catch-all '_ =>'`,
            covering,
          ),
          expr.span,
          "E0204",
        );
        sawError = true;
      }
    } else if (scrutineeType.kind === "prim" && scrutineeType.name === "bool") {
      const hasTrue = covering.some((i) => matchesBoolValue(i, true));
      const hasFalse = covering.some((i) => matchesBoolValue(i, false));
      if (!(hasTrue && hasFalse)) {
        this.error(
          this.exhaustiveMessage(
            "match on bool is not exhaustive: cover both 'true' and 'false', or add a catch-all '_ =>'",
            covering,
          ),
          expr.span,
          "E0204",
        );
        sawError = true;
      }
    } else {
      if (!covering.some((info) => coversWholeType(info, scrutineeType))) {
        this.error(
          this.exhaustiveMessage(
            `match on ${typeName(scrutineeType)} needs a catch-all arm; add '_ =>'`,
            covering,
          ),
          expr.span,
          "E0204",
        );
        sawError = true;
      }
    }

    if (sawError) return { kind: "error" };
    // No value-carrying arm: every arm provably diverges, so the match's
    // value is never observed and it answers the expected type (unit when
    // there is none) — the same never-observed law the arms themselves use.
    return resultType ?? expected ?? this.ctx.unit;
  }

  /**
   * Append the guarded-arms note to a non-exhaustive diagnostic when ignoring
   * the guards would have made the match exhaustive.
   */
  private exhaustiveMessage(base: string, infos: PatternInfo[]): string {
    if (!infos.some((i) => i.kind === "guarded")) return base;
    return `${base} (guarded arms do not count toward exhaustiveness)`;
  }

  private checkArmLoosely(arm: MatchArm, expected: RhoType | undefined, reason: string): void {
    this.patternInfo.set(arm.pattern, { kind: "wildcard" });
    const saved = this.loosePatternBindings;
    const names = new Set<string>();
    this.rawPatternNames(arm.pattern, names);
    if (names.size > 0) this.loosePatternBindings = { names, reason, binding: "this arm's pattern" };
    if (arm.guard !== undefined) this.checkExpr(arm.guard, undefined);
    this.checkExpr(arm.body, expected);
    this.loosePatternBindings = saved;
  }

  /**
   * Names a raw pattern binds — ident patterns, recursively into variant
   * payloads, struct fields, tuple elements and or-alternatives. Runs on the
   * written pattern (before resolution), so it answers "what WOULD this arm
   * have bound" even when resolution died and bound nothing.
   */
  private rawPatternNames(pattern: Pattern, into: Set<string>): void {
    switch (pattern.kind) {
      case "IdentPat":
        into.add(pattern.name);
        return;
      case "VariantPat":
        for (const field of pattern.fields) this.rawPatternNames(field, into);
        return;
      case "StructPat":
        for (const field of pattern.fields) this.rawPatternNames(field.pattern, into);
        return;
      case "TuplePat":
        for (const elem of pattern.elems) this.rawPatternNames(elem, into);
        return;
      case "OrPat":
        for (const alt of pattern.alts) this.rawPatternNames(alt, into);
        return;
      case "AtPat":
        into.add(pattern.name);
        this.rawPatternNames(pattern.pattern, into);
        return;
      case "SlicePat":
        for (const elem of pattern.prefix) this.rawPatternNames(elem, into);
        if (pattern.rest?.name !== undefined) into.add(pattern.rest.name);
        return;
      default:
        return; // wildcards, literals, ranges and error patterns bind nothing
    }
  }

  /**
   * Names a destructuring pattern's elements bind — top-level names and,
   * recursively, nested tuple patterns'. Wildcard elements bind nothing.
   * Runs on the written pattern, so it answers "what WOULD this `let` have
   * bound" even when the initializer failed and nothing was declared.
   */
  private rawDestructureNames(pat: DestructurePattern, into: Set<string>): void {
    for (const elem of pat.elems) {
      if (elem.kind === "name") {
        if (!elem.wildcard) into.add(elem.name);
      } else {
        this.rawDestructureNames(elem.pattern, into);
      }
    }
  }

  /** Declare every binding of a (possibly nested) resolved pattern in the current scope. */
  private declarePatternBindings(info: PatternInfo, span: Span): void {
    switch (info.kind) {
      case "wildcard":
      case "lit":
      case "range":
        return;
      case "bind":
        this.declareLocal(info.name, info.type, false, span);
        return;
      case "variant":
      case "struct":
        for (const field of info.fields) this.declarePatternBindings(field, span);
        return;
      case "or":
        for (const alt of info.alts) this.declarePatternBindings(alt, span);
        return;
      case "at":
        this.declareLocal(info.name, info.type, false, span);
        this.declarePatternBindings(info.inner, span);
        return;
      case "slice":
        for (const elemInfo of info.prefix) this.declarePatternBindings(elemInfo, span);
        if (info.rest?.name !== undefined && info.rest.type !== undefined) {
          this.declareLocal(info.rest.name, info.rest.type, false, span);
        }
        return;
      case "guarded":
        this.declarePatternBindings(info.inner, span);
        return;
    }
  }

  /**
   * Resolve a pattern against the type it is matched against.
   * `nested` marks payload-slot and struct-field positions: there a bare
   * identifier binds the whole value even when the slot type is an enum (only
   * the top level keeps the strict unknown-variant error for bare identifiers).
   */
  private resolvePattern(pattern: Pattern, expected: RhoType, nested: boolean): PatternInfo {
    switch (pattern.kind) {
      case "WildcardPat":
      case "ErrorPat":
        return { kind: "wildcard" };

      case "LitPat":
        return this.resolveLitPattern(pattern, expected);

      case "IdentPat":
        return this.resolveIdentPattern(pattern, expected, nested);

      case "VariantPat":
        return this.resolveVariantPattern(pattern, expected);

      case "StructPat":
        return this.resolveStructPattern(pattern, expected, nested);

      case "TuplePat":
        return this.resolveTuplePattern(pattern, expected);

      case "RangePat":
        return this.resolveRangePattern(pattern, expected);

      case "OrPat":
        return this.resolveOrPattern(pattern, expected, nested);

      case "AtPat":
        return this.resolveAtPattern(pattern, expected, nested);

      case "SlicePat":
        return this.resolveSlicePattern(pattern, expected);
    }
  }

  private resolveOrPattern(pattern: OrPat, expected: RhoType, nested: boolean): PatternInfo {
    const alts = pattern.alts.map((alt) => {
      const info = this.resolvePattern(alt, expected, nested);
      this.patternInfo.set(alt, info);
      return info;
    });

    // Every alternative must bind the same name set with the same types: the
    // body runs once against whichever alternative matched.
    const first = orBindings(alts[0]!);
    for (let i = 1; i < alts.length; i++) {
      const other = orBindings(alts[i]!);
      for (const [name, type] of first) {
        if (!other.has(name)) {
          this.error(
            `or-pattern alternatives must bind the same names: '${name}' is not bound by alternative ${i + 1}`,
            pattern.alts[i]!.span,
            "E0204",
          );
        } else if (!typesEqual(type, other.get(name)!)) {
          this.error(
            `or-pattern binds '${name}' with type '${typeName(type)}' in alternative 1, but '${typeName(other.get(name)!)}' in alternative ${i + 1}`,
            pattern.alts[i]!.span,
            "E0204",
          );
        }
      }
      for (const name of other.keys()) {
        if (!first.has(name)) {
          this.error(
            `or-pattern alternatives must bind the same names: '${name}' is only bound by alternative ${i + 1}`,
            pattern.alts[i]!.span,
            "E0204",
          );
        }
      }
    }

    return { kind: "or", alts };
  }

  private resolveAtPattern(pattern: AtPat, expected: RhoType, nested: boolean): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };
    // The name binds the whole value at this position while the sub-pattern
    // tests it; the sub-pattern resolves against the same type, so
    // `Some(v @ 1..=9)` checks the payload twice — once against the range,
    // once bound whole. A plain binding on the right (`x @ y`) is two
    // bindings of the same type, not an error.
    const inner = this.resolvePattern(pattern.pattern, expected, nested);
    this.patternInfo.set(pattern.pattern, inner);
    return { kind: "at", name: pattern.name, type: expected, inner };
  }

  private resolveSlicePattern(pattern: SlicePat, expected: RhoType): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };

    const reject = (why: string): PatternInfo => {
      this.error(why, pattern.span, "E0204");
      return { kind: "wildcard", recovery: true };
    };

    let elem: RhoType;
    let fix: { n: number } | undefined;
    if (expected.kind === "array") {
      elem = expected.elem;
    } else if (isSlice(expected)) {
      elem = expected.def.slice.elem;
    } else if (isFixArray(expected)) {
      elem = expected.def.fixArray.elem;
      fix = { n: expected.def.fixArray.n };
    } else {
      return reject(
        `slice patterns match Array[T], Slice[T] and fixed arrays, found '${typeName(expected)}'`,
      );
    }

    // The fixed-array length is static, so the written shape must account
    // for every element at compile time: no bound rest (the elements are
    // value members with no heap region to view), and the prefix plus the
    // rest law must sum to N.
    if (fix !== undefined) {
      if (pattern.rest?.name !== undefined) {
        return reject(
          `a slice pattern's '..' rest over the fixed array '${typeName(expected)}' can only absorb (write '..'); the elements are value members with no heap region to view`,
        );
      }
      if (pattern.prefix.length > fix.n) {
        return reject(
          `slice pattern has ${pattern.prefix.length} element(s), but the fixed array '${typeName(expected)}' holds ${fix.n}`,
        );
      }
      if (pattern.rest === undefined && pattern.prefix.length < fix.n) {
        return reject(
          `slice pattern covers ${pattern.prefix.length} of the ${fix.n} element(s) of '${typeName(expected)}'; list every element, or absorb the rest with '..'`,
        );
      }
    }

    const prefix = pattern.prefix.map((sub) => {
      const info = this.resolvePattern(sub, elem, true);
      this.patternInfo.set(sub, info);
      return info;
    });
    const rest =
      pattern.rest !== undefined
        ? {
            ...(pattern.rest.name !== undefined && pattern.rest.nameSpan !== undefined
              ? { name: pattern.rest.name, type: this.ctx.sliceType(elem) as RhoType }
              : {}),
          }
        : undefined;
    return {
      kind: "slice",
      elem,
      prefix,
      ...(rest !== undefined ? { rest } : {}),
      ...(fix !== undefined ? { fix } : {}),
    };
  }

  private resolveStructPattern(pattern: StructPat, expected: RhoType, nested: boolean): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };
    if (expected.kind !== "struct") {
      this.error(
        `struct pattern '${pattern.name}' requires a struct scrutinee, found '${typeName(expected)}'`,
        pattern.span,
        "E0204",
      );
      return { kind: "wildcard", recovery: true };
    }
    const def = expected.def;
    if (pattern.name !== def.name && pattern.name !== def.genericBase) {
      const named = this.ctx.lookup(pattern.name);
      if (named === undefined || named.kind !== "struct") {
        this.error(this.notAStructNameRow(pattern.name), pattern.span, "E0204");
        return { kind: "wildcard", recovery: true };
      }
      this.error(
        `pattern refers to struct '${pattern.name}' but scrutinee is '${def.name}'`,
        pattern.span,
        "E0204",
      );
    }

    const written = new Map<string, StructPatField>();
    for (const field of pattern.fields) {
      if (written.has(field.name)) {
        this.error(
          `duplicate field '${field.name}' in struct pattern '${def.name}'`,
          field.nameSpan,
          "E0204",
        );
      }
      written.set(field.name, field);
    }
    const unknown: string[] = [];
    for (const field of pattern.fields) {
      if (structFieldIndex(def, field.name) < 0 && !unknown.includes(field.name)) {
        unknown.push(field.name);
      }
    }
    if (unknown.length > 0) {
      this.error(
        `struct '${def.name}' has no field(s) ${unknown.map((n) => `'${n}'`).join(", ")}`,
        pattern.span,
        "E0204",
      );
    }
    const missing = def.fields.filter((f) => !written.has(f.name)).map((f) => `'${f.name}'`);
    if (missing.length > 0 && pattern.rest === undefined) {
      this.error(
        `struct pattern is missing field(s) ${missing.join(", ")} of '${def.name}' (list every field, or absorb the rest with '..')`,
        pattern.span,
        "E0204",
      );
    }

    // Unlisted fields (absorbed by `..`, or missing on an error path) resolve
    // to wildcards: they impose no constraint, bind nothing, and the lowering
    // never reads their slots — the scrutinee keeps owning them.
    const fields: PatternInfo[] = def.fields.map((defField) => {
      const sub = written.get(defField.name);
      if (sub === undefined) return { kind: "wildcard" };
      const info = this.resolvePattern(sub.pattern, defField.type, true);
      this.patternInfo.set(sub.pattern, info);
      return info;
    });
    return { kind: "struct", def, fields };
  }

  /**
   * A tuple pattern `(a, b)` against a tuple scrutinee: every element is
   * resolved against the corresponding field type. Resolution reuses the
   * `struct` PatternInfo shape — a tuple IS a struct to every pass after the
   * checker — so coverage analysis, binding collection and lowering all work
   * through the ordinary struct-pattern path.
   */
  private resolveTuplePattern(pattern: TuplePat, expected: RhoType): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };
    if (!(expected.kind === "struct" && expected.def.isTuple)) {
      this.error(
        `tuple pattern requires a tuple scrutinee, found '${typeName(expected)}'`,
        pattern.span,
        "E0204",
      );
      return { kind: "wildcard", recovery: true };
    }
    const def = expected.def;
    if (pattern.elems.length !== def.fields.length) {
      this.error(
        `tuple pattern has ${pattern.elems.length} element(s), but tuple '${typeName(expected)}' has ${def.fields.length}`,
        pattern.span,
        "E0204",
      );
    }
    const fields: PatternInfo[] = [];
    const count = Math.min(pattern.elems.length, def.fields.length);
    for (let i = 0; i < count; i++) {
      const subInfo = this.resolvePattern(pattern.elems[i]!, def.fields[i]!.type, true);
      this.patternInfo.set(pattern.elems[i]!, subInfo);
      fields.push(subInfo);
    }
    for (let i = count; i < def.fields.length; i++) {
      fields.push({ kind: "wildcard" }); // error recovery: missing element pattern
    }
    return { kind: "struct", def, fields };
  }

  private resolveRangePattern(pattern: RangePat, expected: RhoType): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };

    const rejected = (why: string): PatternInfo => {
      this.error(why, pattern.span, "E0204");
      return { kind: "range", type: expected, lo: 0, hi: 0, inclusive: true, key: "<error>" };
    };

    if (
      expected.kind !== "prim" ||
      (expected.name !== "i32" &&
        expected.name !== "i64" &&
        expected.name !== "byte" &&
        expected.name !== "u32" &&
        expected.name !== "u64" &&
        expected.name !== "u16" &&
        expected.name !== "i8" &&
        expected.name !== "i16" &&
        expected.name !== "char")
    ) {
      return rejected(
        `range patterns support i32, i64, byte, u32, u64, u16, i8, i16 and char scrutinees, found '${typeName(expected)}'`,
      );
    }

    const start = pattern.start;
    const end = pattern.end;
    if (start.kind === "FloatLitExpr" || end.kind === "FloatLitExpr") {
      return rejected(
        "range patterns do not support float endpoints; floats are matched with literal patterns",
      );
    }
    if (start.kind !== end.kind) {
      return rejected(
        start.kind === "CharLitExpr"
          ? "range endpoints must both be char literals"
          : "range endpoints must both be integer literals",
      );
    }

    if (expected.name === "char") {
      if (start.kind !== "CharLitExpr" || end.kind !== "CharLitExpr") {
        return rejected("a range over char requires char literal endpoints");
      }
      return {
        kind: "range",
        type: expected,
        lo: start.value,
        hi: end.value,
        inclusive: pattern.inclusive,
        key: `char:${start.value}:${end.value}:${pattern.inclusive ? "in" : "ex"}`,
      };
    }

    if (start.kind !== "IntLitExpr" || end.kind !== "IntLitExpr") {
      return rejected(
        `a range over ${expected.name} requires integer literal endpoints`,
      );
    }
    // u64 endpoints keep bigint like i64's: the domain reaches past 2^53,
    // where a Number would round the bound.
    const wide64 = expected.name === "i64" || expected.name === "u64";
    const outOfRange = (lit: IntLitExpr): boolean =>
      expected.name !== "i64" && !intFits(lit.value, expected.name);
    for (const lit of [start, end]) {
      if (outOfRange(lit)) {
        this.error(intRangeMessage(lit.raw, expected.name), lit.span, "E0204");
      }
    }
    const lo = wide64 ? start.value : Number(start.value);
    const hi = wide64 ? end.value : Number(end.value);
    return {
      kind: "range",
      type: expected,
      lo,
      hi,
      inclusive: pattern.inclusive,
      key: `${expected.name}:${start.value}:${end.value}:${pattern.inclusive ? "in" : "ex"}`,
    };
  }

  private resolveLitPattern(pattern: LitPat, expected: RhoType): PatternInfo {
    const lit = pattern.value;
    if (expected.kind === "error") return { kind: "wildcard" };

    const invalid = (why: string): PatternInfo => {
      this.error(why, pattern.span, "E0204");
      return { kind: "lit", type: expected, lit, key: "<error>" };
    };

    if (expected.kind !== "prim") {
      return invalid(
        `cannot match a literal pattern against type '${typeName(expected)}'`,
      );
    }

    switch (lit.kind) {
      case "IntLitExpr": {
        if (
          expected.name === "i32" || expected.name === "i64" || expected.name === "byte" ||
          expected.name === "u32" || expected.name === "u64" ||
          expected.name === "u16" || expected.name === "i8" || expected.name === "i16"
        ) {
          if (expected.name !== "i64" && expected.name !== "u64" && !intFits(lit.value, expected.name)) {
            this.error(intRangeMessage(lit.raw, expected.name), lit.span, "E0204");
          }
          return { kind: "lit", type: expected, lit, key: `${expected.name}:${lit.value}` };
        }
        return invalid(
          `integer literal pattern requires an integer scrutinee, found '${expected.name}'`,
        );
      }
      case "FloatLitExpr": {
        if (expected.name !== "f32" && expected.name !== "f64") {
          return invalid(
            `float literal pattern requires a float scrutinee, found '${expected.name}'`,
          );
        }
        if (lit.suffix !== undefined && lit.suffix !== expected.name) {
          this.error(
            `float literal ${lit.raw} has suffix '${lit.suffix}' but the scrutinee is '${expected.name}'`,
            lit.span,
            "E0204",
          );
        }
        // Float literal patterns never satisfy exhaustiveness: NaN matches no
        // literal and always falls to the wildcard.
        return { kind: "lit", type: expected, lit, key: `${expected.name}:${lit.value}` };
      }
      case "BoolLitExpr": {
        if (expected.name !== "bool") {
          return invalid(`boolean literal pattern requires a bool scrutinee, found '${expected.name}'`);
        }
        return { kind: "lit", type: expected, lit, key: `bool:${lit.value}` };
      }
      case "CharLitExpr": {
        if (expected.name !== "char") {
          return invalid(`char literal pattern requires a char scrutinee, found '${expected.name}'`);
        }
        return { kind: "lit", type: expected, lit, key: `char:${lit.value}` };
      }
      case "StringLitExpr": {
        if (expected.name !== "string") {
          return invalid(`string literal pattern requires a string scrutinee, found '${expected.name}'`);
        }
        return { kind: "lit", type: expected, lit, key: `string:${JSON.stringify(lit.value)}` };
      }
    }
  }

  private resolveIdentPattern(pattern: IdentPat, expected: RhoType, nested: boolean): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };

    if (expected.kind === "enum") {
      const def = expected.def;
      // Bare payload-less variant names (None, Red) resolve as variant
      // patterns — but only when the enum is visible in this module: an
      // imported module's enum must be matched through qualified patterns.
      const directIdx =
        this.variantVisibleInModule(def)
          ? def.variants.findIndex((v) => v.name === pattern.name)
          : -1;
      if (directIdx !== -1) {
        const variant = def.variants[directIdx]!;
        if (variant.payloads.length > 0) {
          this.error(
            `variant '${def.name}.${variant.name}' has a payload; use '${variant.name}(binding)'`,
            pattern.span,
            "E0204",
          );
          return withLegacyBinding({
            kind: "variant",
            def,
            variantIndex: directIdx,
            fields: variant.payloads.map(() => ({ kind: "wildcard" as const })),
          });
        }
        return { kind: "variant", def, variantIndex: directIdx, fields: [] };
      }
      const candidates = this.variantIndex.get(pattern.name);
      // Only variants visible in this module may match unqualified.
      const visible = candidates?.filter((c) => this.variantVisibleInModule(c.def)) ?? [];
      const match = visible.find((c) => c.def === def) ?? visible[0];
      if (match !== undefined) {
        const variant = match.def.variants[match.variantIndex]!;
        if (match.def !== def) {
          this.error(
            `variant '${variant.name}' belongs to enum '${match.def.name}', not '${def.name}'`,
            pattern.span,
            "E0204",
          );
        }
        if (variant.payloads.length > 0) {
          this.error(
            `variant '${match.def.name}.${variant.name}' has a payload; use '${variant.name}(binding)'`,
            pattern.span,
            "E0204",
          );
          return withLegacyBinding({
            kind: "variant",
            def: match.def,
            variantIndex: match.variantIndex,
            fields: variant.payloads.map(() => ({ kind: "wildcard" as const })),
          });
        }
        return { kind: "variant", def: match.def, variantIndex: match.variantIndex, fields: [] };
      }
      if (nested) {
        // Inside a variant pattern a bare identifier binds the whole slot value.
        return { kind: "bind", name: pattern.name, type: expected };
      }
      this.error(
        `unknown variant '${pattern.name}' in pattern; use 'Enum.Variant', 'Variant(binding)', or '_'${this.didYouMean(pattern.name, this.variantIndex.keys())}`,
        pattern.span,
        "E0204",
      );
      return { kind: "wildcard", recovery: true };
    }

    // Non-enum scrutinee: a bare identifier binds the whole scrutinee value
    // (a catch-all binding arm).
    return { kind: "bind", name: pattern.name, type: expected };
  }

  private resolveVariantPattern(pattern: VariantPat, expected: RhoType): PatternInfo {
    // The parser's recovery placeholder for a variant name it could not read:
    // the expectation's diagnostic already named the spot, so the resolution
    // stays silent and the arm recovers as a wildcard.
    if (pattern.variantName === RECOVERY_NAME) return { kind: "wildcard", recovery: true };
    if (expected.kind !== "enum") {
      if (expected.kind !== "error") {
        const name = pattern.enumName !== undefined ? `${pattern.enumName}.${pattern.variantName}` : pattern.variantName;
        this.error(
          `variant pattern '${name}' requires an enum scrutinee, found '${typeName(expected)}'`,
          pattern.span,
          "E0204",
        );
      }
      return { kind: "wildcard", ...(expected.kind !== "error" ? { recovery: true as const } : {}) };
    }
    let targetDef = expected.def;
    if (pattern.enumName !== undefined) {
      if (targetDef.genericBase !== undefined && pattern.enumName === targetDef.genericBase) {
        // Built-in Option/Result referenced by its generic base name.
      } else {
        const named = this.ctx.lookup(pattern.enumName);
        if (named === undefined || named.kind !== "enum") {
          // The message names the enum, so the span underlines the enum's
          // segments of the qualified pattern, not the variant with it. The
          // variant rides along for the module row: a pattern that skipped
          // the type level (`vec.Red`) names the enum carrying it when
          // exactly one does.
          this.error(
            this.notAnEnumName(pattern.enumName, pattern.variantName),
            headSegmentSpan(pattern.span, pattern.enumName),
            "E0204",
          );
          return { kind: "wildcard", recovery: true };
        }
        if (named.def !== targetDef) {
          this.error(
            `pattern refers to enum '${pattern.enumName}' but scrutinee is '${targetDef.name}'`,
            pattern.span,
            "E0204",
          );
        }
        targetDef = named.def;
      }
    }
    const index = targetDef.variants.findIndex((v) => v.name === pattern.variantName);
    if (index === -1) {
      this.error(
        this.noVariantMessage(targetDef.name, pattern.variantName, targetDef.variants),
        pattern.span,
        "E0204",
      );
      return { kind: "wildcard", recovery: true };
    }
    const variant = targetDef.variants[index]!;
    const payloads = variant.payloads;

    if (payloads.length === 0) {
      if (pattern.fields.length > 0) {
        this.error(
          `variant '${targetDef.name}.${variant.name}' has no payload`,
          pattern.span,
          "E0204",
        );
      }
      return { kind: "variant", def: targetDef, variantIndex: index, fields: [] };
    }

    if (pattern.fields.length !== payloads.length) {
      this.error(
        `variant '${targetDef.name}.${variant.name}' expects ${payloads.length} pattern(s), found ${pattern.fields.length}`,
        pattern.span,
        "E0204",
      );
    }
    const fields: PatternInfo[] = [];
    const count = Math.min(pattern.fields.length, payloads.length);
    for (let i = 0; i < count; i++) {
      const subInfo = this.resolvePattern(pattern.fields[i]!, payloads[i]!, true);
      this.patternInfo.set(pattern.fields[i]!, subInfo);
      fields.push(subInfo);
    }
    for (let i = count; i < payloads.length; i++) {
      fields.push({ kind: "wildcard" }); // error recovery: missing sub-pattern
    }
    return withLegacyBinding({ kind: "variant", def: targetDef, variantIndex: index, fields });
  }

  // ------------------------------------------------------------------
  // Statement checking
  // ------------------------------------------------------------------

  checkStmt(stmt: Stmt): RhoType {
    switch (stmt.kind) {
      case "LetStmt":
        return this.checkLetStmt(stmt);
      case "AssignStmt":
        return this.checkAssignStmt(stmt);
      case "WhileStmt":
        return this.checkWhileStmt(stmt);
      case "ForStmt":
        return this.checkForStmt(stmt);
      case "ReturnStmt":
        return this.checkReturnStmt(stmt);
      case "BreakStmt":
        return this.checkBreakStmt(stmt);
      case "ContinueStmt":
        return this.checkContinueStmt(stmt);
      case "ExprStmt": {
        const type = this.checkExpr(stmt.expr, undefined);
        return type;
      }
    }
  }

  private checkLetStmt(stmt: LetStmt): RhoType {
    if (stmt.destructure !== undefined) {
      return this.checkDestructuringLet(stmt, stmt.destructure);
    }
    const annotated = stmt.type !== undefined ? this.resolveTypeExpr(stmt.type) : undefined;

    // Deferred initialization (`let x: T;`): the binding starts unassigned.
    // The parser guarantees an annotation (it reports one when missing), and
    // the `init` field's unit placeholder never reaches this path.
    if (stmt.deferred === true) {
      const bindingType = annotated ?? { kind: "error" as const };
      this.localTypes.set(stmt, bindingType);
      this.declareLocal(stmt.name, bindingType, stmt.isMut, stmt.nameSpan, stmt, true);
      return this.ctx.unit;
    }

    const initType = this.checkExpr(stmt.init, annotated);
    const bindingType = annotated ?? initType;
    if (annotated !== undefined) {
      this.unify(initType, annotated, stmt.init.span, `initializing '${stmt.name}'`, stmt.init);
    }
    this.localTypes.set(stmt, bindingType);
    this.declareLocal(stmt.name, bindingType, stmt.isMut, stmt.nameSpan, stmt);
    // A slice binding inherits the view's owner scope, so every later
    // re-slice or copy through it compares against the ROOT owner's scope
    // (the outlives law holds through the whole view chain, not just one
    // hop). A fresh `let` never refuses here: the declaring scope contains
    // the statement, and the source's owner scope contains the declaring
    // scope by name visibility.
    if (isSlice(bindingType)) {
      const declared = this.lookupLocalInCurrentScope(stmt.name);
      const info = this.sliceViewInfo(stmt.init);
      if (declared !== undefined && info !== undefined) {
        declared.sliceOwnerScope = info.scope;
        const root = info.roots.length === 1 ? info.roots[0] : undefined;
        if (root !== undefined) declared.sliceRootOwner = root;
      }
    }
    return this.ctx.unit;
  }

  /** The current scope's own binding for `name`, ignoring outer scopes. */
  private lookupLocalInCurrentScope(name: string): LocalVar | undefined {
    return this.scope[this.scope.length - 1]!.get(name);
  }

  /**
   * `let (a, b) = t;`: the initializer must be a tuple with exactly as many
   * elements as the pattern binds; every binding is immutable. The `let`
   * statement's recorded local type is the tuple itself, which is what the
   * lowerer reads to load each element out of the initializer value.
   *
   * When the tuple never materializes (the initializer failed to check, the
   * annotation failed to resolve, or the value is not a tuple), NO binding is
   * declared and later uses would read as bare `undefined variable` walls.
   * The written pattern names exactly the bindings that were lost, so the
   * dropped-bindings context is installed for the rest of the enclosing
   * block: an undefined use of one of those names — read or assignment
   * target — is attributed to the earlier error, the same honesty rules the
   * match and `if let` shapes follow. A matched tuple with an arity mismatch
   * still declares its bindings, so there is nothing to attribute.
   */
  private checkDestructuringLet(stmt: LetStmt, pat: DestructurePattern): RhoType {
    const annotated = stmt.type !== undefined ? this.resolveTypeExpr(stmt.type) : undefined;
    const initType = this.checkExpr(stmt.init, annotated);
    let tupleT = annotated ?? initType;
    if (annotated !== undefined) {
      this.unify(initType, annotated, stmt.init.span, `initializing destructuring pattern`);
    }
    if (!(tupleT.kind === "struct" && tupleT.def.isTuple)) {
      if (tupleT.kind !== "error") {
        this.error(
          `destructuring requires a tuple value, found '${typeName(tupleT)}'`,
          stmt.init.span,
          "E0204",
        );
      }
      tupleT = { kind: "error" };
    }
    const def = tupleT.kind === "struct" && tupleT.def.isTuple ? tupleT.def : undefined;
    if (def !== undefined && pat.elems.length !== def.fields.length) {
      this.error(
        `pattern binds ${pat.elems.length} name(s), but '${typeName(tupleT)}' has ${def.fields.length} field(s)`,
        pat.span,
        "E0204",
      );
    }
    this.localTypes.set(stmt, tupleT);
    if (def !== undefined) {
      this.declareDestructureElems(pat.elems, def);
    } else {
      // Attribution: the written pattern binds names nothing declared. The
      // reason names the error that ate the tuple — the earliest failure,
      // so the causal sentence points at the true root.
      const droppedNames = new Set<string>();
      this.rawDestructureNames(pat, droppedNames);
      if (droppedNames.size > 0) {
        const reason =
          initType.kind === "error"
            ? "the destructuring 'let' initializer failed to check"
            : annotated !== undefined && annotated.kind === "error"
              ? "the destructuring 'let' annotation failed to resolve"
              : "the destructuring 'let' value is not a tuple";
        this.loosePatternBindings = { names: droppedNames, reason, binding: "the pattern" };
      }
    }
    return this.ctx.unit;
  }

  /**
   * Declare the (possibly nested) bindings of a destructuring pattern against
   * the tuple def it matches. Destructured bindings are never mutable, so
   * they are never boxed; the letStmt link that drives boxing stays unset.
   */
  private declareDestructureElems(elems: DestructureElem[], def: StructDef, mutable = false): void {
    elems.forEach((elem, i) => {
      const slotType =
        i < def.fields.length ? def.fields[i]!.type : { kind: "error" as const };
      if (elem.kind === "name") {
        if (elem.wildcard) return;
        this.declareLocal(elem.name, slotType, mutable, elem.nameSpan);
        return;
      }
      if (slotType.kind === "struct" && slotType.def.isTuple) {
        const sub = slotType.def;
        if (elem.pattern.elems.length !== sub.fields.length) {
          this.error(
            `pattern binds ${elem.pattern.elems.length} name(s), but '${typeName(slotType)}' has ${sub.fields.length} field(s)`,
            elem.span,
            "E0204",
          );
        }
        this.declareDestructureElems(elem.pattern.elems, sub, mutable);
        return;
      }
      if (slotType.kind !== "error") {
        this.error(
          `cannot destructure '${typeName(slotType)}'; only tuples nest in a destructuring pattern`,
          elem.span,
          "E0204",
        );
      }
    });
  }

  /**
   * The diagnostic for a write to an immutable binding, with the mechanical
   * next step. A `let` binding is made assignable by changing its own
   * declaration; a parameter or a `for` variable is immutable by law, so the
   * fix is a fresh `let mut` binding.
   */
  private immutableAssignHint(name: string, local: LocalVar, what = ""): string {
    const base = `cannot assign to ${what}immutable variable '${name}'`;
    if (local.letStmt !== undefined) {
      return `${base}; change its declaration to 'let mut ${name}'`;
    }
    return `${base}; parameters and 'for' variables are immutable — introduce a 'let mut' binding`;
  }

  /**
   * The type of a place chain's expression, for the mutability law's walk:
   * the typeOf table when the statement already checked the subexpression,
   * else the static answer — a binding's declared type at the root, the
   * field's declared type at a field step, the element type at a constant
   * fixed-array index step (a heap `Array` index step answers the element
   * type at any index — the runtime bounds check is the get site's own law,
   * not the walk's). The mutability check runs BEFORE the statement checks
   * any subexpression, so the table alone answers "undefined" for exactly
   * the chains this walk exists to descend.
   */
  private chainTypeOf(expr: Expr): RhoType | undefined {
    const recorded = this.typeOf.get(expr);
    if (recorded !== undefined) return recorded;
    if (expr.kind === "IdentExpr") {
      return this.lookupLocal(expr.name)?.type;
    }
    if (expr.kind === "FieldExpr") {
      const objType = this.chainTypeOf(expr.object);
      if (objType?.kind === "struct") {
        return objType.def.fields.find((f) => f.name === expr.field)?.type;
      }
      return undefined;
    }
    if (expr.kind === "IndexExpr") {
      const objType = this.chainTypeOf(expr.object);
      if (objType !== undefined && isFixArray(objType)) {
        const lit = expr.index.kind === "IntLitExpr" ? Number(expr.index.value) : undefined;
        if (lit !== undefined && lit >= 0 && lit < objType.def.fixArray!.n) {
          return objType.def.fixArray!.elem;
        }
      }
      if (objType !== undefined && objType.kind === "array") {
        return objType.elem;
      }
    }
    return undefined;
  }

  /**
   * Whether an `Array`'s element read through an index step names a PLACE the
   * field-assignment law can write through: the slot holds a pointer to a
   * shared heap object — a plain struct (tuples included; their own
   * immutability law answers the write) or another `Array`, which the next
   * index step descends into. A value struct cannot sit in an `Array` slot
   * (the E0214 element law refuses it), and scalar, string and enum element
   * reads come back by value — temporaries with no place to write through.
   */
  private isIndexedPlaceElem(t: RhoType): boolean {
    if (t.kind === "array") return true;
    return t.kind === "struct" && t.def.value !== true;
  }

  /**
   * The `undefined variable` answer for a name no binding holds, with the
   * attribution question already answered: when the enclosing construct's
   * dropped pattern bindings would have bound the name, the message carries
   * the causal sentence and the diagnostic is downstream of the earlier
   * error — a write through a name no pattern ever declared is derivative of
   * the same cause as the read `checkIdentExpr` attributes. Any other name
   * keeps the plain message.
   */
  private undefinedBindingAnswer(name: string): { message: string; downstream: boolean } {
    const loose = this.loosePatternBindings;
    if (loose !== undefined && loose.names.has(name)) {
      return {
        message: `undefined variable '${name}'; ${loose.reason}, so ${loose.binding} did not bind '${name}' — fix that error first`,
        downstream: true,
      };
    }
    // The read side's did-you-mean law answers the write side too: the same
    // typo through an assignment target earns the same clause.
    return { message: `undefined variable '${name}'${this.suggestClause(name)}`, downstream: false };
  }

  /**
   * The refusal message for an assignment target, or undefined when the
   * write is allowed. An `undefined variable` answer carries its
   * `downstream` attribution alongside (see `undefinedBindingAnswer`); the
   * caller marks the diagnostic.
   */
  private placeMutabilityError(
    target: AssignTarget,
    isPlainAssign = true,
  ): { message: string; downstream: boolean; code?: string } | undefined {
    if (target.kind === "VarTarget") {
      const local = this.lookupLocal(target.name);
      if (local === undefined) return this.undefinedBindingAnswer(target.name);
      // The initializing assignment of a deferred binding is allowed even on
      // a non-`mut` binding — exactly once: after this assignment the
      // ordinary immutable-variable law resumes (a second plain assignment
      // reaches the immutable error below). A compound assignment reads
      // first, so it is not an initialization and never lands here.
      if (
        isPlainAssign &&
        local.deferred &&
        !this.assignedFlow.has(local.id)
      ) {
        return undefined;
      }
      if (local.moved) {
        return { message: bindingMovedMessage(local, `cannot assign to '${target.name}'`), downstream: false };
      }
      // (A mut method's `self` binding is refused one step earlier, in
      // checkAssignStmt, so the borrowed view's never-moveable refusal
      // carries its own E0217 code.)
      if (this.capturedByActiveChain(local)) {
        // A write from inside a closure body is allowed only for `let mut`
        // variables, which box into a shared cell: both sides see the write.
        // The write is also the capture point, so record it into the env.
        if (local.mutable) {
          this.boxBinding(local);
          this.recordInto(
            this.captureRecorders.filter((r) => r.baseDepth > local.scopeIndex),
            local,
            this.captureOf(local, target.name),
          );
          return undefined;
        }
        return {
          message: `cannot assign to captured variable '${target.name}'; captures are immutable`,
          downstream: false,
        };
      }
      if (local.boxed) return undefined;
      if (!local.mutable) {
        return { message: this.immutableAssignHint(target.name, local), downstream: false };
      }
      return undefined;
    }
    // Index assignment is the element write — the same write through the
    // binding a builtin mutator is (it lowers to `set`, but the law reads
    // the source: `a[0] = v` writes what `a` references). The root binding
    // must be `let mut` under the one mutability law: a `let` root refuses
    // with the E0218 voice, a non-binding root refuses as the lost-write
    // temporary, and a binding whose read already refused (`moved`, unassigned
    // deferred) stays silent here so the site keeps its one diagnostic.
    // Unlike the whole-binding and field laws there is no cell write to box:
    // the write lands in the shared object the binding references, so a
    // mutable captured binding needs no boxing.
    if (target.kind === "IndexTarget") {
      let object: Expr = target.object;
      while (object.kind === "FieldExpr" || object.kind === "IndexExpr") {
        object =
          object.kind === "FieldExpr"
            ? (object as FieldExpr).object
            : (object as IndexExpr).object;
      }
      if (object.kind !== "IdentExpr") {
        return {
          message: `receiver of an index write must be a mutable place: the indexed value is a fresh value whose only reference dies at the end of the statement, so the write would be silently lost — bind it first ('let mut a = <value>; a[i] = v;')`,
          downstream: false,
          code: "E0218",
        };
      }
      const name = (object as IdentExpr).name;
      const local = this.lookupLocal(name);
      if (local === undefined) return undefined; // the object read fires undefined-variable
      if (local.moved) return undefined; // E0208 fires at the receiver read
      if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0203 fires at the read
      if (this.capturedByActiveChain(local) && !local.mutable) {
        return {
          message: `cannot write through captured variable '${name}' by index; captures are immutable`,
          downstream: false,
          code: "E0218",
        };
      }
      if (!local.mutable) {
        return {
          message: `receiver of an index write must be a mutable place: '${name}' is immutable, and an index write ('${name}[i] = v') writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
          downstream: false,
          code: "E0218",
        };
      }
      return undefined;
    }

    // Field assignment: walk down to the root variable whose mutability
    // decides whether the write is allowed at all; a root that is not a plain
    // variable is a temporary and can never be assigned through. An index
    // step is NOT a temporary when the element names a place: a fixed-array
    // step writes the array binding's own inline members (the E0215 literal
    // law proved the index a constant place), and a heap `Array` step whose
    // element is place-addressable (a plain struct or another Array) writes
    // through the shared element object the slot points at — the indexed
    // place, lowered as a borrowed element read. Every other index step (a
    // slice view's element, a scalar/string element read, a Map lookup) comes
    // back by value and stays a rejected temporary.
    let object: Expr = target.object;
    while (true) {
      if (object.kind === "FieldExpr") {
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        const objType = this.chainTypeOf((object as IndexExpr).object);
        if (objType !== undefined && (isFixArray(objType) || (objType.kind === "array" && this.isIndexedPlaceElem(objType.elem)))) {
          object = (object as IndexExpr).object;
          continue;
        }
      }
      break;
    }
    if (object.kind === "IdentExpr") {
      const local = this.lookupLocal((object as IdentExpr).name);
      if (local === undefined) return this.undefinedBindingAnswer((object as IdentExpr).name);
      // A field write through a deferred binding READS the binding to reach
      // the field: before the initializing assignment it is the use error,
      // not the mutability one.
      if (local.deferred && !this.assignedFlow.has(local.id)) {
        return {
          message: `cannot use '${(object as IdentExpr).name}': it is not assigned yet — a 'let ${(object as IdentExpr).name}: ...' binding starts unassigned and reads only after its first assignment`,
          downstream: false,
        };
      }
      if (local.moved) {
        return {
          message: bindingMovedMessage(local, `cannot assign to a field of '${(object as IdentExpr).name}'`),
          downstream: false,
        };
      }
      if (this.capturedByActiveChain(local)) {
        if (local.mutable) {
          this.boxBinding(local);
          this.recordInto(
            this.captureRecorders.filter((r) => r.baseDepth > local.scopeIndex),
            local,
            this.captureOf(local, (object as IdentExpr).name),
          );
          return undefined;
        }
        return {
          message: `cannot assign to a field through captured variable '${(object as IdentExpr).name}'; captures are immutable`,
          downstream: false,
        };
      }
      if (local.boxed) return undefined;
      if (!local.mutable) {
        return {
          message: this.immutableAssignHint((object as IdentExpr).name, local, "field of "),
          downstream: false,
        };
      }
      return undefined;
    }
    return { message: this.temporaryFieldTargetMessage(object), downstream: false };
  }

  /**
   * The walk stopped at a head that is no variable: whatever the chain reads,
   * it comes back by value, and a write through it would land in a temporary
   * that dies at the statement's end. The voice names WHAT the head is — a
   * call result, a literal, or an element read that is not a place (a slice
   * view's element, a scalar/string/enum element, a Map lookup) — so the fix
   * is mechanical. E0200, the assignment law's own family.
   */
  private temporaryFieldTargetMessage(head: Expr): string {
    // The chain's true head: every field and index step peels off, so the
    // voice describes what the whole chain hangs from.
    let root = head;
    while (root.kind === "FieldExpr" || root.kind === "IndexExpr") {
      root = root.kind === "FieldExpr" ? (root as FieldExpr).object : (root as IndexExpr).object;
    }
    if (root.kind === "CallExpr") {
      const callee = (root as CallExpr).callee;
      const args = (root as CallExpr).args.length;
      const spelled =
        callee.kind === "IdentExpr"
          ? `${callee.name}(${args === 0 ? "" : "..."})`
          : `${this.spellExprHead(callee)}(${args === 0 ? "" : "..."})`;
      return `cannot assign to a field of a temporary value: '${spelled}' is a call result — the value dies at the end of this statement, so the write would be lost; bind the result to a 'let mut' binding first`;
    }
    if (
      root.kind === "IntLitExpr" ||
      root.kind === "FloatLitExpr" ||
      root.kind === "BoolLitExpr" ||
      root.kind === "CharLitExpr" ||
      root.kind === "StringLitExpr" ||
      root.kind === "StructLitExpr" ||
      root.kind === "ArrayLitExpr" ||
      root.kind === "MapLitExpr" ||
      root.kind === "SetLitExpr" ||
      root.kind === "TupleExpr"
    ) {
      return "cannot assign to a field of a temporary value: a literal names no binding — the write would land in a temporary that dies at the end of this statement; bind the value to a 'let mut' first";
    }
    if (head.kind === "IndexExpr") {
      const baseType = this.chainTypeOf((head as IndexExpr).object);
      if (baseType !== undefined && isSlice(baseType)) {
        return "cannot assign to a field of a temporary value: a slice view's element read comes back by value — the view borrows its owner and hands out no place to write through; bind the element to a 'let mut' first ('let mut e = s[i]; e.f = v;')";
      }
      return "cannot assign to a field of a temporary value: the element read comes back by value, not as a place — an index step writes through only over a 'let mut' Array binding whose elements are structs or Arrays (or a field chain over one); bind the element to a 'let mut' first";
    }
    return "cannot assign to a field of a temporary value";
  }

  /** A short spelling of a chain head for diagnostics that name one. */
  private spellExprHead(expr: Expr): string {
    if (expr.kind === "IdentExpr") return expr.name;
    if (expr.kind === "FieldExpr") return `${this.spellExprHead(expr.object)}.${expr.field}`;
    if (expr.kind === "IndexExpr") return `${this.spellExprHead(expr.object)}[...]`;
    if (expr.kind === "CallExpr") {
      const args = expr.args.length;
      return `${this.spellExprHead(expr.callee)}(${args === 0 ? "" : "..."})`;
    }
    if (expr.kind === "PathExpr") {
      const segs = expr.segments.join(".");
      return segs.length > 0 ? segs : "the path";
    }
    return "the expression";
  }

  private checkAssignStmt(stmt: AssignStmt): RhoType {
    // A compound assignment READS the current value: on an unassigned
    // deferred binding that is a use before the first assignment — checked
    // before the mutability law, whose immutable message would point at the
    // wrong rule.
    if (stmt.target.kind === "VarTarget") {
      const local = this.lookupLocal(stmt.target.name);
      if (
        local !== undefined &&
        stmt.op !== "=" &&
        local.deferred &&
        !this.assignedFlow.has(local.id)
      ) {
        // The compound form reads the binding; the unassigned read records
        // false like any other (hover states the error here too).
        this.flow.record(stmt.target.span.start, false);
        this.error(
          `cannot ${stmt.op} '${stmt.target.name}': it is not assigned yet — a compound assignment reads the binding, and a 'let ${stmt.target.name}: ...' binding reads only after its first plain assignment`,
          stmt.target.span,
          "E0203",
        );
        const shiftDead = stmt.op === "<<=" || stmt.op === ">>=";
        this.checkExpr(stmt.value, shiftDead ? undefined : local.type);
        return this.ctx.unit;
      }
    }

    // A mut method's `self` is a mutable but NEVER moveable binding: the
    // borrowed slot is the caller's, so a whole-binding write (which would
    // overwrite the caller's reference cell) is refused with its own family
    // code. Field writes (`self.n = ...`) are the supported mutation surface;
    // `self` is never deferred and never moved (its capture is refused), so
    // this pre-check is the whole law.
    if (stmt.target.kind === "VarTarget") {
      const recv = this.lookupLocal(stmt.target.name);
      if (recv !== undefined && recv.isMutSelfRecv === true) {
        this.error(
          `cannot assign to 'self' inside a mut method: 'self' is the borrowed view of the caller's object and is never moveable — assign to a field instead ('self.n = ...')`,
          stmt.target.span,
          "E0218",
        );
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
    }

    const err = this.placeMutabilityError(stmt.target, stmt.op === "=");
    if (err !== undefined) {
      const diag = this.error(err.message, stmt.target.span, err.code);
      if (err.downstream && diag !== undefined) diag.downstream = true;
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }

    if (stmt.target.kind === "VarTarget") {
      const local = this.lookupLocal(stmt.target.name)!;
      if (stmt.op === "=") {
        // The field-path freeze's whole-binding law: a live view borrows a
        // field of this struct through the binding's own object, and the
        // assignment would move (or release) that object under the view.
        if (local.sliceFrozenPaths !== undefined && local.sliceFrozenPaths.size > 0) {
          this.error(
            `cannot assign to '${stmt.target.name}': a field-path slice view is live over its fields — the binding cannot move while a view borrows a field; wait for the view's scope to end`,
            stmt.target.span,
            "E0216",
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        const valueType = this.checkExpr(stmt.value, local.type);
        this.unify(valueType, local.type, stmt.value.span, `assigning to '${stmt.target.name}'`, stmt.value);
        // The outlives law, at the one binding shape that can break it: a
        // slice value bound into a binding whose scope is SHALLOWER than the
        // value's owner scope. The view would outlive the owner's scope and
        // dangle after the owner's slot drops — `let t: Slice[i32];` then
        // `t = xs[a..b];` inside a deeper block is the refused shape (E0216).
        // A `let` never reaches this (its binding lives in the statement's
        // own scope); call arguments never reach it (the callee's frame dies
        // inside the statement). The scope reads through `sliceViewInfo`, so
        // a call result's owner (the caller-scope law's recorded scope)
        // governs the comparison exactly as a slice expr's root does.
        if (isSlice(local.type)) {
          const info = this.sliceViewInfo(stmt.value);
          const ownerScope = info?.scope;
          if (ownerScope !== undefined && local.scopeIndex < ownerScope) {
            this.error(
              `this slice would outlive the region it views: '${stmt.target.name}' is declared outside the owner's scope, and the view holds no reference of its own — the owner drops at its scope end while '${stmt.target.name}' lives on. Declare the binding where the owner is in scope, or take the view inside that scope`,
              stmt.value.span,
              "E0216",
            );
          }
          // The binding now views the new value's owner chain; later
          // re-slices and copies compare against this scope, and the
          // phase-2 return law reads the same chain's root.
          if (ownerScope !== undefined) {
            local.sliceOwnerScope = ownerScope;
          }
          if (info !== undefined) {
            const root = info.roots.length === 1 ? info.roots[0] : undefined;
            if (root !== undefined) local.sliceRootOwner = root;
          }
        }
        // The initializing assignment of a deferred binding: from here on the
        // binding reads on this path. (placeMutabilityError allowed exactly
        // this first write on a non-`mut` binding.) The target records
        // assigned: this very statement is the initialization the later
        // reads lean on.
        if (local.deferred) this.flow.record(stmt.target.span.start, true);
        this.assignedFlow.add(local.id);
        return this.ctx.unit;
      }
      // Compound assignment: the value type follows the binary operator's rule,
      // so a shift count may legitimately differ from the place type. The
      // target is a read of the binding, so a deferred one records its state.
      if (local.deferred) {
        this.flow.record(stmt.target.span.start, this.assignedFlow.has(local.id));
      }
      const shift = stmt.op === "<<=" || stmt.op === ">>=";
      const valueType = this.checkExpr(stmt.value, shift ? undefined : local.type);
      this.checkCompoundAssign(stmt, stmt.op, local.type, valueType, stmt.value.span);
      return this.ctx.unit;
    }

    // Index assignment `a[i] = v` / `a[i] op= v`: the element-write sugar over
    // `a.set(i, v)` on an Array and over `b.set(i, v)` on Bytes (the Bytes
    // element is the i32 the read yields; the write takes i32 or `byte`, with
    // the store keeping the value's low eight bits, push's own law). Map,
    // Set, string and every other type is rejected (a Map write is `set`).
    if (stmt.target.kind === "IndexTarget") {
      // The field-path freeze keeps even element writes through the viewed
      // chain refused: the view is the write window (`v[i] = w`), the owner
      // stays frozen — the same law the moved binding obeys (reads observe,
      // writes go through the view).
      if (this.frozenBlocks(stmt.target.object) !== undefined) {
        this.error(
          `cannot write through '${this.fieldPathSpelling(stmt.target.object)}': a slice view is live over this region — element writes under a live view are refused; write through the view itself ('v[i] = w')`,
          stmt.target.object.span,
          "E0216",
        );
        this.checkExpr(stmt.target.index, undefined);
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      const objectType = this.checkExpr(stmt.target.object, undefined);
      if (objectType.kind === "error") {
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      if (objectType.kind === "bytes") {
        const it = this.checkExpr(stmt.target.index, this.ctx.i32);
        this.unify(it, this.ctx.i32, stmt.target.index.span, "Bytes index");
        if (stmt.op === "=") {
          const vt = this.checkExpr(stmt.value, this.ctx.i32);
          if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
            this.unify(vt, this.ctx.i32, stmt.value.span, "assigning to a Bytes element", stmt.value);
          }
          return this.ctx.unit;
        }
        // Compound assignment: the element reads as i32 and writes back as
        // i32, so the operator rule is the plain i32 one.
        const shift = stmt.op === "<<=" || stmt.op === ">>=";
        const valueType = this.checkExpr(stmt.value, shift ? undefined : this.ctx.i32);
        this.checkCompoundAssign(stmt, stmt.op, this.ctx.i32, valueType, stmt.value.span);
        return this.ctx.unit;
      }
      // Fixed-array element write: the same E0215 literal law as the read —
      // a compile-time integer literal in 0..N, out of range refused (there
      // is no runtime bounds check behind the store). No `mut` needed: like
      // every index write, the place is written in place, and for a fixed
      // array that place is the binding's own members (or the containing
      // object's inline words) — no reference moves.
      if (isFixArray(objectType)) {
        const fa = objectType.def.fixArray!;
        const literal = this.literalIndexValue(stmt.target.index);
        if (literal === undefined) {
          this.error(
            `a fixed-array index must be a compile-time integer literal in 0..${fa.n - 1}: '[${typeName(fa.elem)}; ${fa.n}]' has no runtime indexing — iterate the elements with 'for v in arr', or copy to a heap array with 'arr.toArray()' when the index is computed`,
            stmt.target.index.span,
            "E0215",
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        if (literal < 0 || literal >= fa.n) {
          this.error(
            `fixed-array index ${literal} is out of range for '[${typeName(fa.elem)}; ${fa.n}]': valid indexes are 0..${fa.n - 1}, and the check is a compile-time law (E0215) — there is no runtime trap to recover from`,
            stmt.target.index.span,
            "E0215",
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        const elemType = fa.elem;
        if (stmt.op === "=") {
          const vt = this.checkExpr(stmt.value, elemType);
          this.unify(vt, elemType, stmt.value.span, "assigning to a fixed-array element");
          return this.ctx.unit;
        }
        // Compound assignment: scalar elements only — a whole-group element
        // (`[[i32; 2]; 2]`'s element) has no operator of its own to dispatch
        // (no impl can be written on the '[T; N]' spelling), so the operator
        // rule is the element type's plain one. A nested-array element is
        // refused with the same wording the heap Array's element would take.
        if (isFixArray(elemType)) {
          this.error(
            `cannot apply '${stmt.op}' to a fixed-array element of type '${typeName(elemType)}': a fixed array has no arithmetic of its own — write the element copies out, or store them in an 'Array' with 'toArray()' first`,
            stmt.value.span,
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        const shift = stmt.op === "<<=" || stmt.op === ">>=";
        const valueType = this.checkExpr(stmt.value, shift ? undefined : elemType);
        this.checkCompoundAssign(stmt, stmt.op, elemType, valueType, stmt.value.span);
        return this.ctx.unit;
      }
      if (isSlice(objectType)) {
        // `s[i] = v`: the view's own check (`0 <= i < s.len`, the kind-1
        // record) then the write through (owner, start + i). Writes need no
        // `mut` — the slice is the mutable window the same way `a[i] = v`
        // writes through the array object. A `Slice[byte]` write takes i32
        // (low eight bits stored) or `byte`, Bytes.set's own law; a slice
        // over Array[T] takes the element type with the ordinary move law
        // (the array owns the stored reference afterwards).
        const elem = objectType.def.slice.elem;
        const it = this.checkExpr(stmt.target.index, this.ctx.i32);
        this.unify(it, this.ctx.i32, stmt.target.index.span, "Slice index");
        if (stmt.op === "=") {
          if (elem.kind === "prim" && elem.name === "byte") {
            const vt = this.checkExpr(stmt.value, this.ctx.i32);
            if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
              this.unify(vt, this.ctx.i32, stmt.value.span, "assigning to a Bytes-view element", stmt.value);
            }
          } else {
            const vt = this.checkExpr(stmt.value, elem);
            this.unify(vt, elem, stmt.value.span, "assigning to a slice element");
          }
          return this.ctx.unit;
        }
        // Compound: the element reads as its own type (a `Slice[byte]`
        // element reads as `byte`, the same element law Array[byte]'s
        // compound form follows; the write-back keeps the low eight bits).
        const shift = stmt.op === "<<=" || stmt.op === ">>=";
        const valueType = this.checkExpr(stmt.value, shift ? undefined : elem);
        this.checkCompoundAssign(stmt, stmt.op, elem, valueType, stmt.value.span);
        return this.ctx.unit;
      }
      if (objectType.kind !== "array") {
        const hint =
          objectType.kind === "map"
            ? "use m.set(k, v) to write a map entry"
            : "only Array[T] and Bytes values support index assignment";
        this.error(
          `cannot assign into a value of type '${typeName(objectType)}' by index; ${hint}`,
          stmt.target.object.span,
        );
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      const it = this.checkExpr(stmt.target.index, this.ctx.i32);
      this.unify(it, this.ctx.i32, stmt.target.index.span, "Array index");
      if (stmt.op === "=") {
        const valueType = this.checkExpr(stmt.value, objectType.elem);
        this.unify(valueType, objectType.elem, stmt.value.span, "assigning to an array element");
        return this.ctx.unit;
      }
      // Compound assignment: same operand rule as the binary operator.
      const shift = stmt.op === "<<=" || stmt.op === ">>=";
      const valueType = this.checkExpr(stmt.value, shift ? undefined : objectType.elem);
      this.checkCompoundAssign(stmt, stmt.op, objectType.elem, valueType, stmt.value.span);
      return this.ctx.unit;
    }

    // Field assignment
    const fieldTarget = stmt.target;
    // The field-path freeze: a write through a chain that is (or leads
    // into) a live view's path would rewrite a slot the view's lifetime
    // leans on — `img.data = other` releases the viewed array, and a write
    // to an intermediate hop (`img.inner = other` under a view over
    // `img.inner.data`) drops the object holding it. Sibling slots
    // (`img.w = ...`) stay writable.
    if (this.frozenBlocksForTarget(fieldTarget.object, fieldTarget.field) !== undefined) {
      this.error(
        `cannot assign to '${this.fieldPathSpelling(fieldTarget.object)}.${fieldTarget.field}': a slice view is live over this field chain — rewriting it would release or replace the region the view borrows; wait for the view's scope to end`,
        fieldTarget.fieldSpan,
        "E0216",
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    const objFrozen = this.frozenBlocks(fieldTarget.object);
    if (objFrozen !== undefined) this.frozenNavDepth++;
    const objectType = this.checkExpr(fieldTarget.object, undefined);
    if (objFrozen !== undefined) this.frozenNavDepth--;
    if (objectType.kind === "error") {
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    // The parser's recovery placeholder for a missing field name: the
    // expectation's diagnostic already named the spot, so the resolution
    // stays silent — no user-facing message ever quotes '<error>'.
    if (fieldTarget.field === RECOVERY_NAME) {
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    // Tuples are immutable: no field-by-field assignment, even on a `let mut`
    // tuple. A new tuple replaces the old one whole.
    if (objectType.kind === "struct" && objectType.def.isTuple) {
      this.error(
        "tuple fields are immutable; bind a new tuple instead",
        fieldTarget.fieldSpan,
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    if (objectType.kind !== "struct") {
      this.error(
        `cannot access field '${fieldTarget.field}' on non-struct type '${typeName(objectType)}'`,
        fieldTarget.fieldSpan,
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    const field = objectType.def.fields.find((f) => f.name === fieldTarget.field);
    if (field === undefined) {
      this.error(
        `struct '${objectType.def.name}' has no field '${fieldTarget.field}'${this.didYouMean(fieldTarget.field, objectType.def.fields.map((f) => f.name))}`,
        fieldTarget.fieldSpan,
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    if (stmt.op === "=") {
      const valueType = this.checkExpr(stmt.value, field.type);
      this.unify(valueType, field.type, stmt.value.span, `assigning to field '${fieldTarget.field}'`, stmt.value);
      return this.ctx.unit;
    }
    // Compound assignment: same operand rule as the binary operator.
    const shift = stmt.op === "<<=" || stmt.op === ">>=";
    const valueType = this.checkExpr(stmt.value, shift ? undefined : field.type);
    this.checkCompoundAssign(stmt, stmt.op, field.type, valueType, stmt.value.span);
    return this.ctx.unit;
  }

  /**
   * `loop { BODY }` as an EXPRESSION — the divergence loop's value law. The
   * body checks like a loop body (unit, re-entered every iteration), labels
   * resolve like `while`'s and `for`'s, and the loop's VALUE is the join of
   * its break exits: every `break EXPR;` targeting this loop contributes
   * EXPR's type and every bare `break;` (plain or labeled) contributes unit,
   * all exits unified against the first contribution (two different types
   * refuse, naming the law). When no break targets this loop its value is
   * never observed — a body with no `break` anywhere (closures excluded, the
   * conservative `containsBreak` scan `exprDiverges` reads) is PROVEN
   * divergence and the loop answers the expected type exactly like the other
   * diverging forms, with no `never` type materialized. The resolved
   * contributions land in `loopValueTypes` for the lowerer: it decides there
   * whether the loop-result local exists and what type it rides.
   */
  private checkLoopExpr(expr: LoopExpr, expected: RhoType | undefined): RhoType {
    // The scope pushed next and the body block are re-entered every iteration,
    // so bindings declared at this depth or deeper are re-initialized before
    // any closure site in the body runs (see `loopScopes`).
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(expr);
    // The break-value join record: the break sites contributing to this
    // loop's value register here while the body checks (the target
    // resolution is the loop stack's, so only breaks that exit THIS loop
    // land in the record — a break inside a nested loop contributes to that
    // loop's record, never this one).
    const record: LoopBreakRecord = { valued: false, expected };
    this.loopValueTypes.set(expr, record);
    // Definite assignment: the body runs one or more times, but the loop has
    // no exit but break/return — when it CAN exit, it exits on an arbitrary
    // iteration, so the pre-loop flow state is what survives at the exits
    // (conservative by design, the same law the other loops check).
    const flowBefore = new Set(this.assignedFlow);
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(expr);
      this.checkBlock(expr.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(expr.body, this.ctx.unit, "loop body");
    }
    this.assignedFlow = flowBefore;
    this.popLoopLabel(expr);
    this.loopScopes.pop();
    this.popScope();
    if (record.joinType !== undefined) {
      // The break sites already unified every contribution against the first
      // one; the answer the enclosing position sees is the record's join (a
      // loop whose only exits are bare breaks hands out unit).
      return record.joinType;
    }
    // No break targeted this loop: the value is never observed. The
    // never-observed law answers the expected type (unit when there is none).
    return expected ?? this.ctx.unit;
  }

  private checkWhileStmt(stmt: WhileStmt): RhoType {
    if (stmt.letPattern !== undefined) {
      return this.checkWhileLetStmt(stmt);
    }
    const condType = this.checkExpr(stmt.cond, this.ctx.bool);
    this.unify(condType, this.ctx.bool, stmt.cond.span, "while condition");
    // The scope pushed next and the body block are re-entered every iteration,
    // so bindings declared at this depth or deeper are re-initialized before
    // any closure site in the body runs (see `loopScopes`).
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(stmt);
    // Definite assignment: the body runs zero or more times, so an
    // initialization inside it is never definite at the loop's exit — the
    // pre-loop flow state is what survives (conservative by design).
    const flowBefore = new Set(this.assignedFlow);
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(stmt);
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
    }
    this.assignedFlow = flowBefore;
    this.popLoopLabel(stmt);
    this.loopScopes.pop();
    this.popScope();
    return this.ctx.unit;
  }

  /**
   * `while let PATTERN = EXPR { ... }` — the loop that runs its body only
   * while the pattern matches, re-evaluating the expression at the top of
   * every iteration. The pattern must be REFUTABLE (an irrefutable one could
   * never end the loop, and `while true` is the honest spelling), its
   * bindings are fresh per iteration and live in the body only, and the
   * label/break/continue and definite-assignment laws are the plain `while`
   * ones. The lowerer replays the dispatch through the ordinary match
   * machinery, so the resolved pattern goes into `patternInfo` like a match
   * arm's.
   */
  private checkWhileLetStmt(stmt: WhileStmt): RhoType {
    const pattern = stmt.letPattern!;
    const scrutineeType = this.checkExpr(stmt.cond, undefined);
    if (scrutineeType.kind === "error") {
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
    } else if (!isMatchableScrutinee(scrutineeType)) {
      this.error(
        `'while let' scrutinee must be an enum, a struct or a matchable primitive type, found '${typeName(scrutineeType)}'`,
        stmt.cond.span,
        "E0204",
      );
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
    } else {
      const before = this.diagnostics.length;
      const resolved = this.resolvePattern(pattern, scrutineeType, false);
      this.patternInfo.set(pattern, resolved);
      // A pattern error already reported leaves the irrefutability check
      // unrun — one refusal per pattern, the same law the match arms keep.
      if (this.diagnostics.length === before && patternIsIrrefutable(resolved, scrutineeType)) {
        this.error(
          `'while let' pattern is irrefutable: it matches every value of '${typeName(scrutineeType)}', so the loop can only exit through 'break'; write 'while true' instead`,
          pattern.span,
          "E0204",
        );
      }
    }
    // The scope pushed next and the body block are re-entered every iteration
    // (the pattern's bindings re-bind per iteration), so bindings declared at
    // this depth or deeper are re-initialized before any closure site in the
    // body runs (see `loopScopes`).
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(stmt);
    this.declarePatternBindings(this.patternInfo.get(pattern)!, pattern.span);
    // Definite assignment: the body runs zero or more times, so an
    // initialization inside it is never definite at the loop's exit — the
    // pre-loop flow state is what survives (conservative by design).
    const flowBefore = new Set(this.assignedFlow);
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(stmt);
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
    }
    this.assignedFlow = flowBefore;
    this.popLoopLabel(stmt);
    this.loopScopes.pop();
    this.popScope();
    return this.ctx.unit;
  }

  /**
   * Register a loop's label in the enclosing function's label stack, so
   * `break`/`continue` inside the body (however deeply nested in inner loops)
   * can resolve it. A label must be unique among the loops currently
   * enclosing: reusing an enclosing loop's name would make `break name`
   * ambiguous to readers, so it is rejected instead of silently shadowed.
   */
  private pushLoopLabel(stmt: WhileStmt | LoopExpr | ForStmt): void {
    if (this.fnCtx === undefined || stmt.label === undefined) return;
    if (this.fnCtx.labels.some((l) => l.name === stmt.label)) {
      this.error(
        `label '${stmt.label}' is already used by an enclosing loop; label names must be unique down the nesting`,
        stmt.labelSpan ?? stmt.span,
      );
    }
    this.fnCtx.labels.push({ name: stmt.label, node: stmt });
  }

  private popLoopLabel(stmt: WhileStmt | LoopExpr | ForStmt): void {
    if (this.fnCtx === undefined || stmt.label === undefined) return;
    this.fnCtx.labels.pop();
  }

  /** Nearest enclosing loop with the given label, or undefined. */
  private resolveLoopLabel(
    name: string,
  ): { name: string; node: WhileStmt | LoopExpr | ForStmt } | undefined {
    if (this.fnCtx === undefined) return undefined;
    for (let i = this.fnCtx.labels.length - 1; i >= 0; i--) {
      if (this.fnCtx.labels[i]!.name === name) return this.fnCtx.labels[i];
    }
    return undefined;
  }

  /**
   * `for v in range_or_collection { body }`: the loop variable is immutable,
   * its type is the range bound type (both bounds must be the same integer-like
   * type), the array element type, the `Set[T]` element type, the `(K, V)`
   * pair type for `Map[K, V]`, or `byte` for `Bytes`. The iterable is checked
   * but the bounds and the collection expression are evaluated once, at loop
   * entry (a property of the lowering, not of this check).
   */
  /**
   * The element type one collection iterable yields — the classification the
   * plain `for` and both zip sides share (so the two shapes the zip refuses
   * name the zip law where they differ, and everything else states its law
   * once). `zipSide` is 0 for the plain form, 1/2 for the zip side.
   */
  private collectionElemType(expr: Expr, zipSide: 0 | 1 | 2): RhoType {
    const iterType = this.checkExpr(expr, undefined);
    if (iterType.kind === "error") {
      return { kind: "error" };
    }
    if (isFixArray(iterType)) {
      if (zipSide !== 0) {
        // The zip rides the index loop with two bounds checked; a fixed
        // array's own for-loop unrolls element-wise, a different shape.
        this.error(
          "the zip form rides the index loop: a fixed array's 'for' unrolls element-wise — iterate it alone ('for v in arr') or through a slice",
          expr.span,
          "E0200",
        );
        return { kind: "error" };
      }
      // `for v in arr` over a fixed array: the loop lowers as an unrolled
      // element sequence (N straight-line bindings, one per element, in
      // element order), so the loop variable's type is the element type.
      return iterType.def.fixArray!.elem;
    }
    if (iterType.kind === "array") {
      return iterType.elem;
    }
    if (iterType.kind === "set") {
      // The loop walks the live table's slots (the fail-fast modification
      // rule); the element type is the set's.
      return iterType.elem;
    }
    if (iterType.kind === "map") {
      // `for (k, v) in m` / `for kv in m`: the loop variable is a (K, V)
      // pair. Lowering walks the live table, binding the entry's fields
      // directly (the flat form allocates nothing).
      return this.ctx.tupleType([iterType.key, iterType.val]);
    }
    if (isSlice(iterType)) {
      // `for v in s` rides the ordinary index-loop lowering: the cursor
      // walks 0..s.len (the view's own window), each element reads through
      // (owner, start + cursor) with the view's own bounds check. The
      // element type is the view's — `Slice[byte]` yields bytes. A view
      // handed in from a call (`for v in grid.rows(i)`) rides the
      // caller-scope law: the owner argument was a binding, frozen against
      // mutation at the call, and its scope contains the loop.
      return iterType.def.slice.elem;
    }
    if (iterType.kind === "bytes") {
      return this.ctx.byte;
    }
    if (iterType.kind === "prim" && iterType.name === "string") {
      // The loop decodes in place: one cursor rides the byte offsets, each
      // iteration decodes one scalar under the chars() law.
      return this.ctx.char;
    }
    this.error(
      `cannot iterate a value of type '${typeName(iterType)}'; only Array[T] values, Set[T] values, Map[K, V] values, Bytes values, string values and integer ranges can be iterated`,
      expr.span,
    );
    return { kind: "error" };
  }

  private checkForStmt(stmt: ForStmt): RhoType {
    const zipping = stmt.second !== undefined;
    let varType: RhoType;
    if (stmt.iterable.kind === "range") {
      if (zipping) {
        this.error(
          "the zip form iterates collections: a range's counter is its own loop variable — write 'for a, b in xs, ys' over two collections, or a plain range for-loop beside one",
          stmt.iterable.start.span,
          "E0200",
        );
        varType = { kind: "error" };
      } else {
        // The end bound adapts an unsuffixed integer literal to the start's type.
        const startType = this.checkExpr(stmt.iterable.start, undefined);
        const endType = this.checkExpr(stmt.iterable.end, startType);
        if (startType.kind === "error" || endType.kind === "error") {
          varType = { kind: "error" };
        } else if (!isIntLike(startType) || !isIntLike(endType)) {
          const badIsStart = !isIntLike(startType);
          const badType = badIsStart ? startType : endType;
          const badSpan = badIsStart ? stmt.iterable.start.span : stmt.iterable.end.span;
          this.error(
            `for range bounds must be integer types (i32, i64 or byte), found '${typeName(badType)}'`,
            badSpan,
          );
          varType = { kind: "error" };
        } else if (!typesEqual(startType, endType)) {
          this.error(
            `for range bounds must have the same type: '${typeName(startType)}' and '${typeName(endType)}'`,
            stmt.iterable.end.span,
          );
          varType = { kind: "error" };
        } else {
          varType = startType;
        }
      }
    } else {
      varType = this.collectionElemType(stmt.iterable.expr, zipping ? 1 : 0);
    }

    let secondType: RhoType | undefined;
    if (stmt.second !== undefined) {
      if (stmt.second.iterable.kind === "range") {
        this.error(
          "the zip form iterates collections: a range's counter is its own loop variable — write 'for a, b in xs, ys' over two collections, or a plain range for-loop beside one",
          stmt.second.iterable.start.span,
          "E0200",
        );
        secondType = { kind: "error" };
      } else {
        secondType = this.collectionElemType(stmt.second.iterable.expr, 2);
      }
    }

    this.forVarTypes.set(stmt, varType);
    if (stmt.second !== undefined && secondType !== undefined) {
      this.forZipTypes.set(stmt, [varType, secondType]);
    }
    // The loop variable is re-bound every iteration, so it (and anything
    // declared deeper) is freshly initialized before each closure site; a
    // move-capture of a binding declared outside this depth is rejected.
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(stmt);
    this.declareForBindings(stmt, varType);
    // Definite assignment: same law as the while loop — assignments inside
    // the body never count as definite at the loop's exit.
    const flowBefore = new Set(this.assignedFlow);
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(stmt);
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
    }
    this.assignedFlow = flowBefore;
    this.popLoopLabel(stmt);
    this.loopScopes.pop();
    this.popScope();
    return this.ctx.unit;
  }

  /**
   * Declare the loop variable(s) of a `for`: a single name, a destructured
   * (k, v) pair, and optionally the element's index binding (`for i, v in
   * items`), which is an immutable i32 over collection iterables only.
   */
  private declareForBindings(stmt: ForStmt, varType: RhoType): void {
    if (stmt.second !== undefined) {
      // The zip form binds exactly two plain element names, one per sequence
      // (the parser refuses every other header shape). Both ride `for mut`
      // the same way the single binding does.
      const secondType = this.forZipTypes.get(stmt)?.[1] ?? { kind: "error" as const };
      this.declareLocal(stmt.name, varType, stmt.mutVars === true, stmt.nameSpan);
      this.declareLocal(stmt.second.name, secondType, stmt.mutVars === true, stmt.second.nameSpan);
      return;
    }
    if (stmt.indexName !== undefined) {
      if (stmt.iterable.kind === "range") {
        this.error(
          "a range 'for' already binds its counter as the loop variable; drop the ', i' index binding",
          stmt.indexNameSpan ?? stmt.span,
        );
      } else {
        // The index stays an immutable counter even under `for mut` — the
        // modifier relaxes the ELEMENT bindings only.
        this.declareLocal(stmt.indexName, this.ctx.i32, false, stmt.indexNameSpan ?? stmt.span);
        this.forIndexNames.set(stmt, stmt.indexName);
      }
    }
    if (stmt.destructure === undefined) {
      this.declareLocal(stmt.name, varType, stmt.mutVars === true, stmt.nameSpan);
      return;
    }
    const pat = stmt.destructure;
    if (isFixArray(varType)) {
      this.error(
        `cannot destructure the loop variable of type '${typeName(varType)}': a pattern binds a tuple's fields, and a fixed array is a sequence of same-typed elements — bind the element whole ('for v in arr') and read its members/indexes from 'v'`,
        pat.span,
        "E0204",
      );
      // Declare nothing for the pattern; error recovery continues.
      return;
    }
    const def = varType.kind === "struct" && varType.def.isTuple ? varType.def : undefined;
    if (def !== undefined && pat.elems.length !== def.fields.length) {
      this.error(
        `pattern binds ${pat.elems.length} name(s), but the loop variable '${typeName(varType)}' has ${def.fields.length} field(s)`,
        pat.span,
        "E0204",
      );
    }
    if (def !== undefined) {
      this.declareDestructureElems(pat.elems, def, stmt.mutVars === true);
    }
  }

  private checkReturnStmt(stmt: ReturnStmt): RhoType {
    const retType = this.fnCtx !== undefined ? this.fnCtx.sig.returnType : this.ctx.unit;
    if (stmt.value === undefined) {
      if (!typesEqual(retType, this.ctx.unit)) {
        this.error(
          `return in function '${this.fnCtx?.sig.name ?? "?"}' must return a value of type '${typeName(retType)}'`,
          stmt.span,
        );
      }
      return this.ctx.unit;
    }
    const valueType = this.checkExpr(stmt.value, retType);
    this.unify(valueType, retType, stmt.value.span, "return value", stmt.value);
    // The phase-2 slice-return law: the returned view must root at one of
    // this function's parameters (a local-rooted view dangles at return).
    if (valueType.kind !== "error" && isSlice(retType)) {
      this.enforceSliceReturnLaw(stmt.value, stmt.value.span);
    }
    return this.ctx.unit;
  }

  private checkBreakStmt(stmt: BreakStmt): RhoType {
    if (stmt.label !== undefined) {
      // A labeled break never carries a value (the parser never builds one);
      // it exits contributing unit, so it joins the target loop's record as
      // the unit contribution.
      const target = this.resolveLoopLabel(stmt.label);
      if (target === undefined) {
        this.error(
          `'break' label '${stmt.label}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it`,
          stmt.labelSpan ?? stmt.span,
        );
      } else {
        this.labelTargets.set(stmt, target.node);
        if (stmt.value !== undefined) {
          // Unreachable through the parser; a defensive shape keeps the join
          // law total should a recovery path synthesize one.
          this.recordBreakContribution(target.node, stmt, true);
        } else {
          this.recordBreakContribution(target.node, stmt, false);
        }
      }
      return this.ctx.unit;
    }
    // A bare break targets the innermost enclosing loop.
    const innermost = this.fnCtx !== undefined
      ? this.fnCtx.loopStack[this.fnCtx.loopStack.length - 1]
      : undefined;
    if (innermost === undefined) {
      // A bare identifier that resolves to nothing speaks in the label voice
      // (the parse resolved it as the value because no enclosing loop carries
      // the name — a typo'd label, or a label across a closure boundary).
      if (
        stmt.value !== undefined &&
        stmt.value.kind === "IdentExpr" &&
        this.lookupLocal(stmt.value.name) === undefined
      ) {
        this.error(
          `'break' label '${stmt.value.name}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it — a lone identifier that names no label is the value the break hands out`,
          stmt.value.span,
          "E0200",
        );
        return this.ctx.unit;
      }
      this.error("'break' outside of a loop", stmt.span);
      return this.ctx.unit;
    }
    if (stmt.value !== undefined) {
      if (innermost.kind !== "LoopExpr") {
        // A bare identifier that resolves to nothing speaks in the label
        // voice (the parse resolved it as the value because no enclosing
        // loop carries the name — a typo'd label, not a value). Anything
        // else is the value law: while/for exit with no value.
        if (stmt.value.kind === "IdentExpr" && this.lookupLocal(stmt.value.name) === undefined) {
          this.error(
            `'break' label '${stmt.value.name}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it — a lone identifier that names no label is the value the break hands out`,
            stmt.value.span,
            "E0200",
          );
          return this.ctx.unit;
        }
        this.error(
          `a 'break' with a value needs a 'loop': 'while' and 'for' exit with no value — hand the result out of 'loop { ... break EXPR; ... }'`,
          stmt.value.span,
          "E0200",
        );
        // Still check the value (error recovery keeps one refusal per site).
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      this.recordBreakContribution(innermost, stmt, true);
      return this.ctx.unit;
    }
    this.recordBreakContribution(innermost, stmt, false);
    return this.ctx.unit;
  }

  /**
   * Land one break's contribution in its target loop's join record. A valued
   * break checks its value against the loop's expected type (the same
   * guidance an annotated initializer gives a literal) and joins it against
   * the first contribution's type; a bare break (plain or labeled)
   * contributes unit. Two different exit types refuse at the offending
   * break's span, naming the law.
   */
  private recordBreakContribution(target: WhileStmt | LoopExpr | ForStmt, stmt: BreakStmt, hasValue: boolean): void {
    if (target.kind !== "LoopExpr") return; // while/for exits carry no value
    const record = this.loopValueTypes.get(target);
    if (record === undefined) return; // error recovery: the loop check never ran
    if (!hasValue || stmt.value === undefined) {
      const unit = this.ctx.unit;
      if (record.joinType === undefined) {
        record.joinType = unit;
      } else if (record.joinType.kind !== "error" && !typesEqual(unit, record.joinType)) {
        this.error(
          `this 'break' exits with no value (unit), but an earlier 'break' handed out '${typeName(record.joinType)}' — every exit of a 'loop' must agree on the value it hands out`,
          stmt.span,
          "E0200",
        );
      }
      return;
    }
    const valueDiagsBefore = this.diagnostics.length;
    const valueType = this.checkExpr(stmt.value, record.expected);
    // A lone identifier that resolves to nothing speaks in the label voice:
    // the parse resolved it as the value (no enclosing loop carries the
    // name), so a typo'd label surfaces as an undefined variable — re-voice
    // that one diagnostic, naming both the label rule and the value law.
    if (
      stmt.value.kind === "IdentExpr" &&
      this.diagnostics.length > valueDiagsBefore &&
      this.diagnostics[this.diagnostics.length - 1]!.message ===
        `undefined variable '${stmt.value.name}'`
    ) {
      this.diagnostics[this.diagnostics.length - 1]!.message =
        `'break' label '${stmt.value.name}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it — a lone identifier that names no label is the value the break hands out`;
    }
    const valueErrored = this.diagnostics.length > valueDiagsBefore;
    if (record.joinType === undefined) {
      // A break value that already reported its own refusal poisons the
      // join: the loop answers `error`, so the enclosing position's own
      // unification stays silent (one refusal per mistake).
      record.joinType = valueErrored ? { kind: "error" } : valueType;
      record.valued = !valueErrored;
    } else if (!valueErrored && valueType.kind !== "error" && record.joinType.kind !== "error") {
      this.unify(valueType, record.joinType, stmt.value.span, "'break' value");
    }
  }

  private checkContinueStmt(stmt: ContinueStmt): RhoType {
    if (stmt.label !== undefined) {
      const target = this.resolveLoopLabel(stmt.label);
      if (target === undefined) {
        this.error(
          `'continue' label '${stmt.label}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it`,
          stmt.labelSpan ?? stmt.span,
        );
      } else {
        this.labelTargets.set(stmt, target.node);
      }
      return this.ctx.unit;
    }
    if (this.fnCtx === undefined || this.fnCtx.loopDepth === 0) {
      this.error("'continue' outside of a loop", stmt.span);
    }
    return this.ctx.unit;
  }

  /**
   * The exact divergence walk behind the must-return law: like
   * `blockDiverges`, but a statement-position `loop` counts as diverging when
   * its resolved join record carries NO contribution — no `break` targeted
   * the loop, so control can never fall out of it (every `break` in its body
   * belongs to an inner loop). The conservative scan misses that shape (it
   * counts any `break`); this one reads the records the body check filled.
   * Closures are skipped: their bodies are separate functions with their own
   * label scopes.
   */
  private blockProvenDivergingExact(block: BlockExpr): boolean {
    for (const stmt of block.stmts) {
      if (
        stmt.kind === "ReturnStmt" ||
        stmt.kind === "BreakStmt" ||
        stmt.kind === "ContinueStmt"
      ) {
        return true;
      }
      if (stmt.kind === "ExprStmt") {
        if (this.exprProvenDivergingExact(stmt.expr)) return true;
      }
    }
    return block.tail !== undefined && this.exprProvenDivergingExact(block.tail);
  }

  private exprProvenDivergingExact(expr: Expr): boolean {
    switch (expr.kind) {
      case "BlockExpr":
        return this.blockProvenDivergingExact(expr);
      case "LoopExpr":
        return this.loopValueTypes.get(expr)?.joinType === undefined;
      case "IfExpr":
        if (expr.elseBranch === undefined) return false;
        if (!this.blockProvenDivergingExact(expr.thenBranch)) return false;
        return expr.elseBranch.kind === "IfExpr"
          ? this.exprProvenDivergingExact(expr.elseBranch)
          : this.blockProvenDivergingExact(expr.elseBranch);
      case "MatchExpr":
        return expr.arms.every(
          (arm) =>
            arm.guard === undefined &&
            (arm.body.kind === "BlockExpr" || arm.body.kind === "IfExpr" || arm.body.kind === "MatchExpr" || arm.body.kind === "LoopExpr"
              ? this.exprProvenDivergingExact(arm.body)
              : false),
        );
      default:
        return false;
    }
  }

  // ------------------------------------------------------------------
  // Function bodies
  // ------------------------------------------------------------------

  checkFnBody(decl: FnDecl, sig: FnSignature): void {
    const prevModule = this.currentModule;
    this.currentModule = moduleOfName(sig.name);
    this.fnCtx = { sig, loopDepth: 0, labels: [], loopStack: [] };
    // The phase-2 slice-return law's seat: a slice-returning signature
    // opens the body law — every `return` of a slice value and the body's
    // tail must root their view chains at one of THESE parameters, and the
    // recorded owners land on the signature for the call sites when the
    // body check ends. Closures never set this (their slice-typed
    // signatures refuse before the body runs).
    const paramIndexById = new Map<number, number>();
    if (isSlice(sig.returnType) && !sig.isExport && sig.extern === undefined) {
      this.fnCtx.sliceReturn = { paramIndexById, ownerParams: new Set<number>() };
    }
    this.bareParamBoundsById = new Map();
    // Parameters count as assigned; a function body starts from an empty
    // flow set (deferred bindings are per-function).
    const outerFlow = this.assignedFlow;
    this.assignedFlow = new Set();
    this.pushScope();
    let paramIndex = 0;
    for (const param of sig.params) {
      // The mutable parameter bindings: a `mut self` receiver (the borrowed
      // view the mut-self design reserves — mutable but never moveable) and,
      // under the one mutability law, an ordinary parameter declared
      // `mut name: T` whose body writes through it (field writes, builtin
      // mutators, index writes). Everything else — plain parameters, `for`
      // variables — stays immutable.
      const isMutSelfRecv = sig.mutSelf === true && param.name === "self";
      const astParam = decl.params[paramIndex];
      const isMutBinding = astParam !== undefined && astParam.mutBinding === true;
      this.declareLocal(param.name, param.type, isMutSelfRecv || isMutBinding, param.nameSpan, undefined, false, true);
      if (this.fnCtx.sliceReturn !== undefined) {
        const declaredParam = this.scope[this.scope.length - 1]!.get(param.name);
        if (declaredParam !== undefined) {
          this.fnCtx.sliceReturn.paramIndexById.set(declaredParam.id, paramIndex);
        }
      }
      paramIndex++;
      if (isMutSelfRecv) {
        const declared = this.scope[this.scope.length - 1]!.get(param.name);
        if (declared !== undefined) declared.isMutSelfRecv = true;
      }
      // Record which parameters stand for a bounded type parameter of the
      // instance being checked, keyed by binding id so a shadowing `let` in
      // the body does not inherit the bound rules.
      const bounds = this.instanceParamBounds?.get(param.name);
      if (bounds !== undefined) {
        const local = this.scope[this.scope.length - 1]!.get(param.name);
        if (local !== undefined) this.bareParamBoundsById.set(local.id, bounds);
      }
    }
    const bodyType = this.checkBlock(decl.body, sig.returnType, "function body");

    // A non-unit function must produce its result either via a tail expression,
    // via at least one return statement, or via PROVEN divergence: a body that
    // can never fall off its end (a `loop` without a `break`, or a body ending
    // in a diverging expression) needs no tail return — the fall-through value
    // is unreachable, which is what this rule guards against. The proof
    // refines the conservative `blockDiverges` scan with the resolved break
    // targets: a `loop` NO break targeted (its record carries no
    // contribution) never falls out — every `break` in its body belongs to an
    // inner loop — so it diverges exactly, the same answer its own type gave.
    if (
      decl.body.tail === undefined &&
      bodyType.kind !== "error" &&
      !typesEqual(this.ctx.unit, sig.returnType) &&
      !containsReturn(decl.body) &&
      !blockDiverges(decl.body) &&
      !this.blockProvenDivergingExact(decl.body)
    ) {
      this.error(
        `function '${sig.name}' must return a value of type '${typeName(sig.returnType)}'`,
        decl.body.span,
      );
    }

    this.popScope();
    this.assignedFlow = outerFlow;
    // The body's answer to the phase-2 law lands on the signature: the
    // parameter indices every returned view rooted at. A legal body has at
    // least one (every slice return registered its owners); an empty set
    // only ever follows already-reported errors.
    const activeSliceReturn = this.fnCtx?.sliceReturn;
    if (activeSliceReturn !== undefined) {
      sig.sliceReturnOwnerParams = activeSliceReturn.ownerParams;
    }
    this.fnCtx = undefined;
    this.currentModule = prevModule;
  }
}

// ----------------------------------------------------------------------
// Tuple equality support
// ----------------------------------------------------------------------

/**
 * The first element type of `def` that does not support `==`, or undefined
 * when every element does. Equality is defined for non-unit primitives and,
 * recursively, for tuples whose elements all support it; struct/enum elements
 * are rejected even when an `impl Eq` exists (element comparisons inside a
 * synthesized tuple comparison are not wired for user impls).
 */
function firstUnsupportedTupleElem(def: StructDef): RhoType | undefined {
  for (const field of def.fields) {
    const t = field.type;
    if (t.kind === "prim" && t.name !== "unit") continue;
    if (t.kind === "struct" && t.def.isTuple && firstUnsupportedTupleElem(t.def) === undefined) {
      continue;
    }
    return t;
  }
  return undefined;
}

/**
 * The first element type of `t` that does not support the builtin structural
 * equality the `==`/`!=` operators answer for the collections, or undefined
 * when every element does. The law is the tuple comparison's own, spelled
 * once for every structural carrier: non-unit primitives (string included),
 * `Bytes`, and recursively tuples, `Array[T]` and `[T; N]` whose elements all
 * support it. Struct/enum elements are refused even when an `impl Eq` exists
 * (element comparisons inside a synthesized comparison are not wired for
 * user impls — the tuple law's own boundary, mirrored here).
 */
/**
 * The integer literal range law: the signed ranges, with no wrap window. A
 * literal — a leading '-' folded in by the parser — must fit its type's
 * signed domain: i32 -2147483648..2147483647, i64's full domain, byte
 * 0..255. The unsigned domain is its own row: a `u32` literal ranges
 * 0..4294967295 — so `0xFFFFFFFF` spells legally as a u32 (hex and decimal
 * range-check identically; there is no bit-pattern window under a signed
 * type). The old i32 window that accepted 0..4294967295 and wrapped
 * `2147483648` into `-2147483648` silently is gone.
 */
const I32_MIN = -2147483648n;
const I32_MAX = 2147483647n;
const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;
const BYTE_MAX = 255n;
const U32_MAX = 4294967295n;
const U16_MAX = 65535n;
const I8_MIN = -128n;
const I8_MAX = 127n;
const I16_MIN = -32768n;
const I16_MAX = 32767n;
const U64_MAX = 18446744073709551615n;
const I32_RANGE_TEXT = "-2147483648..2147483647";
const I64_RANGE_TEXT = "-9223372036854775808..9223372036854775807";
const U32_RANGE_TEXT = "0..4294967295";
const U64_RANGE_TEXT = "0..18446744073709551615";
const U16_RANGE_TEXT = "0..65535";
const I8_RANGE_TEXT = "-128..127";
const I16_RANGE_TEXT = "-32768..32767";

/** True when `value` (a unary minus folded in, so possibly negative) fits `name`'s range. */
function intFits(value: bigint, name: string): boolean {
  switch (name) {
    case "i32":
      return value >= I32_MIN && value <= I32_MAX;
    case "i64":
      return value >= I64_MIN && value <= I64_MAX;
    case "byte":
      return value >= 0n && value <= BYTE_MAX;
    case "u32":
      return value >= 0n && value <= U32_MAX;
    case "u64":
      return value >= 0n && value <= U64_MAX;
    case "u16":
      return value >= 0n && value <= U16_MAX;
    case "i8":
      return value >= I8_MIN && value <= I8_MAX;
    case "i16":
      return value >= I16_MIN && value <= I16_MAX;
    case "f32":
    case "f64":
      return true; // the expectation-driven check accepts any integer spelling
    default:
      return false;
  }
}

/** The out-of-range message for `name`: it names the range the code refuses. */
function intRangeMessage(raw: string, name: string): string {
  const range =
    name === "i32"
      ? I32_RANGE_TEXT
      : name === "i64"
        ? I64_RANGE_TEXT
        : name === "u32"
          ? U32_RANGE_TEXT
          : name === "u64"
            ? U64_RANGE_TEXT
            : name === "u16"
              ? U16_RANGE_TEXT
              : name === "i8"
                ? I8_RANGE_TEXT
                : name === "i16"
                  ? I16_RANGE_TEXT
                  : "0..255";
  return `integer literal ${raw} is out of range for ${name} (${range})`;
}

/**
 * The clause the mismatched-operand error appends when the pair is an
 * integer with a float: no widening edge crosses the int/float line, so the
 * refusal names the explicit spellings instead of leaving the newcomer at
 * the cast's door unhinted.
 */
function intFloatMixHint(left: RhoType, right: RhoType): string {
  const mixed = (isIntLike(left) && isFloatLike(right)) || (isFloatLike(left) && isIntLike(right));
  return mixed
    ? " — integers and floats never mix implicitly; cast one side with 'as' first"
    : "";
}

function firstUnsupportedEqElem(t: RhoType): RhoType | undefined {
  switch (t.kind) {
    case "prim":
      return t.name === "unit" ? t : undefined;
    case "bytes":
      return undefined;
    case "array":
      return firstUnsupportedEqElem(t.elem);
    case "struct": {
      const fa = t.def.fixArray;
      if (fa !== undefined) return firstUnsupportedEqElem(fa.elem);
      // A slice compares through its element: Slice[T] == needs T ==, the
      // same law Array[T] == spells.
      if (t.def.slice !== undefined) return firstUnsupportedEqElem(t.def.slice.elem);
      // A value struct (an inline group element, or the compared value
      // itself in a nested carrier) supports the structural law member-wise
      // — its fields are non-heap by the eligibility rule, so every member
      // is a scalar or another group and recurses here.
      if (t.def.value === true) {
        for (const m of valueStructMembers(t.def)) {
          const bad = firstUnsupportedEqElem(m.type);
          if (bad !== undefined) return bad;
        }
        return undefined;
      }
      if (!t.def.isTuple) return t;
      return firstUnsupportedTupleElem(t.def);
    }
    default:
      return t;
  }
}

// ----------------------------------------------------------------------
// Pattern coverage analysis (unreachable arms + exhaustiveness)
// ----------------------------------------------------------------------

/**
 * Attach the legacy single-payload `binding` view to a variant pattern info
 * (see `PatternInfo`); compiler code itself only reads `fields`.
 */
function withLegacyBinding(info: Extract<PatternInfo, { kind: "variant" }>): PatternInfo {
  if (info.fields.length === 1) {
    const field = info.fields[0]!;
    const type = info.def.variants[info.variantIndex]!.payloads[0]!;
    if (field.kind === "bind") {
      info.binding = { name: field.name, type, isWildcard: false };
    } else if (field.kind === "wildcard") {
      info.binding = { name: "_", type, isWildcard: true };
    }
  }
  return info;
}

/**
 * Incremental state for the one-pass unreachable-arm warning in
 * `checkMatchExpr`. Each field mirrors a question the pairwise
 * `patternCovers`/`coveredByAny` form could ask about the earlier arms, so a
 * single forward pass answers every check the pairwise form could without
 * re-walking the arm prefix per arm:
 *
 *  - `sawTopTotal`: an earlier top-level `_`/binding arm exists. Every later
 *    unguarded arm gets the dedicated "already matches everything" wording;
 *    it outranks the plain unreachable check, exactly as before. Only
 *    top-level arms count — an or-pattern arm has kind `or` even when an
 *    alternative is a `_`.
 *  - `sawAltTotal`: an earlier or-pattern arm has a `_`/binding alternative
 *    (through nested ors). Such a coverer reaches its wildcard alternative
 *    for every target shape, so it takes every value of any column and every
 *    later unguarded arm is unreachable.
 *  - `sawColumnTotal`: an earlier top-level arm satisfies `fieldFullyCovers`
 *    against the scrutinee type — a jointly-total or-pattern (`Some(_) |
 *    None`, `true | false`), a full single-variant enum pattern, a full
 *    struct pattern. Only `_`/binding targets consult whole-column coverage,
 *    which is exactly where `patternCovers` calls `fieldFullyCovers`.
 *  - `seenLit` / `seenRange`: keys of earlier literal/range arms and of
 *    or-alternatives (recursively); a literal target is covered iff its key
 *    was seen, ranges likewise, since `patternCovers` answers plain key
 *    equality for those shapes. Keys are identity strings (`"i32:5"`), so
 *    Set membership is the same `===` comparison the pairwise form used.
 *  - `variantBuckets` / `structBuckets`: earlier coverer patterns of the same
 *    top-level shape, keyed by def identity — the same identity comparison
 *    `patternCovers` performs — with or-alternatives decomposed into them. A
 *    variant/struct target falls back to pairwise `patternCovers` inside its
 *    bucket: structural cover checks are inherently pairwise within one
 *    shape and distinct-variant arms are the rare case, while the hot
 *    literal-dispatch shape never enters them. An or-target needs no bucket:
 *    every non-wildcard coverer shape answers false against an or target, so
 *    only the total flags above can cover it, as in the pairwise form.
 */
interface UnreachableState {
  sawTopTotal: boolean;
  sawAltTotal: boolean;
  sawColumnTotal: boolean;
  seenLit: Set<string>;
  seenRange: Set<string>;
  variantBuckets: Map<EnumDef, PatternInfo[][]>;
  structBuckets: Map<StructDef, PatternInfo[]>;
}

/** The bucket of earlier variant coverers for `def`'s `variantIndex` slot. */
function variantBucket(st: UnreachableState, def: EnumDef, variantIndex: number): PatternInfo[] {
  let perVariant = st.variantBuckets.get(def);
  if (perVariant === undefined) {
    perVariant = def.variants.map(() => []);
    st.variantBuckets.set(def, perVariant);
  }
  return perVariant[variantIndex]!;
}

/**
 * Fold one unguarded coverer pattern into `st` so later arms can ask whether
 * it takes them. `type` is the column type the pattern matches against (the
 * scrutinee type at top level; payload/field types never reach a top-level
 * fold) — only the `fieldFullyCovers` probe reads it. Or-alternatives
 * decompose recursively: `patternCovers` answers an or coverer by scanning
 * its alternatives, so recording each alternative where its own shape belongs
 * reproduces those answers exactly. An arm that was already warned still
 * folds, because the pairwise form kept it in the earlier set.
 */
function foldCoverer(info: PatternInfo, type: RhoType, st: UnreachableState, topLevel: boolean): void {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      // A top-level `_`/binding triggers the dedicated wording for every
      // later arm; the same shape nested in an or merely covers everything.
      if (topLevel) st.sawTopTotal = true;
      else st.sawAltTotal = true;
      return;
    case "lit":
      st.seenLit.add(info.key);
      return;
    case "range":
      st.seenRange.add(info.key);
      return;
    case "variant":
      variantBucket(st, info.def, info.variantIndex).push(info);
      // `sawColumnTotal` only mirrors `fieldFullyCovers` calls on top-level
      // arms — the only shapes the pairwise form ever passed to it as
      // coverers (nested alternatives act through `patternCovers` recursion
      // instead, i.e. through the buckets).
      if (topLevel && fieldFullyCovers(info, type)) st.sawColumnTotal = true;
      return;
    case "struct": {
      let bucket = st.structBuckets.get(info.def);
      if (bucket === undefined) {
        bucket = [];
        st.structBuckets.set(info.def, bucket);
      }
      bucket.push(info);
      if (topLevel && fieldFullyCovers(info, type)) st.sawColumnTotal = true;
      return;
    }
    case "or":
      if (topLevel && fieldFullyCovers(info, type)) st.sawColumnTotal = true;
      for (const alt of info.alts) foldCoverer(alt, type, st, false);
      return;
    case "at":
      // The binding never constrains: the at-pattern covers exactly what its
      // sub-pattern covers, so the fold rides the inner shape (a top-level
      // `x @ _` is the total coverer its inner wildcard is).
      foldCoverer(info.inner, type, st, topLevel);
      return;
    case "slice":
      // A slice pattern never folds: over the dynamic shapes its length is a
      // run-time question, and the fixed-array case stays conservative (no
      // two slice arms are ever compared pairwise).
      return;
    case "guarded":
      // Guarded arms never fold: they are skipped before this call, and no
      // nested pattern is ever guarded.
      return;
  }
}

/**
 * Whether the unguarded arm `info` is entirely taken by the earlier unguarded
 * arms recorded in `st` — the one-pass equivalent of the pairwise
 * `coveredByAny(info, earlier)` for a non-top-total earlier set (the
 * "previous arm matches everything" case is `sawTopTotal`, checked by the
 * caller first). Literal/range targets answer from the key sets, `_`/binding
 * targets from `sawColumnTotal`, or-targets from the total flags alone, and
 * variant/struct targets from pairwise `patternCovers` within their bucket —
 * every check the pairwise form could answer true is still performed, and
 * the checks skipped are exactly those `patternCovers` answers false on by
 * shape mismatch.
 */
function unreachableByEarlier(info: PatternInfo, type: RhoType, st: UnreachableState): boolean {
  // An earlier or-pattern with a `_`/binding alternative takes every value of
  // any column, whatever shape this target has (for `_`/binding targets that
  // is `fieldFullyCovers` answering true, for every other shape it is the
  // wildcard alternative answering true in `patternCovers`).
  if (st.sawAltTotal) return true;
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return st.sawColumnTotal;
    case "lit":
      return st.seenLit.has(info.key);
    case "range":
      return st.seenRange.has(info.key);
    case "variant": {
      const bucket = st.variantBuckets.get(info.def)?.[info.variantIndex];
      return bucket !== undefined && bucket.some((c) => patternCovers(c, info, type));
    }
    case "struct": {
      const bucket = st.structBuckets.get(info.def);
      return bucket !== undefined && bucket.some((c) => patternCovers(c, info, type));
    }
    case "or":
      // Only a wildcard coverer can take an or-target, and wildcards are
      // exactly `sawTopTotal`/`sawAltTotal`, checked before this point.
      return false;
    case "at":
      // The at-target matches what its sub-pattern matches, so the earlier
      // arms answer the inner shape's question (a literal after `x @ 5`).
      return unreachableByEarlier(info.inner, type, st);
    case "slice":
      return false; // conservative: no two slice arms are ever compared
    case "guarded":
      return false; // unreachable: guarded arms are skipped as targets
  }
}

/**
 * Whether `coverer` matches every value that `target` can match, both taken
 * against the same column type. `_` and bindings cover everything; a literal
 * only re-covers the identical literal; a range only re-covers the identical
 * range; variant patterns cover per variant with recursive slot comparison;
 * struct patterns cover per struct with recursive field comparison; an
 * or-pattern covers when its alternatives jointly cover; a guarded pattern
 * never covers (its guard may be false).
 */
function patternCovers(coverer: PatternInfo, target: PatternInfo, type: RhoType): boolean {
  if (coverer.kind === "guarded") return false;
  // A wildcard/bind target matches every value of the column, so the question
  // reduces to whether the coverer covers the whole type (an or-pattern may
  // do so jointly even when no single alternative does).
  if (target.kind === "wildcard" || target.kind === "bind") {
    return fieldFullyCovers(coverer, type);
  }
  // An at-target matches what its sub-pattern matches.
  if (target.kind === "at") return patternCovers(coverer, target.inner, type);
  switch (coverer.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "or":
      return coverer.alts.some((alt) => patternCovers(alt, target, type));
    case "at":
      return patternCovers(coverer.inner, target, type);
    case "slice":
      // Conservative: a slice coverer re-covers no other arm.
      return false;
    case "lit":
      return target.kind === "lit" && coverer.key === target.key;
    case "range":
      return target.kind === "range" && coverer.key === target.key;
    case "variant": {
      if (target.kind !== "variant") return false;
      if (coverer.def !== target.def || coverer.variantIndex !== target.variantIndex) return false;
      const payloads = coverer.def.variants[coverer.variantIndex]!.payloads;
      for (let i = 0; i < payloads.length; i++) {
        const c = coverer.fields[i] ?? { kind: "wildcard" as const };
        const t = target.fields[i] ?? { kind: "wildcard" as const };
        if (!patternCovers(c, t, payloads[i]!)) return false;
      }
      return true;
    }
    case "struct": {
      if (target.kind !== "struct") return false;
      if (coverer.def !== target.def) return false;
      return coverer.def.fields.every((field, i) =>
        patternCovers(
          coverer.fields[i] ?? { kind: "wildcard" },
          target.fields[i] ?? { kind: "wildcard" },
          field.type,
        ),
      );
    }
  }
}

/**
 * Whether a top-level arm pattern fully covers variant `index` of `def`
 * (matches every possible value of that variant). The per-variant rule stays
 * conservative: nested literals and ranges only partially cover a variant, so
 * a plain pattern (or catch-all) for that variant is still required.
 */
function armCoversVariant(info: PatternInfo, index: number, def: EnumDef): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "or":
      return info.alts.some((alt) => armCoversVariant(alt, index, def));
    case "at":
      return armCoversVariant(info.inner, index, def);
    case "variant":
      if (info.def !== def || info.variantIndex !== index) return false;
      return def.variants[index]!.payloads.every((payload, slot) =>
        fieldFullyCovers(info.fields[slot] ?? { kind: "wildcard" }, payload),
      );
    default:
      // Guarded arms, literals, ranges and struct patterns never cover an
      // enum variant entirely.
      return false;
  }
}

/**
 * Whether a (possibly nested) pattern fully covers every value of `type`:
 * `_`/bindings do; literals, ranges and guarded patterns never; a variant
 * pattern only when the enum has exactly one variant and every slot pattern
 * fully covers its slot type; a struct pattern only when every field pattern
 * fully covers its field type — a `..` rest fills the unlisted slots with
 * wildcards, so the named fields alone decide. An or-pattern covers when its alternatives
 * cover jointly: over an enum, the union of the variants its alternatives
 * fully cover must be every variant; over bool, `true` and `false` must each
 * be matched; elsewhere one alternative must cover alone.
 */
function fieldFullyCovers(info: PatternInfo, type: RhoType): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "at":
      return fieldFullyCovers(info.inner, type);
    case "or":
      if (type.kind === "enum") {
        return type.def.variants.every((_variant, index) =>
          info.alts.some((alt) => armCoversVariant(alt, index, type.def)),
        );
      }
      if (type.kind === "prim" && type.name === "bool") {
        return (
          info.alts.some((alt) => matchesBoolValue(alt, true)) &&
          info.alts.some((alt) => matchesBoolValue(alt, false))
        );
      }
      return info.alts.some((alt) => fieldFullyCovers(alt, type));
    case "variant":
      return (
        type.kind === "enum" &&
        info.def === type.def &&
        type.def.variants.length === 1 &&
        info.variantIndex === 0 &&
        type.def.variants[0]!.payloads.every((payload, slot) =>
          fieldFullyCovers(info.fields[slot] ?? { kind: "wildcard" }, payload),
        )
      );
    case "struct":
      return (
        type.kind === "struct" &&
        info.def === type.def &&
        info.def.fields.every((field, slot) =>
          fieldFullyCovers(info.fields[slot] ?? { kind: "wildcard" }, field.type),
        )
      );
    default:
      return false;
  }
}

/**
 * Whether an arm pattern matches every value of `type`: the top-level
 * coverage test for struct and primitive scrutinees, where coverage does not
 * decompose into variants. Wildcards and bindings cover; struct patterns
 * cover when every field they name does (a `..` rest imposes no constraint);
 * or-patterns when one alternative covers; guards, literals and ranges never.
 */
function coversWholeType(info: PatternInfo, type: RhoType): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "or":
      return info.alts.some((alt) => coversWholeType(alt, type));
    case "at":
      return coversWholeType(info.inner, type);
    case "struct":
      return fieldFullyCovers(info, type);
    default:
      return false;
  }
}

/**
 * The scrutinee types the match machinery (and `if let` / `while let`)
 * accepts: the enum/struct/primitive shapes every pattern form reads, plus
 * `Array[T]` — the slice patterns' dynamic array shape (a `Slice[T]` or a
 * fixed array IS a struct, already inside the `struct` arm).
 */
function isMatchableScrutinee(type: RhoType): boolean {
  return (
    type.kind === "enum" || type.kind === "struct" || type.kind === "prim" || type.kind === "array"
  );
}

/**
 * The entry-point shapes a `main` may return: a bare status (`i32`, `i64`,
 * `unit`) or a `Result` over one. The Result case returns the
 * `[okType, errType]` pair for the shape checks and the lowerer's epilogue.
 * Everything else is undefined, which is the checker's "main must ..." error.
 */
function mainStatusShape(
  type: RhoType,
): "i32" | "i64" | "unit" | [RhoType, RhoType] | undefined {
  if (type.kind === "prim" && (type.name === "i32" || type.name === "i64" || type.name === "unit")) {
    return type.name;
  }
  return resultMainShape(type);
}

/** The `Result[T, E]` pair behind a main return type, or undefined. */
export function resultMainShape(type: RhoType): [RhoType, RhoType] | undefined {
  if (
    type.kind === "enum" &&
    type.def.genericBase === "Result" &&
    type.def.typeArgs !== undefined &&
    type.def.typeArgs.length === 2
  ) {
    return [type.def.typeArgs[0]!, type.def.typeArgs[1]!];
  }
  return undefined;
}

/**
 * Whether ONE pattern matches every value of its type — the refutability
 * question `if let` and `while let` ask. This is exactly the match
 * exhaustiveness question with a single arm, so it goes through the same
 * joint-coverage machinery (`matrixCovers`): a wildcard, a binding, an
 * or-pattern with a total alternative, a struct pattern whose every field
 * covers, `true | false` over a bool, and an or-pattern whose alternatives
 * jointly cover an enum's variants are all irrefutable.
 */
function patternIsIrrefutable(info: PatternInfo, type: RhoType): boolean {
  return matrixCovers([[info]], [type], { left: 20000 }) === true;
}

// ---------------------------------------------------------------------------
// Joint exhaustiveness over the pattern matrix.
//
// The single-arm tests above answer "does ONE pattern cover the whole type";
// they cannot see that several arms of one shape jointly cover it
// (`Outer.W(Inner.A)` + `Outer.W(Inner.B)` alongside `Outer.Z`). The decision
// procedure is Maranget's: run the arms as the rows of a matrix over the
// scrutinee's columns, and specialize column by column — a constructor
// column (an enum, bool, struct, tuple or fixed array) splits the rows per
// constructor and recurses on the sub-columns WITH the rest of each row, so
// the cross-column correlations survive; an open column (integer, string,
// float and char literals, ranges, the collection and reference types) has
// no enumerable constructors, so coverage stands only when the
// wildcard-headed rows alone cover the remaining columns — literal, range
// and guarded heads never contribute, the same law the single-arm tests
// apply.
//
// The struct path this replaces expanded each field column independently,
// asking per column "is it jointly covered by some arm?" — which accepted
// matches like `P { a: true, b: false } | P { a: false, b: true }` over
// `struct P { a: bool, b: bool }`: every column jointly covered, yet no
// value covered, because the arm covering `a: true` is not the arm covering
// `b: true`. The matrix form is exact for the enumerable columns, so it
// accepts strictly less: every match it accepts finds an arm for each of
// its values, and every match the per-column form PROVED (a total arm, or
// columns covered by one and the same arm) it still proves.
//
// `budget` bounds the recursion on adversarial shapes (deep nesting over
// wide enums); exhausting it answers "not proven", which is exactly the
// pre-joint behavior for the shapes it protects against.
//
// A refusal carries a WITNESS when the uncovered value's shape is made only
// of enumerable constructors: the failing specialization threads the
// missing vector back up, wrapping each constructor around its
// sub-witness. An open column never names its head — the law gives it no
// finite enumeration, and the wildcard-headed rows were dropped exactly
// where the named value would have to avoid them — so a witness that
// reaches one is dropped and the message falls back to the standard shape.
// An empty matrix names the missing vector with wildcards: no row matches
// anything there, so any values work.
// ---------------------------------------------------------------------------

interface ExhaustBudget {
  left: number;
}

/** One row of the pattern matrix: one pattern per column, aligned to `types`. */
type MatrixRow = PatternInfo[];

/**
 * The shape one matrix column takes in the uncovered value a refusal names.
 * Built only from enumerable constructors — bool literals, enum variants,
 * struct/tuple/fixed-array products — with wildcards for the columns no
 * surviving row constrains (an empty matrix matches nothing, so any value
 * works there).
 */
type WitnessEntry =
  | { kind: "wildcard" }
  | { kind: "bool"; value: boolean }
  | { kind: "variant"; def: EnumDef; variantIndex: number; payloads: WitnessEntry[] }
  | { kind: "product"; def: StructDef; fields: WitnessEntry[] };

/** `n` unconstrained column entries, the shape a wildcard row expands to. */
function wildcards(n: number): PatternInfo[] {
  return Array.from({ length: n }, () => ({ kind: "wildcard" }) as PatternInfo);
}

/**
 * Whether some matrix row matches every value vector of `types`: the
 * exhaustiveness question for the arms' rows. Returns `true` when covered,
 * `false` when not proven (the budget ran out, or an open column aborts the
 * witness), or the uncovered value's witness vector — one entry per column
 * of `types` — when the refusal names a shape.
 */
function matrixCovers(
  rows: MatrixRow[],
  types: RhoType[],
  budget: ExhaustBudget,
): boolean | WitnessEntry[] {
  // A row of nothing but wildcards matches every value vector.
  if (
    rows.some((row) =>
      row.every((p) => p === undefined || p.kind === "wildcard" || p.kind === "bind"),
    )
  ) {
    return true;
  }
  // No rows at all: no arm matches anything, so the missing vector is free.
  if (rows.length === 0) {
    return types.map(() => ({ kind: "wildcard" }) as WitnessEntry);
  }
  if (budget.left <= 0) return false;
  budget.left -= 1;
  const head = types[0]!;
  const rest = types.slice(1);
  if (head.kind === "enum") {
    const def = head.def;
    for (let index = 0; index < def.variants.length; index++) {
      const variant = def.variants[index]!;
      const spec = rows.flatMap((row) => specializeVariant(row[0], index, def, row.slice(1)));
      const sub = matrixCovers(spec, [...variant.payloads, ...rest], budget);
      if (sub !== true) {
        if (Array.isArray(sub)) {
          return [
            {
              kind: "variant",
              def,
              variantIndex: index,
              payloads: sub.slice(0, variant.payloads.length),
            },
            ...sub.slice(variant.payloads.length),
          ];
        }
        return false;
      }
    }
    return true;
  }
  if (head.kind === "prim" && head.name === "bool") {
    for (const v of [true, false]) {
      const spec = rows.flatMap((row) => specializeBool(row[0], v, row.slice(1)));
      const sub = matrixCovers(spec, rest, budget);
      if (sub !== true) {
        if (Array.isArray(sub)) return [{ kind: "bool", value: v }, ...sub];
        return false;
      }
    }
    return true;
  }
  if (head.kind === "struct") {
    // A struct, a tuple and a fixed array are one single-constructor product:
    // the specialization expands the column into its field columns.
    const def = head.def;
    const fieldTypes = def.fields.map((field) => field.type);
    const spec = rows.flatMap((row) => specializeProduct(row[0], def, row.slice(1)));
    const sub = matrixCovers(spec, [...fieldTypes, ...rest], budget);
    if (sub !== true) {
      if (Array.isArray(sub)) {
        return [
          { kind: "product", def, fields: sub.slice(0, fieldTypes.length) },
          ...sub.slice(fieldTypes.length),
        ];
      }
      return false;
    }
    return true;
  }
  // An open column: the default matrix keeps the wildcard-headed rows alone.
  // Its failure names no head value (see the section comment), so no witness
  // survives this case.
  const spec = rows.flatMap((row) => specializeDefault(row[0], row.slice(1)));
  return matrixCovers(spec, rest, budget) === true;
}

/**
 * The rows a head pattern contributes when the column is an enum and the
 * specialization targets variant `index`: a wildcard row expands to
 * wildcards over the payload columns, a matching variant row hands its
 * payload patterns down, an or row expands per alternative, an at row rides
 * its inner shape, and every other head matches no value of this variant
 * and contributes none (a guarded arm may fall through; a literal, a struct
 * or a slice cannot match an enum value). `tail` is the rest of the row —
 * the columns after this one — carried through unchanged, which is what
 * keeps the cross-column correlations alive.
 */
function specializeVariant(
  head: PatternInfo | undefined,
  index: number,
  def: EnumDef,
  tail: PatternInfo[],
): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") {
    return [wildcards(def.variants[index]!.payloads.length).concat(tail)];
  }
  switch (head.kind) {
    case "at":
      return specializeVariant(head.inner, index, def, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeVariant(alt, index, def, tail));
    case "variant":
      if (head.def !== def || head.variantIndex !== index) return [];
      return [
        def.variants[index]!.payloads
          .map((_payload, slot) => head.fields[slot] ?? ({ kind: "wildcard" }) as PatternInfo)
          .concat(tail),
      ];
    default:
      return [];
  }
}

/**
 * The rows a head pattern contributes when the column is bool and the
 * specialization targets value `v`: a wildcard row rides through, a bool
 * literal matches or not, ors expand per alternative, ats ride their inner
 * shape, and every other head matches no bool and contributes none.
 */
function specializeBool(
  head: PatternInfo | undefined,
  v: boolean,
  tail: PatternInfo[],
): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") return [tail];
  switch (head.kind) {
    case "at":
      return specializeBool(head.inner, v, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeBool(alt, v, tail));
    case "lit":
      return head.lit.kind === "BoolLitExpr" && head.lit.value === v ? [tail] : [];
    default:
      return [];
  }
}

/**
 * The rows a head pattern contributes when the column is a struct, a tuple
 * or a fixed array — one single-constructor product, so the specialization
 * is unconditional: a wildcard row expands to wildcards over the field
 * columns, a struct-pattern row hands its field patterns down (a `..` rest
 * already filled the unlisted slots with wildcards), a slice row IS the
 * fixed array's constructor spelling (its prefix hands the element patterns
 * down; a `..` rest leaves the absorbed slots unconstrained; without the
 * fixed length — or at a length the checker already refused — it matches no
 * value of this column and contributes none), ors expand per alternative,
 * ats ride their inner shape, and every other head matches no value of this
 * struct and contributes none.
 */
function specializeProduct(
  head: PatternInfo | undefined,
  def: StructDef,
  tail: PatternInfo[],
): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") {
    return [wildcards(def.fields.length).concat(tail)];
  }
  switch (head.kind) {
    case "at":
      return specializeProduct(head.inner, def, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeProduct(alt, def, tail));
    case "struct":
      if (head.def !== def) return [];
      return [
        def.fields
          .map((_field, slot) => head.fields[slot] ?? ({ kind: "wildcard" }) as PatternInfo)
          .concat(tail),
      ];
    case "slice":
      if (head.fix === undefined || head.fix.n !== def.fields.length) return [];
      if (head.rest === undefined && head.prefix.length !== head.fix.n) return [];
      return [
        def.fields
          .map((_field, slot) => head.prefix[slot] ?? ({ kind: "wildcard" }) as PatternInfo)
          .concat(tail),
      ];
    default:
      return [];
  }
}

/**
 * The rows a head pattern contributes when the column is an open type: only
 * the unconstrained heads ride through (wildcards and bindings, ats riding
 * their inner shape, or-expansions included) — a literal, a range or any
 * constrained shape heads a row that covers part of the domain only, and
 * the open column has no enumerable constructors to specialize on, so the
 * row contributes nothing and coverage stands only if what remains covers
 * the rest.
 */
function specializeDefault(head: PatternInfo | undefined, tail: PatternInfo[]): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") return [tail];
  switch (head.kind) {
    case "at":
      return specializeDefault(head.inner, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeDefault(alt, tail));
    default:
      return [];
  }
}

/**
 * Whether the enum variant `index` is covered by the column `patterns`
 * jointly: the specialization on that variant (wildcard rows and the
 * variant's own rows, or-expansions included) must cover the payload
 * columns with the rest of each row intact — the same question the match
 * on the variant's payload tuple would ask.
 */
function variantJointlyCovered(
  patterns: PatternInfo[],
  index: number,
  def: EnumDef,
  budget: ExhaustBudget,
): boolean {
  const spec = patterns.flatMap((p) => specializeVariant(p, index, def, []));
  return matrixCovers(spec, [...def.variants[index]!.payloads], budget) === true;
}

/**
 * The printed shape of a witness entry: `_`, a bool literal, a variant with
 * its payload shapes, a tuple's parenthesized elements, a fixed array's
 * bracketed elements, or a struct with its field shapes. Names only what
 * the witness law proves (see the section comment): every named position is
 * an enumerable constructor or a column no surviving row constrains.
 */
function witnessText(entry: WitnessEntry): string {
  switch (entry.kind) {
    case "wildcard":
      return "_";
    case "bool":
      return entry.value ? "true" : "false";
    case "variant": {
      const variant = entry.def.variants[entry.variantIndex]!;
      if (variant.payloads.length === 0) return variant.name;
      return `${variant.name}(${entry.payloads.map(witnessText).join(", ")})`;
    }
    case "product": {
      const texts = entry.fields.map(witnessText);
      if (entry.def.fixArray !== undefined) return `[${texts.join(", ")}]`;
      if (entry.def.isTuple === true) return `(${texts.join(", ")})`;
      return `${entry.def.name} { ${entry.def.fields
        .map((field, slot) => `${field.name}: ${texts[slot]}`)
        .join(", ")} }`;
    }
  }
}

/**
 * Whether a pattern definitely matches the bool value `v` — used for the
 * bool exhaustiveness rule, where covering `true` and `false` separately is
 * enough (and `true | false` in one or-pattern covers both).
 */
function matchesBoolValue(info: PatternInfo, v: boolean): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "at":
      return matchesBoolValue(info.inner, v);
    case "or":
      return info.alts.some((alt) => matchesBoolValue(alt, v));
    case "lit":
      return info.lit.kind === "BoolLitExpr" && info.lit.value === v;
    default:
      return false;
  }
}

/**
 * Collect the bindings of a resolved pattern: name -> type. Or-patterns are
 * transparent (their alternatives' bindings belong to the enclosing or as
 * well), which is sound because the checker enforces equal name sets and
 * types across alternatives.
 */
function orBindings(info: PatternInfo): Map<string, RhoType> {
  const out = new Map<string, RhoType>();
  collectBindings(info, out);
  return out;
}

function collectBindings(info: PatternInfo, out: Map<string, RhoType>): void {
  switch (info.kind) {
    case "bind":
      out.set(info.name, info.type);
      return;
    case "variant":
    case "struct":
      for (const field of info.fields) collectBindings(field, out);
      return;
    case "or":
      for (const alt of info.alts) collectBindings(alt, out);
      return;
    case "at":
      out.set(info.name, info.type);
      collectBindings(info.inner, out);
      return;
    case "slice":
      for (const elemInfo of info.prefix) collectBindings(elemInfo, out);
      if (info.rest?.name !== undefined && info.rest.type !== undefined) {
        out.set(info.rest.name, info.rest.type);
      }
      return;
    case "guarded":
      collectBindings(info.inner, out);
      return;
    default:
      return;
  }
}

/** Check whether a block unconditionally diverges via return/break/continue. */
/**
 * Whether control can never fall out of `block`: it returns, breaks, or
 * continues on every path. The checker types such blocks as the expected
 * type (their fall-through value is unreachable); the lowerer uses the same
 * predicate to know when a match arm's completed path is provably dead.
 */
export function blockDiverges(block: BlockExpr): boolean {
  for (const stmt of block.stmts) {
    if (
      stmt.kind === "ReturnStmt" ||
      stmt.kind === "BreakStmt" ||
      stmt.kind === "ContinueStmt"
    ) {
      return true;
    }
    if (stmt.kind === "ExprStmt" && exprDiverges(stmt.expr)) {
      return true;
    }
  }
  return block.tail !== undefined && exprDiverges(block.tail);
}

/**
 * Whether any `break` appears in `block` — the predicate that decides a
 * `loop`'s divergence. Closures are EXCLUDED: a break inside a closure
 * targets the closure's own loops (the label law — a closure body starts
 * with an empty label stack), never the loop whose divergence is being
 * decided. Everything else descends: nested loops, if branches, match arms
 * and guard expressions all may name this loop through a label.
 */
function containsBreak(block: BlockExpr): boolean {
  for (const stmt of block.stmts) {
    if (stmt.kind === "BreakStmt") return true;
    if (stmt.kind === "WhileStmt" && containsBreak(stmt.body)) return true;
    if (stmt.kind === "ForStmt" && containsBreak(stmt.body)) return true;
    if (stmt.kind === "ExprStmt" && exprContainsBreak(stmt.expr)) return true;
  }
  return false;
}

function exprContainsBreak(expr: Expr): boolean {
  switch (expr.kind) {
    case "BlockExpr":
      return containsBreak(expr);
    case "LoopExpr":
      return containsBreak(expr.body);
    case "ClosureExpr":
      // The closure's breaks belong to the closure's own loop scope.
      return false;
    case "IfExpr":
      return (
        exprContainsBreak(expr.cond) ||
        containsBreak(expr.thenBranch) ||
        (expr.elseBranch !== undefined &&
          (expr.elseBranch.kind === "IfExpr"
            ? exprContainsBreak(expr.elseBranch)
            : containsBreak(expr.elseBranch)))
      );
    case "MatchExpr":
      if (exprContainsBreak(expr.scrutinee)) return true;
      return expr.arms.some(
        (arm) =>
          (arm.guard !== undefined && exprContainsBreak(arm.guard)) ||
          exprContainsBreak(arm.body),
      );
    default:
      return false;
  }
}

function exprDiverges(expr: Expr): boolean {
  if (expr.kind === "BlockExpr") return blockDiverges(expr);
  if (expr.kind === "LoopExpr") {
    // A `loop` whose body carries no `break` anywhere is proven divergence,
    // exactly like the transfer statements (closures excluded — see
    // containsBreak). The conservative scan drives the dead-code and
    // must-return predicates; the loop's own TYPE answers through the
    // resolved break targets in checkLoopExpr.
    return !containsBreak(expr.body);
  }
  if (expr.kind === "IfExpr" && expr.elseBranch !== undefined) {
    const thenDiv = blockDiverges(expr.thenBranch);
    const elseDiv =
      expr.elseBranch.kind === "IfExpr"
        ? exprDiverges(expr.elseBranch)
        : blockDiverges(expr.elseBranch);
    return thenDiv && elseDiv;
  }
  if (expr.kind === "MatchExpr") {
    // A match diverges only when every arm provably does: an unguarded arm
    // whose body diverges. A guarded arm may fall through to the next arm,
    // so its arm never counts, and an arm reached after a guarded arm is
    // reachable only conditionally — conservative, like the arm-completed
    // rule the lowerer uses.
    return expr.arms.every((arm) => arm.guard === undefined && exprDiverges(arm.body));
  }
  return false;
}

/**
 * The plain-literal text of an assertion message, when the message is one: a
 * string literal with no interpolations. (An interpolation always carries at
 * least one embedded expression by construction, so an InterpStringExpr never
 * counts — it takes the template path the assertion-builtin cases of
 * tryCheckBuiltinFn record; any other expression is the E0200 refusal.)
 */
function staticStringLiteral(expr: Expr): string | undefined {
  return expr.kind === "StringLitExpr" ? expr.value : undefined;
}

/**
 * Approximate termination check: does the block contain any return statement?
 */
function containsReturn(block: BlockExpr): boolean {
  for (const stmt of block.stmts) {
    if (stmt.kind === "ReturnStmt") return true;
    if (stmt.kind === "WhileStmt" && containsReturn(stmt.body)) return true;
    if (stmt.kind === "ForStmt" && containsReturn(stmt.body)) return true;
    if (stmt.kind === "ExprStmt" && exprContainsReturn(stmt.expr)) return true;
  }
  return false;
}

function exprContainsReturn(expr: Expr): boolean {
  switch (expr.kind) {
    case "BlockExpr":
      return containsReturn(expr);
    case "ClosureExpr":
      // A return inside a closure returns from the closure, not from the
      // function whose body is being analyzed here.
      return false;
    case "IfExpr":
      return (
        exprContainsReturn(expr.cond) ||
        containsReturn(expr.thenBranch) ||
        (expr.elseBranch !== undefined &&
          (expr.elseBranch.kind === "IfExpr"
            ? exprContainsReturn(expr.elseBranch)
            : containsReturn(expr.elseBranch)))
      );
    case "MatchExpr": {
      if (exprContainsReturn(expr.scrutinee)) return true;
      return expr.arms.some((arm) => exprContainsReturn(arm.body));
    }
    case "BinaryExpr":
      return exprContainsReturn(expr.left) || exprContainsReturn(expr.right);
    case "UnaryExpr":
      return exprContainsReturn(expr.operand);
    case "CallExpr":
      return expr.args.some((arg) => exprContainsReturn(arg));
    case "FieldExpr":
      return exprContainsReturn(expr.object);
    case "StructLitExpr":
      return (
        expr.fields.some((field) => exprContainsReturn(field.value)) ||
        (expr.base !== undefined && exprContainsReturn(expr.base))
      );
    default:
      return false;
  }
}

// ----------------------------------------------------------------------
// Generic monomorphization helpers
// ----------------------------------------------------------------------

/**
 * Deep-clone a function declaration AST. Monomorphized bodies are checked one
 * clone per instantiation: the checker's per-node type maps (`typeOf`,
 * `localTypes`, ...) are keyed by node identity, so each instance needs its
 * own nodes. AST nodes are plain data, so a structural copy is exact.
 */
function deepCloneAst<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(deepCloneAst) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = deepCloneAst(v);
    }
    return out as T;
  }
  return value;
}

/** Whether a type expression mentions any of the given type parameter names. */
function typeExprMentionsAny(te: TypeExpr, names: readonly string[]): boolean {
  if (te.kind === "FnTypeExpr") {
    return te.params.some((p) => typeExprMentionsAny(p, names)) || typeExprMentionsAny(te.ret, names);
  }
  if (te.kind === "TupleTypeExpr") {
    return te.elems.some((e) => typeExprMentionsAny(e, names));
  }
  if (te.kind !== "NamedType") return false;
  if (te.typeArgs.length === 0) return names.includes(te.name);
  return te.typeArgs.some((arg) => typeExprMentionsAny(arg, names));
}

/**
 * Visit every type annotation written inside an AST fragment: let-binding
 * types, cast targets, and explicit struct-literal type arguments. Generic
 * function bodies are only checked per instantiation (dead ones never run),
 * so these annotations are validated at declaration time to report unknown
 * names even when the function is never called.
 */
function walkBodyTypeExprs(node: unknown, visit: (te: TypeExpr) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walkBodyTypeExprs(item, visit);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (obj.kind === "LetStmt" && obj.type !== undefined) {
    visit(obj.type as TypeExpr);
  }
  if (obj.kind === "CastExpr") {
    visit(obj.targetType as TypeExpr);
  }
  if (obj.kind === "StructLitExpr" && Array.isArray(obj.typeArgs)) {
    for (const te of obj.typeArgs as TypeExpr[]) visit(te);
  }
  for (const value of Object.values(obj)) {
    if (value !== null && typeof value === "object") walkBodyTypeExprs(value, visit);
  }
}

/**
 * Visit every explicit type-argument list written inside a default parameter
 * expression. Defaults are constant expressions (literals, `const` names,
 * enum constructors), so the only type positions they can carry are the
 * explicit type arguments on a constructor call (`Tree.Leaf[T](v)`) — the
 * walk a generic function's default law uses to refuse a default that
 * mentions one of the function's type parameters.
 */
function walkDefaultCtorTypeArgs(node: unknown, visit: (te: TypeExpr) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walkDefaultCtorTypeArgs(item, visit);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (obj.kind === "CallExpr" && Array.isArray(obj.typeArgs)) {
    for (const te of obj.typeArgs as TypeExpr[]) visit(te);
  }
  for (const value of Object.values(obj)) {
    if (value !== null && typeof value === "object") walkDefaultCtorTypeArgs(value, visit);
  }
}

/**
 * Type check a parsed module. Never throws; collects diagnostics.
 */
export function checkModule(
  module: Module,
  parseDiagnostics: Diagnostic[] = [],
  opts?: { simdDisabled?: boolean; moduleHints?: ReadonlyMap<string, string> },
): CheckResult {
  const checker = new Checker(opts);
  checker.diagnostics.push(...parseDiagnostics);

  // `pub` has one meaning on every kind of item: it marks the item as its
  // module's surface — visible to importers, listed by `rho doc`. It is
  // accepted on a struct, an enum, a trait and a constant in every file.
  // Only a root-module `pub fn` additionally exports to the host (the export
  // law rides `collectFnSignatures` below); an imported module's items carry
  // the `module.` prefix from the flattener, so their `pub fn` keeps only
  // the surface role here and the importing program decides what is
  // reachable.

  checker.collectTypeNames(module);
  checker.collectTypeBodies(module);
  checker.collectFnSignatures(module);
  // Constants register before any body checks, so every function body (and
  // every initializer's own literals) resolves against the full table.
  checker.collectConsts(module);
  // Default parameter values validate after the constants register (a
  // default may name one) and before any body check (a call site's fill
  // reads the declaration's validated shape).
  checker.checkParamDefaults(module);

  // Top-level bodies, in the slice-return law's TWO-PHASE order. Registration
  // puts every free function before every impl block (the textual loops in
  // `collectFnSignatures`), but the body pass checks each impl-method body
  // FIRST (`isImplMethod`), each free-function body after: a method call from
  // a free-function body then reads the callee's exact
  // `sliceReturnOwnerParams` — recorded when its body ended — and the
  // caller-half freeze names exactly the owner arguments. Under the textual
  // order every such call hit the fallback, which freezes every owner-capable
  // parameter including the receiver, falsely refusing a post-call field read
  // or a second call when the view actually rooted at another parameter. The
  // snapshot keeps monomorphized instances on the queue afterwards; the
  // residual fallback (an impl body calling a not-yet-checked free function,
  // or an instance calling a later-drained instance) keeps the sound
  // over-approximation — it only ever refuses more, never less.
  const bodyOrder = [...checker.fnOrder];
  const implBodies = bodyOrder.filter((n) => checker.functions.get(n)?.isImplMethod === true);
  const freeBodies = bodyOrder.filter((n) => checker.functions.get(n)?.isImplMethod !== true);
  for (const name of [...implBodies, ...freeBodies]) {
    const sig = checker.functions.get(name)!;
    const decl = checker.fnDecls.get(name);
    if (decl !== undefined) {
      checker.checkFnBody(decl, sig);
    }
  }
  // The Result-main epilogue's Show need fires last (a user impl registered
  // anywhere in the file must win over the synthesized default), and the
  // printer bodies it queued check with everything else in this drain.
  checker.ensureMainErrShow();
  checker.processPendingInstances();
  // The declaration-level lints that need every resolved layout: the
  // struct-reference-cycle check reads the final field types of the whole
  // (merged) module's concrete structs.
  checker.lintStructReferenceCycles(module);

  if (
    checker.truncated &&
    !checker.diagnostics.some((d) => d.code === DIAGNOSTIC_LIMIT_CODE)
  ) {
    checker.diagnostics.push(diagnosticLimitNote());
  }

  const overloads = checker.overloadSignatures();

  return {
    ok: !checker.diagnostics.some((d) => d.severity === "error"),
    diagnostics: checker.diagnostics,
    module,
    ctx: checker.ctx,
    functions: checker.functions,
    overloads,
    fnOrder: checker.fnOrder,
    fnDecls: checker.fnDecls,
    consts: checker.consts,
    constUses: checker.constUses,
    typeOf: checker.typeOf,
    localTypes: checker.localTypes,
    forVarTypes: checker.forVarTypes,
    enumCtors: checker.enumCtors,
    patternInfo: checker.patternInfo,
    methodCalls: checker.methodCalls,
    mutMethodCalls: checker.mutMethodCalls,
    builtinCalls: checker.builtinCalls,
    indexSites: checker.indexSites,
    labelTargets: checker.labelTargets,
    forIndexNames: checker.forIndexNames,
    forZipTypes: checker.forZipTypes,
    loopValueTypes: checker.loopValueTypes,
    tryInfos: checker.tryInfos,
    genericCalls: checker.genericCalls,
    closureSites: checker.closureSites,
    fnValues: checker.fnValues,
    fnCalls: checker.fnCalls,
    methodValues: checker.methodValues,
    variantCtorValues: checker.variantCtorValues,
    boxedLocals: checker.boxedLocals,
    dynUpcasts: checker.dynUpcasts,
    dynMethodCalls: checker.dynMethodCalls,
    operatorCalls: checker.operatorCalls,
    showCalls: checker.showCalls,
    showDefaults: checker.showDefaults,
    keyHelpers: checker.keyHelpersMap,
    mainErrShow: checker.mainErrShow,
    compoundAssignCalls: checker.compoundAssignCalls,
    overloadCalls: checker.overloadCalls,
    defaultArgs: checker.defaultArgs,
    widenings: checker.widenings,
    redundantCasts: checker.redundantCasts,
    collectionEqs: checker.collectionEqs,
    collectionCmps: checker.collectionCmps,
    flow: checker.flow,
  };
}
