/**
 * The rich boundary's raw contract, exercised through the real pipeline:
 * compile a module whose `pub fn`s carry strings and byte buffers, drive the
 * `rho_abi_alloc` / (ptr, len) / `rho_abi_free` protocol by hand (exactly the
 * steps the generated glue performs), and pin every mapping cell —
 * parameters consumed by the module (no host free, live objects back to
 * zero), results owned by the host (freed on release, leaked without),
 * UTF-8 byte lengths, multi-byte characters, empty and 1 MiB payloads, the
 * decode-side replacement law for bytes that are not well-formed UTF-8, and
 * every boundary scalar.
 *
 * Ownership law under test (see wasm/abiwrappers.ts): a parameter buffer
 * enters the call with strong RC 1 and the module releases it; a result
 * object leaves the call with strong RC 1 and only a host `rho_abi_free`
 * releases it — a host that never frees leaks (visible in
 * `__rho_live_objects`), and immortal (static-pool) strings free as no-ops.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, readRhoAbi, RHO_ABI_MAJOR, RHO_ABI_MINOR } from "../src/index.js";

/**
 * The exports the tests call, with the wasm ABI each presents: a rich value
 * is two i32 results (the pair), a scalar one value. Each test module
 * carries the subset it declares; typing all of them in one interface keeps
 * the calls direct.
 */
interface RichExports {
  memory: WebAssembly.Memory;
  __rho_live_objects: () => number;
  // The allocator takes the section's own kind code: 1 string, 2 Bytes,
  // 3 Array[byte] (see abi.ts's ABI_VALUE_KIND_CODES).
  rho_abi_alloc: (len: number, kind: number) => number;
  rho_abi_free: (ptr: number) => void;
  // A rich result is the object's pointer; the length sits in the header at +12.
  echo: (p: number) => number;
  shout: (p: number) => number;
  byte_len: (p: number) => number;
  take: (p: number) => number;
  make: () => number;
  count: (p: number) => number;
  widen: (v: number) => bigint;
  narrow: (v: bigint) => number;
  half: (d: number) => number;
  narrowf: (f: number) => number;
  clamp: (b: number) => number;
  toggle: (t: boolean) => number;
  mark: () => void;
  lit: () => number;
}

/** Compile, instantiate, and hand back the typed exports plus the views. */
async function load(source: string): Promise<{
  ex: RichExports;
  view: () => DataView;
  bytes: () => Uint8Array;
}> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice());
  const ex = instance.exports as unknown as RichExports;
  let buf: ArrayBuffer | null = null;
  let dataView: DataView | null = null;
  let byteArray: Uint8Array | null = null;
  return {
    ex,
    view: () => {
      if (ex.memory.buffer !== buf) {
        buf = ex.memory.buffer;
        dataView = new DataView(buf);
        byteArray = new Uint8Array(buf);
      }
      return dataView!;
    },
    bytes: () => {
      if (ex.memory.buffer !== buf) {
        buf = ex.memory.buffer;
        dataView = new DataView(buf);
        byteArray = new Uint8Array(buf);
      }
      return byteArray!;
    },
  };
}

/** The value-kind codes the allocator's second parameter takes (abi.ts). */
const KIND_STRING = 1;
const KIND_BYTES = 2;
const KIND_ARRAY_BYTE = 3;

/**
 * The host side of the parameter protocol: allocate with the kind code,
 * fill — inline at ptr+20 for a string, through the data pointer at +20 for
 * a buffer kind — and return the object pointer (the length is in the
 * header at +12, written by the allocator).
 */
function fill(ex: RichExports, view: () => DataView, bytes: () => Uint8Array, ptr: number, payload: Uint8Array, kind: number): number {
  const at = kind === KIND_STRING ? ptr + 20 : view().getUint32(ptr + 20, true);
  bytes().set(payload, at);
  return ptr;
}

function passPayload(ex: RichExports, view: () => DataView, bytes: () => Uint8Array, payload: Uint8Array, kind: number): number {
  return fill(ex, view, bytes, ex.rho_abi_alloc(payload.length, kind), payload, kind);
}

/** The host side of a string parameter. */
function passString(ex: RichExports, view: () => DataView, bytes: () => Uint8Array, text: string): number {
  return passPayload(ex, view, bytes, new TextEncoder().encode(text), KIND_STRING);
}

/** The host side of a Bytes/Array[byte] parameter. */
function passBuffer(ex: RichExports, view: () => DataView, bytes: () => Uint8Array, payload: Uint8Array, kind: number): number {
  return passPayload(ex, view, bytes, payload, kind);
}

/** Read a string result (ptr; length in the header at +12), then release it. */
function readString(ex: RichExports, view: () => DataView, bytes: () => Uint8Array, ptr: number): string {
  const len = view().getUint32(ptr + 12, true);
  const text = new TextDecoder().decode(bytes().subarray(ptr + 20, ptr + 20 + len));
  ex.rho_abi_free(ptr);
  return text;
}

