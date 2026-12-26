/**
 * The Origin-Private File System shim: the fs-tier host shim a PAGE binds
 * when the files should persist — the OPFS root is the backing, the
 * preview1 contract is byte-for-byte the seeded root's (`wasiFileRootImports`,
 * wasi-fs.ts) and the CLI's (`rho run` over node:fs). The tier runs against
 * it: `File`, the one-call helpers and the refusals behave as under any
 * other host.
 *
 * THE SYNC LAYER. preview1's functions are synchronous, and OPFS's only
 * synchronous door is `createSyncAccessHandle()` — a WORKER-only API over
 * one file at a time (the handle holds exclusive access). The factory is
 * async (it walks the root once, caching every existing file's handle),
 * after which every call is synchronous: the door has two spellings
 * across the engines — the handle answering the call (it opens on the
 * first use, the older engines') and a promise of the handle answering it
 * (the walk is where the await fits, so it resolves there and the run
 * stays synchronous afterwards). Either way the descriptor table aliases
 * the handle, one per file — a second concurrent handle on the same file
 * refuses — and `flush()` closes the handles and persists what the run
 * created or unlinked. A path_open creating a name the walk did not see
 * builds a PENDING file — the run's writes land in its own bytes, reads
 * answer them, and the flush makes the file real (the persistence law:
 * the run sees its writes; the origin sees them when the host flushes —
 * the shim cannot create an OPFS file synchronously, and the flush is
 * where that boundary sits).
 *
 * THE FLAT ROOT. The shim serves one flat directory: the walk caches the
 * root's own files, a nested path never matches (`ENOENT`), and the
 * directory namespace beyond unlink (`mkdir`, `remove_directory`,
 * `rename`, `fd_readdir`) stays UNBOUND — the way every preview1 host
 * answers a face it does not carry: instantiation refuses by name naming
 * the function, never a silent lie. The flat root is the same shape the
 * seeded root serves; the OPFS hierarchy under the bound directory is the
 * page's own to structure.
 *
 * The span laws are fs-core.ts's: every span checked inside linear memory
 * before anything moves, a lie anywhere answering the same EBADF 8 a bad
 * descriptor gets, the count cell written only on success. stdio rides the
 * same object exactly as the seeded root's does.
 */

import {
  APPEND,
  CREAT,
  EEXIST,
  EXCL,
  TRUNC,
  EBADF,
  EINVAL,
  ENOENT,
  ENOTDIR,
  createFsCore,
  type FsWrite,
} from "./fs-core.js";

export type { FsWrite } from "./fs-core.js";

