/**
 * The import-boundary codec: the decode/encode halves of the rich-extern
 * wrappers. A rich parameter arrives DECODED (a string per the non-fatal
 * decode law, a buffer as a live Uint8Array view over module memory — the
 * borrow law: the module owns the object, the host reads it for the call
 * only, a growth detaches it); a rich result is validated, allocated through
 * the module's own `rho_abi_alloc`, filled, and handed over as the pointer
 * the module owns from the call on — with `null`/`undefined` crossing as 0,
 * the allocation-failure report.
 */

import { checkSpan } from "./walk.js";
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
  /** Borrow the buffer an import parameter carries (byte-packed behind the data pointer at obj+20). */
  readBytes(who: string, ptr: number): Uint8Array;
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
      checkSpan(size, ptr, 20, who + ": the borrowed string at " + ptr);
      const len = view.getUint32(ptr + 12, true);
      checkSpan(size, ptr + 20, len, who + ": the borrowed string at " + ptr);
      return DECODER.decode(bytes.subarray(ptr + 20, ptr + 20 + len));
    },
    readBytes(who: string, ptr: number): Uint8Array {
      const { view, bytes, size } = views();
      checkSpan(size, ptr, 24, who + ": the borrowed buffer at " + ptr);
      const len = view.getUint32(ptr + 12, true);
      const data = view.getUint32(ptr + 20, true);
      checkSpan(size, data, len, who + ": the borrowed buffer at " + ptr);
      return bytes.subarray(data, data + len);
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
      views().bytes.set(e, p + 20);
      return p;
    },
    storeBytes(who: string, value: unknown, kind: "bytes" | "array-byte"): number {
      if (value === null || value === undefined) return 0;
      if (!(value instanceof Uint8Array)) {
        throw new TypeError(`${who}: the result must be a Uint8Array (or null to report allocation failure)`);
      }
      const unit = kind === "array-byte" ? "elements" : "bytes";
      if (value.length > MAX_BYTES) {
        throw new TypeError(`${who}: the result must be a Uint8Array of at most ${MAX_BYTES} ${unit}`);
      }
      if (value.byteLength === 0 && isDetached(value)) {
        throw new TypeError(`${who}: the result must be a live Uint8Array (one over a detached ArrayBuffer is refused)`);
      }
      const p = alloc(value.length, kind === "bytes" ? 2 : 3);
      {
        const v = views();
        v.bytes.set(value, v.view.getUint32(p + 20, true));
      }
      return p;
    },
  };
}
