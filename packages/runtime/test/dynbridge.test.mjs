// The dynamic doors' shared semantics, driven DIRECTLY at the runtime
// package's surface: `dynamicJsonOf` (the JSON face and its two pinned
// edges — the DECLINED values spelled as their typeof, the REFUSED values
// raising the host's own error), `dynamicIteratorOf` (the value's own
// protocol entry, `null` when it carries none), and `dynamicNextOf` (one
// protocol step, `done` under the ToBoolean law, a broken iterator refused
// by name). The glue's door table rides these three functions; the cli's
// web-dynamic suite drives them through a generated glue, this suite pins
// the pure halves' own laws.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dynamicJsonOf, dynamicIteratorOf, dynamicNextOf } from "../dist/index.js";

describe("dynamicJsonOf: the JSON face and its pinned edges", () => {
  it("nested trees, strings and the JSON number law spell as JSON.stringify answers", () => {
    assert.equal(dynamicJsonOf({ a: 1, b: ["x", true, null] }), '{"a":1,"b":["x",true,null]}');
    assert.equal(dynamicJsonOf('say "hi"'), '"say \\"hi\\""');
    assert.equal(dynamicJsonOf("普通語"), '"普通語"');
    // The number law is JSON's own: -0 collapses, NaN and the infinities
    // spell null.
    assert.equal(dynamicJsonOf(-0), "0");
    assert.equal(dynamicJsonOf(NaN), "null");
    assert.equal(dynamicJsonOf(Infinity), "null");
  });

  it("a value stringify DECLINES spells as its typeof in parentheses — bounded, no source text", () => {
    assert.equal(dynamicJsonOf(() => 1), "(function)");
    assert.equal(dynamicJsonOf(Symbol("tag")), "(symbol)");
    assert.equal(dynamicJsonOf(undefined), "(undefined)");
  });

  it("a value stringify REFUSES raises the host's own TypeError — a cycle, a BigInt", () => {
    const cyclic = { name: "root" };
    cyclic.self = cyclic;
    assert.throws(() => dynamicJsonOf(cyclic), TypeError);
    assert.throws(() => dynamicJsonOf(42n), TypeError);
  });
});

describe("dynamicIteratorOf: the value's own protocol entry", () => {
  it("array, string, Map and Set answer their own iterators", () => {
    const fromArray = [...dynamicIteratorOf([10, 20])];
    assert.deepEqual(fromArray, [10, 20]);
    const fromString = [...dynamicIteratorOf("ab")];
    assert.deepEqual(fromString, ["a", "b"]);
    const fromMap = [...dynamicIteratorOf(new Map([["k", 1]]))];
    assert.deepEqual(fromMap, [["k", 1]]);
    const fromSet = [...dynamicIteratorOf(new Set([1]))];
    assert.deepEqual(fromSet, [1]);
  });

  it("a value with no iterator method answers null — plain objects, numbers, functions", () => {
    assert.equal(dynamicIteratorOf({ a: 1 }), null);
    assert.equal(dynamicIteratorOf(42), null);
    assert.equal(dynamicIteratorOf(null), null);
    assert.equal(dynamicIteratorOf(undefined), null);
    assert.equal(dynamicIteratorOf(() => 1), null);
    // An object whose [Symbol.iterator] is not a function carries none.
    assert.equal(dynamicIteratorOf({ [Symbol.iterator]: 3 }), null);
  });
});

describe("dynamicNextOf: one protocol step", () => {
  it("a healthy step answers the { value, done } pair; done: undefined continues", () => {
    assert.deepEqual(dynamicNextOf([1, 2][Symbol.iterator]()), { value: 1, done: false });
    // The ToBoolean law: done: undefined is falsy, the walk continues.
    const custom = { next: () => ({ value: 7, done: undefined }) };
    assert.deepEqual(dynamicNextOf(custom), { value: 7, done: false });
  });

  it("a truthy done of any type ends the walk — done: 1, done: 'x'", () => {
    const numeric = { next: () => ({ value: "last", done: 1 }) };
    assert.deepEqual(dynamicNextOf(numeric), { value: "last", done: true });
    const strung = { next: () => ({ value: "last", done: "x" }) };
    assert.deepEqual(dynamicNextOf(strung), { value: "last", done: true });
  });

  it("a step that answers no object refuses with the named voice, never a guessed shape", () => {
    assert.throws(
      () => dynamicNextOf({ next: () => null }),
      /dynamic\.next: the iterator's step answered null \(typeof object\)/,
    );
    assert.throws(
      () => dynamicNextOf({ next: () => 42 }),
      /the iterator's step answered 42 \(typeof number\) — the iterator protocol answers the \{ value, done \} object/,
    );
    // undefined answers the empty step (the protocol's loosest healthy shape).
    assert.deepEqual(dynamicNextOf({ next: () => undefined }), { value: undefined, done: false });
  });
});
