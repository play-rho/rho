// The composite-key hash-table operations (ordinals 62+), moved verbatim from wasm/emit.ts.

import { BLOCK_VOID, OP_CALL, OP_END, OP_I32_ADD, OP_I32_CONST, OP_I32_LOAD, OP_I32_LT_S, OP_I32_LT_U, OP_I32_STORE, OP_I32_STORE8, OP_I32_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_RETURN, loadOp, storeOp } from "./ops.js";
import { ByteWriter, ValType, valTypeByte } from "../encoder.js";
import { FN_RHO_ALLOC, FN_RHO_DROP, FN_RHO_DUP } from "./ordinals.js";
import { HT_CTRL_TOMB, HT_LEN, HT_SLOT_CTRL, HT_SLOT_KEY, HT_SLOT_VAL } from "./layout.js";
import { HtInsertLocals, emitHtBumpMod, emitHtGrow, emitHtLoadHeader, emitHtProbe, emitHtWriteEntry, htScratch } from "./hashtable.js";
import { SlotWidth, WORD_SLOT } from "./collections.js";
import { TYPE_TAG_OFFSET } from "../../types.js";
import { TypeTable, encodeLocals } from "./typetable.js";
import { emitAllocSiteArg } from "./alloc.js";
import { rt } from "./state.js";

// ---------------------------------------------------------------------------
// Composite-key hash-table operations (`*_c`, ordinals 62+).
//
// The structural-key law: the compiler stages every operation before it
// reaches the runtime — the key's deep copy (`K.clone`, so a later write
// through the caller's reference cannot corrupt the table), the cached hash
// (`K.hash`, the synthesized member walk) and the eq closure (`K.eq` as a fn
// value over a capture-less reference thunk). The runtime sees a heap object
// pointer in the key field and everything else the scalar twins do: same
// slot layout, same probe discipline (hash first, then the full-key eq —
// here through the closure dispatch emitHtProbe carries), same growth, same
// RC chain. The twins' key modes (raw words, string, Bytes) have no meaning
// here and the key is ALWAYS heap, so the kStr/kHeap params disappear; the
// eq closure is consumed like the receiver.
//
// Param layouts (the twins' layouts minus the dropped key params, the hash
// and eq slots taking their place):
//   set:        0=m 1=k 2=h 3=eq 4=v 5=vHeap
//   get:        0=m 1=k 2=h 3=eq 4=vHeap 5=optTypeId 6=optSize
//   has:        0=m 1=k 2=h 3=eq          (set_has shares the body)
//   remove:     0=m 1=k 2=h 3=eq 4=vHeap  (set_remove: no vHeap)
//   set_add:    0=s 1=e 2=h 3=eq
// The eq dispatch's type — (env, key, key) -> i32, the reference thunk's
// shape — interns at body-build time; the type section serializes after
// every body, so the index is stable.
// ---------------------------------------------------------------------------

/** The (env, key, key) -> i32 closure-dispatch signature one `_c` body calls through. */
export function compositeEqCallType(types: TypeTable): number {
  return types.intern([ValType.I32, ValType.I32, ValType.I32], [ValType.I32]);
}

/** Cache the caller's hash param, forcing it past the two slot sentinels. */
export function emitCompositeKeyHash(w: ByteWriter, hParam: number, dst: number): void {
  w.byte(OP_LOCAL_GET).u32(hParam).byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dst).byte(OP_I32_CONST).s32(2).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(2).byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_END);
}

/** Drop the eq closure (param `eq`) and the receiver (param 0) — the shared tail. */
export function emitCompositeTail(w: ByteWriter, eq: number): void {
  w.byte(OP_LOCAL_GET).u32(eq).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
}

/** The stored-key/fn-index locals the composite probe needs, per body. */
export interface CompositeProbeLocals {
  stored: number;
  fnIdx: number;
}

