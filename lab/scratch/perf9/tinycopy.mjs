import { performance } from "node:perf_hooks";
const before = await import("/private/tmp/perf9-base/packages/compiler/dist/src/index.js");
const after = await import("/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js");
const src = (n, reps) => `fn main() -> i32 {
  let a = Bytes.new();
  let mut k = 0;
  while k < 8 {
    a.push(k as byte);
    k += 1;
  }
  let b = Bytes.new();
  let mut m = 0;
  while m < 8 {
    b.push(0);
    m += 1;
  }
  let mut acc = 0;
  let mut r = 0;
  while r < ${reps} {
    a[r % 8] = r as byte;
    let mut i = 0;
    while i < ${n} {
      b[i] = a[i];
      i += 1;
    }
    acc += b[1] as i32;
    r += 1;
  }
  return acc;
}
`;
for (const n of [4, 8, 16]) {
  const out = [];
  for (const [tag, mod] of [["before", before], ["after", after]]) {
    const c = mod.compile(src(n, 200000));
    const inst = await mod.instantiateRho(c.wasm.slice(), () => {});
    inst.exports.main();
    const xs = [];
    for (let round = 0; round < 9; round++) {
      const t0 = performance.now();
      inst.exports.main();
      xs.push(performance.now() - t0);
    }
    xs.sort((x, y) => x - y);
    out.push(`${tag}=${xs[4].toFixed(2)}ms`);
  }
  console.log(`n=${n}: ${out.join(" ")}`);
}
