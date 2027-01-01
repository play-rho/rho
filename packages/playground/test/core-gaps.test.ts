/**
 * The run wiring's edges, over the real compiler: `withExecution`'s join law
 * (the site's page code calls it directly with its own execution halves),
 * the lazy compiler-bundle seam (`loadCompiler`/`compilerUrl` — the live
 * benchmark's load path), and the boundary shapes of a run: an empty source,
 * a program that returns nothing, and an output far past one write call.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { compilerUrl, loadCompiler } from "../src/api.js";
import {
  compileProgram,
  executeProgram,
  locateDiagnostics,
  runProgram,
  withExecution,
  type ExecutionResult,
} from "../src/core.js";

describe("withExecution", () => {
  it("joins a clean compile with its run into one result", async () => {
    const compiled = compileProgram(api, "fn main() -> i32 {\n  6 * 7\n}\n");
    assert.equal(compiled.ok, true);
    const execution: ExecutionResult = await executeProgram(compiled.wasm);
    const joined = withExecution(compiled, execution);
    assert.equal(joined.ok, true);
    assert.equal(joined.value, "42");
    assert.equal(joined.wasmBytes, compiled.wasm.length);
    assert.ok(
      joined.wasm === compiled.wasm,
      "the compile's module rides the result",
    );
    assert.deepEqual(joined.diagnostics, []);
    assert.ok(joined.compileMs >= 0);
    assert.ok((joined.runMs ?? Number.NaN) >= 0);
    assert.equal(joined.liveObjects, 0);
  });

  it("a failed compile reports its diagnostics alone, whatever the execution said", () => {
    const compiled = compileProgram(
      api,
      'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n',
    );
    assert.equal(compiled.ok, false);
    const joined = withExecution(compiled, { ok: true, value: "42" });
    assert.equal(joined.ok, false);
    assert.equal(joined.diagnostics.length, 1);
    assert.equal(joined.value, undefined, "a failed compile runs nothing");
    assert.equal(joined.wasm, undefined);
    assert.equal(joined.wasmBytes, undefined);
  });

  it("a clean compile with no execution at all is a failed result that still carries the module", () => {
    const compiled = compileProgram(api, "fn main() -> i32 {\n  1\n}\n");
    assert.equal(compiled.ok, true);
    const joined = withExecution(compiled, undefined);
    assert.equal(joined.ok, false);
    assert.equal(
      joined.wasmBytes,
      compiled.wasm.length,
      "the module is there to run again",
    );
    assert.ok(joined.wasm !== undefined);
    assert.deepEqual(joined.diagnostics, []);
  });
});

describe("the compiler bundle seam", () => {
  it("compilerUrl names a compiler.js beside the module that answers it", () => {
    const url = compilerUrl();
    assert.ok(
      url.endsWith("/compiler.js"),
      `the bundle url names compiler.js: ${url}`,
    );
    assert.notEqual(new URL(url), undefined, "the url parses as absolute");
  });

  it("loadCompiler loads a bundle by url and the api it returns compiles and runs", async () => {
    // The compiler bundle this workspace built, the way the site's pages
    // load it as its own script. A relative import would defeat the seam's
    // point: the function exists to take a URL a page resolved lazily.
    const bundle = new URL(
      "../../../compiler/dist/src/index.js",
      import.meta.url,
    );
    const loaded = await loadCompiler(bundle.href);
    const result = await runProgram(loaded, "fn main() -> i32 {\n  6 * 7\n}\n");
    assert.equal(result.ok, true);
    assert.equal(result.value, "42");
  });

  it("a bundle url that cannot be imported rejects with the loader's own error", async () => {
    // The negative row of the seam: a 404 (or a bundle that fails to parse)
    // surfaces as the import's rejection, so the page's catch owns the
    // failure — the seam wraps nothing, renames nothing.
    await assert.rejects(
      () => loadCompiler(new URL("./definitely-missing-bundle.mjs", import.meta.url).href),
      (err: unknown) => err instanceof Error,
    );
  });
});

describe("locateDiagnostics", () => {
  const source = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';

  it("maps offsets onto 1-based lines and columns, carrying the code and both ends", () => {
    // `  let x: i32 = "text";` — the string literal starts at line 2,
    // column 16, six characters wide.
    const at = source.indexOf('"text"');
    const located = locateDiagnostics(api, source, [
      { severity: "error", message: "mismatched types", start: at, end: at + 6, code: "E0208" },
    ]);
    assert.equal(located.length, 1);
    const row = located[0]!;
    assert.equal(row.severity, "error");
    assert.equal(row.message, "mismatched types");
    assert.equal(row.code, "E0208");
    assert.equal(row.line, 2);
    assert.equal(row.col, 16);
    assert.equal(row.endLine, 2);
    assert.equal(row.endCol, 22);
    assert.equal(row.start, at, "the raw offsets ride along for the callers that need them");
    assert.equal(row.end, at + 6);
  });

  it("a diagnostic without a code carries none, and a crossed span maps its end to the start", () => {
    const located = locateDiagnostics(api, source, [
      { severity: "warning", message: "style only", start: 0, end: 2 },
      { severity: "error", message: "crossed", start: 10, end: 4 },
    ]);
    assert.equal(located.length, 2);
    const [noCode, crossed] = located;
    assert.equal(noCode!.code, undefined, "no code, no key — the panel renders no badge");
    assert.equal(noCode!.line, 1);
    assert.equal(noCode!.col, 1);
    assert.equal(noCode!.endLine, 1);
    assert.equal(noCode!.endCol, 3);
    // The crossed span's position mapping clamps the end to the start (the
    // panel never renders a range walking backwards); the raw offsets ride
    // as the diagnostic spelled them.
    assert.equal(crossed!.endLine, crossed!.line);
    assert.equal(crossed!.endCol, crossed!.col);
    assert.equal(crossed!.end, 4, "the raw end stays the raw end");
    assert.equal(crossed!.start, 10);
  });
});

describe("run boundaries", () => {
  it("an empty source compiles clean and the run explains there is no main", async () => {
    const result = await runProgram(api, "");
    assert.equal(result.ok, false);
    assert.equal(result.noMain, true);
    assert.deepEqual(result.diagnostics, []);
  });

  it("a main that returns nothing reports the unit value", async () => {
    const result = await runProgram(
      api,
      'fn main() {\n  println("side effect");\n}\n',
    );
    assert.equal(result.ok, true);
    assert.equal(result.value, "()");
    assert.equal(result.printed, "side effect\n");
  });

  it("stdout far past one write call is collected in full, first line to last", async () => {
    const lines = 30000;
    const source = `fn main() -> i32 {
  let mut i = 0;
  while i < ${lines} {
    println("line \${i}");
    i += 1;
  }
  0
}
`;
    const result = await runProgram(api, source);
    assert.equal(result.ok, true, result.runtimeError);
    const printed = result.printed ?? "";
    const reported = printed.split("\n");
    reported.pop(); // the trailing newline's empty tail
    assert.equal(reported.length, lines);
    assert.equal(reported[0], "line 0");
    assert.equal(reported[reported.length - 1], `line ${lines - 1}`);
  });
});
