/**
 * The CLI's own WASI preview1 shim for running a compiled rho module
 * in-process — a byte-exact variant of the compiler's `wasiImports`
 * (packages/compiler/src/host.ts), which this file deliberately mirrors.
 *
 * The difference is `fd_write`: the compiler package must stay free of
 * Node-only APIs and its shim decodes what a program writes as UTF-8 text,
 * which corrupts output that is not text (every invalid byte becomes
 * U+FFFD). `rho run` writes to real file descriptors, so it wants the raw
 * bytes: this shim hands each `fd_write` call's iovec bytes to the caller
 * undecoded, and `rho run` writes them with `fs.writeSync`. `fd_read` is the
 * same pull-based design as the compiler shim in both — input bytes cross
 * the boundary raw in both directions, and a read source is only consulted
 * when the module asks for input (so a producer may keep the pipe open).
 *
 * Like the compiler shim, a module with a `main` imports `proc_exit`; the
 * errors those shims raise are the compiler's own `RhoExit` and `RhoOOM`, so
 * callers handle one error shape. `rho.oom` is opt-in (`oomHook`), matching
 * the compiler shim: default-built modules report out of memory through the
 * trap record and import nothing in the `rho` namespace.
 */

import { RhoExit, RhoOOM } from "@play-rho/compiler";
import type { WasiRead } from "@play-rho/compiler";

/**
 * Receives the bytes a module wrote through `fd_write` — exactly the bytes
 * the iovecs described, copied out of the module's memory before the call
 * returns. `fd` is 1 for output and 2 for errors.
 */
export type ByteWrite = (bytes: Uint8Array, fd: number) => void;

const STDIN_FD = 0;
const STDIO = new Set([1, 2]);
/** WASI errno: bad file descriptor. */
const EBADF = 8;

/**
 * The byte-mode import object for a rho module, plus the hook that tells it
 * where the module's memory is. `read` is optional: without it the module
 * gets no `fd_read` import to bind, so a module that reads input cannot
 * instantiate — pass a source (an end-of-input source is `() => null`)
 * whenever the program may call `readLine()`. A chunk the source returns may
 * reference memory the source reuses on its next call: the shim copies bytes
 * out and asks for more only after the previous chunk is fully consumed.
 */
