// PERF12 smoke: the computed-fill rewrite on i64/f32/byte arrays, values and
// leak law checked through the real pipeline.
import { compile, instantiateRho } from "../../../packages/compiler/dist/src/index.js";

const cases = {
  i64fill: `fn fill(n: i32) -> i64 {
  let a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as i64 * 2);
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 {
  println("sum=\${fill(10)} sum0=\${fill(0)} sumneg=\${fill(0 - 5)} sum7=\${fill(7)}");
  0
}`,
  f32fill: `fn fill(n: i32) -> f32 {
  let a: Array[f32] = Array.new();
  let mut state: i32 = 12345;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    let u = state >> 8 & 16777215;
    a.push(u as f32 / 8388608.0 - 1.0);
    i += 1;
  }
  let mut s: f32 = 0.0;
  for v in a { s += v; }
  s
}
fn main() -> i32 {
  println("fsum=\${fill(1000)}");
  0
}`,
  bytesfill: `fn fill(n: i32) -> i32 {
  let b: Bytes = Bytes.new();
  let mut state: i32 = 999;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    b.push(state >> 16 & 255);
    i += 1;
  }
  let mut s = 0;
  for x in b { s += x as i32; }
  s * 10 + b.len()
}
fn main() -> i32 {
  println("bsum=\${fill(100)}");
  0
}`,
};

for (const [name, src] of Object.entries(cases)) {
  const r = compile(src);
  if (!r.ok) { console.log(name, "COMPILE FAIL", r.diagnostics.map((d) => d.message)); continue; }
  const inst = await instantiateRho(r.wasm.slice(), (c) => process.stdout.write(c));
  inst.exports.main();
  const live = inst.exports.__rho_live_objects();
  console.log(`  [${name}] live after main: ${live}, rcVerify ok: ${r.rcVerify?.ok}, module ${r.wasm.length} B`);
}
