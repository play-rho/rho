import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  compileProject,
  format,
  formatResult,
  instantiateRho,
} from "../src/index.js";

// The opt-in compile-time evaluation: `const NAME: T = comptime f(args);`
// The wrapped call evaluates after every function body has
// checked, under the build's stated budgets (steps and call depth); the
// laws, each refused by name with E0211:
// - PURITY: the callee is a function this compile holds the source of, and
//   everything it reaches stays inside that world — no extern (the
//   binary-package law), no I/O, no clocks;
// - BUDGET: `[build.comptime]` max-steps / max-depth (defaults 4,000,000 / 128;
//   the depth default is the measured honest ceiling — see
//   COMPTIME_DEFAULT_MAX_DEPTH's comment — and where the host's stack runs
//   out before any budget, the drain answers the standard E0211 instead of
//   crashing);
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
      [{ code: "E0211", fragment: "exceeded the call-depth budget" }],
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
      [{ code: "E0211", fragment: "not a compile-time value" }],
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
      [{ code: "E0211", fragment: "declaration order" }],
    );
  });

  it("the comptime prefix wraps one call, and only a constant initializer carries it", () => {
    expectDiags(
      `fn id() -> i32 { 1 }
const T: i32 = comptime id() + 1;
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "constant-initializer form" }],
    );
    // `comptime` with nothing after it is the parser's refusal (an expression
    // is expected); the checker's shape law answers a wrapped non-call.
    expectDiags(
      `fn id() -> i32 { 1 }
const T: i32 = comptime id;
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "wraps one call" }],
    );
    expectDiags(
      `fn id(x: i32) -> i32 { x }
fn main() -> i32 { comptime id(1) }`,
      [{ code: "E0211", fragment: "constant-initializer form" }],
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
      [{ code: "E0211", fragment: "the builtin 'print'" }],
    );
    expectDiags(
      `fn boom() -> i32 {
  let mut m: Map[i32, i32] = Map.new();
  m.set(1, 2);
  m.get(1).unwrapOr(0)
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "Map.new" }],
    );
  });

  it("an extern (binary-package) callee refuses by name", () => {
    expectDiags(
      `extern "rho_clock" fn now() -> f64;
const T: f64 = comptime now();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "whose body the compiler does not hold" }],
    );
  });

  it("a trap-shaped failure refuses at compile time", () => {
    expectDiags(
      `fn boom() -> i32 { 1 / 0 }
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "divided by zero" }],
    );
    expectDiags(
      `fn boom() -> i32 {
  let t: Array[i32] = [1, 2, 3];
  t[7]
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "indexed out of bounds" }],
    );
    expectDiags(
      `fn boom() -> i32 {
  assert(1 == 2, "math broke");
  1
}
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "the assertion 'math broke' failed" }],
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
    expectDiags(source, [{ code: "E0211", fragment: "exceeded the step budget" }], { maxSteps: 1000 });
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
      [{ code: "E0211", fragment: "a closure" }],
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
      [{ code: "E0211", fragment: "a loop expression" }],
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

  it("leaves adapted literals and f32 rounding equal to the runtime, bit for bit", async () => {
    // The constant folder and the runtime lowering must agree on literal
    // adaptation (an unsuffixed int in a float context is that float) and on
    // f32 rounding (every f32 leaf and operation rounds once). The scalar
    // `y / 2.0.floor()` shape is the non-vector analog of the powF64x2
    // division-before-method-chain expression: both builds answer 1.5.
    const cases: Array<{ name: string; fn: string; ty: string; ct: string; rt: string; bits: string }> = [
      {
        name: "division before a method chain, adapted int argument",
        fn: "fn f(y: f64) -> f64 { y / 2.0.floor() }",
        ty: "f64",
        ct: "f(3)",
        rt: "f(3.0)",
        bits: "4609434218613702656", // 1.5
      },
      {
        name: "division before a method chain, float argument",
        fn: "fn f(y: f64) -> f64 { y / 2.0.floor() }",
        ty: "f64",
        ct: "f(3.0)",
        rt: "f(3.0)",
        bits: "4609434218613702656", // 1.5
      },
      {
        name: "adaptive int literal in the callee body",
        fn: "fn f(y: f64) -> f64 { y + 1 }",
        ty: "f64",
        ct: "f(3.0)",
        rt: "f(3.0)",
        bits: "4616189618054758400", // 4.0
      },
      {
        name: "f32 sum rounds each operand and the result",
        fn: "fn f(a: f32, b: f32) -> f32 { a + b }",
        ty: "f32",
        ct: "f(1.1f32, 2.2f32)",
        rt: "f(1.1f32, 2.2f32)",
        bits: "1079194420",
      },
      {
        name: "f32 chain rounds every operation",
        fn: "fn f(a: f32) -> f32 { (a + 1.0f32) + 1.0f32 }",
        ty: "f32",
        ct: "f(16777216.0f32)",
        rt: "f(16777216.0f32)",
        bits: "1266679808",
      },
    ];
    for (const c of cases) {
      let ctOut = "";
      await runMain(
        `${c.fn}\nconst C: ${c.ty} = comptime ${c.ct};\nfn main() -> i32 { println(C.toBits() as i64); 0 }\n`,
        (chunk) => {
          ctOut += chunk;
        },
      );
      let rtOut = "";
      await runMain(
        `${c.fn}\nfn main() -> i32 { let C: ${c.ty} = ${c.rt}; println(C.toBits() as i64); 0 }\n`,
        (chunk) => {
          rtOut += chunk;
        },
      );
      assert.equal(ctOut.trim(), c.bits, `${c.name}: comptime bits`);
      assert.equal(ctOut.trim(), rtOut.trim(), `${c.name}: comptime equals runtime`);
    }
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

  it("refuses the statement form: comptime names a whole constant initializer (E0211)", () => {
    // A comptime prefix reached inside a body is the form-misuse refusal,
    // spanned on the whole wrapped expression — the wrap's own spelling is
    // the whole initializer, never a statement's evaluation.
    const source = "fn build() -> i32 { return 7; }\nfn main() -> i32 { comptime build(); return 0; }";
    const message =
      "comptime is a constant-initializer form — write the whole initializer as 'const NAME: T = comptime f(...);' (E0211)";
    const hit = check(source).diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(check(source).diagnostics)}`);
    assert.equal(hit.code, "E0211");
    const start = source.indexOf("comptime build()");
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + "comptime build()".length);
  });
});

