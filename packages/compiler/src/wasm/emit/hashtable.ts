// The hash-table runtime: xxhash slot hashing, the probe/grow limbs and the map/set bodies, moved verbatim from wasm/emit.ts.

import { BLOCK_VOID, CLOSURE_FN_SLOT_OFFSET, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_CALL_INDIRECT, OP_ELSE, OP_END, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GE_U, OP_I32_GT_S, OP_I32_GT_U, OP_I32_LOAD, OP_I32_LOAD8_U, OP_I32_LT_S, OP_I32_LT_U, OP_I32_MUL, OP_I32_OR, OP_I32_SHR_U, OP_I32_STORE, OP_I32_STORE8, OP_I32_SUB, OP_I32_WRAP_I64, OP_I32_XOR, OP_I64_ADD, OP_I64_CONST, OP_I64_EXTEND_I32_U, OP_I64_LOAD, OP_I64_MUL, OP_I64_ROTL, OP_I64_SHR_U, OP_I64_XOR, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_LOOP, OP_RETURN, OP_SELECT, loadOp, storeOp } from "./ops.js";
import { ByteWriter, ValType, valTypeByte } from "../encoder.js";
import { FN_RHO_ALLOC, FN_RHO_BYTES_EQ_BORROW, FN_RHO_DROP, FN_RHO_DUP, FN_RHO_HASH, FN_RHO_RAW_ALLOC, FN_RHO_STR_EQ_BORROW } from "./ordinals.js";
import { HT_CAP, HT_CTRLS, HT_CTRL_LIVE, HT_CTRL_OCC, HT_CTRL_TOMB, HT_DATA, HT_GROUP, HT_INIT_CAP, HT_LEN, HT_LOAD_FACTOR_NUM, HT_MOD, HT_OBJ_SIZE, HT_SLOT_CTRL, HT_SLOT_KEY, HT_SLOT_SIZE, HT_SLOT_SIZE8, HT_SLOT_SIZE_FIELD, HT_SLOT_VAL, HT_USED, SCRATCH_KEY, STR_DATA, STR_LEN, htCtrlBytes } from "./layout.js";
import { SlotWidth, WORD_SLOT } from "./collections.js";
import { TYPE_TAG_OFFSET } from "../../types.js";
import { emitAllocSiteArg, emitFreeListPush } from "./alloc.js";
import { encodeLocals } from "./typetable.js";
import { rt } from "./state.js";

// ---------------------------------------------------------------------------
// Hash-table runtime (Maps and Sets): open addressing with linear probing
// over a per-slot control-byte array, probed through two start-slot fast
// paths and a displaced byte walk.
//
// `rho_hash(data, len)` mixes `len` bytes at `data` eight at a time: one
// 64-bit accumulator per 8-byte little-endian load (wasm linear-memory loads
// are little-endian by spec, so the byte order is engine-independent), one
// xxhash64 round `acc = rotl(acc + chunk * P1, 31) * P2` per chunk, two
// overlapping in-bounds u32 tail rounds (a byte-at-a-time tail only below
// four bytes), and the xxhash64 avalanche finalizer over `acc ^ (len * P3)`
// before the fold to i32. Integer wasm ops are exactly
// defined (no floating point), so every engine answers the same value; the
// slot ORDER that depends on it is deterministic within a toolchain version
// and unspecified across ones (the documented law). The stored control word
// is the cached hash, forced to >= 2 so 0 and 1 stay reserved as the empty
// and tombstone sentinels; its top seven bits also live in the per-slot
// control byte (see HT_CTRLS) the probe reads. Lookups compare
// full keys, never just hashes: string keys via `rho_str_eq_borrow`, others
// by both 32-bit halves.
//
// Calling convention: every key-taking runtime function receives the key as
// two i32 params (lo, hi). Values narrower than 64 bits ride the low half with
// the high half zero; i64 keys are split from their i64 local by the emitter
// (see `IrArgConv`). Wide map values arrive as one wide param — i64 for the
// `8` variants, f64 for the `8f` ones — and live in the value slot at +12.
// ---------------------------------------------------------------------------

// The xxhash64 primes, spelled as their signed i64 readings for s64().
export const HT_HASH_P1 = BigInt.asIntN(64, 0x9e3779b185ebca87n);
export const HT_HASH_P2 = BigInt.asIntN(64, 0xc2b2ae3d27d4eb4fn);
export const HT_HASH_P3 = BigInt.asIntN(64, 0x165667b19e3779f9n);
export const HT_HASH_P5 = BigInt.asIntN(64, 0x27d4eb2f165667c5n);
export const HT_HASH_AVAL2 = BigInt.asIntN(64, 0xc2b2ae3d27d4eb4fn);
export const HT_HASH_AVAL3 = BigInt.asIntN(64, 0x165667b19e3779f9n);

/**
 * One xxhash64 round on the accumulator in local `h`: `h = rotl(h + chunk * P1, 31) * P2`.
 * The chunk (i64) sits on the operand stack when this runs.
 */
export function emitHashRound(w: ByteWriter, h: number): void {
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_LOCAL_GET).u32(h);
  w.byte(OP_I64_ADD);
  w.byte(OP_I64_CONST).s64(31n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P2);
  w.byte(OP_I64_MUL);
  w.byte(OP_LOCAL_SET).u32(h);
}

