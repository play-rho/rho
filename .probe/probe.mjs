// Ground-truth probes for the current feature surface.
// Each probe: (name, source) -> compile; if ok, instantiate (with WASI imports) and run main().
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const D = "$"; // rho interpolation prefix, kept out of template-literal territory
const probes = [
  ["print", 'fn main() -> i32 { print("hello"); println("world"); print(42); println(3.5); print(\'x\'); print(true); return 0; }'],
  ["string-plus", 'fn main() -> i32 { let s = "a" + "b" + "c"; if s == "abc" { return 1; } return 0; }'],
  ["interp-all", `fn main() -> i32 { let i: i64 = 7; let f: f64 = 2.5; let s = "i${D}{i}f${D}{f}c${D}{'q'}b${D}{true}"; if s == "i7f2.5cqb" { return 1; } return 0; }`],
  ["string-eq", 'fn main() -> i32 { if "ab" == "ab" { return 1; } return 0; }'],
  ["match-i32-lit", 'fn main() -> i32 { let x = 2; match x { 1 => { return 10; }, 2 => { return 20; }, _ => { return 30; } } }'],
  ["match-char-lit", "fn main() -> i32 { let c = 'b'; match c { 'a' => { return 1; }, 'b' => { return 2; }, _ => { return 3; } } }"],
  ["match-nested", "enum Inner { A(i32), B } enum Outer { W(Inner), Z } fn main() -> i32 { let o = Outer::W(Inner::A(5)); match o { Outer::W(Inner::A(n)) => { return n; }, Outer::W(Inner::B) => { return 0; }, Outer::Z => { return 0; } } }"],
  ["match-string-lit", 'fn main() -> i32 { let s = "hi"; match s { "hi" => { return 1; }, _ => { return 2; } } }'],
  ["byte-add", `fn main() -> i32 { let b: byte = 200; let c: byte = 100; let d = b + c; print("${D}{d}"); return 0; }`],
  ["for-loop", "fn main() -> i32 { let mut s = 0; for x in 0..5 { s += x; } return s; }"],
  ["bitwise", "fn main() -> i32 { return (1 << 4) | 3 }"],
  ["compound-mul", "fn main() -> i32 { let mut x = 3; x *= 4; return x; }"],
  ["closure", "fn main() -> i32 { let f = fn(x: i32) -> i32 { return x * 2; }; return f(21) }"],
  ["fn-value", "fn twice(x: i32) -> i32 { return x * 2; } fn main() -> i32 { let f = twice; return f(3) }"],
  ["generic-struct", "struct Pair[T] { a: T, b: T } fn main() -> i32 { let p = Pair { a: 1, b: 2 }; return p.a + p.b; }"],
  ["generic-fn", "fn id[T](x: T) -> T { return x; } fn main() -> i32 { return id(5); }"],
  ["import", "import std.io; fn main() -> i32 { return 0; }"],
  ["as-cast", "fn main() -> i64 { let x: i32 = 5; return x as i64 }"],
  ["multi-payload", "enum E { Two(i32, i32), One(i32) } fn main() -> i32 { match E::Two(1, 2) { E::Two(a, b) => { return a + b; }, E::One(v) => { return v; } } }"],
  ["option-map-get", 'fn main() -> i32 { let m: Map[string, i32] = Map.new(); m.set("k", 9); match m.get("k") { Option::Some(v) => { return v; }, Option::None => { return 0; } } }'],
];

let pass = 0, fail = 0, compileFail = 0;
for (const [name, src] of probes) {
  const compiled = compile(src);
  if (!compiled.ok) {
    compileFail++;
    const first = compiled.diagnostics[0];
    console.log("COMPILE-REJECT " + name + ": " + (first ? first.message : "?"));
    continue;
  }
  try {
    const instance = await instantiateRho(compiled.wasm.slice(), (text) => process.stdout.write("[out] " + JSON.stringify(text) + "\n"));
    const ret = instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    console.log("OK " + name + ": main()=" + ret + " live=" + live);
    pass++;
  } catch (err) {
    fail++;
    console.log("RUNTIME-FAIL " + name + ": " + String(err).slice(0, 120));
  }
}
console.log("");
console.log("ok=" + pass + " runtimeFail=" + fail + " compileReject=" + compileFail);
