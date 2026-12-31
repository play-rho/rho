/**
 * capsmooth per-pass split on the many-loop family: build the IR untimed
 * (front end + lower), then run the strength pin's pre-strength pipeline
 * ONE PASS AT A TIME on fresh IRs, per pass a wall. Names which pass owns
 * the family's growth (the frame-build rescans vs the rest).
 *
 *   node lab/capsmooth-buildsplit.mjs <loops>
 *
 * Launch under tools/memwatch.py run.
 */

import { performance } from "node:perf_hooks";
import { parse } from "../packages/compiler/dist/src/parser.js";
import { checkModule } from "../packages/compiler/dist/src/checker.js";
import { lowerModule } from "../packages/compiler/dist/src/lower.js";
import { pipelineConfigOf, runPassPipeline } from "../packages/compiler/dist/src/pipeline.js";

function arrayLoops(nLoops) {
  const parts = [];
  for (let k = 0; k < nLoops; k++) {
    parts.push(`  let mut a${k}: Array[i32] = Array.new();`);
    parts.push(`  a${k}.push(${k});`);
  }
  parts.push("  let mut t = 0;");
  for (let k = 0; k < nLoops; k++) {
    parts.push(`  {
    let n${k} = a${k}.len();
    let mut i${k} = 0;
    while i${k} < n${k} {
      t += a${k}.get(i${k});
      i${k} += 1;
    }
  }`);
  }
  parts.push("  t");
  return `fn main() -> i32 {\n${parts.join("\n")}\n}\n`;
}

function buildIr(nLoops) {
  const source = arrayLoops(nLoops);
  const parsed = parse(source);
  const checked = checkModule(parsed.module, parsed.diagnostics, {});
  if (checked.ok !== true) throw new Error("check failed");
  return lowerModule(checked, { source });
}

const n = Number(process.argv[2] ?? 8000);
const passes = [
  "tailrec",
  "inline",
  "devirt",
  "oir-constprop",
  "oir-bounds",
  "bulkfill",
  "bulkcopy",
  "presize",
  "oir-lcgunroll",
  "rc-insert",
  "oir-hoist",
];
const walls = {};
for (const pass of passes) {
  const ir = buildIr(n); // fresh IR per pass; each pass sees the same input
  const t0 = performance.now();
  runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, { only: [pass] });
  walls[pass] = Math.round((performance.now() - t0) * 10) / 10;
}
console.log(JSON.stringify({ loops: n, passWallsMs: walls }));
