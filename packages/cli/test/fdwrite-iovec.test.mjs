/**
 * The CLI's byte-mode WASI shim (dist/wasi.js) driven directly by hand-built
 * modules, beyond the single-iovec raw-bytes pin in cli.test.mjs: the
 * iovec-table laws of `fd_write` — contiguous spans merge into one write, a
 * gap (or a scan-order reversal) starts a new one, the `nwritten` cell
 * reports the total, an empty table writes nothing, fd 2 routes to the error
 * stream, a bad descriptor refuses with EBADF — and a span lying past the
 * memory's end refuses the WHOLE call before any byte moves, leaving the
 * honest earlier spans unwritten. Plus the `proc_exit` shim's own contract:
 * ending the run throws the compiler's `RhoExit`, carrying the status.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RhoExit } from "@play-rho/compiler";

/** WASI errno: bad file descriptor — the shim's one refusal value. */
const EBADF = 8;
/** The memory cell that receives the call's byte count. */
const NWRITTEN = 16;
/** Where the test module's payload bytes live. */
const PAYLOAD_A = 256;
const PAYLOAD_B = 300;

function lebu(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

function section(id, contents) {
  return [id, ...lebu(contents.length), ...contents];
}

function vec(items) {
  return [...lebu(items.length), ...items.flat()];
}

function name(s) {
  const bytes = [...Buffer.from(s, "utf8")];
  return [...lebu(bytes.length), ...bytes];
}

/**
 * A minimal module importing only WASI `fd_write`, exporting its memory and
 * a `main` that performs ONE call fd_write(fd, iovs, iovsLen, nwritten)
 * against the table the data segment carries. `entries` spells the table —
 * each entry is [ptr, len] placed at table slot i — and `payloads` maps a
 * payload address to the bytes that live there.
 */
function buildFdWriteModule({ fd, iovsLen, entries, payloads }) {
  const types = vec([
    [0x60, ...lebu(4), 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f], // (i32 x4) -> i32
    [0x60, 0x00, 0x01, 0x7f], // () -> i32
  ]);
  const imports = vec([[...name("wasi_snapshot_preview1"), ...name("fd_write"), 0x00, 0x00]]);
  const funcs = vec([[0x01]]); // one function of type 1
  const memories = vec([[0x00, 0x01]]); // one memory, min 1 page
  const exports = vec([
    [...name("memory"), 0x02, 0x00],
    // Defined functions come after the imports: main is function index 1.
    [...name("main"), 0x00, 0x01],
  ]);
  // main: fd_write(fd, iovs=0, iovs_len, nwritten=16) — the call's errno IS
  // main's result, so the test reads the shim's answer straight off main().
  const body = [0x00, 0x41, fd, 0x41, 0x00, 0x41, iovsLen, 0x41, NWRITTEN, 0x10, 0x00, 0x0b];
  const code = vec([[...lebu(body.length), ...body]]);
  // Data at 0: the iovec table, the payload regions, and the nwritten cell.
  const image = new Uint8Array(65536);
  const view = new DataView(image.buffer);
  entries.forEach(([ptr, len], i) => {
    view.setUint32(i * 8, ptr, true);
    view.setUint32(i * 8 + 4, len, true);
  });
  for (const [at, bytesArr] of Object.entries(payloads)) {
    image.set(bytesArr, Number(at));
  }
  const data = vec([
    [0x00, 0x41, 0x00, 0x0b, ...lebu(image.length), ...image],
  ]);
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, types),
    ...section(2, imports),
    ...section(3, funcs),
    ...section(5, memories),
    ...section(7, exports),
    ...section(10, code),
    ...section(11, data),
  ]);
}

/** Instantiate `module` against a fresh byte shim collecting the writes. */
async function runFdWrite(module) {
  const { wasiByteImports } = await import("../dist/wasi.js");
  const chunks = [];
  const host = wasiByteImports(
    (bytes, fd) => chunks.push({ fd, bytes: Buffer.from(bytes) }),
    () => null,
  );
  const { instance } = await WebAssembly.instantiate(module, host.imports);
  host.attach(instance);
  const ret = instance.exports.main();
  const memory = instance.exports.memory;
  const nwritten = new DataView(memory.buffer).getUint32(NWRITTEN, true);
  return { ret, chunks, nwritten };
}

