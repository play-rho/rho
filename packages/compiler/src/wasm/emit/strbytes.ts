// The string/bytes boundary bodies (decodeAt, charAt, charsCount, fromBytes, intoBytes), moved verbatim from wasm/emit.ts.

import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_ELSE, OP_END, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GE_U, OP_I32_LE_U, OP_I32_LOAD, OP_I32_LOAD8_U, OP_I32_LT_S, OP_I32_LT_U, OP_I32_MUL, OP_I32_OR, OP_I32_SHL, OP_I32_SHR_U, OP_I32_STORE, OP_I32_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOOP, OP_PREFIX_0FC, OP_RETURN, SUB_MEMORY_COPY } from "./ops.js";
import { BYTES_TYPE_TAG, STRING_TYPE_TAG, TYPE_TAG_OFFSET } from "../../types.js";
import { ByteWriter, ValType } from "../encoder.js";
import { FN_RHO_ALLOC, FN_RHO_BYTES_NEW, FN_RHO_BYTES_PUSH, FN_RHO_DROP, FN_RHO_DUP, FN_RHO_RAW_ALLOC } from "./ordinals.js";
import { STR_ASCII_FLAG, STR_CAP, STR_DATA, STR_LEN } from "./layout.js";
import { emitAllocSiteArg } from "./alloc.js";
import { emitUtf8DecodeStep } from "./strings.js";
import { encodeLocals } from "./typetable.js";
import { rt } from "./state.js";

/**
 * Emit `rho_str_decode_at(s: i32, i: i32) -> i32`: decode ONE Unicode scalar
 * at byte offset `i` under the chars() decode law (emitUtf8DecodeStep — a
 * byte that cannot join a well-formed sequence yields U+FFFD and consumes
 * exactly one byte) and return it PACKED: bits 0..20 carry the scalar
 * (U+0000..U+10FFFF fits 21 bits), bits 21..23 the byte step (1..4) the
 * caller advances its cursor by. The packing is what lets the no-snapshot
 * `for c in s` loop decode in place with one zero-allocation call per
 * character: the loop masks the scalar out and shifts the step down. No
 * bounds check: the loop's cursor is bounded by the byte length it read at
 * entry, and a decode step never reads past `len` (emitUtf8DecodeStep's
 * `have` guards every continuation byte).
 */
export function emitRhoStrDecodeAtBody(dropReceiver: boolean): Uint8Array {
  // params: 0 = s, 1 = i (byte cursor); locals: 2 = len, 3 = cp, 4 = step, 5 = b, 6 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(5).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(2);
  emitUtf8DecodeStep(w, { s: 0, i: 1, len: 2, cp: 3, step: 4, b: 5, ok: 6 });
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(21).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_OR);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_char_at(s: i32, idx: i32, optTypeId: i32, optSize: i32) ->
 * i32`: walks CHARACTER indexes (the positions chars() yields) and builds the
 * Option[char] the map-get path builds; a negative or past-the-end index stays
 * None. Never traps. An ASCII-flagged string (bit 31 of the capacity word,
 * see STR_CAP) skips the walk: the character index is the byte index, one
 * load answers the call. */
export function emitRhoStrCharAtBody(): Uint8Array {
  // params: 0 = s, 1 = idx, 2 = optTypeId, 3 = optSize
  // locals: 4 = opt, 5 = len, 6 = i, 7 = cp, 8 = step, 9 = b, 10 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  // The Option is allocated up front under the None packing (variant 1 in
  // the tag word's high half, see ENUM_VARIANT_SHIFT in types.ts).
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(5);
  // ASCII fast path: idx in [0, len) (unsigned compare — a negative idx is a
  // huge unsigned and stays None, exactly what the walk yields), the byte at
  // STR_DATA + idx is the character. The decode walk reaches the same value:
  // every byte below 0x80 is a well-formed one-byte sequence for itself.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Some(cp): tag word = optTypeId (variant 0), the scalar payload at +12.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 6, len: 5, cp: 7, step: 8, b: 9, ok: 10 });
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  // Some(cp): tag word = optTypeId (variant 0), the scalar payload at +12.
  // The `br 2` leaves the charAt block: depth 0 would exit the if, depth 1
  // would jump to the loop head (a `continue`), only depth 2 ends the walk.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_BR).u32(2);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(8).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_char_at_o(s: i32, idx: i32) -> (tag, cp)` — the INLINE
 * Option[char] flavor of `charAt` (see emitRhoStrCharAtBody's boxed twin for
 * the decode law): the found/not-found answer is the flat tag word (0 =
 * Some, 1 = None) followed by the code point, with no allocation anywhere.
 * The ASCII fast path and the full walk answer (0, cp); a negative or
 * past-the-end index answers (1, 0).
 */
