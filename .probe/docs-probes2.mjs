// Round 2: fix probe bugs from round 1, and investigate the two real questions
// (array capture sharing, self-mutating methods).
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

let ok = 0, fail = 0;
const fails = [];
function pass(name) { ok++; console.log("OK   " + name); }
function bad(name, detail) { fail++; fails.push(name); console.log("FAIL " + name + " — " + detail); }

async function runSrc(name, src, wantOut, wantRet) {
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
    else if (live !== 0) bad(name, "live=" + live);
    else pass(name);
  } catch (e) { bad(name, "runtime: " + String(e).slice(0, 140)); }
}
function warns(name, src, wantSubstr) {
  const c = compile(src);
  const msg = c.diagnostics.map((d) => d.message).join(" | ");
  if (msg.includes(wantSubstr)) pass(name + "  [msg: " + (msg.split(" | ").find((m) => m.includes(wantSubstr)) || "").slice(0, 80) + "]");
  else bad(name, "no warning containing " + JSON.stringify(wantSubstr) + "; got " + msg.slice(0, 140));
}

// fixed probes
await runSrc("cast/char->i32 scalar value ('ÿ' = 255)", "fn main() -> i32 { let c = 'ÿ'; return c as i32; }\n", "", 255);
await runSrc("cast/char->byte low 8 bits ('λ' U+03BB -> 187)", "fn main() -> i32 { let c = 'λ'; return (c as byte) as i32; }\n", "", 187);
await runSrc("byte/0-1=255", 'fn main() -> i32 { let mut b: byte = 0; b -= 1; return b as i32; }\n', "", 255);
await runSrc("byte/shift-in-zeros ((0-1) >> 3 = 31)",
  'fn main() -> i32 { let mut b: byte = 0; b -= 1; let c = b >> 3; return c as i32; }\n', "", 31);
await runSrc("lit/0xffbeef stays hex (16760559)", 'fn main() -> i32 { return 0xffbeef; }\n', "", 16760559);
await runSrc("lit/0xFFb stays hex (4091)", 'fn main() -> i32 { return 0xFFb; }\n', "", 4091);
await runSrc("op/div-trunc (-7/2=-3, -7%2=-1, 7/-2=-3, 7%-2=1)",
  'fn main() -> i32 { let a = -7 / 2; let b = -7 % 2; let c = 7 / -2; let d = 7 % -2; return a * 1000 + b * 100 + c * 10 + d; }\n',
  "", -2929);
await runSrc("str/escape-set all length 1",
  'fn main() -> i32 {\n  let a = "\\n"; let b = "\\t"; let c = "\\r"; let d = "\\\\"; let e = "\\""; let f = "\\0"; let g = "\\x41";\n  return a.len() + b.len() * 10 + c.len() * 100 + (d.len() + e.len() + f.len() + g.len()) * 1000;\n}\n', "", 4111);
await runSrc("char/escape-set equals",
  "fn main() -> i32 {\n  let a = '\\0'; let b = '\\x41'; let c = '\\''; let d = '\\\\'; let e = '\\n'; let f = '\\t'; let g = '\\r';\n  if a == '\\0' && b == 'A' && c == '\\'' && d == '\\\\' && e == '\\n' && f == '\\t' && g == '\\r' { return 7; }\n  return 0;\n}\n", "", 7);
warns("match/unreachable-arm warning", 'fn f(n: i32) -> i32 {\n  match n {\n    1 => 1,\n    _ => 0,\n    2 => 2,\n  }\n}\nfn main() -> i32 { return f(1); }\n', "unreachable match arm");
await runSrc("for/bounds-evaluated-once (n=3 loops, 2 side calls)",
  'fn side(c: Array[i32], v: i32) -> i32 {\n  c.push(v);\n  return v;\n}\nfn main() -> i32 {\n  let c: Array[i32] = array_new();\n  let mut n = 0;\n  for i in side(c, 0)..side(c, 3) {\n    n += 1;\n  }\n  return n * 100 + c.len();\n}\n', "", 302);
// cycle naming the chain — resolver must serve imports from every file
{
  const a = 'import "b.rho";\nfn main() -> i32 { return 0; }\n';
  const b = 'import "a.rho";\nfn h() -> i32 { return 1; }\n';
  const proj = (await import("../packages/compiler/dist/src/index.js")).checkProject(a, {
    path: "a.rho",
    resolve: (p) => (p === "b.rho" ? b : p === "a.rho" ? a : null),
  });
  const msg = proj.diagnostics.map((d) => d.message).join("|");
  if (!proj.ok && msg.includes("circular import") && msg.includes("a -> b -> a")) pass("imports/cycle names chain a -> b -> a  [msg: " + msg.slice(0, 70) + "]");
  else bad("imports/cycle names chain a -> b -> a", msg.slice(0, 140) || "compiled");
}
await runSrc("heap/recycled-payload-zeroed",
  'struct Big { a: i64, b: i64, c: i64, d: i64 }\nfn main() -> i32 {\n  let mut p = Big { a: 9223372036854775807i64, b: -1i64, c: 255i64, d: 7i64 };\n  p = Big { a: 0i64, b: 0i64, c: 0i64, d: 0i64 };\n  if p.a == 0i64 && p.b == 0i64 && p.c == 0i64 && p.d == 0i64 { return 1; }\n  return 0;\n}\n', "", 1);
await runSrc("mval/mutating-method-mutates-only-copy",
  'struct C { n: i32 }\nimpl C {\n  fn bump(self) -> i32 { self.n += 1; return self.n; }\n}\nfn main() -> i32 {\n  let c = C { n: 5 };\n  let f = c.bump;\n  let a = f();\n  return a * 10 + c.n;\n}\n', "", 65);

// ---- characterize heap capture aliasing (spec: "duplicated with both copies usable") ----
await runSrc("capture/ARRAY-outer-push-visible-in-closure (aliasing)",
  'fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  a.push(10);\n  let f = fn() -> i32 { return a.len(); };\n  a.push(20);\n  return f();\n}\n', "", 2);
await runSrc("capture/ARRAY-closure-push-visible-outside (aliasing)",
  'fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let f = fn() -> i32 { a.push(5); return a.len(); };\n  let x = f();\n  return x * 10 + a.len();\n}\n', "", 11);
await runSrc("capture/MAP-aliasing",
  'fn main() -> i32 {\n  let m: Map[i32, i32] = map_new();\n  let f = fn() -> i32 { m.set(1, 1); return m.len(); };\n  let x = f();\n  return x * 10 + m.len();\n}\n', "", 11);
await runSrc("capture/STRING-immutable-alias",
  'fn main() -> i32 {\n  let s = "abc";\n  let f = fn() -> i32 { return s.len(); };\n  return f();\n}\n', "", 3);

console.log("\nOK=" + ok + " FAIL=" + fail);
if (fails.length) console.log("FAIL LIST:\n  " + fails.join("\n  "));
