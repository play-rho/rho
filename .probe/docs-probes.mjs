// Docs-accuracy probes: every checkable doc claim, verified through the REAL
// compiler pipeline (compile + run + leak check). Scratch harness for the
// docs sweep; claim list mirrors README/spec/CHANGELOG wording.
import { compile, compileProject, checkProject, instantiateRho, formatResult } from "../packages/compiler/dist/src/index.js";

let ok = 0, fail = 0;
const fails = [];
function pass(name) { ok++; console.log("OK   " + name); }
function bad(name, detail) { fail++; fails.push(name); console.log("FAIL " + name + " — " + detail); }

async function runSrc(name, src, wantOut, wantRet, wantLive = 0) {
  const c = compile(src);
  if (!c.ok) { bad(name, "compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?")); return; }
  try {
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    const ret = inst.exports.main();
    const live = inst.exports.__rho_live_objects();
    const retOk = typeof wantRet === "bigint" || typeof ret === "bigint" ? BigInt(ret) === BigInt(wantRet) : ret === wantRet;
    if (!retOk) bad(name, "main()=" + ret + ", want " + wantRet);
    else if (wantOut !== null && out !== wantOut) bad(name, "out=" + JSON.stringify(out) + ", want " + JSON.stringify(wantOut));
    else if (live !== wantLive) bad(name, "live=" + live + ", want " + wantLive);
    else pass(name);
  } catch (e) { bad(name, "runtime: " + String(e).slice(0, 120)); }
}

function rejects(name, src, wantSubstr) {
  const c = compile(src);
  if (c.ok) { bad(name, "compiled, expected rejection"); return; }
  const msg = c.diagnostics.map((d) => d.message).join(" | ");
  if (wantSubstr && !msg.includes(wantSubstr)) bad(name, "message " + JSON.stringify(msg.slice(0, 120)) + " lacks " + JSON.stringify(wantSubstr));
  else pass(name + "  [msg: " + (msg.split("\n")[0] || "").slice(0, 70) + "]");
}

// ---------- casts ----------
await runSrc("cast/unary-minus-binds-looser (-1e21 as i32 = -2147483647)",
  'fn main() -> i32 { println(-1e21 as i32); 0 }\n', "-2147483647\n", 0);
await runSrc("cast/f64->f32 demote keeps f32 precision",
  'fn main() -> i32 {\n  let d: f64 = 0.1;\n  let f = d as f32;\n  println(f);\n  if (f as f64) == d { return 1; }\n  return 0;\n}\n', "0.1\n", 0);
await runSrc("cast/f32->f64 promote exact",
  'fn main() -> i32 { let f: f32 = 2.5; if (f as f64) == 2.5 { return 7; } return 0; }\n', "", 7);
await runSrc("cast/char->i32 scalar value ('\\u00ff' = 255)",
  "fn main() -> i32 { let c = '\\u{ff}'; return c as i32; }\n", "", 255);
await runSrc("cast/char->byte low 8 bits ('\\u{3bb}' -> 187)",
  "fn main() -> i32 { let c = '\\u{3bb}'; return (c as byte) as i32; }\n", "", 187);
await runSrc("cast/i64->byte low 8 bits",
  'fn main() -> i64 { let x: i64 = 300; return ((x as byte) as i64); }\n', "", 44n);
