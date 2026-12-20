// The compile-refusal pins: the negative-path matrix as permanent pins
// and the ambiguity and label boundaries. The bounded `{` scan
// boundary (COLLECTION_LIT_SCAN_LIMIT = 256) lives here with the
// generated sources it drives.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

// The bounded `{` scan boundary (COLLECTION_LIT_SCAN_LIMIT = 256): a
// parenthesized plus chain of n numbers is 2n+1 tokens, so the `, 3` after
// it lands at token offset 2n+2 from the brace. The scan reads 255 tokens
// after the brace, so n=126 (comma at offset 254) is INSIDE — a set literal
// — and n=127 (comma at 256) is OUTSIDE — the brace reads as a block and
// the comma is a parse error. One padding element flips the meaning.

const plusChain = (n) => Array.from({ length: n }, (_, k) => k + 1).join(" + ");
const scanSrc = (n) =>
  `fn main() -> i32 {\n  let s: Set[i32] = {(${plusChain(n)}), 3};\n  return s.len();\n}\n`;

export const refusals = [
  // ---- The negative-path matrix as permanent pins ----
  // Literals: the empty spellings. `[]` is the empty array (context-typed,
  // riding annotations, returns and arguments), while `{}` under a Set
  // annotation is a pointed type error — the empty set is Set.new() only.
  ["cov/lit/empty-array-sites",
    'fn make() -> Array[string] {\n  return [];\n}\nfn take(xs: Array[i64]) -> i32 {\n  xs.len()\n}\nfn main() -> i32 {\n  let mut a: Array[i32] = [];\n  a.push(41);\n  let mut s = make();\n  s.push("x");\n  let mut n = take([]);\n  n += take([1i64, 2i64]);\n  return a.len() * 1000 + s.len() * 100 + n;\n}\n',
    "", 1102],
  ["cov/lit/empty-set-is-not-braces",
    'fn main() -> i32 {\n  let s: Set[i32] = {};\n  return 0;\n}\n',
    "DIAG",
    { message: "expected 'Set[i32]', found 'Map[i32, i32]'" }],
  // The statement law: a `{` that leads a statement is never a literal — a
  // comma chain there dies as an expression statement followed by a comma.
  ["cov/lit/statement-brace-comma-is-error",
    'fn main() -> i32 {\n  { 1, 2 };\n  return 0;\n}\n',
    "DIAG",
    { message: "expected ';' or '}' after expression, found ','" }],
  // The bounded scan: the same brace one padding element apart flips
  // between set literal and block (see scanSrc above).
  ["cov/lit/scan-256-inside-is-literal", scanSrc(126), "", 2],
  ["cov/lit/scan-256-outside-is-block", scanSrc(127),
    "DIAG",
    { message: "expected ';' or '}' after expression, found ','" }],
  // The map key law: only hashable keys are legal, and an unhashable
  // annotation names the rule.
  ["cov/lit/map-key-hash-law",
    'fn main() -> i32 {\n  let mut m: Map[f64, i32] = Map.new();\n  return 0;\n}\n',
    "DIAG",
    { message: "'f64' cannot be hashed" }],
  // An array literal is a matchable scrutinee now (the slice patterns made
  // it one): the match runs, computes and stays leak-free.
  ["cov/lit/array-scrutinee-runs",
    'fn main() -> i32 {\n  match [1, 2, 3] {\n    [a, b, c] => {\n      return a * 100 + b * 10 + c;\n    }\n    _ => {\n      return 0 - 1;\n    }\n  }\n}\n',
    "",
    123],

  // Deferred init: the branch, loop and `?` shapes, plus the never-assigned
  // heap binding's scope-exit soundness (all five slots release nothing —
  // the leak check below is the law).
  ["cov/defer/nested-if-one-sided",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    if 2 < 3 {\n      x = 10;\n    }\n  } else {\n    x = 30;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["cov/defer/read-in-non-assigning-branch",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    x = 1;\n    return x;\n  } else {\n    return x;\n  }\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["cov/defer/break-path-never-survives",
    'fn main() -> i32 {\n  let x: i32;\n  let mut n = 0;\n  while n < 5 {\n    x = n * 2;\n    if n == 2 {\n      break;\n    }\n    n += 1;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["cov/defer/never-assigned-heap-exit-clean",
    'fn main() -> i32 {\n  let a: Array[i32];\n  let s: Set[string];\n  let m: Map[string, i32];\n  let b: Bytes;\n  let t: (i32, i32);\n  return 0;\n}\n',
    "", 0],
  ["cov/defer/question-assign-runs",
    'fn inner(ok: bool) -> Result[i32, string] {\n  if ok {\n    return Ok(5);\n  }\n  return Err("bad");\n}\nfn load(ok: bool) -> Result[i32, string] {\n  let x: i32;\n  x = inner(ok)?;\n  Ok(x)\n}\nfn main() -> i32 {\n  let ok = match load(true) { Ok(v) => v, Err(_) => 0 - 1 };\n  let errLen = match load(false) { Ok(_) => 0, Err(e) => e.len() as i32 };\n  return ok * 10 + errLen;\n}\n',
    "", 53],
  ["cov/defer/read-through-question",
    'fn inner() -> Result[i32, string] {\n  Ok(1)\n}\nfn load() -> Result[i32, string] {\n  let r: Result[i32, string];\n  let v = r?;\n  Ok(v)\n}\n',
    "DIAG",
    { message: "not assigned yet" }],

  // Overloads: the precedence law where the two orders disagree (a 1-arg
  // call resolves onto the arity-1 member even though the 2-arg member's
  // first parameter could take the literal — arity filters FIRST), and the
  // args-checked-once law as an RC churn probe: a double check would plan a
  // second release of the freshly built string/array and corrupt the
  // free-list mid-loop.
  ["cov/overload/arity-first-discriminator",
    'fn f(a: i32, b: i32) -> i32 {\n  10\n}\nfn f(a: i64) -> i32 {\n  20\n}\nfn main() -> i32 {\n  return f(1);\n}\n',
    "", 20],
  ["cov/overload/args-once-rc-churn",
    'fn f(a: string) -> i32 {\n  a.len()\n}\nfn f(a: Array[i32]) -> i32 {\n  a.len()\n}\nfn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 500 {\n    let s = "iter " + "x";\n    total += f(s);\n    let arr: Array[i32] = [i, i + 1];\n    total += f(arr);\n    i += 1;\n  }\n  return total;\n}\n',
    "", 4000],

  // ---- The ambiguity and label boundaries as pins ----
  // Overload ambiguity: an unsuffixed literal that fits two same-arity
  // numeric candidates refuses (the pointed fix is an explicit type), and an
  // empty `[]` between two array-typed members refuses the same way — the
  // literal re-inference law's two named consequences.
  ["cov2/overload/unsuffixed-literal-ambiguous",
    'fn f(a: i32) -> i32 {\n  1\n}\nfn f(a: i64) -> i32 {\n  2\n}\nfn main() -> i32 {\n  f(1)\n}\n',
    "DIAG",
    { message: "call to 'f' is ambiguous between 'f(i32) -> i32' and 'f(i64) -> i32'" }],
  ["cov2/overload/empty-literal-ambiguous",
    'fn f(a: Array[i32]) -> i32 {\n  1\n}\nfn f(a: Array[i64]) -> i32 {\n  2\n}\nfn main() -> i32 {\n  f([])\n}\n',
    "DIAG",
    { message: "call to 'f' is ambiguous between 'f(Array[i32]) -> i32' and 'f(Array[i64]) -> i32'" }],
  // Same arity AND same parameter types is a redefinition, not an overload —
  // the return type cannot distinguish members.
  ["cov2/overload/same-params-redefinition",
    'fn f(a: i32) -> i32 {\n  1\n}\nfn f(a: i32) -> i32 {\n  2\n}\nfn main() -> i32 {\n  f(1)\n}\n',
    "DIAG",
    { message: "already defined with the same parameter types (i32) -> i32" }],
  // Deferred init: a closure captures at CREATION, so capturing the binding
  // before its assignment is the same use error as a plain read.
  ["cov2/defer/closure-capture-unassigned",
    'fn main() -> i32 {\n  let x: i32;\n  let f = fn() -> i32 {\n    x\n  };\n  x = 1;\n  return f();\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  // Loop labels: an unresolved label names the enclosing-loop rule with the
  // `label: while` spelling, a same-named loop nested inside another refuses
  // (uniqueness down the nesting), and the sibling-reuse law the uniqueness
  // rule implies stays legal and runs.
  ["cov2/label/break-unresolved",
    'fn main() -> i32 {\n  for i in 0..2 {\n    break nowhere;\n  }\n  0\n}\n',
    "DIAG",
    { message: "'break' label 'nowhere' names no enclosing loop" }],
  ["cov2/label/continue-unresolved",
    'fn main() -> i32 {\n  for i in 0..2 {\n    continue ghost;\n  }\n  0\n}\n',
    "DIAG",
    { message: "'continue' label 'ghost' names no enclosing loop" }],
  ["cov2/label/duplicate-nested",
    'fn main() -> i32 {\n  a: for i in 0..2 {\n    a: for j in 0..2 {\n      break a;\n    }\n  }\n  0\n}\n',
    "DIAG",
    { message: "label 'a' is already used by an enclosing loop" }],
  ["cov2/label/sibling-names-reuse-runs",
    'fn main() -> i32 {\n  let mut dup = 0;\n  twin: for i in 0..2 {\n    dup += i + 1;\n  }\n  twin: for j in 0..3 {\n    dup += j + 1;\n  }\n  return dup;\n}\n',
    "", 9],
  // Collection literal type mismatches: each element slot names its row —
  // the array element, the map key, the map value, the set element.
  ["cov2/lit/array-element-mismatch",
    'fn main() -> i32 {\n  let a: Array[i32] = [1, "x"];\n  0\n}\n',
    "DIAG",
    { message: "array literal element: expected 'i32', found 'string'" }],
  ["cov2/lit/map-key-mismatch",
    'fn main() -> i32 {\n  let m: Map[string, i32] = { 1: 2 };\n  0\n}\n',
    "DIAG",
    { message: "map literal key: expected 'string', found 'i32'" }],
  ["cov2/lit/map-value-mismatch",
    'fn main() -> i32 {\n  let m: Map[string, i32] = { "k": "v" };\n  0\n}\n',
    "DIAG",
    { message: "map literal value: expected 'i32', found 'string'" }],
  ["cov2/lit/set-element-mismatch",
    'fn main() -> i32 {\n  let s: Set[i32] = { 1, "x" };\n  0\n}\n',
    "DIAG",
    { message: "set literal element: expected 'i32', found 'string'" }],

  // Bytes.new(n) clamps: the counts below the 8-byte starter (0, negative,
  // 1, 7) behave exactly like the plain form — one shared checksum, one len.
  ["cov/bytes/new-clamp-edges",
    'fn fill(n: i32) -> i64 {\n  let mut b: Bytes = Bytes.new(n);\n  let mut i = 0;\n  while i < 9 {\n    b.push(i % 251);\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  for x in b {\n    s += x as i64;\n  }\n  return s * 100 + b.len() as i64;\n}\nfn main() -> i32 {\n  let a = fill(0);\n  let mut b = fill(0 - 1);\n  let c = fill(1);\n  let d = fill(7);\n  if a == b && b == c && c == d {\n    return 1;\n  }\n  return 0;\n}\n',
    "", 1],
  // The wrap law through every spelling: the store keeps the value's low
  // eight bits — 256 -> 0, 300 -> 44, -1 -> 255, compound += wraps
  // 255 + 1 -> 0 and 0 - 1 -> 255, and set(0, 257) stores 1.
  ["cov/bytes/set-wrap-law",
    'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(0);\n  b[0] = 256;\n  let a = b[0] as i32;\n  b[0] = 300;\n  let c = b[0] as i32;\n  b[0] = 0 - 1;\n  let d = b[0] as i32;\n  b[0] = 255;\n  b[0] += 1;\n  let e = b[0] as i32;\n  b[0] = 0;\n  b[0] -= 1;\n  let g = b[0] as i32;\n  b.set(0, 257);\n  let h = b[0] as i32;\n  return a * 100000 + c * 10000 + d * 1000 + e * 100 + g * 10 + h;\n}\n',
    "", 697551],
  // The write sugar evaluates its index and value expressions exactly once:
  // the pop() index lands the write on the popped element and the array
  // keeps one element — a second evaluation would land on element 0.
  ["cov/bytes/write-side-effect-once",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(0);\n  a.push(1);\n  let mut b = Bytes.new();\n  b.push(0);\n  b.push(0);\n  b[a.pop()] = 7;\n  return b[1] * 10 + a.len() + b[0];\n}\n',
    "", 71],
  // The unchecked hatch agrees with the checked set wherever both are in
  // range (same final state), and its value law is the same low-8-bits
  // store.
  ["cov/bytes/set-unchecked-law",
    'fn fill(hatch: bool) -> i32 {\n  let mut b: Bytes = Bytes.new(16);\n  b.push(1);\n  b.push(2);\n  if hatch {\n    b.setUnchecked(0, 10);\n    b.setUnchecked(1, 20);\n  } else {\n    b.set(0, 10);\n    b.set(1, 20);\n  }\n  return b[0] as i32 * 100 + b[1] as i32;\n}\nfn main() -> i32 {\n  let viaSet = fill(false);\n  let viaHatch = fill(true);\n  if viaSet != viaHatch {\n    return 1;\n  }\n  return viaSet * 10;\n}\n',
    "", 10200],

];

