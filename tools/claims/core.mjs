// The language core: printing and strings, interpolation and fmt specs,
// the RC elision laws (the behavioral twins and the white-box call-site
// counts), for loops and ranges, bitwise ops and casts, checked
// arithmetic, the float intrinsics, match, the inline-enum two-layout
// law, the ergonomics surfaces (loop, arm-body return, top-level
// constants), closures and generics.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

// 2000-arm literal match on a loop-computed scrutinee: the arm chain lowers
// iteratively, so deep matches compile and run (and stay leak-free).
const deepMatchSrc = (() => {
  let s = "fn main() -> i32 {\n  let mut n = 0;\n  for i in 0..3 {\n    n = i;\n  }\n  match n {\n";
  for (let k = 0; k < 2000; k++) s += `    ${k} => ${k},\n`;
  s += "    _ => -1,\n  }\n}\n";
  return s;
})();


export const core = [
  // ---- printing & strings ----
  ["print/int", 'fn main() -> i32 {\n  println(42);\n  return 0;\n}\n', "42\n", 0],
  ["print/float-3.5", 'fn main() -> i32 {\n  println(3.5);\n  return 0;\n}\n', "3.5\n", 0],
  ["print/float-1.0", 'fn main() -> i32 {\n  println(1.0);\n  return 0;\n}\n', "1.0\n", 0],
  ["print/float-neg", 'fn main() -> i32 {\n  println(-0.5);\n  return 0;\n}\n', "-0.5\n", 0],
  ["print/f32", 'fn main() -> i32 {\n  let f: f32 = 0.1;\n  println(f);\n  return 0;\n}\n', "0.1\n", 0],
  ["print/eprint", 'fn main() -> i32 {\n  eprintln("to stderr");\n  return 0;\n}\n', "to stderr\n", 0],
  // eprint is the no-newline twin: the stream ends exactly where the text
  // does, and two calls concatenate with nothing between.
  ["print/eprint-no-newline", 'fn main() -> i32 {\n  eprint("no newline");\n  eprint("!");\n  return 0;\n}\n', "no newline!", 0],
  ["print/interp-all", 'fn main() -> i32 {\n  let i: i64 = 7;\n  let f: f64 = 2.5;\n  print("i" + "${i}" + " f" + "${f}" + " c" + "${\'q\'}" + " b" + "${true}");\n  return 0;\n}\n', "i7 f2.5 cq btrue", 0],
  ["interp/braces", 'fn main() -> i32 {\n  let s = "x=${ {5} }";\n  if s == "x=5" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["interp/struct-literal", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let s = "v=${ P { x: 9 }.x }";\n  if s == "v=9" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // Format specs in interpolation: each knob against std/fmt.Spec's law —
  // exact fixed rounding with the snap, radix forms, zero-fill after the
  // sign, the plus law (+ on any value that prints no '-'), the string's
  // char-safe truncation and right padding, the left-to-right combined
  // order, a `::` path inside an interpolation staying an expression, and a
  // text colon that is not a spec. Every result string flows through the
  // concat machinery, so the whole print path must end leak-free.
  ["interp/format-specs", 'fn main() -> i32 {\n  let v = 3.14159;\n  let s = "${v:.2}";\n  if s != "3.14" {\n    return 1;\n  }\n  let neg = -0.001;\n  if "${neg:.2}" != "0.00" {\n    return 2;\n  }\n  let x = 255;\n  if "${x:x} ${x:X} ${x:o} ${x:b}" != "ff FF 377 11111111" {\n    return 3;\n  }\n  if "${42:08}" != "00000042" {\n    return 4;\n  }\n  if "${-42:08}" != "-0000042" {\n    return 5;\n  }\n  let name = "hi";\n  if "${name:10}" != "hi        " {\n    return 6;\n  }\n  if "${name:.1}" != "h" {\n    return 7;\n  }\n  if "${v:+8.2}" != "   +3.14" {\n    return 8;\n  }\n  let wide: i64 = -255;\n  if "${wide:x}" != "-ff" {\n    return 9;\n  }\n  if "a:b ${x:d}" != "a:b 255" {\n    return 10;\n  }\n  println("specs ok ${x:X}");\n  return 0;\n}\n', "specs ok FF\n", 0],
  ["print/byte-value", 'fn main() -> i32 {\n  let b: byte = 200;\n  let c: byte = 100;\n  println(b + c);\n  return 0;\n}\n', "44\n", 0],
  ["string/eq-and-concat", 'fn main() -> i32 {\n  let s = "a" + "b" + "c";\n  if s == "abc" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["string/len", 'fn main() -> i32 {\n  let s = "héllo";\n  return s.len();\n}\n', "", 6],
  // The borrowed `rho_str_len_b` path: a 10k build+read loop over string
  // elements must end with zero live objects (every borrowed len leaves the
  // element's ownership exactly as it found it).
  ["rc/string-len-loop-clean", 'fn main() -> i32 {\n  let mut a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 10000 {\n    let s = "item " + "x";\n    a.push(s);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    total += t.len();\n    j += 1;\n  }\n  return total;\n}\n', "", 60000],
  // The borrowed `rho_str_eq_borrow` path: a 10k compare loop against an
  // owned local must end with zero live objects (the borrowed comparison
  // reads both operands without touching their ownership).
  ["rc/str-eq-loop-clean", 'fn main() -> i32 {\n  let mut a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 10000 {\n    let s = "line " + "x";\n    a.push(s);\n    i += 1;\n  }\n  let mut hits = 0;\n  let want = "line x";\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    if t == want {\n      hits += 1;\n    }\n    j += 1;\n  }\n  return hits;\n}\n', "", 10000],
  // The last-use move: a build loop whose element local is consumed by each
  // push runs with zero per-iteration RC ops, and the loop-carried twin (the
  // string declared OUTSIDE the loop, pushed inside) must keep its copies —
  // a broken veto would push nulls from the second iteration on and trap in
  // the read loop below.
  ["rc/build-loop-move-clean", 'fn main() -> i32 {\n  let mut a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 10000 {\n    let s = "line " + "x";\n    a.push(s);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    total += t.len();\n    j += 1;\n  }\n  return total;\n}\n', "", 60000],
  ["rc/loop-carried-push-clean", 'fn main() -> i32 {\n  let mut a: Array[string] = Array.new();\n  let s = "carried";\n  let mut i = 0;\n  while i < 3 {\n    a.push(s);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    total += t.len();\n    j += 1;\n  }\n  return total;\n}\n', "", 21],

  // ---- RC elision laws, white-box: the landed levers pinned at the
  // call-site level. The behavioral twins above prove leak-freedom; these
  // count the emitted wasm's call SITES in main (name section + code
  // section) so a regression that silently reverts an elision goes RED even
  // though the program still runs clean. Exact counts pin the law; the
  // absent dup sites ARE the elision.
  //
  // `.len()` read loop: the borrowed twin fires, the owned len and the
  // receiver dup never appear — zero net RC ops per iteration. The guarded
  // rebind (never taken) refuses the hoist pass's length-read collapse, so
  // the per-iteration call SURVIVES for this probe to count: an unguarded
  // loop collapses onto the hoisted length local and carries no len call
  // site at all (opt/condlen-collapse-irshape pins that shape, and
  // opt/condlen-strlen-run pins its leak-freedom).
  ["rc/len-borrow-shape", 'fn main() -> i32 {\n  let mut s = "abcdef";\n  let mut total = 0;\n  let mut i = 0;\n  while i < 100 {\n    total += s.len();\n    if total > 100000 {\n      s = "x";\n    }\n    i += 1;\n  }\n  return total;\n}\n', "RCCOUNT", { want: 600, counts: { rho_dup: 0, rho_str_len: 0, rho_str_len_b: 1 } }],
  // Heap `==` loop between two owned locals: the borrowed twin fires, both
  // operand dups are gone — four RC ops per compare stay zero.
  ["rc/eq-borrow-shape", 'fn main() -> i32 {\n  let a = "hello";\n  let b = "world";\n  let mut hits = 0;\n  let mut i = 0;\n  while i < 100 {\n    if a == b {\n      hits += 1;\n    }\n    i += 1;\n  }\n  return hits;\n}\n', "RCCOUNT", { want: 0, counts: { rho_dup: 0, rho_str_eq: 0, rho_str_eq_borrow: 1 } }],
  // Last-use move: the build loop's element moves into the push (no dup
  // anywhere); the twin below pins the loop-carried veto that keeps a copy.
  ["rc/move-push-shape", 'fn main() -> i32 {\n  let mut a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 100 {\n    let s = "xy";\n    a.push(s);\n    i += 1;\n  }\n  return a.len();\n}\n', "RCCOUNT", { want: 100, counts: { rho_dup: 0, rho_array_push: 0, rho_array_push_b: 1 } }],
  // The loop-carried twin: `s` declared OUTSIDE the loop must keep its
  // per-iteration dup (a broken veto pushes nulls from the second iteration
  // on and the module's own leak check catches the stranded copies).
  ["rc/move-carried-shape", 'fn main() -> i32 {\n  let mut a: Array[string] = Array.new();\n  let s = "carried";\n  let mut i = 0;\n  while i < 100 {\n    a.push(s);\n    i += 1;\n  }\n  return a.len();\n}\n', "RCCOUNT", { want: 100, counts: { rho_dup: 1, rho_array_push_b: 1 } }],
  // The mixed two-operand borrow: a scan comparing an ELEMENT temp
  // (`keep.get(j)`, consumed by the owned call on the old path) against an
  // owned local moves to the borrowed twin — the local's dup is gone and one
  // explicit post-call drop releases the element temp the borrowed twin did
  // not. The remaining rho_dup site is the element read's own
  // materialization (inherent; the get must hand the temp a real reference).
  ["rc/eq-mixed-shape", 'fn main() -> i32 {\n  let mut keep: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 100 {\n    keep.push("line " + "x");\n    i += 1;\n  }\n  let want = "line x";\n  let mut hits = 0;\n  let mut j = 0;\n  while j < keep.len() {\n    if keep.get(j) == want {\n      hits += 1;\n    }\n    j += 1;\n  }\n  return hits;\n}\n', "RCCOUNT", { want: 100, counts: { rho_str_eq: 0, rho_str_eq_borrow: 1, rho_dup: 1 } }],
  // The float escape loop (the mandel kernel's shape, scaled): every value in
  // the hot loop is an f64/i32 local, so the whole escape iteration carries
  // ZERO RC call sites — no dup, no drop, anywhere in main. This is the fact
  // mandel's rust-parity rests on (the serial f64 chain is the only cost); a
  // future RC change that leaks traffic into float-only loops goes RED here.
  ["rc/f64-escape-loop-no-rc-shape", 'fn main() -> i32 {\n  let mut sum = 0;\n  let dx: f64 = 3.0 / 80.0;\n  let dy: f64 = 2.25 / 50.0;\n  let mut py = 0;\n  while py < 50 {\n    let cy: f64 = -1.125 + py as f64 * dy;\n    let mut px = 0;\n    while px < 80 {\n      let cx: f64 = -2.0 + px as f64 * dx;\n      let mut x: f64 = 0.0;\n      let mut y: f64 = 0.0;\n      let mut x2: f64 = 0.0;\n      let mut y2: f64 = 0.0;\n      let mut iter = 0;\n      while iter < 80 && x2 + y2 <= 4.0 {\n        y = 2.0 * x * y + cy;\n        x = x2 - y2 + cx;\n        x2 = x * x;\n        y2 = y * y;\n        iter += 1;\n      }\n      sum += iter;\n      px += 1;\n    }\n    py += 1;\n  }\n  return sum;\n}\n', "RCCOUNT", { want: 92071, counts: { rho_dup: 0, rho_drop: 0 } }],

  // ---- for loops & ranges ----
  ["for/range-exclusive", 'fn main() -> i32 {\n  let mut s = 0;\n  for x in 0..5 {\n    s += x;\n  }\n  return s;\n}\n', "", 10],
  ["for/range-inclusive", 'fn main() -> i32 {\n  let mut s = 0;\n  for x in 1..=4 {\n    s += x;\n  }\n  return s;\n}\n', "", 10],
  ["for/range-i64", 'fn main() -> i64 {\n  let mut s: i64 = 0;\n  for x in 0i64..3 {\n    s += x;\n  }\n  return s;\n}\n', "", 3n],
  ["for/range-empty", 'fn main() -> i32 {\n  let mut s = 5;\n  for x in 3..3 {\n    s = 99;\n  }\n  return s;\n}\n', "", 5],
  ["for/array", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(10);\n  a.push(20);\n  let mut s = 0;\n  for v in a {\n    s += v;\n  }\n  return s;\n}\n', "", 30],
  ["for/array-strings-no-leak", 'fn main() -> i32 {\n  let mut a: Array[string] = Array.new();\n  a.push("x");\n  a.push("yy");\n  let mut n = 0;\n  for s in a {\n    n += s.len();\n  }\n  return n;\n}\n', "", 3],
  ["for/break-continue", 'fn main() -> i32 {\n  let mut s = 0;\n  for x in 0..10 {\n    if x == 3 {\n      continue;\n    }\n    if x == 6 {\n      break;\n    }\n    s += x;\n  }\n  return s;\n}\n', "", 12],
  // The for-index freshness law: `for i, x in xs` reads its element
  // fresh off the live array at every step — a mid-iteration write by
  // index lands on every later read (the library's walks ride on this),
  // and a write at the cursor never retroacts on the step's own read.
  // Arm one writes index 2 every step — ahead of the cursor, then AT
  // it, then behind — so steps 2 through 4 must read the 99 the earlier
  // steps landed; arm two writes the cursor itself after the step's
  // read, so every step still reads the cell as the step opened it.
  // Each arm is held, in code, to the identical line of its hand-spelled
  // while twin, and the four printed lines are the exact expectation.
  ["forindex-fresh", 'fn main() -> i32 {\n  let mut a: Array[i32] = [1, 2, 3, 4, 5];\n  let mut la = "";\n  for i, x in a {\n    la = la + "${i}:${x} ";\n    a.set(2, 99);\n  }\n  let mut b: Array[i32] = [1, 2, 3, 4, 5];\n  let mut lb = "";\n  let mut j = 0;\n  while j < b.len() {\n    let y = b[j];\n    lb = lb + "${j}:${y} ";\n    b.set(2, 99);\n    j += 1;\n  }\n  let mut c: Array[i32] = [1, 2, 3, 4, 5];\n  let mut lc = "";\n  for i, x in c {\n    lc = lc + "${i}:${x} ";\n    c.set(i, 50 + i);\n  }\n  let mut d: Array[i32] = [1, 2, 3, 4, 5];\n  let mut ld = "";\n  let mut k = 0;\n  while k < d.len() {\n    let w = d[k];\n    ld = ld + "${k}:${w} ";\n    d.set(k, 50 + k);\n    k += 1;\n  }\n  println(la);\n  println(lb);\n  println(lc);\n  println(ld);\n  if la != lb || lc != ld {\n    return 7;\n  }\n  return 0;\n}\n', "0:1 1:2 2:99 3:4 4:5 \n0:1 1:2 2:99 3:4 4:5 \n0:1 1:2 2:3 3:4 4:5 \n0:1 1:2 2:3 3:4 4:5 \n", 0],
  // The for-over-temporary law: the iterable is an EXPRESSION RESULT — a
  // combinator's answer, a view, a call's return, a literal — never a named
  // binding. The loop owns the temporary across the walk (retained at entry,
  // dropped at every exit), every element shape releases with the array that
  // holds it, and each control exit (break / continue / return / labeled
  // break / defer / try-carry) unwinds the walk's slots leak-free. Each
  // probe's verdict is the computed value AND the leak counter (the runner's
  // endLive-0 law) AND the IR balance checker; a red means the temporary's
  // lifetime or an element's release broke under one of these shapes.
  ["for/temp-literal", 'fn main() -> i32 {\n  let mut s = 0;\n  for x in [1, 2, 3] {\n    s += x;\n  }\n  return s;\n}\n', "", 6],
  ["for/temp-map", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, double) {\n    t += u;\n  }\n  return t;\n}\n', "", 12],
  ["for/temp-map-break", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, double) {\n    if u > 2 {\n      break;\n    }\n    t += u;\n  }\n  return t;\n}\n', "", 2],
  ["for/temp-map-continue", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, double) {\n    if u > 2 {\n      continue;\n    }\n    t += u;\n  }\n  return t;\n}\n', "", 2],
  ["for/temp-map-return", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn go(xs: Array[i32]) -> i32 {\n  for u in iter.map(xs, double) {\n    if u > 2 {\n      return 5;\n    }\n  }\n  return 0;\n}\nfn main() -> i32 { return go([1, 2, 3]); }\n', "", 5],
  ["for/temp-map-strings", 'STDDEP import "std/iter";\nfn name(x: i32) -> string { return "n${x}"; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, name) {\n    t += u.len();\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-map-strings-break", 'STDDEP import "std/iter";\nfn name(x: i32) -> string { return "n${x}"; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, name) {\n    if u.len() > 1 {\n      break;\n    }\n    t += 1;\n  }\n  return t;\n}\n', "", 0],
  ["for/temp-map-strings-return", 'STDDEP import "std/iter";\nfn name(x: i32) -> string { return "n${x}"; }\nfn go(xs: Array[i32]) -> i32 {\n  for u in iter.map(xs, name) {\n    if u.len() > 1 {\n      return 5;\n    }\n  }\n  return 0;\n}\nfn main() -> i32 { return go([1, 2, 3]); }\n', "", 5],
  ["for/temp-slice", 'STDDEP import "std/arrays";\nfn main() -> i32 {\n  let xs = [1, 2, 3, 4, 5];\n  let mut t = 0;\n  for u in arrays.slice(xs, 1, 4) {\n    t += u;\n  }\n  return t;\n}\n', "", 9],
  ["for/temp-slice-strings-break", 'STDDEP import "std/arrays";\nfn main() -> i32 {\n  let xs = ["a", "b", "c", "d"];\n  let mut t = 0;\n  for u in arrays.slice(xs, 1, 3) {\n    if u == "b" {\n      break;\n    }\n    t += 1;\n  }\n  return t;\n}\n', "", 0],
  ["for/temp-chain", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(iter.map(xs, double), double) {\n    t += u;\n  }\n  return t;\n}\n', "", 24],
  ["for/temp-chain-break", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn isBig(x: i32) -> bool { return x > 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.filter(iter.map(xs, double), isBig) {\n    if u > 4 {\n      break;\n    }\n    t += u;\n  }\n  return t;\n}\n', "", 4],
  ["for/temp-filter", 'STDDEP import "std/iter";\nfn isEven(x: i32) -> bool { return x % 2 == 0; }\nfn main() -> i32 {\n  let xs = [1, 2, 3, 4];\n  let mut t = 0;\n  for u in iter.filter(xs, isEven) {\n    t += u;\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-nested", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, double) {\n    for v in iter.map(xs, double) {\n      t += u * v;\n    }\n  }\n  return t;\n}\n', "", 144],
  ["for/temp-while", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  let mut i = 0;\n  while i < 3 {\n    for u in iter.map(xs, double) {\n      t += u;\n    }\n    i += 1;\n  }\n  return t;\n}\n', "", 36],
  ["for/temp-clone", 'fn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in xs.clone() {\n    t += u;\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-fn-array", 'fn make() -> Array[i32] {\n  let a: Array[i32] = [7, 8, 9];\n  return a;\n}\nfn main() -> i32 {\n  let mut t = 0;\n  for u in make() {\n    t += u;\n  }\n  return t;\n}\n', "", 24],
  ["for/temp-concat", 'fn main() -> i32 {\n  let a = "ab";\n  let b = "cd";\n  let mut t = 0;\n  for c in a + b {\n    t += 1;\n  }\n  return t;\n}\n', "", 4],
  ["for/temp-string-break", 'fn make() -> string { return "héllo"; }\nfn main() -> i32 {\n  let mut t = 0;\n  for c in make() {\n    if c == \'l\' {\n      break;\n    }\n    t += 1;\n  }\n  return t;\n}\n', "", 2],
  ["for/temp-string-return", 'fn make() -> string { return "héllo"; }\nfn go() -> i32 {\n  for c in make() {\n    if c == \'l\' {\n      return 3;\n    }\n  }\n  return 0;\n}\nfn main() -> i32 { return go(); }\n', "", 3],
  ["for/temp-bytes-break", 'fn make() -> Bytes {\n  let mut b = Bytes.new();\n  b.push(1);\n  b.push(2);\n  b.push(3);\n  return b;\n}\nfn main() -> i32 {\n  let mut t = 0;\n  for x in make() {\n    if x == 2 {\n      break;\n    }\n    t += x;\n  }\n  return t;\n}\n', "", 1],
  ["for/temp-bytes-return", 'fn make() -> Bytes {\n  let mut b = Bytes.new();\n  b.push(1);\n  b.push(2);\n  b.push(3);\n  return b;\n}\nfn go() -> i32 {\n  for x in make() {\n    if x == 2 {\n      return 9;\n    }\n  }\n  return 0;\n}\nfn main() -> i32 { return go(); }\n', "", 9],
  ["for/temp-struct-field", 'struct Box { xs: Array[i32] }\nfn get(b: Box) -> Array[i32] { return b.xs; }\nfn main() -> i32 {\n  let b = Box { xs: [1, 2, 3] };\n  let mut t = 0;\n  for u in get(b) {\n    t += u;\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-mutcall", 'struct Buf { items: Array[i32] }\nimpl Buf {\n  fn doubled(self) -> Array[i32] {\n    let mut out: Array[i32] = [];\n    for x in self.items {\n      out.push(x * 2);\n    }\n    return out;\n  }\n}\nfn main() -> i32 {\n  let b = Buf { items: [1, 2] };\n  let mut t = 0;\n  for u in b.doubled() {\n    t += u;\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-map-snap", 'fn make() -> Map[string, i32] {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  m.set("b", 2);\n  return m;\n}\nfn main() -> i32 {\n  let mut t = 0;\n  for (k, v) in make() {\n    t += v;\n  }\n  return t;\n}\n', "", 3],
  ["for/temp-set", 'fn make() -> Set[i32] {\n  let mut s: Set[i32] = Set.new();\n  s.add(1);\n  s.add(2);\n  return s;\n}\nfn main() -> i32 {\n  let mut t = 0;\n  for v in make() {\n    t += v;\n  }\n  return t;\n}\n', "", 3],
  ["for/temp-range-call", 'fn hi() -> i32 { return 4; }\nfn main() -> i32 {\n  let mut t = 0;\n  for i in 0..hi() {\n    t += i;\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-lazy-collect", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.lazy(xs).map(double).collect() {\n    t += u;\n  }\n  return t;\n}\n', "", 12],
  ["for/temp-lazy-windows", 'STDDEP import "std/iter";\nfn main() -> i32 {\n  let xs = [1, 2, 3, 4];\n  let mut t = 0;\n  for row in iter.lazy(xs).windows(2) {\n    t += row.len();\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-lazy-chain", 'STDDEP import "std/iter";\nfn main() -> i32 {\n  let xs = [1, 2];\n  let mut t = 0;\n  for v in iter.lazy(xs).chain([3, 4]) {\n    t += v;\n  }\n  return t;\n}\n', "", 10],
  ["for/temp-lazy-zip", 'STDDEP import "std/iter";\nfn main() -> i32 {\n  let xs = [1, 2];\n  let ys = [3, 4];\n  let mut t = 0;\n  for (a, b) in iter.lazyZip(iter.lazy(xs), ys) {\n    t += a * b;\n  }\n  return t;\n}\n', "", 11],
  ["for/temp-option-elem", 'STDDEP import "std/iter";\nfn wrap(x: i32) -> Option[i32] { return Some(x); }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, wrap) {\n    match u {\n      Some(v) => { t += v; },\n      None => { t += 0; },\n    }\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-tuple-elem", 'STDDEP import "std/iter";\nfn pair(x: i32) -> (i32, i32) { return (x, x + 1); }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for p in iter.map(xs, pair) {\n    t += p.0 * p.1;\n  }\n  return t;\n}\n', "", 20],
  ["for/temp-struct-elem", 'STDDEP import "std/iter";\nstruct Pt { x: i32 }\nfn mk(x: i32) -> Pt { return Pt { x: x }; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for p in iter.map(xs, mk) {\n    t += p.x;\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-array-elem", 'STDDEP import "std/iter";\nfn mk(x: i32) -> Array[i32] {\n  let mut a: Array[i32] = [];\n  a.push(x);\n  a.push(x);\n  return a;\n}\nfn main() -> i32 {\n  let xs = [1, 2];\n  let mut t = 0;\n  for a in iter.map(xs, mk) {\n    for v in a {\n      t += v;\n    }\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-array-elem-break", 'STDDEP import "std/iter";\nfn mk(x: i32) -> Array[i32] {\n  let mut a: Array[i32] = [];\n  a.push(x);\n  a.push(x);\n  a.push(x);\n  return a;\n}\nfn main() -> i32 {\n  let xs = [1, 2];\n  let mut t = 0;\n  for a in iter.map(xs, mk) {\n    for v in a {\n      if v > 1 {\n        break;\n      }\n      t += v;\n    }\n  }\n  return t;\n}\n', "", 3],
  ["for/temp-closure-body", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  let mut f: (i32) -> i32 = fn(x) => x;\n  for u in iter.map(xs, double) {\n    f = fn(v) => v + u;\n    t += f(1);\n  }\n  return t;\n}\n', "", 15],
  ["for/temp-in-closure", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let go = fn() -> i32 {\n    let mut t = 0;\n    for u in iter.map(xs, double) {\n      t += u;\n    }\n    return t;\n  };\n  return go() + go();\n}\n', "", 24],
  ["for/temp-labeled-break", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  outer: loop {\n    for u in iter.map(xs, double) {\n      t += u;\n      if u == 4 {\n        break outer;\n      }\n    }\n    break;\n  }\n  return t;\n}\n', "", 6],
  ["for/temp-defer", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, double) {\n    defer t += 1;\n    t += u;\n    if u == 4 {\n      break;\n    }\n  }\n  return t;\n}\n', "", 8],
  ["for/temp-defer-try", 'STDDEP import "std/iter";\nimport "std/parse";\nfn double(x: i32) -> i32 { return x * 2; }\nfn go(s: string) -> Result[i32, parse.ParseErr] {\n  let xs = [1, 2, 3];\n  let mut t = 0;\n  for u in iter.map(xs, double) {\n    defer t += 0;\n    let n = parse.parseI32(s)?;\n    t += u * n;\n  }\n  return Ok(t);\n}\nfn main() -> i32 { return match go("5") { Ok(v) => v, Err(_) => -1 }; }\n', "", 60],
  ["for/temp-recursive", 'STDDEP import "std/iter";\nfn double(x: i32) -> i32 { return x * 2; }\nfn walk(n: i32) -> i32 {\n  let xs = [1, 2];\n  let mut t = 0;\n  for u in iter.map(xs, double) {\n    t += u;\n  }\n  if n <= 1 {\n    return t;\n  }\n  return t + walk(n - 1);\n}\nfn main() -> i32 { return walk(6); }\n', "", 36],

  // ---- bitwise / shifts / compound assigns / byte law ----
  ["bit/precedence", 'fn main() -> i32 {\n  return 1 | 2 ^ 3 & 4;\n}\n', "", 3],
  ["bit/shift-add", 'fn main() -> i32 {\n  return 1 << 2 + 3;\n}\n', "", 32],
  ["bit/arith-shift", 'fn main() -> i32 {\n  let x: i32 = -8;\n  return x >> 1;\n}\n', "", -4],
  ["bit/i64-xor", 'fn main() -> i64 {\n  let a: i64 = 12;\n  return a ^ 10;\n}\n', "", 6],
  ["compound/all", 'fn main() -> i32 {\n  let mut x = 2;\n  x *= 3;\n  x += 4;\n  x <<= 2;\n  x /= 5;\n  x += 1;\n  x %= 7;\n  return x;\n}\n', "", 2],
  ["compound/byte-law", 'fn main() -> i32 {\n  let mut b: byte = 200;\n  b += 100;\n  return b as i32;\n}\n', "", 44],
  ["compound/byte-shl", 'fn main() -> i32 {\n  let b: byte = 200;\n  return b << 1;\n}\n', "", 400],
  ["hex/suffix-byte", 'fn main() -> i32 {\n  let b = 0xFFbyte;\n  return b as i32;\n}\n', "", 255],
  ["hex/suffix-f64", 'fn main() -> i32 {\n  println(0xFFf64);\n  return 0;\n}\n', "255.0\n", 0],

  // ---- casts ----
["cast/i32-to-i64", 'fn main() -> i64 {\n  let x: i32 = -5;\n  return x as i64;\n}\n', "", -5n],
  ["cast/i64-wrap", 'fn main() -> i32 {\n  let x: i64 = 4294967297;\n  return x as i32;\n}\n', "", 1],
  ["cast/float-sat", 'fn main() -> i32 {\n  let f: f64 = 1e300;\n  return f as i32;\n}\n', "", 2147483647],
  ["cast/float-nan", 'fn main() -> i32 {\n  let f: f64 = 0.0 / 0.0;\n  return f as i32;\n}\n', "", 0],
  ["cast/trunc-toward-zero", 'fn main() -> i32 {\n  let f: f64 = -3.9;\n  return f as i32;\n}\n', "", -3],
  ["cast/int-to-float", 'fn main() -> i32 {\n  let x: i32 = 7;\n  let f = x as f64;\n  if f == 7.0 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["cast/into-byte-clamp", 'fn main() -> i32 {\n  let f: f64 = 300.9;\n  return f as byte as i32;\n}\n', "", 255],
  ["cast/int-to-byte-mask", 'fn main() -> i32 {\n  let x: i32 = 300;\n  return x as byte as i32;\n}\n', "", 44],
  ["cast/byte-to-char", 'fn main() -> i32 {\n  let b: byte = 65;\n  let c = b as char;\n  if c == \'A\' {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // byte -> float rides the UNSIGNED conversion: byte is unsigned 0..255, so
  // 255 lands on 255.0 (never -1.0), bit-exact through toBits in both widths.
  ["cast/byte-to-f32", 'fn main() -> i32 {\n  let b: byte = 255;\n  let zero: byte = 0;\n  if (b as f32).toBits() != 1132396544 {\n    return 1;\n  }\n  if (zero as f32).toBits() != 0 {\n    return 2;\n  }\n  return 3;\n}\n', "", 3],
  ["cast/byte-to-f64", 'fn main() -> i32 {\n  let b: byte = 255;\n  if (b as f64).toBits() != 4643176031446892544i64 {\n    return 1;\n  }\n  if b as f64 != 255.0 {\n    return 2;\n  }\n  return 3;\n}\n', "", 3],

  // ---- checked arithmetic: the Option-returning ops on i32 and i64 ----
  // Each probe folds Some/None to an exact main() value at the boundaries
  // the documentation names: MAX+1 / MIN-1 for add and sub, MIN * -1 (THE
  // multiplication overflow) for mul, the zero divisor and MIN / -1 (the
  // corner the raw operator traps on) for div, and MIN % -1 answering 0 for
  // rem. MIN is spelled `-2147483647 - 1` because the literal itself must
  // fit the type before the minus is a unary operator.
  ["arith/i32-checked-add", 'fn main() -> i32 {\n  let max: i32 = 2147483647;\n  let ok = max.checked_add(-1);\n  let over = max.checked_add(1);\n  let a = match ok {\n    Some(v) => v,\n    None => 0,\n  };\n  let b = match over {\n    Some(_) => 1,\n    None => 2,\n  };\n  return a - 2147483646 + b;\n}\n', "", 2],
  ["arith/i32-checked-sub", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let over = min.checked_sub(1);\n  let ok = min.checked_sub(min);\n  let b = match over {\n    Some(_) => 1,\n    None => 20,\n  };\n  let c = match ok {\n    Some(v) => v,\n    None => -1,\n  };\n  return b + c;\n}\n', "", 20],
  ["arith/i32-checked-mul", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let max: i32 = 2147483647;\n  let theOne = min.checked_mul(-1);\n  let ok = max.checked_mul(-1);\n  let a = match theOne {\n    Some(_) => 1,\n    None => 3,\n  };\n  let v = match ok {\n    Some(x) => x,\n    None => 0,\n  };\n  return a * 2 + v + 2147483647;\n}\n', "", 6],
  ["arith/i32-checked-div", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let impossible = min.checked_div(-1);\n  let byZero = min.checked_div(0);\n  let ok = min.checked_div(2);\n  let a = match impossible {\n    Some(_) => 1,\n    None => 3,\n  };\n  let b = match byZero {\n    Some(_) => 1,\n    None => 5,\n  };\n  let v = match ok {\n    Some(x) => x,\n    None => 0,\n  };\n  let mut r = a * 100 + b * 10;\n  if v == -1073741824 {\n    r += 7;\n  }\n  return r;\n}\n', "", 357],
  ["arith/i32-checked-rem", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let minNegOne = min.checked_rem(-1);\n  let byZero = min.checked_rem(0);\n  let ok = min.checked_rem(3);\n  let a = match minNegOne {\n    Some(0) => 7,\n    Some(_) => 6,\n    None => 5,\n  };\n  let b = match byZero {\n    Some(_) => 1,\n    None => 50,\n  };\n  let v = match ok {\n    Some(x) => x,\n    None => 0,\n  };\n  let mut r = a + b;\n  if v == -2 {\n    r += 300;\n  }\n  return r;\n}\n', "", 357],
  ["arith/i64-checked", 'fn main() -> i64 {\n  let max: i64 = 9223372036854775807;\n  let min: i64 = -9223372036854775807 - 1;\n  let addOk = max.checked_add(-1);\n  let addOver = max.checked_add(1);\n  let mulTheOne = min.checked_mul(-1);\n  let divTheOne = min.checked_div(-1);\n  let remZero = min.checked_rem(0);\n  let remTheOne = min.checked_rem(-1);\n  let a = match addOver {\n    Some(_) => 1i64,\n    None => 2i64,\n  };\n  let b = match mulTheOne {\n    Some(_) => 1i64,\n    None => 3i64,\n  };\n  let c = match divTheOne {\n    Some(_) => 1i64,\n    None => 5i64,\n  };\n  let d = match remZero {\n    Some(_) => 1i64,\n    None => 7i64,\n  };\n  let e = match remTheOne {\n    Some(0) => 11i64,\n    Some(_) => 1i64,\n    None => 1i64,\n  };\n  let v = match addOk {\n    Some(x) => x,\n    None => 0i64,\n  };\n  return a * 100 + b * 30 + c * 10 + d * 3 + e + (v - 9223372036854775806);\n}\n', "", 372n],

  // ---- float math: the one-instruction intrinsics the doc spells ----
  // ceil rounds toward positive infinity, trunc toward zero (they differ on
  // the negatives), and copysign keeps the magnitude and takes y's sign
  // bit, both directions. f32's table is the same surface at f32 width.
  ["math/f64-ceil-trunc", 'fn main() -> i32 {\n  let a: f64 = 2.1;\n  let b: f64 = -3.9;\n  if a.ceil() != 3.0 {\n    return 1;\n  }\n  if b.ceil() != -3.0 {\n    return 2;\n  }\n  if a.trunc() != 2.0 {\n    return 3;\n  }\n  if b.trunc() != -3.0 {\n    return 4;\n  }\n  return 5;\n}\n', "", 5],
  ["math/f64-copysign", 'fn main() -> i32 {\n  let m: f64 = 3.5;\n  let neg: f64 = -3.5;\n  if m.copysign(-1.0) != -3.5 {\n    return 1;\n  }\n  if neg.copysign(1.0) != 3.5 {\n    return 2;\n  }\n  if neg.copysign(-1.0) != -3.5 {\n    return 3;\n  }\n  if m.copysign(1.0) != 3.5 {\n    return 4;\n  }\n  return 5;\n}\n', "", 5],
  ["math/f32-ceil-trunc", 'fn main() -> i32 {\n  let a: f32 = 2.5f32;\n  let b: f32 = -3.5f32;\n  if a.ceil() != 3.0f32 {\n    return 1;\n  }\n  if b.ceil() != -3.0f32 {\n    return 2;\n  }\n  if a.trunc() != 2.0f32 {\n    return 3;\n  }\n  if b.trunc() != -3.0f32 {\n    return 4;\n  }\n  return 5;\n}\n', "", 5],
  ["math/f32-copysign", 'fn main() -> i32 {\n  let m: f32 = 3.5f32;\n  let neg: f32 = -3.5f32;\n  if m.copysign(-1.0f32) != -3.5f32 {\n    return 1;\n  }\n  if neg.copysign(1.0f32) != 3.5f32 {\n    return 2;\n  }\n  if neg.copysign(-1.0f32) != -3.5f32 {\n    return 3;\n  }\n  return 4;\n}\n', "", 4],

  // ---- match ----
  ["match/i32-lit", 'fn main() -> i32 {\n  let x = 2;\n  match x {\n    1 => {\n      return 10;\n    }\n    2 => {\n      return 20;\n    }\n    _ => {\n      return 30;\n    }\n  }\n}\n', "", 20],
  ["match/string-lit", 'fn main() -> i32 {\n  let s = "hi";\n  match s {\n    "hi" => {\n      return 1;\n    }\n    _ => {\n      return 2;\n    }\n  }\n}\n', "", 1],
  ["match/bool-both", 'fn main() -> i32 {\n  let b = false;\n  match b {\n    true => {\n      return 1;\n    }\n    false => {\n      return 2;\n    }\n  }\n}\n', "", 2],
  ["match/nested", 'enum Inner {\n  A(i32),\n  B\n}\nenum Outer {\n  W(Inner),\n  Z\n}\nfn main() -> i32 {\n  let o = Outer.W(Inner.A(5));\n  match o {\n    Outer.W(Inner.A(n)) => {\n      return n;\n    }\n    Outer.W(Inner.B) => {\n      return 0;\n    }\n    Outer.Z => {\n      return 0;\n    }\n    _ => {\n      return 0;\n    }\n  }\n}\n', "", 5],
  ["match/multi-payload", 'enum E {\n  Two(i32, i32),\n  One(i32)\n}\nfn main() -> i32 {\n  match E.Two(20, 22) {\n    E.Two(a, b) => {\n      return a + b;\n    }\n    E.One(v) => {\n      return v;\n    }\n  }\n}\n', "", 42],
  ["match/multi-payload-heap-no-leak", 'enum E {\n  Pair(string, i32),\n  None2\n}\nfn main() -> i32 {\n  let e = E.Pair("abc", 4);\n  match e {\n    E.Pair(s, n) => {\n      return s.len() + n;\n    }\n    E.None2 => {\n      return 0;\n    }\n  }\n}\n', "", 7],
  // A closure created INSIDE a match arm, capturing the arm's heap payload
  // (the string) and its value payload: the arm's locals flow into the
  // closure env and both die at the arm's exit, so the match join's state
  // merge (distinct from an if/else join) must keep the RC balanced. 50
  // rounds over a 4-element enum array; per round 5 + 2*100+3 + 7 +
  // 3*100+40 = 555.
  ["match/arm-closure-captures-payload", 'enum E {\n  One(i32),\n  Two(string, i32),\n}\nfn main() -> i32 {\n  let mut es: Array[E] = Array.new();\n  es.push(E.One(5));\n  es.push(E.Two("ab", 3));\n  es.push(E.One(7));\n  es.push(E.Two("cde", 40));\n  let mut total = 0;\n  let mut round = 0;\n  while round < 50 {\n    let mut i = 0;\n    while i < es.len() {\n      total += match es.get(i) {\n        E.One(n) => n,\n        E.Two(s, n) => {\n          let f = fn() -> i32 { s.len() * 100 + n };\n          f()\n        },\n      };\n      i += 1;\n    }\n    round += 1;\n  }\n  return total;\n}\n', "", 27750],
  ["match/nested-literal", 'enum I {\n  V(i32)\n}\nenum O {\n  W(I)\n}\nfn main() -> i32 {\n  let o = O.W(I.V(9));\n  match o {\n    O.W(I.V(9)) => {\n      return 1;\n    }\n    O.W(_) => {\n      return 2;\n    }\n  }\n}\n', "", 1],
  ["match/deep-2000-arms", deepMatchSrc, "", 2],

  // ---- inline enums: the two-layout law ----
  // An enum whose every payload is a non-heap type and whose widest variant
  // fits a tag word plus two payload words is represented INLINE — a tag
  // word plus payload words in plain locals, copied by value, never
  // allocated, never reference-counted. One heap payload keeps the whole
  // enum boxed (an RC-managed pointer), and a fully boxed program's bytes
  // stay exactly what the pre-inline compiler emitted. Collections and
  // closure captures refuse an inline element (E0222) naming the one-field
  // struct alternative until the collections learn inline slots.
  ["enum/inline-find-100k", 'fn find(xs: Array[i32], t: i32) -> Option[i32] {\n  for x in xs {\n    if x == t { return Some(x); }\n  }\n  return None;\n}\nfn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs.push(7);\n  xs.push(9);\n  let mut acc = 0;\n  let mut i = 0;\n  while i < 100000 {\n    acc = acc + find(xs, 7).unwrapOr(0) + (if find(xs, 5).isSome() { 1 } else { 0 });\n    i += 1;\n  }\n  acc\n}\n', "", 700000],
  // The white-box half of the 100k probe: `find`'s body carries ZERO
  // allocation shapes — the Option rides the call's multi-value words, no
  // box per call, nothing for the RC pass to see.
  ["enum/inline-find-ir-law", 'fn find(xs: Array[i32], t: i32) -> Option[i32] {\n  for x in xs {\n    if x == t { return Some(x); }\n  }\n  return None;\n}\nfn main() -> i32 {\n  let xs: Array[i32] = [1, 7, 9];\n  find(xs, 7).unwrapOr(0)\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        let allocs = 0;
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "allocStruct" || instr.k === "allocEnum" || instr.k === "allocClosure" || instr.k === "allocDyn") allocs += 1;
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        const find = ir.funcs.find((f) => f.name === "find");
        expect(find !== undefined, true, "find present in the IR");
        if (find !== undefined && find.extern === undefined) walk(find.body);
        expect(allocs, 0, "an inline Option find allocates nothing");
      } }],
  // The method and match surface on the inline layout: Option and Result
  // alike (Result has no unwrap — unwrapOr/mapErr/isErr are its vocabulary).
  ["enum/inline-methods", 'enum Fail {\n  Bad(i32),\n}\nfn raise(r: Result[i32, Fail]) -> i64 {\n  match r {\n    Ok(v) => v as i64,\n    Err(e) => {\n      match e {\n        Fail.Bad(n) => (n * 10) as i64,\n      }\n    },\n  }\n}\nfn quess(r: Result[i32, Fail]) -> Result[i64, Fail] {\n  let v = r?;\n  Ok((v * 3) as i64)\n}\nfn main() -> i32 {\n  let mut acc = 0;\n  acc += (if Option.Some(21).isSome() { Option.Some(21).unwrap() * 2 } else { 0 - 1 });\n  acc += (if Option.None.isNone() { 0 - 1 } else { 99 });\n  acc += Option.None.unwrapOr(7);\n  acc += Option.Some(3).map(fn(x) => x * 5).unwrapOr(0);\n  acc += raise(Ok(100)) as i32;\n  acc += raise(Err(Fail.Bad(9))) as i32;\n  acc += quess(Ok(7)).unwrapOr(0 - 1) as i32;\n  acc += (if quess(Err(Fail.Bad(2))).isErr() { 5 } else { 0 });\n  let shifted: Result[i32, i32] = Result.Err(Fail.Bad(4)).mapErr(fn(e) => match e { Fail.Bad(n) => n + 1 });\n  match shifted {\n    Err(n) => {\n      acc += n;\n    }\n    Ok(_) => {},\n  }\n  acc\n}\n', "", 284],
  // A payload-less enum is trivially inline: pure tag words, no allocation.
  ["enum/payload-less", 'enum Gate {\n  Open,\n  Shut,\n}\nfn toggle(g: Gate) -> Gate {\n  match g {\n    Gate.Open => Gate.Shut,\n    Gate.Shut => Gate.Open,\n  }\n}\nfn main() -> i32 {\n  let mut g = Gate.Shut;\n  let mut flips = 0;\n  while flips < 10 {\n    g = toggle(g);\n    flips += 1;\n  }\n  match g {\n    Gate.Open => 1,\n    Gate.Shut => 0,\n  }\n}\n', "", 0],
  // A value-struct payload round-trips through locals, params, returns and
  // a heap-struct field: member words copy member-wise at every hop.
  ["enum/value-struct-payload", 'value struct Pt {\n  x: i32,\n  y: i32,\n}\nenum Shape {\n  Cir(Pt),\n  Origin,\n}\nstruct Holder {\n  s: Shape,\n  n: i32,\n}\nfn grow(s: Shape, k: i32) -> Shape {\n  match s {\n    Shape.Cir(p) => Shape.Cir(Pt { x: p.x * k, y: p.y * k }),\n    Shape.Origin => Shape.Origin,\n  }\n}\nfn main() -> i32 {\n  let mut h = Holder { s: Shape.Cir(Pt { x: 3, y: 5 }), n: 1 };\n  h.s = grow(h.s, 2);\n  let mut acc = h.n;\n  match h.s {\n    Shape.Cir(p) => {\n      acc += p.x * 100 + p.y;\n    }\n    Shape.Origin => {},\n  }\n  h.s = Shape.Origin;\n  match h.s {\n    Shape.Cir(_) => {\n      acc += 1000;\n    }\n    Shape.Origin => {},\n  }\n  acc\n}\n', "", 611],
  // The per-word width law: the slot's declared word is the WIDEST member
  // any variant puts there, so Yes(i64) beside No(nested group) keeps the
  // i64 bit-exact and the narrower variant's word reinterprets at the copy.
  ["enum/width-law", 'enum Tag {\n  T(i32),\n}\nenum Found {\n  Yes(i64),\n  No(Tag),\n}\nstruct Slot {\n  f: Found,\n}\nfn widen(f: Found) -> Found {\n  match f {\n    Found.Yes(v) => Found.Yes(v),\n    Found.No(t) => Found.No(t),\n  }\n}\nfn main() -> i64 {\n  let mut s = Slot { f: Found.Yes(1234567890123) };\n  s.f = widen(s.f);\n  let mut acc: i64 = 0;\n  match s.f {\n    Found.Yes(v) => {\n      acc += v;\n    }\n    Found.No(t) => {\n      match t {\n        Tag.T(n) => {\n          acc += 0 - (n as i64);\n        }\n      }\n    }\n  }\n  s.f = Found.No(Tag.T(9));\n  match s.f {\n    Found.Yes(_) => {\n      acc += 1000000;\n    }\n    Found.No(t) => {\n      match t {\n        Tag.T(n) => {\n          acc += (n * 100) as i64;\n        }\n      }\n    }\n  }\n  acc\n}\n', "", 1234567891023n],
  // An inline-enum field of a heap struct stores and loads with zero
  // allocation and the RC traffic a plain i32 field has — none.
  ["enum/heap-field", 'struct Cell {\n  v: Option[i32],\n  tag: i32,\n}\nfn store(mut c: Cell, v: i32) {\n  c.v = Some(v);\n  c.tag = v;\n}\nfn load(c: Cell) -> i32 {\n  c.v.unwrapOr(0) + c.tag\n}\nfn main() -> i32 {\n  let mut c = Cell { v: None, tag: 0 };\n  store(c, 41);\n  load(c)\n}\n', "", 82],
  // The boxed half of the law: a heap payload keeps the enum on the boxed
  // layout — the find allocates its box per call and every answer is the
  // pre-inline behavior.
  ["enum/boxed-still-boxes", 'fn find(xs: Array[string], t: string) -> Option[string] {\n  for x in xs {\n    if x == t { return Some(x); }\n  }\n  return None;\n}\nfn main() -> i32 {\n  let mut xs: Array[string] = Array.new();\n  xs.push("alpha");\n  xs.push("beta");\n  find(xs, "beta").unwrapOr("").len()\n}\n', "", 4],
  // The boxed method/match surface is unchanged.
  ["enum/boxed-methods", 'fn pick(names: Array[string]) -> Result[string, string] {\n  if names.len() == 0 {\n    return Err("empty");\n  }\n  Ok(names[0])\n}\nfn main() -> i32 {\n  let mut acc = 0;\n  let good = pick(["zeta"]);\n  match good {\n    Ok(s) => {\n      acc += s.len();\n    }\n    Err(_) => {},\n  }\n  acc += pick([]).unwrapOr("xy").len();\n  let o: Option[string] = Some("abcd");\n  if o.isSome() {\n    acc += o.unwrap().len();\n  }\n  acc\n}\n', "", 10],
  // The element and capture lifts: an array element rides the packed group
  // slot and a capture packs the member words into the env span. The
  // refusal that stays is
  // the Map value side (the slots are reference-sized words there).
  ["enum/element-and-capture", 'fn main() -> i32 {\n  let mut xs: Array[Option[i32]] = Array.new();\n  xs.push(Some(1));\n  xs.push(None);\n  let mut acc = 0;\n  for v in xs {\n    match v {\n      Some(n) => { acc += n; }\n      None => { acc += 10; }\n    }\n  }\n  let held: Option[i32] = Some(5);\n  let f = fn() -> i32 {\n    match held {\n      Some(v) => v,\n      None => 0,\n    }\n  };\n  acc * 10 + f()\n}\n', "", 115],
  ["enum/refuse-map-value", 'fn main() -> i32 {\n  let m: Map[i32, Option[i32]] = Map.new();\n  0\n}\n',
    "DIAG",
    { message: "collections cannot hold 'Option[i32]'" }],
  // A statement match whose arm blocks end in `return` has no tail, so the
  // lowerer writes a default into the match's i64 carrier. That default must
  // be an i64 zero — an i32 one fails engine-side wasm validation.
  ["match/stmt-return-i64", 'fn pick(n: i64) -> i64 {\n  match n {\n    0 => {\n      return 5;\n    }\n    _ => {\n      return 6;\n    }\n  }\n}\nfn main() -> i64 {\n  return pick(0) + pick(3) * 10;\n}\n', "", 65n],
  // ---- the language-ergonomics surfaces: `loop`, arm-body `return`, ----
  // ---- top-level constants (each probe one claim, leak-checked).     ----

  // The divergence loop: exits through break, counts exactly; a proven-
  // diverging loop (no break) ends the fn without a tail return; the
  // labeled form crosses two loop boundaries and consumes both flags.
  ["loop/break-count", 'fn main() -> i32 {\n  let mut n = 0;\n  loop {\n    if n >= 7 {\n      break;\n    }\n    n += 1;\n  }\n  return n;\n}\n', "", 7],
  ["loop/diverging-no-tail", 'fn spin(pump: i32) -> i32 {\n  loop {\n    let x = pump * 2;\n    if x > 10 {\n      return x;\n    }\n  }\n}\nfn main() -> i32 {\n  spin(6)\n}\n', "", 12],
  ["loop/labeled-nested-exit", 'fn main() -> i32 {\n  let mut k = 0;\n  outer: loop {\n    inner: loop {\n      if k >= 3 {\n        break;\n      }\n      k += 1;\n    }\n    if k > 10 {\n      break outer;\n    }\n    k += 100;\n  }\n  return k;\n}\n', "", 103],
  // A loop {} after a conditional return compiles (divergence proven, no
  // tail owed) and the run answers before the loop.
  ["loop/stop-before-diverge", 'fn stopAt(n: i32) -> i32 {\n  if n > 0 {\n    return n;\n  }\n  loop {}\n}\nfn main() -> i32 {\n  stopAt(5)\n}\n', "", 5],
  ["loop/expr-position-reject", 'fn main() -> i32 {\n  let v = loop { break; };\n  return v;\n}\n', "COMPILE-REJECT", 0],
  ["loop/identifier-now-keyword-reject", 'fn main() -> i32 {\n  let loop = 1;\n  return loop;\n}\n', "COMPILE-REJECT", 0],

  // `return` as a match arm's body: the shorthand parses without braces,
  // the diverging arm rides beside value-carrying arms (its value never
  // observed), and exhaustiveness/type machinery stays intact.
  ["arm-return/shorthand", 'fn classify(n: i32) -> i32 {\n  let v = match n {\n    0 => return -1,\n    1 => 10,\n    _ => 20,\n  };\n  return v;\n}\nfn main() -> i32 {\n  return classify(0) + classify(1) + classify(9);\n}\n', "", 29],
  ["arm-return/guarded", 'fn gate(n: i32) -> i32 {\n  return match n {\n    9 if n > 5 => return 99,\n    _ => 1,\n  };\n}\nfn main() -> i32 {\n  return gate(9) + gate(2);\n}\n', "", 100],
  ["arm-return/block-spelling-too", 'fn f(n: i32) -> i32 {\n  let v = match n {\n    0 => { return 9; }\n    _ => 10,\n  };\n  return v;\n}\nfn main() -> i32 {\n  return f(1);\n}\n', "", 10],
  ["arm-return/disagreement-still-reject", 'fn f(n: i32) -> i32 {\n  let v = match n {\n    0 => 1,\n    _ => "two",\n  };\n  return v;\n}\n', "COMPILE-REJECT", 0],
  ["arm-return/non-exhaustive-still-reject", 'enum E { A, B }\nfn f(e: E) -> i32 {\n  let v = match e {\n    E.A => return 1,\n  };\n  return v;\n}\n', "COMPILE-REJECT", 0],

  // Top-level constants: inlined at every use site like the literal they
  // replace; every scalar literal kind; module constants via import;
  // computed initializers refused (E0209); never an ABI export.
  ["const/scalar-kinds", 'const N: i32 = 42;\nconst NEG: i32 = -7;\nconst PI: f64 = 3.141592653589793;\nconst FLAG: bool = true;\nconst WORD: string = "word";\nfn hit(c: bool) -> i32 {\n  if c { 1 } else { 0 }\n}\nfn main() -> i32 {\n  return N + NEG + hit(PI > 3.1) + hit(FLAG) + hit(WORD == "word");\n}\n', "", 38],
  ["const/inline-at-every-use", 'const K: i32 = 5;\nfn add(v: i32) -> i32 {\n  v + K\n}\nfn main() -> i32 {\n  let f = fn(x: i32) -> i32 { x * K };\n  return add(K) + f(K);\n}\n', "", 35],
  ["const/computed-init-reject", 'fn one() -> i32 { 1 }\nconst X: i32 = one();\nfn main() -> i32 { 0 }\n', "COMPILE-REJECT", 0],
  ["const/fn-name-collision-reject", 'const X: i32 = 1;\nfn X() -> i32 { 0 }\nfn main() -> i32 { 0 }\n', "COMPILE-REJECT", 0],
  ["const/not-callable-reject", 'const SCALE: i32 = 3;\nfn main() -> i32 { SCALE() }\n', "COMPILE-REJECT", 0],
  ["const/annotation-mismatch-reject", 'const X: i32 = 1.5;\nfn main() -> i32 { 0 }\n', "COMPILE-REJECT", 0],
  ["const/module-import", 'MODCONST import "lib";\n\nfn main() -> i32 {\n  lib.scale(lib.SCALE)\n}\n', "", 9],

  // Enum-payload arms with early returns exercise the same carrier default.
  ["match/enum-early-return-i64", 'enum Opt {\n  Some(i64),\n  None\n}\nfn unwrap(o: Opt) -> i64 {\n  match o {\n    Opt.Some(v) => {\n      return v;\n    }\n    Opt.None => {\n      return -1;\n    }\n  }\n}\nfn main() -> i64 {\n  return unwrap(Opt.Some(41)) + 1;\n}\n', "", 42n],

  // String character access: iteration, char-indexed lookup, char vs byte
  // counts, the snapshot law, and Bytes keys hashing/comparing by content.
  ["string/for-accents", 'fn main() -> i32 {\n  let mut n = 0;\n  for c in "héllo" {\n    n += c as i32 / 100;\n  }\n  return n;\n}\n', "", 6],
  ["string/char-at-none", 'fn main() -> i32 {\n  let s = "héllo";\n  match s.charAt(1) {\n    Some(c) => {\n      return c as i32;\n    }\n    None => {\n      return 0;\n    }\n  }\n}\n', "", 233],
  ["string/char-at-out-of-range", 'fn main() -> i32 {\n  let s = "hé";\n  match s.charAt(2) {\n    Some(_) => {\n      return 1;\n    }\n    None => {\n      return 2;\n    }\n  }\n}\n', "", 2],
  ["string/chars-count-vs-len", 'fn main() -> i32 {\n  let s = "😀😀";\n  return s.charsCount() * 100 + s.len();\n}\n', "", 208],
  ["string/chars-snapshot", 'fn main() -> i32 {\n  let cs = "aé😀".chars();\n  return cs.len() * 10 + cs.get(1) as i32 / 100;\n}\n', "", 32],
  // The string header's ASCII flag (bit 31 of the capacity word) must tell
  // the truth at every construction site: charAt(i) answers the same
  // character the chars() snapshot yields at i for every index, charsCount
  // answers the enumeration count, and out-of-range or negative indexes stay
  // None. A flag wrongly set on non-ASCII bytes breaks charAt's index math
  // and turns these arms red; a flag left clear only costs the walk.
  // Sites: literals (ASCII, mixed script, astral, combining marks), the
  // concat fold, the in-place += growth in both flag directions,
  // interpolation pieces, and the empty string.
  ["string/ascii-law-sites", `fn probe(s: string) -> i32 {
  let copy = s;
  let cs = copy.chars();
  let n = cs.len();
  let mut i = 0;
  while i < n {
    match s.charAt(i) {
      Some(c) => {
        if c != cs.get(i) {
          return -1;
        }
      }
      None => {
        return -1;
      }
    }
    i += 1;
  }
  match s.charAt(n) {
    Some(_) => {
      return -1;
    }
    None => {}
  }
  match s.charAt(-1) {
    Some(_) => {
      return -1;
    }
    None => {}
  }
  return n;
}
fn main() -> i32 {
  if probe("plain ascii text") != 16 { return 1; }
  if probe("héllo wörld") != 11 { return 2; }
  if probe("😀😀 x") != 4 { return 3; }
  if probe("e\\u0301d") != 3 { return 4; }
  if probe("aé😀b mix") != 8 { return 5; }
  if probe("plain" + "héllo") != 10 { return 6; }
  if probe("héllo" + "😀" + "ok") != 8 { return 7; }
  let mut s = "s";
  s += "é";
  s += "t";
  s += "😀";
  s += "!";
  if probe(s) != 5 { return 8; }
  let mut t = "q";
  t += "w";
  t += "e";
  if probe(t) != 3 { return 9; }
  // In-place growth with a flag FLIP: the doubling fresh-alloc of "abcdef"
  // (6 bytes in a capacity-8 object) leaves spare capacity, so the last
  // append lands IN PLACE on a heap string whose flag is set — the flag
  // rewrite under the copy is what clears it. A stale flag would make
  // charAt read é's bytes (0xc3 0xa9) instead of the character here.
  let mut v = "ab";
  v += "cd";
  v += "ef";
  v += "é";
  if probe(v) != 7 { return 13; }
  if probe("\${'x'}=\${3}\${'😀'}") != 4 { return 10; }
  let lit = "héllo";
  if probe("\${lit} n=\${12} c=\${'É'}") != 14 { return 11; }
  if probe("") != 0 { return 12; }
  return 0;
}
`, "", 0],
  // The from_bytes decoder's flag: strict answers Some only on clean input
  // (ASCII bytes set the flag, any byte >= 0x80 leaves it clear), and lossy
  // builds the replaced string with the flag clear — one U+FFFD per maximal
  // ill-formed subsequence counts as two characters here.
  ["string/ascii-law-from-bytes", `fn probe(s: string) -> i32 {
  let copy = s;
  let cs = copy.chars();
  let n = cs.len();
  let mut i = 0;
  while i < n {
    match s.charAt(i) {
      Some(c) => {
        if c != cs.get(i) {
          return -1;
        }
      }
      None => {
        return -1;
      }
    }
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let mut g = Bytes.new();
  g.push(104);
  g.push(105);
  g.push(33);
  let a = match string.fromBytes(g) {
    Some(s) => probe(s),
    None => -2,
  };
  if a != 3 {
    return 1;
  }
  let mut e = Bytes.new();
  e.push(0xc3);
  e.push(0xa9);
  let b = match string.fromBytes(e) {
    Some(s) => probe(s),
    None => -2,
  };
  if b != 1 {
    return 2;
  }
  let mut bad = Bytes.new();
  bad.push(0xc0);
  bad.push(0x80);
  let c = probe(string.fromBytesLossy(bad));
  if c != 2 {
    return 3;
  }
  return 0;
}
`, "", 0],
  // readLine builds its lines through rho_alloc_string (and rho_str_concat
  // across a queue spill), so every line it serves must satisfy the same
  // flag law — short mixed script, a long ASCII line that forces the spill,
  // and a long non-ASCII line whose spill must leave the flag clear.
  // (STDIN marker: the runner feeds the bytes below through fd_read.)
  ["string/ascii-law-read-line", `fn probe(s: string) -> i32 {
  let copy = s;
  let cs = copy.chars();
  let n = cs.len();
  let mut i = 0;
  while i < n {
    match s.charAt(i) {
      Some(c) => {
        if c != cs.get(i) {
          return -1;
        }
      }
      None => {
        return -1;
      }
    }
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let a = match readLine() { Some(s) => s, None => "" };
  let n1 = probe(a);
  let b = match readLine() { Some(s) => s, None => "" };
  let n2 = probe(b);
  let c = match readLine() { Some(s) => s, None => "" };
  let n3 = probe(c);
  return n1 * 1000000 + n2 * 100 + n3;
}
`, "STDIN", { feed: "héllo ☃\n" + "a".repeat(1100) + "\n" + "é".repeat(600) + "\n", want: 7110600 }],
  // Unicode escapes: \uXXXX (exactly four hex digits) and \u{...} (one to six)
  // decode to the same scalars as the written characters; the brace form
  // reaches astral code points, and char literals take both forms.
  ["escape/u-four-digit", 'fn main() -> i32 {\n  let s = "\\u00e9\\u00C9";\n  if s != "éÉ" {\n    return 1;\n  }\n  return s.len() * 10 + s.charsCount();\n}\n', "", 42],
  ["escape/u-brace-astral", 'fn main() -> i32 {\n  let s = "\\u{1F600}";\n  if s.len() != 4 || s.charsCount() != 1 {\n    return 1;\n  }\n  if s != "😀" {\n    return 2;\n  }\n  return 7;\n}\n', "", 7],
  ["escape/u-char-literal", 'fn main() -> i32 {\n  let c = \'\\u{2949}\';\n  let d = \'\\u2949\';\n  if c != d {\n    return 1;\n  }\n  return c as i32 / 10569;\n}\n', "", 1],
  ["escape/u-interp", 'fn main() -> i32 {\n  let s = "\\u{41}${1 + 1}\\u0042";\n  if s == "A2B" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // string <-> bytes: strict from_bytes is None on any ill-formed byte
  // (overlong C0 80, surrogate ED A0 80, above U+10FFFF F4 90 80 80,
  // truncated E2 82 at the end) and Some on clean text; lossy replaces with
  // one U+FFFD per MAXIMAL ill-formed subsequence (C0 80 -> two, ED A0 80 ->
  // three, truncated F0 9F 98 at end -> one); intoBytes moves the bytes and
  // the strict form round-trips them.
  ["str/from-bytes-strict", 'fn main() -> i32 {\n  let mut g = Bytes.new();\n  g.push(104);\n  g.push(105);\n  let mut bad = Bytes.new();\n  bad.push(0xc0);\n  bad.push(0x80);\n  let mut trunc = Bytes.new();\n  trunc.push(0xe2);\n  trunc.push(0x82);\n  let ok = match string.fromBytes(g) {\n    Some(s) => {\n      if s == "hi" {\n        1\n      } else {\n        0\n      }\n    }\n    None => 0,\n  };\n  let no1 = match string.fromBytes(bad) {\n    Some(_) => 1,\n    None => 0,\n  };\n  let no2 = match string.fromBytes(trunc) {\n    Some(_) => 1,\n    None => 0,\n  };\n  return ok * 100 + no1 * 10 + no2;\n}\n', "", 100],
  // The strict decoder's boundary law, each RFC 3629 edge through
  // string.fromBytes itself: the empty buffer is well-formed (Some of the
  // empty string), the maximal scalar U+10FFFF (F4 8F BF BF) is Some,
  // the spellings past it (F4 90 80 80, the F5..FF leads) are None, a bare
  // continuation byte is None, a truncated lead at the end is None, the
  // surrogate spellings (ED A0 80) are None and the overlong forms (C0 AF)
  // are None.
  ["str/from-bytes-boundaries", 'fn emptyLen() -> i32 {\n  let b = Bytes.new();\n  return match string.fromBytes(b) {\n    Some(s) => {\n      if s.len() == 0 {\n        1\n      } else {\n        0\n      }\n    }\n    None => 0,\n  };\n}\nfn maxScalar() -> i32 {\n  let mut b = Bytes.new();\n  b.push(0xf4);\n  b.push(0x8f);\n  b.push(0xbf);\n  b.push(0xbf);\n  return match string.fromBytes(b) {\n    Some(s) => {\n      if s.charsCount() == 1 {\n        1\n      } else {\n        0\n      }\n    }\n    None => 0,\n  };\n}\nfn refuse(bytes: Array[i32]) -> i32 {\n  let mut b = Bytes.new();\n  let mut i = 0;\n  while i < bytes.len() {\n    b.push(bytes[i]);\n    i += 1;\n  }\n  return match string.fromBytes(b) {\n    Some(_) => 0,\n    None => 1,\n  };\n}\nfn main() -> i32 {\n  let okEmpty = emptyLen();\n  let okMax = maxScalar();\n  let noPast = refuse([0xf4, 0x90, 0x80, 0x80]);\n  let noF5 = refuse([0xf5, 0x80, 0x80, 0x80]);\n  let noBare = refuse([0x80]);\n  let noTrunc = refuse([0xc2]);\n  let noSurr = refuse([0xed, 0xa0, 0x80]);\n  let noOver = refuse([0xc0, 0xaf]);\n  return okEmpty * 10000000 + okMax * 1000000 + noPast * 100000 + noF5 * 10000 + noBare * 1000 + noTrunc * 100 + noSurr * 10 + noOver;\n}\n', "", 11111111],
  ["str/from-bytes-lossy", 'fn main() -> i32 {\n  let mut c080 = Bytes.new();\n  c080.push(0xc0);\n  c080.push(0x80);\n  let mut eda080 = Bytes.new();\n  eda080.push(0xed);\n  eda080.push(0xa0);\n  eda080.push(0x80);\n  let mut trunc = Bytes.new();\n  trunc.push(0xf0);\n  trunc.push(0x9f);\n  trunc.push(0x98);\n  let a = string.fromBytesLossy(c080).len();\n  let b = string.fromBytesLossy(eda080).len();\n  let c = string.fromBytesLossy(trunc).len();\n  return a * 100 + b * 10 + c;\n}\n', "", 693],
  ["str/into-bytes-roundtrip", 'fn main() -> i32 {\n  let s = "héllo 😀";\n  let b = s.intoBytes();\n  if b.len() != 11 {\n    return 1;\n  }\n  match string.fromBytes(b) {\n    Some(t) => {\n      if t == s {\n        return 7;\n      }\n      return 2;\n    }\n    None => {\n      return 3;\n    }\n  }\n}\n', "", 7],
  ["bytes/map-key-content-eq", 'fn main() -> i32 {\n  let mut m: Map[Bytes, i32] = Map.new();\n  let mut k1 = Bytes.new();\n  k1.push(104);\n  let mut k2 = Bytes.new();\n  k2.push(104);\n  m.set(k1, 5);\n  m.set(k2, 7);\n  let mut probe = Bytes.new();\n  probe.push(104);\n  match m.get(probe) {\n    Some(v) => {\n      return m.len() * 10 + v;\n    }\n    None => {\n      return 0;\n    }\n  }\n}\n', "", 17],
  // Bytes index write: `b[i] = v` overwrites one byte in place (the store
  // keeps the value's low eight bits, push's law), the 0/255 edges read back
  // exactly, and the buffer ends leak-free.
  ["bytes/index-write-edges", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(0);\n  b.push(255);\n  b[0] = 255;\n  b[1] = 0;\n  b.set(0, 0);\n  b.set(1, 255);\n  return b[0] + b[1];\n}\n', "", 255],
  // The compound form reads the byte as i32, applies the operator and stores
  // the low eight bits: 250 + 8 wraps to 2 inside a loop (the shape the hoist
  // guards), and the loop ends at zero live objects.
  ["bytes/index-compound-loop", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(250);\n  b.push(10);\n  let mut i = 0;\n  while i < 2 {\n    b[i] += 8;\n    i += 1;\n  }\n  return b[0] * 100 + b[1];\n}\n', "", 218],

  // ---- closures & function values ----
  // Method value: `h.op` is a closure over a by-value copy of the receiver.
  ["mval/struct-receiver", 'struct Counter {\n  n: i32\n}\nimpl Counter {\n  fn bump(self) -> i32 {\n    return self.n + 1;\n  }\n}\nfn main() -> i32 {\n  let c = Counter {\n    n: 41\n  };\n  let f = c.bump;\n  return f() + f();\n}\n', "", 84],
  // Mutable capture: the closure and the enclosing function share one cell.
  ["mutcap/increment", 'fn main() -> i32 {\n  let mut x = 0;\n  let inc = fn() -> unit {\n    x += 1;\n  };\n  inc();\n  inc();\n  x = 40;\n  return x;\n}\n', "", 40],
  // Two closures over one cell: writes through either are visible to both.
  ["mutcap/two-closures", 'fn main() -> i32 {\n  let mut x = 0;\n  let inc = fn() -> unit {\n    x += 2;\n  };\n  let get = fn() -> i32 {\n    return x;\n  };\n  inc();\n  inc();\n  let seen = get();\n  x = 41;\n  return seen + get();\n}\n', "", 45],
  // A loop declaration allocates a fresh cell per iteration.
  ["mutcap/loop-cells", 'fn main() -> i32 {\n  let mut fns: Array[() -> i32] = Array.new();\n  for i in 0..3 {\n    let mut x = i * 10;\n    fns.push(fn() -> i32 {\n      x += 1;\n      return x;\n    });\n  }\n  return fns.get(0)() + fns.get(1)() + fns.get(2)() + fns.get(1)();\n}\n', "", 45],
  // The cell outlives its function inside the closure env; freed with the last env (no leak).
  ["mutcap/escape-no-leak", 'fn makeCounter() -> () -> i32 {\n  let mut n = 0;\n  return fn() -> i32 {\n    n += 1;\n    return n;\n  };\n}\nfn main() -> i32 {\n  let mut fns: Array[() -> i32] = Array.new();\n  fns.push(makeCounter());\n  fns.push(makeCounter());\n  let a = fns.get(0)();\n  let b = fns.get(0)();\n  let c = fns.get(1)();\n  return a * 100 + b * 10 + c;\n}\n', "", 121],
  ["closure/basic", 'fn main() -> i32 {\n  let f = fn(x: i32) -> i32 {\n    return x * 2;\n  };\n  return f(21);\n}\n', "", 42],
  ["closure/capture-value", 'fn main() -> i32 {\n  let n = 10;\n  let f = fn(x: i32) -> i32 {\n    return x + n;\n  };\n  return f(5);\n}\n', "", 15],
  ["closure/capture-heap-no-leak", 'fn main() -> i32 {\n  let s = "abc";\n  let f = fn() -> i32 {\n    return s.len();\n  };\n  return f();\n}\n', "", 3],
  ["closure/fn-type-field", 'struct Hold {\n  op: (i32) -> i32\n}\nfn main() -> i32 {\n  let h = Hold {\n    op: fn(x: i32) -> i32 {\n      return x + 1;\n    }\n  };\n  return h.op(41);\n}\n', "", 42],
  ["closure/fn-value", 'fn twice(x: i32) -> i32 {\n  return x * 2;\n}\nfn apply(f: (i32) -> i32, v: i32) -> i32 {\n  return f(v);\n}\nfn main() -> i32 {\n  return apply(twice, 8);\n}\n', "", 16],
  ["closure/array-of-fn", 'fn main() -> i32 {\n  let mut a: Array[(i32) -> i32] = Array.new();\n  a.push(fn(x: i32) -> i32 {\n    return x + 1;\n  });\n  a.push(fn(x: i32) -> i32 {\n    return x * 3;\n  });\n  return a.get(0)(1) + a.get(1)(2);\n}\n', "", 8],

  // ---- generics ----
  ["generic/struct", 'struct Pair[T] {\n  a: T,\n  b: T\n}\nfn main() -> i32 {\n  let p: Pair[i32] = Pair {\n    a: 1,\n    b: 2\n  };\n  return p.a + p.b;\n}\n', "", 3],
  ["generic/struct-heap-no-leak", 'struct Pair[T] {\n  a: T,\n  b: T\n}\nfn main() -> i32 {\n  let p: Pair[string] = Pair {\n    a: "xx",\n    b: "yyy"\n  };\n  return p.a.len() + p.b.len();\n}\n', "", 5],
  ["generic/fn-infer", 'fn id[T](x: T) -> T {\n  return x;\n}\nfn main() -> i32 {\n  return id(5);\n}\n', "", 5],
  ["generic/enum-tree", 'enum Tree[T] {\n  Leaf(T),\n  Node(Tree[T], T)\n}\nfn depth[T](t: Tree[T]) -> i32 {\n  match t {\n    Tree.Leaf(_) => {\n      return 1;\n    }\n    Tree.Node(left, _) => {\n      return 1 + depth(left);\n    }\n  }\n}\nfn main() -> i32 {\n  let t: Tree[i32] = Tree.Node(Tree.Leaf(1), 2);\n  return depth(t);\n}\n', "", 2],
  ["generic/recursive-heap-no-leak", 'enum Tree[T] {\n  Leaf(T),\n  Node(Tree[T], T)\n}\nfn main() -> i32 {\n  let t: Tree[string] = Tree.Node(Tree.Leaf("a"), "b");\n  match t {\n    Tree.Node(l, s) => {\n      return l_depth(l) + s.len();\n    }\n    Tree.Leaf(_) => {\n      return 0;\n    }\n  }\n}\nfn l_depth[T](t: Tree[T]) -> i32 {\n  return 1;\n}\n', "", 2],
  // Explicit type arguments at call sites: the typed generic call pins its
  // parameter, the zero-sample constructor (no argument carries T) runs only
  // through the list, and the typed constructor sugar and variant constructor
  // resolve nominally. Every probe's run ends leak-free by the runner's law.
  ["generic/typed-call-args", 'fn id[T](x: T) -> T {\n  return x;\n}\nfn main() -> i32 {\n  return id[i32](5);\n}\n', "", 5],
  ["generic/typed-args-zero-sample", 'struct Stack[T] {\n  items: Array[T],\n}\nfn newStack[T]() -> Stack[T] {\n  return Stack { items: Array.new() };\n}\nfn main() -> i32 {\n  let mut s = newStack[i64]();\n  s.items.push(3i64);\n  let mut m = Map.new[string, i32]();\n  m.set("a", s.items.len());\n  let e = Result.Err[i32, string]("bad");\n  let mut total = 0;\n  match e {\n    Ok(v) => {\n      total += v;\n    }\n    Err(msg) => {\n      total += msg.len();\n    }\n  }\n  match m.get("a") {\n    Some(v) => {\n      total += v;\n    }\n    None => {\n      total += 1;\n    }\n  }\n  return total + s.items.get(0) as i32;\n}\n', "", 7],


  // ---- synthesized Eq and Cmp ----
  // The structural walks: `==`/`!=` member-wise, the ordering operators
  // lexicographic in declaration order, enums by tag then payload —
  // synthesized on demand exactly as a Show printer is, a user impl
  // overriding the walk. The map key law and `==` agree (one member walk),
  // and `derive` is a reserved word with the pin named in the refusal.
  ["eqcmp/struct-memberwise", 'struct P { x: i32, tag: string }\nfn main() -> i32 {\n  let mut hits = 0;\n  let a = P { x: 1, tag: "a" };\n  let b = P { x: 1, tag: "a" };\n  let c = P { x: 1, tag: "b" };\n  if a == b { hits += 1; }\n  if a != c { hits += 1; }\n  return hits;\n}\n', "", 2],
  ["eqcmp/enum-tag-then-payload", 'enum V { A(i32), B(i64) }\nfn main() -> i32 {\n  let mut hits = 0;\n  if V.A(1) == V.A(1) { hits += 1; }\n  if V.A(1) != V.B(1) { hits += 1; }\n  if V.B(100) > V.A(999) { hits += 1; }\n  if V.A(1) < V.A(2) { hits += 1; }\n  return hits;\n}\n', "", 4],
  ["eqcmp/tuple-order", 'fn main() -> i32 {\n  let a = (1, 2);\n  let b = (1, 3);\n  let c = (1, 2);\n  let mut hits = 0;\n  if a < b { hits += 1; }\n  if (a < c) == false { hits += 1; }\n  if a == c { hits += 1; }\n  return hits;\n}\n', "", 3],
  ["eqcmp/option-result", 'fn main() -> i32 {\n  let mut hits = 0;\n  if Some(5) == Some(5) { hits += 1; }\n  if Some(1) < Some(2) { hits += 1; }\n  let ok = Ok(1);\n  let err = Err(9);\n  if ok < err { hits += 1; }\n  return hits;\n}\n', "", 3],
  ["eqcmp/value-struct-inline-enum", 'value struct Vec2i { a: i32, b: i32 }\nenum Mode { On, Off(i32) }\nfn main() -> i32 {\n  let mut hits = 0;\n  let v1 = Vec2i { a: 1, b: 2 };\n  let v2 = Vec2i { a: 1, b: 2 };\n  let v3 = Vec2i { a: 1, b: 3 };\n  if v1 == v2 { hits += 1; }\n  if v1 < v3 { hits += 1; }\n  if Mode.On < Mode.Off(0) { hits += 1; }\n  return hits;\n}\n', "", 3],
  ["eqcmp/user-impl-overrides", 'struct P { x: i32 }\nimpl Eq for P {\n  fn eq(self, other: P) -> bool { self.x % 2 == other.x % 2 }\n}\nfn main() -> i32 {\n  let a = P { x: 1 };\n  let b = P { x: 3 };\n  let c = P { x: 2 };\n  if a == b && a != c { return 1; }\n  return 0;\n}\n', "", 1],
  ["eqcmp/map-key-agrees", 'struct Key { a: i32, b: string }\nfn main() -> i32 {\n  let mut m: Map[Key, i32] = Map.new();\n  m.set(Key { a: 1, b: "x" }, 42);\n  let probe = Key { a: 1, b: "x" };\n  let twin = Key { a: 1, b: "x" };\n  if probe == twin && m.has(probe) {\n    return m.get(probe).unwrapOr(0);\n  }\n  return 0;\n}\n', "", 42],
  ["eqcmp/generic-instance", 'struct Pair[T, U] { first: T, second: U }\nfn main() -> i32 {\n  let g1 = Pair[i32, string] { first: 1, second: "a" };\n  let g2 = Pair[i32, string] { first: 1, second: "a" };\n  if g1 == g2 { return 1; }\n  return 0;\n}\n', "", 1],
  ["eqcmp/member-refusal-names-field", 'struct Bad { m: Map[i32, i32], n: i32 }\nfn main() -> i32 {\n  let a = Bad { m: Map.new(), n: 1 };\n  let b = Bad { m: Map.new(), n: 1 };\n  if a == b { return 1; }\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["eqcmp/derive-reserved-reject", 'fn main() -> i32 {\n  let derive = 1;\n  return 0;\n}\n', "COMPILE-REJECT", 0],
];