await rejects("cast/reject i32->char", 'fn main() -> i32 { let c = 65 as char; return 0; }\n');
await rejects("cast/reject i64->char", 'fn main() -> i32 { let c = 65i64 as char; return 0; }\n');
await rejects("cast/reject f64->char", 'fn main() -> i32 { let c = 1.0 as char; return 0; }\n');
await rejects("cast/reject f32->char", 'fn main() -> i32 { let c: f32 = 1.0; let d = c as char; return 0; }\n');
await rejects("cast/reject byte->f32", 'fn main() -> i32 { let b: byte = 1; let f = b as f32; return 0; }\n');
await rejects("cast/reject byte->f64", 'fn main() -> i32 { let b: byte = 1; let f = b as f64; return 0; }\n');
await rejects("cast/reject char->i64", 'fn main() -> i64 { let c = \'a\'; return c as i64; }\n');
await rejects("cast/reject char->f32", 'fn main() -> i32 { let c = \'a\'; let f = c as f32; return 0; }\n');
await rejects("cast/reject char->f64", 'fn main() -> i32 { let c = \'a\'; let f = c as f64; return 0; }\n');
await rejects("cast/reject char->byte-of-i64? no, char->bool", 'fn main() -> i32 { let c = \'a\'; let b = c as bool; return 0; }\n');
await rejects("cast/reject bool->i32", 'fn main() -> i32 { let b = true; return b as i32; }\n');
await rejects("cast/reject string->i32", 'fn main() -> i32 { let s = "x"; return s as i32; }\n');
await rejects("cast/reject fn type->i32", 'fn main() -> i32 { let f = fn(x: i32) -> i32 { x }; return f as i32; }\n');

// ---------- byte law ----------
await runSrc("byte/0-1=255", 'fn main() -> i32 { let b: byte = 0; b -= 1; return b as i32; }\n', "", 255);
await runSrc("byte/shift-in-zeros ((0-1) >> 3 = 31)",
  'fn main() -> i32 { let b: byte = 0; b -= 1; let c = b >> 3; return c as i32; }\n', "", 31);
await runSrc("byte/0byte literal lexes", 'fn main() -> i32 { let b = 0byte; return b as i32; }\n', "", 0);

// ---------- literals / hex ----------
await runSrc("lit/0xffbeef stays hex (16759279)", 'fn main() -> i32 { return 0xffbeef; }\n', "", 16759279);
await runSrc("lit/0xFFb8 stays hex (65464)", 'fn main() -> i32 { return 0xFFb8; }\n', "", 65464);
await runSrc("lit/0xFFb stays hex (65467)", 'fn main() -> i32 { return 0xFFb; }\n', "", 65467);
await rejects("lit/9223372036854775808i64 rejected", 'fn main() -> i64 { return 9223372036854775808i64; }\n');
await runSrc("lit/i64 min via -9223372036854775807i64 - 1",
  'fn main() -> i64 { let m = -9223372036854775807i64 - 1; return m; }\n', "", -9223372036854775808n);
await rejects("lit/256byte rejected", 'fn main() -> i32 { let b: byte = 256byte; return 0; }\n');

// ---------- operators ----------
await runSrc("op/div-trunc (-7/2=-3, -7%2=-1, 7/-2=-3, 7%-2=1)",
  'fn main() -> i64 { let a = -7 / 2; let b = -7 % 2; let c = 7 / -2; let d = 7 % -2; return a * 1000 + b * 100 + c * 10 + d; }\n',
  "", -2929n);
await runSrc("op/shift-count-may-be-i64", 'fn main() -> i64 { let c: i64 = 2; return 1i64 << c; }\n', "", 4n);
await runSrc("op/shift-literal-count-stays-i32-next-to-i64", 'fn main() -> i64 { return 1i64 << 2; }\n', "", 4n);
await runSrc("op/shift-count-byte", 'fn main() -> i32 { let b: byte = 2; return 1 << b; }\n', "", 4);
await rejects("op/shift-count-float rejected", 'fn main() -> i32 { return 1 << 2.0; }\n');
await rejects("op/eq-unit rejected", 'fn main() -> i32 { let u = (); if u == u { return 1; } return 0; }\n');
await rejects("op/eq-fn rejected", 'fn main() -> i32 { let f = fn() -> i32 { 1 }; if f == f { return 1; } return 0; }\n');
await rejects("op/eq-struct rejected", 'struct P { x: i32 }\nfn main() -> i32 { let a = P { x: 1 }; if a == a { return 1; } return 0; }\n');
await rejects("op/eq-enum rejected", 'enum E { A, B }\nfn main() -> i32 { let e = E::A; if e == e { return 1; } return 0; }\n');
await rejects("op/eq-option rejected", 'fn main() -> i32 { let a: Option[i32] = None; if a == a { return 1; } return 0; }\n');
await rejects("op/eq-array rejected", 'fn main() -> i32 { let a: Array[i32] = array_new(); if a == a { return 1; } return 0; }\n');
await rejects("op/lt-string rejected", 'fn main() -> i32 { if "a" < "b" { return 1; } return 0; }\n');
await rejects("op/lt-bool rejected", 'fn main() -> i32 { if true < false { return 1; } return 0; }\n');
await runSrc("op/lt-char ok", "fn main() -> i32 { if 'a' < 'b' { return 1; } return 0; }\n", "", 1);
await rejects("op/string-plus-int rejected pointing at interpolation", 'fn main() -> i32 { let s = "a" + 1; return 0; }\n', "interpolat");

