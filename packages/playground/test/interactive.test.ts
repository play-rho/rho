/**
 * The interactive stdin flavor of the run path: a `readLine()` that finds an
 * empty buffer suspends the module through the engine's JSPI pair, the
 * caller's `waitForLine` answers it, and a `null` answer closes stdin for
 * good. The site's run worker drives exactly this (`run-worker.ts`'s
 * `interactive` branch), with the page's terminal line answering each
 * request; here the engine that carries the pair (this one does — the tests
 * gate on it) drives it in-process, and the refusal an engine without the
 * pair must produce is pinned under a stubbed global.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import {
  compileProgram,
  executeProgramInteractive,
  jspiAvailable,
} from "../src/core.js";

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(source: string): Uint8Array {
  const compiled = compileProgram(api, source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed: ${compiled.diagnostics.map((d) => d.message).join("; ")}`,
  );
  return compiled.wasm;
}

describe("executeProgramInteractive", () => {
  // The suspension flow needs an engine that carries the JSPI pair; the
  // engines this toolchain targets (node >= 24 and the current browsers) do,
  // and a rarer one without it skips these named instead of failing.
  const gated = (t: { skip(message: string): void }): void => {
    if (!jspiAvailable()) t.skip("this engine carries no WebAssembly JSPI");
  };

  it("parks at a dry stdin, asks with the output so far, and finishes on the fed lines", async (t) => {
    gated(t);
    const source = `fn main() -> i32 {
  println("name?");
  let name = match readLine() { Option.Some(line) => line, Option.None => "stranger" };
  println("hello " + name);
  let extra = match readLine() { Option.Some(line) => line, Option.None => "" };
  name.len() + extra.len()
}
`;
    const asks: string[] = [];
    const lines = ["rho", "abc"];
    const result = await executeProgramInteractive(
      compileOk(source),
      (printed) => {
        asks.push(printed);
        return Promise.resolve(
          lines.length > 0 ? (lines.shift() as string) : null,
        );
      },
      source,
    );
    // The first ask rides the prompt; the second carries everything the run
    // had printed by then — the page shows the prompt beside the terminal
    // line it opens.
    assert.deepEqual(asks, ["name?\n", "name?\nhello rho\n"]);
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(result.value, "6");
    assert.equal(result.printed, "name?\nhello rho\n");
    assert.equal(result.liveObjects, 0);
  });

  it("a null answer closes stdin, and every later read answers end-of-input without asking", async (t) => {
    gated(t);
    const source = `fn main() -> i32 {
  let mut nones = 0;
  match readLine() { Option.None => { nones += 1; }, Option.Some(_) => {} };
  match readLine() { Option.None => { nones += 1; }, Option.Some(_) => {} };
  match readLine() { Option.None => { nones += 1; }, Option.Some(_) => {} };
  println("nones \${nones}");
  nones
}
`;
    let asks = 0;
    const result = await executeProgramInteractive(compileOk(source), () => {
      asks += 1;
      return Promise.resolve(null);
    });
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(
      asks,
      1,
      "only the first dry read suspends; a closed stdin is sticky",
    );
    assert.equal(result.value, "3");
    assert.equal(result.printed, "nones 3\n");
    assert.equal(result.liveObjects, 0);
  });

  it("a trap while parked decodes through the record with its site", async (t) => {
    gated(t);
    const source = `fn main() -> i32 {
  let line = match readLine() { Option.Some(l) => l, Option.None => "" };
  let zero = 0;
  7 / zero
}
`;
    const result = await executeProgramInteractive(
      compileOk(source),
      () => Promise.resolve("x"),
      source,
    );
    assert.equal(result.ok, false);
    assert.equal(
      result.runtimeError,
      "integer division fault (divisor 0) at 4:3",
    );
  });

  it("an engine without the JSPI pair refuses by name, and jspiAvailable says so", async () => {
    // The refusal exists for a race the caller cannot see (a feature-disabled
    // worker); the stub only borrows this engine's place to reach it. The
    // restored state is read back from the engine itself, so the test holds
    // on an engine without the pair too.
    const engine = WebAssembly as unknown as Partial<{
      promising: unknown;
      Suspending: unknown;
    }>;
    const pairPresent =
      typeof engine.promising === "function" &&
      typeof engine.Suspending === "function";
    assert.equal(jspiAvailable(), pairPresent);
    const real = globalThis.WebAssembly;
    const stripped: Record<string, unknown> = {};
    for (const name of Object.getOwnPropertyNames(real)) {
      if (name === "promising" || name === "Suspending") continue;
      const descriptor = Object.getOwnPropertyDescriptor(real, name);
      if (descriptor !== undefined)
        Object.defineProperty(stripped, name, descriptor);
    }
    Object.defineProperty(globalThis, "WebAssembly", {
      value: stripped,
      configurable: true,
      writable: true,
    });
    try {
      assert.equal(
        jspiAvailable(),
        false,
        "the detection reads the same global the run checks",
      );
      const result = await executeProgramInteractive(new Uint8Array(8), () =>
        Promise.resolve(null),
      );
      assert.equal(result.ok, false);
      assert.equal(
        result.runtimeError,
        "this engine cannot suspend a run at stdin (no WebAssembly JSPI)",
      );
    } finally {
      Object.defineProperty(globalThis, "WebAssembly", {
        value: real,
        configurable: true,
        writable: true,
      });
    }
    assert.equal(
      jspiAvailable(),
      pairPresent,
      "the global is restored after the stub",
    );
  });
});
