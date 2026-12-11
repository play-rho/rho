// Probe: deep literal match on an i32 through the REAL pipeline.
// Reproduces the lowerer RangeError and reports which pass dies.
// Usage: node match-depth.mjs [armCount]
import { compile } from "../packages/compiler/dist/src/index.js";

Error.stackTraceLimit = 1e6;

const n = Number(process.argv[2] ?? 2000);

// Generate a 2000-arm literal match on an i32. Every arm maps k -> k, and
// the scrutinee comes from a loop so the value is load-dependent.
let src = "fn main() -> i32 {\n";
src += "  let mut n = 0;\n";
src += "  for i in 0..3 {\n";
src += "    n = i;\n";
src += "  }\n";
src += "  match n {\n";
for (let k = 0; k < n; k++) {
  src += `    ${k} => ${k},\n`;
}
src += "    _ => -1,\n";
src += "  }\n";
src += "}\n";

const t0 = Date.now();
try {
  const c = compile(src);
  if (!c.ok) {
    console.log(`COMPILE-REJECT n=${n}: ${c.diagnostics[0]?.message}`);
  } else {
    console.log(`OK n=${n} in ${Date.now() - t0}ms, wasm bytes=${c.wasm.length}`);
  }
} catch (e) {
  console.log(`CRASH n=${n} after ${Date.now() - t0}ms: ${e.constructor.name}: ${e.message}`);
  const frames = String(e.stack).split("\n").filter((l) => l.includes("at "));
  console.log(`stack frames captured: ${frames.length}`);
  // Print the deepest (first) frames — they show the recursion cycle.
  for (const f of frames.slice(0, 25)) console.log("  " + f.trim());
  // Summarize the frame cycle: strip line numbers, count repeats.
  const kinds = frames
    .map((l) => l.replace(/:\d+:\d+\)?$/, "").replace(/^ +at /, ""))
    .map((l) => l.replace(/\[as [^\]]+\]/, "[as *]"));
  const counts = new Map();
  for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
  console.log("frame kinds (name x count):");
  for (const [k, c2] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    if (c2 > 1) console.log(`  ${k} x${c2}`);
  }
  process.exit(2);
}
