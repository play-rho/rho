import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  format,
  formatResult,
  instantiateRho,
  parse,
} from "../src/index.js";

// `loop { BODY }` — the divergence loop, an expression:
// - `loop` is an expression like `if` and `match`; its value is the join of
//   its break exits (`break EXPR;` hands EXPR out, a bare `break` contributes
//   unit, all exits agree), and a loop no break targets answers the expected
//   type — the never-observed law. A body with no `break` anywhere (closures
//   excluded) is PROVEN diverging: code after it in the block is unreachable,
//   and a function or closure ending in such a loop owes no tail return.
// - Labels (`outer: loop { ... }`) and labeled `break`/`continue` resolve
//   through the same machinery `while` and `for` use; a labeled break never
//   carries a value. A lone identifier between `break` and the semicolon
//   resolves as a label when an enclosing loop carries it, and otherwise it
//   is the value the break hands out.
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

function expectDiag(source: string, message: string, code: string, start?: number): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${message}' in: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  assert.equal(hit.code, code, `wrong code for '${message}'`);
  if (start !== undefined) {
    assert.equal(hit.start, start, `wrong span start for '${message}'`);
  }
}

describe("loop: runs, exits through break and return", () => {
  expectMain(
    "fn main() -> i32 {\n  let mut n = 0;\n  loop {\n    if n >= 4 {\n      break;\n    }\n    n = n + 1;\n  }\n  n\n}\n",
    4,
  );

  expectMain(
    // Exit by return from deep inside the body; no break anywhere in the
    // loop, so the function owes no tail return.
    "fn spin(pump: i32) -> i32 {\n  loop {\n    let x = pump * 2;\n    if x > 10 {\n      return x;\n    }\n  }\n}\nfn main() -> i32 {\n  spin(6)\n}\n",
    12,
  );

  expectMain(
    // A genuinely diverging loop (`loop {}`) after a conditional return: the
    // checker accepts the missing tail, the run never reaches it.
    "fn stopAt(n: i32) -> i32 {\n  if n > 0 {\n    return n;\n  }\n  loop {}\n}\nfn main() -> i32 {\n  stopAt(5)\n}\n",
    5,
  );

  expectMain(
    // A diverging loop can end a closure body too (same fall-through law).
    "fn main() -> i32 {\n  let f = fn() -> i32 {\n    loop {}\n  };\n  let g = fn() -> i32 { 7 };\n  if false {\n    return f();\n  }\n  g()\n}\n",
    7,
  );
});

describe("loop: labels and nested exits", () => {
  expectMain(
    // `break outer` from inside a nested inner loop.
    "fn main() -> i32 {\n  let mut k = 0;\n  outer: loop {\n    inner: loop {\n      if k >= 3 {\n        break;\n      }\n      k = k + 1;\n    }\n    if k > 10 {\n      break outer;\n    }\n    k = k + 100;\n  }\n  k\n}\n",
    103,
  );

  expectMain(
    // `continue outer` restarts the labeled loop.
    "fn main() -> i32 {\n  let mut n = 0;\n  let mut passes = 0;\n  outer: loop {\n    passes = passes + 1;\n    n = n + 1;\n    if n < 3 {\n      continue outer;\n    }\n    break;\n  }\n  n * 10 + passes\n}\n",
    33,
  );

  expectMain(
    // A loop with a labeled break inside a `while` loop, and a plain `loop`
    // beside a `while`: all three loop shapes share the machinery.
    "fn main() -> i32 {\n  let mut total = 0;\n  while total < 2 {\n    loop {\n      total = total + 1;\n      break;\n    }\n  }\n  total * 10\n}\n",
    20,
  );
});

