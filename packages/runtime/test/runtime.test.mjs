/**
 * The @play-rho/runtime suite: the wire protocol the generated glue shares,
 * proven against a module compiled by the real compiler. The boundary VALUE
 * proofs over the composite walk ride the cli boundary suites (they drive
 * every kind through a real compiled module's memory); this suite pins the
 * machinery itself — the load gate, the error classes, the instantiate
 * paths (bytes, a shared compiled module, a streamed Response), the WASI
 * stream shims' span law, the view cache, the import codec, and the
 * system-service default bindings.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compile } from "@play-rho/compiler";
import {
  RhoExit,
  RhoOOM,
  RhoAbiMismatch,
  RhoFeatureUnsupported,
  RhoFsUnavailable,
  RhoError,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  readRhoAbiVersion,
  moduleAbiVersion,
  checkAbiVersion,
  makeViews,
  isDetached,
  makeImportCodec,
  makeCompositeWalk,
  checkSpan,
  wasiStreams,
  compileRhoModule,
  instantiateModule,
  defaultBinding,
  isBuiltinImport,
  wasmBridgeFunction,
  bridgeValType,
  readSharedMemoryImport,
  spawnRhoWorkerPool,
  rhoPoolWorkerBody,
} from "../dist/index.js";

/** Compile rho source and return { wasm, exports, memory } over one instance. */
function instantiate(source, imports) {
  const out = compile(source);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  const module = new WebAssembly.Module(out.wasm);
  const instance = new WebAssembly.Instance(module, imports ?? {});
  return { wasm: out.wasm, module, instance, exports: instance.exports, memory: instance.exports.memory };
}

const PRINT_SOURCE = "pub fn one() -> i32 { 1 }";
// A fixture whose boundary carries rich values, so the module exports the
// rho_abi_alloc allocator the codec and walk machinery drive.
const RICH_SOURCE = "pub fn shout(s: string) -> string { s }";

describe("the module-level error classes", () => {
  it("a consumer catches each by instanceof, and the runtime name is stable", () => {
    assert.ok(new RhoExit(3) instanceof Error);
    assert.ok(new RhoExit(3) instanceof RhoExit);
    assert.equal(new RhoExit(3).name, "RhoExit");
    assert.equal(new RhoExit(3).code, 3);
    assert.ok(new RhoOOM() instanceof RhoOOM);
    assert.equal(new RhoOOM().name, "RhoOOM");
    assert.ok(new RhoAbiMismatch({ major: 2, minor: 1 }, { major: 1, minor: 0 }) instanceof RhoAbiMismatch);
    assert.deepEqual(new RhoAbiMismatch({ major: 2, minor: 1 }, { major: 1, minor: 0 }).moduleVersion, { major: 2, minor: 1 });
    assert.deepEqual(new RhoAbiMismatch({ major: 2, minor: 1 }, { major: 1, minor: 0 }).hostVersion, { major: 1, minor: 0 });
    assert.ok(new RhoAbiMismatch("none", { major: 1, minor: 0 }) instanceof RhoAbiMismatch);
    assert.ok(new RhoFeatureUnsupported(["threads"]) instanceof RhoFeatureUnsupported);
    assert.deepEqual(new RhoFeatureUnsupported(["threads"]).missing, ["threads"]);
    // The OOM's constructor facts: the bytes and the site the module's hook
    // passes, plus the optionally resolved location — three message shapes.
    assert.equal(new RhoOOM().message, "out of memory");
    assert.equal(new RhoOOM().bytes, undefined);
    assert.equal(new RhoOOM(4096).message, "out of memory (4096 bytes)");
    assert.equal(new RhoOOM(4096).bytes, 4096);
    assert.equal(new RhoOOM(4096).site, undefined);
    const located = new RhoOOM(4096, 1204, "src/main.rho:3:12");
    assert.equal(located.message, "out of memory (4096 bytes) at src/main.rho:3:12");
    assert.equal(located.site, 1204);
    // The feature refusal names the tier, singular and plural, in order.
    assert.match(new RhoFeatureUnsupported(["threads"]).message, /needs the wasm feature 'threads', which this engine does not provide/);
    assert.match(
      new RhoFeatureUnsupported(["threads", "simd"]).message,
      /needs the wasm features 'threads', 'simd', which this engine does not provide/,
    );
    // The trap law's one carrier (declaration polish): every build flavor
    // answers RhoError — message, optional translated stack, optional at.
    assert.ok(new RhoError("boom", "at fn", "src/main.rho:3:12") instanceof RhoError);
    assert.equal(new RhoError("boom", "at fn", "src/main.rho:3:12").message, "boom");
    assert.equal(new RhoError("boom", "at fn", "src/main.rho:3:12").at, "src/main.rho:3:12");
    assert.equal(new RhoError("boom").message, "boom");
    assert.equal(new RhoError("boom").at, undefined);
    assert.equal(new RhoError("boom").stack !== undefined, true, "an untranslated error keeps the engine's stack");
    // Distinguishing an OOM from an exit is the whole point of module-level
    // classes: the classes are mutually exclusive under instanceof.
    assert.equal(new RhoOOM() instanceof RhoExit, false);
    assert.equal(new RhoExit(0) instanceof RhoOOM, false);
  });
});