/** Emit `rho_hash(data: i32, len: i32) -> i32`: eight bytes a step, xxhash64-style. */
export function emitRhoHashBody(): Uint8Array {
  // params: 0 = data, 1 = len; locals: 2 = h (i64), 3 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I64, ValType.I32]));
  // h = seed ^ (len * P3): the length joins the state up front, so the final
  // fold cannot blur two lengths' tails into the same value.
  w.byte(OP_I64_CONST).s64(BigInt.asIntN(64, 0x9e3779b185ebca87n));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P3);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(3);
  // 8-byte chunks, little-endian loads at 1-byte alignment (no address
  // pairing assumed): five ops per eight bytes.
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GT_U).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I64_LOAD).u32(0).u32(0);
  emitHashRound(w, 2);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // The tail, two overlapping in-bounds u32 rounds instead of a byte walk:
  // one at the cursor when four bytes remain, then one at `data + len - 4`
  // (both loads lie fully inside the buffer, and the overlap is just more
  // mixing) — every length past three bytes rides the same short critical
  // path. `h = rotl(h ^ (word * P1), 23) * P2 + P3` per round.
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // B_T4
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_SUB).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_U).byte(OP_BR_IF).u32(0);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(0).u32(0).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_I64_CONST).s64(23n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P2);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P3);
  w.byte(OP_I64_ADD);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END); // B_T4
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // B_TL
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_BR_IF).u32(0);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(0);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(4).byte(OP_I32_SUB).byte(OP_I32_LOAD).u32(0).u32(0).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_I64_CONST).s64(23n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P2);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P3);
  w.byte(OP_I64_ADD);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END); // B_TL
  // 1-3 tail bytes (only a length below four reaches here).
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P5);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_I64_CONST).s64(11n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // The xxhash64 avalanche over `h ^ len`: three xor-shift/multiply rounds
  // spread the folded lanes across both 32-bit halves, so the slot mask's low
  // bits and the control byte's high seven both read well-mixed state.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I64_EXTEND_I32_U).byte(OP_LOCAL_GET).u32(2).byte(OP_I64_XOR).byte(OP_LOCAL_SET).u32(2);
  for (const [shift, prime] of [[33n, HT_HASH_AVAL2], [29n, HT_HASH_AVAL3], [32n, null]] as const) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I64_CONST).s64(shift);
    w.byte(OP_I64_SHR_U);
    w.byte(OP_I64_XOR);
    if (prime !== null) {
      w.byte(OP_I64_CONST).s64(prime);
      w.byte(OP_I64_MUL);
    }
    w.byte(OP_LOCAL_SET).u32(2);
  }
  // Fold to i32: the two well-mixed halves xor together.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_WRAP_I64);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I64_CONST).s64(32n).byte(OP_I64_SHR_U).byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_XOR);
  w.byte(OP_END);
  return w.bytes;
}

/** Local slots the shared hash-table probe emitter reads and writes. */
export interface HtProbeLocals {
  h: number;
  cap: number;
  data: number;
  /** The control-byte array pointer (the object's HT_CTRLS word). */
  ctrls: number;
  idx: number;
  slot: number;
  ctrl: number;
  tomb: number;
  found: number;
  eq: number;
  // The walk's scratch words. The bodies declare one slot per name; the
  // byte-walk probe uses ctrls, mask (the slot's control byte), won,
  // stopFrom and — on insert paths — newCtrl, and leaves the rest unwritten
  // (slots of the group-scan design this walk replaced; kept so the bodies'
  // local layouts stay put).
  /** The walked slot's control byte (empty/tombstone test). */
  mask: number;
  spill: number;
  cand: number;
  /** The walk's stop: the first empty slot's index (-1 until found). */
  won: number;
  /** The key's own slot index (the fast paths' address). */
  stopFrom: number;
  first: number;
  /** Shares newCtrl's slot, see htScratch. */
  word: number;
}

/** Local slots the shared insert path needs beyond the probe. */
export interface HtInsertLocals extends HtProbeLocals {
  /** The map/set object pointer local. */
  obj: number;
  used: number;
  newCap: number;
  newData: number;
  /** The grown table's control-byte array. */
  newCtrl: number;
  i: number;
  live: number;
  j: number;
  rslot: number;
  rctrl: number;
  dslot: number;
}

/**
 * The eight extra locals every probing body allocates for the control-byte
 * scan, at consecutive indices from `first`. `word` (the scan's word cursor)
 * and `newCtrl` (the grown table's control-byte array) are ONE slot: the
 * probe completes before the grow step runs in every body, so the cursor is
 * dead exactly when the fresh array's pointer moves in.
 */
export function htScratch(first: number): Pick<HtInsertLocals, "ctrls" | "mask" | "spill" | "cand" | "won" | "stopFrom" | "first" | "newCtrl" | "word"> {
  return {
    ctrls: first,
    mask: first + 1,
    spill: first + 2,
    cand: first + 3,
    won: first + 4,
    stopFrom: first + 5,
    first: first + 6,
    newCtrl: first + 7,
    word: first + 7,
  };
}

/**
 * Emit the FNV-1a hash of `key` into local `dst`. The key mode selects what
 * the (lo, hi) pair carries: 1 = a string object (its bytes are inline at
 * +20), 2 = a Bytes object (its data buffer rides a pointer at +20), and 0 =
 * a raw 8-byte staging of (lo, hi). The result is forced to >= 2 so the
 * empty/tombstone sentinels stay free.
 */
export function emitComputeKeyHash(w: ByteWriter, keyLo: number, keyHi: number, isStr: number, dst: number): void {
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_I32_CONST).s32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  // String key: hash(ptr + STR_DATA, *(ptr + STR_LEN)).
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_LOAD).u32(2).u32(STR_LEN);
  w.byte(OP_CALL).u32(rt(FN_RHO_HASH));
  w.byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_IF).byte(BLOCK_VOID);
  // Bytes key: the data buffer is indirect — hash(*(ptr + 20), *(ptr + 12)).
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_LOAD).u32(2).u32(12);
  w.byte(OP_CALL).u32(rt(FN_RHO_HASH));
  w.byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_ELSE);
  // Raw key: hash the 8 bytes staged at SCRATCH_KEY.
  w.byte(OP_I32_CONST).s32(SCRATCH_KEY).byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_KEY).byte(OP_LOCAL_GET).u32(keyHi).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(SCRATCH_KEY).byte(OP_I32_CONST).s32(8);
  w.byte(OP_CALL).u32(rt(FN_RHO_HASH));
  w.byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(dst).byte(OP_I32_CONST).s32(2).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(2).byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_END);
}

