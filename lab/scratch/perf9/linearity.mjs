import { performance } from "node:perf_hooks";
const after = await import("/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js");
const before = await import("/private/tmp/perf9-base/packages/compiler/dist/src/index.js");
const src = (reps) => `fn main() -> i32 {
  let a = Bytes.new();
  let mut k = 0;
  while k < 64 {
    a.push(k as byte);
    k += 1;
  }
  let b = Bytes.new();
  let mut m = 0;
  while m < 64 {
    b.push(0);
    m += 1;
  }
  let mut acc = 0;
  let mut r = 0;
  while r < ${reps} {
    let mut i = 0;
    while i < 64 {
      b[i] = a[i];
      i += 1;
    }
    acc += b[7] as i32;
    r += 1;
  }
  return acc;
}
`;
for (const reps of [20000, 40000, 80000, 160000]) {
  for (const [tag, mod] of [["before", before], ["after", after]]) {
    const c = mod.compile(src(reps));
    const inst = await mod.instantiateRho(c.wasm.slice(), () => {});
    inst.exports.main();
    const t0 = performance.now();
    inst.exports.main();
    const dt = performance.now() - t0;
    console.log(`reps=${reps} ${tag}: ${dt.toFixed(3)}ms`);
  }
}
