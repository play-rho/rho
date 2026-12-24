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
 * THE FS TIER (the manifest's fs wasi tier): with a `root` directory, this shim
 * also binds preview1's `path_*` and remaining `fd_*` functions over
 * `node:fs` — fd 3 is the preopen root (the prestat dance answers it), fd
 * 4+ are the files `path_open` creates, and stat/rename/remove/mkdir/
 * readdir map onto their `node:fs` twins. `rho run` passes the process's
 * working directory, `rho test` a temporary directory it removes; under
 * wasmtime the same tier binds natively (`--dir` preopens the same root).
 * Without a root the fs functions are simply absent (a module that imports
 * them cannot instantiate) and a bound call path answers EBADF, the way
 * every host without a file system does. The sync `node:fs` API keeps the
 * host functions synchronous, the contract every preview1 function has.
 *
 * Like the compiler shim, a module with a `main` imports `proc_exit`; the
 * errors those shims raise are the compiler's own `RhoExit` and `RhoOOM`, so
 * callers handle one error shape. Every result cell the fs tier writes —
 * the prestat struct, the seek offset, the filestat records, the opened
 * descriptor, the readdir buffer and its count — is checked inside linear
 * memory before anything moves, the same span law the page shims keep: a
 * lie anywhere answers EBADF, never a host-side fault escaping into the
 * module call. `rho.oom` is opt-in (`oomHook`), matching
 * the compiler shim: default-built modules report out of memory through the
 * trap record and import nothing in the `rho` namespace. The poll tier binds
 * unconditionally too (`poll_oneoff` over `Atomics.wait` — the process host
 * can always block, what a page host cannot and refuses by name instead).
 */

import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { RhoExit, RhoOOM } from "@play-rho/compiler/host";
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
/** WASI errno: file exists. */
const EEXIST = 20;
/** WASI errno: is a directory. */
const EISDIR = 31;
/** WASI errno: no such file or directory. */
const ENOENT = 44;
/** WASI errno: not a directory. */
const ENOTDIR = 54;
/** WASI errno: directory not empty. */
const ENOTEMPTY = 55;
/** WASI errno: invalid argument. */
const EINVAL = 28;
/** WASI errno: I/O error (the mapping unmapped node codes fall through to). */
const EIO = 29;
/** WASI errno: permission denied. */
const EPERM = 63;

/**
 * The wait cell the poll tier's clock blocking spends: one shared-array
 * word `Atomics.wait` sleeps on. A module-level cell, allocated once —
 * `Atomics.wait` needs a SharedArrayBuffer-backed view, and on Node the
 * main thread may wait on it (the one synchronous block a process host
 * can spend; a browser page cannot, and binds no shim instead).
 */
let waitCell: Int32Array | undefined;

function pollWaitCell(): Int32Array {
  if (waitCell === undefined) {
    waitCell = new Int32Array(new SharedArrayBuffer(4));
  }
  return waitCell;
}

/** One entry of the shim's descriptor table: a file, or the preopen root. */
interface FsEntry {
  /** The node file descriptor (`root` entries carry the directory path). */
  fd?: number;
  /** The absolute path (`root` entries only; every entry keeps its own). */
  dir?: string;
  /** The file's position, maintained by the shim's reads and writes. */
  pos?: number;
  /** An append-mode descriptor: every write lands at the end, whatever
   * the shim's cursor holds (preview1's fdflags_append law). */
  append?: boolean;
  /** The directory's entries, read on the first readdir and reused. */
  entries?: { name: string; type: number }[];
}

/**
 * The preview1 filestat record: 64 bytes, little-endian — dev u64@0, ino
 * u64@8, filetype u8@16, nlink u64@24, size u64@32, atim/mtim/ctim u64 at
 * 40/48/56. The exact layout the spec names and wasmtime writes (a private
 * shape would run under Node and diverge under the reference engine — the
 * parity the sweep pins).
 */
function writeStat(view: DataView, buf: number, st: { size: number; mtimeMs: number; atimeMs: number; ctimeMs: number; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): void {
  const u64 = (at: number, v: number): void => {
    view.setUint32(buf + at, v >>> 0, true);
    view.setUint32(buf + at + 4, Math.floor(v / 4294967296) >>> 0, true);
  };
  u64(0, 0); // dev
  u64(8, 0); // ino
  // The filetype byte is preview1's own enum (unknown 0, block device 1,
  // character device 2, directory 3, regular file 4, socket dgram 5,
  // socket stream 6, symbolic link 7) — the same bytes the reference
  // engine writes, so std/fs's kindOf answers the same kind on both hosts.
  view.setUint8(buf + 16, st.isDirectory() ? 3 : st.isFile() ? 4 : st.isSymbolicLink() ? 7 : 0);
  u64(24, 1); // nlink
  u64(32, st.size);
  u64(40, Math.floor(st.atimeMs * 1e6));
  u64(48, Math.floor(st.mtimeMs * 1e6));
  u64(56, Math.floor(st.ctimeMs * 1e6));
}

/**
 * The node error's WASI errno, the mapping the fs-tier functions share.
 * The numbers are preview1's own (the enum wasmtime writes: EACCES 2,
 * EBADF 8, EEXIST 20, EISDIR 31, ENOENT 44, ENOTDIR 54, ENOTEMPTY 55,
 * EINVAL 28, EIO 29, EPERM 63) — the same refusal the same filesystem
 * state produces under the reference engine answers the same number.
 */
function errnoOf(e: NodeJS.ErrnoException): number {
  switch (e.code) {
    case "ENOENT": return ENOENT;
    case "EEXIST": return EEXIST;
    case "EISDIR": return EISDIR;
    case "ENOTDIR": return ENOTDIR;
    case "ENOTEMPTY": return ENOTEMPTY;
    case "EINVAL": return EINVAL;
    // A descriptor whose open mode refuses the call (a write of a
    // read-only file, a read of a write-only one): wasmtime's native
    // preview1 answers BADF for the same rights violation, so the shim
    // names the same number and std/fs maps it onto `IoError.BadFd`.
    case "EBADF": return EBADF;
    case "EACCES": return 2;
    case "EPERM": return EPERM;
    default: return EIO;
  }
}

/**
 * The byte-mode import object for a rho module, plus the hook that tells it
 * where the module's memory is. `read` is the stdin source: `fd_read` is
 * bound either way — an fs program's file reads cross the same import —
 * and a run with `read` left undefined answers every stdin read with the
 * clean end of input. Pass a source (an end-of-input source is
 * `() => null`) whenever the program may call `readLine()`. A chunk the
 * source returns may reference memory the source reuses on its next call:
 * the shim copies bytes out and asks for more only after the previous
 * chunk is fully consumed.
 */
export function wasiByteImports(
  writeBytes: ByteWrite,
  read?: WasiRead,
  opts?: { oomHook?: boolean; root?: string },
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

  {
    wasi.fd_read = (fd: number, iovs: number, iovsLen: number, nread: number): number => {
      if (fd !== STDIN_FD) return EBADF;
      if (memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      if (read === undefined) {
        // No stdin source: the clean end of input, the same 0 an exhausted
        // source answers — a program reading stdin without a source sees
        // the empty input, never a refusal. The result cell is checked
        // like the iovec spans below, before any write.
        const size = memory.buffer.byteLength;
        if (nread < 0 || nread + 4 > size) return EBADF;
        view.setUint32(nread, 0, true);
        return 0;
      }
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

  // The poll tier (the blocking wait, std/clock's `sleep`): the CLI is a
  // process host and can always block, so the wait binds unconditionally —
  // preview1's poll_oneoff over `Atomics.wait`, the one synchronous block
  // a Node main thread can spend. The shim's law: the subscriptions are
  // walked in order (each is 48 bytes: userdata u64@0, tag u8@8, the
  // clock union at 16 — clock_id u32, timeout u64 ns, precision u64,
  // flags u16); an fd subscription answers ready immediately, the clock
  // subscriptions block ONCE for the earliest timeout, and every
  // subscription then writes its event record (32 bytes: userdata u64@0,
  // errno u16@8, type u8@10, the fd payload at 16) answering errno 0 —
  // the wait served, the floor the caller named kept (an `Atomics.wait`
  // that answered early re-waits, a shape no conforming caller sees).
  // A lie in any span or count refuses with the mapped errno, never a
  // host-side RangeError escaping into the module call.
  wasi.poll_oneoff = (inPtr: number, outPtr: number, nsubs: number, nevents: number): number => {
    if (memory === undefined) return EBADF;
    const { view } = refreshViews();
    const size = memory.buffer.byteLength;
    if (inPtr < 0 || nsubs < 0 || nsubs > 4096 || inPtr + nsubs * 48 > size) return EINVAL;
    if (outPtr < 0 || outPtr + nsubs * 32 > size) return EINVAL;
    if (nevents < 0 || nevents + 4 > size) return EINVAL;
    let clockNs = -1n;
    for (let i = 0; i < nsubs; i++) {
      const sub = inPtr + i * 48;
      const tag = view.getUint8(sub + 8);
      if (tag === 1) {
        const ns = view.getBigUint64(sub + 24, true);
        if (clockNs < 0n || ns < clockNs) clockNs = ns;
      }
    }
    if (clockNs > 0n) {
      // The wait: whole milliseconds, at least the nanosecond span named
      // (the ceiling keeps a saturating span inside Atomics.wait's range).
      let ms = Math.ceil(Number(clockNs) / 1e6);
      if (ms > 2147483647) ms = 2147483647;
      const cell = pollWaitCell();
      while (Atomics.wait(cell, 0, 0, ms) === "ok") {
        // A wake nobody could have sent: the floor is re-served whole.
      }
    }
    for (let i = 0; i < nsubs; i++) {
      const sub = inPtr + i * 48;
      const ev = outPtr + i * 32;
      view.setBigUint64(ev, view.getBigUint64(sub, true), true);
      const tag = view.getUint8(sub + 8);
      view.setUint16(ev + 8, 0, true); // errno: the wait answered
      view.setUint8(ev + 10, tag);
      if (tag !== 1) view.setBigUint64(ev + 16, 0n, true);
    }
    view.setUint32(nevents, nsubs, true);
    return 0;
  };

  // ------------------------------------------------------ the fs tier --
  //
  // With a root directory the shim binds preview1's path and file
  // functions over node:fs. fd 3 is the preopen root; fd 4+ are files.
  const root = opts?.root;
  const table = new Map<number, FsEntry>();
  let nextFd = 4;
  if (root !== undefined && existsSync(root)) {
    table.set(3, { dir: root });
  }

  /** The table entry for a file-range descriptor, or undefined. */
  const fileEntry = (fd: number): FsEntry | undefined => {
    const e = table.get(fd);
    return e !== undefined && e.fd !== undefined ? e : undefined;
  };

  /** A caller-named path under the root: decoded, unescaped, joined. */
  const pathUnder = (ptr: number, len: number): string | undefined => {
    if (memory === undefined || root === undefined) return undefined;
    const { view, bytes } = refreshViews();
    if (ptr < 0 || len < 0 || ptr + len > bytes.length) return undefined;
    const name = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(ptr, ptr + len));
    // Preview1 paths are relative to the preopen; a leading slash names
    // the same place, and a `..` that would climb past the root refuses.
    const parts = name.split("/").filter((p) => p !== "" && p !== ".");
    const out: string[] = [];
    for (const part of parts) {
      if (part === "..") {
        if (out.length === 0) return undefined;
        out.pop();
      } else {
        out.push(part);
      }
    }
    return [root, ...out].join("/");
  };

  if (root !== undefined) {
    wasi.fd_prestat_get = (fd: number, buf: number): number => {
      if (fd !== 3 || memory === undefined || table.get(3) === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      if (buf < 0 || buf + 8 > bytes.length) return EBADF;
      view.setUint8(buf, 0);
      view.setUint32(buf + 4, 1, true); // the root's name: "."
      return 0;
    };
    wasi.fd_prestat_dir_name = (fd: number, path: number, pathLen: number): number => {
      if (fd !== 3 || memory === undefined || table.get(3) === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      if (pathLen < 1 || path < 0 || path + 1 > bytes.length) return EINVAL;
      bytes[path] = 0x2e; // "."
      view.setUint8(path, 0x2e);
      return 0;
    };
    wasi.fd_seek = (fd: number, offset: bigint, whence: number, newoffset: number): number => {
      const e = fileEntry(fd);
      if (e === undefined || e.fd === undefined || memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      let pos: number;
      if (whence === 0) {
        pos = Number(offset);
      } else if (whence === 1) {
        pos = (e.pos ?? 0) + Number(offset);
      } else if (whence === 2) {
        try {
          pos = fstatSync(e.fd).size + Number(offset);
        } catch (err) {
          return errnoOf(err as NodeJS.ErrnoException);
        }
      } else {
        return EINVAL;
      }
      if (pos < 0) return EINVAL;
      if (newoffset < 0 || newoffset + 8 > bytes.length) return EBADF;
      e.pos = pos;
      view.setUint32(newoffset, pos >>> 0, true);
      view.setUint32(newoffset + 4, Math.floor(pos / 4294967296) >>> 0, true);
      return 0;
    };
    wasi.fd_filestat_get = (fd: number, buf: number): number => {
      const e = table.get(fd);
      if (e === undefined || memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      // The 64-byte preview1 filestat record is checked inside linear
      // memory like every span — a lie answers EBADF, never a host-side
      // fault escaping into the module call.
      if (buf < 0 || buf + 64 > bytes.length) return EBADF;
      try {
        const st = e.dir !== undefined ? statSync(e.dir) : fstatSync(e.fd!);
        writeStat(view, buf, st);
        return 0;
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
    };
    wasi.fd_close = (fd: number): number => {
      const e = fileEntry(fd);
      if (e === undefined) {
        // Closing a stdio descriptor or the root is a no-op (the run owns
        // them); a descriptor that was never opened is EBADF.
        return table.has(fd) ? 0 : EBADF;
      }
      try {
        closeSync(e.fd!);
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
      table.delete(fd);
      return 0;
    };
    wasi.path_open = (
      rootFd: number,
      _dirflags: number,
      path: number,
      pathLen: number,
      oflags: number,
      _rightsBase: bigint,
      _rightsInheriting: bigint,
      fdflags: number,
      openedFd: number,
    ): number => {
      if (rootFd !== 3 || memory === undefined) return EBADF;
      const target = pathUnder(path, pathLen);
      if (target === undefined) return ENOENT;
      const CREAT = 1, EXCL = 4, TRUNC = 8;
      const APPEND = 1;
      let flags: string;
      if ((oflags & EXCL) !== 0 && (oflags & CREAT) !== 0) {
        flags = "wx";
      } else if ((fdflags & APPEND) !== 0) {
        flags = "a";
      } else if ((oflags & CREAT) !== 0 && (oflags & TRUNC) !== 0) {
        flags = "w";
      } else if ((oflags & CREAT) !== 0) {
        // Create-if-missing without truncate: node spells that read-write
        // only through an open that fails on a missing file — the shim
        // answers with a plain create-or-truncate, the closest sync API
        // shape (documented shim law; wasmtime keeps the distinction).
        flags = "w";
      } else if ((_rightsBase & (1n << 6n)) !== 0n) {
        flags = "r+";
      } else {
        flags = "r";
      }
      const { view, bytes } = refreshViews();
      if (openedFd < 0 || openedFd + 4 > bytes.length) return EBADF;
      let nfd: number;
      try {
        nfd = openSync(target, flags, 0o666);
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
      view.setUint32(openedFd, nextFd, true);
      table.set(nextFd, { fd: nfd, dir: target, append: flags === "a" });
      nextFd += 1;
      return 0;
    };
    wasi.path_filestat_get = (
      rootFd: number,
      flags: number,
      path: number,
      pathLen: number,
      buf: number,
    ): number => {
      if (rootFd !== 3 || memory === undefined) return EBADF;
      const target = pathUnder(path, pathLen);
      if (target === undefined) return ENOENT;
      const { view, bytes } = refreshViews();
      if (buf < 0 || buf + 64 > bytes.length) return EBADF;
      // The lookupflags law the reference engine keeps: symlink_follow
      // (bit 0) clear lstats the path — a link answers preview1's
      // symbolic_link byte (7), and a walk can name it — set, it follows
      // to the target.
      const follow = (flags & 1) !== 0;
      try {
        writeStat(view, buf, follow ? statSync(target) : lstatSync(target));
        return 0;
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
    };
    wasi.path_create_directory = (rootFd: number, path: number, pathLen: number): number => {
      if (rootFd !== 3) return EBADF;
      const target = pathUnder(path, pathLen);
      if (target === undefined) return ENOENT;
      try {
        mkdirSync(target);
        return 0;
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
    };
    wasi.path_remove_directory = (rootFd: number, path: number, pathLen: number): number => {
      if (rootFd !== 3) return EBADF;
      const target = pathUnder(path, pathLen);
      if (target === undefined) return ENOENT;
      try {
        rmdirSync(target);
        return 0;
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
    };
    wasi.path_unlink_file = (rootFd: number, path: number, pathLen: number): number => {
      if (rootFd !== 3) return EBADF;
      const target = pathUnder(path, pathLen);
      if (target === undefined) return ENOENT;
      try {
        unlinkSync(target);
        return 0;
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
    };
    wasi.path_rename = (
      rootFd: number,
      path: number,
      pathLen: number,
      newFd: number,
      newPath: number,
      newPathLen: number,
    ): number => {
      if (rootFd !== 3 || newFd !== 3) return EBADF;
      const from = pathUnder(path, pathLen);
      const to = pathUnder(newPath, newPathLen);
      if (from === undefined || to === undefined) return ENOENT;
      try {
        renameSync(from, to);
        return 0;
      } catch (err) {
        return errnoOf(err as NodeJS.ErrnoException);
      }
    };
    wasi.fd_readdir = (
      fd: number,
      buf: number,
      bufLen: number,
      cookie: bigint,
      bufused: number,
    ): number => {
      const e = table.get(fd);
      if (e === undefined || e.dir === undefined || memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      // The dirent buffer and the bufused cell are checked inside linear
      // memory before the walk — a lie anywhere answers EBADF, never a
      // host-side fault escaping into the module call.
      if (buf < 0 || bufLen < 0 || buf + bufLen > bytes.length) return EBADF;
      if (bufused < 0 || bufused + 4 > bytes.length) return EBADF;
      if (e.entries === undefined) {
        // A descriptor that names no directory (a file's fd, a removed
        // one) refuses with the mapped errno — the same law the other
        // path calls keep: the host answers the number, the node error
        // never escapes into the module.
        try {
          e.entries = readdirSync(e.dir, { withFileTypes: true }).map((d) => ({
            name: d.name,
            // The dirent's d_type byte is preview1's filetype enum (the
            // same law writeStat's byte keeps: 4 regular file, 3 directory,
            // 7 symbolic link; 0 unknown — node's other types fold there).
            type: d.isDirectory() ? 3 : d.isFile() ? 4 : d.isSymbolicLink() ? 7 : 0,
          }));
        } catch (err) {
          return errnoOf(err as NodeJS.ErrnoException);
        }
      }
      let used = 0;
      let index = Number(cookie);
      while (index < e.entries.length) {
        const ent = e.entries[index]!;
        const nameBytes = new TextEncoder().encode(ent.name);
        // The preview1 dirent record as the reference engine writes it:
        // d_next u64@0, d_ino u64@8, d_namlen u32@16, d_type u8@20, three
        // zero bytes of tail padding, the name's bytes at 24 — stride
        // 24 + namlen (pinned byte-for-byte against wasmtime 40's
        // fd_readdir; the cookie is the next entry's index, the way
        // wasi-libc drives its readdir loop).
        const need = 24 + nameBytes.length;
        if (used + need > bufLen) break;
        const recordNext = BigInt(index + 1);
        view.setUint32(buf + used, Number(recordNext & 0xffffffffn), true);
        view.setUint32(buf + used + 4, Number(recordNext >> 32n) & 0xffffffff, true);
        view.setUint32(buf + used + 8, 0, true); // d_ino: the shim's records carry none
        view.setUint32(buf + used + 12, 0, true);
        view.setUint32(buf + used + 16, nameBytes.length, true);
        view.setUint8(buf + used + 20, ent.type);
        view.setUint32(buf + used + 21, 0, true); // the header's tail padding
        bytes.set(nameBytes, buf + used + 24);
        used += need;
        index += 1;
      }
      view.setUint32(bufused, used, true);
      return 0;
    };
  }

  // fd_read beyond stdin: a file descriptor reads at its position.
  const existingRead = wasi.fd_read;
  if (existingRead !== undefined) {
    const baseRead = existingRead as (fd: number, iovs: number, iovsLen: number, nread: number) => number;
    wasi.fd_read = (fd: number, iovs: number, iovsLen: number, nread: number): number => {
      if (fd !== STDIN_FD) {
        const e = fileEntry(fd);
        if (e === undefined || e.fd === undefined || memory === undefined) return EBADF;
        const { view, bytes } = refreshViews();
        if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > bytes.length) return EBADF;
        if (nread < 0 || nread + 4 > bytes.length) return EBADF;
        let total = 0;
        for (let i = 0; i < iovsLen; i++) {
          const ptr = view.getUint32(iovs + i * 8, true);
          const len = view.getUint32(iovs + i * 8 + 4, true);
          if (ptr + len > bytes.length) return EBADF;
          let moved = 0;
          try {
            while (moved < len) {
              const got = readSync(e.fd, bytes, ptr + moved, len - moved, (e.pos ?? 0) + moved);
              if (got === 0) break;
              moved += got;
            }
          } catch (err) {
            // A read of a write-only descriptor (the mode the open spelled)
            // refuses with the mapped errno — the host answers the number,
            // the node error never escapes into the module.
            return errnoOf(err as NodeJS.ErrnoException);
          }
          e.pos = (e.pos ?? 0) + moved;
          total += moved;
          if (moved < len) break;
        }
        view.setUint32(nread, total, true);
        return 0;
      }
      return baseRead(fd, iovs, iovsLen, nread);
    };
  }
  // fd_write beyond stdio: a file descriptor writes at its position. The
  // base binding always exists (the shim's own stdio path binds it).
  const existingWrite = wasi.fd_write as (fd: number, iovs: number, iovsLen: number, nwritten: number) => number;
  wasi.fd_write = (fd: number, iovs: number, iovsLen: number, nwritten: number): number => {
    if (fd !== 1 && fd !== 2) {
      const e = fileEntry(fd);
      if (e === undefined || e.fd === undefined || memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > bytes.length) return EBADF;
      if (nwritten < 0 || nwritten + 4 > bytes.length) return EBADF;
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > bytes.length) return EBADF;
        let moved = 0;
        try {
          while (moved < len) {
            // An append-mode descriptor writes at the end whatever the
            // cursor holds (node's O_APPEND does the law); a plain one at
            // the shim's own position.
            const at = e.append === true ? undefined : (e.pos ?? 0) + moved;
            moved += writeSync(e.fd, bytes, ptr + moved, len - moved, at);
          }
        } catch (err) {
          // A write of a read-only descriptor (the mode the open spelled)
          // refuses with the mapped errno — the host answers the number,
          // the node error never escapes into the module (the same law
          // wasmtime's native preview1 keeps).
          return errnoOf(err as NodeJS.ErrnoException);
        }
        if (e.append !== true) {
          e.pos = (e.pos ?? 0) + moved;
        }
        total += moved;
      }
      view.setUint32(nwritten, total, true);
      return 0;
    }
    return existingWrite(fd, iovs, iovsLen, nwritten);
  };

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
