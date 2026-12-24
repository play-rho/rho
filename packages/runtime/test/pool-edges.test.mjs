// The threads tier's in-process seams, beyond the main suite's module
// checks: the pool worker body's verdict shapes (an i64 entry answers its
// bigint rendered as the decimal text the postMessage crossing carries, an
// entry calling proc_exit fails with the pool's own named refusal), the
// shared-memory walk's full import-section traversal (function, table and
// global imports skipped while the scan hunts the shared memory), and the
// Module-source spawn path's two shapes (the handed-memory requirement,
// then the checks passing on to the host floor).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { readSharedMemoryImport, rhoPoolWorkerBody, spawnRhoWorkerPool } from "../dist/index.js";

/** Compile with the threads feature, refusing on failure. */
function compiledWasm(source) {
  const out = compile(source, { build: { features: ["threads"] } });
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  return out.wasm;
}

/** A shared memory sized from the module's own import limits. */
function sharedMemoryFor(wasm) {
  const limits = readSharedMemoryImport(wasm);
  assert.ok(limits !== undefined, "the fixture imports a shared memory");
  return new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
}

describe("the pool worker body's verdict shapes", () => {
  it("an i64 entry's bigint answer posts as its decimal text", () => {
    const wasm = compiledWasm("#[cfg(threads)]\npub fn workerMain(workerId: i32) -> i64 { 42 }\nfn main() -> i32 { 0 }");
    const posts = [];
    rhoPoolWorkerBody(
      { module: new WebAssembly.Module(wasm), memory: sharedMemoryFor(wasm), entry: "workerMain", id: 0 },
      { postMessage: (m) => posts.push(m) },
    );
    assert.equal(posts.length, 2);
    assert.equal(posts[0].kind, "ready");
    assert.equal(posts[1].ok, true);
    assert.equal(posts[1].result, "42", "the bigint crossed as the postMessage-safe decimal text");
  });

  it("an entry that calls proc_exit fails with the pool's named refusal, never a hang", () => {
    const wasm = compiledWasm(
      'extern "wasi_snapshot_preview1" fn proc_exit(code: i32);\n' +
        "#[cfg(threads)]\n" +
        "pub fn workerMain(workerId: i32) -> i32 { proc_exit(3); 0 }\n" +
        "fn main() -> i32 { 0 }",
    );
    const posts = [];
    rhoPoolWorkerBody(
      { module: new WebAssembly.Module(wasm), memory: sharedMemoryFor(wasm), entry: "workerMain", id: 2 },
      { postMessage: (m) => posts.push(m) },
    );
    assert.equal(posts.length, 2);
    assert.equal(posts[0].kind, "ready", "the instance came up before the entry ran");
    assert.equal(posts[1].ok, false);
    assert.match(posts[1].message, /worker called proc_exit\(3\)/);
    assert.match(posts[1].message, /end by returning from the entry/);
  });
});

describe("the shared-memory walk over a hand-built import section", () => {
  function leb(n) {
    const out = [];
    let v = n;
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v) b |= 0x80;
      out.push(b);
    } while (v);
    return out;
  }
  function name(text) {
    return [...leb(text.length), ...Buffer.from(text, "latin1")];
  }
  function section(id, payload) {
    return [id, ...leb(payload.length), ...payload];
  }

  function moduleBytes(importPayload) {
    const typeSection = section(1, [...leb(1), 0x60, 0x00, 0x00]); // one type: () -> ()
    return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...typeSection, ...section(2, importPayload)]);
  }

  it("function, table and global imports are skipped; the shared memory is still found", () => {
    const imports = [
      ...leb(4), // four entries
      ...name("rho"), ...name("memory"), 0x02, 0x03, ...leb(1), ...leb(4), // shared memory, max 4
      ...name("env"), ...name("f"), 0x00, ...leb(0), // a function import (one type-index LEB)
      ...name("env"), ...name("t"), 0x01, 0x70, 0x01, ...leb(1), ...leb(2), // a table import with a maximum
      ...name("env"), ...name("g"), 0x03, 0x7f, 0x01, // a global import (value type + mutability)
    ];
    const bytes = moduleBytes(imports);
    // The engine itself accepts the hand-built section: the walk reads the
    // same import list the engine parsed.
    new WebAssembly.Module(bytes);
    assert.deepEqual(readSharedMemoryImport(bytes), { initial: 1, maximum: 4 });
  });

  it("a memory import with no shared flag, or no maximum, answers undefined", () => {
    const unshared = moduleBytes([
      ...leb(1),
      ...name("rho"), ...name("memory"), 0x02, 0x01, ...leb(1), // limits flag 0x01: maximum but NOT shared
      ...leb(4),
    ]);
    new WebAssembly.Module(unshared);
    assert.equal(readSharedMemoryImport(unshared), undefined, "a maximum-only memory is not the pool's marker");
    // A shared memory without a maximum is not a module the engine would
    // build (the threads proposal demands a maximum); the walk still reads
    // the bytes and answers undefined — no marker, no guess.
    const sharedNoMax = moduleBytes([
      ...leb(1),
      ...name("rho"), ...name("memory"), 0x02, 0x02, ...leb(1), // limits flag 0x02: shared, no maximum
    ]);
    assert.equal(readSharedMemoryImport(sharedNoMax), undefined, "a shared memory without a maximum answers undefined");
  });
});

describe("the spawn path's Module-source shapes", () => {
  const POOL_SOURCE = "#[cfg(threads)]\npub fn workerMain(workerId: i32) -> i32 { 42 }\nfn main() -> i32 { 0 }";

  it("a compiled Module with no handed memory is refused naming the cure", () => {
    const module = new WebAssembly.Module(compiledWasm(POOL_SOURCE));
    assert.throws(
      () => spawnRhoWorkerPool({ source: module, workers: 2 }),
      (err) => {
        assert.match(err.message, /compiled Module with no memory/);
        assert.match(err.message, /options\.memory/);
        return true;
      },
    );
  });

  it("a Module WITH its handed memory passes every module check and reaches the host floor", () => {
    const wasm = compiledWasm(POOL_SOURCE);
    const module = new WebAssembly.Module(wasm);
    const handed = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
    if (typeof Worker === "undefined" || typeof Blob === "undefined") {
      // The Node shape: the module checks passed (no named module refusal
      // fired), and the next gate is the embedding floor.
      assert.throws(
        () => spawnRhoWorkerPool({ source: module, workers: 2, memory: handed }),
        /no Worker\/Blob embedding/,
      );
    } else {
      // A host with the embedding spawns; the pool hands back the SAME
      // memory object and joins without a run.
      const pool = spawnRhoWorkerPool({ source: module, workers: 2, memory: handed });
      assert.equal(pool.memory, handed, "the handed memory IS the pool's memory");
      pool.terminate();
    }
  });
});
