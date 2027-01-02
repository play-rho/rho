/**
 * `rc-insert` pass: makes reference-count ownership explicit in the IR by
 * inserting `Dup` / `Drop` style instructions for heap-allocated values
 * (structs, enums, strings), plus `verifyRcBalance`, a static IR balance
 * checker that validates ownership discipline after insertion.
 *
 * Ownership model:
 *  - Every heap-typed local slot holds at most one owned reference.
 *  - Reading a heap local bumps the refcount (`dup`) and yields a new owned slot.
 *  - Consuming instructions (call args, stores, returns, field/payload writes)
 *    take ownership (the source slot is zeroed at emission after the move).
 *  - Every slot initialized within a scope is dropped exactly once at scope end
 *    (or earlier on reassignment / return / break / continue).
 *  - Drops are null-safe at runtime (rho_drop(0) is a no-op), so conservative
 *    insertions on partially-initialized paths remain correct.
 *
 * Heap object header (8 bytes as per spec): strong_rc: u32, weak_rc: u32,
 * followed by a u32 runtime type tag used by rho_drop for field disposal.
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";
import { EnumDef, EnumType, RhoType, StructType, fieldAtOffset, groupReachesGuardedEnum, groupTypeMembers, inlineEnumGuardSlots, isGuardedInlineEnum, isGuardedSpanRowType, typeName, valueStructFieldSpan } from "./types.js";
import { Span } from "./span.js";
import { walkInstrs } from "./irwalk.js";

/**
 * Runtime calls whose receiver is only read, never stored anywhere. When
 * rc-insert can prove the receiver local keeps its own reference across the
 * call, it replaces the `dup receiver; call` pair with a single call to the
 * `<name>_b` borrowed variant — the body is identical except it skips the
 * final receiver drop, cutting two RC operations and the drop's header branch
 * per call. The names must match the `_b` entries in
 * packages/compiler/src/wasm/emit.ts (`borrowDefs` and the borrowed wide
 * variants); the borrowed name is always the owned name plus `_b`, with the
 * width suffixes (`8`, `8f`, `_v8`) staying in their usual places.
 */
const BORROW_RECEIVER: ReadonlySet<string> = new Set([
  // The WASI seam's address primitive: the buffer's pointer word is read
  // (the load of the data pointer at +20), never owned — the caller keeps
  // its reference and drops the buffer on its own schedule. Without the
  // entry the raw call would look like an owning move and strand the
  // buffer at the first fold site.
  "rho_raw_bytes_ptr",
  // Word-slot collection helpers.
  "rho_array_push",
  "rho_array_pop",
  "rho_array_get",
  "rho_array_set",
  "rho_array_len",
  // String length: the same receiver law as the collection lens (the callee
  // reads the count at +12 and drops its argument), so a read loop's
  // `s.len()` borrows exactly like `a.len()`.
  "rho_str_len",
  "rho_bytes_push",
  "rho_bytes_get",
  "rho_bytes_set",
  "rho_bytes_len",
  "rho_map_set",
  "rho_map_get",
  // The inline-enum lookup flavors: the same receiver law, the flat
  // (tag, value) answer — see wasm/emit.ts's `_o` group.
  "rho_map_get_o",
  "rho_map_get8_o",
  "rho_map_get8f_o",
  "rho_map_has",
  "rho_map_len",
  "rho_set_add",
  "rho_set_has",
  "rho_set_len",
  "rho_map_remove",
  "rho_set_remove",
  "rho_set_elems",
  "rho_map_keys",
  "rho_map_values",
  // Per-slot walkers (the no-snapshot Map/Set `for` loops): the loop owns
  // the receiver across the whole walk, so every walker call inside the body
  // borrows it.
  "rho_ht_live",
  "rho_ht_key",
  "rho_ht_key8",
  "rho_ht_val",
  "rho_ht_val8",
  "rho_ht_val8f",
  // The no-snapshot string `for` decode step: the loop keeps its string
  // across the whole walk, so every per-character call borrows it.
  "rho_str_decode_at",
  // Wide i64 (`8`) variants; `rho_map_has8` / `rho_map_remove8` serve f64
  // tables too (only the slot stride differs).
  "rho_array_push8",
  "rho_array_pop8",
  "rho_array_get8",
  "rho_array_set8",
  // Byte-packed Array[byte] (`1`) variants; byte elements are scalars, so
  // the same no-dup law as the word-slot arrays applies.
  "rho_array_push1",
  "rho_array_pop1",
  "rho_array_get1",
  "rho_array_set1",
  // Byte-element snapshots build a byte-packed Array[byte]; the receiver law
  // is the word variants'.
  "rho_set_elems1",
  "rho_map_keys1",
  "rho_map_values1",
  "rho_map_set8",
  "rho_map_get8",
  "rho_map_has8",
  "rho_map_remove8",
  "rho_set_elems8",
  "rho_map_keys8",
  "rho_map_keys_v8",
  "rho_map_keys8_v8",
  "rho_map_values8",
  // Wide f64 (`8f`) variants.
  "rho_array_push8f",
  "rho_array_pop8f",
  "rho_array_get8f",
  "rho_array_set8f",
  "rho_map_set8f",
  "rho_map_get8f",
  "rho_map_values8f",
  // Unchecked element access (`getUnchecked`/`setUnchecked` builtins and the
  // range-analysis-elided sites, renamed before rc-insert runs): the same
  // receiver law as the checked twins, so they borrow the same way. The blind
  // `_b` suffix produces `rho_array_get_unchecked_b` and friends, which are the
  // names the emitter's borrowed-variant table carries.
  "rho_array_get_unchecked",
  "rho_array_set_unchecked",
  "rho_bytes_get_unchecked",
  "rho_bytes_set_unchecked",
  "rho_array_get8_unchecked",
  "rho_array_set8_unchecked",
  "rho_array_get8f_unchecked",
  "rho_array_set8f_unchecked",
  "rho_array_get1_unchecked",
  "rho_array_set1_unchecked",
  // SIMD window loads/stores (std/simd): scalar windows over the array
  // families and Bytes — the same no-dup receiver law as the scalar access
  // helpers. The blind `_b` suffix produces the borrowed twins.
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
  ...["f64x2_gdd", "i64x2_gjj", "f32x4_gff", "i32x4_gii"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
    `rho_simd_bytes_load_${l}`,
    `rho_simd_bytes_store_${l}`,
  ]),
  ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => `rho_simd_bytes_load_${e}`),
  // The typed scalar loads/stores over byte storage: the same no-dup
  // receiver law as the scalar access helpers, all three carriers — the
  // blind `_b` suffix produces the borrowed twins.
  ...["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [
    `rho_bytes_load_${f}`,
    `rho_bytes_store_${f}`,
  ]),
  // The escape-hatch spellings borrow exactly like their checked twins.
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"].flatMap((l) => [
    `rho_simd_load_${l}_unchecked`,
    `rho_simd_store_${l}_unchecked`,
  ]),
  ...["f64x2_gdd", "i64x2_gjj", "f32x4_gff", "i32x4_gii"].flatMap((l) => [
    `rho_simd_load_${l}_unchecked`,
    `rho_simd_store_${l}_unchecked`,
  ]),
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
    `rho_simd_bytes_load_${l}_unchecked`,
    `rho_simd_bytes_store_${l}_unchecked`,
  ]),
  ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => `rho_simd_bytes_load_${e}_unchecked`),
  ...["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [
    `rho_bytes_load_${f}_unchecked`,
    `rho_bytes_store_${f}_unchecked`,
  ]),
]);

/**
 * How far ahead rc-insert looks for the call that consumes a would-be receiver
 * temp. Argument evaluation sits between the receiver read and the call, so a
 * handful of loads/consts is normal; anything further out is left on the owned
 * path.
 */
const BORROW_SCAN_LIMIT = 64;

/**
 * Two-heap-operand runtime calls that only READ both operands, mapped to their
 * borrowed twins. `a == b` on strings lowers to two operand temps (dups of the
 * source locals) feeding `rho_str_eq`, whose body drops both copies — four RC
 * operations per comparison. When rc-insert can prove an operand temp holds no
 * reference the callee must release — a dup of a kept local, or an owned temp
 * whose single reference a post-call drop releases instead — the call moves to
 * the borrowed twin the hash tables already use, which reads the operands
 * without dropping them (see `tryBorrowArgs`). The owned names must keep their
 * fixed-runtime entries and the borrowed twins must exist in
 * packages/compiler/src/wasm/emit.ts (`runtimeDefs`); unlike the single-arg
 * set these borrowed names are not `_b`-suffixed, so the mapping is explicit.
 */
const BORROW_ARGS: ReadonlyMap<string, string> = new Map([
  // `rho_str_eq_borrow` is the hash-table key comparator: byte-wise string
  // equality, no drops. The owned twin's body is exactly this plus two drops.
  ["rho_str_eq", "rho_str_eq_borrow"],
]);

/**
 * The seam's address primitive and its borrowed twin: calls the emit INLINES
 * (`RAW_INLINE` in wasm/emit/fe-access.ts — one load of the object's data
 * pointer at +20, no runtime body), so no callee-side drop ever runs for
 * them. The heap argument is read, not consumed — the slot keeps its
 * reference and drops at its own scope's end, the same law the verifier's
 * raw-primitive case keeps. Consuming here would suppress the dup'd temp's
 * frame-end drop while the inline emits none, stranding the buffer (the
 * shape a mut method's `raw_bytes_ptr(self.scratch)` lowers to: loadField +
 * dupReg + call, which the load-local `_b` rewrite cannot reach).
 */
const RAW_PTR_READS: ReadonlySet<string> = new Set(["rho_raw_bytes_ptr", "rho_raw_bytes_ptr_b"]);

/**
 * The ownership bookkeeping for one heap-typed slot.
 *
 * `borrowed` is the mut-self receiver's state: the parameter entered the
 * callee as a BORROWED view of the caller's object and must leave as it
 * entered — zero drops in the callee, zero retains at the site. The frame-end
 * drop skips borrowed slots and the verifier treats a borrowed slot alive at
 * exit as balanced (both its diagnoses key on owned slots). Reads of a
 * borrowed slot dup like reads of an owned one (every mention is a read;
 * `return self` hands the other party its own owning reference), and the
 * last-use move refuses the slot (its reference is the caller's to keep).
 */
type SlotState = "uninit" | "owned" | "consumed" | "maybe" | "borrowed";

interface Frame {
  /**
   * `cond` marks a while condition's implicit block: like a `loop` frame it
   * re-runs every iteration, which the last-use move guard must see (its
   * slots die at the condition's frame end each time, but a slot homed
   * OUTSIDE it would be consumed on the first iteration and read-as-null on
   * the second). Control never targets it, so only the inserter reads it.
   */
  kind: "func" | "block" | "loop" | "scope" | "cond";
  /** Heap slots whose home is this frame, in initialization order. */
  slots: number[];
  /**
   * The frame's push order (monotonic per inserter). The bulk drop walks'
   * boundary test reads it: `dropFramesUpTo` must drop every slot-bearing
   * frame at or above the nearest `loop`/`scope` frame, and a stamp per
   * frame answers that over the slot-bearing list alone, without walking
   * the whole stack to find the boundary frame's index.
   */
  seq: number;
  /**
   * A `scope` frame only: the merge of every `leaveBlock` exit's post-release
   * slot state. The region's honest continuation is this merge folded with
   * the fall-through state, because a body whose every path leaves through
   * `leaveBlock` never falls through and never runs a branch merge — the
   * shared map would otherwise carry the last walked branch's state, where
   * slots consumed on every live landing path can still read unresolved.
   */
  leaveState?: Map<number, SlotState>;
  /**
   * A `loop` frame only: the function-frame slot list snapshotted before the
   * loop's condition walked. A guarded group slot first homed AFTER this
   * snapshot (in the condition or the body) is the loop's own per-iteration
   * word: its fill runs every iteration but the function-frame home releases
   * only once, so the walk releases it at the condition's frame end and the
   * body's end each iteration (and on a `brk`/`continue` exit) instead — the
   * first-assignment-in-loop half of the fn-frame home law, which the
   * re-store overwrite drop (setHome's comment) can only serve for slots
   * first homed BEFORE the loop.
   */
  fnSlotsAtEntry?: number[];
}

interface WalkResult {
  instrs: IrInstr[];
  terminated: boolean;
}

/**
 * One instruction list whose transformed instructions are being produced.
 * `RcInserter.walk` drives a stack of these instead of recursing: lowered
 * match arms nest one `if` per arm, so the tree's depth grows with the arm
 * count and the recursive form overflowed the compiler stack on very large
 * matches. A child frame carries the `job` its parent resumes with once the
 * child's list is exhausted.
 */
interface WalkFrame {
  /** The instruction list this frame is walking. */
  instrs: IrInstr[];
  /** Index of the next instruction to process. */
  i: number;
  /** Transformed instructions produced so far. */
  out: IrInstr[];
  /** Whether control cannot continue past this list. */
  terminated: boolean;
  /**
   * Slot states at this list's entry. An `if` branch gets a clone; a `while`'s
   * condition and body phases share the parent's map, like the recursive form.
   */
  state: Map<number, SlotState>;
  /** The frame that spawned this one; undefined for the root frame. */
  parent: WalkFrame | undefined;
  /** How the parent consumes this frame's result. */
  onDone: WalkJob | undefined;
}

/** What a parent frame does when a spawned child list finishes. */
type WalkJob =
  | {
      kind: "ifThen";
      instr: Extract<IrInstr, { k: "if" }>;
      /** The else branch's cloned entry state, taken at the `if`. */
      elseState: Map<number, SlotState>;
    }
  | {
      kind: "ifElse";
      instr: Extract<IrInstr, { k: "if" }>;
      thenRes: WalkResult;
      thenDrops: IrInstr[];
      /** The then branch's state after its frame-end drops. */
      thenState: Map<number, SlotState>;
    }
  | { kind: "whileCond"; instr: Extract<IrInstr, { k: "while" }> }
  | {
      kind: "whileBody";
      instr: Extract<IrInstr, { k: "while" }>;
      entryState: Map<number, SlotState>;
      /** The walked condition instructions plus their frame-end drops. */
      condInstrs: IrInstr[];
    }
  | { kind: "scopeBody"; instr: Extract<IrInstr, { k: "blockScope" }> }
  | {
      kind: "switchArm";
      instr: Extract<IrInstr, { k: "switch" }>;
      /** The arm walked next: the cases in order, then the fallback. */
      arm: number;
      /** Every branch starts from the switch's own cloned entry state. */
      entryState: Map<number, SlotState>;
      /** The arm bodies in walk order (cases, then fallback), built once. */
      arms: IrInstr[][];
      /** Finished arms, in arm order: result, post-drop state, drops. */
      done: { res: WalkResult; state: Map<number, SlotState>; drops: IrInstr[] }[];
    };

/**
 * One instruction list being verified. `RcVerifier.walk` drives a stack of
 * these for the same reason as `RcInserter.walk`; slot/field state lives in
 * the verifier's instance fields, so a frame only carries control state and
 * the `job` its parent resumes with.
 */
interface VerifyFrame {
  /** The instruction list this frame is walking. */
  instrs: IrInstr[];
  /** Index of the next instruction to process. */
  i: number;
  /** Whether control cannot continue past this list. */
  terminated: boolean;
  /**
   * Whether a `brk` ran on the path that terminated this list — the mark a
   * loop's body leaves when EVERY path exited through `break`. A brk lands
   * AFTER the loop (control passes it), unlike a `return` (the function) or
   * a `continue` (the loop head), so the loop's successor stays reachable
   * and the enclosing frame must not count as terminated.
   */
  sawBrk: boolean;
  /**
   * Whether the path that terminated this list ended HARD — through a
   * `return` or an `unreachable`, instructions that hand control to
   * nothing. The mark a region body leaves when its fall-through is dead:
   * a block whose body ended `unreachable` has no landing after the block
   * (the Wasm `unreachable` is inside the block), so the enclosing list's
   * tail is unreachable exactly as a bare `return`'s tail is. A `leaveBlock`
   * never sets it (its branch lands after the block), nor does a `brk` or
   * a `continue` (each lands at a live continuation).
   */
  hardEnd: boolean;
  /** The frame that spawned this one; undefined for the root frame. */
  parent: VerifyFrame | undefined;
  /** How the parent consumes this frame's result. */
  onDone: VerifyJob | undefined;
  /**
   * A region body's frame only: the merge of every `leaveBlock` exit's slot
   * state. The region's honest continuation is this merge folded with the
   * fall-through state, because a body whose every path leaves through
   * `leaveBlock` never falls through and never runs a branch merge — the
   * shared map would otherwise carry the last walked branch's state, where
   * slots consumed on every live landing path can still read unresolved.
   */
  leaveState?: Map<number, SlotState>;
}

/** What a parent frame does when a spawned verifier child list finishes. */
type VerifyJob =
  | {
      kind: "ifThen";
      instr: Extract<IrInstr, { k: "if" }>;
      /** The saved entry state `walkBranch` restores before the else walk. */
      savedState: Map<number, SlotState>;
    }
  | {
      kind: "ifElse";
      instr: Extract<IrInstr, { k: "if" }>;
      savedState: Map<number, SlotState>;
      thenRes: { terminated: boolean; hardEnd: boolean };
      /** The then branch's exit state, copied out of this.state. */
      thenState: Map<number, SlotState>;
    }
  | { kind: "whileCond"; instr: Extract<IrInstr, { k: "while" }> }
  | {
      kind: "whileBody";
      instr: Extract<IrInstr, { k: "while" }>;
      entryState: Map<number, SlotState>;
    }
  | { kind: "scopeBody" }
  | {
      kind: "switchArm";
      instr: Extract<IrInstr, { k: "switch" }>;
      /** The arm walked next: the cases in order, then the fallback. */
      arm: number;
      /** Every branch starts from the switch's own cloned entry state. */
      entryState: Map<number, SlotState>;
      /** The arm bodies in walk order (cases, then fallback), built once. */
      arms: IrInstr[][];
      /** Finished arms, in arm order: termination and exit state. */
      done: { terminated: boolean; hardEnd: boolean; state: Map<number, SlotState> }[];
    };

function cloneState(state: Map<number, SlotState>): Map<number, SlotState> {
  return new Map(state);
}

/**
 * Merge the knowledge about one slot from two control-flow paths.
 *
 * A slot that was never mentioned, never initialized, or already released on
 * one path holds no reference there. If the other path released it too, the
 * merge is "consumed" rather than "maybe" — loop frames re-drop their slots
 * every iteration, so a slot that is untracked at loop entry and dropped at
 * loop exit is balanced, and flagging it "maybe" would make every non-leaf
 * function ending in a loop look unbalanced.
 */
function mergeSlotState(a: SlotState | undefined, b: SlotState | undefined): SlotState {
  const absent = (s: SlotState | undefined): boolean => s === undefined || s === "uninit";
  if (a === undefined && b === undefined) return "consumed"; // unreachable
  if (absent(a) && b === "consumed") return "consumed";
  if (a === "consumed" && absent(b)) return "consumed";
  // A borrowed view on one path and no knowledge on the other is still a
  // non-accounting state: a per-iteration receiver temp of a mut call in a
  // loop is "borrowed" after its load and untracked at the loop head, and
  // neither state expects a drop. Without this rule every mut call inside a
  // loop would look unresolved at the function's exit.
  if (absent(a) && b === "borrowed") return "borrowed";
  if (a === "borrowed" && absent(b)) return "borrowed";
  // Two no-knowledge states hold the same thing — no reference — and their
  // join carries no drop obligation. The inlined-callee shape needs this
  // spelled: a `?` carrier (or any let-bound match result) is declared
  // before its discrimination, and an inlined region's earlier early-exit
  // landing recorded the slot while it did not exist yet, so the region's
  // exit folded (absent, uninit) — absent meaning "predates the slot's
  // declare", uninit meaning "declared, never assigned". Reading that pair
  // as "present on one path only" minted a false `maybe` that survived to
  // the function's exit and refused the program (E9000) although neither
  // path holds a reference. The owned-versus-no-knowledge pairs keep the
  // fall-through "maybe": there one path really does hold a reference.
  if (absent(a) && absent(b)) return "uninit";
  if (a === undefined || b === undefined) return "maybe"; // present on one path only
  // A borrowed parameter cannot be written (assignment to `self` is refused),
  // so both paths of a join see it borrowed; "borrowed" merging with anything
  // else would mean a compile-refused shape — fall through to the equality
  // check, which keeps the borrowed state when both paths agree.
  return a === b ? a : "maybe";
}