/**
 * Push 1 when the key held by `a` equals the incoming (kLo, kHi) key. Side `a`
 * is either a slot address (its key lives at +4/+8) or two local indices. The
 * key mode picks the comparison: 1 = string objects compared inline, 2 = Bytes
 * objects compared through their indirect buffers, 0 = the raw (lo, hi) words.
 */
export function emitKeyEq64(
  w: ByteWriter,
  a: { slot: number } | { lo: number; hi: number },
  kLo: number,
  kHi: number,
  isStr: number,
): void {
  const pushALo = (): void => {
    if ("slot" in a) {
      w.byte(OP_LOCAL_GET).u32(a.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY);
    } else {
      w.byte(OP_LOCAL_GET).u32(a.lo);
    }
  };
  const pushAHi = (): void => {
    if ("slot" in a) {
      w.byte(OP_LOCAL_GET).u32(a.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY + 4);
    } else {
      w.byte(OP_LOCAL_GET).u32(a.hi);
    }
  };
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_I32_CONST).s32(1).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(ValType.I32);
  pushALo();
  w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_STR_EQ_BORROW));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_IF).byte(ValType.I32);
  pushALo();
  w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_BYTES_EQ_BORROW));
  w.byte(OP_ELSE);
  pushALo();
  w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_I32_EQ);
  pushAHi();
  w.byte(OP_LOCAL_GET).u32(kHi).byte(OP_I32_EQ);
  w.byte(OP_I32_AND);
  w.byte(OP_END);
  w.byte(OP_END);
}

/** Load cap, data, the control-byte array and used from the collection object. */
export function emitHtLoadHeader(w: ByteWriter, L: HtInsertLocals): void {
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(L.cap);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(L.data);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_CTRLS).byte(OP_LOCAL_SET).u32(L.ctrls);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_USED).byte(OP_LOCAL_SET).u32(L.used);
}


/**
 * Linear probe for the (kLo, kHi) key with cached hash `h`. Two start-slot
 * fast paths settle the common probe without walking: the start slot's
 * cached-hash word matching h is a candidate hit (the key check decides; a
 * false word match falls through), and the start slot's empty byte answers
 * a miss — nothing on the probe sequence sits past it — and hands an insert
 * its write slot (no tombstone can precede the sequence's first slot). The
 * displaced walk reads the control-BYTE array one slot a step — the compact
 * array is the walk's only resident, so empty and tombstone tests never
 * touch the slot array; the slot's cached-hash word loads only when the
 * byte says occupied.
 *
 * Afterwards either `found` = 1 and `slot`/`idx` address the matching slot,
 * or `slot`/`idx` address the empty slot where the walk stopped, and `tomb`
 * holds the first tombstone on the sequence (-1 when none) — the contract
 * the insert paths' tombstone-reuse law keeps (idx is the resolved slot's
 * index on every exit path: the remove paths tombstone the control BYTE at
 * `ctrls + idx`). An occupied run is always followed by an empty slot
 * (used <= 0.75 * cap), so the walk terminates.
 *
 * `composite` switches the probe to the structural-key law: the incoming key
 * is a heap object pointer, the slot's key field holds the stored copy's
 * pointer, and the full-key equality dispatches through the eq closure the
 * caller staged — the answer still lands on the operand stack, exactly where
 * emitKeyEq64 leaves it.
 */