// short-circuit
await runSrc("op/&&-short-circuits", 'fn boom() -> i32 { return 1 / 0; }\nfn main() -> i32 { if false && boom() / 1 == 0 { return 2; } return 5; }\n', "", 5);
await runSrc("op/||-short-circuits", 'fn boom() -> i32 { return 1 / 0; }\nfn main() -> i32 { if true || boom() / 1 == 0 { return 3; } return 5; }\n', "", 3);

// ---------- strings ----------
await runSrc("str/escape-set lengths",
  'fn main() -> i32 {\n  let a = "\\n"; let b = "\\t"; let c = "\\r"; let d = "\\\\"; let e = "\\""; let f = "\\0"; let g = "\\x41";\n  return a.len() + b.len() * 10 + c.len() * 100 + (d.len() + e.len() + f.len() + g.len()) * 1000;\n}\n', "", 4);
await runSrc("str/\\x41 == A", 'fn main() -> i32 { if "\\x41" == "A" { return 1; } return 0; }\n', "", 1);
await runSrc("str/\\xFF len 2 and == ÿ",
  'fn main() -> i32 {\n  let s = "\\xFF";\n  if s.len() == 2 && s == "ÿ" { return 1; }\n  return 0;\n}\n', "", 1);
await runSrc("char/escape-set", "fn main() -> i32 { let a = '\\0'; let b = '\\x41'; let c = '\\''; let d = '\\\\'; let e = '\\n'; return (a == '\\0' as char) as i32 + (b == 'A') as i32 * 10; }\n", "", 11);
await rejects("char/'\\q' unknown escape sequence", "fn main() -> i32 { let c = '\\q'; return 0; }\n", "unknown escape sequence");
await rejects("char/'\\xZZ' invalid hex escape", "fn main() -> i32 { let c = '\\xZZ'; return 0; }\n", "invalid hex escape sequence in character literal");
await rejects("str/'\\q' unknown escape sequence", 'fn main() -> i32 { let s = "\\q"; return 0; }\n', "unknown escape sequence");
await rejects("str/'\\xZZ' invalid hex escape", 'fn main() -> i32 { let s = "\\xZZ"; return 0; }\n', "invalid hex escape");

await runSrc("print/1e21 spells 22 digits", 'fn main() -> i32 { println(1e21); return 0; }\n', "1000000000000000000000\n", 0);
await runSrc("print/-0.0 prints -0", 'fn main() -> i32 { let z = -0.0; println(z); return 0; }\n', "-0\n", 0);
await runSrc("print/char prints itself", "fn main() -> i32 { println('A'); return 0; }\n", "A\n", 0);
await runSrc("print/byte prints decimal", 'fn main() -> i32 { println(200byte); return 0; }\n', "200\n", 0);
await runSrc("print/true prints true", 'fn main() -> i32 { println(true); return 0; }\n', "true\n", 0);
await runSrc("interp/byte interpolates", 'fn main() -> i32 { let b: byte = 200; println("${b}"); return 0; }\n', "200\n", 0);
await runSrc("interp/braces-inside-string-literal-never-count",
  'fn main() -> i32 { let s = "${ "}!" }"; if s == "}!" { return 1; } return 0; }\n', "", 1);
