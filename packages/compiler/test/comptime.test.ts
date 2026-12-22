import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  format,
  formatResult,
  instantiateRho,
} from "../src/index.js";

// The opt-in compile-time evaluation: `const NAME: T = comptime f(args);`
// (item 76). The wrapped call evaluates after every function body has
// checked, under the build's stated budgets (steps and call depth); the
// laws, each refused by name with E0239:
// - PURITY: the callee is a function this compile holds the source of, and
//   everything it reaches stays inside that world — no extern (the
//   binary-package law), no I/O, no clocks;
// - BUDGET: `[build.comptime]` max-steps / max-depth (defaults 4,000,000 / 256);
// - DETERMINISM: the wrap semantics and the IEEE float semantics match the
//   runtime's, and every trap-shaped failure refuses at compile time.
//
// The result rides the aggregate-constant family's lowering — a heap
// aggregate in the static pool, a scalar the folded family carries — and a
// callee nothing else calls tree-shakes away.
//
// Every program compiles through the real pipeline, runs in-process, and
// ends with zero live objects.

async function runMain(
  source: string,
  onStdout?: (text: string) => void,
  comptime?: { maxSteps?: number; maxDepth?: number },
): Promise<{ value: unknown; liveObjects: number }> {
  const result = compile(source, comptime !== undefined ? { build: { comptime } } : {});
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice(), onStdout);
  const value = instance.exports["main"] as () => unknown;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const out = value();
  return { value: out, liveObjects: live() };
}

async function expectMain(
  source: string,
  want: unknown,
  comptime?: { maxSteps?: number; maxDepth?: number },
): Promise<void> {
  const { value, liveObjects } = await runMain(source, undefined, comptime);
  if (typeof want === "bigint" || typeof want === "number" || typeof want === "boolean") {
    assert.equal(BigInt(value as number | bigint), BigInt(want as number | bigint));
  } else {
    assert.deepEqual(value, want);
  }
  assert.equal(liveObjects, 0, "leaked objects");
}

function expectDiags(
  source: string,
  want: Array<{ code: string; fragment: string }>,
  comptime?: { maxSteps?: number; maxDepth?: number },
): void {
  const result = check(source, comptime !== undefined ? { build: { comptime } } : {});
  assert.equal(result.ok, false, `expected the compile to fail: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
  for (const { code, fragment } of want) {
    const hit = result.diagnostics.find((d) => d.code === code && d.message.includes(fragment));
    assert.ok(
      hit !== undefined,
      `expected an ${code} naming '${fragment}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
    );
  }
}