export function emitHtProbe(
  w: ByteWriter,
  L: HtProbeLocals,
  kLo: number,
  kHi: number,
  isStr: number,
  wideTable: boolean,
  composite?: { eqClo: number; stored: number; fnIdx: number; eqType: () => number },
  trackTomb = false,
): void {
  const slotSize = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  // The walk starts at the start slot; the first empty byte per the cyclic
  // sequence is the stop, so an empty byte between the group base and the
  // start slot must never gate it (the displaced probe walks from the key's
  // own slot, not the group).
  w.byte(OP_LOCAL_GET).u32(L.h).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.stopFrom);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L.found);
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(L.tomb);
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(L.won);
  // The start slot settles the common probe without walking, the two laws
  // the old per-slot probe's first iteration carried:
  //  - the start slot holds this exact hash word: the key check decides (a
  //    hit answers before the scan runs; a false byte-word match falls in),
  //  - the start slot is empty: nothing on the probe sequence sits past it,
  //    so this is the whole answer for a miss and the write slot for an
  //    insert (no tombstone can precede the sequence's first slot).
  // Only a displaced key — an occupied start slot that is not the key —
  // pays the walk. B_PROBE wraps everything: the fast paths branch out of
  // it (depths 2 and 1), and the walk's two exits — the found break and the
  // empty stop — land after it unchanged.
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // B_PROBE
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  // Fast path 1: the start slot's cached hash word matches.
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  if (composite !== undefined) {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_LOCAL_SET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_I32_LOAD).u32(2).u32(CLOSURE_FN_SLOT_OFFSET).byte(OP_LOCAL_SET).u32(composite.fnIdx);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.stored).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.eqClo);
    w.byte(OP_LOCAL_GET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(kLo);
    w.byte(OP_LOCAL_GET).u32(composite.fnIdx);
    w.byte(OP_CALL_INDIRECT).u32(composite.eqType()).byte(0x00); // table 0
  } else {
    emitKeyEq64(w, { slot: L.slot }, kLo, kHi, isStr);
  }
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(L.found);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(2); // eq-if < hash-if < B_PROBE
  w.byte(OP_END);
  w.byte(OP_END);
  // Fast path 2: the start slot's control byte is empty.
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.won);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(1); // empty-if < B_PROBE
  w.byte(OP_END);
  // The displaced probe walks the control-BYTE array one slot a step — the
  // compact array is the walk's only resident (empty and tombstone tests
  // never touch the slot array; the cached-hash word loads only when the
  // byte says the slot may hold the key). The stop is the first empty byte,
  // the tombstone pick the first 0x01 byte before it, exactly the old
  // per-slot walk's laws.
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID); // B_SCAN > L_SCAN
  // byte = ctrls[idx]: 0 = empty (the stop), 1 = tombstone, else occupied.
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_LOCAL_TEE).u32(L.mask).byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Empty: nothing on the probe sequence sits past it — the whole answer.
  w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_LOCAL_SET).u32(L.won);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  w.byte(OP_BR).u32(2); // empty-if < L_SCAN < B_SCAN
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  // Occupied: the cached-hash word filters before any key equality runs.
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  if (composite !== undefined) {
    // Structural-key equality: the stored key is a heap object pointer (the
    // slot key field's low half) and the synthesized eq dispatches through
    // the closure object the caller staged. The closure ABI hands the env
    // OWNED (the thunk drops it on return), so the env rides one rho_dup;
    // both keys ride owned references too (one rho_dup each — the eq
    // function is a plain function whose parameters die at return, so the
    // table's copy and the caller's copy each keep their own count).
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_LOCAL_SET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_I32_LOAD).u32(2).u32(CLOSURE_FN_SLOT_OFFSET).byte(OP_LOCAL_SET).u32(composite.fnIdx);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.stored).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.eqClo);
    w.byte(OP_LOCAL_GET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(kLo);
    w.byte(OP_LOCAL_GET).u32(composite.fnIdx);
    w.byte(OP_CALL_INDIRECT).u32(composite.eqType()).byte(0x00); // table 0
  } else {
    emitKeyEq64(w, { slot: L.slot }, kLo, kHi, isStr);
  }
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(L.found);
  // idx already addresses the walked slot — the remove paths tombstone the
  // control BYTE at ctrls + idx (the old per-slot probe's contract: idx is
  // the resolved slot's index on every exit path).
  w.byte(OP_BR).u32(3); // eq-if < hash-if < L_SCAN < B_SCAN
  w.byte(OP_END);
  w.byte(OP_END);
  // First tombstone on the sequence (insert paths only).
  if (trackTomb) {
    w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
    w.byte(OP_LOCAL_GET).u32(L.mask).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_EQ);
    w.byte(OP_I32_AND);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_LOCAL_SET).u32(L.tomb);
    w.byte(OP_END);
  }
  // Advance one slot along the probe sequence.
  w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(0); // again L_SCAN
  w.byte(OP_END).byte(OP_END).byte(OP_END); // L_SCAN, B_SCAN, B_PROBE
}

/**
 * The insert path's growth step, for a probe that found no tombstone: when
 * (used + 1) would pass the 0.75 load factor, double the table, rehash every
 * live slot (tombstones are dropped, `used` becomes the live count) and
 * re-probe so `idx` addresses a free slot for `h`. `cap`/`data`/`ctrls`/
 * `used` and the object header are updated in place; the fresh slot array is
 * zero-filled (all empty) and the fresh control-byte array rides beside it.
 * `valueSlot` selects the 24-byte wide slot layout (8-byte value at +16,
 * word or wide load/store by its Wasm type) over the 16-byte word-slot one.
 */
export function emitHtGrow(w: ByteWriter, L: HtInsertLocals, valueSlot: SlotWidth): void {
  const vWide = valueSlot.size === 8;
  const slotSize = vWide ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  // if (used + 1) * 4 > cap * 3
  w.byte(OP_LOCAL_GET).u32(L.used).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL);
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(HT_LOAD_FACTOR_NUM).byte(OP_I32_MUL);
  w.byte(OP_I32_GT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);

  // newCap = cap * 2; newData = raw_alloc(newCap * slotSize) — zero-filled;
  // newCtrl = raw_alloc(ctrlBytes(newCap)) — zero-filled, all empty bytes.
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(2).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(L.newCap);
  w.byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(L.newData);
  // newCtrl = raw_alloc(newCap >= HT_GROUP ? newCap : HT_GROUP)
  w.byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT);
  w.byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(L.newCtrl);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L.live);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L.i);

  // Rehash: copy each live old slot into its place in the new table.
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.i).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.i).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.rslot);
  w.byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL).byte(OP_LOCAL_SET).u32(L.rctrl);
  // Live slot (ctrl > 1 unsigned; 0 and 1 are the sentinels)?
  w.byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Find an empty slot in the new table from the cached hash, walking the
  // fresh control bytes.
  w.byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.j);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  // Exit at the first EMPTY control byte (0); occupied and tombstone bytes advance.
  w.byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.j);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.newData).byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.dslot);
  // Copy the slot: ctrl word, the control byte, the 8-byte key, the value.
  w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_I32_CONST).s32(25).byte(OP_I32_SHR_U).byte(OP_I32_CONST).s32(HT_CTRL_OCC).byte(OP_I32_OR).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY);
  w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY + 4).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY + 4);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    const st = storeOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(st.op).u32(st.align).u32(HT_SLOT_VAL);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_VAL);
  }
  w.byte(OP_LOCAL_GET).u32(L.live).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.live);
  w.byte(OP_END); // end if live slot
  w.byte(OP_LOCAL_GET).u32(L.i).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.i);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);

  // The old slot array and its control-byte array go back to the free list.
  // Both pushes take their head-address scratch through dead locals — the
  // first push would otherwise clobber L.cap (the old cap this second size
  // still reads), the aliasing the allocator-corruption bug came from.
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_LOCAL_SET).u32(L.rslot); // save old cap
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(L.i);
  emitFreeListPush(w, L.data, L.i, L.j, L.dslot, true);
  // ctrlBytes(oldCap) = oldCap >= HT_GROUP ? oldCap : HT_GROUP
  w.byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(L.i);
  emitFreeListPush(w, L.ctrls, L.i, L.j, L.rctrl, true);

  // Install the new table; tombstones are gone, so used = live.
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_STORE).u32(2).u32(HT_CAP);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.newData).byte(OP_I32_STORE).u32(2).u32(HT_DATA);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_I32_STORE).u32(2).u32(HT_CTRLS);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.live).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  w.byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_LOCAL_SET).u32(L.cap);
  w.byte(OP_LOCAL_GET).u32(L.newData).byte(OP_LOCAL_SET).u32(L.data);
  w.byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_LOCAL_SET).u32(L.ctrls);
  w.byte(OP_LOCAL_GET).u32(L.live).byte(OP_LOCAL_SET).u32(L.used);

  // Re-probe: the fresh table has no tombstones, so walk the control bytes
  // from the cached hash to the first empty slot (0), advancing on every
  // occupied or tombstone byte.
  w.byte(OP_LOCAL_GET).u32(L.h).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);

  w.byte(OP_END); // end load-factor check
}