await runSrc("interp/braces-inside-comment-never-count",
  'fn main() -> i32 { let s = "${ /* } still comment */ 5 }"; if s == "5" { return 1; } return 0; }\n', "", 1);
await rejects("interp/array rejected", 'fn main() -> i32 { let a: Array[i32] = array_new(); let s = "${a}"; return 0; }\n');
await rejects("interp/struct rejected", 'struct P { x: i32 }\nfn main() -> i32 { let p = P { x: 1 }; let s = "${p}"; return 0; }\n');

// ---------- match ----------
await rejects("match/guard-only diagnostic mentions guarded arms",
  'fn f(n: i32) -> i32 {\n  match n {\n    x if x > 0 => 1,\n  }\n}\nfn main() -> i32 { return f(1); }\n', "guarded arms do not count toward exhaustiveness");
await rejects("match/unreachable-arm warning",
  'fn f(n: i32) -> i32 {\n  match n {\n    1 => 1,\n    _ => 0,\n    2 => 2,\n  }\n}\nfn main() -> i32 { return f(1); }\n', "unreachable match arm");
await rejects("match/`.. name` rest cannot bind",
  'struct P { x: i32, y: i32 }\nfn f(p: P) -> i32 {\n  match p {\n    P { x, .. rest } => x,\n  }\n}\nfn main() -> i32 { return 0; }\n', "rest");
await rejects("match/two rests rejected",
  'struct P { x: i32, y: i32, z: i32 }\nfn f(p: P) -> i32 {\n  match p {\n    P { .., x, .. } => x,\n  }\n}\nfn main() -> i32 { return 0; }\n');
await rejects("match/missing field without rest rejected",
  'struct P { x: i32, y: i32 }\nfn f(p: P) -> i32 {\n  match p {\n    P { x } => x,\n  }\n}\nfn main() -> i32 { return 0; }\n');
await runSrc("match/bare Point { .. } covers",
  'struct P { x: i32, y: string }\nfn f(p: P) -> i32 {\n  match p {\n    P { .. } => 7,\n  }\n}\nfn main() -> i32 { return f(P { x: 1, y: "s" }); }\n', "", 7);
await rejects("match/nested literal needs own-level catch-all",
  'enum O { V(i32), N }\nfn f(o: O) -> i32 {\n  match o {\n    O::V(9) => 1,\n  }\n}\nfn main() -> i32 { return 0; }\n');
await runSrc("match/or-pattern covers jointly (no wildcard needed)",
  'enum E { A, B }\nfn f(e: E) -> i32 {\n  match e {\n    E::A | E::B => 1,\n  }\n}\nfn main() -> i32 { return f(E::A) + f(E::B); }\n', "", 2);
await rejects("match/or-binding-mismatch rejected",
  'enum E { A(i32), B(string) }\nfn f(e: E) -> i32 {\n  match e {\n    E::A(x) | E::B(y) => 1,\n  }\n}\nfn main() -> i32 { return 0; }\n');
await rejects("match/range-over-string rejected",
  'fn f(s: string) -> i32 {\n  match s {\n    "a".."z" => 1,\n    _ => 0,\n  }\n}\nfn main() -> i32 { return 0; }\n');
await rejects("match/range-over-f64 rejected",
  'fn f(v: f64) -> i32 {\n  match v {\n    1.0..2.0 => 1,\n    _ => 0,\n  }\n}\nfn main() -> i32 { return 0; }\n');

// ---------- closures ----------
await runSrc("closure/array-capture-duplicated-both-usable",
  'fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  a.push(10);\n  let f = fn() -> i32 { return a.len(); };\n  a.push(20);\n  return f() * 10 + a.len();\n}\n', "", 13);
