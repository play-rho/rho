// The variadics claims: the gathered rest (`fn f(rest: T...)` — the
// homogeneous element inferred from the arguments and pinned at every call
// site), the call-site spread (`f(prefix, xs...)` — an Array[T] or a Slice[T]
// source gathers with the fixed prefix into one array), the overload law
// (the fixed member wins at its own arity, the variadic member takes the
// wider window), and the heterogeneous print family of any arity (each
// argument through its own rendering, one space between operands, the
// newline at the end for println).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order. The zero-alloc
// refinement claim (a callee that never stores `rest` takes a borrowing
// view, and a spread-only call site files zero allocations) is the custom
// pass at the bottom of tools/claimcheck.mjs — it needs the compile's IR
// and the alloc-log side table side by side, which the registry probe
// shapes cannot carry.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const variadics = [
  // ---- the gathered rest: homogeneous inference, the empty tail ----
  ["variadic/gather-infer", `fn sum(rest: T...) -> T {
  let mut total = 0;
  for v in rest {
    total += v;
  }
  total
}
fn main() -> i32 {
  println(sum(1, 2, 3));
  println(sum(1, 2, 3, 4, 5));
  0
}
`, "6\n15\n", 0],
  ["variadic/empty-tail", `fn count(rest: i32...) -> i32 {
  rest.len()
}
fn main() -> i32 {
  println(count());
  println(count(7));
  println(count(7, 8));
  0
}
`, "0\n1\n2\n", 0],
  // The rest is an owned value the callee can store and read later.
  ["variadic/rest-is-a-value", `fn firstTwo(rest: T...) -> T {
  rest[0] + rest[1] * 10
}
fn main() -> i32 {
  println(firstTwo(3, 4, 5));
  0
}
`, "43\n", 0],

  // ---- the spread: array and slice sources, prefix and spread gather ----
  ["variadic/spread-array", `fn maxOf(rest: T...) -> T {
  let mut best = rest[0];
  for v in rest {
    if v > best {
      best = v;
    }
  }
  best
}
fn main() -> i32 {
  let xs: Array[i32] = [5, 9, 2];
  println(maxOf(xs...));
  0
}
`, "9\n", 0],
  ["variadic/spread-slice", `fn total(rest: T...) -> T {
  let mut acc = 0;
  for v in rest {
    acc += v;
  }
  acc
}
fn main() -> i32 {
  let xs: Array[i32] = [10, 20, 30];
  let window = xs[1..3];
  println(total(window...));
  0
}
`, "50\n", 0],
  ["variadic/spread-with-prefix", `fn join(prefix: i32, rest: T...) -> T {
  let mut acc = prefix;
  for v in rest {
    acc += v;
  }
  acc
}
fn main() -> i32 {
  let xs: Array[i32] = [5, 9, 2];
  println(join(1, xs...));
  0
}
`, "17\n", 0],

  // ---- the overload law: fixed wins at its own arity ----
  ["variadic/overload-law", `fn tag(a: i32) -> i32 {
  a * 100
}
fn tag(a: i32, rest: i32...) -> i32 {
  let mut acc = a;
  for v in rest {
    acc += v;
  }
  acc
}
fn main() -> i32 {
  println(tag(7));
  println(tag(100, 2, 4));
  0
}
`, "700\n106\n", 0],

  // ---- the print family: heterogeneous operands, exact output ----
  ["variadic/print-heterogeneous", `struct P { x: i32 }

impl Show for P {
  fn show(self) -> string {
    "P { x: \${self.x} }"
  }
}

fn main() -> i32 {
  println("a", 1, 2.5, P { x: 1 });
  0
}
`, "a 1 2.5 P { x: 1 }\n", 0],
  ["variadic/print-single-identity", `fn main() -> i32 {
  print(7);
  print(" ");
  print(2.5);
  print(" ");
  print("text");
  print(" ");
  println('x');
  println();
  println("end");
  0
}
`, "7 2.5 text x\n\nend\n", 0],

  // ---- the refusals: heterogeneity, the spread's placement and source ----
  // A concrete rest refuses the odd argument at its own type's name.
  ["variadic/concrete-rest-refuse", `fn f(a: i32...) -> i32 {
  a.len()
}
fn main() -> i32 {
  f("x")
}
`, "DIAG", { message: "variadic argument 1 of 'f': expected 'i32', found 'string'" }],
  // An inferred rest refuses the disagreement naming both types.
  ["variadic/inferred-rest-refuse", `fn f(rest: T...) -> i32 {
  0
}
fn main() -> i32 {
  f(1, "x", 3)
}
`, "DIAG", { message: "type parameter 'T' cannot be both 'i32' and 'string'" }],
  // A spread's source must carry an array or a slice.
  ["variadic/spread-source-refuse", `fn f(rest: i32...) -> i32 {
  0
}
fn main() -> i32 {
  let s = "ab";
  f(s...)
}
`, "DIAG", { message: "a spread argument must carry an array or a slice, found 'string'" }],
  // A spread is only legal as the call's last argument.
  ["variadic/spread-not-last-refuse", `fn f(a: i32, rest: i32...) -> i32 {
  0
}
fn main() -> i32 {
  let xs: Array[i32] = [1, 2];
  f(xs..., 1)
}
`, "DIAG", { message: "a spread argument must be the last" }],
  // A spread aimed at a non-variadic callee refuses: the spelling is only
  // legal where a rest parameter receives the elements. (A spread outside
  // any call refuses earlier, at the grammar.)
  ["variadic/spread-non-variadic-refuse", `fn g(a: i32) -> i32 {
  a
}
fn main() -> i32 {
  let xs: Array[i32] = [1, 2];
  g(xs...)
}
`, "DIAG", { message: "a spread 'xs...' is only legal as the last argument of a call to a variadic function" }],
  // A variadic function has no first-class type to pass around.
  ["variadic/no-first-class-refuse", `fn f(rest: i32...) -> i32 {
  0
}
fn main() -> i32 {
  let g = f;
  0
}
`, "DIAG", { message: "has no first-class type" }],
  // A variadic parameter carries no default and trails every default.
  ["variadic/default-carrier-refuse", `fn f(a: i32, rest: i32... = 0) -> i32 {
  0
}
fn main() -> i32 {
  0
}
`, "DIAG", { message: "a variadic parameter cannot carry a default" }],
  ["variadic/default-before-rest-refuse", `fn f(a: i32 = 1, rest: i32...) -> i32 {
  0
}
fn main() -> i32 {
  0
}
`, "DIAG", { message: "default parameters are trailing" }],
  // A closure cannot carry one.
  ["variadic/closure-carrier-refuse", `fn main() -> i32 {
  let f = fn(rest: i32...) -> i32 {
    0
  };
  0
}
`, "DIAG", { message: "a closure cannot carry one" }],
];
