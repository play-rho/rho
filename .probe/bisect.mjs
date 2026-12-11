// Bisect which print/interp shape emits broken wasm.
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const cases = [
  ["print-str", 'print("hello");'],
  ["println-str", 'println("world");'],
  ["print-i32", "print(42);"],
  ["println-i32", "println(42);"],
  ["println-f64", "println(3.5);"],
  ["print-char", "print('x');"],
  ["print-bool", "print(true);"],
  ["print-i64", "let i: i64 = 7; print(i);"],
  ["print-f32", "let f: f32 = 1.5; print(f);"],
  ["print-stringvar", 'let s = "ab"; print(s);'],
  ["print-twice", 'print("a"); print("b");'],
  ["interp-str", 'let s = "a${"x"}b"; print(s);'],
  ["interp-i64", 'let i: i64 = 7; let s = "v${i}"; print(s);'],
  ["interp-f64", 'let f: f64 = 2.5; let s = "v${f}"; print(s);'],
  ["interp-char", "let s = \"v${'q'}\"; print(s);"],
  ["interp-bool", 'let s = "v${true}"; print(s);'],
  ["fmt-f64-only", 'let f: f64 = 2.5; print("${f}");'],
  ["println-f32", "let f: f32 = 1.5; println(f);"],
];

for (const [name, body] of cases) {
  const src = "fn main() -> i32 {\n  " + body + "\n  return 0;\n}\n";
  const c = compile(src);
  if (!c.ok) {
    console.log(name + ": COMPILE-REJECT " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
    continue;
  }
  try {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    instance.exports.main();
    console.log(name + ": OK out=" + JSON.stringify(out));
  } catch (e) {
    console.log(name + ": FAIL " + e.message.slice(0, 160));
  }
}
