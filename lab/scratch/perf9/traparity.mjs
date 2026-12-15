import { performance } from "node:perf_hooks";
const before = await import("/private/tmp/perf9-base/packages/compiler/dist/src/index.js");
const after = await import("/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js");
const src = `fn main() -> i32 {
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
  let mut i = 0;
  while i < 16 {
    b[i] = a[i];
    i += 1;
  }
  return b[1] as i32;
}
`;
for (const [tag, mod] of [["before", before], ["after", after]]) {
  const c = mod.compile(src);
  const calls = [];
  const walk = (instrs) => { for (const x of instrs) { if (x.k === "call") calls.push(x.func); if (x.k === "while") walk(x.condInstrs), walk(x.body); if (x.k === "blockScope") walk(x.body); } };
  for (const fn of c.ir.funcs) walk(fn.body);
  const inst = await mod.instantiateRho(c.wasm.slice(), () => {});
  try {
    const r = inst.exports.main();
    console.log(`${tag}: RETURNED ${r} (fired=${calls.filter((x) => x.startsWith("__rho_bytes_")).join(",") || "no"}) — UNEXPECTED`);
  } catch (e) {
    console.log(`${tag}: TRAPPED as expected (fired=${calls.filter((x) => x.startsWith("__rho_bytes_")).join(",") || "no"})`);
  }
}
