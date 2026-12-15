import { compile, instantiateRho } from "/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js";
// rowStart is a RUNTIME value (a param-derived local): the offset form carries
// an invariant atom. The scalar twin (param-bound fn, refused, checked) must
// produce the identical buffer.
const fire = `fn main() -> i32 {
  let inflated = Bytes.new();
  let mut k = 0;
  while k < 128 {
    inflated.push((k * 7) as byte);
    k += 1;
  }
  let cur = Bytes.new();
  let mut f = 0;
  while f < 40 {
    cur.push(0);
    f += 1;
  }
  let base: i32 = 17;
  let rowStart = base * 2;
  let rowBytes = 40;
  let mut x = 0;
  while x < rowBytes {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  let mut acc: i64 = 0;
  let mut j = 0;
  while j < 40 {
    acc += cur[j] as i64;
    j += 1;
  }
  return acc as i32;
}
`;
const twin = `fn copy(inflated: Bytes, cur: Bytes, rowStart: i32, rowBytes: i32) -> i32 {
  let mut x = 0;
  while x < rowBytes {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  let mut acc: i64 = 0;
  let mut j = 0;
  while j < rowBytes {
    acc += cur[j] as i64;
    j += 1;
  }
  acc as i32
}
fn main() -> i32 {
  let inflated = Bytes.new();
  let mut k = 0;
  while k < 128 {
    inflated.push((k * 7) as byte);
    k += 1;
  }
  let cur = Bytes.new();
  let mut f = 0;
  while f < 40 {
    cur.push(0);
    f += 1;
  }
  let base: i32 = 17;
  return copy(inflated, cur, base * 2, 40);
}
`;
for (const [name, src] of [["fire", fire], ["twin", twin]]) {
  const r = compile(src);
  if (!r.ok) { console.log(`${name}: COMPILE FAIL ${r.diagnostics[0]?.message}`); continue; }
  const calls = [];
  const walk = (instrs) => { for (const x of instrs) { if (x.k === "call") calls.push(x.func); if (x.k === "if") walk(x.then), walk(x.else); if (x.k === "while") walk(x.condInstrs), walk(x.body); if (x.k === "blockScope") walk(x.body); } };
  for (const fn of r.ir.funcs) walk(fn.body);
  const inst = await instantiateRho(r.wasm.slice(), () => {});
  const v = inst.exports.main();
  const live = inst.exports.__rho_live_objects();
  console.log(`${name}: ret=${v} live=${live} fired=${calls.includes("__rho_bytes_copy")}`);
}