// -- the audit's edges: recursion shapes, modules, strings, budgets, and the
//    fixed-array family --
//
// Five surfaces the original pins never exercised: MUTUAL recursion through
// the depth budget, the callee reading ANOTHER MODULE's constants (its own
// and, in its body, a qualified one), the STRING family (whole-string
// values move, the concatenation form refuses), FIXED arrays of value
// structs landing in a constant initializer (the evaluator's index reads
// and writes need the checker's typeOf records, and the evaluator's copy
// law must match the runtime's member-wise copy), and the budget's STEP
// ACCOUNTING (the exact thresholds a 256-entry table build rides).

/** Compile+run a project over an in-memory module map, asserting a clean run. */
async function runProject(
  main: string,
  map: Record<string, string>,
): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(main, {
    resolve: (candidate: string) => map[candidate] ?? null,
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => d.message))}`,
  );
  assert.ok(project.result.wasm, "expected wasm output");
  assert.ok(project.result.rcVerify?.ok, "RC balance verification failed");
  const instance = await instantiateRho(project.result.wasm.slice());
  const value = (instance.exports["main"] as () => number | bigint)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { value, live };
}

describe("comptime: recursion shapes and the depth budget", () => {
  it("mutual recursion answers through the depth budget's ordinary frames", async () => {
    await expectMain(
      `fn isEven(n: i32) -> bool {
  if n == 0 {
    true
  } else {
    isOdd(n - 1)
  }
}
fn isOdd(n: i32) -> bool {
  if n == 0 {
    false
  } else {
    isEven(n - 1)
  }
}
const E10: bool = comptime isEven(10);
const O7: bool = comptime isOdd(7);
fn main() -> i32 {
  if E10 && O7 {
    1
  } else {
    0
  }
}`,
      1,
    );
  });

  it("mutual recursion past the call-depth ceiling refuses naming the budget", () => {
    expectDiags(
      `fn isEven(n: i32) -> bool {
  if n == 0 {
    true
  } else {
    isOdd(n - 1)
  }
}
fn isOdd(n: i32) -> bool {
  if n == 0 {
    false
  } else {
    isEven(n - 1)
  }
}
const E: bool = comptime isEven(100000);
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "exceeded the call-depth budget" }],
      { maxDepth: 64 },
    );
  });
});

