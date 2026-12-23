// The debug and ABI claims: the spec-law evaluated-exactly-once and
// snapshot pins, import aliases, the debug builds' integer-overflow
// traps and shadow call stack, the instrumented build's step hook,
// Array.new/Bytes.new(count, fill) and the tabulate overload, and
// value structs and fixed arrays as return values.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const debug = [
  // ---- spec-law pins: the "evaluated exactly once" and snapshot laws ----
  // Each probe holds one sentence of the spec's reference sections to an
  // exact value: a
  // lowering that re-evaluates or re-reads what the spec names "once" flips
  // the digit that counts the observations. The side-effect counter is a
  // pushed element (no call-counting closure machinery beyond a light fn).
  // `for x in lo..hi`: both bounds evaluate exactly once before the loop.
  // The sum is 0+1+2 = 6, two pushes (lo, hi) -> 302.
  ["evalorder/range-bounds-once", 'fn main() -> i32 {\n  let mut calls: Array[i32] = Array.new();\n  let lo = fn() -> i32 { calls.push(1); 0 };\n  let hi = fn() -> i32 { calls.push(1); 3 };\n  let mut s = 0;\n  for x in lo()..hi() {\n    s += x;\n  }\n  return s * 100 + calls.len();\n}\n', "", 302],
  // A match evaluates its scrutinee once: the arms read the value, they do
  // not re-run the expression. arm 7 taken, one call -> 21.
  ["evalorder/match-scrutinee-once", 'fn main() -> i32 {\n  let mut calls: Array[i32] = Array.new();\n  let mk = fn() -> i32 { calls.push(1); 7 };\n  let v = match mk() {\n    0 => 1,\n    7 => 2,\n    _ => 3,\n  };\n  return v * 10 + calls.len();\n}\n', "", 21],
  // Set iteration visits ONE snapshot of the live elements: adds and the
  // removal of the current element inside the body cannot extend or shift
  // what the running loop visits. Three original elements -> 3.
  ["evalorder/set-mutation-trap", 'fn main() -> i32 {\n  let mut s: Set[i32] = Set.new();\n  s.add(1);\n  s.add(2);\n  s.add(3);\n  let mut n = 0;\n  for x in s {\n    n += 1;\n    s.add(100 + n);\n    s.remove(x);\n  }\n  return n;\n}\n',
    "TRAP-KIND", { kind: 11, index: 3, length: 5, msg: "map changed during iteration" }],
  // Array iteration reads the element count once at loop entry: pushes
  // inside the body do not extend the walk. 1+2+3 = 6, 3+3 elements -> 606.
  ["evalorder/array-count-once-at-entry", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.push(2);\n  a.push(3);\n  let mut n = 0;\n  for x in a {\n    n += x;\n    a.push(10 * x);\n  }\n  return n * 100 + a.len();\n}\n', "", 606],
  // Bytes iteration: the same count-once law ("like for arrays"). Bytes are
  // pushed inside the body and the walk stays at the entry length.
  ["evalorder/bytes-count-once-at-entry", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(1);\n  b.push(2);\n  b.push(3);\n  let mut n = 0;\n  for v in b {\n    n += v as i32;\n    b.push(10);\n  }\n  return n * 100 + b.len();\n}\n', "", 606],
  // Shadowing: the new binding's initializer evaluates in the OLD scope, so
  // a closure written there captures the shadowed binding. get() reads x=1,
  // the new x is 2 -> 12.
  ["shadow/initializer-captures-shadowed", 'fn main() -> i32 {\n  let x = 1;\n  let get = fn() -> i32 { x };\n  let x = x + 1;\n  return get() * 10 + x;\n}\n', "", 12],
  // An immutable capture of a mutable collection takes a second owning
  // reference to the SAME table: a set/push through the closure is visible
  // through the outer binding. got=5, both reads 5, one element -> 551.
  ["closure/immutable-capture-aliases-table", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  let put = fn(k: string, v: i32) -> i32 { m.set(k, v); 0 };\n  put("a", 5);\n  let got = match m.get("a") {\n    Some(v) => v,\n    None => 0,\n  };\n  let mut xs: Array[i32] = Array.new();\n  let push1 = fn(v: i32) -> i32 { xs.push(v); 0 };\n  push1(7);\n  return got * 100 + m.get("a").unwrapOr(0) * 10 + xs.len();\n}\n', "", 551],

