import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { compile, format, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { listExamples } from "./examples.mjs";

const playground = listExamples(fileURLToPath(new URL("../examples/", import.meta.url)));
const bench = listExamples(fileURLToPath(new URL("../examples/bench/", import.meta.url)));

async function run(text) {
  const compiled = compile(text);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(compiled.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { result, live, stdout: stdout.text, wasmBytes: compiled.wasm.length };
}

describe("showcased examples (examples/)", () => {
  it("has playground examples and benchmark programs to show", () => {
    assert.ok(playground.length >= 5, "expected at least 5 playground examples");
    assert.ok(bench.length >= 3, "expected at least 3 benchmark programs");
  });

  for (const example of [...playground, ...bench]) {
    it(`${example.file}: compiles, returns the documented value, leaks nothing, is formatter-clean`, async () => {
      const { result, live } = await run(example.text);
      assert.equal(String(result), example.expect);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(
        format(example.text),
        example.text,
        "showcased programs must already be in canonical format",
      );
    });
    if (example.expectPrint !== undefined) {
      it(`${example.file}: prints exactly the lines in its // expect-print: header`, async () => {
        const { stdout } = await run(example.text);
        assert.equal(stdout, example.expectPrint.join("\n") + "\n");
      });
    }
  }
});
