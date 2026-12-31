// Shared constants, small helpers and interfaces of the lowering pass.

import {
  AssignOp,
  BinaryOp,
  BreakStmt,
  ClosureExpr,
  ContinueStmt,
  Expr,
  ForStmt,
  LoopExpr,
  Stmt,
  WhileStmt,
} from "../ast.js";
import { ClosureCapture } from "../checker.js";
import { boundaryAbiValue } from "../abi.js";
import type { Span } from "../span.js";
import {
  InterpPieceKind,
  IrBinOp,
  IrLocal,
  NarrowLaw,
} from "../ir.js";
import {
  ARRAY_BYTE_TYPE_TAG,
  ARRAY_HALF_TYPE_TAG,
  ARRAY_HEAP_TYPE_TAG,
  ARRAY_TYPE_TAG,
  ARRAY_WIDE_TYPE_TAG,
  ClosureDef,
  FnType,
  inlineEnumGuardSlots,
  RhoType,
  StructDef,
  WasmVal,
  isHalfFloat,
  valueStructMembers,
  wasmOf,
  SimdLanes,
  simdFamilyOf,
} from "../types.js";
import { SIMD_FAMILY_OPERATORS } from "../checker/surfaces.js";
import { UnboxedStructLayout, groupArrayLayout, unboxedStructLayout } from "../grouparray.js";

/**
 * The byte stride between consecutive elements of a fixed array's def — the
 * distance the `rho_fix_*g` helpers multiply the runtime index by. Uniform
 * by construction (every field has the same type), read off the first two
 * elements' offsets; a one-element array never multiplies a passing index by
 * it (only index 0 survives the length check), so the whole data span is a
 * safe stand-in there.
 */
export function fixArrayElementStride(def: StructDef): number {
  const fields = def.fields;
  if (fields.length >= 2) return fields[1]!.offset - fields[0]!.offset;
  const members = valueStructMembers(def);
  const last = members[members.length - 1];
  if (last === undefined) return 4;
  return last.offset + last.size;
}

/**
 * The lowering's named frame-budget refusal (E0400): a function the checker
 * admitted whose own spelling lowers to a frame past the substrate's
 * declared-local budget (`INLINE_LOCALS_CEILING`, 45000 slots — the engines
 * cap one function at 50000 declared locals and the pass pipeline's bounded
 * additions reserve the 5000-slot gap, the same product law the inliner's
 * splice gate enforces on its own growth). Before this refusal the frame
 * the LOWERER hands the pipeline from the source's own spelling was the one
 * uncovered face of that product law — the splice gates covered the
 * inliner's, escape's and OIR adoption's growth only, so a perfectly typed
 * program (`let a = [0i32; 30000]`, 90002 declared slots in `main`) died at
 * the engine's own validation with no rho diagnostic, span or cure. The
 * abort carries the declaration's name span and the measured count; the
 * compile driver (`compileChecked`) maps it to the E0400 diagnostic. The
 * checker's per-array width law (E0220, `FIXED_ARRAY_MAX_ELEMENTS`) names
 * the single-huge-array face first; this refusal is the class's backstop —
 * several lawful arrays whose frames sum past the budget.
 */
export class FrameBudgetAbort extends Error {
  constructor(
    /** The refused function's name (`main`, the impl method's spelling). */
    readonly fnName: string,
    /** The declaration's name span — the diagnostic's location. */
    readonly declSpan: Span,
    /** The frame's measured declared-local slot count (params excluded). */
    readonly slots: number,
    message: string,
  ) {
    super(message);
  }
}


/** The exact smallest-normal constants for the is_normal builtin: comparison
 * against these pins the IEEE category (see FLOAT_CLASS_OPS in checker.ts). */
export const F32_MIN_NORMAL = 1.1754943508222875e-38;
export const F64_MIN_NORMAL = 2.2250738585072014e-308;