await rejects("closure/struct-capture-moves-original",
  'struct P { x: i32 }\nfn main() -> i32 {\n  let p = P { x: 1 };\n  let f = fn() -> i32 { return p.x; };\n  let q = p;\n  return 0;\n}\n');
await rejects("closure/write-to-captured-let rejected",
  'fn main() -> i32 {\n  let n = 5;\n  let f = fn() -> unit { n = 6; };\n  return 0;\n}\n');
await runSrc("mval/mutating-method-mutates-only-copy",
  'struct C { n: i32 }\nimpl C {\n  fn bump(mut self) -> i32 { self.n += 1; return self.n; }\n}\nfn main() -> i32 {\n  let c = C { n: 5 };\n  let f = c.bump;\n  let a = f();\n  return a * 10 + c.n;\n}\n', "", 65);
await rejects("mval/builtin-push-not-first-class",
  'fn main() -> i32 { let a: Array[i32] = array_new(); let f = a.push; return 0; }\n');
await rejects("mval/heap-receiver-moves-original",
  'struct P { x: i32 }\nimpl P {\n  fn get(self) -> i32 { return self.x; }\n}\nfn main() -> i32 {\n  let p = P { x: 1 };\n  let f = p.get;\n  let q = p;\n  return 0;\n}\n');

// ---------- generics ----------
await rejects("generic/uninferable-type-param rejected",
  'fn zero[T]() -> T {\n  return zero();\n}\nfn main() -> i32 { return 0; }\n');
await runSrc("generic/struct-literal-with-type-args",
  'struct Pair[T] { a: T, b: T }\nfn main() -> i32 {\n  let p = Pair[i32] { a: 1, b: 2 };\n  return p.a + p.b;\n}\n', "", 3);
await rejects("generic/enum-variant-constructor-cannot-infer",
  'enum Tree[T] { Leaf(T) }\nfn main() -> i32 {\n  let t = Tree::Leaf(3);\n  return 0;\n}\n');
await runSrc("generic/uncalled-generic-not-checked",
  'fn dead[T](x: T) -> T {\n  return totally_undefined_fn(x) + 1;\n}\nfn main() -> i32 { return 4; }\n', "", 4);
const depthSrc = 'fn inf[T](x: Option[T]) -> i32 {\n  return inf(Some(x));\n}\nfn main() -> i32 {\n  return inf(None);\n}\n';
{
  const c = compile(depthSrc);
  if (c.ok) bad("generic/depth-guard", "compiled, expected rejection");
  else {
    const msg = c.diagnostics.map((d) => d.message).join(" | ");
    if (/64/.test(msg)) pass("generic/depth-guard at 64  [msg: " + msg.split("\n")[0].slice(0, 90) + "]");
    else bad("generic/depth-guard", "no 64 in message: " + msg.slice(0, 150));
  }
}

// ---------- for loops ----------
await runSrc("for/bounds-evaluated-once",
  'fn side(c: Array[i32], v: i32) -> i32 {\n  c.push(v);\n  return v;\n}\nfn main() -> i32 {\n  let c: Array[i32] = array_new();\n  let mut n = 0;\n  for i in side(c, 0)..side(c, 3) {\n    n += 1;\n  }\n  return n * 100 + c.len();\n}\n', "", 305);
await runSrc("for/set-snapshotted-at-entry",
  'fn main() -> i32 {\n  let s: Set[i32] = set_new();\n  s.add(1);\n  s.add(2);\n  let mut n = 0;\n  for x in s {\n    n += 1;\n    s.add(x + 10);\n  }\n  return n * 10 + s.len();\n}\n', "", 24);
await runSrc("for/bytes-count-read-once",
  'fn main() -> i32 {\n  let b = bytes_new();\n  b.push(1);\n  b.push(2);\n  let mut n = 0;\n  for v in b {\n    n += 1;\n    b.push(9);\n  }\n  return n;\n}\n', "", 2);
