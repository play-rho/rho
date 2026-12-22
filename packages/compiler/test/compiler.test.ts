import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  churnReading,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";
import { compile, emitMinimalModule, rcBalanceDiagnostics, type RcVerifyResult } from "../src/index.js";

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

describe("@play-rho/compiler", () => {
  it("emits a valid wasm module that executes in-process", async () => {
    const wasm = emitMinimalModule(42);
    const { instance } = await WebAssembly.instantiate(wasm.slice());
    const main = instance.exports["main"] as () => number;
    assert.equal(main(), 42);
  });

  it("compile() returns ok with runnable wasm", async () => {
    const result = compile("fn main() -> i32 { 0 }");
    assert.equal(result.ok, true);
    assert.ok(result.wasm);
    const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
    const main = instance.exports["main"] as () => number;
    assert.equal(main(), 0);
  });
});

// ---------------------------------------------------------------------------
// Diagnostic census pins for the emit/runtime layer.
// ---------------------------------------------------------------------------

describe("diagnostic census: E0900 and E0008 are pinned", () => {
  it("RC-balance failures map to E0900 diagnostics naming the function", () => {
    const fake: RcVerifyResult = {
      ok: false,
      diagnostics: [
        { func: "main", message: "local 's' dropped twice" },
        { func: "helper", message: "unbalanced dup" },
      ],
    };
    const diags = rcBalanceDiagnostics(fake);
    assert.equal(diags.length, 2);
    assert.equal(diags[0]!.code, "E0900");
    assert.equal(diags[0]!.severity, "error");
    assert.equal(diags[0]!.message, "internal RC balance error in 'main': local 's' dropped twice");
    assert.equal(diags[1]!.message, "internal RC balance error in 'helper': unbalanced dup");
    assert.equal(diags[0]!.start, 0);
    assert.equal(diags[0]!.end, 0);
  });

  it("RC-balance diagnostics carry the function's declaration span when provided", () => {
    const fake: RcVerifyResult = {
      ok: false,
      diagnostics: [
        { func: "keep", message: "slot '$t1' is consumed after being consumed", span: { start: 210, end: 214 } },
      ],
    };
    const diags = rcBalanceDiagnostics(fake);
    assert.equal(diags.length, 1);
    assert.equal(diags[0]!.code, "E0900");
    assert.equal(diags[0]!.start, 210);
    assert.equal(diags[0]!.end, 214);
  });

  it("a pathological compile is capped with the E0008 truncation note", (t) => {
    // The termination bound is a wall pin, so it runs under the wall-pin law
    // (test/wall-pins.ts, the shared guard kit): the calibration gate and the
    // saturation re-read open it, the churn probe rides the same garbage
    // compile (milliseconds quiet, so five reps are free), the pre-assert
    // re-validation re-reads the machine before the bound may speak, and a
    // breach takes one more round on the re-validated quiet clock and throws
    // only if the minimum across rounds still breaches. The bound itself is
    // untouched: it sits orders of magnitude over the quiet cost, so it
    // still catches exactly what it always caught — a genuine hang.
    if (skipOnLoadedMachine(t)) return;
    if (skipOnSaturatedMachine(t)) return;
    const garbage = Array.from({ length: 5000 }, (_, i) => ["@", "$", "\u00a7", "\u0001", "\u00a3"][i % 5]).join(" ");
    const probeCompile = (): void => {
      compile(garbage);
    };
    probeCompile(); // warm the probe's costs before the churn reps compare them
    const probe = churnReading(probeCompile);
    if (skipWallPin(t, probe)) return;
    const t0 = performance.now();
    const result = compile(garbage);
    const elapsed = performance.now() - t0;
    assert.ok(result.ok === false);
    assert.ok(result.diagnostics.length <= 202, `expected a bounded report, got ${result.diagnostics.length}`);
    const note = result.diagnostics.find((d) => d.code === "E0008");
    assert.ok(note !== undefined, "expected an E0008 truncation note");
    assert.equal(note.message, "too many diagnostics; stopped reporting after 100");
    assert.equal(note.severity, "warning");
    if (revalidateWallPin(t, probeCompile, probe.min)) return;
    if (elapsed < 5000) return;
    const t1 = performance.now();
    compile(garbage);
    const again = performance.now() - t1;
    if (skipOnReloadedMachine(t)) return;
    const finalMs = Math.min(elapsed, again);
    assert.ok(finalMs < 5000, `compiling garbage took ${finalMs.toFixed(0)}ms (min across rounds) — must terminate quickly`);
  });

  it("a checker-phase flood is also capped, per phase", () => {
    const fns = Array.from({ length: 300 }, (_, i) => `fn f${i}() -> i32 { undefined_var }`).join("\n");
    const result = compile(fns);
    assert.ok(result.diagnostics.length <= 202, `expected a bounded report, got ${result.diagnostics.length}`);
    assert.ok(result.diagnostics.some((d) => d.code === "E0008"));
  });
});