["modsurf/pub-surface-import", 'MODSURF import "lib";\n\nfn main() -> i32 {\n  let m = lib.Meter { v: 7 };\n  let u = lib.Unit.M;\n  let rendered = match u { lib.Unit.M => m.labeled(), lib.Unit.Cm => 0 };\n  let scaled = lib.scaled(5);\n  println("${lib.SCALE} ${rendered} ${scaled}");\n  return lib.SCALE + rendered + scaled;\n}\n', "3 7 15\n", 25],
["pub/root-surface-kinds", 'pub struct Pt {\n  x: i32\n}\npub enum Side {\n  L,\n  R(i32)\n}\npub trait Spot {\n  fn at(self) -> i32;\n}\npub const K: i32 = 4;\nimpl Spot for Pt {\n  fn at(self) -> i32 {\n    self.x\n  }\n}\nfn main() -> i32 {\n  let p = Pt { x: 6 };\n  let hit = match Side.R(2) {\n    Side.L => 0,\n    Side.R(n) => n,\n  };\n  return p.at() * K + hit;\n}\n', "", 26],
["err/from-bridge-std", "STDDEP " + `import "graphics/geom";
import "graphics/image";
import "graphics/svg";

enum AppErr {
  Svg(svg.SvgErr),
}

impl From[svg.SvgErr] for AppErr {
  fn from(e: svg.SvgErr) -> AppErr {
    return AppErr.Svg(e);
  }
}

fn render() -> Result[i32, AppErr] {
  let fill = svg.SvgFill {
    transform: geom.matScale(1.0e308, 1.0e308),
    rule: geom.FillRule.Nonzero,
    tol: 0.25,
    r: 200,
    g: 20,
    b: 60,
  };
  let n = svg.fillPath(image.newImage(6, 6), "M 3 1 L 4 1 L 4 4 Z", fill)?;
  return Result.Ok(n);
}

fn main() -> i32 {
  match render() {
    Result.Ok(n) => println("painted \${n}"),
    Result.Err(AppErr.Svg(svg.SvgErr.BadArgs(m, p))) => println("refused \${m}@\${p}"),
    Result.Err(_) => println("refused other"),
  }
  0
}
`, "refused non-finite coordinate@0\n", 0],
["random/rng-object-equivalence", "STDDEP " + `import "std/random";

fn main() -> i32 {
  let mut r = random.new(424242);
  let mut x = random.xoshiro256new(424242);
  let mut i = 0;
  while i < 2000 {
    let a = r.nextInt(0, 1000000);
    let p = random.nextIntIn(x, 0, 1000000);
    x = p.0;
    if a != p.1 { return 1; }
    let b = r.nextF64();
    let q = random.nextF64(x);
    x = q.0;
    if b != q.1 { return 2; }
    let g = r.nextGauss();
    let gp = random.nextGauss(x);
    x = gp.0;
    if g != gp.1 { return 3; }
    i += 1;
  }
  let snap = r.save();
  let a = r.nextInt(0, 100);
  let p4 = random.nextIntIn(x, 0, 100);
  x = p4.0;
  let mut r2 = random.restore(snap);
  let b = r2.nextInt(0, 100);
  let p = random.nextIntIn(snap, 0, 100);
  if a != b || a != p.1 || a != p4.1 { return 4; }
  let n = 5000;
  let mut xs: Array[i32] = Array.new();
  let mut ys: Array[i32] = Array.new();
  i = 0;
  while i < n {
    xs.push(i);
    ys.push(i);
    i += 1;
  }
  let obj = random.shuffle(r.save(), xs);
  r = random.restore(obj.state);
  let pure = random.shuffle(x, ys);
  i = 0;
  while i < n {
    if obj.items[i] != pure.items[i] { return 5; }
    i += 1;
  }
  let on = r.nextInt(0, 1000000000);
  let pn = random.nextIntIn(pure.state, 0, 1000000000);
  if on != pn.1 { return 6; }
  0
}
`, "", 0],
  // The bytes literal b"\xFF": a Bytes value spelled byte by byte. get(0)
  // answers 255 (the acceptance law), the byte-flavored escape set decodes
  // to its content bytes with 0x00 and the 0x7f/0x80 boundary exact, and two
  // content-equal spellings compare equal as fresh objects.
  ["bytes/literal-get-255", 'fn main() -> i32 {\n  let lit = b"\\xFF";\n  if lit.get(0) != 255 { return 1; }\n  if lit.len() != 1 { return 2; }\n  let mixed = b"\\x00\\x7f\\x80\\xff";\n  if mixed.len() != 4 { return 3; }\n  if mixed.get(0) != 0 || mixed.get(1) != 127 || mixed.get(2) != 128 || mixed.get(3) != 255 { return 4; }\n  let twin = b"\\x00\\x7f\\x80\\xff";\n  if mixed != twin { return 5; }\n  let empty = b"";\n  if empty.len() != 0 { return 6; }\n  return 9;\n}\n', "", 9],
  // "\xFF" is refused (E0005): a byte spelling never silently means a code
  // point, and the pointed fix names both spellings — '\u00FF' for the
  // scalar, the bytes literal b"\xFF" for the raw byte. The 0x7F boundary
  // stays legal.
  ["lex/x-high-byte-refusal", 'fn main() -> i32 {\n  let s = "\\xFF";\n  return s.len();\n}\n',
    "DIAG", { message: "hex escape '\\xFF' is out of range: string escapes are ASCII (00-7F), and '\\x' never spells a code point — write '\\u00FF' for U+00FF, or a bytes literal b\"\\xFF\" for the raw byte" }],
  ["lex/x-ascii-boundary-ok", 'fn main() -> i32 {\n  let s = "a\\x7fb";\n  return s.len();\n}\n', "", 3],
  // The template message: the static parts ride the pool, the values format
  // at trap time into the bytes the record points at — the host reads the
  // FORMATTED text through the same msgPtr/msgLen pair a plain literal uses,
  // and a passing template evaluates none of its pieces.
  ["trap/assert-template-message", 'fn main() -> i32 {\n  let x = 10;\n  let n = 5;\n  assert(x < n, "${x} >= ${n}");\n  0\n}\n',
    "TRAP-KIND", { kind: 5, msg: "10 >= 5" }],
  ["trap/assert-template-passes", 'fn main() -> i32 {\n  let x = 1;\n  assert(x == 1, "${x} wrong");\n  7\n}\n', "", 7],
  // A computed string has no compile-time parts to place: the refusal names
  // the template law with the fix spelled out.
  ["assert/msg-computed-refused", 'fn main() -> i32 {\n  let m = "computed";\n  assert(1 == 1, m);\n  return 0;\n}\n',
    "DIAG", { message: "assert messages must be string templates" }],
  // ---- import aliases: two same-stem modules, per-file module names ----
  // Two DIFFERENT units named util.rho import side by side under two
  // aliases, and every qualified form resolves through the alias the file
  // spells: dot(3,4)=25 -> 250, unit()=7, variant B -> 200. The bare stem
  // would be the collision (alias/collision-reject pins that); the aliases
  // make the pair legal.
  ["alias/two-same-stem-run", 'ALIAS import "a/util" as ua;\nimport "b/util" as ub;\nfn main() -> i32 {\n  let p = ua.Point { x: 3, y: 4 };\n  return ua.dot(p, p) * 10 + ub.unit() + match ua.Kind.B { ua.Kind.A => 1, ua.Kind.B => 2 } * 100;\n}\n', "", 457],
  // The same two units imported by their bare stems in one file: one error,
  // naming both lines and the `as` fix — the per-file collision law.
  ["alias/collision-reject", 'ALIAS-COLLIDE both bind the module name \'util\'|import "a/util";\nimport "b/util";\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  // ---- debug builds trap on integer overflow (kind 9); release wraps ----
  // The raw `+`/`-`/`*` is the wasm contract in a release build: the same
  // arithmetic a debug build traps on runs to the wrapped value there (the
  // `op/*-release-wraps` probes). With `debug = true` the source-level
  // operator site fills the record with kind 9, the operands' low 32 bits
  // (right in `index`, left in `length`) and the site offset — the
  // division fault's shape — before the wrapped value can carry on.
  ["trap/i32-add-overflow-debug", 'fn main() -> i32 {\n  let big = 2147483647;\n  big + 1\n}\n',
    "TRAP-KIND", { kind: 9, index: 1, length: 2147483647, build: { debug: true } }],
  ["trap/i32-sub-overflow-debug", 'fn main() -> i32 {\n  let m = -2147483647 - 1;\n  m - 1\n}\n',
    "TRAP-KIND", { kind: 9, index: 1, length: 2147483648, build: { debug: true } }],
  ["trap/i32-min-mul-overflow-debug", 'fn main() -> i32 {\n  let m = -2147483647 - 1;\n  let d = 0 - 1;\n  m * d\n}\n',
    "TRAP-KIND", { kind: 9, index: -1, length: 2147483648, build: { debug: true } }],
  ["trap/i64-add-overflow-debug", 'fn main() -> i64 {\n  let a: i64 = 9223372036854775807i64;\n  a + 1i64\n}\n',
    "TRAP-KIND", { kind: 9, index: 1, build: { debug: true } }],
  ["trap/i64-mul-overflow-debug", 'fn main() -> i64 {\n  let a: i64 = -9223372036854775807i64 - 1;\n  let b: i64 = 0i64 - 1i64;\n  a * b\n}\n',
    "TRAP-KIND", { kind: 9, index: -1, build: { debug: true } }],
  ["op/i32-add-release-wraps", 'fn main() -> i32 {\n  let big = 2147483647;\n  big + 1\n}\n', "", -2147483648],
  ["op/i64-mul-release-wraps", 'fn main() -> i64 {\n  let a: i64 = -9223372036854775807i64 - 1;\n  let b: i64 = 0i64 - 1i64;\n  a * b\n}\n', "", -9223372036854775807n - 1n],
  // The release opt-in: `overflow = "trap"` turns the debug builds' kind-9
  // checks on in a build that carries no other instrument — the same record
  // shape (operands' low words, the operator's site) in a build whose
  // default spelling wraps.
  ["trap/i32-add-overflow-release-optin", 'fn main() -> i32 {\n  let big = 2147483647;\n  big + 1\n}\n',
    "TRAP-KIND", { kind: 9, index: 1, length: 2147483647, build: { overflow: "trap" } }],
  ["trap/i64-mul-overflow-release-optin", 'fn main() -> i64 {\n  let a: i64 = -9223372036854775807i64 - 1;\n  let b: i64 = 0i64 - 1i64;\n  a * b\n}\n',
    "TRAP-KIND", { kind: 9, index: -1, build: { overflow: "trap" } }],

  // ---- debug builds keep a shadow call stack: every call pushes (caller
  // name, call site) onto a linear-memory stack and every return pops, so a
  // trap leaves the frames in flight readable (readTraceStack) — innermost
  // first, each naming the CALLER function and the call site the frame was
  // executing. The host renders `at fn (file:line:col) ← ...` under the
  // trap's own line. ----
  // A 64-deep non-tail recursion over a list overflows in the frames in
  // flight: the innermost trace frames all sit at the recursion's call site.
  ['trap/trace-list-overflow-debug', 'fn sum(list: Array[i32], i: i32) -> i32 {\n  if i >= list.len() {\n    2147483647\n  } else {\n    sum(list, i + 1) + list.get(i)\n  }\n}\nfn main() -> i32 {\n  let mut list: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 64 {\n    list.push(5);\n    k += 1;\n  }\n  sum(list, 0)\n}\n',
    "TRAP-KIND", { kind: 9, build: { debug: true }, traceCountAtLeast: 20, traceFrames: [{ fn: "sum", line: 5 }, { fn: "sum", line: 5 }] }],
  // The same shape over two elements: the whole stack is two entries, and
  // the outermost one names main at its call into sum.
  ['trap/trace-caller-chain-debug', 'fn sum(list: Array[i32], i: i32) -> i32 {\n  if i >= list.len() {\n    2147483647\n  } else {\n    sum(list, i + 1) + list.get(i)\n  }\n}\nfn main() -> i32 {\n  let mut list: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 2 {\n    list.push(5);\n    k += 1;\n  }\n  sum(list, 0)\n}\n',
    "TRAP-KIND", { kind: 9, build: { debug: true }, traceCount: 2, traceFrames: [{ fn: "sum", line: 5 }, { fn: "main", line: 15 }] }],
  // Re-entry: main's prologue resets the entry count the way it resets the
  // stack bytes, so the second trapped call leaves exactly its own frames —
  // never the first run's plus them.
  ['trap/trace-reentry-fresh-debug', 'fn sum(list: Array[i32], i: i32) -> i32 {\n  if i >= list.len() {\n    2147483647\n  } else {\n    sum(list, i + 1) + list.get(i)\n  }\n}\nfn main() -> i32 {\n  let mut list: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 2 {\n    list.push(5);\n    k += 1;\n  }\n  sum(list, 0)\n}\n',
    "TRAP-KIND", { kind: 9, build: { debug: true }, reentry: true, traceCount: 2 }],

  // ---- The instrumented build's step hook (`debug = "full"`, todo 42's
  // phases 2-3): the import rides every instrumented module, the rho_debug
  // section spells the layout, an observer sees exactly one event per
  // statement boundary (about-to-execute: the while head fires once at
  // loop entry, the two body sites once per iteration), and the no-op run
  // completes like any other. DEBUG-RUN checks main()'s value, stdout AND
  // the leak law on every probe below. ----
  // Hook presence: the import section names rho_debug.step, the section
  // rides, and the observer's event sequence is the statement walk.
  ['debug/step-hook-presence', 'fn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 3 {\n    total += i * 10;\n    i += 1;\n  }\n  total\n}\n',
    "DEBUG-RUN", { build: { debug: "full" }, expectHook: true, expectSection: true, stepEvents: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 3], [0, 4], [0, 3], [0, 4]], want: 30 }],
  // The no-op law: the same instrumented module through `run()` with NO
  // observer runs to completion like any other — same value, clean leaks —
  // with the hook import and the section on board.
  ['debug/step-noop-run', 'fn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 3 {\n    total += i * 10;\n    i += 1;\n  }\n  total\n}\n',
    "DEBUG-RUN", { build: { debug: "full" }, expectHook: true, expectSection: true, want: 30 }],
  // A plain debug build carries no hook: no rho_debug import, no section —
  // the surface exists only under "full".
  ['debug/step-absent-plain-debug', 'fn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 3 {\n    total += i * 10;\n    i += 1;\n  }\n  total\n}\n',
    "DEBUG-RUN", { build: { debug: true }, expectHook: false, expectSection: false, want: 30 }],

  // ---- Array.new(count, fill), the tabulate overload, Bytes.new(count, fill),
  // the [v; N] repeat literal: the fill family. The count is a LENGTH here
  // (a negative traps with the kind-9 located record); only the one-argument
  // capacity forms clamp. The default probe path checks stdout, main()'s
  // value AND the leak law (zero live objects) on every probe below. ----
  // The fill law: a length-count array whose every slot holds ONE value
  // evaluated once — zero, a non-uniform 32-bit pattern, a wide slot.
  ["array/new-fill-law",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new(10, 0);\n  let mut s = 0;\n  for v in a { s += v; }\n  let mut b: Array[i32] = Array.new(4, 16909060);\n  let mut ok = 0;\n  for v in b { if v == 16909060 { ok += 1; } }\n  let mut c: Array[i64] = Array.new(3, 7);\n  let mut w: i32 = 0;\n  for v in c { w += v as i32; }\n  return a.len() * 1000000 + ok * 10000 + w * 100 + s;\n}\n',
    "", 10042100],
  // The tabulate overload: the closure called per index (the capture counter
  // proves 4 calls), each slot a FRESH object — writing through one element
  // leaves its neighbors exactly as tabulated.
  ["array/new-tabulate-distinct",
    'struct P { x: i32 }\nfn main() -> i32 {\n  let mut c = 0;\n  let mut a: Array[P] = Array.new(4, fn(i: i32) -> P { c += 1; return P { x: i * 2 }; });\n  let mut p1 = a.get(1);\n  p1.x = 100;\n  let p0 = a.get(0);\n  let p2 = a.get(2);\n  let p1again = a.get(1);\n  let mut s = 0;\n  for p in a { s += p.x; }\n  if c != 4 { return 1; }\n  if p0.x != 0 { return 2; }\n  if p2.x != 4 { return 3; }\n  if p1again.x != 100 { return 4; }\n  if s != 110 { return 5; }\n  return a.len() * 100 + c;\n}\n',
    "", 404],
  // The sharing law: a mutable reference fill refuses with the type named
  // and the tabulate spelling as the fix (the exact wording the docs and
  // the LSP carry).
  ["array/new-fill-struct-reject",
    'struct Point { x: i32 }\nfn main() -> i32 {\n  let p = Point { x: 1 };\n  let mut a: Array[Point] = Array.new(3, p);\n  return 0;\n}\n',
    "DIAG",
    { message: "'Point' is a mutable reference type: every slot would alias one object; build the elements with Array.new(n, fn(i) => …)" }],
  // A negative count traps: the located record carries the count as the
  // program computed it and the call site's offset (kind 9).
  ["array/new-negative-count-record",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new(0 - 3, 9);\n  return 0;\n}\n',
    "TRAP-KIND", { kind: 10, index: -3 }],
  ["bytes/new-negative-count-record",
    'fn main() -> i32 {\n  let mut b = Bytes.new(0 - 7, 255);\n  return 0;\n}\n',
    "TRAP-KIND", { kind: 10, index: -7 }],
  // Bytes.new(count, fill): the same law at a byte — one bulk fill over the
  // exact allocation; a zero count is empty.
  ["bytes/new-fill-law",
    'fn main() -> i32 {\n  let mut b = Bytes.new(4, 255);\n  let mut s: i32 = 0;\n  for v in b { s += v as i32; }\n  let mut empty = Bytes.new(0, 7);\n  return b.len() * 1000 + s + empty.len();\n}\n',
    "", 5020],
  // The fixed-array repeat literal: `[0.0; 16]` is a [f64; 16] whose value
  // copies are independent members of one inline group.
  ["fixarr/repeat-literal",
    'fn main() -> i32 {\n  let g: [f64; 16] = [0.0; 16];\n  let mut s: f64 = 0.0;\n  for v in g { s += v; }\n  let h = [5; 4];\n  let mut t = 0;\n  for v in h { t += v; }\n  let m: [i32; 3] = [7; 3];\n  let mut zero = 0;\n  if s == 0.0 { zero = 1; }\n  return t * 100 + m[1] * 10 + zero;\n}\n',
    "", 2071],
  // A zero COUNT is empty; the one-argument CAPACITY forms keep their clamp
  // (a hint clamps, a length traps) — both laws side by side.
  ["array/new-fill-count-zero-and-clamp",
    'fn main() -> i32 {\n  let mut empty: Array[i32] = Array.new(0, 5);\n  let mut hinted: Array[i32] = Array.new(0 - 5);\n  hinted.push(3);\n  let mut bempty = Bytes.new(0, 7);\n  let mut bhinted = Bytes.new(0 - 5);\n  bhinted.push(3);\n  return (empty.len() + bempty.len()) * 10 + hinted.len() + bhinted.len();\n}\n',
    "", 2],

  // binary/io's driver law table: the exact stdout the io probe pins (the
  // endian byte spellings are recomputed by the JS oracle in
  // tools/std-tests-io.test.mjs, DataView against the driver's hex line).
  ["std-law/io-unit-surface", "PROJECT io", [
    "w=53 01ff34121234fefffffe98badcfefedcba98efbeaddedeadbeefffffffffffffffffffffffffffffffffffffffffffffffff72686f",
    "r= 1 -1 4660 4660 -2 -2 -19088744 -19088744 -559038737 -559038737 -1 -1 -1 rho",
    "read2=2",
    "end=none",
    "read0=0",
    "ladder= ERR(truncated) ERR(truncated) ERR(truncated) ERR(truncated) 305419896",
    "neg=negative length@0",
    "negskip=negative length@0",
    "until=2@2",
    "until2=2@4",
    "until3=truncated@4",
    "drain=2@4",
    "drain2=0",
    "skip=3 left=1",
    "seek=out of range@3",
    "array=2 first=2",
    "alias=2 last=6",
    "twin=3",
    "fill=1,2,3,4 asks=4,1, pos=4 left=1",
    "fillb=5 exhausted=true asks=4,1,",
    "fillend=None",
    "ftrunc=truncated@0 asks=4,2,",
    "fkept=1,2",
    "fkeptend=None",
    "fzero=0 asks=",
    "w2=2cffffffffff68c3a96c6c6f",
    "held=2 w3=2",
    "wb=7 01020304010203",
    "ortrip=258:-559038737:seam left=0",
    "orleak0=0",
    "orfirst=111",
    "orleak1=0",
    "ordrain=24:drain me to the very end",
    "orleak2=0",
    "orloop=315",
    "orleak3=0",
  ].join("\n") + "\n", 0],

  // binary/codec's wire law: LEB128 unsigned and signed round trips at the
  // width boundaries (zero, the 7-bit edge, the all-ones pattern, the
  // i64 minimum), the canonical byte spellings, the tagged round trip
  // over every wire type, the unknown-field skip walk, and the refusal
  // ladder (an 11-byte varint, a 10th byte carrying value bits, a
  // signed 10th byte that is not pure sign, field id 0, wire type 7, a
  // length-delimited read whose varint length outruns the message).
  // Nothing traps; every refusal is positioned.
  ["std-law/codec-wire-laws", "STDDEP " + `import "binary/codec";
import "binary/io";
import "std/hex";

fn checkL(v: Result[i64, codec.CdcErr], want: i64, code: i32) -> i32 {
  match v {
    Result.Ok(x) => {
      if x != want { return code; }
    },
    Result.Err(_) => { return code; },
  }
  0
}

fn main() -> i32 {
  let mut e = codec.encoder();
  e.rawUvarint(0);
  e.rawUvarint(127);
  e.rawUvarint(128);
  e.rawUvarint(16384);
  e.rawUvarint(0 - 1i64);
  if hex.encode(e.intoBytes(), false) != "007f8001808001ffffffffffffffffff01" { return 1; }
  let mut r = io.overBytes(e.intoBytes());
  let mut d = codec.decoder(r);
  let c = checkL(d.uvarint(), 0, 2);
  if c != 0 { return c; }
  let c = checkL(d.uvarint(), 127, 3);
  if c != 0 { return c; }
  let c = checkL(d.uvarint(), 128, 4);
  if c != 0 { return c; }
  let c = checkL(d.uvarint(), 16384, 5);
  if c != 0 { return c; }
  let c = checkL(d.uvarint(), 0 - 1i64, 6);
  if c != 0 { return c; }
  let mut e2 = codec.encoder();
  e2.rawSvarint(0);
  e2.rawSvarint(0 - 1i64);
  e2.rawSvarint(64);
  e2.rawSvarint(0 - 9223372036854775807i64 - 1);
  if hex.encode(e2.intoBytes(), false) != "007fc0008080808080808080807f" { return 7; }
  let mut r2 = io.overBytes(e2.intoBytes());
  let mut d2 = codec.decoder(r2);
  let c = checkL(d2.svarint(), 0, 8);
  if c != 0 { return c; }
  let c = checkL(d2.svarint(), 0 - 1i64, 9);
  if c != 0 { return c; }
  let c = checkL(d2.svarint(), 64, 10);
  if c != 0 { return c; }
  let c = checkL(d2.svarint(), 0 - 9223372036854775807i64 - 1, 11);
  if c != 0 { return c; }
  // The tagged round trip over every wire type.
  let mut e3 = codec.encoder();
  let _ = e3.varint(1, 1337);
  let _ = e3.svarint(2, 0 - 2);
  let _ = e3.text(3, "temp");
  let _ = e3.fixed32(4, 3300);
  let _ = e3.fixed64(5, 1234567890123i64);
  let mut r3 = io.overBytes(e3.intoBytes());
  let mut d3 = codec.decoder(r3);
  let c = checkL(d3.uvarintField(1), 1337, 12);
  if c != 0 { return c; }
  let c = checkL(d3.svarintField(2), 0 - 2, 13);
  if c != 0 { return c; }
  match d3.bytesField(3) {
    Result.Ok(b) => {
      if b.len() != 4 { return 14; }
    },
    Result.Err(_) => { return 14; },
  }
  match d3.fixed32Field(4) {
    Result.Ok(v) => { if v != 3300 { return 15; } },
    Result.Err(_) => { return 15; },
  }
  let c = checkL(d3.fixed64Field(5), 1234567890123i64, 16);
  if c != 0 { return c; }
  match d3.tag() {
    Result.Ok(Option.None) => {},
    _ => { return 17; },
  }
  // The refusal ladder: every case positioned, nothing trapping.
  let mut e4 = codec.encoder();
  if let Result.Ok(_) = e4.writeTag(0, codec.WIRE_VARINT) { return 18; }
  // The encoder writes the wire type it is told (the caller's law: the
  // WIRE_* constants); the DECODER refuses the ones the scheme does not
  // define.
  let mut e5 = codec.encoder();
  if let Result.Err(_) = e5.writeTag(1, 7) { return 19; }
  let mut r8 = io.overBytes(e5.intoBytes());
  let mut d8 = codec.decoder(r8);
  match d8.tag() {
    Result.Err(codec.CdcErr.BadTag(_, 0)) => {},
    _ => { return 19; },
  }
  let mut raw = Bytes.new();
  let mut i = 0;
  while i < 11 {
    raw.push(0x80);
    i += 1;
  }
  let mut r4 = io.overBytes(raw);
  let mut d4 = codec.decoder(r4);
  match d4.uvarint() {
    Result.Err(codec.CdcErr.Overlong(0)) => {},
    _ => { return 20; },
  }
  let mut raw2 = Bytes.new();
  let mut i2 = 0;
  while i2 < 9 {
    raw2.push(0x80);
    i2 += 1;
  }
  raw2.push(0x7E);
  let mut r5 = io.overBytes(raw2);
  let mut d5 = codec.decoder(r5);
  match d5.uvarint() {
    Result.Err(codec.CdcErr.Overlong(0)) => {},
    _ => { return 21; },
  }
  let mut raw3 = Bytes.new();
  let mut i3 = 0;
  while i3 < 9 {
    raw3.push(0x80);
    i3 += 1;
  }
  raw3.push(0x40);
  let mut r6 = io.overBytes(raw3);
  let mut d6 = codec.decoder(r6);
  match d6.svarint() {
    Result.Err(codec.CdcErr.Overlong(0)) => {},
    _ => { return 22; },
  }
  // The hostile length: a length-delimited field whose varint claims
  // far more than the message holds, refused before anything is pulled.
  let mut e6 = codec.encoder();
  if let Result.Err(_) = e6.writeTag(2, codec.WIRE_LEN) { return 23; }
  e6.rawUvarint(5000);
  let mut r7 = io.overBytes(e6.intoBytes());
  let mut d7 = codec.decoder(r7);
  match d7.bytesField(2) {
    Result.Err(codec.CdcErr.Truncated(1)) => {},
    _ => { return 24; },
  }
  0
}
`, "", 0],

  // THE ACCEPTANCE: a recorded serial frame — a fixed byte sequence as a
  // UART link carries it, pinned in the source — decodes through binary/io
  // and binary/codec with no manual index arithmetic: readUntil hands over
  // the delimited frame, unframeCrc32 verifies the checksum, the typed
  // field reads walk the payload. The frame is truncated at EVERY byte
  // position and one byte is corrupted: every refusal is positioned,
  // nothing traps, and the whole walk ends leak-free. The recording is
  // the JS oracle's own rebuild (jsFrameCrc32(jsSerialPayload()) in
  // tools/std-tests-io.test.mjs), so the pinned bytes are independent of the rho
  // implementation.
  ["std-law/io-codec-serial-frame", "STDDEP " + `import "binary/codec";
import "binary/io";

fn recording() -> Array[i32] {
  [
    15, 8, 185, 10, 16, 7, 26, 4, 116, 101, 109, 112, 37, 228, 12, 1, 8, 41,
    203, 4, 251, 113, 31, 1, 1, 3, 50, 3, 2, 200, 5, 119, 144, 70, 213, 0,
  ]
}

fn main() -> i32 {
  let rec = recording();
  let mut wire = Bytes.new(rec.len());
  for b in rec {
    wire.push(b);
  }
  if wire.len() != 36 { return 1; }
  let mut r = io.overBytes(wire);
  let got = match r.readUntil(0) {
    Result.Ok(f) => f,
    Result.Err(_) => { return 2; },
  };
  let payload = match codec.unframeCrc32(got) {
    Result.Ok(payload) => payload,
    Result.Err(_) => { return 3; },
  };
  if payload.len() != 30 { return 4; }
  let mut pr = io.overBytes(payload);
  let mut d = codec.decoder(pr);
  let seq = match d.uvarintField(1) {
    Result.Ok(v) => v,
    Result.Err(_) => { return 5; },
  };
  if seq != 1337 { return 6; }
  let flags = match d.uvarintField(2) {
    Result.Ok(v) => v,
    Result.Err(_) => { return 7; },
  };
  if flags != 7 { return 8; }
  let label = match d.bytesField(3) {
    Result.Ok(b) => b,
    Result.Err(_) => { return 9; },
  };
  if label.len() != 4 || label[0] != 116 { return 10; }
  let mv = match d.fixed32Field(4) {
    Result.Ok(v) => v,
    Result.Err(_) => { return 11; },
  };
  if mv != 3300 { return 12; }
  let us = match d.fixed64Field(5) {
    Result.Ok(v) => v,
    Result.Err(_) => { return 13; },
  };
  if us != 1234567890123i64 { return 14; }
  let pad = match d.bytesField(6) {
    Result.Ok(b) => b,
    Result.Err(_) => { return 15; },
  };
  if pad.len() != 3 || pad[0] != 0 || pad[1] != 200 || pad[2] != 0 { return 16; }
  // The hostile half: every truncation refused, positioned, and the
  // corrupted checksum refused at the trailer.
  let mut refused = 0;
  let mut t = 0;
  while t < wire.len() {
    let mut prefix = Bytes.new();
    let mut k = 0;
    while k < t {
      prefix.push(wire[k]);
      k += 1;
    }
    match decodePrefix(prefix) {
      Option.Some(p) => {
        if p < 0 || p > t { return 17; }
        refused += 1;
      },
      Option.None => { return 18; },
    }
    t += 1;
  }
  if refused != wire.len() { return 19; }
  let mut bad = Bytes.new();
  let mut k = 0;
  while k < wire.len() {
    if k == 4 {
      bad.push(wire[k] ^ 0x01);
    } else {
      bad.push(wire[k]);
    }
    k += 1;
  }
  match decodePrefix(bad) {
    Option.Some(_) => {},
    Option.None => { return 20; },
  }
  0
}

// The full decode path over one wire buffer (the acceptance's hostile
// harness): the frame through readUntil, unframeCrc32 and the six typed
// field reads, None only when everything decoded.
fn decodePrefix(wire: Bytes) -> Option[i32] {
  let mut r = io.overBytes(wire);
  let got = match r.readUntil(0) {
    Result.Err(e) => { return Option.Some(io.errPos(e)); },
    Result.Ok(f) => f,
  };
  let payload = match codec.unframeCrc32(got) {
    Result.Ok(payload) => payload,
    Result.Err(e) => { return Option.Some(codec.errPos(e)); },
  };
  let mut pr = io.overBytes(payload);
  let mut d = codec.decoder(pr);
  if let Result.Err(e) = d.uvarintField(1) {
    return Option.Some(codec.errPos(e));
  }
  if let Result.Err(e) = d.uvarintField(2) {
    return Option.Some(codec.errPos(e));
  }
  if let Result.Err(e) = d.bytesField(3) {
    return Option.Some(codec.errPos(e));
  }
  if let Result.Err(e) = d.fixed32Field(4) {
    return Option.Some(codec.errPos(e));
  }
  if let Result.Err(e) = d.fixed64Field(5) {
    return Option.Some(codec.errPos(e));
  }
  if let Result.Err(e) = d.bytesField(6) {
    return Option.Some(codec.errPos(e));
  }
  Option.None
}
`, "", 0],

  // ---- Value structs and fixed arrays as return values: the multi-value
  // wasm ABI (todo item 11, phase 1). A group result flattens to one wasm
  // result per member; the return path moves it with ZERO RC operations.
  // The default probe path checks stdout, main()'s value AND the leak law
  // (zero live objects) on every probe below; the first probe pins the IR
  // half. ----
  // The zero-RC return law, white-box: a workload whose every call and
  // return carries value structs (a plain fn, an operator-impl method, an
  // immutable method, and a fixed-array return) compiles to ZERO dup/drop/
  // dupReg instructions, ZERO rho_alloc/rho_dup/rho_drop call sites, and
  // ZERO allocation shapes module-wide — the group crosses each call as
  // unboxed locals, nothing for the RC pass or the disposal walk to see.
  ["vsret/return-zero-rc-law",
    'value struct Vec2 { x: f64, y: f64 }\nimpl Add for Vec2 {\n  fn add(self, other: Vec2) -> Vec2 { Vec2 { x: self.x + other.x, y: self.y + other.y } }\n}\nimpl Sub for Vec2 {\n  fn sub(self, other: Vec2) -> Vec2 { Vec2 { x: self.x - other.x, y: self.y - other.y } }\n}\nimpl Vec2 {\n  fn scaled(self, k: f64) -> Vec2 { Vec2 { x: self.x * k, y: self.y * k } }\n}\nfn make(x: f64, y: f64) -> Vec2 { Vec2 { x, y } }\nfn neg(p: Vec2) -> Vec2 { Vec2 { x: -p.x, y: -p.y } }\nfn quad() -> [f64; 4] { [1.5, 2.5, 3.0, 4.0] }\nfn main() -> i32 {\n  let a = make(1.0, 2.0);\n  let b = make(10.0, 20.0);\n  let c = (a + b - a).scaled(2.0);\n  let d = neg(a);\n  let mut acc = c.x + c.y + d.x + d.y;\n  for v in quad() { acc += v; }\n  acc as i64 as i32\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        let dupDrop = 0;
        let rcCalls = 0;
        let allocShapes = 0;
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "dup" || instr.k === "drop" || instr.k === "dupReg" || instr.k === "dropField") dupDrop += 1;
            if (instr.k === "call") {
              const f = instr.func ?? "";
              if (f === "rho_alloc" || f === "rho_dup" || f === "rho_drop" || f === "rho_weak_dup" || f === "rho_weak_drop") rcCalls += 1;
            }
            if (instr.k === "allocStruct" || instr.k === "allocEnum" || instr.k === "allocClosure" || instr.k === "allocDyn") allocShapes += 1;
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        for (const f of ir.funcs) {
          if (f.extern !== undefined) continue;
          walk(f.body);
        }
        expect(dupDrop, 0, "zero dup/drop/dupReg/dropField instructions module-wide");
        expect(rcCalls, 0, "zero rho_alloc/rho_dup/rho_drop call sites module-wide");
        expect(allocShapes, 0, "zero allocation shapes module-wide");
      } }],
  // The operator traits open: `a + b` over a value struct lowers to the
  // impl's mangled method, its Self return an ordinary group return. The
  // checksum is order-sensitive (the collect order a buggy emitter could
  // swap changes the answer, and mixed member widths fail validation on a
  // swap outright).
  ["vsret/add-impl-runs",
    'value struct Vec2 { x: f64, y: f64 }\nimpl Add for Vec2 {\n  fn add(self, other: Vec2) -> Vec2 { Vec2 { x: self.x + other.x, y: self.y + other.y } }\n}\nimpl Sub for Vec2 {\n  fn sub(self, other: Vec2) -> Vec2 { Vec2 { x: self.x - other.x, y: self.y - other.y } }\n}\nfn vec(x: f64, y: f64) -> Vec2 { Vec2 { x, y } }\nfn main() -> i32 {\n  let a = vec(1.0, 2.0);\n  let b = vec(10.0, 20.0);\n  let s = a + b;\n  let d = b - a;\n  let acc = (s.x * 100.0 + s.y) * 1000.0 + d.x * 100.0 + d.y;\n  acc as i64 as i32\n}\n',
    "", 1122918],
  // Methods and closures return value structs: an immutable and a `mut self`
  // method on a HEAP struct (the receiver stays borrowed, the group answer
  // is the flattened result list), plus a typed closure through a fn-typed
  // parameter (the call_indirect path collects the members).
  ["vsret/method-closure-return",
    'value struct Pair { lo: i32, hi: i64 }\nstruct Acc { total: i32 }\nfn build() -> Acc { Acc { total: 4 } }\nimpl Acc {\n  fn bounds(self) -> Pair { Pair { lo: self.total, hi: self.total as i64 * 100 } }\n  fn take(mut self) -> Pair { Pair { lo: self.total + 1, hi: 7 } }\n}\nfn apply(f: (i32) -> Pair, v: i32) -> Pair { f(v) }\nfn main() -> i32 {\n  let mut owner = build();\n  let taken = owner.take();\n  let bounds = owner.bounds();\n  let viaParam = apply(fn(k: i32) -> Pair { Pair { lo: k + 1, hi: k as i64 * 3 } }, 10);\n  (taken.lo * 10 + bounds.lo) * 1000 + taken.hi as i32 * 10 + (bounds.hi / 100) as i32 * 10 + viaParam.lo * 100 + viaParam.hi as i32\n}\n',
    "", 55240],
  // A fixed array is a legal return: the flattened element list crosses the
  // call, order- and width-sensitive (an i64 into an i32 slot fails
  // validation outright; a same-width swap changes the answer).
  ["vsret/fixarr-return",
    'fn pair(x: i32, y: i64) -> [i64; 2] { [x as i64, y] }\nfn main() -> i32 {\n  let a = pair(3, 40);\n  (a[0] * 100 + a[1]) as i32\n}\n',
    "", 340],
  // The host boundary keeps its refusal: a `pub fn` export returning a
  // value struct is E0214 with the pointed host-ABI message, an extern the
  // same — the multi-value ABI is rho-internal only.
  ["vsret/host-boundary-refused",
    'value struct V { x: i32 }\npub fn go() -> V { V { x: 1 } }\nfn main() -> i32 { 0 }\n',
    "DIAG",
    { message: "exported functions cannot take or return 'V': a value struct is an inline group of wasm locals and the host ABI carries single values and heap pointers" }],


];

