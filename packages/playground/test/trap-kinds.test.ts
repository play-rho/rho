import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { compileProgram, executeProgram, runProgram } from "../src/core.js";

/**
 * The trap-record kinds the run panel can meet that the shared suites do
 * not pin: the two payload-free records (`unwrap()` on `None`, a `Result`
 * main's `Err`) whose words name the family only, and the stdin shapes a
 * visitor's program can be handed — an empty buffer (a served read that
 * yields nothing, not a missing reader) and input the program never reads.
 * Every case compiles and runs through the real compiler and module.
 */

describe("executeProgram: the payload-free trap kinds", () => {
  it("unwrap() on None names the family and the site, with no payload to interpolate", async () => {
    const source = "fn main() -> i32 {\n  let o: Option[i32] = Option.None;\n  o.unwrap()\n}\n";
    const result = await runProgram(api, source);
    assert.equal(result.ok, false);
    assert.equal(result.runtimeError, "unwrap on None at 3:3");
    assert.equal(result.value, undefined);
  });

  it("unwrap() on Some is not a trap: the value comes out", async () => {
    const source = "fn main() -> i32 {\n  let o: Option[i32] = Option.Some(5);\n  o.unwrap()\n}\n";
    const result = await runProgram(api, source);
    assert.equal(result.ok, true);
    assert.equal(result.value, "5");
    assert.equal(result.runtimeError, undefined);
  });

  it("a Result main's Err ends the run naming the family at the exit site", async () => {
    const source = 'fn main() -> Result[i32, string] {\n  Result.Err("boom")\n}\n';
    const result = await runProgram(api, source);
    assert.equal(result.ok, false);
    assert.equal(result.runtimeError, "main returned Err at 2:3");
    assert.equal(result.value, undefined);
  });

  it("a Result main's Ok value is the run's value", async () => {
    const source = "fn main() -> Result[i32, string] {\n  Result.Ok(42)\n}\n";
    const result = await runProgram(api, source);
    assert.equal(result.ok, true);
    assert.equal(result.value, "42");
    assert.equal(result.runtimeError, undefined);
  });
});

describe("executeProgram: stdin shapes", () => {
  // Re-recorded for io90's Option readLine: the builtin answers
  // Option[string] now — Some(line) without its newline, None exactly at
  // end of input — so the reader spells each read as a match and prints
  // the line it saw.
  const reader = [
    "fn main() -> i32 {",
    "  let a = match readLine() { Option.Some(line) => line, Option.None => \"\" };",
    "  let b = match readLine() { Option.Some(line) => line, Option.None => \"\" };",
    "  let c = match readLine() { Option.Some(line) => line, Option.None => \"\" };",
    "  println(a);",
    "  println(b);",
    "  println(c);",
    "  0",
    "}",
    "",
  ].join("\n");

  it("an empty buffer is served input: every readLine ends immediately, empty", async () => {
    const compiled = compileProgram(api, reader);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, new Uint8Array(0), reader);
    assert.equal(result.ok, true);
    // One served chunk of zero bytes, then end of input — not a hang, and
    // not a missing reader: every read answers None, the run completes
    // with empty lines printed.
    assert.equal(result.printed, "\n\n\n");
  });

  it("no input at all behaves like end of input from the first read", async () => {
    const compiled = compileProgram(api, reader);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, reader);
    assert.equal(result.ok, true);
    assert.equal(result.printed, "\n\n\n");
  });

  it("a chunk without a trailing newline still hands out its last line", async () => {
    const compiled = compileProgram(api, reader);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, new TextEncoder().encode("ab\ncd"), reader);
    assert.equal(result.ok, true);
    // The first two reads answer Some("ab") and Some("cd") — the line
    // without its newline — and the third read sees end of input.
    assert.equal(result.printed, "ab\ncd\n\n");
  });

  it("input the program never reads does not block the run", async () => {
    const source = "fn main() -> i32 {\n  1\n}\n";
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, new TextEncoder().encode("never read"), source);
    assert.equal(result.ok, true);
    assert.equal(result.value, "1");
    assert.equal(result.printed, undefined);
  });
});