await runSrc("for/keys-snapshot",
  'fn main() -> i32 {\n  let m: Map[i32, i32] = map_new();\n  m.set(1, 1);\n  let ks = m.keys();\n  m.set(2, 2);\n  return ks.len() * 10 + m.keys().len();\n}\n', "", 12);
await rejects("for/loop-var-immutable",
  'fn main() -> i32 {\n  for x in 0..3 {\n    x = 5;\n  }\n  return 0;\n}\n');
await rejects("for/map-not-iterable",
  'fn main() -> i32 {\n  let m: Map[i32, i32] = map_new();\n  for kv in m {\n    return 1;\n  }\n  return 0;\n}\n');
await rejects("tuple/does-not-exist",
  'fn main() -> i32 {\n  let t = (1, 2);\n  return 0;\n}\n');
await rejects("overload/struct-plus rejected",
  'struct P { x: i32 }\nfn main() -> i32 {\n  let a = P { x: 1 };\n  let b = P { x: 2 };\n  let c = a + b;\n  return 0;\n}\n');

// ---------- main / programs ----------
await rejects("main/parameters rejected", 'fn main(a: i32) -> i32 { return a; }\n');
await rejects("main/string-return rejected", 'fn main() -> string { return "x"; }\n');
{
  const lib = 'pub fn helper() -> i32 { return 1; }\nfn hidden() -> i32 { return 2; }\n';
  const chk = checkProject(lib, { path: "lib.rho" });
  if (chk.ok) pass("main/library-without-main accepted by check");
  else bad("main/library-without-main accepted by check", chk.diagnostics[0] ? chk.diagnostics[0].message : "?");
  const c = compileProject(lib, { path: "lib.rho" });
  if (c.result.ok) pass("main/library-without-main accepted by build");
  else bad("main/library-without-main accepted by build", "failed");
}
// module defining main is a diagnostic
{
  const root = 'import "sub.rho";\nfn main() -> i32 { return sub::v(); }\n';
  const sub = 'fn main() -> i32 { return 1; }\nfn v() -> i32 { return 9; }\n';
  const files = new Map([["sub.rho", sub]]);
  const proj = checkProject(root, { path: "main.rho", resolve: (p) => files.get(p) ?? null });
  if (!proj.ok) pass("imports/module-defining-main is a diagnostic  [msg: " + (proj.diagnostics[0] ? proj.diagnostics[0].message : "").slice(0, 60) + "]");
  else bad("imports/module-defining-main is a diagnostic", "compiled");
}
// cycle naming the chain
{
  const a = 'import "b.rho";\nfn main() -> i32 { return 0; }\n';
  const b = 'import "a.rho";\nfn h() -> i32 { return 1; }\n';
  const files = new Map([["b.rho", b]]);
  const proj = checkProject(a, { path: "a.rho", resolve: (p) => files.get(p) ?? null });
  const msg = proj.diagnostics.map((d) => d.message).join("|");
  if (!proj.ok && msg.includes("circular import")) pass("imports/cycle names chain  [msg: " + msg.slice(0, 60) + "]");
  else bad("imports/cycle names chain", msg.slice(0, 100) || "compiled");
}
// two spellings, one module
{
  const sub = 'fn v() -> i32 { return 7; }\n';
  const root = 'import "sub.rho";\nimport "./sub.rho";\nfn main() -> i32 { return sub::v(); }\n';
  const files = new Map([["sub.rho", sub], ["./sub.rho", sub]]);
  const proj = checkProject(root, { path: "main.rho", resolve: (p, f) => (f === "main.rho" ? (files.get(p) ?? null) : null) });
  if (proj.ok) pass("imports/two spellings are one module");
  else bad("imports/two spellings are one module", proj.diagnostics[0] ? proj.diagnostics[0].message : "?");
}
// unqualified use of imported fn is a diagnostic
{
  const sub = 'fn v() -> i32 { return 7; }\n';
  const root = 'import "sub.rho";\nfn main() -> i32 { return v(); }\n';
  const files = new Map([["sub.rho", sub]]);
  const proj = checkProject(root, { path: "main.rho", resolve: (p) => files.get(p) ?? null });
  if (!proj.ok) pass("imports/unqualified use rejected");
  else bad("imports/unqualified use rejected", "compiled");
}
// no transitive re-export
{
  const math = 'fn add(a: i32, b: i32) -> i32 { return a + b; }\n';
  const vec = 'import "math.rho";\nfn len2(x: i32) -> i32 { return math::add(x, x); }\n';
  const root = 'import "vec.rho";\nfn main() -> i32 { return math::add(1, 2); }\n';
  const files = new Map([["math.rho", math], ["vec.rho", vec]]);
  const proj = checkProject(root, { path: "main.rho", resolve: (p, importingFile) => {
    if (importingFile === "main.rho") return files.get(p) ?? null;
    if (importingFile === "vec.rho" && p === "math.rho") return math;
    return null;
  }});
  if (!proj.ok) pass("imports/no transitive re-export");
  else bad("imports/no transitive re-export", "compiled");
}
// single-file compile (playground path) rejects import
{
  const c = compile('import "vector.rho";\nfn main() -> i32 { return 0; }\n');
  if (!c.ok) pass("imports/playground single-file import is a diagnostic");
  else bad("imports/playground single-file import is a diagnostic", "compiled");
}
// import stem not an identifier
{
  const sub = 'fn v() -> i32 { return 7; }\n';
  const root = 'import "my-file.rho";\nfn main() -> i32 { return 0; }\n';
  const proj = checkProject(root, { path: "main.rho", resolve: () => sub });
  if (!proj.ok) pass("imports/stem-must-be-identifier  [msg: " + (proj.diagnostics[0] ? proj.diagnostics[0].message : "").slice(0, 60) + "]");
  else bad("imports/stem-must-be-identifier", "compiled");
}