function mergeStates(a: Map<number, SlotState>, b: Map<number, SlotState>): Map<number, SlotState> {
  // The union is walked directly over the two maps — a's keys first, then
  // b's, skipping the keys a's pass already wrote — so a branch join
  // allocates the merged map alone, no intermediate key set. Insertion
  // order (a's keys first, then b's new ones) is the merge's stated order.
  const merged = new Map<number, SlotState>();
  for (const key of a.keys()) {
    merged.set(key, mergeSlotState(a.get(key), b.get(key)));
  }
  for (const key of b.keys()) {
    if (merged.has(key)) continue;
    merged.set(key, mergeSlotState(undefined, b.get(key)));
  }
  return merged;
}

/**
 * Whether concatN piece `i` is a scalar value (an interpolation piece riding
 * raw into the concat). Scalar pieces are formatted straight into the result
 * buffer, so they are plain reads for RC purposes — only string pieces are
 * consumed. A concat without piece kinds is all-string.
 */
function isScalarPiece(instr: Extract<IrInstr, { k: "concatN" }>, i: number): boolean {
  const kind = instr.pieceKinds?.[i];
  return kind !== undefined && kind !== "str";
}

/**
 * Whether the instruction mentions `local` in any operand position. The
 * per-kind mention list is `instrLocalMentions`'s exactly; this is its
 * membership test, spelled as a per-kind switch so a query allocates no
 * list (`instrLocalMentions` stays for the walkers that want the whole
 * list) — the two must move together, every role one lists the other
 * tests.
 */
function instrMentions(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "loadPacked":
      return instr.dst === local || instr.addr === local;
    case "storePacked":
      return instr.addr === local || instr.src === local;
    case "const":
      return instr.dst === local;
    case "closureKeepAlive":
      return instr.src === local;
    case "loadStaticString":
    case "constAddr":
      return instr.dst === local;
    case "convertInt":
    case "convert":
    case "reinterpret":
    case "unop":
      return instr.dst === local || instr.src === local;
    case "concatN": {
      if (instr.dst === local) return true;
      const pieces = instr.pieces;
      for (let i = 0; i < pieces.length; i++) {
        if (pieces[i] === local) return true;
      }
      return false;
    }
    case "loadLocal":
    case "storeLocal":
    case "dup":
      return instr.dst === local || instr.src === local;
    case "declareLocal":
      return instr.local === local || (instr.init !== undefined && instr.init === local);
    case "binop":
      return instr.dst === local || instr.lhs === local || instr.rhs === local;
    case "simdSplat":
    case "simdExtractLane":
      return instr.dst === local || instr.src === local;
    case "simdReplaceLane":
      return instr.dst === local || instr.src === local || instr.value === local;
    case "simdBitSelect":
      return instr.dst === local || instr.a === local || instr.b === local || instr.mask === local;
    case "simdShuffle":
      return instr.dst === local || instr.a === local || instr.b === local;
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return instr.dst === local || instr.local === local;
    case "storeField":
      return instr.local === local || instr.src === local;
    case "dupReg":
      return instr.reg === local;
    case "dupGuarded":
      return instr.src !== undefined
        ? instr.reg === local || instr.src === local
        : instr.reg === local;
    case "drop":
    case "dropGuarded":
    case "dropField":
      return instr.local === local;
    case "dropFieldGuarded":
      return instr.local === local;
    case "call": {
      if (instr.dst !== undefined && instr.dst === local) return true;
      const args = instr.args;
      for (let i = 0; i < args.length; i++) {
        if (args[i] === local) return true;
      }
      return false;
    }
    case "callIndirect": {
      if (instr.dst !== undefined && instr.dst === local) return true;
      if (instr.callee === local) return true;
      const args = instr.args;
      for (let i = 0; i < args.length; i++) {
        if (args[i] === local) return true;
      }
      return false;
    }
    case "allocEnum":
    case "enumInit": {
      if (instr.dst === local) return true;
      const payloads = instr.payloads;
      for (let i = 0; i < payloads.length; i++) {
        if (payloads[i]!.src === local) return true;
      }
      return false;
    }
    case "allocStruct": {
      if (instr.dst === local) return true;
      const fields = instr.fields;
      for (let i = 0; i < fields.length; i++) {
        if (fields[i]!.src === local) return true;
      }
      return false;
    }
    case "allocClosure": {
      if (instr.dst === local) return true;
      const captures = instr.captures;
      for (let i = 0; i < captures.length; i++) {
        if (captures[i]!.src === local) return true;
      }
      return false;
    }
    case "allocDyn":
      return instr.dst === local || instr.payload === local;
    case "groupInit": {
      if (instr.dst === local) return true;
      const fields = instr.fields;
      for (let i = 0; i < fields.length; i++) {
        if (fields[i]!.src === local) return true;
      }
      return false;
    }
    case "groupGet":
    case "groupSet":
      return instr.dst === local || instr.src === local;
    case "if":
    case "while":
    case "switch":
      return instr.cond === local;
    case "return":
      return instr.src !== undefined && instr.src === local;
    case "brk":
    case "continue":
    case "unreachable":
    case "blockScope":
    case "leaveBlock":
      return false;
  }
}

/**
 * Whether the instruction only borrows (reads without consuming) `local`.
 * Used by the borrowed-call lookahead: a read of the receiver source between
 * the receiver load and the call is harmless — the reference it holds is
 * untouched — while any consuming or writing mention is not.
 */
function instrBorrowsOnly(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "loadLocal":
      return instr.src === local && instr.dst !== local;
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return instr.local === local && instr.dst !== local;
    case "storeField":
      return instr.local === local;
    case "dropField":
      return instr.local === local;
    default:
      return false;
  }
}

/**
 * Every instruction in the tree, in walk order. The pass counts local mentions
 * before the walk so it knows when a temp's last reference has passed
 * (the order only changes which mentions retire first, never the totals).
 */
function collectInstrs(list: IrInstr[]): IrInstr[] {
  const out: IrInstr[] = [];
  walkInstrs(list, (instr) => {
    out.push(instr);
  });
  return out;
}

/**
 * Whether any instruction in the tree (branches included) mentions either
 * local in any role. Used by the last-use move scan to vet an inlined
 * region between a heap read and its consuming call: the region's fresh
 * locals can never alias the tracked pair, but its argument stores may name
 * the source.
 */
function treeMentions(list: IrInstr[], a: number, b: number): boolean {
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instrMentions(instr, a) || instrMentions(instr, b)) return true;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
      else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return false;
}

/**
 * Local indices an instruction mentions in any role (read, write, consume),
 * per explicit kind so plain constants never alias a local index. Nested
 * branch bodies are NOT included — the walk visits their instructions itself
 * and retires their mentions there. Over-approximating here only delays an
 * early drop; missing a role could cause one too early, so every kind that
 * references a local is listed.
 */
function instrLocalMentions(instr: IrInstr): number[] {
  switch (instr.k) {
    case "loadPacked":
      return [instr.dst, instr.addr];
    case "storePacked":
      return [instr.addr, instr.src];
    case "const":
      return [instr.dst];
    case "closureKeepAlive":
      return [instr.src];
    case "loadStaticString":
    case "constAddr":
      return [instr.dst];
    case "convertInt":
    case "convert":
    case "reinterpret":
    case "unop":
      return [instr.dst, instr.src];
    case "concatN":
      return [instr.dst, ...instr.pieces];
    case "loadLocal":
    case "storeLocal":
    case "dup":
      return [instr.dst, instr.src];
    case "declareLocal":
      return instr.init !== undefined ? [instr.local, instr.init] : [instr.local];
    case "binop":
      return [instr.dst, instr.lhs, instr.rhs];
    case "simdSplat":
      return [instr.dst, instr.src];
    case "simdExtractLane":
      return [instr.dst, instr.src];
    case "simdReplaceLane":
      return [instr.dst, instr.src, instr.value];
    case "simdBitSelect":
      return [instr.dst, instr.a, instr.b, instr.mask];
    case "simdShuffle":
      return [instr.dst, instr.a, instr.b];
    case "enumTag":
      return [instr.dst, instr.local];
    case "loadField":
    case "loadPayload":
      return [instr.dst, instr.local];
    case "storeField":
      return [instr.local, instr.src];
    case "dupReg":
      return [instr.reg];
    case "dupGuarded":
      return instr.src !== undefined ? [instr.reg, instr.src] : [instr.reg];
    case "drop":
    case "dropGuarded":
    case "dropField":
      return [instr.local];
    case "dropFieldGuarded":
      return [instr.local];
    case "call":
      return instr.dst !== undefined ? [instr.dst, ...instr.args] : [...instr.args];
    case "callIndirect":
      // `slot` is a static funcref-table index, not a local.
      return instr.dst !== undefined ? [instr.dst, instr.callee, ...instr.args] : [instr.callee, ...instr.args];
    case "allocEnum":
      return [instr.dst, ...instr.payloads.map((p) => p.src)];
    case "enumInit":
      return [instr.dst, ...instr.payloads.map((p) => p.src)];
    case "allocStruct":
      return [instr.dst, ...instr.fields.map((f) => f.src)];
    case "allocClosure":
      return [instr.dst, ...instr.captures.map((c) => c.src)];
    case "allocDyn":
      return [instr.dst, instr.payload];
    case "groupInit":
      return [instr.dst, ...instr.fields.map((f) => f.src)];
    case "groupGet":
      return [instr.dst, instr.src];
    case "groupSet":
      return [instr.dst, instr.src];
    case "if":
      return [instr.cond];
    case "while":
      return [instr.cond];
    case "switch":
      return [instr.cond];
    case "return":
      return instr.src !== undefined ? [instr.src] : [];
    case "brk":
    case "continue":
    case "unreachable":
    case "blockScope":
    case "leaveBlock":
      return [];
  }
}

class RcInserter {
  private fn: IrFunc;
  private frames: Frame[] = [];
  /**
   * The live frames that have homed at least one slot, in stack order (a
   * frame enters with its first `setHome` and leaves with its pop). The
   * bulk drop walks iterate this list instead of the whole frame stack: a
   * frame that never homed a slot can contribute no drop, so skipping it
   * is byte-exact, and lowered match arms nest one control frame per arm —
   * a `return` inside arm N scanned N+1 frames before this list, almost
   * all of them empty, once per arm (O(arms^2) walks over a generated
   * match's whole function-end drop sequence). The walks read only this
   * list and emit the same drops in the same order.
   */
  private readonly framesWithSlots: Frame[] = [];
  /** The push-order stamp handed to the next frame (`Frame.seq`). */
  private frameSeq = 0;
  /**
   * Push-order stamps of the live `loop` and `scope` frames, one stack per
   * kind. `dropFramesUpTo`'s boundary is the top of the kind's stack — the
   * same frame the full-stack backward scan finds — so the walk
   * needs no stack scan at all (that scan was the other per-exit O(depth)
   * term, paid per `break`/`continue`/`leaveBlock`).
   */
  private readonly frameTops: { loop: number[]; scope: number[] } = { loop: [], scope: [] };
  /**
   * The function-frame slot snapshot a `while`'s `cond`-frame push took, read
   * by the `whileCond` resume (which hands it to the loop frame as
   * `fnSlotsAtEntry` and clears it). One live while walk at a time — the
   * cond walk completes before the resume — so a single field carries it.
   */
  private pendingLoopFnSlots: number[] | undefined = undefined;
  /**
   * The ownership frames completed so far, in creation order (outermost
   * first), each entry the frame's home-slot list in initialization order —
   * the unwind build's landing-pad facts: `processFn` hands the
   * list to `fn.unwindFrames`, and the pad's drop walk replays it reversed
   * (innermost frame first, reverse-init order per frame), the exact shape
   * the natural scope-end walks use. Always recorded: the lists are
   * metadata (a few numbers per scope) and cost no byte anywhere; the pad
   * only exists in an unwind build.
   */
  private readonly unwindFrames: number[][] = [];
  /**
   * Whether any code in the module can observe reference-count timing: a
   * `weak_new`/`weak_upgrade` call anywhere (weak slots are created through
   * `weak_new`, so the call scan covers them). The last-use move must stay
   * off in such modules: suppressing a local's copy lets the object die
   * inside the callee, and `weak_upgrade` answers `None` once the last
   * strong reference is gone — a program that upgrades during the call
   * would observe the difference. Without the weak capability, refcount
   * timing has no other observer (drops are pure; nothing reads addresses),
   * so the move is safe.
   */
  private readonly rcTimingObservable: boolean;
  /**
   * Mentions of each local index still unprocessed by the walk. When it hits
   * zero right after an instruction that reads a heap temp, that temp is
   * provably dead (temps have unique indices, minted fresh per expression),
   * so the pass may drop it on the spot instead of at scope end.
   */
  private remainingMentions = new Map<number, number>();
  /**
   * The loop-header carrier rows grouped by the declared row each carries
   * (the legalizer's `carrierOf` annotations, inverted once). The
   * overwrite law reads it: a store into a declared row is the binding's
   * overwrite — the value's last use — so every carrier row still holding
   * the old value dies at the store, never at the carrier's frame-end
   * drop (which would fire every drop hook the death owed after the
   * program moved on).
   */
  private readonly carrierRowsByDeclared = new Map<number, number[]>();

  constructor(fn: IrFunc, rcTimingObservable: boolean) {
    this.fn = fn;
    this.rcTimingObservable = rcTimingObservable;
    for (const l of fn.locals) {
      if (l.carrierOf === undefined) continue;
      let rows = this.carrierRowsByDeclared.get(l.carrierOf);
      if (rows === undefined) this.carrierRowsByDeclared.set(l.carrierOf, (rows = []));
      rows.push(l.index);
    }
    // The unwind build's pad content counts its mentions too: a
    // defer capture's natural replay and the pad's guarded replay both read
    // it, so the last-use moves and dead-temp decisions judge real totals —
    // the body walk sees the pad's un-retired mentions and stays
    // conservative (a dup where a move might have gone), and the pad walk's
    // own final mention moves exactly (the capture's value is consumed into
    // the guarded action).
    for (const instr of collectInstrs(fn.body)) {
      for (const m of instrLocalMentions(instr)) {
        this.remainingMentions.set(m, (this.remainingMentions.get(m) ?? 0) + 1);
      }
    }
    if (fn.padDefers !== undefined) {
      for (const instr of collectInstrs(fn.padDefers)) {
        for (const m of instrLocalMentions(instr)) {
          this.remainingMentions.set(m, (this.remainingMentions.get(m) ?? 0) + 1);
        }
      }
    }
  }

  /** Consume the current instruction's mentions before its case runs. */
  private retireMentions(instr: IrInstr): void {
    for (const m of instrLocalMentions(instr)) {
      this.remainingMentions.set(m, (this.remainingMentions.get(m) ?? 1) - 1);
    }
  }

  /**
   * Budget one extra future mention of `local`: a rewrite that injects the
   * local into a call ahead (borrowed receiver, borrowed arguments, last-use
   * move) makes the walk's `retireMentions` see the local once more than the
   * lowering wrote. Charging the rewrite here keeps the count exact — an
   * unbudgeted injection would retire a mention the source program still
   * owns and could drive the count to zero one instruction too early.
   */
  private budgetMention(local: number): void {
    this.remainingMentions.set(local, (this.remainingMentions.get(local) ?? 0) + 1);
  }

  /**
   * Whether the heap container `local` just read by this instruction is a
   * dead temp that can be dropped right here. Only temps qualify (unique
   * index, single expression), and only when the slot is owned: a borrowed
   * or maybe-owned reference is not this frame's to release.
   */
  private isDeadTempContainer(local: number, state: Map<number, SlotState>): boolean {
    return (
      this.fn.locals[local]?.isTemp === true &&
      this.isManagedSlot(local) &&
      state.get(local) === "owned" &&
      (this.remainingMentions.get(local) ?? 0) === 0
    );
  }

  /** Drop a dead container now and mark the slot consumed for this frame. */
  private dropDeadContainer(local: number, out: IrInstr[], state: Map<number, SlotState>): void {
    out.push(this.slotDrop(local));
    state.set(local, "consumed");
  }

  private isHeapSlot(index: number): boolean {
    return this.fn.locals[index]?.heap === true;
  }

  /**
   * Whether the group-typed slot at `index` carries a GUARDED inline enum's
   * layout (a tag word plus payload words with one heap-handle payload slot
   * — `inlineEnumGuardSlots`). Its lifecycle words ride the guarded op forms
   * (dupGuarded/dropGuarded), never the plain heap forms.
   */
  private isGuardedGroupSlot(index: number): boolean {
    const local = this.fn.locals[index];
    return local !== undefined && isGuardedInlineEnum(local.type);
  }

  /**
   * Whether the slot at `index` is a VALUE STRUCT row whose layout reaches a
   * guarded inline enum (`isGuardedSpanRowType`): the row's own member words
   * carry embedded handle words, so the row joins the state machine — the
   * frame's owner of the embedded counts. Its lifecycle rides the guarded op
   * forms' ROW spellings (dropGuarded over the row's sites, the whole-row
   * dupGuarded bump on a copy); a member-overwrite pre-releases the span's
   * words under the span's own tag (the `member` form).
   */
  private isGuardedSpanSlot(index: number): boolean {
    const local = this.fn.locals[index];
    return local !== undefined && isGuardedSpanRowType(local.type);
  }

  /** Either guarded shape: a guarded enum slot or a guarded span row. */
  private isGuardedSlot(index: number): boolean {
    return this.isGuardedGroupSlot(index) || this.isGuardedSpanSlot(index);
  }

  /**
   * Whether the row-member index `member` names the span START of a field
   * whose type reaches a guarded inline enum — the first fill of that
   * field's member-wise overwrite, where the span's pre-release fires (the
   * later fills of the same span name their own indexes and must not
   * re-release).
   */
  private groupMemberIsGuardedSpanStart(type: RhoType, member: number): boolean {
    if (type.kind !== "struct" || type.def.value !== true) return false;
    for (const field of type.def.fields) {
      if (!groupReachesGuardedEnum(field.type, new Set())) continue;
      const span = valueStructFieldSpan(type.def, field.name);
      if (span !== undefined && span.start === member) return true;
    }
    return false;
  }

  /**
   * Whether the slot participates in the RC state machine at all: the plain
   * heap slots (one owned reference, the drop/dup forms), the guarded
   * group slots (the same state machine over the guarded word, the guarded
   * op forms), AND the guarded span rows (the same machine over every
   * embedded handle word — the row is the frame's owner of those counts).
   * Every slot-law site reads this instead of `isHeapSlot` so a guarded
   * slot joins the machine with its own op spellings.
   */
  private isManagedSlot(index: number): boolean {
    return this.isHeapSlot(index) || this.isGuardedSlot(index);
  }

  /** The drop op the slot's law speaks: guarded groups release under the tag guard. */
  private slotDrop(index: number): IrInstr {
    return this.isGuardedSlot(index) ? { k: "dropGuarded", local: index } : { k: "drop", local: index };
  }

  /**
   * The copy law's bump: after a member-wise copy lands a guarded group in
   * slot `dst`, the whole-group bump adds the handle count under `dst`'s own
   * tag word (the copy carried tag and payload together) — and a guarded
   * span row's copy bumps every embedded handle word under its own
   * embedding's tag. Plain scalar heap words keep the `dup` pair.
   */
  private slotDup(dst: number, src: number): IrInstr {
    const local = this.fn.locals[dst];
    if (local !== undefined && this.isGuardedSlot(dst)) return { k: "dupGuarded", reg: dst };
    return { k: "dup", dst, src };
  }

  private structDefOfSlot(index: number) {
    const local = this.fn.locals[index];
    if (local === undefined || local.type.kind !== "struct") return undefined;
    return (local.type as StructType).def;
  }

