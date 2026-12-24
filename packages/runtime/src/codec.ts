/**
 * The import-boundary codec: the decode/encode halves of the rich-extern
 * wrappers. A rich parameter arrives DECODED (a string per the non-fatal
 * decode law, a buffer under the mode its crossing keeps — the live borrow
 * a plain import wrapper hands the host reads for the call only, the fresh
 * copy a crossing that hands the host a value it keeps answers); a rich
 * result is validated, allocated through the module's own `rho_abi_alloc`,
 * filled, and handed over as the pointer the module owns from the call on —
 * with `null`/`undefined` crossing as 0, the allocation-failure report. The
 * typed scalar arrays join the same law through `readArray`: a VIEW (the
 * exact class over the data region, the borrow the buffer views live by) or
 * a COPY (a fresh typed array the host owns), per the caller's mode.
 */

import { checkSpan, isByteView, bytesOfView, byteViewBufferIsDetached, BYTE_VIEW_EXPECTED, BYTE_VIEW_LIVE, ARRAY_INFO } from "./walk.js";
import { isDetached, type RhoMemoryViews } from "./views.js";

export interface ImportCodecEnv {
  /** The view cache over the instance's linear memory. */
  views: () => RhoMemoryViews;
  /** The module's `rho_abi_alloc`. */
  alloc: (len: number, kind: number) => number;
  /** The boundary's UTF-8 encoder. */
  enc: TextEncoder;
}

export interface ImportCodec {
  /** Decode the string an import parameter carries (inline at ptr+20, length in the header at +12). */
  readString(who: string, ptr: number): string;
  /**
   * Read the buffer an import parameter carries (byte-packed behind the data
   * pointer at obj+20), under the mode its crossing keeps:
   *
   * - `"view"` answers the live borrow — a subarray over module memory,
   *   detached by a growth and dead the moment the module frees the object.
   *   The plain import wrappers' law: the host consumes the parameter during
   *   the call, and nothing it keeps outlives the borrow.
   * - `"copy"` answers a fresh Uint8Array the host keeps — the deep-copy
   *   law's byte flavor. The law of every crossing that hands the host a
   *   value it stores (the dynamic doors' set/call arguments, a callback's
   *   Bytes result read before its block frees): a stored value backed by
   *   module memory reads freed, reused bytes — the corruption the copy law
   *   refuses, never silently.
   */
  readBytes(who: string, ptr: number, mode: "view" | "copy"): Uint8Array;
  /**
   * Read the typed scalar array an import parameter carries: a live view of
   * the exact class over the data region (`mode: "view"` — the borrow the
   * buffer views live by, detached by a growth), or a fresh typed array the
   * host owns (`mode: "copy"`). `Array[bool]` has no JS typed array, so
   * both modes answer a plain `boolean[]`.
   */
  readArray(kind: string, ptr: number, mode: "view" | "copy"): unknown;
  /** Validate and store a host string as the module's object; null/undefined crosses as 0. */
  storeString(who: string, value: unknown): number;
  /** Validate and store a host buffer as the module's object; null/undefined crosses as 0. */
  storeBytes(who: string, value: unknown, kind: "bytes" | "array-byte"): number;
}

/** The largest store the codec will ask the module to allocate, in bytes/elements. */
const MAX_BYTES = 2147483647;

// The non-fatal decoder: invalid UTF-8 reads as U+FFFD, never throwing —
// rho strings are always valid, but the borrow law lets a host pass raw
// buffer kinds through and read them back as strings only at its own
// discretion. A non-streaming decode is stateless, so one instance serves
// every call.
const DECODER = new TextDecoder();

