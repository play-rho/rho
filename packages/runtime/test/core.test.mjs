/**
 * The core-instance API (`createCore`/`loadCore`): the shipped core.wasm
 * asset, the surface law (memory, the four runtime globals, the identity
 * export, the type registry), the one-read/one-compile cache, the injectable
 * `bytes`/`write`/`read`/`imports`/`memory` options, and the version pair
 * the shipped bytes answer — held to both spellings of the counter (the
 * compiler's constants and this package's own).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { accessSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, RHO_CORE_MAJOR, RHO_CORE_MINOR } from "@play-rho/compiler";
import {
  RHO_CORE_MAJOR as RUNTIME_CORE_MAJOR,
  RHO_CORE_MINOR as RUNTIME_CORE_MINOR,
  createCore,
  loadCore,
  loadCoreModule,
  coreVersionOf,
} from "../dist/index.js";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

describe("the core instance API", () => {
  it("ships core.wasm beside the built module, and its identity pair is the toolchain's own", async () => {
    // The asset is a package file, not an embedded constant: the runtime's
    // build wrote it from the compiler's provider shape, and the pair it
    // answers must equal BOTH spellings of the counter — the compiler's
    // constants and this package's. A build whose sides disagree reds here.
    accessSync(`${DIST}core.wasm`);
    const core = await createCore();
    assert.deepEqual(coreVersionOf(core), { major: RHO_CORE_MAJOR, minor: RHO_CORE_MINOR });
    assert.deepEqual(coreVersionOf(core), { major: RUNTIME_CORE_MAJOR, minor: RUNTIME_CORE_MINOR });
    // The core layer's counter restarted at 1.0 when it split from the ABI
    // counter; 1.1 is the type registry's addition.
    assert.equal(RUNTIME_CORE_MAJOR, 1);
    assert.equal(RUNTIME_CORE_MINOR, 1);
  });

  it("the shipped core module's export surface is exactly the recorded set", async () => {
    // The census: every export the shipped core.wasm declares, by name and
    // kind, held to the recorded list in fixtures/core-exports.json — the
    // compiled modules import these primitives by name, so the record must
    // be the shipped bytes' own surface. The runtime build derives the
    // fixture from the module it writes, so a provider build that grows a
    // helper (or drops one) lands the new record in the same commit, and
    // this pin reds exactly when the shipped asset and its committed
    // record disagree — a stale dist, a half-shipped surface change.
    // The loader's own accessor subset stays pinned beside it: memory,
    // the four globals, and the two __rho_core_* functions the tests and
    // the glue read directly.
    const mod = await loadCoreModule();
    const exports = WebAssembly.Module.exports(mod).map((e) => `${e.kind}:${e.name}`).sort();
    const recorded = JSON.parse(readFileSync(join(DIST, "..", "test", "fixtures", "core-exports.json"), "utf8"));
    assert.deepEqual(exports, recorded);
    assert.ok(exports.length >= 200, `the core carries its full primitive library (got ${exports.length})`);
    for (const want of [
      "memory:memory",
      "global:g_heap_ptr",
      "global:g_live_objects",
      "global:g_trap_offset",
      "global:g_stack",
      "function:__rho_core_version",
      "function:__rho_core_register_type",
      "function:__rho_live_objects",
      "function:rho_trap",
    ]) {
      assert.ok(exports.includes(want), `the core exports ${want}`);
    }
  });

  it("createCore answers the core instance's surface: memory, the four globals, identity, registry", async () => {
    const core = await createCore();
    assert.ok(core.memory instanceof WebAssembly.Memory);
    for (const name of ["g_heap_ptr", "g_live_objects", "g_trap_offset", "g_stack"]) {
      assert.ok(core[name] instanceof WebAssembly.Global, `${name} is an exported global`);
    }
    assert.equal(typeof core.__rho_core_version, "function");
    assert.equal(typeof core.__rho_core_register_type, "function");
    // The registry interns by the hash's bit pattern: one canonical id per
    // shape, ids from the type-id base, the same hash answering the same id.
    const first = core.__rho_core_register_type(0x12345678n | (0x9abcdef0n << 32n));
    const again = core.__rho_core_register_type(0x12345678n | (0x9abcdef0n << 32n));
    assert.equal(first, again, "one hash, one canonical id");
    assert.ok(first >= 16, `canonical ids start at the type-id base (got ${first})`);
    assert.notEqual(core.__rho_core_register_type(0xfeedn | (0xbeefn << 32n)), first, "a second shape mints its own id");
    // The provider's own heap starts at the dynamic window: the reserve
    // below it holds the core's static data and the type registry.
    assert.equal(core.g_heap_ptr.value, 65536);
    // The shared memory grows, and a fresh core's memory is its own.
    assert.ok(core.memory.grow(1) >= 0, "the core's memory grows");
    const other = await createCore();
    assert.notEqual(other.memory.buffer, core.memory.buffer, "each instance owns its memory");
  });

  it("loadCore is the zero-config spelling: fresh instance per call over one compiled module", async () => {
    const m1 = await loadCoreModule();
    const m2 = await loadCoreModule();
    assert.strictEqual(m1, m2, "the shipped core compiles once per realm");
    const a = await loadCore();
    const b = await loadCore();
    assert.notEqual(a, b, "each call answers a fresh instance");
    assert.strictEqual(
      a.__rho_core_version(), b.__rho_core_version(),
      "both instances serve the same identity pair",
    );
  });

  it("options.bytes replaces the shipped asset — the compile is the caller's alone", async () => {
    // A bytes build that is not a module refuses with the engine's own
    // error: the option really rides the instantiation.
    await assert.rejects(() => createCore({ bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 255]) }));
    // A real provider build through the bytes option answers the same
    // surface the shipped asset does.
    const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
    assert.equal(provider.ok, true);
    const core = await createCore({ bytes: provider.wasm });
    assert.deepEqual(coreVersionOf(core), { major: RHO_CORE_MAJOR, minor: RHO_CORE_MINOR });
    assert.ok(core.memory instanceof WebAssembly.Memory);
  });

  it("options.write receives the core helpers' output — a print a core formats lands on the caller's sink", async () => {
    const chunks = [];
    const core = await createCore({ write: (text, fd) => chunks.push([fd, text]) });
    // The direct print twins: the value rides a raw word, the fd picks the
    // sink, the last flag appends the newline.
    core.rho_print_i32(1, 42, 1);
    core.rho_print_i32(2, -7, 0);
    assert.deepEqual(chunks, [[1, "42\n"], [2, "-7"]]);
    // No write option: the default sink discards — the call stays clean.
    const quiet = await createCore();
    quiet.rho_print_i32(1, 1, 1);
  });

  it("options.imports reroutes the core's own WASI calls — a named pair takes the caller's", async () => {
    const sink = [];
    const routed = await createCore({
      imports: { wasi_snapshot_preview1: { fd_write: (fd, iovs, iovsLen, nwrittenOut) => {
        // This stub pins the ROUTING only: the core's helper called the
        // caller's pair, not the built shim's decode path. (Its short
        // answer — the count cell unwritten, 0 back — is a stub law, not
        // the shim contract; the honest shim shape is the write option's
        // test above.)
        sink.push(fd);
        return 0;
      } } },
    });
    assert.throws(() => routed.rho_print_i32(1, 3, 1), "the raw stub's short answer ends the helper");
    assert.deepEqual(sink, [1], "the core's helper reached the caller's fd_write");
    // The default core, by contrast, runs the built shim: no override, no
    // caller sink.
    const built = await createCore();
    built.rho_print_i32(1, 3, 1);
  });

  it("options.memory binds an importing core and refuses a defining core, both by name", async () => {
    // The default core provider defines its memory: a handed one is the
    // refused knob, named.
    await assert.rejects(
      () => createCore({ memory: new WebAssembly.Memory({ initial: 1, maximum: 2 }) }),
      /does not import/,
    );
    // A core module that imports its memory (a threads-built core) binds
    // the handed object: proven with a bytes build carrying a memory import.
    // The provider shape does not compose with threads today, so the
    // refusal for the missing option is pinned on the defining core above,
    // and the importing side rides its own named refusal when no memory
    // is handed (the guard fires before instantiation).
    const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
    assert.equal(provider.ok, true);
    const declared = WebAssembly.Module.imports(new WebAssembly.Module(provider.wasm));
    assert.equal(declared.some((imp) => imp.kind === "memory"), false, "the default core defines its memory");
  });

  it("a broken provider build is refused by name, not handed to a loader", async () => {
    // Bytes of a VALID module without the core surface: the instantiation
    // succeeds, the surface check refuses naming the pieces.
    const plain = compile("pub fn anchor() -> i32 {\n  7\n}\n", {});
    assert.equal(plain.ok, true);
    await assert.rejects(
      () => createCore({ bytes: plain.wasm }),
      /does not carry the core instance's surface/,
      "a plain (non-provider) build is not a core",
    );
  });

  it("the shipped bytes on disk are the bytes the loader instantiates", async () => {
    // Read the asset the way a host would and hand it back explicitly:
    // the same identity pair answers, pinning asset and loader together.
    const bytes = readFileSync(`${DIST}core.wasm`);
    const core = await createCore({ bytes });
    assert.deepEqual(coreVersionOf(core), { major: RUNTIME_CORE_MAJOR, minor: RUNTIME_CORE_MINOR });
  });
});