  /**
   * Initialize a heap slot as owned. Inserts a defensive drop first when the
   * slot may already hold an owned reference.
   */
  private initSlot(index: number, out: IrInstr[], state: Map<number, SlotState>, newState: SlotState): void {
    if (!this.isManagedSlot(index)) return;
    const prev = state.get(index) ?? "uninit";
    if (prev === "owned" || prev === "maybe") {
      out.push(this.slotDrop(index));
    }
    if (!this.homeHas(index)) {
      this.setHome(index);
    }
    state.set(index, newState);
  }

  /** Record ownership transfer out of a slot (consumption). */
  private consumeSlot(index: number, state: Map<number, SlotState>): void {
    if (!this.isManagedSlot(index)) return;
    state.set(index, "consumed");
  }

  /**
   * The allocation family's consume of a source whose WORD the allocation
   * stores member-wise (a heap struct's value-struct field, a boxed enum's
   * group payload splice, a closure environment's member captures). The
   * row's ownership claim transfers to the allocation — the allocation's own
   * disposal releases it — but the emitter's group stores never zero a
   * non-heap group row, so the row's words stay bit-valid and a LATER read
   * of the row is not a use after move: the row transitions to "borrowed"
   * (no frame-end drop expects it, every read accepts it), the verifier's
   * `consumeAllocatedGroup` twin. A plain heap source keeps the plain
   * consumption (its word is zeroed at emission).
   */
  private consumeStoredGroup(index: number, state: Map<number, SlotState>): void {
    if (this.isGuardedSlot(index)) {
      const s = state.get(index) ?? "uninit";
      if (s === "owned" || s === "maybe" || s === "borrowed") {
        state.set(index, "borrowed");
        return;
      }
    }
    this.consumeSlot(index, state);
  }

  private homeHas(index: number): boolean {
    // Home tracking is derived from the live frame stack: a slot is homed
    // once some frame ON THE STACK lists it — and its home is the frame
    // that still holds it. A slot whose home frame has POPPED (a sibling
    // arm's walk homed it first; that arm's frame-end drops already ran)
    // is homed no longer: the next walk that initializes the slot — the
    // sibling's own copy of the declare — homes it into ITS frame, so the
    // sibling's frame-end drops release its per-iteration value. Without
    // this, a slot homed in one arm's frame is invisible to the other
    // arm's frame-end collection and every iteration of the second copy
    // leaks its object (lab/notes/rc-unswitch-sibling-homing.md). The
    // slot-bearing list rides the stack it was derived from (resetFrames
    // clears it with the frames), so the derived answer never outlives
    // the walk that produced it.
    return this.framesWithSlots.some((f) => f.slots.includes(index));
  }

  /** Push a fresh scope frame and stamp it (`Frame.seq`, `frameTops`). */
  private pushFrame(kind: Frame["kind"]): Frame {
    const frame: Frame = { kind, slots: [], seq: this.frameSeq++ };
    this.frames.push(frame);
    if (kind === "loop") this.frameTops.loop.push(frame.seq);
    else if (kind === "scope") this.frameTops.scope.push(frame.seq);
    return frame;
  }

  /**
   * Restart from a bare function frame: the body walk and the pad walk each
   * begin here. The derived state rides the frame stack, so it clears with
   * it — the slot-bearing list and the kind stamps never outlive the stack
   * they were derived from.
   */
  private resetFrames(): Frame {
    this.framesWithSlots.length = 0;
    this.frameTops.loop.length = 0;
    this.frameTops.scope.length = 0;
    const frame: Frame = { kind: "func", slots: [], seq: this.frameSeq++ };
    this.frames = [frame];
    return frame;
  }

  private setHome(index: number): void {
    // A GUARDED group slot homes at the FUNCTION frame: its handle word
    // legitimately crosses the arm frames that fill it (a match's answer
    // row is filled inside an arm and read at the merge — the group rows
    // the guarded lowering spells are non-heap temps the lowering never
    // pre-declares, unlike their heap twins). A per-frame home would
    // release the row at the fill arm's end — a consumed row the merge
    // then reads. The fn frame's own end drop (and dropAllFrames at a
    // return) is the release point; a loop iteration's re-store releases
    // the previous iteration's word through the overwrite drop.
    const frame = this.isGuardedGroupSlot(index) ? this.frames[0]! : this.frames[this.frames.length - 1]!;
    if (frame.slots.includes(index)) return;
    frame.slots.push(index);
    if (frame.slots.length === 1) {
      // The slot-bearing list must stay in STACK order: the walk's consumers
      // read it positionally. `dropAllFrames` iterates it back-to-front for
      // the innermost-first drop order, `dropFramesUpTo` breaks at the first
      // entry below its boundary seq (the entries above are exactly the
      // frames the release covers), and `popFrameRecording` pops the tail
      // when the stack's top frame pops. The GUARDED homing above breaks the
      // naive push's assumption — the function frame is the stack's BOTTOM,
      // but its first home can fire while inner frames already sit in the
      // list (an inlined region homes its heap locals in the region frame
      // before the mapped body's guarded temps home in the fn frame), and an
      // append would put the bottom frame above them: the region frame's pop
      // then removed the FN frame's entry, the stale region frame masked the
      // fn frame from every later `dropAllFrames`, and the function's owned
      // guarded slots rode past the `return` to the fn-frame epilogue —
      // drops spelled AFTER the terminal return, dead code, one leaked
      // object per call (the region's recycling churn corrupted the reused
      // classes). The fn frame unshifts; every inner frame appends.
      if (frame === this.frames[0]) this.framesWithSlots.unshift(frame);
      else this.framesWithSlots.push(frame);
    }
  }

  /**
   * Pop the innermost frame, recording its home-slot list for the unwind
   * build's landing pad (see `unwindFrames`). The recorded lists are the
   * pad's drop groups: scope-end semantics, captured as data.
   */
  private popFrameRecording(): Frame {
    const frame = this.frames.pop()!;
    if (frame.slots.length > 0) this.framesWithSlots.pop();
    if (frame.kind === "loop") this.frameTops.loop.pop();
    else if (frame.kind === "scope") this.frameTops.scope.pop();
    // Only the BODY walk records: the pad walk's own branch frames (the
    // guarded replays' `if`s) home no pad-relevant slots — the replays'
    // temps are released by rc-insert's own drops inside the pad — and
    // their recorded lists would put phantom drops in the pad.
    if (this.recordingFrames) this.unwindFrames.push([...frame.slots]);
    return frame;
  }

  /** Whether frame pops record (the body walk only — see popFrameRecording). */
  private recordingFrames = true;

  /**
   * The slots whose words are untracked bit copies of an ENV/CELL span (the
   * `envBits` loadField stamp): a guarded group read out of one bumps its
   * own count instead of consuming the owner's reference. Group temps are
   * per-function declarations, so the indices are unique for the walk.
   */
  private readonly envBitSlots = new Set<number>();

  /** Insert drops for all initialized slots whose home is the current frame. */
  private collectFrameEndDrops(state: Map<number, SlotState>): IrInstr[] {
    const frame = this.frames[this.frames.length - 1]!;
    const drops: IrInstr[] = [];
    for (let i = frame.slots.length - 1; i >= 0; i--) {
      const slot = frame.slots[i]!;
      const s = state.get(slot) ?? "uninit";
      if (s === "owned" || s === "maybe") {
        drops.push(this.slotDrop(slot));
        state.set(slot, "consumed");
      }
    }
    return drops;
  }

  /**
   * Drop all frames' initialized slots (used before `return`).
   *
   * The walk reads the slot-bearing frame list alone: frames without homes
   * contribute nothing, and the list keeps the frame stack's order, so the
   * drops come out in the same innermost-first, reverse-init order the
   * full-stack scan produced.
   */
  private dropAllFrames(out: IrInstr[], state: Map<number, SlotState>): void {
    const homed = this.framesWithSlots;
    for (let fi = homed.length - 1; fi >= 0; fi--) {
      const frame = homed[fi]!;
      for (let i = frame.slots.length - 1; i >= 0; i--) {
        const slot = frame.slots[i]!;
        // The extraResult row's words ride the return's raw push (the
        // transfer the frame-end mark spells): a return's dropAllFrames
        // must not release them ahead of the push — the caller's dst2 copy
        // would read them freed.
        if (slot === this.fn.extraResult) continue;
        const s = state.get(slot) ?? "uninit";
        if (s === "owned" || s === "maybe") {
          out.push(this.slotDrop(slot));
          state.set(slot, "consumed");
        }
      }
    }
  }

  /**
   * Fold one `leaveBlock` exit's landing state into its region's leave-state
   * merge (see Frame.leaveState). The first exit seeds the merge with its own
   * map — an empty accumulator means no landing path yet, not "absent
   * knowledge" — and every later exit merges pairwise, so a slot a branch
   * created for its own path alone reads `maybe` at the continuation exactly
   * as a branch merge would read it.
   */
  private recordLeaveState(frame: Frame, state: Map<number, SlotState>): void {
    if (frame.leaveState === undefined) frame.leaveState = new Map();
    const acc = frame.leaveState;
    if (acc.size === 0) {
      for (const [k, v] of state) acc.set(k, v);
      return;
    }
    for (const [k, v] of state) acc.set(k, mergeSlotState(acc.get(k), v));
  }

  /**
   * The function-frame slots first homed after `snapshot` was taken (a
   * loop's cond/body first-assignments), currently holding a reference per
   * `state` — the loop's own per-iteration words, released at the
   * condition's frame end and the body's end (and on a `brk`/`continue`
   * exit) rather than the function's. Reverse-init order, the same shape the
   * frame-end walks emit.
   */
  private loopFreshFnSlots(snapshot: number[], state: Map<number, SlotState>): number[] {
    const fnFrame = this.frames[0]!;
    const fresh: number[] = [];
    for (let i = fnFrame.slots.length - 1; i >= 0; i--) {
      const slot = fnFrame.slots[i]!;
      if (snapshot.includes(slot)) continue;
      const s = state.get(slot) ?? "uninit";
      if (s === "owned" || s === "maybe") fresh.push(slot);
    }
    return fresh;
  }

  /**
   * Drop every frame up to and including the nearest frame of `kind`: the
   * loop frame for break/continue, the inliner's region frame for
   * `leaveBlock`. Control exits all of them, so every slot homed inside dies
   * here. The call's carrier local is homed OUTSIDE the scope (the inliner
   * declares it before the block), so it survives a region exit.
   *
   * The boundary is the kind's top frame (`frameTops` holds the stamps) —
   * the same frame the full-stack backward scan finds — and the drops
   * iterate the slot-bearing list at or above it: frames without homes
   * contribute nothing, and the list's order makes the emitted sequence
   * identical to the stack scan's. A `loop` boundary also releases the
   * loop's own function-frame fresh slots (first homed inside its
   * condition or body — `Frame.fnSlotsAtEntry`): a `brk` exits the loop for
   * good and a `continue` re-enters it with the next fill writing fresh
   * words, so the word this iteration holds must die here either way.
   * Returns the boundary frame itself,
   * null when no frame of the kind is live (a caller that only needs the
   * absence ignores the frame; the `leaveBlock` caller records its landing
   * state on the region's frame).
   */
  private dropFramesUpTo(kind: "loop" | "scope", out: IrInstr[], state: Map<number, SlotState>): Frame | null {
    const tops = kind === "loop" ? this.frameTops.loop : this.frameTops.scope;
    const boundary = tops[tops.length - 1];
    if (boundary === undefined) return null;
    const homed = this.framesWithSlots;
    for (let fi = homed.length - 1; fi >= 0; fi--) {
      const frame = homed[fi]!;
      if (frame.seq < boundary) break;
      for (let i = frame.slots.length - 1; i >= 0; i--) {
        const slot = frame.slots[i]!;
        const s = state.get(slot) ?? "uninit";
        if (s === "owned" || s === "maybe") {
          out.push(this.slotDrop(slot));
          state.set(slot, "consumed");
        }
      }
    }
    if (kind === "loop") {
      const boundaryFrame = this.frames.find((f) => f.seq === boundary);
      const snapshot = boundaryFrame?.fnSlotsAtEntry;
      if (snapshot !== undefined) {
        for (const slot of this.loopFreshFnSlots(snapshot, state)) {
          out.push(this.slotDrop(slot));
          state.set(slot, "consumed");
        }
      }
    }
    // A stamp is a push-order seq, never an array index — the walk's pop and
    // push cycles run the two counts apart (every completed block pops its
    // frame while `frameSeq` keeps counting). Resolve the stamp to its live
    // frame by identity; the frame is on the stack (it pops only at its own
    // resume), so the miss is unreachable.
    return this.frames.find((f) => f.seq === boundary) ?? null;
  }

  /**
   * Look ahead in the current instruction list for the call that would consume
   * the receiver temp created by the `loadLocal` at `from` (dst `recvTmp`, heap
   * source `recvSrc`). Returns its index when the `dup` + owned-call pair can
   * become one borrowed call, -1 otherwise.
   *
   * The window between the receiver read and the call holds only the argument
   * evaluation: loads, constants, and allocations into fresh temps. The scan
   * therefore accepts instructions that leave both locals untouched (and pure
   * borrowed reads of the receiver source), and bails on anything else — any
   * mention of the temp, any consuming/writing mention of the source, control
   * flow, and any other call. Conservatism only costs a dup+drop on rare call
   * shapes; it can never mis-borrow.
   *
   * An inlined region (`blockScope`) is descended into, not crossed blind:
   * its binding stores may consume the receiver source (an inlined call's
   * argument), which the same mention rules must see. Its fresh locals can
   * never alias either tracked local, so every inner instruction obeys the
   * identical acceptance rules; a nested `call` can never be the target (its
   * arguments are region locals), so only the enclosing list's positions are
   * returned.
   */
  private findBorrowTarget(instrs: IrInstr[], from: number, recvTmp: number, recvSrc: number): number {
    const limit = Math.min(instrs.length, from + 1 + BORROW_SCAN_LIMIT);
    // -2: window exhausted harmlessly; -1: bail; >= 0: target position (in
    // the outer list only).
    const scan = (list: IrInstr[], start: number, end: number): number => {
      for (let i = start; i < end; i++) {
        const instr = list[i]!;
        if (instr.k === "call") {
          if (
            instr.args[0] === recvTmp &&
            instr.borrowRecv !== true &&
            instr.argConv?.[0] === undefined &&
            BORROW_RECEIVER.has(instr.func)
          ) {
            return i;
          }
          // An argument-evaluation call is harmless when it leaves both locals
          // untouched (an interpolated-string key evaluates calls between the
          // receiver read and the set). Writing the receiver local, consuming
          // it, or touching the temp invalidates the rewrite.
          if (instrMentions(instr, recvTmp)) return -1;
          if (instr.dst === recvSrc) return -1;
          if (instr.args.some((arg, idx) => !(instr.borrowRecv === true && idx === 0) && arg === recvSrc)) {
            return -1;
          }
          continue;
        }
        if (instr.k === "callIndirect") {
          if (instrMentions(instr, recvTmp)) return -1;
          if (instr.callee === recvSrc || instr.args.includes(recvSrc) || instr.dst === recvSrc) return -1;
          continue;
        }
        if (instr.k === "if") {
          // The branch-join window: a value-selection branch between the
          // read and the call — the clamp chain an index assignment's RHS
          // lowers to (`dst[i] = if v < 0 { 0 } else ...`, the pack walk's
          // per-element shape) — sits wholly outside the temp's life when
          // the arms never name the receiver temp and never write, consume
          // or escape with the receiver local. The borrowed selection then
          // prices through the join exactly as the flat stretch did: the
          // rewrite re-points the call's receiver and the arms were never
          // its business. An arm the law cannot price keeps the dup.
          if (
            instrMentions(instr, recvTmp) ||
            !this.borrowArmTransparent(instr.then, recvTmp, recvSrc) ||
            !this.borrowArmTransparent(instr.else, recvTmp, recvSrc)
          ) {
            return -1;
          }
          continue;
        }
        if (
          instr.k === "while" ||
          instr.k === "switch" ||
          instr.k === "return" ||
          instr.k === "brk" ||
          instr.k === "continue" ||
          instr.k === "leaveBlock"
        ) {
          return -1; // control flow between the read and the call: keep the dup
        }
        if (instr.k === "blockScope") {
          // The region's own leaveBlock is its structural terminator, not
          // control flow between the read and the call: execution resumes
          // at the outer position this scan continues from, so the window
          // walk descends into the body minus that terminator. (Without
          // this, every inlined region sitting between a receiver read and
          // its consuming call — the inliner's argument-evaluation spelling
          // — bailed to the owned path through no fault of the shape.)
          const last = instr.body[instr.body.length - 1];
          const bodyEnd = last !== undefined && last.k === "leaveBlock" ? instr.body.length - 1 : instr.body.length;
          if (scan(instr.body, 0, bodyEnd) === -1) return -1;
          continue;
        }
        if (instrMentions(instr, recvTmp)) return -1;
        if (!instrBorrowsOnly(instr, recvSrc) && instrMentions(instr, recvSrc)) return -1;
      }
      return -2;
    };
    const hit = scan(instrs, from + 1, limit);
    return hit >= 0 ? hit : -1;
  }

  /**
   * One branch arm of the branch-join window: whether the borrowed-receiver
   * selection can price through it. The arm must hold no mention of the
   * receiver temp (the temp's only ride is the outer call's receiver
   * position), no write or consumption of the receiver local, and no
   * escape — the same invalidation the flat scan prices per instruction,
   * carried through nested `if` joins and `blockScope` groupings. A loop or
   * switch inside refuses (the window's flat law); a refusing arm keeps the
   * dup — the conservative direction costs traffic, never soundness.
   */
  private borrowArmTransparent(list: IrInstr[], recvTmp: number, recvSrc: number): boolean {
    const armOk = (instrs: IrInstr[]): boolean => {
      for (const ins of instrs) {
        if (ins.k === "if") {
          if (instrMentions(ins, recvTmp)) return false;
          if (!armOk(ins.then) || !armOk(ins.else)) return false;
          continue;
        }
        if (ins.k === "blockScope") {
          // The region's own leaveBlock is its structural terminator, not an
          // escape — the same reading the flat scan's blockScope case states;
          // the walk descends the body minus that terminator.
          const last = ins.body[ins.body.length - 1];
          const bodyEnd = last !== undefined && last.k === "leaveBlock" ? ins.body.length - 1 : ins.body.length;
          if (!armOk(ins.body.slice(0, bodyEnd))) return false;
          continue;
        }
        if (ins.k === "call") {
          if (instrMentions(ins, recvTmp)) return false;
          if (ins.dst === recvSrc) return false;
          if (ins.args.some((arg, idx) => !(ins.borrowRecv === true && idx === 0) && arg === recvSrc)) return false;
          continue;
        }
        if (ins.k === "callIndirect") {
          if (instrMentions(ins, recvTmp)) return false;
          if (ins.callee === recvSrc || ins.args.includes(recvSrc) || ins.dst === recvSrc) return false;
          continue;
        }
        if (
          ins.k === "while" ||
          ins.k === "switch" ||
          ins.k === "return" ||
          ins.k === "brk" ||
          ins.k === "continue" ||
          ins.k === "leaveBlock"
        ) {
          return false;
        }
        if (instrMentions(ins, recvTmp)) return false;
        if (!instrBorrowsOnly(ins, recvSrc) && instrMentions(ins, recvSrc)) return false;
      }
      return true;
    };
    return armOk(list);
  }

