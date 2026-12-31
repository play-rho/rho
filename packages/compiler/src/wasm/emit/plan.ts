// The function plan: the inline-access decisions, const-use, ride and fold sets planFunc computes before emission.

import { BYTE_SLOT, F64_SLOT, HALF_SLOT, SlotWidth, WIDE_SLOT, WORD_SLOT } from "./collections.js";
import { IrBinOp, IrFunc, IrInstr, isOverflowCheckedBinop, noteStepSpillRow } from "../../ir.js";
import { ScalarMemForm, SCALAR_MEM_METHODS, scalarMemFormWidth } from "../../checker/surfaces.js";
import { SimdLanes, groupTypeMembers, isGroupType } from "../../types.js";
import { chainSpanNeutral, instrReadLocals, instrReadsLocal, isSaturatedNarrowCast, isInvertibleComparison, producerDst, writesLocal } from "./plan-chain.js";
import { isPlainIntegerDivision } from "./traps.js";
import { debugStepEmit, smEmit } from "./state.js";

// ---------------------------------------------------------------------------
// Inlined element access.
//
// Every `arr.get(i)` / `arr.set(i, v)` / `a.len()` / `bytes.get(i)` lowered to
// a call into a runtime helper becomes, at emission, an in-place
// bounds-checked load or store: no call per element. The expansion reproduces
// the helper body exactly — same address arithmetic and load width, same
// bounds check (`i32.ge_u` against the length at +12, branching to the cold
// `__rho_trap` path with the site's source offset when it fails), and
// precisely the RC operations of the helper it replaces, in the helper's
// order: the heap-element `rho_dup` of a word-slot get, the
// overwritten-element drop of a word-slot set, and the receiver drop of every
// owned variant. The demand-driven inclusion (`collectCalled`) treats an
// inlined site as calling those helpers directly, so no module carries
// element-access helper bodies at all — the get/set/len runtime defs are
// gone from the runtime tables, and a lowered shape the expander ever failed
// to recognize would fail loudly at emission (`call to '...' has no function
// index`), not silently fall back to a dropped body.
// `planFunc` still decides per call site, and both the inclusion set and the
// emitter read that one decision, so they can never disagree.
//
// The `*_unchecked` twins (`getUnchecked`/`setUnchecked` builtins, and the
// sites the range-analysis elision renamed — see bounds.ts) expand the same
// way minus the check: out-of-range is undefined within the sandbox.
// ---------------------------------------------------------------------------

/** Which slot layout the accessed collection uses (see the slot law above). */
type AccessSlot = "word" | "i64" | "f64" | "byte" | "half";

type ElementAccessShape =
  | { kind: "get"; slot: AccessSlot }
  | { kind: "getBytes" }
  | { kind: "set"; slot: AccessSlot }
  | { kind: "setBytes" }
  | { kind: "len" }
  | { kind: "push"; slot: AccessSlot }
  /**
   * A SIMD window load/store (std/simd): one v128 moved between locals and
   * linear memory over a bounds-checked window. `over: "array"` indexes
   * ELEMENTS of an Array (address = data + idx*stride; the stride is the
   * element slot's width — 4 for f32/i32, 8 for f64/i64); `over: "bytes"`
   * indexes BYTES of a Bytes object (address = data + idx, stride 1). The
   * window width in LENGTH units (4 f32/i32 elements, 2 f64/i64 elements,
   * 16 bytes) drives the bounds check and the range analysis; the memarg
   * align hints the natural width (8-byte elements hint 3, 4-byte hint 2,
   * bytes 0).
   */
  | { kind: "loadV"; lanes: SimdLanes; over: "array" | "bytes"; stride: number; window: number }
  | { kind: "storeV"; lanes: SimdLanes; over: "array" | "bytes"; stride: number; window: number }
  /**
   * A SIMD extended load (std/simd over Bytes/byte views): an 8-byte window
   * sign/zero-extended into the wide lanes (load8x8_s -> i16x8 and twins).
   * Address = data + idx (stride 1); window 8 bytes; memarg align 0; loads
   * only — the proposal has no extended stores.
   */
  | { kind: "loadVext"; ext: "8x8_s" | "8x8_u" | "16x4_s" | "16x4_u" | "32x2_s" | "32x2_u"; window: number }
  /**
   * A typed scalar load/store over byte storage (`loadI32(off)` and twins
   * on Bytes, Array[byte] and Slice[byte]): address = data + off (a BYTE
   * offset, stride 1, every offset legal — the memarg alignment is a hint),
   * the bounds check covers the form's whole width, and the access itself
   * is exactly ONE wasm load or store instruction, sign- or zero-extending
   * as the form's name says.
   */
  | { kind: "loadS"; form: ScalarMemForm }
  | { kind: "storeS"; form: ScalarMemForm }
  /**
   * The threads tier's atomic inlines (std/atomic): one 0xFE-prefixed
   * instruction (or a bare `i32.const` for the region base) replacing the
   * call. `width` names the access width; every atomic shape pops its raw
   * address first. No bounds check (the shared region's addresses are the
   * program's own discipline), no RC traffic (scalar words only — the
   * threads design law), no trap path: an atomic site is one instruction
   * plus its operand pushes. `atomicRmw` is the read-modify-write family
   * (add/sub/and/or/xor/xchg — every one answers the OLD value); the
   * `atomicWait` twins are memory.atomic.wait32/wait64 with an INFINITE
   * timeout spelled inside the expansion (`i64.const -1`); the result is
   * the wait's answer (0 ok / 1 not-equal — 2 unreachable with no
   * timeout).
   */
  | { kind: "atomicRegionBase" }
  | { kind: "atomicLoad"; width: "i8" | "i16" | "i32" | "i64" }
  | { kind: "atomicStore"; width: "i8" | "i16" | "i32" | "i64" }
  | { kind: "atomicRmw"; op: "add" | "sub" | "and" | "or" | "xor" | "xchg"; width: "i32" | "i64" }
  | { kind: "atomicCas"; width: "i32" | "i64" }
  | { kind: "atomicWait" }
  | { kind: "atomicWait64" }
  | { kind: "atomicNotify" };

/** The bounds window of a SIMD access shape, in the length's own units: 4
 * elements over the 4-byte-slot arrays, 2 over the 8-byte-slot arrays, 16
 * bytes over Bytes (every family's reinterpret), 8 for the extended loads. */
const SIMD_WINDOW_OF: Record<SimdLanes, { array: number; bytes: number }> = {
  f32x4: { array: 4, bytes: 16 },
  i32x4: { array: 4, bytes: 16 },
  f64x2: { array: 2, bytes: 16 },
  i64x2: { array: 2, bytes: 16 },
  i16x8: { array: 8, bytes: 16 },
  i8x16: { array: 16, bytes: 16 },
};

/** The element slot stride (in bytes) of an array window's family. */
const ARRAY_STRIDE_OF: Record<SimdLanes, number> = {
  f32x4: 4,
  i32x4: 4,
  f64x2: 8,
  i64x2: 8,
  // The i16x8 window acts on Array[f16]/Array[bf16]: the element
  // slot is 2 bytes, eight lanes contiguous — the proposal has no f16x8, so
  // the patterns move as i16x8. No Array spelling exists for i8x16 (an
  // Array[i8] element rides a 4-byte slot, so its lanes are not contiguous):
  // that stride entry exists only to keep the record total.
  i16x8: 2,
  i8x16: 4,
};

export const ELEMENT_ACCESS: ReadonlyMap<string, ElementAccessShape> = new Map(
  ((): [string, ElementAccessShape][] => {
    // (base name, slot) pairs; `_b` borrowed twins share the shape. One body
    // serves every collection's len (the count sits at +12 on each). The
    // `_unchecked` twins of the get/set/bytes-get bases share the shape too —
    // `InlineAccess.checked` separates them at the expansion.
    const entries: [string, ElementAccessShape][] = [];
    for (const [base, slot] of [
      ["rho_array_get", "word"],
      ["rho_array_get8", "i64"],
      ["rho_array_get8f", "f64"],
      ["rho_array_get1", "byte"],
      ["rho_array_get2", "half"],
    ] as [string, AccessSlot][]) {
      entries.push([base, { kind: "get", slot }], [`${base}_b`, { kind: "get", slot }]);
      entries.push([`${base}_unchecked`, { kind: "get", slot }], [`${base}_unchecked_b`, { kind: "get", slot }]);
    }
    for (const [base, slot] of [
      ["rho_array_set", "word"],
      ["rho_array_set8", "i64"],
      ["rho_array_set8f", "f64"],
      ["rho_array_set1", "byte"],
      ["rho_array_set2", "half"],
    ] as [string, AccessSlot][]) {
      entries.push([base, { kind: "set", slot }], [`${base}_b`, { kind: "set", slot }]);
      entries.push([`${base}_unchecked`, { kind: "set", slot }], [`${base}_unchecked_b`, { kind: "set", slot }]);
    }
    for (const base of ["rho_bytes_get", "rho_bytes_set", "rho_bytes_len", "rho_array_len", "rho_map_len", "rho_set_len"]) {
      const shape: ElementAccessShape = base.endsWith("get")
        ? { kind: "getBytes" }
        : base.endsWith("set")
          ? { kind: "setBytes" }
          : { kind: "len" };
      entries.push([base, shape], [`${base}_b`, shape]);
      if (base.endsWith("get") || base.endsWith("set")) {
        entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
      }
    }
    // The SIMD window loads/stores (std/simd): same four-spelling law per
    // helper (checked, borrowed, unchecked, unchecked-borrowed). Array
    // windows index elements of the array families (f32/i32 at stride 4,
    // f64/i64 at stride 8, the half-slots at 2 — the i16x8 window
    // over Array[f16]/Array[bf16]); the bytes twins index bytes of a Bytes
    // object in every lane family's reinterpret. The extended loads ride
    // Bytes only (8-byte window, loads only).
    for (const lanes of ["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"] as const) {
      const stride = ARRAY_STRIDE_OF[lanes];
      const window = SIMD_WINDOW_OF[lanes].array;
      const simdEntries: [string, ElementAccessShape][] = [
        [`rho_simd_load_${lanes}`, { kind: "loadV", lanes, over: "array", stride, window }],
        [`rho_simd_store_${lanes}`, { kind: "storeV", lanes, over: "array", stride, window }],
      ];
      for (const [base, shape] of simdEntries) {
        entries.push([base, shape], [`${base}_b`, shape]);
        entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
      }
    }
    // The group-element windows (the complex rows' carriers): the element
    // is an inline group of exactly two lane scalars, and the suffix after
    // the lanes IS the group layout (grouparray.ts — the same suffix law
    // the group family's own helpers carry). `Complex128` (`gdd`, stride
    // 16) rides a wide window whole — one element per window, the bounds
    // window 1; `Complex64` (`gff`, stride 8) rides a narrow window as a
    // pair — two elements per window, the bounds window 2; the integer
    // twins admit their own two-member structs identically.
    for (const [lanes, suffix, stride, window] of [
      ["f64x2", "gdd", 16, 1],
      ["i64x2", "gjj", 16, 1],
      ["f32x4", "gff", 8, 2],
      ["i32x4", "gii", 8, 2],
    ] as const) {
      const groupEntries: [string, ElementAccessShape][] = [
        [`rho_simd_load_${lanes}_${suffix}`, { kind: "loadV", lanes, over: "array", stride, window }],
        [`rho_simd_store_${lanes}_${suffix}`, { kind: "storeV", lanes, over: "array", stride, window }],
      ];
      for (const [base, shape] of groupEntries) {
        entries.push([base, shape], [`${base}_b`, shape]);
        entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
      }
    }
    for (const lanes of ["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"] as const) {
      const window = SIMD_WINDOW_OF[lanes].bytes;
      const simdEntries: [string, ElementAccessShape][] = [
        [`rho_simd_bytes_load_${lanes}`, { kind: "loadV", lanes, over: "bytes", stride: 1, window }],
        [`rho_simd_bytes_store_${lanes}`, { kind: "storeV", lanes, over: "bytes", stride: 1, window }],
      ];
      for (const [base, shape] of simdEntries) {
        entries.push([base, shape], [`${base}_b`, shape]);
        entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
      }
    }
    for (const ext of ["8x8_s", "8x8_u", "16x4_s", "16x4_u", "32x2_s", "32x2_u"] as const) {
      const base = `rho_simd_bytes_load_ext${ext}`;
      const shape: ElementAccessShape = { kind: "loadVext", ext, window: 8 };
      entries.push([base, shape], [`${base}_b`, shape]);
      entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
    }
    // The typed scalar loads/stores over byte storage: same four-spelling
    // law per helper (checked, borrowed, unchecked, unchecked-borrowed). One
    // helper family serves all three carriers — `Bytes`, `Array[byte]` and a
    // slice view's owner word share the +12 length / +20 data-pointer
    // header — and every form is its own one wasm load/store at a byte
    // offset (the slice sites arrive at the `_unchecked` spellings over
    // (owner, start + off), the element access's own law).
    for (const scalar of SCALAR_MEM_METHODS.values()) {
      const base = `rho_bytes_${scalar.store ? "store" : "load"}_${scalar.form}`;
      const shape: ElementAccessShape = scalar.store ? { kind: "storeS", form: scalar.form } : { kind: "loadS", form: scalar.form };
      entries.push([base, shape], [`${base}_b`, shape]);
      entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
    }
    // The threads tier's atomics (std/atomic), one spelling per name — no
    // checked/borrowed/unchecked quartet, because an atomic site has no
    // bounds check to elide and no receiver to borrow: the lowering emits
    // exactly these names with exactly these arities. Every site expands
    // unconditionally (see accessOf), so no runtime body ever exists.
    const atomicEntries: [string, ElementAccessShape][] = [
      ["rho_atomic_region_base", { kind: "atomicRegionBase" }],
      ["rho_atomic_load_i8", { kind: "atomicLoad", width: "i8" }],
      ["rho_atomic_load_i16", { kind: "atomicLoad", width: "i16" }],
      ["rho_atomic_load_i32", { kind: "atomicLoad", width: "i32" }],
      ["rho_atomic_load_i64", { kind: "atomicLoad", width: "i64" }],
      ["rho_atomic_store_i8", { kind: "atomicStore", width: "i8" }],
      ["rho_atomic_store_i16", { kind: "atomicStore", width: "i16" }],
      ["rho_atomic_store_i32", { kind: "atomicStore", width: "i32" }],
      ["rho_atomic_store_i64", { kind: "atomicStore", width: "i64" }],
      ["rho_atomic_add_i32", { kind: "atomicRmw", op: "add", width: "i32" }],
      ["rho_atomic_add_i64", { kind: "atomicRmw", op: "add", width: "i64" }],
      ["rho_atomic_sub_i32", { kind: "atomicRmw", op: "sub", width: "i32" }],
      ["rho_atomic_sub_i64", { kind: "atomicRmw", op: "sub", width: "i64" }],
      ["rho_atomic_and_i32", { kind: "atomicRmw", op: "and", width: "i32" }],
      ["rho_atomic_and_i64", { kind: "atomicRmw", op: "and", width: "i64" }],
      ["rho_atomic_or_i32", { kind: "atomicRmw", op: "or", width: "i32" }],
      ["rho_atomic_or_i64", { kind: "atomicRmw", op: "or", width: "i64" }],
      ["rho_atomic_xor_i32", { kind: "atomicRmw", op: "xor", width: "i32" }],
      ["rho_atomic_xor_i64", { kind: "atomicRmw", op: "xor", width: "i64" }],
      ["rho_atomic_xchg_i32", { kind: "atomicRmw", op: "xchg", width: "i32" }],
      ["rho_atomic_xchg_i64", { kind: "atomicRmw", op: "xchg", width: "i64" }],
      ["rho_atomic_cas_i32", { kind: "atomicCas", width: "i32" }],
      ["rho_atomic_cas_i64", { kind: "atomicCas", width: "i64" }],
      ["rho_atomic_poll_i32", { kind: "atomicWait" }],
      ["rho_atomic_poll_i64", { kind: "atomicWait64" }],
      ["rho_atomic_notify_i32", { kind: "atomicNotify" }],
    ];
    entries.push(...atomicEntries);
    return entries;
  })(),
);

