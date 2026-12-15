import { compile, instantiateRho } from "/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js";

const shapes = {
  copyAffine: `fn main() -> i32 {
  let inflated = Bytes.new();
  let mut k = 0;
  while k < 100 {
    inflated.push(k as byte);
    k += 1;
  }
  let cur = Bytes.new();
  let mut f = 0;
  while f < 50 {
    cur.push(0);
    f += 1;
  }
  let rowBytesI = 50;
  let rowStart = 0;
  let mut x = 0;
  while x < rowBytesI {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  return cur[3] as i32;
}
`,
  fillNonConst: `fn main() -> i32 {
  let b = Bytes.new();
  let mut k = 0;
  while k < 32 {
    b.push(0);
    k += 1;
  }
  let v = 7;
  let mut i = 0;
  while i < 32 {
    b[i] = v;
    i += 1;
  }
  return b[5] as i32;
}
`,
};

for (const [name, src] of Object.entries(shapes)) {
  const r = compile(src);
  if (!r.ok) { console.log(`${name}: COMPILE FAIL ${r.diagnostics[0]?.message}`); continue; }
  const calls = [];
  const walk = (instrs) => { for (const i of instrs) { if (i.k === "call") calls.push(i.func); if (i.k === "if") walk(i.then), walk(i.else); if (i.k === "while") walk(i.condInstrs), walk(i.body); if (i.k === "blockScope") walk(i.body); } };
  for (const fn of r.ir.funcs) walk(fn.body);
  const instance = await instantiateRho(r.wasm.slice(), () => {});
  const ret = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  console.log(`${name}: ret=${ret} live=${live} bulk=${calls.filter(c => c.includes("__rho_bytes_copy") || c.includes("__rho_bytes_fill")).join(",") || "NONE"}`);
}