  /**
   * Last-use move: when the heap local `src` just read into the fresh temp
   * `tmp` has no remaining mention anywhere after this point, the read can
   * become a MOVE into the consuming call ahead — the call's argument names
   * `src` directly, the dup never happens, and the slot (consumed by the
   * call) skips its frame-end drop. Two RC operations per transfer become
   * zero, which is what keeps a build loop's per-element traffic at nil.
   *
   * Guards, in order:
   *  - the slot must be solidly owned: a maybe-merged slot can hold null on
   *    one path, which the null-safe dup hid but a consuming call would
   *    hand straight to the callee;
   *  - the mention count must have hit zero (nothing — not even a frame-end
   *    drop target — reads the slot after the call);
   *  - the code between here and the call must not repeat: moves inside a
   *    while condition are vetoed outright (its frame is marked `cond`),
   *    and inside a loop body only when the slot's home frame sits at or
   *    inside the innermost enclosing loop frame — the loop then
   *    re-initializes the slot every iteration, so consuming it early is
   *    per-iteration balanced. A slot homed outside the loop is
   *    loop-carried: the second iteration would read a moved-out slot;
   *  - the scan ahead must find exactly one consuming argument position for
   *    the temp within the window, with nothing else touching either local;
 *  - calls the two-operand borrow owns (`BORROW_ARGS`) are left to it: the
 *    borrowed twin reads without consuming and never needs the move. The
 *    same veto covers every `borrowArgs` call — an extern's host borrows
 *    its rich parameters, so the argument keeps its own reference and the
 *    move (which hands ownership over) would strand it unowned;
 *  - a position named by `resultBorrowsArg` vetoes the move: the call's
 *    returned slice view borrows the argument's region (the
 *    slice-return law), so the caller's binding must keep its own reference
 *    across the call — the callee's frame-end drop of its parameter copy
 *    would otherwise free the region the returned view points into.
   *
   * On success the call ahead is rewritten in place (it has not been walked
   * yet — the same contract as the borrowed-receiver rewrite), the slot is
   * consumed now, and the caller skips the dup entirely. The verifier sees a
   * plain consuming call with a heap local argument — the standard shape —
   * and needs no new rule; the emitter zeroes the moved slot after the call
   * like any consumed argument, so a later null-safe drop (a branch merge's
   * "maybe") stays silent.
   */
  private tryMoveLastUse(
    instrs: IrInstr[],
    from: number,
    tmp: number,
    src: number,
    state: Map<number, SlotState>,
  ): boolean {
    if (this.rcTimingObservable) return false; // weak code observes the copy
    if (state.get(src) !== "owned") return false;
    if ((this.remainingMentions.get(src) ?? 0) !== 0) return false;
    if (this.frames.some((f) => f.kind === "cond")) return false;
    let innermostLoop = -1;
    for (let fi = this.frames.length - 1; fi >= 0; fi--) {
      if (this.frames[fi]!.kind === "loop") {
        innermostLoop = fi;
        break;
      }
    }
    if (innermostLoop !== -1) {
      const home = this.homeFrameOf(src);
      if (home === -1 || home < innermostLoop) return false;
    }
    const limit = Math.min(instrs.length, from + 1 + BORROW_SCAN_LIMIT);
    for (let i = from + 1; i < limit; i++) {
      const instr = instrs[i]!;
      if (instr.k === "call") {
        let occurrences = 0;
        let pos = -1;
        for (let a = 0; a < instr.args.length; a++) {
          if (instr.args[a] === tmp) {
            occurrences += 1;
            pos = a;
          }
        }
        if (occurrences === 0) {
          // Argument evaluation between the read and the call: harmless as
          // long as it neither writes the temp nor touches the source.
          if (instr.dst === tmp || instrMentions(instr, src)) return false;
          continue;
        }
        if (occurrences > 1) return false; // `f(t, t)` would double-consume
        if (instr.borrowRecv === true && pos === 0) return false; // read-only receiver
        if (instr.borrowArgs === true) return false; // a fully borrowed call (an extern's host borrows its rich parameters) reads without consuming — the source keeps its own reference and its frame-end drop
        if (BORROW_ARGS.has(instr.func)) return false; // the two-operand borrow owns it
        if (instr.argConv?.[pos] !== undefined) return false; // operand-encoding rewrite
        // The returned slice view borrows this argument's region (the
        // slice-return law): the caller's binding keeps its own
        // reference, because the callee's frame-end drop of its parameter
        // copy must not free the region the view points into.
        if (instr.resultBorrowsArg?.includes(pos)) return false;
        instrs[i] = { ...instr, args: instr.args.map((arg, idx) => (idx === pos ? src : arg)) };
        // The rewritten call mentions the source local from here on; charge
        // that mention so `retireMentions` stays balanced.
        this.budgetMention(src);
        this.consumeSlot(src, state);
        return true;
      }
      if (instr.k === "callIndirect") {
        if (instrMentions(instr, tmp) || instrMentions(instr, src)) return false;
        continue;
      }
      if (
        instr.k === "if" ||
        instr.k === "while" ||
        instr.k === "switch" ||
        instr.k === "return" ||
        instr.k === "brk" ||
        instr.k === "continue" ||
        instr.k === "leaveBlock"
      ) {
        return false; // control flow between the read and the call
      }
      if (instr.k === "blockScope") {
        // The inlined region's fresh locals can never alias either local,
        // but its stores may mention the source; descend and check.
        if (treeMentions(instr.body, tmp, src)) return false;
        continue;
      }
      if (instrMentions(instr, tmp) || instrMentions(instr, src)) return false;
    }
    return false;
  }

  /** The frame whose slot list holds `index`, or -1 when none does yet. */
  private homeFrameOf(index: number): number {
    for (let fi = this.frames.length - 1; fi >= 0; fi--) {
      if (this.frames[fi]!.slots.includes(index)) return fi;
    }
    return -1;
  }

  /**
   * Try to turn `dup aT, a; dup bT, b; call <owned> [aT, bT]` into one
   * `call <borrowed> [a, b]` that drops the dup pair: four RC operations per
   * comparison become zero. Fires only when EVERY heap-typed argument names a
   * temp the walk just dup'd off a local that keeps its own reference across
   * the call (owned or maybe-merged source; never a dying expression temp,
   * whose slot the dead-temp rule releases right after its last read), and
   * nothing between each dup and the call reads its temp or consumes or
   * writes its source. An operand that is a call result or static-string temp
   * has no dup at all — the owned call consumes it exactly once, so it rides
   * the borrowed twin instead, with ONE explicit post-call `drop` replacing
   * the one the owned twin's body performed (net zero for that operand, and
   * what makes a MIXED call sound: the borrowed twin releases nothing, so
   * every operand whose reference stays owned must be dropped by the caller).
   * The rewrite fires when at least one operand improves (a dup goes away);
   * an all-owned operand list would only move drops around, so the owned
   * path stays. Conservatism only leaves RC traffic behind; it can never
   * mis-borrow.
   *
   * The scan runs over `out`, the transformed instructions emitted so far in
   * this list: the operand dups and the call share one straight stretch of
   * one list (expression evaluation lowers contiguously), so the positions
   * are exact and the scan needs no lookahead into not-yet-walked code.
   */
  private tryBorrowArgs(
    instr: Extract<IrInstr, { k: "call" }>,
    out: IrInstr[],
    state: Map<number, SlotState>,
  ): { call: Extract<IrInstr, { k: "call" }>; postDrops: IrInstr[] } | undefined {
    const borrowedName = BORROW_ARGS.get(instr.func)!;
    if (instr.argConv?.some((conv) => conv !== undefined) || instr.resultConv !== undefined) {
      return undefined; // operand encoding rewrites would not survive the swap
    }
    let cut = out.length;
    const dups: { index: number; temp: number; src: number }[] = [];
    const ownedTemps: number[] = [];
    // Per heap argument, last to first, so each validation window is the
    // stretch between this operand's origin and the one found before it.
    for (let a = instr.args.length - 1; a >= 0; a--) {
      const temp = instr.args[a]!;
      if (!this.isHeapSlot(temp)) continue; // scalars ride along unmarked
      let found = -1;
      let produced = false;
      for (let j = cut - 1; j >= 0; j--) {
        const cand = out[j]!;
        if (cand.k === "dup" && cand.dst === temp) {
          found = j;
          break;
        }
        // An owned temp's producer: a call result, a literal, or an
        // allocation — exactly one strong reference the owned twin's drop
        // would release, and a post-call drop can release instead.
        if (
          (cand.k === "call" || cand.k === "loadStaticString" || cand.k === "concatN") &&
          cand.dst === temp
        ) {
          found = j;
          produced = true;
          break;
        }
        if (cand.k === "if" || cand.k === "while" || cand.k === "blockScope") {
          return undefined; // a branch-merged carrier or foreign control flow
        }
        if (instrMentions(cand, temp)) return undefined;
      }
      if (found === -1) return undefined;
      if (produced) {
        // The window between the producer and the call was already vetted by
        // the scan above (any mention of the temp would have bailed).
        ownedTemps.push(temp);
        cut = found;
        continue;
      }
      const dup = out[found] as Extract<IrInstr, { k: "dup" }>;
      const src = dup.src;
      if (this.fn.locals[src]?.isTemp === true) return undefined;
      const srcState = state.get(src) ?? "uninit";
      if (srcState !== "owned" && srcState !== "maybe") return undefined;
      // Between the dup and the call the source may only be borrowed-read
      // (the other operand's `loadLocal` copy, a dup riding to elsewhere).
      for (let j = found + 1; j < cut; j++) {
        const cand = out[j]!;
        if (cand.k === "if" || cand.k === "while" || cand.k === "blockScope") return undefined;
        if (instrMentions(cand, src) && !instrBorrowsOnly(cand, src) && !(cand.k === "dup" && cand.src === src)) {
          return undefined;
        }
      }
      dups.push({ index: found, temp, src });
      cut = found;
    }
    if (dups.length === 0) return undefined;
    // Two owned operands sharing one temp (`f(t, t)`) would drop it twice.
    if (new Set(ownedTemps).size !== ownedTemps.length) return undefined;
    // Rewrite: swap every dup'd operand for its source and remove the dup,
    // keep the owned operands as arguments, and retire each removed dup's
    // temp from the slot bookkeeping (it is absent from the emitted
    // list, so its frame-end drop must vanish).
    const dupIndices = new Set(dups.map((d) => d.index));
    const srcByTemp = new Map(dups.map((d) => [d.temp, d.src] as const));
    const newArgs = instr.args.map((arg) => srcByTemp.get(arg) ?? arg);
    for (const d of dups) {
      state.set(d.temp, "consumed");
    }
    for (const t of ownedTemps) {
      state.set(t, "consumed");
    }
    for (let j = out.length - 1; j >= 0; j--) {
      if (dupIndices.has(j)) out.splice(j, 1);
    }
    // The swapped-in source locals ride the call's mention retirement from
    // here on; charge each one so the counts stay exact.
    for (const d of dups) {
      this.budgetMention(d.src);
    }
    const postDrops: IrInstr[] = ownedTemps.map((t) => ({ k: "drop", local: t }) as IrInstr);
    return { call: { ...instr, func: borrowedName, args: newArgs, borrowArgs: true }, postDrops };
  }

  processFn(): IrInstr[] {
    this.resetFrames();
    const state = new Map<number, SlotState>();

    // Parameters enter as owned references owned by the callee — except a
    // mut method's borrowed receiver: it enters as a borrowed view (the
    // caller keeps ownership and its binding fully usable), so the callee's
    // frame-end drop skips it and the object's one drop stays exactly where
    // it was, at the caller's scope end.
    for (const param of this.fn.params) {
      if (this.isManagedSlot(param.index)) {
        state.set(param.index, param.borrowedRecv === true ? "borrowed" : "owned");
        this.setHome(param.index);
      }
    }

    const result = this.walk(this.fn.body, state);
    const out = [...result.instrs];
    // The extraResult row's words MOVE OUT through every return's raw push
    // (the emitter pushes the self parameter's final member values after the
    // declared result; each call site's dst2 collects them): the function
    // frame end must not release what the returns already handed to the
    // caller. The row's own lifecycle (each replace releasing the old
    // variant's payloads, the guard counts pairing) stays intact — only the
    // final frame-end drop steps aside. A value struct's group row is
    // untracked, so the mark answers nothing there; an ENUM receiver's row
    // is a tracked guarded group, and without the mark its frame-end
    // dropGuarded released the payloads the dst2 copy still held — the
    // caller then read them freed (the Run arm's array len answered stale
    // words, the whole-variant replace's loop sum lost every Run term).
    if (this.fn.extraResult !== undefined) {
      state.set(this.fn.extraResult, "consumed");
    }
    // Function frame end: drop params and surviving top-level slots.
    out.push(...this.collectFrameEndDrops(state));
    // The root frame's home list joins the recording (it never pops inside
    // the walk — processFn closes it here): the function's parameters and
    // top-level slots are the pad's outermost drop group.
    this.unwindFrames.push([...this.frames[0]!.slots]);
    // The pad walk runs with recording frozen (see popFrameRecording).
    this.recordingFrames = false;
    // The unwind build's pad content: the guarded defer replays
    // process as a second body over a fresh root frame whose every heap
    // slot enters `maybe` — the pad runs at an arbitrary trap point, where
    // each slot is owned-or-already-zero. The reads dup like the natural
    // exits' reads, the moves zero their sources, and the frame-end drops
    // (also null-safe) stay: the composed pad's own drop walk re-reads
    // zeroed slots as no-ops, never a second release.
    if (this.fn.padDefers !== undefined) {
      this.resetFrames();
      const padState = new Map<number, SlotState>();
      for (const local of this.fn.locals) {
        if (local.heap === true || this.isGuardedSlot(local.index)) padState.set(local.index, "maybe");
      }
      const padResult = this.walk(this.fn.padDefers, padState);
      const padOut = [...padResult.instrs];
      padOut.push(...this.collectFrameEndDrops(padState));
      this.fn.padDefers = padOut;
    }
    // The landing pad's drop groups (see `unwindFrames`): the frames this
    // function's walk completed, creation order, each frame's home slots in
    // initialization order.
    if (this.unwindFrames.length > 0) {
      this.fn.unwindFrames = this.unwindFrames;
    }
    return out;
  }

