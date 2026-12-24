/**
 * The import-boundary codec's value matrix, driven DIRECTLY at the runtime
 * package's surface: each wire kind's boundary values (the empty string, the
 * empty buffer, the i64 extremes through BigInt, -0, NaN, the float
 * infinities, the max safe integer, BMP and astral text, a lone surrogate's
 * replacement), and every refusal's exact shape — the span law's named
 * phrase a corrupt header meets (never the engine's bare RangeError), the
 * byte-view phrases a wrong or detached value meets. The values cross
 * through a module compiled by the real compiler; the arrays are driven
 * through a real extern call's live pointer, the borrow law's window.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { makeViews, makeImportCodec, isDetached } from "../dist/index.js";

/** Compile rho source and return { memory, exports, codec } over one instance. */
function codecOver(source, imports) {
  const out = compile(source);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  const module = new WebAssembly.Module(out.wasm);
  const instance = new WebAssembly.Instance(module, imports ?? {});
  const views = makeViews(instance.exports.memory);
  const codec = makeImportCodec({
    views,
    alloc: (len, kind) => instance.exports.rho_abi_alloc(len, kind),
    enc: new TextEncoder(),
  });
  return { instance, views, codec, memory: instance.exports.memory };
}

const RICH_SOURCE = "pub fn shout(s: string) -> string { s }";
const ARRAY_SOURCE = 'extern "env" fn probe(xs: Array[i64]) -> i32;\npub fn run() -> i32 { probe([1, 2]) }';
const F64_SOURCE = 'extern "env" fn probe(xs: Array[f64]) -> i32;\npub fn run() -> i32 { probe([0.0, 1.5, 0.0, 0.0]) }';
const F32_SOURCE = 'extern "env" fn probe(xs: Array[f32]) -> i32;\npub fn run() -> i32 { probe([0.0, 1.5]) }';
const BOOL_SOURCE = 'extern "env" fn probe(xs: Array[bool]) -> i32;\npub fn run() -> i32 { probe([true, false]) }';
const I32_SOURCE = 'extern "env" fn probe(xs: Array[i32]) -> i32;\npub fn run() -> i32 { probe([10, 20]) }';

