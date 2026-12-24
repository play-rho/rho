// The load path's failure modes, driven DIRECTLY at the runtime package's
// surface: the engine's missing-import refusal (naming the namespace and
// the field), a module whose start section traps during instantiation, the
// gate's ORDER against the named fs refusal (the identity gate speaks
// first), the promise-resolved source shapes, and the plain-ArrayBuffer
// raw source. Beside them, the exit path's end-to-end shape: a real module
// calling `proc_exit` through the streams shim surfaces as the RhoExit the
// host catches, code and words intact.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import {
  RhoAbiMismatch,
  RhoExit,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  makeViews,
  wasiStreams,
  instantiateModule,
} from "../dist/index.js";

/** Compile rho source and return its bytes, refusing on a failed compile. */
function compiledWasm(source, options) {
  const out = compile(source, options);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  return out.wasm;
}

/** Hand-built module bytes whose start section traps: instantiation refuses. */
const START_TRAP_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00, // one type: () -> ()
  0x03, 0x02, 0x01, 0x00, // one function of that type
  0x08, 0x01, 0x00, // the start section names function 0
  0x0a, 0x05, 0x01, 0x03, 0x00, 0x00, 0x0b, // its body: unreachable
]);

/** Patch the compiled bytes' rho_abi prologue to a foreign abiMajor. */
function withForeignMajor(wasm) {
  const patched = new Uint8Array(wasm);
  let p = 8;
  while (p < patched.length) {
    const id = patched[p++];
    let size = 0;
    let shift = 0;
    for (;;) {
      const b = patched[p++];
      size += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if ((b & 0x80) === 0) break;
    }
    const bodyEnd = p + size;
    if (id === 0) {
      const nameLen = patched[p++];
      const name = Buffer.from(patched.subarray(p, p + nameLen)).toString("latin1");
      if (name === "rho_abi") {
        patched[p + nameLen] = RHO_ABI_MAJOR + 1;
        return patched;
      }
      p = p + nameLen;
    }
    p = bodyEnd;
  }
  throw new Error("no rho_abi section");
}

/** The fs-tier module: its import names path_open, the fs refusal's subject. */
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

describe("instantiateModule: the engine's own failures come through unchanged", () => {
  it("a missing host binding refuses by class, naming the namespace and the field", async () => {
    const wasm = compiledWasm('extern "env" fn probe(x: i32) -> i32;\npub fn run() -> i32 { probe(1) }');
    // A namespace object missing the field: this engine's LinkError, which
    // names the pair — the runtime passes it through, never wrapping it.
    await assert.rejects(
      () => instantiateModule(wasm, { env: {} }),
      (err) => {
        assert.ok(err instanceof WebAssembly.LinkError, `${err.constructor.name}`);
        assert.match(err.message, /"env"/);
        assert.match(err.message, /"probe"/);
        return true;
      },
    );
    // No namespace at all: the same pass-through, the engine's own answer
    // naming the namespace.
    await assert.rejects(
      () => instantiateModule(wasm, {}),
      (err) => {
        assert.ok(!(err instanceof Error && err.name === "RhoError"), "never a rho wrap");
        assert.match(err.message, /"env"/);
        return true;
      },
    );
  });

  it("a start section that traps refuses during instantiation, before any export call", async () => {
    await assert.rejects(() => instantiateModule(START_TRAP_BYTES, {}), (err) => {
      assert.ok(err instanceof WebAssembly.RuntimeError, `${err.constructor.name}`);
      return true;
    });
  });
});

describe("the gates' order: the identity pair is checked before the fs tier", () => {
  it("raw bytes refuse with RhoAbiMismatch, never the fs refusal, whatever the import object binds", async () => {
    const foreign = withForeignMajor(compiledWasm(FS_SOURCE));
    await assert.rejects(
      () => instantiateModule(foreign, {}),
      (err) => {
        assert.ok(err instanceof RhoAbiMismatch, String(err));
        assert.equal(err.moduleVersion.major, RHO_ABI_MAJOR + 1);
        return true;
      },
    );
    // The same order when the caller binds a full shim: the gate speaks.
    await assert.rejects(
      () => instantiateModule(foreign, { wasi_snapshot_preview1: { path_open: () => 0 } }),
      RhoAbiMismatch,
    );
  });

  it("a compiled Module refuses with RhoAbiMismatch off its own section, before the fs scan", async () => {
    const module = new WebAssembly.Module(withForeignMajor(compiledWasm(FS_SOURCE)));
    await assert.rejects(() => instantiateModule(module, {}), (err) => {
      assert.ok(err instanceof RhoAbiMismatch, String(err));
      assert.equal(err.name, "RhoAbiMismatch", "the fs refusal's Error never carries the gate's name");
      return true;
    });
  });
});

describe("instantiateModule: the source shapes the glue hands it", () => {
  const PRINT_SOURCE = "pub fn one() -> i32 { 1 }";

  it("a promise of bytes resolves and instantiates; a promise of a Response streams", async () => {
    const wasm = compiledWasm(PRINT_SOURCE);
    const fromBytes = await instantiateModule(Promise.resolve(wasm), {});
    assert.equal(fromBytes.exports.one(), 1);
    const fromResponse = await instantiateModule(
      Promise.resolve(new Response(wasm, { headers: { "content-type": "application/wasm" } })),
      {},
    );
    assert.equal(fromResponse.exports.one(), 1);
  });

  it("a plain ArrayBuffer rides the byte path: gated, then instantiated", async () => {
    const wasm = compiledWasm(PRINT_SOURCE);
    const buffer = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
    const inst = await instantiateModule(buffer, {}, {
      requiredAbi: { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR },
    });
    assert.equal(inst.exports.one(), 1);
    // The gate applied to the buffer, not just the engine: a foreign major
    // in an ArrayBuffer refuses before the engine compiles anything.
    const patched = withForeignMajor(wasm);
    const foreignBuffer = patched.buffer.slice(patched.byteOffset, patched.byteOffset + patched.byteLength);
    await assert.rejects(
      () => instantiateModule(foreignBuffer, {}, { requiredAbi: { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR } }),
      RhoAbiMismatch,
    );
  });
});

describe("the exit path end to end: proc_exit through the streams shim", () => {
  it("a real module call surfaces the RhoExit, the code and the words intact", () => {
    const wasm = compiledWasm(
      'extern "wasi_snapshot_preview1" fn proc_exit(code: i32);\n#[export] pub fn main() -> i32 { proc_exit(7); 0 }',
    );
    const module = new WebAssembly.Module(wasm);
    // The views accessor is lazy by contract: the glue builds the shim
    // before the instance exists, the memory lands when it does.
    const bound = { memory: undefined };
    const shim = wasiStreams({
      views: () => makeViews(bound.memory),
      write: () => {},
      read: () => null,
    });
    const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: shim });
    bound.memory = instance.exports.memory;
    assert.throws(
      () => instance.exports.main(),
      (err) => {
        assert.ok(err instanceof RhoExit, String(err));
        assert.equal(err.code, 7);
        assert.equal(err.message, "rho module exited with status 7");
        return true;
      },
    );
  });
});
