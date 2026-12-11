// Probe: compile time of K fully-guarded match arms on the CURRENT build.
// The recursive buildArm builds arm i+1's subtree once per consumer (pattern
// on-fail AND guard on-fail), so guarded chains may scale as 2^K.
import { compile } from "../packages/compiler/dist/src/index.js";

for (const k of [12, 14, 16, 18]) {
  let src = "fn f(n: i32) -> i32 {\n  match n {\n";
  for (let i = 0; i < k; i++) {
    src += `    ${i} if n >= 0 => ${i},\n`;
  }
  src += "    _ => -1,\n  }\n}\nfn main() -> i32 { f(3) }\n";
  const t0 = Date.now();
  try {
    const c = compile(src);
    console.log(`k=${k}: ${Date.now() - t0}ms ok=${c.ok}`);
  } catch (e) {
    console.log(`k=${k}: CRASH ${e.constructor.name} after ${Date.now() - t0}ms`);
    break;
  }
}