export function wasiByteImports(
  writeBytes: ByteWrite,
  read?: WasiRead,
  opts?: { oomHook?: boolean },
): {
  imports: WebAssembly.Imports;
  attach: (instance: WebAssembly.Instance) => void;
} {
  let memory: WebAssembly.Memory | undefined;
  // Views over the module's linear memory, cached across calls and refreshed
  // only when growing the memory replaces the buffer behind `memory.buffer`.
  let cachedBuffer: ArrayBuffer | undefined;
  let view: DataView | undefined;
  let bytes: Uint8Array | undefined;
  const refreshViews = (): { view: DataView; bytes: Uint8Array } => {
    const buffer = memory!.buffer;
    if (view === undefined || bytes === undefined || buffer !== cachedBuffer) {
      cachedBuffer = buffer;
      view = new DataView(buffer);
      bytes = new Uint8Array(buffer);
    }
    return { view: view!, bytes: bytes! };
  };
  // The unread remainder of the chunk the source returned last.
  let pending: Uint8Array | undefined;
  let pendingOffset = 0;

  /**
   * Copy up to `want` input bytes into `target` at `start`; returns how many
   * landed. At most ONE call to the read source happens per pull: the source
   * may be a live pipe, and a second refill here would block the module until
   * the producer has sent more than it already has — the module's `readLine`
   * handles a short read by asking again, which is what makes input lazy. A
   * null or empty chunk is the end of the source.
   */
  const pull = (target: Uint8Array, start: number, want: number): number => {
    // Leftover first: the bytes the previous pull took from the source but
    // this fd_read has not seen yet.
    if (pending !== undefined && pendingOffset < pending.length) {
      const take = Math.min(want, pending.length - pendingOffset);
      target.set(pending.subarray(pendingOffset, pendingOffset + take), start);
      pendingOffset += take;
      return take;
    }
    const chunk = read?.();
    pendingOffset = 0;
    if (chunk === null || chunk === undefined || chunk.length === 0) {
      pending = undefined;
      return 0;
    }
    pending = chunk;
    const take = Math.min(want, chunk.length);
    target.set(chunk.subarray(0, take), start);
    pendingOffset = take;
    return take;
  };

  const wasi: NonNullable<WebAssembly.Imports["wasi_snapshot_preview1"]> = {
    // Every module with a `main` imports this for its `_start` wrapper, and
    // never returns from it: the throw below is how the host ends the run.
    proc_exit(code: number): never {
      throw new RhoExit(code);
    },
    // The bytes leave raw: no decode, no re-encode. What the program wrote is
    // what the descriptor gets.
    fd_write(fd: number, iovs: number, iovsLen: number, nwritten: number): number {
      if (!STDIO.has(fd)) return EBADF;
      if (memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      // The iovec arguments are the module's own numbers, so every read and
      // slice this loop is about to make is checked first: the iovec table
      // and the result pointer must sit inside linear memory, and each
      // iovec's span must too. A hand-built module that lies about any of
      // them gets the same EBADF refusal a bad descriptor gets — never a
      // host-side RangeError escaping into the module call, and never a
      // copy driven past the memory's end by a claimed length. (The same law
      // the compiler's text shim applies.)
      const size = memory.buffer.byteLength;
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nwritten < 0 || nwritten + 4 > size) return EBADF;
      let total = 0;
      let start = -1;
      let len = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const iovLen = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + iovLen > size) return EBADF;
        // Contiguous iovecs are written as one span; a gap starts a new one.
        if (start >= 0 && ptr === start + len) {
          len += iovLen;
        } else {
          if (start >= 0) writeBytes(bytes.slice(start, start + len), fd);
          start = ptr;
          len = iovLen;
        }
        total += iovLen;
      }
      if (start >= 0) writeBytes(bytes.slice(start, start + len), fd);
      view.setUint32(nwritten, total, true);
      return 0;
    },
  };

  if (read !== undefined) {
    wasi.fd_read = (fd: number, iovs: number, iovsLen: number, nread: number): number => {
      if (fd !== STDIN_FD) return EBADF;
      if (memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      // The iovec law fd_write applies, enforced before ANY byte moves: the
      // table and the result pointer are checked below, and then a pre-pass
      // walks EVERY span before the first pull. A lie in a later entry must
      // not cost the honest earlier spans their input and their bytes in
      // memory — a refused call leaves the source and the module's memory
      // exactly as it found them, answered with the same EBADF a bad
      // descriptor gets, never a host-side RangeError escaping into the
      // module call. The fill loop keeps its own per-span check because an
      // earlier span's fill can overwrite a later entry of a self-overlapping
      // table: the pre-pass validated the original values, and every write
      // must still be bounded by the values it actually uses.
      const size = memory.buffer.byteLength;
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nread < 0 || nread + 4 > size) return EBADF;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
      }
      let total = 0;
      let exhausted = false;
      for (let i = 0; i < iovsLen && !exhausted; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
        const filled = pull(bytes, ptr, len);
        total += filled;
        // The source ran dry before the buffer was full.
        exhausted = filled < len;
      }
      view.setUint32(nread, total, true);
      return 0;
    };
  }

  return {
    attach(instance) {
      const exported = instance.exports["memory"];
      memory = exported instanceof WebAssembly.Memory ? exported : undefined;
    },
    imports: {
      wasi_snapshot_preview1: wasi,
      // `rho.oom` only for a module built with `oom: "hook"`: default builds
      // import nothing in the `rho` namespace.
      ...(opts?.oomHook === true
        ? {
            rho: {
              // The allocator hits this when memory.grow refuses, passing the
              // refused byte count and the allocation site — the same two
              // facts the trap-mode record carries; the throw ends the run
              // the way proc_exit ends it — never returning to the module.
              oom(bytes: number, site: number): never {
                throw new RhoOOM(bytes, site);
              },
            },
          }
        : {}),
    },
  };
}
