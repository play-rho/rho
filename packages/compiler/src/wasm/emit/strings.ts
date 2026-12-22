// The string runtime: allocation, the concat family, the scalar formatters and the UTF-8 decode step, moved verbatim from wasm/emit.ts.

import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_ELSE, OP_END, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_DIV_U, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GT_S, OP_I32_GT_U, OP_I32_LOAD, OP_I32_LOAD8_U, OP_I32_LT_S, OP_I32_LT_U, OP_I32_NE, OP_I32_OR, OP_I32_REM_U, OP_I32_SHL, OP_I32_SHR_U, OP_I32_STORE, OP_I32_STORE8, OP_I32_SUB, OP_I32_WRAP_I64, OP_I64_CONST, OP_I64_DIV_U, OP_I64_EQZ, OP_I64_LT_S, OP_I64_REM_U, OP_I64_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_LOOP, OP_PREFIX_0FC, OP_RETURN, OP_SELECT, RT_BULK_COPY_MIN, SUB_MEMORY_COPY } from "./ops.js";
import { ByteWriter, ValType } from "../encoder.js";
import { FN_RHO_ALLOC, FN_RHO_CLASS_INDEX, FN_RHO_CLASS_SIZE, FN_RHO_DROP, FN_RHO_DUP, FN_RHO_STR_EQ_BORROW } from "./ordinals.js";
import { FREE_LIST_CLASSES, STR_ASCII_FLAG, STR_CAP, STR_CAP_MASK, STR_DATA, STR_IDX, STR_LEN } from "./layout.js";
import { InterpPieceKind } from "../../ir.js";
import { STRING_TYPE_TAG } from "../../types.js";
import { emitAllocSiteArg, emitFreeListPush } from "./alloc.js";
import { encodeLocals } from "./typetable.js";
import { rt } from "./state.js";

/**
 * Emit `rho_alloc_string(srcOffset: i32, len: i32) -> i32`:
 * Allocates a heap string object (header 8 + type_tag 4 + len 4 + capacity 4
 * + bytes) and copies `len` bytes from static linear memory starting at `srcOffset`.
 */
export function emitRhoAllocStringBody(): Uint8Array {
  // params: 0 = srcOffset, 1 = len
  // locals: 2 = ptr, 3 = i (copy loop), 4 = ascii, 5 = i (scan loop)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // ptr = rho_alloc(STR_DATA + len, STRING_TYPE_TAG)
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(2);

  // *(ptr + STR_LEN) = len (the capacity word lands after the scan below)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);

  // Copy the bytes from the static pool into the heap string. Byte loop under
  // RT_BULK_COPY_MIN (interpolation text pieces are 1-2 bytes and there can be
  // dozens per fold), one bulk-memory copy above it.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2); // dst = ptr + STR_DATA
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0); // src = srcOffset
  w.byte(OP_LOCAL_GET).u32(1); // len
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(3);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);

  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);

  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);

  // The ASCII flag: the source is whatever the caller points at (read_line's
  // input queue today), so the copied bytes are scanned once and the result
  // rides bit 31 of the capacity word (see the layout note on STR_CAP).
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_CONST).s32(0x80);
  w.byte(OP_I32_LT_U);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  // *(ptr + STR_CAP) = len | (ascii ? STR_ASCII_FLAG : 0)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_IF).byte(ValType.I32);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);

  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Release the side index a string's slot points at, and clear the slot: the
 * shared tail of every site that makes a string's old character offsets
 * stale (the disposal walk's string branch drops a dying string's index; the
 * in-place concat paths clear theirs, because the appended bytes change
 * every offset after the seam — the slot's law answers "not built" after any
 * growth). A null slot skips in one load-compare-branch; a built index is a
 * raw allocation of `align8(4 * (count + 1))` bytes (the count word rides
 * word 0 — see STR_IDX), pushed back to the raw free lists exactly the size
 * `rho_raw_alloc` reserved. A static literal's index lives in the immortal
 * pool and never reaches this path: the immortals die nowhere (the walk's
 * range check returns early) and no concat ever grows one in place.
 *
 * `sL` holds the string pointer; `idxL` (the index pointer), `sizeL`,
 * `clsL` and `headL` are scratch the push consumes.
 */
export function emitFreeStrIndex(w: ByteWriter, sL: number, idxL: number, sizeL: number, clsL: number, headL: number): void {
  w.byte(OP_LOCAL_GET).u32(sL).byte(OP_I32_LOAD).u32(2).u32(STR_IDX).byte(OP_LOCAL_SET).u32(idxL);
  w.byte(OP_LOCAL_GET).u32(idxL).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  // size = align8((*(idx) + 1) * 4): the count word, then one offset word
  // per scalar, rounded to the 8-byte law rho_raw_alloc classified.
  w.byte(OP_LOCAL_GET).u32(idxL).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(7).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(sizeL);
  emitFreeListPush(w, idxL, sizeL, clsL, headL, true);
  w.byte(OP_LOCAL_GET).u32(sL).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(STR_IDX);
  w.byte(OP_END);
}

/**
 * Copy string content: for i in 0..len,
 * `*(dst + STR_DATA + dstOff + i) = *(src + STR_DATA + srcOff + i)`.
 * Every argument is a local holding a string pointer or a byte offset.
 * Four bytes at a time while they fit, then the rest one by one. Copy sizes
 * here are the pieces of a concatenation, tiny on average: the loop beats a
 * `memory.copy` builtin call on both V8 and Cranelift, so this one stays a
 * loop.
 */
export function copyStringBytes(
  w: ByteWriter,
  dst: number,
  dstOff: number,
  src: number,
  srcOff: number,
  len: number,
  i: number,
): void {
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(i);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  // break when fewer than four bytes remain
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_GT_U);
  w.byte(OP_BR_IF).u32(1);

  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dstOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(src);
  w.byte(OP_LOCAL_GET).u32(srcOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(0).u32(STR_DATA);
  w.byte(OP_I32_STORE).u32(0).u32(STR_DATA);

  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(i);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);

  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dstOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(src);
  w.byte(OP_LOCAL_GET).u32(srcOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);

  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(i);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * Allocate a string whose length and capacity are both the `len` local's
 * value. `len` keeps its value; the pointer goes into the `ptr` local. The
 * `ascii` argument is the flag law for this construction site: `"always"`
 * when the content is ASCII by construction (digit strings), or an i32 local
 * holding 1/0 when it is computed — the flag rides bit 31 of the capacity
 * word (see the layout note on STR_CAP).
 */
