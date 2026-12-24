// The composite walk's build-side refusals and conversions a hand-built
// section can reach (the checked path refuses the same shapes earlier, so
// these branches exist to keep a wrong descriptor from silently building
// or reading a wrong shape): a Map/Set build without the module's table
// doors names the missing exports, a handle build without the registry's
// accept half names the missing face, an array-packed build throws the
// out-only law, and an i64 slot takes a safe-integer number by converting
// through BigInt.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeCompositeWalk } from "../dist/index.js";

/** A walk over a fake memory whose fake allocators the test addresses. */
function walkWith(memoryBytes, hooks = {}) {
  const memory = new ArrayBuffer(memoryBytes);
  const view = new DataView(memory);
  const bytes = new Uint8Array(memory);
  const walk = makeCompositeWalk({
    views: () => {
      hooks.beforeViews?.();
      return { view, bytes, size: memoryBytes };
    },
    alloc: hooks.alloc ?? (() => 8),
    allocObj: hooks.allocObj ?? (() => 16),
    free: () => {},
    enc: new TextEncoder(),
    error: class RhoError extends Error {},
    fail: (fn, param, expected) => {
      throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);
    },
  });
  return { walk, view, bytes };
}

describe("the build side's hand-built-section refusals", () => {
  it("a Map build without the table doors names the missing exports", () => {
    const { walk } = walkWith(256);
    const mapDesc = { k: "map", t: 7, kt: { k: "string", x: "a string" }, vt: { k: "i32", x: "an i32" } };
    assert.throws(
      () => walk.build(mapDesc, new Map([["a", 1]])),
      /the module carries no rho_abi_table_new\/rho_abi_table_insert exports — a Map\/Set parameter needs them/,
    );
  });

  it("a handle build without the registry's accept half names the missing face", () => {
    const { walk } = walkWith(256);
    const handleDesc = { k: "handle", n: "Widget" };
    assert.throws(
      () => walk.build(handleDesc, {}),
      /a handle crossing met a glue with no handle registry/,
    );
    // The read half carries the same named refusal for its own direction.
    assert.throws(
      () => walk.readObj(handleDesc, 16),
      /a handle crossing met a glue with no handle registry/,
    );
  });

  it("an array-packed build throws the out-only law — no door builds the packed shape", () => {
    const { walk } = walkWith(256);
    const packedDesc = { k: "array-packed", s: 8, t: 22 };
    assert.throws(
      () => walk.build(packedDesc, new Uint8Array(8)),
      /array-packed crosses out only: no boundary door builds a packed-element array/,
    );
  });

  it("an i64 slot takes a safe-integer number and stores the BigInt conversion", () => {
    // The fake shell lands at 16; the i64 field's recorded offset is 12,
    // inside it. The conversion law: a number converts through BigInt
    // before the 8-byte store.
    const { walk, view } = walkWith(64);
    const structDesc = {
      k: "struct", n: "Wide", s: 24, t: 5,
      f: [["n", 12, { k: "i64", x: "an i64" }]],
    };
    const ptr = walk.build(structDesc, { n: 42 });
    assert.equal(ptr, 16, "the fake shell's address");
    assert.equal(view.getBigInt64(16 + 12, true), 42n);
    // A true bigint rides unchanged.
    walk.build(structDesc, { n: -9223372036854775808n });
    assert.equal(view.getBigInt64(16 + 12, true), -9223372036854775808n);
    // The read answers a bigint whatever spelling went in.
    assert.equal(walk.readObj(structDesc, 16).n, -9223372036854775808n);
  });
});