/**
 * Write the new entry: at the first tombstone when one was passed (the slot
 * count `used` is unchanged), else at the empty slot the probe stopped at
 * (`used` + 1). `len` counts live entries and grows either way. The slot's
 * control byte is written beside the control word, mirroring the occupied
 * state (the tombstone byte the slot may have carried is overwritten). A
 * wide `valueSlot` stores the value at its full width (same +12 offset,
 * 24-byte slot stride).
 */
export function emitHtWriteEntry(w: ByteWriter, L: HtInsertLocals, kLo: number, kHi: number, val: number | null, valueSlot: SlotWidth): void {
  const vWide = valueSlot.size === 8;
  const valOffset = HT_SLOT_VAL;
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(vWide ? HT_SLOT_SIZE8 : HT_SLOT_SIZE).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_CONST).s32(25).byte(OP_I32_SHR_U).byte(OP_I32_CONST).s32(HT_CTRL_OCC).byte(OP_I32_OR).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(kLo).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(kHi).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY + 4);
  if (val !== null) {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(val);
    if (vWide) {
      const st = storeOp(valueSlot.wasm);
      w.byte(st.op).u32(st.align).u32(valOffset);
    } else {
      w.byte(OP_I32_STORE).u32(2).u32(valOffset);
    }
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(valOffset);
  }
  // len += 1
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  // An empty-slot insert occupies one more slot; a tombstone reuse does not.
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.used).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.used);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.used).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  w.byte(OP_END);
}

/**
 * Emit the body shared by `rho_map_new(typeTag)`, `rho_map_new8(typeTag)` and
 * `rho_set_new(typeTag)`: a 32-byte object { len, cap, data, used, slotSize }
 * over an 8-slot zero-filled table. `wideTable` allocates the map's initial
 * slots at the 24-byte wide-value size — every later write in that table uses
 * the same stride, so the initial allocation must match or early inserts
 * would run off the slot array.
 */
