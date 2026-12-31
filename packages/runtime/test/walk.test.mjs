/**
 * The composite walk's own matrix, driven DIRECTLY at the runtime package's
 * surface: the round-trip law per kind over a real compiled module's memory
 * (build, read, one free of the root, `__rho_live_objects()` back to 0),
 * the variant-tag laws a corrupt read meets, the cycle shapes (a
 * self-referencing value is finite under a descriptor; the handle face
 * terminates the recursion), the prototype shapes a composite parameter
 * carries (an own `__proto__`, a borrowed field, a throwing getter, a
 * Proxy), the leak law on both sides (the deep copy out, the validated
 * build in, no view either way), the view-refresh law across a growth, and
 * the tables the trio reads (the leaf phrases, the element checks, the
 * array rows, the byte-view helpers). The composite descriptors here are
 * the literals the real generated glue emits for the fixture — the same
 * tags and offsets the module's own disposal walk reads — so the free-once
 * law is pinned against the module's own records, not a private spelling.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import {
  makeCompositeWalk,
  makeViews,
  LEAF_EXPECTED,
  BYTE_VIEW_EXPECTED,
  BYTE_VIEW_LIVE,
  isByteView,
  byteViewBufferIsDetached,
  bytesOfView,
  byteViewBytes,
  byteViewLength,
  ARRAY_INFO,
  ELEM_CHECK,
  descPhrase,
  checkSpan,
  MAX_BYTES,
} from "../dist/index.js";

// ---------------------------------------------------------------------------
// The fixtures: one rich module compiled by the real compiler; the
// descriptors are the literals the generated glue emits for it (read off a
// `rho build --web` glue — the module's own tags and offsets, so its
// disposal walk follows what the runtime's walk builds).
// ---------------------------------------------------------------------------

const RICH_SOURCE = [
  "pub struct Pair { x: i32, name: string }",
  "pub struct Bundle { names: Array[string], pairs: Array[Pair], nums: Array[i32], flags: Array[bool], bytes: Bytes }",
  "pub enum Shape { Corner(i32, string), Bare }",
  "pub fn make(x: i32, name: string) -> Pair { Pair { x, name } }",
  "pub fn useit(b: Bundle) -> i32 { b.nums.len() }",
  "pub fn label(s: Shape) -> i32 { 0 }",
  "pub fn tally(m: Map[string, i32]) -> i32 { m.len() }",
  "pub fn uniq(s: Set[i32]) -> i32 { s.len() }",
  "pub fn pairOf(t: (i32, string)) -> i32 { t.0 }",
  "",
].join("\n");

const PAIR = {
  k: "struct", n: "Pair", s: 24, t: 16,
  x: "a Pair object with exactly the fields x, name",
  f: [["x", 12, { k: "i32" }], ["name", 16, { k: "string" }]],
};
const BUNDLE = {
  k: "struct", n: "Bundle", s: 32, t: 17,
  x: "a Bundle object with exactly the fields names, pairs, nums, flags, bytes",
  f: [
    ["names", 12, { k: "array-string", x: "a string[] (an array of strings)" }],
    ["pairs", 16, { k: "array-ref", x: "an array whose elements are each a Pair object", e: PAIR }],
    ["nums", 20, { k: "array-i32" }],
    ["flags", 24, { k: "array-bool" }],
    ["bytes", 28, { k: "bytes" }],
  ],
};
const SHAPE = {
  k: "enum", n: "Shape", s: 24, t: 18,
  x: 'a Shape value — a variant name string ("Bare"), or a tagged object { tag: "name", f0, ... } (Corner)',
  v: [["Corner", [[12, { k: "i32" }], [16, { k: "string" }]]], ["Bare", []]],
};
const MAP_DESC = { k: "map", t: 5, x: "a Map whose keys are each a string and whose values are each an i32", kt: { k: "string" }, vt: { k: "i32" } };
const SET_DESC = { k: "set", t: 8, x: "a Set whose elements are each an i32", e: { k: "i32" } };
const TUPLE = {
  k: "tuple", n: "(i32, string)", s: 24, t: 20,
  x: 'a (i32, string) tuple as a fixed-length array [element 0 = "0", element 1 = "1"]',
  e: [[12, { k: "i32" }], [16, { k: "string" }]],
};

/** One walk bound to a fresh instance of the rich fixture, doors wired. */
function richWalk() {
  const out = compile(RICH_SOURCE);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(out.wasm), {});
  const views = makeViews(instance.exports.memory);
  const walk = makeCompositeWalk({
    views,
    alloc: (len, kind) => instance.exports.rho_abi_alloc(len, kind),
    allocObj: (size, tag) => instance.exports.rho_abi_alloc_obj(size, tag),
    free: (ptr) => instance.exports.rho_abi_free(ptr),
    enc: new TextEncoder(),
    error: class FixtureErr extends Error {},
    fail: (fn, param, expected) => {
      throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
    },
    tableNew: (tag, wide) => instance.exports.rho_abi_table_new(tag, wide),
    tableInsert: (obj, klo, khi, vlo, vhi, kmode) => instance.exports.rho_abi_table_insert(obj, klo, khi, vlo, vhi, kmode),
  });
  const live = () => instance.exports.__rho_live_objects();
  const freeRoot = (ptr) => instance.exports.rho_abi_free(ptr);
  return { instance, views, walk, live, freeRoot };
}

/** The fixture Err carrier every fake walk shares — one class, so `instanceof` holds. */
class FixtureErr extends Error {
  constructor(payload) {
    super("the fixture's Err carrier");
    this.payload = payload;
  }
}

/** A check-only walk over a tiny fake memory (a wrong value refuses before anything allocates). */
function fakeWalk(memoryBytes = 256) {
  const memory = new ArrayBuffer(memoryBytes);
  return makeCompositeWalk({
    views: () => ({ view: new DataView(memory), bytes: new Uint8Array(memory), size: memoryBytes }),
    alloc: () => 64,
    allocObj: () => 128,
    free: () => {},
    enc: new TextEncoder(),
    error: FixtureErr,
    fail: (fn, param, expected) => {
      throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
    },
  });
}

/** A walk over any hand-built fake memory (the read-path rows spell their own bytes). */
function walkOver(memory) {
  return makeCompositeWalk({
    views: () => ({ view: new DataView(memory), bytes: new Uint8Array(memory), size: memory.byteLength }),
    alloc: () => 64,
    allocObj: () => 128,
    free: () => {},
    enc: new TextEncoder(),
    error: FixtureErr,
    fail: (fn, param, expected) => {
      throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
    },
  });
}

