// The WASI I/O bodies (print, printInt, printChar, readLine), the leak counter and the _start wrapper, moved verbatim from wasm/emit.ts.

import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_ELSE, OP_END, OP_GLOBAL_GET, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_DIV_U, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GT_S, OP_I32_GT_U, OP_I32_LE_S, OP_I32_LOAD, OP_I32_LOAD8_U, OP_I32_LT_S, OP_I32_LT_U, OP_I32_OR, OP_I32_REM_U, OP_I32_SHR_U, OP_I32_STORE, OP_I32_STORE8, OP_I32_SUB, OP_I32_WRAP_I64, OP_I64_CONST, OP_I64_DIV_U, OP_I64_EQZ, OP_I64_LT_S, OP_I64_REM_U, OP_I64_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_LOOP, OP_RETURN, OP_UNREACHABLE } from "./ops.js";
import { ByteWriter, ValType } from "../encoder.js";
import { FN_RHO_ALLOC, FN_RHO_ALLOC_STRING, FN_RHO_DROP } from "./ordinals.js";
import { GLOBAL_LIVE_OBJECTS, INPUT_BUF, INPUT_BUF_CAP, INPUT_EOF, INPUT_LEN, SCRATCH_BYTE, SCRATCH_IOV, SCRATCH_NWRITTEN, SCRATCH_PRINT, STR_DATA, STR_LEN } from "./layout.js";
import { emitAllocSiteArg } from "./alloc.js";
import { WasmVal } from "../../types.js";
import { encodeLocals } from "./typetable.js";
import { fnFdRead, fnFdWrite, fnProcExit, rt } from "./state.js";

/**
 * Emit `rho_print(fd: i32, s: i32, newline: i32)`: writes the bytes of `s` to
 * the file descriptor through WASI `fd_write`, consumes `s`, and writes a
 * newline when asked. A write that fails or stops makes the module trap.
 */
export function emitRhoPrintBody(): Uint8Array {
  // params: 0 = fd, 1 = s, 2 = newline
  // locals: 3 = i, 4 = len, 5 = written
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));

  // Write the iovec in scratch memory (pointer at SCRATCH_IOV, length after it).
  const write = (): void => {
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN);
    w.byte(OP_CALL).u32(fnFdWrite);
    // errno != 0
    w.byte(OP_I32_EQZ);
    w.byte(OP_I32_EQZ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_UNREACHABLE);
    w.byte(OP_END);
  };

  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_RETURN).byte(OP_END);

  // for i = 0; i < len; i += written
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);

  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(0).u32(4);
  write();

  // A write that reports nothing would never end the loop.
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(0).byte(OP_I32_LE_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_UNREACHABLE).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));

  w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(SCRATCH_BYTE).byte(OP_I32_CONST).s32(10).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(SCRATCH_BYTE);
  w.byte(OP_I32_STORE).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_STORE).u32(0).u32(4);
  write();
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The partial-write loop shared by the direct print helpers: the bytes staged
 * at `SCRATCH_PRINT` (the caller has already stored `total` of them) go out
 * through one iovec that advances over whatever the host reports writing, the
 * same way rho_print walks a heap string. A failing or stalled write traps.
 * `param0` is the fd; `total`/`cursor`/`written` are i32 locals.
 */
export function emitPrintScratchFlush(w: ByteWriter, total: number, cursor: number, written: number): void {
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(cursor);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(cursor).byte(OP_LOCAL_GET).u32(total).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(SCRATCH_PRINT).byte(OP_LOCAL_GET).u32(cursor).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_LOCAL_GET).u32(total).byte(OP_LOCAL_GET).u32(cursor).byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(0).u32(4);
  w.byte(OP_LOCAL_GET).u32(0); // fd
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN);
  w.byte(OP_CALL).u32(fnFdWrite);
  w.byte(OP_I32_EQZ);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(written);
  w.byte(OP_LOCAL_GET).u32(written);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_LE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(cursor).byte(OP_LOCAL_GET).u32(written).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(cursor);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * `rho_print_i32(fd, v, newline)`, `rho_print_byte(fd, v, newline)` and
 * `rho_print_i64(fd, v: i64, newline)`: the decimal text of `v` (signed like
 * rho_fmt_i32/rho_fmt_i64, unsigned like rho_fmt_byte — the negation wraps, so
 * the most negative value comes out as its unsigned magnitude), then the
 * optional newline, staged in the print scratch and flushed through one
 * fd_write. Nothing is allocated and nothing is dropped; the digits match the
 * formatter's because they run the same division loop.
 */
