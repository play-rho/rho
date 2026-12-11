// Verify the two fixes: char-escape validation and unqualified None guard.
import { check, tokenize } from "../packages/compiler/dist/src/index.js";
const show = (x) => JSON.stringify(x);
const d = (name, src) => { const r = check(src); console.log(name.padEnd(50), show({ ok: r.ok, msgs: r.diagnostics.map((x) => x.message) })); };
d("A struct Option field + bare None (FIXED?)", `
  struct P { s: Option[i32] }
  fn main() -> i32 {
    let p = P { s: None };
    return match p.s { Some(v) => v, None => -1 };
  }`);
d("H user enum Maybe{None} still rejected", `
  enum Maybe { Some(i32), None }
  fn main() -> i32 { let m = Maybe::None; let o: Maybe = None; return 0; }`);
d("H2 user enum None, qualified + pattern work", `
  enum Maybe { Some(i32), None }
  fn main() -> i32 { let m: Maybe = Maybe::None; return match m { None => 1, Some(_) => 2 }; }`);
d("E combined prior use + struct", `
  struct P { s: Option[i32] }
  fn main() -> i32 {
    let o: Option[i32] = None;
    let p = P { s: None };
    return 0;
  }`);
d("Result-poisoned module keeps bare None", `
  struct R { e: Result[i32, string] }
  fn main() -> i32 {
    let o: Option[i32] = None;
    let r = R { e: Err("x") };
    return match r.e { Ok(v) => v, Err(_) => 0 };
  }`);
const lx = (src) => { const r = tokenize(src); return { diags: r.diagnostics.map((x) => x.message) }; };
console.log("char \\q diagnosed       ", show(lx("let c = '\\q';")));
console.log("char \\xZZ diagnosed     ", show(lx("let c = '\\xZZ';")));
console.log("char valid escapes clean", show(lx("let a = '\\0'; let b = '\\x41'; let c = '\\''; let d = '\\\\'; let e = '\\n';")));
console.log("char \\$ clean           ", show(lx("let c = '\\$';")));
console.log("string \\q still diagnosed", show(lx('let s = "a\\qb";')));