// ---------- heap ----------
await runSrc("heap/recycled-payload-zeroed",
  'struct Big { a: i64, b: i64, c: i64, d: i64 }\nfn main() -> i32 {\n  let mut p = Big { a: 9223372036854775807i64, b: -1i64, c: 255i64, d: 7i64 };\n  p = Big { a: 0i64, b: 0i64, c: 0i64, d: 0i64 };\n  return (p.a == 0i64 && p.b == 0i64 && p.c == 0i64 && p.d == 0i64) as i32;\n}\n', "", 1);
await runSrc("heap/churn-peak-stays-small",
  'struct P { x: i32, y: i32 }\nfn main() -> i32 {\n  let mut i = 0;\n  let mut acc = 0;\n  while i < 100_000 {\n    let p = P { x: i, y: i + 1 };\n    acc += p.x;\n    i += 1;\n  }\n  return acc % 2;\n}\n', "", 0);

// ---------- formatter ----------
{
  const src = 'fn main() -> i32 {\n  let x = 1 + // sits inside an expression\n    2;\n  return x;\n}\n';
  const r = formatResult(src);
  if (r.unplacedComments > 0 && r.text === src) pass("fmt/unplaced-comment leaves file untouched");
  else bad("fmt/unplaced-comment leaves file untouched", "unplaced=" + r.unplacedComments + " changed=" + r.changed);
}
{
  const kept = 'fn main() -> i32 {\n  // a leading comment\n  return 1;\n}\n';
  const r = formatResult(kept);
  if (!r.diagnostics.length && r.text.includes("// a leading comment")) pass("fmt/keeps comments when placing");
  else bad("fmt/keeps comments when placing", JSON.stringify(r.text.slice(0, 80)));
}

console.log("\nOK=" + ok + " FAIL=" + fail);
if (fails.length) console.log("FAIL LIST:\n  " + fails.join("\n  "));