describe("the round-trip law per kind over real module memory", () => {
  it("a struct with a scalar and a string builds, reads back deep-equal, and one free of the root ends leak-free", () => {
    const { walk, live, freeRoot } = richWalk();
    const p = walk.build(PAIR, { x: -7, name: "héllo → 👍" });
    assert.notEqual(p, 0);
    assert.deepEqual(walk.readObj(PAIR, p), { x: -7, name: "héllo → 👍" });
    freeRoot(p);
    assert.equal(live(), 0, "one free of the root frees the whole tree");
  });

  it("an enum round-trips both spellings: the tagged payload object and the bare variant-name string", () => {
    const { walk, live, freeRoot } = richWalk();
    const tagged = walk.build(SHAPE, { tag: "Corner", f0: 3, f1: "three" });
    assert.deepEqual(walk.readObj(SHAPE, tagged), { tag: "Corner", f0: 3, f1: "three" });
    freeRoot(tagged);
    const bare = walk.build(SHAPE, "Bare");
    assert.equal(walk.readObj(SHAPE, bare), "Bare");
    freeRoot(bare);
    assert.equal(live(), 0);
  });

  it("a tuple builds positionally and reads back the fixed-length array", () => {
    const { walk, live, freeRoot } = richWalk();
    const p = walk.build(TUPLE, [5, "five"]);
    assert.deepEqual(walk.readObj(TUPLE, p), [5, "five"]);
    freeRoot(p);
    assert.equal(live(), 0);
  });

  it("the collection bundle round-trips: string arrays, struct arrays, typed arrays, bool arrays, Bytes", () => {
    const { walk, live, freeRoot } = richWalk();
    const value = {
      names: ["普通", "👍 emoji", "third"],
      pairs: [{ x: -1, name: "a" }, { x: 2, name: "bee" }],
      nums: [-2147483648, 2147483647, 0],
      flags: [true, false, true],
      bytes: new Uint8Array([1, 2, 3, 250, 251]),
    };
    const p = walk.build(BUNDLE, value);
    const back = walk.readObj(BUNDLE, p);
    assert.deepEqual(back.names, value.names, "the string array decodes element by element");
    assert.deepEqual(back.pairs, value.pairs, "the composite array reads recursively");
    assert.ok(back.nums instanceof Int32Array, "the i32 array answers the exact class, copied out");
    assert.deepEqual([...back.nums], value.nums);
    assert.deepEqual(back.flags, value.flags, "the bool array answers the plain boolean[]");
    assert.ok(back.bytes instanceof Uint8Array);
    assert.deepEqual([...back.bytes], [...value.bytes]);
    freeRoot(p);
    assert.equal(live(), 0, "one free walks the arrays, the strings, the composite shells");
  });

  it("a Map with BMP and astral keys and a Set of edge i32s cross through the module's own table doors", () => {
    const { walk, live, freeRoot } = richWalk();
    const map = new Map([["普通", 1], ["👍", 2], ["three", -3]]);
    const mp = walk.build(MAP_DESC, map);
    const mapBack = walk.readObj(MAP_DESC, mp);
    assert.equal(mapBack.size, 3, "every entry crossed (the slot order is the module's hash law, not the JS order)");
    for (const [k, v] of map) assert.equal(mapBack.get(k), v, `key ${JSON.stringify(k)}`);
    freeRoot(mp);
    const set = new Set([-2147483648, 0, 2147483647]);
    const sp = walk.build(SET_DESC, set);
    const setBack = walk.readObj(SET_DESC, sp);
    assert.equal(setBack.size, 3);
    for (const v of set) assert.ok(setBack.has(v));
    freeRoot(sp);
    assert.equal(live(), 0, "one free of the table root releases its keys and entries");
  });

  it("the scalar array kinds round-trip inside a struct field: i64 bigints, chars past the BMP, f64 specials", () => {
    const { walk, live, freeRoot } = richWalk();
    const desc = {
      k: "struct", n: "Arr", s: 44, t: 19,
      x: "an Arr object",
      f: [
        ["wide", 12, { k: "array-i64" }],
        ["chars", 16, { k: "array-char" }],
        ["floats", 20, { k: "array-f64" }],
        ["narrow", 24, { k: "array-f32" }],
      ],
    };
    const value = {
      wide: [-9223372036854775808n, 9223372036854775807n, 42],
      chars: [0, 65, 0x10ffff, 0x1f44d],
      floats: [-0, NaN, Infinity, 9007199254740992],
      narrow: [1.5, -2.5],
    };
    const p = walk.build(desc, value);
    const back = walk.readObj(desc, p);
    assert.ok(back.wide instanceof BigInt64Array);
    assert.deepEqual([...back.wide], [-9223372036854775808n, 9223372036854775807n, 42n], "plain-array numbers cross as bigints");
    assert.deepEqual([...back.chars], value.chars, "chars past the BMP ride the u32 slots");
    assert.ok(back.floats instanceof Float64Array);
    assert.equal(Object.is(back.floats[0], -0), true);
    assert.equal(Number.isNaN(back.floats[1]), true);
    assert.equal(back.floats[2], Infinity);
    assert.equal(back.floats[3], 9007199254740992);
    assert.equal(back.narrow[0], 1.5);
    // The Arr descriptor's tags are invented for this self-consistent
    // round-trip (the module's own t:19 now belongs to the struct-array
    // lever's minted unboxed Array[Pair] shape — the tuple's synthesis
    // moved to t:20 when that tag began claiming a slot in this fixture's
    // tag order), so the free-once law is NOT pinned here — the instance's
    // memory drops with it; the rows with real literals carry that pin.
    void p;
    void freeRoot;
    void live;
  });
});

describe("the variant-tag laws a read enforces", () => {
  it("an enum variant tag outside the declared set refuses naming the tag — never silently misreads", () => {
    const { walk, views, live, freeRoot } = richWalk();
    const p = walk.build(SHAPE, "Bare");
    views().view.setUint32(p + 8, 18 | (7 << 16), true); // the tag word: variant 7
    assert.throws(() => walk.readObj(SHAPE, p), /rho enum Shape: variant tag 7 is outside the declared set/);
    // The module's own disposal refuses an out-of-range tag the same way,
    // so restore the true tag word before the one free (the corruption is
    // this test's, not the build's).
    views().view.setUint32(p + 8, 18 | (1 << 16), true);
    freeRoot(p);
    assert.equal(live(), 0);
  });

  it("an Option high half that is neither Some (0) nor None (1) refuses naming the law", () => {
    const { walk, views, live, freeRoot } = richWalk();
    const opt = { k: "option", n: "Option", s: 16, t: 18, x: "an i32 or null", o: 12, in: { k: "i32" } };
    const p = walk.build(opt, null);
    assert.equal(walk.readObj(opt, p), null);
    views().view.setUint32(p + 8, 18 | (5 << 16), true);
    assert.throws(() => walk.readObj(opt, p), /rho Option: variant tag 5 is outside the declared set \(0 Some, 1 None\)/);
    views().view.setUint32(p + 8, 18 | (1 << 16), true); // restore None: legal for the module's disposal
    freeRoot(p);
    assert.equal(live(), 0);
    // Some reads through the inner kind.
    const p2 = walk.build(opt, 42);
    assert.equal(walk.readObj(opt, p2), 42);
    freeRoot(p2);
    assert.equal(live(), 0);
  });
});

