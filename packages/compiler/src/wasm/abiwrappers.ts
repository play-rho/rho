/**
 * The compiler-side surface of the rich boundary (abi.ts): strings and byte
 * buffers cross as heap object POINTERS with the length in the object
 * header at +12 — the one offset every boundary shape shares (a string
 * keeps its bytes inline at +20; a Bytes/Array[byte] object keeps len at
 * +12 and an indirect data pointer at +20, which the reader follows). The
 * host-facing surface is one allocator, exported under a fixed name:
 *
 *   rho_abi_alloc(len: i32, kind: i32) -> ptr
 *
 * `kind` is the `rho_abi` section's own value-kind code (1 string, 2 Bytes,
 * 3 Array[byte], 8..13 the typed scalar arrays Array[i32], Array[i64],
 * Array[f32], Array[f64], Array[bool], Array[char]): code 1 yields the
 * string-shaped object every rho string
 * uses (payload inline at +20, strong RC 1, len/cap = len); code 2 yields a
 * fresh Bytes object (24 bytes, len/cap in bytes, an indirect data buffer at
 * +20 sized `max(len, 8)` and zeroed by the allocator, byte-packed the way
 * every Bytes object is); code 3 yields a fresh Array[byte] object under the
 * generic array law — 24 bytes, len/cap in ELEMENTS, an indirect data buffer
 * at +20 sized `max(len, 4)` byte-packed slots, element i at data+i, zeroed
 * by the allocator; codes 8..13 yield the typed scalar arrays under the same
 * law with the kind's slot width — 4-byte word slots for i32/f32/bool/char,
 * 8-byte slots for i64/f64, element i at data + width*i, len/cap in
 * ELEMENTS, zeroed by the allocator — so the module receives a READY object
 * of the kind its signature names, with no adapter standing between the host
 * and the export, for parameters or for results, and every rich value is one
 * i32: the pointer. The host writes the payload after allocating: at ptr+20
 * for a string, byte-packed through the data pointer at +20 for the byte
 * kinds, at the kind's slot stride for the typed arrays. The
 * release side is the runtime's own `rho_drop`, exported under the boundary
 * name `rho_abi_free(ptr)` (wasm exports one function under many names).
 *
 * Ownership law (mirrors the IR's RC discipline, see ir.ts):
 *
 * - A PARAMETER object is the host's allocation but the module's from the
 *   call on: it enters with strong RC 1 like any heap object, and the
 *   callee's ordinary RC machinery releases it — no host-side free exists
 *   for a parameter.
 * - A RESULT object leaves the call with its strong RC handed to the host —
 *   nothing on the module side releases it. The host copies what it needs
 *   and calls `rho_abi_free(ptr)` exactly once; the release rides the
 *   ordinary disposal walk, so an immortal (static-pool) string result
 *   frees as a no-op and a `Bytes` result releases its indirect buffer with
 *   the object. A host that never frees leaks (the leak shows in
 *   `__rho_live_objects`); a host that frees twice corrupts the heap the
 *   same way a double `drop` in rho would.
 *
 * The same law read BACKWARDS governs an `extern` whose signature carries
 * rich values (the import side of this boundary): a rich PARAMETER of an
 * extern is an object the CALLING rho code owns — the module passes the
 * pointer as the argument (still one i32, length in the header at +12) and
 * keeps ownership: the host BORROWS the bytes for the duration of the call
 * only and must not retain the pointer past it, and the caller's ordinary
 * RC machinery releases the object as usual — no wrapper, no alloc, no
 * release on the extern path at all. A rich RESULT of an extern is a
 * pointer the HOST allocated first by calling the module's exported
 * `rho_abi_alloc` (which is why a module whose reachable externs carry rich
 * values exports the same alloc/free pair a rich-exporting module does —
 * scalar-only modules still carry neither): the returned object enters the
 * module owned at strong RC 1, and the caller's ordinary RC machinery
 * releases it like anything else. The module TRUSTS the length field the
 * allocator wrote — the same law its own strings live by — and does NOT
 * UTF-8-validate a host-produced string result on this path (mirroring the
 * export side, where the JAVASCRIPT glue validates; a host that hands
 * garbage bytes gets garbage text, U+FFFD-per-invalid-sequence when it
 * comes back out through a validating glue). Zero is the failure report: no
 * heap object can live at 0 (the low memory is the runtime's static data),
 * so a host that could not allocate — or, under the generated glue, chose
 * to return null — returns 0, the call site's zero-check fills the trap
 * record with kind 6 (TRAP_KIND_EXTERN, ir.ts) naming the call site's
 * source offset, and the call traps. No new object-model state, no
 * reserved pointer: 0 is simply unreachable for a real allocation.
 *
 * Allocation failure reports through the build's ordinary OOM mechanism
 * (the kind-2 trap record plus `unreachable`, or the imported `rho.oom` hook
 * in hook builds) — never silently. The length field is authoritative from
 * allocation: the module reads ptr+12 and trusts it, the same law its own
 * strings live by. An unknown kind byte falls into the buffer path with a
 * garbage tag — only a module/host that disagree about the ABI can produce
 * one, and the section's version check refuses that pair before it loads.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { ByteWriter, encodeLocals, ValType } from "./encoder.js";
import { ARRAY_BYTE_TYPE_TAG, ARRAY_TYPE_TAG, BYTES_TYPE_TAG, STRING_TYPE_TAG } from "../types.js";
import { emitAllocSiteArg } from "./emit/alloc.js";

// Wasm opcodes (spec bytes; the emitter keeps its own private copies).
const OP_END = 0x0b;
const OP_IF = 0x04;
const OP_ELSE = 0x05;
const OP_CALL = 0x10;
const OP_LOCAL_GET = 0x20;
const OP_LOCAL_SET = 0x21;
const OP_I32_STORE = 0x36;
const OP_I32_CONST = 0x41;
const OP_I32_ADD = 0x6a;
const OP_I32_EQ = 0x46;
const OP_I32_GE_U = 0x4f;
const OP_I32_SHL = 0x74;
const OP_I32_OR = 0x72;
const OP_I32_MUL = 0x6c;
const OP_SELECT = 0x1b;

/**
 * Heap object layout offsets for strings and Bytes/Array objects (see
 * STR_LEN/STR_CAP/STR_IDX/STR_DATA in wasm/emit/layout.ts): a string's bytes
 * start at +24 (the header carries the side-index slot at +20, zeroed by the
 * allocation — the fresh string answers an unbuilt slot); a Bytes/Array
 * object stores its buffer pointer at +20.
 */
