// Isolate: does copying an Option[weak[S]] out of a struct keep the weak count honest?
import { compile, instantiateRho, RhoExit } from "../packages/compiler/dist/src/index.js";

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function go(name, src) {
  const res = compile(src);
  if (!res.ok) return console.log(name, "compileErr", JSON.stringify(res.diagnostics.map((d) => d.message)));
  if (!res.rcVerify?.ok) return console.log(name, "rcVerify FAILED", JSON.stringify(res.rcVerify));
  const { instance } = await WebAssembly.instantiate(res.wasm.slice(), IMPORTS);
  const value = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  console.log(name.padEnd(44), "value:", String(value).padEnd(8), "live:", live);
}

// 1. weak held only in a local: baseline (should upgrade-fail after strong drop)
await go("local weak, strong dropped", `
  struct S { x: i32 }
  fn main() -> i32 {
    let mut s = S { x: 5 };
    let w = weak_new(s);
    s = S { x: 6 };
    return match weak_upgrade(w) { Some(v) => v.x, None => 0 };
  }`);

// 2. weak stored in a struct, struct stays alive: upgrade should work
await go("struct-held weak, struct alive", `
  struct S { x: i32 }
  struct H { w: Option[weak[S]] }
  fn main() -> i32 {
    let mut s = S { x: 5 };
    let h = H { w: Some(weak_new(s)) };
    s = S { x: 6 };
    return match h.w { Some(w) => match weak_upgrade(w) { Some(v) => v.x, None => 0 }, None => 0 };
  }`);

// 3. weak copied OUT of a struct that then dies: upgrade must fail (0)
await go("weak out of dying struct field", `
  struct S { x: i32 }
  struct H { w: Option[weak[S]] }
  fn extract(h: H) -> Option[weak[S]] {
    return match h.w { Some(x) => Some(x), None => None };
  }
  fn main() -> i32 {
    let mut s = S { x: 5 };
    let w = extract(H { w: Some(weak_new(s)) });
    s = S { x: 6 };
    return match weak_upgrade(w) { Some(v) => v.x, None => 0 };
  }`);

// 4. same but the weak stays in the field while the struct dies (control)
await go("struct dies holding the weak", `
  struct S { x: i32 }
  struct H { w: Option[weak[S]] }
  fn main() -> i32 {
    let mut s = S { x: 5 };
    let h = H { w: Some(weak_new(s)) };
    s = S { x: 6 };
    return 0;
  }`);

// 5. weak inside Option inside enum payload, moved through a match
await go("weak through enum payload move", `
  struct S { x: i32 }
  enum Box { Held(Option[weak[S]]) }
  fn main() -> i32 {
    let mut s = S { x: 5 };
    let b = Box::Held(Some(weak_new(s)));
    let w = match b { Box::Held(o) => match o { Some(x) => x, None => weak_new(S { x: 0 }) } };
    s = S { x: 6 };
    return match weak_upgrade(w) { Some(v) => v.x, None => 0 };
  }`);