describe("loop: divergence law edges", () => {
  it("a loop whose only exit is a bare break hands out unit", () => {
    // The join of the loop's exits is unit (the bare break), so the tail
    // refuses to answer i32.
    const result = check("fn f() -> i32 {\n  loop {\n    break;\n  }\n}\nfn main() -> i32 { 0 }\n");
    assert.ok(
      result.diagnostics.some((d) =>
        d.message === "function body: expected 'i32', found 'unit'"),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a break in a nested INNER loop leaves the outer loop proven diverging", () => {
    // The inner break exits the inner loop; no break targets the outer one,
    // so the outer never falls out and owes no tail return — the resolved
    // break targets answer exactly, the same law the loop's own type uses.
    const result = check(
      "fn f() -> i32 {\n  loop {\n    loop {\n      break;\n    }\n  }\n}\nfn main() -> i32 { 0 }\n",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a loop beside other statements is a discarded statement; the body owes its return", () => {
    // A loop FOLLOWED by a statement is the discarded-expression form (the
    // conservative divergence scan governs the must-return law); a loop at
    // block end is the tail, so it answers the function's return type.
    const result = check("fn f() -> i32 {\n  loop {\n    break 3;\n  }\n  0\n}\nfn main() -> i32 { f() }\n");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const result2 = check("fn f() -> i32 {\n  let x = 1;\n  loop {\n    break 3;\n  }\n}\nfn main() -> i32 { 0 }\n");
    assert.equal(result2.ok, true, JSON.stringify(result2.diagnostics));
  });

  it("a break inside a closure does not count against the enclosing loop", () => {
    // The closure's break belongs to the closure's own (missing) loop — the
    // checker refuses the break at the closure, and the OUTER loop still
    // proves divergent (no tail return owed), which the closure-error-free
    // second source pins directly.
    const withClosureBreak = check(
      "fn f() -> i32 {\n  loop {\n    let g = fn() {\n      break;\n    };\n  }\n}\nfn main() -> i32 { 0 }\n",
    );
    assert.ok(
      withClosureBreak.diagnostics.some((d) => d.message === "'break' outside of a loop"),
      "the closure has no loop of its own",
    );
    const result = check(
      "fn f() -> i32 {\n  loop {\n    let g = fn() -> i32 { 1 };\n  }\n}\nfn main() -> i32 { 0 }\n",
    );
    assert.equal(
      result.diagnostics.length,
      0,
      `closure bodies excluded from the divergence scan: ${JSON.stringify(result.diagnostics)}`,
    );
  });

  it("dead code after a proven-diverging loop still type-checks", () => {
    const result = check("fn f() -> i32 {\n  loop {}\n  1\n}\nfn main() -> i32 { f() }\n");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a diverging loop lets a value-carrying if/else branch beside it type", () => {
    // `loop {}` is a diverging STATEMENT, so a block holding it types as the
    // expected type — here the then-branch adopts i32 without a tail.
    const result = check(
      "fn f(n: i32) -> i32 {\n  let x = if n > 0 {\n    loop {}\n  } else {\n    5\n  };\n  x\n}\nfn main() -> i32 { f(1) }\n",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("loop: refusals, exactly worded", () => {
  it("`loop` as an identifier is the keyword rule now", () => {
    expectDiag("fn main() -> i32 {\n  let loop = 1;\n  0\n}\n", "expected variable name, found 'loop'", "E0100");
  });

  it("a lone identifier that names no label speaks in the label voice", () => {
    expectDiag(
      "fn main() -> i32 {\n  loop {\n    break missing;\n  }\n}\n",
      "'break' label 'missing' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it — a lone identifier that names no label is the value the break hands out",
      "E0208",
    );
  });

  it("a `break` with a value inside a `while` names the loop spelling", () => {
    expectDiag(
      "fn main() -> i32 {\n  while true {\n    break 5;\n  }\n}\n",
      "a 'break' with a value needs a 'loop': 'while' and 'for' exit with no value — hand the result out of 'loop { ... break EXPR; ... }'",
      "E0208",
    );
  });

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

  it("`break 5;` is the value form now, inside a loop", () => {
    const result = check("fn main() -> i32 {\n  let v = loop { break 5; };\n  v\n}\n");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a duplicate label is refused like on while/for", () => {
    expectDiag(
      "fn main() -> i32 {\n  a: while false {\n    a: loop {\n      break;\n    }\n  }\n}\n",
      "label 'a' is already used by an enclosing loop; label names must be unique down the nesting",
      "E0208",
    );
  });
});

describe("loop: formatter", () => {
  it("prints loop and its label back, idempotently", () => {
    const src =
      "fn main() -> i32 {\n  let mut k = 0;\n  outer: loop {\n    k = k + 1;\n    if k > 2 {\n      break;\n    }\n  }\n  loop {}\n  k\n}\n";
    const once = format(src);
    assert.equal(formatResult(src).unplacedComments, 0);
    assert.ok(once.includes("outer: loop {"), once);
    assert.ok(once.includes("loop {}"), once);
    assert.equal(format(once), once, "fmt-of-fmt idempotent");
    const result = compile(once);
    assert.equal(result.ok, true, "formatted output compiles");
  });

  it("never loses a comment around a loop", () => {
    const src =
      "fn main() -> i32 {\n  // before the loop\n  loop {\n    // inside the body\n    break; // tail comment\n  }\n  // after\n  0\n}\n";
    const once = format(src);
    assert.equal(formatResult(src).unplacedComments, 0, "all comments placed");
    for (const c of ["// before the loop", "// inside the body", "// tail comment", "// after"]) {
      assert.ok(once.includes(c), `kept ${c}`);
    }
    assert.equal(format(once), once);
  });

  it("loop parses (the keyword reservation did not strand identifiers)", () => {
    const parsed = parse("fn main() -> i32 {\n  loop {}\n}\n");
    assert.equal(parsed.diagnostics.length, 0);
    const stmt = parsed.module.items[0];
    assert.ok(stmt !== undefined);
  });
});
