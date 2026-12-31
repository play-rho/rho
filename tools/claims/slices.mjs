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
  // The open forms (`xs[..2]`, `xs[1..]`, `xs[..]`) are legal slice
  // spellings: the missing bound reads 0 / the length, exactly as the
  // closed spellings would write it. (`..=` refuses in a slice — see
  // refusals.mjs; a range VALUE, not a slice, is where ranges live.)
  ["slice/open-start-value", 'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(4);\n  xs.push(5);\n  xs.push(6);\n  let mut got = 0;\n  {\n    let a = xs[..2];\n    got += a[1];\n  }\n  {\n    let b = xs[1..];\n    got += b[0];\n  }\n  {\n    let c = xs[..];\n    got += c[2];\n  }\n  return got;\n}\n', "", 16],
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
  // The root law: ONE binding yields ONE root view — a second slice of the
  // same local refuses (the first view moved the binding); a view of a VIEW
  // is the sub-slice shape and rides the parent's root instead.
  ["slice/one-root-view-reject", 'fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let s1 = xs[0..2];\n  let s2 = xs[2..4];\n  return s1.len() + s2.len();\n}\n', "DIAG", { message: "one binding yields one root view" }],

  // ---- the run-side edge shapes: sub-slices, boundaries, chains ----
  // A view of a view is the sub-slice shape (the parent's root protects
  // both), and an empty sub-view — start == end inside the parent — answers
  // length 0 beside the parent's own length: (1..3) sliced again to (1..1)
  // gives 0 * 100 + 2.
  ["slice/subview-chain-and-empty", 'fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3];\n  let s = xs[1..3];\n  let e = s[1..1];\n  return e.len() * 100 + s.len();\n}\n', "", 2],
  // The parameter law's positive shape: a view whose root owner is a
  // PARAMETER returns fine, and the caller re-slices its own root to feed
  // it — the returned view reads the caller's region (tail of [9, 8, 7, 6]
  // = len 3, head 8).
  ["slice/param-view-return", 'fn tail(xs: Slice[i32]) -> Slice[i32] {\n  return xs[1..xs.len()];\n}\nfn main() -> i32 {\n  let xs: Array[i32] = [9, 8, 7, 6];\n  let t = tail(xs[0..4]);\n  return t.len() * 10 + t[0];\n}\n', "", 38],
  // The view travels a call chain: each hop re-slices the parameter it
  // received, the innermost read lands on the original root's region
  // (outer(xs[1..4]) -> v=[20,30,40] -> inner -> t=[30,40] -> 2 + 30 = 32).
  ["slice/view-chain-through-calls", 'fn inner(v: Slice[i32]) -> i32 {\n  let t = v[1..v.len()];\n  return t.len() + t[0];\n}\nfn outer(v: Slice[i32]) -> i32 {\n  return inner(v[0..v.len()]);\n}\nfn main() -> i32 {\n  let xs: Array[i32] = [10, 20, 30, 40];\n  return outer(xs[1..4]);\n}\n', "", 32],
  // The Bytes twin of the view law: a byte view indexes like the array view
  // (view of bytes 1..3 of [10, 20, 30, 40]: len 2, bytes 20 and 30 -> 250).
  ["slice/bytes-view-index", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(10); b.push(20); b.push(30); b.push(40);\n  let v = b[1..3];\n  return v.len() * 100 + v[0] + v[1];\n}\n', "", 250],
  // The loop shape the loop-outer-view refusal protects: a view over a
  // binding declared INSIDE the loop body re-roots each iteration and runs
  // clean to the exact total (1+2 then 2+3 then 1+2 = 8).
  ["slice/loop-own-binding", 'fn main() -> i32 {\n  let a: Array[i32] = [1, 2];\n  let mut total = 0;\n  for x in a[0..2] {\n    let b: Array[i32] = [x, x + 1];\n    for y in b[0..2] {\n      total += y;\n    }\n  }\n  return total;\n}\n', "", 8],

  // ---- the runtime boundary: a view index past the VIEW answers the
  // view's own length in the trap record, not the root's ----
  // The view [0..2] of a three-element array: index 5 traps with the view's
  // length 2 in the record — the view's bounds are the view's window.
  ["slice/view-oob-index-trap", 'fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3];\n  let s = xs[0..2];\n  return s[5];\n}\n', "TRAP-OOB", [5, 2]],
  // The CREATION check traps the same way it reads: a start the root length
  // cannot honor (2..9 on a len-3 array) records the start as the index
  // against the root length 3; the inverted 2..1 lands on the same record
  // shape — both malformed bounds trap, never silently clamp.
  ["slice/end-past-length-trap", 'fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3];\n  let s = xs[2..9];\n  return s.len();\n}\n', "TRAP-OOB", [2, 3]],

  // ---- the E0222 family's placement refusals the early pins did not
  // carry: a view's three-i32 borrowing shape cannot ride these carriers
  // ----
  // An enum payload slot lives on the heap (boxed layout) — Option over a
  // slice included.
  ["slice/enum-payload-reject", 'enum Holder {\n  Some(Slice[i32]),\n  None,\n}\nfn main() -> i32 { return 0; }\n', "DIAG", { message: "enum variants cannot carry 'Slice[i32]'" }],
  // A struct field outlives the region it views.
  ["slice/struct-field-reject", 'struct Row {\n  cells: Slice[i32],\n}\nfn main() -> i32 { return 0; }\n', "DIAG", { message: "struct fields cannot hold 'Slice[i32]'" }],
  // A collection slot is a reference-sized word — the view is three words.
  ["slice/array-element-reject", 'fn main() -> i32 {\n  let views: Array[Slice[i32]] = Array.new();\n  return 0;\n}\n', "DIAG", { message: "collections cannot hold 'Slice[i32]'" }],
  // A closure object may outlive the owner's scope, so the env never
  // captures a view.
  ["slice/closure-capture-reject", 'fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3];\n  let v = xs[0..2];\n  let f = fn() -> i32 {\n    return v.len();\n  };\n  return f();\n}\n', "DIAG", { message: "cannot capture a 'Slice[i32]' value in a closure" }],
];