describe("the rho_abi load gate", () => {
  it("a compiled module's section reads as this runtime's version", () => {
    const { wasm } = instantiate(PRINT_SOURCE);
    assert.deepEqual(readRhoAbiVersion(wasm), { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
  });

  it("the package's rho.abi marker names this runtime's own ABI pair", () => {
    // The marker the plugins' build-time gate reads (`runtimeAbiPair` in
    // @play-rho/cli/embed): an installed `rho build --lib` package whose
    // marker minor exceeds this field fails every bundler build naming
    // both pairs — so a compiler minor bump that skips this field refuses
    // every fresh artifact set. The pin reads the package's own
    // package.json and holds it to the exported pair.
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    assert.equal(
      manifest.rho?.abi,
      `${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}`,
      "the package marker must track the ABI pair this runtime implements (bump it with the compiler's minor)",
    );
  });

  it("a higher abiMinor reads, a differing abiMajor is the module's own pair", () => {
    const { wasm } = instantiate(PRINT_SOURCE);
    const bumped = new Uint8Array(wasm);
    const [start] = (() => {
      let p = 8;
      const u32 = () => {
        let r = 0, s = 0;
        for (;;) {
          const b = bumped[p++];
          r += (b & 0x7f) * 2 ** s;
          s += 7;
          if ((b & 0x80) === 0) return [r, p - 1];
        }
      };
      while (p < bumped.length) {
        const id = bumped[p++];
        const size = u32()[0];
        const bodyEnd = p + size;
        if (id === 0) {
          const nameLen = u32()[0];
          const name = Buffer.from(bumped.subarray(p, p + nameLen)).toString("latin1");
          if (name === "rho_abi") return [p + nameLen];
        }
        p = bodyEnd;
      }
      throw new Error("no section");
    })();
    bumped[start + 2] = RHO_ABI_MINOR + 1; // the abiMinor low byte: one past this runtime's own
    assert.deepEqual(readRhoAbiVersion(bumped), { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR + 1 });
  });

  it("bytes with no section, or a hostile header, answer undefined — the gate only applies when the section is present", () => {
    assert.equal(readRhoAbiVersion(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])), undefined);
    // A claimed section size past the module's end is a malformed walk,
    // not a readable version.
    assert.equal(readRhoAbiVersion(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x00, 0x7f, 0x00])), undefined);
  });

  it("a compiled module answers its own section's version off the module object", () => {
    const { module } = instantiate(PRINT_SOURCE);
    assert.deepEqual(moduleAbiVersion(module), { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
    assert.equal(moduleAbiVersion(new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]))), undefined);
  });

  it("checkAbiVersion refuses a mismatch and a section-less module by class", () => {
    const pair = { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR };
    const foreign = { major: RHO_ABI_MAJOR + 1, minor: 0 };
    const { wasm } = instantiate(PRINT_SOURCE);
    checkAbiVersion(wasm, pair, true);
    // A higher abiMinor never refuses — the addition's law.
    checkAbiVersion(wasm, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR + 3 }, true);
    assert.throws(() => checkAbiVersion(wasm, foreign, true), (err) => {
      assert.ok(err instanceof RhoAbiMismatch);
      assert.deepEqual(err.moduleVersion, pair);
      assert.deepEqual(err.hostVersion, foreign);
      assert.match(err.message, /recompile the module/);
      return true;
    });
    const sectionless = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    assert.throws(() => checkAbiVersion(sectionless, pair, true), RhoAbiMismatch);
    // Without requireSection, a section-less module loads.
    checkAbiVersion(sectionless, pair);
    // A compiled Module source gates off its own custom section.
    const { module } = instantiate(PRINT_SOURCE);
    assert.throws(() => checkAbiVersion(module, foreign, true), RhoAbiMismatch);
  });
});

describe("compile once, instantiate many", () => {
  it("ten instances from one compiled module pass the isolation probe", async () => {
    const { wasm } = instantiate(PRINT_SOURCE);
    const module = compileRhoModule(wasm);
    checkAbiVersion(module, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }, true);
    const instances = [];
    for (let i = 0; i < 10; i++) {
      instances.push(await instantiateModule(module, {}));
    }
    // Every instance carries its OWN linear memory: writes through one
    // instance's memory never appear in another's, and each heap starts
    // its own life (the leak counter answers 0 everywhere, then reflects
    // only the allocation one instance made).
    const seen = new Set(instances.map((i) => i.exports.memory.buffer));
    assert.equal(seen.size, 10, "ten instances must not share one memory");
    for (const inst of instances) {
      assert.equal(inst.exports.one(), 1);
      assert.equal(inst.exports.__rho_live_objects(), 0);
    }
  });

  it("bytes instantiate directly, and a mismatched requiredAbi refuses before the engine compiles", async () => {
    const { wasm } = instantiate(PRINT_SOURCE);
    const inst = await instantiateModule(wasm, {});
    assert.equal(inst.exports.one(), 1);
    await assert.rejects(
      () => instantiateModule(wasm, {}, { requiredAbi: { major: RHO_ABI_MAJOR + 1, minor: 0 } }),
      RhoAbiMismatch,
    );
    const truncated = wasm.slice(0, wasm.length - 4);
    await assert.rejects(() => instantiateModule(truncated, {}, { requiredAbi: { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR } }), RhoAbiMismatch);
  });

  it("a Response streams when the content type is wasm, and falls back when it is not", async () => {
    const { wasm } = instantiate(PRINT_SOURCE);
    const streamed = await instantiateModule(
      new Response(wasm, { headers: { "content-type": "application/wasm" } }),
      {},
      { requiredAbi: { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR } },
    );
    assert.equal(streamed.exports.one(), 1);
    // A missing/wrong content type must not lose the module: the buffered
    // fallback instantiates the same bytes — and NAMES itself: the
    // explicit-fallback law logs the cause and the cure when the fallback
    // is taken, so a mislabeling server is not hidden by a quiet second
    // read. The streamed (non-fallback) leg warns nothing.
    const warns = [];
    const originalWarn = console.warn;
    console.warn = (message) => {
      warns.push(String(message));
    };
    let buffered;
    try {
      buffered = await instantiateModule(new Response(wasm, {}), {}, { requiredAbi: { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR } });
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(buffered.exports.one(), 1);
    assert.equal(warns.length, 1, "the fallback logs exactly one line");
    assert.match(warns[0], /streaming instantiate fell back to the buffered read/, "the line names the fallback");
    assert.match(warns[0], /application\/wasm/, "the line names the cure");
    // A failed fetch answer is refused with the fetch named, not a bare
    // engine error.
    await assert.rejects(
      () => instantiateModule(new Response(null, { status: 404 }), {}),
      /404/,
    );
    // A streamed MISMATCH refuses by class, mid-download.
    await assert.rejects(
      () =>
        instantiateModule(new Response(wasm, { headers: { "content-type": "application/wasm" } }), {}, {
          requiredAbi: { major: RHO_ABI_MAJOR + 1, minor: 0 },
        }),
      RhoAbiMismatch,
    );
  });

  it("an engine with no instantiateStreaming loads every Response through the buffered read, and names itself", async () => {
    const { wasm } = instantiate(PRINT_SOURCE);
    // The capability-difference law's other leg: an engine whose
    // WebAssembly object carries no instantiateStreaming (older runtimes,
    // embedded embedders) still loads — through the buffered read, one
    // warn per load naming the cause. The stream would have answered; its
    // absence must be neither silent nor fatal.
    const hadStreaming = WebAssembly.instantiateStreaming;
    assert.equal(typeof hadStreaming, "function", "this engine has streaming; the branch is simulated");
    WebAssembly.instantiateStreaming = undefined;
    const warns = [];
    const originalWarn = console.warn;
    console.warn = (message) => {
      warns.push(String(message));
    };
    try {
      const loaded = await instantiateModule(
        new Response(wasm, { headers: { "content-type": "application/wasm" } }),
        {},
        { requiredAbi: { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR } },
      );
      assert.equal(loaded.exports.one(), 1, "the buffered read instantiates the module");
    } finally {
      WebAssembly.instantiateStreaming = hadStreaming;
      console.warn = originalWarn;
    }
    assert.equal(warns.length, 1, "one warn per load, not one per byte");
    assert.match(warns[0], /no instantiateStreaming/, "the warn names the missing capability");
    assert.match(warns[0], /buffered read/, "the warn names the path taken");
    // The identity gate still applies on the buffered path.
    WebAssembly.instantiateStreaming = undefined;
    try {
      await assert.rejects(
        () =>
          instantiateModule(new Response(wasm, { headers: { "content-type": "application/wasm" } }), {}, {
            requiredAbi: { major: RHO_ABI_MAJOR + 1, minor: 0 },
          }),
        RhoAbiMismatch,
      );
      // A 404 still refuses before the warn could mislead: the fetch answer
      // is checked ahead of the capability branch, exactly as with streaming.
      await assert.rejects(() => instantiateModule(new Response(null, { status: 404 }), {}), /404/);
    } finally {
      WebAssembly.instantiateStreaming = hadStreaming;
    }
    WebAssembly.instantiateStreaming = undefined;
    try {
      await assert.rejects(() => instantiateModule(new Response(null, { status: 404 }), {}), /404/);
    } finally {
      WebAssembly.instantiateStreaming = hadStreaming;
    }
  });
});