// The depth budget's honest default. One rho call frame costs about ten
// host frames to evaluate, and a default Node/V8 stack dies between 226 and
// 230 such frames in a cold process — the once-nominal 256 let
// `comptime count(230)` die with an uncaught RangeError before any budget
// fired. The default is now 128 (the measured ceiling with margin), and a
// program that outgrows the host's stack anyway — an operator-raised depth
// budget, or the depth-x-nesting multiplication no pair of independent
// budgets can bound — gets the standard E0211 from the drain's RangeError
// conversion, never an escaping crash.
describe("comptime: the depth budget's honest default", () => {
  const recur = (n: number, main = "0"): string => `fn count(n: i32) -> i32 {
  if n == 0 {
    0
  } else {
    count(n - 1) + 1
  }
}
const D: i32 = comptime count(${n});
fn main() -> i32 { ${main} }`;

  it("the default budget refuses at its boundary, naming the ceiling", () => {
    expectDiags(recur(128), [{ code: "E0211", fragment: "exceeded the call-depth budget (128 frames" }]);
  });

  it("just under the boundary the recursion answers", async () => {
    await expectMain(recur(127, "D"), 127);
  });

  it("the depth past which the host stack dies refuses named at the budget", () => {
    // 230 frames crashed with an uncaught RangeError under the old nominal
    // default; the honest budget refuses the same program at frame 129,
    // far inside what any host carries.
    expectDiags(recur(230), [{ code: "E0211", fragment: "exceeded the call-depth budget (128 frames" }]);
  });

  it("an operator-raised budget past the host's stack still refuses named, never crashing", () => {
    // Depth 20,000 costs ~200,000 host frames — no host carries the walk,
    // whatever its stack, so the drain's RangeError conversion answers on
    // every host the same way.
    expectDiags(recur(20000), [{ code: "E0211", fragment: "exceeded the comptime evaluation depth budget" }], {
      maxDepth: 1_000_000,
    });
  });

  it("deep nesting under deep recursion refuses named through the same conversion", () => {
    // The shape no call-depth budget can bound: each frame walks a
    // 100-deep right-nested chain with the call at its bottom, so the live
    // host cost is depth x nesting (30 such frames already outgrew a
    // default stack). Recursion 3,000 deep is past every host; the refusal
    // is the standard E0211.
    let expr = "f(n - 1)";
    for (let i = 0; i < 100; i++) expr = `1 + (${expr})`;
    expectDiags(
      `fn f(n: i32) -> i32 {
  if n == 0 {
    0
  } else {
    ${expr}
  }
}
const D: i32 = comptime f(3000);
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "exceeded the comptime evaluation depth budget" }],
      { maxDepth: 1_000_000 },
    );
  });

  it("pure deep nesting — no recursion — still compiles", () => {
    // The cure tightens nothing the host carries: an expression chain deep
    // enough to sit well inside the parser's own nesting budget but far
    // from any stack risk walks and answers as before.
    let expr = "0";
    for (let i = 0; i < 180; i++) expr = `if 1 == 1 { 1 } else { ${expr} }`;
    const source = `fn f() -> i32 {
  ${expr}
}
const D: i32 = comptime f();
fn main() -> i32 { D }`;
    const result = check(source, {});
    assert.equal(result.ok, true, `expected the deep chain to compile: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
  });
});

describe("comptime: the step budget's honest default", () => {
  // A six-statement while body: each pass costs a handful of steps, so the
  // pass count brackets the shipped number directly.
  const spin = (n: number): string => `fn spin() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < ${n} {
    s += i;
    i += 1;
  }
  s
}
const T: i32 = comptime spin();
fn main() -> i32 { T }`;

  it("the shipped 4,000,000-step default bites without explicit options, naming the number", () => {
    // No [build.comptime] section anywhere: the checker's own default is
    // the wall. 600,000 passes ride past 4,000,000 steps and the refusal
    // carries the shipped number in its text.
    expectDiags(spin(600000), [{ code: "E0211", fragment: "exceeded the step budget (4000000 steps" }]);
  });

  it("half a million passes stay under the same default and answer", async () => {
    // The boundary sits where the shipped number says it does: the same
    // shape at 500,000 passes folds under the default and main answers the
    // wrapped i32 sum.
    assert.equal(check(spin(500000), {}).ok, true);
    const total = (500000n * 499999n) / 2n;
    await expectMain(spin(500000), Number(BigInt.asIntN(32, total)));
  });

  it("an operator-raised ceiling lifts the same source past the default", async () => {
    // The [build.comptime] max-steps law on the exact program the shipped
    // default refused: 20,000,000 steps fold it, leak-free.
    const total = (600000n * 599999n) / 2n;
    await expectMain(spin(600000), Number(BigInt.asIntN(32, total)), { maxSteps: 20_000_000 });
  });
});

describe("comptime: the callee and the constants of other modules", () => {
  it("a comptime callee defined in another module reads its own constants", async () => {
    const { value, live } = await runProject(
      `import "lib";

const S: i32 = comptime lib.scale(6);
fn main() -> i32 { S * 10 - 60 }`,
      {
        "lib.rho": `pub const SCALE: i32 = 7;

pub fn scale(n: i32) -> i32 {
  n * SCALE
}
`,
      },
    );
    assert.equal(value, 360);
    assert.equal(live, 0);
  });

  it("a main-defined callee reads a module-qualified constant during the evaluation", async () => {
    const { value, live } = await runProject(
      `import "lib";

fn scale(n: i32) -> i32 {
  n * lib.SCALE
}
const S: i32 = comptime scale(92);
fn main() -> i32 { S - 644 }`,
      {
        "lib.rho": `pub const SCALE: i32 = 7;
`,
      },
    );
    assert.equal(value, 0);
    assert.equal(live, 0);
  });
});

describe("comptime: the string family", () => {
  it("whole strings move through the evaluation and the constant", async () => {
    await expectMain(
      `fn greet(n: i32) -> string {
  if n > 0 {
    "positive"
  } else {
    "nonpositive"
  }
}
const S: string = comptime greet(3);
fn main() -> i32 {
  if S == "positive" {
    1
  } else {
    0
  }
}`,
      1,
    );
  });

  it("a comptime callee concatenates strings, and the constant equals the same build at runtime", async () => {
    // The concatenation law: `+` over two string values is a pure op (the
    // runtime's rho_str_concat over the same contents), so the comptime
    // form answers the joined string — and the `+=` spelling rides the
    // same op through the compound assignment.
    await expectMain(
      `fn banner(word: string) -> string {
  let mut out = "[" + word;
  out += "!";
  out + "]"
}
const S: string = comptime banner("hi");
fn main() -> i32 {
  if S == banner("hi") {
    1
  } else {
    0
  }
}`,
      1,
    );
  });

  it("the byte surface reads the UTF-8 bytes the string value holds, byte for byte", async () => {
    // len()/byteLen() answer the BYTE length, byteAt(i) the ONE UTF-8 byte
    // at the byte offset — the same answers the runtime reads off the
    // pooled bytes ("é" is two bytes, 0xC3 0xA9).
    await expectMain(
      `fn byteSum(s: string) -> i32 {
  let mut acc = s.len() * 1000 + s.byteLen();
  for i in 0..s.len() {
    acc += s.byteAt(i) as i32;
  }
  acc
}
const T: i32 = comptime byteSum("é");
fn main() -> i32 { if T == byteSum("é") { T } else { -1 } }`,
      2002 + 0xc3 + 0xa9,
    );
  });

  it("a byteAt past the end refuses at compile time, naming the bounds", () => {
    expectDiags(
      `fn boom(s: string) -> i32 { s.byteAt(9) as i32 }
const T: i32 = comptime boom("abc");
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "indexed out of bounds (index 9, length 3)" }],
    );
  });

  it("charAt answers its Option at compile time like the runtime's total read", async () => {
    await expectMain(
      `fn probe(s: string) -> i32 {
  let mut acc = 0;
  if s.charAt(1) == Some('é') { acc += 1; }
  if s.charAt(2).isNone() { acc += 10; }
  if s.charAt(-1).isNone() { acc += 100; }
  acc
}
const T: i32 = comptime probe("aé");
fn main() -> i32 { if T == probe("aé") { T } else { -1 } }`,
      111,
    );
  });

  it("chars, charsCount and for-in decode the scalars, one char per iteration", async () => {
    // "aé" is three BYTES but two CHARACTERS — the char law the loop and
    // the snapshot answer, identical to the runtime's walk.
    await expectMain(
      `fn charSum(s: string) -> i32 {
  let mut acc = s.charsCount();
  for c in s {
    acc += c as i32;
  }
  let cs = s.chars();
  acc += cs.len();
  acc
}
const T: i32 = comptime charSum("aé");
fn main() -> i32 { if T == charSum("aé") { T } else { -1 } }`,
      2 + 97 + 0xe9 + 2,
    );
  });

  it("intoBytes moves the UTF-8 bytes and the Bytes constant reads back byte-identical", async () => {
    await expectMain(
      `fn mk() -> Bytes { "héllo".intoBytes() }
const B: Bytes = comptime mk();
fn main() -> i32 {
  let mut acc = 0;
  if B == "héllo".intoBytes() { acc += 1; }
  for x in B { acc += x as i32; }
  acc + B.len() + B.get(1) as i32
}`,
      1 + (104 + 0xc3 + 0xa9 + 108 + 108 + 111) + 6 + 0xc3,
    );
  });

  it("the strict decode is total both sides: well-formed answers Some, ill-formed None", async () => {
    // RFC 3629 strictness: a multi-byte scalar decodes to the same text the
    // runtime answers; a stray 0xFF (never legal) answers None — and the
    // comptime constant and the runtime call agree on both.
    await expectMain(
      `fn pick(raw: bool) -> i32 {
  let b = if raw { b"h\\xc3\\xa9llo" } else { b"\\xff" };
  let s = string.fromBytes(b);
  if s == None { return 7; }
  if s.unwrap() == "h\\u{e9}llo" { return 1; }
  0
}
const GOOD: i32 = comptime pick(true);
const BAD: i32 = comptime pick(false);
fn main() -> i32 {
  let mut acc = GOOD * 10 + (if BAD == pick(false) { BAD } else { -1 });
  if string.fromBytes(Bytes.new()) == Some("") {
    acc += 100;
  }
  acc
}`,
      117,
    );
  });

  it("a bytes literal is a comptime Bytes value, and its constant pools", async () => {
    await expectMain(
      `fn mk() -> Bytes { b"\\x00\\xfe\\xff" }
const B: Bytes = comptime mk();
fn main() -> i32 { B.len() * 1000 + B.get(2) as i32 }`,
      3255,
    );
  });
});

describe("comptime: the Bytes family", () => {
  it("a buffer builds byte by byte; the capacity form answers the same empty buffer", async () => {
    // Capacity is a growth hint no rho read observes (the runtime clamps
    // it), so Bytes.new(n) and Bytes.new() carry the same compile-time
    // value: an empty buffer. push stores the value's LOW EIGHT BITS (the
    // runtime's byte law), and the fill form is a LENGTH.
    await expectMain(
      `fn probe() -> i32 {
  let mut b = Bytes.new();
  b.push(300);
  let hinted = Bytes.new(512);
  let mut filled = Bytes.new(3, 7);
  filled.set(1, 0x141);
  b.len() * 100000 + hinted.len() * 10000 + filled.len() * 1000 + filled.get(0) as i32 * 10 + filled.get(1) as i32
}
const T: i32 = comptime probe();
fn main() -> i32 { T }`,
      103135,
    );
  });

  it("a get or set past the buffer refuses at compile time, naming the bounds", () => {
    expectDiags(
      `fn boom() -> i32 { Bytes.new(2, 1).get(5) as i32 }
const T: i32 = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "indexed out of bounds (index 5, length 2)" }],
    );
    expectDiags(
      `fn boom() -> Bytes {
  let mut b = Bytes.new(2, 1);
  b.setUnchecked(9, 0);
  b
}
const T: Bytes = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "indexed out of bounds (index 9, length 2)" }],
    );
  });

  it("a negative fill count refuses — the fill is a length, and lengths do not go below zero", () => {
    expectDiags(
      `fn boom() -> Bytes { Bytes.new(-1, 0) }
const T: Bytes = comptime boom();
fn main() -> i32 { 0 }`,
      [{ code: "E0211", fragment: "negative count" }],
    );
  });

  it("Bytes compare bytewise: equality, difference, and the lexicographic order with the prefix tie", async () => {
    // The shorter operand orders first on a prefix tie ("ab" < "b") — the
    // standard byte-string order the runtime's collection compare answers.
    await expectMain(
      `fn probe() -> i32 {
  let a = b"ab";
  let c = b"ac";
  let mut r = 0;
  if a == b"ab" { r += 1; }
  if a != c { r += 10; }
  if a < c { r += 100; }
  if a < b"b" { r += 1000; }
  if c > a { r += 10000; }
  r
}
const T: i32 = comptime probe();
fn main() -> i32 { T }`,
      11111,
    );
  });

  it("for-in over Bytes binds each byte, and b[i] reads the same slot", async () => {
    await expectMain(
      `fn probe() -> i32 {
  let src = b"ABC";
  let mut acc = src[1] as i32;
  for x in src {
    acc += x as i32;
  }
  acc
}
const T: i32 = comptime probe();
fn main() -> i32 { T }`,
      66 + 65 + 66 + 67,
    );
  });

  it("a comptime Bytes lands in the pool and every runtime surface reads it", async () => {
    await expectMain(
      `fn mk() -> Bytes {
  let mut b = Bytes.new(2, 200);
  b.set(1, 201);
  b
}
const B: Bytes = comptime mk();
fn main() -> i32 {
  let mut acc = 0;
  if B == b"\\xc8\\xc9" { acc += 1; }
  for x in B { acc += x as i32; }
  acc
}`,
      402,
    );
  });
});

describe("comptime: string and Bytes tables", () => {
  // The table shapes a comptime build exists for: words as strings, rows as
  // arrays, each landing in the static pool and reading back at runtime
  // with zero per-mention allocation (the leak law rides every runMain).
  it("an Array[string] constant pools its words and iterates", async () => {
    await expectMain(
      `fn words() -> Array[string] {
  let mut w: Array[string] = Array.new();
  w.push("abc");
  w.push("de");
  w
}
const W: Array[string] = comptime words();
fn main() -> i32 {
  let mut acc = 0;
  for s in W {
    acc += s.len();
  }
  if W[0] == "abc" && W[1] == "de" {
    acc + 100
  } else {
    -1
  }
}`,
      105,
    );
  });

  it("an Array[Array[i32]] constant pools the nested rows", async () => {
    await expectMain(
      `fn tab() -> Array[Array[i32]] {
  let mut t: Array[Array[i32]] = Array.new();
  let mut a: Array[i32] = Array.new();
  a.push(1);
  a.push(2);
  t.push(a);
  let mut b: Array[i32] = Array.new();
  t.push(b);
  let mut c: Array[i32] = Array.new();
  c.push(7);
  t.push(c);
  t
}
const T: Array[Array[i32]] = comptime tab();
fn main() -> i32 {
  let mut acc = T.len() * 100;
  acc += T[0][0] + T[0][1];
  acc += T[1].len();
  acc += T[2][0];
  acc
}`,
      310,
    );
  });

  it("a comptime word table with break points reads back through its structs", async () => {
    await expectMain(
      `struct Exc {
  word: string,
  pts: Array[i32],
}
fn table() -> Array[Exc] {
  let mut t: Array[Exc] = Array.new();
  let mut p: Array[i32] = Array.new();
  p.push(2);
  t.push(Exc { word: "table", pts: p });
  t.push(Exc { word: "as", pts: Array.new() });
  t
}
const T: Array[Exc] = comptime table();
fn main() -> i32 {
  let mut acc = 0;
  for e in T {
    acc += e.word.len() + e.pts.len();
  }
  acc
}`,
      8,
    );
  });
});

describe("comptime: fixed arrays of value structs into const initializers", () => {
  const CELLS = `value struct Cell {
  w: i32,
}

fn table() -> [Cell; 4] {
  let mut t: [Cell; 4] = [Cell { w: 0 }; 4];
  t[0] = Cell { w: 5 };
  t[3] = Cell { w: 7 };
  t
}
`;

  it("the built table lands in the constant and reads back member-wise", async () => {
    await expectMain(
      `${CELLS}
const T: [Cell; 4] = comptime table();
fn main() -> i32 { T[0].w * 10 + T[3].w + T[1].w }`,
      57,
    );
    await expectMain(
      `fn build() -> [i32; 4] {
  let mut x: [i32; 4] = [0; 4];
  x[0] = 5;
  x[3] = 9;
  x
}
const T: [i32; 4] = comptime build();
fn main() -> i32 { T[0] * 10 + T[3] }`,
      59,
    );
  });

  it("the evaluator copies a fixed array at every binding, exactly the runtime's law", async () => {
    await expectMain(
      `fn build() -> i32 {
  let mut a: [i32; 4] = [1, 2, 3, 4];
  let b: [i32; 4] = a;
  a[0] = 100;
  b[0] * 10 + a[0]
}
const T: i32 = comptime build();
fn main() -> i32 { T }`,
      110,
    );
    await expectMain(
      `fn build() -> i32 {
  let mut a: [i32; 4] = [1, 2, 3, 4];
  let b: [i32; 4] = a;
  a[0] = 100;
  b[0] * 10 + a[0]
}
fn main() -> i32 { build() }`,
      110,
    );
  });
});

describe("comptime: the budget's step accounting", () => {
  // The exact step thresholds the evaluator spends on a 256-entry table
  // build — one statement or expression a step, so the per-iteration cost
  // is the evaluator's own shape: a for-range iteration answers at 1,543
  // steps, the while spelling (its condition and both assignments extra)
  // at 2,826. The ceiling one step under refuses naming the budget.
  const FOR_TABLE = `fn build(n: i32) -> Array[i32] {
  let mut t: Array[i32] = Array.new();
  for i in 0..n {
    t.push(i * i);
  }
  t
}
const T: Array[i32] = comptime build(256);
fn main() -> i32 { T[255] }`;
  const WHILE_TABLE = `fn build(n: i32) -> Array[i32] {
  let mut t: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    t.push(i * i);
    i += 1;
  }
  t
}
const T: Array[i32] = comptime build(256);
fn main() -> i32 { T[255] }`;

  it("a 256-entry for-range table builds in exactly 1,543 steps, the while spelling in 2,826", async () => {
    await expectMain(FOR_TABLE, 65025, { maxSteps: 1543 });
    await expectMain(WHILE_TABLE, 65025, { maxSteps: 2826 });
  });

  it("one step under each threshold refuses naming the budget and the constant", () => {
    // The refusal names the ceiling that was exceeded — the configured
    // budget, not the threshold computed here.
    expectDiags(FOR_TABLE, [{ code: "E0211", fragment: "exceeded the step budget (1542 steps" }], {
      maxSteps: 1542,
    });
    expectDiags(WHILE_TABLE, [{ code: "E0211", fragment: "exceeded the step budget (2825 steps" }], {
      maxSteps: 2825,
    });
  });

  it("a chained comptime constant names the constant whose evaluation ran over, not its reader", () => {
    // B's loop runs past the budget; the refusal names B. A (which reads
    // B) gets the coherent follow-on: its argument is value-less. The
    // error names the right call.
    const src = `fn spin(n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += i;
    i += 1;
  }
  s
}
fn id(x: i32) -> i32 { x }
const B: i32 = comptime spin(500);
const A: i32 = comptime id(B + 1);
fn main() -> i32 { 0 }`;
    const result = check(src, { build: { comptime: { maxSteps: 1000 } } });
    assert.equal(result.ok, false);
    const named = result.diagnostics.find(
      (d) => d.code === "E0211" && d.message.includes("comptime evaluation of 'B' exceeded the step budget (1000 steps"),
    );
    assert.ok(named !== undefined, `expected the budget refusal naming 'B', got: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
  });
});

