// The WASI shims' edge branches the main suite's happy paths don't reach,
// driven DIRECTLY at the runtime package's surface. The streams shim: the
// streaming decode across iovecs (a multi-byte character split across two
// spans reassembles — over a SHARED memory, where the shared-buffer copy
// branch runs), the empty iovec table, the negative-argument refusals, a
// zero-length stdin chunk answered as end of input, and the pre-pass law's
// untouched-aftermath half (a refused call leaves the source unconsumed).
// The seeded file root: write to a closed descriptor, the not-a-directory
// refusal, the seek whence matrix's remaining arms, a stat cell past the
// memory's end, a host that never attached a memory, a `..` seed name, a
// nested seed path, and the root's own proc_exit.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { wasiStreams, wasiFileRootImports, makeViews, RhoExit } from "../dist/index.js";

/** Compile rho source and return { instance, exports, memory } over one instance. */
function instantiate(source) {
  const out = compile(source);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  const module = new WebAssembly.Module(out.wasm);
  const instance = new WebAssembly.Instance(module, {});
  return { instance, exports: instance.exports, memory: instance.exports.memory };
}

const PRINT_SOURCE = "pub fn one() -> i32 { 1 }";

describe("the streams shim's decode and refusal edges", () => {
  function sharedWasi() {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true });
    const lines = [];
    const wasi = wasiStreams({ views: makeViews(memory), write: (text, fd) => lines.push([text, fd]), read: () => null });
    return { memory, lines, wasi, view: new DataView(memory.buffer), bytes: new Uint8Array(memory.buffer) };
  }

  it("a multi-byte character split across two iovecs reassembles — the streaming decode across spans", () => {
    const { memory, lines, wasi, view, bytes } = sharedWasi();
    const text = "héllo"; // the é rides two UTF-8 bytes
    const encoded = new TextEncoder().encode(text);
    const scratch = memory.buffer.byteLength - 128;
    bytes.set(encoded, scratch);
    const iovs = scratch + 64;
    const nwritten = iovs + 16;
    // Span 1 carries "h" plus the é's FIRST byte; span 2 the rest.
    view.setUint32(iovs, scratch, true);
    view.setUint32(iovs + 4, 2, true);
    view.setUint32(iovs + 8, scratch + 2, true);
    view.setUint32(iovs + 12, encoded.length - 2, true);
    assert.equal(wasi.fd_write(1, iovs, 2, nwritten), 0);
    assert.equal(view.getUint32(nwritten, true), encoded.length);
    assert.deepEqual(lines, [[text, 1]], "the character crossed whole, not as replacement marks");
  });

  it("the write runs over a shared memory too — the shared-buffer decode branch", () => {
    const { memory, lines, wasi, view, bytes } = sharedWasi();
    const encoded = new TextEncoder().encode("shared");
    const scratch = memory.buffer.byteLength - 64;
    bytes.set(encoded, scratch);
    const iovs = scratch + 32;
    view.setUint32(iovs, scratch, true);
    view.setUint32(iovs + 4, encoded.length, true);
    assert.equal(wasi.fd_write(2, iovs, 1, iovs + 8), 0);
    assert.deepEqual(lines, [["shared", 2]]);
  });

  it("an empty iovec table writes the empty text with the count cell at 0", () => {
    const { memory, lines, wasi, view } = sharedWasi();
    const scratch = memory.buffer.byteLength - 64;
    const nwritten = scratch + 32;
    assert.equal(wasi.fd_write(1, scratch, 0, nwritten), 0);
    assert.equal(view.getUint32(nwritten, true), 0);
    assert.deepEqual(lines, [["", 1]], "one call, the empty text");
  });

  it("a negative iovec pointer, count or result cell is EBADF — the count cell untouched", () => {
    const { memory, wasi, view } = sharedWasi();
    const scratch = memory.buffer.byteLength - 64;
    const nwritten = scratch + 32;
    assert.equal(wasi.fd_write(1, -8, 1, nwritten), 8);
    assert.equal(wasi.fd_write(1, scratch, -1, nwritten), 8);
    assert.equal(wasi.fd_write(1, scratch, 1, -4), 8);
    assert.equal(wasi.fd_read(0, scratch, -2, nwritten), 8);
    assert.equal(wasi.fd_read(0, -1, 1, nwritten), 8);
    assert.equal(view.getUint32(nwritten, true), 0, "every refusal left the cell alone");
  });

  it("a zero-length stdin chunk is end of input — the count cell answers 0, the source keeps nothing pending", () => {
    const { memory, wasi, view, bytes } = sharedWasi();
    let pulls = 0;
    const zeroWasi = wasiStreams({
      views: makeViews(memory),
      write: () => {},
      read: () => {
        pulls += 1;
        return new Uint8Array(0);
      },
    });
    const scratch = memory.buffer.byteLength - 64;
    const iovs = scratch;
    view.setUint32(iovs, scratch + 16, true);
    view.setUint32(iovs + 4, 8, true);
    const nread = iovs + 32;
    assert.equal(zeroWasi.fd_read(0, iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 0);
    assert.equal(pulls, 1, "the empty chunk ended the fill loop after one pull");
    assert.deepEqual([...bytes.subarray(scratch + 16, scratch + 24)], [0, 0, 0, 0, 0, 0, 0, 0], "no byte moved");
  });

  it("a refused read leaves the source unconsumed: the next honest read gets the whole chunk", () => {
    const { memory, view, bytes } = sharedWasi();
    const chunk = new TextEncoder().encode("abcdefgh");
    let served = false;
    const wasi = wasiStreams({
      views: makeViews(memory),
      write: () => {},
      read: () => {
        if (served) return null;
        served = true;
        return chunk;
      },
    });
    const scratch = memory.buffer.byteLength - 128;
    const iovs = scratch + 64;
    const nread = iovs + 24;
    // Span 1 honest and small, span 2 lying past the memory's end: the
    // pre-pass refuses before ANY byte moves or any chunk is pulled.
    view.setUint32(iovs, scratch, true);
    view.setUint32(iovs + 4, 4, true);
    view.setUint32(iovs + 8, memory.buffer.byteLength - 2, true);
    view.setUint32(iovs + 12, 64, true);
    assert.equal(wasi.fd_read(0, iovs, 2, nread), 8);
    assert.deepEqual([...bytes.subarray(scratch, scratch + 4)], [0, 0, 0, 0], "span 1 stayed empty");
    // The honest call now reads the full chunk: nothing was consumed.
    view.setUint32(iovs + 8, scratch + 16, true);
    view.setUint32(iovs + 12, 64, true);
    assert.equal(wasi.fd_read(0, iovs, 2, nread), 0);
    assert.equal(view.getUint32(nread, true), chunk.length, "all eight bytes crossed");
    assert.equal(new TextDecoder().decode(bytes.subarray(scratch, scratch + 4)), "abcd", "span 1's bytes");
    assert.equal(new TextDecoder().decode(bytes.subarray(scratch + 16, scratch + 20)), "efgh", "span 2 got the remainder");
  });
});

