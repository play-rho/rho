// The disposal walk: rho_drop's iterative type-tag-driven drop and its child walker.

import { ARRAY_BYTE_TYPE_TAG, ARRAY_HALF_TYPE_TAG, ARRAY_HEAP_TYPE_TAG, ARRAY_TYPE_TAG, ARRAY_WIDE_TYPE_TAG, BYTES_TYPE_TAG, EnumType, MAP_KHEAP_TYPE_TAG, MAP_KVHEAP_TYPE_TAG, MAP_TYPE_TAG, MAP_VHEAP_TYPE_TAG, SET_HEAP_TYPE_TAG, SET_TYPE_TAG, STRING_TYPE_TAG, TYPE_TAG_LOW_MASK, TYPE_TAG_OFFSET, UnboxedArrayShape, groupReachesGuardedEnum, groupTypeMembers, inlineEnumGuardSlots, valueStructFieldSpan, type GuardedGroupArrayShape, type RhoType } from "../../types.js";
import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_BR_TABLE, OP_CALL, OP_ELSE, OP_END, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_S, OP_I32_LOAD, OP_I32_LT_U, OP_I32_MUL, OP_I32_NE, OP_I32_OR, OP_I32_SHL, OP_I32_SHR_U, OP_I32_STORE, OP_I32_SUB, OP_I32_WRAP_I64, OP_I64_CONST, OP_I64_LOAD, OP_I64_STORE, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_LOOP, OP_RETURN } from "./ops.js";
import { ByteWriter, encodeLocals, ValType } from "../encoder.js";
import { DROP_STACK_BASE, DROP_STACK_TOP, GC_REG_BYTES, GC_STATE_DEAD, GLOBAL_LIVE_OBJECTS, HT_OBJ_SIZE, STR_CAP, STR_CAP_MASK, STR_DATA } from "./layout.js";
import { FN_RHO_CLASS_INDEX, FN_RHO_CLASS_SIZE, FN_RHO_DROP_CHILD, FN_RHO_DROP_PUSH, FN_RHO_WEAK_DROP } from "./ordinals.js";
import { IrModule } from "../../ir.js";
import { dropHookIndices, gcEmit, rt } from "./state.js";
import { emitAllocLogRemoveCall, emitDropBufferPush, emitDropCtrlPush, emitDropHashTableSlots, emitFreeListPush, emitNotHeapObject, emitStatsFreeCall } from "./alloc.js";
import { emitFreeStrIndex } from "./strings.js";

/**
 * One embedded guarded handle word a non-heap group span carries, resolved
 * to absolute offsets within that span: the release reads the embedded
 * enum's tag word at `tagOffset` (member 0 of the embedded group's own
 * span), tests the variant bit, releases the handle word at `offset` (the
 * tag plus the guard's member offset; the wide slot's pointer rides its low
 * word) and zeroes it.
 */
interface GuardedSpillSite {
  tagOffset: number;
  mask: number;
  offset: number;
  wide: boolean;
}

/**
 * The guarded spill sites of a non-heap group type, depth-first over the
 * shapes the type law allows: the type is itself a guarded inline enum (its
 * guards at `base`), or a value struct whose members reach one (each
 * embedding guarded member recurses at its own span offset — struct in
 * struct to any finite depth; the eligibility law's cycle refusal bounds
 * the walk). Fixed arrays never appear: a fixed array whose element reaches
 * a guarded enum is refused at the spelling (E0219, the type expression and
 * both element carriers), so no lawful type names one here — the walk
 * answers no sites for one. Guard-free types answer [] and cost nothing:
 * the sites are computed once per arm at emission, and an empty plan emits
 * no code, byte-identical to the pre-closure shape.
 */
export function guardedGroupSpillSites(type: RhoType, base: number, seen: Set<RhoType>): GuardedSpillSite[] {
  if (type.kind === "enum") {
    if (seen.has(type)) return [];
    seen.add(type);
    if (type.def.inline !== true) return [];
    return inlineEnumGuardSlots(type.def).map((g) => ({ tagOffset: base, mask: g.mask, offset: base + g.offset, wide: g.wide }));
  }
  if (type.kind !== "struct" || type.def.value !== true) return [];
  if (seen.has(type)) return [];
  seen.add(type);
  const members = groupTypeMembers(type);
  if (members === undefined) return [];
  const out: GuardedSpillSite[] = [];
  for (const field of type.def.fields) {
    // Each FIELD's recursion sees its own visited set: a shared set would
    // let the first field's walk poison a SIBLING field of the same type
    // (two `Hold` members would site only the first). Termination is the
    // eligibility law's cycle refusal, not the set — a value struct cannot
    // embed itself.
    if (!groupReachesGuardedEnum(field.type, new Set())) continue;
    const span = valueStructFieldSpan(type.def, field.name);
    const fieldBase = span !== undefined ? members[span.start]?.offset : undefined;
    if (fieldBase === undefined) continue;
    out.push(...guardedGroupSpillSites(field.type, base + fieldBase, new Set()));
  }
  return out;
}

/** The spill sites' shared emission shape: guard test, release, zero. */
export function emitGuardedSpillSites(w: ByteWriter, curLocal: number, sites: GuardedSpillSite[]): void {
  for (const site of sites) {
    // (if ((mask >> tag) & 1) ... end) — the mask pushes first (i32.shr_u's
    // shift count is the stack top), then the tag word.
    w.byte(OP_I32_CONST).s32(site.mask);
    w.byte(OP_LOCAL_GET).u32(curLocal);
    w.byte(OP_I32_LOAD).u32(2).u32(site.tagOffset >>> 0);
    w.byte(OP_I32_SHR_U);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_AND);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(curLocal);
    if (site.wide) {
      w.byte(OP_I64_LOAD).u32(3).u32(site.offset >>> 0);
      w.byte(OP_I32_WRAP_I64);
    } else {
      w.byte(OP_I32_LOAD).u32(2).u32(site.offset >>> 0);
    }
    w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
    // The released word zeroes (its own width) so a stale handle cannot
    // survive in the dying object.
    w.byte(OP_LOCAL_GET).u32(curLocal);
    if (site.wide) {
      w.byte(OP_I64_CONST).s64(0n);
      w.byte(OP_I64_STORE).u32(3).u32(site.offset >>> 0);
    } else {
      w.byte(OP_I32_CONST).s32(0);
      w.byte(OP_I32_STORE).u32(2).u32(site.offset >>> 0);
    }
    w.byte(OP_END);
  }
}

