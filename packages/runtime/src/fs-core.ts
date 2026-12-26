/**
 * The fs-tier shims' shared core: the preview1 plumbing `opfs.ts` and
 * `wasi-fs.ts` both spell — the linear-memory views, the descriptor table,
 * the path decoder, the stdin server and the preopen dance — extracted once
 * so the two shims differ only in what backs a file (an OPFS access handle
 * vs a seeded in-memory byte array). The span laws are stated here once:
 * every span checked inside linear memory before anything moves, a lie
 * anywhere answering the same EBADF 8 a bad descriptor gets.
 */

import { RhoExit } from "./errors.js";

/** Receives the program's fd 1/fd 2 text, one call per write. */
export type FsWrite = (text: string, fd: number) => void;

/** WASI errno: bad file descriptor. */
export const EBADF = 8;
/** WASI errno: no such file or directory. */
export const ENOENT = 44;
/** WASI errno: not a directory. */
export const ENOTDIR = 54;
/** WASI errno: invalid argument. */
export const EINVAL = 28;
/** WASI errno: file exists. */
export const EEXIST = 20;

/** `path_open`'s oflags bits (preview1's own). */
export const CREAT = 1;
export const EXCL = 4;
export const TRUNC = 8;
/** `path_open`'s fdflags bit: writes land at the end. */
export const APPEND = 1;

/** The descriptor fields the shared table's law assumes: the cursor and append. */
export interface FsCoreFile {
  pos: number;
  append: boolean;
}

/** What one shim's core answers: the shared plumbing, one instance per host shim. */
export interface FsCore<T extends FsCoreFile> {
  /** The module's memory, set by `attach` after instantiation. */
  memory: WebAssembly.Memory | undefined;
  /** The next fd `path_open` hands out (fd 3 is the root, 4+ are open files). */
  nextFd: number;
  /** The descriptor table: fd 3 is the root, 4+ are open files. */
  readonly open: Map<number, T>;
  /** Tell the core where the module's memory is. */
  attach(instance: WebAssembly.Instance): void;
  /** The linear-memory views, rebuilt when the buffer grows. */
  refreshViews(): { view: DataView; bytes: Uint8Array };
  /** The descriptor's record, or undefined past `fd_close`. */
  fileEntry(fd: number): T | undefined;
  /** A caller-named path under the root: decoded, `..`-climbs refused. */
  pathUnder(path: number, pathLen: number): string | undefined;
  /** stdin: one chunk then end of input — the page's serving law. */
  pullStdin(target: Uint8Array, start: number, want: number): number;
  /** `proc_exit`: the run ends by throwing the exit. */
  procExit(code: number): never;
  /** The preopen dance's first half: the root's name length. */
  fdPrestatGet(fd: number, buf: number): number;
  /** The preopen dance's second half: the root's name (".", the whole root). */
  fdPrestatDirName(fd: number, path: number, pathLen: number): number;
  /** Closing a stdio descriptor or the root is a no-op; a never-opened fd is EBADF. */
  fdClose(fd: number): number;
}

/**
 * The shared core behind one host shim. The shim keeps its own file-backed
 * logic (what an open descriptor reads and writes) and rides this for the
 * memory plumbing, the descriptor table and the preopen/stdin windows the
 * preview1 contract fixes. `input`, when given, is the run's stdin (one
 * chunk, then end of input — the page's law, both shims' own).
 */
export function createFsCore<T extends FsCoreFile>(input?: Uint8Array): FsCore<T> {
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
  const open = new Map<number, T>();
  let nextFd = 4;
  const fileEntry = (fd: number): T | undefined => open.get(fd);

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

  const core: FsCore<T> = {
    // The live views of the factory's own lets: `attach` sets the memory,
    // `path_open` advances `nextFd`, and both must read through to them.
    get memory() {
      return memory;
    },
    set memory(value: WebAssembly.Memory | undefined) {
      memory = value;
    },
    get nextFd() {
      return nextFd;
    },
    set nextFd(value: number) {
      nextFd = value;
    },
    open,
    attach(instance) {
      const exported = instance.exports["memory"];
      memory = exported instanceof WebAssembly.Memory ? exported : undefined;
    },
    refreshViews,
    fileEntry,
    pathUnder,
    pullStdin,
    procExit(code: number): never {
      throw new RhoExit(code);
    },
    // fd 3 is the preopen root; the dance's first half answers its name's
    // length, the second half writes the name (".", the shim's whole root).
    // The struct cell is checked inside linear memory like every span — a
    // lie answers EBADF, never a host-side fault escaping into the call.
    fdPrestatGet(fd: number, buf: number): number {
      if (fd !== 3 || memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      if (buf < 0 || buf + 8 > mem.length) return EBADF;
      view.setUint8(buf, 0);
      view.setUint32(buf + 4, 1, true);
      return 0;
    },
    fdPrestatDirName(fd: number, path: number, pathLen: number): number {
      if (fd !== 3 || memory === undefined) return EBADF;
      const { view, bytes: mem } = refreshViews();
      if (pathLen < 1 || path + 1 > mem.length) return EINVAL;
      view.setUint8(path, 0x2e); // "."
      return 0;
    },
    fdClose(fd: number): number {
      // Closing a stdio descriptor or the root is a no-op (the run owns
      // them); a descriptor that was never opened is EBADF. The entry
      // stays — the file persists past its descriptor's close.
      if (fd === 3 || fd === 0 || fd === 1 || fd === 2) return 0;
      if (!open.has(fd)) return EBADF;
      open.delete(fd);
      return 0;
    },
  };
  return core;
}
