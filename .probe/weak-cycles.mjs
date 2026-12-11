// See what the weak-cycle programs actually return and how many objects stay live.
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function go(src) {
  const res = compile(src);
  if (!res.ok) return { compileErr: res.diagnostics.map((d) => d.message) };
  const { instance } = await WebAssembly.instantiate(res.wasm.slice(), IMPORTS);
  const value = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { value, live };
}

console.log("self cycle:", JSON.stringify(await go(`
  struct N {
    s: Option[weak[N]],
  }
  fn main() -> i32 {
    let mut n = N { s: None };
    n.s = Some(weak_new(n));
    n = N { s: None };
    return 0;
  }`)));

console.log("self cycle, no reassign:", JSON.stringify(await go(`
  struct N {
    s: Option[weak[N]],
  }
  fn main() -> i32 {
    let mut n = N { s: None };
    n.s = Some(weak_new(n));
    return 0;
  }`)));

console.log("mutual cycle:", JSON.stringify(await go(`
  struct A {
    b: Option[weak[B]],
  }
  struct B {
    a: Option[weak[A]],
  }
  fn main() -> i32 {
    let mut a = A { b: None };
    let mut b = B { a: Some(weak_new(a)) };
    a.b = Some(weak_new(b));
    let whileAlive = match b.a {
      Some(w) => match weak_upgrade(w) { Some(x) => 1, None => 0 },
      None => 0,
    };
    let w = match b.a { Some(w) => w, None => weak_new(A { b: None }) };
    a = A { b: None };
    b = B { a: None };
    let after = match weak_upgrade(w) { Some(x) => 1, None => 0 };
    return whileAlive * 10 + after;
  }`)));