const LEN_OFFSET = 12;
const CAP_OFFSET = 16;
const STR_DATA_OFFSET = 24;
const BUF_PTR_OFFSET = 20;

/** The `rho_abi` value-kind codes the allocator's `kind` parameter takes. */
const KIND_STRING = 1;
const KIND_BYTES = 2;
const KIND_ARRAY_BYTE = 3;
const KIND_ARRAY_I64 = 9;
const KIND_ARRAY_F64 = 11;

// Tiny emitters for the moves the body spells most.
const get = (w: ByteWriter, i: number): void => void w.byte(OP_LOCAL_GET).u32(i);
const set = (w: ByteWriter, i: number): void => void w.byte(OP_LOCAL_SET).u32(i);
const cst = (w: ByteWriter, n: number): void => void w.byte(OP_I32_CONST).s32(n);

/**
 * Emit `rho_abi_alloc_obj(size: i32, tag: i32) -> i32`: allocate a heap
 * object of exactly `size` bytes under the runtime type tag `tag`, with
 * strong RC 1 and the payload zeroed — the ordinary `rho_alloc` with the
 * arguments handed through, exported under its boundary name for the
 * composite boundary kinds (rho_abi v1). A struct/enum/Option/Result value
 * crosses as ONE i32 (the object pointer, the same law the buffer kinds
 * live by), and this is how a parameter object comes into being: the host
 * allocates the shell the section's shape record sizes, writes the fields
 * or variant slots at the offsets the record names (a heap-typed field is
 * itself an object allocated first through `rho_abi_alloc` or a recursive
 * `rho_abi_alloc_obj`), and hands the pointer over — the module owns the
 * object from the call on and its ordinary RC machinery releases the whole
 * tree. A result leaves the call host-owned; the host reads the shape out
 * and releases the root with `rho_abi_free` once — the runtime's disposal
 * walk releases the nested objects through the type tag. Only a module
 * whose exports carry a composite kind exports this (the buffer-only kinds
 * keep the plain `rho_abi_alloc`/`rho_abi_free` pair alone); the drop side
 * is always the included `rho_drop` under its boundary name.
 */
