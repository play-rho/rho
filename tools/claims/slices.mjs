// The slice-view claims: the borrowing `xs[start..end]` law's permanent
// refusal pins — the grammar's exactly-two-integer-bounds rule, the source
// law (only an Array[T]/Bytes/slice binding can be sliced), the placement
// refusals (a view never returns over a local, never borrows a temporary,
// never rides a loop that would take a second root), and the boundary law
// the runtime pins trap-side.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const slices = [
  // ---- the grammar: exactly two i32 bounds, spelled ----
  // The open forms (`xs[..1]`, `xs[0..]`, `xs[..]`) are pointed syntax
  // errors, never silent clamps to the ends.
  ["slice/open-start-reject", 'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let s = xs[..1];\n  return 0;\n}\n', "DIAG", { message: "exactly two bounds" }],
  ["slice/open-end-reject", 'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let s = xs[0..];\n  return 0;\n}\n', "DIAG", { message: "exactly two bounds" }],
  // The bounds unify against i32: a float end and a string start refuse at
  // their own bound's name.
  ["slice/bounds-float-reject", 'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let s = xs[0..1.5];\n  return 0;\n}\n', "DIAG", { message: "Slice end bound" }],
  ["slice/bounds-string-reject", 'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let s = xs["a"..1];\n  return 0;\n}\n', "DIAG", { message: "Slice start bound" }],

  // ---- the source law: only a named Array[T]/Bytes/slice binding ----
  // A string is a value, not a byte carrier the view can borrow; the
  // refusal names the type.
  ["slice/string-source-reject", 'fn main() -> i32 {\n  let s = "abcd"[0..2];\n  return 0;\n}\n', "DIAG", { message: "cannot slice a value of type 'string'" }],
  // A call result dies at the statement's end — no binding whose scope the
  // view could live inside.
  ["slice/call-result-source-reject", 'fn make() -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  return a;\n}\nfn main() -> i32 {\n  let s = make()[0..1];\n  return 0;\n}\n', "DIAG", { message: "a call result dies at the end of the statement" }],
  // A literal has neither binding nor scope.
  ["slice/literal-source-reject", 'fn main() -> i32 {\n  let s = [1, 2][0..1];\n  return 0;\n}\n', "DIAG", { message: "only a named binding has a scope the view can live inside" }],

  // ---- the placement refusals: a view never escapes its owner's scope ----
  // The phase-2 parameter law: a view over a LOCAL dangles at return; the
  // legal shape roots the view at a parameter.
  ["slice/return-local-reject", 'fn make() -> Slice[i32] {\n  let xs: Array[i32] = Array.new();\n  return xs[0..1];\n}\nfn main() -> i32 { return 0; }\n', "DIAG", { message: "cannot return 'Slice[i32]'" }],
  // A temporary owner argument refuses at the call site: the region a
  // temporary owns dies when the call returns.
  ["slice/temporary-owner-reject", 'fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {\n  return xs[i * w..i * w + w];\n}\nfn main() -> i32 {\n  let r = row([1, 2, 3, 4], 2, 1);\n  return r.len();\n}\n', "DIAG", { message: "cannot pass a temporary as parameter 1 of 'row'" }],
  // A view created inside a loop over a binding declared outside it: the
  // next iteration would take a second root view of a moved binding.
  ["slice/loop-outer-view-reject", 'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let mut n = 0;\n  while n < 3 {\n    let s = xs[0..1];\n    n += s.len();\n  }\n  return n;\n}\n', "DIAG", { message: "declared outside the loop body" }],
  // The outlives law: a view assigned into a binding whose scope is
  // shallower than the owner's would dangle after the owner's drop.
  ["slice/outlives-reject", 'fn main() -> i32 {\n  let mut t: Slice[i32];\n  if true {\n    let xs: Array[i32] = Array.new();\n    t = xs[0..1];\n  }\n  return 0;\n}\n', "DIAG", { message: "outlive the region it views" }],
];