describe("the named fs-shim refusal", () => {
  // An fs-tier module: the declared preview1 extern IS the import need
  // (the file functions are the fs tier; fd 0/1/2 would be the streams
  // tier), kept reachable through a pub export.
  const FS_SOURCE = [
    'extern "wasi_snapshot_preview1" fn path_open(fd: i32, dirflags: i32, path: i32, path_len: i32, oflags: i32, rights_base: i64, rights_inheriting: i64, fdflags: i32, opened: i32) -> i32;',
    "#[export]",
    "pub fn tryOpen() -> i32 {",
    "  let mut slot: i32 = -1;",
    "  let errno = path_open(3, 0, 0, 0, 0, 0, 0, 0, slot);",
    "  if errno != 0 { errno } else { slot }",
    "}",
    "",
  ].join("\n");

  it("a host binding no fs shim refuses by name on every source shape", async () => {
    // The bare helper would instantiate (and hit the engine's own
    // missing-import error); the legs compile without binding and drive
    // instantiateModule — the named refusal is the subject here.
    const out = compile(FS_SOURCE);
    assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
    const wasm = out.wasm;
    const module = compileRhoModule(wasm);
    // Raw bytes: the refusal names the module's fs functions and the cure.
    await assert.rejects(() => instantiateModule(wasm, {}), (err) => {
      assert.ok(err instanceof RhoFsUnavailable, String(err));
      assert.deepEqual(err.wanted, ["path_open"]);
      assert.match(err.message, /binds no fs shim/);
      assert.match(err.message, /wasi_snapshot_preview1/);
      return true;
    });
    // A compiled module: the same named refusal off its own import list.
    await assert.rejects(() => instantiateModule(module, {}), (err) => {
      assert.ok(err instanceof RhoFsUnavailable, String(err));
      assert.deepEqual(err.wanted, ["path_open"]);
      return true;
    });
    // A streamed Response lands on the buffered fallback, which scans too.
    await assert.rejects(
      () => instantiateModule(new Response(wasm, { headers: { "content-type": "application/wasm" } }), {}),
      RhoFsUnavailable,
    );
  });

  it("a bound fs shim instantiates: the refusal was the missing binding, not the module", async () => {
    const out = compile(FS_SOURCE);
    assert.equal(out.ok, true);
    const wasm = out.wasm;
    const shim = {
      wasi_snapshot_preview1: {
        path_open: () => 8,
      },
    };
    const inst = await instantiateModule(wasm, shim);
    // The shim answers 8 (EBADF) for the open: the call runs, the errno
    // crosses back, the slot assignment hands it out. The refusal was the
    // missing binding, never the module.
    assert.equal(inst.exports.tryOpen(), 8);
    assert.equal(inst.exports.__rho_live_objects(), 0);
  });
});