describe("comptime: the evaluator's data and control-flow shapes", () => {
  it("tuple destructuring, struct field writes and struct update answer", async () => {
    await expectMain(
      `struct P { x: i32, y: i32 }
fn build() -> i32 {
  let mut acc = 0;
  let (x, y) = (3, 4);
  acc += x * 10 + y;
  let (p, (q, r)) = (1, (2, 3));
  acc += p + q + r;
  let mut pt = P { x: 1, y: 2 };
  pt.x = 5;
  pt.y += 7;
  let pt2 = P { x: 100, ..pt };
  let pt3 = P { ..pt };
  acc += pt2.x + pt2.y + pt.x + pt3.y;
  let t = (5, 6);
  acc += t.0 + t.1;
  acc
}
const T: i32 = comptime build();
fn main() -> i32 { T }`,
      174,
    );
  });

  it("enum constructors, match guards and if-let drive the evaluator's patterns", async () => {
    await expectMain(
      `enum E { A(i32), B, C(i32, i32) }
enum G { X(i32), Y }
fn build() -> i32 {
  let mut acc = 0;
  let e = E.C(8, 9);
  acc += match e {
    E.A(v) => v,
    E.B => 100,
    E.C(a, b) => a * 10 + b,
  };
  let eb = E.B;
  acc += match eb { E.A(_) => 1000, E.B => 20, E.C(_, _) => 2000 };
  let o: Option[i32] = Some(11);
  if let Some(v) = o { acc += v; }
  let n: Option[i32] = None;
  if let Some(v) = n { acc += 1000; } else { acc += 30; }
  let g = G.Y;
  if let G.X(v) = g { acc += v; } else { acc += 5; }
  let m = Some(7);
  acc += match m { Some(v) if v > 5 => v * 100, Some(v) => v, None => 0 };
  acc
}
const T: i32 = comptime build();
fn main() -> i32 { T }`,
      855,
    );
  });

  it("for and while break/continue and nested calls answer", async () => {
    await expectMain(
      `fn double(n: i32) -> i32 { n * 2 }
fn bump(n: i32) -> i32 { double(n) + 1 }
fn nest(n: i32) -> i32 { bump(bump(n)) }
fn build() -> i32 {
  let mut acc = nest(1);
  let mut s = 0;
  for i in 0..10 {
    if i == 3 { continue; }
    if i == 8 { break; }
    s += i;
  }
  acc += s;
  let mut w = 0;
  let mut i = 0;
  while i < 6 {
    i += 1;
    if i % 2 == 0 { continue; }
    if i > 4 { break; }
    w += i;
  }
  acc += w;
  acc
}
const T: i32 = comptime build();
fn main() -> i32 { T }`,
      36,
    );
  });

  it("methods, mutating receivers, string methods and f64 arithmetic answer", async () => {
    await expectMain(
      `struct P { x: i32, y: i32 }
value struct V { a: i32, b: i32 }
impl V {
  fn bump(mut self, k: i32) { self.a += k; self.b -= k; }
  fn sum(self) -> i32 { self.a + self.b }
}
impl P {
  fn bump(mut self, k: i32) { self.x += k; self.y += k; }
  fn sum(self) -> i32 { self.x + self.y }
}
fn build() -> i32 {
  let mut v = V { a: 10, b: 20 };
  v.bump(3);
  let mut p = P { x: 1, y: 2 };
  p.bump(4);
  let text = "aé" + "z";
  let mut acc = v.sum() + p.sum();
  acc += text.len() + text.charsCount();
  if text.charAt(1) == Some('é') { acc += 100; }
  if text.byteAt(0) == 97 { acc += 200; }
  let cs = text.chars();
  acc += cs.len();
  if text == "aéz" { acc += 1; }
  let f = 7.5;
  let g = f * 2.0 - 1.5 / 0.5 + 4.0;
  if g > 15.5 { acc += g as i32; }
  let ch = 'A';
  acc += (ch as i32) - 64;
  acc
}
const T: i32 = comptime build();
fn main() -> i32 { T }`,
      369,
    );
  });

  it("while let, defer and let-else refuse with their exact E0211 voices", () => {
    expectDiags(
      `fn build() -> i32 {
  let mut i = 0;
  while let Some(c) = "ab".charAt(i) {
    i += 1;
  }
  i
}
const T: i32 = comptime build();
fn main() -> i32 { 0 }`,
      [
        {
          code: "E0211",
          fragment:
            "comptime evaluation of 'T' reached a `while let` loop, which the compile-time evaluator does not carry — spell the loop as `while` over a bool, or a `match` (E0211); a comptime callee is a function this compile holds the source of, and its evaluation stays pure and inside the budgets",
        },
      ],
    );
    expectDiags(
      `fn build() -> i32 {
  defer println("x");
  1
}
const T: i32 = comptime build();
fn main() -> i32 { 0 }`,
      [
        {
          code: "E0211",
          fragment:
            "comptime evaluation of 'T' reached a `defer`, which the compile-time evaluator does not carry — a comptime callee spells its cleanup where it happens (E0211); a comptime callee is a function this compile holds the source of, and its evaluation stays pure and inside the budgets",
        },
      ],
    );
    expectDiags(
      `fn build() -> i32 {
  let Some(v) = Some(1) else { return 0; };
  v
}
const T: i32 = comptime build();
fn main() -> i32 { 0 }`,
      [
        {
          code: "E0211",
          fragment:
            "comptime evaluation of 'T' reached a `let ... else` binding, which the compile-time evaluator does not carry — unwrap with a `match`, or compute the value directly (E0211); a comptime callee is a function this compile holds the source of, and its evaluation stays pure and inside the budgets",
        },
      ],
    );
  });
});

