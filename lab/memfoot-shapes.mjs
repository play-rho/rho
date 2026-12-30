// The compile-time shape matrix: isolate which syntactic class of a huge
// body drives the compile's heap, at a fixed arm/statement count. Shapes
// (all with unit-typed block arms declaring one distinct `let` per arm, so
// the shapes differ only in loop form and scrutinee type):
//
//   while-i32   N-arm i32 match inside a while loop (the soak pin's family)
//   while-str   the same arms over a string scrutinee
//   for-i32     the N-arm i32 match inside a counted `for i in 0..10`
//   for-str     the N-arm string match inside a counted `for`
//   seq         N straight-line lets (no match)
//
// Run under the memory-bounded runner:
//   node --max-old-space-size=<MiB> lab/memfoot-shapes.mjs <shape> <n>
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const compiler = require("../packages/compiler/dist/src/index.js");

const SHAPE = process.argv[2];
const N = Number(process.argv[3]);

import { SOURCES } from "./memfoot-shapes-src.mjs";

const src = SOURCES(N)[SHAPE];
if (src === undefined) throw new Error(`unknown shape ${SHAPE}`);

const t0 = performance.now();
const c = compiler.compile(src, { opt: "speed" });
if (!c.ok) throw new Error(c.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
console.log(
  "shape", SHAPE,
  "n", N,
  "source", src.length,
  "wasm", c.wasm.length,
  "ms", Math.round(performance.now() - t0),
  "rssMiB", Math.round(process.memoryUsage().rss / 1048576),
);