/** Emit `rho_map_set_c(m, k, h, eq, v, vHeap)`; `v` rides `valueSlot`'s width. */
export function emitCompositeMapSetBody(valueSlot: SlotWidth, eqType: () => number): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=k, 2=h, 3=eq, 4=v (i32 | i64 | f64), 5=vHeap
  // locals: 6=h, 7=cap, 8=data, 9=idx, 10=slot, 11=ctrl, 12=tomb, 13=found,
  //         14=stored, 15=fnIdx, 16=newCap, 17=newData, 18=i, 19=used, 20=live,
  //         21=j, 22=rslot, 23=rctrl, 24=dslot, 25=zero, then htScratch: 26..33
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(28).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 6, cap: 7, data: 8, idx: 9, slot: 10, ctrl: 11, tomb: 12, found: 13, eq: -1,
    newCap: 16, newData: 17, i: 18, used: 19, live: 20, j: 21, rslot: 22, rctrl: 23, dslot: 24,
    ...htScratch(26),
  };
  const probeLocals: CompositeProbeLocals = { stored: 14, fnIdx: 15 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, vWide, { eqClo: 3, ...probeLocals, eqType }, true);

  // Found — the in-place update law: the slot keeps its control word, its
  // STORED key (the copy the insert staged — the incoming deep copy dies)
  // and its position; only the value word changes.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  emitHtBumpMod(w, 0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(4);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(HT_SLOT_VAL);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(HT_SLOT_VAL);
  }
  emitCompositeTail(w, 3);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Not found: grow first if an empty-slot insert would pass the load factor.
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, valueSlot);
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(25);
  emitHtWriteEntry(w, L, 1, 25, 4, valueSlot);
  emitHtBumpMod(w, 0);
  emitCompositeTail(w, 3);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_map_get_c(m, k, h, eq, vHeap, optTypeId, optSize) -> optPtr`. */
export function emitCompositeMapGetBody(valueSlot: SlotWidth, eqType: () => number): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=k, 2=h, 3=eq, 4=vHeap, 5=optTypeId, 6=optSize
  // locals: 7=h, 8=cap, 9=data, 10=idx, 11=slot, 12=ctrl, 13=tomb, 14=found,
  //         15=stored, 16=fnIdx, 17=opt, 18=val (slot width), 19=used, then
  //         htScratch: 20..27
  const w = new ByteWriter();
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(13).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 7, cap: 8, data: 9, idx: 10, slot: 11, ctrl: 12, tomb: 13, found: 14, eq: -1,
    used: 19, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(20),
  };
  const probeLocals: CompositeProbeLocals = { stored: 15, fnIdx: 16 };

  // The Option allocates up front under the None packing (variant 1 in the
  // tag word's high half).
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(17);

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, vWide, { eqClo: 3, ...probeLocals, eqType });

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
    // Heap value: bump its refcount; the table keeps its own. (An 8-byte
    // value is always scalar, so the wide body omits this branch.)
    w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(18).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_END);
  }
  // Some: tag word = optTypeId (variant 0), payload at +12 (an 8-byte value
  // keeps its 8-aligned slot at +16, exactly what the layout lays out).
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(18);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(16);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(12);
  }
  w.byte(OP_END);

  // The key copy was handed over on every path; the closure and the receiver
  // likewise.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_get_co(m, k, h, eq) -> (tag, value)` — the composite-key
 * lookup's INLINE Option flavor (the result Option type is an inline enum,
 * EnumDef.inline): the found/not-found answer is the flat tag word
 * (0 = Some, 1 = None, the plain variant indexes) followed by the value
 * itself, pushed as two wasm results the caller collects into the Option
 * group's own consecutive locals. No allocation anywhere — the stored key
 * clone was handed over, the eq closure and the receiver drop in the tail.
 * The value is always a scalar on this flavor (an inline Option's payload
 * is non-heap), so no dup and no vHeap parameter.
 */