describe("comptime constants", () => {
  it("a comptime table iterates without rebuilding", async () => {
    await expectMain(
      `fn build(n: i32) -> Array[i32] {
  let mut t: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    t.push(i * i);
    i += 1;
  }
  t
}
const SQUARES: Array[i32] = comptime build(8);
fn sum(xs: Array[i32]) -> i32 {
  let mut acc = 0;
  for v in xs {
    acc += v;
  }
  acc
}
fn main() -> i32 { sum(SQUARES) }`,
      140, // 0+1+4+...+49
    );
  });

  it("the result is a static pool object and the callee tree-shakes away", () => {
    let dropped: string[] | undefined;
    let constPool: number | undefined;
    const source = `fn build() -> Array[i32] {
  let mut t: Array[i32] = Array.new();
  t.push(7);
  t
}
const T: Array[i32] = comptime build();
fn main() -> i32 { T[0] }`;
    const result = compile(source, {
      build: { onReport: (r) => { dropped = r.dropped; constPool = r.constPoolBytes; } },
    });
    assert.equal(result.ok, true);
    assert.ok(dropped !== undefined);
    assert.ok(dropped.includes("build"), `the comptime callee must tree-shake away, dropped was ${JSON.stringify(dropped)}`);
    assert.ok(constPool !== undefined && constPool > 0, "the aggregate result rides the const pool");
  });

  it("a comptime recursion answers its value", async () => {
    await expectMain(
      `fn fib(n: i32) -> i64 {
  if n < 2 {
    n as i64
  } else {
    fib(n - 1) + fib(n - 2)
  }
}
const F20: i64 = comptime fib(20);
fn main() -> i64 { F20 }`,
      6765n,
    );
  });

  it("a recursion reaching the depth budget refuses, naming the ceiling", () => {
    expectDiags(
      `fn spin(n: i32) -> i32 {
  if n <= 0 {
    0
  } else {
    spin(n - 1) + 1
  }
}
const T: i32 = comptime spin(100000);
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "exceeded the call-depth budget" }],
      { maxDepth: 64 },
    );
  });

  it("a comptime struct array's fields read back", async () => {
    await expectMain(
      `struct Cell {
  weight: f64,
  flag: i32,
}
fn cells(n: i32) -> Array[Cell] {
  let mut t: Array[Cell] = Array.new();
  let mut i = 0;
  while i < n {
    t.push(Cell { weight: (i as f64) * 0.5, flag: i % 3 });
    i += 1;
  }
  t
}
const CELLS: Array[Cell] = comptime cells(6);
fn main() -> i32 { CELLS[4].flag + CELLS[2].weight as i32 }`,
      2, // flag 1 + weight 1.0
    );
  });

  it("a comptime struct array carries no per-mention allocation", async () => {
    const source = `struct Cell {
  a: i32,
}
fn cells() -> Array[Cell] {
  let mut t: Array[Cell] = Array.new();
  t.push(Cell { a: 1 });
  t
}
const CELLS: Array[Cell] = comptime cells();
fn main() -> i32 {
  let mut acc = 0;
  for c in CELLS {
    acc += c.a;
  }
  acc
}`;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 1);
    assert.equal(liveObjects, 0);
  });

  it("a comptime argument is the constant-expression family", async () => {
    await expectMain(
      `fn build(n: i32) -> i32 { n * n }
const BASE: i32 = 6;
const T: i32 = comptime build(BASE * 2);
fn main() -> i32 { T }`,
      144,
    );
    expectDiags(
      `fn id(x: i32) -> i32 { x }
const T: i32 = comptime id(x);
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "not a compile-time value" }],
    );
  });

  it("a comptime constant reads an earlier comptime constant", async () => {
    await expectMain(
      `fn id(x: i32) -> i32 { x }
const A: i32 = comptime id(3);
const B: i32 = comptime id(A * 2);
fn main() -> i32 { B }`,
      6,
    );
  });

  it("a comptime constant declared later is not readable by an earlier evaluation", () => {
    // The reader's body checks clean (every const registers before the
    // bodies), but at the drain the later comptime constant has no value
    // yet — the declaration-order law refuses with the pointed reason.
    expectDiags(
      `fn id(x: i32) -> i32 { x }
fn useLater() -> i32 { LATER }
const EARLY: i32 = comptime useLater();
const LATER: i32 = comptime id(2);
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "declaration order" }],
    );
  });

  it("the comptime prefix wraps one call, and only a constant initializer carries it", () => {
    expectDiags(
      `fn id() -> i32 { 1 }
const T: i32 = comptime id() + 1;
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "constant-initializer form" }],
    );
    // `comptime` with nothing after it is the parser's refusal (an expression
    // is expected); the checker's shape law answers a wrapped non-call.
    expectDiags(
      `fn id() -> i32 { 1 }
const T: i32 = comptime id;
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "wraps one call" }],
    );
    expectDiags(
      `fn id(x: i32) -> i32 { x }
fn main() -> i32 { comptime id(1) }`,
      [{ code: "E0239", fragment: "constant-initializer form" }],
    );
  });

  it("an impure builtin refuses by name (the purity law)", () => {
    expectDiags(
      `fn boom() -> i32 {
  print("x");
  1
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "the builtin 'print'" }],
    );
    expectDiags(
      `fn boom() -> i32 {
  let mut m: Map[i32, i32] = Map.new();
  m.set(1, 2);
  m.get(1).unwrapOr(0)
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "Map.new" }],
    );
  });

  it("an extern (binary-package) callee refuses by name", () => {
    expectDiags(
      `extern "rho_clock" fn now() -> f64;
const T: f64 = comptime now();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "whose body the compiler does not hold" }],
    );
  });

  it("a trap-shaped failure refuses at compile time", () => {
    expectDiags(
      `fn boom() -> i32 { 1 / 0 }
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "divided by zero" }],
    );
    expectDiags(
      `fn boom() -> i32 {
  let t: Array[i32] = [1, 2, 3];
  t[7]
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "indexed out of bounds" }],
    );
    expectDiags(
      `fn boom() -> i32 {
  assert(1 == 2, "math broke");
  1
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "the assertion 'math broke' failed" }],
    );
  });

  it("the step budget bounds a runaway loop and the build's ceiling raises it", async () => {
    const source = `fn spin(n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += i;
    i += 1;
  }
  s
}
const T: i32 = comptime spin(500);
fn main() -> i32 { T }`;
    // 500 iterations refuse under a 1,000-step ceiling...
    expectDiags(source, [{ code: "E0239", fragment: "exceeded the step budget" }], { maxSteps: 1000 });
    // ...and compile under a raised one (the [build.comptime] max-steps law).
    await expectMain(source, 124750, { maxSteps: 100000 });
  });

  it("unsupported constructs refuse naming the construct", () => {
    expectDiags(
      `fn boom() -> i32 {
  let f = fn() -> i32 { 1 };
  f()
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "a closure" }],
    );
    expectDiags(
      `fn boom() -> i32 {
  loop {
    break;
  }
  1
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0239", fragment: "a loop expression" }],
    );
  });

  it("a comptime fn equals the runtime build bit for bit", async () => {
    // Float arithmetic runs in IEEE doubles both sides (f32 rounds after
    // every op — the wasm semantics) and the casts share the wrap law, so
    // the same source function's two builds agree exactly.
    const source = `fn build(n: i32) -> Array[f64] {
  let mut t: Array[f64] = Array.new();
  let mut i = 0;
  while i < n {
    t.push((i as f64) * 0.25 - 1.0);
    i += 1;
  }
  t
}
const TABLE: Array[f64] = comptime build(32);
fn main() -> i32 {
  let runtime = build(32);
  let mut mismatches = 0;
  for i, v in runtime {
    if v != TABLE[i] {
      mismatches += 1;
    }
  }
  mismatches
}`;
    const { value } = await runMain(source);
    assert.equal(value, 0, "the comptime table must equal the runtime-built one bit for bit");
  });

  it("the formatter prints the comptime form canonically and never loses it", () => {
    const source = `fn build() -> Array[i32] {
  Array.new()
}
const T: Array[i32] = comptime build();
fn main() -> i32 { 0 }
`;
    const out = format(source);
    assert.ok(out.includes("= comptime build()"), `the comptime form must survive a format: ${JSON.stringify(out)}`);
    const again = format(out);
    assert.equal(again, out, "fmt∘fmt is idempotent over the comptime form");
    const res = formatResult(source);
    assert.equal(res.unplacedComments, 0, "no comment placement loss");
  });
});