describe("the leak law on both sides", () => {
  it("OUT is a deep copy: mutating the read-back values never touches module memory", () => {
    const { walk, views, live, freeRoot } = richWalk();
    const p = walk.build(BUNDLE, {
      names: ["keep"],
      pairs: [{ x: 1, name: "a" }],
      nums: [1, 2],
      flags: [true],
      bytes: new Uint8Array([9, 8, 7]),
    });
    const back = walk.readObj(BUNDLE, p);
    assert.notEqual(back.bytes.buffer, views().bytes.buffer, "no view crosses out: the copy carries its own buffer");
    back.bytes[0] = 99;
    back.names[0] = "mutated";
    back.pairs[0].x = -99;
    back.nums[0] = -99;
    const again = walk.readObj(BUNDLE, p);
    assert.deepEqual([...again.bytes], [9, 8, 7]);
    assert.deepEqual(again.names, ["keep"]);
    assert.deepEqual(again.pairs, [{ x: 1, name: "a" }]);
    assert.deepEqual([...again.nums], [1, 2]);
    freeRoot(p);
    assert.equal(live(), 0);
  });

  it("IN is a validated build: mutating the input object after build never touches module memory", () => {
    const { walk, live, freeRoot } = richWalk();
    const input = { x: 42, name: "keep" };
    const p = walk.build(PAIR, input);
    input.x = -1;
    input.name = "mutated";
    assert.deepEqual(walk.readObj(PAIR, p), { x: 42, name: "keep" });
    const list = ["one", "two"];
    const namesDesc = { k: "struct", n: "B", s: 20, t: 17, x: "a B object", f: [["names", 12, { k: "array-string" }]] };
    const p2 = walk.build(namesDesc, { names: list });
    list[0] = "MUTATED";
    list.length = 1;
    assert.deepEqual(walk.readObj(namesDesc, p2).names, ["one", "two"], "the elements were built element by element, not aliased");
    freeRoot(p);
    freeRoot(p2);
    assert.equal(live(), 0);
  });

  it("a nested build refreshes the view exactly once per allocation — and survives a growth mid-build", () => {
    const out = compile(RICH_SOURCE);
    assert.equal(out.ok, true);
    const instance = new WebAssembly.Instance(new WebAssembly.Module(out.wasm), {});
    const views = makeViews(instance.exports.memory);
    let grew = false;
    let allocs = 0;
    const walk = makeCompositeWalk({
      views,
      alloc: (len, kind) => {
        const p = instance.exports.rho_abi_alloc(len, kind);
        allocs += 1;
        if (!grew) {
          grew = true;
          instance.exports.memory.grow(1); // the growth that detaches the pair the walk held
        }
        return p;
      },
      allocObj: (size, tag) => instance.exports.rho_abi_alloc_obj(size, tag),
      free: (ptr) => instance.exports.rho_abi_free(ptr),
      enc: new TextEncoder(),
      error: FixtureErr,
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
    });
    // Two strings, one shell: the first string's allocation grows the
    // memory under the walk. A stale pair would make the second write land
    // in a detached buffer (throwing) or nowhere (silently wrong bytes).
    const p = walk.build(PAIR, { x: 5, name: "survives the growth" });
    assert.equal(grew, true, "the fixture did grow mid-build");
    assert.equal(allocs, 1, "one rho_abi_alloc (the string); the shell rides allocObj");
    assert.deepEqual(walk.readObj(PAIR, p), { x: 5, name: "survives the growth" });
    instance.exports.rho_abi_free(p);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    // The public setter refreshes at its entry too (the host may have grown
    // the memory between calls).
    const p2 = walk.build(PAIR, { x: 1, name: "a" });
    instance.exports.memory.grow(1);
    walk.setSlot(p2, 12, { k: "i32" }, 99);
    assert.deepEqual(walk.readObj(PAIR, p2), { x: 99, name: "a" });
    instance.exports.rho_abi_free(p2);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

describe("the prototype shapes a composite parameter carries", () => {
  it("an own __proto__ property is the excess-key refusal, named at its path", () => {
    const { check } = fakeWalk();
    const hostile = JSON.parse('{"x": 1, "name": "a", "__proto__": {"polluted": true}}');
    assert.throws(
      () => check("f", "p", PAIR, hostile, ""),
      /f: parameter 'p\.__proto__' must be an unused-property-free/,
    );
  });

  it("a field borrowed from the prototype chain satisfies the presence walk and its chain value crosses", () => {
    const { check } = fakeWalk();
    const borrowed = Object.create({ x: 5, name: "borrowed" });
    check("f", "p", PAIR, borrowed, ""); // the presence walk consults the chain (`in`); nothing refuses
    assert.equal(borrowed.x, 5, "the chain's value is what the build would read");
  });

  it("a getter that throws propagates its own words — never a silent wrong value", () => {
    const { check } = fakeWalk();
    const hostile = { x: 1 };
    Object.defineProperty(hostile, "name", {
      enumerable: true,
      get() {
        throw new TypeError("getter exploded");
      },
    });
    assert.throws(() => check("f", "p", PAIR, hostile, ""), /getter exploded/);
  });

  it("a plain Proxy round-trips like the object it fronts", () => {
    const { walk, live, freeRoot } = richWalk();
    const value = new Proxy({ x: 3, name: "via-proxy" }, {});
    const p = walk.build(PAIR, value);
    assert.deepEqual(walk.readObj(PAIR, p), { x: 3, name: "via-proxy" });
    freeRoot(p);
    assert.equal(live(), 0);
  });

  it("a Proxy get trap that throws propagates the trap's own error", () => {
    const { check } = fakeWalk();
    const hostile = new Proxy({ x: 3, name: "t" }, {
      get(target, key) {
        if (key === "x") throw new TypeError("trap exploded");
        return target[key];
      },
    });
    assert.throws(() => check("f", "p", PAIR, hostile, ""), /trap exploded/);
  });
});

describe("the cycle shapes: descriptor-terminated, handle-terminated", () => {
  it("a self-referencing VALUE is finite under a descriptor: the unknown own key refuses, nothing recurses", () => {
    const { check } = fakeWalk();
    const cyc = { x: 1, name: "cyc" };
    cyc.self = cyc;
    assert.throws(() => check("f", "p", PAIR, cyc, ""), /'p\.self' must be an unused-property-free/);
  });

  const HANDLE = { k: "handle", n: "Decoder", x: "a live Decoder handle (an instance of the Decoder class)" };

  /** A walk with a fake handle registry (the glue's face, in miniature). */
  function handleWalk(overrides = {}) {
    class Decoder {
      constructor(ptr) {
        this.ptr = ptr;
      }
    }
    const accepted = [];
    const registry = new Map([
      [
        "Decoder",
        {
          accept(fn, param, v) {
            if (!(v instanceof Decoder)) {
              throw new TypeError(`${fn}: parameter '${param}' must be a live Decoder handle (an instance of the Decoder class)`);
            }
            accepted.push(v);
            return v.ptr;
          },
          wrap(ptr) {
            return new Decoder(ptr);
          },
        },
      ],
    ]);
    const memory = new ArrayBuffer(256);
    const walk = makeCompositeWalk({
      views: () => ({ view: new DataView(memory), bytes: new Uint8Array(memory), size: 256 }),
      alloc: () => 64,
      allocObj: () => 128,
      free: () => {},
      enc: new TextEncoder(),
      error: FixtureErr,
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
      handleAccept: (name, v, fn, param) => registry.get(name).accept(fn, param, v),
      handleWrap: (name, ptr) => registry.get(name).wrap(ptr),
      ...overrides,
    });
    return { walk, Decoder, accepted, memory };
  }

  it("a handle check answers the registry's pointer; a wrong class refuses with the registry's own words", () => {
    const { walk, Decoder } = handleWalk();
    walk.check("f", "h", HANDLE, new Decoder(1), ""); // the exact class passes
    assert.throws(() => walk.check("f", "h", HANDLE, { ptr: 1 }, ""), /must be a live Decoder handle/);
    assert.throws(() => walk.check("f", "h", HANDLE, null, ""), /must be a live Decoder handle/);
  });

  it("a handle build allocates nothing — the instance's own pointer crosses", () => {
    const { walk, Decoder, accepted } = handleWalk();
    const inst = new Decoder(4242);
    const ptr = walk.build(HANDLE, inst);
    assert.equal(ptr, 4242);
    assert.equal(accepted.length, 1, "the accept ran once (the build trusts its check)");
    void Decoder;
  });

  it("a handle read wraps live through the registry, and a missing half refuses by name", () => {
    const { walk } = handleWalk();
    const wrapped = walk.readObj(HANDLE, 77);
    assert.equal(wrapped.ptr, 77, "the registry's wrap answered");
    const bare = handleWalk({ handleWrap: undefined });
    assert.throws(() => bare.walk.readObj(HANDLE, 77), /a handle crossing met a glue with no handle registry/);
    const bareBuild = handleWalk({ handleAccept: undefined });
    assert.throws(() => bareBuild.walk.check("f", "h", HANDLE, {}, ""), /must be a live Decoder handle/);
    assert.throws(() => bareBuild.walk.build(HANDLE, {}), /a handle crossing met a glue with no handle registry/);
  });

  it("a self-referencing instance terminates at the handle face: the accept never recurses into the value", () => {
    const { walk, Decoder } = handleWalk();
    const inst = new Decoder(555);
    inst.me = inst; // the cycle
    inst.deep = { back: inst };
    walk.check("f", "h", HANDLE, inst, ""); // terminates: the handle branch validates the class, never walks the value
    walk.build(HANDLE, inst);
    // The same shape under a struct FIELD: the walk visits the field once
    // and stops at the face; the read wraps the returned pointer.
    const holder = { k: "struct", n: "H", s: 16, t: 30, x: "an H object", f: [["d", 12, HANDLE]] };
    const plain = new Decoder(556);
    walk.check("f", "p", holder, { d: plain }, "");
    const ptr = walk.build(holder, { d: plain });
    const out = walk.readObj(holder, ptr);
    assert.ok(out.d instanceof Decoder);
    assert.equal(out.d.ptr, 556, "the wrap joined the returned pointer back");
  });
});

describe("the check rows per kind (a wrong value refuses before anything allocates)", () => {
  it("enum: unknown names, payload variants by string, missing and excess payload keys", () => {
    const { check } = fakeWalk();
    check("f", "p", SHAPE, "Bare", "");
    check("f", "p", SHAPE, { tag: "Corner", f0: 1, f1: "one" }, "");
    assert.throws(() => check("f", "p", SHAPE, "Corner", ""), /must be a Shape value/);
    assert.throws(() => check("f", "p", SHAPE, "Nope", ""), /must be a Shape value/);
    assert.throws(() => check("f", "p", SHAPE, { tag: "Nope" }, ""), /must be a Shape value/);
    // A shortfall (tag + f0 but no f1) fails the own-count law naming the
    // variant — the counts must agree before any per-key walk runs.
    assert.throws(() => check("f", "p", SHAPE, { tag: "Corner", f0: 1 }, ""), /\(variant Corner\)$/);
    assert.throws(() => check("f", "p", SHAPE, { tag: "Corner", f0: 1, f1: "one", extra: 2 }, ""), /\(variant Corner\)$/);
    assert.throws(() => check("f", "p", SHAPE, { tag: "Corner", f0: "not an i32", f1: "one" }, ""), /p\.Corner\.f0/);
    // A payload-less variant takes the string form only — the tag-form
    // refusal fires before the count law, so it carries no variant suffix.
    assert.throws(() => check("f", "p", SHAPE, { tag: "Bare", f0: 1 }, ""), /\(Corner\)$/);
  });

  it("option and result: null crosses as None, the Err carrier validates the err arm, Ok the ok arm", () => {
    const { check } = fakeWalk();
    const opt = { k: "option", n: "Option", s: 16, t: 18, x: "an i32 or null", o: 12, in: { k: "i32" } };
    check("f", "p", opt, null, "");
    check("f", "p", opt, 7, "");
    assert.throws(() => check("f", "p", opt, "not an i32", ""), /'p' must be an i32/);
    const res = { k: "result", n: "Result", s: 24, t: 31, x: "an Ok payload or an Err", oko: 12, ero: 16, ok: { k: "i32" }, err: { k: "string" } };
    check("f", "p", res, 1, "");
    check("f", "p", res, new FixtureErr("bad"), "");
    assert.throws(() => check("f", "p", res, 2.5, ""), /'p \(Ok\)' must be an i32/);
    assert.throws(() => check("f", "p", res, new FixtureErr(3.5), ""), /'p \(Err\)' must be a string/);
    assert.throws(() => check("f", "p", res, "neither", ""), /'p \(Ok\)' must be an i32/, "a non-instance value walks the Ok arm");
  });

  it("tuple: the fixed length and the per-element laws at their paths", () => {
    const { check } = fakeWalk();
    check("f", "p", TUPLE, [1, "one"], "");
    assert.throws(() => check("f", "p", TUPLE, "nope", ""), /must be a \(i32, string\) tuple/);
    assert.throws(() => check("f", "p", TUPLE, [1], ""), /must be a \(i32, string\) tuple/);
    assert.throws(() => check("f", "p", TUPLE, [1, "one", 3], ""), /must be a \(i32, string\) tuple/);
    assert.throws(() => check("f", "p", TUPLE, [1, 2], ""), /'p\.1' must be a string/);
    assert.throws(() => check("f", "p", TUPLE, [2 ** 31, "one"], ""), /'p\.0' must be an i32/);
  });

  it("map and set: the exact classes, elements named at their entry positions", () => {
    const { check } = fakeWalk();
    check("f", "p", MAP_DESC, new Map([["a", 1]]), "");
    assert.throws(() => check("f", "p", MAP_DESC, new Map([[1, 1]]), ""), /'p#0\.key' must be a string/);
    assert.throws(() => check("f", "p", MAP_DESC, new Map([["a", "no"]]), ""), /'p#0' must be an i32/);
    assert.throws(() => check("f", "p", MAP_DESC, { a: 1 }, ""), /must be a Map whose keys are each a string/);
    check("f", "p", SET_DESC, new Set([1, 2]), "");
    assert.throws(() => check("f", "p", SET_DESC, new Map([[1, 2]]), ""), /must be a Set whose elements are each an i32/);
    assert.throws(() => check("f", "p", SET_DESC, new Set([2 ** 31]), ""), /'p#0' must be an i32/);
    assert.throws(() => check("f", "p", SET_DESC, [1, 2], ""), /must be a Set whose elements are each an i32/);
  });

  it("the scalar leaves and the scalar arrays: the edges each law names", () => {
    const { check } = fakeWalk();
    // i64: bigint extremes, safe numbers, the unsafe gap.
    const i64 = { k: "i64" };
    check("f", "p", i64, -9223372036854775808n, "");
    check("f", "p", i64, 9223372036854775807n, "");
    check("f", "p", i64, 2 ** 53 - 1, "");
    assert.throws(() => check("f", "p", i64, -9223372036854775809n, ""), /'p' must be an i64/);
    assert.throws(() => check("f", "p", i64, 2 ** 53, ""), /'p' must be an i64/, "past MAX_SAFE_INTEGER");
    assert.throws(() => check("f", "p", i64, 1.5, ""), /'p' must be an i64/);
    // char: the scalar-value range, surrogates refused.
    const char = { k: "char" };
    check("f", "p", char, 0, "");
    check("f", "p", char, 0x10ffff, "");
    assert.throws(() => check("f", "p", char, 0xd800, ""), /'p' must be a char/);
    assert.throws(() => check("f", "p", char, 0x110000, ""), /'p' must be a char/);
    // byte, bool, f64.
    check("f", "p", { k: "byte" }, 255, "");
    assert.throws(() => check("f", "p", { k: "byte" }, 256, ""), /'p' must be a byte/);
    assert.throws(() => check("f", "p", { k: "bool" }, 1, ""), /'p' must be a boolean/);
    check("f", "p", { k: "f64" }, NaN, "");
    check("f", "p", { k: "f64" }, -0, "");
    assert.throws(() => check("f", "p", { k: "f64" }, "1", ""), /'p' must be a number/);
    // The scalar arrays: the exact typed class, or a plain array walked per element.
    check("f", "p", { k: "array-i32" }, new Int32Array([1, 2]), "");
    check("f", "p", { k: "array-i32" }, [-2147483648, 2147483647], "");
    assert.throws(() => check("f", "p", { k: "array-i32" }, new BigInt64Array([1n]), ""), /'p' must be an Int32Array or a number\[\]/);
    assert.throws(() => check("f", "p", { k: "array-i32" }, [0, 2 ** 31], ""), /'p\[1\]' must be an i32/);
    check("f", "p", { k: "array-i64" }, [1, 2 ** 53 - 1], "");
    assert.throws(() => check("f", "p", { k: "array-i64" }, [2 ** 53 + 2], ""), /'p\[0\]' must be an i64/);
    check("f", "p", { k: "array-bool" }, [true, false], "");
    assert.throws(() => check("f", "p", { k: "array-bool" }, [1], ""), /'p\[0\]' must be a boolean/);
    check("f", "p", { k: "array-char" }, [0x1f44d], "");
    assert.throws(() => check("f", "p", { k: "array-char" }, [0xd800], ""), /'p\[0\]' must be a char/);
    assert.throws(() => check("f", "p", { k: "array-i32" }, "nope", ""), /'p' must be an Int32Array or a number\[\]/);
  });

  it("a string-array element is named at its index; array-packed crosses out only", () => {
    const { check } = fakeWalk();
    const names = { k: "array-string", x: "a string[] (an array of strings)" };
    check("f", "p", names, ["a", "b"], "");
    assert.throws(() => check("f", "p", names, ["a", 3], ""), /'p\[1\]' must be a string/);
    assert.throws(() => check("f", "p", names, "nope", ""), /'p' must be a string\[\]/);
    const packed = { k: "array-packed", s: 3, x: "a Uint8Array of len * 3 bytes" };
    assert.throws(() => check("f", "p", packed, new Uint8Array(3), ""), /a parameter takes Bytes or the scalar arrays/);
    assert.throws(() => fakeWalk().build(packed, new Uint8Array(3)), /array-packed crosses out only/);
  });

  it("a Result never reads out of a nested slot: refused, not misread", () => {
    const walk = fakeWalk();
    assert.throws(
      () => walk.readObj({ k: "result", s: 24, t: 31, oko: 12, ero: 16, ok: { k: "i32" }, err: { k: "i32" } }, 4),
      /rho Result crosses only as an export's result/,
    );
  });
});

describe("the walk's depth: one hundred nested finite shapes over real module memory", () => {
  it("a 100-deep struct chain checks, builds and reads", () => {
    // The export closure refuses a RECURSIVE type (E0305 — the section
    // spells every shape inline), so the depth shape here is 100 distinct
    // finite structs, each holding an Option over the previous: the deepest
    // shape a real section can carry, generated.
    const types = ["pub struct S0 { v: i32 }"];
    for (let i = 1; i < 100; i++) types.push(`pub struct S${i} { v: i32, rest: Option[S${i - 1}] }`);
    types.push("pub fn deep(n: S99) -> i32 { n.v }");
    const out = compile(types.join("\n"));
    assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
    const instance = new WebAssembly.Instance(new WebAssembly.Module(out.wasm), {});
    const views = makeViews(instance.exports.memory);
    const walk = makeCompositeWalk({
      views,
      alloc: (len, kind) => instance.exports.rho_abi_alloc(len, kind),
      allocObj: (size, tag) => instance.exports.rho_abi_alloc_obj(size, tag),
      free: (ptr) => instance.exports.rho_abi_free(ptr),
      enc: new TextEncoder(),
      error: FixtureErr,
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
    });
    // The descriptors: self-consistent spellings (the walk is
    // descriptor-driven — build and read honor whatever layout the
    // descriptor names; the tags here never reach the module's disposal,
    // so the row pins the round-trip and drops the instance's memory with
    // it instead of pinning a free-once count against invented tags).
    const depth = 100;
    const makeDesc = (i) => {
      if (i === 0) return { k: "struct", n: "S0", s: 16, t: 100, x: "an S0 object", f: [["v", 12, { k: "i32" }]] };
      return {
        k: "struct", n: `S${i}`, s: 24, t: 100 + i, x: `an S${i} object`,
        f: [
          ["v", 12, { k: "i32" }],
          ["rest", 16, { k: "option", n: "Option", s: 16, t: 2, x: `an S${i - 1} object or null`, o: 12, in: makeDesc(i - 1) }],
        ],
      };
    };
    let value = { v: 0 };
    for (let i = 1; i < depth; i++) value = { v: i, rest: value };
    const desc = makeDesc(depth - 1);
    walk.check("f", "n", desc, value, "");
    const p = walk.build(desc, value);
    let hop = walk.readObj(desc, p);
    let count = 0;
    let leafSeen;
    while (hop) {
      assert.equal(hop.v, depth - 1 - count, "the chain's values read back in order");
      leafSeen = hop.v;
      hop = hop.rest;
      count += 1;
      assert.ok(count <= depth, "the walk terminates at the chain's depth");
    }
    assert.equal(count, depth);
    assert.equal(leafSeen, 0);
    void p;
  });
});

describe("the table reads over a hand-built hash table (the slot laws)", () => {
  const HT = { cap: 16, data: 20, slotSize: 28, ctrls: 36, key: 4, val: 12 };

  /** Hand-build a fake memory holding one table: a 24-byte string object + the table shell + slots + ctrls. */
  function tableMemory() {
    const memory = new ArrayBuffer(512);
    const view = new DataView(memory);
    const bytes = new Uint8Array(memory);
    // The string object "普通" at 32: len at +12, payload at +24.
    const strPtr = 32;
    const payload = new TextEncoder().encode("普通");
    view.setUint32(strPtr + 12, payload.length, true);
    bytes.set(payload, strPtr + 24);
    // The table at 128.
    const table = 128;
    const slots = 200;
    const ctrls = 300;
    view.setUint32(table + 12, 2, true); // len
    view.setUint32(table + HT.cap, 4, true); // cap
    view.setUint32(table + HT.data, slots, true);
    view.setUint32(table + HT.slotSize, 16, true); // narrow values
    view.setUint32(table + HT.ctrls, ctrls, true);
    return { memory, view, bytes, table, slots, ctrls };
  }

  it("the ctrl bytes classify the slots: occupied reads, empty and tombstone skip, len stops the scan", () => {
    const t = tableMemory();
    // A second string object "two" at 64 (the map's key kind is fixed: every
    // slot's key reads through the SAME descriptor).
    const payload2 = new TextEncoder().encode("two");
    t.view.setUint32(64 + 12, payload2.length, true);
    t.bytes.set(payload2, 64 + 24);
    // slot 0: occupied, string key "普通", i32 value 7.
    t.view.setUint32(t.slots + HT.key, 32, true); // the string pointer
    t.view.setUint32(t.slots + HT.val, 7, true);
    t.view.setUint8(t.ctrls + 0, 0x80);
    // slot 1: empty.
    t.view.setUint8(t.ctrls + 1, 0x00);
    // slot 2: occupied, string key "two", value 42.
    t.view.setUint32(t.slots + 16 * 2 + HT.key, 64, true);
    t.view.setUint32(t.slots + 16 * 2 + HT.val, 42, true);
    t.view.setUint8(t.ctrls + 2, 0x81);
    // slot 3: tombstone.
    t.view.setUint8(t.ctrls + 3, 0x01);
    const walk = walkOver(t.memory);
    const map = walk.readObj(MAP_DESC, t.table);
    assert.ok(map instanceof Map);
    assert.equal(map.size, 2, "len (2) stops the scan, not cap (4)");
    assert.equal(map.get("普通"), 7);
    assert.equal(map.get("two"), 42);
  });

  it("the key and value words read their own widths: u64 unsigned, u16/i16/i8 signed, char, byte, bool, f32 bits", () => {
    const t = tableMemory();
    const walk = walkOver(t.memory);
    t.view.setUint32(t.table + 12, 1, true); // one live entry per read
    t.view.setUint8(t.ctrls + 0, 0x80);
    // A Set over an i64 key: both halves read signed.
    t.view.setUint32(t.slots + HT.key, 0xffffffff, true);
    t.view.setUint32(t.slots + HT.key + 4, 0xffffffff, true);
    let set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "i64" } }, t.table);
    assert.deepEqual([...set], [-1n]);
    // A Set over a u64 key: the unsigned law (the high bit set reads positive).
    t.view.setUint32(t.slots + HT.key, 3, true);
    t.view.setUint32(t.slots + HT.key + 4, 0x80000000, true); // asUintN: 2^63 + 3
    set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "u64" } }, t.table);
    assert.deepEqual([...set], [2n ** 63n + 3n]);
    // The narrow and signed key widths, one word 0xffff.
    t.view.setUint32(t.slots + HT.key, 0xffff, true);
    set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "u16" } }, t.table);
    assert.deepEqual([...set], [65535]);
    set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "i16" } }, t.table);
    assert.deepEqual([...set], [-1]);
    set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "i8" } }, t.table);
    assert.deepEqual([...set], [-1]);
    set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "char" } }, t.table);
    assert.deepEqual([...set], [65535]);
    // Bool and byte keys.
    t.view.setUint32(t.slots + HT.key, 1, true);
    set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "bool" } }, t.table);
    assert.deepEqual([...set], [true]);
    t.view.setUint32(t.slots + HT.key, 200, true);
    set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "byte" } }, t.table);
    assert.deepEqual([...set], [200]);
    // A map value as an f32 bit pattern.
    t.view.setUint32(t.slots + HT.key, 1, true);
    t.view.setUint32(t.slots + HT.val, 0xc0200000, true); // -2.5
    const map = walk.readObj({ k: "map", t: 4, x: "a Map", kt: { k: "i32" }, vt: { k: "f32" } }, t.table);
    assert.equal(map.get(1), -2.5, "the f32 value word reads as its bit pattern");
    // A WIDE value slot (slotSize 20): an f64 -0.0 across both halves.
    t.view.setUint32(t.table + HT.slotSize, 20, true);
    t.view.setUint32(t.slots + HT.val, 0, true);
    t.view.setUint32(t.slots + HT.val + 4, 0x80000000, true);
    const wide = walk.readObj({ k: "map", t: 6, x: "a Map", kt: { k: "i32" }, vt: { k: "f64" } }, t.table);
    assert.equal(Object.is(wide.get(1), -0), true, "the wide value keeps the sign bit");
    // A u64 VALUE reads unsigned; an i64 VALUE reads signed.
    t.view.setUint32(t.slots + HT.val, 0xffffffff, true);
    t.view.setUint32(t.slots + HT.val + 4, 0xffffffff, true);
    const u64Map = walk.readObj({ k: "map", t: 6, x: "a Map", kt: { k: "i32" }, vt: { k: "u64" } }, t.table);
    assert.equal(u64Map.get(1), 2n ** 64n - 1n);
    const i64Map = walk.readObj({ k: "map", t: 6, x: "a Map", kt: { k: "i32" }, vt: { k: "i64" } }, t.table);
    assert.equal(i64Map.get(1), -1n);
  });

  it("a Bytes key slices its buffer content; a table span past the memory refuses by name", () => {
    const t = tableMemory();
    // The Bytes object at 400: len 2 at +12, data at +20 → 440.
    t.view.setUint32(400 + 12, 2, true);
    t.view.setUint32(400 + 20, 440, true);
    t.bytes.set([0xde, 0xad], 440);
    t.view.setUint32(t.table + 12, 1, true);
    t.view.setUint32(t.slots + HT.key, 400, true);
    t.view.setUint8(t.ctrls + 0, 0x80);
    const walk = walkOver(t.memory);
    const set = walk.readObj({ k: "set", t: 9, x: "a Set", e: { k: "bytes" } }, t.table);
    assert.equal(set.size, 1);
    assert.deepEqual([...[...set][0]], [0xde, 0xad], "content, never identity");
    // The slots span past the memory's end: the named refusal.
    const hostile = tableMemory();
    hostile.view.setUint32(hostile.table + HT.data, 500, true); // 4 slots * 16 = 64 bytes past 500
    assert.throws(() => walkOver(hostile.memory).readObj(MAP_DESC, hostile.table), /the rho table's slots at \d+ names the span/);
    // The control bytes past the end: the same law.
    const hostile2 = tableMemory();
    hostile2.view.setUint32(hostile2.table + HT.ctrls, 509, true); // 4 ctrl bytes need [509, 513)
    assert.throws(() => walkOver(hostile2.memory).readObj(MAP_DESC, hostile2.table), /the rho table's control bytes at \d+ names the span/);
  });

  it("the build side packs the doors' words: key modes, i64 key halves, f64 value bits, the wide bit", () => {
    const memory = new ArrayBuffer(512);
    const view = new DataView(memory);
    const inserts = [];
    const news = [];
    const walk = makeCompositeWalk({
      views: () => ({ view, bytes: new Uint8Array(memory), size: 512 }),
      alloc: () => 256, // the string/bytes object shell's fake address
      allocObj: () => 128,
      free: () => {},
      enc: new TextEncoder(),
      error: FixtureErr,
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
      tableNew: (tag, wide) => {
        news.push([tag, wide]);
        return 8;
      },
      tableInsert: (obj, klo, khi, vlo, vhi, kmode) => inserts.push([klo, khi, vlo, vhi, kmode]),
    });
    // map[i32, i64]: narrow keys, wide values → tableNew(tag, wide=1).
    const wideMap = { k: "map", t: 4, x: "a Map", kt: { k: "i32" }, vt: { k: "i64" } };
    const obj = walk.build(wideMap, new Map([[7, -1n]]));
    assert.equal(obj, 8);
    assert.deepEqual(news, [[4, 1]], "the wide bit rides the value kind");
    assert.deepEqual(inserts, [[7, 0, 4294967295, 4294967295, 0]], "the i64 value rides both halves, asUintN");
    // map[string, bytes]: the string key's object pointer (mode 1).
    inserts.length = 0;
    news.length = 0;
    const hbMap = { k: "map", t: 7, x: "a Map", kt: { k: "string" }, vt: { k: "bytes" } };
    walk.build(hbMap, new Map([["key", new Uint8Array([1, 2])]]));
    assert.deepEqual(news, [[7, 0]]);
    assert.equal(inserts.length, 1);
    assert.equal(inserts[0][4], 1, "a string key's mode is 1");
    assert.notEqual(inserts[0][0], 0, "the key rides its object's pointer");
    // The fake allocator writes only the payload (the real one writes the
    // header), so the bytes are read at the known offset with the known length.
    const keyText = new TextDecoder().decode(new Uint8Array(memory).subarray(inserts[0][0] + 24, inserts[0][0] + 24 + 3));
    assert.equal(keyText, "key", "the key's payload is the encoded string");
    // An f64 value's bit patterns cross the wide halves: -0.0 keeps the sign.
    inserts.length = 0;
    const f64Map = { k: "map", t: 4, x: "a Map", kt: { k: "i32" }, vt: { k: "f64" } };
    walk.build(f64Map, new Map([[1, -0]]));
    assert.equal(inserts[0][2], 0);
    assert.equal(inserts[0][3], 0x80000000 >>> 0);
    // A Set of scalars: wide=0, one insert per element, value halves zero.
    inserts.length = 0;
    news.length = 0;
    walk.build(SET_DESC, new Set([5, -5]));
    assert.deepEqual(news, [[8, 0]]);
    assert.deepEqual(inserts, [[5, 0, 0, 0, 0], [-5, 0, 0, 0, 0]], "the i32 key rides the low half as handed");
    // A build with no doors refuses by name.
    const doorless = makeCompositeWalk({
      views: () => ({ view, bytes: new Uint8Array(memory), size: 512 }),
      alloc: () => 256,
      allocObj: () => 128,
      free: () => {},
      enc: new TextEncoder(),
      error: FixtureErr,
      fail: (fn, param, expected) => {
        throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
      },
    });
    assert.throws(() => doorless.build(SET_DESC, new Set([1])), /the module carries no rho_abi_table_new\/rho_abi_table_insert exports/);
  });
});

