import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  format,
  formatResult,
  instantiateRho,
} from "../src/index.js";

// `loop { ... break EXPR; ... }` — the loop EXPRESSION's value laws:
// - the loop's value is the join of its break exits (`break EXPR;` hands EXPR
//   out, a bare break contributes unit, all exits agree);
// - a loop no break targets answers the expected type (never-observed);
// - a heap-typed break value moves out leak-free (the loop-result local rides
//   the same RC discipline the match/if destinations do);
// - a labeled break never carries a value; `break label value` refuses
//   naming both spellings.
//
// Every program compiles through the real pipeline, runs in-process, returns
// an exact value and ends with zero live objects.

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

function expectDiag(source: string, message: string, code: string): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `wrong code for '${message}'`);
}

describe("loop value: runs, the join is the value", () => {
  expectMain(
    "fn main() -> i32 {\n  loop {\n    break 42;\n  }\n}\n",
    42,
  );

  expectMain(
    // Multiple exits, all i32: the join every exit agrees on.
    "fn main() -> i32 {\n  let mut k = 0;\n  loop {\n    k = k + 1;\n    if k * k >= 50 {\n      break k * k;\n    }\n    if k >= 20 {\n      break k;\n    }\n  }\n}\n",
    64,
  );

  expectMain(
    // The value rides the expected type: an annotated let guides the break's
    // literal.
    "fn main() -> i64 {\n  let v: i64 = loop { break 7; };\n  v\n}\n",
    7n,
  );

  expectMain(
    // A break value computed from loop-carried state.
    "fn main() -> i32 {\n  let mut acc = 0;\n  loop {\n    acc = acc + 2;\n    if acc >= 11 {\n      break acc;\n    }\n  }\n}\n",
    12,
  );

  expectMain(
    // The loop expression beside if/match: one uniform rule in every
    // position (initializer, arms, tail).
    "fn main() -> i32 {\n  let v = if true { loop { break 1; } } else { loop { break 2; } };\n  let w = match v {\n    1 => loop { break 10; },\n    _ => loop { break 20; },\n  };\n  v + w\n}\n",
    11,
  );
});

describe("loop value: heap values move out leak-free", () => {
  expectMain(
    // An Array handed out of the loop: the break site moves the owned
    // reference into the loop-result local, the loop's own temporaries die
    // inside, the caller owns exactly one reference.
    "fn build(n: i32) -> Array[i32] {\n  loop {\n    let mut row: Array[i32] = Array.new();\n    let mut k = 0;\n    while k < n {\n      row.push(k);\n      k += 1;\n    }\n    break row;\n  }\n}\nfn main() -> i32 {\n  let row = build(3);\n  row[0] + row[1] + row[2]\n}\n",
    3,
  );

  expectMain(
    // A struct handed out of the loop, read through its fields.
    "struct Pair { a: i32, b: string }\nfn main() -> i32 {\n  let p = loop {\n    break Pair { a: 3, b: \"three\" };\n  };\n  p.a\n}\n",
    3,
  );

  expectMain(
    // A string handed out of a loop the enclosing statement discards: the
    // throwaway loop-result local owns it, the run stays leak-free.
    "fn main() -> i32 {\n  loop {\n    break \"discarded\";\n  }\n  7\n}\n",
    7,
  );

  expectMain(
    // A heap value handed out through a LABELED exit path's neighbor: the
    // labeled break itself exits with no value, the valued exit moves.
    "fn main() -> i32 {\n  let s = loop {\n    let mut k = 0;\n    while k < 3 {\n      k = k + 1;\n    }\n    break \"kept\";\n  };\n  s.len()\n}\n",
    4,
  );

  expectMain(
    // A closure-captured loop value: the move crosses into the capture
    // table exactly once.
    "fn main() -> i32 {\n  let f = fn() -> Array[i32] {\n    loop {\n      let mut a: Array[i32] = Array.new();\n      a.push(5);\n      a.push(6);\n      break a;\n    }\n  };\n  let a = f();\n  a[0] + a[1]\n}\n",
    11,
  );
});

