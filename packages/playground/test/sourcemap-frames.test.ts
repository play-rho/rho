/**
 * A release build that carries a source map (`build.sourcemap`) translates a
 * trap's ENGINE stack frames through it: the frames that map to a .rho line
 * render in the debug build's shape (`at fn (line:col)`, innermost first)
 * and structured on the result, so the site's run worker — which passes the
 * build's map through — can name the program's lines without the debug
 * build's shadow stack. The record's own failure line is unchanged by all of
 * this, and a build without a map carries no frames at all.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { callRhoExport, compileProgram, executeProgram } from "../src/core.js";

/** The frame shape every translated frame must keep: `at fn (line:col)`. */
const FRAME_SHAPE = /^at [A-Za-z_][A-Za-z0-9_]* \(\d+:\d+\)$/;

const OOB_SOURCE = `fn inner(v: Array[i32]) -> i32 {
  v.get(9)
}
fn main() -> i32 {
  inner(Array.new())
}
`;

/** Compile with a map, failing loudly on anything but clean bytes. */
function compileWithMap(source: string): {
  wasm: Uint8Array;
  sourceMap: string;
} {
  const compiled = compileProgram(api, source, {
    build: { sourcemap: "embedded" },
  });
  assert.equal(
    compiled.ok,
    true,
    `compile failed: ${compiled.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(
    compiled.sourceMap !== undefined,
    "a source-map build hands the map to the caller",
  );
  return { wasm: compiled.wasm, sourceMap: compiled.sourceMap };
}

describe("release runs translate the engine stack through the source map", () => {
  it("a mapped trap names the trapping statement's line on the structured frames", async () => {
    const { wasm, sourceMap } = compileWithMap(OOB_SOURCE);
    const result = await executeProgram(
      wasm,
      undefined,
      OOB_SOURCE,
      undefined,
      sourceMap,
    );
    assert.equal(result.ok, false);
    // The record's line is the trapping access, unmoved by the translation.
    assert.equal(
      result.runtimeError,
      "index 9 out of bounds (length 0) at 2:3",
    );
    const frames = result.stackTrace ?? [];
    assert.ok(
      frames.length >= 1,
      "the engine's stack yields at least one mapped frame",
    );
    for (const frame of frames) {
      assert.match(frame, FRAME_SHAPE);
    }
    assert.ok(
      frames.some((frame) => frame.endsWith("(2:3)")),
      `some frame names the trapping statement's line: ${frames.join(" | ")}`,
    );
  });

  it("the same trap without a map carries no frames: the located line stands alone", async () => {
    const { wasm } = compileWithMap(OOB_SOURCE);
    const result = await executeProgram(wasm, undefined, OOB_SOURCE);
    assert.equal(result.ok, false);
    assert.equal(
      result.runtimeError,
      "index 9 out of bounds (length 0) at 2:3",
    );
    assert.equal(result.stackTrace, undefined);
  });

  it("a map that cannot be parsed leaves the failure honest and frameless", async () => {
    const { wasm } = compileWithMap(OOB_SOURCE);
    const result = await executeProgram(
      wasm,
      undefined,
      OOB_SOURCE,
      undefined,
      "{not json",
    );
    assert.equal(result.ok, false);
    assert.equal(
      result.runtimeError,
      "index 9 out of bounds (length 0) at 2:3",
    );
    assert.equal(result.stackTrace, undefined);
  });

  it("an export call translates its trap through the map the same way", async () => {
    const source = `pub fn boom() -> i32 {
  let v: Array[i32] = Array.new();
  v.get(2)
}
fn main() -> i32 {
  0
}
`;
    const { wasm, sourceMap } = compileWithMap(source);
    const result = await callRhoExport(
      wasm,
      { name: "boom", params: [], result: "i32" },
      [],
      source,
      sourceMap,
    );
    assert.equal(result.ok, false);
    assert.equal(
      result.runtimeError,
      "index 2 out of bounds (length 0) at 3:3",
    );
    const frames = result.stackTrace ?? [];
    assert.ok(frames.length >= 1);
    for (const frame of frames) {
      assert.match(frame, FRAME_SHAPE);
    }
    assert.ok(
      frames.some((frame) => frame.endsWith("(3:3)")),
      `some frame names the trapping statement's line: ${frames.join(" | ")}`,
    );
  });
});
