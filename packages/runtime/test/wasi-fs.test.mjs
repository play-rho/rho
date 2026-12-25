// The page faces of the fs tier, driven against a real compiled module's
// memory the way the streams shim's suite drives its own: the seeded
// in-memory preview1 root (`wasiFileRootImports` — the shim the
// playground's run path binds) and the Origin-Private File System shim
// (`opfsFileRootImports` — the persistent page root, exercised over an
// in-memory fake of OPFS's handle objects, every call synchronous after
// the walk). The preview1 contract is byte-for-byte the CLI's: the
// prestat dance answers fd 3, `path_open` resolves against the root,
// every span is checked inside linear memory before anything moves, a lie
// anywhere answers the same EBADF 8 a bad descriptor gets, and the
// functions a seeded root has no honest answer for stay UNBOUND —
// instantiation refuses by name, never a silent lie. stdio rides the same
// object: `fd_write` 1/2 decode through the caller's sink, `fd_read` 0
// serves one chunk then end of input.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { wasiFileRootImports, opfsFileRootImports } from "../dist/index.js";

/** Compile rho source and return { instance, exports, memory } over one instance. */
function instantiate(source) {
  const out = compile(source);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  const module = new WebAssembly.Module(out.wasm);
  const instance = new WebAssembly.Instance(module, {});
  return { instance, exports: instance.exports, memory: instance.exports.memory };
}

const PRINT_SOURCE = "pub fn one() -> i32 { 1 }";

/** Scratch near the memory's top, well above the module's static data. */
function scratch(memory) {
  return memory.buffer.byteLength - 512;
}

