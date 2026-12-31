import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The `defer` statement's edge matrix, beyond the runtime exit walks the
 * example pin (tests/examples/defer.test.rho) and the trap-side pins
 * (unwind.test.ts) carry: the checker's five refusals — the two-act-form
 * law, the unit-operand capture law, the defaults law and the two shadow
 * laws — held to exact message, code and pointed span, and the runtime
 * laws no other suite runs (the closure body's own scope, the labeled
 * jumps out of nested loops, the for-loop's per-iteration registration,
 * the index-target capture, the natural-return order beside a Drop hook).
 *
 * Laws under test (spec/reference/statements.md, "Deferred actions"):
 * - `defer` carries a call or an assignment; every other spelling refuses.
 * - The operands evaluate at the `defer` (Go's law) and replay at every
 *   exit; a unit-typed operand has nothing the frame can hold, so it
 *   refuses (the exits would re-run the computation instead of replaying
 *   a capture).
 * - A deferred call carries every argument explicitly: trailing parameters
 *   answered by defaults would evaluate those defaults at the exits.
 * - A later binding in the same block may not shadow the name a deferred
 *   statement resolves when it fires — the write target of a deferred
 *   assignment, or the callee of a deferred call.
 * - The actions run last-registered first on every exit; a closure body is
 *   its own scope; a labeled jump out of nested loops replays every left
 *   block's actions, innermost first.
 */

/** Compile failure with one diagnostic carrying `message` exactly, its code `code`. */
function expectExactError(source: string, message: string, code = "E0208"): Diagnostic {
  const result = check(source);
  assert.equal(result.ok, false, `expected the program to be refused: ${source}`);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
  return hit;
}

/** Compile a program, run it, hold main's answer and the leak counter, and return the printed text. */
async function runMain(source: string, expected: number | bigint): Promise<string> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const chunks: string[] = [];
  const instance = await instantiateRho(result.wasm.slice(), (s) => chunks.push(s), () => null);
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
  return chunks.join("");
}

describe("defer: the two-action-form law", () => {
  it("a bare non-call expression refuses with the form law and the call-or-assignment fix", () => {
    const hit = expectExactError(
      `fn main() -> i32 { defer 1 + 2; return 0; }`,
      "a defer carries a call or an assignment — its action runs at every exit of the enclosing block; a bare expression has nothing to replay",
    );
    // The span points at the expression that has no replayable action.
    assert.ok(hit.end > hit.start, "the refusal spans the bare expression");
    assert.equal(hit.start, 25, "the span opens at the bare expression");
  });

  it("a control transfer has no replayable action either: the parser refuses the spelling", () => {
    // `defer return 1;` and `defer break;` die at the grammar (a control
    // transfer is already the language's own exit machinery), so the
    // refusal is the parse error, not the form law.
    for (const src of [
      `fn main() -> i32 { defer return 1; }`,
      `fn main() -> i32 { while true { defer break; } return 0; }`,
    ]) {
      const result = check(src);
      assert.equal(result.ok, false, `expected the program to be refused: ${src}`);
      assert.ok(
        result.diagnostics.some((d) => d.code === "E0100"),
        `expected a parse error in: ${JSON.stringify(result.diagnostics)}`,
      );
    }
  });
});

describe("defer: the unit-operand capture law", () => {
  it("a unit-typed argument refuses: nothing the frame can hold", () => {
    // The argument's type is unit where the parameter takes unit, so the
    // call type-checks — the capture law is the refusal's only ground.
    expectExactError(
      `fn g() {}
fn take(u: unit) -> i32 { return 0; }
fn main() -> i32 { defer take(g()); return 0; }`,
      "a defer's operands are captured at the defer and replayed at every exit — a unit-typed operand has nothing to capture, so the call would run twice",
    );
  });

  it("the assignment form refuses a unit value the same way", () => {
    expectExactError(
      `fn g() {}
fn main() -> i32 {
  let mut x = 1;
  defer x = g();
  return 0;
}`,
      "a defer's operands are captured at the defer and replayed at every exit — a unit-typed operand has nothing to capture, so the call would run twice",
    );
  });

  it("the receiver operand is captured like any other: a mut-method defer runs at the exit", async () => {
    // The receiver read is an operand the exits replay. The answer reads
    // the receiver BEFORE the exit bump runs (4), and the bump then writes
    // the shared object the borrowed receiver points at, so the caller's
    // later read sees 5.
    const lines = await runMain(
      `struct Tick { n: i32 }
impl Tick {
  fn bump(mut self) { self.n += 1; }
}
fn drive(mut t: Tick) -> i32 {
  defer t.bump();
  return t.n;
}
fn main() -> i32 {
  let t = Tick { n: 4 };
  return drive(t) * 10 + t.n;
}`,
      45,
    );
    assert.equal(lines, "");
  });
});

