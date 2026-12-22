// The pipeline and host-boundary claims: the first-class std
// dependency, the json tree <-> types law, division/remainder by a
// constant, the trap records for the checked runtime failures, Result
// main's Err contract, host externs declared in rho, the build/run
// reports, and the rich (ptr, len) boundary.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const pipeline = [
  // ---- std: the first-class builtin dependency ----
  // The program imports the toolchain's std the way user programs do —
  // `import "std/json";`, extension-less, through the builtin dependency the
  // host registers — and the parsed document's sum pins the route: the
  // module really came from the std directory, compiled and run leak-free.
  ["std/import-json", "STDDEP", "", 176],

  // ---- the json tree ↔ types law: the synthesized ToJson/FromJson impls ----
  // std/json declares the two contracts; the compiler writes the impls the
  // first time a call site needs one (the Show printer's law, no attribute
  // syntax), a user impl always wins, and the round trip is a fixed point.
  // Each probe compiles through the real multi-file pipeline against the
  // toolchain std and ends leak-free.
  // A struct's fields are keys in key order; the decode inverts it.
  ["json/synth-struct-roundtrip", "STDDEP " + 'import "std/json";\nstruct Sensor {\n  label: string,\n  reading: i64,\n  ratio: f64,\n  raw: Bytes,\n  active: bool,\n}\nfn main() -> Result[i32, string] {\n  let s = Sensor { label: "attic", reading: 42, ratio: 2.5, raw: "b".intoBytes(), active: true };\n  let doc = json.serializeText(s.toJson());\n  println(doc);\n  let back: Sensor = json.parseAs[Sensor](doc.intoBytes()).mapErr(fn(e) => e.msg)?;\n  if json.serializeText(back.toJson()) != doc {\n    return Result.Err("not a fixed point");\n  }\n  Result.Ok(0)\n}\n',
    '{"active":true,"label":"attic","ratio":2.5,"raw":"b","reading":42}\n', 0],
  // The enum shapes: a payload-less variant is the string of its name, a
  // payload variant the {"tag": Name, "values": [...]} object; Option is
  // nullable, Result ok/err, a tuple an array.
  ["json/synth-enum-shapes", "STDDEP " + 'import "std/json";\nenum Event {\n  Boot,\n  Key(string),\n  Move(i32, i32),\n}\nfn main() -> Result[i32, string] {\n  println(json.serializeText(Event.Boot.toJson()));\n  println(json.serializeText(Event.Key("q").toJson()));\n  println(json.serializeText(Event.Move(3, 4).toJson()));\n  println(json.serializeText(Option.None.toJson()));\n  println(json.serializeText(Option.Some(7).toJson()));\n  println(json.serializeText(Result.Err("bad").toJson()));\n  println(json.serializeText((1, "two").toJson()));\n  let doc = json.serializeText(Event.Move(3, 4).toJson());\n  let back: Event = json.parseAs[Event](doc.intoBytes()).mapErr(fn(e) => e.msg)?;\n  if json.serializeText(back.toJson()) != doc {\n    return Result.Err("not a fixed point");\n  }\n  Result.Ok(0)\n}\n',
    '"Boot"\n{"tag":"Key","values":["q"]}\n{"tag":"Move","values":[3,4]}\nnull\n7\n{"err":"bad"}\n[1,"two"]\n', 0],
  // A recursive shape terminates: the signature registers before the body
  // checks, so the chain's nested need resolves by name.
  ["json/synth-recursive-chain", "STDDEP " + 'import "std/json";\nstruct Chain {\n  val: i32,\n  next: Option[Chain],\n}\nfn main() -> Result[i32, string] {\n  let c = Chain { val: 1, next: Option.Some(Chain { val: 2, next: Option.None }) };\n  let doc = json.serializeText(c.toJson());\n  println(doc);\n  let back: Chain = json.parseAs[Chain](doc.intoBytes()).mapErr(fn(e) => e.msg)?;\n  if json.serializeText(back.toJson()) != doc {\n    return Result.Err("not a fixed point");\n  }\n  Result.Ok(0)\n}\n',
    '{"next":{"next":null,"val":2},"val":1}\n', 0],
  // A user impl wins over the synthesized form in both directions (the
  // synthesized forms never run).
  ["json/synth-user-impl-wins", "STDDEP " + 'import "std/json";\nstruct Custom {\n  n: i32,\n}\nimpl json.ToJson for Custom {\n  fn toJson(self) -> json.Json {\n    json.Json.Str("custom".intoBytes())\n  }\n}\nimpl json.FromJson for Custom {\n  fn fromJson(v: json.Json) -> Result[Custom, json.JErr] {\n    match json.asText(v) {\n      Option.Some("custom") => Result.Ok(Custom { n: 99 }),\n      _ => Result.Err(json.JErr { msg: "not the custom spelling", pos: 0 - 1 }),\n    }\n  }\n}\nfn main() -> Result[i32, string] {\n  println(json.serializeText(Custom { n: 1 }.toJson()));\n  let back: Custom = json.parseAs[Custom]("\\"custom\\"".intoBytes()).mapErr(fn(e) => e.msg)?;\n  println(back.n);\n  Result.Ok(0)\n}\n',
    '"custom"\n99\n', 0],
  // A T: json.ToJson bound materializes the compiler-provided impl at the
  // generic call (the bound is a reachability site, like Show's).
  ["json/synth-bound-generic", "STDDEP " + 'import "std/json";\nstruct P {\n  x: i32,\n}\nfn write[T: json.ToJson](v: T) -> string {\n  json.serializeText(v.toJson())\n}\nfn main() -> i32 {\n  println(write(P { x: 5 }));\n  return 0;\n}\n',
    '{"x":5}\n', 0],
  // The decode failures name the member that failed at the tree law's
  // pos -1, one path step per level; the parse's own offset rides through.
  ["json/synth-decode-errors", "STDDEP " + 'import "std/json";\nstruct Line {\n  from: Point,\n  tag: Option[string],\n}\nstruct Point {\n  x: i32,\n  y: i32,\n}\nenum Color {\n  Red,\n  Green,\n}\nfn miss[T: json.FromJson](text: string) -> string {\n  match json.parseAs[T](text.intoBytes()) {\n    Result.Ok(_) => "ok",\n    Result.Err(e) => "${e.msg} @ ${e.pos}",\n  }\n}\nfn main() -> i32 {\n  println(miss[Point]("{\\"x\\":1}"));\n  println(miss[Line]("{\\"from\\":{\\"x\\":1}}"));\n  println(miss[Color]("\\"Blue\\""));\n  println(miss[Point]("{\\"x\\" 1,\\"y\\":2}"));\n  return 0;\n}\n',
    "field 'y': missing @ -1\nfield 'from': field 'y': missing @ -1\nunknown variant of 'Color' @ -1\nexpected ':' after object key @ 5\n", 0],
  // A member the tree cannot carry refuses with the contract named at the
  // call site (the exact blocker, pinned by needle).
  ["json/synth-map-member-reject", "STDDEP " + 'import "std/json";\nstruct Holder {\n  bag: Map[string, i32],\n}\nfn main() -> i32 {\n  let h = Holder { bag: Map.new() };\n  return h.toJson().len();\n}\n',
    "COMPILE-REJECT a 'Map[string, i32]' member has no document order", 0],
    ["fmath/f32-subnormal-bits", 'fn main() -> i32 {\n  let sub = f32.fromBits(1i32);\n  if sub.toBits() != 1 {\n    return 1;\n  }\n  if f32.fromBits(2147483647i32).toBits() != 2147483647 {\n    return 2;\n  }\n  if 7.5f32.min(2.5f32).toBits() != 1075838976 {\n    return 3;\n  }\n  0\n}\n', "", 0],

  // ---- division/remainder by a constant: bit-identical to the runtime div ----
  // 500 seeded operands drive BOTH forms in the same program: the reduced
  // multiply-high+shift (literal divisor 7, the classic add-indicator magic)
  // and the runtime div (array-element divisor). Any divergence returns early.
  ["div/const-i32-magic7-differential", 'fn main() -> i32 {\n  let d = 7;\n  let mut arr: Array[i32] = Array.new();\n  arr.push(d);\n  let mut s = 12345;\n  let mut i = 0;\n  while i < 500 {\n    let a = s;\n    if a / d != a / arr.get(0) {\n      return 1;\n    }\n    if a % d != a % arr.get(0) {\n      return 2;\n    }\n    s = s * 1103515245 + 12345;\n    i += 1;\n  }\n  0\n}\n', "", 0],
  // i64: the 32-bit-pair mulhs path (no 128-bit multiply) against the runtime
  // div, plus the i64 MIN boundary and the power-of-two shift path (divisor
  // 2 and -2 with negative dividends).
  ["div/const-i64-pairs-differential", 'fn main() -> i64 {\n  let d = 1000003i64;\n  let mut arr: Array[i64] = Array.new();\n  arr.push(d);\n  let mut s: i64 = 88172645463325252i64;\n  let mut i = 0;\n  while i < 500 {\n    let a = s;\n    if a / d != a / arr.get(0) {\n      return 1i64;\n    }\n    if a % d != a % arr.get(0) {\n      return 2i64;\n    }\n    s = s * 6364136223846793005i64 + 1442695040888963407i64;\n    i += 1;\n  }\n  let mn = -9223372036854775807i64 - 1;\n  if mn / 1000003i64 != mn / arr.get(0) {\n    return 3i64;\n  }\n  let mut two: Array[i64] = Array.new();\n  two.push(-2i64);\n  if mn / -2i64 != mn / two.get(0) {\n    return 4i64;\n  }\n  if mn % -2i64 != mn % two.get(0) {\n    return 5i64;\n  }\n  0i64\n}\n', "", 0n],
  // Compound assignment forms reduce like the binary operators (local, i64).
  ["div/const-compound-forms", 'fn main() -> i32 {\n  let mut x = 1000000;\n  x /= 7;\n  let a = x;\n  x %= 7;\n  if a != 142857 || x != 1 {\n    return 1;\n  }\n  let mut y: i64 = 4294967297i64;\n  y /= 10i64;\n  y %= 1000i64;\n  if y != 729i64 {\n    return 2;\n  }\n  0\n}\n', "", 0],
  // The trap laws are preserved: constant divisor 0 keeps the trapping
  // runtime div, and i32.MIN / -1 stays plain (the reduced form is used only
  // where it cannot change a trap). The plain div now carries the check, so
  // each fills the trap record (kind 3) before the engine could see the raw
  // instruction.
  ["div/const-zero-traps", 'fn main() -> i32 {\n  let a = 5;\n  return a / 0;\n}\n', "TRAP", 0],
  ["div/min-minus-one-traps", 'fn main() -> i32 {\n  let m = -2147483647 - 1;\n  return m / -1;\n}\n', "TRAP", 0],
  ["div/i64-zero-traps", 'fn main() -> i64 {\n  let a: i64 = 5;\n  return a / 0i64;\n}\n', "TRAP", 0],

  // ---- trap records for the checked runtime failures (kinds 3, 4, 5) ----
  // The TRAP-KIND sentinel compiles the probe (with its optional build
  // options), runs main expecting a trap, and checks the fixed trap record:
  // kind, optionally index/length/msg, and the site offset being a real
  // position in the source. `reentry` calls main a second time on the same
  // instance and checks the SECOND record — the globals-persist contract
  // says a trapped call must not poison re-entry. `zeroRecord` (with
  // depthLimit: false) pins the engine-only path: the module traps without
  // writing any record.
  // A variable zero divisor: the record names divisor 0, dividend 7, and the
  // division site.
  ["trap/div-by-zero-record", 'fn main() -> i32 {\n  let zero = 0;\n  let a = 7;\n  a / zero\n}\n',
    "TRAP-KIND", { kind: 3, index: 0, length: 7 }],
  // The wasm overflow corner MIN / -1: divisor -1, dividend MIN's bits.
  ["trap/min-minus-one-record", 'fn main() -> i32 {\n  let m = -2147483647 - 1;\n  let d = 0 - 1;\n  m / d\n}\n',
    "TRAP-KIND", { kind: 3, index: -1 }],
  // i64 division rides the same kind with its low words.
  ["trap/i64-div-zero-record", 'fn main() -> i64 {\n  let z: i64 = 0;\n  let a: i64 = -12;\n  a / z\n}\n',
    "TRAP-KIND", { kind: 3, index: 0 }],
  // assert success runs clean; assert failure traps kind 5 carrying the
  // message's pool address and length (the runner decodes the bytes).
  ["trap/assert-passes", 'fn main() -> i32 {\n  assert(2 + 2 == 4, "math holds");\n  7\n}\n', "", 7],
  ["trap/assert-fails-with-message", 'fn main() -> i32 {\n  let x = 5;\n  assert(x > 10, "x must be greater than 10");\n  0\n}\n',
    "TRAP-KIND", { kind: 5, msg: "x must be greater than 10" }],
  // debug_assert is silent by default — and its condition is NOT evaluated
  // (boom() would itself trap out-of-bounds if it ran).
  ["trap/debug-assert-off", 'fn boom() -> bool {\n  let mut a: Array[i32] = Array.new();\n  a.get(9) == 0\n}\nfn main() -> i32 {\n  debug_assert(boom(), "never checked");\n  7\n}\n',
    "", 7],
  // With debug: true the same call checks and traps with its message.
  ["trap/debug-assert-on", 'fn main() -> i32 {\n  debug_assert(1 == 2, "debug only");\n  0\n}\n',
    "TRAP-KIND", { kind: 5, msg: "debug only", build: { debug: true } }],
  // unreachable marks impossibility and reports like an assertion.
  ["trap/unreachable-record", 'fn must(n: i32) -> i32 {\n  if n == 1 { 10 } else { unreachable("n is always 1 here") }\n}\nfn main() -> i32 {\n  must(2)\n}\n',
    "TRAP-KIND", { kind: 5, msg: "n is always 1 here" }],
  // Runaway recursion: the default budget 524288 bytes fires when the
  // charged frames pass it, and the record's offset names the recursive
  // function's declaration. The frame is frame-heavy (56 live slots), so
  // the trap lands around 230 frames — well before any engine's native
  // stack — on Node, JavaScriptCore and wasmtime alike.
  ["trap/stack-budget-record", 'fn heavy(n: i32, b0: i32, b1: i32, b2: i32, b3: i32, b4: i32, b5: i32, b6: i32) -> i32 {\n  let a0 = n;\n  let a1 = a0 + 1;\n  let a2 = a1 + 2;\n  let a3 = a2 + 3;\n  let a4 = a3 + 4;\n  let a5 = a4 + 5;\n  let a6 = a5 + 6;\n  let a7 = a6 + 7;\n  let a8 = a7 + 8;\n  let a9 = a8 + 9;\n  let a10 = a9 + 10;\n  let a11 = a10 + 11;\n  let a12 = a11 + 12;\n  let a13 = a12 + 13;\n  let a14 = a13 + 14;\n  let a15 = a14 + 15;\n  let a16 = a15 + 16;\n  let a17 = a16 + 17;\n  let a18 = a17 + 18;\n  let a19 = a18 + 19;\n  let a20 = a19 + 20;\n  let a21 = a20 + 21;\n  let a22 = a21 + 22;\n  let a23 = a22 + 23;\n  let a24 = a23 + 24;\n  let a25 = a24 + 25;\n  let a26 = a25 + 26;\n  let a27 = a26 + 27;\n  let a28 = a27 + 28;\n  let a29 = a28 + 29;\n  let a30 = a29 + 30;\n  let a31 = a30 + 31;\n  let a32 = a31 + 32;\n  let a33 = a32 + 33;\n  let a34 = a33 + 34;\n  let a35 = a34 + 35;\n  let a36 = a35 + 36;\n  let a37 = a36 + 37;\n  let a38 = a37 + 38;\n  let a39 = a38 + 39;\n  let a40 = a39 + 40;\n  let a41 = a40 + 41;\n  let a42 = a41 + 42;\n  let a43 = a42 + 43;\n  let a44 = a43 + 44;\n  let a45 = a44 + 45;\n  let a46 = a45 + 46;\n  let a47 = a46 + 47;\n  if n <= 0 { a47 + b0 } else { 1 + heavy(n - 1, b1, b2, b3, b4, b5, b6, b0) }\n}\nfn main() -> i32 {\n  heavy(10000, 0, 0, 0, 0, 0, 0, 0)\n}\n',
    "TRAP-KIND", { kind: 4, index: 524288, lengthAtMost: 524288 }],
  // The budget is bytes: the same frame-heavy recursion under a quarter of
  // the budget traps with the budget in the record's index word.
  ["trap/stack-budget-scaled", 'fn heavy(n: i32, b0: i32, b1: i32, b2: i32, b3: i32, b4: i32, b5: i32, b6: i32) -> i32 {\n  let a0 = n;\n  let a1 = a0 + 1;\n  let a2 = a1 + 2;\n  let a3 = a2 + 3;\n  let a4 = a3 + 4;\n  let a5 = a4 + 5;\n  let a6 = a5 + 6;\n  let a7 = a6 + 7;\n  let a8 = a7 + 8;\n  let a9 = a8 + 9;\n  let a10 = a9 + 10;\n  let a11 = a10 + 11;\n  let a12 = a11 + 12;\n  let a13 = a12 + 13;\n  let a14 = a13 + 14;\n  let a15 = a14 + 15;\n  let a16 = a15 + 16;\n  let a17 = a16 + 17;\n  let a18 = a17 + 18;\n  let a19 = a18 + 19;\n  let a20 = a19 + 20;\n  let a21 = a20 + 21;\n  let a22 = a21 + 22;\n  let a23 = a22 + 23;\n  let a24 = a23 + 24;\n  let a25 = a24 + 25;\n  let a26 = a25 + 26;\n  let a27 = a26 + 27;\n  let a28 = a27 + 28;\n  let a29 = a28 + 29;\n  let a30 = a29 + 30;\n  let a31 = a30 + 31;\n  let a32 = a31 + 32;\n  let a33 = a32 + 33;\n  let a34 = a33 + 34;\n  let a35 = a34 + 35;\n  let a36 = a35 + 36;\n  let a37 = a36 + 37;\n  let a38 = a37 + 38;\n  let a39 = a38 + 39;\n  let a40 = a39 + 40;\n  let a41 = a40 + 41;\n  let a42 = a41 + 42;\n  let a43 = a42 + 43;\n  let a44 = a43 + 44;\n  let a45 = a44 + 45;\n  let a46 = a45 + 46;\n  let a47 = a46 + 47;\n  if n <= 0 { a47 + b0 } else { 1 + heavy(n - 1, b1, b2, b3, b4, b5, b6, b0) }\n}\nfn main() -> i32 {\n  heavy(10000, 0, 0, 0, 0, 0, 0, 0)\n}\n',
    "TRAP-KIND", { kind: 4, index: 131072, lengthAtMost: 131072, build: { stackBudget: 131072 } }],
  // Re-entry on the same instance after a budget trap: the second main call
  ["trap/stack-budget-reentry-fresh", 'fn spin(n: i32) -> i32 {\n  1 + spin(n - 1)\n}\nfn main() -> i32 {\n  spin(3)\n}\n',
    "TRAP-KIND", { kind: 4, index: 524288, lengthAtMost: 524288, reentry: true }],
  // stackBudget: false removes the check entirely: the runaway recursion is
  ["trap/stack-budget-off-engine-trap", 'fn spin(n: i32) -> i32 {\n  1 + spin(n - 1)\n}\nfn main() -> i32 {\n  spin(3)\n}\n',
    "TRAP-KIND", { kind: 0, zeroRecord: true, build: { stackBudget: false } }],

  // ---- Out of memory carries its source ----
  // A sited allocation past the memory maximum files its site into the
  // record's offset word: `make` builds only at the recursion's base (line
  // 4's construction) and moves the value up unchanged, and the builder-form
  // Array.new preallocates its buffer once at the start, so EVERY allocation
  // after startup is that 112-byte construction — the wall always lands
  // there, at the same recursion depth. The built elements stay alive in the
  // array, or the free list would absorb the blocks and the program would
  // run forever.
  ['trap/oom-site-record', "struct Big { f0: i64, f1: i64, f2: i64, f3: i64, f4: i64, f5: i64, f6: i64, f7: i64, f8: i64, f9: i64, f10: i64, f11: i64 }\nfn make(n: i32) -> Big {\n  if n <= 0 {\n    return Big { f0: 0, f1: 0, f2: 0, f3: 0, f4: 0, f5: 0, f6: 0, f7: 0, f8: 0, f9: 0, f10: 0, f11: 0 };\n  }\n  let inner = make(n - 1);\n  return inner;\n}\nfn main() -> i32 {\n  let keep = Array.new(300000, fn(i) => make(2));\n  return keep.len();\n}\n",
    "TRAP-KIND", { kind: 2, indexNonzero: true, build: { maxPages: 64 } }],
  // A helper-side allocation carries no site: the array's buffer growth is a
  // shared runtime helper's rho_raw_alloc, and its refusal reads offset 0 —
  // the same 0-law the alloc-log's site column keeps. One page keeps the
  // wall close (the growth refuses within the first pushes).
  ['trap/oom-helper-no-site', 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  for i in 0..2000000 {\n    a.push(i);\n  }\n  0\n}\n',
    "TRAP-KIND", { kind: 2, indexNonzero: true, offsetZero: true, build: { maxPages: 1 } }],

  // ---- Result main's Err: the kind-7 record contract ----
  // The record's index word carries the payload string's address when E is
  // `string` (the host decodes and quotes it — `rho test`'s failure report
  // does), and stays 0 for every other payload: the diagnostic line itself
  // is the payload's carrier there.
  ["errmain/string-payload-record", 'fn main() -> Result[i32, string] {\n  Err("disk full")\n}\n',
    "TRAP-KIND", { kind: 7, indexNonzero: true, payloadText: "disk full" }],
  // An enum payload — however the epilogue renders it, Show printer or the
  // bare variant name — records no address: index 0, offset nonzero.
  ["errmain/enum-payload-record", 'enum IoErr { NotFound(i32) }\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr.NotFound(3))\n}\n',
    "TRAP-KIND", { kind: 7, index: 0 }],
  // The `?` propagation path writes the same kind-7 record at the `?` site.
  ["errmain/qmark-enum-payload-record", 'enum IoErr { Lost(string) }\nfn work() -> Result[i32, IoErr] {\n  Err(IoErr.Lost("gone"))\n}\nfn main() -> Result[i32, IoErr] {\n  work()?;\n  Ok(0)\n}\n',
    "TRAP-KIND", { kind: 7, index: 0 }],

  // ---- extern: host functions declared in rho ----
  // A host function declared with `extern` compiles to a wasm import: the
  // probe provides the JS side through instantiateRho's `imports` option,
  // the call result crosses back, and the leak check confirms the boundary
  // moves plain scalars only.
  ["extern/roundtrip-scalars", 'extern "env" fn add(a: i32, b: i32) -> i32;\nextern "env" fn widen(x: i64) -> i64;\nextern "env" fn scale(f: f64) -> f64;\nfn main() -> i64 {\n  widen(add(20, 2) as i64) + (scale(1.5) as i64)\n}\n',
    "EXTERN-RUN", { env: { add: (a, b) => a + b, widen: (x) => x * 2n, scale: (f) => f * 2 }, want: 47n }],
  // Tree-shaking: an extern nothing calls contributes NO import — the module
  // instantiates with an empty import object (expectImports: []).
  ["extern/unused-import-section-empty", 'extern "env" fn ghost() -> i32;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { env: {}, expectImports: [], want: undefined }],
  // Only the reachable extern appears: the import section names the called
  // one, the dead one is absent, and a JS `other.host` module never materializes.
  ["extern/only-reachable-imports", 'extern "env" fn used() -> i32;\nextern "other.host" fn dead() -> i32;\nfn main() {\n  used();\n}\n',
    "EXTERN-RUN", { env: { used: () => 42 }, expectImports: ["env.used"], want: undefined }],
  // Negative: a signature past the boundary set is rejected with the E0202
  // diagnostic (the rich kinds cross now — the same set the exports take —
  // a scalar-keyed Map[string, i32] parameter compiles clean since item 79's
  // collection rows joined the shared table, so the refusal case is the
  // Result parameter: an Err arm has no receiving mapping on the extern
  // side).
  ["extern/map-param-reject", 'extern "env" fn shout(m: Result[i32, string]);\nfn main() {\n  0;\n}\n',
    "COMPILE-REJECT", 0],
  // The tree-shaking law crossing the clock namespace: a `rho_clock`
  // extern declared but never CALLED contributes no import at all, so a
  // host merges no clock group and the module instantiates bare. (A called
  // clock extern is the std-law/clock-instant-wall probe's other half.)
  ["clock/uncalled-extern-no-import", 'extern "rho_clock" fn monotonicMs() -> f64;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { env: {}, expectImports: [], want: undefined }],
  // std/securerandom's tree-shaking law, the same shape one namespace over:
  // a module whose extern names rho_securerandom but never calls it
  // instantiates with an EMPTY import object — importing the unit without
  // drawing names no import on any host.
  ["securerandom/uncalled-extern-no-import", 'extern "rho_securerandom" fn secureBytesHost(n: i32) -> Bytes;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { ns: "rho_securerandom", env: {}, expectImports: [], want: undefined }],
  // Calling the extern names the import: the section carries exactly the
  // (namespace, field) pair, and the host's bytes cross the raw boundary —
  // the JS side builds the Bytes the ABI way (rho_abi_alloc + payload at
  // ptr+20), the module reads the length and folds the content.
  ["securerandom/called-names-import", 'extern "rho_securerandom" fn secureBytesHost(n: i32) -> Bytes;\nfn main() -> i64 {\n  let b = secureBytesHost(4);\n  let mut t: i64 = b.len() as i64;\n  let mut i = 0;\n  while i < b.len() {\n    t = t * 251 + b[i] as i64;\n    i += 1;\n  }\n  t\n}\n',
    "EXTERN-RUN", { ns: "rho_securerandom", env: (box) => ({ secureBytesHost: (n) => { const { rho_abi_alloc, memory } = box.ex; const p = rho_abi_alloc(n, 2); new Uint8Array(memory.buffer).set([11, 22, 33, 44].slice(0, n), new DataView(memory.buffer).getUint32(p + 20, true)); return p; } }), want: 16051844114n, expectImports: ["rho_securerandom.secureBytesHost", "wasi_snapshot_preview1.proc_exit"] }],
  // web/canvas's tree-shaking law, the same shape two namespaces over: a
  // module whose extern names rho_canvas but never calls it instantiates
  // with an EMPTY import object — importing the unit without drawing
  // names no import on any host.
  ["canvas/uncalled-extern-no-import", 'extern "rho_canvas" fn canvasCreateHost(w: i32, h: i32) -> i32;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { ns: "rho_canvas", env: {}, expectImports: [], want: undefined }],
  // Calling the extern names the import — the section carries exactly the
  // qualified (namespace, field) pairs — and the handle law crosses the
  // raw boundary: the host issues the handles (1, then 2, ...), a close
  // on a live handle answers 1, a close on the already-dead handle
  // answers 0, and the module folds the three answers.
  ["canvas/called-names-import", 'extern "rho_canvas" fn canvasCreateHost(w: i32, h: i32) -> i32;\nextern "rho_canvas" fn canvasCloseHost(h: i32) -> i32;\nfn main() -> i32 {\n  let c = canvasCreateHost(2, 1);\n  let first = canvasCloseHost(c);\n  let second = canvasCloseHost(c);\n  c + first + second\n}\n',
    "EXTERN-RUN", { ns: "rho_canvas", env: (() => { let next = 1; const live = new Set(); return { canvasCreateHost: () => { const h = next++; live.add(h); return h; }, canvasCloseHost: (h) => (live.delete(h) ? 1 : 0) }; })(), want: 2, expectImports: ["rho_canvas.canvasCreateHost", "rho_canvas.canvasCloseHost", "wasi_snapshot_preview1.proc_exit"] }],
  // The ImageData round trip and its borrowed window: the module puts a
  // 16-byte pattern through the raw boundary (the env reads length at
  // +12 and the payload at +20 DURING the call), then mutates its own
  // source, then gets the region back — the surface shows the bytes as
  // of the put, so the comparison against the untouched copy holds.
  ["canvas/pixel-window-roundtrip", 'extern "rho_canvas" fn canvasCreateHost(w: i32, h: i32) -> i32;\nextern "rho_canvas" fn canvasPutPixelsHost(h: i32, pixels: Bytes, x: i32, y: i32, w: i32, ht: i32) -> i32;\nextern "rho_canvas" fn canvasGetPixelsHost(h: i32, dst: Bytes, x: i32, y: i32, w: i32, ht: i32) -> i32;\nfn main() -> i32 {\n  let c = canvasCreateHost(4, 1);\n  let mut src = Bytes.new(16);\n  let mut orig = Bytes.new(16);\n  let mut i = 0;\n  while i < 16 {\n    let v = (i * 17 + 5) % 256;\n    src.push(v);\n    orig.push(v);\n    i += 1;\n  }\n  let _ = canvasPutPixelsHost(c, src, 0, 0, 4, 1);\n  i = 0;\n  while i < 16 {\n    src.set(i, 99);\n    i += 1;\n  }\n  let mut back = Bytes.new(16);\n  let mut j = 0;\n  while j < 16 {\n    back.push(0);\n    j += 1;\n  }\n  let _ = canvasGetPixelsHost(c, back, 0, 0, 4, 1);\n  let mut same = true;\n  j = 0;\n  while j < 16 {\n    if back.get(j) != orig.get(j) {\n      same = false;\n    }\n    j += 1;\n  }\n  if same { 1 } else { 0 }\n}\n',
    "EXTERN-RUN", { ns: "rho_canvas", env: (box) => { const surfaces = new Map(); const payload = (p) => { const { memory } = box.ex; const v = new DataView(memory.buffer); const bytes = new Uint8Array(memory.buffer); const len = v.getUint32(p + 12, true); const at = v.getUint32(p + 20, true); return bytes.subarray(at, at + len); }; return { canvasCreateHost: (w, h) => { surfaces.set(surfaces.size + 1, { w, h, pixels: new Uint8Array(w * h * 4) }); return surfaces.size; }, canvasPutPixelsHost: (h, p, x, y, w, ht) => { const s = surfaces.get(h); if (s === undefined || w <= 0 || ht <= 0 || x < 0 || y < 0 || x + w > s.w || y + ht > s.h) return 0; const data = payload(p); if (data.length < w * ht * 4) return 0; for (let row = 0; row < ht; row++) s.pixels.set(data.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * s.w + x) * 4); return 1; }, canvasGetPixelsHost: (h, p, x, y, w, ht) => { const s = surfaces.get(h); if (s === undefined || w <= 0 || ht <= 0 || x < 0 || y < 0 || x + w > s.w || y + ht > s.h) return 0; const dst = payload(p); if (dst.length < w * ht * 4) return 0; for (let row = 0; row < ht; row++) dst.set(s.pixels.subarray(((y + row) * s.w + x) * 4, ((y + row) * s.w + x + w) * 4), row * w * 4); return 1; } }; }, want: 1, expectImports: ["rho_canvas.canvasCreateHost", "rho_canvas.canvasGetPixelsHost", "rho_canvas.canvasPutPixelsHost", "wasi_snapshot_preview1.proc_exit"] }],
  // The fill/blend vector: an opaque fill replaces exactly (the case
  // every canvas host answers bit-for-bit) and the half-alpha blend over
  // opaque white reads the software law's exact channel (255 * (1 -
  // 128/255) rounds to 127, the coverage saturates at 255).
  ["canvas/blend-half", 'extern "rho_canvas" fn canvasCreateHost(w: i32, h: i32) -> i32;\nextern "rho_canvas" fn canvasFillStyleHost(h: i32, r: i32, g: i32, b: i32, a: i32);\nextern "rho_canvas" fn canvasFillRectHost(h: i32, x: i32, y: i32, w: i32, ht: i32);\nextern "rho_canvas" fn canvasGetPixelsHost(h: i32, dst: Bytes, x: i32, y: i32, w: i32, ht: i32) -> i32;\nfn main() -> i64 {\n  let c = canvasCreateHost(1, 1);\n  canvasFillStyleHost(c, 255, 255, 255, 255);\n  canvasFillRectHost(c, 0, 0, 1, 1);\n  canvasFillStyleHost(c, 0, 0, 0, 128);\n  canvasFillRectHost(c, 0, 0, 1, 1);\n  let mut px = Bytes.new(4);\n  let mut i = 0;\n  while i < 4 {\n    px.push(0);\n    i += 1;\n  }\n  let _ = canvasGetPixelsHost(c, px, 0, 0, 1, 1);\n  (px.get(0) as i64) * 1000000 + (px.get(1) as i64) * 10000 + (px.get(2) as i64) * 100 + (px.get(3) as i64)\n}\n',
    "EXTERN-RUN", { ns: "rho_canvas", env: (box) => { const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v)); const surfaces = new Map(); const blend = (at, buf, r, g, b, a) => { if (a >= 255) { buf[at] = r; buf[at + 1] = g; buf[at + 2] = b; buf[at + 3] = 255; return; } if (a <= 0) return; const sa = a / 255; const da = buf[at + 3] / 255; const outA = sa + da * (1 - sa); const keep = da * (1 - sa); buf[at] = clamp8((r * sa + buf[at] * keep) / outA); buf[at + 1] = clamp8((g * sa + buf[at + 1] * keep) / outA); buf[at + 2] = clamp8((b * sa + buf[at + 2] * keep) / outA); buf[at + 3] = clamp8(outA * 255); }; const payload = (p) => { const { memory } = box.ex; const v = new DataView(memory.buffer); const bytes = new Uint8Array(memory.buffer); const len = v.getUint32(p + 12, true); const at = v.getUint32(p + 20, true); return bytes.subarray(at, at + len); }; return { canvasCreateHost: (w, h) => { surfaces.set(surfaces.size + 1, { w, h, pixels: new Uint8Array(w * h * 4) }); return surfaces.size; }, canvasFillStyleHost: (h, r, g, b, a) => { const s = surfaces.get(h); if (s !== undefined) s.fill = [r, g, b, a]; }, canvasFillRectHost: (h, x, y, w, ht) => { const s = surfaces.get(h); if (s === undefined || w <= 0 || ht <= 0) return; for (let row = Math.max(0, y); row < Math.min(s.h, y + ht); row++) { for (let col = Math.max(0, x); col < Math.min(s.w, x + w); col++) { const [r, g, b, a] = s.fill; blend((row * s.w + col) * 4, s.pixels, r, g, b, a); } } }, canvasGetPixelsHost: (h, p, x, y, w, ht) => { const s = surfaces.get(h); if (s === undefined || w <= 0 || ht <= 0 || x < 0 || y < 0 || x + w > s.w || y + ht > s.h) return 0; const dst = payload(p); if (dst.length < w * ht * 4) return 0; for (let row = 0; row < ht; row++) dst.set(s.pixels.subarray(((y + row) * s.w + x) * 4, ((y + row) * s.w + x + w) * 4), row * w * 4); return 1; } }; }, want: 128282955n, expectImports: ["rho_canvas.canvasCreateHost", "rho_canvas.canvasFillRectHost", "rho_canvas.canvasFillStyleHost", "rho_canvas.canvasGetPixelsHost", "wasi_snapshot_preview1.proc_exit"] }],
  // The rich extern boundary (see wasm/abiwrappers.ts): a rich parameter is
  // a BORROW — the host reads the pointer the module passes (one i32, length
  // in the header at +12), the module keeps ownership and releases the
  // object itself. EXTERN-RICH probes: `host(box)` returns the env object,
  // whose functions read the instance exports through `box.ex`.
  ["extern/rich-string-borrow", 'extern "env" fn shout(s: string) -> i32;\nfn main() -> i32 {\n  let s = "héllo!";\n  let n = shout(s);\n  if s != "héllo!" { return -1; }\n  n + s.len()\n}\n',
    "EXTERN-RICH", { host: (box) => ({ shout: (p) => { const { memory } = box.ex; const v = new DataView(memory.buffer); const len = v.getUint32(p + 12, true); return len; } }), want: 14 }],
  ["extern/rich-bytes-result-alloc", 'extern "env" fn fetch(b: Bytes) -> Bytes;\nfn main() -> i32 {\n  let got = fetch(Bytes.new());\n  let mut t = 0;\n  let mut i = 0;\n  while i < got.len() { t += got.get(i) as i32; i += 1; }\n  t\n}\n',
    "EXTERN-RICH", { host: (box) => ({ fetch: () => { const { rho_abi_alloc, memory } = box.ex; const p = rho_abi_alloc(3, 2); new Uint8Array(memory.buffer).set([9, 8, 7], new DataView(memory.buffer).getUint32(p + 20, true)); return p; } }), want: 24 }],
  ["extern/rich-string-result-alloc", 'extern "env" fn greet() -> string;\nfn main() -> i32 {\n  let s = greet() + "!";\n  if s != "rho!" { return -1; }\n  s.len()\n}\n',
    "EXTERN-RICH", { host: (box) => ({ greet: () => { const { rho_abi_alloc, memory } = box.ex; const p = rho_abi_alloc(3, 1); new Uint8Array(memory.buffer).set([114, 104, 111], p + 20); return p; } }), want: 4 }],
  // The failure law: a host that returns 0 for a rich result traps the call
  // with the kind-6 record naming the call site.
  ["extern/rich-zero-result-trap", 'extern "env" fn boom() -> Bytes;\nfn main() {\n  let b = boom();\n  println(b.len());\n}\n',
    "EXTERN-RICH-TRAP", { host: () => ({ boom: () => 0 }), kind: 6 }],
  // A rich extern used nowhere pulls in neither an import nor the helpers.
  ["extern/rich-dead-no-helpers", 'extern "env" fn ghost(s: string) -> Bytes;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { env: {}, expectImports: [], want: undefined }],

  // ---- optional externs (ABI v10's optional cell + the rho_optional table) ----
  // The probe program is one program for both arms: it probes
  // `externBound` and takes the rho fallback when the pair is unbound.
  // The unbound host instantiates the module (expectImports pins the
  // optional extern contributing NO wasm import — only the status
  // relay rides), the probe answers false, the fallback runs, and the
  // heap stays clean.
  ["extern/optional-unbound-fallback", 'extern "env" optional fn bonus(x: i32) -> i32;\nfn main() -> i32 {\n  if externBound("env", "bonus") { bonus(7) } else { 41 }\n}\n',
    "EXTERN-RUN", { env: {}, expectImports: ["wasi_snapshot_preview1.proc_exit"], want: 41 }],
  // The same program on a host that binds the pair: the loader writes the
  // binding into the module's rho_optional table post-instantiation (a
  // surplus `imports.env` entry — the module carries no wasm import for
  // it), the probe answers true, and the call dispatches through the
  // table to the real host function.
  ["extern/optional-bound-crosses", 'extern "env" optional fn bonus(x: i32) -> i32;\nfn main() -> i32 {\n  if externBound("env", "bonus") { bonus(7) } else { 41 }\n}\n',
    "EXTERN-RUN", { env: { bonus: (x) => x * 6 }, want: 42 }],
  // The unbound-call law: a call to an unbound optional extern traps
  // BEFORE the dispatch, and the kind-12 record names the extern in its
  // message at the call site's offset.
  ["extern/optional-unbound-trap", 'extern "env" optional fn bonus(x: i32) -> i32;\nfn main() -> i32 {\n  bonus(1)\n}\n',
    "TRAP-KIND", { kind: 12, msg: "unbound optional extern 'env.bonus'" }],

  // ---- the extern parameter side's composite and typed-array kinds ----
  // A struct and a typed scalar array cross INTO a host function: the
  // host decodes the struct's inline fields (+12, +16 — the object
  // header is the 12-byte triple) and the array's header (length +12,
  // data pointer +20) into the exact class view, DURING the call (the
  // borrow law — the objects recycle when it returns). The folded sum
  // pins that every value crossed correctly, and the leak check pins
  // the caller's ownership.
  ["extern/composite-typed-param-roundtrip", 'pub struct Point {\n  x: i32,\n  y: i32\n}\nextern "env" fn probe(p: Point, xs: Array[i32]) -> i32;\nfn main() -> i32 {\n  probe(Point { x: 10, y: 20 }, [4, 5, 3])\n}\n',
    "EXTERN-RICH", { host: (box) => ({ probe: (p, xs) => { const { memory } = box.ex; const v = new DataView(memory.buffer); const x = v.getInt32(p + 12, true); const y = v.getInt32(p + 16, true); const len = v.getUint32(xs + 12, true); const data = v.getUint32(xs + 20, true); const arr = new Int32Array(memory.buffer, data, len); return x + y + arr[0] + arr[1] + arr[2]; } }), want: 42 }],

  // ---- build report and run report (`rho build --report`, `rho run     ----
  // ---- --report`): the report's weights are the code section's own     ----
  // ---- entry sizes, so the sums pin against an independent decode; the ----
  // ---- keep chains are the tree-shaking's first-discovery paths.       ----
  // A program with one dead function: the report names what stayed, lists
  // the dead name as tree-shaken, and its per-function weights sum to the
  // code section payload (the branch checks the sum law on every REPORT
  // probe; this one also pins the keep chain's shape).
  ["report/sums-and-keep-chain", `fn fat(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    a.push(i + 1);
    acc += a.get(i) * 2;
    if acc > 1000 { acc -= 7; }
    if acc > 2000 { acc -= 11; }
    a.set(i, acc - 1);
    i += 1;
  }
  let mut j = 0;
  while j < n {
    acc += a.get(j) + a.get(j) * 2;
    if acc < 100 { acc += 3; }
    if acc < 200 { acc += 5; }
    j += 1;
  }
  acc
}
fn dead(n: i32) -> i32 {
  n * 3
}
fn main() -> i32 {
  fat(7)
}
`, "REPORT", { kept: ["fat", "main"], gone: ["dead"], dropped: ["dead"] }],
  // The run-report counters: a counters build runs leak-free with the
  // allocating function's row filled in — the array and its push growths
  // sit in fill's row, never in main's. The push is conditional, a shape
  // the computed-fill pre-sizing refuses, so the loop keeps its real
  // growth allocations instead of folding to one exact-capacity
  // constructor.
  ["report/counters-run", `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    if i % 3 == 0 {
      a.push(i * 2);
    }
    i += 1;
  }
  let mut total = 0;
  let mut j = 0;
  while j < a.len() {
    total += a.get(j);
    j += 1;
  }
  total
}
fn main() -> i32 {
  fill(40)
}
`, "REPORT", { counters: true, run: { fn: "fill", allocsGte: 2, ret: 546 } }],

  // ---- rich boundary: strings and byte buffers cross as (ptr, len) ----
  // The probes drive the generated glue's exact protocol by hand through the
  // real pipeline: allocate with rho_abi_alloc, fill at ptr+20, pass (ptr,
  // len), copy the result out, release with rho_abi_free. Leak checks pin
  // the ownership law: a parameter buffer is the module's from the call on
  // (no host free, live back to 0), a result is the host's until freed
  // (live 1 before, 0 after; skipping the free leaves the leak in place).
  ["boundary/string-echo", 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: async ({ passText, ex, readText, expect, live }) => {
        const r = ex.echo(passText("héllo → 🎉"));
        expect(live(), 1, "the result is live before its free");
        const out = readText(r);
        expect(out.text, "héllo → 🎉", "echo round trip");
        out.free();
        expect(live(), 0, "param released by the module, result released by the host");
        return out.text;
      },
      want: "héllo → 🎉", endLive: 0 }],
  ["boundary/string-empty", 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ passText, ex, readText, expect }) => {
        const out = readText(ex.echo(passText("")));
        expect(out.text, "", "empty string round trip");
        out.free();
        return out.text;
      },
      want: "", endLive: 0 }],
  ["boundary/string-consumed-by-module", 'pub fn len(s: string) -> i32 { s.len() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ passText, ex, expect, live }) => {
        const n = ex.len(passText("abc"));
        expect(n, 3, "s.len() byte count");
        expect(live(), 0, "the buffer is the module's from the call on: no host free, nothing leaked");
        return n;
      },
      want: 3, endLive: 0 }],
  ["boundary/string-result-host-owned", 'pub fn shout(s: string) -> string { s + "!" }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ passText, ex, expect, live }) => {
        // The result object is the host's until freed: live 1 before any
        // release, still 1 after a second call, 2 with both leaks held.
        ex.shout(passText("hey"));
        expect(live(), 1, "a freed-later result is live before its free");
        ex.shout(passText("hey"));
        expect(live(), 2, "a second unreleased result adds its own leak");
        return "held";
      },
      want: "held", endLive: 2 }],
  ["boundary/bytes-roundtrip", 'pub fn take(b: Bytes) -> i32 { b.len() }\npub fn make() -> Bytes { let mut b = Bytes.new(); b.push(1); b.push(2); b.push(255); b }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, copyBuffer, expect }) => {
        expect(ex.take(pass(new Uint8Array([1, 2, 3, 4, 250, 255]), 2)), 6, "Bytes param byte count");
        const out = copyBuffer(ex.make());
        expect([...out.bytes], [1, 2, 255], "Bytes result copied out before the release");
        out.free();
        return [...out.bytes];
      },
      want: [1, 2, 255], endLive: 0 }],
  ["boundary/arraybyte-param", 'pub fn count(a: Array[byte]) -> i32 { a.len() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, expect }) => {
        const n = ex.count(pass(new Uint8Array([9, 8, 7]), 3));
        expect(n, 3, "Array[byte] param byte count");
        return n;
      },
      want: 3, endLive: 0 }],
  ["boundary/buffer-frees-cleanly", 'pub fn take(b: Bytes) -> i32 { b.len() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, expect, live }) => {
        const n = ex.take(pass(new Uint8Array(1024 * 1024).fill(7), 2));
        expect(n, 1048576, "a 1 MiB parameter crosses");
        expect(live(), 0, "the module released the host buffer and its own copy");
        return n;
      },
      want: 1048576, endLive: 0 }],

  // `char` rides the boundary's scalar row: a wasm i32 carrying its Unicode
  // scalar value, read back by its own name in the rho_abi section — the
  // glue maps it to the code point number by default and to a
  // one-character string by configuration, but the wasm-level law is the
  // raw scalar both ways. An astral scalar value (U+1F600) crosses as the
  // same number the section spells.
  ["boundary/char-scalar-roundtrip",
    'pub fn code(c: char) -> i32 { c as i32 }\npub fn smile() -> char { \'😀\' }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, expect, live }) => {
        expect(ex.code(0x1f600), 0x1f600, "an astral char parameter rides the i32");
        expect(ex.code(0), 0, "U+0000 crosses");
        expect(ex.smile(), 0x1f600, "an astral char result comes back as its scalar value");
        expect(live(), 0, "scalars cross with nothing to release");
        return ex.code(0x1f600);
      },
      want: 0x1f600, endLive: 0 }],

  // Array[byte] parameters and results are byte-packed like every other
  // byte kind: element i lives at data + i, len/cap in ELEMENTS. A host
  // fills a parameter by writing its bytes contiguously behind the data
  // pointer (the allocator zeroed the region), and reads a result by
  // gathering the same contiguous region.
  ["boundary/arraybyte-elements",
    'pub fn invert(mut a: Array[byte]) -> Array[byte] {\n  let n = a.len();\n  let mut i = 0;\n  while i < n {\n    a.set(i, 255 - a.get(i));\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, gatherBuffer, expect, live }) => {
        const r = ex.invert(pass(new Uint8Array([0, 1, 250, 255, 127]), 3));
        expect([...gatherBuffer(r)], [255, 254, 5, 0, 128], "element slots cross and return transformed");
        expect(live(), 1, "the result object is the host's until freed");
        return [...gatherBuffer(r)];
      },
      want: [255, 254, 5, 0, 128], endLive: 1 }],

  // The zero-copy view protocol a glue implements for a buffer result: the
  // payload region is read where it lies (len at +12, the data pointer at
  // +20) and the object is released exactly once after — no copy, no leak.
  ["boundary/bytes-view-release",
    'pub fn ramp(n: i32) -> Bytes {\n  let mut b = Bytes.new();\n  let mut i = 0;\n  while i < n {\n    b.push(i as byte);\n    i += 1;\n  }\n  b\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewBuffer, expect, free, live }) => {
        const r = ex.ramp(6);
        const view = viewBuffer(r);
        expect([...view.bytes], [0, 1, 2, 3, 4, 5], "the region read where it lies");
        expect(live(), 1, "the view's object is live before its release");
        free(r);
        expect(live(), 0, "one release, exactly once");
        return [...view.bytes];
      },
      want: [0, 1, 2, 3, 4, 5], endLive: 0 }],

];