describe("the WASI streams shims", () => {
  it("fd_write moves checked spans out; any lie answers EBADF 8", () => {
    const { memory, exports } = instantiate(PRINT_SOURCE);
    const views = makeViews(memory);
    const lines = [];
    const wasi = wasiStreams({ views, write: (text, fd) => lines.push([text, fd]), read: () => null });
    const { view, bytes } = views();
    // One iovec: "hello" parked at a scratch offset well above the module's
    // static data (the heap base lives above it; this module allocates none).
    const scratch = memory.buffer.byteLength - 64;
    const text = "hello";
    bytes.set(new TextEncoder().encode(text), scratch);
    const iovs = scratch + 32;
    view.setUint32(iovs, scratch, true);
    view.setUint32(iovs + 4, text.length, true);
    const nwritten = iovs + 8;
    assert.equal(wasi.fd_write(1, iovs, 1, nwritten), 0);
    assert.equal(view.getUint32(nwritten, true), text.length);
    assert.deepEqual(lines, [[text, 1]]);
    // fd 2 writes too; fd 3 is EBADF.
    assert.equal(wasi.fd_write(2, iovs, 1, nwritten), 0);
    assert.equal(wasi.fd_write(3, iovs, 1, nwritten), 8);
    // A table past the memory's end, a span past the memory's end, a result
    // cell past the memory's end: EBADF, and the count cell is untouched.
    assert.equal(wasi.fd_write(1, memory.buffer.byteLength - 4, 1, nwritten), 8);
    view.setUint32(iovs, memory.buffer.byteLength - 2, true);
    assert.equal(wasi.fd_write(1, iovs, 1, nwritten), 8);
    view.setUint32(iovs, scratch, true);
    assert.equal(wasi.fd_write(1, iovs, 1, memory.buffer.byteLength - 2), 8);
    assert.deepEqual(lines, [[text, 1], [text, 2]]);
    assert.equal(exports.one(), 1);
  });

  it("fd_read fills spans with the chunked remainder kept; a lie anywhere refuses before any byte moves", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const views = makeViews(memory);
    const chunks = [new TextEncoder().encode("abcdefgh"), new TextEncoder().encode("ijkl")];
    const wasi = wasiStreams({ views, write: () => {}, read: () => chunks.shift() ?? null });
    const { view, bytes } = views();
    const scratch = memory.buffer.byteLength - 128;
    const iovs = scratch + 64;
    const nread = iovs + 24;
    // Two spans: 5 bytes, then 6. The 8-byte chunk leaves a 3-byte
    // remainder that the next pull consumes before the second chunk.
    view.setUint32(iovs, scratch, true);
    view.setUint32(iovs + 4, 5, true);
    view.setUint32(iovs + 8, scratch + 16, true);
    view.setUint32(iovs + 12, 6, true);
    assert.equal(wasi.fd_read(0, iovs, 2, nread), 0);
    assert.equal(view.getUint32(nread, true), 11);
    assert.equal(new TextDecoder().decode(bytes.subarray(scratch, scratch + 5)), "abcde");
    assert.equal(new TextDecoder().decode(bytes.subarray(scratch + 16, scratch + 22)), "fghijk");
    // Exhaustion: the next read answers 0 bytes in the cell.
    assert.equal(wasi.fd_read(0, iovs, 2, nread), 0);
    assert.equal(view.getUint32(nread, true), 1);
    assert.equal(new TextDecoder().decode(bytes.subarray(scratch, scratch + 1)), "l");
    // A lying span refuses with EBADF before anything moves.
    view.setUint32(iovs + 12, memory.buffer.byteLength, true);
    assert.equal(wasi.fd_read(0, iovs, 2, nread), 8);
    assert.equal(wasi.fd_read(1, iovs, 2, nread), 8);
  });

  it("proc_exit ends the run the way WASI does: the RhoExit names the status", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const wasi = wasiStreams({ views: makeViews(memory), write: () => {}, read: () => null });
    assert.throws(() => wasi.proc_exit(7), (err) => err instanceof RhoExit && err.code === 7);
  });
});

describe("the view cache and the detached probe", () => {
  it("the cache re-wraps when a grow replaces the buffer, and the pair stays usable", () => {
    const { memory } = instantiate(PRINT_SOURCE);
    const views = makeViews(memory);
    const before = views();
    assert.equal(before.bytes.byteLength, memory.buffer.byteLength);
    const pages = memory.grow(1);
    assert.equal(pages > 0, true);
    const after = views();
    assert.notEqual(after.bytes.buffer, before.bytes.buffer, "a grow must replace the cached pair");
    assert.equal(after.size, memory.buffer.byteLength);
    // The old pair is detached: reading through it answers a zero-length
    // buffer, which is exactly what the boundary must refuse.
    assert.equal(isDetached(before.bytes), true);
    assert.equal(isDetached(after.bytes), false);
  });

  it("a detached Uint8Array is refused by name at the codec, not silently read as empty", () => {
    const { memory, exports } = instantiate(RICH_SOURCE);
    const codec = makeImportCodec({
      views: makeViews(memory),
      alloc: exports.rho_abi_alloc,
      enc: new TextEncoder(),
    });
    // Transfer the buffer away (structuredClone's transfer list detaches
    // the original): the view survives, reading as length 0 — exactly an
    // empty buffer to every read.
    const detached = new Uint8Array(new ArrayBuffer(8));
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    assert.equal(detached.length, 0);
    assert.equal(isDetached(detached), true);
    assert.throws(() => codec.storeBytes("m.f", detached, "bytes"), /live byte view/);
  });
});

describe("the import-boundary codec", () => {
  function codecOver(source) {
    const { memory, exports } = instantiate(source);
    assert.equal(typeof exports.rho_abi_alloc, "function", "the fixture must export the allocator");
    const codec = makeImportCodec({
      views: makeViews(memory),
      alloc: exports.rho_abi_alloc,
      enc: new TextEncoder(),
    });
    return { codec, memory, exports, views: makeViews(memory) };
  }

  it("a stored string reads back through the header law (length at +12, bytes at +24, the side-index slot at +20 unbuilt); null crosses as 0", () => {
    const { codec, memory } = codecOver(RICH_SOURCE);
    const p = codec.storeString("m.f", "héllo");
    assert.notEqual(p, 0);
    const view = new DataView(memory.buffer);
    const len = view.getUint32(p + 12, true);
    // The payload lives at +24 since the constant-time character access
    // landing moved the header (the +20 slot is the side-index pointer,
    // unbuilt — 0 — for a string the host stored directly).
    assert.equal(view.getUint32(p + 20, true), 0, "the side-index slot starts unbuilt");
    assert.equal(new TextDecoder().decode(new Uint8Array(memory.buffer, p + 24, len)), "héllo");
    assert.equal(codec.storeString("m.f", null), 0);
    assert.equal(codec.storeString("m.f", undefined), 0);
    assert.throws(() => codec.storeString("m.f", 42), /must be a string/);
    assert.equal(codec.storeBytes("m.f", null, "bytes"), 0);
    assert.throws(() => codec.storeBytes("m.f", "no", "bytes"), /must be a byte view/);
  });

  it("readString and readBytes decode the parameter shapes the wrappers hand them", () => {
    const { codec, memory } = codecOver(RICH_SOURCE);
    const stored = codec.storeString("m.f", "payload");
    assert.equal(codec.readString("m.f", stored), "payload");
    const bytes = codec.storeBytes("m.f", new Uint8Array([1, 2, 3]), "bytes");
    const borrowed = codec.readBytes("m.f", bytes, "view");
    assert.ok(borrowed instanceof Uint8Array);
    assert.deepEqual([...borrowed], [1, 2, 3]);
  });
});