export function emitRhoAbiAllocObjBody(indexOf: (name: string) => number): Uint8Array {
  // params: 0 = size, 1 = tag.
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  get(w, 0);
  get(w, 1);
  // The boundary allocators are runtime helpers — no source site — so the
  // alloc-log build's third argument is the constant 0.
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(indexOf("rho_alloc"));
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_abi_alloc(len: i32, kind: i32) -> i32`: allocate a heap object
 * of the requested boundary kind holding `len` payload units, with strong
 * RC 1 and the length/capacity fields filled — the authoritative length
 * from here on — and return the object pointer. Kind 1 yields the
 * string-shaped object every rho string uses (so a `string` parameter or
 * result needs no conversion anywhere); kind 2 yields a fresh `Bytes`
 * object whose indirect data buffer is `max(len, 8)` zeroed bytes (the
 * shape `bytes_new` starts from), byte-packed the way every Bytes object
 * is; kind 3 yields a fresh `Array[byte]` object of the byte-packed array's
 * own shape — `max(len, 4)` element slots of one byte each (`rho_array_new1`
 * starts at four bytes), the length and capacity fields in elements, the
 * payload behind the data pointer at +20 with element i at data + i, the
 * same packing the module's own byte arrays use. Kinds 8..13 yield the
 * typed scalar arrays (`Array[i32]`, `Array[i64]`, `Array[f32]`,
 * `Array[f64]`, `Array[bool]`, `Array[char]`) under the shared scalar-array
 * tag the module's own word-slot arrays carry: `max(len, 4)` element slots
 * (`rho_array_new`'s starter capacity) of the kind's slot width — 4 bytes
 * for the word-slot kinds i32/f32/bool/char, 8 bytes for the wide kinds
 * i64/f64 — element i at data + width*i, zeroed by the allocator, the
 * length and capacity in ELEMENTS, so a drop recycles the buffer exactly
 * the way it recycles the module's own arrays (wide buffers state cap * 4,
 * at or below the block's true capacity, per the free-list law). A host
 * fills element i at data + width*i through the data pointer at obj+20.
 * `rho_drop` recycles every shape without a special case: the sizes match
 * what the module's own allocations of the same kinds use.
 */
export function emitRhoAbiAllocBody(indexOf: (name: string) => number): Uint8Array {
  // params: 0 = len, 1 = kind; locals: 2 = obj, 3 = data, 4 = cap bytes,
  // 5 = cap (bytes for kind 2, element slots for the array kinds),
  // 6 = stride (bytes per element slot).
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // if kind == KIND_STRING: the string path — the same shape and size class
  // every heap string has (rho_alloc(24 + len, tag 0), len/cap = len, the
  // side-index slot zeroed by the allocation).
  // Otherwise the buffer path (kinds 2, 3 and the typed arrays): a fresh
  // collection object of the exact shape the boundary kind's own
  // constructor builds.
  get(w, 1);
  cst(w, KIND_STRING);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(0x40);
  cst(w, STR_DATA_OFFSET);
  get(w, 0);
  w.byte(OP_I32_ADD);
  cst(w, STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(indexOf("rho_alloc"));
  set(w, 2);
  // *(obj + LEN) = len; *(obj + CAP) = len.
  get(w, 2);
  get(w, 0);
  w.byte(OP_I32_STORE).u32(2).u32(LEN_OFFSET);
  get(w, 2);
  get(w, 0);
  w.byte(OP_I32_STORE).u32(2).u32(CAP_OFFSET);
  w.byte(OP_ELSE);
  // tag = kind == BYTES ? BYTES : kind == ARRAY_BYTE ? ARRAY_BYTE : ARRAY —
  // the typed scalar arrays carry the same tag the module's own word-slot
  // arrays do (wide-slot i64/f64 arrays carry it too; the disposal walk
  // recycles their buffers understated, per the free-list law). The two
  // selects chain [24, tag] for rho_alloc(24, tag).
  cst(w, 24);
  cst(w, BYTES_TYPE_TAG);
  cst(w, ARRAY_BYTE_TYPE_TAG);
  cst(w, ARRAY_TYPE_TAG);
  get(w, 1);
  cst(w, KIND_ARRAY_BYTE);
  w.byte(OP_I32_EQ);
  w.byte(OP_SELECT);
  get(w, 1);
  cst(w, KIND_BYTES);
  w.byte(OP_I32_EQ);
  w.byte(OP_SELECT);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(indexOf("rho_alloc"));
  set(w, 2);
  // stride = (kind == ARRAY_I64 || kind == ARRAY_F64) ? 8
  //        : (kind == BYTES || kind == ARRAY_BYTE) ? 1 : 4 — bytes per
  // element slot: the byte kinds are byte-packed, the word-slot array kinds
  // (i32, f32, bool, char) ride 4-byte slots, the wide kinds 8.
  get(w, 1);
  cst(w, KIND_ARRAY_I64);
  w.byte(OP_I32_EQ);
  get(w, 1);
  cst(w, KIND_ARRAY_F64);
  w.byte(OP_I32_EQ);
  w.byte(OP_I32_OR);
  w.byte(OP_IF).byte(0x7f);
  cst(w, 8);
  w.byte(OP_ELSE);
  get(w, 1);
  cst(w, KIND_BYTES);
  w.byte(OP_I32_EQ);
  get(w, 1);
  cst(w, KIND_ARRAY_BYTE);
  w.byte(OP_I32_EQ);
  w.byte(OP_I32_OR);
  w.byte(OP_IF).byte(0x7f);
  cst(w, 1);
  w.byte(OP_ELSE);
  cst(w, 4);
  w.byte(OP_END);
  w.byte(OP_END);
  set(w, 6);
  // cap = kind == BYTES ? max(len, 8) : max(len, 4) — never smaller than
  // the shape the kind's own constructor starts with (cap is ELEMENT slots
  // for the array kinds, bytes for Bytes; their first growth doubles from
  // there).
  get(w, 1);
  cst(w, KIND_BYTES);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(0x7f);
  get(w, 0);
  cst(w, 8);
  get(w, 0);
  cst(w, 8);
  w.byte(OP_I32_GE_U);
  w.byte(OP_SELECT);
  w.byte(OP_ELSE);
  get(w, 0);
  cst(w, 4);
  get(w, 0);
  cst(w, 4);
  w.byte(OP_I32_GE_U);
  w.byte(OP_SELECT);
  w.byte(OP_END);
  set(w, 5);
  // capBytes = cap * stride (Bytes and Array[byte] are byte-packed —
  // stride 1 —, the word-slot array kinds ride 4-byte slots, the wide
  // kinds 8-byte slots).
  get(w, 5);
  get(w, 6);
  w.byte(OP_I32_MUL);
  set(w, 4);
  // data = rho_raw_alloc(capBytes)
  get(w, 4);
  w.byte(OP_CALL).u32(indexOf("rho_raw_alloc"));
  set(w, 3);
  // *(obj + LEN) = len; *(obj + CAP) = cap; *(obj + STR_DATA) = data.
  get(w, 2);
  get(w, 0);
  w.byte(OP_I32_STORE).u32(2).u32(LEN_OFFSET);
  get(w, 2);
  get(w, 5);
  w.byte(OP_I32_STORE).u32(2).u32(CAP_OFFSET);
  get(w, 2);
  get(w, 3);
  w.byte(OP_I32_STORE).u32(2).u32(BUF_PTR_OFFSET);
  w.byte(OP_END);
  get(w, 2);
  w.byte(OP_END);
  return w.bytes;
}