export function allocString(w: ByteWriter, len: number, ptr: number, ascii: { always: true } | { local: number }): void {
  // ptr = rho_alloc(STR_DATA + len, STRING_TYPE_TAG)
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(ptr);
  w.byte(OP_LOCAL_GET).u32(ptr);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_LOCAL_GET).u32(ptr);
  w.byte(OP_LOCAL_GET).u32(len);
  if ("always" in ascii) {
    w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
    w.byte(OP_I32_OR);
  } else {
    w.byte(OP_LOCAL_GET).u32(ascii.local);
    w.byte(OP_IF).byte(ValType.I32);
    w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
    w.byte(OP_ELSE);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_END);
    w.byte(OP_I32_OR);
  }
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);
}

/**
 * The grow-to-class law (the string `+=` realloc sites): inside the
 * only-owner grow branch (`2 * cap > total`, checked by the caller), pick the
 * fresh block's capacity.
 *
 * Above the fine band the classes are powers of two (256 B .. 32 MiB), and a
 * DOUBLED cap (`2 * cap`, the old law) straddles a class boundary most steps:
 * `rho_alloc(STR_DATA + cap)` then reserves the next power of two — up to a
 * block twice the size the string's bytes need, every growth step past
 * 224 B (probe 16's final block was 256 KiB for 64 KiB of bytes). So when the
 * request's class is one of the table's power-of-two classes, the capacity
 * rounds UP to fill that class exactly (`classSize(idx) - STR_DATA`): the
 * allocation request lands on the class boundary it would have been rounded
 * to anyway, the block is ~100% used at every growth step, and the drop
 * walk's `align8(20 + cap)` size recovery states the class size exactly.
 * Invariants, in order: the stored cap is always >= the length (a class size
 * is >= the aligned request, which is >= STR_DATA + total); the ASCII flag
 * rides bit 31 alone (the caller ORs it in at the store, as everywhere);
 * growth stays amortized (each realloc lands one class above the last, so a
 * growing accumulator copies O(total) bytes overall, the doubling chain's
 * own bound); and re-entry reuse keeps working (a request that names the
 * full class size recycles exactly-class LIFO blocks, tighter than ever).
 *
 * Below class 14 (the 224 B fine-band top) the doubling stands unchanged
 * — the fine classes make the straddle at most 7 bytes, and the fine-band
 * cap sequence is pinned behavior. At class 32+ (requests of 32 MiB and up)
 * the table is skipped and the oversized path reserves the request exactly,
 * so there is nothing to fill — doubling stands there too.
 *
 * `aL` is the accumulator (its masked cap word doubles on the fallback
 * paths), `totalL` the new byte length, `capL` the capacity local to set,
 * `idxL` a scratch local (the copy-loop counter — first written later by
 * `copyStringBytes`).
 */
export function emitGrowToClassCap(w: ByteWriter, aL: number, totalL: number, capL: number, idxL: number): void {
  // idx = __rho_class_index(STR_DATA + total): the class the fresh block's
  // request is about to land in (the ladder is align-invariant — every class
  // size is a multiple of 8 — so the un-aligned sum names it exactly).
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(totalL);
  w.byte(OP_I32_ADD);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_SET).u32(idxL);
  // 14 <= idx < FREE_LIST_CLASSES: the power-of-two band (256 B .. 32 MiB).
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(14);
  w.byte(OP_I32_GE_S);
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // cap = __rho_class_size(idx) - STR_DATA: the request fills the class.
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(capL);
  w.byte(OP_ELSE);
  // Fine band or oversized: the doubling law as it stood.
  w.byte(OP_LOCAL_GET).u32(aL).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SHL);
  w.byte(OP_LOCAL_SET).u32(capL);
  w.byte(OP_END);
}

/**
 * Emit `rho_str_concat(a: i32, b: i32) -> i32`: consumes both strings and
 * returns one holding the bytes of `a` followed by those of `b`.
 *
 * When `a` is the only strong reference to its object and its capacity has
 * room, `b` is copied into `a`'s buffer instead of allocating. This is what
 * keeps `s += piece` in a loop from copying the whole string every time.
 */