describe("comptime: the range-method headers", () => {
  // The for header spelled over a range VALUE — `(a..b).rev()`,
  // `(a..=b).step(k)`, chains, or the parenthesized plain range — walks in
  // the evaluator exactly as the runtime's Range walk walks (the peel
  // comptime.ts's execRangeHeader carries: the layers apply in evaluation
  // order, `step(n)` sets the step, `rev()` negates it; the descent visits
  // the ascending twin's indices in reverse, floored at the start). Before
  // the cure every such header aborted E0211 naming the RangeExpr it
  // carries, while the literal range iterable `for n in 0..256` evaluated.
  // Each positive pin computes the same walk at comptime and at runtime and
  // holds the two answers equal — the walk law is the runtime's.

  /** One source: the same header walks at comptime (`CT`) and at runtime; main answers CT when they agree, 1 when they differ. */
  const twin = (header: string): string => `fn walk(n: i32) -> i32 {
  let mut acc = 0;
  for i in ${header} { acc = acc * 10 + i; }
  return acc;
}
const CT: i32 = comptime walk(8);
fn main() -> i32 {
  if CT != walk(8) { return 1; }
  return CT;
}`;

  it("the reversed walk answers the runtime's order", async () => {
    await expectMain(twin("(0..n).rev()"), 76543210);
  });

  it("the inclusive reversed walk answers the runtime's order", async () => {
    await expectMain(twin("(0..=n).rev()"), 876543210);
  });

  it("a step before a rev descends the stepped indices", async () => {
    await expectMain(twin("(0..n).step(3).rev()"), 630);
  });

  it("a rev before a step sets the step ascending", async () => {
    await expectMain(twin("(0..n).rev().step(3)"), 36);
  });

  it("a negative step descends like the reversed twin", async () => {
    await expectMain(twin("(0..n).step(-3)"), 630);
  });

  it("a non-starting descending walk visits nothing", async () => {
    // 0..1 descends to its single index; the twin with lo > hi is empty and
    // the digits stay 0 on both faces.
    await expectMain(twin("(n - 1..1).rev()"), 0);
  });

  it("step twice takes the last spelling; rev twice restores the walk", async () => {
    await expectMain(twin("(0..n).step(2).step(3)"), 36);
    await expectMain(twin("(0..n).rev().rev()"), 1234567);
  });

  it("a mid-start reversed walk floors at the start", async () => {
    await expectMain(twin("(2..n).rev()"), 765432);
  });

  it("the parenthesized plain range iterates like the header form", async () => {
    await expectMain(twin("(0..n)"), 1234567);
  });

  it("computed bounds evaluate through the callee's calls", async () => {
    await expectMain(
      `fn half(n: i32) -> i32 { n / 2 }
fn walk(n: i32) -> i32 {
  let mut acc = 0;
  for i in (0..half(n) + 2).rev() { acc = acc * 10 + i; }
  return acc;
}
const CT: i32 = comptime walk(8);
fn main() -> i32 {
  if CT != walk(8) { return 1; }
  return CT;
}`,
      543210,
    );
  });

  it("break and continue ride the walk", async () => {
    await expectMain(
      `fn walk(n: i32) -> i32 {
  let mut acc = 0;
  for i in (0..n).rev() {
    if i == 4 { continue; }
    if i == 2 { break; }
    acc += i;
  }
  return acc;
}
const CT: i32 = comptime walk(8);
fn main() -> i32 {
  if CT != walk(8) { return 1; }
  return CT;
}`,
      21, // 7+6+5+3: 4 skipped, the walk stops before 2
    );
  });

  it("a computed step of zero refuses naming the walk's trap law", () => {
    expectDiags(
      `fn zero(n: i32) -> i32 { n - n }
fn walk(n: i32) -> i32 {
  let mut acc = 0;
  for i in (0..n).step(zero(n)) { acc += i; }
  return acc;
}
const T: i32 = comptime walk(4);
fn main() -> i32 { T }`,
      [{ code: "E0211", fragment: "a computed step of zero in a range header" }],
    );
  });

  it("a rev method on a non-range receiver iterates as a sequence, not the walk", async () => {
    // The peel conserves: the base is not a range literal, so the header
    // evaluates as an ordinary method call and iterates its array answer.
    await expectMain(
      `struct Deck { cards: Array[i32] }
impl Deck {
  fn rev(self) -> Array[i32] {
    let mut out: Array[i32] = Array.new();
    let n = self.cards.len();
    let mut i = n;
    while i > 0 {
      i -= 1;
      out.push(self.cards[i]);
    }
    out
  }
}
fn pick() -> i32 {
  let d = Deck { cards: [1, 2, 3] };
  let mut acc = 0;
  for c in d.rev() { acc = acc * 10 + c; }
  acc
}
const CT: i32 = comptime pick();
fn main() -> i32 {
  if CT != pick() { return 1; }
  return CT;
}`,
      321,
    );
  });
});