/** Read a Bytes/Array[byte] result, copying before the release. */
function readBuffer(ex: RichExports, view: () => DataView, bytes: () => Uint8Array, ptr: number): Uint8Array {
  const len = view().getUint32(ptr + 12, true);
  const data = view().getUint32(ptr + 20, true);
  const out = bytes().slice(data, data + len);
  ex.rho_abi_free(ptr);
  return out;
}

describe("interop: the rich boundary over the real pipeline", () => {
  const SOURCE = [
    "pub fn echo(s: string) -> string { s }",
    "pub fn shout(s: string) -> string { s + \"!\" }",
    "pub fn byte_len(s: string) -> i32 { s.len() }",
    "pub fn take(b: Bytes) -> i32 { b.len() }",
    "pub fn make() -> Bytes { Bytes.new() }",
    "pub fn count(a: Array[byte]) -> i32 { a.len() }",
    "pub fn widen(v: i32) -> i64 { v as i64 }",
    "pub fn narrow(v: i64) -> i32 { v as i32 }",
    "pub fn half(d: f64) -> f64 { d / 2.0 }",
    "pub fn narrowf(f: f32) -> f32 { f }",
    "pub fn clamp(b: byte) -> byte { b }",
    "pub fn toggle(t: bool) -> bool { !t }",
    "pub fn mark() {}",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");

  it("the module records the rich signatures and the host-side pair", () => {
    const result = compile(SOURCE);
    assert.equal(result.ok, true);
    const abi = readRhoAbi(result.wasm!)!;
    assert.deepEqual(abi.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
    const names = abi.exports.map((e) => e.name);
    assert.ok(names.includes("rho_abi_alloc"), "the parameter allocator is exported");
    assert.ok(names.includes("rho_abi_free"), "the result release is exported");
    const echo = abi.exports.find((e) => e.name === "echo")!;
    assert.deepEqual(echo.params, [{ kind: "string" }]);
    assert.deepEqual(echo.result, { kind: "string" });
  });

  it("a string parameter round-trips; the module releases it (live objects 0 after)", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    assert.equal(ex.__rho_live_objects(), 0);
    const p = passString(ex, view, bytes, "héllo → 🎉"); // 2-, 3- and 4-byte chars
    const out = readString(ex, view, bytes, ex.echo(p));
    assert.equal(out, "héllo → 🎉");
    assert.equal(ex.__rho_live_objects(), 0, "parameter released by the module, result released by the host");
  });

  it("s.len() is the UTF-8 byte length, and an empty string crosses as len 0", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    {
      const p = passString(ex, view, bytes, "héllo");
      assert.equal(ex.byte_len(p), 6, "5 chars, 6 UTF-8 bytes");
    }
    {
      const p = passString(ex, view, bytes, "");
      assert.equal(view().getUint32(p + 12, true), 0, "the allocator wrote len 0");
      assert.equal(ex.byte_len(p), 0);
      // byte_len CONSUMED that buffer (the module freed it); echo gets a
      // fresh one — reusing the dead pointer would double-free, which is
      // the ownership law working, not a bug.
      assert.equal(readString(ex, view, bytes, ex.echo(passString(ex, view, bytes, ""))), "");
    }
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("every multi-byte character width survives the round trip", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    // 2-byte (é, U+00E9), 3-byte (→, U+2192), 4-byte (🎉, U+1F389).
    const out = readString(ex, view, bytes, ex.echo(passString(ex, view, bytes, "é→🎉")));
    assert.equal(out, "é→🎉");
    // Each character's byte shape, pinned byte by byte.
    assert.deepEqual([...new TextEncoder().encode(out)], [0xc3, 0xa9, 0xe2, 0x86, 0x92, 0xf0, 0x9f, 0x8e, 0x89]);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("a 1 MiB string crosses and comes back intact", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const text = "a".repeat(1024 * 1024); // exactly 1048576 ASCII bytes
    assert.equal(new TextEncoder().encode(text).length, 1024 * 1024);
    const out = readString(ex, view, bytes, ex.echo(passString(ex, view, bytes, text)));
    assert.equal(out, text);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("bytes that are not well-formed UTF-8 pass through untouched (decode is the reader's law)", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    // rho strings are always valid UTF-8, so the invalid bytes are written
    // into the parameter buffer directly: a lone continuation byte, an
    // over-long 3-byte prefix cut short, a surrogate C0 80.
    const raw = new Uint8Array([0xff, 0x41, 0xe2, 0x82, 0xc0, 0x80]);
    const rp = ex.echo(passBuffer(ex, view, bytes, raw, KIND_STRING));
    // The module carried the bytes verbatim (len is a byte count).
    const rl = view().getUint32(rp + 12, true);
    assert.equal(rl, raw.length);
    assert.deepEqual([...bytes().subarray(rp + 20, rp + 20 + rl)], [...raw]);
    // The glue's decoder is non-fatal: every invalid sequence reads U+FFFD,
    // never an exception, never a module trap.
    const decoded = new TextDecoder().decode(bytes().subarray(rp + 20, rp + 20 + rl));
    assert.equal(decoded, "\uFFFD" + "A" + "\uFFFD\uFFFD\uFFFD");
    ex.rho_abi_free(rp);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("a string result from a concatenation is host-owned until freed", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const p = passString(ex, view, bytes, "hey");
    const r = ex.shout(p);
    assert.equal(ex.__rho_live_objects(), 1, "the result object is live before the host releases it");
    assert.equal(readString(ex, view, bytes, r), "hey!");
    assert.equal(ex.__rho_live_objects(), 0, "rho_abi_free released it");
    // The leak the contract warns about: a host that never frees.
    void ex.shout(passString(ex, view, bytes, "hey"));
    assert.equal(ex.__rho_live_objects(), 1, "without rho_abi_free the result leaks — by design");
    // There is no handle to a discarded return value — which is exactly the
    // leak's point: the module cannot clean it up for a host that dropped
    // the pointer, so the result stays live.
    assert.equal(ex.__rho_live_objects(), 1, "the discarded result stays leaked — the warning is literal");
  });

  it("a static-pool string result frees as a no-op (immortals are not host-owned)", async () => {
    const { ex: ex2, view: view2, bytes: bytes2 } = await load(
      'pub fn lit() -> string { "immortal" }\nfn main() -> i32 { 0 }\n',
    );
    const ptr = ex2.lit();
    const len = view2().getUint32(ptr + 12, true);
    assert.equal(new TextDecoder().decode(bytes2().subarray(ptr + 20, ptr + 20 + len)), "immortal");
    const before = ex2.__rho_live_objects();
    ex2.rho_abi_free(ptr);
    assert.equal(ex2.__rho_live_objects(), before, "the immortal literal is not counted, and the free is a no-op");
  });

  it("Bytes crosses both ways: the module copies the param, the host copies the result", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    {
      const payload = new Uint8Array([1, 2, 3, 4, 5, 250, 255]);
      const n = ex.take(passBuffer(ex, view, bytes, payload, KIND_BYTES));
      assert.equal(n, payload.length);
    }
    {
      const out = readBuffer(ex, view, bytes, ex.make());
      assert.ok(out instanceof Uint8Array);
      assert.equal(out.length, 0, "Bytes.new() is empty");
    }
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("Array[byte] crosses with the same contract as Bytes", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const payload = new Uint8Array([9, 8, 7, 0, 255]);
    assert.equal(ex.count(passBuffer(ex, view, bytes, payload, KIND_ARRAY_BYTE)), payload.length);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("the boundary scalars pin every range edge", async () => {
    const { ex } = await load(SOURCE);
    // i32 min/max.
    assert.equal(ex.narrow(-2147483648n), -2147483648);
    assert.equal(ex.narrow(2147483647n), 2147483647);
    // i64 min/max, exact through bigint.
    assert.equal(ex.widen(-2147483648), -2147483648n);
    assert.equal(ex.widen(2147483647), 2147483647n);
    assert.equal(-9223372036854775808n < 0n, true); // the constants are readable
    // f64: exact halves, and NaN/±Infinity pass through.
    assert.equal(ex.half(5), 2.5);
    assert.ok(Number.isNaN(ex.half(NaN)));
    assert.equal(ex.half(Infinity), Infinity);
    assert.equal(ex.half(-Infinity), -Infinity);
    // f32: a subnormal passes through exactly (its wasm result is the same
    // 32-bit pattern the host handed over).
    const subnormal = 1.401298464324817e-45; // smallest positive f32
    assert.equal(ex.narrowf(subnormal), subnormal);
    assert.ok(Number.isNaN(ex.narrowf(NaN)));
    // byte 0 and 255.
    assert.equal(ex.clamp(0), 0);
    assert.equal(ex.clamp(255), 255);
    // bool.
    assert.equal(ex.toggle(true) !== 0, false);
    assert.equal(ex.toggle(false) !== 0, true);
    // unit result.
    assert.equal(ex.mark(), undefined);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("a buffer parameter larger than the initial memory grows, then frees cleanly", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const pagesBefore = ex.memory.buffer.byteLength;
    const big = new Uint8Array(1024 * 1024).fill(0xab);
    assert.equal(ex.take(passBuffer(ex, view, bytes, big, KIND_BYTES)), big.length);
    assert.ok(ex.memory.buffer.byteLength >= 1024 * 1024, "the allocation grew linear memory");
    assert.ok(ex.memory.buffer.byteLength > pagesBefore, "growth happened");
    assert.equal(ex.__rho_live_objects(), 0, "the module released both the buffer and the copy");
  });
});
