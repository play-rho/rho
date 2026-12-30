/**
 * The host-boundary view path, driven DIRECTLY at the runtime package's
 * surface over a real compiled module: the array object's header law (the
 * length at +12, the INDIRECT data pointer at +20 — the payload is its own
 * raw block, never the bytes at +24), the zero-copy face (a view's buffer
 * IS the module's linear memory, and a write through it lands in module
 * memory where the module reads it), the lifetime law's named death events
 * (the release recycles the region to the next same-class allocation — the
 * observation that makes the law; a growth detaches every view the old
 * buffer backed), and the copy path's unchanged behavior (a fresh host-owned
 * typed array, equal content, no aliasing either way). The read side rides
 * the codec's "view" mode; the write side rides raw storeBytes plus the
 * module's own export, the borrow face an export call serves.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { makeViews, makeImportCodec, isDetached } from "../dist/index.js";

/** Compile rho source and return { instance, views, codec, memory } over one instance. */
function boundaryOver(source) {
  const out = compile(source);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  const module = new WebAssembly.Module(out.wasm);
  const instance = new WebAssembly.Instance(module, {});
  const views = makeViews(instance.exports.memory);
  const codec = makeImportCodec({
    views,
    alloc: (len, kind) => instance.exports.rho_abi_alloc(len, kind),
    enc: new TextEncoder(),
  });
  return { instance, views, codec, memory: instance.exports.memory };
}

const SUM_SOURCE = [
  "pub fn total(xs: Array[i32]) -> i32 {",
  "  let n = xs.len();",
  "  let mut t = 0;",
  "  let mut i = 0;",
  "  while i < n {",
  "    t += xs.get(i);",
  "    i += 1;",
  "  }",
  "  t",
  "}",
].join("\n");

describe("the boundary's array-object header law", () => {
  it("a stored buffer's length sits at +12 and its payload hangs off the INDIRECT pointer at +20, not the bytes at +24", () => {
    const { codec, instance, views } = boundaryOver(SUM_SOURCE);
    const p = codec.storeBytes("m.total", new Uint8Array([10, 20, 30]), "array-byte");
    const { view } = views();
    assert.equal(view.getUint32(p + 12, true), 3, "the header's length word");
    const data = view.getUint32(p + 20, true);
    assert.notEqual(data, p + 24, "the payload is an indirect block, not the bytes after the header");
    assert.deepEqual(
      Array.from(views().bytes.subarray(data, data + 3)),
      [10, 20, 30],
      "the data pointer names the payload",
    );
    instance.exports.rho_abi_free(p);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a typed scalar array's slots sit at the element width behind the same +20 pointer, and the export reads them", () => {
    const { instance, views } = boundaryOver(SUM_SOURCE);
    const p = instance.exports.rho_abi_alloc(3, 8 /* array-i32 */);
    const { view, bytes } = views();
    assert.equal(view.getUint32(p + 12, true), 3, "the fresh array's length");
    const data = view.getUint32(p + 20, true);
    new Int32Array(bytes.buffer, data, 3).set([7, -8, 9]);
    const reread = new Int32Array(bytes.buffer, data, 3);
    assert.deepEqual([...reread], [7, -8, 9], "the slots read back at 4-byte stride");
    assert.equal(instance.exports.total(p), 8, "the module summed the same slots");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the parameter was the callee's");
  });
});