/**
 * The instrumented build's step hook: the IR name of the synthetic extern
 * the lowering adds and the (module, field) wasm import pair it binds. The
 * name uses the module-qualified extern spelling, so a source-level
 * `extern "rho_debug" fn step` declaration would collide with it — the
 * module reserves the `rho_debug` import namespace for the runtime (see
 * lowerModule, which reuses an existing stub only when its signature is
 * exactly `() -> ()`).
 */
export const DEBUG_STEP_FUNC = "rho_debug.step";
export const DEBUG_STEP_MODULE = "rho_debug";
export const DEBUG_STEP_FIELD = "step";

/** The wasm widths a step-site spill can carry in one 8-byte slot: the
 * scalars plus the heap pointers (themselves i32). v128 and the "none"
 * placeholder never spill. */
export function isStepSpillableWasm(w: WasmVal | "none"): w is WasmVal {
  return w === "i32" || w === "i64" || w === "f32" || w === "f64";
}


/**
 * Byte offset of a static pool string's UTF-8 data inside its object: the
 * same layout a heap string carries (strong_rc, weak_rc, type tag, len, cap,
 * side-index slot — six words; see Lowerer.addString and the heap layout in
 * ir.ts). The assertion builtins put the DATA address in the trap record, so
 * a host reads the message bytes without walking the object header.
 */
export const STATIC_STRING_DATA_OFFSET = 24;