export function emitRhoStrCharAtInlineBody(): Uint8Array {
  // params: 0 = s, 1 = idx
  // locals: 2 = tag, 3 = cp, 4 = len, 5 = i, 6 = step, 7 = b, 8 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  // None first (locals start zeroed — the dead payload 0 is already in).
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(4);
  // ASCII fast path: idx in [0, len) (unsigned compare — a negative idx is a
  // huge unsigned and stays None, exactly what the walk yields), the byte at
  // STR_DATA + idx is the character. A non-ASCII string takes the walk's
  // else branch — the two arms are exclusive, so the answer locals carry
  // whichever arm decided.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END).byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 5, len: 4, cp: 3, step: 6, b: 7, ok: 8 });
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  // Some(cp): the flat (0, cp) answer. The `br 2` leaves the charAt block:
  // depth 0 would exit the hit-if, depth 1 would jump to the loop head (a
  // `continue`), only depth 2 ends the walk.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_BR).u32(2);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_chars_count(s: i32) -> i32`: counts the string's Unicode
 * scalar values with the same decode law chars() applies, and consumes `s`.
 * This, not `rho_str_len`'s byte count, is what a `for` over the string
 * yields. An ASCII-flagged string (see STR_CAP) answers with the byte count:
 * for bytes below 0x80 the two counts are the same number. */
export function emitRhoStrCharsCountBody(): Uint8Array {
  // params: 0 = s
  // locals: 1 = len, 2 = i, 3 = cp, 4 = step, 5 = count, 6 = b, 7 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 2, len: 1, cp: 3, step: 4, b: 6, ok: 7 });
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_from_bytes(b: i32, strict: i32, optTypeId: i32, optSize: i32)
 * -> i32`: the ONE UTF-8 decoder behind `string.from_bytes` and
 * `string.from_bytes_lossy` — a byte-at-a-time WHATWG/Unicode state machine
 * writing decoded bytes into a fresh `Bytes` buffer through `rho_bytes_push`
 * (growth handled by the buffer itself; the byte loop calls `rho_dup` +
 * the owned push so the buffer's ownership stays balanced — see `pushByte`
 * below). The replacement
 * rule is WHATWG's (the Unicode-recommended practice): one U+FFFD per
 * MAXIMAL ill-formed subsequence — a lead byte that cannot start a sequence
 * (C0, C1, F5..FF) or a bare continuation byte is its own subsequence
 * (`C0 80` yields two replacements), a byte that breaks a pending sequence
 * reprocesses as a fresh lead (`ED A0 80` yields three), and a truncated
 * but well-formed prefix at the end of the buffer is one replacement for
 * the whole pending sequence. `bad` records whether any replacement was
 * emitted: strict mode answers None on it, and builds Some of the decoded
 * string otherwise; lossy always builds the (byte-identical on clean input)
 * string. Both consume the input buffer.
 */
export function emitRhoStrFromBytesBody(): Uint8Array {
  // params: 0 = b, 1 = strict, 2 = optTypeId, 3 = optSize
  // i32 locals: 4 = out, 5 = len, 6 = data, 7 = i, 8 = need, 9 = cp,
  //             10 = lo, 11 = hi, 12 = bad, 13 = byte, 14 = dup, 15 = scratch,
  //             16 = k (emitScalar's continuation counter — a local of its
  //             own because local 7 is the live decode index), 17 = ascii
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(14).fill(ValType.I32)));
  const get = (l: number): void => {
    w.byte(OP_LOCAL_GET).u32(l);
  };
  const set = (l: number): void => {
    w.byte(OP_LOCAL_SET).u32(l);
  };
  const con = (v: number): void => {
    w.byte(OP_I32_CONST).s32(v);
  };
  // Push local 13's byte into the out buffer: dup the buffer in place and
  // hand the fresh reference to the owned push. rho_dup pops ONE stack copy
  // and bumps the strong count in place (it never clones); the leftover stack
  // copy is the receiver the owned push consumes and drops, so the buffer
  // keeps its own reference in local 4 across every push.
  const pushByte = (): void => {
    get(4);
    get(4);
    w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
    get(13);
    w.byte(OP_CALL).u32(rt(FN_RHO_BYTES_PUSH));
  };
  const storeFffd = (): void => {
    con(0xef);
    set(13);
    pushByte();
    con(0xbf);
    set(13);
    pushByte();
    con(0xbd);
    set(13);
    pushByte();
  };
  // Write local 9's scalar as 2/3/4 UTF-8 bytes via a shift loop.
  const emitScalar = (): void => {
    // n = cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4  (local 15)
    get(9);
    con(0x800);
    w.byte(OP_I32_LT_S);
    w.byte(OP_IF).byte(BLOCK_VOID);
    con(2);
    set(15);
    w.byte(OP_ELSE);
    get(9);
    con(0x10000);
    w.byte(OP_I32_LT_S);
    w.byte(OP_IF).byte(BLOCK_VOID);
    con(3);
    set(15);
    w.byte(OP_ELSE);
    con(4);
    set(15);
    w.byte(OP_END);
    w.byte(OP_END);
    // lead byte: (0xFF << (8-n)) & 0xFF | cp >> (6*n - 6) — the mask trick
    // makes one expression cover the 2/3/4-byte lead shapes (0xC0/0xE0/0xF0).
    // Operand order matters: cp goes on the stack first so SHR_U computes
    // cp >> (6n-6), not the shift count shifted by cp.
    get(9);
    get(15);
    con(6);
    w.byte(OP_I32_MUL);
    con(6);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_SHR_U);
    con(-1);
    con(8);
    get(15);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_SHL);
    con(0xff);
    w.byte(OP_I32_AND);
    w.byte(OP_I32_OR);
    set(13);
    pushByte();
    // continuation bytes: shift = (n-2-k) * 6 for k = 0..n-2 — n-1 of them.
    // The counter is local 16, NOT the decode index in local 7: a scalar
    // completes mid-buffer and the outer loop must resume where it was.
    con(0);
    set(16);
    w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
    get(16);
    get(15);
    con(1);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_GE_S);
    w.byte(OP_BR_IF).u32(1);
    con(0x80);
    get(9);
    get(15);
    con(2);
    w.byte(OP_I32_SUB);
    get(16);
    w.byte(OP_I32_SUB);
    con(6);
    w.byte(OP_I32_MUL);
    w.byte(OP_I32_SHR_U);
    con(0x3f);
    w.byte(OP_I32_AND);
    w.byte(OP_I32_OR);
    set(13);
    pushByte();
    get(16);
    con(1);
    w.byte(OP_I32_ADD);
    set(16);
    w.byte(OP_BR).u32(0);
    w.byte(OP_END).byte(OP_END);
  };
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(12);
  set(5);
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(20);
  set(6);
  con(0);
  set(7);
  con(0);
  set(8);
  con(0);
  set(9);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  con(0);
  set(12);
  // The ASCII flag tracks the max byte: every byte at or above 0x80 clears
  // it, replacements included (the U+FFFD bytes are three such bytes), so
  // "no byte >= 0x80" implies "no replacement" and the two laws coincide.
  con(1);
  set(17);
  w.byte(OP_CALL).u32(rt(FN_RHO_BYTES_NEW));
  set(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  get(7);
  get(5);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  get(6);
  get(7);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(0);
  set(13);
  get(13);
  con(0x80);
  w.byte(OP_I32_LT_U);
  get(17);
  w.byte(OP_I32_AND);
  set(17);
  get(8);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // need == 0: ASCII passes through, anything else classifies as a lead.
  get(13);
  con(0x80);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  pushByte();
  w.byte(OP_ELSE);
  // lead classification: 2-byte (C2..DF), 3-byte (E0..EF, E0 raises the
  // second-byte floor to A0, ED lowers its ceiling to 9F), 4-byte (F0..F4,
  // F0 raises the floor to 90, F4 lowers the ceiling to 8F).
  get(13);
  con(0xc2);
  w.byte(OP_I32_GE_U);
  get(13);
  con(0xdf);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(1);
  set(8);
  get(13);
  con(0x1f);
  w.byte(OP_I32_AND);
  set(9);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  w.byte(OP_ELSE);
  get(13);
  con(0xe0);
  w.byte(OP_I32_GE_U);
  get(13);
  con(0xef);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(2);
  set(8);
  get(13);
  con(0x0f);
  w.byte(OP_I32_AND);
  set(9);
  get(13);
  con(0xe0);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0xa0);
  set(10);
  w.byte(OP_ELSE);
  con(0x80);
  set(10);
  w.byte(OP_END);
  get(13);
  con(0xed);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0x9f);
  set(11);
  w.byte(OP_ELSE);
  con(0xbf);
  set(11);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  get(13);
  con(0xf0);
  w.byte(OP_I32_GE_U);
  get(13);
  con(0xf4);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(3);
  set(8);
  get(13);
  con(0x07);
  w.byte(OP_I32_AND);
  set(9);
  get(13);
  con(0xf0);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0x90);
  set(10);
  w.byte(OP_ELSE);
  con(0x80);
  set(10);
  w.byte(OP_END);
  get(13);
  con(0xf4);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0x8f);
  set(11);
  w.byte(OP_ELSE);
  con(0xbf);
  set(11);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  con(1);
  set(12);
  storeFffd();
  w.byte(OP_END).byte(OP_END).byte(OP_END).byte(OP_END);
  w.byte(OP_ELSE);
  // need > 0: a continuation byte within [lo, hi] advances the sequence.
  get(13);
  get(10);
  w.byte(OP_I32_GE_U);
  get(13);
  get(11);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(9);
  con(6);
  w.byte(OP_I32_SHL);
  get(13);
  con(0x3f);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_OR);
  set(9);
  get(8);
  con(1);
  w.byte(OP_I32_SUB);
  set(8);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  get(8);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitScalar();
  w.byte(OP_END);
  w.byte(OP_ELSE);
  con(1);
  set(12);
  storeFffd();
  con(0);
  set(8);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  get(7);
  con(1);
  w.byte(OP_I32_SUB);
  set(7);
  w.byte(OP_END);
  w.byte(OP_END);
  get(7);
  con(1);
  w.byte(OP_I32_ADD);
  set(7);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  get(8);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(1);
  set(12);
  storeFffd();
  w.byte(OP_END);
  get(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  // Strict mode with any replacement: None, no string is built — and the out
  // buffer dies here, since the early return never reaches the move below.
  get(1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(12);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(4);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  get(3);
  get(2);
  con(1 << 16);
  w.byte(OP_I32_ADD); // None packing: optTypeId | (1 << 16) — typeId < 2^16
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(15);
  get(15);
  w.byte(OP_RETURN);
  w.byte(OP_END).byte(OP_END);
  // The out buffer's bytes move into the string: exact-length heap object,
  // inline bytes at +20, buffer dropped after the copy.
  get(4);
  w.byte(OP_I32_LOAD).u32(2).u32(12);
  set(5);
  w.byte(OP_I32_CONST).s32(STR_DATA).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(14);
  get(14);
  get(5);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  // The capacity word carries the ASCII flag (bit 31, see STR_CAP): the
  // decoder's max-byte tracking is exactly the flag.
  get(14);
  get(5);
  get(17);
  w.byte(OP_IF).byte(ValType.I32);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(16);
  get(5);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(14);
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_ADD);
  get(4);
  w.byte(OP_I32_LOAD).u32(2).u32(20);
  get(5);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);
  get(4);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  // Strict mode: wrap the fresh string in Some — the plain alloc already
  // carries variant 0 in the tag word's high half, the string pointer rides
  // the payload slot at +12. Lossy mode returns the string itself.
  get(1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(3);
  get(2);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(15);
  get(15);
  get(14);
  w.byte(OP_I32_STORE).u32(2).u32(12);
  get(15);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  get(14);
  w.byte(OP_END);
  return w.bytes;
}


/**
 * Emit `rho_str_into_bytes(s: i32) -> i32`: moves the string's UTF-8 bytes
 * into a fresh `Bytes` buffer and consumes the string. The buffer's capacity
 * is the exact byte count (8 at minimum, the bytes_new invariant), so the
 * result is a full-value Bytes, not a view — later pushes copy-on-grow.
 */
export function emitRhoStrIntoBytesBody(): Uint8Array {
  // params: 0 = s; locals: 1 = len, 2 = b, 3 = cap, 4 = data
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(4).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(24).byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(8).byte(OP_I32_GE_U).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(8).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4);
  // The string's bytes are INLINE at +20 (STR_DATA), so the copy source is
  // the address s+20 — not a load from it (Bytes carry a pointer there;
  // strings carry the bytes themselves).
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}