export function emitCompositeMapGetInlineBody(valueSlot: SlotWidth, eqType: () => number): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=k, 2=h, 3=eq
  // locals: 4=h, 5=cap, 6=data, 7=idx, 8=slot, 9=ctrl, 10=tomb, 11=found,
  //         12=stored, 13=fnIdx, 14=val (slot width), 15=used, 16=tag, then
  //         htScratch: 17..24
  const valLocal = 14;
  const tagLocal = 16;
  const w = new ByteWriter();
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(13).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 4, cap: 5, data: 6, idx: 7, slot: 8, ctrl: 9, tomb: 10, found: 11, eq: -1,
    used: 15, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(17),
  };
  const probeLocals: CompositeProbeLocals = { stored: 12, fnIdx: 13 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, vWide, { eqClo: 3, ...probeLocals, eqType });

  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  }
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_LOCAL_GET).u32(L.found);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(tagLocal);
  // The key copy was handed over on every path; the closure and the receiver
  // likewise.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(tagLocal);
  w.byte(OP_LOCAL_GET).u32(valLocal);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_map_has_c(m, k, h, eq) -> i32` (set_has shares the body). */
export function emitCompositeMapHasBody(wideTable: boolean, eqType: () => number): Uint8Array {
  // params: 0=m, 1=k, 2=h, 3=eq
  // locals: 4=h, 5=cap, 6=data, 7=idx, 8=slot, 9=ctrl, 10=tomb, 11=found,
  //         12=stored, 13=fnIdx, 14=used, then htScratch: 15..22
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(19).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 4, cap: 5, data: 6, idx: 7, slot: 8, ctrl: 9, tomb: 10, found: 11, eq: -1,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(15),
  };
  const probeLocals: CompositeProbeLocals = { stored: 12, fnIdx: 13 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, wideTable, { eqClo: 3, ...probeLocals, eqType });

  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_remove_c(m, k, h, eq, vHeap) -> i32` and its set twin
 * `rho_set_remove_c(s, e, h, eq) -> i32`: the probe plus the removal — a
 * present key's slot tombstones, its stored copy and its value release, len
 * counts out, and only that path counts a mutation.
 */
export function emitCompositeRemoveBody(wideTable: boolean, eqType: () => number, vHeap: number | null): Uint8Array {
  // params: 0=m, 1=k, 2=h, 3=eq, (4=vHeap for the map form)
  // locals from 4 (set) or 5 (map): h, cap, data, idx, slot, ctrl, tomb,
  // found, stored, fnIdx, used, then htScratch at base + 11..base + 18
  const base = vHeap === null ? 4 : 5;
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(19).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: base, cap: base + 1, data: base + 2, idx: base + 3, slot: base + 4, ctrl: base + 5,
    tomb: base + 6, found: base + 7, eq: -1,
    used: base + 10, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(base + 11),
  };
  const probeLocals: CompositeProbeLocals = { stored: base + 8, fnIdx: base + 9 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, wideTable, { eqClo: 3, ...probeLocals, eqType });

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Only a PRESENT key's removal is a counted mutation: removing an absent
  // key changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  // Release the entry's stored key copy (always a heap object) and value.
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  if (vHeap !== null && !wideTable) {
    w.byte(OP_LOCAL_GET).u32(vHeap).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_END);
  // The incoming key copy was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_set_add_c(s, e, h, eq)` — the insert-only table twin. */
export function emitCompositeSetAddBody(eqType: () => number): Uint8Array {
  // params: 0=s, 1=e, 2=h, 3=eq
  // locals: 4=h, 5=cap, 6=data, 7=idx, 8=slot, 9=ctrl, 10=tomb, 11=found,
  //         12=stored, 13=fnIdx, 14=newCap, 15=newData, 16=i, 17=used, 18=live,
  //         19=j, 20=rslot, 21=rctrl, 22=dslot, 23=zero, then htScratch: 24..31
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(28).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 4, cap: 5, data: 6, idx: 7, slot: 8, ctrl: 9, tomb: 10, found: 11, eq: -1,
    newCap: 14, newData: 15, i: 16, used: 17, live: 18, j: 19, rslot: 20, rctrl: 21, dslot: 22,
    ...htScratch(24),
  };
  const probeLocals: CompositeProbeLocals = { stored: 12, fnIdx: 13 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, false, { eqClo: 3, ...probeLocals, eqType }, true);

  // Already present: the incoming copy dies, the table keeps its own.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, WORD_SLOT); // set elements ride the key field: always word slots
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(23);
  emitHtWriteEntry(w, L, 1, 23, null, WORD_SLOT);
  // Only a NEW element is a counted mutation: adding an element the set
  // already holds changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  emitCompositeTail(w, 3);
  w.byte(OP_END);
  return w.bytes;
}
