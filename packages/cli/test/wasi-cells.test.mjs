/**
 * The process shim's span law, driven cell by cell against a real compiled
 * module's memory: every result cell the fs tier writes — the prestat
 * struct, the seek offset, the filestat records, the opened descriptor,
 * the readdir buffer and its count — is checked inside linear memory
 * before anything moves, so a lie in any pointer or length answers the
 * errno (EBADF, or EINVAL where preview1 spells it) and never a host-side
 * RangeError escaping into the module call. The honest paths answer as
 * before: the prestat dance, a real seek's cell, a real filestat's size —
 * the checks refuse lies, never uses.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@play-rho/compiler";
import { wasiByteImports } from "../dist/wasi.js";

const PRINT_SOURCE = "pub fn one() -> i32 { 1 }";

describe("the process shim's span law (every result cell checked)", () => {
  let fsDir;
  let wasi;
  let instance;
  let view;
  let at;

  before(async () => {
    fsDir = mkdtempSync(join(tmpdir(), "rho-wasi-cells-"));
    writeFileSync(join(fsDir, "seeded.txt"), "abc");
    const out = compile(PRINT_SOURCE);
    assert.equal(out.ok, true, out.ok ? "" : out.diagnostics.map((d) => d.message).join("; "));
    const host = wasiByteImports(() => {}, undefined, { root: fsDir });
    const module = new WebAssembly.Module(out.wasm);
    instance = new WebAssembly.Instance(module, host.imports);
    host.attach(instance);
    wasi = host.imports.wasi_snapshot_preview1;
    view = new DataView(instance.exports.memory.buffer);
    // Scratch near the memory's top, well above the module's static data.
    at = instance.exports.memory.buffer.byteLength - 1024;
  });

  after(() => {
    rmSync(fsDir, { recursive: true, force: true });
  });

  it("the prestat dance answers and its struct cell refuses a lie", () => {
    assert.equal(wasi.fd_prestat_get(3, at), 0);
    assert.equal(view.getUint8(at), 0);
    assert.equal(view.getUint32(at + 4, true), 1);
    assert.equal(wasi.fd_prestat_get(3, instance.exports.memory.buffer.byteLength), 8);
    assert.equal(wasi.fd_prestat_get(3, -1), 8);
    const name = at + 64;
    assert.equal(wasi.fd_prestat_dir_name(3, name, 1), 0);
    assert.equal(view.getUint8(name), 0x2e);
    assert.equal(wasi.fd_prestat_dir_name(3, instance.exports.memory.buffer.byteLength, 1), 28);
  });

  it("path_open checks the opened-fd cell before it opens, seek checks its own", () => {
    const namePtr = at + 128;
    new Uint8Array(instance.exports.memory.buffer, namePtr, 64).set(
      new TextEncoder().encode("seeded.txt"),
    );
    const opened = at;
    // A lie in the cell refuses before the open: no descriptor leaks.
    assert.equal(wasi.path_open(3, 0, namePtr, 10, 0, 0n, 0n, 0, instance.exports.memory.buffer.byteLength), 8);
    assert.equal(wasi.path_open(3, 0, namePtr, 10, 0, 0n, 0n, 0, opened), 0);
    const fd = view.getUint32(opened, true);
    assert.ok(fd >= 4, "the opened descriptor");
    // The honest seek writes the cell; the lying cell is EBADF.
    const newoffset = at + 8;
    assert.equal(wasi.fd_seek(fd, 1n, 0, newoffset), 0);
    assert.equal(view.getBigUint64(newoffset, true), 1n);
    assert.equal(wasi.fd_seek(fd, 0n, 0, instance.exports.memory.buffer.byteLength), 8);
    assert.equal(wasi.fd_seek(fd, -1n, 0, newoffset), 28, "a negative cursor is EINVAL");
    assert.equal(wasi.fd_close(fd), 0);
  });

  it("the filestat records and the readdir walk refuse out-of-range cells", () => {
    const stat = at + 32;
    assert.equal(wasi.fd_filestat_get(3, stat), 0);
    assert.equal(view.getUint8(stat + 16), 3, "the root is a directory (preview1's filetype enum)");
    assert.equal(wasi.fd_filestat_get(3, instance.exports.memory.buffer.byteLength), 8);
    const namePtr = at + 200;
    new Uint8Array(instance.exports.memory.buffer, namePtr, 64).set(
      new TextEncoder().encode("seeded.txt"),
    );
    assert.equal(wasi.path_filestat_get(3, 0, namePtr, 10, stat), 0);
    assert.equal(view.getUint8(stat + 16), 4, "a regular file (preview1's filetype enum)");
    assert.equal(view.getBigUint64(stat + 32, true), 3n, "the seeded file's size");
    assert.equal(wasi.path_filestat_get(3, 0, namePtr, 10, instance.exports.memory.buffer.byteLength), 8);
    // The readdir walk: the honest buffer carries the seeded name, the
    // lying buffer or count cell refuses.
    const direntBuf = at + 300;
    const bufused = at + 16;
    assert.equal(wasi.fd_readdir(3, direntBuf, 256, 0n, bufused), 0);
    assert.ok(view.getUint32(bufused, true) > 0, "the walk wrote its entries");
    assert.equal(wasi.fd_readdir(3, instance.exports.memory.buffer.byteLength, 256, 0n, bufused), 8);
    assert.equal(wasi.fd_readdir(3, direntBuf, 256, 0n, instance.exports.memory.buffer.byteLength), 8);
    assert.equal(wasi.fd_readdir(3, direntBuf, -1, 0n, bufused), 8);
  });
});