export function emitRhoStrConcatBody(): Uint8Array {
  // params: 0 = a, 1 = b
  // locals: 2 = lenA, 3 = lenB, 4 = total, 5 = capacity (then the offset 0), 6 = ptr, 7 = i, 8 = ascii flag,
  //         9..12 = the side-index release's scratch (idx ptr, size, class, head)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(3);
  // ASCII flag of the result: both operands carry it (bit 31 of the capacity
  // word; masked out of every capacity read below).
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(8);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(8);

  // An empty operand disappears: the other string is the result.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(4);

  // In place: *(a) == 1 && (*(a + STR_CAP) & STR_CAP_MASK) >= total
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_EQ);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // The appended bytes change every character offset after the seam: the
  // side index, if one was ever built, dies here (released, slot cleared —
  // the slot's law answers "not built" after any growth).
  emitFreeStrIndex(w, 0, 9, 10, 11, 12);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  copyStringBytes(w, 0, 2, 1, 5, 3, 7);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  // The appended bytes changed the ASCII fact: rewrite the flag over `a`'s
  // unchanged capacity bits (local 8 holds both operands' flag bits ANDed).
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_OR);
  w.byte(OP_LOCAL_SET).u32(8);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_RETURN);
  w.byte(OP_END);

  // capacity = total, or twice the capacity of `a` when this call is its only
  // owner, so that growing keeps doubling — except above the fine band, where
  // the growth rounds up to FILL the allocator class the request lands in
  // anyway (the grow-to-class law below): pow2 classes times a doubled cap
  // straddle into a block twice the needed size.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_EQ);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_GT_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGrowToClassCap(w, 0, 4, 5, 7);
  w.byte(OP_END);

  // A new string: the allocation takes the capacity, the length is the total.
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);

  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  copyStringBytes(w, 6, 5, 0, 5, 2, 7);
  copyStringBytes(w, 6, 2, 1, 5, 3, 7);

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_concat_n<pieces>(p0: i32, ..., pN-1: i32) -> i32`: consumes
 * every piece and returns one string holding them in order. One pass computes
 * the total size, one allocation, one copy per piece (static immortal pieces
 * are copied as plain bytes — their header makes rho_drop a no-op), then each
 * piece is released. This replaces the left fold of `rho_str_concat` calls
 * string interpolation used to lower to, which allocated once per fold step.
 */
/**
 * The shared emit context for the piece-formatting laws below: the writer,
 * three local accessors over whichever body's locals, and the local indices
 * each law reads and writes. `emitRhoStrConcatNBody` builds one over its own
 * locals; `emitRhoStrConcatScalarBody` builds one over its own — the emitted
 * byte sequences depend only on the local indices carried here.
 */
export interface ConcatFormatCtx {
  w: ByteWriter;
  get(local: number): void;
  set(local: number): void;
  konst(value: number): void;
  /** The destination string pointer (a param index works too). */
  ptrL: number;
  /** The write cursor: the offset the next piece starts at. */
  offL: number;
  /** Scratch length local for the char laws. */
  lenL: number;
  /** The normalized code point local (char laws). */
  cpL: number;
  /** Scratch cursor local for the digit write loop. */
  scratchL: number;
  mag32L: number;
  q32L: number;
  mag64L: number;
  q64L: number;
}

// cp = normalized(src); the invalid-code-point law of rho_fmt_char.
export function emitConcatNormalizeCp(c: ConcatFormatCtx, src: number, dstLocal: number): void {
  c.get(src);
  c.konst(0x10ffff);
  c.w.byte(OP_I32_GT_U);
  c.get(src);
  c.konst(0xd800);
  c.w.byte(OP_I32_SUB);
  c.konst(0x200);
  c.w.byte(OP_I32_LT_U);
  c.w.byte(OP_I32_OR);
  c.w.byte(OP_IF).byte(BLOCK_VOID);
  c.konst(0xfffd);
  c.set(dstLocal);
  c.w.byte(OP_ELSE);
  c.get(src);
  c.set(dstLocal);
  c.w.byte(OP_END);
}

// lenLocal = the UTF-8 byte length of the (already normalized) code point.
export function emitConcatCharLenInto(c: ConcatFormatCtx, cpLocal: number): void {
  const { w } = c;
  const below = (limit: number): void => {
    c.get(cpLocal);
    c.konst(limit);
    w.byte(OP_I32_LT_U);
  };
  c.konst(1);
  c.set(c.lenL);
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  c.konst(2);
  c.set(c.lenL);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  c.konst(3);
  c.set(c.lenL);
  w.byte(OP_ELSE);
  c.konst(4);
  c.set(c.lenL);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
}

// Write the UTF-8 encoding of c.cpL at ptr + STR_DATA + off; off += length.
export function emitConcatCharWrite(c: ConcatFormatCtx, cpLocal: number): void {
  const { w } = c;
  // One byte per position: ((cp >> shift) & mask) | tag, stored at base + at.
  // Continuation bytes are masked with 0x3f — exactly the law of
  // `rho_fmt_char`, whose unmasked bytes once leaked bit 6 (and, in
  // three-byte sequences, bit 12) of the scalar into every continuation.
  const writeByte = (at: number, shift: number, mask: number, tag: number): void => {
    c.get(c.ptrL);
    c.get(c.offL);
    w.byte(OP_I32_ADD);
    c.konst(STR_DATA + at);
    w.byte(OP_I32_ADD);
    c.get(cpLocal);
    if (shift > 0) {
      c.konst(shift);
      w.byte(OP_I32_SHR_U);
    }
    c.konst(mask);
    w.byte(OP_I32_AND);
    c.konst(tag);
    w.byte(OP_I32_OR);
    w.byte(OP_I32_STORE8).u32(0).u32(0);
  };
  const below = (limit: number): void => {
    c.get(cpLocal);
    c.konst(limit);
    w.byte(OP_I32_LT_U);
  };
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  writeByte(0, 0, 0xff, 0);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  writeByte(0, 6, 0xff, 0xc0);
  writeByte(1, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  writeByte(0, 12, 0xff, 0xe0);
  writeByte(1, 6, 0x3f, 0x80);
  writeByte(2, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  writeByte(0, 18, 0xff, 0xf0);
  writeByte(1, 12, 0x3f, 0x80);
  writeByte(2, 6, 0x3f, 0x80);
  writeByte(3, 0, 0x3f, 0x80);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  // off += 1, 2, 3 or 4 — the length law is the same one.
  emitConcatCharLenInto(c, cpLocal);
  c.get(c.offL);
  c.get(c.lenL);
  w.byte(OP_I32_ADD);
  c.set(c.offL);
}

// digits(+sign) of the word in `src` (signed like rho_fmt_i32/rho_fmt_i64,
// unsigned like rho_fmt_byte), into `lenLocal`; the kind's magnitude local is
// scratch.
export function emitConcatDigitCount(
  c: ConcatFormatCtx,
  src: number,
  lenLocal: number,
  wide: boolean,
  signed: boolean,
): void {
  const { w } = c;
  const ltS = wide ? OP_I64_LT_S : OP_I32_LT_S;
  const divU = wide ? OP_I64_DIV_U : OP_I32_DIV_U;
  const eqz = wide ? OP_I64_EQZ : OP_I32_EQZ;
  const magL = wide ? c.mag64L : c.mag32L;
  const ten = (value: number): void => {
    if (wide) w.byte(OP_I64_CONST).s64(BigInt(value));
    else c.konst(value);
  };
  if (signed) {
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(wide ? ValType.I64 : ValType.I32);
    ten(0);
    c.get(src);
    w.byte(wide ? OP_I64_SUB : OP_I32_SUB);
    w.byte(OP_ELSE);
    c.get(src);
    w.byte(OP_END);
    c.set(magL);
  } else {
    c.get(src);
    c.set(magL);
  }
  c.konst(1);
  c.set(lenLocal);
  // The first division happens before the loop, exactly like the formatter:
  // len counts the remaining quotients, so 0..9 is one digit.
  c.get(magL);
  ten(10);
  w.byte(divU);
  c.set(magL);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  c.get(magL);
  w.byte(eqz);
  w.byte(OP_BR_IF).u32(1);
  c.get(lenLocal);
  c.konst(1);
  w.byte(OP_I32_ADD);
  c.set(lenLocal);
  c.get(magL);
  ten(10);
  w.byte(divU);
  c.set(magL);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    c.get(lenLocal);
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_I32_ADD);
    c.set(lenLocal);
  }
}

// Write the digits of `src` at ptr + STR_DATA + off, fill from the end.
// `lenLocal` is recomputed here (every piece's measure/write phases share
// it), the magnitude is re-derived fresh for the write loop, and the kind's
// quotient local walks with the cursor. Advances off by the digit count.
export function emitConcatDigitWrite(
  c: ConcatFormatCtx,
  src: number,
  lenLocal: number,
  wide: boolean,
  signed: boolean,
): void {
  const { w } = c;
  const ltS = wide ? OP_I64_LT_S : OP_I32_LT_S;
  const divU = wide ? OP_I64_DIV_U : OP_I32_DIV_U;
  const remU = wide ? OP_I64_REM_U : OP_I32_REM_U;
  const magL = wide ? c.mag64L : c.mag32L;
  const qL = wide ? c.q64L : c.q32L;
  const ten = (value: number): void => {
    if (wide) w.byte(OP_I64_CONST).s64(BigInt(value));
    else c.konst(value);
  };
  // mag = |src| (or src), q = mag; lenLocal = digits(+sign)
  if (signed) {
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(wide ? ValType.I64 : ValType.I32);
    ten(0);
    c.get(src);
    w.byte(wide ? OP_I64_SUB : OP_I32_SUB);
    w.byte(OP_ELSE);
    c.get(src);
    w.byte(OP_END);
    c.set(magL);
  } else {
    c.get(src);
    c.set(magL);
  }
  c.get(magL);
  c.set(qL);
  emitConcatDigitCount(c, src, lenLocal, wide, signed);
  // cursor = ptr + STR_DATA + off + len
  c.get(c.ptrL);
  c.konst(STR_DATA);
  w.byte(OP_I32_ADD);
  c.get(c.offL);
  w.byte(OP_I32_ADD);
  c.get(lenLocal);
  w.byte(OP_I32_ADD);
  c.set(c.scratchL);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  c.get(c.scratchL);
  c.konst(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(c.scratchL);
  c.get(c.scratchL);
  // '0' + q % 10
  c.konst(48);
  c.get(qL);
  ten(10);
  w.byte(remU);
  if (wide) w.byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  c.get(qL);
  ten(10);
  w.byte(divU);
  w.byte(OP_LOCAL_SET).u32(qL);
  // keep looping while the quotient is nonzero (i64 needs a zero test to
  // yield the i32 br_if condition; an i32 quotient is already one)
  c.get(qL);
  if (wide) {
    w.byte(OP_I64_EQZ);
    w.byte(OP_I32_EQZ);
  }
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(BLOCK_VOID);
    c.get(c.ptrL);
    c.konst(STR_DATA);
    w.byte(OP_I32_ADD);
    c.get(c.offL);
    w.byte(OP_I32_ADD);
    c.konst(45); // '-'
    w.byte(OP_I32_STORE8).u32(0).u32(0);
    w.byte(OP_END);
  }
  c.get(c.offL);
  c.get(lenLocal);
  w.byte(OP_I32_ADD);
  c.set(c.offL);
}

export function emitRhoStrConcatNBody(kinds: InterpPieceKind[]): Uint8Array {
  // params: 0..n-1 = pieces (a pointer for "str"/"char" — char still rides a
  // word — an i32 for "i32"/"byte", an i64 for "i64")
  // locals: n = len, n+1 = total, n+2 = ptr, n+3 = off, n+4 = zero,
  //         n+5 = scratch / write cursor, n+6 = normalized code point,
  //         n+7/n+8 = i32 magnitude/quotient, n+9/n+10 = i64 magnitude/quptient,
  //         n+11 = ASCII flag (bit 31 of the stored capacity word).
  // Each digit width formats through its own scratch pair, so a narrow piece
  // in an i64-carrying concat never mixes an i32 result into an i64 local.
  const n = kinds.length;
  const w = new ByteWriter();
  w.raw(encodeLocals([
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I64, ValType.I64, ValType.I32,
  ]));
  const lenL = n;
  const totalL = n + 1;
  const ptrL = n + 2;
  const offL = n + 3;
  const zeroL = n + 4;
  const scratchL = n + 5;
  const cpL = n + 6;
  const mag32L = n + 7;
  const q32L = n + 8;
  const mag64L = n + 9;
  const q64L = n + 10;
  const asciiL = n + 11;

  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const strLen = (piece: number, lenLocal: number): void => {
    w.byte(OP_LOCAL_GET).u32(piece).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(lenLocal);
  };
  // The piece-formatting laws live at module level over a context: this body
  // and the scalar-append helpers (rho_str_concat_char and friends) share
  // them byte for byte.
  const fmt: ConcatFormatCtx = {
    w,
    get,
    set,
    konst,
    ptrL,
    offL,
    lenL,
    cpL,
    scratchL,
    mag32L,
    q32L,
    mag64L,
    q64L,
  };

  const digitKind = (kind: InterpPieceKind): { wide: boolean; signed: boolean } => {
    switch (kind) {
      case "i32":
        return { wide: false, signed: true };
      case "byte":
      case "u32":
        return { wide: false, signed: false };
      case "i64":
        return { wide: true, signed: true };
      case "u64":
        return { wide: true, signed: false };
      default:
        throw new Error("internal: non-digit concat piece kind");
    }
  };

  // Pass 1: total byte length, plus the ASCII flag — string pieces AND their
  // capacity word's flag bit in, one-char pieces carry it when the code point
  // is below 0x80, digit pieces are ASCII by construction (decimal digits
  // and the sign). The accumulator holds the flag in BIT 31 the whole way
  // (STR_ASCII_FLAG), never a bare 0/1: the store below ORs it straight into
  // the capacity word, and a low bit there would read as one extra capacity
  // byte — the drop walk's size recovery would then state a class above the
  // block's true class, and the free list would recycle the block oversized.
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG).byte(OP_LOCAL_SET).u32(asciiL);
  for (let k = 0; k < n; k++) {
    switch (kinds[k]) {
      case "str":
        w.byte(OP_LOCAL_GET).u32(totalL);
        w.byte(OP_LOCAL_GET).u32(k).byte(OP_I32_LOAD).u32(2).u32(STR_LEN);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(totalL);
        w.byte(OP_LOCAL_GET).u32(k).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
        w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
        w.byte(OP_I32_AND);
        w.byte(OP_LOCAL_GET).u32(asciiL);
        w.byte(OP_I32_AND);
        w.byte(OP_LOCAL_SET).u32(asciiL);
        break;
      case "char":
        w.byte(OP_LOCAL_GET).u32(totalL);
        emitConcatNormalizeCp(fmt, k, cpL);
        emitConcatCharLenInto(fmt, cpL);
        w.byte(OP_LOCAL_GET).u32(lenL);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(totalL);
        w.byte(OP_LOCAL_GET).u32(cpL);
        w.byte(OP_I32_CONST).s32(0x80);
        w.byte(OP_I32_LT_U);
        w.byte(OP_I32_CONST).s32(31);
        w.byte(OP_I32_SHL);
        w.byte(OP_LOCAL_GET).u32(asciiL);
        w.byte(OP_I32_AND);
        w.byte(OP_LOCAL_SET).u32(asciiL);
        break;
      case "i32":
      case "byte":
      case "u32":
      case "u64":
      case "i64": {
        const { wide, signed } = digitKind(kinds[k]!);
        w.byte(OP_LOCAL_GET).u32(totalL);
        emitConcatDigitCount(fmt, k, lenL, wide, signed);
        w.byte(OP_LOCAL_GET).u32(lenL);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(totalL);
        break;
      }
    }
  }

  // ptr = rho_alloc(STR_DATA + total, STRING_TYPE_TAG)
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(totalL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(totalL).byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(totalL).byte(OP_LOCAL_GET).u32(asciiL).byte(OP_I32_OR).byte(OP_I32_STORE).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(offL);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(zeroL);

  // Pass 2: write every piece into the buffer.
  for (let k = 0; k < n; k++) {
    switch (kinds[k]) {
      case "str":
        strLen(k, lenL);
        copyStringBytes(w, ptrL, offL, k, zeroL, lenL, scratchL);
        w.byte(OP_LOCAL_GET).u32(offL);
        w.byte(OP_LOCAL_GET).u32(lenL);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(offL);
        break;
      case "char":
        emitConcatNormalizeCp(fmt, k, cpL);
        emitConcatCharWrite(fmt, cpL);
        break;
      case "i32":
      case "byte":
      case "u32":
      case "u64":
      case "i64": {
        const { wide, signed } = digitKind(kinds[k]!);
        emitConcatDigitWrite(fmt, k, lenL, wide, signed);
        break;
      }
    }
  }

  // String pieces were consumed by the concat; scalar pieces are plain values.
  for (let k = 0; k < n; k++) {
    if (kinds[k] === "str") {
      w.byte(OP_LOCAL_GET).u32(k).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    }
  }

  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_concat_char(a: i32, cp: i32) -> i32` and the digit twins
 * `rho_str_concat_i32` / `rho_str_concat_byte` / `rho_str_concat_i64`: consume
 * the string `a` and return `a`'s bytes followed by the formatted scalar — the
 * exact result of `rho_str_concat(a, rho_fmt_<scalar>(v))` with no intermediate
 * one-value string. This is the append lever behind every `s += "${expr}"`
 * site whose interpolation carries a single scalar piece: the old lowering paid
 * one allocation and one drop per appended character or digit before the
 * concat could even look at `a`'s buffer.
 *
 * The buffer laws are `emitRhoStrConcatBody`'s own: when `a` is the only strong
 * reference to its object and the capacity has room, the piece is written into
 * `a`'s buffer in place (the length and the ASCII flag rewritten over the
 * unchanged capacity bits); otherwise one fresh block holds the copy, with the
 * doubling rule (`2 * cap` when this call is the only owner and it exceeds the
 * total) keeping a growing accumulator amortized. The formatting laws are the
 * concat pieces' own — the same normalize/digit/char machinery over a context
 * whose locals are this body's.
 */