/**
 * The push fast-path table, deliberately SEPARATE from ELEMENT_ACCESS: the
 * loop hoist and the strength pass claim ELEMENT_ACCESS sites under a
 * "no header-mutating instruction in the loop" proof, and a push mutates the
 * length header by definition — a hoisted length would freeze the very word
 * the push updates. Sites here expand through their own law only (see the
 * "push" case in emitElementAccess): a borrowed receiver, two scalar args,
 * and a fast path that performs the capacity check, the store and the length
 * bump in place; the grow path stays in the callee.
 */
export const PUSH_INLINE: ReadonlyMap<string, AccessSlot> = new Map([
  ["rho_array_push_b", "word"],
  ["rho_array_push1_b", "byte"],
  ["rho_array_push2_b", "half"],
  ["rho_array_push8_b", "i64"],
  ["rho_array_push8f_b", "f64"],
]);

/** What one inlined call site needs from the fixed runtime. */
export interface InlineAccess {
  shape: ElementAccessShape;
  /** Statically known heap-element flag (0 or 1); undefined when it is not a plain constant. */
  flag: number | undefined;
  /** The expansion bumps an element's reference count (`rho_dup`). */
  dup: boolean;
  /** The expansion drops the receiver (owned) or an overwritten heap element. */
  drop: boolean;
  /**
   * False for the `*_unchecked` helpers: the expansion performs no bounds
   * check (out-of-range access is undefined within the sandbox). True for
   * every checked site, whose expansion carries the compare-and-trap prologue.
   */
  checked: boolean;
  /**
   * Loop-invariant operands (hoist.ts): IR locals holding the receiver's
   * length and data pointer, loaded once before the enclosing loop. When
   * set, the expansion reads them instead of the receiver's header words —
   * the compare and the trap record against the hoisted length, the address
   * arithmetic from the hoisted pointer. Undefined when the enclosing loop
   * did not qualify for the hoist (or the site has no hoistable receiver).
   */
  hoistedLen?: number;
  hoistedPtr?: number;
  /** Static constant-index fold (strength.ts): the index is not part of the
   * address; the pointer word plus the memarg offset is the whole address. */
  addrNoIdx?: true;
  /**
   * Strength-reduced address register (strength.ts): an i32 local holding the
   * site's element address for the whole loop iteration, stepped at the
   * governing induction's step. When set, the expansion's address is this one
   * `local.get`; a checked site still reads the index operand for its bounds
   * check first.
   */
  addrLocal?: number;
}

/** Slot width per access-slot name; getBytes and len read no slot width. */
export const SLOT_OF: Record<AccessSlot, SlotWidth> = { word: WORD_SLOT, i64: WIDE_SLOT, f64: F64_SLOT, byte: BYTE_SLOT, half: HALF_SLOT };

/**
 * Checked access helpers whose bodies can trap without knowing their call
 * site: before a direct (non-inlined) call to one of these, the emitter stages
 * the site's source offset in the g_trap_offset global, which the helper's
 * cold trap path reads to fill the record. The `_b` twins trap the same way.
 * Unchecked names stage nothing (they cannot trap from the check). Element
 * get/set appears nowhere here: those calls expand in place, so a direct
 * runtime call to one cannot reach the emitter. The string byte readers
 * (`byteAt`, `sliceBytes`, `charIndexAt`) trap through the same law.
 */
export const TRAP_STAGE_FUNCS: ReadonlySet<string> = new Set(
  ["rho_bytes_get", "rho_bytes_set", "rho_array_pop", "rho_array_pop8", "rho_array_pop8f", "rho_array_pop1", "rho_array_pop2", "rho_str_byte_at", "rho_str_slice_bytes", "rho_str_char_index_at"].flatMap((base) => [base, `${base}_b`]),
);

/**
 * Per-function emission plan: the element-access call sites that expand in
 * place, and the local-cleanup pairs — a temporary written once and read once
 * stays on the wasm operand stack instead of round-tripping through a local.
 */
export interface FnPlan {
  elementInline: Map<IrInstr, InlineAccess>;
  /** Never-read heap-flag constants of inlined sites: not emitted at all. */
  skipInstr: Set<IrInstr>;
  /**
   * Consumer instruction -> the folded pairs it consumes (at most two per
   * operand position). A pair WITH a producer is the local-cleanup pair fold:
   * the producer skipped its `local.set`, so the value already sits on the
   * operand stack and only the get is skipped. A pair WITHOUT a producer is
   * an accumulator-chain fold (see `skipStore`): the chain's running value
   * sits on the operand stack, so only the get is skipped and nothing is
   * deferred by the pair itself.
   */
  skipGet: Map<IrInstr, { producer?: IrInstr; local: number; second: boolean }[]>;
  /** Producer instructions whose trailing `local.set` is folded away. */
  deferSet: Set<IrInstr>;
  /**
   * Const-at-use: a temporary written once by a `const` and read exactly once
   * by one of this plan's operand sites loses both the `local.set` and the
   * reader's `local.get` — the constant's bytes emit at the reader's operand
   * position instead. A constant carries no dataflow: nothing rides the
   * operand stack across any instruction, so the entry needs no window, no
   * intervening-instruction law, and no pop-order bookkeeping (unlike the
   * stack-carrying `skipGet` pairs, whose laws this map deliberately does not
   * share). Consumer -> one entry per inlined const operand.
   */
  constUse: Map<IrInstr, { local: number; second: boolean; constInstr: Extract<IrInstr, { k: "const" }> }[]>;
  /**
   * Set/setBytes value reposition: the store's VALUE operand (`args[2]`) is
   * the tip of a straight-line single-use value chain (luma's
   * `state * c + c2` -> `state >> 16 & 255` -> byte-cast chain, fir's f32
   * tap chain) whose every member is a write-once, read-once temp produced
   * by a pure one-push op. Every member is skipped at its own position
   * (`skipInstr`) with its result kept off any local (`deferSet`), and the
   * expansion re-emits the chain, head first, at the value operand position
   * AFTER the address push — the store pops [address, value] with the value
   * on top, which is exactly where the chain's tip lands. Links connect
   * through the same ride discipline the pair fold uses (the link's
   * first-read push is suppressed; the previous member's deferred result is
   * the stack item the op pops). This is the non-const sibling of `constUse`
   * at the value operand (the pair fold cannot reach the shape: the store's
   * first-read position is the index, and a call consumer takes no second
   * fold). The walk window is the pair walk's own transparency, widened:
   * whole pure one-push sibling segments (the other channels' LCG chains,
   * whose `local.set`s run — stack-neutral) and unchecked element stores
   * (self-contained expansions the chain passes under) are transparent
   * mids, so a chain may start at the recurrence's producer chain several
   * instructions ahead of its mask. Nothing stays live ACROSS a store: each
   * claimed chain re-emits entirely inside its own store's expansion, so no
   * operand-stack item ever crosses a store boundary (the LIFO discipline
   * cannot be violated by construction).
   * Consumer -> the chain in emission order (head first, tip last; the
   * tip's dst is the store's value local).
   */
  rideValue: Map<IrInstr, IrInstr[]>;
  /**
   * i32->byte `convert` sites whose operand is provably already masked to
   * eight bits (`(x & 255) as byte`): the cast's own mask would be the
   * second `x & 255` in a row, which is the identity, so it is not emitted.
   */
  maskFold: Set<IrInstr>;
  /**
   * `while` instructions whose condition producer folds into the branch: the
   * producer (the last instruction of `condInstrs`, whose dst IS `cond`, with
   * no other reader) skips its trailing `local.set` and the branch's
   * `local.get cond` — the value rides the operand stack into the `i32.eqz`.
   */
  condFold: Set<IrInstr>;
  /**
   * Comparison producers (in `condFold` loops) emitted INVERTED so the branch
   * test drops its `i32.eqz`: `br_if` branches on the negated comparison
   * directly. Integers invert freely; floats only ever invert `eq`/`ne`
   * (`lt` and `ge` disagree on NaN operands, so a float `lt` keeps its eqz).
   */
  invertCmp: Set<IrInstr>;
  /**
   * `storeLocal` instructions of an accumulator chain that are not emitted:
   * the chain `acc = acc + p1; acc = acc + p2` (write-once temps, the acc
   * read back only by the next add of the run) keeps the running value on
   * the operand stack — one `local.get acc` at the run's head, one
   * `local.set acc` at its tail, the intermediate set/get pairs and the
   * suppressed reads gone. Every skipped store's producer is in `deferSet`
   * (its add's result rides), and the next add's acc-side read is suppressed
   * through a producer-less `skipGet` pair, so the stack shape stays exact.
   */
  skipStore: Set<IrInstr>;
  /**
   * i32->i64 `convert` sites emitted as `i64.extend_i32_u`: the source
   * spells the sign-fix idiom `b = x as i64; if x < 0 { b += 2^32 }` — sext
   * plus the conditional 2^32 add IS the zero extension, so the branch (a
   * coin flip on random data: unpredictable, ~15 cycles when missed) and its
   * comparison are not emitted at all. The fold deletes whole instructions,
   * never reorders anything, so every observable value is bit-identical.
   */
  zeroExt: Set<IrInstr>;
  /**
   * Identity conversion pairs (`(a as i64) as i32` and every other widen-
   * to-64-then-read-32-bits-back chain): the SECOND `convert` re-emits as a
   * plain read of the pair's ORIGINAL source, converted from the original
   * type — the first convert's extend is dead (both the signed and the
   * unsigned 64-bit extension preserve every bit the second convert's wrap
   * and masks read back), so the pair's value is the single narrow
   * conversion of the original word, bit-identical by construction. The map
   * carries the original source local and the original from-type; the
   * producer convert is in `skipInstr`.
   */
  pairFold: Map<IrInstr, { src: number; from: string }>;
}


/**
 * The one local a consumer instruction reads first, when folding a deferred
 * producer value into it is order-exact: the deferred value sits at the bottom
 * of the consumer's operand frame, so it must be the consumer's first operand
 * (the wasm op pops it as the left-hand side). `unop` signs: `0 - x` emits its
 * constant first, so a folded operand there would flip the subtraction —
 * i32/i64 negation is excluded. An inlined element-access get/set reads its
 * index argument first (the expansion computes the offset before the data
 * load), so its index folds like a first operand.
 */
function consumerFirstRead(instr: IrInstr, elementInline: Map<IrInstr, InlineAccess>): number | undefined {
  switch (instr.k) {
    case "binop":
      return instr.lhs;
    case "unop":
      return instr.op === "not" || instr.wasm === "f32" || instr.wasm === "f64" ? instr.src : undefined;
    case "simdSplat":
    case "simdExtractLane":
      return instr.src;
    case "simdReplaceLane":
      return instr.src;
    case "simdBitSelect":
      return instr.a;
    case "simdShuffle":
      return instr.a;
    case "call": {
      const inline = elementInline.get(instr);
      if (
        inline !== undefined &&
        (inline.shape.kind === "get" || inline.shape.kind === "set" || inline.shape.kind === "setBytes") &&
        instr.args.length >= 2
      ) {
        return instr.args[1];
      }
      return instr.args.length > 0 ? instr.args[0] : undefined;
    }
    case "storeLocal":
    case "loadLocal":
    case "convert":
    case "reinterpret":
    case "convertInt":
      return instr.src;
    case "declareLocal":
      return instr.init;
    case "return":
      return instr.src;
    default:
      return undefined;
  }
}

/**
 * Binops whose result is bit-identical when the operands swap: exact for the
 * integer ops; for f32/f64 `add`/`mul` the swap can permute NaN payloads,
 * which the wasm spec leaves unspecified anyway. `sub`/`div`/`rem`/shifts and
 * every comparison except `eq`/`ne` are order-sensitive and stay strict.
 */
