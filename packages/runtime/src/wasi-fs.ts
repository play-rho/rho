/**
 * The in-memory WASI preview1 file root: the fs-tier host shim a PAGE
 * binds (the runtime carries it beside the streams shim; the playground's
 * run path imports it from here). `rho run` binds the CLI's `node:fs` shim (its own
 * `wasiByteImports`), wasmtime binds the functions natively over a preopen,
 * and a page binds THIS: one seeded directory of named files, byte-for-byte
 * the same preview1 contract, so a file-reading program runs in the browser
 * exactly as it runs on the command line and answers the same bytes.
 *
 * The host the caller builds is deliberate and small: the files the page
 * seeds are the whole root (fd 3 is the preopen root, the prestat dance
 * answers it, `path_open` resolves paths against the map), reads and writes
 * cross the boundary under the same span laws every preview1 shim here
 * keeps — every span checked inside linear memory before anything moves, a
 * lie anywhere answering the same EBADF 8 a bad descriptor gets — and the
 * functions a seeded file root has no honest answer for (the directory
 * namespace: create/remove/rename/unlink, `fd_readdir`) stay UNBOUND, the
 * way every preview1 host answers a tier it does not carry: instantiation
 * refuses by name naming the function, never a silent lie.
 *
 * stdio rides the same object: `fd_write` 1/2 decode as UTF-8 text through
 * the caller's sink (the compiler shim's law), `fd_read` 0 serves the
 * caller's stdin chunk (one chunk, then end of input — the page's law), so
 * this object REPLACES the streams shim's `fd_read`/`fd_write` wholesale
 * and a file descriptor behaves beside them under the same laws.
 */

import { RhoExit } from "./errors.js";

/** The seeded root: one entry per file name (relative, no leading slash). */
export type FsSeedFiles = Record<string, Uint8Array | string>;

/** Receives the program's fd 1/fd 2 text, one call per write. */
export type FsWrite = (text: string, fd: number) => void;

/** One file of the root, held so a descriptor's growth stays visible. */
interface RootFile {
  /** The file's bytes — replaced in place when a write grows the file. */
  bytes: Uint8Array;
}

/** One open descriptor: which root file it aliases and where its cursor is. */
interface OpenFile {
  /** The root entry the descriptor aliases (the same object the map holds). */
  file: RootFile;
  /** The descriptor's position, maintained by the shim's reads and writes. */
  pos: number;
  /** An append-mode descriptor: every write lands at the end. */
  append: boolean;
}

/** WASI errno: bad file descriptor. */
const EBADF = 8;
/** WASI errno: no such file or directory. */
const ENOENT = 44;
/** WASI errno: not a directory. */
const ENOTDIR = 54;
/** WASI errno: invalid argument. */
const EINVAL = 28;
/** WASI errno: file exists. */
const EEXIST = 20;

/** `path_open`'s oflags bits (preview1's own). */
const CREAT = 1;
const EXCL = 4;
const TRUNC = 8;
/** `path_open`'s fdflags bit: writes land at the end. */
const APPEND = 1;

/**
 * The fs-tier preview1 imports over one seeded root, plus the hook that
 * tells the shim where the module's memory is. The seed's string entries
 * encode as UTF-8 once, at the host's build; Uint8Array entries are copied,
 * so a run cannot reach back into the page's bytes.
 */
