/**
 * The host groups a page-side run binds, beyond the ones the other files
 * pin: the program environment answers the page's own program (the bare
 * program name as argv[0], no variables — a page has no command line), the
 * process surface ends a run at `exit` and answers the cancellation poll
 * with false (the page interrupts by terminating the worker), the browser
 * canvas maker answers undefined where the environment has no canvas at all
 * (the software-canvas fallback floor the host composes), and the recorded
 * net never answers an unrecorded url — the run still ends, and the
 * callback that waited for the delivery never fires.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { compileProgram, executeProgram } from "../src/core.js";
import { browserCanvasSurfaceMaker } from "../src/canvas.js";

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

describe("the page run's host groups", () => {
  it("the environment is the page's own program: one arg, no variables", async () => {
    const source = `extern "rho_env" fn envArgCount() -> i32;
extern "rho_env" fn envArgLen(i: i32) -> i32;
extern "rho_env" fn envArgByte(i: i32, j: i32) -> i32;
extern "rho_env" fn envPairCount() -> i32;

fn main() -> i32 {
  println("\${envArgCount()} \${envArgLen(0)} \${envArgByte(0, 0)} \${envPairCount()}");
  0
}
`;
    const result = await executeProgram(compileOk(source));
    assert.equal(result.ok, true, result.runtimeError);
    // argv[0] is the bare program name ("program.rho": count 1, length 11,
    // first byte 'p'), and the environment carries no variables.
    assert.equal(result.printed, "1 11 112 0\n");
    assert.equal(result.liveObjects, 0);
  });

  it("process.exit ends the run with the status as the reported failure", async () => {
    const source = `extern "rho_process" fn procExitHost(code: i32);

fn main() -> i32 {
  println("before");
  procExitHost(3);
  0
}
`;
    const result = await executeProgram(compileOk(source));
    assert.equal(result.ok, false);
    assert.equal(result.runtimeError, "rho module exited with status 3");
  });

  it("the cancellation poll answers false: the page interrupts by terminating the worker", async () => {
    const source = `extern "rho_process" fn cancelPoll() -> i32;

fn main() -> i32 {
  println("\${cancelPoll()}");
  0
}
`;
    const result = await executeProgram(compileOk(source));
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(result.printed, "0\n");
  });

  it("an unrecorded url's leftover ticket settles at the run's end sweep", async () => {
    const source = `extern "rho_fetch" async fn fetch(url: string) -> string;

fn main() -> i32 {
  fetch("https://rho.example/unrecorded", fn(r: Result[string, JsError]) -> unit {
    match r {
      Ok(v) => println("got \${v}"),
      Err(_) => println("refused — no recorded page by that name"),
    }
  });
  0
}
`;
    const result = await executeProgram(compileOk(source));
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(result.value, "0");
    assert.equal(
      result.printed,
      "refused — no recorded page by that name\n",
      "the run's end sweep settles the leftover ticket, and the Err arm runs then",
    );
    assert.equal(result.liveObjects, 0, "the sweep leaves nothing alive");
  });

  it("the browser canvas maker answers undefined where no canvas exists", () => {
    // This environment has neither an OffscreenCanvas nor a document, which
    // is exactly the non-browser embedder's shape: the maker answers
    // undefined and the host composes the deterministic software canvas in
    // its place.
    assert.equal(browserCanvasSurfaceMaker(8, 8), undefined);
  });
});