export function emitRhoDropChildBody(hasDropHooks: boolean): Uint8Array {
  // param: 0 = ptr; local: 1 = rc
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));

  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // rc = *(ptr + 0) - 1; *(ptr + 0) = rc
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // entry = ptr | (*(ptr + 4) != 0): the flag snapshots weak_rc at death,
  // before any disposal — the same point where rho_drop records it.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_NE);
  w.byte(OP_I32_OR);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP_PUSH));
  // The dying marker (hook modules only): strong reads -1 while pending.
  if (hasDropHooks) {
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }
  w.byte(OP_END);

  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_drop(ptr: i32)`: null-safe decrement of `strong_rc`. When the
 * count hits 0, the block is pushed onto the disposal walk's stack and the
 * walk runs: pop a dying block, dispatch on its `type_tag` to dispose every
 * heap-typed slot (array elements, hash slots and struct/enum/closure fields
 * go through `__rho_drop_child`; weak fields through `rho_weak_drop`), push
 * a collection's raw buffer back to its size-class free list, then recycle
 * the block itself — but only when it was NOT weakly reachable at death: the
 * push-time `weak_rc` snapshot rides the entry's bit 0, and a flagged block
 * stays addressable until some `rho_weak_drop` retires it.
 *
 * The snapshot law (why the flag is read at push, before any disposal): the
 * walk may drop a weak reference the object holds to ITSELF (a self- or
 * mutual weak cycle), and that nested `rho_weak_drop` retires the block the
 * moment its weak count hits 0 — potentially while the block still sits on
 * the stack or mid-disposal. The flag tells the walk whether a nested drop
 * can own the retirement, so a recycled block is never recycled a second
 * time and no pending block's memory is observed after its retirement (no
 * allocation runs inside the walk, so retired blocks keep their bytes until
 * the walk finishes).
 *
 * The walk is iterative: `__rho_drop_child` and `__rho_drop_push` never call
 * back into `rho_drop`, so freeing depth is bounded by linear memory (the
 * drop stack grows on demand), not by the Wasm call stack. Every block is
 * disposed exactly once and its block/buffers are recycled exactly once.
 *
 * Drop hooks (a struct with an `impl Drop`): the walk's struct branch calls
 * the user's `fn drop(mut self)` with the dying block as a borrowed view
 * BEFORE that branch's field disposal and free-list push — the hook reads
 * live fields and cannot be handed its own memory. The calls name kept user
 * functions (the only user targets a runtime body may carry; the validator
 * excepts exactly them), so a hook that itself drops objects re-enters
 * `rho_drop` — safe by the stack's own accounting: entries are pushed at
 * death and popped once, and the dying marker (strong == -1 while pending)
 * keeps a nested `rho_weak_drop` from retiring a block the walk still holds.
 * A module without hooks emits none of this, byte-identical to the plain
 * walk.
 */
export function emitRhoDropBody(module: IrModule, handleReleaseIndex: (name: string) => number = () => 0): Uint8Array {
  // param: 0 = ptr
  // locals: 1 = rc, 2 = typeTag, 3 = variantTag, 4 = i / push / class idx,
  //         5 = cap, 6 = dataPtr, 7 = slotAddr / slotSize, 8 = objSize,
  //         9 = mayRetire flag, 10 = cur (block being disposed),
  //         11 = walk top, 12 = walk entry
  const w = new ByteWriter();
  w.raw(encodeLocals([
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
  ]));

  // The module's drop hooks (a struct with an `impl Drop`): their presence
  // switches two laws of the walk. (1) The dying marker — a pending block's
  // strong count reads -1, not 0, from the moment it is pushed until the
  // walk finishes disposing it — so a `rho_weak_drop` landing mid-walk (the
  // hook's own code, or another dying block's weak field) answers the
  // strong==0 test FALSE and cannot retire a block whose disposal is still
  // pending; the hook body may allocate, and without the marker that
  // allocation could reuse a retired-but-pending block the walk is still
  // reading and writing. A module without hooks keeps the plain 0 write and
  // compiles byte-identical to the pre-hook shape. (2) The hook call itself,
  // per struct branch below. `emitWasm` filled `dropHookIndices` (tag ->
  // kept hook's absolute index) before any body generated.
  const dropHooks = dropHookIndices;
  const hasDropHooks = dropHooks.size > 0;

  // Static immortals (and null) hold nothing to release.
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // rc = *(ptr + 0) - 1; *(ptr + 0) = rc
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  // if rc == 0
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);

  // Death: push (ptr | weak_rc != 0) and run the walk. The flag snapshots
  // weak_rc here, before any disposal (see the snapshot law above).
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_NE);
  w.byte(OP_I32_OR);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP_PUSH));

  // The dying marker (hook modules only): strong_rc reads -1 while the block
  // is pending, so no mid-walk rho_weak_drop can retire it (see above). The
  // walk restores 0 (or recycles) at the block's own disposal step.
  if (hasDropHooks) {
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  // The disposal walk: until the stack drains, pop one entry, dispose it.
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  // break when the stack is empty
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  // top -= 1 (persisted); entry = stack[top]
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP);
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(11);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(12);
  // cur = entry & -4 (pointers are 8-aligned; bit 0 carries the flag);
  // mayRetire = entry & 1
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_CONST).s32(-4).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(10);
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_CONST).s32(1).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(9);

  // alloc-log: the block is dying — its side-table entry goes with it (the
  // strong count hit zero, which is exactly the liveness the leak report
  // tracks; a weak-reachable block leaves the table here too, and only its
  // bytes wait for a later rho_weak_drop retirement).
  emitAllocLogRemoveCall(w, 10);

  // Load typeTag = *(cur + TYPE_TAG_OFFSET) & 0xffff — enums pack their
  // variant into the word's high half (ENUM_VARIANT_SHIFT, types.ts), and
  // the dispatch below matches the plain type tag.
  w.byte(OP_LOCAL_GET).u32(10);
  w.byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(2);

  // Unknown tags abandon the block: objSize stays 0, which suppresses the
  // recycle push at the tail — the block is abandoned, never misclassified
  // (a well-formed heap never produces one; defensively abandoned either
  // way). Every present arm below overwrites it with its own layout size.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(8);

  // THE DISPATCH. The disposal walk is a dense Wasm jump table over the type
  // tag, not the linear compare chain it once was: a module like the json
  // kernel carries ~80 registered layouts, so a death once scanned ~54
  // compare-and-branch steps before its arm (the Json enum sits past every
  // builtin and struct branch), millions of times per run. The table is the
  // tag's own index — the registered layouts mint dense ids from 16 up
  // (types.ts's mintTypeId) — so arm t's target is the depth `arms.length -
  // rank(t)`, unknown and dropped tags take the default arm (objSize 0,
  // abandon) and no bounds check exists to pay: `br_table`'s default IS the
  // bounds arm.
  // One arm per PRESENT tag, in ascending tag order; the arm bodies are the
  // disposal branches this walk always carried, each now setting its own
  // block size (the old shared builtin-size prologue folded into the arms —
  // the size is the arm's own fact, and the default arm needs none). The
  // dispatch is deterministic (a tag answers at one arm; the walk visits
  // each death once), engine-independent (br_table is baseline Wasm), and
  // behavior-identical to the chain: same disposal per tag, same abandon
  // law, same tail.
  type DropArm = { tag: number; emit: () => void };
  const arms: DropArm[] = [];

  // String (0): the block is STR_DATA + cap, 8-aligned (cap is fixed at
  // allocation — in-place concat only grows len — so this is the original
  // request exactly; the capacity word's ASCII flag masks off). No heap
  // children, but the constant-time character access's side index is a raw
  // allocation the string's slot points at — release it when the string dies
  // (null slot: one load-compare-branch). The immortals never reach here; a
  // literal's build-time index lives in the static pool. See
  // emitFreeStrIndex and the STR_IDX layout note.
  arms.push({
    tag: STRING_TYPE_TAG,
    emit: () => {
      w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
      w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
      w.byte(OP_I32_AND);
      w.byte(OP_I32_CONST).s32(STR_DATA);
      w.byte(OP_I32_ADD);
      w.byte(OP_I32_CONST).s32(7);
      w.byte(OP_I32_ADD);
      w.byte(OP_I32_CONST).s32(-8);
      w.byte(OP_I32_AND);
      w.byte(OP_LOCAL_SET).u32(8);
      emitFreeStrIndex(w, 10, 4, 5, 6, 7);
    },
  });

  // Scalar arrays (1): no children, the element buffer recycles (word
  // slots: cap * 4). Group-typed elements (value structs, fixed arrays,
  // inline enums) share this tag — their stride is never below one word, so
  // the statement stays at or below the true capacity (see grouparray.ts).
  arms.push({
    tag: ARRAY_TYPE_TAG,
    emit: () => {
      w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
      emitDropBufferPush(w, 10, 4, 4, 1, 5);
    },
  });

  // Array[heap] (2): loop i = 0..len-1, drop *(dataPtr + i*4); recycle the
  // element buffer (cap * 4 bytes; heap slots are always words).
  arms.push({
    tag: ARRAY_HEAP_TYPE_TAG,
    emit: () => {
      w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
      w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(5); // len
      w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6); // dataPtr
      w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
      w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
      w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_I32_ADD);
      w.byte(OP_I32_LOAD).u32(2).u32(0);
      w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
      w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
      w.byte(OP_BR).u32(0);
      w.byte(OP_END).byte(OP_END);
      emitDropBufferPush(w, 10, 4, 4, 1, 5);
    },
  });

  // Bytes (3): no children; recycle the byte buffer (cap bytes, a power of
  // two). The initial 8-byte buffer is below the 16-byte minimum class and is
  // abandoned — a block may never be listed at a class above its capacity.
  arms.push({
    tag: BYTES_TYPE_TAG,
    emit: () => {
      w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
      w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(5); // cap
      w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6); // data
      // cap >= 16: push; the tiny initial buffer is abandoned.
      w.byte(OP_LOCAL_GET).u32(5);
      w.byte(OP_I32_CONST).s32(16);
      w.byte(OP_I32_LT_U);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_ELSE);
      emitFreeListPush(w, 6, 5, 1, 4, true); // a raw Bytes buffer (a gc build: the raw table)
      w.byte(OP_END);
    },
  });

  // Map (4) / Set (8) with scalar key and value: no children, buffers
  // recycle (the object block is HT_OBJ_SIZE bytes; the slot table and the
  // control array ride their own pushes).
  for (const tag of [MAP_TYPE_TAG, SET_TYPE_TAG]) {
    arms.push({
      tag,
      emit: () => {
        w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_SET).u32(8);
        emitDropBufferPush(w, 10, null, 4, 1, 5);
        emitDropCtrlPush(w, 10, 1, 5);
      },
    });
  }

  // Map[K, V] with heap K and/or V (5/6/7): the live slots' heap words
  // release through the child walker, then the buffers recycle.
  for (const [tag, dropK, dropV] of [
    [MAP_KHEAP_TYPE_TAG, true, false],
    [MAP_VHEAP_TYPE_TAG, false, true],
    [MAP_KVHEAP_TYPE_TAG, true, true],
  ] as const) {
    arms.push({
      tag,
      emit: () => {
        w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_SET).u32(8);
        emitDropHashTableSlots(w, 10, dropK, dropV);
        emitDropBufferPush(w, 10, null, 4, 1, 5);
        emitDropCtrlPush(w, 10, 1, 5);
      },
    });
  }

  // Set[heap] (9): the hash table stores its element in each live slot's key
  // field; walk every slot (cap, not len: tombstones and empties sit between
  // entries).
  arms.push({
    tag: SET_HEAP_TYPE_TAG,
    emit: () => {
      w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_SET).u32(8);
      emitDropHashTableSlots(w, 10, /* dropKey */ true, /* dropValue */ false);
      emitDropBufferPush(w, 10, null, 4, 1, 5);
      emitDropCtrlPush(w, 10, 1, 5);
    },
  });

  // Byte-packed scalar arrays (10): the element buffer is cap BYTES — the
  // scalar-array push would state cap * 4, a class above the block's true
  // capacity, so they carry their own tag and recycle at cap * 1.
  arms.push({
    tag: ARRAY_BYTE_TYPE_TAG,
    emit: () => {
      w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
      emitDropBufferPush(w, 10, 1, 4, 1, 5);
    },
  });

  // Half-packed scalar arrays (11, Array[f16]/Array[bf16]): two bytes per
  // element — recycle at cap * 2.
  arms.push({
    tag: ARRAY_HALF_TYPE_TAG,
    emit: () => {
      w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
      emitDropBufferPush(w, 10, 2, 4, 1, 5);
    },
  });

  // Wide-slot scalar arrays (12, Array[i64]/Array[u64]/Array[f64]): 8-byte
  // element slots, the buffer recycles at cap * 8 — stating cap * 4 would
  // strand the block one class below its bump reservation under churn.
  arms.push({
    tag: ARRAY_WIDE_TYPE_TAG,
    emit: () => {
      w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
      emitDropBufferPush(w, 10, 8, 4, 1, 5);
    },
  });

  // Unboxed-struct arrays (the struct-array lever): one arm per shape the
  // module minted. Every element's heap-field words release (the
  // element-level field law — the same per-slot story a boxed struct's
  // fields keep), and the buffer recycles at the TRUE cap * stride (the
  // tag names the shape, the stride rides it).
  for (const shape of (module.unboxedArrays ?? []) as UnboxedArrayShape[]) {
    arms.push({
      tag: shape.tag,
      emit: () => {
        w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
        w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(5); // len
        w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6); // dataPtr
        w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
        w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
        w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
        for (const off of shape.handleElementOffsets) {
          w.byte(OP_LOCAL_GET).u32(6);
          w.byte(OP_LOCAL_GET).u32(4);
          w.byte(OP_I32_CONST).s32(shape.stride);
          w.byte(OP_I32_MUL);
          w.byte(OP_I32_ADD);
          if (off > 0) {
            w.byte(OP_I32_CONST).s32(off);
            w.byte(OP_I32_ADD);
          }
          w.byte(OP_I32_LOAD).u32(2).u32(0);
          w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
        }
        // The spliced enums' GUARDED words: each releases under the
        // element's own embedded tag word ((mask >> tag) & 1 — the shape
        // carries the tag word's offset and the variant mask). Wide slots
        // wrap their low word for the call.
        for (const g of shape.nestedGuards ?? []) {
          const elemAddr = (): void => {
            w.byte(OP_LOCAL_GET).u32(6);
            w.byte(OP_LOCAL_GET).u32(4);
            w.byte(OP_I32_CONST).s32(shape.stride);
            w.byte(OP_I32_MUL);
            w.byte(OP_I32_ADD);
          };
          w.byte(OP_I32_CONST).s32(g.mask);
          elemAddr();
          w.byte(OP_I32_LOAD).u32(2).u32(g.tagOffset >>> 0);
          w.byte(OP_I32_SHR_U);
          w.byte(OP_I32_CONST).s32(1);
          w.byte(OP_I32_AND);
          w.byte(OP_IF).byte(BLOCK_VOID);
          elemAddr();
          if (g.offset > 0) {
            w.byte(OP_I32_CONST).s32(g.offset);
            w.byte(OP_I32_ADD);
          }
          if (g.wide) {
            w.byte(OP_I64_LOAD).u32(3).u32(0);
            w.byte(OP_I32_WRAP_I64);
          } else {
            w.byte(OP_I32_LOAD).u32(2).u32(0);
          }
          w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
          w.byte(OP_END);
        }
        w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
        w.byte(OP_BR).u32(0);
        w.byte(OP_END).byte(OP_END);
        emitDropBufferPush(w, 10, shape.stride, 4, 1, 5);
      },
    });
  }

  // Guarded GROUP arrays (the guarded inline enum lever): one arm per shape
  // the module minted. Every element's guarded handle words release under
  // the element's own tag word ((mask >> tag) & 1 — the shape carries the
  // tag offset and one mask row per guarded word), the scalar words need
  // nothing, and the buffer recycles at the true cap * stride (the tag
  // names the shape, the stride rides it — the unboxed arm's law).
  for (const shape of (module.guardedGroupArrays ?? []) as GuardedGroupArrayShape[]) {
    arms.push({
      tag: shape.tag,
      emit: () => {
        w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(8);
        w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(5); // len
        w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6); // dataPtr
        w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
        w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
        w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
        for (const g of shape.guardMembers) {
          const elemAddr = (): void => {
            w.byte(OP_LOCAL_GET).u32(6);
            w.byte(OP_LOCAL_GET).u32(4);
            w.byte(OP_I32_CONST).s32(shape.stride);
            w.byte(OP_I32_MUL);
            w.byte(OP_I32_ADD);
          };
          w.byte(OP_I32_CONST).s32(g.mask);
          elemAddr();
          w.byte(OP_I32_LOAD).u32(2).u32(shape.tagOffset >>> 0);
          w.byte(OP_I32_SHR_U);
          w.byte(OP_I32_CONST).s32(1);
          w.byte(OP_I32_AND);
          w.byte(OP_IF).byte(BLOCK_VOID);
          elemAddr();
          if (g.offset > 0) {
            w.byte(OP_I32_CONST).s32(g.offset);
            w.byte(OP_I32_ADD);
          }
          if (g.wide) {
            w.byte(OP_I64_LOAD).u32(3).u32(0);
            w.byte(OP_I32_WRAP_I64);
          } else {
            w.byte(OP_I32_LOAD).u32(2).u32(0);
          }
          w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
          w.byte(OP_END);
        }
        w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
        w.byte(OP_BR).u32(0);
        w.byte(OP_END).byte(OP_END);
        emitDropBufferPush(w, 10, shape.stride, 4, 1, 5);
      },
    });
  }

  // Structs with heap fields — including the one-field cells that mutably
  // captured variables live in (same layout shape, same drop law) — one arm
  // each. Children are disposed before the block itself is pushed to its
  // free list at the end of the walk iteration. A struct with an `impl Drop`
  // runs its hook FIRST — the user's `fn drop(mut self)` receives the dying
  // block as a borrowed view while every field still holds its value (the
  // body can read them, call their methods, print them), and the memory is
  // still the object's own: the block reaches its free list only at the end
  // of this iteration, after the fields are disposed, so nothing the hook
  // allocated can ever be handed the dying block. The call is ordinary Wasm
  // call depth (the hook returns before the walk continues), so a chain of
  // dying Drop structs stays as flat as the walk itself — depth is bounded
  // by the drop stack, never by recursion. A hook whose struct is only ever
  // constructed in dead code was not kept: its arm carries no call.
  for (const s of module.structs) {
    const heapFields = s.fields.filter((f) => f.heap);
    // The GUARDED enum fields: an embedded guarded inline enum's handle
    // word releases under the field's own tag word ((mask >> tag) & 1 —
    // the field's words start at f.offset, the tag word is its member 0).
    const guardedFields: { f: (typeof s.fields)[number]; slots: ReturnType<typeof inlineEnumGuardSlots> }[] = [];
    for (const f of s.fields) {
      if (f.heap || f.type.kind !== "enum" || f.type.def.inline !== true) continue;
      const slots = inlineEnumGuardSlots((f.type as EnumType).def);
      if (slots.length > 0) guardedFields.push({ f, slots });
    }
    // The VALUE-STRUCT fields that reach a guarded enum: the object owns
    // the embedded words outright (every producer moved them in — the
    // construction's row temps and the assignment sources the RC pass
    // consumed), so the object's death releases every embedded handle word
    // depth-first under each embedding's tag — the cell law one header
    // shallower.
    const embeddedFields = s.fields
      .map((f) => ({ offset: f.offset, sites: f.type.kind === "struct" ? guardedGroupSpillSites(f.type, f.offset, new Set()) : [] }))
      .filter((e) => e.sites.length > 0);
    const hookIdx = dropHooks.get(s.typeId);
    arms.push({
      tag: s.typeId,
      emit: () => {
        w.byte(OP_I32_CONST).s32(s.size).byte(OP_LOCAL_SET).u32(8);
        if (hookIdx !== undefined) {
          w.byte(OP_LOCAL_GET).u32(10);
          w.byte(OP_CALL).u32(hookIdx);
        }
        for (const f of heapFields) {
          w.byte(OP_LOCAL_GET).u32(10);
          w.byte(OP_I32_LOAD).u32(2).u32(f.offset);
          w.byte(OP_CALL).u32(rt(f.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP_CHILD));
        }
        for (const { f, slots } of guardedFields) {
          for (const g of slots) {
            w.byte(OP_I32_CONST).s32(g.mask);
            w.byte(OP_LOCAL_GET).u32(10);
            w.byte(OP_I32_LOAD).u32(2).u32(f.offset >>> 0);
            w.byte(OP_I32_SHR_U);
            w.byte(OP_I32_CONST).s32(1);
            w.byte(OP_I32_AND);
            w.byte(OP_IF).byte(BLOCK_VOID);
            w.byte(OP_LOCAL_GET).u32(10);
            if (g.wide) {
              w.byte(OP_I64_LOAD).u32(3).u32((f.offset + g.offset) >>> 0);
              w.byte(OP_I32_WRAP_I64);
            } else {
              w.byte(OP_I32_LOAD).u32(2).u32((f.offset + g.offset) >>> 0);
            }
            w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
            w.byte(OP_END);
          }
        }
        for (const { sites } of embeddedFields) {
          emitGuardedSpillSites(w, 10, sites);
        }
      },
    });
  }

  // The mutably-captured variables' CELLS (one-field heap structs, same
  // layout shape as a struct — but a different ownership law): boxBinding
  // MOVED the variable's value into the cell at the declaration (the
  // frame's own rows consumed), so the cell's field owns its words and the
  // cell's death releases them. A direct guarded enum field releases under
  // its own tag (the struct law above), and a field whose VALUE STRUCT
  // members embed a guarded enum releases depth-first under each
  // embedding's tag — the closure env's capture-span law, one header
  // deeper. The struct arm carries the same embedded walk now: every
  // producer of a heap struct's value-struct field moved the words in (the
  // construction's row temps and the assignment sources the RC pass
  // consumed), so the object owns the embedded counts and its death
  // releases them — the frame never double-releases what it moved away.
  for (const c of module.cells ?? []) {
    const heapFields = c.fields.filter((f) => f.heap);
    const guardedFields: { f: (typeof c.fields)[number]; slots: ReturnType<typeof inlineEnumGuardSlots> }[] = [];
    for (const f of c.fields) {
      if (f.heap || f.type.kind !== "enum" || f.type.def.inline !== true) continue;
      const slots = inlineEnumGuardSlots((f.type as EnumType).def);
      if (slots.length > 0) guardedFields.push({ f, slots });
    }
    const embeddedFields = c.fields
      .map((f) => ({ offset: f.offset, sites: f.type.kind === "struct" ? guardedGroupSpillSites(f.type, f.offset, new Set()) : [] }))
      .filter((s) => s.sites.length > 0);
    arms.push({
      tag: c.typeId,
      emit: () => {
        w.byte(OP_I32_CONST).s32(c.size).byte(OP_LOCAL_SET).u32(8);
        for (const f of heapFields) {
          w.byte(OP_LOCAL_GET).u32(10);
          w.byte(OP_I32_LOAD).u32(2).u32(f.offset);
          w.byte(OP_CALL).u32(rt(f.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP_CHILD));
        }
        for (const { f, slots } of guardedFields) {
          for (const g of slots) {
            w.byte(OP_I32_CONST).s32(g.mask);
            w.byte(OP_LOCAL_GET).u32(10);
            w.byte(OP_I32_LOAD).u32(2).u32(f.offset >>> 0);
            w.byte(OP_I32_SHR_U);
            w.byte(OP_I32_CONST).s32(1);
            w.byte(OP_I32_AND);
            w.byte(OP_IF).byte(BLOCK_VOID);
            w.byte(OP_LOCAL_GET).u32(10);
            if (g.wide) {
              w.byte(OP_I64_LOAD).u32(3).u32((f.offset + g.offset) >>> 0);
              w.byte(OP_I32_WRAP_I64);
            } else {
              w.byte(OP_I32_LOAD).u32(2).u32((f.offset + g.offset) >>> 0);
            }
            w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
            w.byte(OP_END);
          }
        }
        for (const { sites } of embeddedFields) {
          emitGuardedSpillSites(w, 10, sites);
        }
      },
    });
  }

  // The handle defs: one arm per declaration — the dying object's id word
  // crosses back through the module's `rho.js_release` import (the host
  // decrements the entry's module-side count, drops its strong reference at
  // zero). No slots to walk: the object holds no module references, only the
  // host's id. The release helper's index resolves lazily, exactly like the
  // trap body's fire function — the import's absolute index exists once the
  // import section assembles.
  for (const h of module.handles ?? []) {
    arms.push({
      tag: h.typeId,
      emit: () => {
        w.byte(OP_I32_CONST).s32(h.size).byte(OP_LOCAL_SET).u32(8);
        w.byte(OP_LOCAL_GET).u32(10);
        // The helper (no result) hands the id to the release import and
        // drops its live-count answer — the walk's stack stays empty, the
        // arm's fallthrough keeps its 0-element law.
        w.byte(OP_CALL).u32(handleReleaseIndex("__rho_handle_drop"));
      },
    });
  }

  // Enums with payload slots: every arm records its layout size for the
  // recycle push (scalar-only enums like Option[i32] cells recycle too);
  // only variants with something to release walk children (the variant rides
  // the tag word's high half — allocEnum packed it; one compare per walking
  // variant). A NICHE enum def skips the table entirely: its repr allocates
  // no object (the word IS the payload pointer, 0 = None), so no dying
  // object ever carries its tag — the arm is dead density, not a walk law.
  // Beyond the plain heap slots, a variant slot may EMBED a guarded inline
  // enum's group member-wise (a boxed enum over a guarded payload — the
  // nested-enum shapes the slot model carries): each embedded group's handle
  // words release under the embedded enum's OWN tag word ((mask >> tag) & 1,
  // the struct-field law's twin — the tag sits at the slot's start, the
  // guarded words at the slot's start plus the guard's member offset).
  for (const e of module.enums) {
    if (e.niche === true) continue;
    const walkingVariants = e.variants
      .map((v, idx) => {
        const heapSlots = v.slots.filter((s) => s.heap);
        const embeddedGuarded: { slot: (typeof v.slots)[number]; slots: ReturnType<typeof inlineEnumGuardSlots> }[] = [];
        for (const slot of v.slots) {
          if (slot.heap || slot.type.kind !== "enum" || slot.type.def.inline !== true) continue;
          const guards = inlineEnumGuardSlots((slot.type as EnumType).def);
          if (guards.length === 0) continue;
          embeddedGuarded.push({ slot, slots: guards });
        }
        // A VALUE-STRUCT slot whose layout reaches a guarded enum (a boxed
        // enum over a value-struct payload that embeds handles): the slot's
        // words ride the enum object (the payload moved in at construction,
        // the RC pass consumed the row), so the variant's disposal releases
        // the embedded sites depth-first under each embedding's tag — the
        // struct-field law one header deeper.
        const embeddedRows = v.slots
          .map((slot) => ({ offset: slot.offset, sites: slot.type.kind === "struct" ? guardedGroupSpillSites(slot.type, slot.offset, new Set()) : [] }))
          .filter((r) => r.sites.length > 0);
        return { v, idx, heapSlots, embeddedGuarded, embeddedRows };
      })
      .filter((item) => item.heapSlots.length > 0 || item.embeddedGuarded.length > 0 || item.embeddedRows.length > 0);

    arms.push({
      tag: e.typeId,
      emit: () => {
        w.byte(OP_I32_CONST).s32(e.size).byte(OP_LOCAL_SET).u32(8);
        w.byte(OP_LOCAL_GET).u32(10);
        w.byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
        w.byte(OP_I32_CONST).s32(16);
        w.byte(OP_I32_SHR_U);
        w.byte(OP_LOCAL_SET).u32(3);
        for (const { v, idx, heapSlots, embeddedGuarded, embeddedRows } of walkingVariants) {
          w.byte(OP_LOCAL_GET).u32(3);
          w.byte(OP_I32_CONST).s32(idx);
          w.byte(OP_I32_EQ);
          w.byte(OP_IF).byte(BLOCK_VOID);
          for (const slot of heapSlots) {
            w.byte(OP_LOCAL_GET).u32(10);
            w.byte(OP_I32_LOAD).u32(2).u32(slot.offset);
            w.byte(OP_CALL).u32(rt(slot.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP_CHILD));
          }
          for (const { slot, slots } of embeddedGuarded) {
            for (const g of slots) {
              w.byte(OP_I32_CONST).s32(g.mask);
              w.byte(OP_LOCAL_GET).u32(10);
              w.byte(OP_I32_LOAD).u32(2).u32(slot.offset >>> 0);
              w.byte(OP_I32_SHR_U);
              w.byte(OP_I32_CONST).s32(1);
              w.byte(OP_I32_AND);
              w.byte(OP_IF).byte(BLOCK_VOID);
              w.byte(OP_LOCAL_GET).u32(10);
              if (g.wide) {
                w.byte(OP_I64_LOAD).u32(3).u32((slot.offset + g.offset) >>> 0);
                w.byte(OP_I32_WRAP_I64);
              } else {
                w.byte(OP_I32_LOAD).u32(2).u32((slot.offset + g.offset) >>> 0);
              }
              w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
              w.byte(OP_END);
            }
          }
          for (const { sites } of embeddedRows) {
            emitGuardedSpillSites(w, 10, sites);
          }
          w.byte(OP_END);
        }
      },
    });
  }

  // Closure objects with heap captures: their type tag is the capture
  // layout's id (see ClosureDef), and the capture slots are packed like
  // struct fields, so the same load-and-drop scheme applies. A GUARDED
  // group capture (a method value's inline-enum receiver) releases its
  // handle words under the captured group's own tag word — the env span's
  // memory slot at the capture offset, the dropFieldGuarded law's twin:
  // `(mask >> tag) & 1` gates the release (a non-handle variant's word is
  // raw scalar bits), the wide slot's pointer rides its low word, and the
  // released word zeroes so a stale handle cannot survive in the dying
  // object.
  for (const c of module.closures ?? []) {
    const heapCaptures = c.captures.filter((f) => f.heap);
    const guardedCaptures = c.captures
      .map((f) => ({ f, guards: f.type.kind === "enum" && f.type.def.inline === true ? inlineEnumGuardSlots((f.type as EnumType).def) : [] }))
      .filter((g) => g.guards.length > 0);
    // An EMBEDDED guarded capture: a capture whose type is a VALUE STRUCT
    // holding (through any finite depth of value-struct members) a guarded
    // inline enum. The capture span owns the group's words outright — the
    // capture moved them in (the frame's rows consumed at allocClosure) and
    // no other slot carries the count — so the env's death releases every
    // embedded handle word under its own group's tag, depth-first, exactly
    // once (the direct guarded capture above is the one-level face of the
    // same law).
    const embeddedCaptures = c.captures
      .map((f) => ({ offset: f.offset, sites: f.type.kind === "struct" ? guardedGroupSpillSites(f.type, f.offset, new Set()) : [] }))
      .filter((s) => s.sites.length > 0);
    arms.push({
      tag: c.typeId,
      emit: () => {
        w.byte(OP_I32_CONST).s32(c.size).byte(OP_LOCAL_SET).u32(8);
        for (const f of heapCaptures) {
          w.byte(OP_LOCAL_GET).u32(10);
          w.byte(OP_I32_LOAD).u32(2).u32(f.offset);
          w.byte(OP_CALL).u32(rt(f.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP_CHILD));
        }
        for (const { sites } of embeddedCaptures) {
          emitGuardedSpillSites(w, 10, sites);
        }
        for (const { f, guards } of guardedCaptures) {
          for (const g of guards) {
            // (if ((mask >> capture tag) & 1) ... end) — the tag word sits
            // at the capture span's start, the handle word at the guard's
            // member offset within the span.
            w.byte(OP_I32_CONST).s32(g.mask);
            w.byte(OP_LOCAL_GET).u32(10);
            w.byte(OP_I32_LOAD).u32(2).u32(f.offset >>> 0);
            w.byte(OP_I32_SHR_U);
            w.byte(OP_I32_CONST).s32(1);
            w.byte(OP_I32_AND);
            w.byte(OP_IF).byte(BLOCK_VOID);
            w.byte(OP_LOCAL_GET).u32(10);
            if (g.wide) {
              w.byte(OP_I64_LOAD).u32(3).u32((f.offset + g.offset) >>> 0);
              w.byte(OP_I32_WRAP_I64);
            } else {
              w.byte(OP_I32_LOAD).u32(2).u32((f.offset + g.offset) >>> 0);
            }
            w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
            w.byte(OP_LOCAL_GET).u32(10);
            if (g.wide) {
              w.byte(OP_I64_CONST).s64(0n);
              w.byte(OP_I64_STORE).u32(3).u32((f.offset + g.offset) >>> 0);
            } else {
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_STORE).u32(2).u32((f.offset + g.offset) >>> 0);
            }
            w.byte(OP_END);
          }
        }
      },
    });
  }

  // Emit the table: arms ascending by tag, one br_table target per tag in
  // 0..maxTag (absent tags take the default), then the arms themselves —
  // innermost arm first, each ending `br <depth of $out>` except the
  // outermost, which falls through to the tail.
  // One arm per tag, FIRST registration wins: the compare chain this table
  // replaced tested its branches in registration order, so an arm sharing
  // an earlier arm's tag was unreachable — it never answered a death. The
  // flat builds can register such a duplicate (their wire carriers mint
  // alongside the ordinary defs; the flat Point source produced [16, 16]),
  // and the table keeps the chain's exact answer: the first arm's disposal,
  // the dead duplicate dropped.
  const firstArmByTag = new Map<number, DropArm>();
  for (const a of arms) if (!firstArmByTag.has(a.tag)) firstArmByTag.set(a.tag, a);
  const tableArms = [...firstArmByTag.values()].sort((a, b) => a.tag - b.tag);
  const armTags = tableArms.map((a) => a.tag);
  const maxTag = armTags.length > 0 ? (armTags[armTags.length - 1] as number) : -1;
  const rank = new Map<number, number>(armTags.map((t, i) => [t as number, i]));
  const P = armTags.length;
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // $out — every arm's br lands past this
  for (let r = 0; r < P; r++) {
    w.byte(OP_BLOCK).byte(BLOCK_VOID); // $arm_r (r = 0 outermost … P-1 innermost)
  }
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // $dflt
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_BR_TABLE);
  w.u32(maxTag + 1); // the target vector's count
  for (let t = 0; t <= maxTag; t++) {
    // target[t] = depth of arm t's block from here = P - rank(t); an absent
    // tag's entry is the default depth.
    const r = rank.get(t);
    w.u32(r === undefined ? 0 : P - r);
  }
  w.u32(0); // default: $dflt (abandon)
  w.byte(OP_END); // $dflt
  // The default arm's body: nothing — objSize stays 0, the tail abandons.
  w.byte(OP_BR).u32(P); // to $out
  for (let r = P - 1; r >= 0; r--) {
    w.byte(OP_END); // close $arm_r — its body follows
    (tableArms[r] as DropArm).emit();
    if (r > 0) w.byte(OP_BR).u32(r); // from inside $arm_(r-1), $out is r deep
  }
  w.byte(OP_END); // $out — arm 0 fell through; every other arm br'd here

  // Recycle the block only when it was NOT weakly reachable at death (flag
  // 0): decrement g_live_objects and push it to its size-class free list.
  // A flagged block keeps its memory addressable until some rho_weak_drop
  // retires it — and if that retirement already happened during this walk
  // (another dying block dropped the last weak reference), the nested
  // weak_drop pushed the block to the free list itself, so the flag makes
  // the walk skip a second recycle. objSize == 0 means an unknown tag —
  // abandon, never misclassify.
  //
  // A gc build marks the registry entry DEAD here — the block has left the
  // strong graph forever, whatever the weak flag says (a weak-retained
  // block's later retirement needs no registry write). The trailer rides the
  // CLASS END — the capacity the allocator reserved for this block, computed
  // through the same ladder `rho_alloc` used — so the write lands on the
  // same two words every life of the block used (see the registry section's
  // class-end law). The store is skipped for an unknown tag (size 0), whose
  // entry the collector then treats as stale by the same marker it cannot
  // write — impossible for a well-formed heap, defensively abandoned either
  // way. The free-list push size ends up the exact class size, which
  // classifies back into the block's own class.
  if (gcEmit) {
    // size = (objSize + 7) & -8: the aligned logical size...
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_I32_CONST).s32(7);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(-8);
    w.byte(OP_I32_AND);
    w.byte(OP_LOCAL_SET).u32(8);
    // if size != 0 (an unknown tag abandons): size += GC_REG_BYTES — the
    // allocation request the class ladder saw — then the class end.
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
    w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
    w.byte(OP_LOCAL_SET).u32(8);
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_I32_CONST).s32(4);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_END);
  }
  // Hook modules restore the block's strong count to 0 first: the block was
  // parked at -1 while pending (the dying marker), and a later rho_weak_drop
  // retires it only against a true 0. With the marker law, a nested
  // weak_drop could not retire it mid-walk — so the flagged branch now also
  // answers "did the last weak die while the block sat pending?": weak == 0
  // means nobody is coming to retire it later, and the walk recycles here
  // (the same live-- and free-list push rho_weak_drop would have done).
  // A module without hooks keeps the exact plain shape.
  w.byte(OP_LOCAL_GET).u32(9);
  if (hasDropHooks) {
    w.byte(OP_IF).byte(BLOCK_VOID);
    // *(cur + 0) = 0 — the pending period is over; weak owns retirement now.
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    // weak == 0: the last weak reference died while the block was pending —
    // retire it here.
    w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(4);
    w.byte(OP_I32_EQZ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_SUB);
    w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitStatsFreeCall(w, 8);
    emitFreeListPush(w, 10, 8, 1, 4);
    w.byte(OP_END);
    w.byte(OP_END);
    w.byte(OP_ELSE);
  } else {
    w.byte(OP_I32_EQZ);
    w.byte(OP_IF).byte(BLOCK_VOID);
  }
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitStatsFreeCall(w, 8);
  emitFreeListPush(w, 10, 8, 1, 4);
  w.byte(OP_END);
  w.byte(OP_END);

  w.byte(OP_BR).u32(0); // next walk iteration
  w.byte(OP_END).byte(OP_END); // end loop, end block
  w.byte(OP_END); // end if rc == 0
  w.byte(OP_END); // end fn
  return w.bytes;
}