describe("defer: the defaults law", () => {
  it("a deferred call relying on parameter defaults refuses, naming the exits", () => {
    expectExactError(
      `fn g(a: i32, b: i32 = 5) -> i32 { return a + b; }
fn main() -> i32 { defer g(1); return 0; }`,
      "a deferred call carries every argument explicitly — trailing parameters answered by defaults would evaluate those defaults at the exits, not at the defer",
    );
  });

  it("the refusal's own fix compiles: the defaults written out at the defer", async () => {
    const lines = await runMain(
      `fn g(a: i32, b: i32 = 5) -> i32 { println("g"); return a + b; }
fn main() -> i32 {
  defer g(1, 5);
  println("body");
  return 0;
}`,
      0,
    );
    assert.equal(lines, "body\ng\n");
  });
});

describe("defer: the two shadow laws", () => {
  it("a later binding may not shadow a deferred assignment's target", () => {
    const hit = expectExactError(
      `fn main() -> i32 {
  let mut x = 1;
  defer x = 5;
  let x = 9;
  return x;
}`,
      "this binding shadows 'x', which a deferred assignment in this block writes — the defer's write lands at the block's exits, where this shadow would swallow it",
    );
    // The refusal points at the shadowing binding's name, not the defer.
    const src = `fn main() -> i32 {\n  let mut x = 1;\n  defer x = 5;\n  let x = 9;\n  return x;\n}`;
    const shadowName = src.indexOf("let x = 9") + 4;
    assert.equal(hit.start, shadowName, "the span names the shadowing binding's name");
  });

  it("a later binding may not shadow a deferred call's callee name", () => {
    expectExactError(
      `fn helper() -> i32 { return 1; }
fn main() -> i32 {
  defer helper();
  let helper = 5;
  return helper;
}`,
      "this binding shadows 'helper', which a deferred call in this block calls through — the exits would replay it against this shadow, not the function the defer checked",
    );
  });

  it("a defer after the shadowing binding is fine: the registration names what it means", () => {
    // The law guards the exits, not the spelling: a binding declared before
    // the `defer` that resolves against it is the ordinary case.
    const result = check(`fn main() -> i32 {
  let mut x = 1;
  let y = 9;
  defer x = y;
  return x;
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("defer: the closure body is its own scope", () => {
  it("a closure's defers run at the closure's exits, never the caller's", async () => {
    // The closure body registers and replays its own action per invocation;
    // the calling block's exits stay untouched by it.
    const lines = await runMain(
      `fn apply(f: () -> unit) -> i32 {
  f();
  f();
  return 0;
}
fn main() -> i32 {
  apply(fn() -> unit {
    println("cl-enter");
    defer println("cl-defer");
    println("cl-exit");
  });
  println("after-apply");
  return 0;
}`,
      0,
    );
    assert.equal(lines, "cl-enter\ncl-exit\ncl-defer\ncl-enter\ncl-exit\ncl-defer\nafter-apply\n");
  });

  it("a closure's early return replays the closure body's defers and hands the value out", async () => {
    const lines = await runMain(
      `fn apply(f: () -> i32) -> i32 { return f(); }
fn main() -> i32 {
  let r = apply(fn() -> i32 {
    defer println("in-closure");
    return 7;
  });
  println("back");
  return r;
}`,
      7,
    );
    assert.equal(lines, "in-closure\nback\n");
  });
});

describe("defer: labeled jumps out of nested loops", () => {
  it("a labeled break replays every left block's actions, innermost first", async () => {
    // The inner body registered twice (one per pass), the outer body once;
    // `break outer` leaves both blocks: the inner registrations replay
    // first, then the outer's.
    const lines = await runMain(
      `fn main() -> i32 {
  let mut i = 0;
  outer: while i < 3 {
    i += 1;
    defer println("outer-defer");
    let mut j = 0;
    while j < 5 {
      j += 1;
      defer println("inner-defer");
      if j == 2 { break outer; }
    }
  }
  println("after");
  return i;
}`,
      1,
    );
    assert.equal(lines, "inner-defer\ninner-defer\nouter-defer\nafter\n");
  });

  it("a labeled continue replays the left blocks' actions per abandoned pass", async () => {
    // Each `continue outer` ends the inner body (its two registrations) and
    // then the outer body's block (one registration) — three times over.
    const lines = await runMain(
      `fn main() -> i32 {
  let mut i = 0;
  outer: while i < 3 {
    i += 1;
    defer println("O");
    let mut j = 0;
    while j < 3 {
      j += 1;
      defer println("I");
      if j == 2 { continue outer; }
    }
  }
  return 0;
}`,
      0,
    );
    assert.equal(lines, "I\nI\nO\nI\nI\nO\nI\nI\nO\n");
  });

  it("a labeled break out of a for-loop body replays that iteration's captures", async () => {
    const lines = await runMain(
      `fn main() -> i32 {
  outer: for x in [1, 2] {
    defer println("OF");
    for y in [1, 2] {
      defer println("IF");
      break outer;
    }
  }
  println("DONE");
  return 0;
}`,
      0,
    );
    assert.equal(lines, "IF\nOF\nDONE\n");
  });
});

describe("defer: the plain break's replay", () => {
  it("a plain break with a value out of a loop body replays the body's action before the value escapes", async () => {
    // The unlabeled spelling of the labeled-jump law: the break value is
    // held while the loop body's registrations replay, then escapes as the
    // loop expression's value.
    const lines = await runMain(
      `fn f() -> i32 {
  let mut log = 0;
  let x = loop { defer log = 9; break 5; };
  log * 10 + x
}
fn main() -> i32 { let r = f(); println(r); r }`,
      95,
    );
    assert.equal(lines, "95\n");
  });

  it("a plain unit break out of a while body replays that pass's action", async () => {
    // A `break` with a value is loop-only ('while' and 'for' exit with no
    // value), so the while twin replays the pass's registration at the
    // break exit beside the per-pass exits the natural flow already runs.
    const lines = await runMain(
      `fn main() -> i32 {
  let mut i = 0;
  while i < 5 {
    i += 1;
    defer println("D");
    if i == 2 { break; }
  }
  println("after");
  return 0;
}`,
      0,
    );
    assert.equal(lines, "D\nD\nafter\n");
  });
});

describe("defer: the for-loop body registers per iteration", () => {
  it("each pass's exit replays that pass's action, after the body", async () => {
    const lines = await runMain(
      `fn main() -> i32 {
  for x in [1, 2, 3] {
    defer println("ITER");
    println("BODY");
  }
  return 0;
}`,
      0,
    );
    assert.equal(lines, "BODY\nITER\nBODY\nITER\nBODY\nITER\n");
  });
});

describe("defer: the index-target capture law", () => {
  it("the base and index capture at the defer; the write lands at the exit after the return value", async () => {
    // The index reads 0 when the `defer` runs; the later reassignment
    // changes the binding, never the captured operand. The exit write lands
    // after main's return value computes, so the caller sees the written
    // element and the answer read the pre-exit one.
    const result = compile(
      `fn write(mut xs: Array[i32]) -> i32 {
  let mut idx = 0;
  defer xs[idx] = 99;
  idx = 1;
  return xs[0] * 10 + xs[1];
}
fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(1);
  xs.push(2);
  let answer = write(xs);
  return answer * 100 + xs.get(0) * 10 + xs.get(1);
}`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const chunks: string[] = [];
    const instance = await instantiateRho(result.wasm!.slice(), (s) => chunks.push(s), () => null);
    const value = (instance.exports["main"] as () => number)();
    // answer = 12 (the read ran before the exit write); after the exit the
    // array holds [99, 2]: 12 * 100 + 99 * 10 + 2.
    assert.equal(value, 2192);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("defer: the natural return beside a Drop hook", () => {
  it("the block's actions run before the frame returns; the returned value drops at the caller's scope end", async () => {
    const lines = await runMain(
      `struct Box { v: i32 }
impl Drop for Box {
  fn drop(mut self) { println("drop 9"); }
}
fn make() -> Box {
  defer println("defer-in-make");
  return Box { v: 9 };
}
fn main() -> i32 {
  let b = make();
  println("got");
  return 0;
}`,
      0,
    );
    assert.equal(lines, "defer-in-make\ngot\ndrop 9\n");
  });
});

describe("defer: the async frame law", () => {
  it("a defer inside an async fn refuses with the frame law, at the defer statement", () => {
    // The registration law holds per wasm frame; an async fn's suspension
    // ends the step's frame, so a registration would neither fire at the
    // completion nor keep its captured operands. The async law speaks
    // before the form or capture laws see the statement.
    const hit = expectExactError(
      [
        'extern "host" async fn work(n: i32) -> i32;',
        "async fn one() -> i32 {",
        "  defer work(2);",
        "  return 0;",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "'defer' has no form inside an async fn — a suspension ends the step's frame, so the registration would neither fire at the completion nor keep its captured operands; run the effect before the await or inside the completion's continuation",
      "E0316",
    );
    // The span covers the whole defer statement, semicolon included.
    assert.equal(hit.start, 70, "the span opens at the 'defer' keyword");
    assert.equal(hit.end, 84, "the span closes after the statement's semicolon");
  });
});
