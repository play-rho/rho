// The threads tier's in-process seams, beyond the main suite's module
// checks: the pool worker body's verdict shapes (an i64 entry answers its
// bigint rendered as the decimal text the postMessage crossing carries, an
// entry calling proc_exit fails with the pool's own named refusal), the
// shared-memory walk's full import-section traversal (function, table and
// global imports skipped while the scan hunts the shared memory), the
// Module-source spawn path's two shapes (the handed-memory requirement,
// then the checks passing on to the host floor), and the spawn's own
// failure paths — a worker script that errors at boot, an abnormal death
// on a worker that is already up, a body failure verdict (an
// instantiation throw) that lands before readiness — driven through the
// embedding double (spawn-double.mjs) so the spawn's onerror dispatch and
// the verdict dispatch both execute on this host.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { readSharedMemoryImport, rhoPoolWorkerBody, spawnRhoWorkerPool } from "../dist/index.js";
import { bounded, installWorkerDouble } from "./spawn-double.mjs";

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

describe("the pool spawn's failure paths, through the embedding double", () => {
  const POOL_SOURCE = "#[cfg(threads)]\npub fn workerMain(workerId: i32) -> i32 { 42 }\nfn main() -> i32 { 0 }";

  it("a script error at boot rejects ready once, naming the worker id, and every worker still lands a failure verdict", async () => {
    const wasm = compiledWasm(POOL_SOURCE);
    const env = installWorkerDouble({ provideSelf: false });
    try {
      const pool = spawnRhoWorkerPool({ source: wasm, workers: 2 });
      const [first, second] = env.spawned;
      assert.match(
        first.source ?? "",
        /self\.onmessage/,
        "the pool's script crossed a real Blob, its source captured at the object URL",
      );
      first.boot();
      const rejection = await bounded(pool.ready.then(() => "resolved", (err) => err), 2000, "the pool's ready rejection");
      assert.ok(rejection instanceof Error, "the script error rejected readiness instead of hanging the caller");
      assert.equal(
        rejection.message,
        "spawnRhoWorkerPool: the pool's worker 0 failed to start (the pool worker failed to start (the worker script itself errored))",
        "the rejection names the worker id and the script error",
      );
      // The second engine error arrives with readiness already rejected: it
      // may only land the verdict — no second rejection, no unhandled error.
      second.boot();
      const verdicts = await bounded(pool.joined, 2000, "the pool's joined verdicts after both script errors");
      assert.deepEqual(
        verdicts,
        [
          { id: 0, ok: false, message: "the pool worker failed to start (the worker script itself errored)" },
          { id: 1, ok: false, message: "the pool worker failed to start (the worker script itself errored)" },
        ],
        "each worker holds exactly one failure verdict",
      );
    } finally {
      env.restore();
    }
  });

  it("a ready worker's abnormal death settles joined with the failure twin — no hang — and a late verdict never overwrites it", async () => {
    const wasm = compiledWasm(POOL_SOURCE);
    const env = installWorkerDouble({ provideSelf: true });
    try {
      const pool = spawnRhoWorkerPool({ source: wasm, workers: 1 });
      const worker = env.spawned[0];
      let readyOutcome = "unset";
      pool.ready.then(
        () => {
          readyOutcome = "resolved";
        },
        () => {
          readyOutcome = "rejected";
        },
      );
      // The boot turn runs the real worker body against the posted module:
      // it readies, runs the entry, and posts its verdict one engine turn
      // after the ready post.
      worker.boot();
      await bounded(pool.ready, 2000, "the pool's readiness");
      // The death lands in the window after the ready post crossed and
      // before the verdict post does — the in-flight entry whose fate the
      // onerror settle twin must decide.
      worker.crash(new Error("the worker thread died abnormally"));
      const verdicts = await bounded(pool.joined, 2000, "the pool's joined verdicts after the death");
      assert.deepEqual(
        verdicts,
        [{ id: 0, ok: false, message: "the pool worker failed to start (the worker script itself errored)" }],
        "the death's failure verdict answered the in-flight entry instead of hanging joined",
      );
      assert.equal(readyOutcome, "resolved", "a post-ready death never rejects readiness — the flag was already up");
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(
        verdicts,
        [{ id: 0, ok: false, message: "the pool worker failed to start (the worker script itself errored)" }],
        "the entry's own verdict, arriving after the death, never overwrites the failure twin",
      );
    } finally {
      env.restore();
    }
  });

  it("a pre-ready body failure verdict rejects ready with its recorded reason and still lands the joined verdict", async () => {
    const wasm = compiledWasm(POOL_SOURCE);
    // A handed memory that violates the module's declared import limits
    // (its maximum overshoots the import's): the spawn's own module checks
    // pass on the main thread, and the worker's instantiation throws a
    // LinkError BEFORE the body's readiness post — the failure verdict's
    // reason rides the catch's post, and `ready` must learn of it.
    const limits = readSharedMemoryImport(wasm);
    assert.ok(limits !== undefined, "the fixture imports a shared memory");
    const overshooting = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum + 1, shared: true });
    const env = installWorkerDouble({ provideSelf: true });
    try {
      const pool = spawnRhoWorkerPool({ source: wasm, workers: 1, memory: overshooting });
      // The readiness rejection is handled from birth — the promise may
      // reject the moment the failure verdict crosses.
      const readyRejection = pool.ready.then(() => "resolved", (err) => err);
      const worker = env.spawned[0];
      worker.boot();
      for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
      assert.ok(
        worker.outbound.length > 0 && worker.outbound.every((m) => m.kind !== "ready"),
        "the failure genuinely landed before the body's readiness post",
      );
      const verdicts = await bounded(pool.joined, 2000, "the pool's joined verdict after the pre-ready failure");
      assert.equal(verdicts.length, 1);
      assert.equal(verdicts[0].ok, false, "the instantiation throw landed the entry's failure verdict");
      const rejection = await bounded(readyRejection, 2000, "the pool's ready rejection");
      assert.ok(rejection instanceof Error, "the pre-ready failure verdict rejected readiness instead of hanging the caller");
      assert.equal(
        rejection.message,
        `spawnRhoWorkerPool: the pool's worker 0 failed to start (${verdicts[0].message})`,
        "the rejection carries the verdict's own recorded reason",
      );
    } finally {
      env.restore();
    }
  });
});