export function makeImportCodec(env: ImportCodecEnv): ImportCodec {
  const { views, alloc, enc } = env;
  return {
    readString(who: string, ptr: number): string {
      const { view, bytes, size } = views();
      // The span law: the object header and the payload span it names are
      // checked against the memory's size before the first byte moves — a
      // corrupt length refuses naming the import, never truncates silently.
      checkSpan(size, ptr, 24, who + ": the borrowed string at " + ptr);
      const len = view.getUint32(ptr + 12, true);
      checkSpan(size, ptr + 24, len, who + ": the borrowed string at " + ptr);
      return DECODER.decode(bytes.subarray(ptr + 24, ptr + 24 + len));
    },
    readBytes(who: string, ptr: number, mode: "view" | "copy"): Uint8Array {
      const { view, bytes, size } = views();
      checkSpan(size, ptr, 24, who + ": the borrowed buffer at " + ptr);
      const len = view.getUint32(ptr + 12, true);
      const data = view.getUint32(ptr + 20, true);
      checkSpan(size, data, len, who + ": the borrowed buffer at " + ptr);
      const borrowed = bytes.subarray(data, data + len);
      return mode === "copy" ? borrowed.slice() : borrowed;
    },
    readArray(kind: string, ptr: number, mode: "view" | "copy"): unknown {
      const row = ARRAY_INFO[kind];
      if (row === undefined) {
        throw new TypeError(`${kind}: the section names no typed-array kind this codec maps`);
      }
      const { view, bytes, size } = views();
      // The span law, the same one readString/readBytes keep: the header and
      // the data region it names are checked against the memory's size before
      // the first byte moves — a corrupt length refuses naming the read and
      // the span, never the engine's bare RangeError from the typed-array
      // constructor (or from a DataView read past the end on the bool path).
      const what = "the borrowed " + kind + " array at " + ptr;
      checkSpan(size, ptr, 24, what);
      const len = view.getUint32(ptr + 12, true);
      const data = view.getUint32(ptr + 20, true);
      const width = row.c === null ? 4 : row.e === "i64" || row.e === "f64" ? 8 : 4;
      checkSpan(size, data, len * width, what);
      // No boolean typed array exists in JS: both modes answer the plain
      // array, reading the module's 0/1 word slots.
      if (row.c === null) {
        const out = new Array(len);
        for (let j = 0; j < len; j++) out[j] = view.getUint32(data + 4 * j, true) !== 0;
        return out;
      }
      const exact = new (row.c as any)(bytes.buffer, data, len);
      return mode === "view" ? exact : exact.slice();
    },
    storeString(who: string, value: unknown): number {
      if (value === null || value === undefined) return 0;
      if (typeof value !== "string") {
        throw new TypeError(`${who}: the result must be a string (or null to report allocation failure)`);
      }
      const e = enc.encode(value);
      if (e.length > MAX_BYTES) {
        throw new TypeError(`${who}: the result must be a string of at most ${MAX_BYTES} bytes`);
      }
      const p = alloc(e.length, 1);
      views().bytes.set(e, p + 24);
      return p;
    },
    storeBytes(who: string, value: unknown, kind: "bytes" | "array-byte"): number {
      if (value === null || value === undefined) return 0;
      // The byte views over the right element type (the declaration
      // polish law): the unsigned 8-bit classes and DataView — the same
      // acceptance a Bytes/Array[byte] export parameter takes, one law both
      // ways across the boundary. A DataView reads through its normalized
      // bytes (set() takes typed-array sources only).
      if (!isByteView(value)) {
        throw new TypeError(`${who}: the result must be ${BYTE_VIEW_EXPECTED} (or null to report allocation failure)`);
      }
      if (byteViewBufferIsDetached(value)) {
        throw new TypeError(`${who}: the result must be ${BYTE_VIEW_LIVE}`);
      }
      const bytes = bytesOfView(value);
      const unit = kind === "array-byte" ? "elements" : "bytes";
      if (bytes.length > MAX_BYTES) {
        throw new TypeError(`${who}: the result must be ${BYTE_VIEW_EXPECTED} of at most ${MAX_BYTES} ${unit}`);
      }
      if (bytes.byteLength === 0 && isDetached(bytes)) {
        throw new TypeError(`${who}: the result must be ${BYTE_VIEW_LIVE}`);
      }
      const p = alloc(bytes.length, kind === "bytes" ? 2 : 3);
      {
        const v = views();
        v.bytes.set(bytes, v.view.getUint32(p + 20, true));
      }
      return p;
    },
  };
}
