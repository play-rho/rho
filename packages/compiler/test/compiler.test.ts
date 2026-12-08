import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, emitMinimalModule } from "../src/index.js";

describe("@play-rho/compiler", () => {
  it("emits a valid wasm module that executes in-process", async () => {
    const wasm = emitMinimalModule(42);
    const { instance } = await WebAssembly.instantiate(wasm.slice());
    const main = instance.exports["main"] as () => number;
    assert.equal(main(), 42);
  });

  it("compile() returns ok with runnable wasm", async () => {
    const result = compile("");
    assert.equal(result.ok, true);
    assert.ok(result.wasm);
    const { instance } = await WebAssembly.instantiate(result.wasm.slice());
    const main = instance.exports["main"] as () => number;
    assert.equal(main(), 0);
  });
});