describe("the CLI fd_write shim: iovec-table laws", () => {
  it("contiguous iovecs are written as ONE span", async () => {
    const { ret, chunks, nwritten } = await runFdWrite(
      buildFdWriteModule({
        fd: 1,
        iovsLen: 2,
        entries: [[PAYLOAD_A, 4], [PAYLOAD_A + 4, 4]],
        payloads: { [PAYLOAD_A]: [0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48] },
      }),
    );
    assert.equal(ret, 0);
    assert.equal(chunks.length, 1, `one merged write, got ${chunks.length}`);
    assert.equal(chunks[0].fd, 1);
    assert.equal(chunks[0].bytes.toString(), "ABCDEFGH");
    assert.equal(nwritten, 8, "nwritten reports the total across both iovecs");
  });

  it("a gap between iovecs starts a new span", async () => {
    const { ret, chunks } = await runFdWrite(
      buildFdWriteModule({
        fd: 1,
        iovsLen: 2,
        entries: [[PAYLOAD_A, 4], [PAYLOAD_B, 4]],
        payloads: { [PAYLOAD_A]: [0x41, 0x42, 0x43, 0x44], [PAYLOAD_B]: [0x45, 0x46, 0x47, 0x48] },
      }),
    );
    assert.equal(ret, 0);
    assert.deepEqual(
      chunks.map((c) => c.bytes.toString()),
      ["ABCD", "EFGH"],
      "each gap side is its own write, in table order",
    );
    assert.ok(chunks.every((c) => c.fd === 1));
  });

  it("the merge follows SCAN order: reversed table entries are not contiguous", async () => {
    // The same bytes and the same addresses, table order reversed: no entry
    // starts where the previous one ended, so both are written separately —
    // the shim never reorders.
    const { ret, chunks } = await runFdWrite(
      buildFdWriteModule({
        fd: 1,
        iovsLen: 2,
        entries: [[PAYLOAD_B, 4], [PAYLOAD_A, 4]],
        payloads: { [PAYLOAD_A]: [0x41, 0x42, 0x43, 0x44], [PAYLOAD_B]: [0x45, 0x46, 0x47, 0x48] },
      }),
    );
    assert.equal(ret, 0);
    assert.deepEqual(
      chunks.map((c) => c.bytes.toString()),
      ["EFGH", "ABCD"],
    );
  });

  it("an empty table writes nothing and reports zero", async () => {
    const { ret, chunks, nwritten } = await runFdWrite(
      buildFdWriteModule({ fd: 1, iovsLen: 0, entries: [], payloads: {} }),
    );
    assert.equal(ret, 0);
    assert.equal(chunks.length, 0);
    assert.equal(nwritten, 0);
  });

  it("fd 2 routes the bytes to the error stream", async () => {
    const { ret, chunks } = await runFdWrite(
      buildFdWriteModule({
        fd: 2,
        iovsLen: 1,
        entries: [[PAYLOAD_A, 4]],
        payloads: { [PAYLOAD_A]: [0x41, 0x42, 0x43, 0x44] },
      }),
    );
    assert.equal(ret, 0);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].fd, 2);
    assert.equal(chunks[0].bytes.toString(), "ABCD");
  });

  it("a bad descriptor refuses with EBADF and writes nothing", async () => {
    const { ret, chunks, nwritten } = await runFdWrite(
      buildFdWriteModule({
        fd: 3,
        iovsLen: 1,
        entries: [[PAYLOAD_A, 4]],
        payloads: { [PAYLOAD_A]: [0x41, 0x42, 0x43, 0x44] },
      }),
    );
    assert.equal(ret, EBADF);
    assert.equal(chunks.length, 0, "no byte moves on a bad descriptor");
    assert.equal(nwritten, 0, "the result cell stays untouched");
  });

  it("a span claimed past the memory's end refuses the WHOLE call, honest spans unwritten", async () => {
    // The second entry lies: 65530 + 10 is past the one-page memory. The
    // refusal lands before the first span's bytes leave the module — an
    // honest earlier entry must not be half-served by a call that lies later.
    const { ret, chunks, nwritten } = await runFdWrite(
      buildFdWriteModule({
        fd: 1,
        iovsLen: 2,
        entries: [[PAYLOAD_A, 4], [65530, 10]],
        payloads: { [PAYLOAD_A]: [0x41, 0x42, 0x43, 0x44] },
      }),
    );
    assert.equal(ret, EBADF);
    assert.equal(chunks.length, 0, "the whole call is refused, nothing written");
    assert.equal(nwritten, 0);
  });
});

describe("the CLI proc_exit shim", () => {
  it("ends the run by throwing the compiler's RhoExit, carrying the status", async () => {
    const { wasiByteImports } = await import("../dist/wasi.js");
    const host = wasiByteImports(() => {}, () => null);
    const procExit = host.imports.wasi_snapshot_preview1.proc_exit;
    for (const code of [0, 7, 255]) {
      let thrown = null;
      try {
        procExit(code);
      } catch (err) {
        thrown = err;
      }
      assert.ok(thrown instanceof RhoExit, `status ${code} ends the run with RhoExit`);
      assert.equal(thrown.code, code);
      assert.equal(thrown.name, "RhoExit");
    }
  });
});
