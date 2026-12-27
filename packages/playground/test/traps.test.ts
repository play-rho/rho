import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { executeProgram, compileProgram } from "../src/core.js";

/**
 * Every checked runtime failure renders one exact line on the page: the
 * trap record's kind, its operands, and — when the record carries a source
 * offset — the `line:col` the site resolves to. These tests drive each
 * trapping program through `executeProgram` (the same path the page's Run
 * button uses) and pin the rendered messages word for word. The one message
 * that is deliberately not rho's own — an engine trap the compiler did not
 * instrument — is pinned by its shape, not its exact wording, because that
 * wording belongs to the embedding engine.
 */

describe("executeProgram: trap records render the panel's messages", () => {
  it("an out-of-bounds index names the index, the length and the site", async () => {
    const source = `fn main() -> i32 {
  let v: Array[i32] = Array.new();
  let x = v.get(3);
  return x;
}
`;
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, false);
    // 3:11 is the `v.get(3)` access on line 3.
    assert.equal(result.runtimeError, "index 3 out of bounds (length 0) at 3:11");
  });

  it("a stack-budget overflow names the budget, the charged bytes and the callee", async () => {
    // A NON-tail recursion: a tail call becomes a loop and never grows deep.
    const source = `fn deep(n: i64) -> i64 {
  return 1 + deep(n + 1i64);
}

fn main() -> i64 {
  return deep(0i64);
}
`;
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, false);
    assert.match(result.runtimeError ?? "", /^stack budget exceeded \(used \d+ of 524288 bytes\) at 1:4$/);
  });

  it("an assertion failure carries the assertion's message and its site", async () => {
    const source = `fn main() -> i32 {
  assert(false, "boom");
  return 0;
}
`;
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, false);
    assert.equal(result.runtimeError, "assertion failed: boom at 2:3");
  });

  it("an out-of-memory failure in a shared runtime helper names the refused size and no site", async () => {
    // Fixed memory keeps the failure inside the module: the bump allocator
    // refuses, the record says kind 2, and the wasm trap unwinds. This
    // program's wall is the array's buffer growth — an allocation a shared
    // runtime helper makes, which carries no source site (the same 0-law the
    // leak report's site column keeps) — so the line names the size alone.
    // Output the program printed before the refusal is DROPPED — see the pin
    // below.
    const source = `fn main() -> i32 {
  let mut keep: Array[i32] = Array.new();
  let mut i = 0;
  while i < 400000 {
    keep.push(i);
    i += 1;
  }
  return keep.len();
}
`;
    const compiled = api.compile(source, { build: { fixedMemory: true } });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, false);
    assert.match(result.runtimeError ?? "", /^out of memory \(\d+ bytes\)$/);
    assert.doesNotMatch(result.runtimeError ?? "", / at /, "a helper allocation carries no source site to name");
  });

  it("an out-of-memory failure at a heap construction names the allocating site", async () => {
    // Every rho_alloc call carries the allocating expression's source offset,
    // and the grow refusal files it into the record, so an allocation past
    // the memory maximum names the line the way every other checked failure
    // does. This program's wall is the Node construction inside the loop — a
    // sited allocation — so the panel reads `at line:col`. The chain holds
    // every node through `next`, so the heap grows monotonically and the
    // refusing allocation is a source-level construction, never an array
    // buffer's growth (a runtime-helper allocation carries no site to name —
    // the law the previous test pins; a shape built on the array family
    // would race whichever law the element storage lands the wall on).
    const fields = "next: Option[Node], " + Array.from({ length: 12 }, (_, k) => `v${k}: i64`).join(", ");
    const base = "next: None, " + Array.from({ length: 12 }, (_, k) => `v${k}: 0`).join(", ");
    const link = "next: Some(head), v0: head.v0 + 1" + Array.from({ length: 12 }, (_, k) => (k === 0 ? "" : `, v${k}: 0`)).join("");
    const source = `struct Node { ${fields} }
fn main() -> i32 {
  let mut head = Node { ${base} };
  let mut i = 0;
  while i < 4000000 {
    head = Node { ${link} };
    i += 1;
  }
  return 0;
}
`;
    const compiled = api.compile(source, { build: { maxPages: 64 } });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, false);
    assert.match(result.runtimeError ?? "", /^out of memory \(\d+ bytes\) at 6:12$/);
  });

  it("output printed before a trap is dropped: a failed run reports only the failure line", async () => {
    // PINNED AS-IS (2026 coverage audit): executeProgram collects what the
    // program printed, but a failed run's result carries ONLY the rendered
    // error — no `printed` field — and the panel renders exactly that
    // failure line over the run's output. Partial output ahead of a trap is
    // a misleading story (the trap unwound the program mid-run), so the
    // failure replaces the output wholesale. If a change wants partial
    // output to survive a trap, this pin and the panel's runtimeError
    // branch (which prints only `tf("pg.result.runtimeError", ...)`) move
    // together — and a program that grows memory past the cap mid-print
    // keeps only the OOM line, never the bytes it managed to print.
    const source = `fn main() -> i32 {
  print("progress");
  println("more");
  let v: Array[i32] = Array.new();
  let x = v.get(3);
  return x;
}
`;
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, false);
    assert.equal(result.printed, undefined, "a failed run carries no printed field");
    assert.equal(result.runtimeError, "index 3 out of bounds (length 0) at 5:11");
  });

  it("stdin input is served line by line to readLine(), and then ends", async () => {
    // io90's Option readLine: Some(line) without its newline, None at end
    // of input — the lengths read through the matched lines.
    const source = `fn main() -> i32 {
  let a = match readLine() { Some(line) => line, None => "" };
  let b = match readLine() { Some(line) => line, None => "" };
  let c = match readLine() { Some(line) => line, None => "" };
  return a.len() + b.len() + c.len();
}
`;
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, new TextEncoder().encode("alpha\nbeta\n"), source);
    assert.equal(result.ok, true);
    // readLine() answers the line without its newline: "alpha" (5) +
    // "beta" (4), then end of input leaves the third read empty.
    assert.equal(result.value, "9");
  });

  it("an engine trap the compiler did not instrument shows the engine's own words", async () => {
    // With the budget check off, the recursion ends as a real stack overflow:
    // the record stays empty (kind 0), and the honest text is the engine's.
    const compiled = api.compile(
      `fn deep(n: i64) -> i64 { return 1 + deep(n + 1i64); } fn main() -> i64 { return deep(0i64); }`,
      { build: { stackBudget: false } },
    );
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined);
    assert.equal(result.ok, false);
    assert.match(result.runtimeError ?? "", /call stack/i);
    assert.doesNotMatch(result.runtimeError ?? "", /at \d+:\d+/);
  });
});