/** The handle a synced file carries: the worker-only synchronous door. */
export interface OpfsSyncAccessHandle {
  read(buffer: ArrayBufferView, opts?: { at?: number }): number;
  write(buffer: ArrayBufferView, opts?: { at?: number }): number;
  getSize(): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

/** One file of the bound directory, as OPFS spells it. */
export interface OpfsFileHandle {
  createSyncAccessHandle(): OpfsSyncAccessHandle;
}

/** One directory handle of the tree — the bound root's own shape. */
export interface OpfsDirectoryHandle {
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<OpfsFileHandle>;
  removeEntry?(name: string, opts?: { recursive?: boolean }): Promise<void>;
  /** The child iterator (`values()`): handles carrying `name` and `kind`. */
  values?(): AsyncIterableIterator<{ name: string; kind: string }>;
}

/**
 * Whether the access-handle door answered the asynchronous spelling — a
 * promise of the handle (the newer engines') rather than the handle
 * itself. The walk resolves those; everything afterwards is synchronous.
 */
function isThenableHandle(value: unknown): value is Promise<OpfsSyncAccessHandle> {
  return typeof (value as Promise<unknown> | undefined)?.then === "function";
}

/** One entry of the shim's flat name map. */
interface Entry {
  /** The OPFS handle when the file exists in the bound tree. */
  handle?: OpfsFileHandle | undefined;
  /** The file's synchronous access handle, opened on first use. */
  sync?: OpfsSyncAccessHandle | undefined;
  /** The pending file's whole content (a name the walk never saw). */
  pending?: Uint8Array | undefined;
  /** Set when the run unlinked the file; the flush removes it. */
  deleted?: boolean | undefined;
}

/** One open descriptor: which entry it aliases and where its cursor is. */
interface OpenFile {
  entry: Entry;
  pos: number;
  append: boolean;
}

/** WASI errno: I/O error — a backing door that failed counts as one. */
const EIO = 29;

/**
 * The fs-tier preview1 imports over one OPFS directory, plus the hooks
 * that tell the shim where the module's memory is and when to persist.
 * The factory walks the root once (the existing files' handles cache),
 * so after the await every run call is synchronous; `flush()` closes the
 * run's access handles, creates the pending files and applies the
 * unlinks. `input`, when given, is the run's stdin (one chunk, then end
 * of input — the page's law, the seeded root's own).
 */
export async function opfsFileRootImports(
  root: OpfsDirectoryHandle,
  write: FsWrite,
  input?: Uint8Array,
): Promise<{
  imports: { wasi_snapshot_preview1: NonNullable<WebAssembly.Imports["wasi_snapshot_preview1"]> };
  attach: (instance: WebAssembly.Instance) => void;
  flush: () => Promise<void>;
}> {
  // The flat name map, populated by the walk: the bound tree's files.
  // The access-handle door has two spellings across the engines: the
  // synchronous one (the handle answers the call; `syncOf` opens it on
  // the first use) and the asynchronous one (the call answers a promise —
  // the newer engines' spelling of the same door; the walk is where the
  // await fits, so the promise resolves here and the run stays
  // synchronous afterwards, the factory's own law).
  const entries = new Map<string, Entry>();
  if (root.values !== undefined) {
    for await (const child of root.values()) {
      if (child.kind !== "file") continue;
      try {
        const handle = await root.getFileHandle(child.name);
        const entry: Entry = { handle };
        entries.set(child.name, entry);
        try {
          const maybe = handle.createSyncAccessHandle();
          if (isThenableHandle(maybe)) entry.sync = await maybe;
        } catch {
          // A second live shim holds the door (one per file): the file
          // answers EIO until that shim closes — the same law the lazy
          // spelling answers at the first use.
        }
      } catch {
        // A name the listing answered but the open refused (a race with
        // the origin's own activity): the file simply is not here.
      }
    }
  }

  const core = createFsCore<OpenFile>(input);

  /** The entry's synchronous access handle, opened once per file. */
  const syncOf = (entry: Entry): OpfsSyncAccessHandle | undefined => {
    if (entry.sync !== undefined) return entry.sync;
    if (entry.handle === undefined) return undefined;
    try {
      entry.sync = entry.handle.createSyncAccessHandle();
    } catch {
      return undefined;
    }
    return entry.sync;
  };

  /** The entry's current size, from the pending bytes or the access handle. */
  const sizeOf = (entry: Entry): number => {
    if (entry.pending !== undefined) return entry.pending.length;
    const sync = syncOf(entry);
    if (sync === undefined) return 0;
    try {
      return sync.getSize();
    } catch {
      return 0;
    }
  };

  const wasi: NonNullable<WebAssembly.Imports["wasi_snapshot_preview1"]> = {
    proc_exit(code: number): never {
      return core.procExit(code);
    },
    fd_write(fd: number, iovs: number, iovsLen: number, nwritten: number): number {
      if (core.memory === undefined) return EBADF;
      const { view, bytes: mem } = core.refreshViews();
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
      const e = core.fileEntry(fd);
      if (e === undefined || e.entry.deleted === true) return EBADF;
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
        const span = mem.subarray(ptr, ptr + len);
        if (e.entry.pending !== undefined) {
          // The pending file grows in the shim's own bytes — every other
          // descriptor of the name and every later open see the growth.
          const at = e.append ? e.entry.pending.length : e.pos;
          if (at + len > e.entry.pending.length) {
            const grown = new Uint8Array(at + len);
            grown.set(e.entry.pending, 0);
            e.entry.pending = grown;
          }
          e.entry.pending.set(span, at);
          if (!e.append) e.pos = at + len;
          total += len;
        } else {
          const sync = syncOf(e.entry);
          if (sync === undefined) return EIO;
          const at = e.append ? sizeOf(e.entry) : e.pos;
          let moved = 0;
          try {
            moved = sync.write(span, { at });
          } catch {
            return EIO;
          }
          if (!e.append) e.pos = at + moved;
          total += moved;
        }
      }
      view.setUint32(nwritten, total, true);
      return 0;
    },
    fd_read(fd: number, iovs: number, iovsLen: number, nread: number): number {
      if (core.memory === undefined) return EBADF;
      const { view, bytes: mem } = core.refreshViews();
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
          filled = core.pullStdin(mem, ptr, len);
        } else {
          const e = core.fileEntry(fd);
          if (e === undefined || e.entry.deleted === true) return EBADF;
          if (e.entry.pending !== undefined) {
            const take = Math.min(len, Math.max(0, e.entry.pending.length - e.pos));
            mem.set(e.entry.pending.subarray(e.pos, e.pos + take), ptr);
            e.pos += take;
            filled = take;
          } else {
            const sync = syncOf(e.entry);
            if (sync === undefined) return EIO;
            let moved = 0;
            try {
              moved = sync.read(mem.subarray(ptr, ptr + len), { at: e.pos });
            } catch {
              return EIO;
            }
            e.pos += moved;
            filled = moved;
          }
        }
        total += filled;
        exhausted = filled < len;
      }
      view.setUint32(nread, total, true);
      return 0;
    },
    fd_prestat_get(fd: number, buf: number): number {
      return core.fdPrestatGet(fd, buf);
    },
    fd_prestat_dir_name(fd: number, path: number, pathLen: number): number {
      return core.fdPrestatDirName(fd, path, pathLen);
    },
    fd_close(fd: number): number {
      return core.fdClose(fd);
    },
    fd_seek(fd: number, offset: bigint, whence: number, newoffset: number): number {
      const e = core.fileEntry(fd);
      if (e === undefined || e.entry.deleted === true || core.memory === undefined) return EBADF;
      const { view, bytes: mem } = core.refreshViews();
      const size = mem.length;
      let pos: number;
      if (whence === 0) pos = Number(offset);
      else if (whence === 1) pos = e.pos + Number(offset);
      else if (whence === 2) pos = sizeOf(e.entry) + Number(offset);
      else return EINVAL;
      if (pos < 0) return EINVAL;
      if (newoffset < 0 || newoffset + 8 > size) return EBADF;
      e.pos = pos;
      view.setUint32(newoffset, pos >>> 0, true);
      view.setUint32(newoffset + 4, Math.floor(pos / 4294967296) >>> 0, true);
      return 0;
    },
    fd_filestat_get(fd: number, buf: number): number {
      if (core.memory === undefined) return EBADF;
      const { view, bytes: mem } = core.refreshViews();
      if (buf < 0 || buf + 40 > mem.length) return EBADF;
      const e = fd === 3 ? undefined : core.fileEntry(fd);
      if (fd !== 3 && (e === undefined || e.entry.deleted === true)) return EBADF;
      // The preview1 filestat record's fields the flat root can answer:
      // the filetype u8@16 in preview1's own enum (3 directory for the
      // root, 4 regular file — the same bytes wasmtime writes, so std/fs's
      // kindOf answers the same kind on every host) and size u64@32; the
      // timestamps the backing carries none of and stay 0.
      const size = fd === 3 ? 0 : sizeOf(e!.entry);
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
      if (rootFd !== 3 || core.memory === undefined) return EBADF;
      const { view, bytes: mem } = core.refreshViews();
      if (openedFd < 0 || openedFd + 4 > mem.length) return EBADF;
      const key = core.pathUnder(path, pathLen);
      if (key === undefined) return ENOENT;
      if (key === "") return ENOTDIR;
      const existing = entries.get(key);
      if (existing !== undefined && existing.deleted === true) {
        // Unlinked this run: the flush has not landed yet. A create reuses
        // the slot as pending; anything else answers ENOENT (the name the
        // origin still carries is the flush's to remove).
        if ((oflags & CREAT) === 0) return ENOENT;
        entries.set(key, { pending: new Uint8Array(0) });
      } else if (existing === undefined) {
        if ((oflags & CREAT) === 0) return ENOENT;
        entries.set(key, { pending: new Uint8Array(0) });
      } else if ((oflags & EXCL) !== 0 && (oflags & CREAT) !== 0) {
        return EEXIST;
      } else if ((oflags & CREAT) !== 0 && (oflags & TRUNC) !== 0) {
        // Create-or-truncate: the OPFS file empties through its access
        // handle now; a pending file resets in place.
        if (existing.pending !== undefined) {
          existing.pending = new Uint8Array(0);
        } else {
          const sync = syncOf(existing);
          if (sync === undefined) return EIO;
          try {
            sync.truncate(0);
          } catch {
            return EIO;
          }
        }
      }
      core.open.set(core.nextFd, {
        entry: entries.get(key)!,
        pos: 0,
        append: (fdflags & APPEND) !== 0,
      });
      view.setUint32(openedFd, core.nextFd, true);
      core.nextFd += 1;
      return 0;
    },
    path_filestat_get(
      rootFd: number,
      _flags: number,
      path: number,
      pathLen: number,
      buf: number,
    ): number {
      if (rootFd !== 3 || core.memory === undefined) return EBADF;
      const { view, bytes: mem } = core.refreshViews();
      if (buf < 0 || buf + 40 > mem.length) return EBADF;
      const key = core.pathUnder(path, pathLen);
      const existing = key === undefined ? undefined : entries.get(key);
      if (existing === undefined || existing.deleted === true) return ENOENT;
      // The flat root carries only regular files: preview1's regular file
      // byte, the same one wasmtime writes.
      view.setUint8(buf + 16, 4);
      const size = sizeOf(existing);
      view.setUint32(buf + 32, size >>> 0, true);
      view.setUint32(buf + 36, Math.floor(size / 4294967296) >>> 0, true);
      return 0;
    },
    path_unlink_file(rootFd: number, path: number, pathLen: number): number {
      if (rootFd !== 3 || core.memory === undefined) return EBADF;
      const key = core.pathUnder(path, pathLen);
      const existing = key === undefined ? undefined : entries.get(key);
      if (existing === undefined || existing.deleted === true) return ENOENT;
      // The name is gone for the rest of the run (every open answers
      // ENOENT); the origin's copy goes when the host flushes.
      if (existing.sync !== undefined) {
        try {
          existing.sync.close();
        } catch {
          // A handle the backing already released: the unlink stands.
        }
        existing.sync = undefined;
      }
      existing.handle = undefined;
      existing.pending = undefined;
      existing.deleted = true;
      return 0;
    },
  };

  return {
    attach(instance) {
      core.attach(instance);
    },
    async flush(): Promise<void> {
      // Close the run's access handles first: one per file, and the
      // flush's own doors need the names free.
      for (const entry of entries.values()) {
        if (entry.sync !== undefined) {
          try {
            entry.sync.flush();
            entry.sync.close();
          } catch {
            // An already-closed handle: nothing to persist twice.
          }
          entry.sync = undefined;
        }
      }
      for (const [name, entry] of entries.entries()) {
        if (entry.deleted === true) {
          entries.delete(name);
          if (root.removeEntry !== undefined) {
            try {
              await root.removeEntry(name);
            } catch {
              // A name the origin already dropped: the deletion stands.
            }
          }
        } else if (entry.pending !== undefined) {
          try {
            const handle = await root.getFileHandle(name, { create: true });
            const maybe = handle.createSyncAccessHandle();
            const sync = isThenableHandle(maybe) ? await maybe : maybe;
            sync.write(entry.pending, { at: 0 });
            sync.flush();
            sync.close();
            entry.pending = undefined;
            entry.handle = handle;
          } catch {
            // A door the backing refused (a quota, a name the origin
            // holds): the pending file stays pending, the next flush
            // retries it.
          }
        }
      }
    },
    imports: { wasi_snapshot_preview1: wasi },
  };
}
