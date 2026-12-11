// Follow-up: isolate Option[weak[N]] support, fix probes, rerun runtime edges.
import { check, compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const show = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? Number(v) : v));
const diag = (src) => {
  const res = check(src);
  return { ok: res.ok, msgs: res.diagnostics.map((d) => d.message) };
};
async function run(src) {
  const res = compile(src);
  if (!res.ok) return { compileErr: res.diagnostics.map((d) => d.message) };
  if (!res.rcVerify?.ok) return { rcErr: "rc verify failed" };
  const instance = await instantiateRho(res.wasm.slice(), () => {});
  return { value: instance.exports.main(), live: instance.exports.__rho_live_objects() };
}

console.log("S1 Option[weak[N]] field type", show(diag(`
  struct N { s: Option[weak[N]] }
  fn main() -> i32 {
    let n = N { s: None };
    match n.s { Some(w) => 1, None => 0 }
  }`)));
console.log("S2 local Option[weak[N]]", show(diag(`
  struct N { x: i32 }
  fn main() -> i32 {
    let o: Option[weak[N]] = None;
    match o { Some(_) => 1, None => 0 }
  }`)));
console.log("S3 weak_new into Some", show(diag(`
  struct N { x: i32 }
  fn main() -> i32 {
    let n = N { x: 5 };
    let o: Option[weak[N]] = Some(weak_new(n));
    match o { Some(_) => 1, None => 0 }
  }`)));

console.log("R1 self-weak cycle", show(await run(`
  struct N { s: Option[weak[N]] }
  fn main() -> i32 {
    let mut n = N { s: None };
    n.s = Some(weak_new(n));
    n = N { s: None };
    return 0;
  }`)));
console.log("R2 mutual weak cycle", show(await run(`
  struct A { b: Option[weak[B]] }
  struct B { a: Option[weak[A]] }
  fn main() -> i32 {
    let mut a = A { b: None };
    let mut b = B { a: Some(weak_new(a)) };
    a.b = Some(weak_new(b));
    let seen = match b.a { Some(w) => match weak_upgrade(w) { Some(_) => 1, None => 0 }, None => 0 };
    a = A { b: None };
    b = B { a: None };
    return seen;
  }`)));
console.log("R2b upgrade after both strongs dropped", show(await run(`
  struct A { b: Option[weak[B]] }
  struct B { a: Option[weak[A]] }
  fn main() -> i32 {
    let mut a = A { b: None };
    let mut b = B { a: Some(weak_new(a)) };
    a.b = Some(weak_new(b));
    let w = match b.a { Some(w) => w, None => weak_new(A { b: None }) };
    a = A { b: None };
    b = B { a: None };
    return match weak_upgrade(w) { Some(_) => 1, None => 0 };
  }`)));
console.log("R4 map remove+reinsert", show(await run(`
  fn main() -> i32 {
    let m: Map[string, i32] = map_new();
    let mut i = 0;
    while i < 500 {
      m.set("key", i);
      if m.remove("key") != true { return -1; }
      m.set("key", i * 2);
      let probe = match m.get("key") { Some(v) => v, None => -1000000 };
      if probe != i * 2 { return -2; }
      if m.remove("key") != true { return -3; }
      i += 1;
    }
    return m.len();
  }`)));
console.log("R6 i64 range bottom edge", show(await run(`
  fn main() -> i64 {
    let min = -9223372036854775807i64 - 1;
    let mut count: i64 = 0;
    let mut sum: i64 = 0;
    for i in min..=(min + 2) {
      count += 1;
      sum += i;
    }
    if count != 3 { return -1; }
    return sum;
  }`)));
console.log("R7 i64 range top edge", show(await run(`
  fn main() -> i64 {
    let max = 9223372036854775807i64;
    let mut count: i64 = 0;
    for i in (max - 1)..=max {
      count += 1;
    }
    return count;
  }`)));
console.log("R8 i64 reversed range empty", show(await run(`
  fn main() -> i64 {
    let mut count: i64 = 0;
    for i in 5i64..3 { count += 1; }
    for i in 5i64..=3 { count += 10; }
    return count;
  }`)));
console.log("R9 byte wrap 255/256", show(await run(`
  fn main() -> i32 {
    let mut b: byte = 255;
    b += 1;
    let at256 = b as i32;
    b = 0;
    b -= 1;
    let atM1 = b as i32;
    b = 128;
    b <<= 1;
    return at256 * 1000000 + atM1 * 1000 + b as i32;
  }`)));
console.log("R10 i32 wrap window runtime", show(await run(`
  fn main() -> i32 {
    let x: i32 = 2147483648;
    let y: i32 = 4294967295;
    if x == -2147483648 && y == -1 { 1 } else { 0 }
  }`)));
console.log("R11 exit 256 -> code", show(await startStatus("fn main() -> i32 { 256 }")));
console.log("R12 exit -1 -> code", show(await startStatus("fn main() -> i32 { -1 }")));
console.log("R13 exit 255 -> code", show(await startStatus("fn main() -> i32 { 255 }")));
console.log("R18 weak_upgrade after strong drop", show(await run(`
  struct S { x: i32 }
  fn main() -> i32 {
    let mut s = S { x: 7 };
    let w = weak_new(s);
    s = S { x: 8 };
    return match weak_upgrade(w) { Some(v) => v.x, None => -1 };
  }`)));
console.log("R19 weak map value kept alive?", show(await run(`
  struct S { x: i32 }
  fn main() -> i32 {
    let m: Map[i32, weak[S]] = map_new();
    let mut s = S { x: 42 };
    m.set(1, weak_new(s));
    s = S { x: 0 };
    let seen = match m.get(1) { Some(w) => match weak_upgrade(w) { Some(v) => v.x, None => -1 }, None => -2 };
    return seen;
  }`)));

async function startStatus(src) {
  const res = compile(src);
  if (!res.ok) return { compileErr: res.diagnostics.map((d) => d.message) };
  let thrown = null;
  try {
    const instance = await instantiateRho(res.wasm.slice(), () => {});
    instance.exports._start();
  } catch (e) {
    thrown = e instanceof Error && e.name === "RhoExit" ? `RhoExit(${e.code})` : String(e);
  }
  return { thrown };
}
