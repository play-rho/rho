/**
 * The host-function bridge (hostbridge.ts): the minimal wasm module that
 * turns a JavaScript callable into a WASM function object — the only value a
 * funcref table accepts, and the crossing every optional extern's dispatch
 * slot rides. The pins cover the width mapper (`bridgeValType`, the law the
 * optional-extern rows consult), the forwarding semantics per boundary
 * width, the unit-result form, and the engine-level law the module exists
 * for: the bridged callable is a wasm function object a `WebAssembly.Table`
 * accepts where a plain JS function is refused. The optional-extern
 * pipeline around this bridge runs in extern.test.ts.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bridgeValType, hostFunctionBridge } from "../src/index.js";

describe("hostbridge: bridgeValType", () => {
  it("the boundary scalars spell their own widths", () => {
    assert.equal(bridgeValType("i64", "scalar"), "i64");
    assert.equal(bridgeValType("u64", "scalar"), "i64");
    assert.equal(bridgeValType("f32", "scalar"), "f32");
    assert.equal(bridgeValType("f64", "scalar"), "f64");
    assert.equal(bridgeValType("i32", "scalar"), "i32");
    assert.equal(bridgeValType("u32", "scalar"), "i32");
    // The narrow scalars and char ride the i32 word.
    assert.equal(bridgeValType("byte", "scalar"), "i32");
    assert.equal(bridgeValType("u8", "scalar"), "i32");
    assert.equal(bridgeValType("i8", "scalar"), "i32");
    assert.equal(bridgeValType("u16", "scalar"), "i32");
    assert.equal(bridgeValType("i16", "scalar"), "i32");
    assert.equal(bridgeValType("bool", "scalar"), "i32");
    assert.equal(bridgeValType("char", "scalar"), "i32");
  });

  it("every rich or composite kind rides the i32 pointer", () => {
    for (const kind of [
      "string",
      "bytes",
      "array-byte",
      "array-i32",
      "array-string",
      "struct",
      "enum",
      "option",
      "result",
      "map",
      "set",
    ]) {
      assert.equal(bridgeValType(undefined, kind), "i32", `${kind} rides i32`);
    }
  });
});

describe("hostbridge: hostFunctionBridge", () => {
  /** The bridge's exported callable, viewed at its own boundary signature
   * (the exported type is the generic never-args form the table needs). */
  const call = (
    f: (...args: never[]) => unknown,
    ...args: unknown[]
  ): unknown => (f as (...a: unknown[]) => unknown)(...args);

  it("forwards each boundary width exactly and returns the host's answer", () => {
    const seen: unknown[] = [];
    const bridge = hostFunctionBridge(
      ["i32", "i64", "f32", "f64"],
      ["i64"],
      (...args: unknown[]) => {
        seen.push(...args);
        return 42n;
      },
    );
    const answer = call(bridge, 7, 1n << 40n, 0.5, 2.25);
    assert.deepEqual(
      seen,
      [7, 1n << 40n, 0.5, 2.25],
      "the host callable takes the arguments forwarded",
    );
    assert.equal(answer, 42n, "the i64 result crosses back");
  });

  it("the float results keep their own widths", () => {
    const f32 = hostFunctionBridge([], ["f32"], () => 1.5);
    assert.equal(call(f32), 1.5, "an f32 result crosses back as a number");
    const f64 = hostFunctionBridge(["i32"], ["f64"], (x) => Number(x) + 0.25);
    assert.equal(call(f64, 2), 2.25, "an f64 result crosses back as a number");
  });

  it("a unit result forwards and answers nothing", () => {
    let calls = 0;
    const bridge = hostFunctionBridge(["i32"], [], () => {
      calls += 1;
    });
    assert.equal(
      call(bridge, 5),
      undefined,
      "the no-result form answers undefined",
    );
    assert.equal(calls, 1, "the host callable ran once");
  });

  it("the bridged callable is a wasm function object: a funcref table accepts it and refuses a plain JS function", () => {
    const bridge = hostFunctionBridge(["i32"], ["i32"], (x) => Number(x) + 1);
    const table = new WebAssembly.Table({ element: "anyfunc", initial: 2 });
    table.set(0, bridge as never);
    assert.equal(table.get(0), bridge, "the bridge's export sits in the table");
    // The law the bridge exists for: the plain callable itself is not a
    // wasm function object, and the engine refuses it at the same door.
    assert.throws(
      () => table.set(1, (x: number) => x as never),
      Error,
      "a bare JS function is refused",
    );
  });

  it("two bridges of one signature serve their own callables independently", () => {
    const a = hostFunctionBridge(["i32"], ["i32"], (x) => Number(x) + 1);
    const b = hostFunctionBridge(["i32"], ["i32"], (x) => Number(x) + 2);
    assert.equal(call(a, 10), 11);
    assert.equal(call(b, 10), 12);
    // Both stay usable after each other's calls (the signature cache shares
    // the module, never the instance).
    assert.equal(call(a, 20), 21);
    assert.equal(call(b, 20), 22);
  });
});