describe("loop value: never-observed and divergence", () => {
  expectMain(
    // No break targets the outer loop (the inner break exits the inner
    // loop): the outer's value is never observed, it answers i32.
    "fn spin(limit: i32) -> i32 {\n  let mut k = 0;\n  loop {\n    loop {\n      if k >= limit {\n        break;\n      }\n      k = k + 1;\n    }\n    return k;\n  }\n}\nfn main() -> i32 {\n  spin(4)\n}\n",
    4,
  );

  expectMain(
    // A diverging loop as an initializer: the dead read never runs, the
    // zeroed slot keeps the wasm valid.
    "fn main() -> i32 {\n  let v = 1;\n  if v > 0 {\n    return v;\n  }\n  let never: i32 = loop {};\n  never\n}\n",
    1,
  );
});

describe("loop value: refusals, exactly worded", () => {
  it("two breaks of different types refuse naming the join law", () => {
    expectDiag(
      "fn main() -> i32 {\n  let v = loop {\n    if true { break 1; }\n    break \"s\";\n  };\n  v\n}\n",
      "'break' value: expected 'i32', found 'string'",
      "E0208",
    );
  });

  it("a bare break beside a valued break refuses: every exit agrees", () => {
    expectDiag(
      "fn main() -> i32 {\n  let v = loop {\n    if true { break 1; }\n    break;\n  };\n  v\n}\n",
      "this 'break' exits with no value (unit), but an earlier 'break' handed out 'i32' — every exit of a 'loop' must agree on the value it hands out",
      "E0208",
    );
  });

  it("a valued break beside a bare one refuses at the valued site", () => {
    expectDiag(
      "fn main() -> i32 {\n  let v = loop {\n    break;\n    break 1;\n  };\n  v\n}\n",
      "'break' value: expected 'unit', found 'i32'",
      "E0208",
    );
  });

  it("a break with a value inside a while names the loop spelling", () => {
    expectDiag(
      "fn main() -> i32 {\n  while true {\n    break 5;\n  }\n  0\n}\n",
      "a 'break' with a value needs a 'loop': 'while' and 'for' exit with no value — hand the result out of 'loop { ... break EXPR; ... }'",
      "E0208",
    );
  });

  it("a break with a value inside a for names the loop spelling", () => {
    expectDiag(
      "fn main() -> i32 {\n  for x in [1] {\n    break x;\n  }\n  0\n}\n",
      "a 'break' with a value needs a 'loop': 'while' and 'for' exit with no value — hand the result out of 'loop { ... break EXPR; ... }'",
      "E0208",
    );
  });

  it("a labeled break with a value names both spellings", () => {
    const result = check(
      "fn main() -> i32 {\n  outer: loop {\n    break outer 5;\n  }\n}\n",
    );
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("a labeled break exits with no value — rho has no 'break outer value' form")),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a break value against the loop's expected type refuses once, at the break", () => {
    const result = check(
      "fn f() -> string {\n  let v: string = loop { break 1; };\n  v\n}\nfn main() -> i32 { 0 }\n",
    );
    assert.equal(
      result.diagnostics.length,
      1,
      JSON.stringify(result.diagnostics.map((d) => d.message)),
    );
    assert.ok(
      result.diagnostics[0]!.message.includes("expected 'string', found 'i32'"),
      result.diagnostics[0]!.message,
    );
  });
});

describe("loop value: formatter", () => {
  it("prints `break EXPR;` back, idempotently, comments intact", () => {
    const src =
      "fn main() -> i32 {\n  // before\n  let v = loop {\n    // inside\n    break 3; // tail\n  };\n  // after\n  v\n}\n";
    const once = format(src);
    assert.equal(formatResult(src).unplacedComments, 0, "all comments placed");
    assert.ok(once.includes("break 3;"), once);
    assert.equal(format(once), once, "fmt-of-fmt idempotent");
    const result = compile(once);
    assert.equal(result.ok, true, "formatted output compiles");
  });

  it("prints a statement-position loop without a semi, idempotently", () => {
    const src = "fn main() -> i32 {\n  let mut k = 0;\n  loop {\n    k = k + 1;\n    if k > 2 {\n      break;\n    }\n  }\n  k\n}\n";
    const once = format(src);
    assert.equal(format(once), once, "fmt-of-fmt idempotent");
    // The loop is block-like: its closing brace runs straight into the next
    // statement, no `;` after it.
    assert.ok(once.includes("  }\n  k\n"), once);
    assert.ok(!once.includes("};\n  k\n"), once);
  });
});