export function emitRhoStrConcatScalarBody(kind: "char" | "i32" | "byte" | "u32" | "u64" | "i64"): Uint8Array {
  // params: 0 = a, 1 = v (an i32, or an i64 for the "i64"/"u64" kinds)
  // i32 locals: 2 = lenA, 3 = pieceLen, 4 = total, 5 = cap (then the fresh
  //   block's capacity), 6 = ptr, 7 = i (copy loop), 8 = ASCII flag,
  //   9 = normalized code point (char), 10 = char length (char),
  //   11 = write cursor, 12 = zero (copy offsets), 13 = scratch cursor,
  //   14 = mag32, 15 = q32, 16..19 = the side-index release's scratch
  //   (idx ptr, size, class, head)
  // i64 locals: 20 = mag64, 21 = q64
  const wide = kind === "i64" || kind === "u64";
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(18).fill(ValType.I32).concat([ValType.I64, ValType.I64])));
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const fmt: ConcatFormatCtx = {
    w,
    get,
    set,
    konst,
    ptrL: 6, // rewritten per path: param 0 in place, the fresh block otherwise
    offL: 11,
    lenL: 10,
    cpL: 9,
    scratchL: 13,
    mag32L: 14,
    q32L: 15,
    mag64L: 20,
    q64L: 21,
  };
  // The piece written at fmt.ptrL + STR_DATA + cursor (local 11).
  const writePiece = (): void => {
    if (kind === "char") emitConcatCharWrite(fmt, 9);
    else emitConcatDigitWrite(fmt, 1, 10, wide, kind !== "byte" && kind !== "u32" && kind !== "u64");
  };

  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(STR_LEN);
  set(2); // lenA
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  set(5); // cap word
  get(5);
  konst(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  set(8); // ASCII flag of the accumulator
  get(5);
  konst(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  set(5); // capacity without the flag bit

  // pieceLen: the char length (after normalization) or the digit count. The
  // digits (and the minus sign) are ASCII by construction; a char is ASCII
  // exactly when its normalized code point is below 0x80.
  if (kind === "char") {
    emitConcatNormalizeCp(fmt, 1, 9);
    emitConcatCharLenInto(fmt, 9);
    get(10);
    set(3);
    get(9);
    konst(0x80);
    w.byte(OP_I32_LT_U);
    konst(31);
    w.byte(OP_I32_SHL);
    get(8);
    w.byte(OP_I32_AND);
    set(8);
  } else {
    emitConcatDigitCount(fmt, 1, 3, wide, kind !== "byte" && kind !== "u32" && kind !== "u64");
  }

  // total = lenA + pieceLen
  get(2);
  get(3);
  w.byte(OP_I32_ADD);
  set(4);

  // In place: *(a) == 1 && cap >= total — write the piece at a's own buffer.
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  konst(1);
  w.byte(OP_I32_EQ);
  get(5);
  get(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // The appended bytes change every character offset after the seam: the
  // side index, if one was ever built, dies here (released, slot cleared —
  // the slot's law answers "not built" after any growth).
  emitFreeStrIndex(w, 0, 16, 17, 18, 19);
  get(2);
  set(11); // cursor = lenA
  fmt.ptrL = 0;
  writePiece();
  get(0);
  get(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  // The appended bytes decide the ASCII fact: rewrite the flag over a's
  // unchanged capacity bits (local 8 already carries accumulator AND piece).
  get(5);
  get(8);
  w.byte(OP_I32_OR);
  set(8); // cap | resultFlag — stored next (address then value)
  get(0);
  get(8);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);
  get(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // capacity = total, or twice the capacity of `a` when this call is its only
  // owner, so that growing keeps doubling — the rho_str_concat law, with the
  // same grow-to-class rounding above the fine band (see emitGrowToClassCap).
  get(4);
  set(5);
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  konst(1);
  w.byte(OP_I32_EQ);
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  konst(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  konst(1);
  w.byte(OP_I32_SHL);
  get(4);
  w.byte(OP_I32_GT_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGrowToClassCap(w, 0, 4, 5, 7);
  w.byte(OP_END);

  // A fresh string: the allocation takes the capacity, the length is the total.
  konst(STR_DATA);
  get(5);
  w.byte(OP_I32_ADD);
  konst(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  set(6);
  get(6);
  get(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  get(6);
  get(5);
  get(8);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);

  // Copy a's bytes, then write the piece at ptr + lenA.
  konst(0);
  set(12);
  copyStringBytes(w, 6, 12, 0, 12, 2, 7);
  get(2);
  set(11); // cursor = lenA
  fmt.ptrL = 6;
  writePiece();

  get(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  get(6);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body of a function turning an integer into its decimal text:
 * `rho_fmt_i32(v: i32)`, `rho_fmt_byte(v: i32)` and `rho_fmt_i64(v: i64) -> i32`.
 * `byte` is written as an unsigned 32-bit number.
 */
export function emitFmtIntBody(wide: boolean, signed: boolean): Uint8Array {
  // params: 0 = v
  // locals: 1 = magnitude (v's width), 2 = length, 3 = quotient (v's width), 4 = ptr, 5 = i
  const w = new ByteWriter();
  const word = wide ? ValType.I64 : ValType.I32;
  w.raw(encodeLocals([word, ValType.I32, word, ValType.I32, ValType.I32]));
  const ltS = wide ? OP_I64_LT_S : OP_I32_LT_S;
  const sub = wide ? OP_I64_SUB : OP_I32_SUB;
  const divU = wide ? OP_I64_DIV_U : OP_I32_DIV_U;
  const remU = wide ? OP_I64_REM_U : OP_I32_REM_U;
  const isZero = (): void => {
    w.byte(wide ? OP_I64_EQZ : OP_I32_EQZ);
  };

  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const wordConst = (value: number): void => {
    if (wide) w.byte(OP_I64_CONST).s64(BigInt(value));
    else konst(value);
  };

  // magnitude = signed && v < 0 ? -v : v. The negation wraps, so the most
  // negative value comes out as its unsigned magnitude.
  if (signed) {
    get(0);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(word);
    wordConst(0);
    get(0);
    w.byte(sub);
    w.byte(OP_ELSE);
    get(0);
    w.byte(OP_END);
    set(1);
  } else {
    get(0);
    set(1);
  }

  // length = number of digits of the magnitude (at least 1), plus the sign
  konst(1);
  set(2);
  get(1);
  wordConst(10);
  w.byte(divU);
  set(3);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(3);
  isZero();
  w.byte(OP_BR_IF).u32(1);
  get(2);
  konst(1);
  w.byte(OP_I32_ADD);
  set(2);
  get(3);
  wordConst(10);
  w.byte(divU);
  set(3);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    get(2);
    get(0);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_I32_ADD);
    set(2);
  }

  // Decimal digits (and the minus sign) are ASCII by construction.
  allocString(w, 2, 4, { always: true });

  // Fill from the end, one digit per step, while the magnitude is not zero.
  get(2);
  set(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(5);
  konst(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(5);
  get(4);
  w.byte(OP_I32_ADD);
  konst(48);
  get(1);
  wordConst(10);
  w.byte(remU);
  if (wide) w.byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);
  get(1);
  wordConst(10);
  w.byte(divU);
  set(1);
  get(1);
  isZero();
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  if (signed) {
    get(0);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(BLOCK_VOID);
    get(4);
    konst(45);
    w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);
    w.byte(OP_END);
  }

  get(4);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_fmt_char(cp: i32) -> i32`: a one-character string holding the
 * UTF-8 encoding of the code point. An invalid code point becomes U+FFFD.
 */
export function emitRhoFmtCharBody(): Uint8Array {
  // params: 0 = cp; locals: 1 = length (then the pointer), 2 = pointer, 3 = ascii
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  // Leave "cp is below `limit`" on the stack.
  const below = (limit: number): void => {
    get(0);
    konst(limit);
    w.byte(OP_I32_LT_U);
  };
  // *(ptr + STR_DATA + at) = ((cp >> shift) & mask) | tag
  const byte = (at: number, shift: number, mask: number, tag: number): void => {
    get(2);
    get(0);
    if (shift > 0) {
      konst(shift);
      w.byte(OP_I32_SHR_U);
    }
    konst(mask);
    w.byte(OP_I32_AND);
    konst(tag);
    w.byte(OP_I32_OR);
    w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA + at);
  };

  // An invalid code point (past the last one, or a surrogate) becomes U+FFFD.
  get(0);
  konst(0x10ffff);
  w.byte(OP_I32_GT_U);
  get(0);
  konst(0xd800);
  w.byte(OP_I32_SUB);
  konst(0x200);
  w.byte(OP_I32_LT_U);
  w.byte(OP_I32_OR);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(0xfffd);
  set(0);
  w.byte(OP_END);

  // length = 1, 2, 3 or 4 bytes
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(1);
  set(1);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(2);
  set(1);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(3);
  set(1);
  w.byte(OP_ELSE);
  konst(4);
  set(1);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  // The one-byte length IS the ASCII fact here: cp < 0x80 encodes as one
  // byte, anything else (including the U+FFFD normalization) does not.
  get(1);
  konst(1);
  w.byte(OP_I32_EQ);
  set(3);
  allocString(w, 1, 2, { local: 3 });

  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 0, 0xff, 0);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 6, 0xff, 0xc0);
  byte(1, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 12, 0xff, 0xe0);
  byte(1, 6, 0x3f, 0x80);
  byte(2, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  byte(0, 18, 0xff, 0xf0);
  byte(1, 12, 0x3f, 0x80);
  byte(2, 6, 0x3f, 0x80);
  byte(3, 0, 0x3f, 0x80);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);

  get(2);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit one UTF-8 decode step over the string whose pointer, cursor and length
 * live in `L.s` / `L.i` / `L.len` (all i32 locals). The step writes the decoded
 * scalar into `L.cp` and the byte count it consumed into `L.step`; `L.b` and
 * `L.ok` are scratch i32 locals owned by the caller.
 *
 * Decode law: a well-formed sequence yields its scalar. Every byte that cannot
 * take part in one — a stray continuation byte, an overlong/surrogate/out-of
 * -range lead, a sequence that would run past the end of the string — yields
 * one U+FFFD and consumes exactly one byte (the lead). This mirrors the encode
 * law of `rho_fmt_char`, which maps an invalid code point to U+FFFD.
 */
export function emitUtf8DecodeStep(
  w: ByteWriter,
  L: {
    s: number;
    i: number;
    len: number;
    cp: number;
    step: number;
    b: number;
    ok: number;
  },
): void {
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  // Push s[i + off]: fold pointer, cursor and the static STR_DATA payload
  // offset into the one address the load consumes.
  const byteAt = (off: number): void => {
    get(L.s);
    get(L.i);
    if (off > 0) {
      konst(off);
      w.byte(OP_I32_ADD);
    }
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  };
  // Push `i + off < len`: the byte at `off` is inside the string.
  const have = (off: number): void => {
    get(L.i);
    konst(off);
    w.byte(OP_I32_ADD);
    get(L.len);
    w.byte(OP_I32_LT_S);
  };
  // Push "s[i + off] is a continuation byte" (top two bits 10).
  const contAt = (off: number): void => {
    byteAt(off);
    konst(0xc0);
    w.byte(OP_I32_AND);
    konst(0x80);
    w.byte(OP_I32_EQ);
  };
  // ok &= <condition pushed by cond>
  const andOk = (cond: () => void): void => {
    cond();
    get(L.ok);
    w.byte(OP_I32_AND);
    set(L.ok);
  };

  // Defaults: one replacement scalar advancing one byte.
  konst(1);
  set(L.step);
  konst(0xfffd);
  set(L.cp);
  byteAt(0);
  set(L.b);

  // Push one scalar contribution: the lead byte's payload (off < 0) or a
  // continuation byte's low bits, masked and shifted into place.
  const cpPart = (shift: number, mask: number, off: number): void => {
    if (off < 0) {
      get(L.b);
    } else {
      byteAt(off);
    }
    konst(mask);
    w.byte(OP_I32_AND);
    if (shift > 0) {
      konst(shift);
      w.byte(OP_I32_SHL);
    }
  };

  get(L.b);
  konst(0x80);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // ASCII: the byte is its own scalar.
  get(L.b);
  set(L.cp);
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xc2);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // 0x80..0xC1: a stray continuation byte or an overlong lead. Defaults stand.
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xe0);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Two-byte lead C2..DF.
  konst(1);
  set(L.ok);
  andOk(() => have(1));
  andOk(() => contAt(1));
  get(L.ok);
  w.byte(OP_IF).byte(BLOCK_VOID);
  cpPart(6, 0x1f, -1);
  cpPart(0, 0x3f, 1);
  w.byte(OP_I32_OR);
  set(L.cp);
  konst(2);
  set(L.step);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xf0);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Three-byte lead E0..EF. E0 excludes overlong (second byte >= 0xA0) and ED
  // excludes surrogates (second byte <= 0x9F). The surrogate law applies to
  // the ED lead ONLY: `b != 0xED`, spelled as `(b < 0xED) | (b > 0xED)`,
  // because ED sits mid-range — a plain `b < 0xED` would wrongly bind the
  // second byte of EE/EF leads too (U+FEFF and all of U+F000..U+FFFF decode
  // as three U+FFFD).
  konst(1);
  set(L.ok);
  andOk(() => have(2));
  andOk(() => contAt(1));
  andOk(() => {
    get(L.b);
    konst(0xe0);
    w.byte(OP_I32_GT_U);
    byteAt(1);
    konst(0x9f);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => {
    get(L.b);
    konst(0xed);
    w.byte(OP_I32_LT_U);
    get(L.b);
    konst(0xed);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_OR);
    byteAt(1);
    konst(0xa0);
    w.byte(OP_I32_LT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => contAt(2));
  get(L.ok);
  w.byte(OP_IF).byte(BLOCK_VOID);
  cpPart(12, 0x0f, -1);
  cpPart(6, 0x3f, 1);
  cpPart(0, 0x3f, 2);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_OR);
  set(L.cp);
  konst(3);
  set(L.step);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xf5);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Four-byte lead F0..F4 (F5..FF would encode past U+10FFFF). F0 excludes
  // overlong (second byte >= 0x90) and F4 stops at U+10FFFF (second <= 0x8F).
  konst(1);
  set(L.ok);
  andOk(() => have(3));
  andOk(() => contAt(1));
  andOk(() => {
    get(L.b);
    konst(0xf0);
    w.byte(OP_I32_GT_U);
    byteAt(1);
    konst(0x8f);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => {
    get(L.b);
    konst(0xf4);
    w.byte(OP_I32_LT_U);
    byteAt(1);
    konst(0x90);
    w.byte(OP_I32_LT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => contAt(2));
  andOk(() => contAt(3));
  get(L.ok);
  w.byte(OP_IF).byte(BLOCK_VOID);
  cpPart(18, 0x07, -1);
  cpPart(12, 0x3f, 1);
  cpPart(6, 0x3f, 2);
  cpPart(0, 0x3f, 3);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_OR);
  set(L.cp);
  konst(4);
  set(L.step);
  w.byte(OP_END); // the four-byte "ok" if
  w.byte(OP_END); // the b < 0xF5 if
  w.byte(OP_END); // the b < 0xF0 if
  w.byte(OP_END); // the b < 0xE0 if
  w.byte(OP_END); // the b < 0xC2 if
  w.byte(OP_END); // the b < 0x80 if
}

/** Emit `rho_str_chars(s: i32, arrTag: i32) -> i32`: decodes the string's
 * UTF-8 bytes into a fresh word-slot Array[char] and consumes `s`. Each byte
 * that cannot join a well-formed sequence yields one U+FFFD (see the decode
 * law on `emitUtf8DecodeStep`). An ASCII-flagged string (see STR_CAP) runs a
 * byte-per-iteration loop instead of the decoder: for bytes below 0x80 the
 * decode is the identity, so the array is the same either way. */
export function emitRhoStrCharsBody(arrNew: number, arrPush: number): Uint8Array {
  // params: 0 = s, 1 = arrTag
  // locals: 2 = arr, 3 = len, 4 = i, 5 = cp, 6 = step, 7 = b, 8 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(arrNew).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(3);
  // The push sequence is shared: dup the array in place and hand the fresh
  // reference to the owned push (rho_dup pops one stack copy; the leftover
  // copy is the receiver the push consumes).
  const push = (): void => {
    w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(arrPush);
  };
  // ASCII loop: one byte is one character.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_LOCAL_SET).u32(5);
  push();
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 4, len: 3, cp: 5, step: 6, b: 7, ok: 8 });
  // push takes ownership of the scalar and of a dup'd array reference
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(arrPush);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_eq_borrow(a: i32, b: i32) -> i32`: byte-by-byte string equality without dropping. */
export function emitRhoStrEqBorrowBody(): Uint8Array {
  // params: 0 = a, 1 = b; locals: 2 = lenA, 3 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  // if a == b return 1
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(1).byte(OP_RETURN).byte(OP_END);
  // lenA = *(a + 12); if lenA != *(b + 12) return 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_TEE).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  // loop i = 0..lenA-1
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_I32_CONST).s32(1).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_eq(a: i32, b: i32) -> i32`: compares a and b, drops both, returns 1 or 0. */
export function emitRhoStrEqBody(): Uint8Array {
  // params: 0 = a, 1 = b; local: 2 = res
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_STR_EQ_BORROW)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_eq_borrow(a: i32, b: i32) -> i32`: content equality for two
 * Bytes objects. Unlike a string, whose UTF-8 bytes sit inline at +20, a Bytes
 * object keeps a pointer to its buffer at +20 — the comparisons go through
 * that indirection (the table's slot key is the object pointer, so the table
 * can drop it like any heap key).
 */
export function emitRhoBytesEqBorrowBody(): Uint8Array {
  // params: 0 = a, 1 = b; locals: 2 = lenA, 3 = dataA, 4 = dataB, 5 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // if a == b return 1
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(1).byte(OP_RETURN).byte(OP_END);
  // lenA = *(a + 12); if lenA != *(b + 12) return 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_TEE).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  // dataA = *(a + 20); dataB = *(b + 20)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);
  // loop i = 0..lenA-1
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_I32_CONST).s32(1).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_cmp_borrow(a: i32, b: i32) -> i32`: the three-way
 * lexicographic compare behind the `Bytes` ordering operators — -1, 0 or 1
 * by unsigned byte, the shorter operand ordering first on a prefix tie
 * (the standard byte-string order). Reads the buffers through the indirect
 * data pointers the equality twin reads (a Bytes object keeps its buffer
 * pointer at +20); operands borrowed. LOAD8_U is zero-extending, so the
 * byte values compare unsigned through the signed i32 compares directly.
 */
export function emitRhoBytesCmpBorrowBody(): Uint8Array {
  // params: 0 = a, 1 = b; locals: 2 = lenA, 3 = dataA, 4 = dataB, 5 = i,
  // 6 = lenB, 7 = n (the common prefix length)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // if a == b return 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  // lenA = *(a + 12); lenB = *(b + 12); dataA = *(a + 20); dataB = *(b + 20)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);
  // n = min(lenA, lenB): select over (lenA, lenB, lenA < lenB)
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_LT_S).byte(OP_SELECT);
  w.byte(OP_LOCAL_SET).u32(7);
  // loop i = 0..n-1: the first differing byte decides
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID);
  // differing bytes: reload both, the unsigned values sit in 0..256 so the
  // signed compare is the unsigned one
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_LT_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(-1).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_I32_CONST).s32(1).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // prefix tie (or equal): the shorter operand orders first
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_LT_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(-1).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(1).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_len(s: i32) -> i32`: returns *(s + 12) and drops s. */
export function emitRhoStrLenBody(dropReceiver = true): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(1);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}