describe("the zero-copy face over module memory", () => {
  it("a view read answers a typed array whose buffer IS the module's linear memory", () => {
    const { codec, instance } = boundaryOver(SUM_SOURCE);
    const p = codec.storeBytes("m.total", new Uint8Array([1, 2, 3]), "bytes");
    const v = codec.readBytes("m.total", p, "view");
    assert.equal(v.buffer, instance.exports.memory.buffer, "the view aliases module memory — a copy never could");
    instance.exports.rho_abi_free(p);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a write through the host's view lands where the module reads: the export call sums the mutated slots", () => {
    const { instance, views } = boundaryOver(SUM_SOURCE);
    // A fresh Array[i32] the module will read through its own parameter law.
    const p = instance.exports.rho_abi_alloc(3, 8 /* array-i32 */);
    const { view, bytes } = views();
    assert.equal(view.getUint32(p + 12, true), 3, "the fresh array's length");
    const dv = new Int32Array(bytes.buffer, view.getUint32(p + 20, true), 3);
    dv.set([1, 2, 3]);
    assert.equal(instance.exports.total(p), 6, "the module read the host's writes — one memory, zero copies");
    // The parameter was the callee's: the export call released it.
    assert.equal(instance.exports.__rho_live_objects(), 0, "the parameter object needs no host-side free");
    // The window pattern's write leg: a fresh array per call (the ownership
    // law — no pointer is re-passed), the writes through the view riding
    // outside the call.
    const q = instance.exports.rho_abi_alloc(3, 8);
    const dv2 = new Int32Array(views().bytes.buffer, views().view.getUint32(q + 20, true), 3);
    dv2.set([10, 20, 30]);
    assert.equal(instance.exports.total(q), 60);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

describe("the view's lifetime law at the raw face", () => {
  it("a released region is taken back by the next same-class allocation: the stale view reads the new occupant's bytes", () => {
    const { instance, views } = boundaryOver(SUM_SOURCE);
    // A 64-slot Array[i32]: the payload block (256 bytes) sits in a size
    // class the allocator recycles, so the next same-shape allocation
    // takes the block back — the observation is deterministic here.
    const p = instance.exports.rho_abi_alloc(64, 8 /* array-i32 */);
    const staleAddr = views().view.getUint32(p + 20, true);
    const stale = views().bytes.subarray(staleAddr, staleAddr + 256);
    const staleWords = new Int32Array(stale.buffer, stale.byteOffset, 64);
    staleWords.set([1, 2, 3]);
    assert.deepEqual([...staleWords.subarray(0, 3)], [1, 2, 3]);
    instance.exports.rho_abi_free(p);
    // The recycling observation — the law's evidence, never a permission:
    // the next same-class allocation re-tenants the block, and the stale
    // wrapper names the new occupant's bytes. Nothing throws; the law is
    // that the host does not read past release, and the observation is
    // what the release-tracking layer (the generated glue's registry)
    // exists to refuse by name.
    const q = instance.exports.rho_abi_alloc(64, 8);
    assert.equal(views().view.getUint32(q + 20, true), staleAddr, "the allocator handed the freed block back");
    assert.deepEqual([...staleWords.subarray(0, 3)], [0, 0, 0], "the recycled block zeroed under the stale name");
    staleWords.set([7, 7, 7]);
    assert.deepEqual([...staleWords.subarray(0, 3)], [7, 7, 7], "the stale view reads the new occupant — the hazard named");
    instance.exports.rho_abi_free(q);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a growth detaches every view the old buffer backed: byteLength reads 0 and the buffer probes detached", () => {
    const { codec, instance, views } = boundaryOver(SUM_SOURCE);
    const p = codec.storeBytes("m.total", new Uint8Array([1, 2, 3]), "bytes");
    const stale = codec.readBytes("m.total", p, "view");
    assert.equal(stale.byteLength, 3);
    // A grow replaces the buffer; every view over the old one detaches.
    instance.exports.memory.grow(1);
    assert.equal(stale.byteLength, 0, "the detached view reads as length 0 — never a silent wrong read");
    assert.equal(isDetached(stale), true, "the slice probe names the detachment");
    // The codec's views re-wrap over the grown memory: the object is still
    // alive and readable through a FRESH read.
    const fresh = codec.readBytes("m.total", p, "view");
    assert.deepEqual([...fresh], [1, 2, 3], "a fresh read sits over the memory current now");
    assert.equal(fresh.buffer, instance.exports.memory.buffer);
    instance.exports.rho_abi_free(p);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

describe("the copy path's unchanged behavior", () => {
  it("copy answers a fresh host-owned typed array: equal content, its own buffer, no aliasing either way", () => {
    const { codec, instance, views } = boundaryOver(SUM_SOURCE);
    const p = codec.storeBytes("m.total", new Uint8Array([7, 8, 9]), "bytes");
    const copy = codec.readBytes("m.total", p, "copy");
    const view = codec.readBytes("m.total", p, "view");
    assert.deepEqual([...copy], [7, 8, 9]);
    assert.notEqual(copy.buffer, instance.exports.memory.buffer, "the copy is host-owned memory");
    // No aliasing either way: a write through the module-side view never
    // reaches the copy, and a write through the copy never reaches the
    // module's region.
    view[0] = 100;
    assert.equal(copy[0], 7, "the copy is independent of the module's region");
    copy[1] = 200;
    assert.equal(view[1], 8, "the module's region is independent of the copy");
    instance.exports.rho_abi_free(p);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});
