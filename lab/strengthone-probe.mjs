import { performance } from "node:perf_hooks";
import { parse } from "/Users/ning/Developer/play-rho/rho/worktrees/capsmooth/packages/compiler/dist/src/parser.js";
import { checkModule } from "/Users/ning/Developer/play-rho/rho/worktrees/capsmooth/packages/compiler/dist/src/checker.js";
import { lowerModule } from "/Users/ning/Developer/play-rho/rho/worktrees/capsmooth/packages/compiler/dist/src/lower.js";
import { oirReduceInductionAddresses } from "/Users/ning/Developer/play-rho/rho/worktrees/capsmooth/packages/compiler/dist/src/oir/strength.js";
import { pipelineConfigOf, runPassPipeline } from "/Users/ning/Developer/play-rho/rho/worktrees/capsmooth/packages/compiler/dist/src/pipeline.js";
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
  const ir = lowerModule(checked, { source });
  runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["tailrec", "inline", "devirt", "oir-constprop", "oir-bounds", "bulkfill", "bulkcopy", "presize", "oir-lcgunroll", "rc-insert", "oir-hoist"],
  });
  return ir;
}
const ir = buildIr(8000);
// warm
oirReduceInductionAddresses(buildIr(500));
const t0 = performance.now();
oirReduceInductionAddresses(ir);
console.log("strengthMs", Math.round(performance.now() - t0));