describe("storeString: the string kinds' boundary values", () => {
  it("the empty string allocates a zero-length payload and reads back empty", () => {
    const { codec, instance, views } = codecOver(RICH_SOURCE);
    const p = codec.storeString("m.f", "");
    assert.notEqual(p, 0, "an empty string is an object, not the null pointer");
    assert.equal(views().view.getUint32(p + 12, true), 0, "the header's length is 0");
    assert.equal(codec.readString("m.f", p), "");
    instance.exports.rho_abi_free(p);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("BMP and astral text round-trip byte-exact through the header law", () => {
    const { codec, instance } = codecOver(RICH_SOURCE);
    for (const text of ["普通語", "👍 ↔ 🚀", "e\u0301clat", "\t\n\\ \" quoted '"]) {
      const p = codec.storeString("m.f", text);
      assert.equal(codec.readString("m.f", p), text, JSON.stringify(text));
      instance.exports.rho_abi_free(p);
    }
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a lone surrogate stores as its U+FFFD replacement — the non-fatal encode law", () => {
    const { codec, instance } = codecOver(RICH_SOURCE);
    const p = codec.storeString("m.f", "bad \uD800 pair");
    assert.equal(codec.readString("m.f", p), "bad \uFFFD pair");
    instance.exports.rho_abi_free(p);
  });
});

describe("storeBytes: the byte kinds' boundary values", () => {
  it("an empty buffer stores as a live zero-length object; a live zero-length ArrayBuffer is not detached", () => {
    const { codec, instance, views } = codecOver(RICH_SOURCE);
    const empty = new Uint8Array(0);
    assert.equal(isDetached(empty), false, "a fresh zero-length buffer is live");
    const p = codec.storeBytes("m.f", empty, "bytes");
    assert.notEqual(p, 0);
    const back = codec.readBytes("m.f", p, "view");
    assert.equal(back.length, 0);
    instance.exports.rho_abi_free(p);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a subarray view crosses its OWN region: offset and length are the view's, not the buffer's", () => {
    const { codec, instance, views } = codecOver(RICH_SOURCE);
    const whole = new Uint8Array([0, 0, 1, 2, 3, 0, 0]);
    const window = whole.subarray(2, 5);
    const p = codec.storeBytes("m.f", window, "bytes");
    assert.deepEqual([...codec.readBytes("m.f", p, "view")], [1, 2, 3]);
    // The same law over a DataView region: byteOffset 2, byteLength 3.
    const dv = new DataView(whole.buffer, 2, 3);
    const p2 = codec.storeBytes("m.f", dv, "bytes");
    assert.deepEqual([...codec.readBytes("m.f", p2, "view")], [1, 2, 3]);
    void views;
    instance.exports.rho_abi_free(p);
    instance.exports.rho_abi_free(p2);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("the copy mode answers a fresh buffer the host keeps: it survives the block's free and reuse", () => {
    const { codec, instance } = codecOver(RICH_SOURCE);
    const p = codec.storeBytes("m.f", new Uint8Array([7, 8, 9]), "bytes");
    // While the block is live, both modes read the same region.
    assert.deepEqual([...codec.readBytes("m.f", p, "view")], [7, 8, 9]);
    const kept = codec.readBytes("m.f", p, "copy");
    assert.ok(kept instanceof Uint8Array);
    assert.deepEqual([...kept], [7, 8, 9]);
    assert.notEqual(kept.buffer, instance.exports.memory.buffer, "the copy answers its own buffer, not a view over module memory");
    // The block frees and the memory it held is reused by later crossings;
    // the kept copy reads exactly what it answered — module memory does
    // not back it (the keepable-value law the dynamic doors and the
    // callback results ride).
    instance.exports.rho_abi_free(p);
    for (let i = 0; i < 8; i++) {
      const q = codec.storeString("m.f", "reuse pressure " + i + " — a longer payload to retenant the freed block");
      assert.notEqual(q, 0);
      codec.readString("m.f", q);
      instance.exports.rho_abi_free(q);
    }
    assert.deepEqual([...kept], [7, 8, 9], "the copy reads its own bytes after free and reuse");
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a zero-length view over a DETACHED buffer is refused as not-live, like any detached view", () => {
    const { codec } = codecOver(RICH_SOURCE);
    const detached = new Uint8Array(new ArrayBuffer(0));
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    assert.equal(isDetached(detached), true, "the slice probe names the detached zero-length buffer");
    assert.throws(() => codec.storeBytes("m.f", detached, "bytes"), /a live byte view/);
  });

  it("the refusals name the parameter and the expected phrase: not a view, wrong element type", () => {
    const { codec } = codecOver(RICH_SOURCE);
    assert.throws(() => codec.storeBytes("m.g", "no", "bytes"), (err) => {
      assert.match(err.message, /^m\.g: the result must be a byte view \(a Uint8Array, a Uint8ClampedArray or a DataView\)/);
      return true;
    });
    assert.throws(() => codec.storeBytes("m.g", new Int8Array([1]), "bytes"), /must be a byte view/);
    assert.throws(() => codec.storeBytes("m.g", new Uint16Array([1]), "array-byte"), /must be a byte view/);
    assert.throws(() => codec.storeString("m.g", 42), (err) => {
      assert.match(err.message, /^m\.g: the result must be a string \(or null to report allocation failure\)$/);
      return true;
    });
  });
});

describe("readString/readBytes: the span law's exact refusal shapes", () => {
  it("a corrupt length refuses naming the import, the span and the memory's size — never a silent truncation", () => {
    const { codec, views, memory } = codecOver(RICH_SOURCE);
    const size = memory.buffer.byteLength;
    const scratch = size - 64;
    const v = views();
    // Header fits; the length claims past the memory's end.
    v.view.setUint32(scratch + 12, 0xffffffff, true);
    assert.throws(() => codec.readString("m.f", scratch), (err) => {
      assert.equal(err.constructor, Error);
      assert.match(err.message, /^rho boundary read refused: m\.f: the borrowed string at \d+ names the span \[\d+, \d+\) past the linear memory's \d+ bytes$/);
      return true;
    });
    // The header itself past the end: the same named refusal, at the +24 span.
    assert.throws(() => codec.readString("m.f", size - 4), /rho boundary read refused: m\.f: the borrowed string/);
    // The borrowed buffer answers the same law under its own name.
    assert.throws(() => codec.readBytes("m.f", size - 4, "view"), /m\.f: the borrowed buffer/);
    v.view.setUint32(scratch + 12, 16, true);
    v.view.setUint32(scratch + 20, size - 4, true); // data pointer near the end
    assert.throws(() => codec.readBytes("m.f", scratch, "view"), /m\.f: the borrowed buffer at \d+ names the span/);
  });
});

describe("readArray: each wire kind's boundary values through the live pointer", () => {
  /** Drive one extern call; the import receives the array object's pointer and runs `body` inside the borrow window. */
  function probeArray(source, body) {
    let result;
    const { instance, views, codec } = codecOver(source, {
      env: {
        probe: (ptr) => {
          body(ptr, views, codec);
          result = ptr;
          return 0;
        },
      },
    });
    instance.exports.run();
    return { ptr: result, instance, views, codec };
  }

  it("the i64 extremes cross bit-exact through BigInt", () => {
    let seen;
    probeArray(ARRAY_SOURCE, (ptr, views, codec) => {
      const data = views().view.getUint32(ptr + 20, true);
      new BigInt64Array(views().bytes.buffer, data, 2).set([-9223372036854775808n, 9223372036854775807n]);
      seen = codec.readArray("array-i64", ptr, "copy");
    });
    assert.ok(seen instanceof BigInt64Array);
    assert.deepEqual([...seen], [-9223372036854775808n, 9223372036854775807n]);
  });

  it("f64 keeps -0, NaN and the max safe integer bit-exact; the copy is a fresh array", () => {
    let seen;
    probeArray(F64_SOURCE, (ptr, views, codec) => {
      const data = views().view.getUint32(ptr + 20, true);
      new Float64Array(views().bytes.buffer, data, 4).set([-0, NaN, 2 ** 53 - 1, Infinity]);
      seen = codec.readArray("array-f64", ptr, "copy");
    });
    assert.equal(seen.length, 4);
    assert.equal(Object.is(seen[0], -0), true, "-0 keeps its sign bit");
    assert.equal(Number.isNaN(seen[1]), true, "NaN stays NaN");
    assert.equal(seen[2], 9007199254740991, "the max safe integer survives exactly");
    assert.equal(seen[3], Infinity);
  });

  it("f32 carries NaN and its own extremes through the narrow width", () => {
    let seen;
    probeArray(F32_SOURCE, (ptr, views, codec) => {
      const data = views().view.getUint32(ptr + 20, true);
      new Float32Array(views().bytes.buffer, data, 2).set([NaN, -Infinity]);
      seen = codec.readArray("array-f32", ptr, "copy");
    });
    assert.equal(Number.isNaN(seen[0]), true);
    assert.equal(seen[1], -Infinity);
  });

  it("the bool kind reads the module's 0/1 words as booleans in both modes", () => {
    for (const mode of ["view", "copy"]) {
      let seen;
      probeArray(BOOL_SOURCE, (ptr, views, codec) => {
        const data = views().view.getUint32(ptr + 20, true);
        views().view.setUint32(data, 7, true); // any non-zero word is true
        views().view.setUint32(data + 4, 0, true);
        seen = codec.readArray("array-bool", ptr, mode);
      });
      assert.deepEqual(seen, [true, false]);
    }
  });

  it("the i32 kind's edge values (-2147483648, 2147483647) cross in view mode over the module's own slots", () => {
    let seen;
    let elems;
    probeArray(I32_SOURCE, (ptr, views, codec) => {
      const data = views().view.getUint32(ptr + 20, true);
      new Int32Array(views().bytes.buffer, data, 2).set([-2147483648, 2147483647]);
      seen = codec.readArray("array-i32", ptr, "view");
      // The borrow law: the view's slots recycle once the call returns, so
      // the values are read DURING the call.
      elems = Array.from(seen);
    });
    assert.ok(seen instanceof Int32Array);
    assert.deepEqual(elems, [-2147483648, 2147483647]);
  });

  it("an unknown kind is refused by name naming the kind", () => {
    const { codec } = codecOver(RICH_SOURCE);
    assert.throws(
      () => codec.readArray("array-string", 0, "view"),
      /array-string: the section names no typed-array kind this codec maps/,
    );
  });
});

describe("readArray: the span law on a hostile header (the named refusal, never the engine's bare RangeError)", () => {
  /** Hand-write an array header into scratch memory at the memory's end and read it. */
  function readCorrupt(source, kind, mode, write) {
    const { codec, views, memory } = codecOver(source, { env: { probe: () => 0 } });
    const size = memory.buffer.byteLength;
    const scratch = size - 64;
    const v = views();
    write(v, scratch);
    return { err: (() => {
      try {
        codec.readArray(kind, scratch, mode);
        return null;
      } catch (e) {
        return e;
      }
    })(), size };
  }

  it("a huge claimed length refuses with the boundary's phrase, not 'Invalid typed array length'", () => {
    const { err } = readCorrupt(I32_SOURCE, "array-i32", "copy", (v, scratch) => {
      v.view.setUint32(scratch + 12, 0xffffffff, true);
      v.view.setUint32(scratch + 20, scratch, true);
    });
    assert.ok(err !== null, "the read refuses");
    assert.equal(err.constructor, Error, "the refusal is the boundary's own Error, never a RangeError");
    assert.match(
      err.message,
      /^rho boundary read refused: the borrowed array-i32 array at \d+ names the span \[\d+, \d+\) past the linear memory's \d+ bytes$/,
    );
  });

  it("the bool path refuses by name too — its DataView reads are span-checked before the first word", () => {
    const { err } = readCorrupt(BOOL_SOURCE, "array-bool", "copy", (v, scratch) => {
      v.view.setUint32(scratch + 12, 0xffffffff, true);
      v.view.setUint32(scratch + 20, scratch, true);
    });
    assert.ok(err !== null);
    assert.equal(err.constructor, Error);
    assert.match(err.message, /the borrowed array-bool array at \d+ names the span/);
  });

  it("a data pointer past the end refuses; an exact-fit header reads", () => {
    const { err } = readCorrupt(I32_SOURCE, "array-i32", "copy", (v, scratch) => {
      v.view.setUint32(scratch + 12, 4, true);
      v.view.setUint32(scratch + 20, v.size - 2, true); // 4 bytes claimed, 2 remain
    });
    assert.match(err.message, /names the span \[\d+, \d+\) past the linear memory's/);
    // An exact fit reads through: header at size-32, data at size-8 (one i32).
    const { codec, views, memory } = codecOver(I32_SOURCE, { env: { probe: () => 0 } });
    const s2 = memory.buffer.byteLength;
    const head = s2 - 40;
    const v2 = views();
    v2.view.setUint32(head + 12, 1, true);
    v2.view.setUint32(head + 20, s2 - 8, true);
    const arr = codec.readArray("array-i32", head, "copy");
    assert.equal(arr.length, 1);
    assert.equal(arr[0], 0, "the untouched slot reads as zero");
  });
});