export function isCommutativeBinop(op: IrBinOp): boolean {
  return op === "add" || op === "mul" || op === "and" || op === "or" || op === "xor" || op === "eq" || op === "ne";
}

/** The identity-pair fold's widths: a widen from one of these (to a 64-bit
 * read-back) pairs with a narrow to one of these. Fixed sets — hoisted to
 * the module so planFunc does not rebuild them per function. */
const PAIR_WIDEN_FROM = new Set(["i32", "u32", "byte", "u16", "i8", "i16"]);
const PAIR_NARROW_TO = new Set(["i32", "u32", "byte", "u16", "i8", "i16"]);




/**
 * Shared empty entries for the plan-map lookups whose readers only test
 * membership (`.some`): a fresh `[]` per miss would allocate on every
 * scanned instruction of the fold walks. One frozen array per entry shape,
 * never written, serves every miss.
 */
const NO_SKIP_GET: { producer?: IrInstr; local: number; second: boolean }[] = [];
const NO_CONST_USE: { local: number; second: boolean; constInstr: Extract<IrInstr, { k: "const" }> }[] = [];

/**
 * The single-write locals' producer map and the per-list first-reader
 * index serve the const-at-use scan (see planFunc). The index exists so a
 * lookup never degrades to a per-candidate full-list scan on the
 * wide-list shapes (a wide struct literal, a long straight-line body):
 * with C candidates in a list of L instructions the index costs O(L)
 * to build once and O(1) per lookup, while the scan is O(L) per lookup —
 * O(C*L) overall. Below READER_INDEX_MIN_LIST instructions the scan is
 * the cheaper structure (C*L at L<=24 is a few dozen steps, and no
 * per-list Map is built), so the small lists — the overwhelming majority
 * everywhere — allocate nothing.
 */
const READER_INDEX_MIN_LIST = 24;

/**
 * Compute a function's plan. The read/write/constant scan feeds both halves:
 * the element-access decisions (a constant heap flag picks the expander's
 * dup-free path) and the cleanup pairs (a temporary must be written once and
 * read exactly once, by the very next instruction, to fold).
 */
