// The build-time constant surface's laws the harness's scripted comptime
// and consts checks (tools/claimcheck.mjs's comptime/sine-table,
// comptime/refusals, consts/aggregate-read-paths, consts/zero-allocation-
// reads, consts/constant-expressions-fold) do not carry: the comptime
// callee RECURSES, builds STRUCT payloads, wraps at the type's width
// exactly as the runtime arithmetic does, and sits deep in the default
// call-depth ceiling; the constant-expression family folds the shift and
// or-composition over a three-constant dependency chain.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const comptime = [
  // Recursion evaluates: fib(20) = 6765 lands in a scalar constant (the
  // sine-table check pins a loop-built table; this pins the call chain —
  // each recursive frame is one evaluator frame inside the depth budget).
  ["comptime/recursion", `fn fib(n: i32) -> i64 {
  if n < 2 {
    n as i64
  } else {
    fib(n - 1) + fib(n - 2)
  }
}
const F20: i64 = comptime fib(20);
fn main() -> i32 {
  return F20 as i32;
}
`, "", 6765],

  // Struct payloads evaluate: a table of value structs built by the
  // comptime call lands in the static segment whole — the walk reads
  // each cell's f64 weight and i32 flag exactly, leak-free.
  ["comptime/struct-payloads", `struct Cell {
  weight: f64,
  flag: i32,
}
fn cells(n: i32) -> Array[Cell] {
  let mut t: Array[Cell] = Array.new();
  let mut i = 0;
  while i < n {
    t.push(Cell { weight: i as f64 * 0.5, flag: i % 3 });
    i += 1;
  }
  t
}
const CELLS: Array[Cell] = comptime cells(6);
fn main() -> i32 {
  let mut acc = 0;
  for c in CELLS {
    acc += c.weight as i32 * 10 + c.flag;
  }
  return acc;
}
`, "", 66],

  // The determinism law: comptime integer arithmetic wraps at the type's
  // width exactly as the runtime arithmetic does — the same function run
  // at compile time and at runtime answers the same wrapped value
  // (2147483600 + 200 goes past i32's top both ways).
  ["comptime/wraps-like-runtime", `fn big(n: i32) -> i32 {
  let mut x: i32 = 2147483600;
  let mut i = 0;
  while i < n {
    x += 100;
    i += 1;
  }
  x
}
const WRAPPED: i32 = comptime big(2);
fn main() -> i32 {
  let live = big(2);
  let same = if WRAPPED == live { 1 } else { 0 };
  return same * 10 + WRAPPED;
}
`, "", -2147483486],

  // Depth inside the default ceiling evaluates: a 96-frame chain sits
  // under the 128-frame budget and answers exactly. (Deliberately not
  // nearer the ceiling: the evaluator's host recursion runs ten JS
  // frames per rho frame, so a chain that crowds the budget can exhaust
  // the engine's stack before the budget check fires — the budget sits
  // at 128 with that measured margin, and a chain that outgrows the
  // host anyway refuses by name through the drain's guard. The named
  // refusal's own step-budget half is comptime/refusals' budget case.)
  ["comptime/depth-under-budget", `fn count(n: i32) -> i32 {
  if n == 0 {
    0
  } else {
    count(n - 1) + 1
  }
}
const DEEP: i32 = comptime count(96);
fn main() -> i32 {
  return DEEP;
}
`, "", 96],

  // The constant-expression family's operator half: a shift-and-or
  // composition over a three-constant dependency chain folds to the
  // exact value (the fold check pins multiply, negate and a cast chain;
  // this pins the bitwise composition over declared-before-use deps).
  ["const/constant-expression-operators", `const N: i32 = 5;
const M: i32 = N * 2 + 1;
const NEG: i32 = -N;
const SHIFT: i32 = (N << 2) | 1;
fn main() -> i32 {
  return M * 1000 + (NEG + 100) * 10 + SHIFT;
}
`, "", 11971],
];