describe("comptime at the width edges: the wrap and fault laws agree with the runtime", () => {
  // The header's DETERMINISM law at its numeric corners: the evaluator
  // computes in unbounded host integers, so every corner where the runtime's
  // bounded instruction differs from school arithmetic must either wrap to
  // the same answer or refuse by name. The runtime faces these edges pin in
  // e2e.test.ts (the wrap rows), traps.test.ts (the fault rows) and
  // unsigned-words.test.ts (the unsigned rows); each pin here is the
  // comptime twin, asserted against the runtime's answer in the same run.

  it("an i64 wrap rides the comptime answer: MAX + 1 reads the runtime's MIN", async () => {
    await expectMain(
      `fn f() -> i64 {
  let mut x = 9223372036854775807i64;
  x += 1;
  return x;
}
const A: i64 = comptime f();
fn main() -> i64 {
  let mut y = 9223372036854775807i64;
  y += 1;
  return y - A;
}`,
      0n,
    );
  });

  it("a u64 wrap answers both ends: MAX + 1 reads 0, 0 - 1 reads MAX, like the runtime", async () => {
    await expectMain(
      `fn top() -> u64 {
  let mut x = 18446744073709551615u64;
  x += 1;
  return x;
}
fn bottom() -> u64 {
  let mut x = 0u64;
  x -= 1;
  return x;
}
const A: u64 = comptime top();
const B: u64 = comptime bottom();
fn main() -> i32 {
  let mut y = 18446744073709551615u64;
  y += 1;
  let mut z = 0u64;
  z -= 1;
  if A != y { return 1; }
  if B != z { return 2; }
  if y != 0 { return 3; }
  if z != 18446744073709551615u64 { return 4; }
  return 0;
}`,
      0,
    );
  });

  it("the narrow widths wrap at comptime like the runtime: byte, u16, i8, i16", async () => {
    // The runtime row is the wasm wrap law every narrow build pins; the
    // evaluator's constIntLeaf carries the same mask per width.
    await expectMain(
      `fn f() -> i32 {
  let mut b: byte = 255; b += 1;
  let mut u: u16 = 65535; u += 1;
  let mut s: i8 = 127; s += 1;
  let mut t: i16 = 32767; t += 1;
  if b != 0 { return 1; }
  if u != 0 { return 2; }
  if s != -128 { return 3; }
  if t != -32768 { return 4; }
  return 0;
}
const A: i32 = comptime f();
fn main() -> i32 {
  let mut b: byte = 255; b += 1;
  let mut s: i8 = 127; s += 1;
  if A != 0 { return A + 10; }
  if b != 0 || s != -128 { return 5; }
  return 0;
}`,
      0,
    );
  });

  it("MIN % -1 is the clean corner at both faces: comptime answers the runtime's 0", async () => {
    await expectMain(
      `fn f() -> i32 {
  let m = -2147483648;
  return m % -1;
}
const A: i32 = comptime f();
fn main() -> i32 {
  let m = -2147483648;
  if A != m % -1 { return 1; }
  if A != 0 { return 2; }
  return 0;
}`,
      0,
    );
  });

  it("the i32 and i64 MIN / -1 fault corners refuse at comptime, naming the width", () => {
    // The runtime faults on this division before the raw instruction can
    // answer (traps.test.ts pins the fault record at both widths). The
    // evaluator computes in unbounded integers — school arithmetic reads
    // 2^31 — so it must refuse the same corner by name, the same way it
    // refuses division by zero, never fold it to the wrapped value.
    expectDiags(
      `fn f() -> i32 { let m = -2147483648; return m / -1; }
const A: i32 = comptime f();
fn main() -> i32 { return 0; }`,
      [{ code: "E0211", fragment: "divided the i32 minimum by -1" }],
    );
    expectDiags(
      `fn f() -> i64 { let m: i64 = -9223372036854775807i64 - 1; return m / -1; }
const A: i64 = comptime f();
fn main() -> i32 { return 0; }`,
      [{ code: "E0211", fragment: "divided the i64 minimum by -1" }],
    );
  });

  it("the i8 MIN / -1 corner answers -128 at both faces — narrow widths promote, so nothing faults", async () => {
    // The fault is a property of the raw i32/i64 division instruction. A
    // narrow width's division promotes to i32, where -128 / -1 = 128 fits,
    // and the conversion home wraps: the runtime answers -128, and the
    // evaluator — whose only fault corners are the two raw widths — agrees.
    await expectMain(
      `fn f() -> i32 {
  let m: i8 = -128;
  let q = m / -1;
  return q as i32;
}
const A: i32 = comptime f();
fn main() -> i32 {
  let m: i8 = -128;
  let r = m / -1;
  if A != r as i32 { return 1; }
  if A != -128 { return 2; }
  return 0;
}`,
      0,
    );
  });

  it("float division at comptime carries the IEEE answers: inf equals the runtime's, nan != nan holds", async () => {
    // A float division by zero is not a trap — the IEEE result (inf, or the
    // nan the run face pins in e2e.test.ts) is the deterministic answer both
    // faces must read. The equality pins the comptime inf against the
    // runtime's; the nan rows pin the propagation and the unordered self.
    await expectMain(
      `fn f() -> f64 { return 1.0 / 0.0; }
const A: f64 = comptime f();
fn nanSelf() -> bool { let n = 0.0 / 0.0; return n == n; }
const N: bool = comptime nanSelf();
fn nanProp() -> f64 { let n = 0.0 / 0.0; return n + 1.0; }
const P: f64 = comptime nanProp();
fn main() -> i32 {
  let r = 1.0 / 0.0;
  if A != r { return 1; }
  if A <= 1e308 { return 2; }
  if N { return 3; }
  if P == P { return 4; }
  return 0;
}`,
      0,
    );
  });

  it("short-circuit operands stay unevaluated: a trapping rhs never aborts the comptime evaluation", async () => {
    // The runtime pins the same short-circuit in e2e.test.ts with the same
    // trapping rhs; the evaluator must read the identical law — the
    // unevaluated operand's refusal would be a divergence, not a purity win.
    await expectMain(
      `fn f() -> i32 {
  if false && 1 / 0 == 1 { return 1; }
  if true || 1 / 0 == 1 { return 2; }
  return 0;
}
const A: i32 = comptime f();
fn main() -> i32 {
  let mut r = 0;
  if false && 1 / 0 == 1 { r += 1; }
  if true || 1 / 0 == 1 { r += 2; }
  if A != r { return A; }
  return A;
}`,
      2,
    );
  });

  it("chars order by scalar value at comptime like the runtime's ladder", async () => {
    // char-value-edges.test.ts pins the runtime ladder (ASCII, Latin-1,
    // astral, the top scalar); the evaluator reads the same scalars, so the
    // comptime answer must ride the identical comparison — not the
    // internal-gap refusal a non-char operand read would spell.
    await expectMain(
      `fn ladder() -> i32 {
  let a = 'A';
  let z = 'z';
  let em = '\\u{00E9}';
  let ast = '𝄞';
  let top = '\\u{10FFFF}';
  let mut h = 0;
  if a < z { h += 1; }
  if z < em { h += 10; }
  if em < ast { h += 100; }
  if ast < top { h += 1000; }
  if top >= top { h += 10000; }
  if 'a' > 'A' { h += 100000; }
  return h;
}
const A: i32 = comptime ladder();
fn main() -> i32 {
  if A != ladder() { return 1; }
  return A;
}`,
      111111,
    );
  });
});
