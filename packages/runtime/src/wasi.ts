/**
 * The WASI streams shims the generated glue binds: `fd_write`, `fd_read` and
 * `proc_exit`, built for exactly the pairs a module declares. The bodies
 * mirror the compiler's own host shims under the full span law: the iovec
 * table, the result pointer and every span are checked inside linear memory
 * before anything moves, a lie anywhere answers the same EBADF 8 a bad
 * descriptor gets (never a host-side RangeError escaping into the module
 * call), and the count cell is written only on success. `fd_read`'s pre-pass
 * walks every span before the first pull, and its fill loop re-checks each
 * span, because a self-overlapping table's earlier fill can overwrite a
 * later entry. On top of the law: the streaming decode across iovecs and the
 * short-read remainder, so a program behaves identically under every host.
 */

import { RhoExit } from "./errors.js";
import type { RhoMemoryViews } from "./views.js";

/** Receives the program's fd 1/fd 2 text, one call per write. */
export type WasiWrite = (text: string, fd: number) => void;

/**
 * Serves stdin bytes for readLine(). Each call returns the next chunk, or
 * null once the source is exhausted. A chunk longer than the module asked
 * for keeps its unread remainder here until the next `fd_read`, so no byte
 * is lost and a short read never blocks a longer one.
 */
export type WasiRead = () => Uint8Array | null;

/** The shim functions one streams group binds, keyed as WASI spells them. */
export interface WasiStreams {
  fd_write: (fd: number, iovs: number, iovsLen: number, nwritten: number) => number;
  fd_read: (fd: number, iovs: number, iovsLen: number, nread: number) => number;
  proc_exit: (code: number) => never;
}

export interface WasiStreamsOptions {
  /** The view cache over the instance's linear memory. */
  views: () => RhoMemoryViews;
  write: WasiWrite;
  read: WasiRead;
}

/** WASI errno: bad file descriptor — the answer every lie in a span table gets. */
const EBADF = 8;

/**
 * The full streams shim set over one view cache and one write/read pair.
 * A host that declares only some of the pairs binds only those — the shims
 * are functions and carry no state beyond the cache they share, so binding
 * a subset costs nothing and behaves identically.
 */
export function wasiStreams(options: WasiStreamsOptions): WasiStreams {
  const { views, write, read } = options;
  let pending: Uint8Array | null = null;
  let pendingOffset = 0;
  const pull = (target: Uint8Array, start: number, want: number): number => {
    let filled = 0;
    while (filled < want) {
      if (pending === null || pendingOffset >= pending.length) {
        const chunk = read();
        pendingOffset = 0;
        if (chunk === null || chunk === undefined || chunk.length === 0) {
          pending = null;
          break;
        }
        pending = chunk;
      }
      const take = Math.min(want - filled, pending.length - pendingOffset);
      target.set(pending.subarray(pendingOffset, pendingOffset + take), start + filled);
      pendingOffset += take;
      filled += take;
    }
    return filled;
  };
  const decoder = new TextDecoder();
  /**
   * One span of the module's linear memory, in a shape TextDecoder
   * accepts: a view over a SHARED buffer (the threads build's memory)
   * is refused by decode's own law, so a span over one copies before
   * the decode; a plain memory's spans stay zero-copy subarrays. The
   * check reads the `SharedArrayBuffer` binding through `globalThis`:
   * a browser page the COOP/COEP headers do not isolate has no such
   * binding at all, and a bare `instanceof` would raise a ReferenceError
   * there — every `fd_write` on a non-isolated page walks this function.
   */
  const sharedTag = (globalThis as { SharedArrayBuffer?: typeof SharedArrayBuffer }).SharedArrayBuffer;
  const decodable = (bytes: Uint8Array, start: number, end: number): Uint8Array =>
    sharedTag !== undefined && bytes.buffer instanceof sharedTag ? bytes.slice(start, end) : bytes.subarray(start, end);
  return {
    fd_write: (fd, iovs, iovsLen, nwritten) => {
      if (fd !== 1 && fd !== 2) return EBADF;
      const { view, bytes, size } = views();
      // The iovec arguments are the module's own numbers, so every read this
      // loop is about to make is checked first: the iovec table and the
      // result pointer must sit inside linear memory, and each iovec's span
      // must too. A module that lies about any of them gets the same EBADF
      // refusal a bad descriptor gets — never a host-side RangeError
      // escaping into the module call, and never a decode driven past the
      // memory's end by a claimed length. The count cell is written only
      // on success.
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nwritten < 0 || nwritten + 4 > size) return EBADF;
      let total = 0;
      let text = "";
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
        text += decoder.decode(decodable(bytes, ptr, ptr + len), { stream: i < iovsLen - 1 });
        total += len;
      }
      view.setUint32(nwritten, total, true);
      write(text, fd);
      return 0;
    },
    fd_read: (fd, iovs, iovsLen, nread) => {
      if (fd !== 0) return EBADF;
      const { view, bytes, size } = views();
      // The same law fd_write applies, enforced before ANY byte moves: the
      // table and the result pointer are checked above, and then a pre-pass
      // walks EVERY span before the first pull. A lie in a later entry must
      // not cost the honest earlier spans their input and their bytes in
      // memory — a refused call leaves the source and the module's memory
      // exactly as it found them, answered with the same EBADF a bad
      // descriptor gets, never a host-side RangeError escaping into the
      // module call.
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nread < 0 || nread + 4 > size) return EBADF;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
      }
      let total = 0;
      let exhausted = false;
      // The fill loop keeps its own per-span check because an earlier
      // span's fill can overwrite a later entry of a self-overlapping
      // table: the pre-pass validated the original values, and every
      // write must still be bounded by the values it actually uses.
      for (let i = 0; i < iovsLen && !exhausted; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
        const filled = pull(bytes, ptr, len);
        total += filled;
        exhausted = filled < len;
      }
      view.setUint32(nread, total, true);
      return 0;
    },
    proc_exit: (code: number): never => {
      // proc_exit ends the run the way WASI does: the throw is the run's end.
      throw new RhoExit(code);
    },
  };
}