describe("executeProgram: the debug build's shadow call stack", () => {
  // A `debug = true` build leaves its shadow call stack in memory on a trap;
  // the decode renders it as the call stack under the trap's own line — the
  // same frames `rho run` prints — and the structured frames ride the result
  // for a panel that lays the stack out itself. A release build (the page's
  // default compile) pushes nothing, so every test above reads exactly as
  // before.

  const DEEP = `fn sum(n: i32) -> i32 {
  if n <= 0 {
    2147483647
  } else {
    sum(n - 1) + n
  }
}

fn main() -> i32 {
  sum(2)
}
`;

  it("a trapped debug build renders the call stack under the trap line", async () => {
    const compiled = api.compile(DEEP, { build: { debug: true } });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, DEEP);
    assert.equal(result.ok, false);
    assert.equal(result.runtimeError, "integer overflow at 5:5\nat sum (5:5) ← main (10:3)");
    assert.deepEqual(result.stackTrace, ["at sum (5:5)", "main (10:3)"]);
  });

  it("a release build of the same program wraps silently and carries no trace", async () => {
    const compiled = compileProgram(api, DEEP);
    assert.equal(compiled.ok, true);
    const result = await executeProgram(compiled.wasm!, undefined, DEEP);
    assert.equal(result.ok, true, "the release build wraps: no trap, no trace");
    assert.equal(result.stackTrace, undefined);
  });
});
