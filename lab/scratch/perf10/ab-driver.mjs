// PERF10 same-process interleaved A/B: master compiler vs lane compiler.
// Kernels: fir + luma (regression guards, no len calls in their loops),
// condlen (array condition-spelled loop — the win shape), strlen (string
// condition loop — the win shape, a real runtime call removed per iteration).
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const BASE = await import("/tmp/perf10-base/packages/compiler/dist/src/index.js");
const LANE = await import("/private/tmp/rho-lane-perf10/packages/compiler/dist/src/index.js");

const instantiateRho = LANE.instantiateRho;

const kernels = {
  fir: readFileSync("/private/tmp/rho-lane-perf10/lab/kernels/fir.rho", "utf8"),
  luma: readFileSync("/private/tmp/rho-lane-perf10/lab/kernels/luma.rho", "utf8"),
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
};

function compileWith(mod, src, tag, name) {
  const r = mod.compile(src);
  if (!r.ok) throw new Error(`${tag}/${name}: ` + r.diagnostics.map((d) => d.message).join("; "));
  return r.wasm;
}

const builds = {};
for (const [name, src] of Object.entries(kernels)) {
  const wB = compileWith(BASE, src, "base", name);
  const wL = compileWith(LANE, src, "lane", name);
  const instB = await instantiateRho(wB.slice(), () => {});
  const instL = await instantiateRho(wL.slice(), () => {});
  const vB = instB.exports.main();
  const vL = instL.exports.main();
  if (String(vB) !== String(vL)) throw new Error(`${name}: checksum mismatch base=${vB} lane=${vL}`);
  builds[name] = { wB: wB.slice(), wL: wL.slice(), want: vB };
}

async function timeSide(name, side, rounds, warm) {
  const b = builds[name];
  const times = [];
  for (let r = 0; r < rounds; r++) {
    const inst = await instantiateRho(side === "base" ? b.wB : b.wL, () => {});
    const main = inst.exports.main;
    for (let w = 0; w < warm; w++) main();
    const t0 = performance.now();
    const reps = 3;
    for (let k = 0; k < reps; k++) main();
    const t1 = performance.now();
    times.push((t1 - t0) / reps);
  }
  times.sort((a, b) => a - b);
  return { med: times[Math.floor(times.length / 2)], min: times[0] };
}

const which = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(kernels);
console.log(`load: ${execSync("uptime").toString().trim()}`);
for (const name of which) {
  // interleave: alternate sides round by round so drift hits both equally
  const rounds = 9, warm = 2;
  const bTimes = [], lTimes = [];
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? ["base", "lane"] : ["lane", "base"];
    for (const side of order) {
      const t = await timeSide(name, side, 1, warm);
      (side === "base" ? bTimes : lTimes).push(t.med);
    }
  }
  const med = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const mb = med(bTimes), ml = med(lTimes);
  console.log(`${name}: base=${mb.toFixed(3)}ms lane=${ml.toFixed(3)}ms lane/base=${(ml / mb).toFixed(3)} checksum=${builds[name].want}`);
}