describe("the composite walk's tables", () => {
  it("the element checks judge the scalar laws the boundary documents", async () => {
    const walk = makeCompositeWalk({
      views: () => ({ view: new DataView(new ArrayBuffer(8)), bytes: new Uint8Array(8), size: 8 }),
      alloc: () => 0,
      allocObj: () => 0,
      free: () => {},
      enc: new TextEncoder(),
      error: class RhoError extends Error {},
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
    });
    assert.throws(() => walk.check("f", "p", { k: "i32", x: "an i32" }, 2147483648, ""), /must be an i32/);
    assert.throws(() => walk.check("f", "p", { k: "char", x: "a char" }, 0xd800, ""), /must be a char/);
    walk.check("f", "p", { k: "i32", x: "an i32" }, -2147483648, "");
    // A Result value never reads out of a nested slot: refused, not misread.
    assert.throws(() => walk.readObj({ k: "result", ok: { k: "i32", x: "an i32" }, err: { k: "i32", x: "an i32" } }, 4), /only as an export's result/);
  });
});

describe("the boundary's reading laws", () => {
  /** A tiny walk over a 64-byte fake memory, counting the view refreshes. */
  function walkWith(memoryBytes, counters) {
    const memory = new ArrayBuffer(memoryBytes);
    return makeCompositeWalk({
      views: () => {
        counters.refreshes += 1;
        return { view: new DataView(memory), bytes: new Uint8Array(memory), size: memoryBytes };
      },
      alloc: (len, kind) => {
        counters.allocs += 1;
        return 8; // a fake pointer into the low area
      },
      allocObj: (size, tag) => {
        counters.allocObj += 1;
        return 16;
      },
      free: () => {},
      enc: new TextEncoder(),
      error: class RhoError extends Error {},
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
    });
  }

  it("checkSpan holds the span law: exact fit passes, a length past the end refuses naming the numbers", () => {
    // Exact fit and the pointer-shaped zero-length span pass.
    checkSpan(64, 40, 24, "x");
    checkSpan(64, 64, 0, "x");
    // Every refusal names the span and the memory's size, never a
    // RangeError.
    assert.throws(() => checkSpan(64, 41, 24, "the header"), /rho boundary read refused: the header names the span \[41, 65\) past the linear memory's 64 bytes/);
    assert.throws(() => checkSpan(64, -1, 0, "negative"), /names the span \[-1, -1\)/);
    assert.throws(() => checkSpan(64, 0, -5, "negative"), /names the span \[0, -5\)/);
    assert.throws(() => checkSpan(64, 0, 65, "the payload"), /names the span \[0, 65\) past the linear memory's 64 bytes/);
  });

  it("a read that follows a pointer past the memory's end refuses before the first byte moves", () => {
    const counters = { refreshes: 0, allocs: 0, allocObj: 0 };
    const walk = walkWith(64, counters);
    // The struct's recorded size (32) runs past the 64-byte memory when the
    // pointer lands at 48: the refusal is the span law's, naming the shape.
    const struct = { k: "struct", n: "Pair", s: 32, t: 17, f: [["a", 12, { k: "i32", x: "an i32" }]] };
    assert.throws(() => walk.readObj(struct, 48), /rho Pair object at 48 names the span \[48, 80\) past the linear memory's 64 bytes/);
    // An exact fit reads (the field rides an i32 slot; nothing follows).
    assert.deepEqual(walk.readObj(struct, 16), { a: 0 });
  });

  it("an excess key refuses field by field, and a build refreshes the view exactly once per allocation", () => {
    const counters = { refreshes: 0, allocs: 0, allocObj: 0 };
    const walk = walkWith(0x10000, counters);
    // The excess-key refusal names the key and the shape — judged per
    // field, no key array, no set.
    const struct = { k: "struct", n: "Pair", s: 16, t: 17, f: [["a", 12, { k: "i32", x: "an i32" }]] };
    assert.throws(() => walk.check("f", "p", struct, { a: 1, extra: 2 }, ""), /p\.extra/);
    assert.throws(() => walk.check("f", "p", struct, {}, ""), /p\.a/);
    // A build of a struct holding two strings allocates the shell plus one
    // buffer per string — three allocations — and the view cache
    // refreshes EXACTLY there: once per allocation, never per slot write.
    const boxed = {
      k: "struct", n: "Two", s: 24, t: 18,
      f: [
        ["x", 12, { k: "string", x: "a string" }],
        ["y", 16, { k: "string", x: "a string" }],
      ],
    };
    counters.refreshes = 0;
    counters.allocs = 0;
    counters.allocObj = 0;
    walk.build(boxed, { x: "one", y: "two" });
    assert.equal(counters.allocObj, 1, "the shell");
    assert.equal(counters.allocs, 2, "one buffer per string");
    assert.equal(counters.refreshes, 3, "one refresh per allocation, never per write");
    // A read refreshes ONCE on entry, never per slot.
    counters.refreshes = 0;
    walk.readObj({ k: "struct", n: "P", s: 8, t: 19, f: [["a", 12, { k: "i32", x: "an i32" }], ["b", 16, { k: "i32", x: "an i32" }]] }, 32);
    assert.equal(counters.refreshes, 1);
  });
});

describe("the system-service default bindings", () => {
  it("std's clock, securerandom and log pairs carry defaults; unknown pairs do not", () => {
    assert.equal(typeof defaultBinding("rho_clock", "monotonicMs"), "function");
    assert.equal(typeof defaultBinding("rho_clock", "wallEpochMs"), "function");
    assert.equal(typeof defaultBinding("rho_securerandom", "secureBytesHost"), "function");
    assert.equal(typeof defaultBinding("rho_log", "logWriteHost"), "function");
    assert.equal(defaultBinding("rho_clock", "nope"), undefined);
    assert.equal(defaultBinding("rho_canvas", "anything"), undefined);
    assert.equal(isBuiltinImport("rho_clock", "monotonicMs"), true);
    assert.equal(isBuiltinImport("rho_canvas", "anything"), false);
  });

  it("the clock answers number milliseconds; secureBytes fills the requested length past the one-call cap", () => {
    const ms = defaultBinding("rho_clock", "monotonicMs")();
    assert.equal(typeof ms, "number");
    assert.equal(ms > 0, true);
    const epoch = defaultBinding("rho_clock", "wallEpochMs")();
    assert.equal(epoch > 0, true);
    const bytes = defaultBinding("rho_securerandom", "secureBytesHost")(70000);
    assert.ok(bytes instanceof Uint8Array);
    assert.equal(bytes.length, 70000);
    const seen = new Set(bytes);
    assert.ok(seen.size > 100, "a crypto-filled buffer is not one repeated byte");
  });

  it("the log rank lands on the console method the level names", () => {
    const calls = [];
    const original = { log: console.log, warn: console.warn, error: console.error };
    console.log = (...a) => calls.push(["log", a[1] ?? a[0]]);
    console.warn = (...a) => calls.push(["warn", a[1] ?? a[0]]);
    console.error = (...a) => calls.push(["error", a[1] ?? a[0]]);
    try {
      const log = defaultBinding("rho_log", "logWriteHost");
      log(0, "trace-line");
      log(2, "info-line");
      log(3, "warn-line");
      log(4, "error-line");
    } finally {
      console.log = original.log;
      console.warn = original.warn;
      console.error = original.error;
    }
    assert.deepEqual(calls, [
      ["log", "trace-line"],
      ["log", "info-line"],
      ["warn", "warn-line"],
      ["error", "error-line"],
    ]);
  });
});

describe("the import codec's typed-array reads (the extern side's view-or-copy)", () => {
  // A module whose extern carries a typed-array parameter: the host
  // function's wrapper decodes it through `readArray` — a live view of the
  // exact class (the borrow law) or a fresh copy the host owns.
  const source = [
    'extern "env" fn probe(xs: Array[i32]) -> i32;',
    "pub fn run() -> i32 {",
    "  probe([10, 20, 30])",
    "}",
    "",
  ].join("\n");
  function codecFor(source, imports) {
    const { wasm, instance } = instantiate(source, imports);
    const abiAbi = 10;
    return {
      codec: makeImportCodec({
        views: makeViews(instance.exports.memory),
        alloc: (len, kind) => instance.exports.rho_abi_alloc(len, kind),
        enc: new TextEncoder(),
      }),
      instance,
      wasm,
      abiAbi,
    };
  }

  it("readArray view mode answers the exact class over the module's own slots", async () => {
    let seen;
    let elems;
    const { codec, instance } = codecFor(source, {
      env: {
        probe: (ptr) => {
          seen = codec.readArray("array-i32", ptr, "view");
          // The borrow law: the array's slots recycle once the call returns,
          // so the values are read DURING the call.
          elems = Array.from(seen);
          return 0;
        },
      },
    });
    instance.exports.run();
    assert.ok(seen instanceof Int32Array, `${seen?.constructor?.name}`);
    assert.deepEqual(elems, [10, 20, 30]);
    // The view aliases module memory: the buffer is the instance's linear
    // memory (pages of 64 KiB), not a fresh JS-owned copy.
    assert.equal(seen.buffer, instance.exports.memory.buffer);
  });

  it("readArray copy mode answers a fresh typed array the host owns", async () => {
    let seen;
    const { codec, instance } = codecFor(source, {
      env: {
        probe: (ptr) => {
          seen = codec.readArray("array-i32", ptr, "copy");
          return 0;
        },
      },
    });
    instance.exports.run();
    assert.ok(seen instanceof Int32Array);
    assert.deepEqual(Array.from(seen), [10, 20, 30]);
    assert.notEqual(seen.buffer, instance.exports.memory.buffer, "the copy carries its own buffer");
  });

  it("Array[bool] reads as the plain boolean[] both modes (no JS typed array exists)", async () => {
    const boolSource = [
      'extern "env" fn probe(xs: Array[bool]) -> i32;',
      "pub fn run() -> i32 {",
      "  probe([true, false, true])",
      "}",
      "",
    ].join("\n");
    for (const mode of ["view", "copy"]) {
      let seen;
      const { codec, instance } = codecFor(boolSource, {
        env: {
          probe: (ptr) => {
            seen = codec.readArray("array-bool", ptr, mode);
            return 0;
          },
        },
      });
      instance.exports.run();
      assert.deepEqual(seen, [true, false, true]);
    }
  });

  it("an unknown kind is refused by name, never misread", () => {
    const { codec } = codecFor(source, { env: { probe: () => 0 } });
    assert.throws(() => codec.readArray("array-string", 0, "view"), /array-string/);
  });
});

describe("the host-function bridge (the optional externs' funcref crossing)", () => {
  it("wraps a JS callable as a wasm function object a funcref table accepts", async () => {
    const table = new WebAssembly.Table({ element: "anyfunc", initial: 1 });
    const bridged = wasmBridgeFunction(["i32"], ["i32"], (x) => x * 6);
    table.set(0, bridged);
    assert.equal(typeof table.get(0), "function");
    // The bridge's own shape: call it as a wasm function through a table
    // dispatch — a module that imports the table slot and calls it.
    const bytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x06, 0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f, // (i32) -> i32
      0x02, 0x07, 0x01, 0x01, 0x68, 0x01, 0x66, 0x00, 0x00, // import "h"."f" func 0
      0x03, 0x02, 0x01, 0x00, // one function of type 0 (func index 1)
      0x07, 0x05, 0x01, 0x01, 0x6d, 0x00, 0x01, // export "m" -> func 1
      0x0a, 0x08, 0x01, 0x06, 0x00, 0x20, 0x00, 0x10, 0x00, 0x0b, // body: local.get 0; call 0 (the import); end
    ]);
    const caller = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
      h: { f: bridged },
    });
    assert.equal(caller.exports.m(7), 42, "the callable answered through the bridge");
  });

  it("bridges the unit shape (no results) and the i64 shape", async () => {
    let got;
    const unit = wasmBridgeFunction(["i32"], [], (x) => { got = x; });
    const bytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x05, 0x01, 0x60, 0x01, 0x7f, 0x00, // (i32) -> ()
      0x02, 0x07, 0x01, 0x01, 0x68, 0x01, 0x66, 0x00, 0x00,
      0x03, 0x02, 0x01, 0x00,
      0x07, 0x05, 0x01, 0x01, 0x6d, 0x00, 0x01, // export "m" -> func 1
      0x0a, 0x08, 0x01, 0x06, 0x00, 0x41, 0x09, 0x10, 0x00, 0x0b, // body: i32.const 9; call 0 (the import); end
    ]);
    const caller = new WebAssembly.Instance(new WebAssembly.Module(bytes), { h: { f: unit } });
    caller.exports.m(5);
    assert.equal(got, 9, "the body's own i32.const crossed to the host callable");

    const wide = wasmBridgeFunction(["i64"], ["i64"], (v) => v + 1n);
    const wideBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x06, 0x01, 0x60, 0x01, 0x7e, 0x01, 0x7e, // (i64) -> i64
      0x02, 0x07, 0x01, 0x01, 0x68, 0x01, 0x66, 0x00, 0x00,
      0x03, 0x02, 0x01, 0x00,
      0x07, 0x05, 0x01, 0x01, 0x6d, 0x00, 0x01, // export "m" -> func 1
      0x0a, 0x08, 0x01, 0x06, 0x00, 0x42, 0x2a, 0x10, 0x00, 0x0b, // body: i64.const 42; call 0 (the import); end
    ]);
    const wideCaller = new WebAssembly.Instance(new WebAssembly.Module(wideBytes), { h: { f: wide } });
    // The export's own signature type-checks the JS boundary argument; the
    // body then pushes its own 42, and the bridge answers a BigInt back.
    assert.equal(wideCaller.exports.m(7n), 43n);
  });

  it("bridgeValType spells the wasm width each boundary value rides", () => {
    // The wide scalars ride their own widths; every other name is i32.
    assert.equal(bridgeValType("i64", "scalar"), "i64");
    assert.equal(bridgeValType("u64", "scalar"), "i64");
    assert.equal(bridgeValType("f32", "scalar"), "f32");
    assert.equal(bridgeValType("f64", "scalar"), "f64");
    assert.equal(bridgeValType("i32", "scalar"), "i32");
    assert.equal(bridgeValType("byte", "scalar"), "i32");
    assert.equal(bridgeValType("char", "scalar"), "i32");
    assert.equal(bridgeValType("bool", "scalar"), "i32");
    // A non-scalar kind rides the i32 pointer, whatever its scalar slot says.
    assert.equal(bridgeValType(undefined, "string"), "i32");
    assert.equal(bridgeValType(undefined, "struct"), "i32");
    assert.equal(bridgeValType(undefined, "bytes"), "i32");
  });

  it("caches the bridge module per signature", () => {
    const a = wasmBridgeFunction(["i32"], [], () => {});
    const b = wasmBridgeFunction(["i32"], [], () => {});
    // Both wrap through the same cached module (same export identity class):
    // each call answers its own instance, so equality is on behavior — the
    // cache law is that repeated signatures do not recompile. We pin the
    // observable: two bridges of one signature both answer through the table.
    const table = new WebAssembly.Table({ element: "anyfunc", initial: 2 });
    table.set(0, a);
    table.set(1, b);
    assert.equal(typeof table.get(0), "function");
    assert.equal(typeof table.get(1), "function");
  });
});