/** The seed names the shim's root serves, one entry per file. */
describe("the seeded in-memory preview1 root (wasiFileRootImports)", () => {
  it("answers the prestat dance for fd 3 and nothing else", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports({ "greet.txt": "hi\n" }, () => {});
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const buf = scratch(memory);
    const view = new DataView(memory.buffer);
    assert.equal(wasi.fd_prestat_get(3, buf), 0);
    assert.equal(view.getUint8(buf), 0, "the preopen is a directory");
    assert.equal(view.getUint32(buf + 4, true), 1, "the root's name is one byte");
    assert.equal(wasi.fd_prestat_get(4, buf), 8, "no second preopen");
    assert.equal(wasi.fd_prestat_get(3, memory.buffer.byteLength), 8, "a lie in the struct cell is EBADF");
    const name = scratch(memory);
    assert.equal(wasi.fd_prestat_dir_name(3, name, 1), 0);
    assert.equal(new Uint8Array(memory.buffer, name, 1)[0], 0x2e, "the root's name is \".\"");
    assert.equal(wasi.fd_prestat_dir_name(3, name, 0), 28, "a zero-length name cell is EINVAL");
  });

  it("reads a seeded file to the clean end and answers EBADF past it", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports({ "greet.txt": "alpha\nbeta\n" }, () => {});
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    new Uint8Array(memory.buffer, at + 128, 64).set(new TextEncoder().encode("greet.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, at + 128, "greet.txt".length, 0, 0n, 0n, 0, opened), 0);
    assert.equal(view.getUint32(opened, true), 4, "the descriptor is fd 4");
    const fd = 4;
    // Read the whole seed through one iovec, then the clean end.
    const iovs = at + 8;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, 64, true);
    const nread = at + 24;
    assert.equal(wasi.fd_read(fd, iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 11);
    assert.equal(new TextDecoder().decode(new Uint8Array(memory.buffer, at + 32, 11)), "alpha\nbeta\n");
    assert.equal(wasi.fd_read(fd, iovs, 1, nread), 0, "the second read is the clean end");
    assert.equal(view.getUint32(nread, true), 0);
    assert.equal(wasi.fd_read(9, iovs, 1, nread), 8, "a descriptor that was never opened is EBADF");
  });

  it("creates, grows, appends, truncates and refuses EXCL on an existing name", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports({ "log.txt": "one\n" }, () => {});
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const namePtr = at + 128;
    const writeName = (name) => {
      new Uint8Array(memory.buffer, namePtr, memory.buffer.byteLength - namePtr).set(new TextEncoder().encode(name));
    };
    const open = (name, oflags, fdflags) => {
      writeName(name);
      const opened = at + 8;
      const err = wasi.path_open(3, 0, namePtr, name.length, oflags, 0n, 0n, fdflags, opened);
      return err === 0 ? view.getUint32(opened, true) : err;
    };
    const iovs = at + 16;
    const nwritten = at + 24;
    const writeAt = (fd, text) => {
      const bytes = new TextEncoder().encode(text);
      new Uint8Array(memory.buffer, at + 64, 128).set(bytes);
      view.setUint32(iovs, at + 64, true);
      view.setUint32(iovs + 4, bytes.length, true);
      const err = wasi.fd_write(fd, iovs, 1, nwritten);
      return err === 0 ? view.getUint32(nwritten, true) : err;
    };
    // Create a name the seed never carried; the write grows it.
    const fresh = open("fresh.txt", 1 /* CREAT */, 0);
    assert.equal(typeof fresh, "number", "the created descriptor");
    assert.ok(fresh >= 4, "descriptors start at 4");
    assert.equal(writeAt(fresh, "grown in place"), 14);
    // A later open reads what the write grew — the alias sees the growth.
    const again = open("fresh.txt", 0, 0);
    assert.equal(typeof again, "number", "the second descriptor");
    view.setUint32(iovs, at + 64, true);
    view.setUint32(iovs + 4, 32, true);
    const nread = at + 32;
    assert.equal(wasi.fd_read(again, iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 14);
    // Append lands at the end, not the cursor.
    const appender = open("log.txt", 0, 1 /* APPEND */);
    assert.equal(writeAt(appender, "two\n"), 4);
    const reader = open("log.txt", 0, 0);
    view.setUint32(iovs, at + 64, true);
    view.setUint32(iovs + 4, 32, true);
    assert.equal(wasi.fd_read(reader, iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 8);
    assert.equal(new TextDecoder().decode(new Uint8Array(memory.buffer, at + 64, 8)), "one\ntwo\n");
    // Create-or-truncate resets the root entry in place.
    const trunc = open("log.txt", 1 | 8 /* CREAT | TRUNC */, 0);
    assert.equal(typeof trunc, "number", "the truncating descriptor");
    view.setUint32(iovs, at + 64, true);
    view.setUint32(iovs + 4, 32, true);
    assert.equal(wasi.fd_read(trunc, iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 0, "the truncation emptied the file");
    // EXCL on an existing name refuses; a missing name without CREAT does too.
    assert.equal(open("log.txt", 1 | 4 /* CREAT | EXCL */, 0), 20, "EEXIST");
    assert.equal(open("nope.txt", 0, 0), 44, "ENOENT");
    assert.equal(open("../escape.txt", 1, 0), 44, "a `..` climb resolves nothing under the root");
  });

  it("serves stdin as one chunk then end of input, and decodes fd 1/2 through the sink", () => {
    const seen = [];
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports(
      {},
      (text, fd) => seen.push([text, fd]),
      new TextEncoder().encode("stdin line\n"),
    );
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const iovs = at;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, 64, true);
    const nread = at + 16;
    assert.equal(wasi.fd_read(0, iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 11);
    assert.equal(new TextDecoder().decode(new Uint8Array(memory.buffer, at + 32, 11)), "stdin line\n");
    assert.equal(wasi.fd_read(0, iovs, 1, nread), 0, "the page's law: one chunk, then end of input");
    assert.equal(view.getUint32(nread, true), 0);
    // fd 1/2 decode as UTF-8 text through the sink, the compiler shim's law.
    const bytes = new TextEncoder().encode("héllo\n");
    new Uint8Array(memory.buffer, at + 32, 64).set(bytes);
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, bytes.length, true);
    const nwritten = at + 16;
    assert.equal(wasi.fd_write(1, iovs, 1, nwritten), 0);
    assert.equal(view.getUint32(nwritten, true), bytes.length);
    assert.deepEqual(seen, [["héllo\n", 1]]);
  });

  it("checks every span inside linear memory before anything moves, and seeks", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports({ "greet.txt": "abc" }, () => {});
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const size = memory.buffer.byteLength;
    assert.equal(wasi.fd_write(1, size - 4, 1, size - 8), 8, "an iovec past the end is EBADF");
    assert.equal(wasi.fd_write(1, scratch(memory), 1, size - 2), 8, "a count cell past the end is EBADF");
    assert.equal(wasi.fd_read(0, size - 4, 1, size - 8), 8, "a read table past the end is EBADF");
    // Seek: whence 0 sets, whence 1 is relative, whence 2 is from the end,
    // a negative result is EINVAL, a never-opened descriptor is EBADF.
    const at = scratch(memory);
    new Uint8Array(memory.buffer, at + 128, 64).set(new TextEncoder().encode("greet.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, at + 128, "greet.txt".length, 0, 0n, 0n, 0, opened), 0);
    const newoffset = at + 16;
    assert.equal(wasi.fd_seek(view.getUint32(opened, true), 2n, 0, newoffset), 0);
    assert.equal(view.getBigUint64(newoffset, true), 2n);
    assert.equal(wasi.fd_seek(view.getUint32(opened, true), 1n, 1, newoffset), 0);
    assert.equal(view.getBigUint64(newoffset, true), 3n);
    assert.equal(wasi.fd_seek(view.getUint32(opened, true), -1n, 2, newoffset), 0);
    assert.equal(view.getBigUint64(newoffset, true), 2n);
    assert.equal(wasi.fd_seek(view.getUint32(opened, true), -4n, 2, newoffset), 28, "a negative cursor is EINVAL");
    assert.equal(wasi.fd_seek(9, 0n, 0, newoffset), 8, "a never-opened descriptor is EBADF");
    // filestat: the root is a directory, a file carries its size. The
    // filetype byte is preview1's enum (3 directory, 4 regular file) — the
    // same bytes wasmtime writes, so std/fs's kindOf answers the same kind
    // on every host.
    const stat = at + 64;
    assert.equal(wasi.fd_filestat_get(3, stat), 0);
    assert.equal(view.getUint8(stat + 16), 3);
    assert.equal(view.getBigUint64(stat + 32, true), 0n);
    assert.equal(wasi.fd_filestat_get(view.getUint32(opened, true), stat), 0);
    assert.equal(view.getUint8(stat + 16), 4);
    assert.equal(view.getBigUint64(stat + 32, true), 3n);
    assert.equal(wasi.fd_filestat_get(9, stat), 8);
    // Close laws: the root and stdio are no-ops, a real descriptor closes,
    // a never-opened one is EBADF.
    assert.equal(wasi.fd_close(3), 0);
    assert.equal(wasi.fd_close(1), 0);
    assert.equal(wasi.fd_close(9), 8);
  });

  it("leaves the directory namespace unbound — instantiation refuses it by name", async () => {
    const host = wasiFileRootImports({}, () => {});
    const wasi = host.imports.wasi_snapshot_preview1;
    for (const fn of [
      "path_unlink_file",
      "path_create_directory",
      "path_remove_directory",
      "path_rename",
      "fd_readdir",
    ]) {
      assert.equal(
        Object.hasOwn(wasi, fn),
        false,
        `the seeded root binds no ${fn} — the named refusal is the answer`,
      );
    }
    // The refusal's shape: a module whose import section names an unbound
    // preview1 function fails at instantiate with the engine's own error
    // naming the function — never a silent stub answering a lie.
    // The extern declared the way a seam unit declares it, used so the
    // import survives dead-extern elimination.
    const out = compile(
      'extern "wasi_snapshot_preview1" fn path_unlink_file(a: i32, b: i32, c: i32) -> i32;\n' +
        'pub fn touch() -> i32 { path_unlink_file(0, 0, 0) }\n' +
        "pub fn one() -> i32 { 1 }",
    );
    assert.equal(out.ok, true, out.ok ? "" : out.diagnostics.map((d) => d.message).join("; "));
    let refused = "";
    try {
      new WebAssembly.Instance(new WebAssembly.Module(out.wasm), host.imports);
    } catch (err) {
      refused = err.message;
    }
    assert.match(refused, /path_unlink_file/, `the refusal names the function: ${refused}`);
  });
});

/**
 * The OPFS fake: the worker-only synchronous door over an in-memory
 * backing, shaped exactly like the browser's own objects (getFileHandle,
 * createSyncAccessHandle, the values() walk, removeEntry). The shim's
 * every call is synchronous after the walk, so the fake drives the whole
 * contract the real backing would.
 */
function fakeOpfsRoot(backing, opts = {}) {
  const root = {
    // When set, the create door refuses (quota-exceeded style) — the flush
    // law's rejection shape, healable mid-test by clearing the flag.
    failCreates: opts.failCreates === true,
    removed: [],
    async *values() {
      for (const name of Object.keys(backing)) yield { name, kind: "file" };
    },
    async getFileHandle(name, opts2) {
      if (!(name in backing)) {
        if (root.failCreates && opts2?.create === true) throw new Error("QuotaExceededError");
        if (opts2?.create !== true) throw new Error("NotFoundError");
        backing[name] = new Uint8Array(0);
      }
      return {
        createSyncAccessHandle() {
          const sync = {
            read(buffer, opts2) {
              const bytes = backing[name];
              const at = opts2?.at ?? 0;
              const take = Math.min(buffer.byteLength, Math.max(0, bytes.length - at));
              new Uint8Array(buffer.buffer, buffer.byteOffset, take).set(bytes.subarray(at, at + take));
              return take;
            },
            write(buffer, opts2) {
              const at = opts2?.at ?? 0;
              const incoming = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
              if (at + incoming.length > backing[name].length) {
                const grown = new Uint8Array(at + incoming.length);
                grown.set(backing[name], 0);
                backing[name] = grown;
              }
              backing[name].set(incoming, at);
              return incoming.length;
            },
            getSize: () => backing[name].length,
            truncate: (size) => {
              backing[name] = backing[name].slice(0, size);
            },
            flush: () => {},
            close: () => {},
          };
          return sync;
        },
      };
    },
    async removeEntry(name) {
      root.removed.push(name);
      delete backing[name];
    },
  };
  return root;
}

describe("the Origin-Private File System shim (opfsFileRootImports)", () => {
  it("walks the bound directory and reads an existing file through its access handle", async () => {
    const backing = { "kept.txt": new TextEncoder().encode("persisted\n") };
    const host = await opfsFileRootImports(fakeOpfsRoot(backing), () => {});
    const { memory } = instantiate(PRINT_SOURCE);
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    new Uint8Array(memory.buffer, at + 128, 64).set(new TextEncoder().encode("kept.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, at + 128, "kept.txt".length, 0, 0n, 0n, 0, opened), 0);
    const iovs = at + 8;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, 64, true);
    const nread = at + 24;
    assert.equal(wasi.fd_read(view.getUint32(opened, true), iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 10);
    assert.equal(new TextDecoder().decode(new Uint8Array(memory.buffer, at + 32, 10)), "persisted\n");
  });

  it("builds a pending file the run can write and read, and the flush makes it real", async () => {
    const backing = {};
    const root = fakeOpfsRoot(backing);
    const host = await opfsFileRootImports(root, () => {});
    const { memory } = instantiate(PRINT_SOURCE);
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const namePtr = at + 128;
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("made.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, namePtr, 8, 1 /* CREAT */, 0n, 0n, 0, opened), 0);
    const fd = view.getUint32(opened, true);
    const bytes = new TextEncoder().encode("written in the run\n");
    new Uint8Array(memory.buffer, at + 32, 128).set(bytes);
    const iovs = at + 8;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, bytes.length, true);
    const nwritten = at + 24;
    assert.equal(wasi.fd_write(fd, iovs, 1, nwritten), 0);
    assert.equal(view.getUint32(nwritten, true), bytes.length);
    // The run reads its own writes back; the origin still carries nothing.
    const reader = at + 200;
    assert.equal(wasi.path_open(3, 0, namePtr, 8, 0, 0n, 0n, 0, reader), 0);
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, 64, true);
    const nread = at + 24;
    assert.equal(wasi.fd_read(view.getUint32(reader, true), iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), bytes.length);
    assert.deepEqual(Object.keys(backing), [], "the origin carries nothing before the flush");
    // The flush closes the run's handles, creates the file and persists it.
    await host.flush();
    assert.deepEqual(Buffer.from(backing["made.txt"]), Buffer.from(bytes), "the flush made the file real");
    // A NEW shim (the next worker's walk) sees the persisted bytes.
    const next = await opfsFileRootImports(fakeOpfsRoot(backing), () => {});
    next.attach({ exports: { memory } });
    const opened2 = at;
    assert.equal(next.imports.wasi_snapshot_preview1.path_open(3, 0, namePtr, 8, 0, 0n, 0n, 0, opened2), 0);
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, 64, true);
    assert.equal(next.imports.wasi_snapshot_preview1.fd_read(view.getUint32(opened2, true), iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), bytes.length);
  });

  it("unlinks for the rest of the run, answers ENOENT, and the flush removes the origin's copy", async () => {
    const backing = { "gone.txt": new TextEncoder().encode("soon\n") };
    const root = fakeOpfsRoot(backing);
    const host = await opfsFileRootImports(root, () => {});
    const { memory } = instantiate(PRINT_SOURCE);
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const namePtr = at + 128;
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("gone.txt"));
    assert.equal(wasi.path_unlink_file(3, namePtr, 8), 0);
    assert.equal(wasi.path_unlink_file(3, namePtr, 8), 44, "a second unlink is ENOENT");
    const opened = at;
    assert.equal(wasi.path_open(3, 0, namePtr, 8, 0, 0n, 0n, 0, opened), 44, "the name is gone for the run");
    // The flush removes the origin's copy: the name is gone on both sides.
    await host.flush();
    assert.deepEqual(root.removed, ["gone.txt"], "the flush removed the origin's copy");
    assert.deepEqual(Object.keys(backing), [], "nothing carries the name");
    // A create after the unlink (no flush between) builds a fresh pending
    // file in the reused slot — the recreation, not a deletion, is what
    // the flush lands.
    const backing2 = { "kept.txt": new TextEncoder().encode("x\n") };
    const root2 = fakeOpfsRoot(backing2);
    const host2 = await opfsFileRootImports(root2, () => {});
    host2.attach({ exports: { memory } });
    const wasi2 = host2.imports.wasi_snapshot_preview1;
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("kept.txt"));
    assert.equal(wasi2.path_unlink_file(3, namePtr, 8), 0);
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("kept.txt"));
    assert.equal(wasi2.path_open(3, 0, namePtr, 8, 1 /* CREAT */, 0n, 0n, 0, opened), 0, "a create reuses the slot as pending");
    const bytes = new TextEncoder().encode("recreated\n");
    new Uint8Array(memory.buffer, at + 32, 128).set(bytes);
    const iovs = at + 8;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, bytes.length, true);
    const nwritten = at + 24;
    assert.equal(wasi2.fd_write(view.getUint32(opened, true), iovs, 1, nwritten), 0);
    await host2.flush();
    assert.deepEqual(root2.removed, [], "nothing was removed: the name was recreated before the flush");
    assert.deepEqual(Buffer.from(backing2["kept.txt"]), Buffer.from(bytes), "the flush landed the recreation");
  });

  it("answers filestat from the pending bytes or the access handle, and lies as EBADF", async () => {
    const backing = { "sized.txt": new TextEncoder().encode("12345") };
    const host = await opfsFileRootImports(fakeOpfsRoot(backing), () => {});
    const { memory } = instantiate(PRINT_SOURCE);
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const stat = at + 64;
    assert.equal(wasi.fd_filestat_get(3, stat), 0);
    assert.equal(view.getUint8(stat + 16), 3, "the root is a directory (preview1's enum)");
    const namePtr = at + 128;
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("sized.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, namePtr, 9, 0, 0n, 0n, 0, opened), 0);
    assert.equal(wasi.fd_filestat_get(view.getUint32(opened, true), stat), 0);
    assert.equal(view.getUint8(stat + 16), 4, "a seeded file is a regular file (preview1's enum)");
    assert.equal(view.getBigUint64(stat + 32, true), 5n);
    assert.equal(wasi.path_filestat_get(3, 0, namePtr, 9, stat), 0);
    assert.equal(view.getBigUint64(stat + 32, true), 5n);
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("nope.txt"));
    assert.equal(wasi.path_filestat_get(3, 0, namePtr, 8, stat), 44);
    assert.equal(wasi.fd_filestat_get(9, stat), 8);
    assert.equal(wasi.path_open(9, 0, namePtr, 8, 0, 0n, 0n, 0, opened), 8, "the root fd is exactly 3");
  });

  it("a flush whose backing door refuses stays fulfilled: the file survives pending, and a healed flush retries it", async () => {
    // The flush is the shim's only persistence door, and every door it opens
    // for a pending file can refuse (a quota, a name the origin holds). The
    // law: the flush call itself still FULFILLS — the refusal is caught per
    // file — the pending file stays pending with its bytes intact for the
    // rest of the run, and a later flush against a healed backing retries
    // it. The pending flag never silently became real.
    const backing = {};
    const root = fakeOpfsRoot(backing, { failCreates: true });
    const host = await opfsFileRootImports(root, () => {});
    const { memory } = instantiate(PRINT_SOURCE);
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const namePtr = at + 128;
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("quota.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, namePtr, 9, 1 /* CREAT */, 0n, 0n, 0, opened), 0);
    const bytes = new TextEncoder().encode("written under quota\n");
    new Uint8Array(memory.buffer, at + 32, 128).set(bytes);
    const iovs = at + 8;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, bytes.length, true);
    const nwritten = at + 24;
    assert.equal(wasi.fd_write(view.getUint32(opened, true), iovs, 1, nwritten), 0);

    // The refused flush: `await host.flush()` completing at all is the pin —
    // a rejection would throw here. The origin carries nothing after it.
    await host.flush();
    assert.deepEqual(Object.keys(backing), [], "the origin still carries nothing after the refused flush");

    // The run's file survives as pending: the name still opens and its
    // bytes read back whole.
    const reader = at + 200;
    assert.equal(wasi.path_open(3, 0, namePtr, 9, 0, 0n, 0n, 0, reader), 0, "the pending name still opens");
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, 64, true);
    const nread = at + 24;
    assert.equal(wasi.fd_read(view.getUint32(reader, true), iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), bytes.length);
    assert.equal(new TextDecoder().decode(new Uint8Array(memory.buffer, at + 32, bytes.length)), "written under quota\n");

    // The healed backing: the next flush retries the pending file and lands it.
    root.failCreates = false;
    await host.flush();
    assert.deepEqual(Buffer.from(backing["quota.txt"]), Buffer.from(bytes), "the healed flush made the file real");
  });

  it("flush called twice is idempotent: the second flush fulfills and changes nothing", async () => {
    const backing = { "kept.txt": new TextEncoder().encode("stay\n") };
    const root = fakeOpfsRoot(backing);
    const host = await opfsFileRootImports(root, () => {});
    const { memory } = instantiate(PRINT_SOURCE);
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const namePtr = at + 128;
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("made.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, namePtr, 8, 1 /* CREAT */, 0n, 0n, 0, opened), 0);
    const bytes = new TextEncoder().encode("twice\n");
    new Uint8Array(memory.buffer, at + 32, 128).set(bytes);
    const iovs = at + 8;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, bytes.length, true);
    const nwritten = at + 24;
    assert.equal(wasi.fd_write(view.getUint32(opened, true), iovs, 1, nwritten), 0);

    await host.flush();
    assert.deepEqual(Buffer.from(backing["made.txt"]), Buffer.from(bytes));

    // The second flush finds no pending file and no deletion and every
    // handle already closed: it fulfills and touches nothing — the same
    // files, the same bytes, no second removal recorded.
    await host.flush();
    assert.deepEqual(Buffer.from(backing["made.txt"]), Buffer.from(bytes), "the landed file is untouched");
    assert.deepEqual(Buffer.from(backing["kept.txt"]), Buffer.from(new TextEncoder().encode("stay\n")), "the seeded file is untouched");
    assert.deepEqual(root.removed, [], "no removal fired twice");
    assert.deepEqual(Object.keys(backing).sort(), ["kept.txt", "made.txt"]);
  });

  it("one flush lands a pending creation and a pending unlink together", async () => {
    const backing = { "gone.txt": new TextEncoder().encode("soon\n") };
    const root = fakeOpfsRoot(backing);
    const host = await opfsFileRootImports(root, () => {});
    const { memory } = instantiate(PRINT_SOURCE);
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = scratch(memory);
    const namePtr = at + 128;
    // The un-walked file: created this run, its bytes pending.
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("made.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, namePtr, 8, 1 /* CREAT */, 0n, 0n, 0, opened), 0);
    const bytes = new TextEncoder().encode("created in the run\n");
    new Uint8Array(memory.buffer, at + 32, 128).set(bytes);
    const iovs = at + 8;
    view.setUint32(iovs, at + 32, true);
    view.setUint32(iovs + 4, bytes.length, true);
    const nwritten = at + 24;
    assert.equal(wasi.fd_write(view.getUint32(opened, true), iovs, 1, nwritten), 0);
    // The unlinked file: walked at startup, gone for the rest of the run.
    new Uint8Array(memory.buffer, namePtr, 64).set(new TextEncoder().encode("gone.txt"));
    assert.equal(wasi.path_unlink_file(3, namePtr, 8), 0);

    // One flush carries both sides: the creation lands, the deletion lands.
    await host.flush();
    assert.deepEqual(root.removed, ["gone.txt"], "the unlink reached the origin");
    assert.deepEqual(Object.keys(backing).sort(), ["made.txt"], "the origin carries exactly the creation");
    assert.deepEqual(Buffer.from(backing["made.txt"]), Buffer.from(bytes), "the pending bytes landed whole");
  });

  it("leaves the directory namespace unbound — instantiation refuses it by name", async () => {
    const host = await opfsFileRootImports(fakeOpfsRoot({}), () => {});
    const wasi = host.imports.wasi_snapshot_preview1;
    // The flat root's doc promise: mkdir, rmdir, rename and fd_readdir stay
    // UNBOUND — only path_unlink_file joins the shim among the namespace
    // faces.
    for (const fn of ["path_create_directory", "path_remove_directory", "path_rename", "fd_readdir"]) {
      assert.equal(
        Object.hasOwn(wasi, fn),
        false,
        `the OPFS shim binds no ${fn} — the named refusal is the answer`,
      );
    }
    // The refusal's shape, for the faces the page's fs tier would reach
    // first: a module whose import section names the face fails at
    // instantiate with the engine's own error naming the function — never a
    // silent stub answering a lie. The extern is used so the import
    // survives dead-extern elimination.
    for (const fn of ["path_create_directory", "path_rename", "fd_readdir"]) {
      const out = compile(
        `extern "wasi_snapshot_preview1" fn ${fn}(a: i32, b: i32, c: i32) -> i32;\n` +
          `pub fn touch() -> i32 { ${fn}(0, 0, 0) }\n` +
          "pub fn one() -> i32 { 1 }",
      );
      assert.equal(out.ok, true, out.ok ? "" : out.diagnostics.map((d) => d.message).join("; "));
      let refused = "";
      try {
        new WebAssembly.Instance(new WebAssembly.Module(out.wasm), host.imports);
      } catch (err) {
        refused = err.message;
      }
      assert.match(refused, new RegExp(fn.replace(/_/g, "\\_")), `the refusal names ${fn}: ${refused}`);
    }
  });
});
