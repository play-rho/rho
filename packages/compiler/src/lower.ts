/**
 * Lowering: checked AST -> mid-level IR.
 *
 * Expressions are evaluated into fresh local slots; heap-typed temporaries hold
 * owned references. The RC pass (`rc.ts`) later makes ownership transfers and
 * scope-end releases explicit by inserting Dup/Drop instructions.
 */

import {
  AssignOp,
  AssignStmt,
  AssignTarget,
  BinaryExpr,
  BinaryOp,
  BlockExpr,
  CallExpr,
  CastExpr,
  ClosureExpr,
  DestructureElem,
  DestructurePattern,
  Expr,
  BytesLitExpr,
  FieldExpr,
  FnDecl,
  ForStmt,
  ArrayLitExpr,
  MapLitExpr,
  SetLitExpr,
  IdentExpr,
  IfExpr,
  IndexExpr,
  SliceExpr,
  IndexTarget,
  InterpFormatSpec,
  InterpStringExpr,
  MatchArm,
  MatchExpr,
  Pattern,
  Stmt,
  StructLitExpr,
  TryExpr,
  TupleExpr,
  IntLitExpr,
  LoopExpr,
  WhileStmt,
  BreakStmt,
  ContinueStmt,
  LetStmt,
  ReturnStmt,
} from "./ast.js";
import {
  BuiltinCallInfo,
  blockDiverges,
  CheckResult,
  ClosureCapture,
  DynUpcastInfo,
  DynVtableEntry,
  EnumCtorInfo,
  FnValueInfo,
  KeyHelperSet,
  MethodValueInfo,
  PatternInfo,
  VariantCtorValueInfo,
  FloatClassOp,
  resultMainShape,
} from "./checker.js";
import type { Span } from "./span.js";
import { makeSpan, offsetToLineCol } from "./span.js";
import { boundaryAbiValue } from "./abi.js";
import { statedRequires } from "./capabilities.js";
import {
  SPEC_FLAG_CENTER,
  SPEC_FLAG_GROUP,
  SPEC_FLAG_LEFT,
  SPEC_FLAG_PLUS,
  SPEC_FLAG_PREFIX,
  SPEC_FLAG_UPPER,
  SPEC_FLAG_ZERO,
} from "./wasm/fmt_spec.js";

/** The exact smallest-normal constants for the is_normal builtin: comparison
 * against these pins the IEEE category (see FLOAT_CLASS_OPS in checker.ts). */
const F32_MIN_NORMAL = 1.1754943508222875e-38;
const F64_MIN_NORMAL = 2.2250738585072014e-308;

/**
 * The instrumented build's step hook: the IR name of the synthetic extern
 * the lowering adds and the (module, field) wasm import pair it binds. The
 * name uses the module-qualified extern spelling, so a source-level
 * `extern "rho_debug" fn step` declaration would collide with it — the
 * module reserves the `rho_debug` import namespace for the runtime (see
 * lowerModule, which reuses an existing stub only when its signature is
 * exactly `() -> ()`).
 */
const DEBUG_STEP_FUNC = "rho_debug.step";
const DEBUG_STEP_MODULE = "rho_debug";
const DEBUG_STEP_FIELD = "step";

/** The wasm widths a step-site spill can carry in one 8-byte slot: the
 * scalars plus the heap pointers (themselves i32). v128 and the "none"
 * placeholder never spill. */
function isStepSpillableWasm(w: WasmVal | "none"): w is WasmVal {
  return w === "i32" || w === "i64" || w === "f32" || w === "f64";
}
import {
  DebugFrameInfo,
  DebugStepLocal,
  IrArgConv,
  IrBinOp,
  IrClosureCapture,
  IrEnumPayload,
  IrFieldInit,
  IrFunc,
  IrInstr,
  IrLocal,
  InterpPieceKind,
  IrModule,
  STRING_POOL_BASE,
  TRAP_KIND_ASSERT,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_NEG_LEN,
  TRAP_KIND_OPTION_NONE,
  OPTION_NONE_TRAP_MESSAGE,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_MAP_MUTATED,
  MAP_MUTATED_TRAP_MESSAGE,
  IrUnOp,
  NarrowLaw,
} from "./ir.js";
import {
  ARRAY_HEAP_TYPE_TAG,
  STRING_TYPE_TAG,
  ARRAY_TYPE_TAG,
  ARRAY_BYTE_TYPE_TAG,
  ClosureDef,
  DynType,
  EnumType,
  FieldLayout,
  FnSignature,
  ValueStructMember,
  FnType,
  MAP_KHEAP_TYPE_TAG,
  MAP_KVHEAP_TYPE_TAG,
  MAP_TYPE_TAG,
  MAP_VHEAP_TYPE_TAG,
  RhoType,
  SET_HEAP_TYPE_TAG,
  SliceType,
  SET_TYPE_TAG,
  StructDef,
  StructType,
  VariantLayout,
  WasmVal,
  flattenWasmParams,
  flattenWasmResults,
  groupTypeMembers,
  inlineEnumSlotSpan,
  isGroupType,
  isHeap,
  isFixArray,
  isInlineEnum,
  isSlice,
  isValueStruct,
  typeName,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "./types.js";
import { groupArrayLayout } from "./grouparray.js";

/**
 * Byte offset of a static pool string's UTF-8 data inside its object: the
 * same layout a heap string carries (strong_rc, weak_rc, type tag, len, cap —
 * five words; see Lowerer.addString and the heap layout in ir.ts). The
 * assertion builtins put the DATA address in the trap record, so a host
 * reads the message bytes without walking the object header.
 */
const STATIC_STRING_DATA_OFFSET = 20;

/**
 * Largest run of pool bytes copied per `push` call. Function-call spreads have
 * an engine argument-count limit (~64K in V8), so one literal's bytes must
 * never go through a single spread; chunks of this size keep every call far
 * under it.
 */
const POOL_PUSH_CHUNK = 4096;

const BINARY_IR_OP: Record<BinaryOp, IrBinOp> = {
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "div",
  "%": "rem",
  "&": "and",
  "|": "or",
  "^": "xor",
  "<<": "shl",
  // ">>" is chosen per left type in lowerBinary (byte shifts logically,
  // i32/i64 arithmetically); this entry keeps the Record total.
  ">>": "shr_s",
  "==": "eq",
  "!=": "ne",
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge",
  "&&": "add", // unused: logical operators are short-circuited
  "||": "add",
};

/**
 * True for the primitives whose wasm word reads as an UNSIGNED bit pattern
 * in the operations where signedness is observable: `u32` (an i32 local)
 * and `u64` (an i64 local) — the div/rem/compare/shift instructions read
 * their words unsigned. The narrow unsigned types are NOT rows here —
 * `byte` (0..255) and `u16` (0..65535) never go negative in their canonical
 * form, so the signed instructions order and divide them identically to
 * the unsigned ones and the signed opcodes stay.
 */
function isUnsignedWord(type: RhoType): boolean {
  return type.kind === "prim" && (type.name === "u32" || type.name === "u64");
}

/**
 * IR operator for a right shift on `left`'s type: an unsigned word (`byte`,
 * `u32`, `u64`) shifts zeros in (`shr_u`); the signed widths propagate the
 * sign bit (`shr_s`).
 */
function irOpForRightShift(left: RhoType): IrBinOp {
  return left.kind === "prim" && (left.name === "byte" || left.name === "u32" || left.name === "u64")
    ? "shr_u"
    : "shr_s";
}

/**
 * IR operator for an ordering comparison on the operand type: an unsigned
 * word (`u32`, `u64`) orders its bit pattern unsigned (`lt_u`/`le_u`/
 * `gt_u`/`ge_u` — 4294967295 and 2^64-1 are the largest values, not -1 the
 * smallest); every other scalar keeps the signed instruction.
 */
function irOpForCompare(op: "lt" | "le" | "gt" | "ge", type: RhoType): IrBinOp {
  if (!isUnsignedWord(type)) return op;
  switch (op) {
    case "lt":
      return "lt_u";
    case "le":
      return "le_u";
    case "gt":
      return "gt_u";
    case "ge":
      return "ge_u";
  }
}

/**
 * IR operators for `/` and `%` on the operand type: an unsigned word
 * (`u32`, `u64`) divides and takes its remainder unsigned (`udiv`/`urem` —
 * the quotient of an all-ones word by 2 is 2147483647, not -1073741824).
 * Both keep the div-trap span law: the zero divisor traps, and the signed
 * `MIN / -1` corner the emitter checks for on `div` does not exist unsigned
 * (the emitter already keys that check to the signed `div` op).
 */
function irOpForDivRem(op: "/" | "%", type: RhoType): IrBinOp {
  if (!isUnsignedWord(type)) return op === "/" ? "div" : "rem";
  return op === "/" ? "udiv" : "urem";
}

/** The IR operator each compound assignment lowers to (except `=` and string `+=`). */
function irOpForCompoundAssign(op: AssignOp, targetType: RhoType): IrBinOp | undefined {
  switch (op) {
    case "+=":
      return "add";
    case "-=":
      return "sub";
    case "*=":
      return "mul";
    case "/=":
      return irOpForDivRem("/", targetType);
    case "%=":
      return irOpForDivRem("%", targetType);
    case "&=":
      return "and";
    case "|=":
      return "or";
    case "^=":
      return "xor";
    case "<<=":
      return "shl";
    case ">>=":
      return irOpForRightShift(targetType);
    default:
      return undefined;
  }
}

/**
 * The magic number for SIGNED truncating division by the positive constant
 * `ad` (|divisor|, 2 <= ad < 2^w) on a `w`-bit width: Granlund & Montgomery
 * ("Division by Invariant Integers using Multiplication", 1994) / Hacker's
 * Delight 10-9.
 *
 * With p = w + s and m = ceil(2^p / ad), the smallest s whose condition
 *
 *     2^p > 2^(w-1) * (ad - 1 - (2^p mod ad))
 *
 * holds gives floor(m*a / 2^p) = trunc(a/ad) - (a < 0 ? 1 : 0) for every
 * signed w-bit a. At the minimal s, m always fits in w bits; when m's top
 * bit is set (`add`), the signed multiplier is m - 2^w and the w-bit add of
 * the multiplier's product-high with `a` itself cannot overflow (the exact
 * value floor(m*a/2^w) lies in [-2^(w-1), 2^(w-1)-1]).
 */
interface DivMagic {
  /** The magic multiplier (may need 2^w subtracted; see `add`). */
  m: bigint;
  /** The shift applied to the multiplier's product-high. */
  s: number;
  /** True when m >= 2^(w-1): the signed multiplier is m - 2^w plus `a`. */
  add: boolean;
}

function signedDivMagic(ad: bigint, w: number): DivMagic | undefined {
  const twoPowW = 1n << BigInt(w);
  const twoPowWMinus1 = twoPowW >> 1n;
  for (let s = 0; s <= 2 * w; s++) {
    const p = twoPowW << BigInt(s);
    const e = p % ad;
    if (p > twoPowWMinus1 * (ad - 1n - e)) {
      const m = (p + ad - 1n) / ad; // ceil(2^(w+s)/ad)
      return { m, s, add: m > twoPowWMinus1 };
    }
  }
  // Unreachable for every 2 <= ad < 2^w (the search provably terminates by
  // s <= w); a bail-out here keeps the plain div, which is always sound.
  return undefined;
}

/**
 * The narrow-result law of a primitive: byte masks to 8 bits, u16 to 16,
 * i8/i16 sign-extend to 8/16 — the byte masking law generalized. u32 and
 * u64 answer undefined (an i32/i64 word already holds their value).
 */
function narrowLawOf(type: RhoType): NarrowLaw | undefined {
  if (type.kind !== "prim") return undefined;
  switch (type.name) {
    case "byte":
      return { bits: 8, signed: false };
    case "u16":
      return { bits: 16, signed: false };
    case "i8":
      return { bits: 8, signed: true };
    case "i16":
      return { bits: 16, signed: true };
    default:
      return undefined;
  }
}

/** True for the operators whose result on a narrow left operand must be reduced to its width. */
function masksByteResult(op: BinaryOp): boolean {
  switch (op) {
    case "+":
    case "-":
    case "*":
    case "/":
    case "%":
    case "&":
    case "|":
    case "^":
    case "<<":
    case ">>":
      return true;
    default:
      return false;
  }
}

function isByteType(type: RhoType): boolean {
  return type.kind === "prim" && type.name === "byte";
}

function isUnitType(type: RhoType): boolean {
  return type.kind === "prim" && type.name === "unit";
}

/**
 * Collection slots hold a value at its Wasm width: i64 elements and map
 * values use the `8`-suffixed runtime variants with i64 params/results, f64
 * ones the `8f`-suffixed variants with f64 params/results (both 8-byte slots;
 * see the slot-law notes in wasm/emit.ts), everything else keeps the 4-byte
 * word-slot helpers. Map keys are unaffected — they already ride the hash
 * table's 8-byte key field as (lo, hi) halves. For the map snapshot helpers
 * the suffix composes: the picked entry type gives the `8`/`8f` and a
 * wide-valued table adds `_v8` (the 24-byte slot stride).
 */
function slotSuffix(type: RhoType | undefined): string {
  if (type === undefined) return "";
  // Array[byte] is byte-packed: one byte of storage per element (the same
  // layout Bytes uses), so its helpers carry the `1` suffix and the access
  // expands to a byte load/store instead of a word slot holding one byte.
  if (type.kind === "prim" && type.name === "byte") return "1";
  const wasm = wasmOf(type);
  return wasm === "i64" ? "8" : wasm === "f64" ? "8f" : "";
}

/**
 * Suffix for the ARRAY-ELEMENT helpers (`rho_array_new/get/set/push/pop` and
 * friends): the scalar width suffixes as before, or the group family's `g` +
 * width-letter suffix when the element is a value struct or fixed array —
 * the inline form whose helpers carry real bodies with multi-value results
 * (see grouparray.ts). Every `rho_array_*` call site names its helpers
 * through this one function, so the scalar and the inline families can never
 * drift apart at a call site.
 */
function arrayElemSuffix(type: RhoType | undefined): string {
  if (type !== undefined) {
    const layout = groupArrayLayout(type);
    if (layout !== undefined) return layout.suffix;
  }
  return slotSuffix(type);
}

/**
 * Suffix for the hash-table helpers that depend only on the slot byte width —
 * `rho_map_new8` / `rho_map_has8` / `rho_map_remove8` and the snapshot `_v8`
 * table-stride marker. Both wide value types (i64, f64) share the one `8`
 * body; narrow values keep the unsuffixed form.
 */
function wideSlotSuffix(type: RhoType | undefined): string {
  return slotSuffix(type) === "" ? "" : "8";
}

const BOOL_TYPE: RhoType = { kind: "prim", name: "bool", wasm: "i32", heap: false };
const I32_TYPE: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
const I64_TYPE: RhoType = { kind: "prim", name: "i64", wasm: "i64", heap: false };
const BYTE_TYPE: RhoType = { kind: "prim", name: "byte", wasm: "i32", heap: false };
const CHAR_TYPE: RhoType = { kind: "prim", name: "char", wasm: "i32", heap: false };
const F64_TYPE: RhoType = { kind: "prim", name: "f64", wasm: "f64", heap: false };
const F32_TYPE: RhoType = { kind: "prim", name: "f32", wasm: "f32", heap: false };
const STRING_TYPE: RhoType = { kind: "prim", name: "string", wasm: "i32", heap: true };
const BYTES_TYPE: RhoType = { kind: "bytes" };

// The object words the no-snapshot `for` loops read directly (the layouts
// live in wasm/emit.ts — HT_CAP / HT_MOD and STR_LEN there; the behavioral
// tests pin the correspondence, so drift turns red):
// - the table's slot count and modification counter, read once at loop entry
//   (the counter again per iteration for the fail-fast check);
// - the string's byte length, the decode-in-place loop's window.
const HT_OBJ_CAP = 16;
const HT_OBJ_MOD = 32;
const STR_OBJ_LEN = 12;

/** Closure object offset of the hoisted body's funcref-table slot. */
const CLOSURE_SLOT_OFFSET = 12;

function isStringType(type: RhoType): boolean {
  return type.kind === "prim" && type.name === "string";
}

/** The cell struct behind a boxed capture's env slot type (a struct type). */
function cellDefOf(type: RhoType): StructDef | undefined {
  return type.kind === "struct" ? type.def : undefined;
}

/**
 * The loop a `break` / `continue` currently applies to. Plain `while` needs no
 * bookkeeping (its condition is re-evaluated at the top), but the desugared
 * `for` loops must advance their counter or index even when the body jumps
 * back with `continue`.
 */
/**
 * One zip side's per-iteration rituals (see zipSideOf): the entry evaluation,
 * the has-next check against the side's own entry window, the per-iteration
 * law (the fail-fast mod check and dead-slot skip a table side keeps), the
 * element binding read, and the private-cursor advance. The shared ordinal is
 * the only state two sides negotiate through.
 */
interface ZipSide {
  enter(): void;
  emitHasNext(dst: IrLocal, ordinal: IrLocal): void;
  perIteration(): void;
  bind(ordinal: IrLocal): void;
  step(): void;
}

interface LoopCtx {
  kind: "while" | "forRange" | "forArray" | "forFixArray" | "forTable" | "forString" | "forZip";
  /** forRange: the counter local; forArray: the index local. */
  cursor?: IrLocal | undefined;
  /** forRange inclusive: the end bound, for the "last iteration" guard. */
  end?: IrLocal | undefined;
  inclusive?: boolean | undefined;
  /** The loop's AST node (`while`/`loop`/`for`). */
  node?: WhileStmt | LoopExpr | ForStmt | undefined;
  /**
   * The `loop` expression's result local: every `break EXPR;` targeting this
   * loop stores its value here before branching out, and the code after the
   * loop reads it — the value rides the loop-result local (declared BEFORE
   * the loop, so its RC home sits outside the loop frame and a break's frame
   * drops keep it). Allocated only when the checker's join record says the
   * loop carries break values.
   */
  resultLocal?: IrLocal | undefined;
  /**
   * forZip only: the two sides' per-iteration state — the shared yielded
   * ordinal rides `cursor`, each side's private cursor and entry words ride
   * the side records.
   */
  zip?: ZipSide[] | undefined;
  /**
   * forFixArray only. `brkFlag` is this loop's own escape flag (set by every
   * `break` inside, guarding the copies after the breaking one);
   * `escapeFlags` is the full guard list — the own flag plus every labeled
   * flag jumps inside the body may have set (this loop's and outer loops'),
   * all of which must skip the remaining copies. Copies whose guard list is
   * empty emit unguarded.
   */
  brkFlag?: IrLocal | undefined;
  escapeFlags?: IrLocal[] | undefined;
  /**
   * forString only: the byte step the decoder answered this iteration (1..4).
   * `emitForStep` advances the byte cursor by it, at the body end and at
   * every `continue` site alike.
   */
  stepLocal?: IrLocal | undefined;
  /**
   * forTable / forString only: the element ordinal — the count of elements
   * YIELDED so far (slot-index-free), which a `for i, v` binding reads. Only
   * allocated when the loop binds an index; the dead-slot skip advances the
   * cursor without it.
   */
  ordinal?: IrLocal | undefined;
}

/**
 * One labeled jump (`break label;` / `continue label;`) found in a subtree:
 * `target` is the loop statement the checker resolved the label to, and
 * `plain` records that the target is the innermost loop at the site — such a
 * jump needs no flag, a single branch does the whole job.
 */
interface LabeledJumpSite {
  stmt: BreakStmt | ContinueStmt;
  isContinue: boolean;
  target: WhileStmt | LoopExpr | ForStmt;
  plain: boolean;
}

/**
 * Flags for one labeled loop: one i32 local per jump kind any inner jump uses.
 * A labeled jump that crosses at least one loop boundary sets its flag and
 * branches out of the innermost loop; every enclosing loop then propagates the
 * flag with a body-end `if flag { break }` until the target loop consumes it
 * (`if flag { flag = 0; break }` / `... continue }`). Regions between the site
 * and the target guard their remaining statements with the same flags, so
 * nothing runs on a path a labeled jump abandoned.
 */
interface LabelFlags {
  brk?: IrLocal | undefined;
  cont?: IrLocal | undefined;
}

/**
 * Scope entry for a name captured by the closure body being lowered: the
 * value lives in the environment object at `offset`, not in a local. Reads
 * load from `$env + offset` (heap captures get an RC-dup'd reference; the
 * capture slot itself stays owned by the closure object).
 *
 * A boxed (mutably captured) capture's env slot holds a strong reference to
 * the variable's shared heap cell; reads and writes go through that cell.
 */
interface CaptureSlot {
  capture: true;
  offset: number;
  type: RhoType;
  /** True when the slot holds a shared mutable cell (boxed capture). */
  boxed?: boolean;
  /** For a boxed capture: the value type inside the cell and its layout. */
  valueType?: RhoType;
  cellDef?: StructDef;
}

/**
 * Scope entry for a `let mut` variable boxed into a heap cell because a
 * closure captured it mutably. `local` holds the cell pointer (its IR type is
 * the cell struct); every read and write of the variable routes through the
 * cell's single field, both in the enclosing function and in closures.
 */
interface CellSlot {
  cell: true;
  /** IrLocal index holding the cell pointer. */
  local: number;
  /** Type of the boxed value (the variable's declared type). */
  valueType: RhoType;
  /** Layout of the cell struct (its single field's offset and drop info). */
  cellDef: StructDef;
}

type ScopeEntry = IrLocal | CaptureSlot | CellSlot;

/**
 * A closure expression site awaiting hoisting into its own module-level
 * function `(env, params...) -> ret`.
 */
interface PendingClosure {
  /** Hoisted function name; also the funcref-table entry for the site. */
  name: string;
  expr: ClosureExpr;
  fnType: FnType;
  layout: ClosureDef;
  captures: ClosureCapture[];
}

/** The runtime function turning a value of `type` into its text. */
/** The runtime formatter for each scalar concat piece kind (used only where a
 * lone scalar piece has no sibling to ride into a concat with). */
const FORMATTER_FOR_KIND: Record<InterpPieceKind, string> = {
  str: "",
  i32: "rho_fmt_i32",
  byte: "rho_fmt_byte",
  u32: "rho_fmt_u32",
  u64: "rho_fmt_u64",
  i64: "rho_fmt_i64",
  char: "rho_fmt_char",
};

function textFormatter(type: RhoType): string | undefined {
  if (type.kind !== "prim") return undefined;
  switch (type.name) {
    case "i32":
    case "u16":
    case "i8":
    case "i16":
      // The narrow words format as their canonical i32 decimal.
      return "rho_fmt_i32";
    case "byte":
      return "rho_fmt_byte";
    case "u32":
      // The unsigned decimal of the bit pattern: `${u}` on an all-ones word
      // prints 4294967295, never the signed -1.
      return "rho_fmt_u32";
    case "u64":
      // The same unsigned law over the 64-bit pattern: all ones prints
      // 18446744073709551615.
      return "rho_fmt_u64";
    case "i64":
      return "rho_fmt_i64";
    case "char":
      return "rho_fmt_char";
    case "f32":
      return "rho_fmt_f32";
    case "f64":
      return "rho_fmt_f64";
    default:
      return undefined;
  }
}

/** The direct print helper that formats `type` without a heap string, or
 * undefined when the type keeps the text path (strings, floats, bools,
 * non-primitives — see evalAsText). */
function printDirectHelper(type: RhoType): string | undefined {
  if (type.kind !== "prim") return undefined;
  switch (type.name) {
    case "i32":
    case "u16":
    case "i8":
    case "i16":
      return "rho_print_i32";
    case "byte":
      return "rho_print_byte";
    case "u32":
      return "rho_print_u32";
    case "u64":
      return "rho_print_u64";
    case "i64":
      return "rho_print_i64";
    case "char":
      return "rho_print_char";
    default:
      return undefined;
  }
}

class Lowerer {
  private readonly check: CheckResult;
  /**
   * Whether the build emits `debug_assert` checks (EmitOptions.debug). With
   * debug off — the default — a debug_assert call lowers to NOTHING: its
   * condition was type-checked but is deliberately not evaluated, so a
   * debug_assert condition must be side-effect-free to stay meaningful in a
   * release build.
   */
  private readonly debugEnabled: boolean;
  /**
   * The instrumented build's step-hook mode (`EmitOptions.debug ===
   * "full"`, the debug section's phase): every statement boundary of every
   * lowered body emits one zero-argument `rho_debug.step` extern call and
   * records its site — the statement's span and the locals visible there —
   * for the emitter's shadow-block spills and the module's `rho_debug`
   * section. Implies `debugEnabled`. The hook rides the ORDINARY extern
   * call machinery, so every IR pass between here and the emitter treats
   * it like any other void extern call; a build without step sites (no
   * statements anywhere) records no sites, no extern and no debug info at
   * all, which keeps it byte-identical to the plain debug build.
   */
  private readonly debugFull: boolean;
  /**
   * The coverage build's mode (`EmitOptions.coverage`): every statement
   * boundary of every lowered body emits one zero-argument call stamped
   * with the statement's slot — its ordinal in `coverageSites` — and the
   * emitter expands the stamp into the slot's counter increment (one i32
   * load-add-store in the module-global counter region; no import, no host
   * hook). Independent of `debugFull`: the two instruments may ride one
   * build, each emitting its own stamped boundary call, and the escape-guard
   * path (the statements after a labeled jump, which the step hook
   * deliberately skips) still counts — coverage must answer for every
   * statement that runs.
   */
  private readonly covOn: boolean;
  /**
   * The coverage build's statement sites, in stamp order (site i answers
   * counter word i). Module level: `lowerModule` turns the list into
   * `IrModule.coverage`.
   */
  readonly coverageSites: { start: number; end: number }[] = [];
  /**
   * The frame shadow blocks of the instrumented build, in creation order
   * (a frame is minted lazily at its function's first step site). Module
   * level: `lowerModule` turns the list into `IrModule.debugInfo`.
   */
  /** Module-private: `lowerModule` reads the collected frames. */
  readonly stepFrames: DebugFrameInfo[] = [];
  /** The shadow frame of the function currently being lowered. */
  private curStepFrame: DebugFrameInfo | undefined;
  /**
   * The root module's source text and display path, when the caller handed
   * them over: the Result-main Err diagnostic bakes `file:line:col` of the
   * producing site into its static suffix, spelled the way the compile
   * diagnostics spell it. main lives in the root file only, so the root's
   * own text answers every site the epilogue can see.
   */
  private readonly sourceText: string | undefined;
  private readonly displayPath: string | undefined;
  readonly poolBytes: number[] = [];
  readonly poolEntries = new Map<string, { offset: number; len: number }>();

  // Per-function state
  private locals: IrLocal[] = [];
  private emitList: IrInstr[] = [];
  private scopes: Map<string, ScopeEntry>[] = [new Map()];
  private tempCount = 0;
  /** Innermost first: the loops whose bodies are being lowered. */
  private loopStack: LoopCtx[] = [];
  /** Signature of the function currently being lowered. */
  currentSig: FnSignature | undefined;
  /**
   * Set while the program's `main` — returning `Result[T, E]` over a scalar
   * status — is being lowered: the `[okType, errType]` pair and the function's
   * IR name. Every path out of such a main funnels through the Result-main
   * epilogue (see `emitResultMainReturn`): an `Ok(v)` returns the scalar v the
   * same way a `v`-typed main would, and an `Err(e)` prints one diagnostic
   * line to stderr (the payload when E is printable, the matched variant's
   * name when E is an enum) with the source site that produced the Err, then
   * fills the trap record with kind `TRAP_KIND_RESULT_ERR` and fails the run.
   * Cleared with the rest of the per-function state.
   */
  private resultMain: { okType: RhoType; errType: RhoType; fnType: RhoType } | undefined;
  /**
   * The `$env` parameter while a hoisted closure body is being lowered; reads
   * of capture names load their slots from this object.
   */
  private currentEnvLocal: IrLocal | undefined;
  /**
   * Devirtualization facts for the function being lowered: plain-local index
   * -> hoisted callee name. A fact is set only when the local was initialized
   * straight from a closure / method-value / fn-ref allocation made in this
   * frame, so the object's funcref slot (and capture layout) is statically
   * known. Every use that could change or lose that value kills the fact:
   * reassignment, any expression use other than being a call's callee
   * (arguments, stores, returns, captures — the value may escape), and any
   * reassignment carried by a loop the local is used in. Cleared with the
   * per-function state.
   */
  private readonly devirtFacts = new Map<number, string>();
  /**
   * Labeled loops whose bodies are currently being lowered, by label name:
   * the flag locals their inner labeled jumps set and the body-end machinery
   * consumes. Entries exist exactly while the target loop's body lowers, so
   * every flag reference in between resolves; entries are per function
   * (cleared with the rest of the per-function state).
   */
  private readonly labelFlags = new Map<string, LabelFlags>();
  /**
   * Local index -> hoisted closure body name for values allocated by an
   * `allocClosure` emitted in this frame (closure sites, method values,
   * fn-reference thunks). Lets a `let` adopt the provenance of its init temp;
   * indices are never reused within a function, so entries cannot alias.
   */
  private readonly closureProvenance = new Map<number, string>();

  // Module-level closure state (funcref table + hoisted bodies)
  /** Funcref table: slot i holds the function named here. */
  readonly table: string[] = [];
  /** Closure expression sites awaiting hoisting, in site order. */
  readonly pendingClosures: PendingClosure[] = [];
  /** Hoisted closure bodies and fn-reference thunks, in creation order. */
  readonly hoistedFuncs: IrFunc[] = [];
  private closureCounter = 0;
  /** Top-level function name -> funcref slot/name of its (shared) thunk. */
  private readonly fnRefSlots = new Map<string, { slot: number; name: string }>();
  /** Mangled method name -> funcref slot/name of its (shared) method-value body. */
  private readonly methodValueSlots = new Map<string, { slot: number; name: string }>();
  /**
   * "(enum def, variant, payload type)" -> funcref slot/name of the shared
   * variant-constructor thunk behind every `E.V` fn value of that shape.
   */
  private readonly variantCtorSlots = new Map<string, { slot: number; name: string }>();
  /**
   * "(trait, concrete type)" -> vtable base slot and entry count. One vtable
   * per pair actually upcast in the program; every box of the pair stores the
   * same base and dispatches with base + method index.
   */
  private readonly dynVtables = new Map<string, { slot: number; count: number }>();
  /**
   * Guard around the recursive evaluation of an upcast node: while the
   * concrete value is being lowered, the node's own upcast record must not
   * intercept again.
   */
  private dynUpcastDepth = 0;
  /**
   * Guard around the recursive evaluation of a widened node (see the
   * evalExpr hook): while the raw value is being lowered, the node's own
   * widening record must not intercept again.
   */
  private widenDepth = 0;

  constructor(
    check: CheckResult,
    debugEnabled = false,
    source?: { text?: string; path?: string },
    /**
     * The instrumented build's step-hook mode (`EmitOptions.debug ===
     * "full"`). Implies `debugEnabled`.
     */
    debugFull = false,
    /**
     * The coverage build's mode (`EmitOptions.coverage`). Independent of
     * `debugFull`.
     */
    coverage = false,
  ) {
    this.check = check;
    this.debugEnabled = debugEnabled || debugFull;
    this.debugFull = debugFull;
    this.covOn = coverage;
    this.sourceText = source?.text;
    this.displayPath = source?.path;
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  private typeOf(expr: Expr): RhoType {
    return this.check.typeOf.get(expr) ?? { kind: "error" };
  }

  /**
   * The span stamp for a source-level arithmetic binop. With the debug
   * checks on (`EmitOptions.debug` — the flag that also keeps `debug_assert`),
   * every `+`, `-` and `*` on i32/i64 carries its operator's source site: the
   * marker the emitter keys its overflow checks on (trap kind 9) and the
   * constant-folding pass refuses to fold across, so a debug build keeps the
   * run-time check on every arithmetic the source wrote. Release builds stamp
   * nothing — the IR, and the wasm, stay byte-identical to the unchecked
   * shape. Arithmetic the lowering introduced itself (loop cursor steps,
   * strength-reduced addressing, the div-by-constant reduction) never
   * stamps: it is not a source operator, and parts of it wrap by design.
   */
  private debugArithSpan(type: RhoType, span: Span): { span: Span } | Record<string, never> {
    if (!this.debugEnabled || type.kind !== "prim" || (type.name !== "i32" && type.name !== "i64")) {
      return {};
    }
    return { span };
  }

  private pushScope(): void {
    this.scopes.push(new Map());
  }

  private popScope(): void {
    this.scopes.pop();
  }

  private declareInScope(name: string, entry: ScopeEntry): void {
    this.scopes[this.scopes.length - 1]!.set(name, entry);
  }

  private lookupEntry(name: string): ScopeEntry | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const found = this.scopes[i]!.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  private lookupLocal(name: string): IrLocal | undefined {
    const entry = this.lookupEntry(name);
    return entry !== undefined && !("capture" in entry) && !("cell" in entry) ? entry : undefined;
  }

  private isAggregateType(type: RhoType): boolean {
    return type.kind === "struct" || type.kind === "enum";
  }

  private makeLocal(type: RhoType, name: string | undefined, isParam: boolean, isTemp: boolean): IrLocal {
    const wasm = wasmOf(type);
    const local: IrLocal =
      name !== undefined
        ? {
            index: this.locals.length,
            name,
            type,
            wasm,
            heap: isHeap(type),
            isParam,
            isTemp,
          }
        : {
            index: this.locals.length,
            type,
            wasm,
            heap: isHeap(type),
            isParam,
            isTemp,
          };
    this.locals.push(local);
    return local;
  }

  private newTemp(type: RhoType, label: string): IrLocal {
    this.tempCount++;
    return this.makeLocal(type, `$t${this.tempCount}.${label}`, false, true);
  }

  private emit(instr: IrInstr): void {
    this.emitList.push(instr);
  }

  /** Evaluate `expr` into a fresh temp and return it (undefined for unit). */
  private evalToTemp(expr: Expr, label: string, completedReturns = false): IrLocal | undefined {
    const type = this.typeOf(expr);
    if (isUnitType(type)) {
      this.evalExpr(expr, undefined);
      return undefined;
    }
    const temp = this.newTemp(type, label);
    this.evalExpr(expr, temp, completedReturns);
    return temp;
  }

  private addString(value: string): { offset: number; len: number } {
    const existing = this.poolEntries.get(value);
    if (existing !== undefined) return existing;
    const encoded = Array.from(new TextEncoder().encode(value));
    // Every literal becomes a complete string OBJECT in the static pool whose
    // strong-rc header carries the immortal sentinel: dup and drop are no-ops
    // on it and in-place concat refuses it, so the literal never heap-freys
    // and every mention shares one copy. Layout mirrors the heap object:
    // strong_rc, weak_rc, type tag, len, capacity, then the UTF-8 bytes,
    // padded so the next object starts 4-byte aligned.
    const offset = this.poolBytes.length;
    const immortal: number[] = [
      ...i32LeBytes(IMMORTAL_RC),
      0, 0, 0, 0, // weak_rc
      ...i32LeBytes(STRING_TYPE_TAG),
      ...i32LeBytes(encoded.length),
      ...i32LeBytes(encoded.length), // capacity
      ...encoded,
    ];
    while (immortal.length % 4 !== 0) immortal.push(0);
    // Copy in bounded chunks: spreading `immortal` into push() passes every
    // byte as a call argument, and a large literal (~100KB and up) overflows
    // the engine's argument-count limit with a RangeError.
    for (let i = 0; i < immortal.length; i += POOL_PUSH_CHUNK) {
      this.poolBytes.push(...immortal.slice(i, i + POOL_PUSH_CHUNK));
    }
    const entry = { offset, len: encoded.length };
    this.poolEntries.set(value, entry);
    return entry;
  }

  /**
   * Intern a non-literal string in the static pool: the debug build's
   * shadow-call-stack names (lowerModule interning every lowered function's
   * name). The pool is shared with the source literals — same-string names
   * dedupe against them — and the immortality law is the same one, which is
   * exactly what a trace entry wants: the name bytes stay readable any time
   * after a trap.
   */
  addPoolString(value: string): { offset: number; len: number } {
    return this.addString(value);
  }

  /** Read a local's current value into a fresh temp. */
  private readLocal(local: IrLocal, label: string): IrLocal | undefined {
    if (local.wasm === "none") return undefined;
    const temp = this.newTemp(local.type, `read${label}`);
    this.emit({ k: "loadLocal", dst: temp.index, src: local.index, wasm: local.wasm });
    return temp;
  }

  /** Emit into a separate instruction list. */
  private intoList<T>(list: IrInstr[], fn: () => T): T {
    const outer = this.emitList;
    this.emitList = list;
    try {
      return fn();
    } finally {
      this.emitList = outer;
    }
  }

  // ------------------------------------------------------------------
  // Functions
  // ------------------------------------------------------------------

  lowerFunction(decl: FnDecl, sig: FnSignature): IrFunc {
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = sig;
    this.currentEnvLocal = undefined;
    this.devirtFacts.clear();
    this.labelFlags.clear();
    this.closureProvenance.clear();
    // The instrumented build's shadow frame is per function: minted lazily
    // at this function's first step site, never carried across functions.
    this.curStepFrame = undefined;

    // A `main` returning `Result[T, E]` lowers to the SCALAR entry point the
    // runtime expects: the wasm signature is `T`'s, and every return path goes
    // through the Result-main epilogue (see `emitResultMainReturn`).
    const mainResult = sig.name === "main" ? resultMainShape(sig.returnType) : undefined;
    this.resultMain =
      mainResult !== undefined
        ? { okType: mainResult[0], errType: mainResult[1], fnType: sig.returnType }
        : undefined;

    const params: IrLocal[] = [];
    for (const param of sig.params) {
      const local = this.makeLocal(param.type, param.name, true, false);
      // A mut method's receiver is the borrowed parameter: the RC pass keeps
      // the slot alive at exit (no frame-end drop), the verifier treats the
      // borrowed state as balanced, and tail-recursion bails (the transform
      // would overwrite the caller's slot).
      if (sig.mutSelf === true && param === sig.params[0] && param.name === "self") {
        local.borrowedRecv = true;
      }
      params.push(local);
      this.declareInScope(param.name, local);
    }

    this.lowerFnBody(decl.body);

    // Guarantee Wasm stack validity at function end for non-unit return types
    // when all paths return via nested `if`/`match` branches.
    const irRet = this.resultMain !== undefined ? this.resultMain.okType : sig.returnType;
    const wasmRet = wasmOf(irRet);
    const last = this.emitList[this.emitList.length - 1];
    if (wasmRet !== "none" && last?.k !== "return" && last?.k !== "unreachable") {
      this.emit({ k: "unreachable" });
    }

    const fn: IrFunc = {
      name: sig.name,
      params,
      locals: this.locals,
      retType: irRet,
      wasmRet,
      body: this.emitList,
      declSpan: decl.nameSpan,
    };
    // The declaration's stated `#[requires(...)]` contract rides the IR so
    // the emitter records it in the `rho_abi` section's feature list over
    // the kept functions (a stated tier must hold at instantiate even when
    // the body's bytes stay baseline).
    const stated = statedRequires(decl.attributes);
    if (stated.length > 0) fn.requires = stated;
    this.resultMain = undefined;
    // `pub fn` on a root-module top-level function: the emitter exports it
    // and roots the dead-code walk at it. The checker validated the shape.
    if (sig.isExport === true) {
      fn.exported = true;
      // The export's folded trailing defaults ride the IR so the emitter
      // records them in the rho_abi section (the generated glue fills an
      // omitted JS argument with the spelled constant).
      const defaults = sig.params.map((p) => p.defaultValue);
      if (defaults.some((d) => d !== undefined)) fn.paramDefaults = defaults;
    }
    // The Show printer the Result-main Err epilogue renders through keeps its
    // calls: the epilogue sits on main's trap path, where the printer's
    // splice cannot be proven balanced (see IrFunc.noInline).
    if (sig.name === this.check.mainErrShow) fn.noInline = true;
    return fn;
  }

  // ------------------------------------------------------------------
  // Closures and function values
  //
  // Representation (see also ClosureDef in types.ts and the drop dispatch in
  // wasm/emit.ts):
  //
  //   closure object: +0/+4 strong/weak RC, +8 type tag (capture-layout id),
  //   +12 funcref-table slot of the hoisted body, captures packed from +16
  //   like struct fields (i64/f64 8-aligned).
  //
  // - Each closure EXPRESSION site claims one table slot and one hoisted
  //   module-level function `closure$N(env, params...) -> ret`; the body reads
  //   captures from `$env` at their layout offsets.
  // - A bare reference to a top-level function (`let f = twice;`) produces the
  //   same closure-object shape with zero captures and a shared per-(function,
  //   signature) thunk `fnref$...(env, params) { return twice(params) }`,
  //   since top-level functions take no env parameter themselves.
  // - Calling a function-typed value loads the table slot from +12 and
  //   dispatches with `call_indirect` (type = [env, params...] -> ret); the
  //   call consumes an env reference, so the caller dups the value first.
  //
  // Capture sourcing at a site, mirroring the checker's discipline:
  // - From a plain local, struct/enum captures MOVE (storeLocal consumes the
  //   variable; the checker has invalidated it), everything else is copied or
  //   RC-dup'd (loadLocal).
  // - From an enclosing closure's capture slot, captures always take a fresh
  //   reference (loadField with heap:true; the RC pass turns that into a
  //   dupReg) so the outer env keeps its own reference.
  // ------------------------------------------------------------------

  /** Claim the funcref-table slot (and pending hoist) for a closure site. */
  private claimClosureSlot(
    expr: ClosureExpr,
    fnType: FnType,
    layout: ClosureDef,
    captures: { name: string; type: RhoType }[],
  ): { slot: number; name: string } {
    const name = `closure$${this.closureCounter++}`;
    const slot = this.table.length;
    this.table.push(name);
    this.pendingClosures.push({ name, expr, fnType, layout, captures });
    return { slot, name };
  }

  /** Funcref slot of the shared thunk wrapping a top-level function. */
  private fnRefSlot(info: FnValueInfo): { slot: number; name: string } {
    const existing = this.fnRefSlots.get(info.fnName);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `fnref$${info.fnName}$${slot}`;
    this.table.push(thunkName);
    this.hoistedFuncs.push(this.buildFnRefThunk(thunkName, info));
    const entry = { slot, name: thunkName };
    this.fnRefSlots.set(info.fnName, entry);
    return entry;
  }

  /**
   * Funcref slot of the shared hoisted body behind every method value of one
   * impl method: `(env, p1..pn) { return Type__op(load env+16, p1..pn); }`.
   */
  private methodValueSlot(info: MethodValueInfo): { slot: number; name: string } {
    const existing = this.methodValueSlots.get(info.fnName);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `mval$${info.fnName}$${slot}`;
    this.table.push(thunkName);
    this.hoistedFuncs.push(this.buildMethodValueThunk(thunkName, info));
    const entry = { slot, name: thunkName };
    this.methodValueSlots.set(info.fnName, entry);
    return entry;
  }

  /**
   * Funcref slot of the shared hoisted body behind every fn value of one
   * variant constructor: `ctor$...(env, p) { return Enum.V(p); }` — the
   * body allocates the variant around the payload argument and returns it.
   */
  private variantCtorSlot(info: VariantCtorValueInfo): { slot: number; name: string } {
    const key = `${info.def.typeId}#${info.variantIndex}#${typeName(info.payloadTypes[0]!)}`;
    const existing = this.variantCtorSlots.get(key);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `ctor$${info.def.name}$$${info.def.variants[info.variantIndex]!.name}$${slot}`;
    this.table.push(thunkName);
    this.hoistedFuncs.push(this.buildVariantCtorThunk(thunkName, info));
    const entry = { slot, name: thunkName };
    this.variantCtorSlots.set(key, entry);
    return entry;
  }

  /**
   * `ctor$...(env, p) { allocEnum; return it; }`: the hoisted body behind a
   * variant constructor used as a fn value. The payload parameter is owned by
   * the thunk (a plain function parameter's ownership) and `allocEnum`
   * consumes it; the built enum is returned. Like the other thunks, this can
   * be built while another function is being lowered, so the per-function
   * lowering state is saved and restored around the build.
   */
  private buildVariantCtorThunk(name: string, info: VariantCtorValueInfo): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    const retType: RhoType = { kind: "enum", def: info.def };
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(info.fnType, "$env", true, false);
    const payload = this.makeLocal(info.payloadTypes[0]!, "$arg", true, false);
    const params: IrLocal[] = [envLocal, payload];
    const ret = this.newTemp(retType, "ctorVal");
    this.emitAllocEnum(
      { def: info.def, variantIndex: info.variantIndex, payloadTypes: info.payloadTypes },
      ret,
      [payload],
    );
    this.emit({ k: "return", src: ret.index });
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType,
      wasmRet: wasmOf(retType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /**
   * `fnref$...(env, p1..pn) { return target(p1..pn); }`: adapts a top-level
   * function (no env parameter) to the closure calling convention. The env
   * parameter is owned and dropped by the RC pass at frame end; the target
   * consumes the forwarded arguments directly. Thunks can be built while
   * another function is being lowered (a fn value inside an expression), so
   * the per-function lowering state is saved and restored around the build.
   */
  private buildFnRefThunk(name: string, info: FnValueInfo): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    const sig = this.check.functions.get(info.fnName);
    const retType = sig?.returnType ?? this.check.ctx.unit;
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(info.fnType, "$env", true, false);
    const params: IrLocal[] = [envLocal];
    for (const p of sig?.params ?? []) {
      const local = this.makeLocal(p.type, p.name, true, false);
      params.push(local);
      this.declareInScope(p.name, local);
    }
    const args = params.slice(1).map((l) => l.index);
    if (wasmOf(retType) !== "none") {
      const retTemp = this.newTemp(retType, "thunkRet");
      this.emit({ k: "call", dst: retTemp.index, func: info.fnName, args });
      this.emit({ k: "return", src: retTemp.index });
    } else {
      this.emit({ k: "call", func: info.fnName, args });
      this.emit({ k: "return" });
    }
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType,
      wasmRet: wasmOf(retType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /**
   * `mval$...(env, p1..pn) { return Type__op(recv, p1..pn); }`: the hoisted
   * body behind every method value of one impl method. The receiver is the
   * method value's only capture, read from the env at its capture offset with
   * a fresh reference (a dup for heap receivers, a plain load for values), so
   * the env's own reference survives every call and the receiver lives as long
   * as the method value does. Like fn-reference thunks, these can be built
   * while another function is being lowered, so the per-function state is
   * saved and restored around the build.
   */
  private buildMethodValueThunk(name: string, info: MethodValueInfo): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    const methodSig = this.check.functions.get(info.fnName);
    const retType = methodSig?.returnType ?? info.fnType.ret;
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(info.fnType, "$env", true, false);
    const params: IrLocal[] = [envLocal];
    for (const p of info.fnType.params) {
      const local = this.makeLocal(p, "$arg", true, false);
      params.push(local);
    }
    const layout = this.check.ctx.closureLayout([info.recvType]);
    const captureOffset = layout.captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4;
    const recv = this.newTemp(info.recvType, "mvalRecv");
    this.emit({
      k: "loadField",
      dst: recv.index,
      local: envLocal.index,
      offset: captureOffset,
      wasm: wasmOf(info.recvType) as WasmVal,
      heap: isHeap(info.recvType),
    });
    const args = [recv.index, ...params.slice(1).map((l) => l.index)];
    if (wasmOf(retType) !== "none") {
      const retTemp = this.newTemp(retType, "mvalRet");
      this.emit({ k: "call", dst: retTemp.index, func: info.fnName, args });
      this.emit({ k: "return", src: retTemp.index });
    } else {
      this.emit({ k: "call", func: info.fnName, args });
      this.emit({ k: "return" });
    }
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType,
      wasmRet: wasmOf(retType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /**
   * Emit a trait-object allocation for an upcast site: claim (or reuse) the
   * (trait, concrete type) vtable, then allocate the box — the closure object
   * shape with the vtable base in the fn-slot position and the payload value
   * stored as a strong reference. `payload` must already hold an owned
   * reference; the allocation consumes it.
   */
  private emitAllocDyn(info: DynUpcastInfo, dst: IrLocal, payload: IrLocal, site?: number): void {
    const layout = this.check.ctx.dynLayout(info.srcType);
    const vtable = this.claimDynVtable(info.dynType.traitName, info.srcType, info.entries, info.dynType);
    this.emit({
      k: "allocDyn",
      dst: dst.index,
      typeId: layout.typeId,
      size: layout.size,
      vtableSlot: vtable.slot,
      vtableCount: vtable.count,
      payloadOffset: layout.captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4,
      payload: payload.index,
      payloadWasm: wasmOf(info.srcType) as WasmVal,
      ...(site !== undefined ? { site } : {}),
    });
  }

  /**
   * Claim the funcref-table slots of one (trait, concrete type) vtable: one
   * consecutive slot per trait method in declaration order, each naming a
   * hoisted thunk that forwards the box's payload to the concrete impl
   * method. Every box of the pair stores the same base slot; a call adds the
   * method's declaration index.
   */
  private claimDynVtable(
    traitName: string,
    srcType: RhoType,
    entries: DynVtableEntry[],
    dynType: DynType,
  ): { slot: number; count: number } {
    const key = `${traitName}.${typeName(srcType)}`;
    const existing = this.dynVtables.get(key);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const typeMangled = typeName(srcType);
    entries.forEach((entry, i) => {
      const thunkName = `dyn$${traitName}$${typeMangled}$${entry.methodName}$${slot + i}`;
      this.table.push(thunkName);
      this.hoistedFuncs.push(this.buildDynThunk(thunkName, dynType, srcType, entry));
    });
    const vtable = { slot, count: entries.length };
    this.dynVtables.set(key, vtable);
    return vtable;
  }

  /**
   * `dyn$...(box, p1..pn) { return Type__method(load box+16, p1..pn); }`: the
   * hoisted body behind one vtable entry. The box parameter is owned; the
   * payload is read with a fresh reference (the RC pass turns the heap
   * loadField into a retain) and forwarded to the concrete method, which
   * consumes it. The RC pass then releases the box itself at frame end —
   * the method has finished by then, so forwarding the payload's ownership
   * out of the box matches the monomorphized receiver law exactly. Like the
   * other thunk builders, this can run while another function is being
   * lowered, so the per-function state is saved and restored around it.
   */
  private buildDynThunk(name: string, dynType: DynType, payloadType: RhoType, entry: DynVtableEntry): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: entry.returnType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const box = this.makeLocal(dynType, "$box", true, false);
    const params: IrLocal[] = [box];
    for (const pType of entry.paramTypes) {
      params.push(this.makeLocal(pType, "$arg", true, false));
    }
    const layout = this.check.ctx.dynLayout(payloadType);
    const payloadOffset = layout.captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4;
    const recv = this.newTemp(payloadType, "dynRecv");
    this.emit({
      k: "loadField",
      dst: recv.index,
      local: box.index,
      offset: payloadOffset,
      wasm: wasmOf(payloadType) as WasmVal,
      heap: isHeap(payloadType),
    });
    const args = [recv.index, ...params.slice(1).map((l) => l.index)];
    if (wasmOf(entry.returnType) !== "none") {
      const retTemp = this.newTemp(entry.returnType, "dynRet");
      this.emit({ k: "call", dst: retTemp.index, func: entry.mangled, args });
      this.emit({ k: "return", src: retTemp.index });
    } else {
      this.emit({ k: "call", func: entry.mangled, args });
      this.emit({ k: "return" });
    }
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType: entry.returnType,
      wasmRet: wasmOf(entry.returnType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /** Lower one hoisted closure body: `(env, params...) -> ret`. */
  lowerClosureBody(pending: PendingClosure): IrFunc {
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.curStepFrame = undefined;
    this.currentSig = {
      name: pending.name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: pending.fnType.ret,
      declSpan: pending.expr.span,
    };
    // A hoisted closure body is never the program's main: the Result-main
    // epilogue must not leak into it from whatever function was lowered last.
    this.resultMain = undefined;
    this.devirtFacts.clear();
    this.labelFlags.clear();
    this.closureProvenance.clear();

    // The env parameter is an owned heap reference: the RC pass releases it
    // when the body returns, matching the reference the call site handed over.
    const envLocal = this.makeLocal(pending.fnType, "$env", true, false);
    this.currentEnvLocal = envLocal;
    const params: IrLocal[] = [envLocal];

    pending.expr.params.forEach((param, i) => {
      const type = pending.fnType.params[i] ?? { kind: "error" as const };
      const local = this.makeLocal(type, param.name, true, false);
      params.push(local);
      this.declareInScope(param.name, local);
    });
    pending.captures.forEach((capture, i) => {
      const slot = pending.layout.captures[i]!;
      const cellDef = capture.boxed ? cellDefOf(capture.type) : undefined;
      this.declareInScope(capture.name, {
        capture: true,
        offset: slot.offset,
        type: capture.type,
        ...(capture.boxed && cellDef !== undefined
          ? { boxed: true, valueType: capture.valueType, cellDef }
          : {}),
      });
    });

    this.lowerFnBody(pending.expr.body);

    const wasmRet = wasmOf(pending.fnType.ret);
    const last = this.emitList[this.emitList.length - 1];
    if (wasmRet !== "none" && last?.k !== "return" && last?.k !== "unreachable") {
      this.emit({ k: "unreachable" });
    }

    this.currentEnvLocal = undefined;
    return {
      name: pending.name,
      params,
      locals: this.locals,
      retType: pending.fnType.ret,
      wasmRet,
      body: this.emitList,
    };
  }

  /** Read a capture slot out of the current closure's env into `dst`. */
  private emitCaptureRead(dst: IrLocal, slot: CaptureSlot): void {
    const env = this.currentEnvLocal;
    if (env === undefined) return;
    const wasm = wasmOf(slot.type);
    if (wasm === "none") return;
    // heap:true makes the RC pass turn this into load + dupReg, so the read
    // yields an owned reference without touching the env's own.
    this.emit({
      k: "loadField",
      dst: dst.index,
      local: env.index,
      offset: slot.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(slot.type),
    });
  }

  /** Read the boxed value out of a cell held by a local (fresh ref for heap values). */
  private emitCellRead(dst: IrLocal, slot: CellSlot): void {
    const wasm = wasmOf(slot.valueType);
    if (wasm === "none") return;
    this.emit({
      k: "loadField",
      dst: dst.index,
      local: slot.local,
      offset: slot.cellDef.fields[0]!.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(slot.valueType),
    });
  }

  /**
   * Read the boxed value behind a boxed capture slot into `dst`: first take a
   * fresh reference to the cell from the env, then read the value out of it.
   * The cell temp is released at frame end; the cell itself stays owned by the
   * env and every other capturing closure.
   */
  private emitBoxedCaptureRead(dst: IrLocal, slot: CaptureSlot): void {
    const valueType = slot.valueType!;
    const wasm = wasmOf(valueType);
    if (wasm === "none") return;
    const cell = this.newTemp(slot.type, "capCell");
    this.emitCaptureRead(cell, slot);
    this.emit({
      k: "loadField",
      dst: dst.index,
      local: cell.index,
      offset: slot.cellDef!.fields[0]!.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(valueType),
    });
  }

  /** Allocate the zero-capture closure object wrapping a top-level function. */
  private emitFnRefAlloc(info: FnValueInfo, dst: IrLocal | undefined, site?: number): void {
    const target = dst ?? this.newTemp(info.fnType, "fnref");
    const { slot, name } = this.fnRefSlot(info);
    const layout = this.check.ctx.closureLayout([]);
    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures: [],
      ...(site !== undefined ? { site } : {}),
    });
    this.closureProvenance.set(target.index, name);
  }

  /** The fn-value allocation behind a variant constructor (`E.V` as a value). */
  private emitVariantCtorAlloc(info: VariantCtorValueInfo, dst: IrLocal | undefined, site?: number): void {
    const target = dst ?? this.newTemp(info.fnType, "ctorval");
    const { slot, name } = this.variantCtorSlot(info);
    const layout = this.check.ctx.closureLayout([]);
    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures: [],
      ...(site !== undefined ? { site } : {}),
    });
    this.closureProvenance.set(target.index, name);
  }

  /**
   * `call_indirect` through table 0: the env object is passed as the callee's
   * first parameter, the arguments follow, and the funcref-table slot read
   * from env+12 sits on top of the stack as the dynamic table-index operand.
   * `slotBias` positions a vtable entry: a trait object stores the first slot
   * of its (concrete type, trait) table at +12, and a call adds the method's
   * declaration index.
   */
  private emitCallIndirect(
    callee: IrLocal,
    args: number[],
    paramTypes: RhoType[],
    retType: RhoType,
    dst: IrLocal | undefined,
    slotBias = 0,
    /** The call expression's source span, when the caller is a user-written call — the debug build's shadow entry stamps it. Compiler-introduced dispatch (a `show` call, a fill closure) carries none. */
    span?: Span,
  ): void {
    // The table slot lives at env+12; an i32 read needs no RC involvement.
    let slot = this.newTemp(I32_TYPE, "fnslot");
    this.emit({
      k: "loadField",
      dst: slot.index,
      local: callee.index,
      offset: CLOSURE_SLOT_OFFSET,
      wasm: "i32",
      heap: false,
    });
    if (slotBias !== 0) {
      const biased = this.newTemp(I32_TYPE, "fnslot");
      const bias = this.newTemp(I32_TYPE, "fnslotBias");
      this.emit({ k: "const", dst: bias.index, wasm: "i32", value: slotBias });
      this.emit({
        k: "binop",
        dst: biased.index,
        op: "add",
        wasm: "i32",
        lhs: slot.index,
        rhs: bias.index,
      });
      slot = biased;
    }
    // The parameter ABI: value-struct parameters FLATTEN into their member
    // list (flattenWasmParams, field-declaration order) — the same order
    // the callee's own wasm signature uses, so the call_indirect type
    // matches. Group ARGS were already evaluated one temp per rho value;
    // the emitter expands each into its members' operands in this order.
    // The RESULT half is the same mirror: a value-struct result records its
    // flattened member widths on `retWasmList` (the signature the hoisted
    // body was built with), and the emitter collects the answers into the
    // destination group's consecutive locals in that order.
    const paramWasm = flattenWasmParams(paramTypes);
    const retWasm = wasmOf(retType);
    const retWasmList =
      isGroupType(retType) && retWasm !== "none" ? flattenWasmResults(retType) : undefined;
    const instr: IrInstr = {
      k: "callIndirect",
      callee: callee.index,
      slot: slot.index,
      args,
      paramWasm,
      retWasm,
      ...(retWasmList !== undefined ? { retWasmList } : {}),
      ...(span !== undefined ? { span: { start: span.start } } : {}),
    };
    if (dst !== undefined && dst.wasm !== "none" && retWasm !== "none") {
      (instr as Extract<IrInstr, { k: "callIndirect" }>).dst = dst.index;
    }
    this.emit(instr);
  }

  /**
   * Resolve a callee name to a devirtualizable callee: a plain (non-cell,
   * non-capture) local of this frame that carries a live devirt fact. Scope
   * resolution applies, so a same-named shadow never picks up an outer fact;
   * boxed variables are read through a cell that another closure may have
   * rewritten and never carry facts in the first place.
   */
  private devirtTarget(name: string): { local: IrLocal; hoisted: string } | undefined {
    const entry = this.lookupEntry(name);
    if (entry === undefined || "capture" in entry || "cell" in entry) return undefined;
    const hoisted = this.devirtFacts.get(entry.index);
    if (hoisted === undefined) return undefined;
    return { local: entry, hoisted };
  }

  /** Function body: the tail expression (if any) is returned. */
  private lowerFnBody(block: BlockExpr): void {
    this.pushScope();
    const ret = this.currentSig!.returnType;
    const lowerTail = (t: Expr): void => {
      if (this.resultMain !== undefined) {
        this.emitResultMainReturn(t, t.span);
        return;
      }
      if (isUnitType(ret)) {
        this.evalExpr(t, undefined);
      } else {
        const temp = this.evalToTemp(t, "fnTail", true);
        if (temp !== undefined) {
          this.emit({ k: "return", src: temp.index });
        } else {
          this.emit({ k: "return" });
        }
      }
    };
    this.lowerStmtList(block.stmts, block.tail, lowerTail);
    this.popScope();
  }

  /** Statement-position block: the tail expression is evaluated and discarded. */
  private lowerStmtBlock(block: BlockExpr): void {
    this.pushScope();
    this.lowerStmtList(block.stmts, block.tail, (t) => this.evalExpr(t, undefined));
    this.popScope();
  }

  /**
   * Lower a statement list with the labeled-jump guards. The region's owner is
   * the innermost loop on the lowering stack (undefined at function level).
   * After a statement that may execute a labeled jump escaping past this
   * region, the remaining statements and the region's tail run inside an `if`
   * that checks the escape flags: a flagged jump only branches out of the
   * innermost loop, so every level between the site and the target must skip
   * its leftover iteration code on the way up.
   */
  private lowerStmtList(
    stmts: Stmt[],
    tail: Expr | undefined,
    lowerTail: (t: Expr) => void,
  ): void {
    const ownerLoop = this.loopStack[this.loopStack.length - 1]?.node;
    let i = 0;
    for (; i < stmts.length; i++) {
      const stmt = stmts[i]!;
      if (this.debugFull) this.emitStepSite(stmt);
      if (this.covOn) this.emitCovSite(stmt);
      this.lowerStmt(stmt);
      const escapes = this.escapeFlagsOf(stmt, ownerLoop);
      if (escapes.length === 0) continue;
      if (i + 1 < stmts.length || tail !== undefined) {
        this.emitEscapeGuard(escapes, () => {
          for (i++; i < stmts.length; i++) {
            // The escape-guard path lowers these statements exactly once, so
            // the coverage build stamps them HERE: a labeled jump past them
            // must not cost the statements it skips their counters, and a
            // fall-through run must count them like any other statement. The
            // step hook keeps its own shape (no sites on this path).
            if (this.covOn) this.emitCovSite(stmts[i]!);
            this.lowerStmt(stmts[i]!);
          }
          if (tail !== undefined) lowerTail(tail);
        });
      }
      return;
    }
    if (tail !== undefined) lowerTail(tail);
  }

  // ------------------------------------------------------------------
  // Instrumented builds: the rho_debug.step hook sites
  // ------------------------------------------------------------------

  /**
   * The instrumented build's statement-boundary hook (`debugFull`), called
   * from `lowerStmtList` immediately before each user statement lowers.
   * Mints the enclosing function's shadow frame lazily (a frame exists
   * exactly while that function carries at least one site), snapshots the
   * locals visible at the boundary (innermost scope first, shadowed names
   * resolved to their innermost binding), records the site — the
   * statement's span, the visible locals, the site's id — and emits one
   * zero-argument call to the synthetic `rho_debug.step` extern stamped
   * with the id. The emitter turns each stamped call into the frame's
   * shadow-block spill (the site's visible locals, then the frame and
   * statement ids into the block's header words) followed by the import
   * call; the host import reads the block to render the stopped frame.
   *
   * The frame is keyed to the function being lowered: the synthesized
   * thunk builders save and restore the surrounding function's lowering
   * state but emit no statements, so they never mint frames of their own
   * and the enclosing function's frame survives their save/restore.
   */
  private emitStepSite(stmt: Stmt): void {
    let frame = this.curStepFrame;
    if (frame === undefined) {
      frame = {
        id: this.stepFrames.length,
        name: this.currentSig?.name ?? "$fn",
        base: 0, // assigned once every frame's slot count is final (lowerModule)
        locals: [],
        steps: [],
      };
      this.curStepFrame = frame;
      this.stepFrames.push(frame);
    }
    // The visible locals, innermost scope first; a shadowed name resolves
    // to its innermost binding. A local keeps one 8-byte slot for the
    // frame's whole lifetime (the union of its sites' lists), so every
    // site's spill of the same binding reads and writes the same slot.
    const seenNames = new Set<string>();
    const locals: DebugStepLocal[] = [];
    for (let s = this.scopes.length - 1; s >= 0; s--) {
      for (const [name, entry] of this.scopes[s]!) {
        if (seenNames.has(name)) continue;
        if ("capture" in entry) continue; // a closure capture rides the env object, not this frame
        if ("cell" in entry) {
          // A boxed `let mut`: the value rides the cell's single field, so
          // the spill loads that field out of the cell pointer. Only a
          // scalar-cell value has a single slot to spill into.
          const valueWasm = wasmOf(entry.valueType);
          if (!isStepSpillableWasm(valueWasm) || isGroupType(entry.valueType)) continue;
          seenNames.add(name);
          locals.push(
            this.stepSlotFor(frame, {
              name,
              local: entry.local,
              wasm: valueWasm,
              type: typeName(entry.valueType),
              cellOffset: entry.cellDef.fields[0]?.offset ?? 0,
            }),
          );
          continue;
        }
        const wasm = entry.wasm;
        // Spillable: a scalar width or a heap pointer, but never a GROUP
        // (whose "i32" is the placeholder — the value is several slots) and
        // never a temporary.
        if (entry.isTemp || !isStepSpillableWasm(wasm) || isGroupType(entry.type)) continue;
        seenNames.add(name);
        locals.push(
          this.stepSlotFor(frame, {
            name,
            local: entry.index,
            wasm,
            type: typeName(entry.type),
          }),
        );
      }
    }
    const stmtId = frame.steps.length;
    frame.steps.push({ stmt: stmtId, start: stmt.span.start, end: stmt.span.end, locals });
    this.emit({ k: "call", func: DEBUG_STEP_FUNC, args: [], debugStep: stmtId });
  }

  /** The frame-local slot entry for one spilled local: the first site that
   * names the IR local assigns the slot, every later site reuses it. */
  private stepSlotFor(frame: DebugFrameInfo, info: Omit<DebugStepLocal, "slot">): DebugStepLocal {
    const found = frame.locals.find((l) => l.local === info.local);
    if (found !== undefined) return found;
    const entry: DebugStepLocal = { ...info, slot: frame.locals.length * 8 };
    frame.locals.push(entry);
    return entry;
  }

  /**
   * The coverage build's statement boundary (`covOn`), called from
   * `lowerStmtList` immediately before each user statement lowers — on the
   * escape-guard path too, where the step hook keeps no sites (coverage must
   * answer for every statement that runs). Records the statement's span as
   * the NEXT slot — site i answers counter word i — and emits one
   * zero-argument call stamped `covSlot: slot`, the same synthetic
   * `rho_debug.step` call shape the step hook stamps (so every IR pass
   * between here and the emitter treats it like any other void extern call).
   * The emitter expands the stamp into the slot's i32 increment; a
   * coverage-only build declares no `rho_debug.step` extern, so no import
   * exists and no host hook runs — the per-statement cost is the three
   * instructions of the increment itself.
   */
  private emitCovSite(stmt: Stmt): void {
    const slot = this.coverageSites.length;
    this.coverageSites.push({ start: stmt.span.start, end: stmt.span.end });
    this.emit({ k: "call", func: DEBUG_STEP_FUNC, args: [], covSlot: slot });
  }

  // ------------------------------------------------------------------
  // Labeled loops: flag locals, escape scans, guards and body-end exits
  // ------------------------------------------------------------------

  /**
   * The escape flags a single statement may leave set when it completes: the
   * flag of every labeled jump inside it whose target loop encloses this
   * region. Jumps whose target lies inside the statement are consumed at that
   * inner loop's own body end and do not concern this region; plain jumps
   * (target is the site's innermost loop) branch exactly and set no flag.
   */
  private escapeFlagsOf(stmt: Stmt, ownerLoop: WhileStmt | LoopExpr | ForStmt | undefined): IrLocal[] {
    const scan = this.scanLabeledJumps([stmt], undefined, ownerLoop);
    const flags = new Set<IrLocal>();
    for (const site of scan.sites) {
      if (site.plain) continue;
      if (scan.loopsSeen.has(site.target)) continue;
      const label = site.target.label;
      if (label === undefined) continue;
      const entry = this.labelFlags.get(label);
      const flag = site.isContinue ? entry?.cont : entry?.brk;
      if (flag !== undefined) flags.add(flag);
    }
    return [...flags];
  }

  /**
   * Collect every labeled jump in a statement list. `loopsSeen` records the
   * loop statements the walk descended into, so a caller can tell whether a
   * jump's target lies inside the scanned subtree (its flag is consumed there)
   * or above it (the flag escapes the subtree). The walk stops at closure
   * bodies — labels never reach across a closure boundary, the checker
   * already rejects those — and skips loop conditions and for-iterables,
   * where the checker rejects every jump form.
   */
  private scanLabeledJumps(
    stmts: Stmt[],
    tail: Expr | undefined,
    ownerLoop: WhileStmt | LoopExpr | ForStmt | undefined,
  ): { sites: LabeledJumpSite[]; loopsSeen: Set<WhileStmt | LoopExpr | ForStmt> } {
    const sites: LabeledJumpSite[] = [];
    const loopsSeen = new Set<WhileStmt | LoopExpr | ForStmt>();
    const chain: (WhileStmt | LoopExpr | ForStmt)[] = [];

    const visitExpr = (expr: Expr): void => {
      switch (expr.kind) {
        case "BlockExpr":
          this.scanBlockInto(expr, visitStmt, visitExpr);
          break;
        case "LoopExpr":
          // The loop EXPRESSION is a loop the walk descends into: its body
          // may hold labeled jumps targeting it (its own consumption) or an
          // enclosing loop (the flags escape this subtree).
          loopsSeen.add(expr);
          chain.push(expr);
          this.scanBlockInto(expr.body, visitStmt, visitExpr);
          chain.pop();
          break;
        case "IfExpr":
          visitExpr(expr.cond);
          this.scanBlockInto(expr.thenBranch, visitStmt, visitExpr);
          if (expr.elseBranch !== undefined) {
            if (expr.elseBranch.kind === "IfExpr") {
              visitExpr(expr.elseBranch);
            } else {
              this.scanBlockInto(expr.elseBranch, visitStmt, visitExpr);
            }
          }
          break;
        case "MatchExpr":
          visitExpr(expr.scrutinee);
          for (const arm of expr.arms) {
            if (arm.guard !== undefined) visitExpr(arm.guard);
            visitExpr(arm.body);
          }
          break;
        case "ClosureExpr":
          break; // another function: its labels are checked separately
        case "CallExpr":
          visitExpr(expr.callee);
          for (const arg of expr.args) visitExpr(arg);
          break;
        case "UnaryExpr":
          visitExpr(expr.operand);
          break;
        case "BinaryExpr":
          visitExpr(expr.left);
          visitExpr(expr.right);
          break;
        case "FieldExpr":
          visitExpr(expr.object);
          break;
        case "IndexExpr":
          visitExpr(expr.object);
          visitExpr(expr.index);
          break;
        case "SliceExpr":
          visitExpr(expr.object);
          visitExpr(expr.start);
          visitExpr(expr.end);
          break;
        case "TryExpr":
          visitExpr(expr.expr);
          break;
        case "CastExpr":
          visitExpr(expr.expr);
          break;
        case "StructLitExpr":
          for (const field of expr.fields) visitExpr(field.value);
          if (expr.base !== undefined) visitExpr(expr.base);
          break;
        case "TupleExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "ArrayLitExpr":
        case "SetLitExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "MapLitExpr":
          for (const entry of expr.entries) {
            visitExpr(entry.key);
            visitExpr(entry.value);
          }
          break;
        case "InterpStringExpr":
          for (const part of expr.parts) {
            if (part.kind === "expr") visitExpr(part.expr);
          }
          break;
        default:
          break;
      }
    };

    const visitStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "WhileStmt":
        case "ForStmt": {
          loopsSeen.add(stmt);
          chain.push(stmt);
          this.scanBlockInto(stmt.body, visitStmt, visitExpr);
          chain.pop();
          break;
        }
        case "BreakStmt":
        case "ContinueStmt": {
          if (stmt.label === undefined) break;
          const target = this.check.labelTargets.get(stmt);
          if (target === undefined) break; // checker reported; lower best-effort
          const innermost = chain.length > 0 ? chain[chain.length - 1]! : ownerLoop;
          sites.push({
            stmt,
            isContinue: stmt.kind === "ContinueStmt",
            target,
            plain: target === innermost,
          });
          break;
        }
        case "LetStmt":
          visitExpr(stmt.init);
          break;
        case "AssignStmt":
          if (stmt.target.kind !== "VarTarget") visitExpr(stmt.target.object);
          if (stmt.target.kind === "IndexTarget") visitExpr(stmt.target.index);
          visitExpr(stmt.value);
          break;
        case "ExprStmt":
          visitExpr(stmt.expr);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) visitExpr(stmt.value);
          break;
      }
    };

    for (const stmt of stmts) visitStmt(stmt);
    if (tail !== undefined) visitExpr(tail);
    return { sites, loopsSeen };
  }

  private scanBlockInto(
    block: BlockExpr,
    visitStmt: (s: Stmt) => void,
    visitExpr: (e: Expr) => void,
  ): void {
    for (const stmt of block.stmts) visitStmt(stmt);
    if (block.tail !== undefined) visitExpr(block.tail);
  }

  /**
   * Allocate the flag locals a labeled loop's inner jumps set, registered for
   * the body's lowering and removed afterwards. Called with the loop-level
   * scan of its body, so only kinds actually used get a local.
   */
  private registerLabelFlags(stmt: WhileStmt | LoopExpr | ForStmt, sites: LabeledJumpSite[]): void {
    if (stmt.label === undefined) return;
    let entry = this.labelFlags.get(stmt.label);
    for (const site of sites) {
      if (site.target !== stmt) continue;
      if (entry === undefined) {
        entry = {};
        this.labelFlags.set(stmt.label, entry);
      }
      if (site.isContinue) {
        if (entry.cont === undefined) entry.cont = this.newTemp(BOOL_TYPE, `contFlag.${stmt.label}`);
      } else {
        if (entry.brk === undefined) entry.brk = this.newTemp(BOOL_TYPE, `brkFlag.${stmt.label}`);
      }
    }
  }

  private unregisterLabelFlags(stmt: WhileStmt | LoopExpr | ForStmt): void {
    if (stmt.label !== undefined) this.labelFlags.delete(stmt.label);
  }

  /** Store 1 into an escape flag: a labeled jump is in flight. */
  private emitFlagSet(flag: IrLocal): void {
    const one = this.newTemp(BOOL_TYPE, "flagSet");
    this.emit({ k: "const", dst: one.index, wasm: "i32", value: 1 });
    this.emit({ k: "storeLocal", dst: flag.index, src: one.index, wasm: "i32" });
  }

  /** Store 0 into an escape flag: the target loop consumed the jump. */
  private emitFlagClear(flag: IrLocal): void {
    const zero = this.newTemp(BOOL_TYPE, "flagClr");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    this.emit({ k: "storeLocal", dst: flag.index, src: zero.index, wasm: "i32" });
  }

  /** `if flag != 0 { body }` — one escape-flag test. */
  private emitIfFlagSet(flag: IrLocal, body: () => void): void {
    const isSet = this.newTemp(BOOL_TYPE, "jumpFlag");
    const zero = this.newTemp(BOOL_TYPE, "jumpZero");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isSet.index,
      op: "ne",
      wasm: "i32",
      lhs: flag.index,
      rhs: zero.index,
    });
    const list: IrInstr[] = [];
    this.intoList(list, body);
    this.emit({ k: "if", cond: isSet.index, then: list, else: [] });
  }

  /**
   * Emit a nested `if` chain whose innermost else holds `rest`: every
   * in-flight escape flag skips the region's remaining code, so a labeled
   * jump's abandoned iteration never runs the statements after its site.
   */
  private emitEscapeGuard(flags: IrLocal[], rest: () => void): void {
    if (flags.length === 0) {
      rest();
      return;
    }
    const flag = flags[0]!;
    const isSet = this.newTemp(BOOL_TYPE, "escFlag");
    const zero = this.newTemp(BOOL_TYPE, "escZero");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isSet.index,
      op: "ne",
      wasm: "i32",
      lhs: flag.index,
      rhs: zero.index,
    });
    const restList: IrInstr[] = [];
    this.intoList(restList, () => this.emitEscapeGuard(flags.slice(1), rest));
    this.emit({ k: "if", cond: isSet.index, then: [], else: restList });
  }

  /**
   * The body-end machinery of a loop whose body may complete with a
   * labeled-jump flag set. Flags targeting loops above this one propagate
   * (`if flag { break }` — the target consumes them further up, so they stay
   * set); this loop's own flags are consumed: cleared, then the branch —
   * `break` exits, `continue` re-runs this loop (a desugared `for` steps its
   * counter or index first, exactly like a plain `continue`).
   */
  private emitLoopJumpExits(
    stmt: WhileStmt | LoopExpr | ForStmt,
    ctx: LoopCtx,
    sites: LabeledJumpSite[],
  ): void {
    const handled = new Set<string>();
    for (const site of sites) {
      if (site.plain || site.target === stmt) continue;
      const label = site.target.label;
      if (label === undefined) continue;
      const key = `${label}\u0000${site.isContinue ? "c" : "b"}`;
      if (handled.has(key)) continue;
      handled.add(key);
      const entry = this.labelFlags.get(label);
      const flag = site.isContinue ? entry?.cont : entry?.brk;
      if (flag === undefined) continue;
      this.emitIfFlagSet(flag, () => {
        this.emit({ k: "brk" });
      });
    }
    if (stmt.label === undefined) return;
    const entry = this.labelFlags.get(stmt.label);
    if (entry?.brk !== undefined) {
      const flag = entry.brk;
      this.emitIfFlagSet(flag, () => {
        this.emitFlagClear(flag);
        this.emit({ k: "brk" });
      });
    }
    if (entry?.cont !== undefined) {
      const flag = entry.cont;
      this.emitIfFlagSet(flag, () => {
        this.emitFlagClear(flag);
        if (ctx.kind !== "while") this.emitForStep(ctx);
        this.emit({ k: "continue" });
      });
    }
  }

  // ------------------------------------------------------------------
  // Statements
  // ------------------------------------------------------------------

  private lowerStmt(stmt: Stmt): void {
    switch (stmt.kind) {
      case "LetStmt":
        this.lowerLet(stmt);
        break;
      case "AssignStmt":
        this.lowerAssign(stmt);
        break;
      case "WhileStmt":
        this.lowerWhile(stmt);
        break;
      case "ForStmt":
        this.lowerFor(stmt);
        break;
      case "ReturnStmt":
        this.lowerReturn(stmt);
        break;
      case "BreakStmt":
        this.lowerBreak(stmt);
        break;
      case "ContinueStmt":
        this.lowerContinue(stmt);
        break;
      case "ExprStmt": {
        this.evalToTemp(stmt.expr, "stmt");
        break;
      }
    }
  }

  /**
   * `break` / `break label`. A plain break — or one whose target is the
   * innermost loop — is a single branch out of the loop, exactly as before.
   * A labeled break crossing at least one loop boundary sets its target's
   * flag first: the branch itself only exits the innermost loop, and the
   * enclosing body-end checks and region guards carry the exit the rest of
   * the way up.
   */
  private lowerBreak(stmt: BreakStmt): void {
    const ctx = this.loopStack[this.loopStack.length - 1];
    // `break EXPR;` — the value moves into the target loop's result local
    // BEFORE the branch: the loop's join reads it after the `while`. A valued
    // break is never labeled (the parser's label resolution owns the lone
    // identifier), so the target is the innermost loop — the checker refused
    // every while/for target before lowering ever ran.
    if (stmt.value !== undefined) {
      const target = this.check.labelTargets.get(stmt) ?? ctx?.node;
      const targetCtx =
        target !== undefined && ctx?.node === target ? ctx : this.loopStack.find((c) => c.node === target);
      if (targetCtx?.resultLocal !== undefined) {
        this.evalExpr(stmt.value, targetCtx.resultLocal);
      } else {
        // Error recovery (the checker refused this break); evaluate anyway.
        this.evalExpr(stmt.value, undefined);
      }
    }
    // The unrolled fixed-array loop has no wasm loop to branch to: every
    // break is flag-based (the loop's own flag for plain breaks and breaks
    // naming this loop; the target's flag for jumps crossing to an outer
    // loop) plus a leaveBlock out of this copy's region. See
    // lowerFixArrayFor for the copy-guard scheme.
    if (ctx?.kind === "forFixArray") {
      this.lowerFixArrayJump(stmt, ctx, true);
      return;
    }
    if (stmt.label !== undefined) {
      const target = this.check.labelTargets.get(stmt);
      if (target !== undefined && ctx?.node !== undefined && ctx.node !== target) {
        const flags = this.labelFlags.get(stmt.label);
        if (flags?.brk !== undefined) this.emitFlagSet(flags.brk);
      }
    }
    this.emit({ k: "brk" });
  }

  /**
   * A `break`/`continue` inside an unrolled fixed-array `for`. A break —
   * plain, or labeled with THIS loop's name — sets the loop's escape flag
   * (every later copy's guard then skips) and leaves the current copy's
   * region. A continue naming this loop only leaves the region: the next
   * copy IS the next element, and no flag is involved. A labeled jump
   * naming an OUTER loop sets that loop's flag (its body-end machinery
   * consumes it) and leaves this copy the same way.
   */
  private lowerFixArrayJump(stmt: BreakStmt | ContinueStmt, ctx: LoopCtx, isBreak: boolean): void {
    if (stmt.label !== undefined) {
      const target = this.check.labelTargets.get(stmt);
      if (target !== undefined && ctx.node !== target) {
        const flags = this.labelFlags.get(stmt.label);
        const flag = isBreak ? flags?.brk : flags?.cont;
        if (flag !== undefined) this.emitFlagSet(flag);
      } else if (isBreak && ctx.brkFlag !== undefined) {
        this.emitFlagSet(ctx.brkFlag);
      }
    } else if (isBreak && ctx.brkFlag !== undefined) {
      this.emitFlagSet(ctx.brkFlag);
    }
    this.emit({ k: "leaveBlock" });
  }

  /**
   * `continue` / `continue label`. A plain continue steps the desugared for's
   * counter or index, then branches to the loop head. A labeled continue
   * targeting an outer loop sets that loop's continue flag and breaks out of
   * the innermost loop; the target's body-end consumption clears the flag,
   * steps the target loop (if it is a desugared for), and branches to its
   * condition — the exact semantics of jumping straight to that loop's head.
   */
  private lowerContinue(stmt: ContinueStmt): void {
    const ctx = this.loopStack[this.loopStack.length - 1];
    if (ctx?.kind === "forFixArray") {
      this.lowerFixArrayJump(stmt, ctx, false);
      return;
    }
    let plain = true;
    if (stmt.label !== undefined) {
      const target = this.check.labelTargets.get(stmt);
      if (target !== undefined && ctx?.node !== undefined && ctx.node !== target) {
        plain = false;
        const flags = this.labelFlags.get(stmt.label);
        if (flags?.cont !== undefined) this.emitFlagSet(flags.cont);
      }
    }
    if (plain) {
      if (ctx !== undefined && ctx.kind !== "while") {
        this.emitForStep(ctx);
      }
      this.emit({ k: "continue" });
    } else {
      this.emit({ k: "brk" });
    }
  }

  private lowerLet(stmt: LetStmt): void {
    const declared = this.check.localTypes.get(stmt) ?? this.typeOf(stmt.init);
    const cellDef = this.check.boxedLocals.get(stmt);
    if (cellDef !== undefined) {
      this.lowerBoxedLet(stmt, declared, cellDef);
      return;
    }

    if (stmt.destructure !== undefined) {
      this.lowerDestructuringLet(stmt.destructure, declared, stmt.init);
      return;
    }

    // Deferred initialization (`let x: T;`): the slot declares without a
    // value. A heap slot starts null, and the RC pass treats a valueless
    // declare as "uninit" — no frame-end drop, no defensive drop on the
    // first store — while `rho_drop(0)` is a runtime no-op, so the
    // scope-exit paths stay sound on every partial path (see rc.ts's
    // ownership-model header). The checker has already rejected every read
    // before the initializing assignment.
    if (stmt.deferred === true) {
      const local = this.makeLocal(declared, stmt.name, false, false);
      this.declareInScope(stmt.name, local);
      this.emit({ k: "declareLocal", local: local.index });
      return;
    }

    const local = this.makeLocal(declared, stmt.name, false, false);

    // The initializer is evaluated before the name enters scope, so a shadowing
    // redeclaration reads the value it shadows (`let x = 1; let x = x + 1;`
    // binds 2), matching the checker's resolution; declaring first would make
    // the initializer read the fresh, still-uninitialized local.
    if (local.wasm === "none") {
      this.evalExpr(stmt.init, undefined);
      this.declareInScope(stmt.name, local);
      this.emit({ k: "declareLocal", local: local.index });
      return;
    }

    const temp = this.evalToTemp(stmt.init, `init.${stmt.name}`);
    this.declareInScope(stmt.name, local);
    if (temp !== undefined) {
      this.emit({ k: "declareLocal", local: local.index, init: temp.index });
      // Devirtualization: when the initializer was a closure object allocated
      // right here (lambda, method value, or fn reference), the variable holds
      // an object whose funcref slot is statically known — until some later
      // use kills that fact (see devirtFacts).
      const hoisted = this.closureProvenance.get(temp.index);
      if (hoisted !== undefined) {
        this.devirtFacts.set(local.index, hoisted);
      }
    } else {
      this.emit({ k: "declareLocal", local: local.index });
    }
  }

  /**
   * `let (a, b) = t;`: evaluate the initializer once, then read each bound
   * element out of the tuple object into its own fresh local. Heap elements
   * load with `heap: true`, so the RC pass gives every binding its own strong
   * reference and the tuple itself (still owned by this scope) releases its
   * references at scope end — the same discipline a struct field read uses.
   */
  private lowerDestructuringLet(pat: DestructurePattern, tupleType: RhoType, init: Expr): void {
    if (tupleType.kind !== "struct") {
      // Ill-typed initializer (compile already failed): evaluate for effect.
      this.evalExpr(init, undefined);
      return;
    }
    const tuple = this.evalToTemp(init, "destructure");
    if (tuple === undefined) return;
    this.emitDestructureReads(pat.elems, tuple, tupleType.def);
  }

  /**
   * Emit the reads behind a (possibly nested) destructuring pattern: every
   * bound name loads its tuple field into a fresh local; a nested pattern
   * loads the sub-tuple first, then recurses into it. Heap fields load with
   * `heap: true`, so the RC pass gives each binding its own strong reference.
   */
  private emitDestructureReads(elems: DestructureElem[], holder: IrLocal, def: StructDef): void {
    elems.forEach((elem, i) => {
      const slot = def.fields[i];
      if (slot === undefined) return;
      const wasm = wasmOf(slot.type);
      if (elem.kind === "nested") {
        if (slot.type.kind !== "struct" || wasm === "none") return;
        const sub = this.newTemp(slot.type, "destr.sub");
        this.emit({
          k: "loadField",
          dst: sub.index,
          local: holder.index,
          offset: slot.offset,
          wasm: wasm as WasmVal,
          heap: slot.heap,
        });
        this.emitDestructureReads(elem.pattern.elems, sub, slot.type.def);
        return;
      }
      if (elem.wildcard) return;
      const local = this.makeLocal(slot.type, elem.name, false, false);
      this.declareInScope(elem.name, local);
      if (wasm === "none") {
        this.emit({ k: "declareLocal", local: local.index });
        return;
      }
      const value = this.newTemp(slot.type, `destr.${elem.name}`);
      this.emit({
        k: "loadField",
        dst: value.index,
        local: holder.index,
        offset: slot.offset,
        wasm: wasm as WasmVal,
        heap: slot.heap,
      });
      this.emit({ k: "declareLocal", local: local.index, init: value.index });
    });
  }

  /**
   * A `let mut` variable that closures capture mutably: the value goes into a
   * one-field heap cell allocated right here (a fresh cell per iteration when
   * the declaration runs inside a loop). The variable's scope entry is a
   * CellSlot, so every later read and write in this function routes through
   * the cell, and each capturing closure dup's the cell pointer into its env.
   */
  private lowerBoxedLet(stmt: LetStmt, valueType: RhoType, cellDef: StructDef): void {
    const cellType: RhoType = { kind: "struct", def: cellDef };
    const local = this.makeLocal(cellType, stmt.name, false, false);

    // Same ordering as `lowerLet`: the initializer evaluates before the name
    // enters scope, so a shadowing redeclaration reads the value it shadows.
    // A deferred declaration has no initializer: the cell allocates with its
    // field zeroed (null), and the checker's definite-assignment rule keeps
    // every read and capture off that path until the initializing store.
    const init = stmt.deferred === true ? undefined : this.evalToTemp(stmt.init, `init.${stmt.name}`);
    this.declareInScope(stmt.name, { cell: true, local: local.index, valueType, cellDef });
    const cell = this.newTemp(cellType, `cell.${stmt.name}`);
    const fields: IrFieldInit[] = [];
    const wasm = wasmOf(valueType);
    if (init !== undefined && wasm !== "none") {
      fields.push({ offset: cellDef.fields[0]!.offset, src: init.index, wasm: wasm as WasmVal });
    }
    this.emit({
      k: "allocStruct",
      dst: cell.index,
      typeId: cellDef.typeId,
      size: cellDef.size,
      fields,
      site: stmt.span.start,
    });
    this.emit({ k: "declareLocal", local: local.index, init: cell.index });
  }

  private resolveTarget(
    target: AssignTarget,
  ):
    | { kind: "local"; local: IrLocal }
    | { kind: "cell"; slot: CellSlot }
    | { kind: "capturedCell"; slot: CaptureSlot }
    | { kind: "field"; objTemp: IrLocal; field: FieldLayout }
    | { kind: "groupMember"; local: IrLocal; start: number; count: number }
    | undefined {
    if (target.kind === "VarTarget") {
      const entry = this.lookupEntry(target.name);
      if (entry === undefined) return undefined;
      if ("cell" in entry) return { kind: "cell", slot: entry };
      if ("capture" in entry) {
        if (entry.boxed) return { kind: "capturedCell", slot: entry };
        return undefined; // plain captured name: writes were rejected by the checker
      }
      return { kind: "local", local: entry };
    }
    // A fixed-array index target resolves here (lowerAssign routes only the
    // non-fixed-array index shapes to lowerIndexAssign): `a[i] = v` writes
    // the binding's own member slots, `heap.field[i] = v` writes the
    // containing object's inline words at the member's absolute offset.
    if (target.kind === "IndexTarget") {
      return this.resolveFixArrayIndexTarget(target);
    }
    const objType = this.typeOf(target.object);
    if (objType.kind !== "struct") return undefined;
    const field = objType.def.fields.find((f) => f.name === target.field);
    if (field === undefined) return undefined;
    // Writing through a VALUE STRUCT object: its members are wasm locals
    // (a group binding) or inline words of the containing heap object (a
    // group field read) — never a pointer, so the ordinary "copy the object
    // into a temp and store into it" path would write into a dying copy.
    // Two places result: a group binding member (`p.x = v` — groupSet into
    // the binding's own locals) and a group field of a heap object
    // (`line.a.x = v` — a storeField at the member's absolute offset, the
    // object pointer evaluated once).
    if (isValueStruct(objType)) {
      const span = valueStructFieldSpan(objType.def, target.field);
      if (span === undefined) return undefined;
      // A chain over group BINDINGS (a plain binding, a fixed-array element
      // `pts[0].x`, a value-struct field chain `g.inner.x`): the members are
      // the head binding's own wasm locals — write them through groupSet at
      // the accumulated member start.
      const binding = this.resolveGroupBindingPlace(target.object);
      if (binding !== undefined) {
        return {
          kind: "groupMember",
          local: binding.local,
          start: binding.start + span.start,
          count: span.count,
        };
      }
      // A group reached through memory: only a field chain over heap
      // objects (the checker refuses every other write place), so evaluate
      // the chain's HEAP BASE once and accumulate the member byte offset.
      // The ordinary field path then handles the write itself — scalar
      // member, whole group member, compound arithmetic or overload — at
      // the absolute offset, because it dispatches on the FIELD's own type
      // (the emitter expands a group-typed storeField member-wise).
      const place = this.resolveGroupMemoryPlace(target.object);
      if (place === undefined) return undefined;
      const subOffset = this.groupMemberByteOffset(objType.def, target.field);
      return {
        kind: "field",
        objTemp: place.base,
        field: { ...field, offset: place.byteOffset + subOffset },
      };
    }
    const objTemp = this.resolveBorrowedIndexedFieldObject(target.object);
    if (objTemp !== undefined) return { kind: "field", objTemp, field };
    const owned = this.newTemp(objType, "place");
    this.evalExpr(target.object, owned);
    return { kind: "field", objTemp: owned, field };
  }

  /**
   * The place object of a field write whose chain carries an indexed step:
   * the borrowed element pointer (`items[0].n = v`'s write place), zero RC
   * operations on the chain. Undefined — and the caller falls back to the
   * ordinary owned evaluation — for every chain without a heap-Array index
   * step (those keep their exact IR) or the lowerer cannot walk.
   */
  private resolveBorrowedIndexedFieldObject(object: Expr): IrLocal | undefined {
    if (!this.chainHasHeapIndexStep(object)) return undefined;
    return this.evalBorrowedIndexedPlace(object);
  }

  /**
   * A fixed-array index target `a[i]` / `g.cells[i]` / `heap.grid.cells[i]` /
   * `pairs[1][0]`: the checker's E0215 law already proved every index a
   * literal in range, so the place resolves like the value-struct member
   * law's — a chain over group BINDINGS writes the binding's own member
   * slots (`groupMember`, the groupSet path, the member start accumulated
   * through every field and index step), and a chain whose head is a HEAP
   * object writes the object's inline words at the member's absolute offset
   * (`field`, the storeField path, the base pointer evaluated once).
   * Undefined only on checker-rejected or unrepresentable sites, which the
   * caller lowers for effect.
   */
  private resolveFixArrayIndexTarget(
    target: IndexTarget,
  ):
    | { kind: "field"; objTemp: IrLocal; field: FieldLayout }
    | { kind: "groupMember"; local: IrLocal; start: number; count: number }
    | undefined {
    const objType = this.typeOf(target.object);
    if (!isFixArray(objType)) return undefined;
    const literal = target.index.kind === "IntLitExpr" ? Number(target.index.value) : undefined;
    if (literal === undefined || literal < 0 || literal >= objType.def.fixArray!.n) return undefined;
    const span = valueStructFieldSpan(objType.def, String(literal));
    if (span === undefined || span.count === 0) return undefined;
    if (target.object.kind === "IdentExpr") {
      const entry = this.lookupEntry(target.object.name);
      if (entry === undefined || "cell" in entry || "capture" in entry) return undefined;
      return { kind: "groupMember", local: entry, start: span.start, count: span.count };
    }
    // A chain over group bindings (a value struct local's field, a nested
    // array's element): the members live in the head binding's own locals,
    // flattened member order — accumulate each step's member start.
    const binding = this.resolveGroupBindingPlace(target.object);
    if (binding !== undefined) {
      return {
        kind: "groupMember",
        local: binding.local,
        start: binding.start + span.start,
        count: span.count,
      };
    }
    // A chain over heap objects: evaluate the base once, write at the
    // absolute offset.
    const place = this.resolveGroupMemoryPlace(target.object);
    if (place === undefined) return undefined;
    const m = valueStructMembers(objType.def)[span.start]!;
    const slot = objType.def.fields[literal]!;
    const pseudo: FieldLayout = {
      name: `[${literal}]`,
      type: slot.type,
      offset: place.byteOffset + m.offset,
      align: m.align,
      size: m.size,
      heap: false,
      weak: false,
    };
    return { kind: "field", objTemp: place.base, field: pseudo };
  }

  /**
   * The member place of a group-typed chain whose head is a group BINDING:
   * `g.cells`, `g.inner.cells`, `pairs[1]` — each names a run of the head
   * binding's own wasm locals, at the flattened member start every field
   * and constant index step accumulates. A heap step (a heap struct's field
   * read) breaks the walk — that chain belongs to `resolveGroupMemoryPlace`.
   */
  private resolveGroupBindingPlace(expr: Expr): { local: IrLocal; start: number } | undefined {
    if (expr.kind === "IdentExpr") {
      const entry = this.lookupEntry(expr.name);
      if (entry === undefined || "cell" in entry || "capture" in entry) return undefined;
      return { local: entry, start: 0 };
    }
    if (expr.kind === "IndexExpr") {
      // A constant index into a fixed array: the element IS a run of the
      // same binding's members, `span(index)` further in.
      const objType = this.typeOf(expr.object);
      if (!isFixArray(objType)) return undefined;
      const literal = expr.index.kind === "IntLitExpr" ? Number(expr.index.value) : undefined;
      if (literal === undefined || literal < 0 || literal >= objType.def.fixArray!.n) {
        return undefined;
      }
      const inner = this.resolveGroupBindingPlace(expr.object);
      if (inner === undefined) return undefined;
      const span = valueStructFieldSpan(objType.def, String(literal));
      if (span === undefined) return undefined;
      return { local: inner.local, start: inner.start + span.start };
    }
    if (expr.kind !== "FieldExpr") return undefined;
    const objType = this.typeOf(expr.object);
    if (!isValueStruct(objType)) return undefined;
    const inner = this.resolveGroupBindingPlace(expr.object);
    if (inner === undefined) return undefined;
    const span = valueStructFieldSpan(objType.def, expr.field);
    if (span === undefined) return undefined;
    return { local: inner.local, start: inner.start + span.start };
  }

  /**
   * The memory place of a group-typed field chain: evaluate the chain's
   * HEAP BASE pointer once (the outermost object) and return it with the
   * byte offset the whole chain accumulates. `line.a.b.x` over group fields
   * a and b yields (linePtr, a.offset + memberOffset(b in a) +
   * memberOffset(x in b) - memberOffset(x's own start))... in practice the
   * caller adds the final field's member offset itself; this walk returns
   * the base of the FIELD the target names (`line.a`'s first member), so
   * every step through a nested group adds its member-relative offset.
   */
  private resolveGroupMemoryPlace(expr: Expr): { base: IrLocal; byteOffset: number } | undefined {
    if (expr.kind === "IndexExpr") {
      // A constant index into a fixed-array field of a heap object: the
      // element's members sit `span(index)` members into the same bytes the
      // walk is already addressing.
      const objType = this.typeOf(expr.object);
      if (!isFixArray(objType)) return undefined;
      const literal = expr.index.kind === "IntLitExpr" ? Number(expr.index.value) : undefined;
      if (literal === undefined || literal < 0 || literal >= objType.def.fixArray!.n) {
        return undefined;
      }
      const inner = this.resolveGroupMemoryPlace(expr.object);
      if (inner === undefined) return undefined;
      const span = valueStructFieldSpan(objType.def, String(literal));
      if (span === undefined) return undefined;
      return { base: inner.base, byteOffset: inner.byteOffset + valueStructMembers(objType.def)[span.start]!.offset };
    }
    if (expr.kind !== "FieldExpr") return undefined;
    const objType = this.typeOf(expr.object);
    if (objType.kind !== "struct") return undefined;
    const field = objType.def.fields.find((f) => f.name === expr.field);
    if (field === undefined) return undefined;
    if (isValueStruct(objType)) {
      // Another group step: recurse; this field's first member sits at the
      // accumulated offset plus the field's own member offset (0 for the
      // first field, aligned offsets deeper in).
      const inner = this.resolveGroupMemoryPlace(expr.object);
      if (inner === undefined) return undefined;
      return { base: inner.base, byteOffset: inner.byteOffset + this.groupMemberByteOffset(objType.def, field.name) };
    }
    // The heap base: evaluate once. When the chain below carries a heap-Array
    // index step the base is the borrowed indexed place (`items[0].p.x = v`:
    // the element pointer read with zero RC operations, the group members
    // written at their absolute offsets); otherwise the ordinary owned field
    // read (a heap struct field read dups its reference, so the temp owns
    // its reference and the RC pass releases it at frame end).
    const borrowed = this.resolveBorrowedIndexedFieldObject(expr.object);
    if (borrowed !== undefined) return { base: borrowed, byteOffset: field.offset };
    const baseTemp = this.newTemp(objType, "place");
    this.evalExpr(expr.object, baseTemp);
    return { base: baseTemp, byteOffset: field.offset };
  }

  /** Byte offset of a field's FIRST member within its value struct's group. */
  private groupMemberByteOffset(def: StructDef, fieldName: string): number {
    const span = valueStructFieldSpan(def, fieldName);
    if (span === undefined || span.count === 0) return 0;
    return valueStructMembers(def)[span.start]!.offset;
  }

  private lowerAssign(stmt: AssignStmt): void {
    if (stmt.target.kind === "IndexTarget") {
      // A fixed-array element write is a member write in place: resolveTarget
      // resolves it to the group place (the binding's own members, or the
      // containing object's inline words), and the shared group/field write
      // path below handles plain, compound and whole-group forms. Every
      // other index write (heap Array, Bytes) takes the runtime-call route.
      if (!isFixArray(this.typeOf(stmt.target.object))) {
        this.lowerIndexAssign(stmt, stmt.target);
        return;
      }
    }
    const resolved = this.resolveTarget(stmt.target);
    if (resolved === undefined) {
      // Invalid target (compile already failed); evaluate for completeness.
      this.evalExpr(stmt.value, undefined);
      return;
    }

    if (resolved.kind === "cell") {
      this.lowerCellAssign(stmt, resolved.slot);
      return;
    }
    if (resolved.kind === "capturedCell") {
      this.lowerCapturedCellAssign(stmt, resolved.slot);
      return;
    }

    if (resolved.kind === "local") {
      const local = resolved.local;
      // Reassignment destroys any devirtualization proof for this variable:
      // the value is whatever the right-hand side evaluates to.
      this.devirtFacts.delete(local.index);
      if (local.wasm === "none") {
        this.evalExpr(stmt.value, undefined);
        return;
      }
      if (stmt.op === "=") {
        const temp = this.evalToTemp(stmt.value, `assign.${local.name ?? local.index}`);
        if (temp !== undefined) {
          this.emit({ k: "storeLocal", dst: local.index, src: temp.index, wasm: local.wasm });
        }
        return;
      }
      // Appending to a string hands the variable's own reference to the helper
      // so that it can extend the string in place; the result is stored back.
      if (isStringType(local.type) && stmt.op === "+=") {
        // A single-scalar interpolation appends without the intermediate
        // one-value string: the helper formats the scalar into the
        // accumulator's buffer directly (same consuming law as concat).
        const scalar = this.scalarAppendTarget(stmt.value);
        if (scalar !== undefined) {
          const arg = this.evalToTemp(scalar.expr, "append");
          if (arg !== undefined) {
            const joined = this.newTemp(local.type, "appended");
            this.emit({ k: "call", dst: joined.index, func: scalar.func, args: [local.index, arg.index] });
            this.emit({ k: "storeLocal", dst: local.index, src: joined.index, wasm: local.wasm });
          }
          return;
        }
        const rhs = this.evalToTemp(stmt.value, "append");
        if (rhs !== undefined) {
          const joined = this.newTemp(local.type, "appended");
          this.emit({ k: "call", dst: joined.index, func: "rho_str_concat", args: [local.index, rhs.index] });
          this.emit({ k: "storeLocal", dst: local.index, src: joined.index, wasm: local.wasm });
        }
        return;
      }
      // Overloaded compound assignment on a user struct/enum: `x op= y` calls
      // the impl method and stores the result back. Passing the variable's own
      // reference as `self` moves its current value into the call (the impl
      // method takes self by value, so the old value drops exactly as in
      // `x = x op y`) and the store binds the new one.
      if (local.type.kind === "struct" || local.type.kind === "enum") {
        const method = this.check.compoundAssignCalls.get(stmt);
        const rhs = this.evalToTemp(stmt.value, "rhs");
        if (method !== undefined && rhs !== undefined) {
          const result = this.newTemp(local.type, "assignOp");
          this.emit({ k: "call", dst: result.index, func: method, args: [local.index, rhs.index] });
          this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: local.wasm });
        }
        return;
      }
      // Compound assignment: x op= e
      const irOp = irOpForCompoundAssign(stmt.op, local.type);
      if (irOp === undefined) return;
      const cur = this.readLocal(local, ".cur");
      // x /= const and x %= const take the same reduction as the binary form.
      if (cur !== undefined && (irOp === "div" || irOp === "rem")) {
        const d = this.constDivisorValue(stmt.value, local.type);
        if (d !== undefined) {
          const result = this.emitDivRemByConst(cur, d, irOp === "rem", local.type);
          this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: local.wasm });
          return;
        }
      }
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (cur !== undefined && rhs !== undefined) {
        let rhsOperand = rhs;
        if (stmt.op === "<<=" || stmt.op === ">>=") {
          rhsOperand = this.convertShiftCount(rhs, local.type);
        }
        const result = this.newTemp(local.type, "assignOp");
        this.emit({
          k: "binop",
          dst: result.index,
          op: irOp,
          wasm: local.wasm,
          lhs: cur.index,
          rhs: rhsOperand.index,
          // Byte masking law: a compound assignment on a byte target masks.
          ...(narrowLawOf(local.type) !== undefined ? { mask: narrowLawOf(local.type)! } : {}),
          // A plain division keeps its site's span (trap record kind 3).
          ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
          // Debug builds stamp += -= *= on i32/i64 bindings with the
          // overflow-check marker (kind 9), same as the binary form.
          ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(local.type, stmt.span) : {}),
        });
        this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: local.wasm });
      }
      return;
    }

    // Assignment into a value-struct BINDING's member(s): `p.x = v` writes
    // the binding's own wasm local (groupSet); `p.a = q` copies q's members
    // into the binding's member slots — no memory, no RC traffic, and the
    // other members keep their values.
    if (resolved.kind === "groupMember") {
      const { local, start, count } = resolved;
      this.devirtFacts.delete(local.index);
      if (count === 0) {
        this.evalExpr(stmt.value, undefined);
        return;
      }
      const def = local.type.kind === "struct" ? local.type.def : undefined;
      if (def === undefined) return;
      const members = valueStructMembers(def);
      const overloaded = stmt.op !== "=" ? this.check.compoundAssignCalls.get(stmt) : undefined;
      if (overloaded !== undefined && count > 1) {
        // Overloaded compound on a whole group field: read the members into
        // a group temp, call, write back member-wise.
        const curType = local.type;
        const cur = this.newTemp(curType, "curMember");
        const fieldMembers = valueStructMembers(curType.kind === "struct" ? curType.def : def);
        for (let i = 0; i < count; i++) {
          const m = members[start + i]!;
          this.emit({ k: "groupGet", dst: cur.index, src: local.index, member: start + i, wasm: m.wasm, ...(count > 1 ? { dstMember: i } : {}) });
        }
        const rhs = this.evalToTemp(stmt.value, "rhs");
        if (rhs !== undefined) {
          const result = this.newTemp(curType, "assignOp");
          this.emit({ k: "call", dst: result.index, func: overloaded, args: [cur.index, rhs.index] });
          for (let i = 0; i < count; i++) {
            const m = fieldMembers[i]!;
            const piece = this.newTemp(m.type, "assignOp.member");
            this.emit({ k: "groupGet", dst: piece.index, src: result.index, member: i, wasm: m.wasm });
            this.emit({ k: "groupSet", dst: local.index, member: start + i, src: piece.index, wasm: m.wasm });
          }
        }
        return;
      }
      if (stmt.op !== "=" && count === 1) {
        const m = members[start]!;
        const irOp = irOpForCompoundAssign(stmt.op, m.type);
        if (irOp !== undefined) {
          const cur = this.newTemp(m.type, "curMember");
          this.emit({ k: "groupGet", dst: cur.index, src: local.index, member: start, wasm: m.wasm });
          const rhs = this.evalToTemp(stmt.value, "rhs");
          if (rhs !== undefined) {
            let rhsOperand = rhs;
            if (stmt.op === "<<=" || stmt.op === ">>=") rhsOperand = this.convertShiftCount(rhs, m.type);
            const result = this.newTemp(m.type, "assignOp");
            this.emit({
              k: "binop",
              dst: result.index,
              op: irOp,
              wasm: m.wasm,
              lhs: cur.index,
              rhs: rhsOperand.index,
              ...(narrowLawOf(m.type) !== undefined ? { mask: narrowLawOf(m.type)! } : {}),
              ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
              ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(m.type, stmt.span) : {}),
            });
            this.emit({ k: "groupSet", dst: local.index, member: start, src: result.index, wasm: m.wasm });
          }
        }
        return;
      }
      // Plain `=`: a scalar member takes its temp straight in; a whole
      // group field copies member by member.
      if (count === 1) {
        const m = members[start]!;
        const temp = this.evalToTemp(stmt.value, `assign.${local.name ?? local.index}`);
        if (temp !== undefined) {
          this.emit({ k: "groupSet", dst: local.index, member: start, src: temp.index, wasm: m.wasm });
        }
        return;
      }
      const srcTemp = this.evalToTemp(stmt.value, `assign.${local.name ?? local.index}`);
      if (srcTemp === undefined) return;
      for (let i = 0; i < count; i++) {
        const m = members[start + i]!;
        const piece = this.newTemp(m.type, "copy.member");
        this.emit({ k: "groupGet", dst: piece.index, src: srcTemp.index, member: i, wasm: m.wasm });
        this.emit({ k: "groupSet", dst: local.index, member: start + i, src: piece.index, wasm: m.wasm });
      }
      return;
    }

    // Field assignment
    const { objTemp, field } = resolved;
    if (field.size === 0) return;
    const fieldWasm = wasmOf(field.type) as WasmVal;

    if (stmt.op === "=") {
      const temp = this.evalToTemp(stmt.value, "fieldVal");
      if (temp !== undefined) {
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: temp.index });
      }
      return;
    }

    // Overloaded compound field assignment on a user struct/enum: read the
    // field as a fresh reference, call the impl method with it as `self`, and
    // store the result back (the RC pass drops the field's old value on the
    // overwrite — the same law as `x.f = x.f op y`).
    if (field.type.kind === "struct" || field.type.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const cur = this.newTemp(field.type, "curField");
      this.emit({
        k: "loadField",
        dst: cur.index,
        local: objTemp.index,
        offset: field.offset,
        wasm: fieldWasm,
        heap: field.heap,
      });
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(field.type, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
      }
      return;
    }

    // Compound field assignment
    const irOp = irOpForCompoundAssign(stmt.op, field.type);
    if (irOp === undefined) return;
    const cur = this.newTemp(field.type, "curField");
    this.emit({
      k: "loadField",
      dst: cur.index,
      local: objTemp.index,
      offset: field.offset,
      wasm: fieldWasm,
      heap: field.heap,
    });
    // f /= const and f %= const take the same reduction as the binary form.
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, field.type);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", field.type);
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
        return;
      }
    }
    // A single-scalar interpolation appends without the intermediate
    // one-value string: the helper formats the scalar into the field's buffer
    // directly (the fresh field reference is consumed exactly like concat's).
    const fieldScalar =
      stmt.op === "+=" && isStringType(field.type) ? this.scalarAppendTarget(stmt.value) : undefined;
    if (fieldScalar !== undefined) {
      const arg = this.evalToTemp(fieldScalar.expr, "rhs");
      if (arg !== undefined) {
        const result = this.newTemp(field.type, "assignOp");
        this.emit({ k: "call", dst: result.index, func: fieldScalar.func, args: [cur.index, arg.index] });
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
      }
      return;
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, field.type);
    }
    const result = this.newTemp(field.type, "assignOp");
    if (isStringType(field.type) && stmt.op === "+=") {
      // The old field value was read as a new reference, so the helper builds
      // a new string; storing it drops the one the field held.
      this.emit({ k: "call", dst: result.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
    } else {
      this.emit({
        k: "binop",
        dst: result.index,
        op: irOp,
        wasm: fieldWasm,
        lhs: cur.index,
        rhs: rhsOperand.index,
        // Byte masking law: a compound assignment on a byte field masks.
        ...(narrowLawOf(field.type) !== undefined ? { mask: narrowLawOf(field.type)! } : {}),
        // A plain division keeps its site's span (trap record kind 3).
        ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
        // Debug builds stamp += -= *= on i32/i64 fields with the
        // overflow-check marker (kind 9), same as the binary form.
        ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(field.type, stmt.span) : {}),
      });
    }
    this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
  }

  /**
   * Assignment to a boxed variable from the enclosing function: the value is
   * written straight into the variable's cell (whose pointer the variable's
   * own local holds). The RC pass drops the old heap value before the
   * overwrite and the new value's ownership moves into the cell.
   */
  private lowerCellAssign(stmt: AssignStmt, slot: CellSlot): void {
    this.emitCellStore(slot.local, slot.valueType, slot.cellDef, stmt, String(slot.local));
  }

  /**
   * Assignment to a boxed capture from inside a closure body: take a fresh
   * reference to the shared cell out of the env, then store through it. The
   * cell temp is released at frame end; the cell itself lives until the last
   * env (or the enclosing function) drops its reference.
   */
  private lowerCapturedCellAssign(stmt: AssignStmt, slot: CaptureSlot): void {
    const cell = this.newTemp(slot.type, "capCell");
    this.emitCaptureRead(cell, slot);
    const label = stmt.target.kind === "VarTarget" ? stmt.target.name : "cap";
    this.emitCellStore(cell.index, slot.valueType!, slot.cellDef!, stmt, label);
  }

  /** Store `stmt.value` (or its compound-assignment result) into a cell's field. */
  private emitCellStore(
    holderIndex: number,
    valueType: RhoType,
    cellDef: StructDef,
    stmt: AssignStmt,
    label: string,
  ): void {
    const wasm = wasmOf(valueType);
    if (wasm === "none") {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const fieldWasm = wasm as WasmVal;
    const offset = cellDef.fields[0]!.offset;

    if (stmt.op === "=") {
      const temp = this.evalToTemp(stmt.value, `assign.${label}`);
      if (temp !== undefined) {
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: temp.index });
      }
      return;
    }

    // Appending through a cell: the current value is read as a fresh
    // reference, so the helper builds a new string; storing it drops the one
    // the cell held (inserted by the RC pass via dropField). A single-scalar
    // interpolation appends through the scalar-append helpers directly —
    // no intermediate one-value string.
    if (isStringType(valueType) && stmt.op === "+=") {
      const cur = this.newTemp(valueType, "curCell");
      this.emit({ k: "loadField", dst: cur.index, local: holderIndex, offset, wasm: fieldWasm, heap: true });
      const scalar = this.scalarAppendTarget(stmt.value);
      if (scalar !== undefined) {
        const arg = this.evalToTemp(scalar.expr, "append");
        if (arg !== undefined) {
          const joined = this.newTemp(valueType, "appended");
          this.emit({ k: "call", dst: joined.index, func: scalar.func, args: [cur.index, arg.index] });
          this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: joined.index });
        }
        return;
      }
      const rhs = this.evalToTemp(stmt.value, "append");
      if (rhs !== undefined) {
        const joined = this.newTemp(valueType, "appended");
        this.emit({ k: "call", dst: joined.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: joined.index });
      }
      return;
    }

    // Overloaded compound assignment through a cell on a user struct/enum:
    // read the cell's value as a fresh reference, call the impl method with
    // it as `self`, and store the result back (the RC pass drops the cell's
    // old value on the overwrite, mirroring `x = x op y` for boxed places).
    if (valueType.kind === "struct" || valueType.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const cur = this.newTemp(valueType, "curCell");
      this.emit({
        k: "loadField",
        dst: cur.index,
        local: holderIndex,
        offset,
        wasm: fieldWasm,
        heap: isHeap(valueType),
      });
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(valueType, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: result.index });
      }
      return;
    }

    // Compound assignment through the cell.
    const irOp = irOpForCompoundAssign(stmt.op, valueType);
    if (irOp === undefined) return;
    const cur = this.newTemp(valueType, "curCell");
    this.emit({
      k: "loadField",
      dst: cur.index,
      local: holderIndex,
      offset,
      wasm: fieldWasm,
      heap: isHeap(valueType),
    });
    // x /= const and x %= const on a captured variable take the same
    // reduction as the binary form.
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, valueType);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", valueType);
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: result.index });
        return;
      }
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, valueType);
    }
    const result = this.newTemp(valueType, "assignOp");
    this.emit({
      k: "binop",
      dst: result.index,
      op: irOp,
      wasm: fieldWasm,
      lhs: cur.index,
      rhs: rhsOperand.index,
      // Byte masking law: a compound assignment on a byte target masks.
      ...(narrowLawOf(valueType) !== undefined ? { mask: narrowLawOf(valueType)! } : {}),
      // A plain division keeps its site's span (trap record kind 3).
      ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
      // Debug builds stamp += -= *= on captured i32/i64 cells with the
      // overflow-check marker (kind 9), same as the binary form.
      ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(valueType, stmt.span) : {}),
    });
    this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: result.index });
  }

  private lowerWhile(stmt: WhileStmt): void {
    if (stmt.letPattern !== undefined) {
      this.lowerWhileLet(stmt);
      return;
    }
    // The loop body runs many times, and its condition is re-evaluated after
    // every iteration: any assignment inside the body is loop-carried, so
    // devirtualization facts die before the condition is lowered (a use in the
    // condition must stay indirect when a later iteration may see a new value).
    this.killFactsAssignedIn(stmt.body);
    const condTemp = this.newTemp(BOOL_TYPE, "cond");

    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.evalExpr(stmt.cond, condTemp);
    });

    const ctx: LoopCtx = { kind: "while", node: stmt };
    // One scan drives the whole labeled-jump machinery: the flags this loop's
    // own label needs, the escapes its body leaves set, and its body-end
    // propagation checks.
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);

    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.emitLoopJumpExits(stmt, ctx, jumpSites);
    });

    this.unregisterLabelFlags(stmt);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `loop { BODY }` — the divergence loop. The shape is exactly the plain
   * `while` one with a constant-true condition (the `while let` desugar's
   * condition emission), so no new IR, runtime or RC shape exists: labels,
   * `break`/`continue`, the escape-flag machinery and the RC loop frames all
   * resolve through the ordinary paths. A checker-proven diverging loop (no
   * `break` anywhere in the body) lowers identically — the unreachable code
   * after it is the block walker's business, not this one's.
   */
  /**
   * `loop { BODY }` as an expression — the divergence loop with its value
   * law. The shape is exactly the plain `while` one with a constant-true
   * condition (the `while let` desugar's condition emission), so no new IR,
   * runtime or RC shape exists: labels, `break`/`continue`, the escape-flag
   * machinery and the RC loop frames all resolve through the ordinary paths.
   * The VALUE rides the loop-result local: declared BEFORE the loop (its RC
   * home sits outside the loop frame, so a break's frame drops keep it — the
   * same discipline the inliner's carrier local follows), zeroed to the
   * slot's own type (the value is never observed on the paths that reach the
   * zero), written by every `break EXPR;` targeting this loop, read by the
   * enclosing position after the loop. A loop with no break value skips the
   * local entirely.
   */
  private lowerLoopExpr(expr: LoopExpr, dst: IrLocal | undefined): void {
    const record = this.check.loopValueTypes.get(expr);
    const valueType = record?.valued === true ? record.joinType : undefined;
    let resultLocal: IrLocal | undefined;
    if (dst !== undefined) {
      resultLocal = dst;
    } else if (valueType !== undefined && wasmOf(valueType) !== "none") {
      // Discarded position (a statement `loop` with break values): the
      // throwaway local owns each break's value so the RC pass releases it —
      // the value moves, nothing leaks.
      resultLocal = this.newTemp(valueType, "loopVal");
    }
    if (resultLocal !== undefined) {
      this.emit({ k: "declareLocal", local: resultLocal.index });
      // Zero of the destination slot's own type before the loop: the slot is
      // initialized for the never-observed paths (a diverging loop's dead
      // reads, the RC state after the while), and a break's store overwrites
      // it (the zero's drop rides the store, the same law an if-branch's
      // zeroed else arm follows).
      this.emit({
        k: "const",
        dst: resultLocal.index,
        wasm: resultLocal.wasm === "none" ? "i32" : resultLocal.wasm,
        value: 0,
      });
    }

    const condTemp = this.newTemp(BOOL_TYPE, "cond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.emit({ k: "const", dst: condTemp.index, wasm: "i32", value: 1 });
    });

    const ctx: LoopCtx = { kind: "while", node: expr, resultLocal };
    // One scan drives the whole labeled-jump machinery: the flags this loop's
    // own label needs, the escapes its body leaves set, and its body-end
    // propagation checks.
    const jumpSites = this.scanLabeledJumps(expr.body.stmts, expr.body.tail, expr).sites;
    this.registerLabelFlags(expr, jumpSites);

    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      this.loopStack.push(ctx);
      this.lowerStmtBlock(expr.body);
      this.loopStack.pop();
      this.emitLoopJumpExits(expr, ctx, jumpSites);
    });

    this.unregisterLabelFlags(expr);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `while let PATTERN = EXPR { ... }`: the ordinary `while` shape whose
   * condition is constant true and whose body re-runs the match dispatch
   * every iteration — evaluate EXPR fresh, run the body with the pattern's
   * bindings on a match, and leave the loop through a `brk` on a non-match.
   * The dispatch reuses the match machinery's test tree (the same
   * `patternInfo` entries the checker resolved), so the sugar adds no new
   * wasm shape; labels and `break`/`continue` resolve exactly as in a plain
   * `while`, because this IS one at the IR level.
   */
  private lowerWhileLet(stmt: WhileStmt): void {
    const pattern = stmt.letPattern!;
    // The body runs many times and the matched expression is re-evaluated at
    // the top of every iteration: any assignment inside the body is
    // loop-carried (the same law lowerWhile applies).
    this.killFactsAssignedIn(stmt.body);
    const condTemp = this.newTemp(BOOL_TYPE, "cond");

    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.emit({ k: "const", dst: condTemp.index, wasm: "i32", value: 1 });
    });

    const ctx: LoopCtx = { kind: "while", node: stmt };
    // One scan drives the whole labeled-jump machinery: the flags this loop's
    // own label needs, the escapes its body leaves set, and its body-end
    // propagation checks.
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);

    // The per-iteration dispatch: the scrutinee re-evaluates into the same
    // match local every pass (the RC pass drops the previous pass's value
    // where the re-initialization lands), the test tree runs the body on a
    // full match, and a rejection clears the arm flag.
    const scrutType = this.typeOf(stmt.cond);
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const scrutTemp = this.evalToTemp(stmt.cond, "whileLetScrut");
      if (scrutTemp === undefined) {
        // Ill-typed expression (compile already failed): an empty body keeps
        // the wasm valid — the loop would spin forever, but it is dead code.
        return;
      }
      const matchLocal = this.newTemp(scrutType, "matchTmp");
      this.emit({ k: "declareLocal", local: matchLocal.index, init: scrutTemp.index });

      const ok = this.newTemp(BOOL_TYPE, "armOk");
      const okTrue = this.newTemp(BOOL_TYPE, "armOkYes");
      const okFalse = this.newTemp(BOOL_TYPE, "armOkNo");
      this.emit({ k: "const", dst: okTrue.index, wasm: "i32", value: 1 });
      this.emit({ k: "declareLocal", local: ok.index, init: okTrue.index });
      this.emit({ k: "const", dst: okFalse.index, wasm: "i32", value: 0 });
      const clearOk = (): void => {
        this.emit({ k: "storeLocal", dst: ok.index, src: okFalse.index, wasm: "i32" });
      };

      const info = this.check.patternInfo.get(pattern);
      const runBody = (): void => {
        this.loopStack.push(ctx);
        this.lowerStmtBlock(stmt.body);
        this.loopStack.pop();
        this.emitLoopJumpExits(stmt, ctx, jumpSites);
      };
      this.pushScope();
      if (info === undefined || info.kind === "wildcard") {
        // A pattern the checker failed to resolve: run the body every pass.
        runBody();
      } else {
        this.emitPatternTests(info, { local: matchLocal, type: scrutType }, runBody, clearOk);
      }
      this.popScope();

      // A completed body falls through to the loop's end (the next
      // iteration's dispatch); a rejected pattern exits the loop.
      this.emit({ k: "if", cond: ok.index, then: [], else: [{ k: "brk" }] });
    });

    this.unregisterLabelFlags(stmt);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * Kill devirtualization facts for every variable assigned anywhere inside
   * `block`, recursively (a loop body runs repeatedly and its condition is
   * re-checked, so any assignment inside it is loop-carried: a local that is
   * provably one closure before an iteration may hold another after it, and
   * uses before the assignment in source order still execute after it on the
   * next pass). Matching by name rather than by resolved local is
   * deliberately loose — a same-named shadow only kills more facts, which is
   * always sound. Bodies of nested closures do not count: their statements
   * target their own frame, not this one.
   */
  private f32ArgConv(t: RhoType | undefined): IrArgConv | undefined {
    return t !== undefined && t.kind === "prim" && t.name === "f32" ? "f32bits" : undefined;
  }

  private f32ResultConv(t: RhoType | undefined): IrArgConv | undefined {
    return t !== undefined && t.kind === "prim" && t.name === "f32" ? "bitsf32" : undefined;
  }

  private killFactsAssignedIn(block: BlockExpr): void {
    if (this.devirtFacts.size === 0) return;
    const names = new Set<string>();

    const visitStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "AssignStmt":
          if (stmt.target.kind === "VarTarget") {
            names.add(stmt.target.name);
          } else {
            visitExpr(stmt.target.object);
          }
          break;
        case "LetStmt":
          visitExpr(stmt.init);
          break;
        case "WhileStmt":
          visitExpr(stmt.cond);
          visitBlock(stmt.body);
          break;
        case "ForStmt":
          if (stmt.iterable.kind === "range") {
            visitExpr(stmt.iterable.start);
            visitExpr(stmt.iterable.end);
          } else {
            visitExpr(stmt.iterable.expr);
          }
          visitBlock(stmt.body);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) visitExpr(stmt.value);
          break;
        case "ExprStmt":
          visitExpr(stmt.expr);
          break;
        case "BreakStmt":
        case "ContinueStmt":
          break;
      }
    };

    const visitExpr = (expr: Expr): void => {
      switch (expr.kind) {
        case "BlockExpr":
          visitBlock(expr);
          break;
        case "LoopExpr":
          visitBlock(expr.body);
          break;
        case "IfExpr":
          visitExpr(expr.cond);
          visitBlock(expr.thenBranch);
          if (expr.elseBranch !== undefined) {
            if (expr.elseBranch.kind === "IfExpr") {
              visitExpr(expr.elseBranch);
            } else {
              visitBlock(expr.elseBranch);
            }
          }
          break;
        case "MatchExpr":
          visitExpr(expr.scrutinee);
          for (const arm of expr.arms) {
            if (arm.guard !== undefined) visitExpr(arm.guard);
            visitExpr(arm.body);
          }
          break;
        case "ClosureExpr":
          break; // another function: its statements do not touch this frame
        case "CallExpr":
          visitExpr(expr.callee);
          for (const arg of expr.args) visitExpr(arg);
          break;
        case "UnaryExpr":
          visitExpr(expr.operand);
          break;
        case "BinaryExpr":
          visitExpr(expr.left);
          visitExpr(expr.right);
          break;
        case "FieldExpr":
          visitExpr(expr.object);
          break;
        case "TryExpr":
          visitExpr(expr.expr);
          break;
        case "CastExpr":
          visitExpr(expr.expr);
          break;
        case "StructLitExpr":
          for (const field of expr.fields) visitExpr(field.value);
          if (expr.base !== undefined) visitExpr(expr.base);
          break;
        case "TupleExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "ArrayLitExpr":
        case "SetLitExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "MapLitExpr":
          for (const entry of expr.entries) {
            visitExpr(entry.key);
            visitExpr(entry.value);
          }
          break;
        case "InterpStringExpr":
          for (const part of expr.parts) {
            if (part.kind === "expr") visitExpr(part.expr);
          }
          break;
        default:
          break;
      }
    };

    const visitBlock = (b: BlockExpr): void => {
      for (const stmt of b.stmts) visitStmt(stmt);
      if (b.tail !== undefined) visitExpr(b.tail);
    };

    visitBlock(block);

    for (const [index] of this.devirtFacts) {
      const name = this.locals[index]?.name;
      if (name !== undefined && names.has(name)) {
        this.devirtFacts.delete(index);
      }
    }
  }

  /**
   * Desugar `for` into the existing while machinery. The iterable is evaluated
   * exactly once, at loop entry, into temps; the loop variable is re-bound at
   * the top of every iteration exactly like a `let` inside the loop body, so
   * the RC pass sees per-iteration ownership of heap elements.
   */
  /**
   * `for v in s` over a slice view: the ordinary index-loop shape — one
   * cursor 0..s.len (the window read once at entry, like every collection
   * loop's length), each element read through (owner, start + cursor) with
   * the view's own check and the existing unchecked helper. The check
   * region here is exactly the shape the range analysis's slice law deletes
   * (the cursor starts at 0, the bound is the view's own len word, and
   * every element read is the bare pre-step counter), so this loop runs
   * unchecked after elision; a store loop's compound sites keep the checks
   * the bulk fill/copy recognitions still refuse (their flat-body law
   * rejects the address shape). `for i, v in s` binds the cursor like the
   * array loop's index binding does; `for (a, b) in s` needs a tuple view,
   * which cannot exist (collection elements are refused), so the
   * destructure form reports through the checker's element law.
   */
  private lowerForOverSlice(stmt: ForStmt, varType: RhoType): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const elemType = isSlice(varType) ? varType.def.slice.elem : varType;
    const bytesView = isByteType(elemType);
    const elemAccessSpan = iterable.expr.span;

    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;

    // The window's length: the view's own word, read once at loop entry.
    const lenTemp = this.newTemp(I32_TYPE, "forLen");
    this.emit({ k: "groupGet", dst: lenTemp.index, src: seqTemp.index, member: 2, wasm: "i32" });

    const cursor = this.newTemp(I32_TYPE, "forIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    this.killFactsAssignedIn(stmt.body);
    const ctx: LoopCtx = { kind: "forArray", cursor, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      const loopVar = this.makeLocal(elemType, stmt.name, false, false);
      // s[cursor]: the view's own check, then the unchecked read — the
      // returned element is owned by the loop variable until the iteration
      // ends (a heap element rides the helper's dup, exactly like a[i]).
      const { owner, addr } = this.emitSliceAccessParts(seqTemp!, cursor, elemAccessSpan, true);
      const elem = this.newTemp(elemType, "forElem");
      if (elem.wasm !== "none") {
        if (bytesView) {
          this.emit({
            k: "call",
            dst: elem.index,
            func: "rho_bytes_get_unchecked",
            args: [owner.index, addr.index],
            borrowRecv: true,
            span: elemAccessSpan,
          });
        } else {
          const heapFlag = this.emitConstI32(isHeap(elemType) ? 1 : 0, "forElemHeap");
          this.emit({
            k: "call",
            dst: elem.index,
            func: `rho_array_get${arrayElemSuffix(elemType)}_unchecked`,
            args: [owner.index, addr.index, heapFlag.index],
            ...(groupArrayLayout(elemType) !== undefined ? {} : { borrowRecv: true as const }),
            resultConv: this.f32ResultConv(elemType),
            span: elemAccessSpan,
          });
        }
        this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
      } else {
        this.emit({ k: "declareLocal", local: loopVar.index });
      }

      this.pushScope();
      if (stmt.destructure !== undefined) {
        this.declareDestructuredLoopVars(stmt.destructure, loopVar);
      } else {
        this.declareInScope(stmt.name, loopVar);
      }
      if (stmt.indexName !== undefined) {
        const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
        const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
        this.emit({ k: "loadLocal", dst: indexVal.index, src: cursor.index, wasm: "i32" });
        this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
        this.declareInScope(stmt.indexName, indexLocal);
      }
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  private lowerFor(stmt: ForStmt): void {
    const varType = this.check.forVarTypes.get(stmt) ?? { kind: "error" as const };
    const iterable = stmt.iterable;

    // `for a, b in xs, ys`: the two-sequence zip form rides its own lowering
    // — one shared ordinal, two sides keeping their single-sequence laws.
    if (stmt.second !== undefined) {
      this.lowerForZip(stmt);
      return;
    }

    // `for v in fixedArray`: the unrolled element sequence — the iterable
    // evaluates once into a group temp, then N straight-line copies of the
    // body follow, each binding the loop variable to one element (member
    // order, groupGet per copy). There is no loop to step and no bounds to
    // check: N is part of the type.
    if (iterable.kind === "expr") {
      const srcType = this.typeOf(iterable.expr);
      if (isFixArray(srcType)) {
        this.lowerFixArrayFor(stmt, srcType);
        return;
      }
      if (isSlice(srcType)) {
        this.lowerForOverSlice(stmt, varType);
        return;
      }
      if (srcType.kind === "set") {
        this.lowerForOverTable(stmt, srcType.elem, undefined);
        return;
      }
      if (srcType.kind === "map") {
        this.lowerForOverTable(stmt, srcType.key, srcType.val);
        return;
      }
      if (srcType.kind === "prim" && srcType.name === "string") {
        this.lowerForOverString(stmt);
        return;
      }
    }

    if (iterable.kind === "range") {
      // ---- for v in a..b / a..=b ----
      const startTemp = this.evalToTemp(iterable.start, "forStart");
      const endTemp = this.evalToTemp(iterable.end, "forEnd");
      const cursor = this.newTemp(varType, "forCtr");
      if (startTemp !== undefined) {
        this.emit({ k: "loadLocal", dst: cursor.index, src: startTemp.index, wasm: wasmOf(varType) as WasmVal });
      }

      const condTemp = this.newTemp(BOOL_TYPE, "forCond");
      const condInstrs: IrInstr[] = [];
      this.intoList(condInstrs, () => {
        const lhs = this.newTemp(varType, "forCmpL");
        this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: cursor.wasm as WasmVal });
        const rhs = this.newTemp(varType, "forCmpR");
        if (endTemp !== undefined) {
          this.emit({ k: "loadLocal", dst: rhs.index, src: endTemp.index, wasm: endTemp.wasm as WasmVal });
        }
        this.emit({
          k: "binop",
          dst: condTemp.index,
          op: iterable.inclusive ? "le" : "lt",
          wasm: cursor.wasm === "none" ? "i32" : cursor.wasm,
          lhs: lhs.index,
          rhs: rhs.index,
        });
      });

      const bodyInstrs: IrInstr[] = [];
      // The body re-runs every iteration: assignments inside it are
      // loop-carried, so devirtualization facts die before the body lowers.
      this.killFactsAssignedIn(stmt.body);
      const ctx: LoopCtx = {
        kind: "forRange",
        cursor,
        end: endTemp,
        inclusive: iterable.inclusive,
        node: stmt,
      };
      const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
      this.registerLabelFlags(stmt, jumpSites);
      this.intoList(bodyInstrs, () => {
        // Bind the loop variable from the counter, like `let v = ctr;`.
        const loopVar = this.makeLocal(varType, stmt.name, false, false);
        const value = this.newTemp(varType, "forVal");
        this.emit({ k: "loadLocal", dst: value.index, src: cursor.index, wasm: cursor.wasm as WasmVal });
        this.emit({ k: "declareLocal", local: loopVar.index, init: value.index });

        this.pushScope();
        this.declareInScope(stmt.name, loopVar);
        this.loopStack.push(ctx);
        this.lowerStmtBlock(stmt.body);
        this.loopStack.pop();
        this.popScope();

        this.emitLoopJumpExits(stmt, ctx, jumpSites);
        this.emitForStep(ctx);
      });

      this.unregisterLabelFlags(stmt);
      this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
      return;
    }

    // Element accesses the loop itself performs (the implicit `seq[idx]` get)
    // carry the iterable's span, so a failing bounds check reports the loop.
    const elemAccessSpan = iterable.kind === "expr" ? iterable.expr.span : stmt.span;

    // ---- for v in array / bytes ----
    //
    // Every source lowers to the same index loop shape, so the RC pass and the
    // balance checker see one discipline for all of them:
    // - Array[T]: the array itself is the loop's sequence.
    // - Bytes: the buffer is read byte by byte (`rho_bytes_len` /
    //   `rho_bytes_get`); byte elements are unboxed, so no snapshot is needed.
    // The other collection sources have their own shapes: a Set/Map walks the
    // live table (lowerForOverTable — the fail-fast modification rule), and a
    // string decodes in place (lowerForOverString) — neither materializes a
    // snapshot any more.
    const srcType = this.typeOf(iterable.expr);
    let seqType: RhoType;
    let elemType: RhoType;
    let lenFunc: string;
    let getFunc: string;
    let getNeedsHeapFlag: boolean;
    if (srcType.kind === "bytes") {
      elemType = BYTE_TYPE;
      seqType = srcType;
      lenFunc = "rho_bytes_len";
      getFunc = "rho_bytes_get";
      getNeedsHeapFlag = false;
    } else {
      elemType = srcType.kind === "array" ? srcType.elem : varType;
      seqType = srcType;
      lenFunc = "rho_array_len";
      getFunc = `rho_array_get${arrayElemSuffix(elemType)}`;
      getNeedsHeapFlag = true;
    }

    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");

    const cursor = this.newTemp(I32_TYPE, "forIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });

    // Length is read once at loop entry; the dup keeps the sequence owned by
    // the enclosing scope for the element reads inside the body.
    let lenTemp: IrLocal | undefined;
    if (seqTemp !== undefined) {
      const lenArg = this.newTemp(seqType, "forLenArg");
      this.emit({ k: "loadLocal", dst: lenArg.index, src: seqTemp.index, wasm: "i32" });
      lenTemp = this.newTemp(I32_TYPE, "forLen");
      this.emit({ k: "call", dst: lenTemp.index, func: lenFunc, args: [lenArg.index] });
    }

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      if (lenTemp !== undefined) {
        this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
      }
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    // The body re-runs every iteration: assignments inside it are
    // loop-carried, so devirtualization facts die before the body lowers.
    this.killFactsAssignedIn(stmt.body);
    const ctx: LoopCtx = { kind: "forArray", cursor, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      const loopVar = this.makeLocal(elemType, stmt.name, false, false);
      if (seqTemp !== undefined) {
        // seq[idx]: the receiver is dup'd so the sequence stays owned by the
        // loop (the runtime drops its argument), and the returned element is
        // owned by the loop variable until the iteration ends.
        const recv = this.newTemp(seqType, "forSeqElem");
        this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
        const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
        this.emit({ k: "loadLocal", dst: idxArg.index, src: cursor.index, wasm: "i32" });
        const elem = this.newTemp(elemType, "forElem");
        if (elem.wasm === "none") {
          if (getNeedsHeapFlag) {
            const heapFlag = this.emitConstI32(isHeap(elemType) ? 1 : 0, "forElemHeap");
            this.emit({ k: "call", func: getFunc, args: [recv.index, idxArg.index, heapFlag.index], span: elemAccessSpan });
          } else {
            this.emit({ k: "call", func: getFunc, args: [recv.index, idxArg.index], span: elemAccessSpan });
          }
        } else if (getNeedsHeapFlag) {
          const heapFlag = this.emitConstI32(isHeap(elemType) ? 1 : 0, "forElemHeap");
          this.emit({
            k: "call",
            dst: elem.index,
            func: getFunc,
            args: [recv.index, idxArg.index, heapFlag.index],
            resultConv: this.f32ResultConv(elemType),
            span: elemAccessSpan,
          });
        } else {
          this.emit({
            k: "call",
            dst: elem.index,
            func: getFunc,
            args: [recv.index, idxArg.index],
            resultConv: this.f32ResultConv(elemType),
            span: elemAccessSpan,
          });
        }
        this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
      } else {
        this.emit({ k: "declareLocal", local: loopVar.index });
      }

      this.pushScope();
      if (stmt.destructure !== undefined) {
        // `for (k, v) in ...`: read each binding out of the pair local, like a
        // destructuring `let` of the loop variable (heap elements load with a
        // fresh reference, so each binding owns its value for the iteration).
        this.declareDestructuredLoopVars(stmt.destructure, loopVar);
      } else {
        this.declareInScope(stmt.name, loopVar);
      }
      // `for i, v in items`: the iteration index rides the same cursor the
      // element reads use, so the binding is a per-iteration copy of it —
      // exactly the loop variable's own discipline, for an immutable i32.
      if (stmt.indexName !== undefined) {
        const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
        const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
        this.emit({ k: "loadLocal", dst: indexVal.index, src: cursor.index, wasm: "i32" });
        this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
        this.declareInScope(stmt.indexName, indexLocal);
      }
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `for c in s` over a string: decode in place. One cursor rides the BYTE
   * offsets (the byte length is read once at loop entry, like every
   * collection loop's window), and each iteration decodes ONE scalar through
   * `rho_str_decode_at` — the chars() decode law, one U+FFFD per byte that
   * cannot join a well-formed sequence — then advances the cursor by the
   * decoded step. No `Array[char]` is materialized: the loop walks the
   * string's own bytes, so a string loop allocates nothing. `for i, c in s`
   * binds the character ORDINAL (0, 1, 2, ... — the same numbers the old
   * snapshot positions were), not the byte offset; the ordinal counts yielded
   * characters, so a `continue` steps it like the loop variable's own
   * discipline.
   */
  private lowerForOverString(stmt: ForStmt): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const seqType = this.typeOf(iterable.expr);
    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;

    // The byte length: the string's own word, read once at loop entry. A
    // string is immutable, so the window is exact for the whole walk.
    const lenTemp = this.newTemp(I32_TYPE, "forLen");
    this.emit({ k: "loadField", dst: lenTemp.index, local: seqTemp.index, offset: STR_OBJ_LEN, wasm: "i32", heap: false });

    const cursor = this.newTemp(I32_TYPE, "forByteIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });

    // The element ordinal, only when the loop binds an index; the decoded
    // step local, written per iteration and consumed by emitForStep.
    const ordinal = stmt.indexName !== undefined ? this.newTemp(I32_TYPE, "forOrd") : undefined;
    if (ordinal !== undefined) {
      this.emit({ k: "const", dst: ordinal.index, wasm: "i32", value: 0 });
    }
    const stepLocal = this.newTemp(I32_TYPE, "forStep");

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    this.killFactsAssignedIn(stmt.body);
    const ctx: LoopCtx = { kind: "forString", cursor, stepLocal, ordinal, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // Decode one scalar in place: one zero-allocation call, then the packed
      // answer comes apart — bits 0..20 the scalar, bits 21..23 the byte step.
      const recv = this.newTemp(seqType, "forSeqElem");
      this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
      const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
      this.emit({ k: "loadLocal", dst: idxArg.index, src: cursor.index, wasm: "i32" });
      const packed = this.newTemp(I32_TYPE, "forDecoded");
      this.emit({ k: "call", dst: packed.index, func: "rho_str_decode_at", args: [recv.index, idxArg.index] });
      const cp = this.newTemp(I32_TYPE, "forCp");
      const cpMask = this.emitConstI32(0x1fffff, "forCpMask");
      this.emit({ k: "binop", dst: cp.index, op: "and", wasm: "i32", lhs: packed.index, rhs: cpMask.index });
      const step = this.newTemp(I32_TYPE, "forStepVal");
      const stepShift = this.emitConstI32(21, "forStepShift");
      this.emit({ k: "binop", dst: step.index, op: "shr_u", wasm: "i32", lhs: packed.index, rhs: stepShift.index });
      this.emit({ k: "storeLocal", dst: stepLocal.index, src: step.index, wasm: "i32" });

      // The loop variable owns the scalar for the iteration (char is a
      // scalar: the binding is a plain copy, no RC traffic).
      const loopVar = this.makeLocal(CHAR_TYPE, stmt.name, false, false);
      this.emit({ k: "declareLocal", local: loopVar.index, init: cp.index });

      this.pushScope();
      this.declareInScope(stmt.name, loopVar);
      if (stmt.indexName !== undefined && ordinal !== undefined) {
        const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
        const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
        this.emit({ k: "loadLocal", dst: indexVal.index, src: ordinal.index, wasm: "i32" });
        this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
        this.declareInScope(stmt.indexName, indexLocal);
      }
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `for x in set` / `for (k, v) in m`: walk the table's slots DIRECTLY —
   * no snapshot array, no fresh pair objects per entry up front. The loop
   * records the table's modification counter at entry and, at the top of
   * every iteration, compares it against the counter's current word BEFORE
   * any slot read: a `set`/`add`/`remove` on the same table bumped it, and
   * the loop traps (the fail-fast Java rule, TRAP_KIND_MAP_MUTATED) with a
   * record whose offset names the mutation site (the table's modSite word,
   * staged by the mutating call), `index`/`length` the recorded generation
   * and the counter the check read. An add of an element the set already
   * holds, a removal of an absent key and every read bump nothing, so they
   * never trip the loop. The check keeps the table frozen for the walk —
   * cap, data and the slot fields stay exactly what entry read — so the
   * iteration order is the slot order (hash-table order, deliberately
   * unspecified), the same order the old snapshots had and `keys()`/
   * `values()` still have.
   *
   * Shapes per source:
   * - Set: the element rides the key field; `rho_ht_key` returns it owned
   *   (a narrow heap element dup'd inside, the table keeps its own), the
   *   loop variable binds it for the iteration. Zero allocation.
   * - Map, flat `(k, v)` / `(k, _)` pattern: each binding reads its own
   *   field directly (wildcards read nothing) — zero allocation.
   * - Map, whole-pair `kv` or a nested pattern: the pair is the loop
   *   variable's value, and a pair is a heap tuple, so each iteration
   *   allocates exactly the one pair the binding owns (the iteration-end
   *   drop releases it) — no entry-sized array up front any more.
   *
   * `for i, v` binds the element ORDINAL (the count of yielded elements —
   * the same numbers the old snapshot positions had), not the slot index.
   */
  private lowerForOverTable(stmt: ForStmt, keyType: RhoType, valType: RhoType | undefined): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const varType = this.check.forVarTypes.get(stmt) ?? { kind: "error" as const };
    const seqType = this.typeOf(iterable.expr);
    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;

    // The window words, read once at loop entry: the slot count the cond
    // walks and the modification generation the fail-fast check compares.
    // The check keeps the table unchanged, so both stay exact.
    const capTemp = this.newTemp(I32_TYPE, "forLen");
    this.emit({ k: "loadField", dst: capTemp.index, local: seqTemp.index, offset: HT_OBJ_CAP, wasm: "i32", heap: false });
    const genTemp = this.newTemp(I32_TYPE, "forGen");
    this.emit({ k: "loadField", dst: genTemp.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });

    const cursor = this.newTemp(I32_TYPE, "forSlotIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
    const ordinal = stmt.indexName !== undefined ? this.newTemp(I32_TYPE, "forOrd") : undefined;
    if (ordinal !== undefined) {
      this.emit({ k: "const", dst: ordinal.index, wasm: "i32", value: 0 });
    }

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      this.emit({ k: "loadLocal", dst: rhs.index, src: capTemp.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    this.killFactsAssignedIn(stmt.body);
    const ctx: LoopCtx = { kind: "forTable", cursor, ordinal, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // ---- the fail-fast modification check ----
      // Before ANY slot read: compare the counter against the recorded
      // generation. A mismatch means the body mutated the table since the
      // last check — the loop refuses to guess and traps, naming itself (the
      // same "where the check ran" law every other record kind follows)
      // plus both generation words for the host's diagnostics.
      const modT = this.newTemp(I32_TYPE, "forMod");
      this.emit({ k: "loadField", dst: modT.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });
      const mutated = this.newTemp(BOOL_TYPE, "forMutated");
      this.emit({ k: "binop", dst: mutated.index, op: "ne", wasm: "i32", lhs: modT.index, rhs: genTemp.index });
      const trapList: IrInstr[] = [];
      this.intoList(trapList, () => {
        const kind = this.emitConstI32(TRAP_KIND_MAP_MUTATED, "forTrapKind");
        const siteT = this.emitConstI32(iterable.expr.span.start, "forTrapSite");
        const msgEntry = this.addString(MAP_MUTATED_TRAP_MESSAGE);
        const msgPtr = this.emitConstI32(
          STRING_POOL_BASE + msgEntry.offset + STATIC_STRING_DATA_OFFSET,
          "forTrapMsgPtr",
        );
        const msgLen = this.emitConstI32(msgEntry.len, "forTrapMsgLen");
        this.emit({
          k: "call",
          func: "__rho_trap",
          args: [kind.index, genTemp.index, modT.index, siteT.index, msgPtr.index, msgLen.index],
        });
      });
      this.emit({ k: "if", cond: mutated.index, then: trapList, else: [] });

      // ---- skip dead slots (empty or tombstoned) ----
      const live = this.newTemp(I32_TYPE, "forLive");
      this.emitTableWalkCall("rho_ht_live", seqTemp, seqType, cursor, undefined, live, undefined);
      const dead = this.newTemp(BOOL_TYPE, "forDead");
      const deadZero = this.emitConstI32(0, "forDeadZero");
      this.emit({ k: "binop", dst: dead.index, op: "eq", wasm: "i32", lhs: live.index, rhs: deadZero.index });
      const skipList: IrInstr[] = [];
      this.intoList(skipList, () => {
        // The cursor steps alone here: the ordinal counts YIELDED elements,
        // and a dead slot yields none.
        this.emitIntStepBy(cursor, 1);
        this.emit({ k: "continue" });
      });
      this.emit({ k: "if", cond: dead.index, then: skipList, else: [] });

      // ---- bind the element(s) ----
      const flat =
        stmt.destructure !== undefined && valType !== undefined
          ? this.flatPairNames(stmt.destructure)
          : undefined;
      if (valType === undefined) {
        // Set: the element rides the key field, owned for the iteration. A
        // `value struct` element unboxes: the walker hands back the staged
        // box pointer and the binding assembles the group member-wise.
        const keyKh = this.compositeKeyHelpers(keyType);
        const keyIsBox = keyKh !== undefined && groupTypeMembers(keyType) !== undefined;
        const loopVar = this.makeLocal(keyType, stmt.name, false, false);
        const elem = this.newTemp(keyIsBox ? keyKh!.boxType : keyType, "forElem");
        this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, cursor, this.tableHeapFlag("key", keyType), elem, this.f32ResultConv(keyType));
        if (keyIsBox) {
          this.emit({ k: "declareLocal", local: loopVar.index });
          this.unboxCompositeKey(elem, keyType, keyKh!, loopVar, "forSet");
        } else {
          this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
        }
        this.pushScope();
        this.declareInScope(stmt.name, loopVar);
        this.emitTableBody(stmt, ctx, jumpSites, ordinal);
        this.popScope();
      } else if (flat !== undefined) {
        // Flat (k, v) / (k, _): each binding reads its own field directly —
        // a wildcard reads nothing, so there is nothing to own or drop. The
        // whole path allocates nothing.
        const fields: [RhoType, string | undefined, "key" | "val"][] = [
          [keyType, flat[0], "key"],
          [valType, flat[1], "val"],
        ];
        const bound: { name: string; local: IrLocal }[] = [];
        for (const [elemType, name, position] of fields) {
          if (name === undefined) continue;
          const elemKh = position === "key" ? this.compositeKeyHelpers(elemType) : undefined;
          const elemIsBox = elemKh !== undefined && groupTypeMembers(elemType) !== undefined;
          const elem = this.newTemp(elemIsBox ? elemKh!.boxType : elemType, "forElem");
          this.emitTableWalkCall(this.tableEntryFunc(position, elemType), seqTemp, seqType, cursor, this.tableHeapFlag(position, elemType), elem, this.f32ResultConv(elemType));
          const local = this.makeLocal(elemType, name, false, false);
          if (elemIsBox) {
            this.emit({ k: "declareLocal", local: local.index });
            this.unboxCompositeKey(elem, elemType, elemKh!, local, "forKv");
          } else {
            this.emit({ k: "declareLocal", local: local.index, init: elem.index });
          }
          bound.push({ name, local });
        }
        this.pushScope();
        for (const b of bound) this.declareInScope(b.name, b.local);
        this.emitTableBody(stmt, ctx, jumpSites, ordinal);
        this.popScope();
      } else {
        // Whole-pair `kv` (or a nested pattern): the pair is the loop
        // variable's value and a tuple is a heap struct, so each iteration
        // allocates the one pair the binding owns (the iteration-end drop
        // releases it).
        const loopVar = this.makeLocal(varType, stmt.name, false, false);
        const pair = this.newTemp(varType, "forPair");
        const pairKeyKh = this.compositeKeyHelpers(keyType);
        // A `value struct` key rides the box POINTER, not the group: the
        // walker's word lands in a plain i32 temp the member reads deref.
        const kTemp = this.newTemp(
          pairKeyKh !== undefined && groupTypeMembers(keyType) !== undefined ? pairKeyKh.boxType : keyType,
          "forKey",
        );
        this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, cursor, this.tableHeapFlag("key", keyType), kTemp, this.f32ResultConv(keyType));
        const vTemp = this.newTemp(valType!, "forVal");
        this.emitTableWalkCall(this.tableEntryFunc("val", valType!), seqTemp, seqType, cursor, this.tableHeapFlag("val", valType!), vTemp, this.f32ResultConv(valType!));
        const pairDef = varType.kind === "struct" ? varType.def : undefined;
        const fields: IrFieldInit[] = [];
        if (pairDef !== undefined && wasmOf(keyType) !== "none") {
          const pairKeyMembers = keyType !== undefined ? groupTypeMembers(keyType) : undefined;
          if (pairKeyKh !== undefined && pairKeyMembers !== undefined) {
            // The key embeds member-wise: the box pointer the walker handed
            // back unboxes into the pair's own inline members — each member
            // read at the box tuple's own field offset, written at the
            // pair's field base plus the member's packed offset inside the
            // group (the same relative law the field reads use).
            const boxDef = (pairKeyKh.boxType as StructType).def;
            const pairBase = pairDef.fields[0]?.offset ?? 12;
            pairKeyMembers.forEach((slot: ValueStructMember, i: number) => {
              const m = this.newTemp(slot.type, "forPair.key");
              this.emit({ k: "loadField", dst: m.index, local: kTemp.index, offset: boxDef.fields[i]!.offset, wasm: wasmOf(slot.type) as WasmVal, heap: false });
              fields.push({ offset: pairBase + slot.offset, src: m.index, wasm: wasmOf(slot.type) as WasmVal });
            });
          } else {
            fields.push({ offset: pairDef.fields[0]?.offset ?? 12, src: kTemp.index, wasm: wasmOf(keyType) as WasmVal });
          }
        }
        if (pairDef !== undefined && wasmOf(valType!) !== "none") {
          fields.push({ offset: pairDef.fields[1]?.offset ?? 16, src: vTemp.index, wasm: wasmOf(valType!) as WasmVal });
        }
        this.emit({
          k: "allocStruct",
          dst: pair.index,
          typeId: pairDef?.typeId ?? 0,
          size: pairDef?.size ?? 0,
          fields,
        });
        this.emit({ k: "declareLocal", local: loopVar.index, init: pair.index });
        this.pushScope();
        if (stmt.destructure !== undefined) {
          this.declareDestructuredLoopVars(stmt.destructure, loopVar);
        } else {
          this.declareInScope(stmt.name, loopVar);
        }
        this.emitTableBody(stmt, ctx, jumpSites, ordinal);
        this.popScope();
      }

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * The shared tail of the table loop's per-iteration body: the index
   * binding (a copy of the yielded-elements ordinal) and the user body,
   * inside the caller's pushed scope. `skipOrdinal` is set on the flat-pair
   * path, which pushes its own scope around this.
   */
  private emitTableBody(
    stmt: ForStmt,
    ctx: LoopCtx,
    jumpSites: LabeledJumpSite[],
    ordinal: IrLocal | undefined,
  ): void {
    if (stmt.indexName !== undefined && ordinal !== undefined) {
      const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
      const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
      this.emit({ k: "loadLocal", dst: indexVal.index, src: ordinal.index, wasm: "i32" });
      this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
      this.declareInScope(stmt.indexName, indexLocal);
    }
    this.loopStack.push(ctx);
    this.lowerStmtBlock(stmt.body);
    this.loopStack.pop();
  }

  /**
   * The per-slot walker name for one table entry: a set element or a map key
   * rides the slot's key field (`rho_ht_key`, or `rho_ht_key8` when the
   * entry is an i64 scalar); a map value rides the value word (`rho_ht_val`),
   * an 8-byte one the full field (`rho_ht_val8` i64 / `rho_ht_val8f` f64).
   */
  private tableEntryFunc(position: "key" | "val", t: RhoType): string {
    if (position === "key") {
      return slotSuffix(t) === "8" ? "rho_ht_key8" : "rho_ht_key";
    }
    if (t.kind === "prim" && t.name === "f64") return "rho_ht_val8f";
    return slotSuffix(t) === "8" ? "rho_ht_val8" : "rho_ht_val";
  }

  /**
   * One per-slot walker call (`rho_ht_live` / `rho_ht_key*` / `rho_ht_val*`):
   * the receiver rides a fresh temp (rc-insert's borrowed rewrite applies —
   * the loop owns the table across the whole walk), the cursor is the slot
   * index, and the word-width entry calls carry the entry's heap flag so the
   * helper hands back an owned reference (the 8-byte twins carry none: a
   * wide entry is always a scalar).
   */
  private emitTableWalkCall(
    func: string,
    seqTemp: IrLocal,
    seqType: RhoType,
    cursor: IrLocal,
    heapFlag: number | undefined,
    dst: IrLocal,
    resultConv: IrArgConv | undefined,
  ): void {
    const recv = this.newTemp(seqType, "forSeqElem");
    this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
    const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
    this.emit({ k: "loadLocal", dst: idxArg.index, src: cursor.index, wasm: "i32" });
    const args: number[] = [recv.index, idxArg.index];
    if (heapFlag !== undefined) {
      args.push(this.emitConstI32(heapFlag, "forElemHeap").index);
    }
    this.emit({
      k: "call",
      dst: dst.index,
      func,
      args,
      ...(resultConv !== undefined ? { resultConv } : {}),
    });
  }

  /**
   * The heap flag a per-slot walker call carries, or `undefined` for the
   * helpers that take none (`rho_ht_live`, the 8-byte twins): a narrow heap
   * entry comes back owned (the helper dups it, the table keeps its own).
   */
  private tableHeapFlag(position: "key" | "val", t: RhoType): number | undefined {
    const func = this.tableEntryFunc(position, t);
    // Only the word-width walkers take the flag (a byte element rides them
    // too — its table slot is a word). The 8-byte twins are always scalars.
    if (func !== "rho_ht_key" && func !== "rho_ht_val") return undefined;
    // A composite key reads as heap even when its written type is a `value
    // struct`: the slot stores the pointer to the staged (boxed) key object,
    // so the walker hands back an owned reference either way.
    return isHeap(t) || this.compositeKeyHelpers(t) !== undefined ? 1 : 0;
  }

  /**
   * The flat `(a, b)` names of a destructure pattern — `undefined` when the
   * pattern nests (the whole-pair path handles it through the ordinary
   * destructure reads). A wildcard element answers `undefined` in its slot:
   * the direct binding reads nothing for it.
   */
  private flatPairNames(pat: DestructurePattern): [string | undefined, string | undefined] | undefined {
    if (pat.elems.length !== 2) return undefined;
    const out: (string | undefined)[] = [];
    for (const elem of pat.elems) {
      if (elem.kind !== "name") return undefined;
      out.push(elem.wildcard ? undefined : elem.name);
    }
    return [out[0], out[1]];
  }

  /**
   * `for v in arr` over a fixed array, lowered as the unrolled element
   * sequence. The iterable evaluates ONCE at loop entry into a group temp;
   * then N copies of the body follow, copy i binding the loop variable to
   * element i (one `groupGet`, member order) and the `for i, v` index
   * binding to the constant i. Escape jumps control the copies with flags —
   * there is no wasm loop to branch to:
   * - plain `break` (and `break label` naming THIS loop) sets this loop's
   *   escape flag, so every LATER copy's guard skips; the `leaveBlock` exits
   *   the breaking copy's region.
   * - `continue` (plain, or `continue label` naming this loop) only exits
   *   the current copy's region — the next copy's guard still passes, which
   *   IS the next element.
   * - a labeled jump naming an OUTER loop sets that loop's flag (its
   *   body-end machinery consumes it) and exits this copy the same way.
   * Each copy guards on every flag an inside jump may have set (the loop's
   * own flag first, then the outer labels'), so a jump abandons the
   * remaining copies and the statements after its site alike. A body with
   * no jumps at all emits N unguarded copies. At the sequence end this
   * loop's flag is cleared — the unrolled loop consumes its own jump.
   */
  private lowerFixArrayFor(stmt: ForStmt, srcType: StructType): void {
    const fa = srcType.def.fixArray!;
    const varType = this.check.forVarTypes.get(stmt) ?? fa.elem;
    const iterable = stmt.iterable;
    const seqTemp = iterable.kind === "expr" ? this.evalToTemp(iterable.expr, "forSeq") : undefined;
    const { sites } = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt);

    // This loop's own escape flag: allocated when any BREAK (plain, or a
    // labeled one naming this loop) exists in the body. A continue-only body
    // never sets one, so no flag is paid for.
    // Flags for jumps NAMING this loop (from the body directly or through
    // nested loops): the shared registration allocates them only when the
    // body actually uses each kind. A direct `continue` naming this loop
    // needs no flag (see lowerFixArrayJump), so `cont` only materializes for
    // a jump crossing a nested loop's boundary.
    this.registerLabelFlags(stmt, sites);
    const myLabel = stmt.label !== undefined ? this.labelFlags.get(stmt.label) : undefined;
    // This loop's own escape flag: myLabel.brk when a labeled break named
    // this loop; otherwise allocated only when a PLAIN break sits in this
    // body (outside nested loops — their breaks belong to them or carry the
    // labels registered above).
    const plainBreak =
      myLabel?.brk === undefined && this.blockContainsPlainBreak(stmt.body)
        ? this.newTemp(BOOL_TYPE, `brkFlag.${stmt.label ?? "fixarr"}`)
        : undefined;
    const brkFlag = myLabel?.brk ?? plainBreak;

    // The outer labels' flags any inside labeled jump may set: registered by
    // the enclosing loops before their bodies (this one) lowered.
    const outerFlags: IrLocal[] = [];
    for (const site of sites) {
      if (site.target === stmt || site.target.label === undefined) continue;
      const flags = this.labelFlags.get(site.target.label);
      const flag = site.isContinue ? flags?.cont : flags?.brk;
      if (flag !== undefined && !outerFlags.includes(flag)) outerFlags.push(flag);
    }
    const guardFlags: IrLocal[] = [
      ...(brkFlag !== undefined ? [brkFlag] : []),
      ...(myLabel?.cont !== undefined ? [myLabel.cont] : []),
      ...outerFlags,
    ];

    const ctx: LoopCtx = { kind: "forFixArray", node: stmt, brkFlag, escapeFlags: guardFlags };
    for (let i = 0; i < fa.n; i++) {
      const copy = (): void => {
        const copyInstrs: IrInstr[] = [];
        this.intoList(copyInstrs, () => {
          // Bind the loop variable from element i, like `let v = arr[i];`.
          const loopVar = this.makeLocal(varType, stmt.name, false, false);
          let indexLocal: IrLocal | undefined;
          if (seqTemp !== undefined && !isUnitType(varType)) {
            const span = valueStructFieldSpan(srcType.def, String(i));
            if (span !== undefined && span.count > 0) {
              // One groupGet PER MEMBER (the whole-group read law): a
              // multi-member element (a nested array, a value struct) is
              // copied member-wise into the element temp's own group, each
              // instruction naming its own dstMember slot.
              const all = valueStructMembers(srcType.def);
              const elem = this.newTemp(varType, "forElem");
              for (let k = 0; k < span.count; k++) {
                const m = all[span.start + k]!;
                this.emit({
                  k: "groupGet",
                  dst: elem.index,
                  src: seqTemp.index,
                  member: span.start + k,
                  wasm: m.wasm,
                  ...(span.count > 1 ? { dstMember: k } : {}),
                });
              }
              this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
            } else {
              this.emit({ k: "declareLocal", local: loopVar.index });
            }
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
          if (stmt.indexName !== undefined) {
            indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
            const idxVal = this.newTemp(I32_TYPE, "forIndexVal");
            this.emit({ k: "const", dst: idxVal.index, wasm: "i32", value: i });
            this.emit({ k: "declareLocal", local: indexLocal.index, init: idxVal.index });
          }

          this.pushScope();
          if (stmt.destructure === undefined) {
            this.declareInScope(stmt.name, loopVar);
          } // a destructured fixed-array loop variable is a checker error
          if (stmt.indexName !== undefined && indexLocal !== undefined) {
            // THIS copy's index local — a name-based rescan would find the
            // previous copy's local first (find returns the earliest match),
            // and every index read would then see copy 0's constant.
            this.declareInScope(stmt.indexName, indexLocal);
          }
          this.loopStack.push(ctx);
          this.lowerStmtBlock(stmt.body);
          this.loopStack.pop();
          this.popScope();
        });
        this.emit({ k: "blockScope", body: copyInstrs });
      };
      if (guardFlags.length > 0) {
        this.emitEscapeGuard(guardFlags, copy);
      } else {
        copy();
      }
    }

    // The unrolled loop consumes its own escape flags: cleared, so the flags
    // never leak past the loop they belong to. (Outer loops' flags stay set
    // — their own body-end machinery consumes them.)
    for (const flag of [brkFlag, myLabel?.cont]) {
      if (flag !== undefined) {
        this.emitIfFlagSet(flag, () => this.emitFlagClear(flag));
      }
    }
  }

  /**
   * Whether the block contains a PLAIN `break` outside any nested loop —
   * the break this unrolled loop must serve with its own escape flag. A
   * break inside a nested loop belongs to that loop (or carries a label the
   * registration above already covered), so nested loop subtrees are
   * skipped; closure bodies are separate functions (a break in one never
   * targets this loop). The scan walks statement lists and every
   * block-bearing expression (if/match bodies, nested `{ }` statements), so
   * an allocation is never missed.
   */
  private blockContainsPlainBreak(block: BlockExpr): boolean {
    const found = { hit: false };
    const visitStmt = (s: Stmt): void => {
      if (found.hit) return;
      if (s.kind === "BreakStmt") {
        found.hit = true;
        return;
      }
      if (s.kind === "WhileStmt" || s.kind === "ForStmt") return;
      if (s.kind === "LetStmt") {
        this.scanExprForPlainBreak(s.init, visitStmt, found);
      } else if (s.kind === "AssignStmt") {
        this.scanExprForPlainBreak(s.value, visitStmt, found);
      } else if (s.kind === "ExprStmt") {
        this.scanExprForPlainBreak(s.expr, visitStmt, found);
      } else if (s.kind === "ReturnStmt" && s.value !== undefined) {
        this.scanExprForPlainBreak(s.value, visitStmt, found);
      }
    };
    this.scanBlockInto(block, visitStmt, () => {});
    return found.hit;
  }

  /** The expression half of `blockContainsPlainBreak`: recurse into every
   *  child expression; a BlockExpr's statements re-enter the statement walk;
   *  a closure body is another function and never contributes. */
  private scanExprForPlainBreak(
    expr: Expr,
    visitStmt: (s: Stmt) => void,
    found: { hit: boolean },
  ): void {
    if (found.hit) return;
    switch (expr.kind) {
      case "BlockExpr":
        this.scanBlockInto(expr, visitStmt, (e) => this.scanExprForPlainBreak(e, visitStmt, found));
        return;
      case "LoopExpr":
        // A nested loop owns every break inside it (the same law the nested
        // loop statements skip): none of them is this unrolled loop's.
        return;
      case "UnaryExpr":
        this.scanExprForPlainBreak(expr.operand, visitStmt, found);
        return;
      case "BinaryExpr":
        this.scanExprForPlainBreak(expr.left, visitStmt, found);
        this.scanExprForPlainBreak(expr.right, visitStmt, found);
        return;
      case "CallExpr":
        this.scanExprForPlainBreak(expr.callee, visitStmt, found);
        for (const a of expr.args) this.scanExprForPlainBreak(a, visitStmt, found);
        return;
      case "FieldExpr":
        this.scanExprForPlainBreak(expr.object, visitStmt, found);
        return;
      case "IndexExpr":
        this.scanExprForPlainBreak(expr.object, visitStmt, found);
        this.scanExprForPlainBreak(expr.index, visitStmt, found);
        return;
      case "TryExpr":
        this.scanExprForPlainBreak(expr.expr, visitStmt, found);
        return;
      case "CastExpr":
        this.scanExprForPlainBreak(expr.expr, visitStmt, found);
        return;
      case "StructLitExpr":
        for (const f of expr.fields) this.scanExprForPlainBreak(f.value, visitStmt, found);
        if (expr.base !== undefined) this.scanExprForPlainBreak(expr.base, visitStmt, found);
        return;
      case "TupleExpr":
      case "ArrayLitExpr":
      case "SetLitExpr":
        for (const e of expr.elems) this.scanExprForPlainBreak(e, visitStmt, found);
        return;
      case "MapLitExpr":
        for (const entry of expr.entries) {
          this.scanExprForPlainBreak(entry.key, visitStmt, found);
          this.scanExprForPlainBreak(entry.value, visitStmt, found);
        }
        return;
      case "InterpStringExpr":
        for (const part of expr.parts) {
          if (part.kind === "expr") this.scanExprForPlainBreak(part.expr, visitStmt, found);
        }
        return;
      case "IfExpr":
        this.scanExprForPlainBreak(expr.cond, visitStmt, found);
        this.scanBlockInto(expr.thenBranch, visitStmt, (e) => this.scanExprForPlainBreak(e, visitStmt, found));
        if (expr.elseBranch !== undefined) {
          this.scanExprForPlainBreak(expr.elseBranch, visitStmt, found);
        }
        return;
      case "MatchExpr":
        this.scanExprForPlainBreak(expr.scrutinee, visitStmt, found);
        for (const arm of expr.arms) {
          if (arm.guard !== undefined) this.scanExprForPlainBreak(arm.guard, visitStmt, found);
          this.scanExprForPlainBreak(arm.body, visitStmt, found);
        }
        return;
      default:
        return; // literals, identifiers, closures (a separate function)
    }
  }

  /**
   * Bind the names of a `for (a, b)` destructuring pattern from `pair`, a
   * local holding the loop's tuple value. Wildcards read nothing. Same field
   * law as `lowerDestructuringLet`: heap fields load with `heap: true`, so the
   * RC pass gives each binding a strong reference that dies with the iteration.
   */
  private declareDestructuredLoopVars(pat: DestructurePattern, pair: IrLocal): void {
    if (pair.type.kind !== "struct") return;
    this.emitDestructureReads(pat.elems, pair, pair.type.def);
  }

  /**
   * The two-sequence zip form: `for a, b in xs, ys` — position-wise iteration
   * over two collections, to the shorter side. The shape is the existing
   * index loop with BOTH sides' windows checked: one shared ordinal counts
   * the yielded iterations, each side keeps its own single-sequence law
   * (arrays read live through the entry length, tables fail-fast on their
   * modification counter and skip dead slots, strings decode in place,
   * Bytes read the entry length), and both sequences evaluate once, in
   * order, at loop entry. A side that cannot yield this iteration (a
   * table's dead slot) continues ALONE — its private cursor steps, the
   * shared ordinal and the other side do not — so the pair the body sees is
   * always both sides' next yielded element.
   */
  private lowerForZip(stmt: ForStmt): void {
    const second = stmt.second!;
    const types = this.check.forZipTypes.get(stmt);
    const elem1 = types?.[0] ?? ({ kind: "error" } as RhoType);
    const elem2 = types?.[1] ?? ({ kind: "error" } as RhoType);
    const firstExpr = (stmt.iterable as { kind: "expr"; expr: Expr }).expr;
    const secondExpr = (second.iterable as { kind: "expr"; expr: Expr }).expr;

    const side1 = this.zipSideOf(firstExpr, elem1, stmt.name);
    const side2 = this.zipSideOf(secondExpr, elem2, second.name);
    if (side1 === undefined || side2 === undefined) {
      // Ill-typed iterable (compile already failed): lower best-effort so the
      // wasm stays valid.
      this.evalToTemp(firstExpr, "forSeq");
      this.evalToTemp(secondExpr, "forSeq");
      return;
    }

    // Both sequences evaluate once, in order: side 1's entry rituals run
    // before side 2's.
    side1.enter();
    side2.enter();

    // The shared ordinal: the count of iterations both sides yielded.
    const ordinal = this.newTemp(I32_TYPE, "forOrd");
    this.emit({ k: "const", dst: ordinal.index, wasm: "i32", value: 0 });

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      // has-next on both sides: the loop runs while BOTH can yield — the
      // to-the-shorter law, each side against its own entry window.
      const has1 = this.newTemp(BOOL_TYPE, "forHas1");
      side1.emitHasNext(has1, ordinal);
      const has2 = this.newTemp(BOOL_TYPE, "forHas2");
      side2.emitHasNext(has2, ordinal);
      this.emit({ k: "binop", dst: condTemp.index, op: "and", wasm: "i32", lhs: has1.index, rhs: has2.index });
    });

    const bodyInstrs: IrInstr[] = [];
    // The body re-runs every iteration: assignments inside it are
    // loop-carried, so devirtualization facts die before the body lowers.
    this.killFactsAssignedIn(stmt.body);
    const ctx: LoopCtx = { kind: "forZip", cursor: ordinal, node: stmt, zip: [side1, side2] };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // Each side's per-iteration law first: the fail-fast mod check and the
      // dead-slot skip (the skip continues stepping that side's cursor only).
      side1.perIteration();
      side2.perIteration();

      this.pushScope();
      // `for mut` is the checker's law (it relaxed both bindings when they
      // were declared); the lowered form is identical either way.
      side1.bind(ordinal);
      side2.bind(ordinal);
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * One zip side's per-iteration rituals, built from the CHECKED iterable
   * type (the same classification the checker's element-type law ran). The
   * rituals are closures over the entry temps so the shared ordinal is the
   * only state two sides negotiate through.
   */
  private zipSideOf(
    expr: Expr,
    elemType: RhoType,
    bindName: string,
  ): {
    enter(): void;
    emitHasNext(dst: IrLocal, ordinal: IrLocal): void;
    perIteration(): void;
    bind(ordinal: IrLocal): void;
    step(): void;
  } | undefined {
    const srcType = this.typeOf(expr);
    const elemAccessSpan = expr.span;

    // ---- Array[T] / Bytes: the entry-length index walk over the shared ordinal ----
    if (srcType.kind === "array" || srcType.kind === "bytes") {
      const isBytes = srcType.kind === "bytes";
      const elem = isBytes ? BYTE_TYPE : srcType.elem;
      const lenFunc = isBytes ? "rho_bytes_len" : "rho_array_len";
      const getFunc = isBytes ? "rho_bytes_get" : `rho_array_get${arrayElemSuffix(elem)}`;
      const getNeedsHeapFlag = !isBytes;
      let seqTemp: IrLocal | undefined;
      let lenTemp: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          // Length read once at loop entry (the dup keeps the sequence owned
          // by the enclosing scope for the element reads inside the body).
          if (seqTemp !== undefined) {
            const lenArg = this.newTemp(srcType, "forLenArg");
            this.emit({ k: "loadLocal", dst: lenArg.index, src: seqTemp.index, wasm: "i32" });
            lenTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "call", dst: lenTemp.index, func: lenFunc, args: [lenArg.index] });
          }
        },
        emitHasNext: (dst, ordinal) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          this.emit({ k: "loadLocal", dst: lhs.index, src: ordinal.index, wasm: "i32" });
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (lenTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        // No per-iteration law: every index yields.
        perIteration: () => {},
        bind: (ordinal) => {
          const loopVar = this.makeLocal(elem, bindName, false, false);
          if (seqTemp !== undefined && wasmOf(elem) !== "none") {
            // seq[ordinal]: the receiver is dup'd so the sequence stays owned
            // by the loop (the runtime drops its argument), and the returned
            // element is owned by the loop variable until the iteration ends.
            const recv = this.newTemp(srcType, "forSeqElem");
            this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
            const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
            this.emit({ k: "loadLocal", dst: idxArg.index, src: ordinal.index, wasm: "i32" });
            const elemTmp = this.newTemp(elem, "forElem");
            if (getNeedsHeapFlag) {
              const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "forElemHeap");
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: getFunc,
                args: [recv.index, idxArg.index, heapFlag.index],
                resultConv: this.f32ResultConv(elem),
                span: elemAccessSpan,
              });
            } else {
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: getFunc,
                args: [recv.index, idxArg.index],
                resultConv: this.f32ResultConv(elem),
                span: elemAccessSpan,
              });
            }
            this.emit({ k: "declareLocal", local: loopVar.index, init: elemTmp.index });
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
          this.declareInScope(bindName, loopVar);
        },
        // The shared ordinal IS this side's cursor.
        step: () => {},
      };
    }

    // ---- Slice[T]: the view's own window and bounds check over the shared ordinal ----
    if (isSlice(srcType)) {
      const elem = srcType.def.slice.elem;
      const bytesView = isByteType(elem);
      let seqTemp: IrLocal | undefined;
      let lenTemp: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          // The window's length: the view's own word, read once at entry.
          if (seqTemp !== undefined) {
            lenTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "groupGet", dst: lenTemp.index, src: seqTemp.index, member: 2, wasm: "i32" });
          }
        },
        emitHasNext: (dst, ordinal) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          this.emit({ k: "loadLocal", dst: lhs.index, src: ordinal.index, wasm: "i32" });
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (lenTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        perIteration: () => {},
        bind: (ordinal) => {
          const loopVar = this.makeLocal(elem, bindName, false, false);
          if (seqTemp !== undefined && wasmOf(elem) !== "none") {
            // s[ordinal]: the view's own check, then the unchecked read —
            // the returned element is owned by the loop variable until the
            // iteration ends (a heap element rides the helper's dup).
            const { owner, addr } = this.emitSliceAccessParts(seqTemp, ordinal, elemAccessSpan, true);
            const elemTmp = this.newTemp(elem, "forElem");
            if (bytesView) {
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: "rho_bytes_get_unchecked",
                args: [owner.index, addr.index],
                borrowRecv: true,
                span: elemAccessSpan,
              });
            } else {
              const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "forElemHeap");
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`,
                args: [owner.index, addr.index, heapFlag.index],
                ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }),
                resultConv: this.f32ResultConv(elem),
                span: elemAccessSpan,
              });
            }
            this.emit({ k: "declareLocal", local: loopVar.index, init: elemTmp.index });
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
          this.declareInScope(bindName, loopVar);
        },
        step: () => {},
      };
    }

    // ---- string: decode in place, one private byte cursor ----
    if (srcType.kind === "prim" && srcType.name === "string") {
      let seqTemp: IrLocal | undefined;
      let lenTemp: IrLocal | undefined;
      let byteCursor: IrLocal | undefined;
      let stepLocal: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          if (seqTemp !== undefined) {
            // The byte length: the string's own word, read once at entry. A
            // string is immutable, so the window is exact for the whole walk.
            lenTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "loadField", dst: lenTemp.index, local: seqTemp.index, offset: STR_OBJ_LEN, wasm: "i32", heap: false });
            byteCursor = this.newTemp(I32_TYPE, "forByteIdx");
            this.emit({ k: "const", dst: byteCursor.index, wasm: "i32", value: 0 });
            stepLocal = this.newTemp(I32_TYPE, "forStep");
          }
        },
        emitHasNext: (dst) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          if (byteCursor !== undefined) {
            this.emit({ k: "loadLocal", dst: lhs.index, src: byteCursor.index, wasm: "i32" });
          }
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (lenTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        // Every byte position decodes (invalid UTF-8 yields U+FFFD): no skip.
        perIteration: () => {},
        bind: (ordinal) => {
          const loopVar = this.makeLocal(CHAR_TYPE, bindName, false, false);
          if (seqTemp !== undefined && byteCursor !== undefined && stepLocal !== undefined) {
            // Decode one scalar in place: one zero-allocation call, then the
            // packed answer comes apart — bits 0..20 the scalar, bits 21..23
            // the byte step (the chars() decode law, one U+FFFD per byte
            // that cannot join a well-formed sequence).
            const recv = this.newTemp(srcType, "forSeqElem");
            this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
            const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
            this.emit({ k: "loadLocal", dst: idxArg.index, src: byteCursor.index, wasm: "i32" });
            const packed = this.newTemp(I32_TYPE, "forDecoded");
            this.emit({ k: "call", dst: packed.index, func: "rho_str_decode_at", args: [recv.index, idxArg.index] });
            const cp = this.newTemp(I32_TYPE, "forCp");
            const cpMask = this.emitConstI32(0x1fffff, "forCpMask");
            this.emit({ k: "binop", dst: cp.index, op: "and", wasm: "i32", lhs: packed.index, rhs: cpMask.index });
            const step = this.newTemp(I32_TYPE, "forStepVal");
            const stepShift = this.emitConstI32(21, "forStepShift");
            this.emit({ k: "binop", dst: step.index, op: "shr_u", wasm: "i32", lhs: packed.index, rhs: stepShift.index });
            this.emit({ k: "storeLocal", dst: stepLocal.index, src: step.index, wasm: "i32" });
            // The binding owns the scalar for the iteration (char is a
            // scalar: a plain copy, no RC traffic).
            this.emit({ k: "declareLocal", local: loopVar.index, init: cp.index });
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
          this.declareInScope(bindName, loopVar);
        },
        step: () => {
          // Advance the byte cursor by the step the decoder answered this
          // iteration (1..4).
          if (byteCursor === undefined || stepLocal === undefined) return;
          const step = this.newTemp(I32_TYPE, "forStepVal");
          this.emit({ k: "loadLocal", dst: step.index, src: stepLocal.index, wasm: "i32" });
          const next = this.newTemp(I32_TYPE, "forNext");
          this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: byteCursor.index, rhs: step.index });
          this.emit({ k: "storeLocal", dst: byteCursor.index, src: next.index, wasm: "i32" });
        },
      };
    }

    // ---- Set[T] / Map[K, V]: the live table walk, fail-fast ----
    if (srcType.kind === "set" || srcType.kind === "map") {
      const isMap = srcType.kind === "map";
      const keyType = isMap ? srcType.key : srcType.elem;
      const valType = isMap ? srcType.val : undefined;
      const seqType = srcType;
      let seqTemp: IrLocal | undefined;
      let capTemp: IrLocal | undefined;
      let genTemp: IrLocal | undefined;
      let slotCursor: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          if (seqTemp !== undefined) {
            // The window words, read once at loop entry: the slot count the
            // has-next check walks and the modification generation the
            // fail-fast check compares.
            capTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "loadField", dst: capTemp.index, local: seqTemp.index, offset: HT_OBJ_CAP, wasm: "i32", heap: false });
            genTemp = this.newTemp(I32_TYPE, "forGen");
            this.emit({ k: "loadField", dst: genTemp.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });
            slotCursor = this.newTemp(I32_TYPE, "forSlotIdx");
            this.emit({ k: "const", dst: slotCursor.index, wasm: "i32", value: 0 });
          }
        },
        emitHasNext: (dst) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          if (slotCursor !== undefined) {
            this.emit({ k: "loadLocal", dst: lhs.index, src: slotCursor.index, wasm: "i32" });
          }
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (capTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: capTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        perIteration: () => {
          if (seqTemp === undefined || genTemp === undefined) return;
          // ---- the fail-fast modification check ----
          // Before ANY slot read: compare the counter against the recorded
          // generation. A mismatch traps (kind 11, the fail-fast Java rule)
          // naming the loop — the same law the single-sequence table loop
          // keeps.
          const modT = this.newTemp(I32_TYPE, "forMod");
          this.emit({ k: "loadField", dst: modT.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });
          const mutated = this.newTemp(BOOL_TYPE, "forMutated");
          this.emit({ k: "binop", dst: mutated.index, op: "ne", wasm: "i32", lhs: modT.index, rhs: genTemp.index });
          const trapList: IrInstr[] = [];
          this.intoList(trapList, () => {
            const kind = this.emitConstI32(TRAP_KIND_MAP_MUTATED, "forTrapKind");
            const siteT = this.emitConstI32(elemAccessSpan.start, "forTrapSite");
            const msgEntry = this.addString(MAP_MUTATED_TRAP_MESSAGE);
            const msgPtr = this.emitConstI32(
              STRING_POOL_BASE + msgEntry.offset + STATIC_STRING_DATA_OFFSET,
              "forTrapMsgPtr",
            );
            const msgLen = this.emitConstI32(msgEntry.len, "forTrapMsgLen");
            this.emit({
              k: "call",
              func: "__rho_trap",
              args: [kind.index, genTemp!.index, modT.index, siteT.index, msgPtr.index, msgLen.index],
            });
          });
          this.emit({ k: "if", cond: mutated.index, then: trapList, else: [] });

          // ---- skip dead slots (empty or tombstoned) ----
          if (slotCursor === undefined) return;
          const live = this.newTemp(I32_TYPE, "forLive");
          this.emitTableWalkCall("rho_ht_live", seqTemp, seqType, slotCursor, undefined, live, undefined);
          const dead = this.newTemp(BOOL_TYPE, "forDead");
          const deadZero = this.emitConstI32(0, "forDeadZero");
          this.emit({ k: "binop", dst: dead.index, op: "eq", wasm: "i32", lhs: live.index, rhs: deadZero.index });
          const skipList: IrInstr[] = [];
          this.intoList(skipList, () => {
            // This side's cursor steps alone: the shared ordinal counts
            // YIELDED iterations, and a dead slot yields none.
            if (slotCursor !== undefined) this.emitIntStepBy(slotCursor, 1);
            this.emit({ k: "continue" });
          });
          this.emit({ k: "if", cond: dead.index, then: skipList, else: [] });
        },
        bind: (ordinal) => {
          if (seqTemp === undefined || slotCursor === undefined) return;
          if (!isMap) {
            // Set: the element rides the key field, owned for the iteration.
            const keyKh = this.compositeKeyHelpers(keyType);
            const keyIsBox = keyKh !== undefined && groupTypeMembers(keyType) !== undefined;
            const loopVar = this.makeLocal(keyType, bindName, false, false);
            const elemTmp = this.newTemp(keyIsBox ? keyKh!.boxType : keyType, "forElem");
            this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, slotCursor, this.tableHeapFlag("key", keyType), elemTmp, this.f32ResultConv(keyType));
            if (keyIsBox) {
              this.emit({ k: "declareLocal", local: loopVar.index });
              this.unboxCompositeKey(elemTmp, keyType, keyKh!, loopVar, "forSet");
            } else {
              this.emit({ k: "declareLocal", local: loopVar.index, init: elemTmp.index });
            }
            this.declareInScope(bindName, loopVar);
            return;
          }
          // Map: the pair is the binding's value and a tuple is a heap
          // struct, so each iteration allocates the one pair the binding
          // owns (the iteration-end drop releases it).
          const loopVar = this.makeLocal(elemType, bindName, false, false);
          const pair = this.newTemp(elemType, "forPair");
          const pairKeyKh = this.compositeKeyHelpers(keyType);
          // A `value struct` key rides the box POINTER, not the group.
          const kTemp = this.newTemp(
            pairKeyKh !== undefined && groupTypeMembers(keyType) !== undefined ? pairKeyKh.boxType : keyType,
            "forKey",
          );
          this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, slotCursor, this.tableHeapFlag("key", keyType), kTemp, this.f32ResultConv(keyType));
          const vTemp = this.newTemp(valType!, "forVal");
          this.emitTableWalkCall(this.tableEntryFunc("val", valType!), seqTemp, seqType, slotCursor, this.tableHeapFlag("val", valType!), vTemp, this.f32ResultConv(valType!));
          const pairDef = elemType.kind === "struct" ? elemType.def : undefined;
          const fields: IrFieldInit[] = [];
          if (pairDef !== undefined && wasmOf(keyType) !== "none") {
            const pairKeyMembers = groupTypeMembers(keyType);
            if (pairKeyKh !== undefined && pairKeyMembers !== undefined) {
              // The key embeds member-wise: the box pointer the walker
              // handed back unboxes into the pair's own inline members.
              const boxDef = (pairKeyKh.boxType as StructType).def;
              const pairBase = pairDef.fields[0]?.offset ?? 12;
              pairKeyMembers.forEach((slot: ValueStructMember, i: number) => {
                const m = this.newTemp(slot.type, "forPair.key");
                this.emit({ k: "loadField", dst: m.index, local: kTemp.index, offset: boxDef.fields[i]!.offset, wasm: wasmOf(slot.type) as WasmVal, heap: false });
                fields.push({ offset: pairBase + slot.offset, src: m.index, wasm: wasmOf(slot.type) as WasmVal });
              });
            } else {
              fields.push({ offset: pairDef.fields[0]?.offset ?? 12, src: kTemp.index, wasm: wasmOf(keyType) as WasmVal });
            }
          }
          if (pairDef !== undefined && wasmOf(valType!) !== "none") {
            fields.push({ offset: pairDef.fields[1]?.offset ?? 16, src: vTemp.index, wasm: wasmOf(valType!) as WasmVal });
          }
          this.emit({
            k: "allocStruct",
            dst: pair.index,
            typeId: pairDef?.typeId ?? 0,
            size: pairDef?.size ?? 0,
            fields,
          });
          this.emit({ k: "declareLocal", local: loopVar.index, init: pair.index });
          this.declareInScope(bindName, loopVar);
        },
        step: () => {
          if (slotCursor !== undefined) this.emitIntStepBy(slotCursor, 1);
        },
      };
    }

    // Ranges and fixed arrays never reach here (the checker refuses both in
    // a zip header); anything else was refused with the iterate law.
    return undefined;
  }

  /**
   * Emit the end-of-iteration step: advance the counter / index, so that it
   * runs on every path back to the loop head (normal fall-through and
   * `continue` alike).
   *
   * Inclusive ranges guard the increment with `if ctr == end { break }`:
   * stepping past the bound first would wrap the counter (an i64 range ending
   * at i64 max, or an i32 one at i32 max, would otherwise wrap negative and
   * satisfy `<= end` forever). Comparing before incrementing keeps the step in
   * range: it only runs while ctr < end, so ctr + 1 never overflows.
   */
  private emitForStep(ctx: LoopCtx): void {
    if (ctx.kind === "while") return;
    if (ctx.kind === "forFixArray") return; // unrolled: nothing to step
    if (ctx.kind === "forZip") {
      // The shared ordinal counts YIELDED iterations (a dead-slot skip
      // continues without it), and each side advances its own private cursor:
      // the table side's slot walk, the string side's byte decode step.
      if (ctx.cursor !== undefined) this.emitIntStepBy(ctx.cursor, 1);
      for (const side of ctx.zip ?? []) side.step();
      return;
    }
    if (ctx.kind === "forTable") {
      // Advance the slot cursor; the element ordinal counts YIELDED elements,
      // so it steps only here (the dead-slot skip steps the cursor alone).
      this.emitIntStepBy(ctx.cursor!, 1);
      if (ctx.ordinal !== undefined) this.emitIntStepBy(ctx.ordinal, 1);
      return;
    }
    if (ctx.kind === "forString") {
      // Advance the byte cursor by the step the decoder answered this
      // iteration (1..4), and the character ordinal by one.
      if (ctx.stepLocal === undefined) return;
      const step = this.newTemp(I32_TYPE, "forStepVal");
      this.emit({ k: "loadLocal", dst: step.index, src: ctx.stepLocal.index, wasm: "i32" });
      const next = this.newTemp(I32_TYPE, "forNext");
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: ctx.cursor!.index, rhs: step.index });
      this.emit({ k: "storeLocal", dst: ctx.cursor!.index, src: next.index, wasm: "i32" });
      if (ctx.ordinal !== undefined) this.emitIntStepBy(ctx.ordinal, 1);
      return;
    }
    if (ctx.kind === "forRange") {
      if (ctx.inclusive && ctx.end !== undefined) {
        const lhs = this.newTemp(ctx.cursor!.type, "forEqL");
        this.emit({ k: "loadLocal", dst: lhs.index, src: ctx.cursor!.index, wasm: ctx.cursor!.wasm as WasmVal });
        const rhs = this.newTemp(ctx.cursor!.type, "forEqR");
        this.emit({ k: "loadLocal", dst: rhs.index, src: ctx.end.index, wasm: ctx.end.wasm as WasmVal });
        const isLast = this.newTemp(BOOL_TYPE, "forLast");
        this.emit({
          k: "binop",
          dst: isLast.index,
          op: "eq",
          wasm: ctx.cursor!.wasm === "none" ? "i32" : ctx.cursor!.wasm,
          lhs: lhs.index,
          rhs: rhs.index,
        });
        this.emit({ k: "if", cond: isLast.index, then: [{ k: "brk" }], else: [] });
      }
      const one = this.newTemp(ctx.cursor!.type, "forOne");
      this.emit({ k: "const", dst: one.index, wasm: ctx.cursor!.wasm === "none" ? "i32" : ctx.cursor!.wasm, value: 1 });
      const next = this.newTemp(ctx.cursor!.type, "forNext");
      this.emit({
        k: "binop",
        dst: next.index,
        op: "add",
        wasm: ctx.cursor!.wasm === "none" ? "i32" : ctx.cursor!.wasm,
        lhs: ctx.cursor!.index,
        rhs: one.index,
      });
      this.emit({ k: "storeLocal", dst: ctx.cursor!.index, src: next.index, wasm: ctx.cursor!.wasm as WasmVal });
      return;
    }
    // forArray: advance the element index by one.
    this.emitIntStepBy(ctx.cursor!, 1);
  }

  /** `local += n` for an i32 cursor/ordinal local (the for-loop steppers). */
  private emitIntStepBy(local: IrLocal, n: number): void {
    const one = this.newTemp(I32_TYPE, "forOne");
    this.emit({ k: "const", dst: one.index, wasm: "i32", value: n });
    const next = this.newTemp(I32_TYPE, "forNext");
    this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: local.index, rhs: one.index });
    this.emit({ k: "storeLocal", dst: local.index, src: next.index, wasm: "i32" });
  }

  private lowerReturn(stmt: ReturnStmt): void {
    const ret = this.currentSig?.returnType ?? { kind: "prim" as const, name: "unit" as const, wasm: "none" as const, heap: false };
    if (stmt.value === undefined) {
      this.emit({ k: "return" });
      return;
    }
    if (this.resultMain !== undefined) {
      this.emitResultMainReturn(stmt.value, stmt.span);
      return;
    }
    if (isUnitType(ret)) {
      this.evalExpr(stmt.value, undefined);
      this.emit({ k: "return" });
      return;
    }
    const temp = this.evalToTemp(stmt.value, "ret", true);
    if (temp !== undefined) {
      this.emit({ k: "return", src: temp.index });
    } else {
      this.emit({ k: "return" });
    }
  }

  /**
   * The Result-main epilogue: evaluate the `Result[T, E]` value a `main` is
   * about to return and split it the way the runtime contract needs.
   *
   * - `Ok(v)`: extract the payload and return it as the scalar main result —
   *   byte-for-byte the exit a `v`-typed main would have produced (the value
   *   printed by a quiet host, the status relayed by `_start`). The Result
   *   object itself stays a frame local, released by the ordinary frame-end
   *   disposal walk.
   * - `Err(e)`: the run is a failed run. One diagnostic line goes to stderr —
   *   `error: <payload> at <file>:<line>:<col>` — where the payload renders
   *   exactly the way `print` renders the same value (the Show source shape
   *   for an enum: `NotFound`, `NotFound(3)`, `NotFound("gone")`), and the
   *   position is the source site that produced the Err (an explicit
   *   `return`, a `?` site, or main's tail). The trap record then carries
   *   kind `TRAP_KIND_RESULT_ERR` (with the payload's string address when E
   *   is `string`, so a host can quote it) and the function traps — the same
   *   shape an `assert` failure takes, which is what makes the diagnostic
   *   and the nonzero exit work under every engine, wasmtime included.
   */
  private emitResultMainReturn(value: Expr, site: Span): void {
    const main = this.resultMain!;
    const resTemp = this.evalToTemp(value, "mainRes");
    if (resTemp === undefined) {
      // Ill-typed operand (compile already failed): keep the wasm valid.
      this.emit({ k: "return" });
      return;
    }
    const resultEnum = main.fnType as EnumType;
    const okVariant = resultEnum.def.variants[0]!;
    const errVariant = resultEnum.def.variants[1]!;
    const tagTemp = this.newTemp(I32_TYPE, "mainTag");
    const zeroTemp = this.newTemp(I32_TYPE, "okTag");
    const isOkTemp = this.newTemp(BOOL_TYPE, "mainIsOk");
    this.emit({ k: "enumTag", dst: tagTemp.index, local: resTemp.index });
    this.emit({ k: "const", dst: zeroTemp.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isOkTemp.index,
      op: "eq",
      wasm: "i32",
      lhs: tagTemp.index,
      rhs: zeroTemp.index,
    });

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      // A unit main returns nothing on the Ok path; the branch must still
      // terminate explicitly, or the code after the `if` would run on Ok.
      if (wasmOf(main.okType) === "none") {
        this.emit({ k: "return" });
        return;
      }
      const okTemp = this.newTemp(main.okType, "mainOk");
      this.emit({
        k: "loadPayload",
        dst: okTemp.index,
        local: resTemp.index,
        slot: 0,
        offset: okVariant.slots[0]!.offset,
        wasm: wasmOf(main.okType) as WasmVal,
        heap: okVariant.slots[0]!.heap,
      });
      this.emit({ k: "return", src: okTemp.index });
    });

    const elseList: IrInstr[] = [];
    this.intoList(elseList, () => {
      this.emitResultMainErr(resTemp, errVariant, main.errType, site);
    });

    this.emit({ k: "if", cond: isOkTemp.index, then: thenList, else: elseList });
  }

  /**
   * The Err side of the Result-main epilogue: extract the payload from the
   * `Result` value in `res`, print the diagnostic line, stamp the record and
   * trap. See `emitResultMainErrDiagnose` for the line's exact shape.
   */
  private emitResultMainErr(
    res: IrLocal,
    errVariant: VariantLayout,
    errType: RhoType,
    site: Span,
  ): void {
    // The payload, when the error type carries one the module can hold.
    let payload: IrLocal | undefined;
    if (wasmOf(errType) !== "none") {
      payload = this.newTemp(errType, "mainErr");
      this.emit({
        k: "loadPayload",
        dst: payload.index,
        local: res.index,
        slot: 0,
        offset: errVariant.slots[0]!.offset,
        wasm: wasmOf(errType) as WasmVal,
        heap: errVariant.slots[0]!.heap,
      });
    }
    this.emitResultMainErrDiagnose(payload, errType, site);
  }

  /**
   * The Err diagnostic of a Result main whose payload is already extracted
   * (the `?` short-circuit path).
   */
  private emitResultMainErrPayload(payload: IrLocal, errType: RhoType, site: Span): void {
    this.emitResultMainErrDiagnose(payload, errType, site);
  }

  /**
   * The failure line itself: `error: <payload> at <file>:<line>:<col>` on
   * stderr, then the kind-7 trap record and the trap that ends the run. The
   * payload renders exactly the way `print` renders the same value — a
   * printable scalar through its formatter, a string raw, an enum through
   * the Show impl the checker resolved for the epilogue (`mainErrShow`: a
   * user impl, else the synthesized default — `NotFound`, `NotFound(3)`,
   * `NotFound("gone")`, `Bad(3, "x")` in the Show source shape); an enum no
   * printer can serve falls back to the matched variant's name. The record
   * carries the payload string's address when E is `string`, so a host can
   * quote the exact payload.
   */
  private emitResultMainErrDiagnose(payload: IrLocal | undefined, errType: RhoType, site: Span): void {
    // `error: ` — a static immortal word.
    this.emitPrintStatic("error: ", 0);

    let recordText: IrLocal | undefined;
    if (errType.kind === "enum") {
      const showFn = this.check.mainErrShow;
      if (showFn !== undefined && payload !== undefined) {
        const text = this.newTemp(STRING_TYPE, "mainErrText");
        this.emit({ k: "call", dst: text.index, func: showFn, args: [payload.index] });
        recordText = text;
      } else {
        recordText = this.emitEnumVariantName(payload, errType);
      }
    } else if (payload !== undefined) {
      recordText = this.localAsText(payload, errType, "mainErrText");
    }
    if (recordText !== undefined) {
      if (isStringType(errType)) {
        // The print consumes its string (rho_print drops it); the trap record
        // below carries the ORIGINAL's address, so the printed text rides a
        // dup and the original is consumed exactly once, by the record's call.
        const printCopy = this.newTemp(STRING_TYPE, "errPrintCopy");
        this.emit({ k: "dup", dst: printCopy.index, src: recordText.index });
        this.emitPrintText(printCopy);
      } else {
        // No recorded payload address: the print consumes the rendered text
        // outright — a fresh string off the Show call, or the static word the
        // fallback loaded (rho_print's drop is a no-op on pool immortals).
        this.emitPrintText(recordText);
      }
    }

    // ` at <file>:<line>:<col>\n` — the producing site, baked in at compile
    // time from the module's source and display path.
    this.emitPrintStatic(this.siteSuffix(site), 1);

    // The record: kind 7, the payload string's address when there is one,
    // and the source offset the host resolves to the same file:line:col.
    const recordPayload =
      recordText !== undefined && isStringType(errType)
        ? recordText
        : this.emitConstI32(0, "err.noPayload");
    this.emit({
      k: "call",
      func: "__rho_trap",
      args: [
        this.emitConstI32(TRAP_KIND_RESULT_ERR, "err.kind").index,
        recordPayload.index,
        this.emitConstI32(0, "err.zeroLength").index,
        this.emitConstI32(site.start, "err.offset").index,
        this.emitConstI32(0, "err.zeroMsgPtr").index,
        this.emitConstI32(0, "err.zeroMsgLen").index,
      ],
    });
  }

  /** `rho_print(fd 2, text, newline 0)` for an already-rendered text local. */
  private emitPrintText(text: IrLocal): void {
    const fd = this.emitConstI32(2, "fd");
    const nonewline = this.emitConstI32(0, "nonewline");
    this.emit({ k: "call", func: "rho_print", args: [fd.index, text.index, nonewline.index] });
  }

  /** Emit `rho_print(fd 2, text, newline)` for a compile-time string. */
  private emitPrintStatic(text: string, newline: number): void {
    const entry = this.addString(text);
    const str = this.newTemp(STRING_TYPE, "errStatic");
    this.emit({ k: "loadStaticString", dst: str.index, dataOffset: entry.offset, len: entry.len });
    const fd = this.emitConstI32(2, "fd");
    const nl = this.emitConstI32(newline, "newline");
    this.emit({ k: "call", func: "rho_print", args: [fd.index, str.index, nl.index] });
  }

  /**
   * The ` at <file>:<line>:<col>` suffix for a source span: the same
   * file:line:col spelling the compile diagnostics and the trap reports use,
   * computed from the module's own source and display path. The newline
   * itself is not part of the text — the print's newline flag adds it.
   * Without either (a host that compiled without them) the suffix stays
   * position-less — the payload line still says what failed.
   */
  private siteSuffix(site: Span): string {
    if (this.sourceText === undefined || this.displayPath === undefined) {
      return "";
    }
    const lineCol = offsetToLineCol(this.sourceText, site.start);
    const file = this.displayPath.length > 0 ? this.displayPath : "<main>";
    return ` at ${file}:${lineCol.line}:${lineCol.col}`;
  }

  /**
   * Render an enum value as its matched variant's name: a dispatch over the
   * enum def's tags, each arm loading one static immortal word. The value
   * local must already hold the enum object.
   */
  private emitEnumVariantName(value: IrLocal | undefined, type: RhoType): IrLocal | undefined {
    const text = this.newTemp(STRING_TYPE, "errVariant");
    this.emit({ k: "declareLocal", local: text.index });
    const word = (name: string): IrInstr[] => {
      const entry = this.addString(name);
      return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
    };
    if (value === undefined || type.kind !== "enum") {
      // Unreachable when the checker admitted the type; keep wasm valid.
      this.emitInstrs(word("<error>"));
      return text;
    }
    const tagTemp = this.newTemp(I32_TYPE, "errTag");
    this.emit({ k: "enumTag", dst: tagTemp.index, local: value.index });
    // One `if` chain, built bottom-up like the match dispatch: variant counts
    // are small and the path runs once, on the way out.
    let chain: IrInstr[] = word(type.def.variants[type.def.variants.length - 1]!.name);
    for (let i = type.def.variants.length - 2; i >= 0; i--) {
      const tag = this.emitConstI32(i, "variantTag");
      const eq = this.newTemp(BOOL_TYPE, "tagEq");
      this.emit({ k: "binop", dst: eq.index, op: "eq", wasm: "i32", lhs: tagTemp.index, rhs: tag.index });
      chain = [{ k: "if", cond: eq.index, then: word(type.def.variants[i]!.name), else: chain }];
    }
    this.emitInstrs(chain);
    return text;
  }

  /**
   * Render a LOCAL of a printable type as text — the local-based twin of
   * `evalAsText`: strings pass through, bools pick a static word, every other
   * printable scalar goes through its formatter call.
   */
  private localAsText(local: IrLocal, type: RhoType, label: string): IrLocal | undefined {
    if (isStringType(type)) return local;
    if (type.kind === "prim" && type.name === "bool") {
      const text = this.newTemp(STRING_TYPE, label);
      this.emit({ k: "declareLocal", local: text.index });
      const word = (value: string): IrInstr[] => {
        const entry = this.addString(value);
        return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
      };
      this.emit({ k: "if", cond: local.index, then: word("true"), else: word("false") });
      return text;
    }
    const formatter = textFormatter(type);
    if (formatter === undefined) return undefined;
    const text = this.newTemp(STRING_TYPE, label);
    this.emit({ k: "call", dst: text.index, func: formatter, args: [local.index] });
    return text;
  }

  // ------------------------------------------------------------------
  // Expressions: evaluate `expr` and write its value into `dst`
  // ------------------------------------------------------------------

  /**
   * `completedReturns` marks a match whose value is returned right away (the
   * function body's tail expression or a `return match`). Its completed-arm
   * paths then end in an explicit `return` of the carrier instead of falling
   * through, so every dispatch level structurally terminates and the
   * auto-generated trailing return of the carrier is provably unreachable —
   * the RC verifier otherwise sees a heap carrier consumed before any arm
   * initialized it when every arm body returns early.
   */
  private evalExpr(expr: Expr, dst: IrLocal | undefined, completedReturns = false): void {
    // An implicit widening recorded by the checker (the lossless lattice:
    // byte→i32→i64, byte→i64, f32→f64, inserted at binary operands, call
    // arguments, stores, returns and field inits): evaluate the raw value
    // into its own temp, then convert into the wider destination — one hook,
    // so every lowering path that evaluates the node carries the conversion
    // (a discarded position skips it; the value dies where it lands). The
    // depth guard mirrors the dyn upcast's: the recursive evaluation of the
    // same node takes the raw path.
    const widening =
      dst !== undefined && dst.wasm !== "none" && this.widenDepth === 0
        ? this.check.widenings.get(expr)
        : undefined;
    if (widening !== undefined) {
      const srcTemp = this.newTemp(widening.from, "widenSrc");
      this.widenDepth++;
      // The recorded type of a widened node is the WIDER type (the checker's
      // post-hoc flip), but the node lowers at its OWN type here: a written
      // cast under the widening (`narrow as byte` feeding an i32 slot) is a
      // wrap the slot's direct widening would skip — the same flip-back the
      // dyn upcast's evaluation applies.
      const saved = this.check.typeOf.get(expr);
      this.check.typeOf.set(expr, widening.from);
      this.evalExpr(expr, srcTemp, completedReturns);
      if (saved !== undefined) this.check.typeOf.set(expr, saved);
      this.widenDepth--;
      this.emit({ k: "convert", dst: dst!.index, src: srcTemp.index, from: widening.from, to: widening.to });
      return;
    }
    // A trait-object upcast recorded by the checker (`expr as dyn Trait` and
    // every implicit flow into a dyn position): evaluate the concrete value
    // into its own temp, then box it — one heap object carrying the vtable
    // base and the value as a strong reference. The suppression counter keeps
    // the recursive evaluation of the same node on the concrete path, and the
    // node's recorded type flips back to the concrete one for the duration:
    // several lowering paths (struct literals, casts, match arms) dispatch on
    // the node's own type.
    const upcast = this.check.dynUpcasts.get(expr);
    if (upcast !== undefined && this.dynUpcastDepth === 0) {
      const srcTemp = this.newTemp(upcast.srcType, "dynSrc");
      this.dynUpcastDepth++;
      this.check.typeOf.set(expr, upcast.srcType);
      this.evalExpr(expr, srcTemp, completedReturns);
      this.check.typeOf.set(expr, upcast.dynType);
      this.dynUpcastDepth--;
      if (dst === undefined || dst.wasm === "none") {
        // Discarded position: the box still needs an owner so the RC pass
        // releases it; a throwaway temp dies at frame end.
        const box = this.newTemp(upcast.dynType, "dynBox");
        this.emitAllocDyn(upcast, box, srcTemp, expr.span.start);
      } else {
        this.emitAllocDyn(upcast, dst, srcTemp, expr.span.start);
      }
      return;
    }
    switch (expr.kind) {
      case "IntLitExpr": {
        if (dst === undefined) return;
        const wasm = wasmOf(this.typeOf(expr));
        if (wasm === "none") return;
        const value: number | bigint =
          wasm === "i64" ? expr.value : Number(expr.value);
        this.emit({ k: "const", dst: dst.index, wasm, value });
        return;
      }

      case "FloatLitExpr": {
        if (dst === undefined) return;
        const wasm = wasmOf(this.typeOf(expr));
        if (wasm === "none") return;
        this.emit({ k: "const", dst: dst.index, wasm, value: expr.value });
        return;
      }

      case "BoolLitExpr": {
        if (dst === undefined) return;
        this.emit({ k: "const", dst: dst.index, wasm: "i32", value: expr.value ? 1 : 0 });
        return;
      }

      case "CharLitExpr": {
        if (dst === undefined) return;
        this.emit({ k: "const", dst: dst.index, wasm: "i32", value: expr.value });
        return;
      }

      case "StringLitExpr": {
        if (dst === undefined) return;
        const entry = this.addString(expr.value);
        this.emit({ k: "loadStaticString", dst: dst.index, dataOffset: entry.offset, len: entry.len });
        return;
      }

      case "BytesLitExpr":
        this.lowerBytesLit(expr, dst);
        return;

      case "InterpStringExpr":
        this.lowerInterpString(expr, dst);
        return;

      case "UnitLitExpr":
        return;

      case "IdentExpr": {
        // A top-level constant use: the constant was inlined at its use site
        // by design, so lower the initializer literal right here — the value
        // sequence the literal would have produced, RC included (a string
        // constant allocates exactly where the written string would have).
        const cnst = this.check.constUses.get(expr);
        if (cnst !== undefined) {
          this.evalExpr(cnst.init, dst);
          return;
        }
        const ctor = this.check.enumCtors.get(expr);
        if (ctor !== undefined) {
          if (dst !== undefined) this.emitAllocEnum(ctor, dst, [], expr.span.start);
          return;
        }
        const entry = this.lookupEntry(expr.name);
        if (entry !== undefined && "capture" in entry) {
          if (dst === undefined) return;
          if (entry.boxed) {
            // Boxed capture: read the value out of the shared cell.
            this.emitBoxedCaptureRead(dst, entry);
          } else {
            this.emitCaptureRead(dst, entry);
          }
          return;
        }
        if (entry !== undefined && "cell" in entry) {
          // Boxed variable in the enclosing function: read through the cell.
          if (dst === undefined) return;
          this.emitCellRead(dst, entry);
          return;
        }
        const fnVal = this.check.fnValues.get(expr);
        if (fnVal !== undefined) {
          this.emitFnRefAlloc(fnVal, dst, expr.span.start);
          return;
        }
        if (entry === undefined || dst === undefined) return;
        const local = entry as IrLocal;
        // Any expression use other than being a call's callee kills the
        // devirtualization proof: the value may escape (argument, store,
        // return, capture) and the callee's behavior is invisible here.
        this.devirtFacts.delete(local.index);
        if (local.wasm === "none") return;
        this.emit({ k: "loadLocal", dst: dst.index, src: local.index, wasm: local.wasm });
        return;
      }

      case "PathExpr": {
        // A single-payload variant used as a fn value: allocate the
        // zero-capture closure object over the shared constructor thunk.
        const ctorVal = this.check.variantCtorValues.get(expr);
        if (ctorVal !== undefined) {
          this.emitVariantCtorAlloc(ctorVal, dst, expr.span.start);
          return;
        }
        const info = this.check.enumCtors.get(expr);
        if (info === undefined || dst === undefined) return;
        this.emitAllocEnum(info, dst, [], expr.span.start);
        return;
      }

      case "UnaryExpr": {
        // Overloaded unary minus: the checker resolved the node to a `neg`
        // impl method; the call consumes the operand reference.
        const negTarget = this.check.operatorCalls.get(expr);
        if (negTarget !== undefined) {
          const operandTemp = this.evalToTemp(expr.operand, "negOperand");
          if (operandTemp === undefined) return;
          if (dst === undefined) {
            const discarded = this.newTemp(this.typeOf(expr), "negDiscard");
            this.emit({ k: "call", dst: discarded.index, func: negTarget, args: [operandTemp.index] });
          } else {
            this.emit({ k: "call", dst: dst.index, func: negTarget, args: [operandTemp.index] });
          }
          return;
        }
        if (dst === undefined) {
          this.evalExpr(expr.operand, undefined);
          return;
        }
        const operandTemp = this.evalToTemp(expr.operand, "unop");
        const wasm = wasmOf(this.typeOf(expr));
        if (operandTemp === undefined || wasm === "none") return;
        // The narrow law: negating a narrow value reduces the result to its
        // width (byte masks to 8 bits; i8 sign-extends; u16 masks to 16).
        const mask = expr.op === "-" ? narrowLawOf(this.typeOf(expr.operand)) : undefined;
        this.emit({
          k: "unop",
          dst: dst.index,
          op: expr.op === "-" ? "neg" : "not",
          wasm,
          src: operandTemp.index,
          ...(mask ? { mask } : {}),
        });
        return;
      }

      case "BinaryExpr":
        this.lowerBinary(expr, dst);
        return;

      case "CallExpr":
        this.lowerCall(expr, dst);
        return;

      case "FieldExpr": {
        const methodValue = this.check.methodValues.get(expr);
        if (methodValue !== undefined) {
          this.lowerMethodValue(expr, methodValue, dst);
          return;
        }
        if (dst === undefined) {
          this.evalExpr(expr.object, undefined);
          return;
        }
        const objType = this.typeOf(expr.object);
        if (objType.kind !== "struct") return;
        const field = objType.def.fields.find((f) => f.name === expr.field);
        if (field === undefined || field.size === 0) return;
        // Reading through a value-struct OBJECT (`p.x`, `p.a` where p is a
        // group binding): the members are the object's own wasm locals —
        // groupGet copies them, no memory access, no RC traffic. A nested
        // group field (`p.a`) fills the destination group member slot by
        // slot, with the destination's own index in `dstMember`.
        if (isValueStruct(objType)) {
          const objTemp = this.evalToTemp(expr.object, "fieldBase");
          if (objTemp === undefined) return;
          const span = valueStructFieldSpan(objType.def, field.name);
          if (span === undefined) return;
          // A group-typed field (a value struct, or an inline enum) reads
          // member-wise: its own member list supplies each word's width.
          const fieldMembers = isGroupType(field.type) ? groupTypeMembers(field.type) : undefined;
          for (let i = 0; i < span.count; i++) {
            const member = fieldMembers !== undefined ? fieldMembers[i]! : undefined;
            this.emit({
              k: "groupGet",
              dst: dst.index,
              src: objTemp.index,
              member: span.start + i,
              wasm: (member !== undefined ? member.wasm : wasmOf(field.type)) as WasmVal,
              ...(fieldMembers !== undefined && span.count > 1 ? { dstMember: i } : {}),
            });
          }
          return;
        }
        const objTemp = this.evalToTemp(expr.object, "fieldBase");
        if (objTemp === undefined) return;
        this.emit({
          k: "loadField",
          dst: dst.index,
          local: objTemp.index,
          offset: field.offset,
          wasm: wasmOf(field.type) as WasmVal,
          heap: field.heap,
        });
        return;
      }

      case "IndexExpr":
        this.lowerIndexExpr(expr, dst);
        return;

      case "SliceExpr":
        this.lowerSliceExpr(expr, dst);
        return;

      case "TryExpr":
        this.lowerTry(expr, dst);
        return;

      case "CastExpr":
        this.lowerCast(expr, dst);
        return;

      case "StructLitExpr":
        this.lowerStructLit(expr, dst);
        return;

      case "TupleExpr":
        this.lowerTupleExpr(expr, dst);
        return;

      case "ArrayLitExpr":
        this.lowerArrayLit(expr, dst);
        return;

      case "MapLitExpr":
        this.lowerMapLit(expr, dst);
        return;

      case "SetLitExpr":
        this.lowerSetLit(expr, dst);
        return;

      case "BlockExpr":
        this.lowerValueBlock(expr, dst);
        return;

      case "IfExpr":
        this.lowerIf(expr, dst, false);
        return;

      case "MatchExpr":
        this.lowerMatch(expr, dst, completedReturns);
        return;

      case "LoopExpr":
        this.lowerLoopExpr(expr, dst);
        return;

      case "ClosureExpr":
        this.lowerClosureCreation(expr, dst);
        return;

      case "ErrorExpr":
        return;
    }
  }

  /**
   * Create the closure object for a closure expression: claim the site's
   * funcref slot, read/move/copy every capture into a temp, and allocate the
   * env object with the captures packed at their layout offsets.
   *
   * Boxed (mutable) captures store a strong reference to the variable's cell:
   * sourced from the function's cell local it arrives via loadLocal, which the
   * RC pass turns into a `dup` (a retain — the function keeps its own
   * reference), and from an enclosing closure's env slot as a fresh reference.
   * The cell therefore outlives whichever party drops its reference last.
   */
  private lowerClosureCreation(expr: ClosureExpr, dst: IrLocal | undefined): void {
    const info = this.check.closureSites.get(expr);
    if (info === undefined) return;
    const layout = this.check.ctx.closureLayout(info.captures.map((c) => c.type));
    const { slot, name } = this.claimClosureSlot(expr, info.fnType, layout, info.captures);
    // A closure in a discarded position still needs an owner so the RC pass
    // can release it; a throwaway temp is dropped at frame end.
    const target = dst ?? this.newTemp(info.fnType, "closure");

    const captures: IrClosureCapture[] = [];
    info.captures.forEach((capture, i) => {
      const slotLayout = layout.captures[i]!;
      const wasm = wasmOf(capture.type);
      if (wasm === "none") return; // unit capture: no slot content
      const temp = this.newTemp(capture.type, `cap.${capture.name}`);
      const entry = this.lookupEntry(capture.name);
      // Capturing a local into another closure's env escapes the frame: the
      // new closure may outlive it, store it, or call it in another body —
      // so the value's identity can no longer be proven here.
      if (entry !== undefined && !("capture" in entry) && !("cell" in entry)) {
        this.devirtFacts.delete(entry.index);
      }
      if (capture.boxed) {
        if (entry !== undefined && "capture" in entry) {
          // Shared cell referenced by an enclosing closure's env: fresh ref.
          this.emitCaptureRead(temp, entry);
        } else if (entry !== undefined && "cell" in entry) {
          // Retain the function's own cell: loadLocal on a heap local makes
          // the RC pass insert a dup, so both sides hold strong references.
          this.emit({ k: "loadLocal", dst: temp.index, src: entry.local, wasm: wasm as WasmVal });
        }
      } else if (entry !== undefined && "capture" in entry) {
        // Sourced from an enclosing closure's env: take a fresh reference.
        this.emitCaptureRead(temp, entry);
      } else if (entry !== undefined && "cell" in entry) {
        // A boxed variable captured by value: never happens (every capture of
        // a boxed variable is boxed), but read the value out for robustness.
        this.emitCellRead(temp, entry);
      } else if (entry !== undefined && this.isAggregateType(capture.type)) {
        // Move: the checker invalidated the original; transfer its slot.
        this.emit({ k: "storeLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
      } else if (entry !== undefined) {
        // Copy (value types) or RC-dup (shared heap types).
        this.emit({ k: "loadLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
      }
      captures.push({ offset: slotLayout.offset, src: temp.index, wasm: wasm as WasmVal });
    });

    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures,
      site: expr.span.start,
    });
    this.closureProvenance.set(target.index, name);
  }

  /**
   * Create a method value (`h.op` used without calling it): a closure object
   * whose only capture is the receiver, taken by value at this moment.
   *
   * Receiver sourcing, mirroring the checker's by-value law:
   * - A heap-typed local receiver (string/struct/enum/...) MOVES: the checker
   *   invalidated the original, so the variable's slot transfers.
   * - A value-typed local receiver is copied.
   * - A receiver captured by an enclosing closure reads a fresh reference from
   *   that environment (the method value's env takes it over).
   * - Any other expression is evaluated once into a temp and that temp's
   *   ownership flows into the env.
   */
  private lowerMethodValue(expr: FieldExpr, info: MethodValueInfo, dst: IrLocal | undefined): void {
    const layout = this.check.ctx.closureLayout([info.recvType]);
    const { slot, name } = this.methodValueSlot(info);
    // A method value in a discarded position still needs an owner so the RC
    // pass can release it; a throwaway temp is dropped at frame end.
    const target = dst ?? this.newTemp(info.fnType, "mval");

    const captures: IrClosureCapture[] = [];
    const wasm = wasmOf(info.recvType);
    if (wasm !== "none") {
      const captureOffset = layout.captures[0]!.offset;
      const object = expr.object;
      const entry = object.kind === "IdentExpr" ? this.lookupEntry(object.name) : undefined;
      // Method-value creation consumes the receiver (by-value move for heap
      // receivers): whatever facts the receiver variable carried die here.
      if (entry !== undefined && !("capture" in entry) && !("cell" in entry)) {
        this.devirtFacts.delete(entry.index);
      }
      const temp = this.newTemp(info.recvType, "mval.recv");
      if (entry !== undefined && "capture" in entry) {
        // Sourced from an enclosing closure's env: take a fresh reference,
        // whose ownership transfers into the method value's env.
        this.emitCaptureRead(temp, entry);
      } else if (entry !== undefined && "cell" in entry) {
        // A mutable capture: only value receivers reach this path (the checker
        // rejects moving a heap value out of a shared cell). Copy the value out.
        this.emitCellRead(temp, entry);
      } else if (entry !== undefined) {
        if (isHeap(info.recvType)) {
          // Move: the checker invalidated the original; transfer its slot.
          this.emit({ k: "storeLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
        } else {
          // Copy (value types).
          this.emit({ k: "loadLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
        }
      } else {
        const evaluated = this.evalToTemp(object, "mval.recv");
        if (evaluated !== undefined) {
          this.emit({ k: "storeLocal", dst: temp.index, src: evaluated.index, wasm: wasm as WasmVal });
        }
      }
      captures.push({ offset: captureOffset, src: temp.index, wasm: wasm as WasmVal });
    }

    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures,
      site: expr.span.start,
    });
    this.closureProvenance.set(target.index, name);
  }

  private emitAllocEnum(info: EnumCtorInfo, dst: IrLocal, payloadTemps: (IrLocal | undefined)[], site?: number): void {
    const variant = info.def.variants[info.variantIndex]!;
    // The INLINE layout: no allocation at all — the group assembly writes
    // the tag word and copies each payload slot's words into the destination
    // local's member slots (a scalar slot moves its temp; a value-struct or
    // nested-inline-enum payload copies member-wise from its group temp).
    if (info.def.inline === true) {
      const inits: { src: number; wasm: WasmVal }[] = [];
      variant.slots.forEach((slot, slotIdx) => {
        const temp = payloadTemps[slotIdx];
        if (temp === undefined) return; // error recovery: slot keeps its zero
        inits.push({ src: temp.index, wasm: temp.wasm as WasmVal });
      });
      this.emit({ k: "enumInit", dst: dst.index, tag: info.variantIndex, payloads: inits });
      return;
    }
    const payloads: IrEnumPayload[] = [];
    variant.slots.forEach((slot, slotIdx) => {
      const wasm = wasmOf(slot.type);
      if (wasm === "none") return;
      const temp = payloadTemps[slotIdx];
      if (temp === undefined) return; // error recovery: slot stays zeroed
      payloads.push({
        slot: slotIdx,
        offset: slot.offset,
        src: temp.index,
        wasm: wasm as WasmVal,
      });
    });
    this.emit({
      k: "allocEnum",
      dst: dst.index,
      typeId: info.def.typeId,
      size: info.def.size,
      variantTag: info.variantIndex,
      payloads,
      ...(site !== undefined ? { site } : {}),
    });
  }

  /**
   * Shift counts may have any int type, but the wasm shift instruction needs
   * both operands at the left operand's width. Widen an i32 count to i64, or
   * wrap an i64 count to i32; both keep the low bits the shift actually uses.
   */
  private convertShiftCount(count: IrLocal, leftType: RhoType): IrLocal {
    const from = count.wasm;
    const to = wasmOf(leftType);
    if ((from === "i32" || from === "i64") && (to === "i32" || to === "i64") && from !== to) {
      const converted = this.newTemp(leftType, "shiftCount");
      this.emit({ k: "convertInt", dst: converted.index, src: count.index, to });
      return converted;
    }
    return count;
  }

  private lowerBinary(expr: BinaryExpr, dst: IrLocal | undefined): void {
    // Short-circuit logical operators
    if (expr.op === "&&" || expr.op === "||") {
      if (dst === undefined) {
        this.evalExpr(expr.left, undefined);
        this.evalExpr(expr.right, undefined);
        return;
      }
      this.emit({ k: "declareLocal", local: dst.index });
      const lhsTemp = this.evalToTemp(expr.left, "lhs");
      if (lhsTemp === undefined) return;

      const thenList: IrInstr[] = [];
      const elseList: IrInstr[] = [];
      if (expr.op === "&&") {
        this.intoList(thenList, () => this.evalExpr(expr.right, dst));
        this.intoList(elseList, () => {
          this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 0 });
        });
      } else {
        this.intoList(thenList, () => {
          this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
        });
        this.intoList(elseList, () => this.evalExpr(expr.right, dst));
      }
      this.emit({ k: "if", cond: lhsTemp.index, then: thenList, else: elseList });
      return;
    }

    if (dst === undefined) {
      this.evalExpr(expr.left, undefined);
      this.evalExpr(expr.right, undefined);
      return;
    }

    // Overloaded operator: the checker resolved the node to an impl method.
    // The call consumes both operand references exactly like a method call;
    // `!=` negates the shared `eq` impl's result, and the ordering operators
    // compare the shared `cmp` impl's i32 result against zero.
    const opTarget = this.check.operatorCalls.get(expr);
    if (opTarget !== undefined) {
      const lhsTemp = this.evalToTemp(expr.left, "opLhs");
      const rhsTemp = this.evalToTemp(expr.right, "opRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      if (expr.op === "!=") {
        const eqTemp = this.newTemp(BOOL_TYPE, "opEq");
        this.emit({ k: "call", dst: eqTemp.index, func: opTarget, args: [lhsTemp.index, rhsTemp.index] });
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: eqTemp.index });
      } else if (expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">=") {
        const cmpTemp = this.newTemp(I32_TYPE, "opCmp");
        this.emit({ k: "call", dst: cmpTemp.index, func: opTarget, args: [lhsTemp.index, rhsTemp.index] });
        const zero = this.newTemp(I32_TYPE, "opCmpZero");
        this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
        this.emit({
          k: "binop",
          dst: dst.index,
          op: BINARY_IR_OP[expr.op],
          wasm: "i32",
          lhs: cmpTemp.index,
          rhs: zero.index,
        });
      } else {
        this.emit({ k: "call", dst: dst.index, func: opTarget, args: [lhsTemp.index, rhsTemp.index] });
      }
      return;
    }

    // Tuple structural equality: element-wise comparison, no impl involved.
    // Builtin collection equality (`Array[T]`, `[T; N]`, `Bytes`) rides the
    // same law one level up: the checker verified the element types (the
    // tuple wording's refusal names the offender), the expansions below do
    // the element-wise compares. `!=` negates the shared expansion's result.
    const eqCollectionType = this.check.collectionEqs.get(expr);
    if ((expr.op === "==" || expr.op === "!=") && eqCollectionType !== undefined) {
      if (dst === undefined) {
        // The answer is discarded; the operands still evaluate (and the RC
        // pass releases their temps) — nothing else to emit.
        this.evalExpr(expr.left, undefined);
        this.evalExpr(expr.right, undefined);
        return;
      }
      const lhsTemp = this.evalToTemp(expr.left, "eqLhs");
      const rhsTemp = this.evalToTemp(expr.right, "eqRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      if (eqCollectionType.kind === "bytes") {
        // Bytewise equality: the hash-table key comparator (it reads both
        // buffers' bytes through their indirect data pointers), operands
        // borrowed — the temps die where the RC pass drops them.
        this.emit({
          k: "call",
          dst: dst.index,
          func: "rho_bytes_eq_borrow",
          args: [lhsTemp.index, rhsTemp.index],
          borrowArgs: true,
        });
      } else if (eqCollectionType.kind === "array") {
        this.emitArrayEq(lhsTemp, rhsTemp, eqCollectionType.elem, dst);
      } else if (isSlice(eqCollectionType)) {
        this.emitSliceEq(lhsTemp, rhsTemp, eqCollectionType.def.slice.elem, expr.span, dst);
      } else {
        this.emitFixArrayEq(lhsTemp, rhsTemp, eqCollectionType, dst);
      }
      if (expr.op === "!=") {
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: dst.index });
      }
      return;
    }
    // Builtin Bytes ordering (`<`, `<=`, `>`, `>=` — the checker verified
    // both sides are `Bytes`): one runtime compare answers the three-way
    // sign, the operator reads it against zero. Operands borrowed, exactly
    // like the equality sites above — the callee reads without consuming,
    // so the RC pass drops the temps where they die.
    const cmpCollectionType = this.check.collectionCmps.get(expr);
    if (cmpCollectionType !== undefined) {
      if (dst === undefined) {
        // The answer is discarded; the operands still evaluate (and the RC
        // pass releases their temps) — nothing else to emit.
        this.evalExpr(expr.left, undefined);
        this.evalExpr(expr.right, undefined);
        return;
      }
      const lhsTemp = this.evalToTemp(expr.left, "cmpLhs");
      const rhsTemp = this.evalToTemp(expr.right, "cmpRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      const cmpTemp = this.newTemp(I32_TYPE, "bytesCmp");
      this.emit({
        k: "call",
        dst: cmpTemp.index,
        func: "rho_bytes_cmp_borrow",
        args: [lhsTemp.index, rhsTemp.index],
        borrowArgs: true,
      });
      const zero = this.newTemp(I32_TYPE, "bytesCmpZero");
      this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
      this.emit({
        k: "binop",
        dst: dst.index,
        op: BINARY_IR_OP[expr.op],
        wasm: "i32",
        lhs: cmpTemp.index,
        rhs: zero.index,
      });
      return;
    }
    const tupleLeftType = this.typeOf(expr.left);
    if (
      (expr.op === "==" || expr.op === "!=") &&
      tupleLeftType.kind === "struct" &&
      tupleLeftType.def.isTuple
    ) {
      const lhsTemp = this.evalToTemp(expr.left, "eqLhs");
      const rhsTemp = this.evalToTemp(expr.right, "eqRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      this.emitTupleCompare(lhsTemp, rhsTemp, tupleLeftType.def, dst);
      if (expr.op === "!=") {
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: dst.index });
      }
      return;
    }

    // Division / remainder by a constant divisor: the multiply-high + shift
    // strength reduction (Hacker's Delight 10-9). Only i32/i64 left operands;
    // divisor 0 keeps the trapping runtime div and ±1 stay plain, so the
    // trap law (i32.MIN / -1 still traps) is preserved exactly.
    if ((expr.op === "/" || expr.op === "%") && dst !== undefined) {
      const lt = this.typeOf(expr.left);
      if (lt.kind === "prim" && (lt.name === "i32" || lt.name === "i64")) {
        const d = this.constDivisorValue(expr.right, lt);
        if (d !== undefined) {
          const lhsTemp = this.evalToTemp(expr.left, "lhs");
          if (lhsTemp !== undefined) {
            this.emitDivRemByConst(lhsTemp, d, expr.op === "%", lt, dst);
          }
          return;
        }
      }
    }

    const lhsTemp = this.evalToTemp(expr.left, "lhs");
    const rhsTemp = this.evalToTemp(expr.right, "rhs");
    if (lhsTemp === undefined || rhsTemp === undefined) return;

    const leftType = this.typeOf(expr.left);
    if (isStringType(leftType) && expr.op === "+") {
      // Concatenation: the helper consumes both operands.
      this.emit({ k: "call", dst: dst.index, func: "rho_str_concat", args: [lhsTemp.index, rhsTemp.index] });
      return;
    }
    if (isStringType(leftType) && (expr.op === "==" || expr.op === "!=")) {
      if (expr.op === "==") {
        this.emit({ k: "call", dst: dst.index, func: "rho_str_eq", args: [lhsTemp.index, rhsTemp.index] });
      } else {
        const eqTemp = this.newTemp(BOOL_TYPE, "strEq");
        this.emit({ k: "call", dst: eqTemp.index, func: "rho_str_eq", args: [lhsTemp.index, rhsTemp.index] });
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: eqTemp.index });
      }
      return;
    }

    let rhsOperand = rhsTemp;
    if (expr.op === "<<" || expr.op === ">>") {
      rhsOperand = this.convertShiftCount(rhsTemp, leftType);
    }
    // The narrow law: every arithmetic result on narrow operands (byte,
    // u16, i8, i16) is reduced to its width where the result is produced.
    const mask = narrowLawOf(leftType) !== undefined && masksByteResult(expr.op) ? narrowLawOf(leftType) : undefined;
    // The unsigned word picks its own instructions: u32 divides, orders and
    // shifts its bit pattern unsigned (udiv/urem, lt_u and twins, shr_u);
    // every other type keeps the signed table entry.
    const op =
      expr.op === ">>"
        ? irOpForRightShift(leftType)
        : expr.op === "/" || expr.op === "%"
          ? irOpForDivRem(expr.op, leftType)
          : expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">="
            ? irOpForCompare(BINARY_IR_OP[expr.op] as "lt" | "le" | "gt" | "ge", leftType)
            : BINARY_IR_OP[expr.op];
    const operandWasm = wasmOf(leftType);
    this.emit({
      k: "binop",
      dst: dst.index,
      op,
      wasm: operandWasm === "none" ? "i32" : operandWasm,
      lhs: lhsTemp.index,
      rhs: rhsOperand.index,
      ...(mask ? { mask } : {}),
      // A plain division keeps its site's span: the emitter puts it in the
      // trap record when the div would fault (kind 3), so a host can report
      // file:line:col. Reduced sites (constant divisor) never reach here.
      ...((expr.op === "/" || expr.op === "%") ? { span: expr.span } : {}),
      // Debug builds stamp source-level + - * with the same kind of marker:
      // the emitter's overflow check (kind 9) reads it (debugArithSpan gates
      // to i32/i64, so byte's mask law and the floats stay untouched).
      ...(expr.op === "+" || expr.op === "-" || expr.op === "*" ? this.debugArithSpan(leftType, expr.span) : {}),
    });
  }

  /**
   * Emit an element-wise tuple comparison of `lhs` and `rhs` (both locals
   * holding tuple objects of layout `def`) into the bool local `dst`. Every
   * element is read as a fresh reference and consumed by its own comparison —
   * `rho_str_eq` for string elements, a recursive element-wise compare for
   * nested tuples, a plain `eq` binop for scalars — and the results AND
   * together into `dst`. Elements the checker rejected for equality never
   * reach here.
   */
  private emitTupleCompare(lhs: IrLocal, rhs: IrLocal, def: StructDef, dst: IrLocal): void {
    let started = false;
    for (const field of def.fields) {
      const wasm = wasmOf(field.type);
      if (wasm === "none") continue; // unit element: compares as nothing
      const l = this.newTemp(field.type, "eqL");
      this.emit({
        k: "loadField",
        dst: l.index,
        local: lhs.index,
        offset: field.offset,
        wasm: wasm as WasmVal,
        heap: field.heap,
      });
      const r = this.newTemp(field.type, "eqR");
      this.emit({
        k: "loadField",
        dst: r.index,
        local: rhs.index,
        offset: field.offset,
        wasm: wasm as WasmVal,
        heap: field.heap,
      });
      const target = started ? this.newTemp(BOOL_TYPE, "eqCmp") : dst;
      if (isStringType(field.type)) {
        this.emit({ k: "call", dst: target.index, func: "rho_str_eq", args: [l.index, r.index] });
      } else if (field.type.kind === "struct" && field.type.def.isTuple) {
        this.emitTupleCompare(l, r, field.type.def, target);
      } else {
        this.emit({
          k: "binop",
          dst: target.index,
          op: "eq",
          wasm,
          lhs: l.index,
          rhs: r.index,
        });
      }
      if (!started) {
        started = true;
        continue;
      }
      const both = this.newTemp(BOOL_TYPE, "eqAll");
      this.emit({
        k: "binop",
        dst: both.index,
        op: "and",
        wasm: "i32",
        lhs: dst.index,
        rhs: target.index,
      });
      this.emit({ k: "loadLocal", dst: dst.index, src: both.index, wasm: "i32" });
    }
    if (!started) {
      // No comparable element (an all-unit tuple cannot be written — `()` is
      // unit — but guard anyway): equal iff both sides exist.
      this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
    }
  }

  /**
   * Member-wise equality of two INLINE GROUP values (a value struct or fixed
   * array stored in an array slot — `emitElemEqCompare`'s group case): one
   * `groupGet` pair per flat member and a scalar compare each, folded with
   * the same and-chain the tuple compare runs. A value struct carries no
   * heap members, so every pair is one binop — no RC law rides the walk, and
   * both sides are read in place (no copies move).
   */
  private emitGroupCompare(lhs: IrLocal, rhs: IrLocal, def: StructDef, dst: IrLocal): void {
    const all = valueStructMembers(def);
    let started = false;
    for (let k = 0; k < all.length; k++) {
      const m = all[k]!;
      const memberType = m.wasm === "i64" ? I64_TYPE : m.wasm === "f32" ? F32_TYPE : m.wasm === "f64" ? F64_TYPE : I32_TYPE;
      const l = this.newTemp(memberType, "geqL");
      this.emit({ k: "groupGet", dst: l.index, src: lhs.index, member: k, wasm: m.wasm });
      const r = this.newTemp(memberType, "geqR");
      this.emit({ k: "groupGet", dst: r.index, src: rhs.index, member: k, wasm: m.wasm });
      const target = started ? this.newTemp(BOOL_TYPE, "geqCmp") : dst;
      this.emit({
        k: "binop",
        dst: target.index,
        op: "eq",
        wasm: m.wasm,
        lhs: l.index,
        rhs: r.index,
      });
      if (!started) {
        started = true;
        continue;
      }
      const both = this.newTemp(BOOL_TYPE, "geqAll");
      this.emit({
        k: "binop",
        dst: both.index,
        op: "and",
        wasm: "i32",
        lhs: dst.index,
        rhs: target.index,
      });
      this.emit({ k: "loadLocal", dst: dst.index, src: both.index, wasm: "i32" });
    }
    if (!started) {
      // An empty group compares as equal (nothing to disagree on).
      this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
    }
  }

  /**
   * The per-element equality of `l` and `r` (element type `t`) into bool
   * local `dst` — the one compare law every builtin equality site shares
   * (`==` on `Array[T]`/`[T; N]`, the `contains`/`indexOf` searches). A
   * scalar element is one binop; a string element rides `rho_str_eq` (the
   * temps arrive owned; the helper consumes them); a Bytes element rides
   * the hash tables' borrowed comparator (`borrowArgs` — the callee reads
   * without consuming, so the RC pass drops the temps); a tuple element
   * recurses through the tuple's own field walk; a nested Array element
   * recurses through the collection expansion.
   */
  private emitElemEqCompare(l: IrLocal, r: IrLocal, t: RhoType, dst: IrLocal): void {
    if (isStringType(t)) {
      this.emit({ k: "call", dst: dst.index, func: "rho_str_eq", args: [l.index, r.index] });
      return;
    }
    if (t.kind === "bytes") {
      this.emit({
        k: "call",
        dst: dst.index,
        func: "rho_bytes_eq_borrow",
        args: [l.index, r.index],
        borrowArgs: true,
      });
      return;
    }
    if (t.kind === "array") {
      this.emitArrayEq(l, r, t.elem, dst);
      return;
    }
    if (t.kind === "struct" && t.def.isTuple) {
      this.emitTupleCompare(l, r, t.def, dst);
      return;
    }
    if (t.kind === "struct" && t.def.value === true && t.def.slice === undefined) {
      // An inline group element (a value struct or fixed array stored in an
      // array slot): member-wise group reads — no heap members exist in a
      // value struct, so every pair is a plain scalar compare folded with
      // the and-chain.
      this.emitGroupCompare(l, r, t.def, dst);
      return;
    }
    const wasm = wasmOf(t);
    this.emit({
      k: "binop",
      dst: dst.index,
      op: "eq",
      wasm: wasm === "none" ? "i32" : wasm,
      lhs: l.index,
      rhs: r.index,
    });
  }

  /**
   * Element-wise equality of two heap arrays (element type `elem`) into
   * bool local `dst`: unequal lengths answer false without touching any
   * element; equal lengths walk the index range, comparing each element
   * pair through `emitElemEqCompare` and stopping at the first mismatch.
   * Both arrays arrive as owned temps; every read dup's its receiver (the
   * get helper consumes the dup), so the arrays stay owned by the expansion
   * and the RC pass releases them at the enclosing frame's end — the same
   * discipline the for-loop's element reads use. The loop is the for-loop's
   * own IR shape (`while` over a cursor) with no user code inside: nothing
   * can label it, so the `brk` on a mismatch is the expansion's private
   * exit.
   */
  private emitArrayEq(lhs: IrLocal, rhs: IrLocal, elem: RhoType, dst: IrLocal): void {
    const lenA = this.newTemp(I32_TYPE, "eqLenA");
    const lenArgA = this.newTemp(lhs.type, "eqLenArgA");
    this.emit({ k: "loadLocal", dst: lenArgA.index, src: lhs.index, wasm: "i32" });
    this.emit({ k: "call", dst: lenA.index, func: "rho_array_len", args: [lenArgA.index] });
    const lenB = this.newTemp(I32_TYPE, "eqLenB");
    const lenArgB = this.newTemp(rhs.type, "eqLenArgB");
    this.emit({ k: "loadLocal", dst: lenArgB.index, src: rhs.index, wasm: "i32" });
    this.emit({ k: "call", dst: lenB.index, func: "rho_array_len", args: [lenArgB.index] });
    // dst := len(lhs) == len(rhs) — the gate, written before any branch.
    this.emit({ k: "binop", dst: dst.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    // The element walk only runs when the gate opened: unequal lengths
    // answer false without touching a single element.
    const eqLen = this.newTemp(BOOL_TYPE, "eqLenGate");
    this.emit({ k: "binop", dst: eqLen.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    const walkInstrs: IrInstr[] = [];
    this.intoList(walkInstrs, () => {
      this.emitArrayEqWalk(lhs, rhs, elem, lenA, dst);
    });
    this.emit({ k: "if", cond: eqLen.index, then: walkInstrs, else: [] });
  }

  /**
   * The equality walk proper, run only under the length gate: both arrays
   * have equal lengths here, so every cursor read lands in range on both
   * sides.
   */
  private emitArrayEqWalk(lhs: IrLocal, rhs: IrLocal, elem: RhoType, lenA: IrLocal, dst: IrLocal): void {
    const cursor = this.newTemp(I32_TYPE, "eqIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
    const condTemp = this.newTemp(BOOL_TYPE, "eqCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const l = this.newTemp(I32_TYPE, "eqCmpL");
      this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
      const r = this.newTemp(I32_TYPE, "eqCmpR");
      this.emit({ k: "loadLocal", dst: r.index, src: lenA.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const x = this.emitMethodElemRead(lhs, cursor, elem, "eqElemL");
      const y = this.emitMethodElemRead(rhs, cursor, elem, "eqElemR");
      const cmp = this.newTemp(BOOL_TYPE, "eqElemCmp");
      if (x !== undefined && y !== undefined) {
        this.emitElemEqCompare(x, y, elem, cmp);
      } else {
        // A zero-width element (unit): nothing to compare, always equal.
        this.emit({ k: "const", dst: cmp.index, wasm: "i32", value: 1 });
      }
      // if (!cmp) { dst = false; break }
      const failed = this.newTemp(BOOL_TYPE, "eqGoOn");
      this.emit({ k: "unop", dst: failed.index, op: "not", wasm: "i32", src: cmp.index });
      const thenList: IrInstr[] = [];
      this.intoList(thenList, () => {
        const zero = this.newTemp(BOOL_TYPE, "eqFail");
        this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
        this.emit({ k: "storeLocal", dst: dst.index, src: zero.index, wasm: "i32" });
        this.emit({ k: "brk" });
      });
      this.emit({ k: "if", cond: failed.index, then: thenList, else: [] });
      // cursor += 1
      const one = this.newTemp(I32_TYPE, "eqStep");
      this.emit({ k: "const", dst: one.index, wasm: "i32", value: 1 });
      const next = this.newTemp(I32_TYPE, "eqNext");
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * Member-wise equality of two fixed arrays (an inline group of scalar
   * members) into bool local `dst`: one `groupGet` per member pair and the
   * shared compare — a heap member read yields the member's own reference
   * discipline (the RC pass sees the group reads exactly like `p.name`
   * field reads), a nested heap array member recurses. Zero-width members
   * (unit) compare as nothing. No loop: a fixed array's length is part of
   * its type, so the expansion is straight-line.
   */
  private emitFixArrayEq(lhs: IrLocal, rhs: IrLocal, type: RhoType, dst: IrLocal): void {
    if (type.kind !== "struct") return; // the checker only routes fixarray types here
    const members = valueStructMembers(type.def);
    let started = false;
    for (const m of members) {
      const l = this.newTemp(m.type, "fixEqL");
      this.emit({ k: "groupGet", dst: l.index, src: lhs.index, member: m.index, wasm: m.wasm as WasmVal });
      const r = this.newTemp(m.type, "fixEqR");
      this.emit({ k: "groupGet", dst: r.index, src: rhs.index, member: m.index, wasm: m.wasm as WasmVal });
      if (l.wasm === "none") continue;
      const target = started ? this.newTemp(BOOL_TYPE, "fixEqCmp") : dst;
      this.emitElemEqCompare(l, r, m.type, target);
      if (!started) {
        started = true;
        continue;
      }
      const both = this.newTemp(BOOL_TYPE, "fixEqAll");
      this.emit({ k: "binop", dst: both.index, op: "and", wasm: "i32", lhs: dst.index, rhs: target.index });
      this.emit({ k: "storeLocal", dst: dst.index, src: both.index, wasm: "i32" });
    }
    if (!started) {
      // No comparable member: equal iff both sides exist.
      this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
    }
  }

  /**
   * Element-wise equality of two slice views (element type `elem`) into bool
   * local `dst`: unequal window lengths answer false without touching any
   * element; equal lengths walk the windows' indexes, comparing each element
   * pair through the views' own bounds-checked reads (`s[i]`'s exact check
   * and trap record) and `emitElemEqCompare`, stopping at the first mismatch.
   * Both views arrive as temps of the anonymous three-word group — pure
   * scalar words, so every read is groupGets plus the unchecked helper over
   * the borrowed owner pointer, no RC traffic anywhere: the views hold no
   * reference of their own and the owner's own slot keeps the region alive.
   * The loop is the for-loop's own IR shape (`while` over a cursor) with no
   * user code inside: nothing can label it, so the `brk` on a mismatch is
   * the expansion's private exit.
   */
  private emitSliceEq(lhs: IrLocal, rhs: IrLocal, elem: RhoType, span: Span, dst: IrLocal): void {
    const lenA = this.newTemp(I32_TYPE, "eqLenA");
    this.emit({ k: "groupGet", dst: lenA.index, src: lhs.index, member: 2, wasm: "i32" });
    const lenB = this.newTemp(I32_TYPE, "eqLenB");
    this.emit({ k: "groupGet", dst: lenB.index, src: rhs.index, member: 2, wasm: "i32" });
    // dst := lhs.len == rhs.len — the gate, written before any branch.
    this.emit({ k: "binop", dst: dst.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    // The element walk only runs when the gate opened: unequal lengths
    // answer false without touching a single element.
    const eqLen = this.newTemp(BOOL_TYPE, "eqLenGate");
    this.emit({ k: "binop", dst: eqLen.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    const walkInstrs: IrInstr[] = [];
    this.intoList(walkInstrs, () => {
      this.emitSliceEqWalk(lhs, rhs, elem, span, lenA, dst);
    });
    this.emit({ k: "if", cond: eqLen.index, then: walkInstrs, else: [] });
  }

  /**
   * The slice equality walk proper, run only under the length gate: both
   * views have equal lengths here, so every cursor read lands in range on
   * both sides (each view's own check still runs — `s[i]`'s law, not the
   * unchecked hatch).
   */
  private emitSliceEqWalk(lhs: IrLocal, rhs: IrLocal, elem: RhoType, span: Span, lenA: IrLocal, dst: IrLocal): void {
    const cursor = this.newTemp(I32_TYPE, "eqIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
    const condTemp = this.newTemp(BOOL_TYPE, "eqCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const l = this.newTemp(I32_TYPE, "eqCmpL");
      this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
      const r = this.newTemp(I32_TYPE, "eqCmpR");
      this.emit({ k: "loadLocal", dst: r.index, src: lenA.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const x = this.emitSliceElemRead(lhs, cursor, elem, span, "eqElemL");
      const y = this.emitSliceElemRead(rhs, cursor, elem, span, "eqElemR");
      const cmp = this.newTemp(BOOL_TYPE, "eqElemCmp");
      if (x !== undefined && y !== undefined) {
        this.emitElemEqCompare(x, y, elem, cmp);
      } else {
        // A zero-width element (unit): nothing to compare, always equal.
        this.emit({ k: "const", dst: cmp.index, wasm: "i32", value: 1 });
      }
      // if (!cmp) { dst = false; break }
      const failed = this.newTemp(BOOL_TYPE, "eqGoOn");
      this.emit({ k: "unop", dst: failed.index, op: "not", wasm: "i32", src: cmp.index });
      const thenList: IrInstr[] = [];
      this.intoList(thenList, () => {
        const zero = this.newTemp(BOOL_TYPE, "eqFail");
        this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
        this.emit({ k: "storeLocal", dst: dst.index, src: zero.index, wasm: "i32" });
        this.emit({ k: "brk" });
      });
      this.emit({ k: "if", cond: failed.index, then: thenList, else: [] });
      // cursor += 1
      const one = this.newTemp(I32_TYPE, "eqStep");
      this.emit({ k: "const", dst: one.index, wasm: "i32", value: 1 });
      const next = this.newTemp(I32_TYPE, "eqNext");
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * One bounds-checked element read against a slice temp — `s[idx]` with the
   * view's own check and trap record (the kind-1 record carrying the site's
   * offset), then the unchecked helper over the borrowed owner word. Answers
   * undefined for a zero-width element (the read still runs; there is no
   * value).
   */
  private emitSliceElemRead(slice: IrLocal, idx: IrLocal, elem: RhoType, span: Span, hint: string): IrLocal | undefined {
    const { owner, addr } = this.emitSliceAccessParts(slice, idx, span, true);
    if (isByteType(elem)) {
      const out = this.newTemp(I32_TYPE, hint);
      this.emit({
        k: "call",
        dst: out.index,
        func: "rho_bytes_get_unchecked",
        args: [owner.index, addr.index],
        borrowRecv: true,
        span,
      });
      return out;
    }
    const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, `${hint}Heap`);
    const out = this.newTemp(elem, hint);
    if (out.wasm === "none") {
      this.emit({
        k: "call",
        func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`,
        args: [owner.index, addr.index, heapFlag.index],
        ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }),
        span,
      });
      return undefined;
    }
    this.emit({
      k: "call",
      dst: out.index,
      func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`,
      args: [owner.index, addr.index, heapFlag.index],
      ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }),
      resultConv: this.f32ResultConv(elem),
      span,
    });
    return out;
  }

  /**
   * One bounds-checked element read against an array temp — `a[idx]` with
   * the ordinary call law (a fresh dup'd receiver per read, the helper
   * consumes it; the span stages the trap site). Answers undefined for a
   * zero-width element (the read still runs; there is no value).
   */
  private emitMethodElemRead(arr: IrLocal, idx: IrLocal, elem: RhoType | undefined, hint: string): IrLocal | undefined {
    const t = elem ?? BOOL_TYPE;
    const recv = this.newTemp(arr.type, `${hint}Recv`);
    this.emit({ k: "loadLocal", dst: recv.index, src: arr.index, wasm: "i32" });
    const idxArg = this.newTemp(I32_TYPE, `${hint}Idx`);
    this.emit({ k: "loadLocal", dst: idxArg.index, src: idx.index, wasm: "i32" });
    const heapFlag = this.emitConstI32(isHeap(t) ? 1 : 0, `${hint}Heap`);
    const out = this.newTemp(t, hint);
    if (out.wasm === "none") {
      this.emit({
        k: "call",
        func: `rho_array_get${arrayElemSuffix(t)}`,
        args: [recv.index, idxArg.index, heapFlag.index],
      });
      return undefined;
    }
    this.emit({
      k: "call",
      dst: out.index,
      func: `rho_array_get${arrayElemSuffix(t)}`,
      args: [recv.index, idxArg.index, heapFlag.index],
      resultConv: this.f32ResultConv(t),
    });
    return out;
  }

  /**
   * One bounds-checked element write into an array temp — `a[idx] = value`
   * with the ordinary call law (a fresh dup'd receiver per write; the set
   * helper drops the overwritten slot's old reference, which is the whole
   * RC story of the slide loops).
   */
  private emitMethodElemWrite(
    arr: IrLocal,
    idx: IrLocal,
    value: IrLocal | undefined,
    elem: RhoType | undefined,
    hint: string,
  ): void {
    const t = elem ?? BOOL_TYPE;
    const recv = this.newTemp(arr.type, `${hint}Recv`);
    this.emit({ k: "loadLocal", dst: recv.index, src: arr.index, wasm: "i32" });
    const idxArg = this.newTemp(I32_TYPE, `${hint}Idx`);
    this.emit({ k: "loadLocal", dst: idxArg.index, src: idx.index, wasm: "i32" });
    const heapFlag = this.emitConstI32(isHeap(t) ? 1 : 0, `${hint}Heap`);
    const valArg = value ?? idxArg; // zero-width element: any i32 word fills the slot
    this.emit({
      k: "call",
      func: `rho_array_set${arrayElemSuffix(t)}`,
      args: [recv.index, idxArg.index, valArg.index, heapFlag.index],
      argConv: [undefined, undefined, this.f32ArgConv(t), undefined],
    });
  }

  /**
   * The search loop behind `contains` and `indexOf`: one linear walk whose
   * per-element compare is `emitElemEqCompare` (the builtin equality law),
   * stopping at the first hit. `result` starts at 0 / -1 and takes 1 / the
   * cursor on a hit. The searched value arrives as one owned temp; every
   * iteration compares a fresh copy of it (the loadLocal-feeding-a-call
   * idiom the RC pass dups — the value stays owned by the call).
   */
  private emitSearchLoop(
    a: IrLocal,
    v: IrLocal,
    elem: RhoType | undefined,
    result: IrLocal,
    hint: string,
    answerBool: boolean,
  ): void {
    const t = elem ?? BOOL_TYPE;
    // result := 0 (contains) / -1 (indexOf)
    const seed = this.emitConstI32(answerBool ? 0 : -1, `${hint}Miss`);
    this.emit({ k: "storeLocal", dst: result.index, src: seed.index, wasm: "i32" });
    const len = this.newTemp(I32_TYPE, `${hint}Len`);
    const lenArg = this.newTemp(a.type, `${hint}LenArg`);
    this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
    this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
    const zero = this.emitConstI32(0, `${hint}Zero`);
    const cursor = this.newTemp(I32_TYPE, `${hint}I`);
    this.emit({ k: "loadLocal", dst: cursor.index, src: zero.index, wasm: "i32" });
    const condTemp = this.newTemp(BOOL_TYPE, `${hint}Cond`);
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const l = this.newTemp(I32_TYPE, `${hint}CmpL`);
      this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
      const r = this.newTemp(I32_TYPE, `${hint}CmpR`);
      this.emit({ k: "loadLocal", dst: r.index, src: len.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const x = this.emitMethodElemRead(a, cursor, t, `${hint}Elem`);
      const cmp = this.newTemp(BOOL_TYPE, `${hint}Cmp`);
      if (x !== undefined) {
        const vIter = this.newTemp(t, `${hint}Val`);
        this.emit({ k: "loadLocal", dst: vIter.index, src: v.index, wasm: wasmOf(t) as WasmVal });
        this.emitElemEqCompare(x, vIter, t, cmp);
      } else {
        // A zero-width element (unit): equal to anything.
        this.emit({ k: "const", dst: cmp.index, wasm: "i32", value: 1 });
      }
      const thenList: IrInstr[] = [];
      this.intoList(thenList, () => {
        const hit: IrLocal = answerBool
          ? this.emitConstI32(1, `${hint}Yes`)
          : this.newTemp(I32_TYPE, `${hint}At`);
        if (!answerBool) {
          this.emit({ k: "loadLocal", dst: hit.index, src: cursor.index, wasm: "i32" });
        }
        this.emit({ k: "storeLocal", dst: result.index, src: hit.index, wasm: "i32" });
        this.emit({ k: "brk" });
      });
      this.emit({ k: "if", cond: cmp.index, then: thenList, else: [] });
      const one = this.emitConstI32(1, `${hint}Step`);
      const next = this.newTemp(I32_TYPE, `${hint}Next`);
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  private lowerTry(expr: TryExpr, dst: IrLocal | undefined): void {
    const info = this.check.tryInfos.get(expr);
    if (info === undefined) {
      this.evalExpr(expr.expr, undefined);
      return;
    }
    const resTemp = this.evalToTemp(expr.expr, "tryRes");
    if (resTemp === undefined) return;

    const tagTemp = this.newTemp(I32_TYPE, "tryTag");
    const zeroTemp = this.newTemp(I32_TYPE, "okTag");
    const isOkTemp = this.newTemp(BOOL_TYPE, "isOk");
    this.emit({ k: "enumTag", dst: tagTemp.index, local: resTemp.index });
    this.emit({ k: "const", dst: zeroTemp.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isOkTemp.index,
      op: "eq",
      wasm: "i32",
      lhs: tagTemp.index,
      rhs: zeroTemp.index,
    });

    const okVariant = info.resultType.def.variants[0]!;
    const okSlot = okVariant.slots[0]!;

    // The absent arm's shape differs by kind: an Option ride propagates the
    // payload-less None (no extraction at all), a Result ride carries the
    // Err payload through the early return.
    const isOptionRide = info.resultType.def.genericBase === "Option";

    // Declare the destination before the branch like the `&&`/`||` and
    // if-expression lowerings do. Without this, a heap payload written into
    // `dst` only on the Ok path makes the RC inserter home `dst` to the
    // then-branch frame, which drops it at branch end — before the statement
    // after the `?` consumes it (E0900, use after move). A pre-declared slot
    // keeps its home in the enclosing frame, so exactly one owner survives
    // the join: the Ok path's dup is consumed by the next read, and the Err
    // path returns without ever touching `dst`.
    if (dst !== undefined) {
      this.emit({ k: "declareLocal", local: dst.index });
    }

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      if (dst !== undefined && wasmOf(info.okType) !== "none") {
        this.emit({
          k: "loadPayload",
          dst: dst.index,
          local: resTemp.index,
          slot: 0,
          offset: okSlot.offset,
          wasm: wasmOf(info.okType) as WasmVal,
          heap: okSlot.heap,
        });
      }
    });

    const elseList: IrInstr[] = [];
    this.intoList(elseList, () => {
      if (isOptionRide) {
        // None propagates: allocate the function's own None (payload-less,
        // the same shape every None construction takes) and early-return it.
        const retEnumTemp = this.newTemp(info.fnRetType, "tryRet");
        this.emitAllocEnum(
          { def: info.fnRetType.def, variantIndex: 1, payloadTypes: [] },
          retEnumTemp,
          [],
        );
        this.emit({ k: "return", src: retEnumTemp.index });
        return;
      }
      const errVariant = info.resultType.def.variants[1]!;
      const errSlot = errVariant.slots[0]!;
      const errValTemp = this.newTemp(info.errType, "tryErr");
      const hasErrValue = wasmOf(info.errType) !== "none";
      if (hasErrValue) {
        this.emit({
          k: "loadPayload",
          dst: errValTemp.index,
          local: resTemp.index,
          slot: 0,
          offset: errSlot.offset,
          wasm: wasmOf(info.errType) as WasmVal,
          heap: errSlot.heap,
        });
      }
      // Cross-error-type `?`: the From impl's `from` method lifts the
      // extracted error into the function's error type. The call consumes the
      // extracted value (a plain function call's argument ownership), and the
      // converted value carries the rest of the early-return path.
      let errPayload: IrLocal = errValTemp;
      let errPayloadType = info.errType;
      if (info.fromFn !== undefined && info.convertedErrType !== undefined) {
        const converted = this.newTemp(info.convertedErrType, "tryFrom");
        this.emit({
          k: "call",
          dst: converted.index,
          func: info.fromFn,
          args: hasErrValue ? [errValTemp.index] : [],
        });
        errPayload = converted;
        errPayloadType = info.convertedErrType;
      }
      // `?` inside the program's Result-returning main short-circuits
      // straight to the failure epilogue: the diagnostic prints here, with
      // the `?` site as the position, and the run ends — no Result object is
      // built to return.
      if (this.resultMain !== undefined) {
        this.emitResultMainErrPayload(errPayload, errPayloadType, expr.span);
        return;
      }
      const retEnumTemp = this.newTemp(info.fnRetType, "tryRet");
      this.emitAllocEnum(
        { def: info.fnRetType.def, variantIndex: 1, payloadTypes: [errPayloadType] },
        retEnumTemp,
        [errPayload],
      );
      this.emit({ k: "return", src: retEnumTemp.index });
    });

    this.emit({ k: "if", cond: isOkTemp.index, then: thenList, else: elseList });
  }

  /** `expr as T`: evaluate the operand, then convert it into `dst`. */
  private lowerCast(expr: CastExpr, dst: IrLocal | undefined): void {
    if (dst === undefined) {
      this.evalExpr(expr.expr, undefined);
      return;
    }
    const fromType = this.typeOf(expr.expr);
    // The checker recorded the resolved target type on the CastExpr itself.
    const toType = this.typeOf(expr);
    const srcTemp = this.evalToTemp(expr.expr, "cast");
    if (srcTemp === undefined) return;
    // `c as string`: the one cast whose answer is a heap value — the char's
    // UTF-8 encoding becomes a fresh one-character string, the same helper
    // the formatter's scalar path calls. The value owns its reference; the
    // RC discipline is the plain call's (allocation consumes nothing).
    if (fromType.kind === "prim" && fromType.name === "char" && toType.kind === "prim" && toType.name === "string") {
      this.emit({ k: "call", dst: dst.index, func: "rho_fmt_char", args: [srcTemp.index] });
      return;
    }
    this.emit({
      k: "convert",
      dst: dst.index,
      src: srcTemp.index,
      from: fromType,
      to: toType,
    });
  }

  private emitConstI32(value: number, label: string): IrLocal {
    const t = this.newTemp(I32_TYPE, label);
    this.emit({ k: "const", dst: t.index, wasm: "i32", value });
    return t;
  }

  private emitConstI64(value: bigint, label: string): IrLocal {
    const t = this.newTemp(I64_TYPE, label);
    this.emit({ k: "const", dst: t.index, wasm: "i64", value });
    return t;
  }

  /**
   * The negative-count guard of the fill/tabulate constructors
   * (`Array.new(count, fill)` / `Array.new(count, fn(i) => …)` /
   * `Bytes.new(count, fill)`): a signed `count < 0` compare branches to the
   * kind-9 trap record with the count as computed and the call site as the
   * reported position — a length is data, not the capacity forms' clampable
   * hint. Emitted BEFORE the fill argument evaluates, so a negative count
   * runs nothing else of the call.
   */
  private emitNegativeCountGuard(count: IrLocal, span: Span): void {
    const zero = this.emitConstI32(0, "neglen.zero");
    const cond = this.newTemp(BOOL_TYPE, "neglen.cond");
    this.emit({ k: "binop", dst: cond.index, op: "lt", wasm: "i32", lhs: count.index, rhs: zero.index });
    const kind = this.emitConstI32(TRAP_KIND_NEG_LEN, "neglen.kind");
    const zeroLength = this.emitConstI32(0, "neglen.zeroLength");
    const offset = this.emitConstI32(span.start, "neglen.offset");
    const msgPtr = this.emitConstI32(0, "neglen.msgPtr");
    const msgLen = this.emitConstI32(0, "neglen.msgLen");
    this.emit({
      k: "if",
      cond: cond.index,
      then: [
        {
          k: "call",
          func: "__rho_trap",
          args: [kind.index, count.index, zeroLength.index, offset.index, msgPtr.index, msgLen.index],
        },
      ],
      else: [],
    });
  }

  /**
   * The effective signed divisor of an integer literal (optionally written
   * behind a unary `-`), when division by it may be strength-reduced: the
   * left operand's type must be i32 or i64, the literal must be suffix-free
   * or carry the left type's own suffix, and its magnitude must stay
   * Number-exact (< 2^53). The value mirrors exactly what a plain `const`
   * lowering would produce — the literal wraps in the divisor's width, the
   * same window `i32.const`/`i64.const` apply. Divisor 0 keeps the runtime
   * div (it traps) and ±1 keep plain div (conservative), so every trap law —
   * including i32.MIN / -1 — is preserved unchanged.
   */
  private constDivisorValue(e: Expr, lhsType: RhoType): bigint | undefined {
    if (lhsType.kind !== "prim" || (lhsType.name !== "i32" && lhsType.name !== "i64")) {
      return undefined;
    }
    let lit: IntLitExpr | undefined;
    let negative = false;
    if (e.kind === "IntLitExpr") {
      lit = e;
    } else if (e.kind === "UnaryExpr" && e.op === "-" && e.operand.kind === "IntLitExpr") {
      lit = e.operand;
      negative = true;
    }
    if (lit === undefined) return undefined;
    if (lit.suffix !== undefined && lit.suffix !== lhsType.name) return undefined;
    if (lit.value >= 1n << 53n) return undefined;
    const width = lhsType.name === "i64" ? 64 : 32;
    const d = BigInt.asIntN(width, negative ? -lit.value : lit.value);
    if (d === 0n || d === 1n || d === -1n) return undefined;
    return d;
  }

  /**
   * Emit `lhs / d` or `lhs % d` for a constant signed divisor d (0, ±1
   * excluded by constDivisorValue): the multiply-high + shift reduction of
   * Hacker's Delight 10-9 / Granlund-Montgomery. Every emitted instruction is
   * a plain scalar IR op, so the RC and operand-stack folding passes see
   * nothing new. Signed division truncates toward zero, and the reduction is
   * bit-identical to the runtime div/rem on every operand (differential tests
   * pin this) including the trap corner: no divisor handled here can trap.
   *
   * The remainder identity is `a % d = a - trunc(a/d) * d`; because the
   * truncated remainder carries the dividend's sign, `|trunc(a/d) * d| <=
   * |a|`, so neither the multiply nor the subtract can overflow.
   */
  private emitDivRemByConst(lhs: IrLocal, d: bigint, rem: boolean, type: RhoType, dst?: IrLocal): IrLocal {
    const is64 = type.kind === "prim" && type.name === "i64";
    const w = is64 ? 64 : 32;
    const wasm: WasmVal = is64 ? "i64" : "i32";
    const out = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(type, "divQ");
    const binop = (op: IrBinOp, l: IrLocal, r: IrLocal, into?: IrLocal, label = "divT"): IrLocal => {
      const t = into ?? this.newTemp(type, label);
      this.emit({ k: "binop", dst: t.index, op, wasm, lhs: l.index, rhs: r.index });
      return t;
    };
    const konst = (v: bigint | number, label: string): IrLocal =>
      is64 ? this.emitConstI64(BigInt(v), label) : this.emitConstI32(Number(v), label);
    const negate = (v: IrLocal): IrLocal => binop("add", binop("xor", v, konst(-1n, "divNeg1")), konst(1n, "divOne"));
    const ad = d < 0n ? -d : d;
    let q: IrLocal;
    if ((ad & (ad - 1n)) === 0n) {
      // Power of two: trunc(a / 2^k) is the arithmetic shift with a sign-fill
      // rounding bias — floor semantics alone would round -2^k * |x| away
      // from zero. Adding (2^k - 1) exactly when a is negative gives
      // ceil(a / 2^k) = trunc(a / 2^k) for negative a, floor otherwise; no
      // addition can overflow (|bias| <= 2^(w-1) - 1 and a >= -2^(w-1) only
      // when k = w-1, where a + bias <= -1). A negative divisor negates the
      // truncated quotient (safe: |trunc(a/2^k)| <= 2^(w-2)).
      const k = ad.toString(2).length - 1;
      const signFill = binop("shr_s", lhs, konst(w - 1, "divSF"));
      const bias = binop("and", signFill, konst(is64 ? (1n << BigInt(k)) - 1n : (1 << k) - 1, "divBias"));
      const biased = binop("add", lhs, bias);
      const t = binop("shr_s", biased, konst(k, "divK"));
      q = d > 0n ? t : negate(t);
    } else {
      const magic = signedDivMagic(ad, w)!;
      const mSigned = magic.add ? magic.m - (1n << BigInt(w)) : magic.m;
      // i64-typed ops shared by the two mulhs constructions below.
      const b64 = (op: IrBinOp, l: IrLocal, r: IrLocal): IrLocal => {
        const t = this.newTemp(I64_TYPE, "divH");
        this.emit({ k: "binop", dst: t.index, op, wasm: "i64", lhs: l.index, rhs: r.index });
        return t;
      };
      let q1: IrLocal;
      if (!is64) {
        // i32: the full signed product fits an i64 (|a| <= 2^31, |m| < 2^31),
        // so mulhs is one i64 multiply and a 32-bit arithmetic shift.
        const a64 = this.newTemp(I64_TYPE, "divA64");
        this.emit({ k: "convert", dst: a64.index, src: lhs.index, from: I32_TYPE, to: I64_TYPE });
        const hi64 = b64("shr_s", b64("mul", a64, this.emitConstI64(mSigned, "divM")), this.emitConstI64(32n, "divH32"));
        const hi = this.newTemp(I32_TYPE, "divHi");
        this.emit({ k: "convert", dst: hi.index, src: hi64.index, from: I64_TYPE, to: I32_TYPE });
        // The add-indicator case: the signed multiplier is m - 2^w, and the
        // exact value floor(m*a / 2^w) lies in [-2^(w-1), 2^(w-1)-1], so the
        // w-bit add cannot overflow (Hacker's Delight 10-9).
        q1 = magic.add ? binop("add", hi, lhs) : hi;
      } else {
        // i64: no 128-bit multiply exists, so mulhs is built from 32-bit
        // halves (Hacker's Delight 8-2). With a = x1*2^32 + x0 and m =
        // y1*2^32 + y0 (x1/y1 arithmetic halves, x0/y0 unsigned), every
        // intermediate below fits a signed i64:
        //   |x1*y0| < 2^63, |x0*y1| < 2^63, |x1*y1| < 2^62,
        //   and the high-word sums stay strictly inside the range.
        const mask = this.emitConstI64(0xffffffffn, "divMsk");
        const half = this.emitConstI64(32n, "divH32");
        const x0 = b64("and", lhs, mask);
        const x1 = b64("shr_s", lhs, half);
        const y0 = this.emitConstI64(mSigned & 0xffffffffn, "divY0");
        const y1 = this.emitConstI64(mSigned >> 32n, "divY1");
        const t = b64("add", b64("mul", x1, y0), b64("shr_u", b64("mul", x0, y0), half));
        const m2 = b64("shr_s", t, half);
        const u = b64("add", b64("and", t, mask), b64("mul", x0, y1));
        const high = b64("add", b64("mul", x1, y1), m2);
        const highSum = b64("add", high, b64("shr_s", u, half));
        q1 = magic.add ? binop("add", highSum, lhs) : highSum;
      }
      // floor(m*a / 2^(w+s)); the arithmetic shift composes with the floor
      // of the multiply-high. For a < 0 the Granlund-Montgomery estimate
      // sits exactly one below the truncated quotient (the divisor's
      // remainder in 2^(w+s) is nonzero — d is not a power of two here), so
      // adding the sign indicator restores truncation exactly.
      let qq = binop("shr_s", q1, konst(magic.s, "divS"));
      qq = binop("add", qq, binop("shr_u", lhs, konst(w - 1, "divInd")));
      q = d > 0n ? qq : negate(qq);
    }
    if (!rem) {
      if (q !== out) {
        this.emit({ k: "loadLocal", dst: out.index, src: q.index, wasm });
      }
      return out;
    }
    // a % d = a - trunc(a/d) * d (safe: the remainder carries a's sign).
    binop("sub", lhs, binop("mul", q, konst(d, "divD")), out);
    return out;
  }

  /**
   * Evaluate `expr` into a fresh owned string: the value itself when it is a
   * string, its text otherwise.
   */
  private evalAsText(expr: Expr, label: string): IrLocal | undefined {
    // A Show site first: the checker resolved this expression to a `show`
    // dispatch (a user impl or a compiler-provided default printer), so the
    // text is the string that call returns — from here it takes the exact
    // path a printed string already takes. `dyn Show` rides the vtable
    // thunk: the box is consumed by the call, the returned string by the
    // consumer of this text.
    const show = this.check.showCalls.get(expr);
    if (show !== undefined) {
      if (show.kind === "fn") {
        const value = this.evalToTemp(expr, `${label}.self`);
        if (value === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, label);
        this.emit({ k: "call", dst: text.index, func: show.name, args: [value.index] });
        return text;
      }
      const recv = this.evalToTemp(expr, `${label}.self`);
      if (recv === undefined) return undefined;
      const text = this.newTemp(STRING_TYPE, label);
      // The box rides the env slot only (the thunk's first parameter is the
      // box itself), exactly like a `.show()` method call on a dyn value.
      this.emitCallIndirect(recv, [], [], STRING_TYPE, text, show.methodIndex);
      return text;
    }
    const type = this.typeOf(expr);
    if (isStringType(type)) return this.evalToTemp(expr, label);
    if (type.kind === "prim" && type.name === "bool") {
      const value = this.evalToTemp(expr, `${label}.bool`);
      if (value === undefined) return undefined;
      const text = this.newTemp(STRING_TYPE, label);
      // Declared before the branches, so that its home is this block and the
      // RC pass does not drop it where a branch ends.
      this.emit({ k: "declareLocal", local: text.index });
      const word = (value: string): IrInstr[] => {
        const entry = this.addString(value);
        return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
      };
      this.emit({ k: "if", cond: value.index, then: word("true"), else: word("false") });
      return text;
    }
    const formatter = textFormatter(type);
    if (formatter === undefined) {
      // Rejected by the checker: evaluate for its side effects only.
      this.evalExpr(expr, undefined);
      return undefined;
    }
    const value = this.evalToTemp(expr, `${label}.value`);
    if (value === undefined) return undefined;
    const text = this.newTemp(STRING_TYPE, label);
    this.emit({ k: "call", dst: text.index, func: formatter, args: [value.index] });
    return text;
  }

  /**
   * Whether a spec changes nothing against the plain interpolation of the
   * same value: every knob at its default. Such a piece takes the plain
   * path, so `"${v:d}"` stays byte-identical to `"${v}"` (and keeps the
   * scalar-append fast path). The checker has already refused the specs that
   * do not apply to the piece's type, so a surviving all-default spec means
   * the same output on every accepted type. A dynamic width or precision is
   * never a no-op — its value is a run-time fact.
   */
  private static specIsNoop(spec: InterpFormatSpec): boolean {
    return (
      (spec.align === undefined || spec.align === "right") &&
      !spec.zero &&
      !spec.plus &&
      !spec.group &&
      !spec.prefix &&
      spec.width === 0 &&
      spec.widthExpr === undefined &&
      !spec.hasPrec &&
      spec.precExpr === undefined &&
      (spec.type === undefined || spec.type === "d")
    );
  }

  /**
   * `"${expr:spec}"`: the value's text through the spec formatters — the
   * runtime helpers behind the mini-grammar, each a documented std/fmt law
   * (see wasm/fmt_spec.ts). Floats take their shortest form, or with `.N`
   * the exact fixed digits with the snap, or with `e`/`E` the exact
   * scientific digits; integers take the signed radix form with optional
   * grouping and prefix; strings take truncation and alignment; bool and
   * char (width and alignment only, per the checker) ride the string
   * padder. A width or precision spelled `${expr}` evaluates the
   * expression into a temp and hands the word to the same helpers — the
   * piece cannot stay on any compile-time constant path. Returns the
   * formatted string as a fresh owned temp.
   */
  /**
   * The alignment flags a string/bool/char spec piece hands the runtime
   * string helper: no letter written is the plain forms' left default
   * (LEFT), `<` forces the same, `>` right-aligns (no bit — the helper's
   * bare default pads left) and `^` centers.
   */
  private plainSpecFlags(spec: InterpFormatSpec): number {
    if (spec.align === "center") return SPEC_FLAG_CENTER;
    if (spec.align === "right") return 0;
    return SPEC_FLAG_LEFT;
  }

  private lowerSpecPiece(expr: Expr, spec: InterpFormatSpec): IrLocal | undefined {
    const type = this.typeOf(expr);
    const upper = spec.type === "X" ? SPEC_FLAG_UPPER : 0;
    const flags =
      (spec.align === "left" ? SPEC_FLAG_LEFT : 0) |
      (spec.align === "center" ? SPEC_FLAG_CENTER : 0) |
      (spec.zero ? SPEC_FLAG_ZERO : 0) |
      (spec.plus ? SPEC_FLAG_PLUS : 0) |
      (spec.group ? SPEC_FLAG_GROUP : 0) |
      (spec.prefix ? SPEC_FLAG_PREFIX : 0) |
      upper;
    const widthTemp = (label: string): IrLocal =>
      spec.widthExpr !== undefined ? this.evalToTemp(spec.widthExpr, label)! : this.i32Temp(spec.width, label);
    const precTemp = (label: string): IrLocal =>
      spec.precExpr !== undefined ? this.evalToTemp(spec.precExpr, label)! : this.i32Temp(spec.prec, label);
    const radixCode =
      spec.type === "x" || spec.type === "X" ? 16 : spec.type === "o" ? 8 : spec.type === "b" ? 2 : 10;
    const constTemp = (value: number, label: string): IrLocal => {
      const temp = this.newTemp(I32_TYPE, label);
      this.emit({ k: "const", dst: temp.index, wasm: "i32", value });
      return temp;
    };
    const name = type.kind === "prim" ? type.name : undefined;
    switch (name) {
      case "i32":
      case "byte":
      case "u32":
      case "u64":
      case "u16":
      case "i8":
      case "i16":
      case "i64": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func:
            name === "i64"
              ? "rho_fmt_i64_spec"
              : name === "u64"
                ? "rho_fmt_u64_spec"
                : name === "byte"
                  ? "rho_fmt_byte_spec"
                  : name === "u32"
                    ? "rho_fmt_u32_spec"
                    // The narrow words ride the i32 spec printer: their
                    // canonical value is the decimal (u16's is non-negative).
                    : "rho_fmt_i32_spec",
          args: [
            value.index,
            widthTemp("spec.width").index,
            constTemp(flags, "spec.flags").index,
            constTemp(radixCode, "spec.radix").index,
          ],
        });
        return text;
      }
      case "f64":
      case "f32": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        let text = this.newTemp(STRING_TYPE, "spec.text");
        if (spec.hasPrec && (spec.type === "e" || spec.type === "E")) {
          // The exact scientific digits — std/fmt.f64Exp's law.
          this.emit({
            k: "call",
            dst: text.index,
            func: name === "f64" ? "rho_fmt_f64_exp" : "rho_fmt_f32_exp",
            args: [
              value.index,
              precTemp("spec.prec").index,
              constTemp(spec.type === "E" ? 1 : 0, "spec.upper").index,
            ],
          });
        } else if (spec.hasPrec) {
          // The exact fixed digits with the snap — std/fmt.fixed's law.
          this.emit({
            k: "call",
            dst: text.index,
            func: name === "f64" ? "rho_fmt_f64_fixed" : "rho_fmt_f32_fixed",
            args: [value.index, precTemp("spec.prec").index],
          });
        } else if (spec.type === "e" || spec.type === "E") {
          // The scientific layout of the shortest digits at every magnitude.
          this.emit({
            k: "call",
            dst: text.index,
            func:
              name === "f64"
                ? spec.type === "E"
                  ? "rho_fmt_f64_sci_upper"
                  : "rho_fmt_f64_sci"
                : spec.type === "E"
                  ? "rho_fmt_f32_sci_upper"
                  : "rho_fmt_f32_sci",
            args: [value.index],
          });
        } else {
          // No precision and no exponent type: the piece keeps the plain
          // interpolation's default text; only the padding knobs apply.
          this.emit({
            k: "call",
            dst: text.index,
            func: name === "f64" ? "rho_fmt_f64" : "rho_fmt_f32",
            args: [value.index],
          });
        }
        if (spec.width > 0 || spec.widthExpr !== undefined || flags !== 0) {
          const padded = this.newTemp(STRING_TYPE, "spec.padded");
          this.emit({
            k: "call",
            dst: padded.index,
            func: "rho_fmt_pad",
            args: [text.index, widthTemp("spec.width").index, constTemp(flags, "spec.flags").index],
          });
          text = padded;
        }
        return text;
      }
      case "string": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func: "rho_fmt_str_spec",
          args: [
            value.index,
            spec.precExpr !== undefined ? this.evalToTemp(spec.precExpr, "spec.prec")!.index : constTemp(spec.hasPrec ? spec.prec : 0, "spec.prec").index,
            widthTemp("spec.width").index,
            // Spec's string law absorbs the number knobs; the truncation and
            // the alignment are all that reach the helper. No letter written
            // rides in as LEFT — the plain forms sit left by default.
            constTemp(this.plainSpecFlags(spec), "spec.flags").index,
          ],
        });
        return text;
      }
      case "bool": {
        const word = this.evalAsText(expr, "spec.value");
        if (word === undefined) return undefined;
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func: "rho_fmt_str_spec",
          args: [word.index, constTemp(0, "spec.prec").index, widthTemp("spec.width").index, constTemp(this.plainSpecFlags(spec), "spec.flags").index],
        });
        return text;
      }
      case "char": {
        const value = this.evalToTemp(expr, "spec.value");
        if (value === undefined) return undefined;
        const word = this.newTemp(STRING_TYPE, "spec.word");
        this.emit({ k: "call", dst: word.index, func: "rho_fmt_char", args: [value.index] });
        const text = this.newTemp(STRING_TYPE, "spec.text");
        this.emit({
          k: "call",
          dst: text.index,
          func: "rho_fmt_str_spec",
          args: [word.index, constTemp(0, "spec.prec").index, widthTemp("spec.width").index, constTemp(this.plainSpecFlags(spec), "spec.flags").index],
        });
        return text;
      }
      default:
        // Rejected by the checker: evaluate for its side effects only.
        return this.evalAsText(expr, "spec.value");
    }
  }

  /** A fresh i32 temp holding a constant. */
  private i32Temp(value: number, label: string): IrLocal {
    const temp = this.newTemp(I32_TYPE, label);
    this.emit({ k: "const", dst: temp.index, wasm: "i32", value });
    return temp;
  }

  /**
   * A bytes literal `b"\xFF\x00"`: one preallocated Bytes object, then one
   * push per content byte. `Bytes.new(n)` sizes the buffer for the content
   * up front (the runtime's 8-byte starter clamp keeps the growth law), so
   * no push ever regrows. Every mention is a fresh object — a Bytes is
   * mutable and reference-counted, so unlike a string literal it can never
   * share one immortal pool copy. Each push reads the receiver through the
   * loadLocal temp shape the method sugar produces, so the RC pass's
   * borrowed-call rewrite applies exactly as it does to a written
   * `b.push(v)` chain: the object moves once, into the destination.
   */
  private lowerBytesLit(expr: BytesLitExpr, dst: IrLocal | undefined): void {
    if (dst === undefined) return;
    const obj = this.newTemp(BYTES_TYPE, "bytes.lit");
    const len = this.emitConstI32(expr.bytes.length, "bytes.litLen");
    this.emit({ k: "call", dst: obj.index, func: "rho_bytes_new_cap", args: [len.index] });
    for (const byte of expr.bytes) {
      const recv = this.readLocal(obj, "bytes.litRecv");
      if (recv === undefined) return;
      const value = this.emitConstI32(byte, "bytes.litByte");
      this.emit({ k: "call", func: "rho_bytes_push", args: [recv.index, value.index] });
    }
    this.emit({ k: "storeLocal", dst: dst.index, src: obj.index, wasm: "i32" });
  }

  /**
   * `"a${x}b"`: evaluate every piece into a temp (text pieces are static
   * immortal strings, so they cost no allocation) and join them with one
   * n-ary concat — one size pass, one allocation, one copy per piece.
   *
   * Integer, byte and char pieces skip the format-to-temp-string round trip:
   * their raw value rides the concat and is written straight into the result
   * buffer, so an interpolation of numbers allocates once, not once per
   * numeric piece. Floats and bools keep the string-piece path (the float
   * formatter needs its bignum scratch; bools are static immortal words).
   */
  private lowerInterpString(expr: InterpStringExpr, dst: IrLocal | undefined): void {
    const pieces: IrLocal[] = [];
    const pieceKinds: InterpPieceKind[] = [];
    let allStrings = true;
    for (const part of expr.parts) {
      let piece: IrLocal | undefined;
      let kind: InterpPieceKind = "str";
      if (part.kind === "text") {
        if (dst === undefined) continue;
        const entry = this.addString(part.value);
        if (entry.len === 0) continue;
        piece = this.newTemp(STRING_TYPE, "interp.text");
        this.emit({ k: "loadStaticString", dst: piece.index, dataOffset: entry.offset, len: entry.len });
      } else {
        const spec = "spec" in part ? part.spec : undefined;
        if (spec !== undefined && !Lowerer.specIsNoop(spec)) {
          // `${expr:spec}`: the spec formatters produce the piece's text, so
          // the piece rides the concat as a plain string. Without a
          // destination the expression runs for its effects only.
          if (dst === undefined) {
            this.evalExpr(part.expr, undefined);
          } else {
            piece = this.lowerSpecPiece(part.expr, spec);
          }
        } else {
          const scalarKind = this.interpScalarKind(part.expr);
          if (scalarKind !== undefined && dst !== undefined) {
            piece = this.evalToTemp(part.expr, "interp.part");
            kind = scalarKind;
          } else {
            piece = this.evalAsText(part.expr, "interp.part");
          }
        }
      }
      if (piece !== undefined) {
        pieces.push(piece);
        pieceKinds.push(kind);
        if (kind !== "str") allStrings = false;
      }
    }
    if (dst === undefined) return;
    if (pieces.length === 1) {
      // A lone string piece is the result itself. A lone scalar piece has no
      // other piece to ride along with, so format it into a string as before.
      if (allStrings) {
        this.emit({ k: "storeLocal", dst: dst.index, src: pieces[0]!.index, wasm: "i32" });
      } else {
        const text = this.newTemp(STRING_TYPE, "interp.part");
        this.emit({
          k: "call",
          dst: text.index,
          func: FORMATTER_FOR_KIND[pieceKinds[0]!],
          args: [pieces[0]!.index],
        });
        this.emit({ k: "storeLocal", dst: dst.index, src: text.index, wasm: "i32" });
      }
    } else if (pieces.length >= 2) {
      this.emit({
        k: "concatN",
        dst: dst.index,
        pieces: pieces.map((p) => p.index),
        ...(allStrings ? {} : { pieceKinds }),
      });
    }
  }

  /** The concat piece kind that formats `expr` directly, or undefined when the
   * piece keeps the string path (strings, floats, bools, non-primitives). */
  private interpScalarKind(expr: Expr): InterpPieceKind | undefined {
    const type = this.typeOf(expr);
    if (type.kind !== "prim") return undefined;
    switch (type.name) {
      case "i32":
      case "u16":
      case "i8":
      case "i16":
        // The narrow words ride the i32 piece: their canonical i32 value IS
        // their decimal (u16's is non-negative, i8/i16 carry the sign).
        return "i32";
      case "byte":
        return "byte";
      case "u32":
        return "u32";
      case "u64":
        return "u64";
      case "i64":
        return "i64";
      case "char":
        return "char";
      default:
        return undefined;
    }
  }

  /**
   * The specialized scalar-append shape: `s += "${expr}"` whose interpolation
   * carries exactly one scalar piece (char/i32/byte/i64) and no other text.
   * Returns the runtime helper that formats the scalar straight into the
   * accumulator's buffer (`rho_str_concat_char` and friends) plus the piece
   * expression, or undefined when the value keeps the generic append path —
   * the old shape formatted the scalar into a fresh one-value string first,
   * one allocation and one drop per appended character or digit. The helpers
   * consume the receiver exactly like `rho_str_concat`, so every append site's
   * RC shape is unchanged.
   */
  private scalarAppendTarget(value: Expr): { func: string; expr: Expr } | undefined {
    // A bare char expression (`s += c`) is the same scalar append with no
    // interpolation wrapper at all: the helper formats the code point
    // straight into the accumulator's buffer.
    const vt = this.typeOf(value);
    if (vt.kind === "prim" && vt.name === "char") {
      return { func: "rho_str_concat_char", expr: value };
    }
    if (value.kind !== "InterpStringExpr") return undefined;
    let scalar: { func: string; expr: Expr } | undefined;
    for (const part of (value as InterpStringExpr).parts) {
      if (part.kind === "text") {
        if (part.value.length > 0) return undefined;
      } else {
        // A spec'd piece formats through its own helpers, not the raw-scalar
        // append — unless the spec is a no-op, which keeps the fast path.
        if (part.spec !== undefined && !Lowerer.specIsNoop(part.spec)) return undefined;
        if (scalar !== undefined) return undefined;
        const kind = this.interpScalarKind(part.expr);
        if (kind === undefined) return undefined;
        const func =
          kind === "char"
            ? "rho_str_concat_char"
            : kind === "i32"
              ? "rho_str_concat_i32"
              : kind === "byte"
                ? "rho_str_concat_byte"
                : kind === "u32"
                  ? "rho_str_concat_u32"
                  : kind === "u64"
                    ? "rho_str_concat_u64"
                    : "rho_str_concat_i64";
        scalar = { func, expr: part.expr };
      }
    }
    return scalar;
  }

  private lowerBuiltinCall(expr: CallExpr, info: BuiltinCallInfo, dst: IrLocal | undefined): void {
    const evalArgs = (): IrLocal[] => {
      const out: IrLocal[] = [];
      if (info.isMethod && expr.callee.kind === "FieldExpr") {
        const recv = this.evalToTemp((expr.callee as FieldExpr).object, "recv");
        if (recv !== undefined) out.push(recv);
      }
      for (let i = 0; i < expr.args.length; i++) {
        const a = this.evalToTemp(expr.args[i]!, `barg${i}`);
        if (a !== undefined) out.push(a);
      }
      return out;
    };

    const emitCall = (
      func: string,
      args: number[],
      argConv?: (IrArgConv | undefined)[],
      resultConv?: IrArgConv,
      span?: Span,
    ): void => {
      const call: IrInstr =
        dst !== undefined && dst.wasm !== "none"
          ? { k: "call", dst: dst.index, func, args }
          : { k: "call", func, args };
      // Record per-argument conversions only when one is actually needed.
      if (argConv !== undefined && argConv.some((c) => c !== undefined)) {
        (call as Extract<IrInstr, { k: "call" }>).argConv = argConv;
      }
      if (resultConv !== undefined) {
        (call as Extract<IrInstr, { k: "call" }>).resultConv = resultConv;
      }
      // Element-access calls carry their expression span: the emitter puts it
      // in the trap record when the site's bounds check fails, so a host can
      // report file:line:col.
      if (span !== undefined) {
        (call as Extract<IrInstr, { k: "call" }>).span = span;
      }
      this.emit(call);
    };


    /**
     * Hash-table key modes: 1 = a string object (the runtime hashes and
     * compares its inline UTF-8 bytes at +20), 2 = a Bytes object (same len
     * field, but the data buffer rides a pointer at +20, so the runtime goes
     * through the indirection), 0 = any other primitive (the raw (lo, hi)
     * words). The stored slot key stays the object pointer either way, so the
     * table drops Bytes keys like any heap entry.
     */
    const keyMode = (t: RhoType | undefined): number => {
      if (t === undefined) return 0;
      if (t.kind === "prim" && t.name === "string") return 1;
      if (t.kind === "bytes") return 2;
      return 0;
    };
    const isHeapFlag = (t: RhoType | undefined): number =>
      t !== undefined && isHeap(t) ? 1 : 0;

    const keyHelpersOf = (t: RhoType | undefined): KeyHelperSet | undefined =>
      this.compositeKeyHelpers(t);
    const compositeKeyFlag = (t: RhoType | undefined): number => this.compositeKeyTableFlag(t);
    const stagedCompositeKey = (
      keyType: RhoType | undefined,
      keyTemp: IrLocal | undefined,
      label: string,
    ): { key: IrLocal; kh: KeyHelperSet } | undefined =>
      this.stageCompositeKey(keyType, keyTemp, label);
    const stagedKeyHashEq = (
      staged: { key: IrLocal; kh: KeyHelperSet },
      label: string,
    ): { h: IrLocal; eq: IrLocal } => this.stageCompositeHashEq(staged.key, staged.kh, label);
    const stagedKeyClone = (staged: { key: IrLocal; kh: KeyHelperSet }, label: string): IrLocal =>
      this.stageCompositeClone(staged.key, staged.kh, label);

    /**
     * Key arguments for the hash-table runtime, which takes every key as two
     * i32 params (lo, hi). i64 keys are split from their i64 local by the
     * emitter ("lo32"/"hi32"); every other primitive key rides the low half
     * with a zero high half.
     */
    const emitKeyArgs = (
      keyType: RhoType | undefined,
      keyLocal: IrLocal,
    ): { args: number[]; conv: (IrArgConv | undefined)[] } => {
      if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "i64") {
        return { args: [keyLocal.index, keyLocal.index], conv: ["lo32", "hi32"] };
      }
      if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "f32") {
        // An f32 key or set element rides the word-typed key slot: same 4
        // bytes, reinterpreted as i32 for the call.
        const zero = this.emitConstI32(0, "keyHi");
        return { args: [keyLocal.index, zero.index], conv: ["f32bits", undefined] };
      }
      const zero = this.emitConstI32(0, "keyHi");
      return { args: [keyLocal.index, zero.index], conv: [undefined, undefined] };
    };

    switch (info.kind) {
      case "print": {
        const name = (expr.callee as IdentExpr).name;
        const fd = this.emitConstI32(name.charAt(0) === "e" ? 2 : 1, "fd");
        const newline = this.emitConstI32(name.endsWith("ln") ? 1 : 0, "newline");
        let text: IrLocal | undefined;
        if (expr.args.length === 1) {
          const arg = expr.args[0]!;
          // Show path: the checker resolved a non-scalar argument through the
          // Show trait (a user impl or a compiler-provided default printer;
          // `dyn Show` through the vtable). The call's string goes straight
          // to rho_print, which consumes it — nothing else to drop.
          const show = this.check.showCalls.get(arg);
          if (show !== undefined) {
            if (show.kind === "fn") {
              const self = this.evalToTemp(arg, "print.self");
              if (self !== undefined) {
                text = this.newTemp(STRING_TYPE, "print.show");
                this.emit({ k: "call", dst: text.index, func: show.name, args: [self.index] });
              }
            } else {
              const self = this.evalToTemp(arg, "print.self");
              if (self !== undefined) {
                text = this.newTemp(STRING_TYPE, "print.show");
                // The box rides the env slot only (the thunk's first
                // parameter is the box itself), like a `.show()` call.
                this.emitCallIndirect(self, [], [], STRING_TYPE, text, show.methodIndex);
              }
            }
          } else {
            // Fast path: an integer, byte or char argument rides a raw word into
            // the direct print helper, which writes its digits (or its UTF-8
            // bytes) into the runtime's print scratch and reaches the host
            // through one fd_write — no heap string, no formatter call, no drop.
            // Floats and bools keep the text path: the float formatter needs its
            // bignum scratch, and a bool prints a static immortal word.
            const direct = printDirectHelper(this.typeOf(arg));
            if (direct !== undefined) {
              const value = this.evalToTemp(arg, "print.value");
              if (value !== undefined) {
                emitCall(direct, [fd.index, value.index, newline.index]);
                return;
              }
            }
            text = this.evalAsText(arg, "print");
          }
        }
        if (text === undefined) text = this.emitConstI32(0, "noText");
        emitCall("rho_print", [fd.index, text.index, newline.index]);
        return;
      }
      case "read_line": {
        // The runtime helper returns a fresh string; at statement position the
        // emitter drops the value the callee left behind.
        emitCall("rho_read_line", []);
        return;
      }
      case "assert":
      case "debug_assert":
      case "unreachable": {
        // debug_assert compiles to nothing in a build without EmitOptions
        // debug: the condition was type-checked but is deliberately not
        // evaluated (it must be side-effect-free — see the checker's message
        // law). assert and unreachable check in every build.
        if (info.kind === "debug_assert" && !this.debugEnabled) return;
        if (info.msgTemplate === true) {
          // A template message: the pieces format at trap time. The static
          // parts ride the pool (lowerInterpString loads them as immortals);
          // the values are evaluated lazily — only on the failure path — and
          // formatted exactly the way an ordinary `"${...}"` would print
          // them, then joined into one heap string. `__rho_assert_template`
          // fills the same record shape the pool path does (msgPtr at the
          // string's data, msgLen from its header) and traps; the object is
          // abandoned by the trap the way every trap abandons its frame.
          const template = expr.args[info.kind === "unreachable" ? 0 : 1]! as InterpStringExpr;
          const cond =
            info.kind === "unreachable" ? undefined : this.evalToTemp(expr.args[0]!, "assert.cond");
          if (info.kind !== "unreachable" && cond === undefined) return;
          const formatInstrs: IrInstr[] = [];
          this.intoList(formatInstrs, () => {
            const msg = this.newTemp(STRING_TYPE, "assert.msg");
            this.lowerInterpString(template, msg);
            const offset = this.emitConstI32(expr.span.start, "assert.offset");
            this.emit({ k: "call", func: "__rho_assert_template", args: [msg.index, offset.index] });
          });
          if (cond === undefined) {
            // unreachable(template): the trap is unconditional; fill the
            // expected value slot with a dead zero exactly like the pool path.
            for (const instr of formatInstrs) this.emit(instr);
            if (dst !== undefined && dst.wasm !== "none") {
              this.emit({ k: "const", dst: dst.index, wasm: dst.wasm as WasmVal, value: 0 });
            }
            return;
          }
          this.emit({ k: "if", cond: cond.index, then: [], else: formatInstrs });
          return;
        }
        // The message's bytes live in the static string pool forever
        // (immortal literals), so the trap record can carry the data
        // address and byte length for the host to read after the trap —
        // no allocation, nothing to free, nothing to evaluate at trap time.
        const entry = this.addString(info.msg!);
        const cond =
          info.kind === "unreachable" ? undefined : this.evalToTemp(expr.args[0]!, "assert.cond");
        if (info.kind !== "unreachable" && cond === undefined) return;
        const trap = (): Extract<IrInstr, { k: "call" }> => {
          const kind = this.emitConstI32(TRAP_KIND_ASSERT, "assert.kind");
          const zeroIndex = this.emitConstI32(0, "assert.zeroIndex");
          const zeroLength = this.emitConstI32(0, "assert.zeroLength");
          const offset = this.emitConstI32(expr.span.start, "assert.offset");
          const msgPtr = this.emitConstI32(
            STRING_POOL_BASE + entry.offset + STATIC_STRING_DATA_OFFSET,
            "assert.msgPtr",
          );
          const msgLen = this.emitConstI32(entry.len, "assert.msgLen");
          return {
            k: "call",
            func: "__rho_trap",
            args: [kind.index, zeroIndex.index, zeroLength.index, offset.index, msgPtr.index, msgLen.index],
          };
        };
        if (cond === undefined) {
          // unreachable(msg): the trap is unconditional. The call never
          // returns, but the code after it must still be well-formed — fill
          // the expected value slot with a dead zero (a heap local's null is
          // the same zero, and a unit slot needs nothing).
          this.emit(trap());
          if (dst !== undefined && dst.wasm !== "none") {
            this.emit({ k: "const", dst: dst.index, wasm: dst.wasm as WasmVal, value: 0 });
          }
          return;
        }
        // assert(cond, msg): cond false takes the trap path. The condition's
        // temp is consumed by the branch exactly like any `if`.
        this.emit({ k: "if", cond: cond.index, then: [], else: [trap()] });
        return;
      }
      case "weak_new": {
        const args = evalArgs();
        emitCall("rho_weak_new", args.map((a) => a.index));
        return;
      }
      case "weak_upgrade": {
        const args = evalArgs();
        const opt = info.optionType!;
        const typeId = this.emitConstI32(opt.def.typeId, "optTypeId");
        const size = this.emitConstI32(opt.def.size, "optSize");
        emitCall("rho_weak_upgrade", [...args.map((a) => a.index), typeId.index, size.index]);
        return;
      }
      case "str_len": {
        const args = evalArgs();
        emitCall("rho_str_len", args.map((a) => a.index));
        return;
      }
      case "str_chars": {
        // The runtime decodes the UTF-8 bytes into a fresh word-slot
        // Array[char] (each invalid byte yields U+FFFD) and consumes the
        // receiver, exactly like the snapshot helpers. The chars are scalars,
        // so the array needs only its type tag.
        const args = evalArgs();
        const tag = this.emitConstI32(ARRAY_TYPE_TAG, "charsTag");
        emitCall("rho_str_chars", [args[0]!.index, tag.index]);
        return;
      }
      case "str_char_at": {
        // The runtime walks CHARACTER indexes (the positions chars() yields);
        // a negative or past-the-end index builds the None variant. An
        // INLINE Option[char] answers the flat (tag, cp) pair into the
        // destination group's own locals — no allocation, no object args.
        const args = evalArgs();
        const opt = info.optionType!;
        if (opt.def.inline === true) {
          emitCall("rho_str_char_at_o", [args[0]!.index, args[1]!.index]);
          return;
        }
        const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
        const optSize = this.emitConstI32(opt.def.size, "optSize");
        emitCall("rho_str_char_at", [args[0]!.index, args[1]!.index, optTypeId.index, optSize.index]);
        return;
      }
      case "str_chars_count": {
        const args = evalArgs();
        emitCall("rho_str_chars_count", args.map((a) => a.index));
        return;
      }
      // string.from_bytes / string.from_bytes_lossy: one runtime decoder,
      // strict chosen by optionType's presence (the checker's convention).
      // The strict form carries the Option[string] type id and size for the
      // Some/None build; the lossy form passes zeros the helper never reads.
      case "str_from_bytes": {
        const args = evalArgs();
        const strictArg = this.emitConstI32(info.optionType !== undefined ? 1 : 0, "fromBytesStrict");
        const optTypeId = this.emitConstI32(info.optionType?.def.typeId ?? 0, "optTypeId");
        const optSize = this.emitConstI32(info.optionType?.def.size ?? 0, "optSize");
        emitCall("rho_str_from_bytes", [args[0]!.index, strictArg.index, optTypeId.index, optSize.index]);
        return;
      }
      // s.intoBytes(): the bytes move into a fresh Bytes buffer, the string
      // is consumed.
      case "str_into_bytes": {
        const args = evalArgs();
        emitCall("rho_str_into_bytes", [args[0]!.index]);
        return;
      }
      case "array_new": {
        const elem = info.typeArgs?.[0];
        // Array[byte] is byte-packed: its own tag tells the disposal walk the
        // element buffer is cap bytes, not cap words.
        const tag = this.emitConstI32(
          isHeapFlag(elem) ? ARRAY_HEAP_TYPE_TAG : elem !== undefined && isByteType(elem) ? ARRAY_BYTE_TYPE_TAG : ARRAY_TYPE_TAG,
          "arrTag",
        );
        emitCall(`rho_array_new${arrayElemSuffix(elem)}`, [tag.index]);
        return;
      }
      case "array_new_cap": {
        // Array.new(n): the preallocating constructor — a fresh, EMPTY array
        // (rho has no default value for a generic T) with the buffer sized
        // for `n` appends before the next growth, the rho_bytes_new_cap law
        // at the array's 4-slot starter and slot stride.
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const tag = this.emitConstI32(
          isHeapFlag(elem) ? ARRAY_HEAP_TYPE_TAG : elem !== undefined && isByteType(elem) ? ARRAY_BYTE_TYPE_TAG : ARRAY_TYPE_TAG,
          "arrTag",
        );
        emitCall(`rho_array_new_cap${arrayElemSuffix(elem)}`, [tag.index, args[0]!.index]);
        return;
      }
      case "array_new_fill": {
        // Array.new(count, fill): the value evaluates ONCE (written order —
        // the count first) and every slot holds it. The helper is the
        // bulk-fill object law with one full-slot store loop; a heap-typed
        // fill (string/enum/tuple slots sharing one object) rides the `_h`
        // twin, which turns the caller's one transferred reference into one
        // per slot. A negative count is a LENGTH, not the one-argument
        // form's capacity hint: the guard traps with the located record
        // before the fill evaluates. Scalar fills need no mut on anything —
        // the checker refused every mutable-reference fill already.
        const elem = info.typeArgs?.[0];
        const count = this.evalToTemp(expr.args[0]!, "fill.count");
        if (count === undefined) return;
        this.emitNegativeCountGuard(count, expr.span);
        const value = this.evalToTemp(expr.args[1]!, "fill.value");
        const tag = this.emitConstI32(
          isHeapFlag(elem) ? ARRAY_HEAP_TYPE_TAG : elem !== undefined && isByteType(elem) ? ARRAY_BYTE_TYPE_TAG : ARRAY_TYPE_TAG,
          "arrTag",
        );
        const heapFill = elem !== undefined && isHeap(elem);
        const zero = value !== undefined ? value.index : this.emitZeroOf("i32", "fill.zero").index;
        if (elem !== undefined && groupArrayLayout(elem) !== undefined) {
          // The group fill: (tag, members..., n) — one allocation, every slot
          // painted member-wise. The value's members ride the call flattened.
          emitCall(
            `rho_array_fill_val${arrayElemSuffix(elem)}`,
            [tag.index, zero, count.index],
          );
          return;
        }
        emitCall(
          heapFill ? "rho_array_fill_val_h" : `rho_array_fill_val${arrayElemSuffix(elem)}`,
          [tag.index, zero, count.index],
          [undefined, this.f32ArgConv(elem), undefined],
        );
        return;
      }
      case "array_new_tabulate": {
        // Array.new(count, fn(i) => …): the closure (evaluated once — it is
        // one object) allocates into a `count`-sized EMPTY array, then the
        // counting loop appends one call result per index, so each slot is a
        // fresh value and no slot aliases another. The shape is the array
        // literal's own (allocate empty, then one append per element through
        // the receiver's read), so rc-insert's borrowed-call rewrite sees
        // the identical pair per iteration; the preallocated cap (the
        // count, floored at the 4-slot starter) means the pushes never
        // grow — one object, one data buffer, the loop's own per-slot
        // allocation aside. The negative-count guard runs before anything.
        const elem = info.typeArgs?.[0];
        const arrType = { kind: "array", elem: elem ?? I32_TYPE } as RhoType;
        const count = this.evalToTemp(expr.args[0]!, "tab.count");
        if (count === undefined) {
          this.evalExpr(expr.args[1]!, undefined);
          return;
        }
        this.emitNegativeCountGuard(count, expr.span);
        const closure = this.evalToTemp(expr.args[1]!, "tab.fn");
        if (closure === undefined || dst === undefined || dst.wasm === "none") {
          return;
        }
        const tag = this.emitConstI32(
          isHeapFlag(elem) ? ARRAY_HEAP_TYPE_TAG : elem !== undefined && isByteType(elem) ? ARRAY_BYTE_TYPE_TAG : ARRAY_TYPE_TAG,
          "arrTag",
        );
        emitCall(`rho_array_new_cap${arrayElemSuffix(elem)}`, [tag.index, count.index]);
        const counter = this.newTemp(I32_TYPE, "tab.i");
        const zero = this.emitConstI32(0, "tab.zero");
        this.emit({ k: "storeLocal", dst: counter.index, src: zero.index, wasm: "i32" });
        const condInstrs: IrInstr[] = [];
        const condTemp = this.newTemp(BOOL_TYPE, "tab.cond");
        this.intoList(condInstrs, () => {
          const left = this.newTemp(I32_TYPE, "tab.left");
          this.emit({ k: "loadLocal", dst: left.index, src: counter.index, wasm: "i32" });
          const right = this.newTemp(I32_TYPE, "tab.right");
          this.emit({ k: "loadLocal", dst: right.index, src: count.index, wasm: "i32" });
          this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: left.index, rhs: right.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          // The receiver read rides the array literal's own shape
          // (loadLocal feeding a collection builtin), and the closure reads
          // through a fresh per-iteration temp the same way a plain `f(i)`
          // call in a loop does — rc-insert dup's the heap local per read
          // and the indirect call consumes the temp, never the closure's
          // own slot.
          const recv = this.newTemp(arrType, "tab.recv");
          this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(arrType) as WasmVal });
          const env = this.newTemp(this.typeOf(expr.args[1]!), "tab.env");
          this.emit({ k: "loadLocal", dst: env.index, src: closure.index, wasm: "i32" });
          const item = this.newTemp(elem ?? I32_TYPE, "tab.item");
          this.emitCallIndirect(env, [counter.index], [I32_TYPE], elem ?? I32_TYPE, item);
          this.emitLiteralCall(
            undefined,
            `rho_array_push${arrayElemSuffix(elem)}`,
            [recv.index, item.index],
            [undefined, this.f32ArgConv(elem)],
          );
          const step = this.newTemp(I32_TYPE, "tab.step");
          const one = this.emitConstI32(1, "tab.one");
          this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: counter.index, rhs: one.index });
          this.emit({ k: "storeLocal", dst: counter.index, src: step.index, wasm: "i32" });
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        return;
      }
      case "array_push": {
        const args = evalArgs();
        emitCall(
          `rho_array_push${arrayElemSuffix(info.typeArgs?.[0])}`,
          args.map((a) => a.index),
          [undefined, this.f32ArgConv(info.typeArgs?.[0])],
        );
        return;
      }
      case "array_pop": {
        const args = evalArgs();
        emitCall(
          `rho_array_pop${arrayElemSuffix(info.typeArgs?.[0])}`,
          args.map((a) => a.index),
          undefined,
          this.f32ResultConv(info.typeArgs?.[0]),
          expr.span,
        );
        return;
      }
      case "array_get": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const heapFlag = this.emitConstI32(isHeapFlag(elem), "elemHeap");
        emitCall(
          `rho_array_get${arrayElemSuffix(elem)}`,
          [...args.map((a) => a.index), heapFlag.index],
          undefined,
          this.f32ResultConv(elem),
          expr.span,
        );
        return;
      }
      case "array_get_unchecked": {
        // Explicit escape hatch: identical lowering to `get`, but the emitted
        // access performs no bounds check — out-of-range is undefined. The
        // width suffix keeps its usual place before `_unchecked` (and before
        // the `_b` rc-insert adds).
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const heapFlag = this.emitConstI32(isHeapFlag(elem), "elemHeap");
        emitCall(
          `rho_array_get${arrayElemSuffix(elem)}_unchecked`,
          [...args.map((a) => a.index), heapFlag.index],
          undefined,
          this.f32ResultConv(elem),
          expr.span,
        );
        return;
      }
      case "array_set": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const heapFlag = this.emitConstI32(isHeapFlag(elem), "elemHeap");
        emitCall(
          `rho_array_set${arrayElemSuffix(elem)}`,
          [...args.map((a) => a.index), heapFlag.index],
          [undefined, undefined, this.f32ArgConv(elem)],
          undefined,
          expr.span,
        );
        return;
      }
      case "array_set_unchecked": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const heapFlag = this.emitConstI32(isHeapFlag(elem), "elemHeap");
        emitCall(
          `rho_array_set${arrayElemSuffix(elem)}_unchecked`,
          [...args.map((a) => a.index), heapFlag.index],
          [undefined, undefined, this.f32ArgConv(elem)],
          undefined,
          expr.span,
        );
        return;
      }
      case "fixarr_toArray": {
        // `arr.toArray()`: the explicit, copying escape hatch to a heap
        // `Array[T]` — exactly ONE allocation (`rho_array_new`), then N
        // `push`es in element order. The shape is the heap ARRAY LITERAL's
        // own (allocate empty, then one append per element): rc-insert's
        // borrowed-call rewrite recognizes that shape (`loadLocal` feeding a
        // collection builtin), len grows 0..N inside the preallocated
        // starter, and the appends cannot grow the array a second time —
        // the element is a scalar (value-struct elements are refused at the
        // checker), so N elements always fit the growth law the literal
        // rides. Every element reads member-wise out of the receiver's
        // group; the result array is owned by the destination like any heap
        // value.
        const recvType = expr.callee.kind === "FieldExpr" ? this.typeOf((expr.callee as FieldExpr).object) : ({ kind: "error" } as RhoType);
        const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
        const argLocals = evalArgs();
        const recv = argLocals[0];
        if (dst === undefined || dst.wasm === "none" || recv === undefined) {
          if (recv === undefined && !isFixArray(recvType)) return;
          // receiverless or discarded: nothing left to emit
          return;
        }
        const recvFix = isFixArray(recvType) ? recvType : undefined;
        if (recvFix === undefined) return;
        const fa = recvFix.def.fixArray;
        const recvDef = recvFix.def;
        // The destination array: fresh and empty, elements appended below.
        // The element is non-heap (the eligibility law), so the tag is the
        // plain scalar array tag (the byte-packed one for `byte`).
        const tag = this.emitConstI32(isByteType(elem) ? ARRAY_BYTE_TYPE_TAG : ARRAY_TYPE_TAG, "toArrayTag");
        this.emitLiteralCall(dst, `rho_array_new${arrayElemSuffix(elem)}`, [tag.index]);
        // The per-push receiver rides the RESULT ARRAY's type — never the
        // receiver's own. A fixed array is an inline GROUP, and a group-typed
        // temp fed the heap array's reference would put the RC dup's tee on
        // the group's first member slot (an f32/i32 word), an invalid module.
        // The array type is the heap pointer the pushes read.
        const arrType: RhoType = { kind: "array", elem };
        const all = valueStructMembers(recvDef);
        for (let i = 0; i < fa.n; i++) {
          const span = valueStructFieldSpan(recvDef, String(i));
          if (span === undefined || span.count === 0) continue; // zero-width element
          const piece = this.newTemp(elem, `toArray.${i}`);
          for (let k = 0; k < span.count; k++) {
            const m = all[span.start + k]!;
            this.emit({
              k: "groupGet",
              dst: piece.index,
              src: recv.index,
              member: span.start + k,
              wasm: m.wasm,
              ...(span.count > 1 ? { dstMember: k } : {}),
            });
          }
          // The receiver read rides the same loadLocal shape an `a.push(v)`
          // call produces (see lowerArrayLit) so rc-insert folds the appends
          // the same way it folds a literal's.
          const recvArg = this.newTemp(arrType, "toArrayRecv");
          this.emit({ k: "loadLocal", dst: recvArg.index, src: dst.index, wasm: wasmOf(arrType) as WasmVal });
          this.emitLiteralCall(
            undefined,
            `rho_array_push${arrayElemSuffix(elem)}`,
            [recvArg.index, piece.index],
            [undefined, this.f32ArgConv(elem)],
          );
        }
        return;
      }
      case "array_len": {
        const args = evalArgs();
        emitCall("rho_array_len", args.map((a) => a.index));
        return;
      }
      // `a.insert(at, v)`: push first (the growth law, at most one
      // allocation, both spellings' element law), then slide the tail up one
      // slot back-to-front, then write the value into `at`. The final store
      // carries the bounds law: an index outside 0..len traps with the
      // element access record (kind 1, the staged site) — `at == len`
      // appends without entering the slide; the record's length word is the
      // post-push length the failed store saw. A discarded receiver still
      // mutates: the work is in the calls, not the result.
      case "array_insert": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const at = args[1]!;
        const v = args[2]!;
        // push(a, dup v): the value's first copy rides the append.
        const pushRecv = this.newTemp(a.type, "insertRecv");
        this.emit({ k: "loadLocal", dst: pushRecv.index, src: a.index, wasm: "i32" });
        const pushVal = this.newTemp(elem ?? BOOL_TYPE, "insertPushVal");
        if (pushVal.wasm !== "none") {
          this.emit({ k: "loadLocal", dst: pushVal.index, src: v.index, wasm: wasmOf(elem ?? BOOL_TYPE) as WasmVal });
        }
        emitCall(
          `rho_array_push${arrayElemSuffix(elem)}`,
          [pushRecv.index, pushVal.index],
          [undefined, this.f32ArgConv(elem)],
        );
        // The new length, read once; the slide cursor runs from len-1 down
        // to at+1 moving each element up one slot.
        const len = this.newTemp(I32_TYPE, "insertLen");
        const lenArg = this.newTemp(a.type, "insertLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        const one = this.emitConstI32(1, "insertOne");
        const cursor = this.newTemp(I32_TYPE, "insertI");
        this.emit({ k: "binop", dst: cursor.index, op: "sub", wasm: "i32", lhs: len.index, rhs: one.index });
        const condTemp = this.newTemp(BOOL_TYPE, "insertCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const l = this.newTemp(I32_TYPE, "insertCmpL");
          this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
          this.emit({ k: "binop", dst: condTemp.index, op: "gt", wasm: "i32", lhs: l.index, rhs: at.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          // a[i] = a[i - 1]
          const prevIdx = this.newTemp(I32_TYPE, "insertPrev");
          this.emit({ k: "binop", dst: prevIdx.index, op: "sub", wasm: "i32", lhs: cursor.index, rhs: one.index });
          const moved = this.emitMethodElemRead(a, prevIdx, elem, "insertMove");
          this.emitMethodElemWrite(a, cursor, moved, elem, "insertStore");
          const next = this.newTemp(I32_TYPE, "insertNext");
          this.emit({ k: "binop", dst: next.index, op: "sub", wasm: "i32", lhs: cursor.index, rhs: one.index });
          this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        // a[at] = dup v
        const storeVal = this.newTemp(elem ?? BOOL_TYPE, "insertStoreVal");
        if (storeVal.wasm !== "none") {
          this.emit({ k: "loadLocal", dst: storeVal.index, src: v.index, wasm: wasmOf(elem ?? BOOL_TYPE) as WasmVal });
        }
        this.emitMethodElemWrite(a, at, storeVal, elem, "insertPlace");
        return;
      }
      // `a.removeAt(at) -> T`: the element comes out first (`get` — the OOB
      // law lives here: any index outside 0..len-1 traps with the element
      // access record, empty array included), the tail slides down one slot,
      // and the final pop retires the duplicated last slot — its returned
      // element is discarded, which drops it (a heap tail dies, its surviving
      // copy keeps the array's own reference). pop's own empty law is this
      // shape at `at == len-1`; the record spells the index the call named.
      case "array_remove_at": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const at = args[1]!;
        const out = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(elem ?? BOOL_TYPE, "removeOut");
        const taken = this.emitMethodElemRead(a, at, elem, "removeTake");
        if (taken !== undefined) {
          this.emit({ k: "storeLocal", dst: out.index, src: taken.index, wasm: wasmOf(elem ?? BOOL_TYPE) as WasmVal });
        }
        // Slide a[i] = a[i+1] for i in at..len-2.
        const len = this.newTemp(I32_TYPE, "removeLen");
        const lenArg = this.newTemp(a.type, "removeLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        const one = this.emitConstI32(1, "removeOne");
        const bound = this.newTemp(I32_TYPE, "removeBound");
        this.emit({ k: "binop", dst: bound.index, op: "sub", wasm: "i32", lhs: len.index, rhs: one.index });
        const cursor = this.newTemp(I32_TYPE, "removeI");
        this.emit({ k: "loadLocal", dst: cursor.index, src: at.index, wasm: "i32" });
        const condTemp = this.newTemp(BOOL_TYPE, "removeCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const l = this.newTemp(I32_TYPE, "removeCmpL");
          this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
          const r = this.newTemp(I32_TYPE, "removeCmpR");
          this.emit({ k: "loadLocal", dst: r.index, src: bound.index, wasm: "i32" });
          this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          const nextIdx = this.newTemp(I32_TYPE, "removeNextIdx");
          this.emit({ k: "binop", dst: nextIdx.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
          const moved = this.emitMethodElemRead(a, nextIdx, elem, "removeMove");
          this.emitMethodElemWrite(a, cursor, moved, elem, "removeStore");
          const step = this.newTemp(I32_TYPE, "removeStep");
          this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
          this.emit({ k: "storeLocal", dst: cursor.index, src: step.index, wasm: "i32" });
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        // The duplicated tail slot comes off; its element is discarded into
        // a scratch the RC pass drops (a destination-less call would strand
        // the returned heap element — a discarded rho statement lowers via
        // evalToTemp, and this internal pop follows that law). The scratch
        // cannot be the method's own result local: it already holds the
        // taken element.
        const popRecv = this.newTemp(a.type, "removePopRecv");
        this.emit({ k: "loadLocal", dst: popRecv.index, src: a.index, wasm: "i32" });
        const popped = this.newTemp(elem ?? BOOL_TYPE, "removePopDiscard");
        const popCall: IrInstr =
          popped.wasm !== "none"
            ? {
                k: "call",
                dst: popped.index,
                func: `rho_array_pop${arrayElemSuffix(elem)}`,
                args: [popRecv.index],
                resultConv: this.f32ResultConv(elem),
                span: expr.span,
              }
            : { k: "call", func: `rho_array_pop${arrayElemSuffix(elem)}`, args: [popRecv.index], span: expr.span };
        this.emit(popCall);
        return;
      }
      // `a.contains(v) -> bool`: one linear walk, the equality walk's own
      // per-element compare (`emitElemEqCompare`), stopping at the first
      // hit. The searched value arrives as one owned temp; every iteration
      // compares a fresh copy of it (the loadLocal-feeding-a-call idiom the
      // RC pass dups).
      case "array_contains": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const v = args[1]!;
        const result = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(BOOL_TYPE, "containsRes");
        this.emitSearchLoop(a, v, elem, result, "containsHit", true);
        return;
      }
      // `a.indexOf(v) -> i32`: the same walk carrying the cursor — -1 when
      // nothing hit, the first matching index otherwise.
      case "array_indexOf": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const v = args[1]!;
        const result = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(I32_TYPE, "indexOfRes");
        this.emitSearchLoop(a, v, elem, result, "indexOfHit", false);
        return;
      }
      // `a.first()` / `a.last() -> Option[T]`: None for an empty array,
      // Some(element) otherwise — the element read with the ordinary get
      // law (last reads len-1). The destination pre-declares (the lowerTry
      // law): a heap Option written only on the Some arm would otherwise be
      // homed to that arm's frame and dropped before the caller reads it.
      case "array_first":
      case "array_last": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const opt = info.optionType!;
        const isLast = info.kind === "array_last";
        if (dst === undefined || dst.wasm === "none") {
          // Discarded answer: the read is pure; nothing to emit beyond the
          // already-evaluated temps (the RC pass releases them).
          return;
        }
        this.emit({ k: "declareLocal", local: dst.index });
        const len = this.newTemp(I32_TYPE, "endLen");
        const lenArg = this.newTemp(a.type, "endLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        const zero = this.emitConstI32(0, "endZero");
        const isEmpty = this.newTemp(BOOL_TYPE, "endIsEmpty");
        this.emit({ k: "binop", dst: isEmpty.index, op: "eq", wasm: "i32", lhs: len.index, rhs: zero.index });
        const thenList: IrInstr[] = [];
        this.intoList(thenList, () => {
          // Both arms build through emitAllocEnum, so an INLINE Option
          // assembles its group and a boxed one allocates — one construction
          // law for both layouts.
          this.emitAllocEnum({ def: opt.def, variantIndex: 1, payloadTypes: [] }, dst, []);
        });
        const elseList: IrInstr[] = [];
        this.intoList(elseList, () => {
          // The index: 0 for first, len-1 for last.
          let idx: IrLocal;
          if (isLast) {
            const one = this.emitConstI32(1, "endOne");
            idx = this.newTemp(I32_TYPE, "endIdx");
            this.emit({ k: "binop", dst: idx.index, op: "sub", wasm: "i32", lhs: len.index, rhs: one.index });
          } else {
            idx = this.emitConstI32(0, "endIdx");
          }
          const elemLocal = this.emitMethodElemRead(a, idx, elem, "endElem");
          this.emitAllocEnum(
            { def: opt.def, variantIndex: 0, payloadTypes: [opt.def.variants[0]!.slots[0]!.type] },
            dst,
            elemLocal !== undefined ? [elemLocal] : [],
          );
        });
        this.emit({ k: "if", cond: isEmpty.index, then: thenList, else: elseList });
        return;
      }
      // `a.clear()`: pop until empty — every element comes out through the
      // pop law (a heap element's returned copy is discarded, which drops
      // it; the array's own slot refs go with it), leaving len 0 with the
      // capacity kept.
      case "array_clear": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const zero = this.emitConstI32(0, "clearZero");
        const condTemp = this.newTemp(BOOL_TYPE, "clearCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const lenArg = this.newTemp(a.type, "clearLenArg");
          this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
          const len = this.newTemp(I32_TYPE, "clearLen");
          this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
          this.emit({ k: "binop", dst: condTemp.index, op: "gt", wasm: "i32", lhs: len.index, rhs: zero.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          const popRecv = this.newTemp(a.type, "clearPopRecv");
          this.emit({ k: "loadLocal", dst: popRecv.index, src: a.index, wasm: "i32" });
          // Each popped element lands in a per-iteration scratch the RC pass
          // drops when the iteration ends (a destination-less call would
          // strand a heap element).
          const popped = this.newTemp(elem ?? BOOL_TYPE, "clearPopDiscard");
          const popCall: IrInstr =
            popped.wasm !== "none"
              ? {
                  k: "call",
                  dst: popped.index,
                  func: `rho_array_pop${arrayElemSuffix(elem)}`,
                  args: [popRecv.index],
                  resultConv: this.f32ResultConv(elem),
                  span: expr.span,
                }
              : { k: "call", func: `rho_array_pop${arrayElemSuffix(elem)}`, args: [popRecv.index], span: expr.span };
          this.emit(popCall);
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        return;
      }
      // `a.truncate(n)`: keep the first n elements, drop the rest — n
      // clamped into 0..len (the std clamp law: fill/retain/slice), so the
      // call never traps and never grows. The pops ride pop's own law, so a
      // heap tail dies element-wise exactly as clear's does.
      case "array_truncate": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const n = args[1]!;
        const zero = this.emitConstI32(0, "truncZero");
        const lenArg = this.newTemp(a.type, "truncLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        const len = this.newTemp(I32_TYPE, "truncLen");
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        // keep = n < 0 ? 0 : (n > len ? len : n)
        const keep = this.newTemp(I32_TYPE, "truncKeep");
        const negCond = this.newTemp(BOOL_TYPE, "truncNeg");
        this.emit({ k: "binop", dst: negCond.index, op: "lt", wasm: "i32", lhs: n.index, rhs: zero.index });
        const overCond = this.newTemp(BOOL_TYPE, "truncOver");
        this.emit({ k: "binop", dst: overCond.index, op: "gt", wasm: "i32", lhs: n.index, rhs: len.index });
        const keepThen: IrInstr[] = [];
        this.intoList(keepThen, () => this.emit({ k: "loadLocal", dst: keep.index, src: zero.index, wasm: "i32" }));
        const keepElse: IrInstr[] = [];
        this.intoList(keepElse, () => {
          const keepInner: IrInstr[] = [];
          this.intoList(keepInner, () => this.emit({ k: "loadLocal", dst: keep.index, src: len.index, wasm: "i32" }));
          const keepInnerElse: IrInstr[] = [];
          this.intoList(keepInnerElse, () => this.emit({ k: "loadLocal", dst: keep.index, src: n.index, wasm: "i32" }));
          this.emit({ k: "if", cond: overCond.index, then: keepInner, else: keepInnerElse });
        });
        this.emit({ k: "if", cond: negCond.index, then: keepThen, else: keepElse });
        const condTemp = this.newTemp(BOOL_TYPE, "truncCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const lenNowArg = this.newTemp(a.type, "truncLenNowArg");
          this.emit({ k: "loadLocal", dst: lenNowArg.index, src: a.index, wasm: "i32" });
          const lenNow = this.newTemp(I32_TYPE, "truncLenNow");
          this.emit({ k: "call", dst: lenNow.index, func: "rho_array_len", args: [lenNowArg.index] });
          this.emit({ k: "binop", dst: condTemp.index, op: "gt", wasm: "i32", lhs: lenNow.index, rhs: keep.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          const popRecv = this.newTemp(a.type, "truncPopRecv");
          this.emit({ k: "loadLocal", dst: popRecv.index, src: a.index, wasm: "i32" });
          // Per-iteration scratch, dropped by the RC pass like clear's.
          const popped = this.newTemp(elem ?? BOOL_TYPE, "truncPopDiscard");
          const popCall: IrInstr =
            popped.wasm !== "none"
              ? {
                  k: "call",
                  dst: popped.index,
                  func: `rho_array_pop${arrayElemSuffix(elem)}`,
                  args: [popRecv.index],
                  resultConv: this.f32ResultConv(elem),
                  span: expr.span,
                }
              : { k: "call", func: `rho_array_pop${arrayElemSuffix(elem)}`, args: [popRecv.index], span: expr.span };
          this.emit(popCall);
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        return;
      }
      case "slice_len": {
        // The slice's own length: its third word, a plain group read — no
        // runtime call, no RC traffic.
        const args = evalArgs();
        const recv = args[0]!;
        if (dst !== undefined && dst.wasm !== "none") {
          this.emit({ k: "groupGet", dst: dst.index, src: recv.index, member: 2, wasm: "i32" });
        }
        return;
      }
      case "slice_get_unchecked": {
        // The explicit hatch: no view check — the owner array's header stays
        // the truth about the region (documented contract). The borrowed
        // receiver leaves the view's words and the owner's refcount alone.
        const args = evalArgs();
        const recv = args[0]!;
        const idx = args[1]!;
        const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
        const { owner, addr } = this.emitSliceAccessParts(recv, idx, expr.span, false);
        if (isByteType(elem)) {
          emitCall("rho_bytes_get_unchecked", [owner.index, addr.index], undefined, undefined, expr.span);
        } else {
          const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
          emitCall(
            `rho_array_get${arrayElemSuffix(elem)}_unchecked`,
            [owner.index, addr.index, heapFlag.index],
            undefined,
            this.f32ResultConv(elem),
            expr.span,
          );
        }
        return;
      }
      case "slice_set_unchecked": {
        const args = evalArgs();
        const recv = args[0]!;
        const idx = args[1]!;
        const value = args[2]!;
        const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
        const { owner, addr } = this.emitSliceAccessParts(recv, idx, expr.span, false);
        if (isByteType(elem)) {
          emitCall("rho_bytes_set_unchecked", [owner.index, addr.index, value.index], undefined, undefined, expr.span);
        } else {
          const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
          emitCall(
            `rho_array_set${arrayElemSuffix(elem)}_unchecked`,
            [owner.index, addr.index, value.index, heapFlag.index],
            [undefined, undefined, this.f32ArgConv(elem)],
            undefined,
            expr.span,
          );
        }
        return;
      }
      case "bytes_new": {
        emitCall("rho_bytes_new", []);
        return;
      }
      case "bytes_new_cap": {
        // Bytes.new(n): the preallocating constructor — len 0, capacity at
        // least n (the runtime clamps to the same 8-byte starter the plain
        // form uses, so the growth law and the free-list behavior are the
        // plain form's own).
        const args = evalArgs();
        emitCall("rho_bytes_new_cap", [args[0]!.index]);
        return;
      }
      case "bytes_new_fill": {
        // Bytes.new(count, fill): a length-`count` buffer whose every byte
        // is `fill` — the bulk-fill helper's one `memory.fill` over the
        // exact allocation. A negative count is a LENGTH (not the one-arg
        // form's capacity hint): the guard traps with the located record
        // before the fill evaluates. Written-order evaluation, count first.
        const count = this.evalToTemp(expr.args[0]!, "bfill.count");
        if (count === undefined) return;
        this.emitNegativeCountGuard(count, expr.span);
        const value = this.evalToTemp(expr.args[1]!, "bfill.value");
        emitCall("__rho_bytes_fill_new", [value?.index ?? this.emitZeroOf("i32", "bfill.zero").index, count.index]);
        return;
      }
      case "bytes_push": {
        const args = evalArgs();
        emitCall("rho_bytes_push", args.map((a) => a.index));
        return;
      }
      case "bytes_get": {
        const args = evalArgs();
        emitCall("rho_bytes_get", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_get_unchecked": {
        const args = evalArgs();
        emitCall("rho_bytes_get_unchecked", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_set": {
        const args = evalArgs();
        emitCall("rho_bytes_set", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_set_unchecked": {
        // Explicit escape hatch: identical lowering to `set`, but the emitted
        // store performs no bounds check — out-of-range is undefined. The
        // `_b` suffix rc-insert adds keeps its usual place after `_unchecked`.
        const args = evalArgs();
        emitCall("rho_bytes_set_unchecked", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_len": {
        const args = evalArgs();
        emitCall("rho_bytes_len", args.map((a) => a.index));
        return;
      }
      case "map_new": {
        const kHeap = compositeKeyFlag(info.typeArgs?.[0]);
        const vHeap = isHeapFlag(info.typeArgs?.[1]);
        const tagVal =
          kHeap && vHeap
            ? MAP_KVHEAP_TYPE_TAG
            : kHeap
              ? MAP_KHEAP_TYPE_TAG
              : vHeap
                ? MAP_VHEAP_TYPE_TAG
                : MAP_TYPE_TAG;
        const tag = this.emitConstI32(tagVal, "mapTag");
        // The value width decides the table's slot layout; the initial slot
        // array must match (see rho_map_new8 / HT_SLOT_SIZE8). The layout is
        // the same for i64 and f64 values, so the plain `8` body serves both.
        emitCall(`rho_map_new${wideSlotSuffix(info.typeArgs?.[1])}`, [tag.index]);
        return;
      }
      case "map_new_cap": {
        // Map.new(n): the capacity hint — the table pre-sizes to the next
        // power of two at or above the hint (the runtime clamps to the same
        // 8-slot starter the plain form allocates), so building a known-size
        // map skips the doubling chain. The growth law below the hint is the
        // plain form's own.
        const args = evalArgs();
        const kHeap = compositeKeyFlag(info.typeArgs?.[0]);
        const vHeap = isHeapFlag(info.typeArgs?.[1]);
        const tagVal =
          kHeap && vHeap
            ? MAP_KVHEAP_TYPE_TAG
            : kHeap
              ? MAP_KHEAP_TYPE_TAG
              : vHeap
                ? MAP_VHEAP_TYPE_TAG
                : MAP_TYPE_TAG;
        const tag = this.emitConstI32(tagVal, "mapTag");
        emitCall(`rho_map_new_cap${wideSlotSuffix(info.typeArgs?.[1])}`, [tag.index, args[0]!.index]);
        return;
      }
      case "map_set": {
        const args = evalArgs();
        // args = [m, k, v]; a unit value evaluates to no temp, store a dummy 0.
        // A composite key stages first — the deep copy the table will own,
        // the cached hash, the eq closure — then rides the `_c` variant as
        // one heap pointer (see emitCompositeMapSetBody's contract).
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapSet");
        if (staged !== undefined) {
          const value = args[2] ?? this.emitConstI32(0, "unitVal");
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          const clone = stagedKeyClone(staged, "mapSet");
          const { h, eq } = stagedKeyHashEq(staged, "mapSet");
          emitCall(
            `rho_map_set${slotSuffix(info.typeArgs?.[1])}_c`,
            [args[0]!.index, clone.index, h.index, eq.index, value.index, vHeap.index],
            [undefined, undefined, undefined, undefined, this.f32ArgConv(info.typeArgs?.[1]), undefined],
            undefined,
            // The mutating calls carry their site: the emitter stages it, and
            // the helper records it in the table's modSite word — a Map/Set
            // iteration trap names this line.
            expr.span,
          );
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const value = args[2] ?? this.emitConstI32(0, "unitVal");
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
        emitCall(
          `rho_map_set${slotSuffix(info.typeArgs?.[1])}`,
          [args[0]!.index, ...key.args, value.index, kStr.index, kHeap.index, vHeap.index],
          [undefined, ...key.conv, this.f32ArgConv(info.typeArgs?.[1]), undefined, undefined, undefined, undefined],
          undefined,
          // The mutating calls carry their site: the emitter stages it, and
          // the helper records it in the table's modSite word — a Map/Set
          // iteration trap names this line.
          expr.span,
        );
        return;
      }
      case "map_get": {
        const args = evalArgs();
        const opt = info.optionType!;
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapGet");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "mapGet");
          // An INLINE result Option takes the flat `_co` flavor — the
          // (tag, value) pair lands in the destination group's own locals,
          // exactly like the primitive-key path's `_o`.
          if (opt.def.inline === true) {
            emitCall(
              `rho_map_get${slotSuffix(info.typeArgs?.[1])}_co`,
              [args[0]!.index, staged.key.index, h.index, eq.index],
              undefined,
              this.f32ResultConv(info.typeArgs?.[1]),
              expr.span,
            );
            return;
          }
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
          const optSize = this.emitConstI32(opt.def.size, "optSize");
          emitCall(
            `rho_map_get${slotSuffix(info.typeArgs?.[1])}_c`,
            [args[0]!.index, staged.key.index, h.index, eq.index, vHeap.index, optTypeId.index, optSize.index],
          );
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
        // The INLINE Option flavor: the (tag, value) pair lands in the
        // destination group's own locals — no object build, no optTypeId/
        // optSize pair, no vHeap flag (an inline payload is a scalar).
        if (opt.def.inline === true) {
          emitCall(
            `rho_map_get${slotSuffix(info.typeArgs?.[1])}_o`,
            [args[0]!.index, ...key.args, kStr.index, kHeap.index],
            [undefined, ...key.conv, undefined, undefined],
            this.f32ResultConv(info.typeArgs?.[1]),
            expr.span,
          );
          return;
        }
        const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
        const optSize = this.emitConstI32(opt.def.size, "optSize");
        emitCall(
          `rho_map_get${slotSuffix(info.typeArgs?.[1])}`,
          [
            args[0]!.index,
            ...key.args,
            kStr.index,
            kHeap.index,
            vHeap.index,
            optTypeId.index,
            optSize.index,
          ],
          [undefined, ...key.conv, undefined, undefined, undefined, undefined, undefined],
        );
        return;
      }
      case "map_get_or": {
        // getOr's lowering is get's lookup plus unwrapOr's branch, and it
        // composes the two proven shapes rather than inventing a third:
        // rho_map_get builds the Option temp (the same call, the same
        // receiver law — rc-insert's borrowed rewrite applies unchanged),
        // then the tag test answers the payload copy on Some and the
        // fallback copy on None. The three arguments evaluate eagerly —
        // evalArgs below, the language's one argument law, so the fallback
        // is materialized before the branch even on a hit. Both arms only
        // copy: the temp Option dies at scope end on both paths and the
        // receiver keeps its value exactly like `get` does. An INLINE
        // Option composes the same two shapes over the flat (tag, value)
        // lookup flavor — the temp is a group, the tag test reads member 0.
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const opt = info.optionType!;
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "getOr");
        const optTemp = this.newTemp(opt, "getOrOpt");
        if (staged !== undefined) {
          // A composite key stages the stored-key clone, the walk hash and
          // the eq closure; the `_c` body answers a boxed Option that the
          // shared unwrapOr branch below unwraps. An INLINE result Option
          // takes the flat `_co` flavor instead — the (tag, value) pair
          // fills the group's own locals, and the shared unwrapOr branch
          // reads member 0 the same way it does on the `_o` path.
          const { h, eq } = stagedKeyHashEq(staged, "getOr");
          if (opt.def.inline === true) {
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${slotSuffix(info.typeArgs?.[1])}_co`,
              args: [args[0]!.index, staged.key.index, h.index, eq.index],
              ...(this.f32ResultConv(info.typeArgs?.[1]) !== undefined
                ? { resultConv: this.f32ResultConv(info.typeArgs?.[1]) }
                : {}),
            });
          } else {
            const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
            const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
            const optSize = this.emitConstI32(opt.def.size, "optSize");
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${slotSuffix(info.typeArgs?.[1])}_c`,
              args: [args[0]!.index, staged.key.index, h.index, eq.index, vHeap.index, optTypeId.index, optSize.index],
            });
          }
        } else {
          const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
          const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
          const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          if (opt.def.inline === true) {
            const inlineConv =
              key.conv.some((c) => c !== undefined)
                ? [undefined, ...key.conv, undefined, undefined]
                : undefined;
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${slotSuffix(info.typeArgs?.[1])}_o`,
              args: [args[0]!.index, ...key.args, kStr.index, kHeap.index],
              ...(inlineConv !== undefined ? { argConv: inlineConv } : {}),
              ...(this.f32ResultConv(info.typeArgs?.[1]) !== undefined
                ? { resultConv: this.f32ResultConv(info.typeArgs?.[1]) }
                : {}),
            });
          } else {
            const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
            const optSize = this.emitConstI32(opt.def.size, "optSize");
            const argConv =
              key.conv.some((c) => c !== undefined)
                ? [undefined, ...key.conv, undefined, undefined, undefined, undefined, undefined]
                : undefined;
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${slotSuffix(info.typeArgs?.[1])}`,
              args: [
                args[0]!.index,
                ...key.args,
                kStr.index,
                kHeap.index,
                vHeap.index,
                optTypeId.index,
                optSize.index,
              ],
              ...(argConv !== undefined ? { argConv } : {}),
            });
          }
        }
        // unwrapOr's branch: variant 0 carries the payload on Option.
        const tag = this.newTemp(I32_TYPE, "getOrTag");
        this.emit({ k: "enumTag", dst: tag.index, local: optTemp.index });
        const zero = this.emitConstI32(0, "getOrWant");
        const carrying = this.newTemp(I32_TYPE, "getOrCarrying");
        this.emit({ k: "binop", dst: carrying.index, op: "eq", wasm: "i32", lhs: tag.index, rhs: zero.index });
        const carryingSlot = opt.def.variants[0]!.slots[0]!;
        // The destination homes before the branch (the `?` law): a heap
        // answer written on one arm only stays balanced.
        this.emit({ k: "declareLocal", local: dst.index });
        const carryingList: IrInstr[] = [];
        this.intoList(carryingList, () => {
          this.emit({
            k: "loadPayload",
            dst: dst.index,
            local: optTemp.index,
            slot: 0,
            offset: carryingSlot.offset,
            wasm: wasmOf(carryingSlot.type) as WasmVal,
            heap: carryingSlot.heap,
          });
        });
        const absentList: IrInstr[] = [];
        this.intoList(absentList, () => {
          // The fallback keeps its own reference (evalArgs moved it into a
          // temp); the copy into dst leaves that temp to the RC pass.
          this.emit({ k: "loadLocal", dst: dst.index, src: args[2]!.index, wasm: args[2]!.wasm as WasmVal });
        });
        this.emit({ k: "if", cond: carrying.index, then: carryingList, else: absentList });
        return;
      }
      case "map_has": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapHas");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "mapHas");
          // The value width decides the table's slot stride, so `has` probes
          // through the wide variant on Map[K, i64] and Map[K, f64] alike.
          emitCall(`rho_map_has${wideSlotSuffix(info.typeArgs?.[1])}_c`, [
            args[0]!.index,
            staged.key.index,
            h.index,
            eq.index,
          ]);
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        // The value width decides the table's slot stride, so `has` probes
        // through the wide variant on Map[K, i64] and Map[K, f64] alike.
        emitCall(
          `rho_map_has${wideSlotSuffix(info.typeArgs?.[1])}`,
          [args[0]!.index, ...key.args, kStr.index, kHeap.index],
          [undefined, ...key.conv, undefined, undefined],
        );
        return;
      }
      case "map_remove": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapRemove");
        if (staged !== undefined) {
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          const { h, eq } = stagedKeyHashEq(staged, "mapRemove");
          emitCall(`rho_map_remove${wideSlotSuffix(info.typeArgs?.[1])}_c`, [
            args[0]!.index,
            staged.key.index,
            h.index,
            eq.index,
            vHeap.index,
          ]);
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
        emitCall(
          `rho_map_remove${wideSlotSuffix(info.typeArgs?.[1])}`,
          [args[0]!.index, ...key.args, kStr.index, kHeap.index, vHeap.index],
          [undefined, ...key.conv, undefined, undefined, undefined],
        );
        return;
      }
      case "map_len": {
        const args = evalArgs();
        emitCall("rho_map_len", args.map((a) => a.index));
        return;
      }
      case "map_keys":
      case "map_values": {
        // The runtime walks the live slots in slot order (hash-table order,
        // deliberately unspecified) and returns a fresh snapshot array; the
        // receiver is consumed like in every other rho_map_* helper.
        const args = evalArgs();
        const picked = info.kind === "map_keys" ? info.typeArgs?.[0] : info.typeArgs?.[1];
        const heapFlag = this.emitConstI32(isHeapFlag(picked), "snapHeap");
        const tag = this.emitConstI32(
          isHeapFlag(picked) ? ARRAY_HEAP_TYPE_TAG : ARRAY_TYPE_TAG,
          "snapTag",
        );
        // Snapshot variant names compose two widths: the picked entry type
        // (suffix `8`/`8f` = i64/f64 entries pushed from the 8-byte key/value
        // field) and the map's value type (suffix `_v8` = the table itself
        // uses the 24-byte wide-value slot layout the walk must stride).
        emitCall(
          `${info.kind === "map_keys" ? "rho_map_keys" : "rho_map_values"}${slotSuffix(picked)}${
            wideSlotSuffix(info.typeArgs?.[1]) === "8" && info.kind === "map_keys" ? "_v8" : ""
          }`,
          [args[0]!.index, heapFlag.index, tag.index],
        );
        return;
      }
      case "set_new": {
        const elem = info.typeArgs?.[0];
        const tag = this.emitConstI32(compositeKeyFlag(elem) === 1 ? SET_HEAP_TYPE_TAG : SET_TYPE_TAG, "setTag");
        emitCall("rho_set_new", [tag.index]);
        return;
      }
      case "set_new_cap": {
        // Set.new(n): the same capacity hint as Map.new(n) — the table
        // pre-sizes, the add/dedup/growth laws stay the plain form's own.
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const tag = this.emitConstI32(compositeKeyFlag(elem) === 1 ? SET_HEAP_TYPE_TAG : SET_TYPE_TAG, "setTag");
        emitCall("rho_set_new_cap", [tag.index, args[0]!.index]);
        return;
      }
      case "set_add": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "setAdd");
        if (staged !== undefined) {
          const clone = stagedKeyClone(staged, "setAdd");
          const { h, eq } = stagedKeyHashEq(staged, "setAdd");
          emitCall("rho_set_add_c", [args[0]!.index, clone.index, h.index, eq.index], undefined, undefined, expr.span);
          return;
        }
        const elem = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const eStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "eStr");
        const eHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "eHeap");
        emitCall(
          "rho_set_add",
          [args[0]!.index, ...elem.args, eStr.index, eHeap.index],
          [undefined, ...elem.conv, undefined, undefined],
        );
        return;
      }
      case "set_has": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "setHas");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "setHas");
          emitCall("rho_set_has_c", [args[0]!.index, staged.key.index, h.index, eq.index]);
          return;
        }
        const elem = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const eStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "eStr");
        const eHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "eHeap");
        emitCall(
          "rho_set_has",
          [args[0]!.index, ...elem.args, eStr.index, eHeap.index],
          [undefined, ...elem.conv, undefined, undefined],
        );
        return;
      }
      case "set_remove": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "setRemove");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "setRemove");
          emitCall("rho_set_remove_c", [args[0]!.index, staged.key.index, h.index, eq.index]);
          return;
        }
        const elem = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const eStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "eStr");
        const eHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "eHeap");
        emitCall(
          "rho_set_remove",
          [args[0]!.index, ...elem.args, eStr.index, eHeap.index],
          [undefined, ...elem.conv, undefined, undefined],
        );
        return;
      }
      case "set_len": {
        const args = evalArgs();
        emitCall("rho_set_len", args.map((a) => a.index));
        return;
      }
      // The f32/f64 math intrinsics: each lowers to exactly one IR
      // unop/binop, which emits exactly one wasm instruction. The IR ops are
      // float-only (`fmin`/`fmax`/`copysign` and the rounding group), so the
      // wasm semantics carry over unchanged — see FloatMathOp in checker.ts
      // for the NaN/zero law each name pins.
      case "float_math": {
        const mathOp = info.floatOp!;
        if (dst === undefined || dst.wasm === "none") {
          evalArgs();
          return;
        }
        const args = evalArgs();
        if (mathOp === "min" || mathOp === "max" || mathOp === "copysign") {
          this.emit({
            k: "binop",
            dst: dst.index,
            op: mathOp === "min" ? "fmin" : mathOp === "max" ? "fmax" : "copysign",
            wasm: wasmOf(info.argType ?? F64_TYPE) as WasmVal,
            lhs: args[0]!.index,
            rhs: args[1]!.index,
          });
        } else {
          this.emit({
            k: "unop",
            dst: dst.index,
            op: mathOp as IrUnOp,
            wasm: wasmOf(info.argType ?? F64_TYPE) as WasmVal,
            src: args[0]!.index,
          });
        }
        return;
      }
      // The SIMD intrinsics: each lowers to exactly one IR instruction that
      // emits exactly one wasm SIMD opcode (the 0xFD space) over v128 locals
      // — no runtime call anywhere. The arithmetic rides the ordinary
      // binop/unop with wasm "v128" (the emitter's per-type opcode table
      // picks the SIMD instruction); splat/extract/replace have their own IR
      // kinds because their shapes differ. The lane index rides the checker's
      // BuiltinCallInfo (a compile-time literal, validated there); evalArgs
      // still evaluates its expression so argument side effects keep their
      // order, and the temp is simply not read.
      case "simd": {
        const op = info.simdOp!;
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        switch (op) {
          case "f32x4Splat":
          case "i32x4Splat":
            this.emit({ k: "simdSplat", dst: dst.index, src: args[0]!.index, lanes: info.simdLanes! });
            return;
          case "f32x4Abs":
            this.emit({ k: "unop", dst: dst.index, op: "abs", wasm: "v128", src: args[0]!.index });
            return;
          case "f32x4Neg":
            this.emit({ k: "unop", dst: dst.index, op: "neg", wasm: "v128", src: args[0]!.index });
            return;
          case "f32x4Sqrt":
            this.emit({ k: "unop", dst: dst.index, op: "sqrt", wasm: "v128", src: args[0]!.index });
            return;
          case "f32x4ExtractLane":
          case "i32x4ExtractLane":
            // args = [receiver, laneTemp]: the lane literal's temp (args[1])
            // stays unused — the lane rides info.simdLane as the immediate.
            this.emit({
              k: "simdExtractLane",
              dst: dst.index,
              src: args[0]!.index,
              lane: info.simdLane ?? 0,
              lanes: info.simdLanes!,
            });
            return;
          case "f32x4ReplaceLane":
          case "i32x4ReplaceLane":
            // args = [receiver, laneTemp, value]: same unused lane temp.
            this.emit({
              k: "simdReplaceLane",
              dst: dst.index,
              src: args[0]!.index,
              value: args[2]!.index,
              lane: info.simdLane ?? 0,
              lanes: info.simdLanes!,
            });
            return;
          default: {
            // The per-lane arithmetic: f32x4 add/sub/mul/div/min/max and
            // i32x4 add/sub/mul, plus the lane-blind v128 and/or/xor. Each
            // maps onto one SIMD-named IR binop the emitter encodes 1:1.
            const bin: IrBinOp =
              op === "f32x4Add"
                ? "f32x4_add"
                : op === "f32x4Sub"
                  ? "f32x4_sub"
                  : op === "f32x4Mul"
                    ? "f32x4_mul"
                    : op === "f32x4Div"
                      ? "f32x4_div"
                      : op === "f32x4Min"
                        ? "f32x4_min"
                        : op === "f32x4Max"
                          ? "f32x4_max"
                          : op === "i32x4Add"
                            ? "i32x4_add"
                            : op === "i32x4Sub"
                              ? "i32x4_sub"
                              : op === "i32x4Mul"
                                ? "i32x4_mul"
                                : op === "i32x4And"
                                  ? "i32x4_and"
                                  : op === "i32x4Or"
                                    ? "i32x4_or"
                                    : "i32x4_xor";
            this.emit({
              k: "binop",
              dst: dst.index,
              op: bin,
              wasm: "v128",
              lhs: args[0]!.index,
              rhs: args[1]!.index,
            });
            return;
          }
        }
      }
      // SIMD window loads/stores: runtime helper CALLS in the IR (the same
      // shape as element access), so every downstream pass — bounds elision,
      // receiver borrowing, loop hoisting, address strength reduction — sees
      // them through the ordinary call law. The emitter expands each site in
      // place (bounds check + one v128.load/store), so no runtime body ever
      // ships and the hot path carries zero calls.
      case "simd_load": {
        const args = evalArgs();
        const unchecked = info.simdOver === "array_unchecked" || info.simdOver === "bytes_unchecked";
        const over = info.simdOver === "array" || info.simdOver === "array_unchecked" ? "array" : "bytes";
        emitCall(
          over === "bytes"
            ? `rho_simd_bytes_load_${info.simdLanes}${unchecked ? "_unchecked" : ""}`
            : `rho_simd_load_${info.simdLanes}${unchecked ? "_unchecked" : ""}`,
          [args[0]!.index, args[1]!.index],
          undefined,
          undefined,
          expr.span,
        );
        return;
      }
      case "simd_store": {
        const args = evalArgs();
        const unchecked = info.simdOver === "array_unchecked" || info.simdOver === "bytes_unchecked";
        const over = info.simdOver === "array" || info.simdOver === "array_unchecked" ? "array" : "bytes";
        emitCall(
          over === "bytes"
            ? `rho_simd_bytes_store_${info.simdLanes}${unchecked ? "_unchecked" : ""}`
            : `rho_simd_store_${info.simdLanes}${unchecked ? "_unchecked" : ""}`,
          [args[0]!.index, args[1]!.index, args[2]!.index],
          undefined,
          undefined,
          expr.span,
        );
        return;
      }
      // The classification methods answer bool from the IEEE categories, with
      // the laws pinned on FLOAT_CLASS_OPS in checker.ts: `isNaN` is f != f
      // (exact for every NaN payload, false for ±0); the other three compare
      // `abs(f)` against the exact boundary constant — +inf for the
      // infinite/finite pair, the smallest normal for is_normal (NaN fails
      // every comparison, ±0 and subnormals fail the normal test, ±inf
      // passes it). Each lowers to one abs + one comparison over existing IR.
      case "float_class": {
        const classOp = info.floatOp as FloatClassOp;
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const wasm = wasmOf(info.argType ?? F64_TYPE) as WasmVal;
        if (classOp === "isNaN") {
          this.emit({ k: "binop", dst: dst.index, op: "ne", wasm, lhs: args[0]!.index, rhs: args[0]!.index });
          return;
        }
        const absTemp = this.newTemp(info.argType ?? F64_TYPE, "classAbs");
        this.emit({ k: "unop", dst: absTemp.index, op: "abs", wasm, src: args[0]!.index });
        // +inf as a float constant: the encoder writes the true infinity
        // pattern (f32 0x7f800000 / f64 0x7ff0...); a decimal spelling like
        // 3.4e38 would round to f32.MAX, not infinity.
        const inf = Number.POSITIVE_INFINITY;
        if (classOp === "isInfinite") {
          const boundTemp = this.newTemp(info.argType ?? F64_TYPE, "classBound");
          this.emit({ k: "const", dst: boundTemp.index, wasm, value: inf });
          this.emit({ k: "binop", dst: dst.index, op: "eq", wasm, lhs: absTemp.index, rhs: boundTemp.index });
          return;
        }
        if (classOp === "is_finite") {
          const boundTemp = this.newTemp(info.argType ?? F64_TYPE, "classBound");
          this.emit({ k: "const", dst: boundTemp.index, wasm, value: inf });
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm, lhs: absTemp.index, rhs: boundTemp.index });
          return;
        }
        // is_normal: abs(f) < +inf (NaN fails the comparison, ±inf excluded)
        // AND abs(f) >= the smallest normal (±0 and subnormals fail).
        const infTemp = this.newTemp(info.argType ?? F64_TYPE, "classInf");
        this.emit({ k: "const", dst: infTemp.index, wasm, value: inf });
        const ltTemp = this.newTemp(I32_TYPE, "classLtInf");
        this.emit({ k: "binop", dst: ltTemp.index, op: "lt", wasm, lhs: absTemp.index, rhs: infTemp.index });
        const normTemp = this.newTemp(info.argType ?? F64_TYPE, "classNorm");
        this.emit({ k: "const", dst: normTemp.index, wasm, value: wasm === "f32" ? F32_MIN_NORMAL : F64_MIN_NORMAL });
        const geTemp = this.newTemp(I32_TYPE, "classGeNorm");
        this.emit({ k: "binop", dst: geTemp.index, op: "ge", wasm, lhs: absTemp.index, rhs: normTemp.index });
        this.emit({ k: "binop", dst: dst.index, op: "and", wasm: "i32", lhs: ltTemp.index, rhs: geTemp.index });
        return;
      }
      // Bit reinterpretation: the value's bits ride unchanged between the
      // float and the integer of the same width. `wasm` is the SOURCE
      // operand's type: the receiver float for toBits, the argument integer
      // for from_bits.
      case "float_to_bits":
      case "float_from_bits": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const srcType = info.kind === "float_to_bits" ? info.argType ?? F64_TYPE : args[0]!.type;
        this.emit({
          k: "reinterpret",
          dst: dst.index,
          src: args[0]!.index,
          wasm: wasmOf(srcType) as WasmVal,
        });
        return;
      }
      // The i32/i64 checked arithmetic methods, each building its Option[T]
      // answer right here — no runtime helper. The overflow laws are pinned
      // on CHECKED_ARITH_OPS in checker.ts; the shapes mirror the rho-written
      // std/checked.rho layer so both spellings answer identically at every
      // boundary:
      // - add/sub: the branchless two's-complement test — the result
      //   overflowed iff BOTH operands' signs differ from the result's sign,
      //   `(a^t) & (b^t) < 0` for add and `(a^b) & (a^t) < 0` for sub. The
      //   wrapped result is computed unconditionally (wrapping cannot trap)
      //   and rides into Some when the test says it fits.
      // - mul i32: widen both operands to i64, multiply exactly there, and
      //   compare the product against the i32 range — no division, no traps.
      // - mul i64: wrap first, then a guarded probe: `b == 0` never
      //   overflows; `b == -1` overflows exactly on `a == MIN`; otherwise the
      //   wrapped product divided by `b` must agree with `a`. The probe
      //   division is trap-free because its divisor is neither 0 nor -1, so
      //   the MIN / -1 corner the raw operator traps on cannot be reached.
      // - div: the branchless guard `(b == 0) | ((a == MIN) & (b == -1))`
      //   answers None; every other pair divides on the Some path — where the
      //   guard makes the division trap-free by construction.
      // - rem: None ONLY for a zero divisor; the Some path's `rem_s` answers
      //   MIN % -1 as 0, exactly the wasm instruction's (and Rust's
      //   `checked_rem`) value.
      // The Option object itself is allocated on both arms of one `if` into
      // the pre-declared destination — the same shape the if-expression
      // lowering produces for `if ovf { None } else { Some(t) }` — so the RC
      // inserter sees an ordinary merge and every dropped Some stays
      // balanced.
      case "checked_arith": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const op = info.arithOp!;
        const wasm = wasmOf(info.argType ?? I32_TYPE) as WasmVal;
        const is64 = wasm === "i64";
        const a = args[0]!;
        const b = args[1]!;
        const opt = info.optionType!;
        const inner = info.argType ?? I32_TYPE;
        // The exact width constants: MIN is the one value whose negation (and
        // whose division by -1) leaves the width, spelled as a const of the
        // receiver's own type so the comparisons are exact in both widths.
        const minConst = is64
          ? this.emitConstI64(-(2n ** 63n), "chkMin")
          : this.emitConstI32(-2147483648, "chkMin");
        const negOneConst = is64 ? this.emitConstI64(-1n, "chkNeg1") : this.emitConstI32(-1, "chkNeg1");
        const zeroConst = is64 ? this.emitConstI64(0n, "chkZero") : this.emitConstI32(0, "chkZero");

        // Some(res) on the no-overflow path, None on the overflow path. The
        // res thunk runs INSIDE the Some branch so a guarded division is
        // emitted only where its divisor is known trap-free.
        const emitCheckedResult = (ovf: IrLocal, resThunk?: () => IrLocal): void => {
          this.emit({ k: "declareLocal", local: dst.index });
          const thenList: IrInstr[] = [];
          this.intoList(thenList, () => {
            this.emitAllocEnum({ def: opt.def, variantIndex: 1, payloadTypes: [] }, dst, []);
          });
          const elseList: IrInstr[] = [];
          this.intoList(elseList, () => {
            const res = resThunk !== undefined ? resThunk() : undefined;
            this.emitAllocEnum(
              { def: opt.def, variantIndex: 0, payloadTypes: [inner] },
              dst,
              res !== undefined ? [res] : [],
            );
          });
          this.emit({ k: "if", cond: ovf.index, then: thenList, else: elseList });
        };
        // A comparison against a constant (or plain pair) answering bool.
        const emitCmp = (
          dstLocal: IrLocal,
          cmp: "eq" | "ne" | "lt" | "gt",
          lhs: IrLocal,
          rhs: IrLocal,
        ): void => {
          this.emit({ k: "binop", dst: dstLocal.index, op: cmp, wasm, lhs: lhs.index, rhs: rhs.index });
        };

        if (op === "add" || op === "sub") {
          const t = this.newTemp(inner, "chkRes");
          this.emit({ k: "binop", dst: t.index, op, wasm, lhs: a.index, rhs: b.index });
          // (a^t) & (b^t) for add; (a^b) & (a^t) for sub — negative iff the
          // mathematical result left the width (both sign bits flipped).
          const xorA = this.newTemp(inner, "chkXorA");
          this.emit({
            k: "binop",
            dst: xorA.index,
            op: "xor",
            wasm,
            lhs: a.index,
            rhs: op === "add" ? t.index : b.index,
          });
          const xorB = this.newTemp(inner, "chkXorB");
          this.emit({
            k: "binop",
            dst: xorB.index,
            op: "xor",
            wasm,
            lhs: op === "add" ? b.index : a.index,
            rhs: t.index,
          });
          const signBits = this.newTemp(inner, "chkSign");
          this.emit({ k: "binop", dst: signBits.index, op: "and", wasm, lhs: xorA.index, rhs: xorB.index });
          const ovf = this.newTemp(I32_TYPE, "chkOvf");
          emitCmp(ovf, "lt", signBits, zeroConst);
          emitCheckedResult(ovf, () => t);
          return;
        }

        if (op === "mul" && !is64) {
          // Widen to i64, multiply exactly, compare against the i32 range.
          // The widening rides the cast instruction (i64.extend_i32_s), NOT
          // convertInt — the latter is the shift-count helper and zero-fills,
          // which would turn a negative operand into a huge positive one.
          const a64 = this.newTemp(I64_TYPE, "chkWideA");
          this.emit({ k: "convert", dst: a64.index, src: a.index, from: a.type, to: I64_TYPE });
          const b64 = this.newTemp(I64_TYPE, "chkWideB");
          this.emit({ k: "convert", dst: b64.index, src: b.index, from: b.type, to: I64_TYPE });
          const p64 = this.newTemp(I64_TYPE, "chkProd");
          this.emit({ k: "binop", dst: p64.index, op: "mul", wasm: "i64", lhs: a64.index, rhs: b64.index });
          const lo64 = this.emitConstI64(-2147483648n, "chkI32Min");
          const hi64 = this.emitConstI64(2147483647n, "chkI32Max");
          const tooLow = this.newTemp(I32_TYPE, "chkLow");
          this.emit({ k: "binop", dst: tooLow.index, op: "lt", wasm: "i64", lhs: p64.index, rhs: lo64.index });
          const tooHigh = this.newTemp(I32_TYPE, "chkHigh");
          this.emit({ k: "binop", dst: tooHigh.index, op: "gt", wasm: "i64", lhs: p64.index, rhs: hi64.index });
          const ovf = this.newTemp(I32_TYPE, "chkOvf");
          this.emit({ k: "binop", dst: ovf.index, op: "or", wasm: "i32", lhs: tooLow.index, rhs: tooHigh.index });
          // The wrapped result: the low 32 bits of the exact product, the
          // value Some carries when the range test passed.
          const res = this.newTemp(I32_TYPE, "chkRes");
          this.emit({ k: "convert", dst: res.index, src: p64.index, from: I64_TYPE, to: I32_TYPE });
          emitCheckedResult(ovf, () => res);
          return;
        }

        if (op === "mul" && is64) {
          const t = this.newTemp(I64_TYPE, "chkRes");
          this.emit({ k: "binop", dst: t.index, op: "mul", wasm, lhs: a.index, rhs: b.index });
          // The guarded probe: ovf starts false, stays false for a zero
          // multiplier, and otherwise comes from the b == -1 corner test or
          // the (trap-free) wrapped-product division.
          const ovf = this.newTemp(I32_TYPE, "chkOvf");
          this.emit({ k: "declareLocal", local: ovf.index });
          this.emit({ k: "const", dst: ovf.index, wasm: "i32", value: 0 });
          const bIsZero = this.newTemp(I32_TYPE, "chkMulZero");
          emitCmp(bIsZero, "eq", b, zeroConst);
          const nonzeroList: IrInstr[] = [];
          this.intoList(nonzeroList, () => {
            const bIsNeg1 = this.newTemp(I32_TYPE, "chkMulNeg1");
            emitCmp(bIsNeg1, "eq", b, negOneConst);
            const neg1List: IrInstr[] = [];
            this.intoList(neg1List, () => {
              emitCmp(ovf, "eq", a, minConst); // ovf := (a == MIN64)
            });
            const generalList: IrInstr[] = [];
            this.intoList(generalList, () => {
              const q = this.newTemp(I64_TYPE, "chkProbe");
              this.emit({ k: "binop", dst: q.index, op: "div", wasm, lhs: t.index, rhs: b.index });
              emitCmp(ovf, "ne", q, a); // ovf := (t / b != a)
            });
            this.emit({ k: "if", cond: bIsNeg1.index, then: neg1List, else: generalList });
          });
          this.emit({ k: "if", cond: bIsZero.index, then: [], else: nonzeroList });
          emitCheckedResult(ovf, () => t);
          return;
        }

        // div and rem: an overflow bool first, then the guarded operation on
        // the Some path only — a zero divisor (and div's MIN / -1 corner)
        // never reaches the raw instruction.
        const bIsZero = this.newTemp(I32_TYPE, "chkDivZero");
        emitCmp(bIsZero, "eq", b, zeroConst);
        let ovf: IrLocal;
        if (op === "div") {
          const bIsNeg1 = this.newTemp(I32_TYPE, "chkDivNeg1");
          emitCmp(bIsNeg1, "eq", b, negOneConst);
          const aIsMin = this.newTemp(I32_TYPE, "chkDivMin");
          emitCmp(aIsMin, "eq", a, minConst);
          const corner = this.newTemp(I32_TYPE, "chkCorner");
          this.emit({ k: "binop", dst: corner.index, op: "and", wasm: "i32", lhs: aIsMin.index, rhs: bIsNeg1.index });
          ovf = this.newTemp(I32_TYPE, "chkOvf");
          this.emit({ k: "binop", dst: ovf.index, op: "or", wasm: "i32", lhs: bIsZero.index, rhs: corner.index });
        } else {
          // rem: MIN % -1 is NOT an overflow — wasm's rem_s answers 0 there
          // and this surface adopts that answer.
          ovf = bIsZero;
        }
        emitCheckedResult(ovf, () => {
          const res = this.newTemp(inner, "chkRes");
          this.emit({ k: "binop", dst: res.index, op, wasm, lhs: a.index, rhs: b.index });
          return res;
        });
        return;
      }

      // The Option/Result builtin methods. The receiver rides evalArgs' first
      // slot exactly like a collection receiver; the laws the lowering keeps:
      // - the tag read (`enumTag`) borrows, so isSome/isNone/isOk/isErr leave
      //   the receiver's reference untouched — the RC pass drops the receiver
      //   temp at scope end and a named binding keeps its value;
      // - the payload read (`loadPayload`) copies the payload (a heap payload
      //   dups its reference), and a receiver that was already a temporary —
      //   `m.get(k).unwrapOr(0)`, the common shape — is a dead temp container
      //   the RC pass drops right after, which is the same move `?`'s Ok arm
      //   performs; a named binding keeps its payload intact;
      // - the result enum (map/mapErr's Some/Ok rebuild, andThen's absent
      //   arm, unwrapOr has none) is built with `emitAllocEnum`, the exact
      //   shape `?` emits, so allocation consumes its payload and the RC
      //   discipline needs no new IR.
      case "enum_method": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const recvType = this.typeOf((expr.callee as FieldExpr).object) as EnumType;
        const method = info.enumMethod!;
        const fnType = info.enumFnType;
        const resultEnum = info.enumResultType;

        // The variant tag compare: variant 0 carries the payload on Option
        // (Some) and Result (Ok); mapErr is the one method whose payload
        // variant is tag 1 (Result's Err).
        const payloadTag = method === "mapErr" ? 1 : 0;
        const tag = this.newTemp(I32_TYPE, "enumTag");
        this.emit({ k: "enumTag", dst: tag.index, local: args[0]!.index });
        const want = this.emitConstI32(payloadTag, "wantTag");
        const carrying = this.newTemp(I32_TYPE, "isCarrying");
        this.emit({ k: "binop", dst: carrying.index, op: "eq", wasm: "i32", lhs: tag.index, rhs: want.index });

        // isPresent/isAbsent answer the compare (negated) directly.
        if (method === "isPresent" || method === "isAbsent") {
          if (method === "isPresent") {
            this.emit({ k: "loadLocal", dst: dst.index, src: carrying.index, wasm: "i32" });
          } else {
            const zero = this.emitConstI32(0, "absentZero");
            this.emit({ k: "binop", dst: dst.index, op: "eq", wasm: "i32", lhs: carrying.index, rhs: zero.index });
          }
          return;
        }

        // The payload slot the carrying variant holds.
        const carryingVariant = recvType.def.variants[payloadTag]!;
        const carryingSlot = carryingVariant.slots[0]!;
        const hasPayload = fnType !== undefined && wasmOf(fnType.params[0]!) !== "none";

        // Declare the destination before the branch (the `?` law): a heap
        // result written only on one arm homes to the arm's frame otherwise,
        // and the RC inserter would drop it at branch end.
        this.emit({ k: "declareLocal", local: dst.index });

        const carryingList: IrInstr[] = [];
        this.intoList(carryingList, () => {
          if (method === "unwrapOr" || method === "unwrap") {
            // The payload itself is the answer: the copy leaves the receiver
            // container to the RC pass (dead temp = dropped, binding = kept).
            this.emit({
              k: "loadPayload",
              dst: dst.index,
              local: args[0]!.index,
              slot: 0,
              offset: carryingSlot.offset,
              wasm: wasmOf(carryingSlot.type) as WasmVal,
              heap: carryingSlot.heap,
            });
            return;
          }
          // map / mapErr / andThen: extract the payload (when the width is
          // real), call the function value through the env's table slot, and
          // build the answer.
          let payloadArg: IrLocal | undefined;
          if (hasPayload) {
            payloadArg = this.newTemp(fnType!.params[0]!, "enumPay");
            this.emit({
              k: "loadPayload",
              dst: payloadArg.index,
              local: args[0]!.index,
              slot: 0,
              offset: carryingSlot.offset,
              wasm: wasmOf(carryingSlot.type) as WasmVal,
              heap: carryingSlot.heap,
            });
          }
          const envArg = this.readLocal(args[1]!, "fnenv");
          if (envArg === undefined) return; // ill-typed callee (compile already failed)
          const callArgs = payloadArg !== undefined ? [payloadArg.index] : [];
          if (method === "andThen") {
            // The function's return IS the answer enum.
            this.emitCallIndirect(envArg, callArgs, fnType!.params, fnType!.ret, dst);
            return;
          }
          const retUnit = wasmOf(fnType!.ret) === "none";
          const retTemp = retUnit ? undefined : this.newTemp(fnType!.ret, "mapRes");
          this.emitCallIndirect(envArg, callArgs, fnType!.params, fnType!.ret, retTemp);
          this.emitAllocEnum(
            { def: resultEnum!.def, variantIndex: payloadTag, payloadTypes: [fnType!.ret] },
            dst,
            retTemp !== undefined ? [retTemp] : [],
          );
        });

        const absentList: IrInstr[] = [];
        this.intoList(absentList, () => {
          if (method === "unwrapOr") {
            // The fallback keeps its own reference (evalArgs moved it into a
            // temp); the copy into dst leaves that temp to the RC pass.
            this.emit({ k: "loadLocal", dst: dst.index, src: args[1]!.index, wasm: args[1]!.wasm as WasmVal });
            return;
          }
          if (method === "unwrap") {
            // None under `unwrap()`: the trapping law ends the run right
            // here, with the assertion family's record shape — the fixed
            // pool message names the operation (no value interpolation; the
            // trap has nothing honest to say about an arbitrary payload),
            // and the record's offset names the call site. The message's
            // bytes live in the static string pool forever (immortal
            // literals), so the host reads them after the trap with no
            // allocation on the trap path. The call never returns, but the
            // code after it must still be well-formed — the pre-declared dst
            // takes a dead zero (a heap local's null is the same zero), the
            // same law `unreachable` lowers with.
            const entry = this.addString(OPTION_NONE_TRAP_MESSAGE);
            const kind = this.emitConstI32(TRAP_KIND_OPTION_NONE, "unwrap.kind");
            const zeroIndex = this.emitConstI32(0, "unwrap.zeroIndex");
            const zeroLength = this.emitConstI32(0, "unwrap.zeroLength");
            const offset = this.emitConstI32(expr.span.start, "unwrap.offset");
            const msgPtr = this.emitConstI32(
              STRING_POOL_BASE + entry.offset + STATIC_STRING_DATA_OFFSET,
              "unwrap.msgPtr",
            );
            const msgLen = this.emitConstI32(entry.len, "unwrap.msgLen");
            this.emit({
              k: "call",
              func: "__rho_trap",
              args: [kind.index, zeroIndex.index, zeroLength.index, offset.index, msgPtr.index, msgLen.index],
            });
            this.emit({ k: "const", dst: dst.index, wasm: dst.wasm as WasmVal, value: 0 });
            return;
          }
          // The absent variant of the answer enum. Option's None is
          // payload-less; Result's other arm carries a payload — map keeps
          // the receiver's Err, andThen propagates it, mapErr's Ok arm keeps
          // the receiver's Ok value — so the slot copies off the receiver
          // exactly like the carrying arm's does.
          const absentVariant = recvType.def.variants[1 - payloadTag]!;
          const absentSlot = absentVariant.slots[0]!;
          if (absentSlot === undefined || wasmOf(absentSlot.type) === "none") {
            this.emitAllocEnum({ def: resultEnum!.def, variantIndex: 1 - payloadTag, payloadTypes: [] }, dst, []);
            return;
          }
          const absentPayload = this.newTemp(absentSlot.type, "absentPay");
          this.emit({
            k: "loadPayload",
            dst: absentPayload.index,
            local: args[0]!.index,
            slot: 0,
            offset: absentSlot.offset,
            wasm: wasmOf(absentSlot.type) as WasmVal,
            heap: absentSlot.heap,
          });
          this.emitAllocEnum(
            { def: resultEnum!.def, variantIndex: 1 - payloadTag, payloadTypes: [absentSlot.type] },
            dst,
            [absentPayload],
          );
        });

        this.emit({ k: "if", cond: carrying.index, then: carryingList, else: absentList });
        return;
      }
      // The integer bit intrinsics (INT_BIT_METHODS in checker.ts pins the
      // law each name carries). Every member is ONE IR instruction over the
      // receiver's own width — which emits exactly one wasm instruction —
      // except `byteswap`, which NO wasm instruction computes: its expansion
      // is the standard rotate-and-mask pair (six instructions, five
      // constants, no branches, no traps), built from the same IR ops the
      // ordinary operators use, so the RC and balance passes see nothing new.
      // The unsigned views (udiv/urem/shr_u and the ordering family) retired
      // with the unsigned types: their spellings are the operators on u32/u64.
      case "int_bits": {
        const bitOp = info.intOp!;
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const wasm = wasmOf(info.argType ?? I32_TYPE) as WasmVal;
        if (bitOp === "rotl" || bitOp === "rotr") {
          this.emit({
            k: "binop",
            dst: dst.index,
            op: bitOp,
            wasm,
            lhs: args[0]!.index,
            rhs: args[1]!.index,
          });
          return;
        }
        if (bitOp === "byteswap") {
          // byteswap32(x) = rotl((x & 0xFF00FF00) >>u 8 | (x & 0x00FF00FF) << 8, 16):
          // the odd-position bytes move down one byte, the even ones up one,
          // and the rotate then trades the two halfwords — every byte ends up
          // in its mirrored position. The `>>u 8` is LOGICAL (shr_u): the
          // byte's value rides, the sign bit does not propagate.
          // 0x12345678 -> 0x78563412. Pure bit shuffling: no traps, and the
          // RC pass sees only scalar temps.
          const bswap32 = (srcLocal: number): IrLocal => {
            const hiMask = this.emitConstI32(0xff00ff00 | 0, "bswapHiC");
            const loMask = this.emitConstI32(0x00ff00ff, "bswapLoC");
            const eight = this.emitConstI32(8, "bswap8");
            const half = this.emitConstI32(16, "bswapRot");
            const odd = this.newTemp(I32_TYPE, "bswapOdd");
            this.emit({ k: "binop", dst: odd.index, op: "and", wasm: "i32", lhs: srcLocal, rhs: hiMask.index });
            const oddShr = this.newTemp(I32_TYPE, "bswapOddShr");
            this.emit({ k: "binop", dst: oddShr.index, op: "shr_u", wasm: "i32", lhs: odd.index, rhs: eight.index });
            const even = this.newTemp(I32_TYPE, "bswapEven");
            this.emit({ k: "binop", dst: even.index, op: "and", wasm: "i32", lhs: srcLocal, rhs: loMask.index });
            const evenShl = this.newTemp(I32_TYPE, "bswapEvenShl");
            this.emit({ k: "binop", dst: evenShl.index, op: "shl", wasm: "i32", lhs: even.index, rhs: eight.index });
            const merged = this.newTemp(I32_TYPE, "bswapMerge");
            this.emit({ k: "binop", dst: merged.index, op: "or", wasm: "i32", lhs: oddShr.index, rhs: evenShl.index });
            const out = this.newTemp(I32_TYPE, "bswapRot");
            this.emit({ k: "binop", dst: out.index, op: "rotl", wasm: "i32", lhs: merged.index, rhs: half.index });
            return out;
          };
          const x = args[0]!.index;
          if (wasm !== "i64") {
            const out = bswap32(x);
            this.emit({ k: "storeLocal", dst: dst.index, src: out.index, wasm: "i32" });
            return;
          }
          // byteswap64: swap the two 32-bit words (each through the i32
          // expansion above) and recombine — the NEW low half is the old
          // HIGH half byteswapped. Every byte lands in its mirrored
          // position: byte 0 rides lo32's byte 0 into bswap32's byte 3 and
          // the shift puts it at byte 7. No single wasm instruction computes
          // a 64-bit byteswap either; this is the honest expansion.
          const hiWord64 = this.newTemp(I64_TYPE, "bswapHi64");
          this.emit({ k: "binop", dst: hiWord64.index, op: "shr_u", wasm: "i64", lhs: x, rhs: this.emitConstI64(32n, "bswap32").index });
          const hiWord = this.newTemp(I32_TYPE, "bswapHiW");
          this.emit({ k: "convertInt", dst: hiWord.index, src: hiWord64.index, to: "i32" });
          const loWord = this.newTemp(I32_TYPE, "bswapLoW");
          this.emit({ k: "convertInt", dst: loWord.index, src: x, to: "i32" });
          const newLo = bswap32(hiWord.index);
          const newHi = bswap32(loWord.index);
          const newLo64 = this.newTemp(I64_TYPE, "bswapNewLo");
          this.emit({ k: "convertInt", dst: newLo64.index, src: newLo.index, to: "i64" });
          const newHi64 = this.newTemp(I64_TYPE, "bswapNewHi");
          this.emit({ k: "convertInt", dst: newHi64.index, src: newHi.index, to: "i64" });
          const shifted = this.newTemp(I64_TYPE, "bswapShift");
          this.emit({ k: "binop", dst: shifted.index, op: "shl", wasm: "i64", lhs: newHi64.index, rhs: this.emitConstI64(32n, "bswapHiSh").index });
          this.emit({ k: "binop", dst: dst.index, op: "or", wasm: "i64", lhs: newLo64.index, rhs: shifted.index });
          return;
        }
        // clz / ctz / popcount: one integer unop (the wasm count-low trio).
        this.emit({
          k: "unop",
          dst: dst.index,
          op: bitOp === "popcount" ? "popcnt" : (bitOp as "clz" | "ctz"),
          wasm,
          src: args[0]!.index,
        });
        return;
      }
    }
  }

  /**
   * `xs[start..end]`: the borrowing view, assembled as three scalar words.
   * The bounds evaluate first, in written order (they may read the source
   * binding), then the source words: over an `Array`/`Bytes` binding the
   * owner word is a BORROWED read (`loadLocal borrow` — no dup, the binding
   * keeps its owned reference and rc-insert drops it exactly once at scope
   * end) and the source length is the header load at +12; over a field path
   * (`img.data[a..b]`) the owner word is the BORROWED field chain the same
   * way (the view roots at the OWNER object — the field slot keeps its
   * reference while the checker's freeze holds), with the length read
   * through the borrowed pointer; over a slice source the three words are
   * `groupGet` copies and the source length is the view's own window. The
   * bounds law traps with the kind-1 record (index = start, length = the
   * source's length, the site's offset) unless `0 <= start <= end <= len` —
   * never clamps. A re-slice's start adds the source view's start, so
   * `s[a..b]` views the root region's window `[base + a, base + b)`.
   */
  private lowerSliceExpr(expr: SliceExpr, dst: IrLocal | undefined): void {
    const srcType = this.typeOf(expr.object);
    if (srcType.kind !== "array" && srcType.kind !== "bytes" && !isSlice(srcType)) {
      // Checker refused; evaluate for effect.
      this.evalExpr(expr.object, undefined);
      this.evalExpr(expr.start, undefined);
      this.evalExpr(expr.end, undefined);
      return;
    }
    const startT = this.evalToTemp(expr.start, "sliceStart");
    const endT = this.evalToTemp(expr.end, "sliceEnd");
    if (startT === undefined || endT === undefined) return;

    let ownerT: IrLocal | undefined;
    let srcLenT: IrLocal | undefined;
    let baseT: IrLocal | undefined; // a re-slice adds the source view's start
    if (isSlice(srcType)) {
      const src = this.evalToTemp(expr.object, "sliceSrc");
      if (src === undefined) return;
      ownerT = this.newTemp(I32_TYPE, "sliceOwner");
      this.emit({ k: "groupGet", dst: ownerT.index, src: src.index, member: 0, wasm: "i32" });
      baseT = this.newTemp(I32_TYPE, "sliceBase");
      this.emit({ k: "groupGet", dst: baseT.index, src: src.index, member: 1, wasm: "i32" });
      srcLenT = this.newTemp(I32_TYPE, "sliceSrcLen");
      this.emit({ k: "groupGet", dst: srcLenT.index, src: src.index, member: 2, wasm: "i32" });
    } else if (expr.object.kind === "IdentExpr") {
      const srcLocal = this.lookupLocal(expr.object.name);
      if (srcLocal === undefined) return;
      // The owner word: the binding's reference, borrowed (no dup) — the
      // view rides the binding's own ownership to its scope end.
      ownerT = this.newTemp(I32_TYPE, "sliceOwner");
      this.emit({ k: "loadLocal", dst: ownerT.index, src: srcLocal.index, wasm: "i32", borrow: true });
      // The source's CURRENT length: the header count at +12 (the same word
      // every collection's len reads), loaded plain — a non-heap load, no
      // RC traffic.
      srcLenT = this.newTemp(I32_TYPE, "sliceSrcLen");
      this.emit({ k: "loadField", dst: srcLenT.index, local: srcLocal.index, offset: 12, wasm: "i32", heap: false });
    } else if (expr.object.kind === "FieldExpr") {
      // The field-path view (`img.data[a..b]`): the owner word is a BORROWED
      // read of the field's reference — the same borrowed chain a mut call's
      // receiver walks (root binding borrowed, one `loadField` per hop, no
      // dup, no retain) — and the source length is the header count at +12
      // of that pointer. No RC traffic anywhere: the field slot keeps its
      // reference (the checker's freeze law keeps the chain intact while the
      // view lives), so the view rides the OWNER OBJECT's lifetime exactly
      // like a binding view rides the binding's.
      const recvT = this.evalBorrowedReceiver(expr.object);
      if (recvT === undefined) {
        // The checker refused this shape (a recovery program); evaluate for
        // effect and stop.
        this.evalExpr(expr.object, undefined);
        return;
      }
      ownerT = this.locals[recvT]!;
      srcLenT = this.newTemp(I32_TYPE, "sliceSrcLen");
      this.emit({ k: "loadField", dst: srcLenT.index, local: recvT, offset: 12, wasm: "i32", heap: false });
    } else {
      // Unreachable (the checker refuses every non-binding source); evaluate
      // the object for effect and stop.
      this.evalExpr(expr.object, undefined);
      return;
    }

    // The bounds law, all signed compares so every boundary is exact:
    // trap unless (start >= 0 && end >= 0 && start <= end && end <= len).
    const zero = this.emitConstI32(0, "sliceZero");
    const negStart = this.newTemp(I32_TYPE, "sliceNegS");
    this.emit({ k: "binop", dst: negStart.index, op: "lt", wasm: "i32", lhs: startT.index, rhs: zero.index });
    const negEnd = this.newTemp(I32_TYPE, "sliceNegE");
    this.emit({ k: "binop", dst: negEnd.index, op: "lt", wasm: "i32", lhs: endT.index, rhs: zero.index });
    const reversed = this.newTemp(I32_TYPE, "sliceRev");
    this.emit({ k: "binop", dst: reversed.index, op: "gt", wasm: "i32", lhs: startT.index, rhs: endT.index });
    const pastLen = this.newTemp(I32_TYPE, "slicePast");
    this.emit({ k: "binop", dst: pastLen.index, op: "gt", wasm: "i32", lhs: endT.index, rhs: srcLenT!.index });
    const lowerBad = this.newTemp(I32_TYPE, "sliceBad1");
    this.emit({ k: "binop", dst: lowerBad.index, op: "or", wasm: "i32", lhs: negStart.index, rhs: negEnd.index });
    const upperBad = this.newTemp(I32_TYPE, "sliceBad2");
    this.emit({ k: "binop", dst: upperBad.index, op: "or", wasm: "i32", lhs: reversed.index, rhs: pastLen.index });
    const bad = this.newTemp(I32_TYPE, "sliceBad");
    this.emit({ k: "binop", dst: bad.index, op: "or", wasm: "i32", lhs: lowerBad.index, rhs: upperBad.index });
    // The kind-1 record: index = start, length = the source's length, the
    // site's offset — the same record the element check and the window check
    // fill. No message words (an element access has none).
    const trap = (): Extract<IrInstr, { k: "call" }>[] => {
      const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "slice.trapKind");
      return [
        {
          k: "call",
          func: "__rho_trap",
          args: [kind.index, startT!.index, srcLenT!.index, this.emitConstI32(expr.span.start, "slice.trapOffset").index, this.emitConstI32(0, "slice.trapNoMsg").index, this.emitConstI32(0, "slice.trapNoLen").index],
        },
      ];
    };
    this.emit({ k: "if", cond: bad.index, then: trap(), else: [] });

    // The view words: start (a re-slice adds the base), len = end - start.
    let startWord: number = startT.index;
    if (baseT !== undefined) {
      const abs = this.newTemp(I32_TYPE, "sliceAbsStart");
      this.emit({ k: "binop", dst: abs.index, op: "add", wasm: "i32", lhs: baseT.index, rhs: startT.index });
      startWord = abs.index;
    }
    const lenT = this.newTemp(I32_TYPE, "sliceLen");
    this.emit({ k: "binop", dst: lenT.index, op: "sub", wasm: "i32", lhs: endT.index, rhs: startT.index });

    // Assemble the group. A discarded view still needs its words written (a
    // dead temp group reads nowhere, but the shape stays uniform).
    const target = dst ?? this.newTemp(srcType, "sliceVal");
    this.emit({
      k: "groupInit",
      dst: target.index,
      fields: [
        { src: ownerT!.index, wasm: "i32" },
        { src: startWord, wasm: "i32" },
        { src: lenT.index, wasm: "i32" },
      ],
    });
  }

  /**
   * `a[i]`: the exact builtin read the checker resolved the site to —
   * `array_get` for Array[T] (with the element's heap flag, like `a.get(i)`)
   * or `bytes_get` for Bytes. The whole `a[i]` expression's span rides the
   * call, so a failing bounds check reports the indexing site's file:line:col
   * exactly as the equivalent `.get` call reports its own span.
   */
  private lowerIndexExpr(expr: IndexExpr, dst: IrLocal | undefined): void {
    // Fixed-array read: the checker's E0215 law guarantees a literal index
    // in 0..N, so the read is plain `groupGet`s — member-wise, no memory, no
    // runtime call, no bounds check (there is nothing to check: the index
    // was proven at compile time). A multi-member element (a nested array, a
    // value struct) reads one `groupGet` PER member into the destination's
    // own group, each instruction naming its dstMember slot; a scalar
    // element is the single-member case of the same loop.
    const objType = this.typeOf(expr.object);
    if (isFixArray(objType)) {
      const fa = objType.def.fixArray!;
      const obj = this.evalToTemp(expr.object, "idxRecv");
      const literal = expr.index.kind === "IntLitExpr" ? Number(expr.index.value) : undefined;
      if (obj === undefined || literal === undefined || literal < 0 || literal >= fa.n) {
        // Checker-rejected site (or a discarded receiver): nothing to emit.
        if (obj === undefined && dst === undefined) return;
        if (expr.index.kind !== "IntLitExpr") this.evalExpr(expr.index, undefined);
        return;
      }
      if (dst === undefined || dst.wasm === "none") return; // unit element / discarded
      const span = valueStructFieldSpan(objType.def, String(literal));
      if (span === undefined || span.count === 0) return;
      const all = valueStructMembers(objType.def);
      for (let k = 0; k < span.count; k++) {
        const m = all[span.start + k]!;
        this.emit({
          k: "groupGet",
          dst: dst.index,
          src: obj.index,
          member: span.start + k,
          wasm: m.wasm,
          ...(span.count > 1 ? { dstMember: k } : {}),
        });
      }
      return;
    }
    const info = this.check.indexSites.get(expr);
    const obj = this.evalToTemp(expr.object, "idxRecv");
    const idx = this.evalToTemp(expr.index, "idxArg");
    if (info === undefined || obj === undefined || idx === undefined) return;
    const args = [obj.index, idx.index];
    const call = (
      func: string,
      extra: number[],
      argConv?: (IrArgConv | undefined)[],
      resultConv?: IrArgConv,
    ): void => {
      const instr: IrInstr =
        dst !== undefined && dst.wasm !== "none"
          ? { k: "call", dst: dst.index, func, args: [...args, ...extra] }
          : { k: "call", func, args: [...args, ...extra] };
      if (argConv !== undefined && argConv.some((c) => c !== undefined)) {
        (instr as Extract<IrInstr, { k: "call" }>).argConv = argConv;
      }
      if (resultConv !== undefined) {
        (instr as Extract<IrInstr, { k: "call" }>).resultConv = resultConv;
      }
      (instr as Extract<IrInstr, { k: "call" }>).span = expr.span;
      this.emit(instr);
    };
    if (info.kind === "array_get") {
      const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
      const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap").index;
      call(`rho_array_get${arrayElemSuffix(elem)}`, [heapFlag], undefined, this.f32ResultConv(elem));
      return;
    }
    if (info.kind === "bytes_get") {
      call("rho_bytes_get", []);
      return;
    }
    if (info.kind === "slice_get") {
      // The view's own check (0 <= i < s.len, the kind-1 record), then the
      // read through (owner, start + i) with the existing unchecked helper —
      // no new runtime function: the helper performs no check of its own,
      // the address arithmetic is the site's, and the borrowed receiver
      // (`borrowRecv`) leaves both the view's words and the owner's
      // reference count alone. The helper's expansion re-reads the owner's
      // data pointer per access (live memory: growth transparent) and dups
      // a heap element into the fresh owning reference the read yields. A
      // byte view rides the bytes helpers, whose header shape both carriers
      // share (len +12, data +20, byte-indexed payload).
      const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
      const { owner, addr } = this.emitSliceAccessParts(obj, idx, expr.span, true);
      if (isByteType(elem)) {
        const readCall: IrInstr =
          dst !== undefined && dst.wasm !== "none"
            ? { k: "call", dst: dst.index, func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: expr.span }
            : { k: "call", func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: expr.span };
        this.emit(readCall);
        return;
      }
      const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
      const readCall: IrInstr =
        dst !== undefined && dst.wasm !== "none"
          ? { k: "call", dst: dst.index, func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`, args: [owner.index, addr.index, heapFlag.index], ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }), resultConv: this.f32ResultConv(elem), span: expr.span }
          : { k: "call", func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`, args: [owner.index, addr.index, heapFlag.index], ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }), span: expr.span };
      this.emit(readCall);
      return;
    }
    // Unresolved site (checker already reported): nothing to emit.
  }

  /**
   * `a[i] = v` / `a[i] op= v`: the element-write sugar over `Array.set` and
   * over `Bytes.set`. For `=`, exactly the `set` builtin — receiver, index,
   * value (and the element's heap flag on an Array) in one call, with the
   * target's span riding the call as the trap site (the bounds check reports
   * the whole place, as `a.set(i, v)` reports its own call span). A compound
   * form reads the current element (a bounds-checked get with the same trap
   * span), applies the operator — string `+=` through the concat helper, an
   * operator-trait impl through its method, `/` and `%` by a constant through
   * the shared reduction — and writes the result back with one more `set`.
   */
  /**
   * The slice view's word pieces, optionally with the view's own bounds
   * check: `0 <= i < s.len` as the if-plus-trap shape the assert builtins
   * lower to, the kind-1 record carrying (index = i, length = s.len, the
   * site's offset). The owner and absolute address come back as scalar
   * temps for the existing `*_unchecked` runtime helpers to consume.
   */
  private emitSliceAccessParts(
    slice: IrLocal,
    idx: IrLocal,
    span: Span,
    checked: boolean,
  ): { owner: IrLocal; addr: IrLocal } {
    let lenT: IrLocal | undefined;
    if (checked) {
      lenT = this.newTemp(I32_TYPE, "sliceLen");
      this.emit({ k: "groupGet", dst: lenT.index, src: slice.index, member: 2, wasm: "i32" });
      const zero = this.emitConstI32(0, "sliceZero");
      const neg = this.newTemp(I32_TYPE, "sliceNeg");
      this.emit({ k: "binop", dst: neg.index, op: "lt", wasm: "i32", lhs: idx.index, rhs: zero.index });
      const over = this.newTemp(I32_TYPE, "sliceOver");
      this.emit({ k: "binop", dst: over.index, op: "ge", wasm: "i32", lhs: idx.index, rhs: lenT.index });
      const bad = this.newTemp(I32_TYPE, "sliceBad");
      this.emit({ k: "binop", dst: bad.index, op: "or", wasm: "i32", lhs: neg.index, rhs: over.index });
      const trap = (): Extract<IrInstr, { k: "call" }> => {
        const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "slice.trapKind");
        return {
          k: "call",
          func: "__rho_trap",
          args: [
            kind.index,
            idx.index,
            lenT!.index,
            this.emitConstI32(span.start, "slice.trapOffset").index,
            this.emitConstI32(0, "slice.trapNoMsg").index,
            this.emitConstI32(0, "slice.trapNoLen").index,
          ],
        };
      };
      this.emit({ k: "if", cond: bad.index, then: [trap()], else: [] });
    }
    const ownerT = this.newTemp(I32_TYPE, "sliceOwner");
    this.emit({ k: "groupGet", dst: ownerT.index, src: slice.index, member: 0, wasm: "i32" });
    const startT = this.newTemp(I32_TYPE, "sliceStart");
    this.emit({ k: "groupGet", dst: startT.index, src: slice.index, member: 1, wasm: "i32" });
    const addr = this.newTemp(I32_TYPE, "sliceAddr");
    this.emit({ k: "binop", dst: addr.index, op: "add", wasm: "i32", lhs: startT.index, rhs: idx.index });
    return { owner: ownerT, addr };
  }

  /**
   * `s[i] = v` / `s[i] op= v` on a slice view. The plain form is the view's
   * check (unless the caller is the unchecked hatch) plus the existing
   * `*_unchecked` write helper over (owner, start + i) with a borrowed
   * receiver — the array owns the stored reference afterwards, the view's
   * words and the owner's refcount untouched. A compound form reads the
   * current element (the view's own check + unchecked read), applies the
   * operator, writes back — the array compound's own shape, one scope
   * deeper. A byte view (`Slice[byte]`) rides the bytes helpers, whose
   * header shape (len at +12, data pointer at +20, byte-indexed payload)
   * both carriers share; the write keeps the value's low eight bits.
   */
  private lowerSliceIndexAssign(stmt: AssignStmt, target: IndexTarget, objType: SliceType): void {
    const elem = objType.def.slice.elem;
    const bytesView = isByteType(elem);
    const slice = this.evalToTemp(target.object, "idxRecv");
    const idx = this.evalToTemp(target.index, "idxArg");
    if (slice === undefined || idx === undefined) return;
    const trapSpan = target.span;

    const read = (dstLocal: IrLocal | undefined, checked: boolean): void => {
      const { owner, addr } = this.emitSliceAccessParts(slice!, idx!, trapSpan, checked);
      if (bytesView) {
        const instr: IrInstr =
          dstLocal !== undefined
            ? { k: "call", dst: dstLocal.index, func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: trapSpan }
            : { k: "call", func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: trapSpan };
        this.emit(instr);
        return;
      }
      // The array read carries the element's heap flag: the helper's
      // in-place expansion is defined only over the three-arg shape (recv,
      // address, flag) and dups a heap element into the fresh owning
      // reference the read yields — the same law as `a[i]` and the
      // for-over-slice loop variable (the write-back's set then releases
      // the slot's old reference, so the read-modify-write stays balanced).
      const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
      const instr: IrInstr =
        dstLocal !== undefined
          ? { k: "call", dst: dstLocal.index, func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`, args: [owner.index, addr.index, heapFlag.index], ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }), resultConv: this.f32ResultConv(elem), span: trapSpan }
          : { k: "call", func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`, args: [owner.index, addr.index, heapFlag.index], ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }), span: trapSpan };
      this.emit(instr);
    };
    const write = (value: IrLocal, checked: boolean): void => {
      const { owner, addr } = this.emitSliceAccessParts(slice!, idx!, trapSpan, checked);
      if (bytesView) {
        this.emit({ k: "call", func: "rho_bytes_set_unchecked", args: [owner.index, addr.index, value.index], borrowRecv: true, span: trapSpan });
        return;
      }
      const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
      this.emit({
        k: "call",
        func: `rho_array_set${arrayElemSuffix(elem)}_unchecked`,
        args: [owner.index, addr.index, value.index, heapFlag.index],
        argConv: [undefined, undefined, this.f32ArgConv(elem)],
        borrowRecv: true,
        span: trapSpan,
      });
    };

    if (stmt.op === "=") {
      const value = this.evalToTemp(stmt.value, "idxVal");
      if (value === undefined) return;
      write(value, true);
      return;
    }

    // Compound: the read uses the view's check, the operator is the
    // element's ordinary rule, the write-back is the plain form's helper.
    const elemWasm = wasmOf(elem);
    if (elemWasm === "none") {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const cur = this.newTemp(elem, "idxCur");
    read(cur, true);

    // Overloaded operator-trait compound assignment on a user struct/enum.
    if (elem.kind === "struct" || elem.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(elem, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        write(result, false);
      }
      return;
    }

    const irOp = irOpForCompoundAssign(stmt.op, elem);
    if (irOp === undefined) return;
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, elem);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", elem);
        write(result, false);
        return;
      }
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, elem);
    }
    const result = this.newTemp(elem, "assignOp");
    if (isStringType(elem) && stmt.op === "+=") {
      // The element was read as a fresh reference, so the helper builds a
      // new string; the write-back overwrites the slot's old value, which
      // the runtime releases.
      this.emit({ k: "call", dst: result.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
    } else {
      this.emit({
        k: "binop",
        dst: result.index,
        op: irOp,
        wasm: elemWasm as WasmVal,
        lhs: cur.index,
        rhs: rhsOperand.index,
        ...(narrowLawOf(elem) !== undefined ? { mask: narrowLawOf(elem)! } : {}),
      });
    }
    write(result, false);
  }

  private lowerIndexAssign(stmt: AssignStmt, target: IndexTarget): void {
    const objType = this.typeOf(target.object);
    if (objType.kind === "bytes") {
      this.lowerBytesIndexAssign(stmt, target);
      return;
    }
    if (isSlice(objType)) {
      this.lowerSliceIndexAssign(stmt, target, objType);
      return;
    }
    if (objType.kind !== "array") {
      // Checker rejected; evaluate for effect.
      this.evalExpr(target.object, undefined);
      this.evalExpr(target.index, undefined);
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const elem = objType.elem;
    const obj = this.evalToTemp(target.object, "idxRecv");
    const idx = this.evalToTemp(target.index, "idxArg");
    if (obj === undefined || idx === undefined) return;
    const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
    const trapSpan = target.span;

    if (stmt.op === "=") {
      const value = this.evalToTemp(stmt.value, "idxVal");
      if (value === undefined) return;
      this.emit({
        k: "call",
        func: `rho_array_set${arrayElemSuffix(elem)}`,
        args: [obj.index, idx.index, value.index, heapFlag.index],
        argConv: [undefined, undefined, this.f32ArgConv(elem)],
        span: trapSpan,
      });
      return;
    }

    // Compound assignment: cur = a[i] (bounds-checked read), then compute.
    const elemWasm = wasmOf(elem);
    if (elemWasm === "none") {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const cur = this.newTemp(elem, "idxCur");
    this.emit({
      k: "call",
      dst: cur.index,
      func: `rho_array_get${arrayElemSuffix(elem)}`,
      args: [obj.index, idx.index, heapFlag.index],
      // The read borrows the receiver instead of consuming it: the same
      // receiver temp is consumed afterwards by the write-back call below,
      // so the read must not take (and the RC pass must not elide) ownership
      // of the one reference both calls share.
      borrowRecv: true,
      resultConv: this.f32ResultConv(elem),
      span: trapSpan,
    });

    // Overloaded operator-trait compound assignment on a user struct/enum.
    if (elem.kind === "struct" || elem.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(elem, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        this.emit({
          k: "call",
          func: `rho_array_set${arrayElemSuffix(elem)}`,
          args: [obj.index, idx.index, result.index, heapFlag.index],
          span: trapSpan,
        });
      }
      return;
    }

    const irOp = irOpForCompoundAssign(stmt.op, elem);
    if (irOp === undefined) return;
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, elem);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", elem);
        this.emit({
          k: "call",
          func: `rho_array_set${arrayElemSuffix(elem)}`,
          args: [obj.index, idx.index, result.index, heapFlag.index],
          argConv: [undefined, undefined, this.f32ArgConv(elem)],
          span: trapSpan,
        });
        return;
      }
    }
    // A single-scalar interpolation appends without the intermediate
    // one-value string (the fresh element reference is consumed exactly like
    // concat's argument; the set below overwrites the slot as before).
    const elemScalar =
      stmt.op === "+=" && isStringType(elem) ? this.scalarAppendTarget(stmt.value) : undefined;
    if (elemScalar !== undefined) {
      const arg = this.evalToTemp(elemScalar.expr, "rhs");
      if (arg !== undefined) {
        const result = this.newTemp(elem, "assignOp");
        this.emit({ k: "call", dst: result.index, func: elemScalar.func, args: [cur.index, arg.index] });
        this.emit({
          k: "call",
          func: `rho_array_set${arrayElemSuffix(elem)}`,
          args: [obj.index, idx.index, result.index, heapFlag.index],
          argConv: [undefined, undefined, this.f32ArgConv(elem)],
          span: trapSpan,
        });
      }
      return;
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, elem);
    }
    const result = this.newTemp(elem, "assignOp");
    if (isStringType(elem) && stmt.op === "+=") {
      // The element was read as a fresh reference, so the helper builds a new
      // string; the set call overwrites the slot's old value, which the
      // runtime releases.
      this.emit({ k: "call", dst: result.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
    } else {
      this.emit({
        k: "binop",
        dst: result.index,
        op: irOp,
        wasm: elemWasm as WasmVal,
        lhs: cur.index,
        rhs: rhsOperand.index,
        // Byte masking law: a compound assignment on a byte element masks.
        ...(narrowLawOf(elem) !== undefined ? { mask: narrowLawOf(elem)! } : {}),
      });
    }
    this.emit({
      k: "call",
      func: `rho_array_set${arrayElemSuffix(elem)}`,
      args: [obj.index, idx.index, result.index, heapFlag.index],
      argConv: [undefined, undefined, this.f32ArgConv(elem)],
      span: trapSpan,
    });
  }

  /**
   * The Bytes flavor of the index-write sugar: `b[i] = v` is exactly
   * `b.set(i, v)` — the bounds-checked store of the value's low eight bits,
   * with the whole `b[i]` expression as the trap-record site — and a compound
   * form reads the byte as its i32 value, applies the plain i32 operator
   * rule, and writes the result back; the store keeps the low eight bits,
   * which is the answer masking would give. No heap flag and no overwritten
   * reference to release: a Bytes element is a bare byte, not a pointer.
   */
  private lowerBytesIndexAssign(stmt: AssignStmt, target: IndexTarget): void {
    const obj = this.evalToTemp(target.object, "idxRecv");
    const idx = this.evalToTemp(target.index, "idxArg");
    if (obj === undefined || idx === undefined) return;
    const trapSpan = target.span;

    if (stmt.op === "=") {
      const value = this.evalToTemp(stmt.value, "idxVal");
      if (value === undefined) return;
      this.emit({
        k: "call",
        func: "rho_bytes_set",
        args: [obj.index, idx.index, value.index],
        span: trapSpan,
      });
      return;
    }

    // Compound assignment: cur = b[i] (bounds-checked read), then compute.
    const cur = this.newTemp(I32_TYPE, "idxCur");
    this.emit({
      k: "call",
      dst: cur.index,
      func: "rho_bytes_get",
      args: [obj.index, idx.index],
      // The read borrows the receiver instead of consuming it: the same
      // receiver temp is consumed afterwards by the write-back call below,
      // so the read must not take (and the RC pass must not elide) ownership
      // of the one reference both calls share.
      borrowRecv: true,
      span: trapSpan,
    });

    const irOp = irOpForCompoundAssign(stmt.op, I32_TYPE);
    if (irOp === undefined) {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, I32_TYPE);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", I32_TYPE);
        this.emit({
          k: "call",
          func: "rho_bytes_set",
          args: [obj.index, idx.index, result.index],
          span: trapSpan,
        });
        return;
      }
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, I32_TYPE);
    }
    const result = this.newTemp(I32_TYPE, "assignOp");
    this.emit({
      k: "binop",
      dst: result.index,
      op: irOp,
      wasm: "i32",
      lhs: cur.index,
      rhs: rhsOperand.index,
    });
    this.emit({
      k: "call",
      func: "rho_bytes_set",
      args: [obj.index, idx.index, result.index],
      span: trapSpan,
    });
  }

  /**
   * The argument indices whose region this call's returned slice view
   * borrows (the phase-2 slice-return law's caller half): the callee's
   * recorded owner parameters (`sliceReturnOwnerParams`, set when its body
   * proved the parameter law), kept to the positions this call actually
   * fills with owner-capable values — heap- or slice-typed, the only shapes
   * a view can root at. The marks let rc-insert's last-use move veto these
   * positions: the caller's binding must keep its own reference across the
   * call, because the returned view points into the argument's region and
   * the callee's frame-end drop of its parameter copy must not be that
   * region's last reference. `skipRecv` drops parameter 0 on the
   * borrowed-receiver (mut self) path, whose receiver argument is read
   * without any RC transfer and so can never move.
   */
  private sliceReturnBorrowedArgs(sig: FnSignature, skipRecv: boolean): number[] | undefined {
    const owners = sig.sliceReturnOwnerParams;
    if (owners === undefined || owners.size === 0) return undefined;
    const idxs: number[] = [];
    for (const i of owners) {
      if (i >= sig.params.length) continue;
      if (skipRecv && i === 0) continue;
      const pt = sig.params[i]!.type;
      if (isHeap(pt) || isSlice(pt)) idxs.push(i);
    }
    return idxs.length > 0 ? idxs : undefined;
  }

  private lowerCall(expr: CallExpr, dst: IrLocal | undefined): void {
    // Built-in function or method call
    const builtin = this.check.builtinCalls.get(expr);
    if (builtin !== undefined) {
      this.lowerBuiltinCall(expr, builtin, dst);
      return;
    }

    // User-defined method call: receiver.method(args...)
    const methodMangled = this.check.methodCalls.get(expr);
    if (methodMangled !== undefined && expr.callee.kind === "FieldExpr") {
      const sig = this.check.functions.get(methodMangled);
      if (sig !== undefined) {
        // A mut call (`sig.mutSelf`, receiver approved by the place law):
        // the receiver rides the borrowed ABI — read as a borrowed place
        // (one plain load per step, no dup), the call flagged `borrowRecv`,
        // so the site performs zero RC operations and the callee never
        // drops the receiver. The caller's binding stays fully usable.
        const recvArg = this.check.mutMethodCalls.has(expr)
          ? this.evalBorrowedReceiver((expr.callee as FieldExpr).object)
          : undefined;
        if (recvArg !== undefined) {
          const args: number[] = [recvArg];
          // Trailing defaults lower like a plain call's (see the regular-call
          // path): the checker's clones evaluate at the call site, after the
          // written arguments. The receiver slot is never defaulted.
          const fills = this.check.defaultArgs.get(expr) ?? [];
          const argCount = expr.args.length + fills.length;
          const count = Math.min(argCount, sig.params.length - 1);
          for (let i = 0; i < count; i++) {
            const paramType = sig.params[i + 1]!.type;
            const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
            const argTemp = this.newTemp(paramType, `arg${i}`);
            this.evalExpr(arg, argTemp);
            args.push(argTemp.index);
          }
          for (let i = count; i < argCount; i++) {
            const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
            this.evalExpr(arg, undefined);
          }
          // A mut-self method's returned view roots at the borrowed receiver
          // (never moved) or at an ordinary parameter — only the latter
          // carries the borrow marks.
          const borrowedArgs = this.sliceReturnBorrowedArgs(sig, true);
          if (dst !== undefined && dst.wasm !== "none") {
            this.emit({
              k: "call",
              dst: dst.index,
              func: sig.name,
              args,
              borrowRecv: true,
              ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
              span: expr.span,
            });
          } else {
            this.emit({
              k: "call",
              func: sig.name,
              args,
              borrowRecv: true,
              ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
              span: expr.span,
            });
          }
          return;
        }
        const args: number[] = [];
        const recvTemp = this.newTemp(sig.params[0]!.type, "selfArg");
        this.evalExpr((expr.callee as FieldExpr).object, recvTemp);
        args.push(recvTemp.index);
        // Trailing defaults, same as the plain-call path: the checker's
        // clones evaluate at the call site, after the written arguments.
        const fills = this.check.defaultArgs.get(expr) ?? [];
        const argCount = expr.args.length + fills.length;
        const count = Math.min(argCount, sig.params.length - 1);
        for (let i = 0; i < count; i++) {
          const paramType = sig.params[i + 1]!.type;
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          const argTemp = this.newTemp(paramType, `arg${i}`);
          this.evalExpr(arg, argTemp);
          args.push(argTemp.index);
        }
        for (let i = count; i < argCount; i++) {
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          this.evalExpr(arg, undefined);
        }
        // The owning receiver is parameter 0: a returned view rooted at it
        // borrows the receiver argument like any other owner argument.
        const borrowedArgs = this.sliceReturnBorrowedArgs(sig, false);
        if (dst !== undefined && dst.wasm !== "none") {
          this.emit({
            k: "call",
            dst: dst.index,
            func: sig.name,
            args,
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
            span: expr.span,
          });
        } else {
          this.emit({
            k: "call",
            func: sig.name,
            args,
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
            span: expr.span,
          });
        }
        return;
      }
    }

    // Trait-object method call: receiver.method(args...) on a `dyn Trait`.
    // The receiver is the box; the call loads the vtable base from box+12,
    // adds the method's declaration index, and dispatches through call_indirect
    // with the box itself as the (consumed) first argument — the vtable thunk
    // forwards the payload to the concrete impl method.
    const dynCall = this.check.dynMethodCalls.get(expr);
    if (dynCall !== undefined && expr.callee.kind === "FieldExpr") {
      const object = (expr.callee as FieldExpr).object;
      const recvTemp = this.newTemp(this.typeOf(object), "dynRecv");
      this.evalExpr(object, recvTemp);
      const args: number[] = [];
      const count = Math.min(expr.args.length, dynCall.paramTypes.length);
      for (let i = 0; i < count; i++) {
        const argTemp = this.newTemp(dynCall.paramTypes[i]!, `arg${i}`);
        this.evalExpr(expr.args[i]!, argTemp);
        args.push(argTemp.index);
      }
      for (let i = count; i < expr.args.length; i++) {
        this.evalExpr(expr.args[i]!, undefined);
      }
      this.emitCallIndirect(recvTemp, args, dynCall.paramTypes, dynCall.returnType, dst, dynCall.methodIndex, expr.span);
      return;
    }

    // Enum constructor call: Some(x) / Option.Some(x) / E.Two(a, b)
    const ctor = this.check.enumCtors.get(expr);
    if (ctor !== undefined) {
      const payloads = ctor.def.variants[ctor.variantIndex]!.payloads;
      if (payloads.length === 0) {
        for (const arg of expr.args) this.evalExpr(arg, undefined);
        if (dst !== undefined) this.emitAllocEnum(ctor, dst, [], expr.span.start);
        return;
      }
      const temps: (IrLocal | undefined)[] = [];
      for (let i = 0; i < payloads.length; i++) {
        const arg = expr.args[i];
        const payloadType = payloads[i]!;
        if (arg === undefined || wasmOf(payloadType) === "none") {
          if (arg !== undefined) this.evalExpr(arg, undefined);
          temps.push(undefined);
          continue;
        }
        temps.push(this.evalToTemp(arg, `payload${i}`));
      }
      for (let i = payloads.length; i < expr.args.length; i++) {
        this.evalExpr(expr.args[i]!, undefined);
      }
      if (dst !== undefined) this.emitAllocEnum(ctor, dst, temps, expr.span.start);
      return;
    }

    // Monomorphized generic function call: the checker resolved the call site
    // to the mangled instance name (for example `id__i32`).
    const genericTarget = this.check.genericCalls.get(expr);
    if (genericTarget !== undefined) {
      const sig = this.check.functions.get(genericTarget);
      if (sig !== undefined) {
        const args: number[] = [];
        // Trailing defaults lower like a plain call's (see the regular-call
        // path below): the checker's clones evaluate at the call site, right
        // after the written arguments.
        const fills = this.check.defaultArgs.get(expr) ?? [];
        const argCount = expr.args.length + fills.length;
        const count = Math.min(argCount, sig.params.length);
        for (let i = 0; i < count; i++) {
          const paramType = sig.params[i]!.type;
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          const argTemp = this.newTemp(paramType, `arg${i}`);
          this.evalExpr(arg, argTemp);
          args.push(argTemp.index);
        }
        for (let i = count; i < argCount; i++) {
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          this.evalExpr(arg, undefined);
        }
        const borrowedArgs = this.sliceReturnBorrowedArgs(sig, false);
        if (dst !== undefined && dst.wasm !== "none") {
          this.emit({
            k: "call",
            dst: dst.index,
            func: sig.name,
            args,
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
          });
        } else {
          this.emit({
            k: "call",
            func: sig.name,
            args,
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
          });
        }
        return;
      }
    }

    // Call through a function-typed value: dispatch via the env object's
    // table slot (call_indirect). The call consumes an env reference, so the
    // callee value itself is dup'd for the call and any further uses keep
    // their own reference.
    const fnCall = this.check.fnCalls.get(expr);
    if (fnCall !== undefined) {
      // Devirtualization fast path: when the callee value is provably a
      // closure object allocated in this frame whose funcref slot never
      // changes (see devirtFacts), call the hoisted body directly with the
      // env object as first argument — skipping the env+12 slot load, the
      // signature-checked call_indirect, and one dup/drop pair. Arguments are
      // evaluated after the env reference is taken, matching the indirect
      // path's order: argument evaluation may move or kill the callee
      // variable, but the call already holds its own reference.
      const direct = expr.callee.kind === "IdentExpr" ? this.devirtTarget(expr.callee.name) : undefined;
      if (direct !== undefined) {
        const envArg = this.readLocal(direct.local, "fnenv");
        if (envArg !== undefined) {
          const args: number[] = [envArg.index];
          const count = Math.min(expr.args.length, fnCall.paramTypes.length);
          for (let i = 0; i < count; i++) {
            const paramType = fnCall.paramTypes[i]!;
            const argTemp = this.newTemp(paramType, `farg${i}`);
            this.evalExpr(expr.args[i]!, argTemp);
            if (wasmOf(paramType) !== "none") args.push(argTemp.index);
          }
          for (let i = count; i < expr.args.length; i++) {
            this.evalExpr(expr.args[i]!, undefined);
          }
          if (dst !== undefined && dst.wasm !== "none") {
            this.emit({ k: "call", dst: dst.index, func: direct.hoisted, args });
          } else {
            this.emit({ k: "call", func: direct.hoisted, args });
          }
          return;
        }
      }
      const calleeTemp = this.evalToTemp(expr.callee, "fncallee");
      const envArg = calleeTemp !== undefined ? this.readLocal(calleeTemp, "fnenv") : undefined;
      if (envArg !== undefined) {
        const args: number[] = [];
        const count = Math.min(expr.args.length, fnCall.paramTypes.length);
        for (let i = 0; i < count; i++) {
          const paramType = fnCall.paramTypes[i]!;
          const argTemp = this.newTemp(paramType, `farg${i}`);
          this.evalExpr(expr.args[i]!, argTemp);
          if (wasmOf(paramType) !== "none") args.push(argTemp.index);
        }
        for (let i = count; i < expr.args.length; i++) {
          this.evalExpr(expr.args[i]!, undefined);
        }
        this.emitCallIndirect(envArg, args, fnCall.paramTypes, fnCall.retType, dst, 0, expr.span);
        return;
      }
      // Ill-typed callee (compile already failed): evaluate for completeness.
      for (const arg of expr.args) this.evalExpr(arg, undefined);
      return;
    }

    // Regular function call
    if (expr.callee.kind !== "IdentExpr") {
      for (const arg of expr.args) this.evalExpr(arg, undefined);
      return;
    }
    // An overload-set call resolves to one member: the checker recorded the
    // winner's mangled name. Without it, the callee's plain name would name
    // the set's first member for every call.
    const resolvedOverload = this.check.overloadCalls.get(expr);
    const sig = this.check.functions.get(
      resolvedOverload ?? (expr.callee as IdentExpr).name,
    );
    if (sig === undefined) {
      for (const arg of expr.args) this.evalExpr(arg, undefined);
      return;
    }

    const args: number[] = [];
    // Trailing defaults: the checker recorded this call's omitted slots (see
    // `defaultArgs`) as fresh clones of the declaration's default
    // expressions. They lower right after the written arguments, in
    // parameter order — the default evaluates AT the call site with the same
    // copy/move law a written argument carries (a defaulted string literal
    // allocates a fresh object per omitting call, exactly like the written
    // literal it stands for), so the RC discipline sees nothing new.
    const fills = this.check.defaultArgs.get(expr) ?? [];
    const argCount = expr.args.length + fills.length;
    const count = Math.min(argCount, sig.params.length);
    for (let i = 0; i < count; i++) {
      const paramType = sig.params[i]!.type;
      const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
      const argTemp = this.newTemp(paramType, `arg${i}`);
      this.evalExpr(arg, argTemp);
      args.push(argTemp.index);
    }
    for (let i = count; i < argCount; i++) {
      const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
      this.evalExpr(arg, undefined);
    }

    // An extern call only READS its heap arguments: the host borrows the
    // objects for the duration of the call, and the module's own reference
    // counting releases them afterwards — so the RC pass must keep the
    // argument slots' ownership exactly as it found it (`borrowArgs`, the
    // same law the borrowed string/bytes runtime twins carry). The call
    // site's span rides along for the cold path where a rich result came
    // back 0: the trap record names this offset (see wasm/emit.ts) — and,
    // in a debug build, every user call's shadow entry names this offset (a
    // release build's emitter never reads it). A rich result in a discarded
    // position still gets a throwaway temp — the host-allocated object needs
    // an owner so the RC pass releases it, and the call site's zero-check
    // needs a slot to test (the closure path does the same for the same
    // reason).
    const isExtern = sig.extern !== undefined;
    // A slice return's owner arguments carry the borrow marks (an extern can
    // never return a slice — the boundary refuses — so the two flags below
    // never combine).
    const borrowedArgs = this.sliceReturnBorrowedArgs(sig, false);
    const target =
      isExtern && dst === undefined && richExternResult(sig.returnType)
        ? this.newTemp(sig.returnType, "externDiscard")
        : dst;
    if (target !== undefined && target.wasm !== "none") {
      this.emit({
        k: "call",
        dst: target.index,
        func: sig.name,
        args,
        ...(isExtern ? { borrowArgs: true } : {}),
        ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
        span: expr.span,
      });
    } else {
      this.emit({
        k: "call",
        func: sig.name,
        args,
        ...(isExtern ? { borrowArgs: true } : {}),
        ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
        span: expr.span,
      });
    }
  }

  private lowerStructLit(expr: StructLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    if (type.kind !== "struct" || dst === undefined) {
      for (const field of expr.fields) this.evalExpr(field.value, undefined);
      if (expr.base !== undefined) this.evalExpr(expr.base, undefined);
      return;
    }
    // A value struct literal is the whole point of the value lane: NO
    // allocation — the fields land in the destination group's consecutive
    // wasm locals (one per scalar member), assembled by `groupInit`.
    if (isValueStruct(type)) {
      this.lowerValueStructLit(expr, type, dst);
      return;
    }
    const structType = type as StructType;
    const fields: IrFieldInit[] = [];
    // The listed inits evaluate in WRITTEN order — the spec's law, the same
    // order call arguments and collection elements evaluate — so a literal
    // with side-carrying inits observes its own spelling, not the struct's
    // field layout. (First occurrence wins; a duplicate name is already a
    // checker error.) Each init lands in a temp first, and the layout-ordered
    // fields array is assembled afterwards: allocStruct addresses every slot
    // by offset, so the array's order carries no evaluation meaning.
    const tempsByName = new Map<string, IrLocal>();
    const evaluated = new Set<string>();
    for (const field of expr.fields) {
      if (evaluated.has(field.name)) continue;
      evaluated.add(field.name);
      const temp = this.evalToTemp(field.value, `field.${field.name}`);
      if (temp !== undefined) tempsByName.set(field.name, temp);
    }
    for (const defField of structType.def.fields) {
      if (defField.size === 0) continue;
      const temp = tempsByName.get(defField.name);
      if (temp === undefined) continue;
      fields.push({
        offset: defField.offset,
        src: temp.index,
        wasm: wasmOf(defField.type) as WasmVal,
      });
    }
    // The struct update's base: evaluated AFTER the listed inits (source
    // order is evaluation order), read field-wise for everything the listed
    // inits leave out. The loadField reads copy — a heap field dups its
    // reference — so the base is not consumed and stays exactly it was.
    if (expr.base !== undefined) {
      const baseTemp = this.evalToTemp(expr.base, "updBase");
      for (const defField of structType.def.fields) {
        if (defField.size === 0) continue;
        if (evaluated.has(defField.name)) continue;
        const wasm = wasmOf(defField.type);
        if (wasm === "none") continue;
        if (baseTemp === undefined) continue; // error recovery: slot stays zeroed
        const copy = this.newTemp(defField.type, `updBase.${defField.name}`);
        this.emit({
          k: "loadField",
          dst: copy.index,
          local: baseTemp.index,
          offset: defField.offset,
          wasm: wasm as WasmVal,
          heap: isHeap(defField.type),
        });
        fields.push({
          offset: defField.offset,
          src: copy.index,
          wasm: wasm as WasmVal,
        });
      }
    }
    this.emit({
      k: "allocStruct",
      dst: dst.index,
      typeId: structType.def.typeId,
      size: structType.def.size,
      fields,
      site: expr.span.start,
    });
  }

  /**
   * Evaluate the receiver of a mut call as a BORROWED place: the root binding
   * (plain local, boxed cell, or boxed capture) and every field step each
   * emit one `borrowed` load, so rc-insert inserts no dup, homes no temp, and
   * the call receives the caller's own pointer with zero RC operations — the
   * two-fewer-RC-ops law the design pins (no retain at the site, no drop in
   * the callee). Returns the IR local holding the borrowed pointer, or
   * undefined when the shape is not a plain root binding plus field steps
   * (the checker's place law admits only those; the undefined path makes the
   * call fall back to the ordinary owned receiver so nothing unsound emits).
   */
  private evalBorrowedReceiver(expr: Expr): number | undefined {
    const steps: FieldExpr[] = [];
    let object = expr;
    while (object.kind === "FieldExpr") {
      steps.unshift(object as FieldExpr);
      object = (object as FieldExpr).object;
    }
    let current: number | undefined;
    if (object.kind === "IdentExpr") {
      const entry = this.lookupEntry((object as IdentExpr).name);
      if (entry === undefined) return undefined;
      if ("capture" in entry) {
        // A `let mut` captured by this closure: both hops are borrowed loads
        // — the env keeps its cell, the cell keeps the value — so the read
        // costs no RC operation and the mutation lands in the shared object.
        if (entry.boxed !== true || entry.valueType === undefined || entry.cellDef === undefined) {
          return undefined; // an immutable capture cannot feed a mut call
        }
        const cell = this.newTemp(entry.type, "mutRecvCell");
        const env = this.currentEnvLocal;
        if (env === undefined || wasmOf(entry.type) === "none") return undefined;
        this.emit({
          k: "loadField",
          dst: cell.index,
          local: env.index,
          offset: entry.offset,
          wasm: wasmOf(entry.type) as WasmVal,
          heap: true,
          borrowed: true,
        });
        const value = this.newTemp(entry.valueType, "mutRecv");
        this.emit({
          k: "loadField",
          dst: value.index,
          local: cell.index,
          offset: entry.cellDef.fields[0]!.offset,
          wasm: wasmOf(entry.valueType) as WasmVal,
          heap: isHeap(entry.valueType),
          borrowed: true,
        });
        current = value.index;
      } else if ("cell" in entry) {
        // Same-frame boxed binding: the frame local owns the cell; one
        // borrowed field read hands over the value's pointer.
        if (wasmOf(entry.valueType) === "none") return undefined;
        const value = this.newTemp(entry.valueType, "mutRecv");
        this.emit({
          k: "loadField",
          dst: value.index,
          local: entry.local,
          offset: entry.cellDef.fields[0]!.offset,
          wasm: wasmOf(entry.valueType) as WasmVal,
          heap: isHeap(entry.valueType),
          borrowed: true,
        });
        current = value.index;
      } else {
        const local = entry as IrLocal;
        if (local.wasm === "none") return undefined;
        const temp = this.newTemp(local.type, "mutRecv");
        this.emit({ k: "loadLocal", dst: temp.index, src: local.index, wasm: local.wasm, borrow: true });
        current = temp.index;
      }
    } else {
      return undefined;
    }
    for (const step of steps) {
      const objType = this.typeOf(step.object);
      if (objType.kind !== "struct") return undefined;
      const field = objType.def.fields.find((f) => f.name === step.field);
      if (field === undefined || field.size === 0) return undefined;
      const temp = this.newTemp(field.type, "mutRecvStep");
      this.emit({
        k: "loadField",
        dst: temp.index,
        local: current!,
        offset: field.offset,
        wasm: wasmOf(field.type) as WasmVal,
        heap: field.heap,
        borrowed: true,
      });
      current = temp.index;
    }
    return current;
  }

  /**
   * Whether the chain carries a heap-`Array` index step: the one step kind
   * that makes a field-write target an indexed PLACE (the element slot holds
   * a pointer to a shared object, so the write lands in the element itself).
   * A slice view's element, a fixed array's (those targets resolve through
   * the group places) and every non-array chain answer false.
   */
  private chainHasHeapIndexStep(expr: Expr): boolean {
    if (expr.kind === "IndexExpr") {
      const objType = this.typeOf(expr.object);
      if (objType.kind === "array" && isHeap(objType.elem)) return true;
      return this.chainHasHeapIndexStep(expr.object);
    }
    if (expr.kind === "FieldExpr") return this.chainHasHeapIndexStep(expr.object);
    return false;
  }

  /**
   * The borrowed evaluation of an indexed PLACE chain — `items[0]`,
   * `items[0].inner`, `grid.rows[i].cells[j]`: a chain with at least one
   * heap-`Array` index step, every step a borrowed read, so writing a field
   * through the result mutates the shared element object with ZERO RC
   * operations on the chain (the mutself2 borrowed-receiver law, extended
   * over index steps). The root binding (or its cell, for a captured `let
   * mut`) keeps its own reference — a `loadLocal borrow` reads it — each
   * field step is a `loadField borrowed` (one plain load, no dup), and each
   * index step is the ordinary bounds-checked `rho_array_get` site flagged
   * `borrowRecv` + `borrowResult`: the check, the data-pointer load and the
   * slot load all expand exactly like an owned element read, minus the dup.
   * The trap record carries the index expression's own span, so a failing
   * bounds check reports the indexing site's file:line:col like every `a[i]`
   * read does.
   *
   * Undefined for every chain the checker-approved shapes cannot produce
   * (no index step, a slice or fixed-array step, a non-heap element, a
   * value-struct field step) — callers fall back to the ordinary owned
   * evaluation, which is semantically identical (the element read yields the
   * shared object's own pointer) and only costs the dup/drop pair.
   */
  private evalBorrowedIndexedPlace(expr: Expr): IrLocal | undefined {
    if (expr.kind === "IndexExpr") {
      const objType = this.typeOf(expr.object);
      if (objType.kind !== "array" || !isHeap(objType.elem)) return undefined;
      const elem = objType.elem;
      let base: number | undefined;
      if (this.chainHasHeapIndexStep(expr.object)) {
        base = this.evalBorrowedIndexedPlace(expr.object)?.index;
      } else {
        // The chain below carries no index step of its own: the binding
        // root (plain local, same-frame cell or captured cell) and the field
        // steps over it are the mut-receiver walk's exact shape.
        base = this.evalBorrowedReceiver(expr.object);
      }
      if (base === undefined) return undefined;
      const idx = this.evalToTemp(expr.index, "elemPlaceIdx");
      if (idx === undefined) return undefined;
      const temp = this.newTemp(elem, "elemPlace");
      const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemPlaceHeap");
      this.emit({
        k: "call",
        dst: temp.index,
        func: `rho_array_get${arrayElemSuffix(elem)}`,
        args: [base, idx.index, heapFlag.index],
        // The receiver is the borrowed chain pointer (never consumed); the
        // result is the borrowed slot word (never dup'd): the whole read
        // leaves every reference exactly where it was.
        borrowRecv: true,
        borrowResult: true,
        span: expr.span,
      });
      return temp;
    }
    if (expr.kind === "FieldExpr") {
      const inner = this.evalBorrowedIndexedPlace(expr.object);
      if (inner === undefined) return undefined;
      const objType = this.typeOf(expr.object);
      if (objType.kind !== "struct") return undefined;
      // A group field (a value struct or fixed array) is inline words of the
      // object — no pointer step to borrow; the value-struct machinery
      // resolves those chains.
      if (objType.def.value === true) return undefined;
      const field = objType.def.fields.find((f) => f.name === expr.field);
      if (field === undefined || field.size === 0 || !field.heap) return undefined;
      const temp = this.newTemp(field.type, "elemPlaceStep");
      this.emit({
        k: "loadField",
        dst: temp.index,
        local: inner.index,
        offset: field.offset,
        wasm: wasmOf(field.type) as WasmVal,
        heap: field.heap,
        borrowed: true,
      });
      return temp;
    }
    return undefined;
  }

  /**
   * A `value struct` literal: assemble the destination GROUP from one scalar
   * temp per member — `groupInit` — with no allocation anywhere. Provided
   * fields evaluate as written; everything the struct update's `..base`
   * leaves out reads member-wise from the base group (a group temp, only
   * read). Fields run in declaration order and each contributes its flat
   * member span (`valueStructFieldSpan`), so the assembled order is exactly
   * `valueStructMembers` order — the order copies, call operands and the
   * parameter ABI all use.
   */
  private lowerValueStructLit(expr: StructLitExpr, type: StructType, dst: IrLocal): void {
    const providedBy = new Map<string, (typeof expr.fields)[number]>();
    for (const field of expr.fields) {
      if (!providedBy.has(field.name)) providedBy.set(field.name, field);
    }
    const baseTemp = expr.base !== undefined ? this.evalToTemp(expr.base, "updBase") : undefined;
    const members: { src: number; wasm: WasmVal }[] = [];
    for (const defField of type.def.fields) {
      const span = valueStructFieldSpan(type.def, defField.name);
      if (span === undefined || span.count === 0) continue;
      const provided = providedBy.get(defField.name);
      if (provided !== undefined) {
        // A provided field of group type: read its members out of the field
        // temp, which is a group of the FIELD's own type — its members index
        // 0..count. (The flat `start` offset lives in the ENCLOSING group's
        // index space; it must never be applied to the field temp's reads.)
        // A scalar field is one entry straight from its temp.
        const temp = this.evalToTemp(provided.value, `field.${defField.name}`);
        if (temp === undefined) {
          for (let i = 0; i < span.count; i++) {
            const member = valueStructMembers(type.def)[span.start + i]!;
            const zero = this.emitZeroOf(member.wasm, `zero.${defField.name}`);
            members.push({ src: zero.index, wasm: member.wasm });
          }
          continue;
        }
        this.pushGroupMembers(temp, defField.type, members, `field.${defField.name}`);
        continue;
      }
      // Missing field: read from the struct update's base (a group of the
      // SAME value-struct type). Error recovery (no base temp) zeroes the
      // members so the emitted module stays valid.
      if (baseTemp === undefined) {
        for (let i = 0; i < span.count; i++) {
          const member = valueStructMembers(type.def)[span.start + i]!;
          const zero = this.emitZeroOf(member.wasm, `zero.${defField.name}`);
          members.push({ src: zero.index, wasm: member.wasm });
        }
        continue;
      }
      const fieldMembers = isGroupType(defField.type)
        ? groupTypeMembers(defField.type)
        : undefined;
      for (let i = 0; i < span.count; i++) {
        const copy = this.newTemp(
          fieldMembers !== undefined ? fieldMembers[i]!.type : defField.type,
          `updBase.${defField.name}`,
        );
        this.emit({
          k: "groupGet",
          dst: copy.index,
          src: baseTemp.index,
          member: span.start + i,
          wasm: (fieldMembers !== undefined ? fieldMembers[i]!.wasm : wasmOf(defField.type)) as WasmVal,
        });
        members.push({
          src: copy.index,
          wasm: (fieldMembers !== undefined ? fieldMembers[i]!.wasm : wasmOf(defField.type)) as WasmVal,
        });
      }
    }
    this.emit({ k: "groupInit", dst: dst.index, fields: members });
  }

  /**
   * Append one flat member entry per member of `type`'s group, reading each
   * out of `temp` (a group of that same type) at its OWN member index `i` —
   * the temp is the field's value, so its member list starts at 0. Used by
   * the value-struct literal for provided nested-group fields.
   */
  private pushGroupMembers(
    temp: IrLocal,
    type: RhoType,
    members: { src: number; wasm: WasmVal }[],
    label: string,
  ): void {
    if (!isGroupType(type)) {
      // A scalar field's temp IS the member.
      members.push({ src: temp.index, wasm: wasmOf(type) as WasmVal });
      return;
    }
    const fieldMembers = groupTypeMembers(type)!;
    for (let i = 0; i < fieldMembers.length; i++) {
      const member = fieldMembers[i]!;
      const copy = this.newTemp(member.type, `${label}.${i}`);
      this.emit({
        k: "groupGet",
        dst: copy.index,
        src: temp.index,
        member: i,
        wasm: member.wasm,
      });
      members.push({ src: copy.index, wasm: member.wasm });
    }
  }

  /** A zero constant of the given wasm width, as a fresh temp. */
  private emitZeroOf(wasm: WasmVal, label: string): IrLocal {
    const temp = this.newTemp(
      wasm === "i64" ? { kind: "prim", name: "i64", wasm: "i64", heap: false } : { kind: "prim", name: "i32", wasm: "i32", heap: false },
      label,
    );
    this.emit({ k: "const", dst: temp.index, wasm, value: 0 });
    return temp;
  }

  /**
   * A tuple literal `(a, b, ...)`: an anonymous struct allocation with the
   * elements packed at their layout offsets — exactly `lowerStructLit`, minus
   * the name. Tuple values are heap objects with the ordinary header, so the
   * RC pass and the drop dispatch treat them like any struct.
   */
  private lowerTupleExpr(expr: TupleExpr, dst: IrLocal | undefined): void {
    if (dst === undefined) {
      for (const elem of expr.elems) this.evalExpr(elem, undefined);
      return;
    }
    const tupleType = this.typeOf(expr);
    if (tupleType.kind !== "struct") return;
    const def = tupleType.def;
    const fields: IrFieldInit[] = [];
    expr.elems.forEach((elem, i) => {
      const slot = def.fields[i];
      if (slot === undefined) return; // error recovery: arity already reported
      const wasm = wasmOf(slot.type);
      if (wasm === "none") {
        this.evalExpr(elem, undefined);
        return;
      }
      const temp = this.evalToTemp(elem, `tuple.${i}`);
      if (temp === undefined) return; // error recovery: slot stays zeroed
      fields.push({ offset: slot.offset, src: temp.index, wasm: wasm as WasmVal });
    });
    this.emit({
      k: "allocStruct",
      dst: dst.index,
      typeId: def.typeId,
      size: def.size,
      fields,
      site: expr.span.start,
    });
  }

  /**
   * A runtime call the literal lowerings emit: the same shape the builtin
   * switch's `emitCall` closure produces (conversions only when one is real,
   * result reinterpretation for f32), factored out so the collection
   * literals route through the identical call discipline — and the identical
   * rc-insert shapes (a heap producer into `dst`, a dup'd receiver per
   * insert that the borrowed-call rewrite folds into the `_b` variants).
   */
  private emitLiteralCall(
    dst: IrLocal | undefined,
    func: string,
    args: number[],
    argConv?: (IrArgConv | undefined)[],
  ): void {
    const call: IrInstr =
      dst !== undefined && dst.wasm !== "none"
        ? { k: "call", dst: dst.index, func, args }
        : { k: "call", func, args };
    if (argConv !== undefined && argConv.some((c) => c !== undefined)) {
      (call as Extract<IrInstr, { k: "call" }>).argConv = argConv;
    }
    this.emit(call);
  }

  /**
   * Hash-table key modes (same table as lowerBuiltinCall): 1 = string object,
   * 2 = Bytes object, 0 = any other primitive riding its raw words.
   */
  /**
   * The composite-key law's walks for one key type, or undefined on the
   * scalar-key path: the checker's synthesis registered the three walks
   * (hash, eq, clone) and the boxed key type (the composite itself, or the
   * equivalent anonymous tuple a `value struct` boxes into) under both the
   * written key type's name and the box's.
   */
  private compositeKeyHelpers(t: RhoType | undefined): KeyHelperSet | undefined {
    if (t === undefined) return undefined;
    return this.check.keyHelpers?.get(typeName(t));
  }

  /**
   * The hash-table key flag one key type carries: a composite key is ALWAYS
   * heap — the slot stores a pointer to the staged (cloned, boxed) key
   * object — so the table's drop walk releases every entry's key and the
   * type tag says key-heap even for a `value struct` key.
   */
  private compositeKeyTableFlag(t: RhoType | undefined): number {
    return this.compositeKeyHelpers(t) !== undefined ? 1 : t !== undefined && isHeap(t) ? 1 : 0;
  }

  /**
   * Stage a composite key for one table operation, from the temp the caller
   * already made: a heap composite is the key as-is; a `value struct` boxes
   * member-wise into the equivalent anonymous tuple (one groupGet per scalar
   * member, one heap tuple the slot stores). The table only ever sees the
   * boxed pointer, so every composite op's key rides ONE i32 argument.
   */
  private stageCompositeKey(
    keyType: RhoType | undefined,
    keyTemp: IrLocal | undefined,
    label: string,
  ): { key: IrLocal; kh: KeyHelperSet } | undefined {
    const kh = this.compositeKeyHelpers(keyType);
    if (kh === undefined || keyTemp === undefined) return undefined;
    let key = keyTemp;
    const members = keyType !== undefined ? groupTypeMembers(keyType) : undefined;
    if (members !== undefined) {
      // A group-shaped key — a value struct or an INLINE enum — rides the
      // table as the equivalent tuple box: the group's members read out
      // member-wise and land at the box tuple's own field offsets.
      const boxDef = (kh.boxType as StructType).def;
      const fields: IrFieldInit[] = [];
      members.forEach((slot, i) => {
        const m = this.newTemp(slot.type, `${label}.member`);
        this.emit({ k: "groupGet", dst: m.index, src: keyTemp.index, member: i, wasm: wasmOf(slot.type) as WasmVal });
        fields.push({ offset: boxDef.fields[i]!.offset, src: m.index, wasm: wasmOf(slot.type) as WasmVal });
      });
      const box = this.newTemp(kh.boxType, `${label}.box`);
      this.emit({ k: "allocStruct", dst: box.index, typeId: boxDef.typeId, size: boxDef.size, fields });
      key = box;
    }
    return { key, kh };
  }

  /**
   * The hash and eq closure one composite table operation carries: the hash
   * reads the staged key through the synthesized `__key_hash` (the callee
   * consumes its own dup'd copy — the staging stays live for the clone), the
   * eq closure allocates over the synthesized `__key_eq` (a capture-less
   * fn-reference thunk the runtime dispatches through).
   */
  private stageCompositeHashEq(
    key: IrLocal,
    kh: KeyHelperSet,
    label: string,
  ): { h: IrLocal; eq: IrLocal } {
    const h = this.newTemp(I32_TYPE, `${label}.hash`);
    // The read rides a loadLocal copy: the hash call and the clone both
    // consume the staging, so each takes its own dup'd reference (rc-insert
    // makes the copy owned and the staging dies at scope end).
    const arg = this.newTemp(I32_TYPE, `${label}.hashArg`);
    this.emit({ k: "loadLocal", dst: arg.index, src: key.index, wasm: "i32" });
    this.emit({ k: "call", dst: h.index, func: kh.hash, args: [arg.index] });
    const eq = this.newTemp(kh.eqFnType, `${label}.eq`);
    this.emitFnRefAlloc({ fnName: kh.eq, fnType: kh.eqFnType }, eq);
    return { h, eq };
  }

  /**
   * The deep copy one composite INSERT stages before the runtime call:
   * `__key_clone` consumes a dup'd read of the staged key and the table
   * stores the fresh copy, so a later write through the caller's reference
   * cannot corrupt the entry.
   */
  private stageCompositeClone(key: IrLocal, kh: KeyHelperSet, label: string): IrLocal {
    const clone = this.newTemp(kh.boxType, `${label}.clone`);
    // The loadLocal copy law: the clone call consumes its own dup'd
    // reference of the staged key (see stageCompositeHashEq).
    const arg = this.newTemp(I32_TYPE, `${label}.cloneArg`);
    this.emit({ k: "loadLocal", dst: arg.index, src: key.index, wasm: "i32" });
    this.emit({ k: "call", dst: clone.index, func: kh.clone, args: [arg.index] });
    return clone;
  }

  /**
   * Unbox one composite table entry for a `value struct` key binding: the
   * slot's key rides the anonymous tuple the operations stage, so the
   * binding loads the tuple's fields (the box def's own offsets, all
   * scalars) into fresh temps and assembles the destination group
   * member-wise. The box temp stays owned by the caller — it dies at the
   * iteration's scope end while the entry's stored copy keeps its own
   * reference.
   */
  private unboxCompositeKey(box: IrLocal, keyType: RhoType, kh: KeyHelperSet, dst: IrLocal, label: string): void {
    const boxDef = (kh.boxType as StructType).def;
    const members: { src: number; wasm: WasmVal }[] = [];
    const vsFields = groupTypeMembers(keyType)!;
    vsFields.forEach((slot: ValueStructMember, i: number) => {
      const m = this.newTemp(slot.type, `${label}.unbox`);
      this.emit({ k: "loadField", dst: m.index, local: box.index, offset: boxDef.fields[i]!.offset, wasm: wasmOf(slot.type) as WasmVal, heap: false });
      members.push({ src: m.index, wasm: wasmOf(slot.type) as WasmVal });
    });
    this.emit({ k: "groupInit", dst: dst.index, fields: members });
  }

  /**
   * The full composite-key staging one literal insertion shares: box (a
   * value struct's group), deep copy, cached hash, eq closure — the exact
   * sequence the `set` builtin's composite path spells, factored for the
   * literal lowerings that reach it from outside the builtin switch.
   */
  private stageLitCompositeKey(
    kh: KeyHelperSet,
    keyType: RhoType | undefined,
    keyTemp: IrLocal,
    label: string,
  ): { clone: IrLocal; h: IrLocal; eq: IrLocal } | undefined {
    const staged = this.stageCompositeKey(keyType, keyTemp, label);
    if (staged === undefined) return undefined;
    const clone = this.stageCompositeClone(staged.key, kh, label);
    const { h, eq } = this.stageCompositeHashEq(staged.key, kh, label);
    return { clone, h, eq };
  }

  private litKeyMode(t: RhoType | undefined): number {
    if (t !== undefined && t.kind === "prim" && t.name === "string") return 1;
    if (t !== undefined && t.kind === "bytes") return 2;
    return 0;
  }

  /**
   * Key arguments for the hash-table runtime, which takes every key as two
   * i32 params (lo, hi) — the same split lowerBuiltinCall performs for i64
   * (lo32/hi32), f32 (bits reinterpretation) and word-typed keys.
   */
  private litKeyArgs(
    keyType: RhoType | undefined,
    keyLocal: IrLocal,
  ): { args: number[]; conv: (IrArgConv | undefined)[] } {
    if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "i64") {
      return { args: [keyLocal.index, keyLocal.index], conv: ["lo32", "hi32"] };
    }
    if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "f32") {
      const zero = this.emitConstI32(0, "keyHi");
      return { args: [keyLocal.index, zero.index], conv: ["f32bits", undefined] };
    }
    const zero = this.emitConstI32(0, "keyHi");
    return { args: [keyLocal.index, zero.index], conv: [undefined, undefined] };
  }

  /**
   * An array literal `[a, b, ...]`: `array_new` into `dst`, then one push per
   * element in written order. Each push dup's the array (the receiver's
   * ordinary read); rc-insert folds the dup+call into the borrowed `_b`
   * variant, so the sequence costs exactly what the equivalent
   * `array_new(); a.push(...)` statements cost. In a discarded position the
   * container is skipped and the elements evaluate for effect (the same law
   * lowerStructLit / lowerTupleExpr follow).
   */
  private lowerArrayLit(expr: ArrayLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    // A fixed-array literal (an array literal spelling under a `[T; N]`
    // expectation): NO allocation — the elements land in the destination
    // group's consecutive wasm locals, assembled by one `groupInit`. The
    // struct literal's written-order law extends here: every element
    // evaluates in WRITTEN order into its temp first, and the member list
    // assembles afterwards — `groupInit` addresses members by index, so the
    // assembly order carries no evaluation meaning (the law is pinned in the
    // value-struct lowering and holds identically here).
    if (isFixArray(type)) {
      if (dst === undefined) {
        for (const e of expr.elems) this.evalExpr(e, undefined);
        return;
      }
      // The repeat spelling `[v; N]`: the ONE value evaluates once into its
      // temps, and the member list assembles N copies of it — the same
      // written-order law with the sharing rule the literal spells: N slots,
      // one evaluation, N value copies.
      if (expr.repeat !== undefined) {
        const def = type.def;
        const members: { src: number; wasm: WasmVal }[] = [];
        const elemType = def.fields[0]?.type ?? ({ kind: "error" } as RhoType);
        const temp = this.evalToTemp(expr.elems[0]!, "arr.rep");
        if (temp === undefined) {
          // Error recovery: zero every member so the module stays valid.
          const all = valueStructMembers(def);
          for (let i = 0; i < expr.repeat.count; i++) {
            for (const m of all) {
              members.push({ src: this.emitZeroOf(m.wasm, "arr.zero.rep").index, wasm: m.wasm });
            }
          }
        } else {
          const perElem: { src: number; wasm: WasmVal }[] = [];
          this.pushGroupMembers(temp, elemType, perElem, "arr.rep");
          for (let i = 0; i < expr.repeat.count; i++) {
            members.push(...perElem);
          }
        }
        this.emit({ k: "groupInit", dst: dst.index, fields: members });
        return;
      }
      const def = type.def;
      const members: { src: number; wasm: WasmVal }[] = [];
      for (let i = 0; i < expr.elems.length; i++) {
        const span = valueStructFieldSpan(def, String(i));
        if (span === undefined || span.count === 0) {
          // A zero-width element (`[unit; N]`) contributes no member; its
          // expression still evaluates (for effect).
          this.evalExpr(expr.elems[i]!, undefined);
          continue;
        }
        const slot = def.fields[i];
        const elemType = slot !== undefined ? slot.type : ({ kind: "error" } as RhoType);
        const temp = this.evalToTemp(expr.elems[i]!, `arr.${i}`);
        if (temp === undefined) {
          // Error recovery (a rejected init): zero the element's members so
          // the emitted module stays valid.
          const all = valueStructMembers(def);
          for (let k = span.start; k < span.start + span.count; k++) {
            const m = all[k]!;
            members.push({ src: this.emitZeroOf(m.wasm, `arr.zero.${i}`).index, wasm: m.wasm });
          }
          continue;
        }
        this.pushGroupMembers(temp, elemType, members, `arr.${i}`);
      }
      this.emit({ k: "groupInit", dst: dst.index, fields: members });
      return;
    }
    const elem = type.kind === "array" ? type.elem : undefined;
    if (dst === undefined) {
      for (const e of expr.elems) this.evalExpr(e, undefined);
      return;
    }
    const elemHeap = elem !== undefined && isHeap(elem);
    const tag = this.emitConstI32(
      elemHeap ? ARRAY_HEAP_TYPE_TAG : elem !== undefined && isByteType(elem) ? ARRAY_BYTE_TYPE_TAG : ARRAY_TYPE_TAG,
      "arrTag",
    );
    this.emitLiteralCall(dst, `rho_array_new${arrayElemSuffix(elem)}`, [tag.index]);
    for (const e of expr.elems) {
      // The receiver read rides the same loadLocal shape a method call's
      // `a.push(v)` produces, so rc-insert's borrowed-call rewrite sees the
      // identical pair (load feeding a collection builtin) and folds it into
      // `rho_array_push_b` when the argument evaluation between the two is
      // provably innocent; otherwise it degrades to the ordinary dup+owned
      // call, which is equally correct.
      const recv = this.newTemp(type, "lit.recv");
      this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(type) as WasmVal });
      const value = this.evalToTemp(e, "lit.elem");
      if (value === undefined) {
        // A unit element cannot occur (the checker unifies against the
        // element type); drop the receiver so the shape stays balanced.
        this.emit({ k: "drop", local: recv.index });
        continue;
      }
      this.emitLiteralCall(
        undefined,
        `rho_array_push${arrayElemSuffix(elem)}`,
        [recv.index, value.index],
        [undefined, this.f32ArgConv(elem)],
      );
    }
  }

  /**
   * A map literal `{k: v, ...}`: `map_new` into `dst`, then one `set` per
   * entry in written order (later entries overwrite earlier ones for a
   * repeated key, exactly like the explicit calls). The dup-per-insert keeps
   * the receiver law identical to `m.set(k, v)`.
   */
  private lowerMapLit(expr: MapLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    const key = type.kind === "map" ? type.key : undefined;
    const val = type.kind === "map" ? type.val : undefined;
    if (dst === undefined) {
      for (const entry of expr.entries) {
        this.evalExpr(entry.key, undefined);
        this.evalExpr(entry.value, undefined);
      }
      return;
    }
    const kh = this.check.keyHelpers?.get(key !== undefined ? typeName(key) : "");
    const kHeap = key !== undefined && (kh !== undefined || isHeap(key));
    const vHeap = val !== undefined && isHeap(val);
    const tagVal =
      kHeap && vHeap
        ? MAP_KVHEAP_TYPE_TAG
        : kHeap
          ? MAP_KHEAP_TYPE_TAG
          : vHeap
            ? MAP_VHEAP_TYPE_TAG
            : MAP_TYPE_TAG;
    const tag = this.emitConstI32(tagVal, "mapTag");
    this.emitLiteralCall(dst, `rho_map_new${wideSlotSuffix(val)}`, [tag.index]);
    for (const entry of expr.entries) {
      const recv = this.newTemp(type, "lit.recv");
      this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(type) as WasmVal });
      const keyTemp = this.evalToTemp(entry.key, "lit.key");
      const value = this.evalToTemp(entry.value, "lit.val");
      if (keyTemp === undefined || value === undefined) continue; // error recovery
      // A composite key stages exactly like the `set` builtin: box (a value
      // struct's group), deep copy, hash, eq closure — then the `_c` call.
      const staged =
        kh !== undefined
          ? this.stageLitCompositeKey(kh, key, keyTemp, "lit")
          : undefined;
      if (staged !== undefined) {
        const vHeapFlag = this.emitConstI32(vHeap ? 1 : 0, "vHeap");
        this.emitLiteralCall(
          undefined,
          `rho_map_set${slotSuffix(val)}_c`,
          [recv.index, staged.clone.index, staged.h.index, staged.eq.index, value.index, vHeapFlag.index],
          [undefined, undefined, undefined, undefined, this.f32ArgConv(val), undefined],
        );
        continue;
      }
      const keyArgs = this.litKeyArgs(key, keyTemp);
      const kStr = this.emitConstI32(this.litKeyMode(key), "kStr");
      const kHeapFlag = this.emitConstI32(kHeap ? 1 : 0, "kHeap");
      const vHeapFlag = this.emitConstI32(vHeap ? 1 : 0, "vHeap");
      this.emitLiteralCall(
        undefined,
        `rho_map_set${slotSuffix(val)}`,
        [
          recv.index,
          ...keyArgs.args,
          value.index,
          kStr.index,
          kHeapFlag.index,
          vHeapFlag.index,
        ],
        [undefined, ...keyArgs.conv, this.f32ArgConv(val), undefined, undefined, undefined, undefined],
      );
    }
  }

  /**
   * A set literal `{a, b, ...}`: `set_new` into `dst`, then one `add` per
   * element in written order (repeats are the set's own no-op, same as the
   * explicit calls). The dup-per-insert keeps the receiver law identical to
   * `s.add(v)`.
   */
  private lowerSetLit(expr: SetLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    const elem = type.kind === "set" ? type.elem : undefined;
    if (dst === undefined) {
      for (const e of expr.elems) this.evalExpr(e, undefined);
      return;
    }
    const kh = this.compositeKeyHelpers(elem);
    const tag = this.emitConstI32(kh !== undefined || (elem !== undefined && isHeap(elem)) ? SET_HEAP_TYPE_TAG : SET_TYPE_TAG, "setTag");
    this.emitLiteralCall(dst, "rho_set_new", [tag.index]);
    for (const e of expr.elems) {
      const recv = this.newTemp(type, "lit.recv");
      this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(type) as WasmVal });
      const value = this.evalToTemp(e, "lit.elem");
      if (value === undefined) continue; // error recovery
      const staged = kh !== undefined ? this.stageLitCompositeKey(kh, elem, value, "lit") : undefined;
      if (staged !== undefined) {
        this.emitLiteralCall(undefined, "rho_set_add_c", [
          recv.index,
          staged.clone.index,
          staged.h.index,
          staged.eq.index,
        ]);
        continue;
      }
      const keyArgs = this.litKeyArgs(elem, value);
      const eStr = this.emitConstI32(this.litKeyMode(elem), "eStr");
      const eHeap = this.emitConstI32(elem !== undefined && isHeap(elem) ? 1 : 0, "eHeap");
      this.emitLiteralCall(
        undefined,
        "rho_set_add",
        [recv.index, ...keyArgs.args, eStr.index, eHeap.index],
        [undefined, ...keyArgs.conv, undefined, undefined],
      );
    }
  }

  /** Block in value position: tail expression goes into `dst`. */
  private lowerValueBlock(block: BlockExpr, dst: IrLocal | undefined): void {
    this.pushScope();
    this.lowerStmtList(block.stmts, block.tail, (t) => this.evalExpr(t, dst));
    if (block.tail === undefined && dst !== undefined) {
      // Unit-valued block in value position (or one the checker typed as the
      // expected type while every statement diverged): write a default so the
      // destination slot is always initialized. The zero must match the
      // destination slot's own wasm type — wasm rejects an i32 store into an
      // i64/f32/f64 local even in statically dead code.
      this.emit({ k: "const", dst: dst.index, wasm: dst.wasm === "none" ? "i32" : dst.wasm, value: 0 });
    }
    this.popScope();
  }

  private lowerIf(expr: IfExpr, dst: IrLocal | undefined, dstPreDeclared: boolean): void {
    // `if let PATTERN = EXPR { ... } else { ... }` is the two-arm match
    // spelled flat: the same dispatch, the else branch playing the wildcard
    // arm (and an `else if let` chain riding it as the arm's IfExpr body).
    // The let pattern's bindings are declared by the test tree exactly like a
    // match arm's, so no new shape exists at the IR level.
    if (expr.letPattern !== undefined) {
      const elseBody: BlockExpr | IfExpr =
        expr.elseBranch ??
        { kind: "BlockExpr", stmts: [], span: expr.thenBranch.span };
      const arms: MatchArm[] = [
        { pattern: expr.letPattern, body: expr.thenBranch, span: expr.letPattern.span },
        {
          pattern: { kind: "WildcardPat", span: elseBody.span },
          body: elseBody,
          span: elseBody.span,
        },
      ];
      this.lowerMatchDispatch(expr.cond, arms, dst);
      return;
    }
    const condTemp = this.evalToTemp(expr.cond, "ifcond");
    if (condTemp === undefined) {
      // Ill-typed condition (compile already failed); lower branches best-effort.
      this.lowerBranchBlock(expr.thenBranch, dst);
      if (expr.elseBranch !== undefined) {
        this.lowerBranchValue(expr.elseBranch, dst);
      }
      return;
    }

    if (dst !== undefined && !dstPreDeclared) {
      this.emit({ k: "declareLocal", local: dst.index });
    }

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => this.lowerBranchBlock(expr.thenBranch, dst));

    const elseList: IrInstr[] = [];
    if (expr.elseBranch !== undefined) {
      this.intoList(elseList, () => this.lowerBranchValue(expr.elseBranch!, dst));
    } else if (dst !== undefined) {
      this.intoList(elseList, () => {
        // Zero of the destination slot's own type (see lowerValueBlock).
        this.emit({ k: "const", dst: dst.index, wasm: dst.wasm === "none" ? "i32" : dst.wasm, value: 0 });
      });
    }

    this.emit({ k: "if", cond: condTemp.index, then: thenList, else: elseList });
  }

  /** Lower a then-branch block, writing its value into `dst`. */
  private lowerBranchBlock(block: BlockExpr, dst: IrLocal | undefined): void {
    this.pushScope();
    this.lowerStmtList(block.stmts, block.tail, (t) => this.evalExpr(t, dst));
    if (block.tail === undefined && dst !== undefined) {
      // Zero of the destination slot's own type (see lowerValueBlock).
      this.emit({ k: "const", dst: dst.index, wasm: dst.wasm === "none" ? "i32" : dst.wasm, value: 0 });
    }
    this.popScope();
  }

  /** Lower an else-branch (block or chained if), writing its value into `dst`. */
  private lowerBranchValue(branch: BlockExpr | IfExpr, dst: IrLocal | undefined): void {
    if (branch.kind === "BlockExpr") {
      this.lowerBranchBlock(branch, dst);
    } else {
      this.lowerIf(branch, dst, true);
    }
  }

  private lowerMatch(expr: MatchExpr, dst: IrLocal | undefined, completedReturns = false): void {
    this.lowerMatchDispatch(expr.scrutinee, expr.arms, dst, completedReturns);
  }

  /**
   * The match dispatch the whole family shares: `match` itself, and the
   * `if let` / `while let` sugar whose bodies arrive as synthesized two-arm
   * lists over the same AST patterns (so the checker's `patternInfo` entries
   * line up). No new wasm shape is introduced by the sugar — this is the
   * match path, unchanged.
   */
  private lowerMatchDispatch(
    scrutinee: Expr,
    arms: MatchArm[],
    dst: IrLocal | undefined,
    completedReturns = false,
  ): void {
    const scrutType = this.typeOf(scrutinee);
    const scrutTemp = this.evalToTemp(scrutinee, "matchScrut");
    if (scrutTemp === undefined) return;

    // The match owns the scrutinee until an arm body consumes the bound values
    // or the enclosing scope drops the match temp.
    const matchLocal = this.newTemp(scrutType, "matchTmp");
    this.emit({ k: "declareLocal", local: matchLocal.index, init: scrutTemp.index });

    if (dst !== undefined) {
      this.emit({ k: "declareLocal", local: dst.index });
    }

    // Find the chain terminator: the first arm whose body always runs (a
    // wildcard or untracked pattern with no live guard). Arms after it are
    // unreachable — the previous recursive build stopped lowering there, so
    // the iterative build skips them the same way.
    let terminator = arms.length;
    for (let i = 0; i < arms.length; i++) {
      const arm = arms[i]!;
      const info = this.check.patternInfo.get(arm.pattern);
      const alwaysMatches = info === undefined || info.kind === "wildcard";
      const guardLive = arm.guard !== undefined && !isUnitType(this.typeOf(arm.guard));
      if (alwaysMatches && !guardLive) {
        terminator = i;
        break;
      }
    }

    // The arm chain is assembled BOTTOM-UP so lowering stays O(1) JS stack
    // per arm no matter how many arms there are (the recursive form nested
    // one closure chain per arm and overflowed the compiler stack around
    // 1000-2000 arms). Each arm emits its own dispatch block into a fresh
    // list: an `armOk` flag (1 = this arm is still live), the pattern-test
    // tree and the guarded body exactly as the recursive shape built them,
    // with every rejection — a failed test node or a false guard — clearing
    // the flag instead of referencing the rest of the chain, and one trailing
    // `if` whose fail branch is the next arm's block. The next arm is
    // therefore referenced exactly once per arm, and an N-arm chain lowers,
    // verifies, and emits in O(N) — the previous per-consumer references
    // doubled a guarded arm's remaining tail (2^k instructions for k guarded
    // arms).
    let failPath: IrInstr[];
    if (terminator < arms.length) {
      const arm = arms[terminator]!;
      failPath = [];
      this.intoList(failPath, () => {
        // A wildcard arm keeps the guard's evaluation when the guard is
        // ill-typed but side-effecting (checker already reported).
        if (arm.guard !== undefined) this.evalExpr(arm.guard, undefined);
        this.emitArmBody(arm, dst);
      });
    } else {
      // Non-exhaustive match (checker already reported): guard the fallthrough.
      failPath = [{ k: "unreachable" }];
    }

    for (let i = terminator - 1; i >= 0; i--) {
      const arm = arms[i]!;
      const info = this.check.patternInfo.get(arm.pattern);
      const armList: IrInstr[] = [];

      // The arm's live flag and the constant it is cleared from. Scalars —
      // no RC interaction.
      const ok = this.newTemp(BOOL_TYPE, "armOk");
      const okTrue = this.newTemp(BOOL_TYPE, "armOkYes");
      const okFalse = this.newTemp(BOOL_TYPE, "armOkNo");
      this.intoList(armList, () => {
        this.emit({ k: "const", dst: okTrue.index, wasm: "i32", value: 1 });
        this.emit({ k: "declareLocal", local: ok.index, init: okTrue.index });
        this.emit({ k: "const", dst: okFalse.index, wasm: "i32", value: 0 });
      });
      const clearOk = (): void => {
        this.emit({ k: "storeLocal", dst: ok.index, src: okFalse.index, wasm: "i32" });
      };

      // Runs once the arm's pattern fully matched, inside the test tree's
      // innermost match continuation so the pattern bindings are still owned
      // by frames that close only after the body ran (their frame-end drops
      // must land after the body consumed them). A false guard clears `ok`
      // instead of referencing the chain.
      const runGuardedBody = (): void => {
        const condTemp = arm.guard !== undefined ? this.evalToTemp(arm.guard, "armGuard") : undefined;
        if (condTemp !== undefined) {
          const thenList: IrInstr[] = [];
          this.intoList(thenList, () => this.emitArmBody(arm, dst));
          const elseList: IrInstr[] = [];
          this.intoList(elseList, clearOk);
          this.emit({ k: "if", cond: condTemp.index, then: thenList, else: elseList });
          return;
        }
        // No guard, or a unit-typed guard (checker already reported) whose
        // evaluation's side effects ran above: the body runs unconditionally.
        this.emitArmBody(arm, dst);
      };

      // The arm's bindings must stay in scope for the guard and the body.
      this.pushScope();
      if (info === undefined || info.kind === "wildcard") {
        this.intoList(armList, runGuardedBody);
      } else {
        this.intoList(armList, () => {
          this.emitPatternTests(
            info,
            { local: matchLocal, type: scrutType },
            runGuardedBody,
            clearOk,
          );
        });
      }
      this.popScope();

      // The arm's single fail branch: every rejection left `ok` at 0, and a
      // completed body leaves it at 1 (skipping the rest of the chain). When
      // the match's value is returned right away, the completed branch ends
      // in an explicit return so every dispatch level structurally
      // terminates (see `evalExpr`'s `completedReturns`): a value-typed body
      // stored the carrier, so the branch returns it; a body the checker
      // typed as diverging (always returns, breaks, or continues) never
      // reaches past itself, so the branch is unreachable.
      let completed: IrInstr[] = [];
      if (completedReturns && dst !== undefined) {
        completed =
          arm.body.kind === "BlockExpr" && blockDiverges(arm.body)
            ? [{ k: "unreachable" }]
            : [{ k: "return", src: dst.index }];
      }
      this.intoList(armList, () => {
        this.emit({ k: "if", cond: ok.index, then: completed, else: failPath });
      });

      failPath = armList;
    }

    this.emitInstrs(failPath);
  }

  /** Append a prebuilt instruction tail to the current emit list. */
  private emitInstrs(instrs: IrInstr[]): void {
    for (const instr of instrs) this.emit(instr);
  }

  /**
   * Emit the test/bind tree for one pattern against `value`.
   *
   * Tests borrow: heap payload slots are dup'd for comparisons, so a rejected
   * arm never consumes (and never drops) the scrutinee. Bindings take a dup'd
   * owned reference per bound slot; the match retains ownership of the
   * scrutinee and releases it when the enclosing scope ends.
   *
   * `bindingTargets` is set while the alternatives of an enclosing or-pattern
   * are being tested: a bind then stores into the or's shared local instead of
   * declaring its own (see the "or" case).
   */
  private emitPatternTests(
    info: PatternInfo,
    value: MatchValue,
    onMatch: () => void,
    onFail: () => void,
    bindingTargets?: Map<string, IrLocal>,
  ): void {
    switch (info.kind) {
      case "wildcard":
        onMatch();
        return;

      case "bind": {
        this.emitPatternBind(info.name, info.type, value, bindingTargets);
        onMatch();
        return;
      }

      case "at": {
        // The sub-pattern tests first; only once it matched does the name
        // bind (the same dup'd owned reference the `bind` case takes) — so
        // a failed sub-pattern never leaves a bound local behind on the
        // fail path, and the guard/body see name and sub-bindings together.
        this.emitPatternTests(
          info.inner,
          value,
          () => {
            this.emitPatternBind(info.name, info.type, value, bindingTargets);
            onMatch();
          },
          onFail,
          bindingTargets,
        );
        return;
      }

      case "slice": {
        this.emitSlicePattern(info, value, onMatch, onFail, bindingTargets);
        return;
      }

      case "lit": {
        const lhs = this.readMatchValue(value, "litScrut");
        const rhs = this.emitPatternLiteral(info);
        if (lhs === undefined || rhs === undefined) {
          // Ill-typed literal (compile already failed): run the body.
          onMatch();
          return;
        }
        const eq = this.newTemp(BOOL_TYPE, "litEq");
        if (isStringType(info.type)) {
          this.emit({ k: "call", dst: eq.index, func: "rho_str_eq", args: [lhs.index, rhs.index] });
        } else {
          const wasm = wasmOf(info.type);
          this.emit({
            k: "binop",
            dst: eq.index,
            op: "eq",
            wasm: wasm === "none" ? "i32" : wasm,
            lhs: lhs.index,
            rhs: rhs.index,
          });
        }
        const thenList: IrInstr[] = [];
        this.intoList(thenList, onMatch);
        const elseList: IrInstr[] = [];
        this.intoList(elseList, onFail);
        this.emit({ k: "if", cond: eq.index, then: thenList, else: elseList });
        return;
      }

      case "range": {
        const lhs = this.readMatchValue(value, "rngScrut");
        if (lhs === undefined) {
          onMatch();
          return;
        }
        const wasm = wasmOf(info.type);
        if (wasm === "none") {
          onMatch();
          return;
        }
        const loTemp = this.newTemp(info.type, "rngLo");
        this.emit({ k: "const", dst: loTemp.index, wasm, value: info.lo });
        const geTemp = this.newTemp(BOOL_TYPE, "rngGe");
        this.emit({
          k: "binop",
          dst: geTemp.index,
          // The unsigned word orders its range unsigned (a u32 pattern's
          // high half reads negative signed — the signed `ge` would admit
          // only bit patterns below 2^31).
          op: irOpForCompare("ge", info.type),
          wasm,
          lhs: lhs.index,
          rhs: loTemp.index,
        });
        const hiTemp = this.newTemp(info.type, "rngHi");
        this.emit({ k: "const", dst: hiTemp.index, wasm, value: info.hi });
        const cmpOp: IrBinOp = irOpForCompare(info.inclusive ? "le" : "lt", info.type);
        const leTemp = this.newTemp(BOOL_TYPE, "rngLe");
        this.emit({
          k: "binop",
          dst: leTemp.index,
          op: cmpOp,
          wasm,
          lhs: lhs.index,
          rhs: hiTemp.index,
        });
        const inTemp = this.newTemp(BOOL_TYPE, "rngIn");
        this.emit({
          k: "binop",
          dst: inTemp.index,
          op: "and",
          wasm: "i32",
          lhs: geTemp.index,
          rhs: leTemp.index,
        });
        const thenList: IrInstr[] = [];
        this.intoList(thenList, onMatch);
        const elseList: IrInstr[] = [];
        this.intoList(elseList, onFail);
        this.emit({ k: "if", cond: inTemp.index, then: thenList, else: elseList });
        return;
      }

      case "struct": {
        // The struct object to read fields from: the scrutinee itself, or a
        // payload slot holding a nested struct value.
        let structLocal = value.local;
        if (value.slot !== undefined) {
          const loaded = this.readMatchValue(value, "sub");
          if (loaded === undefined) {
            onMatch();
            return;
          }
          structLocal = loaded;
        }
        const chainField = (fieldIdx: number): void => {
          if (fieldIdx >= info.fields.length) {
            onMatch();
            return;
          }
          const field = info.def.fields[fieldIdx]!;
          this.emitPatternTests(
            info.fields[fieldIdx]!,
            { local: structLocal, slot: { index: fieldIdx, offset: field.offset }, type: field.type },
            () => chainField(fieldIdx + 1),
            onFail,
            bindingTargets,
          );
        };
        chainField(0);
        return;
      }

      case "variant": {
        // The enum object to tag-test: the scrutinee itself, or a payload
        // slot holding a nested enum value.
        let enumLocal = value.local;
        if (value.slot !== undefined) {
          const loaded = this.readMatchValue(value, "sub");
          if (loaded === undefined) {
            onMatch();
            return;
          }
          enumLocal = loaded;
        }
        const tagTemp = this.newTemp(I32_TYPE, "tag");
        const constTemp = this.newTemp(I32_TYPE, "tagVal");
        const cmpTemp = this.newTemp(BOOL_TYPE, "tagCmp");
        this.emit({ k: "enumTag", dst: tagTemp.index, local: enumLocal.index });
        this.emit({ k: "const", dst: constTemp.index, wasm: "i32", value: info.variantIndex });
        this.emit({
          k: "binop",
          dst: cmpTemp.index,
          op: "eq",
          wasm: "i32",
          lhs: tagTemp.index,
          rhs: constTemp.index,
        });

        const thenList: IrInstr[] = [];
        this.intoList(thenList, () => {
          const chainSlot = (slotIdx: number): void => {
            if (slotIdx >= info.fields.length) {
              onMatch();
              return;
            }
            const slot = info.def.variants[info.variantIndex]!.slots[slotIdx]!;
            this.emitPatternTests(
              info.fields[slotIdx]!,
              { local: enumLocal, slot: { index: slotIdx, offset: slot.offset }, type: slot.type },
              () => chainSlot(slotIdx + 1),
              onFail,
              bindingTargets,
            );
          };
          chainSlot(0);
        });
        const elseList: IrInstr[] = [];
        this.intoList(elseList, onFail);
        this.emit({ k: "if", cond: cmpTemp.index, then: thenList, else: elseList });
        return;
      }

      case "or": {
        this.emitOrPattern(info, value, onMatch, onFail, bindingTargets);
        return;
      }

      case "guarded":
        // Only the arm-level wrapper carries guards; a guarded info never
        // reaches the lowerer (the map stores the raw shape).
        onMatch();
        return;
    }
  }

  /**
   * Bind `name` to the whole value a pattern position matched — the `bind`
   * case's move, factored so the at-binding (`v @ sub`) rides the exact
   * same shapes: the or-pattern's shared local when one encloses, otherwise
   * a fresh arm-scope local declared from the matched value.
   */
  private emitPatternBind(
    name: string,
    type: RhoType,
    value: MatchValue,
    bindingTargets: Map<string, IrLocal> | undefined,
  ): void {
    const shared = bindingTargets !== undefined ? bindingTargets.get(name) : undefined;
    if (shared !== undefined) {
      // Or-pattern alternative: store into the shared binding local
      // declared when the or was entered. The local's scope entry already
      // exists; only the value moves here.
      if (shared.wasm !== "none") {
        const temp = this.readMatchValue(value, `bind.${name}`);
        if (temp !== undefined) {
          this.emit({
            k: "storeLocal",
            dst: shared.index,
            src: temp.index,
            wasm: shared.wasm,
          });
        }
      }
      return;
    }
    const bindLocal = this.makeLocal(type, name, false, false);
    this.declareInScope(name, bindLocal);
    if (bindLocal.wasm !== "none") {
      const temp = this.readMatchValue(value, `bind.${name}`);
      if (temp !== undefined) {
        this.emit({ k: "declareLocal", local: bindLocal.index, init: temp.index });
      } else {
        this.emit({ k: "declareLocal", local: bindLocal.index });
      }
    } else {
      this.emit({ k: "declareLocal", local: bindLocal.index });
    }
  }

  /**
   * A slice pattern: the fixed prefix tests element-wise, the `..rest` tail
   * absorbs (or views) what is left. The length is a RUN-TIME check over the
   * dynamic shapes — a wrong length falls through to the next arm exactly
   * like a false guard (never traps); a fixed array's length is static, so
   * the checker refused the wrong shapes and no check emits at all. Element
   * reads ride the collection's own access helper: the array's checked get
   * (its bounds are already proven by the length check, so the helper's own
   * check never trips), the slice's unchecked expansion through the view's
   * (owner, start + i) words, and the fixed array's plain member reads.
   */
  private emitSlicePattern(
    info: Extract<PatternInfo, { kind: "slice" }>,
    value: MatchValue,
    onMatch: () => void,
    onFail: () => void,
    bindingTargets?: Map<string, IrLocal>,
  ): void {
    const scrutType = value.type;
    const elem = info.elem;

    // One prefix element, read into a fresh temp of the element's own type
    // and handed to the sub-pattern as an ordinary MatchValue.
    const readElement = (read: (dst: IrLocal) => void): MatchValue => {
      const elemT = this.newTemp(elem, "sliceElem");
      read(elemT);
      return { local: elemT, type: elem };
    };

    if (isFixArray(scrutType)) {
      // Static length (checker-verified): every prefix element is a plain
      // member read, the rest absorbs silently — no run-time check at all.
      const chainElement = (i: number): void => {
        if (i >= info.prefix.length) {
          onMatch();
          return;
        }
        const elemMatch = readElement((dst) => {
          const fieldSpan = valueStructFieldSpan(scrutType.def, String(i));
          if (fieldSpan === undefined || fieldSpan.count === 0) return;
          const members = valueStructMembers(scrutType.def);
          for (let k = 0; k < fieldSpan.count; k++) {
            const m = members[fieldSpan.start + k]!;
            this.emit({
              k: "groupGet",
              dst: dst.index,
              src: value.local.index,
              member: fieldSpan.start + k,
              wasm: m.wasm,
              ...(fieldSpan.count > 1 ? { dstMember: k } : {}),
            });
          }
        });
        this.emitPatternTests(
          info.prefix[i]!,
          elemMatch,
          () => chainElement(i + 1),
          onFail,
          bindingTargets,
        );
      };
      chainElement(0);
      return;
    }

    const scrut = this.readMatchValue(value, "sliceScrut");
    if (scrut === undefined) {
      // The checker already reported the site; the arm matches by recovery.
      onMatch();
      return;
    }

    // The CURRENT length: the array's header count at +12 (the same word
    // every collection's len reads), or the view's own window (member 2).
    const lenT = this.newTemp(I32_TYPE, "slicePatLen");
    if (scrutType.kind === "array") {
      this.emit({ k: "loadField", dst: lenT.index, local: scrut.index, offset: 12, wasm: "i32", heap: false });
    } else {
      this.emit({ k: "groupGet", dst: lenT.index, src: scrut.index, member: 2, wasm: "i32" });
    }

    // The run-time length check: with a rest, at least the prefix; without,
    // exactly the prefix. A failure clears the arm's flag — the same
    // fall-through a false guard takes, never a trap.
    const count = this.emitConstI32(info.prefix.length, "slicePatCount");
    const fits = this.newTemp(BOOL_TYPE, "slicePatFits");
    this.emit({
      k: "binop",
      dst: fits.index,
      op: info.rest !== undefined ? "ge" : "eq",
      wasm: "i32",
      lhs: lenT.index,
      rhs: count.index,
    });
    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      const chainElement = (i: number): void => {
        if (i >= info.prefix.length) {
          this.emitRestBinding(info, scrut, lenT, scrutType, bindingTargets);
          onMatch();
          return;
        }
        const idxT = this.emitConstI32(i, "slicePatIdx");
        const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
        const elemMatch = readElement((dst) => {
          if (scrutType.kind === "array") {
            // The array get consumes its receiver (the checked helper's own
            // move-in shape), so every element read dups the scrutinee
            // fresh — the same one-dup-per-access shape `a[i]` lowers to.
            const arr = this.readMatchValue(value, "slicePatArr");
            if (arr === undefined) return;
            this.emit({
              k: "call",
              dst: dst.index,
              func: `rho_array_get${slotSuffix(elem)}`,
              args: [arr.index, idxT.index, heapFlag.index],
              resultConv: this.f32ResultConv(elem),
            });
            return;
          }
          const { owner, addr } = this.emitSliceAccessParts(scrut, idxT, makeSpan(0, 0), false);
          if (isByteType(elem)) {
            this.emit({
              k: "call",
              dst: dst.index,
              func: "rho_bytes_get_unchecked",
              args: [owner.index, addr.index],
              borrowRecv: true,
            });
            return;
          }
          this.emit({
            k: "call",
            dst: dst.index,
            func: `rho_array_get${slotSuffix(elem)}_unchecked`,
            args: [owner.index, addr.index, heapFlag.index],
            borrowRecv: true,
            resultConv: this.f32ResultConv(elem),
          });
        });
        this.emitPatternTests(
          info.prefix[i]!,
          elemMatch,
          () => chainElement(i + 1),
          onFail,
          bindingTargets,
        );
      };
      chainElement(0);
    });
    const elseList: IrInstr[] = [];
    this.intoList(elseList, onFail);
    this.emit({ k: "if", cond: fits.index, then: thenList, else: elseList });
  }

  /**
   * The `..rest` tail's binding: a `Slice[T]` view (owner, start, len) over
   * the matched region's remainder. Over an array the owner word borrows the
   * scrutinee's own reference (the match temp keeps ownership — the same law
   * an `xs[a..b]` view over a binding rides); over a slice the words are the
   * view's own owner and a re-based start, exactly a re-slice's assembly.
   */
  private emitRestBinding(
    info: Extract<PatternInfo, { kind: "slice" }>,
    scrut: IrLocal,
    lenT: IrLocal,
    scrutType: RhoType,
    bindingTargets?: Map<string, IrLocal>,
  ): void {
    if (info.rest?.name === undefined || info.rest.type === undefined) return;
    // An enclosing or-pattern's shared local takes the view (its scope
    // entry exists); otherwise a fresh arm-scope local.
    const shared = bindingTargets !== undefined ? bindingTargets.get(info.rest.name) : undefined;
    const view = shared ?? this.makeLocal(info.rest.type, info.rest.name, false, false);
    if (shared === undefined) {
      this.declareInScope(info.rest.name, view);
      this.emit({ k: "declareLocal", local: view.index });
    }
    const ownerT = this.newTemp(I32_TYPE, "restOwner");
    let startT: IrLocal;
    if (scrutType.kind === "array") {
      this.emit({ k: "loadLocal", dst: ownerT.index, src: scrut.index, wasm: "i32", borrow: true });
      startT = this.emitConstI32(info.prefix.length, "restStart");
    } else {
      this.emit({ k: "groupGet", dst: ownerT.index, src: scrut.index, member: 0, wasm: "i32" });
      const baseT = this.newTemp(I32_TYPE, "restBase");
      this.emit({ k: "groupGet", dst: baseT.index, src: scrut.index, member: 1, wasm: "i32" });
      startT = this.newTemp(I32_TYPE, "restStart");
      this.emit({
        k: "binop",
        dst: startT.index,
        op: "add",
        wasm: "i32",
        lhs: baseT.index,
        rhs: this.emitConstI32(info.prefix.length, "restOff").index,
      });
    }
    const restLenT = this.newTemp(I32_TYPE, "restLen");
    this.emit({
      k: "binop",
      dst: restLenT.index,
      op: "sub",
      wasm: "i32",
      lhs: lenT.index,
      rhs: this.emitConstI32(info.prefix.length, "restOff").index,
    });
    this.emit({
      k: "groupInit",
      dst: view.index,
      fields: [
        { src: ownerT.index, wasm: "i32" },
        { src: startT.index, wasm: "i32" },
        { src: restLenT.index, wasm: "i32" },
      ],
    });
  }

  /**
   * Lower an or-pattern with a shared success path.
   *
   * Binding locals for every name bound across the alternatives are declared
   * once up front (nested or-patterns reuse them via `bindingTargets`); each
   * alternative is then tested in sequence, wrapped in `if (!matched)` so a
   * later alternative never runs after one matched. A matched alternative
   * stores its bindings into the shared locals and sets the flag; the body
   * (and guard) is materialized exactly once, after all alternatives, behind
   * the flag.
   *
   * Why the `!matched` wrappers matter for RC: when two alternatives share a
   * test prefix (`E.Pair(s, 1) | E.Pair(s, 2)`), an alternative can bind a
   * heap payload and then fail on a later slot. The next alternative's store
   * into the shared local sees the merged "maybe owned" state and the rc pass
   * inserts a defensive drop before the overwrite, so the abandoned partial
   * binding is released instead of leaked, and an unassigned slot (holding 0)
   * drops as a no-op. A single body emission also keeps every RC drop of the
   * body in one place.
   */
  private emitOrPattern(
    info: Extract<PatternInfo, { kind: "or" }>,
    value: MatchValue,
    onMatch: () => void,
    onFail: () => void,
    outerTargets: Map<string, IrLocal> | undefined,
  ): void {
    const targets = outerTargets ?? new Map<string, IrLocal>();

    // Hoist one shared local per bound name (alternatives bind the same name
    // set with the same types — checker-enforced). Nested or-patterns find
    // their names already present and reuse these locals.
    const binds: Extract<PatternInfo, { kind: "bind" }>[] = [];
    this.collectOrBindings(info, binds);
    for (const bind of binds) {
      if (targets.has(bind.name)) continue;
      const local = this.makeLocal(bind.type, bind.name, false, false);
      this.emit({ k: "declareLocal", local: local.index });
      targets.set(bind.name, local);
      this.declareInScope(bind.name, local);
    }

    const flag = this.newTemp(BOOL_TYPE, "orMatched");
    this.emit({ k: "declareLocal", local: flag.index });

    for (const alt of info.alts) {
      const altList: IrInstr[] = [];
      this.intoList(altList, () => {
        this.emitPatternTests(
          alt,
          value,
          () => {
            const hit = this.newTemp(I32_TYPE, "orHit");
            this.emit({ k: "const", dst: hit.index, wasm: "i32", value: 1 });
            this.emit({ k: "storeLocal", dst: flag.index, src: hit.index, wasm: "i32" });
          },
          () => {
            // Fall through to the next alternative; the sequence continues
            // with the next emitted instruction.
          },
          targets,
        );
      });
      const tryTemp = this.newTemp(BOOL_TYPE, "orTry");
      this.emit({ k: "unop", dst: tryTemp.index, op: "not", wasm: "i32", src: flag.index });
      this.emit({ k: "if", cond: tryTemp.index, then: altList, else: [] });
    }

    // Shared success path: the guard and body run once, with whichever
    // alternative's bindings are in the shared locals.
    const thenList: IrInstr[] = [];
    this.intoList(thenList, onMatch);
    const elseList: IrInstr[] = [];
    this.intoList(elseList, onFail);
    this.emit({ k: "if", cond: flag.index, then: thenList, else: elseList });
  }

  /** Collect the shared bindings of an or-pattern; nested ors are transparent. */
  private collectOrBindings(
    info: PatternInfo,
    out: Extract<PatternInfo, { kind: "bind" }>[],
  ): void {
    switch (info.kind) {
      case "bind":
        if (!out.some((b) => b.name === info.name)) out.push(info);
        return;
      case "variant":
      case "struct":
        for (const field of info.fields) this.collectOrBindings(field, out);
        return;
      case "or":
        for (const alt of info.alts) this.collectOrBindings(alt, out);
        return;
      case "at":
        // The at-binding joins the shared set exactly like a bind of its
        // whole value, beside whatever its sub-pattern binds.
        if (!out.some((b) => b.name === info.name)) {
          out.push({ kind: "bind", name: info.name, type: info.type });
        }
        this.collectOrBindings(info.inner, out);
        return;
      case "slice":
        for (const elemInfo of info.prefix) this.collectOrBindings(elemInfo, out);
        if (info.rest?.name !== undefined && info.rest.type !== undefined) {
          if (!out.some((b) => b.name === info.rest!.name)) {
            out.push({ kind: "bind", name: info.rest.name, type: info.rest.type });
          }
        }
        return;
      case "guarded":
        this.collectOrBindings(info.inner, out);
        return;
      default:
        return;
    }
  }

  /** Read the matched value into a fresh temp (dup'd when heap-typed). */
  private readMatchValue(value: MatchValue, label: string): IrLocal | undefined {
    if (value.slot === undefined) {
      return this.readLocal(value.local, label);
    }
    const wasm = wasmOf(value.type);
    if (wasm === "none") return undefined;
    const temp = this.newTemp(value.type, label);
    this.emit({
      k: "loadPayload",
      dst: temp.index,
      local: value.local.index,
      slot: value.slot.index,
      offset: value.slot.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(value.type),
    });
    return temp;
  }

  /** Build the literal value a `lit` pattern compares against. */
  private emitPatternLiteral(info: Extract<PatternInfo, { kind: "lit" }>): IrLocal | undefined {
    const lit = info.lit;
    const wasm = wasmOf(info.type);
    if (wasm === "none") return undefined;
    const temp = this.newTemp(info.type, "litPat");
    switch (lit.kind) {
      case "IntLitExpr":
        this.emit({
          k: "const",
          dst: temp.index,
          wasm,
          value: wasm === "i64" ? lit.value : Number(lit.value),
        });
        return temp;
      case "FloatLitExpr":
        // The emitter rounds to the literal's target width (f32/f64), the
        // same rounding the scrutinee expression got, so equal spellings
        // compare equal; NaN never compares equal to any literal.
        this.emit({ k: "const", dst: temp.index, wasm, value: lit.value });
        return temp;
      case "BoolLitExpr":
        this.emit({ k: "const", dst: temp.index, wasm: "i32", value: lit.value ? 1 : 0 });
        return temp;
      case "CharLitExpr":
        this.emit({ k: "const", dst: temp.index, wasm: "i32", value: lit.value });
        return temp;
      case "StringLitExpr": {
        const entry = this.addString(lit.value);
        this.emit({ k: "loadStaticString", dst: temp.index, dataOffset: entry.offset, len: entry.len });
        return temp;
      }
    }
  }

  /** Evaluate an arm body once its pattern has matched, writing `dst` if present. */
  private emitArmBody(arm: MatchArm, dst: IrLocal | undefined): void {
    this.pushScope();
    if (dst !== undefined) {
      const bodyType = this.typeOf(arm.body);
      if (isUnitType(bodyType)) {
        this.evalExpr(arm.body, undefined);
        // Zero of the destination slot's own type (see lowerValueBlock).
        this.emit({ k: "const", dst: dst.index, wasm: dst.wasm === "none" ? "i32" : dst.wasm, value: 0 });
      } else if (arm.body.kind === "BlockExpr" && blockDiverges(arm.body)) {
        // The body always exits (return/break/continue), so it produces no
        // value: run it for its effects and leave the carrier untouched. The
        // zero-store the value path would emit sits after the body's `return`,
        // where the RC verifier skips it as unreachable — a later arm's
        // completed path or the code after the match would then read a
        // carrier that is uninitialized on every merged live path (E0900).
        this.evalExpr(arm.body, undefined);
      } else {
        const bodyTemp = this.evalToTemp(arm.body, "armBody");
        if (bodyTemp !== undefined) {
          this.emit({
            k: "storeLocal",
            dst: dst.index,
            src: bodyTemp.index,
            wasm: wasmOf(bodyType) as WasmVal,
          });
        }
      }
    } else {
      this.evalExpr(arm.body, undefined);
    }
    this.popScope();
  }
}

/** The value a pattern is being tested against: a local, or an enum payload slot. */
interface MatchValue {
  /** Local holding the scrutinee or the enum object owning the slot. */
  local: IrLocal;
  /** Defined when the value lives at `local + offset` (enum payload slot). */
  slot?: { index: number; offset: number };
  /** Type of the value being matched. */
  type: RhoType;
}

/**
 * Whether a type is a rich boundary value (string, Bytes, Array[byte]) — the
 * extern result kinds whose pointer enters the module owned (strong RC 1, the
 * allocator's) and whose 0 return means allocation failure. The shared table
 * is `boundaryAbiValue` (abi.ts); this wrapper narrows it to the rich row.
 */
function richExternResult(type: RhoType): boolean {
  const value = boundaryAbiValue(type);
  return value !== undefined && value.kind !== "scalar";
}

/**
 * The IR stub for an extern declaration: the declared signature with no body,
 * carrying the wasm import pair. The emitter turns reachable stubs into
 * import entries and binds their call sites by name; the IR passes see an
 * empty body and have nothing to transform. The stub's params carry
 * `heap: false` even for the rich kinds: a heap flag would make the balance
 * verifier demand a release no body ever performs, and the stub names no
 * frame — the borrow law for a rich parameter lives at the CALL SITES (rc.ts
 * keeps their argument slots' ownership because the lowerer marks the call
 * `borrowArgs`), not in a callee that does not exist.
 */
function externStub(sig: FnSignature): IrFunc {
  const params: IrLocal[] = sig.params.map((param, index) => ({
    index,
    name: param.name,
    type: param.type,
    wasm: wasmOf(param.type),
    heap: false,
    isParam: true,
    isTemp: false,
  }));
  const stated = sig.requires ?? [];
  return {
    name: sig.name,
    params,
    locals: params,
    retType: sig.returnType,
    wasmRet: wasmOf(sig.returnType),
    body: [],
    declSpan: sig.nameSpan,
    ...(stated.length > 0 ? { requires: stated } : {}),
    extern: { module: sig.extern!.module, name: sig.extern!.name },
  };
}

/**
 * Lower a checked module into IR.
 */
export function lowerModule(
  check: CheckResult,
  opts?: { debug?: boolean | "full"; coverage?: boolean; source?: string; path?: string },
): IrModule {
  const debugFull = opts?.debug === "full";
  const debugOn = opts?.debug === true || debugFull;
  const covOn = opts?.coverage === true;
  const lowerer = new Lowerer(
    check,
    debugOn,
    opts?.source !== undefined || opts?.path !== undefined
      ? { ...(opts?.source !== undefined ? { text: opts.source } : {}), ...(opts?.path !== undefined ? { path: opts.path } : {}) }
      : undefined,
    debugFull,
    covOn,
  );
  const funcs: IrFunc[] = [];

  for (const name of check.fnOrder) {
    const sig = check.functions.get(name)!;
    const decl = check.fnDecls.get(name);
    if (decl === undefined) {
      // An extern: no rho body to lower — the import stub takes its place.
      if (sig.extern !== undefined) funcs.push(externStub(sig));
      continue;
    }
    funcs.push(lowerer.lowerFunction(decl, sig));
  }

  // Hoist closure bodies after user functions. Lowering a body can itself
  // claim new closure sites (closures inside closures), so iterate until
  // every pending site is hoisted.
  let hoistIndex = 0;
  while (hoistIndex < lowerer.pendingClosures.length) {
    funcs.push(lowerer.lowerClosureBody(lowerer.pendingClosures[hoistIndex++]!));
  }
  funcs.push(...lowerer.hoistedFuncs);

  // The debug build's shadow call stack names every frame: intern each
  // lowered function's name as a pool literal (deduplicated — same-string
  // names share one object, and a name that collides with a source literal
  // shares that literal's object; only the bytes are ever read) and record
  // where the bytes live. The emitter reads the map when the trace
  // instrumentation is on; a release build interns nothing and pushes no
  // entries, keeping the module byte-identical to the unchecked shape.
  const traceNames = debugOn ? new Map<string, { ptr: number; len: number }>() : undefined;
  if (traceNames !== undefined) {
    for (const fn of funcs) {
      if (traceNames.has(fn.name)) continue;
      const entry = lowerer.addPoolString(fn.name);
      // +20 skips the pool string object's header (strong_rc, weak_rc, type
      // tag, len, capacity — the layout addString lays out) to the UTF-8
      // bytes the trace entry names.
      traceNames.set(fn.name, { ptr: STRING_POOL_BASE + entry.offset + 20, len: entry.len });
    }
  }

  // The instrumented build's step hook (debugFull): the shadow frames that
  // collected sites, laid out into one contiguous region of 8-byte slots
  // per spillable local, block per frame. A program with no statement
  // boundaries collects no frames, records no stub and no debug info — the
  // build stays byte-identical to the plain debug build (the invariant
  // todo 42 pins).
  let debugInfo: IrModule["debugInfo"] = undefined;
  if (debugFull && lowerer.stepFrames.length > 0) {
    // The step extern: the synthetic stub joins the funcs and the emitter
    // imports it like any reachable extern declaration. The (frame, stmt)
    // ids cross as the import's two i32 parameters — the host names a stop
    // from the call alone, no section decode needed — so the hook's
    // signature is fixed: `rho_debug.step(i32, i32) -> ()`.
    const stepStub = (): IrFunc => {
      const i32Type: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
      const frameParam: IrLocal = {
        index: 0,
        name: "frame",
        type: i32Type,
        wasm: "i32",
        heap: false,
        isParam: true,
        isTemp: false,
      };
      const stmtParam: IrLocal = {
        index: 1,
        name: "stmt",
        type: i32Type,
        wasm: "i32",
        heap: false,
        isParam: true,
        isTemp: false,
      };
      return {
        name: DEBUG_STEP_FUNC,
        params: [frameParam, stmtParam],
        locals: [frameParam, stmtParam],
        retType: check.ctx.unit,
        wasmRet: "none",
        body: [],
        extern: { module: DEBUG_STEP_MODULE, name: DEBUG_STEP_FIELD },
      };
    };
    const existing = funcs.find((fn) => fn.name === DEBUG_STEP_FUNC);
    if (existing === undefined) {
      funcs.push(stepStub());
    } else if (
      existing.extern === undefined ||
      existing.extern.module !== DEBUG_STEP_MODULE ||
      existing.extern.name !== DEBUG_STEP_FIELD ||
      existing.params.length !== 0
    ) {
      throw new Error("internal: 'rho_debug.step' is reserved for the runtime's step hook");
    }
    let cursor = 0;
    for (const frame of lowerer.stepFrames) {
      frame.base = cursor;
      cursor += frame.locals.length * 8;
    }
    debugInfo = { shadowBytes: cursor, frames: lowerer.stepFrames };
  }

  // The coverage build's statement map (covOn): the sites the lowering
  // stamped, in stamp order — site i answers counter word i. A build whose
  // program carries no statement boundaries records none and stays
  // byte-identical to the plain release shape, the same law the step hook
  // keeps for its frames.
  const coverage: IrModule["coverage"] =
    covOn && lowerer.coverageSites.length > 0 ? { stmts: lowerer.coverageSites } : undefined;

  return {
    structs: check.ctx.structDefs(),
    enums: check.ctx.enumDefs(),
    closures: check.ctx.closureDefs(),
    cells: check.ctx.cellDefs(),
    funcs,
    table: lowerer.table,
    stringPool: {
      bytes: lowerer.poolBytes,
      entries: new Map(
        Array.from(lowerer.poolEntries.entries()).map(([value, entry]) => [
          value,
          { offset: entry.offset, len: entry.len, bytes: [] as number[] },
        ]),
      ),
    },
    heapStart: align16(STRING_POOL_BASE + lowerer.poolBytes.length),
    ...(traceNames !== undefined ? { traceNames } : {}),
    ...(debugInfo !== undefined ? { debugInfo } : {}),
    ...(coverage !== undefined ? { coverage } : {}),
  };
}

function align16(n: number): number {
  return Math.ceil(n / 16) * 16;
}

/** Strong-rc sentinel marking a static pool object as immortal: dup and drop
 * see it and return without touching the object (wasm/emit.ts). */
const IMMORTAL_RC = 0x7fffffff;

/** Four little-endian bytes of one i32 value. */
function i32LeBytes(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

export type { IrModule, IrFunc, IrInstr, IrLocal } from "./ir.js";
export { STRING_POOL_BASE };
export type { Pattern, MatchArm };