export const BINARY_IR_OP: Record<BinaryOp, IrBinOp> = {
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
export function irOpForRightShift(left: RhoType): IrBinOp {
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
export function irOpForCompare(op: "lt" | "le" | "gt" | "ge", type: RhoType): IrBinOp {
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
export function irOpForDivRem(op: "/" | "%", type: RhoType): IrBinOp {
  if (!isUnsignedWord(type)) return op === "/" ? "div" : "rem";
  return op === "/" ? "udiv" : "urem";
}

/**
 * The lane-typed SIMD surface's builtin operator per (operator, family) —
 * the same table the checker judged the operands with. Answers undefined
 * for the operators a family does not carry (`%`, an integer `/`, the bit
 * and shift forms on the floats); the checker refused those sites, so the
 * lowering never sees them — the undefined is the internal checksum.
 */
export function simdLaneBinOp(op: string, lanes: SimdLanes): IrBinOp | undefined {
  const surface = SIMD_FAMILY_OPERATORS.get(lanes)?.get(op);
  if (surface === undefined) return undefined;
  // The surface's camelCase SimdOp names and the IR's snake_case binop
  // names are one mechanical conversion (i16x8Q15MulrSatS's q15mulr
  // spelling is the one exception, and no operator reaches it).
  return surface.replace(/([A-Z])/g, "_$1").toLowerCase() as IrBinOp;
}

/** The per-lane neg of a float family (the integer families have none). */
export function simdLaneNegOp(lanes: SimdLanes): import("../ir.js").IrUnOp {
  return lanes === "f32x4" ? "f32x4_neg" : "f64x2_neg";
}

/** The IR operator each compound assignment lowers to (except `=` and string `+=`). */
export function irOpForCompoundAssign(op: AssignOp, targetType: RhoType): IrBinOp | undefined {
  // The typed SIMD surface first: a family place keeps its own family's
  // ops (`v += w` on an F32x4 local is f32x4_add; `/=` and `%=` refuse at
  // the checker, so the undefined here is the checksum).
  const lanes = simdFamilyOf(targetType);
  if (lanes !== undefined) {
    return simdLaneBinOp(op.slice(0, -1), lanes);
  }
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
 * The narrow-result law of a primitive: byte masks to 8 bits, u16 to 16,
 * i8/i16 sign-extend to 8/16 — the byte masking law generalized. u32 and
 * u64 answer undefined (an i32/i64 word already holds their value).
 */
export function narrowLawOf(type: RhoType): NarrowLaw | undefined {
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
export function masksByteResult(op: BinaryOp): boolean {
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

export function isByteType(type: RhoType): boolean {
  return type.kind === "prim" && type.name === "byte";
}

export function isUnitType(type: RhoType): boolean {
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
export function slotSuffix(type: RhoType | undefined): string {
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
 * friends): the scalar width suffixes (`slotSuffix`'s table), the half-packed `2` for the
 * 16-bit float storage types (two bytes per element), or the group
 * family's `g` + width-letter suffix when the element is a value struct or
 * fixed array — the inline form whose helpers carry real bodies with
 * multi-value results (see grouparray.ts). Every `rho_array_*` call site
 * names its helpers through this one function, so the scalar and the inline
 * families can never drift apart at a call site.
 */
export function arrayElemSuffix(type: RhoType | undefined): string {
  if (type !== undefined) {
    if (isHalfFloat(type)) return "2";
    // An unboxed-struct element spells the `s` family's suffix: the
    // construction helpers (new/new_cap/fill) share the GROUP family's
    // bodies at the same stride (the object law is the value-struct law),
    // while push/pop/get/set take the `s` markers the sites name beside
    // this suffix.
    const ub = unboxedArrayElem(type);
    if (ub !== undefined) return ub.layout.suffix;
    const layout = groupArrayLayout(type);
    if (layout !== undefined) return layout.suffix;
  }
  return slotSuffix(type);
}

/**
 * The runtime type tag an `Array[T]` object carries in its header word: the
 * tag IS the disposal walk's element width (the walk recycles the element
 * buffer at cap * the width the tag names), so the decision lives in this one
 * function beside `arrayElemSuffix` — the same single-sourcing law — and a
 * call site cannot name an allocation width the walk cannot see. Heap elements
 * ride the heap-array tag (word-pointer slots, the walk drops each); wide
 * i64/u64/f64 elements ride their own tag (cap * 8 recycling — the shared
 * scalar tag would state cap * 4, one class below the block's bump
 * reservation, stranding it under churn); the half-packed and byte-packed
 * storage types carry theirs (cap * 2 / cap * 1); everything else is the
 * plain scalar tag's word slots. Group-typed elements (value structs, fixed
 * arrays, inline enums) share the plain tag: their stride is never below one
 * word, so the walk's cap * 4 statement stays at or below the true capacity
 * (see grouparray.ts).
 */
export function arrayElemTag(elem: RhoType | undefined, elemHeap: boolean): number {
  // An unboxed-struct element carries its own minted tag: the disposal
  // walk's per-shape branch releases the elements' heap-field handles and
  // recycles the buffer at cap * stride (the true statement -- the walk
  // reads the stride off the shape the tag names). The tag is minted at
  // the checker's Array choke point, so every site that resolves the
  // element type sees it.
  if (elem !== undefined && elemHeap && unboxedArrayElem(elem) !== undefined) {
    return unboxedArrayElem(elem)!.tag;
  }
  // A GUARDED group element carries its own minted tag: the disposal walk's
  // per-shape branch releases each element's guarded handle words under the
  // element tag's guard and recycles the buffer at cap * stride. The gate
  // is the MINT, never the heap flag: a guarded inline enum is a pure VALUE
  // (isHeap answers false — the whole guarded lever's point), so gating on
  // `elemHeap` here skipped this branch for exactly the enums it names and
  // every Array[E] allocated under the plain scalar tag — the walk's
  // guarded arm was dead code and a guard-array death released no element
  // word (every payload leaked; the buffer also recycled at cap * 4, one
  // class below the true cap * stride).
  if (elem !== undefined && elem.kind === "enum" && elem.def.guardedArrayTag !== undefined) {
    return elem.def.guardedArrayTag;
  }
  if (elem !== undefined && elemHeap) return ARRAY_HEAP_TYPE_TAG;
  if (elem !== undefined) {
    if (isWideSlotElem(elem)) return ARRAY_WIDE_TYPE_TAG;
    if (isHalfFloat(elem)) return ARRAY_HALF_TYPE_TAG;
    if (isByteType(elem)) return ARRAY_BYTE_TYPE_TAG;
  }
  return ARRAY_TYPE_TAG;
}

/**
 * The variant mask one guarded group ELEMENT carries (the g-family call
 * sites' trailing word — the plain family passes its no-op heap flag
 * there), or undefined for every other element: `inlineEnumGuardSlots`'s
 * mask names the variants whose payload slot holds a heap handle.
 */
export function guardedGroupElemMask(elem: RhoType | undefined): number | undefined {
  if (elem === undefined || elem.kind !== "enum" || elem.def.inline !== true) return undefined;
  const slots = inlineEnumGuardSlots(elem.def);
  return slots.length > 0 ? slots[0]!.mask : undefined;
}

/** Whether the type's Wasm representation is one of the 8-byte slots (i64, u64, f64). */
function isWideSlotElem(type: RhoType): boolean {
  const wasm = wasmOf(type);
  return wasm === "i64" || wasm === "f64";
}

/**
 * Suffix for the map-VALUE helpers (`rho_map_set` / `rho_map_get` and their
 * `_c` / `_o` / `_co` flavors): a map's value rides a full hash-table slot,
 * so a byte value is a scalar word. `slotSuffix`'s byte-packed `1` is the
 * Array[byte]-storage row (one byte per element; the snapshot helpers take
 * it for their byte-packed RESULT arrays), and the map runtime carries no
 * such row — a map naming `rho_map_set1` dies at emit (`has no function
 * index`). i64 keeps `8`, f64 `8f`, every other narrow type the unsuffixed
 * word form.
 */
export function mapValueSuffix(type: RhoType | undefined): string {
  if (type !== undefined && isByteType(type)) return "";
  return slotSuffix(type);
}

/**
 * Suffix for the hash-table helpers that depend only on the slot byte width —
 * `rho_map_new8` / `rho_map_has8` / `rho_map_remove8` and the snapshot `_v8`
 * table-stride marker. Both wide value types (i64, f64) share the one `8`
 * body; narrow values — a byte value included, whose slot is a full word
 * (see `mapValueSuffix`) — keep the unsuffixed form.
 */
export function wideSlotSuffix(type: RhoType | undefined): string {
  return mapValueSuffix(type) === "" ? "" : "8";
}

export const BOOL_TYPE: RhoType = { kind: "prim", name: "bool", wasm: "i32", heap: false };
export const I32_TYPE: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
export const I64_TYPE: RhoType = { kind: "prim", name: "i64", wasm: "i64", heap: false };
export const BYTE_TYPE: RhoType = { kind: "prim", name: "byte", wasm: "i32", heap: false };
export const CHAR_TYPE: RhoType = { kind: "prim", name: "char", wasm: "i32", heap: false };
export const F64_TYPE: RhoType = { kind: "prim", name: "f64", wasm: "f64", heap: false };
export const F32_TYPE: RhoType = { kind: "prim", name: "f32", wasm: "f32", heap: false };
export const STRING_TYPE: RhoType = { kind: "prim", name: "string", wasm: "i32", heap: true };
export const BYTES_TYPE: RhoType = { kind: "bytes" };

// The object words the no-snapshot `for` loops read directly (the layouts
// live in wasm/emit.ts — HT_CAP / HT_MOD and STR_LEN there; the behavioral
// tests pin the correspondence, so drift turns red):
// - the table's slot count and modification counter, read once at loop entry
//   (the counter again per iteration for the fail-fast check);
// - the string's byte length, the decode-in-place loop's window.
export const HT_OBJ_CAP = 16;
export const HT_OBJ_MOD = 32;
export const STR_OBJ_LEN = 12;

/** Closure object offset of the hoisted body's funcref-table slot. */
export const CLOSURE_SLOT_OFFSET = 12;

export function isStringType(type: RhoType): boolean {
  return type.kind === "prim" && type.name === "string";
}

/** The cell struct behind a boxed capture's env slot type (a struct type). */
export function cellDefOf(type: RhoType): StructDef | undefined {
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

/**
 * One registered `defer`: the action statement as written (an expression
 * statement over a call, or an assignment) plus the operand captures taken
 * when the `defer` statement ran — operand expression -> the frame local
 * holding the value it answered at the defer. The exits replay the statement
 * with the substitutions in force, so the operands are read from exactly the
 * values the defer captured.
 */
export interface DeferReg {
  stmt: Stmt;
  subst: Map<Expr, IrLocal>;
  /**
   * The unwind build's pad-flag local: one i32 per registration,
   * set 1 at the `defer` statement, set 0 before every natural replay, so
   * the trap landing pad's guarded replay (the same action re-lowered
   * behind `if (padFlag)`) runs exactly the registrations whose natural
   * exit has not executed yet. Undefined in an abort build — the pad does
   * not exist there.
   */
  padFlag?: number;
}

/**
 * One block's defer frame: the registrations in statement order, and the
 * parent frame's registration count when this frame was pushed. The parent
 * count is what keeps the exit walk position-true — a `return` inside a
 * nested block runs only the registrations lexically before it in each
 * enclosing block, and the nested frame's push time is exactly the cut.
 */
export interface DeferFrame {
  regs: DeferReg[];
  parentCount: number;
}

export interface LoopCtx {
  kind:
    | "while"
    | "forRange"
    | "forArray"
    | "forTable"
    | "forString"
    | "forZip"
    | "forDynamic"
    | "forIterator";
  /** forRange: the counter local; forArray: the index local. */
  cursor?: IrLocal | undefined;
  /**
   * forDynamic and forIterator: the loop's iterator — the streaming walk's
   * bridge (`dynamic__iter`'s answer) bound once, or the user iterator the
   * loop owns as its `mut` binding (`next(mut self)` advances it in place).
   */
  iterator?: IrLocal | undefined;
  /**
   * forDynamic only: the step wrapper (`dynamic__next`'s { value, done }
   * object, re-bound per step — the RC reinit law drops the previous wrapper
   * at the re-bind) and the scalar done flag the condition reads.
   */
  stepWrap?: IrLocal | undefined;
  doneLocal?: IrLocal | undefined;
  /**
   * forIterator only: the pull's answer (`Option[Item]`, re-bound per step by
   * the same RC reinit law) and the mangled `next` the steps call. The
   * condition reads the Option's tag against the `None` tag; the body binds
   * the loop variable from the payload.
   */
  stepOpt?: IrLocal | undefined;
  nextMangled?: string | undefined;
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
  /**
   * The body block's defer frame while the body lowers (`lowerStmtBlock`
   * records it when `lowerStmtList` pushes the frame). A `break`/`continue`
   * targets this frame: the exits emit the registrations of every frame from
   * the innermost up to and including this one — the blocks the jump leaves —
   * and nothing outside the loop.
   */
  bodyFrame?: DeferFrame | undefined;
  /**
   * async fn steps only: the back-edge action a `continue` runs before
   * branching — the state-word reset (and, for an async `for`, the cursor
   * step and the header's one-shot flag clear) the natural loop bottom emits.
   * The loop ctx keeps `kind: "while"` so the ordinary desugared-for step
   * never runs over the wrong representation.
   */
  asyncBackEdge?: (() => void) | undefined;
}

/**
 * One labeled jump (`break label;` / `continue label;`) found in a subtree:
 * `target` is the loop statement the checker resolved the label to, and
 * `plain` records that the target is the innermost loop at the site — such a
 * jump needs no flag, a single branch does the whole job.
 */
export interface LabeledJumpSite {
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
export interface LabelFlags {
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
export interface CaptureSlot {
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
export interface CellSlot {
  cell: true;
  /** IrLocal index holding the cell pointer. */
  local: number;
  /** Type of the boxed value (the variable's declared type). */
  valueType: RhoType;
  /** Layout of the cell struct (its single field's offset and drop info). */
  cellDef: StructDef;
}

export type ScopeEntry = IrLocal | CaptureSlot | CellSlot;

/**
 * A closure expression site awaiting hoisting into its own module-level
 * function `(env, params...) -> ret`.
 */
export interface PendingClosure {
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
export const FORMATTER_FOR_KIND: Record<InterpPieceKind, string> = {
  str: "",
  i32: "rho_fmt_i32",
  byte: "rho_fmt_byte",
  u32: "rho_fmt_u32",
  u64: "rho_fmt_u64",
  i64: "rho_fmt_i64",
  char: "rho_fmt_char",
};

export function textFormatter(type: RhoType): string | undefined {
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
export function printDirectHelper(type: RhoType): string | undefined {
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



/** The value a pattern is being tested against: a local, or an enum payload slot. */
export interface MatchValue {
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
export function richExternResult(type: RhoType): boolean {
  const value = boundaryAbiValue(type);
  return value !== undefined && value.kind !== "scalar";
}



export function align16(n: number): number {
  return Math.ceil(n / 16) * 16;
}

/** Strong-rc sentinel marking a static pool object as immortal: dup and drop
 * see it and return without touching the object (wasm/emit.ts). */
export const IMMORTAL_RC = 0x7fffffff;

/** Four little-endian bytes of one i32 value. */
export function i32LeBytes(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

// ---------------------------------------------------------------------------
// The unboxed heap-struct array element (the struct-array lever): the one
// resolver every lowering site shares. `unboxedArrayElem` answers the
// element's layout, its minted array tag and the boxed twin's identity --
// the facts the `s` runtime family's call sites spell -- and `undefined`
// keeps the element on the boxed pointer-array law. The tag is minted at
// the checker's Array choke point (items.ts), so a qualifying struct's
// first `Array[S]` mention registers the shape before any site asks.
// ---------------------------------------------------------------------------

interface UnboxedElemInfo {
  layout: UnboxedStructLayout;
  /** The Array[S] object's runtime tag (the walk's per-shape branch key). */
  tag: number;
  /** The boxed twin's type tag (get/pop allocate it). */
  structTypeId: number;
  /** The boxed twin's aligned byte size. */
  structSize: number;
}

/** The unboxed element facts for one Array element type, or undefined. */
export function unboxedArrayElem(elem: RhoType | undefined): UnboxedElemInfo | undefined {
  if (elem === undefined || elem.kind !== "struct") return undefined;
  const tag = elem.def.unboxedArrayTag;
  if (tag === undefined) return undefined;
  const layout = unboxedStructLayout(elem);
  if (layout === undefined) return undefined;
  return { layout, tag, structTypeId: elem.def.typeId, structSize: elem.def.size };
}

// The boundary reach predicates live in ../grouparray.ts (the one shared
// law the checker's signature refusals and the lowering's conversion layer
// both read); this re-export keeps the lowering call sites' one import.
export { boundaryReachesUnboxedArray } from "../grouparray.js";

/** The `s`-family helper name one operation and layout spell. A GUARDED layout spells its variant mask in a `_m<num>` segment (the bodies read it as a constant — the name IS the layout law, mask included; the parse cannot otherwise state a mask). */
export function unboxedHelperName(kind: "push" | "pop" | "get" | "set", layout: UnboxedStructLayout, unchecked: boolean): string {
  const op = kind === "push" ? "pushs" : kind === "pop" ? "pops" : kind === "get" ? "gets" : "sets";
  const mask = layout.nestedGuards !== undefined && layout.nestedGuards.length > 0 ? `_m${layout.nestedGuards[0]!.mask}` : "";
  return "rho_array_" + op + layout.suffix + mask + (unchecked ? "_unchecked" : "");
}
