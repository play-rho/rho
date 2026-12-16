// PERF10 wasmtime A/B: dump both compilers' wasm for the win shapes, run each
// under the wasmtime CLI, best-of-N of main().
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = await import("/tmp/perf10-base/packages/compiler/dist/src/index.js");
const LANE = await import("/private/tmp/rho-lane-perf10/packages/compiler/dist/src/index.js");

const dir = mkdtempSync(join(tmpdir(), "perf10-wt-"));
const sources = {
  condlen: `fn fill(n: i32) -> Array[i32] {
  let a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a
}
fn sumcond(a: Array[i32]) -> i64 {
  let mut s: i64 = 0;
  let mut i = 0;
  while i < a.len() {
    s += a.get(i) as i64;
    i += 1;
  }
  s
}
fn main() -> i32 {
  let a = fill(1048576);
  let mut r: i64 = 0;
  let mut t = 0;
  while t < 40 {
    r += sumcond(a);
    t += 1;
  }
  (r >> 16) as i32
}
`,
  strlen: `fn main() -> i64 {
  let mut s = "";
  let mut k = 0;
  while k < 20 {
    s = s + s + "abcdefghij";
    k += 1;
  }
  let mut i = 0;
  while i < s.len() {
    i += 1;
  }
  i as i64
}
`,
  luma: readFileSync("/private/tmp/rho-lane-perf10/lab/kernels/luma.rho", "utf8"),
  nullkernel: `fn main() -> i64 { 0 }`,
};

for (const [name, src] of Object.entries(sources)) {
  const rb = BASE.compile(src);
  const rl = LANE.compile(src);
  if (!rb.ok || !rl.ok) throw new Error(name);
  const vb = String((await (await import("/private/tmp/rho-lane-perf10/packages/compiler/dist/src/index.js")).instantiateRho(rb.wasm.slice(), () => {})).exports.main());
  const vl = String((await (await import("/private/tmp/rho-lane-perf10/packages/compiler/dist/src/index.js")).instantiateRho(rl.wasm.slice(), () => {})).exports.main());
  if (vb !== vl) throw new Error(`${name} checksum mismatch ${vb} vs ${vl}`);
  const pb = join(dir, name + "-base.wasm");
  const pl = join(dir, name + "-lane.wasm");
  writeFileSync(pb, rb.wasm);
  writeFileSync(pl, rl.wasm);
  const run = (p) => {
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      execSync(`wasmtime run --invoke main ${p}`, { stdio: "pipe" });
      const t1 = performance.now();
      best = Math.min(best, t1 - t0);
    }
    return best;
  };
  const bb = run(pb);
  const bl = run(pl);
  console.log(`${name}: wasmtime base=${bb.toFixed(1)}ms lane=${bl.toFixed(1)}ms lane/base=${(bl / bb).toFixed(3)} checksum=${vb}`);
}