export function planFunc(fn: IrFunc): FnPlan {
  /**
   * The statement marker a source-map build stamps (the `smStmt` call)
   * emits no bytes when the step hook is absent — the stamp is the whole
   * instruction (fe-instr's call case records the mapping and returns).
   * The ride folds read this when they check byte adjacency: the marker
   * sits between a producer and its consumer without putting a byte there.
   * A build with the step hook attached (the marker carries its own
   * expansion) emits bytes and ends the scan.
   */
  const emitsNoBytes = (instr: IrInstr): boolean =>
    smEmit &&
    instr.k === "call" &&
    instr.smStmt !== undefined &&
    (instr.debugStep === undefined || debugStepEmit === undefined);
  const plan: FnPlan = {
    elementInline: new Map(),
    skipInstr: new Set(),
    skipGet: new Map(),
    deferSet: new Set(),
    constUse: new Map(),
    rideValue: new Map(),
    maskFold: new Set(),
    condFold: new Set(),
    invertCmp: new Set(),
    skipStore: new Set(),
    zeroExt: new Set(),
    pairFold: new Map(),
  };
  // The per-function fact tables are DENSE ARRAYS over the local-index
  // space, not Maps: the keys are the function's own local indices (small,
  // dense, known bound), so a hole reads as `undefined` exactly where the
  // Map answered undefined, and the scan's per-instruction note reads and
  // writes skip the hash bucket entirely (the walk is the emit planner's
  // hottest loop; a wide-lowered body noted millions of Map entries per
  // compile). No site iterates these tables — every reader indexes by a
  // known local — so the container change is answer-preserving by
  // construction.
  const reads: number[] = [];
  // IR local -> wasm slot (the same assignment FuncEmitter makes, value-
  // struct groups included: one slot per member, members consecutive); a
  // pair is only sound when the consumer's emission really runs, which
  // needs every local it touches to have a wasm slot. Absent (= the local
  // has no wasm slot, `wasm === "none"`) reads as a hole.
  const wasmOf: number[] = [];
  let nextWasm = 0;
  for (const l of fn.locals) {
    if (l.wasm === "none") continue;
    const members = groupTypeMembers(l.type);
    if (members !== undefined) {
      wasmOf[l.index] = nextWasm;
      nextWasm += members.length;
      continue;
    }
    wasmOf[l.index] = nextWasm++;
  }
  // `has` on the array table: a slot is present iff an entry was written
  // (slot numbers are >= 0, so a hole and any written value are distinct).
  const wasmOfHas = (local: number): boolean => wasmOf[local] !== undefined;
  const writes: number[] = [];
  // Wasm values of i32 `const` temps (fresh, single-write locals); feeds the
  // heap-flag resolution of the element-access decisions.
  const constValues: (number | undefined)[] = [];
  // The instrumented build's step-site spill rows: the rows the sites'
  // snapshots name for the frame's spillable locals — collected during the
  // note scan below (the call case), so no extra body walk rides the plan.
  // The fold families that follow refuse every claim that would leave a
  // named row's producer unwritten — the site's spill reads the row at the
  // park, so the deferral is a debugger lie. Empty on every release body
  // (no step sites), so the guards are inert there.
  const namedRows = new Set<number>();
  const stepFrame = debugStepEmit?.frames.get(fn.name);
  const lists: IrInstr[][] = [];

  const noteRead = (i: number): void => {
    reads[i] = (reads[i] ?? 0) + 1;
  };
  const noteWrite = (i: number, value: number | undefined): void => {
    writes[i] = (writes[i] ?? 0) + 1;
    // A hole and an `undefined` entry read identically through `??` and
    // the `!== undefined` guards below, so the erase can overwrite instead
    // of deleting.
    constValues[i] = value;
  };
  // A value-struct local (an inline group): its multi-slot representation
  // keeps every cleanup fold away from it — the fold machinery pairs ONE
  // set with ONE get, and a group copy is N pairs.
  const isGroup = (i: number): boolean => {
    const l = fn.locals[i];
    return l !== undefined && isGroupType(l.type);
  };
  const note = (instr: IrInstr): void => {
    switch (instr.k) {
      case "const":
        noteWrite(instr.dst, instr.wasm === "i32" && fn.locals[instr.dst]?.isTemp ? Number(instr.value) : undefined);
        break;
      case "loadStaticString":
      case "constAddr":
        noteWrite(instr.dst, undefined);
        break;
      // An allocation's field/payload/capture sources are operand reads:
      // the enumeration twin (`instrReadLocals`) counts them, and every
      // fold law below judges a temp by its total read count — a temp an
      // allocation reads is not single-read, exactly like one a binop
      // reads. The counts include the allocation's field sources: a producer
      // whose only other reader is an allocation field keeps its store —
      // folding it would leave the allocation's `local.get` an unset slot.
      case "allocStruct":
        for (const f of instr.fields) noteRead(f.src);
        noteWrite(instr.dst, undefined);
        break;
      case "allocEnum":
        for (const p of instr.payloads) noteRead(p.src);
        noteWrite(instr.dst, undefined);
        break;
      case "allocClosure":
        for (const c of instr.captures) noteRead(c.src);
        noteWrite(instr.dst, undefined);
        break;
      case "loadLocal":
      case "dup":
      case "storeLocal":
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "simdSplat":
      case "simdExtractLane":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "simdReplaceLane":
        noteRead(instr.src);
        noteRead(instr.value);
        noteWrite(instr.dst, undefined);
        break;
      // The lane-blind v128 consumers ride the same counting law as the
      // scalar ones: their operand reads are reads (instrReadLocals counts
      // them, and every fold law below judges a temp by its total read
      // count). A kind this switch forgets under-counts the temps its
      // sites read, and the pair fold then defers a multi-read producer's
      // store — the later readers get an unset slot. hypotF64x2 answered
      // zero through exactly that hole (the abs results fed a binop and
      // two bitselects; the counts saw one read).
      case "simdBitSelect":
        noteRead(instr.a);
        noteRead(instr.b);
        noteRead(instr.mask);
        noteWrite(instr.dst, undefined);
        break;
      case "simdShuffle":
        noteRead(instr.a);
        noteRead(instr.b);
        noteWrite(instr.dst, undefined);
        break;
      case "loadPacked":
        noteRead(instr.addr);
        noteWrite(instr.dst, undefined);
        break;
      case "storePacked":
        noteRead(instr.addr);
        noteRead(instr.src);
        break;
      case "closureKeepAlive":
        noteRead(instr.src);
        break;
      case "groupInit":
        for (const f of instr.fields) noteRead(f.src);
        noteWrite(instr.dst, undefined);
        break;
      case "groupGet":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "groupSet":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "enumInit":
        for (const p of instr.payloads) noteRead(p.src);
        noteWrite(instr.dst, undefined);
        break;
      case "enumTag":
      case "loadField":
      case "loadPayload":
        noteRead(instr.local);
        noteWrite(instr.dst, undefined);
        break;
      case "declareLocal":
        if (instr.init !== undefined) noteRead(instr.init);
        noteWrite(instr.local, undefined);
        break;
      case "binop":
        noteRead(instr.lhs);
        noteRead(instr.rhs);
        noteWrite(instr.dst, undefined);
        break;
      case "storeField":
        noteRead(instr.local);
        noteRead(instr.src);
        break;
      case "dropField":
      case "dropFieldGuarded":
      case "drop":
        noteRead(instr.local);
        break;
      case "dupReg":
        noteRead(instr.reg);
        break;
      case "call":
        for (const arg of instr.args) noteRead(arg);
        if (instr.dst !== undefined) noteWrite(instr.dst, undefined);
        // The instrumented build's step sites: the rows their snapshots name
        // for the frame's spillable locals are reads the plan must respect —
        // the spill each site spells loads these rows at the park, so a
        // write-once fold that defers or skips the row's producer leaves the
        // park spilling a row nobody wrote (the panel rendering a stale
        // zero). Collected here, during this first scan, so every fold
        // family below consults the complete set and no release body pays a
        // second walk for it.
        noteStepSpillRow(instr, fn, stepFrame, namedRows);
        break;
      case "callIndirect":
        noteRead(instr.callee);
        noteRead(instr.slot);
        for (const arg of instr.args) noteRead(arg);
        if (instr.dst !== undefined) noteWrite(instr.dst, undefined);
        break;
      case "if":
      case "while":
      case "switch":
        noteRead(instr.cond);
        break;
      case "return":
        if (instr.src !== undefined) noteRead(instr.src);
        break;
      case "concatN":
        for (const piece of instr.pieces) noteRead(piece);
        noteWrite(instr.dst, undefined);
        break;
      case "allocDyn":
        noteRead(instr.payload);
        noteWrite(instr.dst, undefined);
        break;
      default:
        break;
    }
  };

  const work: IrInstr[][] = [fn.body];
  while (work.length > 0) {
    const instrs = work.pop()!;
    lists.push(instrs);
    for (const instr of instrs) {
      note(instr);
      if (instr.k === "if") work.push(instr.then, instr.else);
      else if (instr.k === "switch") {
        // The case bodies then the fallback, in the mapped spread's order —
        // no per-switch arrays (a wide match is one switch with thousands
        // of cases, and this walk re-visits it per function).
        for (const c of instr.cases) work.push(c.body);
        work.push(instr.fallback);
      } else if (instr.k === "while") work.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") work.push(instr.body);
    }
  }

  // Single-write locals -> their producer instruction: the store-through-
  // byte-cast rule walks value chains with it. Only single-write locals map
  // (a multi-write local's "producer" is ambiguous), and entries whose write
  // count later proves different stay absent — the map is read after the
  // full scan, so the counts are final.
  const producerOf = new Map<number, IrInstr>();
  for (const instrs of lists) {
    for (const instr of instrs) {
      const dst = producerDst(instr);
      if (dst === undefined) continue;
      if ((writes[dst] ?? 0) === 1) producerOf.set(dst, instr);
      else producerOf.delete(dst);
    }
  }

  // Per-list reader index for the const-at-use scan: local -> the first
  // instruction reading it, in list order (`instrReadLocals`'s predicate,
  // enumerated by `instrReadLocals`). Without the index, answering "who reads
  // this temp" with a full-list `find` per candidate producer — O(producers
  // x instructions) on a function with many single-use constants (a wide
  // struct literal, a long straight-line body, a big array literal). The
  // index is built on demand and only for the lists long enough to need it
  // (READER_INDEX_MIN_LIST): a short list's scan answers the same lookups
  // with no per-list Map at all. The scan runs before any list is
  // rewritten (the plan's walks only annotate), so an index cannot go
  // stale inside this function.
  const readerIndexOf = new Map<IrInstr[], Map<number, IrInstr>>();
  const firstReaderOf = (instrs: IrInstr[], local: number): IrInstr | undefined => {
    if (instrs.length < READER_INDEX_MIN_LIST) {
      for (const mid of instrs) {
        for (const l of instrReadLocals(mid)) {
          if (l === local) return mid;
        }
      }
      return undefined;
    }
    let index = readerIndexOf.get(instrs);
    if (index === undefined) {
      index = new Map<number, IrInstr>();
      for (const mid of instrs) {
        for (const l of instrReadLocals(mid)) {
          if (!index.has(l)) index.set(l, mid);
        }
      }
      readerIndexOf.set(instrs, index);
    }
    return index.get(local);
  };

  // Element-access decisions. The heap-flag arguments are always fresh
  // constants from the lowerer, so the flag value reads off the const scan;
  // anything else keeps the runtime call. A site the loop hoist annotated
  // carries its hoisted operand locals on the decision unchanged: they only
  // reroute where the expansion reads the header words, never whether it
  // expands.
  const flagOf = (irLocal: number): number | undefined => constValues[irLocal];
  const accessOf = (instr: Extract<IrInstr, { k: "call" }>): InlineAccess | undefined => {
    // Push fast-path sites first (their own table and law — see PUSH_INLINE).
    const pushSlot = PUSH_INLINE.get(instr.func);
    if (pushSlot !== undefined) {
      if (instr.borrowRecv !== true) return undefined;
      if (instr.args.length !== 2) return undefined;
      if (instr.resultConv !== undefined) return undefined;
      if (instr.argConv !== undefined) {
        for (let i = 0; i < instr.argConv.length; i++) {
          const conv = instr.argConv[i];
          if (conv === undefined) continue;
          if (i !== 1 || conv !== "f32bits") return undefined;
        }
      }
      // The value is consumed on both paths; a heap value's slot zeroing is
      // the runtime call's job — scalar pushes only (the lab kernels' fills).
      const vTy = fn.locals[instr.args[1]!];
      if (vTy === undefined || vTy.heap || vTy.wasm === "none") return undefined;
      return { shape: { kind: "push", slot: pushSlot }, flag: undefined, dup: false, drop: false, checked: false };
    }
    const shape = ELEMENT_ACCESS.get(instr.func);
    if (shape === undefined) return undefined;
    const checked = !instr.func.includes("_unchecked");
    const clean = (n: number, convAt = -1, allowed: string[] = []): boolean => {
      if (instr.args.length !== n) return false;
      if (instr.resultConv !== undefined && !(shape.kind === "get" && shape.slot === "word" && instr.resultConv === "bitsf32")) {
        return false;
      }
      if (instr.argConv !== undefined) {
        for (let i = 0; i < instr.argConv.length; i++) {
          const conv = instr.argConv[i];
          if (conv === undefined) continue;
          if (i !== convAt || !allowed.includes(conv)) return false;
        }
      }
      return true;
    };
    const owned = instr.borrowRecv !== true;
    switch (shape.kind) {
      case "len":
        // Lengths never fail: no bounds check to elide, so `checked` is false.
        return clean(1) ? { shape, flag: undefined, dup: false, drop: owned, checked: false } : undefined;
      case "getBytes":
        return clean(2) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "setBytes":
        return clean(3) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "get": {
        if (shape.slot !== "word") {
          return clean(3) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
        }
        if (!clean(3)) return undefined;
        const flag = flagOf(instr.args[2]!);
        if (flag !== 0 && flag !== 1) return undefined;
        // A borrowed-result get (the indexed place's element read) skips the
        // heap element's dup: the slot's reference stays the collection's.
        if (flag === 1 && instr.dst === undefined && instr.borrowResult !== true) return undefined;
        return { shape, flag, dup: flag === 1 && instr.borrowResult !== true, drop: owned, checked };
      }
      case "set": {
        if (shape.slot !== "word") {
          return clean(4) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
        }
        if (!clean(4, 2, ["f32bits"])) return undefined;
        const flag = flagOf(instr.args[3]!);
        if (flag !== 0 && flag !== 1) return undefined;
        return { shape, flag, dup: false, drop: owned || flag === 1, checked };
      }
      // SIMD window sites: scalar windows, no heap flag, no dup/drop of
      // elements; only the receiver's ownership law applies. A load without a
      // result slot is fine (the bounds check is the observable).
      case "loadV":
        return clean(2) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "storeV":
        return clean(3) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "loadVext":
        // The extended loads: (recv, byteIndex) -> v128, the loadV arity —
        // the same receiver law, loads only.
        return clean(2) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      // Typed scalar loads/stores over byte storage: (recv, byteOffset) ->
      // scalar and (recv, byteOffset, value) -> unit, the loadV/storeV
      // arities — the same receiver law, no heap flag, no dup/drop of
      // elements, a load without a result slot fine (the check is the
      // observable).
      case "loadS":
        return clean(2) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "storeS":
        return clean(3) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      // Atomic sites (std/atomic): raw scalar arguments only, no receiver,
      // no conversions, no heap flags, no dup/drop, no check. The arities
      // are the primitives' own: region base 0, load 1, store/rmw 2, poll
      // (wait32/wait64) and notify 2, cas 3 (address, expected, swap).
      case "atomicRegionBase":
        return clean(0) ? { shape, flag: undefined, dup: false, drop: false, checked: false } : undefined;
      case "atomicLoad":
        return clean(1) ? { shape, flag: undefined, dup: false, drop: false, checked: false } : undefined;
      case "atomicStore":
      case "atomicRmw":
      case "atomicWait":
      case "atomicWait64":
      case "atomicNotify":
        return clean(2) ? { shape, flag: undefined, dup: false, drop: false, checked: false } : undefined;
      case "atomicCas":
        return clean(3) ? { shape, flag: undefined, dup: false, drop: false, checked: false } : undefined;
    }
  };

  for (const instrs of lists) {
    for (const instr of instrs) {
      if (instr.k !== "call") continue;
      const inline = accessOf(instr);
      if (inline !== undefined) {
        if (instr.hoistedLen !== undefined) inline.hoistedLen = instr.hoistedLen;
        if (instr.hoistedPtr !== undefined) inline.hoistedPtr = instr.hoistedPtr;
        if (instr.addrLocal !== undefined) inline.addrLocal = instr.addrLocal;
        if (instr.addrNoIdx !== undefined) inline.addrNoIdx = instr.addrNoIdx;
        plan.elementInline.set(instr, inline);
      }
    }
  }

  // A local "holds" when its producer was never claimed by an earlier fold
  // (the store-through-byte-cast scan's law). Function scope, not a per-list
  // closure: the scan revisits every list, and a closure birth per list is
  // pure allocator churn on that walk.
  const holdsThroughStore = (local: number): boolean => {
    const prod = producerOf.get(local);
    return prod === undefined || (!plan.deferSet.has(prod) && !plan.skipInstr.has(prod));
  };
  // Store-through-byte-cast: a `set1` value argument that is a single-use
  // integer->byte cast temp loses the cast (the argument reads the cast's
  // source directly), and if that source's own producer is the `& 255` mask
  // the cast rode on, the mask goes too. Both elisions are exact because
  // `i32.store8` keeps exactly the value's low eight bits — which is what
  // both the byte masking law and the mask produce. (Float->byte casts are
  // excluded: they saturate, and the saturating result's low byte is not the
  // source's low byte.)
  for (const instrs of lists) {
    for (let ci = 1; ci < instrs.length; ci++) {
      const call = instrs[ci]!;
      if (call.k !== "call" || !call.func.startsWith("rho_array_set1")) continue;
      const inline = plan.elementInline.get(call);
      if (inline === undefined || call.args[2] === undefined) continue;
      const value = call.args[2]!;
      const vLocal = fn.locals[value]!;
      if (vLocal.heap || !vLocal.isTemp || vLocal.wasm !== "i32") continue;
      if ((reads[value] ?? 0) !== 1 || (writes[value] ?? 0) !== 1) continue;
      const vProd = producerOf.get(value);
      // The cast must be the immediately preceding instruction (its value
      // feeds the store across nothing that could rewrite the source), and
      // it must not be claimed by another rule.
      if (vProd === undefined || instrs[ci - 1] !== vProd) continue;
      if (plan.skipInstr.has(vProd) || plan.deferSet.has(vProd)) continue;
      if (vProd.k !== "convert") continue;
      if (
        vProd.from.kind !== "prim" ||
        (vProd.from.name !== "i32" && vProd.from.name !== "i64") ||
        vProd.to.kind !== "prim" ||
        vProd.to.name !== "byte"
      ) {
        continue;
      }
      if (wasmOfHas(vProd.src) === undefined || wasmOfHas(value) === undefined) continue;
      // A propagated local must actually hold its value at the store: a
      // producer the fold pass deferred has no `local.set` (the value rides
      // the operand stack for that pair's consumer only), and neither side
      // of a claimed producer is readable.
      if (!holdsThroughStore(vProd.src)) continue;
      const srcLocal = fn.locals[vProd.src]!;
      if (srcLocal.heap || fn.locals[vProd.src]!.wasm === "none") continue;
      // A step-site spill row keeps its cast: the skipped convert never
      // writes its row, and the site's spill reads the row at the park.
      if (namedRows.has(value)) continue;
      call.args[2] = vProd.src;
      plan.skipInstr.add(vProd);
      // The mask under the cast: `(x & 255) as byte` — the mask's low byte
      // is the source's low byte, so the store needs neither.
      if (srcLocal.isTemp && !srcLocal.heap && (reads[vProd.src] ?? 0) === 1 && (writes[vProd.src] ?? 0) === 1) {
        const srcProd = producerOf.get(vProd.src);
        if (
          srcProd !== undefined &&
          srcProd.k === "binop" &&
          srcProd.op === "and" &&
          srcProd.wasm === "i32" &&
          !plan.skipInstr.has(srcProd) &&
          !plan.deferSet.has(srcProd) &&
          constValues[srcProd.lhs] === 255 !== (constValues[srcProd.rhs] === 255) &&
          wasmOfHas(srcProd.lhs) !== undefined &&
          wasmOfHas(srcProd.rhs) !== undefined
        ) {
          const other = constValues[srcProd.lhs] === 255 ? srcProd.rhs : srcProd.lhs;
          const otherLocal = fn.locals[other]!;
          if (!otherLocal.heap && otherLocal.wasm === "i32" && wasmOfHas(other) !== undefined && holdsThroughStore(other)) {
            if (namedRows.has(vProd.src)) continue;
            call.args[2] = other;
            plan.skipInstr.add(srcProd);
          }
        }
      }
    }
  }

  // Redundant byte-mask pairs: `(x & 255) as byte` lowers to two identical
  // `i32.and 255` sequences back to back — the explicit mask, then the cast's
  // own mask (the byte masking law applies where every byte-valued result is
  // produced). When the `& 255` temp feeds exactly one adjacent i32->byte
  // cast, the second mask is the identity and the planner drops it. The value
  // is bit-identical by construction: `and` is pure and (x & 255) & 255 is
  // x & 255.
  for (const instrs of lists) {
    for (let i = 0; i + 1 < instrs.length; i++) {
      const producer = instrs[i]!;
      if (producer.k !== "binop" || producer.op !== "and" || producer.wasm !== "i32") continue;
      const temp = producer.dst;
      const local = fn.locals[temp];
      if (local === undefined || local.heap || !local.isTemp || local.wasm !== "i32") continue;
      if ((reads[temp] ?? 0) !== 1) continue;
      if (constValues[producer.lhs] !== 255 && constValues[producer.rhs] !== 255) continue;
      const consumer = instrs[i + 1]!;
      if (
        consumer.k === "convert" &&
        consumer.src === temp &&
        consumer.from.kind === "prim" &&
        consumer.from.name === "i32" &&
        consumer.to.kind === "prim" &&
        consumer.to.name === "byte"
      ) {
        plan.maskFold.add(consumer);
      }
    }
  }

  // Const-at-use: a temporary written once by a `const` and read exactly once
  // loses both the `local.set` and the reader's `local.get` — the constant's
  // bytes emit at the reader's operand position. This is the stack-free twin
  // of the pair fold below: a constant cannot go stale and nothing rides the
  // operand stack, so the scan needs no window, no intervening-instruction
  // law, and no pop-order mapping — the reader may sit any distance away in
  // its list, and the same folded pairs the reader already consumes keep
  // their frame accounting untouched. Two shapes stay refused: readers whose
  // expansion reads the local's slot ahead of the operand site (plain integer
  // divisions, whose fault checks read both operand slots, and a debug
  // build's overflow-checked `+`/`-`/`*`, whose tests read both operands and
  // the result slot — the same law the pair fold applies — plus inlined
  // element shapes whose index or value must stay addressable), and
  // positions a conversion argument rides (the argument's own conversion
  // would consume the inlined bytes wrongly). The
  // claim also takes the producer out of the pair walk below via `skipInstr`:
  // an instruction that never emits can never defer its set.
  // Call argument positions are mapped once per call reader: a call carrying
  // several const-at-use arguments would otherwise rescan its argument list
  // for every inlined constant.
  const callArgPositions = new WeakMap<IrInstr, Map<number, number>>();
  const argPositionOf = (call: Extract<IrInstr, { k: "call" }>, local: number): number => {
    let positions = callArgPositions.get(call);
    if (positions === undefined) {
      positions = new Map();
      for (let i = 0; i < call.args.length; i++) {
        const arg = call.args[i]!;
        if (!positions.has(arg)) positions.set(arg, i);
      }
      callArgPositions.set(call, positions);
    }
    return positions.get(local) ?? -1;
  };
  for (const instrs of lists) {
    for (const producer of instrs) {
      if (producer.k !== "const") continue;
      if (plan.skipInstr.has(producer) || plan.deferSet.has(producer)) continue;
      const dst = producer.dst;
      const local = fn.locals[dst];
      // A v128 constant has no scalar bytes to inline (vectors are built by
      // splats and window ops, never by this shape) — leave it to the plain
      // const emission like every other kind.
      if (local === undefined || local.heap || !local.isTemp || local.wasm === "none" || local.wasm === "v128") continue;
      if (isGroup(dst)) continue;
      if ((reads[dst] ?? 0) !== 1 || (writes[dst] ?? 0) !== 1) continue;
      // A step-site spill row keeps its const: the inlined bytes emit at the
      // reader's operand position and the const's own row never stores, so
      // the site's spill at the park would read a row nobody wrote (the
      // folded-constant shape's survivor — the panel rendering 0 where the
      // program computes with the constant).
      if (namedRows.has(dst)) continue;
      // The lookup answers the scan's old `find` exactly: a `const` reads no
      // operand, so the producer itself can never be the match, and the
      // index keeps the first reading instruction in list order.
      const reader = firstReaderOf(instrs, dst);
      if (reader === undefined) continue;
      if (plan.skipInstr.has(reader) || plan.deferSet.has(reader)) continue;
      if (isSaturatedNarrowCast(reader)) continue;
      const inline = plan.elementInline.get(reader);
      if (inline?.checked === true || inline?.shape.kind === "push") continue;
      // Position `second` means the reader's rhs/value operand; every other
      // readable position maps to `first`. `false` below marks a refused
      // shape; the switch falls through to `continue`.
      let second = false;
      let ok = false;
      switch (reader.k) {
        case "binop":
          ok =
            !isGroup(reader.dst) &&
            !isGroup(reader.lhs) &&
            !isGroup(reader.rhs) &&
            wasmOfHas(reader.dst) &&
            wasmOfHas(reader.lhs) &&
            wasmOfHas(reader.rhs);
          if (ok) second = reader.rhs === dst;
          break;
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
        case "simdSplat":
        case "simdExtractLane":
          ok = !isGroup(reader.dst) && !isGroup(reader.src) && wasmOfHas(reader.dst) && wasmOfHas(reader.src);
          break;
        case "simdReplaceLane":
          ok =
            !isGroup(reader.dst) &&
            !isGroup(reader.src) &&
            !isGroup(reader.value) &&
            wasmOfHas(reader.dst) &&
            wasmOfHas(reader.src) &&
            wasmOfHas(reader.value);
          if (ok) second = reader.value === dst;
          break;
        case "loadLocal":
        case "storeLocal":
          ok = !isGroup(reader.dst) && !isGroup(reader.src) && wasmOfHas(reader.dst) && wasmOfHas(reader.src);
          break;
        case "declareLocal":
          ok = reader.init !== undefined && !isGroup(reader.local) && !isGroup(reader.init) && wasmOfHas(reader.local) && wasmOfHas(reader.init);
          break;
        case "return":
          ok = reader.src !== undefined && !isGroup(reader.src) && wasmOfHas(reader.src);
          break;
        case "call": {
          const argAt = argPositionOf(reader, dst);
          if (argAt < 0 || reader.argConv?.[argAt] !== undefined || isGroup(dst) || !wasmOfHas(dst)) break;
          // A checked element site reads its receiver and index through the
          // bounds check first; a push reads its value in two branches —
          // both keep every operand in its slot. A flag-1 (byte) set
          // computes the address twice and would read an unset index slot;
          // a strength-reduced site reads no index operand at all.
          if (inline?.shape.kind === "set" && inline.flag === 1 && argAt === 1) break;
          if (inline?.addrLocal !== undefined && argAt === 1) break;
          ok = true;
          break;
        }
        default:
          ok = false;
      }
      if (!ok) continue;
      if (reader.k === "binop" && (isPlainIntegerDivision(reader) || isOverflowCheckedBinop(reader))) continue;
      let entries = plan.constUse.get(reader);
      if (entries === undefined) {
        entries = [];
        plan.constUse.set(reader, entries);
      }
      entries.push({ local: dst, second, constInstr: producer });
      plan.skipInstr.add(producer);
    }
  }

  // Identity conversion pairs: `(a as i64) as i32` lowers as
  // `i64.extend_i32_s` + `i32.wrap_i64`, and every other widen-to-64-then-
  // read-32-bits-back chain spells the same shape (the wrap and the masks
  // the second convert appends read only the low 32 bits — which BOTH the
  // signed and the unsigned 64-bit extension preserved exactly). The pair
  // is therefore the second convert's own effect applied to the original
  // word: the extend is dead and the second convert re-emits as a plain
  // read of the original source, converted from the original type (the
  // switch's direct row). The claim refuses a pair either of whose halves
  // an earlier fold claimed — a const-at-use reader (the served bytes emit
  // at a position the fold removes), a deferred producer, a sign-fix
  // convert (its own pattern owns the shape) — and a source or destination
  // without a wasm slot or with a heap flag. The width sets are the module
  // constants above.
  for (const instrs of lists) {
    for (let i = 0; i + 1 < instrs.length; i++) {
      const c1 = instrs[i]!;
      if (c1.k !== "convert") continue;
      if (
        c1.from.kind !== "prim" ||
        !PAIR_WIDEN_FROM.has(c1.from.name) ||
        c1.to.kind !== "prim" ||
        (c1.to.name !== "i64" && c1.to.name !== "u64")
      ) {
        continue;
      }
      if (
        plan.skipInstr.has(c1) ||
        plan.deferSet.has(c1) ||
        plan.zeroExt.has(c1) ||
        (plan.constUse.get(c1)?.length ?? 0) > 0
      ) {
        continue;
      }
      if ((reads[c1.dst] ?? 0) !== 1 || (writes[c1.dst] ?? 0) !== 1) continue;
      const srcLocal = fn.locals[c1.src];
      if (srcLocal === undefined || srcLocal.heap || srcLocal.wasm === "none" || isGroup(c1.src)) continue;
      if (!wasmOfHas(c1.src)) continue;
      // The widened value must still sit in the source's slot: a producer
      // the ride folded away left it stale, and a deferred store anywhere
      // in the walk window would rewrite it under the re-emitted read.
      const srcProd = producerOf.get(c1.src);
      if (srcProd !== undefined && (plan.deferSet.has(srcProd) || plan.skipInstr.has(srcProd))) continue;
      // The walk to the narrow-back convert: the widened temp rides through
      // write-once carrier copies — the `declareLocal init` of the idiom's
      // own `let`, then the loadLocal copies the operand evaluation spells —
      // each written once and read only by the next link, with stack-neutral
      // const/copy instrs around them. Anything touching the source or the
      // carried local otherwise refuses: a rewrite of the source slot would
      // answer the re-emitted read with the wrong word.
      const x = c1.src;
      let c = c1.dst;
      const carriers: IrInstr[] = [];
      let k = i + 1;
      for (; k < instrs.length && k <= i + 6; k++) {
        const mid = instrs[k]!;
        if (mid.k === "convert") break;
        if (mid.k === "declareLocal" && mid.init === c && mid.local !== x && (reads[mid.local] ?? 0) === 1) {
          carriers.push(mid);
          c = mid.local;
          continue;
        }
        if (
          mid.k === "loadLocal" &&
          mid.src === c &&
          mid.dst !== x &&
          (reads[mid.dst] ?? 0) === 1 &&
          (writes[mid.dst] ?? 0) === 1
        ) {
          carriers.push(mid);
          c = mid.dst;
          continue;
        }
        if (mid.k !== "const" && mid.k !== "loadLocal") break;
        if (instrReadsLocal(mid, x) || instrReadsLocal(mid, c) || writesLocal(mid, x) || writesLocal(mid, c)) break;
      }
      const c2 = instrs[k];
      if (
        c2 === undefined ||
        c2.k !== "convert" ||
        c2.src !== c ||
        (reads[c] ?? 0) !== 1 ||
        c2.from.kind !== "prim" ||
        c2.from.name !== c1.to.name ||
        c2.to.kind !== "prim" ||
        !PAIR_NARROW_TO.has(c2.to.name)
      ) {
        continue;
      }
      if (plan.skipInstr.has(c2) || plan.deferSet.has(c2) || plan.pairFold.has(c2)) continue;
      const dstLocal = fn.locals[c2.dst];
      if (
        dstLocal === undefined ||
        dstLocal.heap ||
        dstLocal.wasm === "none" ||
        isGroup(c2.dst) ||
        !wasmOfHas(c2.dst)
      ) {
        continue;
      }
      // The claim silences the widen AND every carrier copy: the widened
      // slot is never set, so any link left running would copy it onward.
      // Each link's single reader is the next link (the hop laws) and the
      // last one's is the fold's own consumer, whose push the emit case
      // replaces — nothing reads the unset slots. A step-site spill row
      // keeps its producer: a silenced row reads stale at the park.
      if (namedRows.has(c1.dst) || carriers.some((mid) => namedRows.has(producerDst(mid)!))) continue;
      plan.skipInstr.add(c1);
      for (const carrier of carriers) plan.skipInstr.add(carrier);
      plan.pairFold.set(c2, { src: x, from: c1.from.name });
    }
  }

  // Set/setBytes value reposition: the store's value operand is the tip of a
  // straight-line single-use value chain (luma's `state * c + c2` ->
  // `state >> 16 & 255` -> byte-cast chain, fir's f32 tap chain) whose every
  // member is a write-once, read-once temp produced by a pure one-push op.
  // The whole chain is repositioned INTO the store expansion: each member is
  // skipped at its own position (`skipInstr`) with its result kept off any
  // local (`deferSet`), and the expansion re-emits the chain, head first, at
  // the value operand position AFTER the address push — the store pops
  // [address, value] with the value on top, which is exactly where the
  // chain's tip lands, so no observable op is reordered (the chain still
  // runs entirely before the store; the address arithmetic it now crosses
  // is plain loads of live memory — no stores, no traps). Links connect
  // through the same ride discipline the pair fold uses: the link's
  // first-read push is suppressed (`skipGet`) and the previous member's
  // deferred result is the operand-stack item its op pops. This is the
  // non-const sibling of the const-at-use scan above at the value operand —
  // the pair fold cannot reach the shape (the store's first-read position
  // is the index, and a call consumer takes no second fold). The walk
  // window is the pair walk's transparency, WIDENED (the perf11 lane):
  // between chain members may sit — besides stack-neutral consts and local
  // copies and never-emitting instructions earlier folds skipped — (a) an
  // unclaimed pure one-push op whose own `local.set` still runs
  // (stack-neutral by construction: the sibling channels' LCG chains in the
  // group clones, whose results their OWN stores' chains claim further
  // down), and (b) an unchecked set/setBytes store (its expansion is
  // self-contained: [address, value-chains, store], popping exactly its own
  // operands, never trapping), which the chain passes UNDER. Both keep the
  // LIFO law by construction: a claimed chain re-emits entirely inside its
  // own store's expansion, so no operand-stack item is ever live across a
  // store boundary — the deferred values of channels further down are
  // pushed and popped wholly inside their own expansions. A local copy
  // whose source slot a deferred producer left stale breaks the walk (the
  // copy would propagate garbage), as does any other instruction kind:
  // branches, checked sites, divisions, push sites. Refusals, by law: a
  // checked site keeps the blanket "no folded operands" rule (its bounds
  // check reads the index slot ahead of the pushes — the same shape the
  // pair fold refuses for plain divisions, which stay refused here too:
  // their fault checks read operand slots and would see the chain's un-set
  // ride slot); a flag-1 (heap element) set interleaves the runtime drop
  // call; a float->byte cast saturates through dst scratch and cannot
  // defer; a member with a second reader — luma's LAST channel keeps its
  // set/get round-trip because the loop tail's `state` write-back reads its
  // temp — a claim from an earlier fold, a group/heap/v128 local, or a link
  // whose chain operand is not its first read ends the chain; and the
  // head's own operands must hold their slots — the pair walk below is
  // barred from folding into any never-emitting consumer, so nothing it
  // defers can cross the re-emitted chain.
  // The ride scan's per-candidate predicates, at function scope: the scan
  // runs per instruction of every list, and the closures it consults read
  // only planFunc-level state — a birth per candidate is pure allocator
  // churn on that walk.
  // `memberPushes` — a member's case must run and push exactly its value.
  // Chain links read the previous member through pushOperand (the ride);
  // heads may also open with a field/tag read of a held slot.
  const memberPushes = (instr: IrInstr): boolean => {
    switch (instr.k) {
      case "binop":
        return wasmOfHas(instr.lhs) && wasmOfHas(instr.rhs);
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        return wasmOfHas(instr.src);
      case "enumTag":
      case "loadField":
      case "loadPayload":
        return wasmOfHas(instr.local);
      default:
        return false;
    }
  };
  // An operand holds when nobody claimed its producer — except an
  // operand the const-at-use scan serves at this member's own operand
  // position (its bytes re-emit there, the slot never matters).
  const holdsRide = (member: IrInstr, local: number): boolean => {
    const prod = producerOf.get(local);
    if (prod === undefined || (!plan.skipInstr.has(prod) && !plan.deferSet.has(prod))) return true;
    const served = plan.constUse.get(member);
    return served !== undefined && served.some((e) => e.local === local);
  };
  // One head instr's read set — `binop`'s two operands, the unop/convert
  // family's single source, the tag/field/payload family's local — every
  // read must ride. The array-building formulation (`headReads(x).every(...)`
  // and `headReads(x).filter((l) => l !== tip).every(...)`) walks the same
  // predicate in the same operand order; `skip` stands for the filtered-out
  // ride tip (-1 = no skip; local indices are never negative). A head reads
  // at most two locals, so an array per call would be one or two slots of
  // allocator churn per candidate per window step.
  const headReadsHold = (instr: IrInstr, skip: number): boolean => {
    switch (instr.k) {
      case "binop":
        if (instr.lhs !== skip && !holdsRide(instr, instr.lhs)) return false;
        if (instr.rhs !== skip && !holdsRide(instr, instr.rhs)) return false;
        return true;
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        return instr.src === skip || holdsRide(instr, instr.src);
      case "enumTag":
      case "loadField":
      case "loadPayload":
        return instr.local === skip || holdsRide(instr, instr.local);
      default:
        return true;
    }
  };
  for (const instrs of lists) {
    for (let i = 0; i < instrs.length; i++) {
      const head = instrs[i]!;
      if (plan.skipInstr.has(head) || plan.deferSet.has(head)) continue;
      const headDst = producerDst(head);
      if (headDst === undefined) continue;
      const headLocal = fn.locals[headDst];
      if (headLocal === undefined || headLocal.heap || !headLocal.isTemp || headLocal.wasm === "none" || headLocal.wasm === "v128") continue;
      if (isGroup(headDst)) continue;
      if ((reads[headDst] ?? 0) !== 1 || (writes[headDst] ?? 0) !== 1) continue;
      if (isSaturatedNarrowCast(head)) continue;
      if (isPlainIntegerDivision(head)) continue;
      if (!memberPushes(head)) continue;
      if (!headReadsHold(head, -1)) continue;
      // Walk the chain forward to the consuming store. `tip` is the local
      // the next member (or the store) reads; every member writes it once
      // and is read once.
      // The claimed chain is born only when the first link attaches — most
      // candidates walk to no store, and the `[head]` birth per candidate
      // was pure allocator churn. A store claimed with zero links uses the
      // head-only form.
      let chain: IrInstr[] | null = null;
      let tip = headDst;
      let last = i;
      let store: Extract<IrInstr, { k: "call" }> | undefined;
      for (let j = last + 1; j < instrs.length && (chain === null || chain.length < 6); ) {
        // Stack-neutral mids (and never-emitting instructions) are
        // transparent within the walk's window; so are whole pure one-push
        // sibling segments and unchecked element stores (see the scan
        // header — nothing stays live across a store, so the LIFO law
        // holds by construction).
        let next = -1;
        for (; j < instrs.length && j <= last + 32; j++) {
          const mid = instrs[j]!;
          if (mid.k === "const" || mid.k === "loadLocal") {
            if (producerDst(mid) === tip) break;
            if (mid.k === "loadLocal") {
              if (mid.src === tip || mid.dst === tip) break;
              // A copy whose source slot a deferred producer left stale
              // would propagate garbage — the walk stops there.
              const srcProd = producerOf.get(mid.src);
              if (
                srcProd !== undefined &&
                (plan.deferSet.has(srcProd) || plan.skipInstr.has(srcProd)) &&
                !(plan.skipGet.get(mid) ?? NO_SKIP_GET).some((e) => e.local === mid.src) &&
                !(plan.constUse.get(mid) ?? NO_CONST_USE).some((e) => e.local === mid.src)
              ) {
                break;
              }
            }
            continue;
          }
          if (plan.skipInstr.has(mid)) continue;
          if (instrReadsLocal(mid, tip)) {
            next = j;
            break;
          }
          // An unclaimed pure one-push op whose own `local.set` runs:
          // stack-neutral (pushes one value, the set pops it), so the
          // chain's ride passes under it — the sibling channels' LCG
          // chains in the group clones.
          if (
            !plan.deferSet.has(mid) &&
            !isSaturatedNarrowCast(mid) &&
            !isPlainIntegerDivision(mid) &&
            memberPushes(mid) &&
            headReadsHold(mid, -1)
          ) {
            continue;
          }
          // An unchecked set/setBytes store: its expansion is
          // self-contained ([address, value, store] — popping exactly its
          // own operands, never trapping, flag paths closed), so the
          // chain passes under it; the store's own chain, if any, rides
          // wholly inside.
          if (mid.k === "call") {
            const midInline = plan.elementInline.get(mid);
            if (
              midInline !== undefined &&
              (midInline.shape.kind === "set" || midInline.shape.kind === "setBytes") &&
              !midInline.checked &&
              !(midInline.shape.kind === "set" && midInline.flag === 1)
            ) {
              continue;
            }
          }
          break;
        }
        if (next < 0) break;
        const member = instrs[next]!;
        if (member.k !== "call") {
          // A chain link: pure one-push, first-read is exactly the ride
          // position, unclaimed, single-use, its own other operands held.
          const linkDst = producerDst(member);
          if (linkDst === undefined) break;
          const linkLocal = fn.locals[linkDst];
          if (linkLocal === undefined || linkLocal.heap || !linkLocal.isTemp || linkLocal.wasm === "none" || linkLocal.wasm === "v128") break;
          if (isGroup(linkDst)) break;
          if ((reads[linkDst] ?? 0) !== 1 || (writes[linkDst] ?? 0) !== 1) break;
          if (isSaturatedNarrowCast(member)) break;
          if (isPlainIntegerDivision(member)) break;
          if (plan.skipInstr.has(member) || plan.deferSet.has(member)) break;
          if (!memberPushes(member)) break;
          if (consumerFirstRead(member, plan.elementInline) !== tip) break;
          if (!headReadsHold(member, tip)) break;
          if (chain === null) chain = [head, member];
          else chain.push(member);
          tip = linkDst;
          last = next;
          j = next + 1;
          continue;
        }
        // The reader is a call: claim the chain only for a qualifying
        // store whose value operand is the tip.
        const inline = plan.elementInline.get(member);
        if (
          inline !== undefined &&
          !plan.rideValue.has(member) &&
          (inline.shape.kind === "set" || inline.shape.kind === "setBytes") &&
          !inline.checked &&
          !(inline.shape.kind === "set" && inline.flag === 1) &&
          member.args[2] === tip
        ) {
          store = member;
        }
        break;
      }
      if (store === undefined) continue;
      const claimed = chain ?? [head];
      // A step-site spill row keeps its producer: the repositioned chain's
      // members never write their rows at their own positions, and a site
      // whose snapshot names one would spill a row nobody wrote.
      if (claimed.some((member) => namedRows.has(producerDst(member)!))) continue;
      for (let m = 0; m < claimed.length; m++) {
        const member = claimed[m]!;
        plan.skipInstr.add(member);
        plan.deferSet.add(member);
        if (m > 0) {
          const prevDst = producerDst(claimed[m - 1]!)!;
          let pairs = plan.skipGet.get(member);
          if (pairs === undefined) {
            pairs = [];
            plan.skipGet.set(member, pairs);
          }
          pairs.push({ producer: member, local: prevDst, second: false });
        }
      }
      plan.rideValue.set(store, claimed);
    }
  }

  // Local-cleanup pairs: a once-written temporary producer, its only reader
  // as the consumer, in one list, with only pure stack-neutral instructions
  // (constants and local copies) in between. The skipped `local.set` leaves
  // the value on the operand stack; every intervening instruction is
  // stack-neutral, so the value still sits in the consumer's operand frame
  // when the consumer runs. A first-operand fold keeps the operand order
  // exact for every op. A second-operand fold is allowed when the consumer
  // binop is commutative: the deferred value pops as the left-hand side, and
  // the swap is bit-identical (for floats it can permute NaN payloads, which
  // the spec leaves unspecified). Several deferred values accumulate in the
  // frame in production order and map onto the consumer's skipped gets by pop
  // order, which is exactly the operand order for a commutative op.
  const deferredLocals = new Set<number>();
  // The pair scan's per-candidate predicates, at function scope (the same
  // law as the ride scan's hoist above: the closures read only
  // planFunc-level state, so a birth per candidate is pure allocator churn).
  // The producer's case must run, or nothing lands on the stack for the
  // consumer to read.
  const producerEmits = (producer: IrInstr): boolean => {
    switch (producer.k) {
      case "loadLocal":
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        return wasmOfHas(producer.src);
      case "binop":
        return wasmOfHas(producer.lhs) && wasmOfHas(producer.rhs);
      case "enumTag":
      case "loadField":
      case "loadPayload":
        return wasmOfHas(producer.local);
      case "concatN":
        return producer.pieces.every((p) => wasmOfHas(p));
      default:
        return true;
    }
  };
  // A CHAIN LINK: a producing instruction between the primary producer and
  // the consumer that folds into the SAME consumer. Its value pushes onto
  // the frame after the primary's (production order), so the consumer's
  // operand pops see [primary, link1, ...] deepest-first. Only simple
  // single-push producers qualify — no pending folds of their own (their
  // frame position is already accounted here), no shapes whose expansion
  // pushes more than the result.
  const isLink = (mid: IrInstr): boolean => {
    const ldst = producerDst(mid);
    if (ldst === undefined) return false;
    if (plan.deferSet.has(mid) || plan.skipInstr.has(mid)) return false;
    const llocal = fn.locals[ldst];
    if (llocal === undefined || llocal.heap || !llocal.isTemp || llocal.wasm === "none") return false;
    if (isGroup(ldst)) return false;
    if ((reads[ldst] ?? 0) !== 1 || (writes[ldst] ?? 0) !== 1) return false;
    // A step-site spill row keeps its set: the link's deferred set would
    // leave the row unwritten at the park (see namedRows).
    if (namedRows.has(ldst)) return false;
    if (isSaturatedNarrowCast(mid)) return false;
    if (mid.k === "binop" || mid.k === "unop" || mid.k === "convert" || mid.k === "reinterpret" || mid.k === "convertInt" || mid.k === "enumTag" || mid.k === "loadField" || mid.k === "loadPayload") {
      return true;
    }
    if (mid.k === "call") {
      const linl = plan.elementInline.get(mid);
      if (linl === undefined || linl.shape.kind !== "get" || linl.checked || linl.dup) return false;
      return !plan.skipGet.has(mid);
    }
    return false;
  };
  for (const instrs of lists) {
    for (let i = 0; i < instrs.length; i++) {
      const producer = instrs[i]!;
      // A producer already claimed by an earlier chain's walk keeps its one
      // pairing; re-walking it would double-book its slot. An instruction the
      // const-at-use scan removed never emits, so it can never defer either.
      if (plan.deferSet.has(producer) || plan.skipInstr.has(producer)) continue;
      const dst = producerDst(producer);
      if (dst === undefined) continue;
      const local = fn.locals[dst]!;
      if (local.heap || !local.isTemp || local.wasm === "none") continue;
      if (isGroup(dst)) continue; // a group value never rides the operand stack as one unit
      if ((reads[dst] ?? 0) !== 1 || (writes[dst] ?? 0) !== 1) continue;
      // A step-site spill row keeps its set: the deferred set would leave
      // the row unwritten, and the site's spill at the park reads the row
      // (the class-B lag: the assignment's value rode past the park on the
      // operand stack while the shadow slot kept the previous statement's).
      if (namedRows.has(dst)) continue;
      if (isSaturatedNarrowCast(producer)) continue;
      if (!producerEmits(producer)) continue;
      // A word-slot get whose dup branch re-reads dst keeps its set.
      const inline = plan.elementInline.get(producer);
      if (inline !== undefined && inline.shape.kind === "get" && inline.dup) continue;
      // Walk forward over pure stack-neutral instructions (and chain links)
      // to the reader.
      // The walk admits at most one link, so a scalar stands where the
      // per-candidate array was (same answers, no birth).
      let link: IrInstr | undefined = undefined;
      let j = i + 1;
      for (; j < instrs.length && j <= i + 3; j++) {
        const mid = instrs[j]!;
        if (mid.k === "const" || mid.k === "loadLocal") {
          if (producerDst(mid) === dst) break;
          if (mid.k === "loadLocal" && (mid.src === dst || deferredLocals.has(mid.src))) break;
          continue;
        }
        // A byte-free statement marker (the source-map build's `smStmt`
        // stamp, no step hook) is as stack-neutral as the consts above: the
        // emitted bytes stay adjacent, so the ride's window crosses it.
        if (emitsNoBytes(mid)) continue;
        // An instruction that READS dst is the natural consumer: stop here
        // (a link must not consume the value it was supposed to carry past).
        if (instrReadsLocal(mid, dst)) break;
        if (link === undefined && isLink(mid)) {
          link = mid;
          continue;
        }
        break;
      }
      if (j >= instrs.length) continue;
      const consumer = instrs[j]!;
      // A never-emitting consumer (this plan's repositioned value chains,
      // or a cast the store-through rule skipped) takes no folded pair: the
      // suppression would key an instruction that never runs, and the
      // deferred producer would ride under nothing. Re-emitted chains read
      // their non-ride operands from held slots, so nothing may defer them.
      if (plan.skipInstr.has(consumer) || plan.deferSet.has(consumer)) continue;
      // A checked element access reads its index and receiver through the
      // bounds check first, via local.get; a folded operand would sit on the
      // operand stack below the check while its local was never set, so the
      // check (and the address math) would read an unset slot. Checked access
      // sites never take folded operands; unchecked ones fold exactly as
      // before. A push site reads its receiver and value through its own
      // branchy expansion many times — both operands must stay in their
      // slots.
      if (
        plan.elementInline.get(consumer)?.checked === true ||
        plan.elementInline.get(consumer)?.shape.kind === "push"
      ) {
        continue;
      }
      // A strength-reduced unchecked site reads no index operand at all (its
      // address register replaced the arithmetic): a folded index producer's
      // value would sit unconsumed on the operand stack. Its index never folds.
      if (
        consumer.k === "call" &&
        plan.elementInline.get(consumer)?.addrLocal !== undefined &&
        dst === consumer.args[1]
      ) {
        continue;
      }
      // A plain division's fault checks read both operand locals the same
      // way, ahead of the pushes: a folded operand would leave its local
      // unset under the check. Div/rem binops never take folded operands.
      // A debug build's overflow-checked `+`/`-`/`*` reads both operands AND
      // the result slot after the op — the same law; it never takes folded
      // operands either (in release the predicate is constant false, so this
      // changes nothing there).
      if (isPlainIntegerDivision(consumer)) continue;
      if (isOverflowCheckedBinop(consumer)) continue;
      // The consumer's case must run and touch only locals with wasm slots,
      // or the skipped push would leave the value unconsumed. (Function
      // scope: the closure reads only planFunc-level state plus its two
      // arguments, so a birth per candidate is pure allocator churn.)
      const consumerEmits = (consumer: IrInstr, foldArg: number): boolean => {
        // A group-typed operand never folds: the consumer's emission for
        // groups is its own N-pair expansion, which consults no skipGet
        // bookkeeping.
        switch (consumer.k) {
          case "binop":
            return !isGroup(consumer.dst) && !isGroup(consumer.lhs) && !isGroup(consumer.rhs) && wasmOfHas(consumer.dst) && wasmOfHas(consumer.lhs) && wasmOfHas(consumer.rhs);
          case "unop":
          case "storeLocal":
          case "loadLocal":
          case "convert":
          case "reinterpret":
          case "convertInt":
            return !isGroup(consumer.dst) && !isGroup(consumer.src) && wasmOfHas(consumer.dst) && wasmOfHas(consumer.src);
          case "declareLocal":
            return !isGroup(consumer.local) && !isGroup(consumer.init ?? -1) && wasmOfHas(consumer.local) && wasmOfHas(consumer.init ?? -1);
          case "return":
            return !isGroup(consumer.src ?? -1) && wasmOfHas(consumer.src ?? -1);
          case "call": {
            if (wasmOf[foldArg] === undefined) return false;
            if (isGroup(foldArg)) return false;
            const inline = plan.elementInline.get(consumer);
            if (inline !== undefined && inline.shape.kind === "set" && inline.flag === 1) {
              // The expansion computes the address twice; the second read
              // needs the local set.
              return false;
            }
            return true;
          }
          default:
            return false;
        }
      };
      const addPair = (producer: IrInstr, dst: number, consumer: IrInstr, second: boolean): void => {
        plan.deferSet.add(producer);
        deferredLocals.add(dst);
        let pairs = plan.skipGet.get(consumer);
        if (pairs === undefined) {
          pairs = [];
          plan.skipGet.set(consumer, pairs);
        }
        pairs.push({ producer, local: dst, second });
      };
      // Chain fold: the primary AND one link both feed this binop. The frame
      // holds [primary, link] deepest-first, so the op pops the link's value
      // in the rhs position and the primary's in the lhs position. Exact when
      // that matches the IR operand order; otherwise a commutative op accepts
      // the swap (bit-identical modulo NaN payload permutation, the same law
      // the single-pair second fold uses). Anything else keeps the plain
      // spelling: the link's own `local.set` empties the frame before the
      // consumer runs, so the primary cannot fold past it alone.
      if (link !== undefined) {
        if (
          consumer.k === "binop" &&
          consumerEmits(consumer, consumer.lhs) &&
          consumerEmits(consumer, consumer.rhs)
        ) {
          const a = dst;
          const b = producerDst(link)!;
          const exact = a === consumer.lhs && b === consumer.rhs;
          const swapped = a === consumer.rhs && b === consumer.lhs;
          if (exact || (swapped && isCommutativeBinop(consumer.op))) {
            plan.deferSet.add(producer);
            plan.deferSet.add(link);
            deferredLocals.add(a);
            deferredLocals.add(b);
            let pairs = plan.skipGet.get(consumer);
            if (pairs === undefined) {
              pairs = [];
              plan.skipGet.set(consumer, pairs);
            }
            // `first` skips the lhs get, `second` the rhs get: in the swapped
            // order the lhs slot holds the rhs value and the op is
            // commutative, so only the slot BOOKKEEPING maps position-exact.
            pairs.push({ producer, local: exact ? a : b, second: false });
            pairs.push({ producer: link, local: exact ? b : a, second: true });
            continue;
          }
        }
        // The chain refused: no fold for the primary here (the link stands
        // between it and the consumer as an emitting instruction).
        continue;
      }
      const first = consumerFirstRead(consumer, plan.elementInline);
      if (first === dst && consumerEmits(consumer, consumer.k === "call" ? consumer.args[0]! : dst)) {
        addPair(producer, dst, consumer, false);
        continue;
      }
      // Second operand of a commutative binop: the swap is bit-identical.
      if (
        consumer.k === "binop" &&
        isCommutativeBinop(consumer.op) &&
        consumer.rhs === dst &&
        consumerEmits(consumer, consumer.rhs)
      ) {
        addPair(producer, dst, consumer, true);
      }
    }
  }

  // The heap-flag arguments of inlined sites are constants the expansion
  // never reads: drop the dead `const`/`local.set` pair entirely.
  for (const instrs of lists) {
    for (const instr of instrs) {
      if (instr.k !== "call") continue;
      const inline = plan.elementInline.get(instr);
      if (inline === undefined) continue;
      const flagAt = inline.shape.kind === "get" ? 2 : inline.shape.kind === "set" ? 3 : -1;
      if (flagAt < 0) continue;
      const flagLocal = instr.args[flagAt];
      // The flag temp is fresh per call site, so its only read is the call
      // being replaced.
      if (flagLocal === undefined || (reads[flagLocal] ?? 0) !== 1) continue;
      for (const mid of instrs) {
        if (mid.k === "const" && mid.dst === flagLocal) {
          // A step-site spill row keeps its const (the row the site's
          // snapshot names for a binding read at the park).
          if (!namedRows.has(mid.dst)) plan.skipInstr.add(mid);
          break;
        }
      }
    }
  }

  // While-condition folds: a `while` whose condition local is produced by the
  // LAST instruction of `condInstrs` (and read nowhere else) loses both the
  // producer's trailing `local.set` and the branch's `local.get` — the value
  // rides the operand stack into the `i32.eqz`. Every loop iteration
  // re-emits `condInstrs`, so the frame shape is identical on the back edge.
  for (const instrs of lists) {
    for (const instr of instrs) {
      if (instr.k !== "while") continue;
      const loop = instr;
      const condInstrs = loop.condInstrs;
      if (condInstrs.length === 0) continue;
      const producer = condInstrs[condInstrs.length - 1]!;
      if (producerDst(producer) !== loop.cond) continue;
      if ((writes[loop.cond] ?? 0) !== 1 || (reads[loop.cond] ?? 0) !== 1) continue;
      if (isSaturatedNarrowCast(producer)) continue;
      if (plan.deferSet.has(producer) || plan.skipInstr.has(producer)) continue;
      // A word-slot get whose dup branch re-reads dst keeps its set.
      const inline = plan.elementInline.get(producer);
      if (inline !== undefined && inline.shape.kind === "get" && inline.dup) continue;
      // The producer's case must run and push exactly its value.
      let emits = true;
      switch (producer.k) {
        case "loadLocal":
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
          emits = wasmOfHas(producer.src);
          break;
        case "binop":
          emits = wasmOfHas(producer.lhs) && wasmOfHas(producer.rhs);
          break;
        case "enumTag":
        case "loadField":
        case "loadPayload":
          emits = wasmOfHas(producer.local);
          break;
        case "concatN":
          emits = producer.pieces.every((p) => wasmOfHas(p));
          break;
        default:
          emits = true;
      }
      if (!emits) continue;
      // A step-site spill row keeps its set (the row the site's snapshot
      // names must hold its value at the park).
      if (namedRows.has(loop.cond)) continue;
      plan.condFold.add(loop);
      plan.deferSet.add(producer);
      // The inverted comparison: `br_if` consumes the negated compare
      // directly and the `i32.eqz` disappears. Only single comparisons
      // invert (an `and`/`or` of conditions does not negate into one
      // instruction), and floats only ever invert equality (see
      // isInvertibleComparison).
      if (
        producer.k === "binop" &&
        producer.mask === undefined &&
        isInvertibleComparison(producer.op, producer.wasm)
      ) {
        plan.invertCmp.add(producer);
      }
    }
  }

  // The temp-IR diet's straight-line shapes: a producer whose sole
  // read is the ADJACENT next instruction's condition, store source or
  // return source loses its trailing `local.set`, and the consumer loses its
  // `local.get` — the producer's bytes push and the consumer pops, the same
  // stack ride the while-condition fold above spells (a `local.tee`-shaped
  // pair gone entirely: the value never round-trips through the temp's
  // slot). The branch shapes were the diet's target: an `if` after its
  // condition producer emitted `local.set T; local.get T; if` — the adjacenct
  // 73-against-ten shape the item's probe counted. The laws are the while
  // fold's: one write, one read, the value on the stack exactly between the
  // two instructions, and every other fold's claim refused.
  for (const instrs of lists) {
    for (let i = 0; i + 1 < instrs.length; i++) {
      const consumer = instrs[i + 1]!;
      const operand =
        consumer.k === "if"
          ? consumer.cond
          : consumer.k === "storeLocal"
            ? consumer.src
            : consumer.k === "return"
              ? consumer.src
              : undefined;
      if (operand === undefined) continue;
      if ((reads[operand] ?? 0) !== 1 || (writes[operand] ?? 0) !== 1) continue;
      if (!wasmOfHas(operand)) continue;
      // This fold's own claim must be the operand's only suppressed read:
      // a const-at-use byte spill or a member-chain entry on the same
      // operand would push twice.
      if ((plan.constUse.get(consumer) ?? NO_CONST_USE).some((e) => e.local === operand)) continue;
      if ((plan.skipGet.get(consumer) ?? NO_SKIP_GET).some((e) => e.local === operand)) continue;
      if (consumer.k === "storeLocal" && plan.skipStore.has(consumer)) continue;
      if (plan.skipInstr.has(consumer)) continue;
      // The producer scan crosses the byte-free statement markers: a
      // source-map build stamps `smStmt` marker calls at the boundaries, and
      // without the step hook each emits NOTHING (the stamp is the whole
      // instruction) — the value is on the operand stack exactly between the
      // two EMITTED instructions, so byte adjacency survives the marker and
      // the ride folds the same shape the plain build rides. Any
      // byte-emitting instruction still ends the scan.
      let p = i;
      while (p >= 0 && emitsNoBytes(instrs[p]!)) p--;
      if (p < 0) continue;
      const producer = instrs[p]!;
      if (producerDst(producer) !== operand) continue;
      if (isSaturatedNarrowCast(producer)) continue;
      if (plan.deferSet.has(producer) || plan.skipInstr.has(producer) || plan.pairFold.has(producer)) continue;
      const inline = plan.elementInline.get(producer);
      if (inline !== undefined && inline.shape.kind === "get" && inline.dup) continue;
      // The producer's case must run and push exactly its value (the same
      // emission law the while fold checks: a producer whose case bails
      // would leave the consumer popping nothing).
      let emits = true;
      switch (producer.k) {
        case "loadLocal":
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
          emits = wasmOfHas(producer.src);
          break;
        case "binop":
          emits = wasmOfHas(producer.lhs) && wasmOfHas(producer.rhs);
          break;
        case "enumTag":
        case "loadField":
        case "loadPayload":
          emits = wasmOfHas(producer.local);
          break;
        case "concatN":
          emits = producer.pieces.every((p) => wasmOfHas(p));
          break;
        default:
          emits = true;
      }
      if (!emits) continue;
      // A step-site spill row keeps its set: the diet's deferred set leaves
      // the row unwritten, and the site's spill at the park reads the row.
      if (namedRows.has(operand)) continue;
      plan.deferSet.add(producer);
      const entries = plan.skipGet.get(consumer) ?? [];
      entries.push({ producer, local: operand, second: false });
      plan.skipGet.set(consumer, entries);
    }
  }

  // Sign-fix fold: the source idiom `b = x as i64; if x < 0 { b += 2^32 }`
  // spells the zero extension the long way — sext plus the conditional 2^32
  // add IS `i64.extend_i32_u`. Rewritten, the convert goes branchless and the
  // comparison, its zero constant and the whole `if` are not emitted; on
  // random data the branch flips every iteration, so the mispredictions it
  // cost dominate the loop it sits in. The rewrite deletes instructions and
  // never reorders one, so every value stays bit-identical (zext(x) =
  // sext(x) + (x < 0 ? 2^32 : 0) for every i32).
  for (const instrs of lists) {
    for (let i = 0; i < instrs.length; i++) {
      const conv = instrs[i]!;
      if (
        conv.k !== "convert" ||
        conv.from.kind !== "prim" ||
        conv.from.name !== "i32" ||
        conv.to.kind !== "prim" ||
        conv.to.name !== "i64"
      ) {
        continue;
      }
      // The walk to the comparison: the convert's result may ride through
      // write-once `declareLocal init` copies (the idiom's `let mut b64`
      // binding — written again by the idiom's own store, so the write count
      // is two and the chase is purely positional), with stack-neutral
      // const/copy instrs around it. Anything reading c before the if would
      // see the pre-fold value; anything touching x or c otherwise refuses.
      const x = conv.src;
      const orig = conv.dst;
      let c = conv.dst;
      let k = i + 1;
      for (; k < instrs.length && k <= i + 5; k++) {
        const mid = instrs[k]!;
        if (mid.k === "binop") break;
        if (mid.k === "declareLocal" && mid.init === c) {
          c = mid.local;
          continue;
        }
        // The legalized spelling's binding store: the carrier's init is a
        // plain `storeLocal dst:c2 src:c` (the copy the construction kept
        // where the lowerer spelled a declare-with-init). It bridges the
        // same way — the row becomes the idiom's binding either way.
        if (mid.k === "storeLocal" && mid.src === c) {
          c = mid.dst;
          continue;
        }
        if (mid.k !== "const" && mid.k !== "loadLocal") break;
        if (instrReadsLocal(mid, x) || instrReadsLocal(mid, c) || writesLocal(mid, x) || writesLocal(mid, c)) break;
      }
      const lt = instrs[k];
      if (
        lt === undefined ||
        lt.k !== "binop" ||
        lt.op !== "lt" ||
        lt.wasm !== "i32" ||
        lt.lhs !== x ||
        lt.mask !== undefined ||
        (writes[lt.rhs] ?? 0) !== 1 ||
        // The legalized spelling's GVN pools the zero constant across the
        // function (elided accesses' flag arguments ride the same row), so
        // the zero's own read-once law the lowerer's per-statement consts
        // implied cannot hold; the fold keeps such a row emitted (its other
        // readers need it) and skips it only when this comparison is its
        // only reader. The comparison's RESULT must be single-read either
        // way: the skipped if is its consumer, and a second reader would
        // dangle.
        (reads[lt.dst] ?? 0) !== 1
      ) {
        continue;
      }
      const zero = producerOf.get(lt.rhs);
      if (zero === undefined || zero.k !== "const" || zero.wasm !== "i32" || Number(zero.value) !== 0) continue;
      // The if: the comparison's only reader, and a then-branch of exactly
      // [const 2^32, add <c> + <2^32>, storeLocal B <- sum]. The else is
      // either empty (the lowerer's binding already holds the value — the
      // declare-with-init copy the chase followed) or exactly
      // [storeLocal B <- <c>] (the legalized spelling's carrier: the
      // construction dissolved the copy, so both arms store the binding
      // row and the fold redirects its single reader instead).
      const br = instrs[k + 1];
      const elseOk =
        br !== undefined &&
        br.k === "if" &&
        (br.else.length === 0 ||
          (br.else.length === 1 &&
            br.else[0]!.k === "storeLocal" &&
            (br.else[0]!.src === c || br.else[0]!.src === orig)));
      const a0 = elseOk && br.then.length === 3 ? br.then : undefined;
      if (a0 === undefined) continue;
      const addC = a0[0]!;
      const add = a0[1]!;
      const store = a0[2]!;
      if (
        addC.k !== "const" ||
        addC.wasm !== "i64" ||
        BigInt(addC.value) !== 4294967296n ||
        (writes[addC.dst] ?? 0) !== 1 ||
        (reads[addC.dst] ?? 0) !== 1 ||
        add.k !== "binop" ||
        add.op !== "add" ||
        add.wasm !== "i64" ||
        // The pre-arm value rides the conversion's own row in the legalized
        // spelling (the arms read the OLD value's row, not the binding's):
        // both rows hold the same value at the arm, so either is the idiom's.
        (add.lhs !== c && add.lhs !== orig && add.rhs !== c && add.rhs !== orig) ||
        (add.lhs !== addC.dst && add.rhs !== addC.dst) ||
        store.k !== "storeLocal" ||
        // The merge store's target is the binding row: the chase's `c` when
        // a copy instruction bridged (the lowerer's declare-with-init), or
        // the carrier row the arms store directly (the legalized spelling —
        // the redirect below ties its single reader to the convert).
        store.src !== add.dst
      ) {
        continue;
      }
      // A step-site spill row keeps the idiom whole: the fold stops writing
      // the binding row (both arms' stores fold away) and skips the
      // comparison's and the zero's rows — any of them named by a site's
      // snapshot would read stale at the park.
      if (namedRows.has(store.dst) || namedRows.has(lt.dst) || namedRows.has(zero.dst)) continue;
      plan.zeroExt.add(conv);
      if ((reads[lt.rhs] ?? 0) <= 1) plan.skipInstr.add(zero);
      plan.skipInstr.add(lt);
      plan.skipInstr.add(br!);
      if (store.dst !== c) {
        // The legalized spelling's binding: a plain carrier row both arms
        // store, with no copy instruction left to bridge the fold. The
        // binding must have exactly one reader — a binop operand — and the
        // convert's zero-extended value rides the operand stack into it
        // (the convert's own store folds away). Everything between the
        // convert and the reader is skipped by this same fold, so the ride
        // crosses no frame.
        const binding = store.dst;
        if ((reads[binding] ?? 0) !== 1) continue;
        let merge = -1;
        for (let j = k + 2; j < instrs.length; j++) {
          const mid = instrs[j]!;
          if (mid.k === "binop" && (mid.lhs === binding || mid.rhs === binding)) {
            merge = j;
            break;
          }
          if (instrReadsLocal(mid, binding) || writesLocal(mid, binding)) break;
        }
        if (merge < 0) continue;
        const consumer = instrs[merge]!;
        if (consumer.k !== "binop") continue;
        const second = consumer.rhs === binding;
        // The deferred convert leaves its own row unwritten (the value rides
        // into the consumer) — a site naming that row keeps the plain set.
        if (namedRows.has(orig)) continue;
        plan.deferSet.add(conv);
        let pairs = plan.skipGet.get(consumer);
        if (pairs === undefined) {
          pairs = [];
          plan.skipGet.set(consumer, pairs);
        }
        pairs.push({ producer: conv, local: binding, second });
      }
    }
  }

  // Whether the write-once producer chain of `local` can reach a read of
  // `acc` (the chain's operand check: a product reading the stale local
  // would compute a different sum). Opaque producers — calls, loads — are
  // span-checked directly or read values fixed before the span.
  const chainReads = (local: number, acc: number, depth: number): boolean => {
    if (local === acc) return true;
    if (depth > 6) return false;
    const prod = (writes[local] ?? 0) === 1 ? producerOf.get(local) : undefined;
    if (prod === undefined) return false;
    switch (prod.k) {
      case "loadLocal":
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        return chainReads(prod.src, acc, depth + 1);
      case "storeLocal":
        return chainReads(prod.src, acc, depth + 1);
      case "declareLocal":
        return prod.init !== undefined && chainReads(prod.init, acc, depth + 1);
      case "binop":
        return chainReads(prod.lhs, acc, depth + 1) || chainReads(prod.rhs, acc, depth + 1);
      default:
        return false;
    }
  };

  // Accumulator-chain fusion: a run of `acc = acc + p` (the accumulator is a
  // plain multi-write scalar, each sum's temp written once and read only by
  // the next run's add — the unrolled tap-loop shape) keeps the running
  // value on the operand stack. The head's `local.get acc` and the tail's
  // `local.set acc` are today's emission; the intermediate set/get pairs in
  // between are deleted: every skipped store's producer add is already in
  // `deferSet` (its value rides) and the next add's acc-side read is
  // suppressed through a producer-less skipGet pair. The operand-order law:
  // the fused value is the frame's deepest operand, so it pops as the add's
  // lhs — exact for `acc op p` spellings of any op, and for `p op acc` when
  // the op is commutative (the swap law the existing folds use). Between two
  // members nothing may read or write acc — the local is stale while its
  // fresh value rides the stack — and no control flow may open a frame.
  //
  // Two unsound shapes are on record and their laws govern this scan:
  // (a) INTERLEAVED accumulators (`n += 1; sum += c` unrolled) park deferred
  //     stack values on top of each other — the second chain's producer-less
  //     pop would grab the first chain's (or a third chain's) parked value,
  //     because the operand stack is LIFO across chains. The span between a
  //     skipped store and its consumer may therefore only park values
  //     folded into that consumer: every deferred instruction inside the
  //     span must reach the next member through its single-reader chain
  //     (the feeder chain of the member's other operand), and every plain
  //     instruction inside the span must be emission-neutral and consume no
  //     parked value at all.
  // (b) INTER-ACCUMULATOR transfer (`a = a + x; s = s + a`) matches the
  //     next-member shape through the commutative rhs, but its tail store
  //     writes the OTHER accumulator — the head accumulator is never written
  //     back and every later read of it sees a stale value. The run's last
  //     kept store must write the same accumulator the head store writes.
  // Discovery is purely structural; the span laws read the FINAL candidate
  // set (a later step can skip a store inside an earlier step's span), so
  // the validation runs to a fixpoint: a step whose span breaks under the
  // current set is dropped (its store emits again, its producer-less pair
  // is removed) and the remaining steps re-validate. Steps are
  // independently sound — dropping one leaves the others' stack discipline
  // intact (the dropped step's store pops its own producer's ride again).
  type AccStep = { instrs: IrInstr[]; store: IrInstr; bin: IrInstr; nextBin: IrInstr; tail: IrInstr; acc: number; accOnRhs: boolean; storeAt: number; nextAt: number; tailAt: number };
  const accSteps: AccStep[] = [];
  for (const instrs of lists) {
    for (let i = 1; i < instrs.length; i++) {
      const store = instrs[i]!;
      if (store.k !== "storeLocal") continue;
      const acc = store.dst;
      const accTy = fn.locals[acc];
      if (accTy === undefined || accTy.heap || accTy.isTemp || isGroup(acc)) continue;
      const accW = accTy.wasm;
      if (accW !== "i32" && accW !== "i64" && accW !== "f32" && accW !== "f64") continue;
      const bin = instrs[i - 1]!;
      if (bin.k !== "binop" || bin.dst !== store.src || bin.wasm !== accW) continue;
      if (bin.op !== "add" && bin.op !== "sub" && bin.op !== "mul") continue;
      const accOnRhs = bin.rhs === acc && (bin.op === "add" || bin.op === "mul");
      if (bin.lhs !== acc && !accOnRhs) continue;
      // The sum's temp: written once, read once (by this store — whose
      // emission the fold already redirected), so its value can ride.
      if ((reads[bin.dst] ?? 0) !== 1 || (writes[bin.dst] ?? 0) !== 1) continue;
      if (!plan.deferSet.has(bin)) continue;
      // The next member: another `acc op p` add with a fresh single-read
      // temp, close by, across a span that neither touches acc nor opens a
      // control frame (the deferred product pushes ride the same frame).
      let next = -1;
      for (let j = i + 1; j < instrs.length && j <= i + 32; j++) {
        const mid = instrs[j]!;
        if (
          mid.k === "binop" &&
          mid.wasm === accW &&
          (mid.op === "add" || mid.op === "sub" || mid.op === "mul") &&
          (mid.lhs === acc || (mid.rhs === acc && (mid.op === "add" || mid.op === "mul"))) &&
          (reads[mid.dst] ?? 0) === 1 &&
          (writes[mid.dst] ?? 0) === 1
        ) {
          next = j;
          break;
        }
        if (!chainSpanNeutral(mid, acc)) break;
      }
      if (next < 0) continue;
      const nextBin = instrs[next]!;
      if (nextBin.k !== "binop" || !plan.deferSet.has(nextBin)) continue;
      // The next member's other operand must not read acc: the local holds
      // the PREVIOUS sum while the fresh one rides the stack.
      const other = nextBin.lhs === acc ? nextBin.rhs : nextBin.lhs;
      if (chainReads(other, acc, 0)) continue;
      // The next member's own store (the fold redirected its get already):
      // the span up to it is acc-clean too, and the store must exist — the
      // chain's tail writes acc back. THE TRANSFER LAW: the tail must write
      // the SAME accumulator (an `a = a + x; s = s + a` step matches the
      // member shape through the commutative rhs but its tail writes `s` —
      // refused here, the head accumulator would go stale).
      let tail = -1;
      for (let k2 = next + 1; k2 < instrs.length && k2 <= next + 4; k2++) {
        const mid = instrs[k2]!;
        if (mid.k === "storeLocal" && plan.skipGet.get(mid)?.some((p) => p.producer === nextBin) === true) {
          if (mid.dst !== acc) break;
          tail = k2;
          break;
        }
        if (!chainSpanNeutral(mid, acc)) break;
      }
      if (tail < 0) continue;
      // The instrumented build's step sites: between the skipped store and
      // the tail the acc row holds the PREVIOUS sum while the fresh one
      // rides the stack — a site inside that window spills the stale row
      // (the class-B lag, word for word), and any deferred feeder's row the
      // ride leaves unwritten lies the same way to a site naming it. The
      // fusion is a release shape; a debug run with a site inside it, or a
      // member row a site names anywhere, keeps the plain spelling.
      let siteInRun = false;
      for (let m = i + 1; m < tail && !siteInRun; m++) {
        const mid = instrs[m]!;
        if (mid.k === "call" && mid.debugStep !== undefined) siteInRun = true;
        else if ((plan.deferSet.has(mid) || plan.skipInstr.has(mid)) && namedRows.has(producerDst(mid)!)) siteInRun = true;
      }
      if (siteInRun || namedRows.has(bin.dst) || namedRows.has(nextBin.dst)) continue;
      accSteps.push({ instrs, store, bin, nextBin, tail: instrs[tail]!, acc, accOnRhs: nextBin.rhs === acc, storeAt: i, nextAt: next, tailAt: tail });
    }
  }

  // The span law, checked against the CURRENT candidate set: one open span
  // (from, to) exclusive of both ends. `feed` undefined is the tail span —
  // nothing may park above the tail store's pop; otherwise it is the next
  // member — deferred feeders may park provided each one's single-reader
  // chain terminates at that member (law (a): only values folded into the
  // consumer may park in the span).
  const spanClean = (step: AccStep, from: number, to: number, feed: IrInstr | undefined): boolean => {
    const instrs = step.instrs;
    const feedsMember = (idx: number, instr: IrInstr): boolean => {
      if (feed === undefined) return false;
      const dst = producerDst(instr);
      if (dst === undefined) return false;
      const reader = firstReaderOf(instrs, dst);
      if (reader === undefined || reader === instr) return false;
      if (reader === feed) return true;
      for (let k = idx + 1; k < to; k++) {
        if (instrs[k] === reader) {
          if (!plan.deferSet.has(reader)) return false;
          return feedsMember(k, reader);
        }
      }
      return false;
    };
    for (let m = from; m < to; m++) {
      const mid = instrs[m]!;
      // Never emits: parks nothing, pops nothing.
      if (plan.skipInstr.has(mid)) continue;
      // Another chain's skipped store: its producer's ride would park past
      // this span's consumer.
      if (plan.skipStore.has(mid)) return false;
      if (plan.deferSet.has(mid)) {
        if (!chainSpanNeutral(mid, step.acc)) return false;
        if (!feedsMember(m, mid)) return false;
        continue;
      }
      // A plain emitting mid: stack-neutral (the span discipline refuses
      // control flow and acc reads/writes), and it consumes no parked value
      // — a folded pair on it would pop some other chain's ride.
      if (plan.skipGet.has(mid)) return false;
      if (!chainSpanNeutral(mid, step.acc)) return false;
    }
    return true;
  };

  if (accSteps.length > 0) {
    for (const step of accSteps) {
      plan.skipStore.add(step.store);
      let pairs = plan.skipGet.get(step.nextBin);
      if (pairs === undefined) {
        pairs = [];
        plan.skipGet.set(step.nextBin, pairs);
      }
      pairs.push({ local: step.acc, second: step.accOnRhs });
    }
    // Validation fixpoint over the full candidate set. Each round drops
    // every step whose two spans break; drops can cascade (a dropped step's
    // store re-enters another step's span), so the loop runs until stable —
    // each round removes at least one step or ends the loop.
    for (;;) {
      let dropped = false;
      for (const step of accSteps) {
        if (!plan.skipStore.has(step.store)) continue;
        // The list positions were fixed at discovery (the plan's walks only
        // annotate; no IR moves), so the spans are pure index arithmetic.
        if (
          !spanClean(step, step.storeAt + 1, step.nextAt, step.nextBin) ||
          !spanClean(step, step.nextAt + 1, step.tailAt, undefined)
        ) {
          plan.skipStore.delete(step.store);
          const pairs = plan.skipGet.get(step.nextBin);
          if (pairs !== undefined) {
            const at = pairs.findIndex((p) => p.producer === undefined && p.local === step.acc);
            if (at >= 0) pairs.splice(at, 1);
            if (pairs.length === 0) plan.skipGet.delete(step.nextBin);
          }
          dropped = true;
        }
      }
      if (!dropped) break;
    }
  }
  return plan;
}