describe("the seeded file root's remaining arms", () => {
  it("writing to a closed descriptor is EBADF; the root's proc_exit is the RhoExit", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports({ "greet.txt": "abc" }, () => {});
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = memory.buffer.byteLength - 512;
    new Uint8Array(memory.buffer, at + 128, 64).set(new TextEncoder().encode("greet.txt"));
    const opened = at;
    assert.equal(wasi.path_open(3, 0, at + 128, "greet.txt".length, 0, 0n, 0n, 0, opened), 0);
    const fd = view.getUint32(opened, true);
    assert.equal(wasi.fd_close(fd), 0, "the descriptor closed");
    // The write after the close finds no descriptor: EBADF, never a write
    // into a dangling alias.
    const iovs = at + 8;
    view.setUint32(iovs, at + 64, true);
    view.setUint32(iovs + 4, 3, true);
    assert.equal(wasi.fd_write(fd, iovs, 1, at + 24), 8);
    assert.throws(() => wasi.proc_exit(9), (err) => err instanceof RhoExit && err.code === 9);
  });

  it("a path that resolves to the root itself is ENOTDIR, and the seek whence matrix closes", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports({ "greet.txt": "abc" }, () => {});
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = memory.buffer.byteLength - 512;
    // "." names the root: the shim opens files, not directories.
    new Uint8Array(memory.buffer, at + 128, 64).set(new TextEncoder().encode("."));
    assert.equal(wasi.path_open(3, 0, at + 128, 1, 0, 0n, 0n, 0, at), 54, "ENOTDIR");
    // Open a real file and finish the whence arms: set (0), an invalid
    // whence, and a seek past the result cell's end.
    new Uint8Array(memory.buffer, at + 128, 64).set(new TextEncoder().encode("greet.txt"));
    assert.equal(wasi.path_open(3, 0, at + 128, "greet.txt".length, 0, 0n, 0n, 0, at), 0);
    const fd = view.getUint32(at, true);
    const newoffset = at + 16;
    assert.equal(wasi.fd_seek(fd, 2n, 0, newoffset), 0, "whence 0 sets the cursor absolutely");
    assert.equal(view.getBigUint64(newoffset, true), 2n);
    assert.equal(wasi.fd_seek(fd, 0n, 7, newoffset), 28, "an unknown whence is EINVAL");
    assert.equal(wasi.fd_seek(fd, 0n, 0, memory.buffer.byteLength - 4), 8, "a half-visible result cell is EBADF");
  });

  it("a stat cell past the memory's end is EBADF; a host with no attached memory refuses every call", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports({ "greet.txt": "abc" }, () => {});
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    assert.equal(wasi.fd_filestat_get(3, memory.buffer.byteLength - 8), 8, "the 40-byte record does not fit");
    assert.equal(wasi.fd_prestat_get(3, memory.buffer.byteLength - 4), 8);
    // A host that never attached: every span law's first answer is EBADF.
    const detached = wasiFileRootImports({}, () => {});
    const never = detached.imports.wasi_snapshot_preview1;
    assert.equal(never.fd_write(1, 0, 0, 0), 8);
    assert.equal(never.fd_read(0, 0, 0, 0), 8);
    assert.equal(never.fd_filestat_get(3, 0), 8);
    assert.equal(never.path_open(3, 0, 0, 0, 0, 0n, 0n, 0, 0), 8);
    // attach with an instance exporting no memory lands in the same place.
    detached.attach({ exports: {} });
    assert.equal(never.fd_write(1, 0, 0, 0), 8);
  });

  it("a `..` seed name is skipped; a nested seed path opens under its slash path", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const host = wasiFileRootImports(
      { "../escape.txt": "no", "docs/readme.txt": "nested\n" },
      () => {},
    );
    host.attach({ exports: { memory } });
    const wasi = host.imports.wasi_snapshot_preview1;
    const view = new DataView(memory.buffer);
    const at = memory.buffer.byteLength - 512;
    const open = (name) => {
      const bytes = new TextEncoder().encode(name);
      new Uint8Array(memory.buffer, at + 128, 64).set(bytes);
      const err = wasi.path_open(3, 0, at + 128, name.length, 0, 0n, 0n, 0, at);
      return err === 0 ? view.getUint32(at, true) : err;
    };
    assert.equal(open("../escape.txt"), 44, "the escaped name seeded nothing to open");
    const fd = open("docs/readme.txt");
    assert.notEqual(fd, 44, "the nested path opened");
    const iovs = at + 8;
    view.setUint32(iovs, at + 64, true);
    view.setUint32(iovs + 4, 64, true);
    const nread = at + 24;
    assert.equal(wasi.fd_read(fd, iovs, 1, nread), 0);
    assert.equal(view.getUint32(nread, true), 7);
    assert.equal(new TextDecoder().decode(new Uint8Array(memory.buffer, at + 64, 7)), "nested\n");
  });
});