  private walk(rootInstrs: IrInstr[], rootState: Map<number, SlotState>): WalkResult {
    // Explicit-stack traversal over WalkFrames: each `if`/`while` spawns child
    // frames that run to completion before the parent resumes after them, so
    // the JS stack depth stays independent of the instruction tree's depth.
    const stack: WalkFrame[] = [
      {
        instrs: rootInstrs,
        i: 0,
        out: [],
        terminated: false,
        state: rootState,
        parent: undefined,
        onDone: undefined,
      },
    ];
    let result: WalkResult | undefined;

    drive: while (stack.length > 0) {
      const fr = stack[stack.length - 1]!;

      // Frame exhausted: fold its result into the parent, or return it.
      if (fr.i >= fr.instrs.length) {
        const res: WalkResult = { instrs: fr.out, terminated: fr.terminated };
        stack.pop();
        if (fr.parent === undefined) {
          result = res;
          break;
        }
        this.resumeChild(fr, res, stack);
        continue;
      }

      const instrs = fr.instrs;
      const i = fr.i;
      fr.i++;
      const instr = instrs[i]!;
      const out = fr.out;
      const state = fr.state;
      this.retireMentions(instr);
      switch (instr.k) {
        case "const":
        case "loadStaticString":
        case "constAddr": {
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "concatN": {
          for (let i = 0; i < instr.pieces.length; i++) {
            if (!isScalarPiece(instr, i)) {
              this.consumeSlot(instr.pieces[i]!, state);
            }
          }
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "allocStruct": {
          for (const field of instr.fields) {
            this.consumeStoredGroup(field.src, state);
          }
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "allocEnum": {
          // Allocation consumes every payload value it stores.
          for (const payload of instr.payloads) {
            this.consumeStoredGroup(payload.src, state);
          }
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "enumInit": {
          // The inline group assembly: every payload temp is a non-heap
          // scalar or group (the eligibility law), so the consume/init
          // bookkeeping follows the scalar slots' law — consumeSlot and
          // initSlot are no-ops here. Nothing is allocated, nothing to dup,
          // nothing to drop: the zero-heap performance law means the RC
          // pass has nothing to balance for an inline enum. A GUARDED
          // payload (a guarded group spliced member-wise) is the one
          // exception: its handle word is COPIED into the assembled group,
          // so the source keeps ownership and the assembled group's own
          // whole-group bump (after the init) adds the count. A guarded
          // span row payload (the assembled group stores the row's words
          // member-wise) rides the borrowed transition — the assembled
          // enum's own disposal releases the embedded words (the drop
          // walk's enum arm), the row's words stay bit-valid.
          for (const payload of instr.payloads) {
            this.consumeStoredGroup(payload.src, state);
          }
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "allocClosure": {
          // Allocation consumes every capture value it stores. A GROUP
          // capture (a value struct or inline enum receiver) expands to one
          // entry per member word, all naming the SAME source temp — the
          // group moves whole, so the source consumes exactly once no
          // matter how many member entries carry it. A guarded span row
          // capture moves to "borrowed": the env span owns the words now
          // (the env's disposal walk releases the embedded handles), the
          // frame's row no longer drops, and the envBits-stamped read-back
          // law handles the reads.
          const consumed = new Set<number>();
          for (const capture of instr.captures) {
            if (consumed.has(capture.src)) continue;
            consumed.add(capture.src);
            this.consumeStoredGroup(capture.src, state);
          }
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "allocDyn": {
          // Allocation consumes the payload reference it stores.
          this.consumeSlot(instr.payload, state);
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "binop":
        case "unop": {
          if (instr.k === "binop") {
            this.consumeSlot(instr.lhs, state);
            this.consumeSlot(instr.rhs, state);
          } else {
            this.consumeSlot(instr.src, state);
          }
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "convert": {
          // Cast operands are non-heap scalars (checker-enforced), so the
          // consume/init bookkeeping is a no-op; the instruction passes through.
          this.consumeSlot(instr.src, state);
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "enumTag": {
          // Borrows `local`; result is a plain i32 tag.
          out.push(instr);
          if (this.isDeadTempContainer(instr.local, state)) {
            this.dropDeadContainer(instr.local, out, state);
          }
          break;
        }

        case "convertInt": {
          // Plain integer width change: no heap involvement.
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "reinterpret": {
          // Bit reinterpretation (f64<->i64, f32<->i32): non-heap operands
          // only, so the ownership bookkeeping is a no-op.
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "loadPacked": {
          // A packed member load through a dynamic address (a view field's
          // read, or the struct-array lever's direct element field read):
          // every packed member is a scalar, so the bookkeeping is the
          // scalar law — nothing to dup, nothing to drop — EXCEPT the
          // direct read's handle word (`heap: true`, the loadField law's
          // twin): the loaded handle joins the frame as owned, the flag
          // rewrites to the dupReg.
          this.initSlot(instr.dst, out, state, "owned");
          if (instr.heap === true) {
            const stripped: typeof instr = { ...instr };
            delete stripped.heap;
            out.push(stripped);
            out.push({ k: "dupReg", reg: instr.dst });
          } else {
            out.push(instr);
          }
          break;
        }

        case "storePacked": {
          // A packed member store through a dynamic address (a view field's
          // write): the value is a scalar the store consumes.
          this.consumeSlot(instr.src, state);
          out.push(instr);
          break;
        }

        case "simdSplat":
        case "simdExtractLane":
        case "simdReplaceLane": {
          // The SIMD intrinsics: every operand is a non-heap scalar or a
          // v128 value (the checker refuses V128 in every heap position), so
          // the consume/init bookkeeping is the scalar law — nothing to dup,
          // nothing to drop.
          this.consumeSlot(instr.src, state);
          if (instr.k === "simdReplaceLane") this.consumeSlot(instr.value, state);
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "simdBitSelect":
        case "simdShuffle": {
          // The ternary blend and the byte permute: the same all-non-heap
          // law as the lane intrinsics above — the scalar consume/init
          // bookkeeping, nothing to dup, nothing to drop.
          this.consumeSlot(instr.a, state);
          this.consumeSlot(instr.b, state);
          if (instr.k === "simdBitSelect") this.consumeSlot(instr.mask, state);
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "loadField":
        case "loadPayload": {
          if (instr.k === "loadField" && instr.envBits === true) {
            // The env/cell read-back mark: this destination's words are bit
            // copies whose owning count lives in the env span or the cell —
            // a guarded group read out of it must bump its own count (the
            // groupGet case below) instead of consuming the owner's
            // reference. The mark rides the RC pass only; the emitter is
            // untouched (the load spells the same member-wise copy either
            // way). A GUARDED destination (a span row read whole out of the
            // env — the captured struct's own row shape) records BORROWED,
            // never owned: the env's disposal releases those words, and an
            // owned row's frame-end release would spend them a second time
            // (live_objects read -1 after the loop-closure pin).
            this.envBitSlots.add(instr.dst);
            if (this.isGuardedSlot(instr.dst)) {
              state.set(instr.dst, "borrowed");
              out.push(instr);
              break;
            }
          }
          if (instr.borrowed === true) {
            // A mut call's receiver step: the destination holds a non-owning
            // copy of the field's pointer — the reference belongs to the
            // caller's field slot, not to this frame. Rewrite to the scalar
            // shape (no dupReg) and leave the owner slot's ownership
            // untouched. The destination records "borrowed" for as long as
            // the temp lives (the same law the borrowed loadLocal spells):
            // a later read of the temp feeding a collection builtin — the
            // loop passes' re-spelled receiver reads over the field-path
            // binder's preheader binding (lower/fieldbind.ts) — then rides
            // the borrowed twin instead of dup + owned call, exactly the
            // shape the access through a local binding of the field makes.
            if (this.isHeapSlot(instr.dst)) {
              state.set(instr.dst, "borrowed");
            }
            out.push({ ...instr, heap: false });
            break;
          }
          this.initSlot(instr.dst, out, state, "owned");
          if (instr.heap) {
            out.push({ ...instr, heap: false });
            out.push({ k: "dupReg", reg: instr.dst });
          } else {
            out.push(instr);
            // The destination is a GUARDED group: the load copied an
            // embedded group's words member-wise out of a boxed enum's slot
            // (a group-typed payload whose slot is non-heap), so the copy
            // takes its own count — the whole-group bump under dst's own
            // tag. The container keeps ownership of its own embedded word
            // (its disposal releases it); without the bump the copy's
            // release would consume the container's reference out from
            // under any other holder of the box.
            if (this.isGuardedGroupSlot(instr.dst)) {
              out.push({ k: "dupGuarded", reg: instr.dst });
            }
          }
          if (this.isDeadTempContainer(instr.local, state)) {
            this.dropDeadContainer(instr.local, out, state);
          }
          break;
        }

        case "loadLocal": {
          // A borrowed read — a mut call's receiver or a slice view's
          // owner word: the word is copied out without RC effect — no dup,
          // no transfer, the destination never joins the frame's drop set.
          // The source slot keeps its reference (dropped exactly once at
          // its own scope end, so the object cannot die under the view);
          // a heap destination records "borrowed" so the verifier balances
          // it as alive-at-exit by design, a scalar destination stays
          // untracked as ever.
          if (instr.borrow === true) {
            if (this.isHeapSlot(instr.src) || this.isGuardedSlot(instr.src)) {
              state.set(instr.dst, "borrowed");
            } else {
              this.initSlot(instr.dst, out, state, "owned");
            }
            out.push(instr);
            break;
          }
          if (this.isGuardedGroupSlot(instr.src)) {
            // A guarded group read is a member-wise COPY whose handle word
            // needs the count: the copy fills dst's slots (tag included),
            // then the whole-group bump adds the reference under dst's own
            // tag. The source keeps ownership — a read never consumes.
            this.initSlot(instr.dst, out, state, "owned");
            out.push(instr);
            out.push({ k: "dupGuarded", reg: instr.dst });
            break;
          }
          if (this.isHeapSlot(instr.src)) {
            // Borrowed-receiver selection: a read of a heap local feeding a
            // collection builtin becomes ONE borrowed call when the state
            // machine can prove the source local keeps its own reference
            // across the call. A dup would bump the refcount only for the
            // callee to drop the copy immediately; the borrowed variant skips
            // both operations and the receiver local's ownership is untouched.
            // When the proof does not hold (uninit/consumed source, receiver
            // temp written by another instruction, a consumed expression temp
            // — which never matches this load pattern), the dup + owned call
            // stay in place.
            const target = this.findBorrowTarget(instrs, i, instr.dst, instr.src);
            if (target !== -1) {
              const srcState = state.get(instr.src) ?? "uninit";
              // A borrowed source slot holds a live non-owning reference (a
              // mut receiver's borrowed read, an inlined leaf's borrowed
              // argument): the helper's borrowed twin only reads it, and
              // the owner's reference pins the object for the whole call.
              if (srcState === "owned" || srcState === "maybe" || srcState === "borrowed") {
                const callInstr = instrs[target] as Extract<IrInstr, { k: "call" }>;
                instrs[target] = {
                  ...callInstr,
                  func: `${callInstr.func}_b`,
                  args: [instr.src, ...callInstr.args.slice(1)],
                  borrowRecv: true,
                };
                // The rewrite makes the call ahead mention the source local;
                // charge that mention now so `retireMentions` stays balanced.
                this.budgetMention(instr.src);
                // The argument instructions between this load and the rewritten
                // call are processed by the ordinary loop iterations that
                // follow; the call case below handles the borrowed receiver.
                break;
              }
            }
            // Last-use move: when this read is the slot's final mention, the
            // consuming call ahead can take the slot itself — no dup, no
            // frame-end drop (see `tryMoveLastUse`).
            if (this.tryMoveLastUse(instrs, i, instr.dst, instr.src, state)) {
              break;
            }
            this.initSlot(instr.dst, out, state, "owned");
            out.push({ k: "dup", dst: instr.dst, src: instr.src });
          } else {
            out.push(instr);
          }
          break;
        }

        case "dup": {
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          break;
        }

        case "dupReg":
        case "drop":
        case "dropGuarded": {
          out.push(instr);
          // An explicit lowerer drop releases the slot's reference here:
          // mark it consumed so the frame-end walks emit no second
          // (null-safe but redundant) drop of the slot — a second drop
          // stranded the sandwich's pair elision, whose window closes at
          // the FIRST drop and left the later one naming a deleted dup.
          // A dupReg is its own in-place bump (released with the source
          // slot) and keeps its bookkeeping untouched. A dropGuarded is
          // the drop law's guarded spelling (the release bookkeeping is
          // identical; the emitter guards it on the slot's tag).
          if (instr.k === "drop" || instr.k === "dropGuarded") {
            const dropped = state.get(instr.local) ?? "uninit";
            if (dropped === "owned" || dropped === "maybe") {
              state.set(instr.local, "consumed");
            }
          }
          break;
        }

        case "closureKeepAlive": {
          // The closures-out crossing's registration read: a BORROWED read
          // of the closure slot (the registration table takes its own
          // reference inside the runtime body), so the slot's ownership is
          // untouched — the caller's own frame-end drop remains the
          // object's last word. Pushed through unchanged; the pass inserts
          // nothing around it and consumes nothing through it.
          out.push(instr);
          break;
        }

        case "groupInit":
        case "groupGet":
        case "groupSet": {
          // The value-struct group shapes: every operand is a non-heap
          // scalar or a group (isHeap is false — the eligibility law
          // guarantees it), so the consume/init bookkeeping follows the
          // scalar slots' law for PLAIN rows. A GUARDED row's own member
          // words carry handle counts — the guarded shapes below spell its
          // law (the read bump, the overwrite pre-release).
          if (instr.k === "groupGet" && this.isGuardedGroupSlot(instr.src)) {
            // The guarded member read: the freshly loaded word owns a NEW
            // reference — the member-form bump adds it under the source's
            // tag — and the source slot keeps its own (a member read never
            // consumes the group). A read into a group destination's member
            // span lands on that group's guarded word: the whole-group bump
            // (the layouts match by the assignment law).
            out.push(instr);
            if (instr.dstMember === undefined) {
              out.push({ k: "dupGuarded", reg: instr.dst, src: instr.src, member: instr.member });
            } else {
              out.push({ k: "dupGuarded", reg: instr.dst });
            }
            break;
          }
          if (instr.k === "groupGet" && this.isGuardedSpanSlot(instr.src)) {
            // The SPAN ROW read: the row keeps ownership (a member read
            // never consumes it — the row's embedded words die under their
            // group's tag at the row's own frame end), and a read that
            // lands a whole GROUP (a guarded enum temp, or another span
            // row) takes its own count under the destination's freshly
            // filled tag — the read-side twin of the row's frame-end law.
            // Without the bump the copy would hold the row's count only as
            // a bit copy: the temp's release would consume the row's
            // reference out from under the row (the read-steal face — the
            // second read answered freed memory). The envBits-stamped
            // sources sit outside this law (their bump below is the same
            // insertion for the env-span face; the two never stack).
            // Scalar destinations read one word — no count of its own
            // rides a tag/scalar word, so no bump and no state.
            //
            // The destination's fill law: ONE init for the whole fill
            // sequence, at the FIRST member (a reused temp's old words
            // release under their own — still valid — tags before the
            // first fill overwrites them), never between the fills: a
            // mid-sequence release would guard-test the NEW tag word over
            // a LATER fill's live payload word and consume a count the
            // temp holds only as the copy (the depth-3 read answered the
            // zeroed word).
            if (this.isGuardedSlot(instr.dst)) {
              const firstFill = instr.dstMember === undefined || instr.dstMember === 0;
              if (firstFill) this.initSlot(instr.dst, out, state, "owned");
            }
            out.push(instr);
            // The scalar-piece read's own count: a member read into a PLAIN
            // HEAP slot (a value-struct assembly's handle piece — the
            // declared type of a guarded enum's handle word is the payload's
            // own, a string, so the piece is a managed slot the load's
            // groupGet never bumps) owns the count of the word it just
            // lifted. The row keeps ownership (the law above), so without
            // this bump the piece held the row's count only as a bit copy
            // and the consuming allocation's release would free the row's
            // reference out from under it — the read-steal face on a scalar
            // piece (the double-nest splice `Wrap { inner: Inner { t:
            // ps[i].t } }` answered it: the Wrap row and the dead Inner
            // temp both claimed the string). The dupReg is the loadField
            // law's twin spelling: the loaded word bumps in place. A
            // non-heap piece (the tag word, an i32) carries no count and no
            // bump — the same rule the guarded-destination bump below
            // spells for whole-group reads.
            if (this.isHeapSlot(instr.dst) && !this.envBitSlots.has(instr.src)) {
              out.push({ k: "dupReg", reg: instr.dst });
            }
            // The copy's own count, under the destination's freshly filled
            // tag. This branch INTERCEPTS the groupGet walk (the plain path
            // and the envBits law below never run for a span-row source),
            // so it carries BOTH faces' insertion: the frame-owned row
            // reads bump under this law, and the envBits-stamped sources
            // keep THEIR law's shape here (a guarded GROUP destination —
            // the enum temp the match fills — bumps exactly as the envBits
            // law spelled before this branch existed; skipping it lost the
            // read's count while its release still fired, and live_objects
            // read -1 after the loop-closure pin).
            const frameOwnedBump = this.isGuardedSlot(instr.dst) && !this.envBitSlots.has(instr.src);
            const envBitsBump = this.envBitSlots.has(instr.src) && this.isGuardedGroupSlot(instr.dst);
            if (frameOwnedBump || envBitsBump) {
              const members = groupTypeMembers(this.fn.locals[instr.dst]!.type);
              if (instr.dstMember === undefined || (members !== undefined && instr.dstMember === members.length - 1)) {
                out.push({ k: "dupGuarded", reg: instr.dst });
              }
            }
            break;
          }
          if (instr.k === "groupSet" && this.isGuardedGroupSlot(instr.dst)) {
            // The GUARDED ENUM temp's member fill (the struct literal's
            // splice of a guarded enum field read out of a heap row, the
            // dead zero's member writes): ONE init for the whole fill
            // sequence, at the FIRST member (the tag word — a fill always
            // starts there), never between the fills: a mid-sequence
            // release would guard-test the NEW tag word over a LATER
            // fill's live payload word (the span-row read's fill law, the
            // write-side twin). The reused temp's old words release under
            // their own — still valid — tag before the first fill
            // overwrites it (initSlot's defensive whole-row drop, which
            // fires only when the row holds a count of its own: owned or
            // maybe; a borrowed row's counts live in the allocation that
            // consumed it, so its re-fill needs no release). The
            // per-member sources are the fill's read pieces — untracked
            // scalars whose counts the dup spellings carry — so the
            // consume is the scalar no-op; the row lands owned and its
            // release is the frame-end law's.
            this.consumeSlot(instr.src, state);
            const firstFill = instr.member === undefined || instr.member === 0;
            if (firstFill) {
              this.initSlot(instr.dst, out, state, "owned");
            }
            out.push(instr);
            break;
          }
          if (instr.k === "groupSet" && this.isGuardedSpanSlot(instr.dst)) {
            // The SPAN ROW member overwrite: the span's old embedded words
            // release under their own tag BEFORE the first fill overwrites
            // the tag word (the dropFieldGuarded law's row twin — the
            // member form names the span's start so the row's OTHER
            // members' words stay untouched). The row keeps ownership: a
            // member write never re-initializes the row.
            const rowType = this.fn.locals[instr.dst]!.type;
            if (instr.member !== undefined && this.groupMemberIsGuardedSpanStart(rowType, instr.member)) {
              out.push({ k: "dropGuarded", local: instr.dst, member: instr.member });
            }
            this.consumeSlot(instr.src, state);
            out.push(instr);
            break;
          }
          if (instr.k === "groupInit") {
            for (const field of instr.fields) this.consumeSlot(field.src, state);
          } else {
            this.consumeSlot(instr.src, state);
          }
          this.initSlot(instr.dst, out, state, "owned");
          out.push(instr);
          // The EMBEDDED copy bump, capture-span face: a groupGet whose
          // SOURCE was stamped `envBits` (a group read back out of a
          // closure env's capture span or a mut-capture cell — the words
          // are bit copies whose owning count lives in the env/cell, and
          // the env/cell's disposal walk releases it) lands a GUARDED group
          // destination. The copy takes its own count under its own tag;
          // without it the copy's release would consume the env's reference
          // out from under the span that owns it — the captured struct's
          // first enum read dropped the captured object while the env still
          // carried its handle. Reads whose source bits have a FRAME owner
          // (a plain local's member slots, a heap struct's field read
          // chain) keep the existing law untouched — their accounting is a
          // separate face, not this one. The bump rides the copy's LAST
          // member instruction: the member-wise fill spells one groupGet
          // per word (dstMember 0, 1, ...), and the tag word is valid only
          // once its own fill has run — bumping earlier would guard-test a
          // half-filled slot (the first fill lands the tag, the second the
          // handle word).
          if (instr.k === "groupGet" && this.envBitSlots.has(instr.src) && this.isGuardedGroupSlot(instr.dst)) {
            const members = groupTypeMembers(this.fn.locals[instr.dst]!.type);
            if (instr.dstMember === undefined || (members !== undefined && instr.dstMember === members.length - 1)) {
              out.push({ k: "dupGuarded", reg: instr.dst });
            }
          }
          break;
        }

        case "storeLocal": {
          // Drop the old value of the destination before overwriting.
          if (this.isGuardedSlot(instr.dst) || (instr.src !== undefined && this.isGuardedSlot(instr.src))) {
            // A guarded group's assignment is the COPY law, always: the
            // destination's own word bumps under its tag (the count the
            // copy holds) and the source keeps ownership — its frame-end
            // release fires as usual. The destination's previous word
            // releases BEFORE the store overwrites it. The move/copy
            // distinction cannot serve here: the later passes CLONE
            // guarded-arm subtrees (the async resolver's regions), and a
            // shared instruction object walked at two sites would carry one
            // move-or-copy mark for two different dataflow facts — a count
            // skew the copy law cannot produce (every +1 rides its own -1).
            const prevG = state.get(instr.dst) ?? "uninit";
            if (prevG === "owned" || prevG === "maybe") {
              out.push(this.slotDrop(instr.dst));
            }
            if (!this.homeHas(instr.dst)) {
              this.setHome(instr.dst);
            }
            instr.guardedCopy = true;
            out.push(instr);
            out.push({ k: "dupGuarded", reg: instr.dst });
            state.set(instr.dst, "owned");
            break;
          }
          this.consumeSlot(instr.src, state);
          if (this.isHeapSlot(instr.dst)) {
            // The overwrite law across the legalizer's carrier rows: a
            // store into a declared row kills the carrier chain of that
            // binding — the store IS the value's last use, so the carried
            // object dies here (its drop hooks fire now, at the death the
            // spec spells) instead of lingering owned until the chain's
            // frame-end drop releases it after the program moved on. The
            // chain walks transitively (a carrier of a carrier is the
            // nested-loop plumbing of the same binding); only owned-or-
            // maybe rows drop, and every drop is followed by the null
            // re-home (the zero write `declareLocal` spells for a heap
            // row) — a later drop that a maybe-merge still owes at the
            // loop's latch lands on the null and releases nothing, the
            // same no-op a zeroed heap local's drop is everywhere.
            const killCarrier = (row: number): void => {
              const cs = state.get(row) ?? "uninit";
              if (cs === "owned" || cs === "maybe") {
                out.push(this.slotDrop(row));
                out.push({ k: "declareLocal", local: row });
                state.set(row, "uninit");
              }
              const next = this.carrierRowsByDeclared.get(row);
              if (next !== undefined) for (const n of next) killCarrier(n);
            };
            const carriers = this.carrierRowsByDeclared.get(instr.dst);
            if (carriers !== undefined) {
              for (const row of carriers) killCarrier(row);
            }
            const prev = state.get(instr.dst) ?? "uninit";
            if (prev === "owned" || prev === "maybe") {
              out.push({ k: "drop", local: instr.dst });
            }
            if (!this.homeHas(instr.dst)) {
              this.setHome(instr.dst);
            }
            state.set(instr.dst, "owned");
          }
          out.push(instr);
          break;
        }

        case "declareLocal": {
          // The init's state decides the binding's: an OWNED init (the
          // ordinary `let yv = y.data` — the read's dup fills the row) makes
          // an owned binding; a BORROWED init (the field-path binder's
          // preheader binding, lower/fieldbind.ts — the row is initialized
          // by the borrowed field read) makes a borrowed VIEW. The view's
          // law is the borrowed parameter's: no frame-end drop (the row
          // holds no reference of its own), alive at exit by design, and the
          // object's lifetime is the owner chain's — the binder's scan
          // proved that chain frozen across the loop before it bound.
          const initState =
            instr.init !== undefined ? (state.get(instr.init) ?? "uninit") : undefined;
          const guardedInit =
            instr.init !== undefined &&
            (this.isGuardedSlot(instr.local) || this.isGuardedSlot(instr.init));
          if (guardedInit) {
            // The guarded assignment law, declare form: the init COPIES
            // (the row's word bumps under its tag; the init keeps ownership
            // — the same always-copy law storeLocal's branch spells, for
            // the same cloned-subtree reason). The row's previous word (a
            // redeclared loop row) releases BEFORE the init overwrites it,
            // and a borrowed init stays the view law's word.
            const prev = state.get(instr.local) ?? "uninit";
            if (prev === "owned" || prev === "maybe") {
              out.push(this.slotDrop(instr.local));
              state.set(instr.local, "consumed");
            }
            if (!this.homeHas(instr.local)) {
              this.setHome(instr.local);
            }
            instr.guardedCopy = initState !== "borrowed";
            out.push(instr);
            if (instr.init !== undefined && initState !== "borrowed") {
              out.push({ k: "dupGuarded", reg: instr.local });
            }
            state.set(
              instr.local,
              instr.init !== undefined ? (initState === "borrowed" ? "borrowed" : "owned") : "uninit",
            );
            break;
          }
          if (instr.init !== undefined) {
            this.consumeSlot(instr.init, state);
          }
          // A guarded span row joins the heap slots here too: the no-init
          // declare is the INLINER'S CARRIER law (the call's destination row
          // declared before the blockScope region so its home is the
          // caller's frame — a block-exit drop would release the return
          // value before the continuation reads it).
          if (this.isHeapSlot(instr.local) || this.isGuardedSlot(instr.local)) {
            const prev = state.get(instr.local) ?? "uninit";
            if (prev === "owned" || prev === "maybe") {
              out.push(this.slotDrop(instr.local));
              state.set(instr.local, "consumed");
            }
            if (!this.homeHas(instr.local)) {
              this.setHome(instr.local);
            }
            state.set(
              instr.local,
              instr.init !== undefined ? (initState === "borrowed" ? "borrowed" : "owned") : "uninit",
            );
          }
          out.push(instr);
          break;
        }

        case "dropField": {
          // A lowering-time release (the boxed enum's whole-variant replace
          // drops the old variant's heap payloads before it writes the new
          // words): the position is the lowerer's deliberate order, so the
          // instruction passes through untouched.
          out.push(instr);
          break;
        }

        case "storeField": {
          this.consumeSlot(instr.src, state);
          // Overwriting a heap field drops the old value first.
          const def = this.structDefOfSlot(instr.local);
          const field = def === undefined ? undefined : fieldAtOffset(def, instr.offset);
          if (field !== undefined && field.heap) {
            if (field.weak) {
              out.push({ k: "dropField", local: instr.local, offset: instr.offset, weak: true });
            } else {
              out.push({ k: "dropField", local: instr.local, offset: instr.offset });
            }
          }
          // Overwriting a field whose type is a GUARDED inline enum releases
          // the old embedded handle words under the field's own tag first —
          // the dropField law's guarded twin (the embedded words are
          // non-heap slots the heap law never walks). A field whose VALUE
          // STRUCT layout reaches a guarded enum releases depth-first under
          // each embedding's tag — the same walk the drop runtime spells.
          if (
            field !== undefined &&
            ((field.type.kind === "enum" && field.type.def.inline === true && isGuardedInlineEnum(field.type)) ||
              isGuardedSpanRowType(field.type))
          ) {
            out.push({ k: "dropFieldGuarded", local: instr.local, offset: instr.offset });
          }
          out.push(instr);
          // A container temp is dead after its last mention (unique index,
          // minted per expression): dropping it here instead of at scope end
          // keeps the object's strong count tracking the source program —
          // observable through weak_upgrade, whose target must upgrade to
          // None once the program's last strong reference is gone — and
          // keeps peak memory tight under field-mutation loops.
          if (this.isDeadTempContainer(instr.local, state)) {
            this.dropDeadContainer(instr.local, out, state);
          }
          break;
        }

        case "call": {
          // Two-operand borrow: `dup a; dup b; call rho_str_eq` becomes one
          // `rho_str_eq_borrow` on the source locals when at least one operand
          // temp was dup'd off a local that keeps its own reference across the
          // call; owned operand temps ride along with an explicit post-call
          // drop replacing the one the owned twin's body performed (see
          // `tryBorrowArgs`).
          let callInstr = instr;
          let postDrops: IrInstr[] = [];
          if (callInstr.borrowRecv !== true && BORROW_ARGS.has(callInstr.func)) {
            const rewritten = this.tryBorrowArgs(callInstr, out, state);
            if (rewritten !== undefined) {
              callInstr = rewritten.call;
              postDrops = rewritten.postDrops;
            }
          }
          // A borrowed receiver (or fully borrowed arguments) is only read:
          // the slots' ownership states are left exactly as they were (the
          // callee neither takes nor drops them).
          if (callInstr.borrowArgs !== true && !RAW_PTR_READS.has(callInstr.func)) {
            for (let a = callInstr.borrowRecv === true ? 1 : 0; a < callInstr.args.length; a++) {
              this.consumeSlot(callInstr.args[a]!, state);
            }
          }
          if (callInstr.dst !== undefined && callInstr.borrowResult !== true) {
            this.initSlot(callInstr.dst, out, state, "owned");
          }
          if (callInstr.dst2 !== undefined) {
            // The mut call's extra-result group (the replaced self's words,
            // the writeback storeLocal collects member-wise). A value
            // struct's group locals are untracked scalars — initSlot is a
            // no-op there — but an ENUM receiver's group is a tracked
            // guarded group slot: without the init the writeback's guarded
            // storeLocal read a slot both walks still read uninit, and the
            // verifier refused the program ("copied before initialization").
            this.initSlot(callInstr.dst2, out, state, "owned");
          }
          // A borrowed-RESULT element get (the indexed place's element read):
          // the destination holds a non-owning copy of the slot's word — the
          // reference belongs to the collection — so it joins the loadField
          // borrowed shape's bookkeeping: untracked here, "borrowed" in the
          // verifier. No dup is inserted and no frame-end drop is expected.
          out.push(callInstr);
          out.push(...postDrops);
          break;
        }

        case "callIndirect": {
          // Same consumption discipline as a direct call: the env reference
          // and the arguments transfer to the callee — except under the
          // borrowed-env convention (a fn-value call): the callee object is
          // only read, so its slot keeps its reference and the hoisted
          // body's `$env` parameter (borrowedRecv) never releases it. The
          // object's lifetime is the fn value's own references'.
          if (instr.borrowRecv !== true) {
            this.consumeSlot(instr.callee, state);
          }
          for (const arg of instr.args) {
            this.consumeSlot(arg, state);
          }
          if (instr.dst !== undefined) {
            this.initSlot(instr.dst, out, state, "owned");
          }
          out.push(instr);
          break;
        }

        case "if": {
          // Both branch states are cloned at the `if`, before any branch runs.
          const thenState = cloneState(state);
          const elseState = cloneState(state);

          // Walk the branches to completion before this list resumes after
          // the `if`: the then-child first, then the else-child.
          this.pushFrame("block");
          stack.push({
            instrs: instr.then,
            i: 0,
            out: [],
            terminated: false,
            state: thenState,
            parent: fr,
            onDone: { kind: "ifThen", instr, elseState },
          });
          continue drive;
        }

        case "while": {
          // Condition temporaries live in an implicit block frame, marked
          // `cond` so the last-use move guard knows the code ahead repeats
          // every iteration. The condition and body phases share this list's
          // state map. The fn-frame slot snapshot rides to the `whileCond`
          // resume: guarded slots first homed from here on are the loop's
          // own per-iteration words (see `Frame.fnSlotsAtEntry`).
          this.pushFrame("cond");
          this.pendingLoopFnSlots = [...this.frames[0]!.slots];
          stack.push({
            instrs: instr.condInstrs,
            i: 0,
            out: [],
            terminated: false,
            state,
            parent: fr,
            onDone: { kind: "whileCond", instr },
          });
          continue drive;
        }

        case "blockScope": {
          // The inliner's early-return region: a single-entry, single-exit
          // stretch of caller code. Its frame collects the slots homed inside
          // (the mapped callee's locals and parameter copies), so they die at
          // region exit — on the fall-through via the frame-end drops the
          // resume appends, on a `leaveBlock` via dropFramesUpTo("scope"). The
          // state map is shared with the parent: there is one entry and both
          // exits merge inside (drops materialize before the block ends).
          this.pushFrame("scope");
          stack.push({
            instrs: instr.body,
            i: 0,
            out: [],
            terminated: false,
            state,
            parent: fr,
            onDone: { kind: "scopeBody", instr },
          });
          continue drive;
        }

        case "switch": {
          // Every arm is an exclusive branch starting from the switch's own
          // cloned entry state — the `if`'s discipline generalized to N+1
          // branches, walked one at a time (the resume chains to the next).
          const entryState = cloneState(state);
          const arms = [...instr.cases.map((c) => c.body), instr.fallback];
          this.pushFrame("block");
          stack.push({
            instrs: arms[0]!,
            i: 0,
            out: [],
            terminated: false,
            state: cloneState(entryState),
            parent: fr,
            onDone: { kind: "switchArm", instr, arm: 0, entryState, arms, done: [] },
          });
          continue drive;
        }

        case "return": {
          if (instr.src !== undefined) {
            this.consumeSlot(instr.src, state);
          }
          this.dropAllFrames(out, state);
          out.push(instr);
          fr.terminated = true;
          break;
        }

        case "brk":
        case "continue": {
          this.dropFramesUpTo("loop", out, state);
          out.push(instr);
          fr.terminated = true;
          break;
        }

        case "leaveBlock": {
          // The inlined callee's rewritten early return: release everything
          // the region held, then branch past the block. The carrier local
          // was homed outside the scope, so the value just stored into it
          // survives for the caller's continuation.
          const regionFrame = this.dropFramesUpTo("scope", out, state);
          if (regionFrame !== null) {
            this.recordLeaveState(regionFrame, state);
          }
          out.push(instr);
          fr.terminated = true;
          break;
        }

        case "unreachable": {
          out.push(instr);
          // The dead-end marks the frame terminated — the same rule the
          // balance verifier's own walk spells (`hardEnd` there). Without
          // it the arm's state folded into the continuation: a `?` lift's
          // Err arm ends in `__rho_trap` + `unreachable`, and its guarded
          // e temps (fn-frame homed, initialized only on that arm) read
          // owned through the blockScope leaveState fold — the later Err
          // arms' dropAllFrames then emitted drops of slots the verifier
          // (which does mark the end) still read uninit, refusing the
          // program with "drop of never-initialized slot".
          fr.terminated = true;
          break;
        }
      }
    }

    return result!;
  }

  /**
   * Fold a finished child list's result back into its parent frame: compute
   * the child's frame-end drops, pop its branch frame, and either spawn the
   * next phase (the `if`'s else branch, the `while`'s body) or merge the
   * branch states and append the resumed control instruction.
   */
  private resumeChild(child: WalkFrame, res: WalkResult, stack: WalkFrame[]): void {
    const parent = child.parent!;
    const job = child.onDone!;
    switch (job.kind) {
      case "ifThen": {
        const thenDrops = this.collectFrameEndDrops(child.state);
        this.popFrameRecording();

        this.pushFrame("block");
        stack.push({
          instrs: job.instr.else,
          i: 0,
          out: [],
          terminated: false,
          state: job.elseState,
          parent,
          onDone: {
            kind: "ifElse",
            instr: job.instr,
            thenRes: res,
            thenDrops,
            thenState: child.state,
          },
        });
        return;
      }

      case "ifElse": {
        const elseDrops = this.collectFrameEndDrops(child.state);
        this.popFrameRecording();

        const thenList = [...job.thenRes.instrs, ...job.thenDrops];
        const elseList = [...res.instrs, ...elseDrops];
        const state = parent.state;

        if (job.thenRes.terminated && res.terminated) {
          parent.terminated = true;
        } else if (job.thenRes.terminated) {
          // Clear-then-copy, the verifier's own fold: copying over the
          // shared map would leave entries neither arm carried, and a
          // terminated arm's discard must answer exactly what the
          // verifier's walk reads on the surviving path.
          state.clear();
          for (const [k, v] of child.state) state.set(k, v);
        } else if (res.terminated) {
          state.clear();
          for (const [k, v] of job.thenState) state.set(k, v);
        } else {
          const merged = mergeStates(job.thenState, child.state);
          for (const [k, v] of merged) state.set(k, v);
        }

        parent.out.push({ k: "if", cond: job.instr.cond, then: thenList, else: elseList });
        return;
      }

      case "whileCond": {
        // The condition phase shares the parent's state map, so its drops
        // collect against the same map.
        const condDrops = this.collectFrameEndDrops(child.state);
        const snapshot = this.pendingLoopFnSlots ?? [];
        this.pendingLoopFnSlots = undefined;
        this.popFrameRecording();

        // Loop body frame: its slots are dropped every iteration.
        const entryState = cloneState(parent.state);
        const loopFrame = this.pushFrame("loop");
        loopFrame.fnSlotsAtEntry = snapshot;
        stack.push({
          instrs: job.instr.body,
          i: 0,
          out: [],
          terminated: false,
          state: parent.state,
          parent,
          onDone: {
            kind: "whileBody",
            instr: job.instr,
            entryState,
            condInstrs: [...res.instrs, ...condDrops],
          },
        });
        return;
      }

      case "whileBody": {
        const bodyDrops = this.collectFrameEndDrops(child.state);
        const loopFrame = this.popFrameRecording();
        // The loop-fresh fn-frame slots (first homed in this loop's
        // condition or body) release at the body's end, each iteration: the
        // fn-frame home releases only once, so without this the next
        // iteration's fill adds a word the frame-end drop never answers —
        // the guarded-copy-in-loop leak (an inlined call's receiver group
        // copies are the canonical shape: the dup rides the body, the old
        // fn-frame release sat past the loop). The body-end drop also gives
        // a `brk`/`continue` exit a defined state (dropFramesUpTo releases
        // what those paths still hold). A row the body consumed on every
        // path (a match answer its merge read consumed) is excluded by the
        // state test — its fill's count went to the consumer, the existing
        // per-iteration law. The zero-iteration path emits nothing: the row
        // was never filled, the after-loop merge reads consumed-or-uninit,
        // and no frame-end drop fires.
        const snapshot = loopFrame.fnSlotsAtEntry ?? [];
        const bodyFresh = this.loopFreshFnSlots(snapshot, child.state).filter((slot) => {
          const s = job.entryState.get(slot) ?? "uninit";
          return s === "uninit" || s === "consumed";
        });
        for (const slot of bodyFresh) {
          bodyDrops.push(this.slotDrop(slot));
          child.state.set(slot, "consumed");
        }

        // Loop-carried states: a slot may hold the entry state (loop skipped)
        // or the exit state (after >= 1 iterations).
        const exitState = cloneState(parent.state);
        for (const [k, v] of mergeStates(job.entryState, exitState)) {
          parent.state.set(k, v);
        }

        parent.out.push({
          k: "while",
          condInstrs: job.condInstrs,
          cond: job.instr.cond,
          body: [...res.instrs, ...bodyDrops],
        });
        return;
      }

      case "scopeBody": {
        // The region's frame-end drops land INSIDE the block (the Wasm `end`
        // is the boundary); `leaveBlock` paths already released their slots on
        // the way out. Control always reaches the parent list: the Wasm branch
        // lands after the block, so the enclosing frame never terminates here.
        const scopeDrops = this.collectFrameEndDrops(child.state);
        const leaveState = this.frames[this.frames.length - 1]!.leaveState;
        this.popFrameRecording();
        // The landing state is the leave-state merge folded with the
        // fall-through: a body whose every path left through `leaveBlock`
        // never ran a branch merge, so without this fold the parent would
        // resume from the last walked branch's map. A fall-through body keeps
        // its merged map and folds the leaves into it; a body with no landing
        // path (every branch returned) keeps the walked map.
        if (leaveState !== undefined && leaveState.size > 0) {
          if (res.terminated) {
            parent.state.clear();
            for (const [k, v] of leaveState) parent.state.set(k, v);
          } else {
            for (const [k, v] of leaveState) {
              parent.state.set(k, mergeSlotState(v, parent.state.get(k)));
            }
          }
        }
        parent.out.push({ k: "blockScope", body: [...res.instrs, ...scopeDrops] });
        return;
      }

      case "switchArm": {
        // One arm finished: collect its frame-end drops, then either walk the
        // next arm from the switch's entry state or fold every finished arm's
        // state (the `if`'s pairwise rules folded left across N+1 branches)
        // and rebuild the node with each body's drops appended.
        const armDrops = this.collectFrameEndDrops(child.state);
        this.popFrameRecording();
        // One mutable arm list per switch: only one arm walks at a time, so
        // appending in place avoids copying the finished prefix per arm
        // (O(C^2) on wide switches).
        const done = job.done;
        done.push({ res, state: child.state, drops: armDrops });
        const arms = job.arms;
        if (job.arm + 1 < arms.length) {
          this.pushFrame("block");
          stack.push({
            instrs: arms[job.arm + 1]!,
            i: 0,
            out: [],
            terminated: false,
            state: cloneState(job.entryState),
            parent,
            onDone: { kind: "switchArm", instr: job.instr, arm: job.arm + 1, entryState: job.entryState, arms, done },
          });
          return;
        }
        const parentState = parent.state;
        const live = done.filter((d) => !d.res.terminated);
        if (live.length === 0) {
          parent.terminated = true;
        } else if (live.length === 1) {
          for (const [k, v] of live[0]!.state) parentState.set(k, v);
        } else {
          let merged = live[0]!.state;
          for (let m = 1; m < live.length; m++) merged = mergeStates(merged, live[m]!.state);
          for (const [k, v] of merged) parentState.set(k, v);
        }
        parent.out.push({
          k: "switch",
          cond: job.instr.cond,
          base: job.instr.base,
          cases: job.instr.cases.map((c, m) => ({ body: [...done[m]!.res.instrs, ...done[m]!.drops] })),
          fallback: [...done[done.length - 1]!.res.instrs, ...done[done.length - 1]!.drops],
        });
        return;
      }
    }
  }
}

export interface RcVerifyDiagnostic {
  func: string;
  message: string;
  /** Span of the offending function's name, when the IR carried one. */
  span?: Span;
}

export interface RcVerifyResult {
  ok: boolean;
  diagnostics: RcVerifyDiagnostic[];
}

type FieldKey = string;

export class RcVerifier {
  private readonly fn: IrFunc;
  private readonly state = new Map<number, SlotState>();
  private readonly fieldState = new Map<FieldKey, SlotState>();
  private readonly diagnostics: RcVerifyDiagnostic[] = [];

  constructor(
    fn: IrFunc,
    /**
     * The initial per-slot states the walk starts from. Undefined (the
     * ordinary entry check): parameters enter owned/borrowed, everything
     * else uninit. The unwind build's pad verification seeds instead: every
     * heap slot `maybe` — the pad runs at an arbitrary trap point, where
     * each slot is owned-or-already-zero, and a drop of a maybe slot is the
     * null-safe shape (rho_drop(0) is a no-op).
     */
    private readonly seedState?: ReadonlyMap<number, SlotState>,
    private readonly list?: IrInstr[],
  ) {
    this.fn = fn;
  }

  private isHeapSlot(index: number): boolean {
    return this.fn.locals[index]?.heap === true;
  }

  /** The guarded group slot predicate (the inserter's twin). */
  private isGuardedGroupSlot(index: number): boolean {
    const local = this.fn.locals[index];
    return local !== undefined && isGuardedInlineEnum(local.type);
  }

  /**
   * The guarded span row predicate (the inserter's twin): a VALUE STRUCT row
   * whose layout reaches a guarded inline enum — the row's embedded handle
   * words join the balance the same state machine tracks.
   */
  private isGuardedSpanSlot(index: number): boolean {
    const local = this.fn.locals[index];
    return local !== undefined && isGuardedSpanRowType(local.type);
  }

  /** Either guarded shape: a guarded enum slot or a guarded span row. */
  private isGuardedSlot(index: number): boolean {
    return this.isGuardedGroupSlot(index) || this.isGuardedSpanSlot(index);
  }

  /** Managed slots: the plain heap slots AND the guarded group slots AND the guarded span rows. */
  private isManagedSlot(index: number): boolean {
    return this.isHeapSlot(index) || this.isGuardedSlot(index);
  }

  private structDefOfSlot(index: number) {
    const local = this.fn.locals[index];
    if (local === undefined || local.type.kind !== "struct") return undefined;
    return (local.type as StructType).def;
  }

  private slotName(index: number): string {
    // Duplicated names (the inliner's per-site arg rows share the
    // `oir$arg<k>` spelling) disambiguate with the slot index — a
    // diagnostic that names two different slots identically cannot be
    // acted on. Unique names keep their bare spelling (every message pin).
    const name = this.fn.locals[index]?.name ?? `local${index}`;
    if (this.dupNames === undefined) {
      const seen = new Map<string, number>();
      for (const l of this.fn.locals) {
        if (l?.name !== undefined) seen.set(l.name, (seen.get(l.name) ?? 0) + 1);
      }
      this.dupNames = new Set([...seen.entries()].filter(([, n]) => n > 1).map(([nm]) => nm));
    }
    return this.dupNames.has(name) ? `${name}#${index}` : name;
  }

  private dupNames: Set<string> | undefined = undefined;

  private error(message: string): void {
    const diag: RcVerifyDiagnostic =
      this.fn.declSpan !== undefined
        ? { func: this.fn.name, message, span: this.fn.declSpan }
        : { func: this.fn.name, message };
    this.diagnostics.push(diag);
  }

  private fieldKey(local: number, offset: number): FieldKey {
    return `${local}:${offset}`;
  }

  private requireOwned(index: number, action: string): boolean {
    const s = this.state.get(index) ?? "uninit";
    if (s === "consumed") {
      this.error(`slot '${this.slotName(index)}' is ${action} after being consumed (use after move)`);
      return false;
    }
    if (s === "uninit") {
      this.error(`slot '${this.slotName(index)}' is ${action} before initialization`);
      return false;
    }
    // "borrowed" counts as a live reference: a dup from a mut method's
    // receiver (`return self`) yields the other party its own owning copy,
    // and a borrowed-receiver call reads the temp the borrowed load filled.
    return true;
  }

  private writeSlot(index: number): void {
    if (!this.isManagedSlot(index)) return;
    const s = this.state.get(index) ?? "uninit";
    if (s === "owned") {
      this.error(
        `slot '${this.slotName(index)}' is overwritten while still owned (missing drop)`,
      );
    }
    this.state.set(index, "owned");
  }

  private consumeSlot(index: number): void {
    if (!this.isManagedSlot(index)) return;
    this.requireOwned(index, "consumed");
    this.state.set(index, "consumed");
  }

  /**
   * The allocation family's consume of a source whose WORD the allocation
   * stores member-wise (a boxed enum's group payload, a heap struct's
   * value-struct field, a closure environment's member captures — the
   * emitter's groupMember stores, which `continue` past `zeroIfHeap`, and
   * whose plain-word path's `zeroIfHeap` itself no-ops on a non-heap group
   * row). The row's ownership claim transfers to the allocation — the
   * allocation's own drop releases it — but the row's word stays bit-valid,
   * so a LATER read of the row is not a use after move: the second member
   * capture naming the same row, and the guarded carrier copy the
   * conversion's join spelling rides (the From-conversion `?` lift's
   * Result.Err build consumes the converted group, then the join hands the
   * group's words to the next carrier under the guarded copy law). Those
   * rows transition to "borrowed" — the state every read accepts and no
   * frame-end drop expects, exactly the shape the inserter's always-copy
   * guarded law minted. A row already CONSUMED keeps "consumed" and still
   * refuses (a call-moved row the emitter zeroed; a second allocation of
   * the same consumed row). The residual the single state cannot name — a
   * second allocation naming an ALLOCATION-MOVED row would also pass — is
   * an ACCEPTED hole: no known producer exists (the language's own move
   * checker refuses user-level double moves and temps are single-use), and
   * the borrowed state's read acceptance is the model's existing law for
   * borrowed receiver views; the crafted-IR pin in rc-alloc-group-move.test.ts
   * holds the acceptance visible on the tree so a finer model re-derives it.
   */
  private consumeAllocatedGroup(index: number): void {
    if (this.isGuardedSlot(index)) {
      const s = this.state.get(index) ?? "uninit";
      if (s === "owned" || s === "maybe" || s === "borrowed") {
        this.state.set(index, "borrowed");
        return;
      }
    }
    this.consumeSlot(index);
  }

  /**
   * Walk `instrs` with an explicit frame stack (see `RcInserter.walk`):
   * lowered match arms nest one `if` per arm, so the recursive form overflowed
   * the compiler stack on very large matches. Slot/field state lives in the
   * instance fields, and branch walks rebind `this.state` exactly like the
   * previous recursive formulation.
   */
  private walk(rootInstrs: IrInstr[]): { terminated: boolean } {
    const stack: VerifyFrame[] = [
      { instrs: rootInstrs, i: 0, terminated: false,
        sawBrk: false, hardEnd: false, parent: undefined, onDone: undefined },
    ];
    let result: { terminated: boolean } | undefined;

    drive: while (stack.length > 0) {
      const fr = stack[stack.length - 1]!;

      if (fr.terminated) {
        // Code after return/break/continue is unreachable; skip tracking.
        fr.i = fr.instrs.length;
      }

      // Frame exhausted: fold its result into the parent, or return it.
      if (fr.i >= fr.instrs.length) {
        const res = { terminated: fr.terminated, sawBrk: fr.sawBrk, hardEnd: fr.hardEnd };
        stack.pop();
        if (fr.parent === undefined) {
          result = res;
          break;
        }
        this.resumeChild(fr, res, stack);
        continue;
      }

      const instr = fr.instrs[fr.i]!;
      fr.i++;
      switch (instr.k) {
        case "const":
        case "loadStaticString":
        case "constAddr":
          this.writeSlot(instr.dst);
          break;

        case "concatN": {
          for (let i = 0; i < instr.pieces.length; i++) {
            if (!isScalarPiece(instr, i)) {
              this.consumeSlot(instr.pieces[i]!);
            }
          }
          this.writeSlot(instr.dst);
          break;
        }

        case "allocStruct": {
          for (const field of instr.fields) {
            this.consumeAllocatedGroup(field.src);
            this.fieldState.set(this.fieldKey(instr.dst, field.offset), "owned");
          }
          this.writeSlot(instr.dst);
          break;
        }

        case "allocEnum": {
          for (const payload of instr.payloads) {
            this.consumeAllocatedGroup(payload.src);
            this.fieldState.set(this.fieldKey(instr.dst, payload.offset), "owned");
          }
          this.writeSlot(instr.dst);
          break;
        }

        case "enumInit": {
          for (const payload of instr.payloads) {
            this.consumeSlot(payload.src);
          }
          this.writeSlot(instr.dst);
          break;
        }

        case "allocClosure": {
          // The inserter's dedupe mirror: a group capture's member entries
          // name one source temp, and the whole-group move consumes it once.
          // The consume itself follows the allocation family's law: a
          // guarded-group row transitions to the borrowed view (bit-valid
          // word, no frame-end drop), a plain row consumes.
          const consumed = new Set<number>();
          for (const capture of instr.captures) {
            if (consumed.has(capture.src)) continue;
            consumed.add(capture.src);
            this.consumeAllocatedGroup(capture.src);
          }
          this.writeSlot(instr.dst);
          break;
        }

        case "allocDyn": {
          this.consumeAllocatedGroup(instr.payload);
          this.writeSlot(instr.dst);
          break;
        }

        case "binop":
          this.consumeSlot(instr.lhs);
          this.consumeSlot(instr.rhs);
          this.writeSlot(instr.dst);
          break;

        case "unop":
          this.consumeSlot(instr.src);
          this.writeSlot(instr.dst);
          break;

        case "convertInt":
          this.writeSlot(instr.dst);
          break;

        case "convert":
          // Non-heap operands only: the consume/write bookkeeping is a no-op.
          this.consumeSlot(instr.src);
          this.writeSlot(instr.dst);
          break;

        case "reinterpret":
          // Bit reinterpretation (f64<->i64, f32<->i32): non-heap operands
          // only, same no-op bookkeeping as `convert`.
          this.consumeSlot(instr.src);
          this.writeSlot(instr.dst);
          break;

        case "enumTag": {
          // A BOXED enum's tag read borrows the heap container; an INLINE
          // enum's is a member read off untracked scalar slots — no state.
          if (!this.isHeapSlot(instr.local)) break;
          const s = this.state.get(instr.local) ?? "uninit";
          if (s === "uninit") {
            this.error(`slot '${this.slotName(instr.local)}' is read before initialization`);
          }
          break;
        }

        case "loadField":
        case "loadPayload": {
          // The container check is a heap law: a boxed enum's payload load
          // borrows its object, a heap struct's field load borrows the
          // struct — an INLINE enum's payload load reads untracked scalar
          // slots and has no container state to consult.
          if (this.isHeapSlot(instr.local)) {
            const s = this.state.get(instr.local) ?? "uninit";
            if (s === "uninit") {
              this.error(`slot '${this.slotName(instr.local)}' is read before initialization`);
            }
          }
          if (instr.heap) {
            this.error(`heap ${instr.k} survived rc-insert (missing dupReg)`);
          }
          if (instr.borrowed === true) {
            // A mut call's receiver step: the destination holds a non-owning
            // copy — record it borrowed, not owned, so no drop is expected.
            this.state.set(instr.dst, "borrowed");
          } else if (instr.k === "loadField" && instr.envBits === true && this.isGuardedSlot(instr.dst)) {
            // The envBits read-back's guarded destination mirrors the
            // inserter's borrowed record: the env/cell owns the words, the
            // row's frame-end release must not expect them.
            this.state.set(instr.dst, "borrowed");
          } else {
            this.writeSlot(instr.dst);
          }
          break;
        }

        case "loadPacked": {
          // A packed member load: the destination is a scalar the write-slot
          // law tracks — except the direct element read's handle word
          // (`heap: true`, the loadField law's twin), whose flag rc-insert
          // must have rewritten to the dupReg; a survivor is an insert-pass
          // bug the verifier refuses here the same way.
          if (instr.heap === true) {
            this.error(`heap loadPacked survived rc-insert (missing dupReg)`);
          }
          this.writeSlot(instr.dst);
          break;
        }

        case "loadLocal": {
          if (instr.borrow === true) {
            // A borrowed read survived rc-insert by design (a mut call's
            // receiver or a slice view's owner word): the destination is a
            // non-owning view of the source; a heap destination records
            // "borrowed" so no drop is expected of it.
            if (this.isHeapSlot(instr.src) || this.isGuardedSlot(instr.src)) {
              this.state.set(instr.dst, "borrowed");
            }
            break;
          }
          if (this.isGuardedGroupSlot(instr.src)) {
            // The guarded copy law's mirror: the copy landed dst (owned),
            // and the whole-group bump that follows holds the count.
            this.writeSlot(instr.dst);
            break;
          }
          if (this.isHeapSlot(instr.src)) {
            this.error(`heap loadLocal survived rc-insert (should be dup)`);
          }
          break;
        }

        case "dupGuarded": {
          if (instr.src !== undefined && instr.member !== undefined) {
            // The member form: the source group stays owned (a member read
            // borrows it), and the freshly loaded word owns the new count.
            this.requireOwned(instr.src, "member-read");
            this.writeSlot(instr.reg);
          } else {
            // The whole-group form: a count-only bump on the group slot's
            // shared word — the slot must be owned, nothing transfers.
            this.requireOwned(instr.reg, "duplicated");
          }
          break;
        }

        case "dup": {
          this.requireOwned(instr.src, "duplicated");
          this.writeSlot(instr.dst);
          break;
        }

        case "dupReg": {
          const s = this.state.get(instr.reg) ?? "uninit";
          if (s !== "owned" && s !== "maybe") {
            this.error(`dupReg on non-owned slot '${this.slotName(instr.reg)}'`);
          }
          break;
        }

        case "storeLocal": {
          if (this.isGuardedSlot(instr.dst) || (instr.src !== undefined && this.isGuardedSlot(instr.src))) {
            // The guarded assignment law's mirror, gated on the same
            // last-use fact the inserter read: a whole-group bump naming
            // the destination rides IMMEDIATELY after a COPY (the source
            // keeps ownership), its absence marks a MOVE (the source is
            // consumed here). The destination's previous word released
            // before the store (its dropGuarded already walked).
            const isCopy = instr.guardedCopy === true;
            if (!isCopy) {
              this.consumeSlot(instr.src);
            } else {
              this.requireOwned(instr.src, "copied");
            }
            const g = this.state.get(instr.dst) ?? "uninit";
            if (g === "owned") {
              this.error(
                `slot '${this.slotName(instr.dst)}' is overwritten while still owned (missing drop)`,
              );
            }
            this.state.set(instr.dst, "owned");
            break;
          }
          this.consumeSlot(instr.src);
          if (this.isHeapSlot(instr.dst)) {
            const s = this.state.get(instr.dst) ?? "uninit";
            if (s === "owned") {
              this.error(
                `slot '${this.slotName(instr.dst)}' is overwritten while still owned (missing drop)`,
              );
            }
            this.state.set(instr.dst, "owned");
          }
          break;
        }

        case "declareLocal": {
          // The mirror of the inserter's law: an owned init makes an owned
          // binding; a borrowed init (the field-path binder's preheader
          // binding) makes a borrowed view — balanced alive at exit, no drop
          // expected, the same accounting a borrowed parameter rides.
          const initState =
            instr.init !== undefined ? (this.state.get(instr.init) ?? "uninit") : undefined;
          if (
            instr.init !== undefined &&
            (this.isGuardedSlot(instr.local) || this.isGuardedSlot(instr.init))
          ) {
            // The guarded assignment law's declare mirror, gated the same
            // way: a whole-group bump naming the row rides immediately
            // after a COPY (the init keeps ownership); its absence marks a
            // MOVE (the init is consumed here). A borrowed init stays the
            // view law's word.
            const dIsCopy = instr.guardedCopy === true;
            if (!dIsCopy) {
              this.consumeSlot(instr.init);
            } else {
              this.requireOwned(instr.init, "copied");
            }
            if (initState === "borrowed") {
              this.state.set(instr.local, "borrowed");
            } else {
              const prev = this.state.get(instr.local) ?? "uninit";
              if (prev === "owned") {
                this.error(
                  `slot '${this.slotName(instr.local)}' re-declared while still owned (missing drop)`,
                );
              }
              this.state.set(instr.local, "owned");
            }
            break;
          }
          if (instr.init !== undefined) {
            this.consumeSlot(instr.init);
          }
          if (this.isHeapSlot(instr.local) || this.isGuardedSlot(instr.local)) {
            if (instr.init !== undefined) {
              this.state.set(instr.local, initState === "borrowed" ? "borrowed" : "owned");
            } else {
              const s = this.state.get(instr.local) ?? "uninit";
              if (s === "owned") {
                this.error(
                  `slot '${this.slotName(instr.local)}' re-declared while still owned (missing drop)`,
                );
              }
              this.state.set(instr.local, "uninit");
            }
          }
          break;
        }

        case "storeField": {
          const s = this.state.get(instr.local) ?? "uninit";
          if (s === "uninit") {
            this.error(`slot '${this.slotName(instr.local)}' is used before initialization`);
          }
          this.consumeSlot(instr.src);
          const fs = this.fieldState.get(this.fieldKey(instr.local, instr.offset));
          // Only a HEAP field holds a reference that must be released before
          // an overwrite (scalar fields are freely assignable; this is what
          // lets a mutable-capture cell take repeated stores in place). A
          // GUARDED-embedded field holds the same kind of reference in its
          // embedded handle words — the dropFieldGuarded law tracks it the
          // same way.
          const def = this.structDefOfSlot(instr.local);
          const field = def === undefined ? undefined : fieldAtOffset(def, instr.offset);
          const guardedEmbedded =
            field !== undefined &&
            ((field.type.kind === "enum" && field.type.def.inline === true && isGuardedInlineEnum(field.type)) ||
              isGuardedSpanRowType(field.type));
          if (fs === "owned" && (field?.heap || guardedEmbedded)) {
            this.error(`field overwritten without dropField in '${this.slotName(instr.local)}'`);
          }
          // A base with no struct def (an enum's borrowed receiver receiving a
          // whole-variant replace, a closure cell) has no per-offset law to
          // check: its slot discipline is its producer's own sequence — the
          // offsets stay untracked so a second cycle at the same offset is
          // judged on its own drops, never on a stale key.
          if (def !== undefined) {
            this.fieldState.set(this.fieldKey(instr.local, instr.offset), field?.heap || guardedEmbedded ? "owned" : "consumed");
          }
          break;
        }

        case "dropField":
        case "dropFieldGuarded": {
          if (this.structDefOfSlot(instr.local) === undefined) break;
          const fs = this.fieldState.get(this.fieldKey(instr.local, instr.offset));
          if (fs === "consumed") {
            this.error(`double dropField on '${this.slotName(instr.local)}'`);
          }
          this.fieldState.set(this.fieldKey(instr.local, instr.offset), "consumed");
          break;
        }

        case "drop":
        case "dropGuarded": {
          const s = this.state.get(instr.local) ?? "uninit";
          if (s === "uninit") {
            this.error(`drop of never-initialized slot '${this.slotName(instr.local)}'`);
          }
          if (instr.k === "dropGuarded" && instr.member !== undefined) {
            // The MEMBER form: a span's partial pre-release (the member
            // overwrite law) — the row keeps ownership (its other members'
            // words are untouched), but the span itself must still be live:
            // a second release of the same span is a double drop.
            if (s === "consumed") {
              this.error(`slot '${this.slotName(instr.local)}' is released after being consumed (double drop)`);
            }
            break;
          }
          this.state.set(instr.local, "consumed");
          break;
        }

        case "call": {
          if (instr.func === "rho_raw_bytes_ptr" || instr.func === "rho_raw_bytes_ptr_b") {
            // The seam's address primitive is INLINED at emit — one load of
            // the object's data pointer at +20, never a call — so its heap
            // argument is read, not consumed, under any shape the read
            // carries: the rewritten `_b` twin's receiver local, or the
            // field read the rewrite's load-local pattern cannot reach (a
            // mut method's `raw_bytes_ptr(self.buffer)`). The temp stays
            // owned and drops at its scope's end, exactly the caller's own
            // schedule the borrow law keeps.
            for (const arg of instr.args) {
              if (this.isHeapSlot(arg)) {
                this.requireOwned(arg, "read");
              }
            }
          } else if (instr.borrowArgs === true) {
            // A fully borrowed call only reads its heap arguments: each must
            // currently hold a reference, and none is consumed.
            for (const arg of instr.args) {
              if (this.isHeapSlot(arg)) {
                this.requireOwned(arg, "borrowed");
              }
            }
          } else {
            // A borrowed receiver must currently hold a reference (the callee
            // reads it), but the read does not consume the slot. Heap
            // receivers only: a slice element call's receiver is the view's
            // owner WORD — a non-heap scalar temp holding a borrowed
            // reference (no RC slot of its own, so nothing to require).
            if (instr.borrowRecv === true && instr.args.length > 0 && this.isHeapSlot(instr.args[0]!)) {
              this.requireOwned(instr.args[0]!, "borrowed");
            }
            for (let a = instr.borrowRecv === true ? 1 : 0; a < instr.args.length; a++) {
              this.consumeSlot(instr.args[a]!);
            }
          }
          if (instr.dst !== undefined) {
            // A borrowed-result element get: the destination is a non-owning
            // view of the collection's slot (a heap destination records
            // "borrowed", alive at exit by design; a scalar destination is
            // untracked as ever).
            if (instr.borrowResult === true && this.isHeapSlot(instr.dst)) {
              this.state.set(instr.dst, "borrowed");
            } else {
              this.writeSlot(instr.dst);
            }
          }
          if (instr.dst2 !== undefined) {
            // The extra-result group's own slot: a tracked guarded group
            // (the enum receiver's replaced self) holds its words from this
            // write — the writeback's guarded storeLocal reads it, and the
            // untracked value-struct group locals writeSlot nothing new.
            this.writeSlot(instr.dst2);
          }
          break;
        }

        case "closureKeepAlive":
          // The crossing's registration read borrows the closure slot: it
          // must hold a live reference, and the read consumes nothing.
          if (this.isHeapSlot(instr.src)) {
            this.requireOwned(instr.src, "borrowed");
          }
          break;

        case "callIndirect": {
          // The borrowed-env convention reads the callee like a mut call's
          // borrowed receiver: it must hold a live reference, the read does
          // not consume the slot.
          if (instr.borrowRecv === true) {
            if (this.isHeapSlot(instr.callee)) {
              this.requireOwned(instr.callee, "borrowed");
            }
          } else {
            this.consumeSlot(instr.callee);
          }
          for (const arg of instr.args) {
            this.consumeSlot(arg);
          }
          if (instr.dst !== undefined) {
            this.writeSlot(instr.dst);
          }
          break;
        }

        case "if": {
          // walkBranch protocol: save this list's entry state, walk the
          // branch against this.state (the fold copies the branch's exit
          // state out and restores the saved state). The then branch walks
          // against this.state itself: its content and insertion order are
          // already the branch's starting state (the entry snapshot was taken
          // from the same map one line above), so a second copy + rebind
          // would install identical entries — the walk rides this.state
          // without one.
          const entryState = new Map(this.state);
          stack.push({
            instrs: instr.then,
            i: 0,
            terminated: false,
            sawBrk: false,
            hardEnd: false,
            parent: fr,
            onDone: { kind: "ifThen", instr, savedState: entryState },
          });
          continue drive;
        }

        case "while": {
          stack.push({
            instrs: instr.condInstrs,
            i: 0,
            terminated: false,
            sawBrk: false,
            hardEnd: false,
            parent: fr,
            onDone: { kind: "whileCond", instr },
          });
          continue drive;
        }

        case "blockScope": {
          // Single-entry region: the body is walked against this.state (both
          // of its exits merge inside — the inserter materializes the region's
          // drops before the block ends), and control always continues in the
          // parent list afterwards (the Wasm branch lands after the block).
          stack.push({
            instrs: instr.body,
            i: 0,
            terminated: false,
            sawBrk: false,
            hardEnd: false,
            parent: fr,
            onDone: { kind: "scopeBody" },
            leaveState: new Map(),
          });
          continue drive;
        }

        case "switch": {
          // The `if`'s walkBranch discipline over N+1 exclusive branches:
          // each arm walks against the switch's entry state, one arm per
          // child frame, chained by the resume handler (the fold rebinds
          // the saved entry snapshot between arms). The first arm walks
          // against this.state itself — its content and insertion order are
          // already the arm's starting state, so a copy + rebind would
          // install identical entries — the walk rides this.state without
          // one.
          const entryState = new Map(this.state);
          const arms = [...instr.cases.map((c) => c.body), instr.fallback];
          stack.push({
            instrs: arms[0]!,
            i: 0,
            terminated: false,
            sawBrk: false,
            hardEnd: false,
            parent: fr,
            onDone: { kind: "switchArm", instr, arm: 0, entryState, arms, done: [] },
          });
          continue drive;
        }

        case "return":
          if (instr.src !== undefined) {
            this.consumeSlot(instr.src);
          }
          fr.terminated = true;
          fr.hardEnd = true;
          break;

        case "brk":
          fr.terminated = true;
          // The break lands AFTER its loop: the loop's successor stays
          // reachable (see VerifyFrame.sawBrk).
          fr.sawBrk = true;
          break;
        case "continue":
          fr.terminated = true;
          break;

        case "leaveBlock": {
          // The exit lands after the enclosing region (the Wasm branch), so
          // its state joins that region's leave-state merge — the honest
          // continuation the region's resume folds into the parent's map.
          for (let s = stack.length - 1; s >= 0; s--) {
            const frame = stack[s]!;
            if (frame.onDone?.kind !== "scopeBody") continue;
            const acc = frame.leaveState!;
            if (acc.size === 0) {
              for (const [k, v] of this.state) acc.set(k, v);
            } else {
              for (const [k, v] of this.state) acc.set(k, mergeSlotState(acc.get(k), v));
            }
            break;
          }
          fr.terminated = true;
          break;
        }

        case "unreachable":
          fr.terminated = true;
          fr.hardEnd = true;
          break;

        case "groupInit":
        case "groupGet":
        case "groupSet":
          // The value-struct group shapes: every operand is a non-heap
          // scalar or a group (the eligibility law), so the bookkeeping is
          // the scalar no-op for PLAIN rows — nothing owned, nothing to
          // balance. The GUARDED shapes mirror the inserter: a guarded
          // member read borrows its source and lands the fresh word owned;
          // a span-row read keeps the row owned (the row's embedded words
          // die at the row's own frame end) and the copy's whole-group bump
          // holds the fresh count; a span-row member overwrite rides the
          // member-form pre-release (the dropGuarded case keeps the row
          // owned) and never re-initializes the row.
          if (instr.k === "groupGet" && this.isGuardedGroupSlot(instr.src)) {
            this.requireOwned(instr.src, "member-read");
            // The write follows the inserter's own bump discriminator: a
            // `dstMember` read lands a whole group member-wise and its
            // paired `dupGuarded` is the count-only WHOLE form (no write),
            // so this case performs the row's single write here. A read
            // without `dstMember` pairs with the MEMBER-form `dupGuarded`
            // (src + member named), whose `writeSlot(reg)` IS the fresh
            // word's single write — writing the destination here too would
            // double-write it, and the member piece of a guarded enum's
            // handle word is a MANAGED slot (the member's declared type is
            // the payload's own — a string — so the slot law manages it):
            // the nested value-struct splice (`Inner { t: ps[i].t }`) then
            // refused with "overwritten while still owned" on the honest
            // lowering's own IR.
            if (instr.dstMember !== undefined) this.writeSlot(instr.dst);
            break;
          }
          if (instr.k === "groupGet" && this.isGuardedSpanSlot(instr.src)) {
            this.requireOwned(instr.src, "member-read");
            if (this.isGuardedSlot(instr.dst)) {
              // The fill law's mirror: the FIRST member writes the slot
              // (the inserter's single init, whose defensive release
              // walked ahead of the fill); the later members ride the
              // owned state that write established.
              const firstFill = instr.dstMember === undefined || instr.dstMember === 0;
              if (firstFill) this.writeSlot(instr.dst);
            } else if (this.isHeapSlot(instr.dst)) {
              // The scalar-piece read's own write: a member read off the
              // row into a PLAIN HEAP slot (the next assembly's handle
              // piece — the word the groupInit consumes) carries the fresh
              // count the paired `dupReg` bumped (the read-steal law: the
              // row keeps its word, the piece owns its own count). Without
              // the write the piece reads uninit and its consuming
              // allocation refused the honest double-nest splice with
              // "consumed before initialization".
              this.writeSlot(instr.dst);
            }
            break;
          }
          if (instr.k === "groupSet" && this.isGuardedGroupSlot(instr.dst)) {
            // The guarded enum temp's member fill (the inserter's fill-law
            // twin): the FIRST member (the tag word) initializes the row —
            // the reused row's pre-release walked ahead of it as the
            // whole-form dropGuarded the fill init inserted — and the
            // later members ride the owned state that fill established.
            // An owned row meeting the first fill is a missing pre-release
            // (the init's defensive drop failed to walk).
            if (instr.src !== undefined) this.consumeSlot(instr.src);
            const firstFill = instr.member === undefined || instr.member === 0;
            if (firstFill) {
              const g = this.state.get(instr.dst) ?? "uninit";
              if (g === "owned") {
                this.error(
                  `slot '${this.slotName(instr.dst)}' is overwritten while still owned (missing drop)`,
                );
              }
              this.state.set(instr.dst, "owned");
            }
            break;
          }
          if (instr.k === "groupSet" && this.isGuardedSlot(instr.dst)) {
            // A member overwrite preserves the row's ownership: the
            // pre-release (the member-form dropGuarded the inserter spelled
            // ahead) released one span's words, the row itself stays owned.
            if (instr.src !== undefined) this.consumeSlot(instr.src);
            break;
          }
          if (instr.k === "groupInit") {
            for (const field of instr.fields) this.consumeSlot(field.src);
          } else {
            this.consumeSlot(instr.src);
          }
          this.writeSlot(instr.dst);
          break;

        case "simdBitSelect":
        case "simdShuffle":
          // The SIMD blend/permute: the same all-non-heap law as the lane
          // intrinsics — the scalar consume, the scalar slot write.
          this.consumeSlot(instr.a);
          this.consumeSlot(instr.b);
          if (instr.k === "simdBitSelect") this.consumeSlot(instr.mask);
          this.writeSlot(instr.dst);
          break;
      }
    }

    return result!;
  }

  /**
   * Fold a finished verifier child list into its parent: copy the branch's
   * exit state out of this.state, restore the saved entry state, and either
   * spawn the next phase (the `if`'s else branch, the `while`'s body) or
   * merge the branch states per the recursive formulation.
   */
  private resumeChild(
    child: VerifyFrame,
    res: { terminated: boolean; sawBrk: boolean; hardEnd: boolean },
    stack: VerifyFrame[],
  ): void {
    const parent = child.parent!;
    const job = child.onDone!;
    switch (job.kind) {
      case "ifThen": {
        const thenState = new Map(this.state);
        // The else branch walks against the entry state: rebind the saved
        // snapshot into this.state and hand the SAME snapshot through (it is
        // a read-only copy — every later use rebinds or reads it, never
        // mutates). Handing it through is content-neutral — the final map
        // contents are byte-for-byte what re-copying the snapshot at each
        // step would produce — without the per-fold O(slots) copies.
        this.rebind(job.savedState);
        stack.push({
          instrs: job.instr.else,
          i: 0,
          terminated: false,
          sawBrk: false,
          hardEnd: false,
          parent,
          onDone: {
            kind: "ifElse",
            instr: job.instr,
            savedState: job.savedState,
            thenRes: res,
            thenState,
          },
        });
        return;
      }

      case "ifElse": {
        const elseState = new Map(this.state);

        if (job.thenRes.terminated && res.terminated) {
          // The entry state stays the walk's answer here: every later fold
          // reads this.state only through an explicit overwrite (a clear +
          // copy, or a terminated chain no diagnostic reads), so the restore
          // rides this branch alone.
          this.rebind(job.savedState);
          parent.terminated = true;
          // The hard-end mark propagates only when BOTH arms ended hard:
          // a soft termination (a brk or a continue) lands at a live
          // continuation, so the enclosing scope's tail stays reachable.
          parent.hardEnd = job.thenRes.hardEnd && res.hardEnd;
        } else if (job.thenRes.terminated) {
          this.state.clear();
          for (const [k, v] of elseState) this.state.set(k, v);
        } else if (res.terminated) {
          this.state.clear();
          for (const [k, v] of job.thenState) this.state.set(k, v);
        } else {
          // The union walked directly (see mergeStates): no Set, no spreads.
          // The entry state the old pre-branch rebind installed is wholly
          // overwritten here and on the two single-terminated paths above,
          // so the restore moves out of their way.
          this.state.clear();
          for (const key of job.thenState.keys()) {
            this.state.set(key, mergeSlotState(job.thenState.get(key), elseState.get(key)));
          }
          for (const key of elseState.keys()) {
            if (this.state.has(key)) continue;
            this.state.set(key, mergeSlotState(undefined, elseState.get(key)));
          }
        }
        return;
      }

      case "whileCond": {
        const entryState = new Map(this.state);
        stack.push({
          instrs: job.instr.body,
          i: 0,
          terminated: false,
          sawBrk: false,
          hardEnd: false,
          parent,
          onDone: { kind: "whileBody", instr: job.instr, entryState },
        });
        return;
      }

      case "whileBody": {
        if (!res.terminated || res.sawBrk) {
          // Loop-carried: slot state after the loop is entry/exit union,
          // walked directly (see mergeStates): no Set, no spreads. A break
          // path takes the same merge: a break lands AFTER the loop, so the
          // loop's successor stays reachable — the entry state keeps the
          // bookkeeping defined for the zero-iteration path, the body's
          // exit state for the path a break carried out. This is the merge
          // the insert pass computes for every loop body (its resume folds
          // unconditionally); the verifier reads the same join, so a dup
          // the pass minted on a loop-exit `maybe` never meets a verifier
          // that recomputed the same slot as hard `consumed`.
          const merged = new Map<number, SlotState>();
          for (const key of job.entryState.keys()) {
            merged.set(key, mergeSlotState(job.entryState.get(key), this.state.get(key)));
          }
          for (const key of this.state.keys()) {
            if (merged.has(key)) continue;
            merged.set(key, mergeSlotState(undefined, this.state.get(key)));
          }
          this.state.clear();
          for (const [k, v] of merged) this.state.set(k, v);
        } else {
          // The body always terminates (every path returns or continues,
          // none breaks): control never passes the loop, so the enclosing
          // scope terminates too. The tail-recursion pass wraps whole
          // function bodies in such loops; restoring the entry state keeps
          // the bookkeeping defined for the (unreachable) code after it.
          this.state.clear();
          for (const [k, v] of job.entryState) this.state.set(k, v);
          parent.terminated = true;
          // The loop's tail is dead only when every path ended hard (a
          // `continue` re-enters the loop head, whose successor stays the
          // loop's own exit — the enclosing tail stays reachable there).
          parent.hardEnd = res.hardEnd;
        }
        return;
      }

      case "scopeBody": {
        // The state map is shared with the parent and control continues after
        // the block even when every body path left via `leaveBlock`. The
        // landing state is the leave-state merge folded with the fall-through:
        // a body whose every path left through `leaveBlock` never ran a
        // branch merge, so without this fold the parent would resume from the
        // last walked branch's map, where slots consumed on every live
        // landing path can still read unresolved. A body with no landing path
        // (every branch returned) keeps the walked map.
        if (child.leaveState !== undefined && child.leaveState.size > 0) {
          if (res.terminated) {
            this.state.clear();
            for (const [k, v] of child.leaveState) this.state.set(k, v);
          } else {
            for (const [k, v] of child.leaveState) {
              this.state.set(k, mergeSlotState(v, this.state.get(k)));
            }
          }
          return;
        }
        if (res.terminated) {
          // The body's every path left through a terminator — a `return`, a
          // trapping call's `unreachable` term, a loop jump: no `br` to the
          // continuation ever fires, so control never lands after the block
          // and the enclosing frame terminates too (the same law the
          // always-terminating loop body carries above). The residual tail
          // the lowerer spells after the scope — a dead match arm's carrier
          // reads — is unreachable code: the walked map keeps its reads
          // unrefused, exactly the always-terminating loop's entry-state
          // restore. Without this branch a trap-ended scope (an arm whose
          // `dead` helper traps before its carrier store) refused the
          // residual's carrier read as consumed-before-initialization.
          parent.terminated = true;
        }
        if (res.terminated && res.hardEnd && (child.leaveState === undefined || child.leaveState.size === 0)) {
          // The body ended HARD (a `return` or an `unreachable`) and no path
          // left through `leaveBlock`: the Wasm `unreachable` sits inside the
          // block, so nothing lands after it — the enclosing list's tail is
          // dead exactly as a bare `return`'s tail is. A lowered never arm
          // (a match arm whose body always traps) spells exactly this shape:
          // the arm's uninit carrier join read sits after the block, where
          // the walk must not consume it.
          parent.terminated = true;
          parent.hardEnd = true;
        }
        return;
      }

      case "switchArm": {
        // Copy this arm's exit state out, then either walk the next arm from
        // the switch's entry state or restore the entry state and merge every
        // arm's exit pairwise (the `if`'s two-branch merge folded left).
        const exitState = new Map(this.state);
        // One mutable arm list per switch: only one arm walks at a time, so
        // appending in place avoids copying the finished prefix per arm
        // (O(C^2) on wide switches).
        const done = job.done;
        done.push({ terminated: res.terminated, hardEnd: res.hardEnd, state: exitState });
        const arms = job.arms;
        if (job.arm + 1 < arms.length) {
          // The next arm walks against the entry state: one rebind from the
          // saved snapshot installs it (content and insertion order). The old
          // form copied the rebound map and rebound the copy back — identical
          // entries — and the copy is dropped.
          this.rebind(job.entryState);
          stack.push({
            instrs: arms[job.arm + 1]!,
            i: 0,
            terminated: false,
            sawBrk: false,
            hardEnd: false,
            parent,
            onDone: { kind: "switchArm", instr: job.instr, arm: job.arm + 1, entryState: job.entryState, arms, done },
          });
          return;
        }
        const live = done.filter((d) => !d.terminated);
        if (live.length === 0) {
          // No arm lived: the switch's successor is unreachable and the walk
          // resumes from the entry state — the one fold whose answer reads
          // this.state (through a terminated chain only explicit overwrites
          // follow), so the entry restore rides this branch.
          this.rebind(job.entryState);
          parent.terminated = true;
          // Every arm ended: the tail after the switch is dead only when
          // every arm ended hard (a brk or a continue lands somewhere live).
          parent.hardEnd = done.every((d) => d.hardEnd);
        } else if (live.length === 1) {
          this.state.clear();
          for (const [k, v] of live[0]!.state) this.state.set(k, v);
        } else {
          let acc = live[0]!.state;
          for (let m = 1; m < live.length; m++) {
            const b = live[m]!.state;
            // The union walked directly (see mergeStates): no Set, no spreads.
            const merged = new Map<number, SlotState>();
            for (const key of acc.keys()) {
              merged.set(key, mergeSlotState(acc.get(key), b.get(key)));
            }
            for (const key of b.keys()) {
              if (merged.has(key)) continue;
              merged.set(key, mergeSlotState(undefined, b.get(key)));
            }
            acc = merged;
          }
          this.state.clear();
          for (const [k, v] of acc) this.state.set(k, v);
        }
        return;
      }
    }
  }

  private rebind(state: Map<number, SlotState>): void {
    this.state.clear();
    for (const [k, v] of state) this.state.set(k, v);
  }

  verify(): RcVerifyResult {
    if (this.seedState !== undefined) {
      for (const [slot, st] of this.seedState) this.state.set(slot, st);
    }
    for (const param of this.fn.params) {
      if (this.isManagedSlot(param.index)) {
        // A mut method's borrowed receiver enters as it will leave: the
        // borrowed state is balanced alive at exit (the caller owns the
        // object), the same law the inserter's frame-end drop applies.
        this.state.set(param.index, param.borrowedRecv === true ? "borrowed" : "owned");
      }
    }

    const result = this.walk(this.list ?? this.fn.body);

    if (!result.terminated) {
      // The pad verification's exit law (the seed present) differs in one
      // state: a `maybe` slot at the pad's exit is the null-safe baseline —
      // at a trap point every slot is owned-or-already-zero, and the
      // composed pad's drop walk (which the verifier's caller checks
      // structurally) releases whatever the guarded replays left. An
      // `owned` slot still flags: the pad's own replay left a reference
      // nothing releases. The body verification keeps today's law.
      const maybeCounts = this.seedState === undefined;
      for (const [index, s] of this.state) {
        // The extraResult row's exit state is the transfer, not a leak: its
        // words ride every return's raw push to the call site's dst2 (see
        // the inserter's frame-end mark — the same law, this exit's face).
        if (this.fn.extraResult === index) continue;
        if (s === "owned") {
          this.error(
            `unbalanced RC: slot '${this.slotName(index)}' is never dropped or consumed at function exit`,
          );
        } else if (s === "maybe" && maybeCounts) {
          this.error(
            `unbalanced RC: slot '${this.slotName(index)}' has unresolved ownership at function exit`,
          );
        }
      }
    }

    return { ok: this.diagnostics.length === 0, diagnostics: this.diagnostics };
  }
}

/**
 * Whether any call in the module can observe reference-count timing: the
 * weak-handle builtins. `weak_upgrade` answers `None` once its target's last
 * strong reference is gone, so a module that names either builtin must keep
 * every local copy (the last-use move stays off); everywhere else the timing
 * of a drop has no observer and the move is safe. Weak-typed slots are
 * created through `weak_new`, so scanning the calls covers them too.
 */
function moduleObservesRcTiming(module: IrModule): boolean {
  for (const fn of module.funcs) {
    for (const instr of collectInstrs(fn.body)) {
      if (instr.k === "call" && (instr.func === "rho_weak_new" || instr.func === "rho_weak_upgrade")) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Insert explicit RC management instructions into every function of the module.
 * Mutates function bodies in place (replaces each `body` with the transformed list).
 */
export function insertRc(module: IrModule): IrModule {
  const rcTimingObservable = moduleObservesRcTiming(module);
  for (const fn of module.funcs) {
    fn.body = new RcInserter(fn, rcTimingObservable).processFn();
  }
  return module;
}

/**
 * The balance verdict for ONE function — the same walk `verifyRcBalance`
 * gives every function. The hand-off repair gates its spelling with it: a
 * repaired body commits only when the REAL verifier holds it, so a model
 * divergence can never turn a refused compile into a broken one.
 */
export function verifyFunctionBalance(fn: IrFunc): RcVerifyResult {
  return new RcVerifier(fn).verify();
}

/**
 * Statically verify RC balance of a (post-insert) IR module.
 * Returns per-function diagnostics; ok === true when every function is balanced.
 */
export function verifyRcBalance(module: IrModule): RcVerifyResult {
  const all: RcVerifyDiagnostic[] = [];
  for (const fn of module.funcs) {
    const result = new RcVerifier(fn).verify();
    all.push(...result.diagnostics);
  }
  return { ok: all.length === 0, diagnostics: all };
}


// Keep the type imports referenced for documentation tooling.
export type { EnumDef };
void typeName;