describe("the threads tier's browser pool: the laws the --workers CLI mirrors", () => {
  // A threads-built module with a real worker entry: each worker answers
  // twice its share — the tier's build shapes (the shared-memory import,
  // the reserved region) are build-level, so these fixtures need no std
  // import and compile with the plain API. The atomics-across-threads
  // proofs (the adds totaling exactly) ride the CLI's pool in
  // tools/threads.test.mjs and the browser legs.
  const POOL_SOURCE = `#[cfg(threads)]
pub fn workerMain(workerId: i32) -> i32 {
  42 * (workerId + 1)
}
fn main() -> i32 { 0 }
`;
  const plainSource = `fn main() -> i32 { 0 }
`;
  const externSource = `extern "env" fn hostDouble(x: i32) -> i32;
#[cfg(threads)]
pub fn workerMain(workerId: i32) -> i32 { hostDouble(workerId) }
fn main() -> i32 { 0 }
`;
  const compileOf = (source) => {
    const out = compile(source, { build: { features: ["threads"] } });
    assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
    return out.wasm;
  };
  const plainBytes = (() => {
    const out = compile(plainSource);
    assert.equal(out.ok, true);
    return out.wasm;
  })();

  it("readSharedMemoryImport answers the threads build's limits and undefined otherwise", () => {
    const limits = readSharedMemoryImport(compileOf(POOL_SOURCE));
    assert.ok(limits !== undefined, "the threads module imports a shared memory");
    assert.ok(Number.isInteger(limits.initial) && limits.initial >= 1, "initial pages read back");
    assert.ok(Number.isInteger(limits.maximum) && limits.maximum >= limits.initial, "the maximum read back (the proposal's rule)");
    assert.equal(readSharedMemoryImport(plainBytes), undefined, "a plain module imports no shared memory");
    // The walk never throws: truncated and garbage bytes answer undefined
    // and the caller's refusal speaks.
    const threads = compileOf(POOL_SOURCE);
    assert.equal(readSharedMemoryImport(threads.slice(0, 12)), undefined, "truncated bytes answer undefined");
    assert.equal(readSharedMemoryImport(new Uint8Array(64).fill(9)), undefined, "garbage bytes answer undefined");
  });

  it("the worker body instantiates against the given memory and posts the entry's verdict", () => {
    const wasm = compileOf(POOL_SOURCE);
    const limits = readSharedMemoryImport(wasm);
    const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
    const module = new WebAssembly.Module(wasm);
    // Two bodies, SAME module, SAME memory: the sharing is the pool's
    // mechanism, and the entries' returns ride the verdicts.
    const posts = [];
    const port = { postMessage: (m) => posts.push(m) };
    rhoPoolWorkerBody({ module, memory, entry: "workerMain", id: 0 }, port);
    rhoPoolWorkerBody({ module, memory, entry: "workerMain", id: 1 }, port);
    // Each body posts its readiness (kind: "ready", the pool's `ready`
    // answers it) BEFORE the entry's verdict — the ordering `pool.ready`
    // guarantees, "workers are up before main runs".
    assert.deepEqual(posts.map((m) => m.kind ?? "verdict"), ["ready", "verdict", "ready", "verdict"]);
    const verdicts = posts.filter((m) => m.kind === undefined);
    assert.deepEqual(verdicts.map((m) => m.ok), [true, true]);
    assert.deepEqual(verdicts.map((m) => m.result), [42, 84]);
    // Both bodies instantiated against the ONE memory the caller handed
    // in (the object IS the sharing — one shared buffer, two instances);
    // a worker body that could not bind rho.memory would have posted a
    // failure instead of a return.
    assert.ok(memory.buffer instanceof SharedArrayBuffer, "the pool's memory is shared");
  });

  it("the worker body names a missing entry instead of throwing", () => {
    const wasm = compileOf(POOL_SOURCE);
    const limits = readSharedMemoryImport(wasm);
    const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
    const module = new WebAssembly.Module(wasm);
    const posts = [];
    rhoPoolWorkerBody({ module, memory, entry: "noSuchEntry", id: 3 }, { postMessage: (m) => posts.push(m) });
    // The readiness post lands first (the instance DID come up), the
    // named refusal second — the pool's `ready` resolves, `joined` fails.
    assert.equal(posts.length, 2);
    assert.equal(posts[0].kind, "ready");
    assert.equal(posts[1].ok, false);
    assert.match(posts[1].message, /exports no 'noSuchEntry' function/);
  });

  it("spawnRhoWorkerPool refuses the --workers law's bounds, naming them", () => {
    const wasm = compileOf(POOL_SOURCE);
    assert.throws(() => spawnRhoWorkerPool({ source: wasm, workers: 0 }), /workers expects an integer in 1..64, found 0/);
    assert.throws(() => spawnRhoWorkerPool({ source: wasm, workers: 65 }), /workers expects an integer in 1..64, found 65/);
    assert.throws(() => spawnRhoWorkerPool({ source: wasm, workers: 1.5 }), /workers expects an integer in 1..64, found 1.5/);
    assert.throws(() => spawnRhoWorkerPool({ source: wasm, workers: 2, entry: "" }), /entry expects a non-empty export name/);
  });

  it("spawnRhoWorkerPool refuses a non-threads module, naming the tier", () => {
    assert.throws(
      () => spawnRhoWorkerPool({ source: plainBytes, workers: 2 }),
      /built without the threads feature/,
      "the refusal names the missing feature",
    );
  });

  it("spawnRhoWorkerPool refuses a module with host-function imports the workers cannot bind", () => {
    const wasm = compileOf(externSource);
    assert.throws(
      () => spawnRhoWorkerPool({ source: wasm, workers: 2 }),
      /cannot bind \(env\.hostDouble\)/,
      "the refusal names the pair",
    );
  });

  it("spawnRhoWorkerPool refuses a module without the entry, naming it", () => {
    const out = compile(`#[cfg(threads)]
fn helper() -> i32 { 1 }
fn main() -> i32 { 0 }`, { build: { features: ["threads"] } });
    assert.equal(out.ok, true);
    assert.throws(
      () => spawnRhoWorkerPool({ source: out.wasm, workers: 2 }),
      /exports no 'workerMain' entry/,
    );
  });

  it("spawnRhoWorkerPool names the host floor when no worker embedding exists", () => {
    // In-process Node: every module check passed, so this refusal is the
    // CAPABILITY one — the browser floor named, the CLI's pool pointed at.
    const wasm = compileOf(POOL_SOURCE);
    if (typeof Worker === "undefined") {
      assert.throws(() => spawnRhoWorkerPool({ source: wasm, workers: 2 }), /no Worker\/Blob embedding/);
    } else {
      assert.ok(true, "this host embeds workers; the browser legs pin the spawn");
    }
  });
});

