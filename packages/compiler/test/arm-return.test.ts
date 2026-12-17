import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  format,
  formatResult,
  instantiateRho,
} from "../src/index.js";

// `return` as a match arm's body — the survey's row 2:
// - `pat => return EXPR,` parses (no braces) and desugars into the exact
//   block arm the explicit spelling produces, so checker and lowerer see the
//   ordinary diverging arm;
// - a provably diverging arm contributes no value type to the match (the
//   same never-observed law an always-returning `if` branch follows) — the
//   wall was that even the EXPLICIT block spelling refused in value position;
// - exhaustiveness, coverage and unreachable-arm rules are unchanged.
//
// Every program compiles through the real pipeline, runs in-process, and
// ends with zero live objects.

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string): Promise<{ value: unknown; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => unknown;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, liveObjects: live() };
}

function expectMain(source: string, want: unknown): void {
  it(
    source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"))[0]?.trim() ?? "main",
    async () => {
      const { value, liveObjects } = await runMain(source);
      if (typeof want === "bigint" || typeof want === "number" || typeof want === "boolean") {
        assert.equal(BigInt(value as number | bigint), BigInt(want as number | bigint));
      } else {
        assert.deepEqual(value, want);
      }
      assert.equal(liveObjects, 0, "leaked objects");
    },
  );
}

describe("arm-return: the shorthand parses, types and runs", () => {
  expectMain(
    // The survey's own repro shape, now compiling AND running.
    "fn classify(n: i32) -> i32 {\n  let v = match n {\n    0 => return -1,\n    1 => 10,\n    _ => 20,\n  };\n  v\n}\nfn main() -> i32 {\n  classify(0) + classify(1) + classify(9)\n}\n",
    29,
  );

  expectMain(
    // Bare `return` in a UNIT fn: the arm value is never observed, so the
    // match itself is unit.
    "fn run(n: i32) {\n  match n {\n    0 => return,\n    _ => (),\n  }\n}\nfn main() -> i32 {\n  run(1);\n  5\n}\n",
    5,
  );

  expectMain(
    // A guarded shorthand arm: the guard may be false, the return runs only
    // on a true guard.
    "fn gate(n: i32) -> i32 {\n  match n {\n    9 if n > 5 => return 99,\n    _ => 1,\n  }\n}\nfn main() -> i32 {\n  gate(9) + gate(2)\n}\n",
    100,
  );

  expectMain(
    // The shorthand beside string-typed arms.
    "fn tier(n: i32) -> string {\n  match n {\n    0 => return \"empty\",\n    1 => \"basic\",\n    _ => \"normal\",\n  }\n}\nfn main() -> i32 {\n  if tier(0) == \"empty\" && tier(2) == \"normal\" { 1 } else { 0 }\n}\n",
    1,
  );
});

describe("arm-return: the never-observed type law", () => {
  it("a diverging BLOCK arm types beside value arms too (the pre-existing wall)", () => {
    const result = check(
      "fn f(n: i32) -> i32 {\n  let v = match n {\n    0 => { return 9; }\n    _ => 10,\n  };\n  v\n}\nfn main() -> i32 { f(1) }\n",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a diverging IF branch types beside a value branch", () => {
    const result = check(
      "fn f(n: i32) -> i32 {\n  let v = if n > 0 { return 1; } else { 5 };\n  v\n}\nfn main() -> i32 { f(2) }\n",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("arms that genuinely disagree still refuse", () => {
    const result = check(
      "fn f(n: i32) -> i32 {\n  let v = match n {\n    0 => 1,\n    _ => \"two\",\n  };\n  v\n}\nfn main() -> i32 { f(1) }\n",
    );
    assert.ok(
      result.diagnostics.some((d) =>
        d.message === "match arm types disagree: expected 'i32', found 'string'"),
      JSON.stringify(result.diagnostics),
    );
  });

  it("exhaustiveness still refuses with a diverging arm present", () => {
    const result = check(
      "enum E { A, B }\nfn f(e: E) -> i32 {\n  let v = match e {\n    E::A => return 1,\n  };\n  v\n}\nfn main() -> i32 { 0 }\n",
    );
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("match is not exhaustive")),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a return whose value mismatches the fn still refuses at the return", () => {
    const result = check(
      "fn f(n: i32) -> i32 {\n  let v = match n {\n    0 => return \"wrong\",\n    _ => 1,\n  };\n  v\n}\nfn main() -> i32 { f(1) }\n",
    );
    assert.ok(
      result.diagnostics.some((d) =>
        d.message === "return value: expected 'i32', found 'string'"),
      JSON.stringify(result.diagnostics),
    );
  });

  it("the shorthand rides inside a loop and still exits both", async () => {
    const { value, liveObjects } = await runMain(
      "fn find(limit: i32) -> i32 {\n  let mut n = 0;\n  loop {\n    if n >= limit {\n      match n {\n        0 => return -1,\n        _ => return n,\n      }\n    }\n    n = n + 1;\n  }\n}\nfn main() -> i32 {\n  find(4)\n}\n",
    );
    assert.equal(value, 4);
    assert.equal(liveObjects, 0);
  });
});

describe("arm-return: formatter", () => {
  it("prints the shorthand back in the written shape, idempotently", () => {
    const src =
      "fn f(n: i32) -> i32 {\n  match n {\n    0 => return -1,\n    1 => { return 8; }\n    _ => 10,\n  }\n}\nfn main() -> i32 { f(1) }\n";
    const once = format(src);
    assert.equal(formatResult(src).unplacedComments, 0);
    assert.ok(once.includes("0 => return -1,"), "the shorthand stays shorthand");
    assert.ok(once.includes("return 8;"), "the explicit block arm keeps its braces");
    assert.ok(!once.includes("0 => {"), "the shorthand did not grow braces");
    assert.equal(format(once), once, "fmt-of-fmt idempotent");
    const result = compile(once);
    assert.equal(result.ok, true, "formatted output compiles");
  });
});