export function emitRhoPrintIntBody(wide: boolean, signed: boolean): Uint8Array {
  // params: 0 = fd, 1 = v (word), 2 = newline
  // locals: 3 = magnitude (word), 4 = length (then the total), 5 = quotient
  //         (word), 6 = digit cursor, 7 = written count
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

  // magnitude = signed && v < 0 ? -v : v
  if (signed) {
    get(1);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(word);
    wordConst(0);
    get(1);
    w.byte(sub);
    w.byte(OP_ELSE);
    get(1);
    w.byte(OP_END);
    set(3);
  } else {
    get(1);
    set(3);
  }

  // length = number of digits of the magnitude (at least 1), plus the sign
  konst(1);
  set(4);
  get(3);
  wordConst(10);
  w.byte(divU);
  set(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(5);
  isZero();
  w.byte(OP_BR_IF).u32(1);
  get(4);
  konst(1);
  w.byte(OP_I32_ADD);
  set(4);
  get(5);
  wordConst(10);
  w.byte(divU);
  set(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    get(4);
    get(1);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_I32_ADD);
    set(4);
  }

  // Fill from the end, one digit per step, while the magnitude is not zero.
  get(4);
  set(6);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(6);
  konst(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(6);
  konst(SCRATCH_PRINT);
  w.byte(OP_I32_ADD);
  konst(48);
  get(3);
  wordConst(10);
  w.byte(remU);
  if (wide) w.byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  get(3);
  wordConst(10);
  w.byte(divU);
  set(3);
  get(3);
  isZero();
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  if (signed) {
    get(1);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(BLOCK_VOID);
    konst(SCRATCH_PRINT);
    konst(45);
    w.byte(OP_I32_STORE8).u32(0).u32(0);
    w.byte(OP_END);
  }

  // The newline rides the same run of bytes, so one fd_write covers both.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
  konst(SCRATCH_PRINT);
  get(4);
  w.byte(OP_I32_ADD);
  konst(10);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  get(4);
  konst(1);
  w.byte(OP_I32_ADD);
  set(4);
  w.byte(OP_END);

  emitPrintScratchFlush(w, 4, 6, 7);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * `rho_print_char(fd, cp, newline)`: the UTF-8 encoding of the code point (an
 * invalid one becomes U+FFFD, exactly like rho_fmt_char), then the optional
 * newline, staged in the print scratch and flushed through one fd_write.
 * Nothing is allocated and nothing is dropped.
 */
export function emitRhoPrintCharBody(): Uint8Array {
  // params: 0 = fd, 1 = cp, 2 = newline; locals: 3 = length, 4 = cursor,
  //         5 = written count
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
  const below = (limit: number): void => {
    get(1);
    konst(limit);
    w.byte(OP_I32_LT_U);
  };
  // *(SCRATCH_PRINT + at) = ((cp >> shift) & mask) | tag
  const byte = (at: number, shift: number, mask: number, tag: number): void => {
    konst(SCRATCH_PRINT + at);
    get(1);
    if (shift > 0) {
      konst(shift);
      w.byte(OP_I32_SHR_U);
    }
    konst(mask);
    w.byte(OP_I32_AND);
    konst(tag);
    w.byte(OP_I32_OR);
    w.byte(OP_I32_STORE8).u32(0).u32(0);
  };

  // An invalid code point (past the last one, or a surrogate) becomes U+FFFD.
  get(1);
  konst(0x10ffff);
  w.byte(OP_I32_GT_U);
  get(1);
  konst(0xd800);
  w.byte(OP_I32_SUB);
  konst(0x200);
  w.byte(OP_I32_LT_U);
  w.byte(OP_I32_OR);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(0xfffd);
  set(1);
  w.byte(OP_END);

  // length = 1, 2, 3 or 4 bytes
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(1);
  set(3);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(2);
  set(3);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(3);
  set(3);
  w.byte(OP_ELSE);
  konst(4);
  set(3);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);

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

  // The newline rides the same run of bytes, so one fd_write covers both.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
  konst(SCRATCH_PRINT);
  get(3);
  w.byte(OP_I32_ADD);
  konst(10);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  get(3);
  konst(1);
  w.byte(OP_I32_ADD);
  set(3);
  w.byte(OP_END);

  emitPrintScratchFlush(w, 3, 4, 5);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_read_line(optTypeId, optSize) -> i32`: one line of standard
 * input as Some of a string — its trailing newline (and a `\r` of a CRLF
 * pair) stripped — or None exactly at end-of-file. The two were one empty
 * string before; the Option is what tells them apart (item 90's law).
 *
 * The line is served from the stdin queue, which earlier calls and the host's
 * `fd_read` refills have filled. Bytes are appended until a `\n` appears or
 * the input ends; a line longer than the queue is spilled into a heap string
 * and continued, so any length reads back whole. The string is built with
 * `rho_alloc_string` (and `rho_str_concat` across spills); the Option object
 * is a plain alloc over the call site's own Option[string] (the pair the
 * checker instantiates and the lowerer passes), the string pointer riding
 * +12 on Some — the same build rho_str_from_bytes's strict arm keeps.
 */
export function emitRhoReadLineBody(concatIdx: number): Uint8Array {
  // params: 0 = optTypeId, 1 = optSize (the call site's Option[string])
  // locals: 2 = result (string or 0), 3 = len, 4 = newline index (-1 none),
  //         5 = piece, 6 = lineLen, 7 = scratch (index, space, count),
  //         8/9 = shift source/destination while consuming a line,
  //         10 = the Option object the call answers
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // Wrap the fresh line in Some: the option object is a plain alloc whose
  // tag word already carries variant 0, the string pointer rides +12 —
  // exactly the build rho_str_from_bytes's strict arm keeps.
  const someOf = (): void => {
    w.byte(OP_LOCAL_GET).u32(1);
    w.byte(OP_LOCAL_GET).u32(0);
    emitAllocSiteArg(w, 0);
    w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(10);
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_STORE).u32(2).u32(12);
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_RETURN);
  };
  // The end-of-input answer: None — the tag word carries variant 1 over the
  // call site's own type id (typeId | 1 << 16; a type id fills 16 bits).
  const noneOf = (): void => {
    w.byte(OP_LOCAL_GET).u32(1);
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(1 << 16);
    w.byte(OP_I32_OR);
    emitAllocSiteArg(w, 0);
    w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(10);
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_RETURN);
  };

  // result = 0
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(2);

  w.byte(OP_LOOP).byte(BLOCK_VOID); // $again
  // len = *(INPUT_LEN)
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);

  // Scan the queue for a newline; local 4 keeps its index, or -1.
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7); // i
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // $done
  w.byte(OP_LOOP).byte(BLOCK_VOID); // $scan
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(10).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_SET).u32(4); // nl = i
  w.byte(OP_BR).u32(2); // out through $done
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END); // end $scan
  w.byte(OP_END); // end $done

  // A newline is in the queue: serve the line and return.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(0).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  // lineLen = nl; a '\r' directly before the newline goes too
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(13).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_END);
  w.byte(OP_END);
  // A newline that lands on the queue's first byte cuts a spilled line in two:
  // drop the '\r' that the previous spill left at the end of `result`.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
  // rl = *(result + STR_LEN)
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(13).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  // result = alloc(INPUT_BUF, lineLen), or concat(result, that) across a spill
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(6).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(6).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(concatIdx).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_END);
  // Consume the line and its newline: [nl+1, len) moves to the front.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(8);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(8).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(9).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(8).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_LOCAL_GET).u32(8).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(8);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // len -= nl + 1; *(INPUT_LEN) = len
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(0);
  someOf();
  w.byte(OP_END); // end if newline found

  // No newline queued: at end of input the rest is the last line.
  w.byte(OP_I32_CONST).s32(INPUT_EOF).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(concatIdx).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  // No bytes at all: None — the end, never an empty line.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  noneOf();
  w.byte(OP_END);
  someOf();
  w.byte(OP_END); // end if EOF

  // Refill: ask fd 0 for as much as the queue can take.
  w.byte(OP_I32_CONST).s32(INPUT_BUF_CAP).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(7); // space
  // A full queue without a newline: spill it into `result` and keep reading.
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(concatIdx).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(1); // back to $again
  w.byte(OP_END);
  // iovec { INPUT_BUF + len, space }, then fd_read(0, iov, 1, &count)
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV).byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN);
  w.byte(OP_CALL).u32(fnFdRead);
  // A read that fails makes the module trap, like a write that fails.
  w.byte(OP_I32_EQZ).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_UNREACHABLE).byte(OP_END);
  // n = count; nothing read is the end of the input.
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_EOF).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  // Append: len += n; *(INPUT_LEN) = len
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(0); // back to $again
  w.byte(OP_END); // end $again
  // The loop never falls through; this keeps the Wasm stack valid.
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_live_objects() -> i32`: returns current live heap object count.
 */
export function emitRhoLiveObjectsBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body of `_start`, the WASI-command wrapper a module with a `main`
 * carries: call `main`, then relay its result to the process exit status
 * through `proc_exit`, truncated to the low byte — the status a POSIX process
 * exposes, and the one `rho run` exits with as well. An i64 result wraps to
 * i32 first; a unit main returns without calling `proc_exit`, which an engine
 * reads as success. In real WASI `proc_exit` never returns; the host shim
 * ends the program the same way, so the trailing `end` is only reached by a
 * unit main.
 */
export function emitStartBody(mainIdx: number, ret: WasmVal | "none"): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_CALL).u32(mainIdx);
  if (ret === "i32" || ret === "i64") {
    if (ret === "i64") {
      w.byte(OP_I32_WRAP_I64);
    }
    w.byte(OP_I32_CONST).s32(255);
    w.byte(OP_I32_AND);
    w.byte(OP_CALL).u32(fnProcExit);
  }
  w.byte(OP_END);
  return w.bytes;
}