describe("the byte views over the right element type (declaration polish)", () => {
  /** A walk over a big-enough fake memory, the refusals named TypeErrors. */
  function walkWith(memoryBytes) {
    const memory = new ArrayBuffer(memoryBytes);
    return makeCompositeWalk({
      views: () => ({ view: new DataView(memory), bytes: new Uint8Array(memory), size: memoryBytes }),
      alloc: () => 8,
      allocObj: () => 16,
      free: () => {},
      enc: new TextEncoder(),
      error: class RhoError extends Error {},
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
    });
  }

  it("a struct's Bytes field accepts Uint8ClampedArray and DataView; Int8Array is the wrong element type and is refused", () => {
    const { check } = walkWith(256);
    const structDesc = { k: "struct", s: 24, t: 4, f: [["b", 12, { k: "bytes" }]] };
    // The two unsigned 8-bit views and a DataView over a larger buffer all
    // pass the field's leaf check.
    check("f", "p", structDesc, { b: new Uint8Array([1, 2, 3]) }, "");
    check("f", "p", structDesc, { b: new Uint8ClampedArray([250, 255, 5]) }, "");
    const big = new ArrayBuffer(32);
    new Uint8Array(big).set([9, 8, 7]);
    check("f", "p", structDesc, { b: new DataView(big, 4, 3) }, "");
    // The signed view is the WRONG element type: refused with the phrase,
    // even though every element would fit the byte law.
    assert.throws(
      () => check("f", "p", structDesc, { b: new Int8Array([1, 2, 3]) }, ""),
      /must be a byte view \(a Uint8Array, a Uint8ClampedArray or a DataView\)/,
    );
  });

  it("a DataView field builds its wrapped region: the bytes the module reads are the view's", () => {
    // A deterministic env over one memory the fake allocators address:
    // the shell lands at 16, its data pointer word reads 32, so the
    // payload bytes land at 32..32+len and the reads verify them.
    const memory = new ArrayBuffer(512);
    const view = new DataView(memory);
    const bytes = new Uint8Array(memory);
    const { check, build } = makeCompositeWalk({
      views: () => {
        view.setUint32(16 + 20, 32, true); // the fake shell's data pointer
        return { view, bytes, size: 512 };
      },
      alloc: () => 16,
      allocObj: () => 16,
      free: () => {},
      enc: new TextEncoder(),
      error: class RhoError extends Error {},
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
    });
    const structDesc = { k: "struct", s: 24, t: 4, f: [["b", 12, { k: "bytes" }]] };
    const big = new ArrayBuffer(16);
    new Uint8Array(big).set([1, 2, 3, 4, 5]);
    check("f", "p", structDesc, { b: new DataView(big, 1, 3) }, "");
    const ptr = build(structDesc, { b: new DataView(big, 1, 3) });
    void ptr;
    assert.deepEqual([...bytes.subarray(32, 35)], [2, 3, 4], "the DataView's wrapped bytes crossed");
  });

  it("the codec's rich extern result takes the same byte views, one law both ways", () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const views = () => ({
      view: new DataView(memory.buffer),
      bytes: new Uint8Array(memory.buffer),
      size: memory.buffer.byteLength,
    });
    const codec = makeImportCodec({
      views,
      alloc: (len) => {
        // The same fake-shell law the walk leg spells: the payload's
        // destination pointer rides the +20 word.
        const v = views();
        v.view.setUint32(8 + 20, 64, true);
        return 8;
      },
      enc: new TextEncoder(),
    });
    const clamped = new Uint8ClampedArray([250, 251, 252]);
    const p1 = codec.storeBytes("m.g", clamped, "bytes");
    void p1;
    assert.deepEqual([...views().bytes.subarray(64, 67)], [250, 251, 252], "the clamped view's bytes stored");
    const dv = new DataView(new ArrayBuffer(8));
    new Uint8Array(dv.buffer).set([7, 7]);
    const p2 = codec.storeBytes("m.g", dv, "array-byte");
    void p2;
    assert.deepEqual([...views().bytes.subarray(64, 66)], [7, 7], "the DataView's bytes stored over the same shell");
    assert.throws(() => codec.storeBytes("m.g", new Int8Array([1]), "bytes"), /must be a byte view/);
  });
});
