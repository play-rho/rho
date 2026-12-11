import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  lowerModule,
  insertRc,
  verifyRcBalance,
  rcBalanceDiagnostics,
  compileWithForcedRcVerify,
} from "../src/index.js";

/**
 * The RC balance verifier is the internal invariant check over the deterministic
 * RC pass: for a program that went through `insertRc` it must stay silent, and
 * when it does fire it must produce usable diagnostics — a function name, a
 * message, and an `E0900` diagnostic with a whole-module span through
 * `rcBalanceDiagnostics`. These tests exercise the failure side by feeding the
 * verifier IR that deliberately did not go through RC insertion (every heap
 * load is then missing its dup), so the contract is pinned without waiting for
 * an actual RC-pass bug to produce it.
 */
describe("rc: balance verifier failure contract", () => {
  it("accepts the output of the real pipeline (insertRc then verify)", () => {
    const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    insertRc(ir);
    const verify = verifyRcBalance(ir);
    assert.deepEqual(verify.diagnostics, [], "a balanced module must verify cleanly");
    assert.equal(verify.ok, true);
  });

  it("flags pre-RC IR (heap loads without dup) with named, per-function diagnostics", () => {
    const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    const verify = verifyRcBalance(ir);
    assert.equal(verify.ok, false, "IR without rc-insert cannot balance");
    assert.ok(verify.diagnostics.length > 0, "expected at least one verifier diagnostic");
    for (const d of verify.diagnostics) {
      assert.equal(d.func, "main", "verifier diagnostics name the function");
      assert.equal(typeof d.message, "string");
      assert.ok(d.message.length > 0);
    }
    assert.ok(
      verify.diagnostics.some((d) => d.message.includes("heap loadLocal survived rc-insert")),
      `expected the missing-dup diagnostic, got: ${JSON.stringify(verify.diagnostics)}`,
    );
  });

  it("rcBalanceDiagnostics maps verifier failures to E0900 errors at the function's span", () => {
    const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
    const ir = lowerModule(res);
    const verify = verifyRcBalance(ir);
    const mapped = rcBalanceDiagnostics(verify);
    assert.equal(mapped.length, verify.diagnostics.length, "one E0900 per verifier diagnostic");
    for (let i = 0; i < mapped.length; i++) {
      const d = mapped[i]!;
      const v = verify.diagnostics[i]!;
      assert.equal(d.code, "E0900");
      assert.equal(d.severity, "error");
      // The lowerer records each function's declaration span, so the mapped
      // diagnostic points at the offending function; the (0, 0) file-start
      // fallback applies only when no span was recorded (pinned in
      // compiler.test.ts).
      assert.equal(d.start, v.span?.start ?? 0);
      assert.equal(d.end, v.span?.end ?? 0);
      assert.ok(d.message.startsWith("internal RC balance error in 'main': "), d.message);
      assert.ok(d.message.endsWith(v.message), "the verifier text is quoted");
    }
  });

  it("compile's tripwire branch returns ok:false with E0900 diagnostics merged in", () => {
    // No rho source can drive `compile` into the tripwire: the deterministic
    // RC pass must balance, so the verifier firing means a compiler bug. The
    // failure shape is pinned through the test-only injection point, using a
    // genuinely failing verifier result (the verifier run over pre-RC IR,
    // which cannot balance).
    const source = 'struct W {} fn main() -> i32 { let s = "x"; return s.len(); }';
    const clean = compile(source);
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    assert.ok(
      clean.diagnostics.some((d) => d.severity === "warning"),
      "the source carries a field-less-struct warning, so the merge below is real",
    );

    const checked = check(source);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const failing = verifyRcBalance(lowerModule(checked));
    assert.equal(failing.ok, false, "pre-RC IR cannot balance, so this is a real failure result");

    const result = compileWithForcedRcVerify(checked, failing);
    assert.equal(result.ok, false, "the tripwire must fail the compile");
    assert.equal(result.wasm, undefined, "no wasm is emitted past the tripwire");
    assert.equal(result.rcVerify, failing);
    assert.ok(result.ir, "the IR is still returned for debugging");

    // The checker's own diagnostics (here: the warning) come first, then one
    // E0900 per verifier diagnostic, with the documented message shape.
    assert.equal(result.diagnostics.length, checked.diagnostics.length + failing.diagnostics.length);
    const e0900 = result.diagnostics.filter((d) => d.code === "E0900");
    assert.equal(e0900.length, failing.diagnostics.length);
    for (const d of e0900) {
      assert.equal(d.severity, "error");
      assert.ok(d.message.startsWith("internal RC balance error in 'main': "), d.message);
    }
    assert.ok(
      result.diagnostics
        .slice(0, checked.diagnostics.length)
        .every((d, i) => d === checked.diagnostics[i]),
      "the checker's own diagnostics precede the E0900s, in order",
    );
    assert.equal(result.diagnostics[checked.diagnostics.length]!.code, "E0900");
  });
});