export function wasiFileRootImports(
  seed: FsSeedFiles,
  write: FsWrite,
  input?: Uint8Array,
): {
  imports: { wasi_snapshot_preview1: NonNullable<WebAssembly.Imports["wasi_snapshot_preview1"]> };
  attach: (instance: WebAssembly.Instance) => void;
} {
  // The root's files, each seeded once; a descriptor aliases the RootFile,
  // so a write that grows the file is what a later open reads.
  const files = new Map<string, RootFile>();
  for (const [name, source] of Object.entries(seed)) {
    const clean = name.split("/").filter((p) => p !== "" && p !== ".");
    if (clean.length === 0 || name.includes("..")) continue;
    const bytes =
      typeof source === "string" ? new TextEncoder().encode(source) : new Uint8Array(source);
    files.set(clean.join("/"), { bytes });
  }
  let memory: WebAssembly.Memory | undefined;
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

  // The descriptor table: fd 3 is the root, 4+ are open files.
  const open = new Map<number, OpenFile>();
  let nextFd = 4;
  const fileEntry = (fd: number): OpenFile | undefined => open.get(fd);

  /** A caller-named path under the root: decoded, `..`-climbs refused. */
  const pathUnder = (path: number, pathLen: number): string | undefined => {
    if (memory === undefined) return undefined;
    const { bytes: mem } = refreshViews();
    if (path < 0 || pathLen < 0 || path + pathLen > mem.length) return undefined;
    const name = new TextDecoder("utf-8", { fatal: false }).decode(mem.subarray(path, path + pathLen));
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
    return out.join("/");
  };

  // stdin: one chunk then end of input — the page's serving law.
  let stdinServed = false;
  const pullStdin = (target: Uint8Array, start: number, want: number): number => {
    if (stdinServed || input === undefined || input.length === 0) return 0;
    const take = Math.min(want, input.length);
    target.set(input.subarray(0, take), start);
    stdinServed = true;
    return take;
  };

  const wasi: NonNullable<WebAssembly.Imports["wasi_snapshot_preview1"]> = {
    proc_exit(code: number): never {
      throw new RhoExit(code);
    },
    fd_write(fd: number, iovs: number, iovsLen: number, nwritten: number): number {
      if (memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      const size = mem.length;
      // The iovec law every shim here keeps: the table, the result cell and
      // every span checked inside linear memory before anything moves.
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nwritten < 0 || nwritten + 4 > size) return EBADF;
      if (fd === 1 || fd === 2) {
        let total = 0;
        let text = "";
        const decoder = new TextDecoder();
        for (let i = 0; i < iovsLen; i++) {
          const ptr = view.getUint32(iovs + i * 8, true);
          const len = view.getUint32(iovs + i * 8 + 4, true);
          if (ptr + len > size) return EBADF;
          text += decoder.decode(mem.subarray(ptr, ptr + len), { stream: i < iovsLen - 1 });
          total += len;
        }
        view.setUint32(nwritten, total, true);
        write(text, fd);
        return 0;
      }
      const e = fileEntry(fd);
      if (e === undefined) return EBADF;
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
        const at = e.append ? e.file.bytes.length : e.pos;
        if (at + len > e.file.bytes.length) {
          // Growth replaces the RootFile's array in place — every other
          // descriptor of the same file and every later open see it.
          const grown = new Uint8Array(at + len);
          grown.set(e.file.bytes, 0);
          e.file.bytes = grown;
        }
        e.file.bytes.set(mem.subarray(ptr, ptr + len), at);
        if (!e.append) e.pos = at + len;
        total += len;
      }
      view.setUint32(nwritten, total, true);
      return 0;
    },
    fd_read(fd: number, iovs: number, iovsLen: number, nread: number): number {
      if (memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      const size = mem.length;
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nread < 0 || nread + 4 > size) return EBADF;
      // The pre-pass walks EVERY span before the first byte moves, the law
      // the streams shim keeps for a self-overlapping table.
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
        let filled: number;
        if (fd === 0) {
          filled = pullStdin(mem, ptr, len);
        } else {
          const e = fileEntry(fd);
          if (e === undefined) return EBADF;
          const take = Math.min(len, Math.max(0, e.file.bytes.length - e.pos));
          mem.set(e.file.bytes.subarray(e.pos, e.pos + take), ptr);
          e.pos += take;
          filled = take;
        }
        total += filled;
        exhausted = filled < len;
      }
      view.setUint32(nread, total, true);
      return 0;
    },
    // fd 3 is the preopen root; the dance's first half answers its name's
    // length, the second half writes the name (".", the shim's whole root).
    // The struct cell is checked inside linear memory like every span — a
    // lie answers EBADF, never a host-side fault escaping into the call.
    fd_prestat_get(fd: number, buf: number): number {
      if (fd !== 3 || memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      if (buf < 0 || buf + 8 > mem.length) return EBADF;
      view.setUint8(buf, 0);
      view.setUint32(buf + 4, 1, true);
      return 0;
    },
    fd_prestat_dir_name(fd: number, path: number, pathLen: number): number {
      if (fd !== 3 || memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      if (pathLen < 1 || path + 1 > mem.length) return EINVAL;
      view.setUint8(path, 0x2e); // "."
      return 0;
    },
    fd_close(fd: number): number {
      // Closing a stdio descriptor or the root is a no-op (the run owns
      // them); a descriptor that was never opened is EBADF.
      if (fd === 3 || fd === 0 || fd === 1 || fd === 2) return 0;
      if (!open.has(fd)) return EBADF;
      open.delete(fd);
      return 0;
    },
    fd_seek(fd: number, offset: bigint, whence: number, newoffset: number): number {
      const e = fileEntry(fd);
      if (e === undefined || memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      const size = mem.length;
      let pos: number;
      if (whence === 0) pos = Number(offset);
      else if (whence === 1) pos = e.pos + Number(offset);
      else if (whence === 2) pos = e.file.bytes.length + Number(offset);
      else return EINVAL;
      if (pos < 0) return EINVAL;
      if (newoffset < 0 || newoffset + 8 > size) return EBADF;
      e.pos = pos;
      view.setUint32(newoffset, pos >>> 0, true);
      view.setUint32(newoffset + 4, Math.floor(pos / 4294967296) >>> 0, true);
      return 0;
    },
    fd_filestat_get(fd: number, buf: number): number {
      if (memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      if (buf < 0 || buf + 40 > mem.length) return EBADF;
      if (fd !== 3 && fileEntry(fd) === undefined) return EBADF;
      // The preview1 filestat record's fields the seeded root can answer:
      // the filetype u8@16 in preview1's own enum (3 directory, 4 regular
      // file — the same bytes wasmtime writes, so std/fs's kindOf answers
      // the same kind on every host) and size u64@32; the timestamps a map
      // of bytes carries none of and stay 0.
      const size = fd === 3 ? 0 : fileEntry(fd)!.file.bytes.length;
      view.setUint8(buf + 16, fd === 3 ? 3 : 4);
      view.setUint32(buf + 32, size >>> 0, true);
      view.setUint32(buf + 36, Math.floor(size / 4294967296) >>> 0, true);
      return 0;
    },
    path_open(
      rootFd: number,
      _dirflags: number,
      path: number,
      pathLen: number,
      oflags: number,
      _rightsBase: bigint,
      _rightsInheriting: bigint,
      fdflags: number,
      openedFd: number,
    ): number {
      if (rootFd !== 3 || memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      if (openedFd < 0 || openedFd + 4 > mem.length) return EBADF;
      const key = pathUnder(path, pathLen);
      if (key === undefined) return ENOENT;
      if (key === "") return ENOTDIR;
      const existing = files.get(key);
      if (existing === undefined && (oflags & CREAT) === 0) return ENOENT;
      if (existing !== undefined && (oflags & EXCL) !== 0 && (oflags & CREAT) !== 0) return EEXIST;
      if ((oflags & CREAT) !== 0) {
        // The create: a missing name gets a root entry, and truncate-or-
        // create resets an existing one to empty in place (the aliases see
        // the same RootFile object and read the truncated file). A bare
        // CREAT without TRUNC keeps an existing file's bytes.
        const file = existing ?? { bytes: new Uint8Array(0) };
        if ((oflags & TRUNC) !== 0) file.bytes = new Uint8Array(0);
        files.set(key, file);
      }
      open.set(nextFd, {
        file: files.get(key)!,
        pos: 0,
        append: (fdflags & APPEND) !== 0,
      });
      view.setUint32(openedFd, nextFd, true);
      nextFd += 1;
      return 0;
    },
    path_filestat_get(
      rootFd: number,
      _flags: number,
      path: number,
      pathLen: number,
      buf: number,
    ): number {
      if (rootFd !== 3 || memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      if (buf < 0 || buf + 40 > mem.length) return EBADF;
      const key = pathUnder(path, pathLen);
      const seeded = key === undefined ? undefined : files.get(key);
      if (seeded === undefined) return ENOENT;
      // The seeded root carries only regular files: preview1's regular
      // file byte, the same one wasmtime writes.
      view.setUint8(buf + 16, 4);
      view.setUint32(buf + 32, seeded.bytes.length >>> 0, true);
      view.setUint32(buf + 36, Math.floor(seeded.bytes.length / 4294967296) >>> 0, true);
      return 0;
    },
  };

  return {
    attach(instance) {
      const exported = instance.exports["memory"];
      memory = exported instanceof WebAssembly.Memory ? exported : undefined;
    },
    imports: { wasi_snapshot_preview1: wasi },
  };
}