describe("the packed-element and heap-element array reads over a hand-built memory", () => {
  it("the packed raw region is the encoding: len * stride bytes slice out", () => {
    const memory = new ArrayBuffer(256);
    const view = new DataView(memory);
    view.setUint32(40 + 12, 3, true); // len
    view.setUint32(40 + 20, 64, true); // data
    new Uint8Array(memory).set([1, 2, 3, 4, 5, 6, 7, 8, 9], 64); // 3 elements * 3-byte stride
    const walk = walkOver(memory);
    const out = walk.readObj({ k: "array-packed", s: 3, x: "a Uint8Array" }, 40);
    assert.ok(out instanceof Uint8Array);
    assert.deepEqual([...out], [1, 2, 3, 4, 5, 6, 7, 8, 9], "len * s bytes, the whole packed region");
    // A span past the memory refuses naming the numbers.
    view.setUint32(40 + 12, 100, true);
    assert.throws(() => walk.readObj({ k: "array-packed", s: 3, x: "a Uint8Array" }, 40), /the rho array's elements at \d+ names the span/);
  });

  it("the heap-element arrays refuse a corrupt slot span by name", () => {
    const memory = new ArrayBuffer(256);
    const view = new DataView(memory);
    view.setUint32(40 + 12, 1000, true); // len claims far past the slots' home
    view.setUint32(40 + 20, 64, true);
    const walk = walkOver(memory);
    const names = { k: "array-string", x: "a string[]" };
    assert.throws(() => walk.readObj(names, 40), /the rho array's slots at \d+ names the span/);
    // And the array header itself past the end: the same law.
    assert.throws(() => walk.readObj(names, 300), /the rho array at \d+ names the span/);
    void view;
  });
});

describe("the boundary tables the trio reads (the ABI constants)", () => {
  it("the leaf phrases are contract: the exact strings every host sees", () => {
    assert.equal(LEAF_EXPECTED.i32, "an i32 (integer in [-2147483648, 2147483647])");
    assert.equal(LEAF_EXPECTED.i64, "an i64 (bigint, or a safe integer number)");
    assert.equal(LEAF_EXPECTED.char, "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)");
    assert.equal(LEAF_EXPECTED.string, "a string");
    assert.equal(LEAF_EXPECTED.bytes, BYTE_VIEW_EXPECTED);
    assert.equal(LEAF_EXPECTED["array-byte"], BYTE_VIEW_EXPECTED);
    assert.equal(BYTE_VIEW_EXPECTED, "a byte view (a Uint8Array, a Uint8ClampedArray or a DataView)");
    assert.equal(BYTE_VIEW_LIVE, "a live byte view (one over a detached ArrayBuffer is refused)");
  });

  it("descPhrase: a composite's own phrase wins, a leaf falls to the table, an unknown leaf to the fallback", () => {
    assert.equal(descPhrase({ k: "struct", x: "a Pair object" }), "a Pair object");
    assert.equal(descPhrase({ k: "i32" }), LEAF_EXPECTED.i32);
    assert.equal(descPhrase({ k: "some-future-kind" }), "a value this module's boundary table maps");
  });

  it("ARRAY_INFO: the allocator codes spell the section's kinds, and the bounds keep the strides under the ceiling", () => {
    const codes = { "array-i32": 8, "array-i64": 9, "array-f32": 10, "array-f64": 11, "array-bool": 12, "array-char": 13 };
    for (const [kind, row] of Object.entries(ARRAY_INFO)) {
      assert.equal(row.code, codes[kind], `${kind}'s allocator kind`);
      assert.equal(row.b * (row.e === "i64" || row.e === "f64" ? 8 : 4) <= MAX_BYTES, true, `${kind}'s bound stays inside the i32 ceiling`);
    }
    assert.equal(ARRAY_INFO["array-bool"].c, null, "no boolean typed array exists");
    assert.equal(MAX_BYTES, 2147483647, "the i32 allocation ceiling");
  });

  it("ELEM_CHECK judges the element laws the boundary documents", () => {
    assert.equal(ELEM_CHECK.i32(-2147483648), true);
    assert.equal(ELEM_CHECK.i32(2147483647), true);
    assert.equal(ELEM_CHECK.i32(2147483648), false);
    assert.equal(ELEM_CHECK.i32(1.5), false);
    assert.equal(ELEM_CHECK.i64(-9223372036854775808n), true);
    assert.equal(ELEM_CHECK.i64(9223372036854775807n), true);
    assert.equal(ELEM_CHECK.i64(2 ** 53 - 1), true, "the max safe integer");
    assert.equal(ELEM_CHECK.i64(2 ** 53), false, "past MAX_SAFE_INTEGER the number law refuses");
    assert.equal(ELEM_CHECK.i64(2 ** 53 + 2), false);
    assert.equal(ELEM_CHECK.i64(1.5), false);
    assert.equal(ELEM_CHECK.char(0x10ffff), true);
    assert.equal(ELEM_CHECK.char(0xd800), false);
    assert.equal(ELEM_CHECK.f32(NaN), true);
    assert.equal(ELEM_CHECK.f64(-Infinity), true);
    assert.equal(ELEM_CHECK.bool(true), true);
    assert.equal(ELEM_CHECK.bool(1), false);
  });

  it("the byte-view helpers: classes, detachment, regions, lengths", () => {
    assert.equal(isByteView(new Uint8Array(1)), true);
    assert.equal(isByteView(new Uint8ClampedArray(1)), true);
    assert.equal(isByteView(new DataView(new ArrayBuffer(2))), true);
    assert.equal(isByteView(new Int8Array(1)), false);
    assert.equal(isByteView(new Uint16Array(1)), false);
    assert.equal(isByteView("bytes"), false);
    assert.equal(isByteView(null), false);
    // Detachment, probed through the boundary's own slice law.
    const detached = new Uint8Array(new ArrayBuffer(8));
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    assert.equal(byteViewBufferIsDetached(detached), true);
    const detachedDv = new DataView(new ArrayBuffer(8));
    structuredClone(detachedDv.buffer, { transfer: [detachedDv.buffer] });
    assert.equal(byteViewBufferIsDetached(detachedDv), true);
    assert.equal(byteViewBufferIsDetached(new Uint8Array(4)), false);
    assert.equal(byteViewLength(detachedDv), 0, "a detached DataView's length reads 0, its accessors never consulted");
    // bytesOfView wraps a DataView's REGION, not its whole buffer.
    const big = new ArrayBuffer(16);
    new Uint8Array(big).set([0, 0, 1, 2, 3], 0);
    const region = bytesOfView(new DataView(big, 2, 3));
    assert.deepEqual([...region], [1, 2, 3]);
    const zero = bytesOfView(new DataView(big, 8, 0));
    assert.equal(zero.length, 0);
    const clamped = new Uint8ClampedArray([250, 5]);
    assert.equal(bytesOfView(clamped), clamped, "the typed views pass through zero copy");
    // byteViewLength over the classes.
    assert.equal(byteViewLength(new DataView(big, 4, 6)), 6);
    assert.equal(byteViewLength(new Uint8Array(5)), 5);
    // byteViewBytes: the glue's normalization — the fail callback named on a
    // detached view (fail throws, the contract's `never`), the region otherwise.
    const refusals = [];
    const fail = (fn, param, expected) => {
      refusals.push([fn, param, expected]);
      throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
    };
    byteViewBytes(new DataView(big, 2, 3), fail, "m.f", "p");
    assert.equal(refusals.length, 0);
    const dead = new DataView(new ArrayBuffer(4));
    structuredClone(dead.buffer, { transfer: [dead.buffer] });
    assert.throws(() => byteViewBytes(dead, fail, "m.f", "p"), /a live byte view/);
    assert.deepEqual(refusals, [["m.f", "p", BYTE_VIEW_LIVE]]);
  });

  it("the span law's edges: a negative start or length, an exact fit, the pointer-shaped zero span", () => {
    checkSpan(64, 0, 64, "exact");
    checkSpan(64, 64, 0, "pointer");
    assert.throws(() => checkSpan(64, -1, 5, "neg"), /names the span \[-1, 4\)/);
    assert.throws(() => checkSpan(64, 60, 5, "past"), /past the linear memory's 64 bytes/);
  });
});
