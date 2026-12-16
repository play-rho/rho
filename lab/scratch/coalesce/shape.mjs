// Scratch: print per-function IR instruction-kind counts for candidate
// coalesce test programs (fixed compiler), to pin exact counts in the test.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const { compile, instantiateRho } = await import(join(REPO, "packages/compiler/dist/src/index.js"));

const programs = {
  scalarFold: `fn main() -> i32 {
  let a = 6;
  let b = a * 7;
  b + a
}`,
  simdFold: `fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push((i + 1) as f32);
    i = i + 1;
  }
  let s = xs.loadF32x4(0);
  let m = s.f32x4Mul(s);
  let one = 2.0f32.f32x4Splat();
  let a = m.f32x4Add(one);
  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);
  (a.f32x4ExtractLane(0) + a.f32x4ExtractLane(3)) as i32 + k.i32x4ExtractLane(1)
}`,
  chainFold: `fn main() -> i32 {
  let a = 3;
  let b = 4;
  (a + b) * (a + b) + a
}`,
};

for (const [name, src] of Object.entries(programs)) {
  const r = compile(src);
  if (!r.ok) { console.log(name, "FAILED:", r.diagnostics.map((d) => d.message)); continue; }
  const main = r.ir.funcs.find((f) => f.name === "main");
  const counts = {};
  const walk = (list) => {
    for (const instr of list) {
      counts[instr.k] = (counts[instr.k] ?? 0) + 1;
      if (instr.k === "if") { walk(instr.then); walk(instr.else); }
      else if (instr.k === "while") { walk(instr.condInstrs); walk(instr.body); }
      else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  walk(main.body);
  const inst = await instantiateRho(r.wasm.slice());
  const v = inst.exports.main();
  const live = inst.exports.__rho_live_objects();
  console.log(`${name}: main=${JSON.stringify(v)} live=${live} counts=${JSON.stringify(counts)}`);
}