export function emitHashTableNewBody(wideTable: boolean): Uint8Array {
  // param: 0 = typeTag; local: 1 = ptr
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  const slotSize = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(HT_INIT_CAP).byte(OP_I32_STORE).u32(2).u32(HT_CAP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(HT_INIT_CAP * slotSize).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_DATA);
  // The control-byte array: one whole group at minimum, zero-filled — free
  // initialization, every byte an empty marker.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(htCtrlBytes(HT_INIT_CAP)).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_CTRLS);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  // Record the slot size for every walker: the drop disposal reads it, since
  // the type tag says which of key/value are heap but not the slot width.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_SIZE_FIELD);
  // Fresh table: generation 0.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_MOD);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/**
 * The largest initial table a capacity hint can pre-size: `2^26` slots is the
 * widest table the doubling chain itself could serve before its slot-byte
 * product (cap * 24 for a wide-value map) would leave i32, so a hint above it
 * lands on the same honest OOM the growth chain would hit — never on a
 * wrapped size.
 */
export const HT_MAX_HINT_CAP = 1 << 26;

/**
 * Emit the body shared by `rho_map_new_cap(typeTag, n)`,
 * `rho_map_new_cap8(typeTag, n)` and `rho_set_new_cap(typeTag, n)`: the plain
 * form's 32-byte object over a zero-filled table pre-sized to the capacity
 * HINT — not a length: the table rounds the clamped hint up to the next power
 * of two (slot addressing masks `h & (cap - 1)`), starting at the plain form's
 * 8-slot starter, and every later growth doubles exactly as before. Fewer or
 * more entries behave identically to the plain form; only the allocation
 * timing moves.
 */
export function emitHashTableNewCapBody(wideTable: boolean): Uint8Array {
  // params: 0 = typeTag, 1 = n; locals: 2 = ptr, 3 = cap
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  const slotSize = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  // cap = n < 8 ? 8 : min(n, HT_MAX_HINT_CAP) — the starter clamp first
  // (negative, zero and small hints take it, exactly the plain form's
  // object), then the product-safety ceiling.
  w.byte(OP_I32_CONST).s32(HT_INIT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(HT_INIT_CAP).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(HT_MAX_HINT_CAP);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(HT_MAX_HINT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_END);
  // Round up to the next power of two: cap--; cap |= cap>>1; ... ; cap++.
  // cap starts at 8 (already a power of two, so the round-up is a no-op
  // there) and never leaves i32 below the ceiling.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(3);
  for (let shift = 1; shift < 32; shift *= 2) {
    w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(shift).byte(OP_I32_SHR_U).byte(OP_I32_OR).byte(OP_LOCAL_SET).u32(3);
  }
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(HT_CAP);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_DATA);
  // The control-byte array, zero-filled (all empty): a whole group at the
  // starter 8-slot table, exactly cap slots above it.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_CTRLS);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  // Record the slot size for every walker: the drop disposal reads it, since
  // the type tag says which of key/value are heap but not the slot width.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_SIZE_FIELD);
  // Fresh table: generation 0.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_MOD);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body shared by the snapshot helpers `rho_set_elems`,
 * `rho_map_keys` and `rho_map_values`:
 *
 *   (obj: i32, elemHeap: i32, arrTag: i32) -> i32
 *
 * The result is a fresh array (built with `arrNew`) holding every live entry
 * of the table in slot order — hash-table order, deliberately unspecified —
 * pushed with `arrPush` (absolute function indices: the word-slot pair for
 * 4-byte entries, or the wide pair matching the entry's Wasm type when the
 * entries are 8-byte scalars).
 * Two widths are independent here: `entry` is the Wasm width of the snapshot
 * element (the map key / set element / map value being copied out), while
 * `wideTable` says whether the table being walked uses the 24-byte wide-value
 * slot layout (a map whose value is i64 or f64). Set elements and map keys ride the
 * 8-byte key field of their slot in either layout; a wide map value lives at
 * +16. Heap-typed entries are `rho_dup`'d into the array, so the snapshot
 * holds its own strong references (wide entries are scalars — no dup); the
 * receiver is dropped like in every other hash-table helper — unless
 * `dropReceiver` is false (the `_b` borrowed variants, picked by the RC pass
 * when the caller provably keeps ownership of the receiver). Empty slots
 * (control 0) and tombstones (control 1) hold nothing and are skipped.
 */
export function emitHashTableSnapshotBody(pickKey: boolean, entry: SlotWidth, wideTable: boolean, arrNew: number, arrPush: number, dropReceiver = true): Uint8Array {
  // params: 0 = obj, 1 = elemHeap, 2 = arrTag
  // locals: 3 = arr, 4 = cap, 5 = data, 6 = i, 7 = slot, 8 = entry (entry width)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(entry.wasm)]));
  const slotStride = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(arrNew).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // slot = data + i * slotStride
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(slotStride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  // Advance the cursor BEFORE any skip branch below: both the empty/tombstone
  // skip and the fall-through rejoin at the loop head, and a skip that
  // bypassed the increment would spin forever on the first empty slot.
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  // skip the slot unless its control word marks a live entry (> 1 unsigned)
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
  w.byte(OP_I32_GT_U);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  // entry = pickKey ? slot.key : slot.val; an 8-byte entry loads the full 8
  // bytes (a set element or map key rides the key field; a wide map value
  // lives at +16 in the wide layout).
  if (entry.size === 8) {
    const ld = loadOp(entry.wasm);
    w.byte(OP_LOCAL_GET).u32(7).byte(ld.op).u32(ld.align).u32(pickKey ? HT_SLOT_KEY : HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(8);
  } else {
    w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(pickKey ? HT_SLOT_KEY : HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(8);
  }
  if (entry.size === 4) {
    // heap entry: bump its refcount so the array owns its own strong
    // reference. rho_dup pops one copy and bumps the count; the leftover
    // stack copy goes back into the local so the void if-block ends with an
    // empty stack. (Wide entries only ever carry scalars: no dup needed.)
    w.byte(OP_LOCAL_GET).u32(1).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(8).byte(OP_LOCAL_GET).u32(8).byte(OP_CALL).u32(rt(FN_RHO_DUP)).byte(OP_LOCAL_SET).u32(8);
    w.byte(OP_END);
  }
  // push takes ownership of the entry and of a dup'd array reference
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_LOCAL_GET).u32(8).byte(OP_CALL).u32(arrPush);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // The receiver was handed over: release it (borrowed variants keep it).
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body shared by the per-slot walker helpers the no-snapshot `for`
 * loops call — `rho_ht_live`, `rho_ht_key`, `rho_ht_val` and their width
 * twins (see the wideDefs registrations):
 *
 *   (m, i [, heap]) -> entry
 *
 * `pick: "ctrl"` answers 1 when slot `i` holds a live entry (control word
 * > HT_CTRL_LIVE - 1 unsigned) and 0 for an empty slot or a tombstone;
 * `pick: "key"` / `"val"` load the slot's entry. The slot address is
 * `m.data + i * m.slotSize` — the stride comes from the object's own +28
 * word, so one body serves the narrow and the wide-value layout alike (the
 * field offsets are fixed across layouts). A narrow entry loads the key
 * field's low half or the value word; an 8-byte entry loads the full field.
 * A narrow heap entry is `rho_dup`'d before it returns when the `heap`
 * parameter is 1 — the returned pointer is OWNED, exactly what the loop
 * variable's binding consumes; an 8-byte entry is always a scalar. The
 * receiver is dropped (the owned forms) or left with the caller (the `_b`
 * borrowed twins — the RC pass picks them where the receiver provably
 * outlives the call). No bounds check: the loop's cursor is bounded by the
 * cap it read at entry, and the modification-generation check at the top of
 * every iteration keeps the table frozen, so cap/data/slots stay valid.
 */
export function emitHtSlotLoad(pick: "ctrl" | "key" | "val", entry: SlotWidth, dropReceiver: boolean): Uint8Array {
  const needsHeapFlag = pick !== "ctrl" && entry.size === 4;
  // params: 0 = m, 1 = i, [2 = heap]; locals: slot, [entry]
  const w = new ByteWriter();
  w.raw(encodeLocals(needsHeapFlag ? [ValType.I32, ValType.I32] : [ValType.I32]));
  const slotL = needsHeapFlag ? 3 : 2;
  // slot = m.data + i * m.slotSize
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_DATA);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD);
  w.byte(OP_I32_MUL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(slotL);
  if (pick === "ctrl") {
    w.byte(OP_LOCAL_GET).u32(slotL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
    w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
    w.byte(OP_I32_GT_U);
  } else {
    const ld = loadOp(entry.wasm);
    w.byte(OP_LOCAL_GET).u32(slotL).byte(ld.op).u32(ld.align).u32(pick === "key" ? HT_SLOT_KEY : HT_SLOT_VAL);
    if (needsHeapFlag) {
      // heap = 1: hand the caller its own strong reference (rho_dup), the
      // table keeps its own. The snapshot bodies follow the same dance.
      const entryL = 4;
      w.byte(OP_LOCAL_SET).u32(entryL);
      w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(entryL).byte(OP_LOCAL_GET).u32(entryL).byte(OP_CALL).u32(rt(FN_RHO_DUP)).byte(OP_LOCAL_SET).u32(entryL);
      w.byte(OP_END);
      w.byte(OP_LOCAL_GET).u32(entryL);
    }
  }
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Count one mutation on the table at `objL`: `mod` += 1 — the generation
 * word a `for` loop records at entry and compares against at the top of
 * every iteration (the fail-fast rule behind TRAP_KIND_MAP_MUTATED in
 * ir.ts). Called only on the paths where the table's walk STRUCTURE changed
 * — a new key's insert, a present key's removal; a no-op add, an overwrite
 * of an existing key (slot and key unchanged), an absent remove and every
 * read leave the counter alone, so they never trip a running loop.
 */
export function emitHtBumpMod(w: ByteWriter, objL: number): void {
  w.byte(OP_LOCAL_GET).u32(objL);
  w.byte(OP_LOCAL_GET).u32(objL);
  w.byte(OP_I32_LOAD).u32(2).u32(HT_MOD);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(HT_MOD);
}

/** Emit `rho_map_set(m, kLo, kHi, v, kStr, kHeap, vHeap)`; `v` rides `valueSlot`'s width. */
export function emitRhoMapSetBody(valueSlot: SlotWidth, dropReceiver = true): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=kLo, 2=kHi, 3=v (i32 | i64 | f64), 4=kStr, 5=kHeap, 6=vHeap
  // locals: 7=h, 8=cap, 9=data, 10=idx, 11=slot, 12=ctrl, 13=tomb, 14=found, 15=eq,
  //         16=newCap, 17=newData, 18=i, 19=used, 20=live, 21=j, 22=rslot, 23=rctrl,
  //         24=dslot, then the probe's scratch (htScratch): 25=ctrls, 26=mask,
  //         27=spill, 28=cand, 29=won, 30=stopFrom, 31=first, 32=newCtrl
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(26).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 7, cap: 8, data: 9, idx: 10, slot: 11, ctrl: 12, tomb: 13, found: 14, eq: 15,
    newCap: 16, newData: 17, i: 18, used: 19, live: 20, j: 21, rslot: 22, rctrl: 23, dslot: 24,
    ...htScratch(25),
  };

  emitComputeKeyHash(w, 1, 2, 4, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 4, vWide, undefined, true);

  // Found — the in-place update law: an existing key's entry is OVERWRITTEN,
  // never removed and reinserted. The slot keeps its control word, its key
  // and therefore its position in the table's slot order; only the value
  // word changes. The RC chain is exact: the replaced value dies once and
  // only once (narrow heap values — an 8-byte value is always scalar, so the
  // wide body omits this branch), the incoming key dies (the table keeps the
  // key it already holds, so a Bytes key mutated after insertion stays
  // reachable under its old content), and then the receiver. A value taken
  // out before the update (a loop's pair binding, a get's Some) holds its
  // own reference and outlives the swap untouched.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // An overwrite bumps NOTHING: the entry keeps its slot, its control word
  // and its key, so the table a running `for` walks is unchanged — only the
  // value word behind a slot the loop has not reached yet (or the one it
  // holds) moves, and the fail-fast counter guards the walk's structure, not
  // the values. Insertion of a NEW key stays a counted mutation (the bump
  // stays on the insert path alone).
  if (!vWide) {
    w.byte(OP_LOCAL_GET).u32(6).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(3);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(HT_SLOT_VAL);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(HT_SLOT_VAL);
  }
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Not found: grow first if an empty-slot insert would pass the load factor.
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, valueSlot);
  w.byte(OP_END);

  emitHtWriteEntry(w, L, 1, 2, 3, valueSlot);
  emitHtBumpMod(w, 0);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_get(m, kLo, kHi, kStr, kHeap, vHeap, optTypeId, optSize) ->
 * optPtr`. A wide `valueSlot` loads the value through its Wasm type and lands
 * it in the Option's 8-byte payload slot at +16 (I64/F64_STORE align 3 — the
 * packed layout's 8-aligned first slot); the narrow body stores a word at
 * +12. The Option variant rides the tag word's high half either way: the
 * shell allocates with None packed in, Some rewrites the tag word with the
 * plain type id and stores the payload (see ENUM_VARIANT_SHIFT, types.ts).
 */
export function emitRhoMapGetBody(valueSlot: SlotWidth, dropReceiver = true): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap, 5=vHeap, 6=optTypeId, 7=optSize
  // locals: 8=h, 9=cap, 10=data, 11=idx, 12=slot, 13=ctrl, 14=tomb, 15=found, 16=eq,
  //         17=opt, 18=val (slot width), 19=used, then htScratch: 20..27
  const w = new ByteWriter();
  // Locals 8..19: nine probe words (h..eq), opt, val (slot width), used.
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(12).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 8, cap: 9, data: 10, idx: 11, slot: 12, ctrl: 13, tomb: 14, found: 15, eq: 16,
    used: 19, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(20),
  };

  // The Option is allocated up front under the None packing (variant 1 in
  // the tag word's high half, see ENUM_VARIANT_SHIFT in types.ts).
  w.byte(OP_LOCAL_GET).u32(7);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(17);

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, vWide);

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
    // Heap value: bump its refcount; the table keeps its own. (An 8-byte value
    // is always scalar, so the wide body omits this branch.)
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(18).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_END);
  }
  // Some: tag word = optTypeId (variant 0), payload at +12 (an 8-byte value
  // keeps its 8-aligned slot at +16, exactly what the layout lays out).
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(18);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(16);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(12);
  }
  w.byte(OP_END);

  // The key argument was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_get_o(m, kLo, kHi, kStr, kHeap, vHeap) -> (tag, value)` —
 * the INLINE Option flavor (the Option type is an inline enum, see
 * EnumDef.inline in types.ts): the found/not-found answer is the flat tag
 * word (0 = Some, 1 = None, the plain variant indexes) followed by the value
 * itself, pushed as two wasm results the caller collects into the Option
 * group's own consecutive locals. No allocation anywhere — the whole point
 * of the inline lookup. A wide `valueSlot` loads through its Wasm type; the
 * value is always a scalar on this flavor (an inline Option's payload is
 * non-heap), so no dup and no vHeap branch.
 */
export function emitRhoMapGetInlineBody(valueSlot: SlotWidth, dropReceiver = true): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap (no vHeap: an inline payload
  // is a scalar — the lookup never dups it)
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found,
  //         13=eq, 14=used, 15=val (the value slot width), 16=tag, then
  //         htScratch: 17..24
  const valLocal = 15;
  const tagLocal = 16;
  const w = new ByteWriter();
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(12).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(17),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, vWide);

  // None first: the tag defaults to 1 (the locals start zeroed, so the value
  // member is already the dead 0 a None never reads); the found branch below
  // overwrites both.
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(tagLocal);
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Some: tag 0, the value straight off the slot (a scalar — no dup).
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(tagLocal);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  }
  w.byte(OP_END);

  // The key argument was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  // The flat answer: tag word first, then the value (0 on None — the caller
  // never reads a None's payload member).
  w.byte(OP_LOCAL_GET).u32(tagLocal);
  w.byte(OP_LOCAL_GET).u32(valLocal);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_has(m, kLo, kHi, kStr, kHeap) -> i32` (set_has shares it).
 * `wideTable` only picks the slot stride: wide-value maps lay their slots out
 * at 24 bytes, and the probe must walk the same grid the insert path wrote.
 */
export function emitRhoMapHasBody(wideTable: boolean, dropReceiver = true): Uint8Array {
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found, 13=eq,
  //         14=used, then htScratch: 15..22
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(18).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(15),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, wideTable);

  // The key argument was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_map_remove(m, kLo, kHi, kStr, kHeap, vHeap) -> i32` (bool). */
export function emitRhoMapRemoveBody(wideTable: boolean, dropReceiver = true): Uint8Array {
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap, 5=vHeap
  // locals: 6=h, 7=cap, 8=data, 9=idx, 10=slot, 11=ctrl, 12=tomb, 13=found, 14=eq,
  //         15=used, then htScratch: 16..23
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(18).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 6, cap: 7, data: 8, idx: 9, slot: 10, ctrl: 11, tomb: 12, found: 13, eq: 14,
    used: 15, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(16),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, wideTable);

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Only a PRESENT key's removal is a counted mutation: removing an absent
  // key changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  // Release the entry's heap parts, tombstone the slot (control word and
  // byte), count it out of len. (A wide value is always scalar: the vHeap
  // drop only exists in the narrow body, where the value word sits at +12.)
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (!wideTable) {
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_END);
  // The incoming key was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);

  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_set_add(s, eLo, eHi, eStr, eHeap)`. */
export function emitRhoSetAddBody(dropReceiver = true): Uint8Array {
  // params: 0=s, 1=eLo, 2=eHi, 3=eStr, 4=eHeap
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found, 13=eq,
  //         14=newCap, 15=newData, 16=i, 17=used, 18=live, 19=j, 20=rslot, 21=rctrl,
  //         22=dslot, then htScratch: 23..30
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(26).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    newCap: 14, newData: 15, i: 16, used: 17, live: 18, j: 19, rslot: 20, rctrl: 21, dslot: 22,
    ...htScratch(23),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, false, undefined, true);

  // Already present: the incoming element dies, the receiver is consumed.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, WORD_SLOT); // set elements ride the key field: always word slots
  w.byte(OP_END);

  emitHtWriteEntry(w, L, 1, 2, null, WORD_SLOT);
  // Only a NEW element is a counted mutation: adding an element the set
  // already holds changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_set_has(s, eLo, eHi, eStr, eHeap) -> i32`: identical to map_has. */
export function emitRhoSetHasBody(dropReceiver = true): Uint8Array {
  return emitRhoMapHasBody(false, dropReceiver); // set tables always use word slots
}

/** Emit `rho_set_remove(s, eLo, eHi, eStr, eHeap) -> i32` (bool). */
export function emitRhoSetRemoveBody(dropReceiver = true): Uint8Array {
  // params: 0=s, 1=eLo, 2=eHi, 3=eStr, 4=eHeap
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found, 13=eq,
  //         14=used, then htScratch: 15..22
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(18).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(15),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, false);

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Only a present element's removal is a counted mutation.
  emitHtBumpMod(w, 0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_END);
  // The incoming element was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);

  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}
